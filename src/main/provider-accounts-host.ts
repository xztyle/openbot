// The provider accounts of this host for an administrator of a joined server (`provider-accounts-v1`).

import {
  type AgentEvent,
  type AgentProviderId,
  type AgentStatus,
  type AgentSummary,
  DEFAULT_PROVIDER_ACCOUNT_ID,
} from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import {
  PROVIDER_ACCOUNTS_PARTS,
  type ProviderAccountsPart,
} from "@openbot/contracts/team-protocol/provider-accounts-events-v1";
import { PROVIDER_ACCOUNTS_MESSAGE_LIMIT } from "@openbot/contracts/team-protocol/provider-accounts-v1";
import { sourceText } from "@openbot/i18n/source";
import { Cause, Effect, Exit, Option, Semaphore } from "effect";
import { providerLabel } from "../backend/agent/thread-items";
import { AgentLifecycleFailed, type AgentService } from "../backend/agent-service";
import { type HostSignInPageMode, HostSignInPages, type SignInPageBrowser } from "./host-sign-in-pages";

export interface ProviderAccountsHostDependencies {
  service: Pick<
    AgentService,
    | "getStatus"
    | "getProviderAccountUsage"
    | "listAgents"
    | "updateAgent"
    | "signInProviderAccountOnHost"
    | "renameProviderAccount"
    | "removeProviderAccount"
    | "setProviderAccountPool"
  > &
    Partial<Pick<AgentService, "setLiveVoiceAccount" | "liveVoiceAccount">>;
  /** This host's browser, or one that opens Google's pages in Chrome (`googlePagesInChrome`). */
  browser: SignInPageBrowser;
}

export interface AccountChangeSource extends Pick<AgentService, "getStatus" | "listAgents"> {
  liveVoiceAccount?: AgentService["liveVoiceAccount"];
  on(event: "event", listener: (event: AgentEvent) => void): unknown;
  off(event: "event", listener: (event: AgentEvent) => void): unknown;
  emit(event: "event", payload: AgentEvent): unknown;
}

type AccountAgent = Pick<AgentSummary, "id" | "providerAccountId">;

const ACCOUNT_CHANGE_CHECK_DELAY_MS = 250;

/**
 * The accounts of this host's providers, for an administrator who is not at this computer.
 *
 * The sign-in of an account opens its page in a private tab of this host's browser, and the
 * administrator signs in through the live view of that tab: the provider sends the grant to a
 * listener on this host. `startSignIn` returns at once; the client reads `signInStatus` until the
 * sign-in ends. One account sign-in runs for each provider: a second start replaces the first.
 */
export class ProviderAccountsHost {
  readonly #dependencies: ProviderAccountsHostDependencies;
  readonly #pages: HostSignInPages<AgentProviderId, { error: string | null }>;
  /** One start at a time, so each start stops the sign-in that it replaces. */
  readonly #starting = Semaphore.makeUnsafe(1);
  #stopWatching: (() => void) | null = null;

  constructor(dependencies: ProviderAccountsHostDependencies) {
    this.#dependencies = dependencies;
    this.#pages = new HostSignInPages(dependencies.browser);
  }

  /** The accounts of each provider that can hold more than one, and the agents on an account after the first. */
  list() {
    return accountList(this.#dependencies.service.getStatus(), this.#dependencies.service.listAgents());
  }

  /** The providers whose account pool is on, with the accounts left out and the account in use (`provider-account-pool-v1`). */
  pools() {
    return accountPools(this.#dependencies.service.getStatus());
  }

  watchChanges(source: AccountChangeSource, listening: () => boolean): void {
    if (this.#stopWatching) return;
    let status = source.getStatus();
    let agents: readonly AccountAgent[] = source.listAgents();
    const keys = () => accountChangeKeys(status, agents, source.liveVoiceAccount?.() ?? null);
    let seen = keys();
    let check: ReturnType<typeof setTimeout> | null = null;
    const compare = () => {
      check = null;
      const next = keys();
      const parts = PROVIDER_ACCOUNTS_PARTS.filter((part) => next[part] !== seen[part]);
      seen = next;
      if (parts.length > 0) source.emit("event", { type: "provider-accounts-changed", parts });
    };
    const listener = (event: AgentEvent) => {
      if (event.type === "status") status = event.status;
      else if (event.type === "agents-changed") agents = event.agents;
      else return;
      if (check || !listening()) return;
      check = setTimeout(compare, ACCOUNT_CHANGE_CHECK_DELAY_MS);
      check.unref?.();
    };
    source.on("event", listener);
    this.#stopWatching = () => {
      source.off("event", listener);
      if (check) clearTimeout(check);
      check = null;
    };
  }

  setPool(provider: AgentProviderId, enabled: boolean, leftOut: readonly string[]) {
    return this.#dependencies.service.setProviderAccountPool(provider, enabled, leftOut).pipe(Effect.asVoid);
  }

  liveVoiceAccount() {
    return { accountId: this.#dependencies.service.liveVoiceAccount?.() ?? null };
  }

  setLiveVoiceAccount(accountId: string | null) {
    if (!this.#dependencies.service.setLiveVoiceAccount)
      return Effect.fail(
        new AgentLifecycleFailed({
          operation: "setLiveVoiceAccount",
          cause: new Error(sourceText("error.team.providersUnsupported")),
        }),
      );
    return this.#dependencies.service.setLiveVoiceAccount(accountId).pipe(Effect.asVoid);
  }
  /** The readings of the accounts after the first. The released usage routes give the provider's own. */
  readonly usage = Effect.fn("ProviderAccountsHost.usage")(function* (this: ProviderAccountsHost) {
    return yield* this.#dependencies.service.getProviderAccountUsage();
  }).bind(this);

  /** The sign-in it replaces ends first, so that account does not stay connecting where no cancel reaches it. */
  startSignIn(provider: AgentProviderId, accountId: string | null, mode: HostSignInPageMode = "tab") {
    return this.#pages.interrupt(provider).pipe(
      Effect.andThen(
        this.#pages.start(
          provider,
          (openPage) => this.#dependencies.service.signInProviderAccountOnHost(provider, accountId, openPage),
          (exit) => resultOf(provider, exit),
          mode,
        ),
      ),
      (start) => this.#starting.withPermit(start),
    );
  }

  /** Starts the sign-in with no tab: the page address waits for a client to open it (`provider-account-relay-v1`). */
  startRelay(provider: AgentProviderId, accountId: string | null) {
    return this.startSignIn(provider, accountId, "relay");
  }

  /** The page address of a relayed sign-in, and how it ended. */
  relayStatus(provider: AgentProviderId): { pageUrl: string | null; result: { error: string | null } | null } {
    return { pageUrl: this.#pages.pageUrl(provider), result: this.signInStatus(provider).result };
  }

  signInStatus(provider: AgentProviderId) {
    return this.#pages.status(provider) ?? { tabId: null, result: { error: endedText(provider) } };
  }

  /** The interrupt ends the sign-in, and a new account that did not sign in goes with it. */
  cancelSignIn(provider: AgentProviderId) {
    return this.#pages.interrupt(provider);
  }

  rename(provider: AgentProviderId, accountId: string, label: string | null) {
    return this.#dependencies.service.renameProviderAccount(provider, accountId, label).pipe(Effect.asVoid);
  }

  /**
   * A client without claude-api-key-v1 shows the key account as a signed-out account that it can
   * remove. Only the key dialog removes it, with the key.
   */
  remove(provider: AgentProviderId, accountId: string) {
    if (provider === "claude" && accountId === CLAUDE_API_KEY_ACCOUNT_ID)
      return Effect.fail(
        new AgentLifecycleFailed({
          operation: "removeProviderAccount",
          cause: new Error(sourceText("error.provider.accountUsesKey", { provider: providerLabel(provider) })),
        }),
      );
    return this.#dependencies.service.removeProviderAccount(provider, accountId).pipe(Effect.asVoid);
  }

  /**
   * Moves the agent to an account of its provider; null is the provider's own sign-in. Only the
   * Team API calls this, and its protocol has no `pendingRuntime`, so a change during work is refused.
   */
  setAgentAccount(agentId: string, accountId: string | null) {
    return this.#dependencies.service
      .updateAgent({ agentId, providerAccountId: accountId }, undefined, false)
      .pipe(Effect.asVoid);
  }

  close() {
    return Effect.sync(() => {
      this.#stopWatching?.();
      this.#stopWatching = null;
    }).pipe(Effect.andThen(this.#pages.close()));
  }
}

function accountChangeKeys(
  status: AgentStatus,
  agents: readonly AccountAgent[],
  liveVoiceAccount: string | null,
): Record<ProviderAccountsPart, string> {
  const rows = (status.providers ?? []).flatMap((row) => (row.accounts ? [{ row, accounts: row.accounts }] : []));
  const pooled = rows.flatMap(({ row }) => (row.accountPool ? [{ provider: row.id, pool: row.accountPool }] : []));
  const assigned = agents.flatMap((agent) =>
    agent.providerAccountId && agent.providerAccountId !== DEFAULT_PROVIDER_ACCOUNT_ID
      ? [agent.id, agent.providerAccountId]
      : [],
  );
  return {
    accounts: JSON.stringify([
      rows.map(({ row, accounts }) => [
        row.id,
        accounts.map((account) => [account.id, account.label, account.email, account.state, account.message]),
      ]),
      assigned,
    ]),
    pools: JSON.stringify(pooled.map(({ provider, pool }) => [provider, pool.leftOut, pool.inUse])),
    liveVoice: JSON.stringify(liveVoiceAccount),
  };
}

function accountList(status: AgentStatus, agentList: readonly AgentSummary[]) {
  const providers = (status.providers ?? []).flatMap((row) =>
    row.accounts
      ? [
          {
            provider: row.id,
            accounts: row.accounts.map((account) => ({
              ...account,
              message: account.message?.slice(0, PROVIDER_ACCOUNTS_MESSAGE_LIMIT) ?? null,
            })),
          },
        ]
      : [],
  );
  const agents = agentList.flatMap((agent) =>
    agent.providerAccountId && agent.providerAccountId !== DEFAULT_PROVIDER_ACCOUNT_ID
      ? [{ agentId: agent.id, accountId: agent.providerAccountId }]
      : [],
  );
  return { providers, agents };
}

function accountPools(status: AgentStatus) {
  const pools = (status.providers ?? []).flatMap((row) =>
    row.accounts && row.accountPool ? [{ provider: row.id, ...row.accountPool }] : [],
  );
  return { pools };
}

function endedText(provider: AgentProviderId): string {
  return sourceText("error.provider.hostSignInEnded", { provider: providerLabel(provider) });
}

function resultOf(provider: AgentProviderId, exit: Exit.Exit<void, { cause: unknown }>): { error: string | null } {
  if (Exit.isSuccess(exit)) return { error: null };
  const failure = Cause.findErrorOption(exit.cause);
  const cause = Option.isSome(failure) ? failure.value.cause : undefined;
  return {
    error: (cause instanceof Error ? cause.message : endedText(provider)).slice(0, PROVIDER_ACCOUNTS_MESSAGE_LIMIT),
  };
}
