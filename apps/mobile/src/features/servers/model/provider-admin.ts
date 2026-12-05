import {
  AGENT_PROVIDERS,
  type AgentProviderId,
  type AgentProviderRef,
  type AgentProviderStatus,
  type AgentStatus,
  agentProviderDescriptor,
  agentProviderName,
  type ConnectProviderAccountInput,
  type CustomProviderResult,
  type CustomProviderSummary,
  type DeleteCustomProviderInput,
  type HostProviderAccounts,
  isAgentProvider,
  isForeignProviderId,
  isLocalOnlyProvider,
  loopbackCallback,
  MANAGED_RUNTIME_PROVIDERS,
  type ManagedProviderId,
  type ProviderApiKeyStatus,
  type ProviderCodeLoginStart,
  type ProviderHostSignInStatus,
  type ProviderRuntimeSnapshot,
  type ProviderRuntimeStatus,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
  providerDisplayName,
  type RemoveProviderAccountInput,
  type RenameProviderAccountInput,
  type ResetProviderUsageInput,
  type SaveCustomProviderInput,
  type SetProviderAccountPoolInput,
  type SignInRelayStatus,
} from "@openbot/contracts/ipc";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { LIVE_VOICE_ACCOUNT_CAPABILITY } from "@openbot/contracts/team-protocol/live-voice-account-v1";
import { PROVIDER_ACCOUNT_POOL_CAPABILITY } from "@openbot/contracts/team-protocol/provider-account-pool-v1";
import { PROVIDER_ACCOUNT_RELAY_PROVIDERS } from "@openbot/contracts/team-protocol/provider-account-relay-v1";
import { providerSignInRelay } from "@openbot/contracts/team-protocol/provider-sign-in-relays";
import { PROVIDERS_V8_CAPABILITY } from "@openbot/contracts/team-protocol/providers-v8";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import {
  createHostProviderAdmin,
  providerCodeSignInProviders,
  providerRuntimeIds,
  providerSupportsApiKey,
} from "@openbot/team-client/provider-admin-client";
import { listProviderAccountsWithPools, setLiveVoiceAccount } from "@openbot/team-client/team-admin-requests";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { runTeamRequest } from "@/features/workspace/model/team-request";

/**
 * How Connect signs in a provider of the host. A phone cannot take a sign-in callback.
 *
 * - `code`: the host's code route. The host shows a device code, a page for a pasted code, or a link.
 * - `relay`: the host starts the sign-in and the phone opens the page (`sign-in-relay-v1` or
 *   `provider-sign-in-relay-v2`). A page that returns to the host's loopback address needs that
 *   address pasted back.
 */
export type ProviderSignInMethod = "code" | "relay";

function codeSignInProviders(has: (capability: string) => boolean): readonly AgentProviderId[] {
  if (has(PROVIDERS_V8_CAPABILITY))
    return AGENT_PROVIDERS.filter((provider) => agentProviderDescriptor(provider).localCodeSignIn !== null);
  return providerCodeSignInProviders(has);
}

/**
 * The one sign-in that Connect runs, or null when the phone cannot sign the provider in: the code
 * route first, because it needs nothing pasted back, then the relayed page. The host's own browser
 * page needs the live view, which the phone does not show.
 */
function providerSignInMethod(
  provider: AgentProviderId,
  has: (capability: string) => boolean,
): ProviderSignInMethod | null {
  if (codeSignInProviders(has).includes(provider)) return "code";
  return providerSignInRelay(provider, has) ? "relay" : null;
}

function runtimeProviders(has: (capability: string) => boolean): readonly ManagedProviderId[] {
  if (has(PROVIDERS_V8_CAPABILITY)) return MANAGED_RUNTIME_PROVIDERS;
  return providerRuntimeIds(has);
}

export interface ProviderRow {
  id: AgentProviderRef;
  /** False when the host sent an open provider id that this mobile build does not know yet. */
  known: boolean;
  name: string;
  status: AgentProviderStatus | undefined;
  /** Absent when the host's route set does not download this provider. */
  runtime: (ProviderRuntimeStatus & { provider: ManagedProviderId }) | undefined;
  /** Installed, idle, and the host has a different version. */
  updatable: boolean;
  signIn: ProviderSignInMethod | null;
  /** Standard provider API key route (`apiKeyState` / `apiKeySet` / `apiKeyClear`). */
  apiKey: boolean;
  /** MiniMax stores its M Plan key in the host's shared secrets ledger (`MINIMAX_API_KEY`). */
  secretKey: boolean;
}

/**
 * The rows of the Providers page, as the desktop Providers tab builds them for a joined server:
 * a provider that only newer protocols carry is listed only when the host's status names it,
 * and open provider IDs from `providers-v8` hosts appear below known providers with their host display name.
 */
export function providerRows(
  status: AgentStatus | undefined,
  snapshot: ProviderRuntimeSnapshot | undefined,
  capabilities: readonly string[],
): ProviderRow[] {
  const has = (capability: string) => capabilities.includes(capability);
  const runtimes = runtimeProviders(has);
  const knownRows: ProviderRow[] = AGENT_PROVIDERS.filter(
    (provider) =>
      provider !== "acp" &&
      (!isLocalOnlyProvider(provider) || status?.providers?.some((candidate) => candidate.id === provider) === true),
  )
    .sort((left, right) => agentProviderDescriptor(left).pickerOrder - agentProviderDescriptor(right).pickerOrder)
    .map((provider) => {
      const agent = status?.providers?.find((candidate) => candidate.id === provider);
      const managed = isOneOf(runtimes, provider) ? provider : undefined;
      const raw = managed && snapshot ? snapshot.providers[managed] : undefined;
      // As on desktop: a CLI that the user installed reads as ready on its own version, while its
      // managed runtime is idle.
      const runtime =
        raw &&
        (raw.phase === "ready" || raw.phase === "not-downloaded") &&
        (agent?.state === "available" || agent?.state === "sign-in-required") &&
        (agent.cliSource === "system" || (raw.phase === "not-downloaded" && !raw.availableVersion))
          ? { ...raw, phase: "ready" as const, version: agent.version ?? null }
          : raw;
      const availableVersion = runtime?.availableVersion ?? null;
      return {
        id: provider,
        known: true,
        name: agentProviderName(provider),
        status: agent,
        runtime: managed && runtime ? { ...runtime, provider: managed } : undefined,
        updatable: Boolean(
          runtime &&
            (runtime.phase === "ready" || (runtime.phase === "not-downloaded" && runtime.version !== null)) &&
            availableVersion !== null &&
            availableVersion !== runtime.version,
        ),
        signIn: providerSignInMethod(provider, has),
        apiKey: providerSupportsApiKey(provider, has),
        secretKey: provider === "minimax",
      };
    });

  // Open provider IDs from a newer v8 host that this build does not know by enum.
  const openRows: ProviderRow[] = [];
  for (const candidate of status?.providers ?? []) {
    const id: AgentProviderRef = candidate.id;
    if (!isForeignProviderId(id)) continue;
    openRows.push({
      id,
      known: false,
      name: providerDisplayName(id, candidate.displayName),
      status: candidate,
      runtime: undefined,
      updatable: false,
      signIn: null,
      apiKey: false,
      secretKey: false,
    });
  }

  return [...knownRows, ...openRows];
}

/** The status text of a row, in the order of the desktop badge. A download shows its percentage. */
export function providerStatusText(row: ProviderRow): { key: MobileTextKey } | { percent: number } {
  const { runtime, updatable } = row;
  const state = row.status?.state ?? "not-installed";
  if (runtime?.phase === "downloading" && runtime.message)
    return { key: "mobile.server.providers.status.updateWaiting" };
  if (runtime?.phase === "downloading") return { percent: Math.max(0, Math.min(100, runtime.progress ?? 0)) / 100 };
  if (runtime?.phase === "finishing") return { key: "mobile.server.providers.status.settingUp" };
  if (row.status?.connectionState === "connecting" && state !== "available")
    return { key: "mobile.server.providers.status.connecting" };
  if (updatable) return { key: "mobile.server.providers.status.updateAvailable" };
  if (runtime?.phase === "download-error")
    return {
      key: runtime.version
        ? "mobile.server.providers.status.updateFailed"
        : "mobile.server.providers.status.setupFailed",
    };
  if (state === "available") return { key: "mobile.server.providers.status.connected" };
  if (runtime?.phase === "not-downloaded") return { key: "mobile.server.providers.status.notDownloaded" };
  if (state === "sign-in-required") return { key: "mobile.server.providers.status.notConnected" };
  if (state === "outdated") return { key: "mobile.server.providers.status.updateRequired" };
  if (state === "error") return { key: "mobile.server.providers.status.unavailable" };
  if (runtime?.phase === "ready") return { key: "mobile.server.providers.status.ready" };
  if (state === "not-installed") return { key: "mobile.server.providers.status.notInstalled" };
  return { key: "mobile.server.providers.status.checking" };
}

/** A download or its setup step runs on the host. */
export function providerRuntimeBusy(row: ProviderRow): boolean {
  return row.runtime?.phase === "downloading" || row.runtime?.phase === "finishing";
}

/** Whether the host supports relayed sign-in for an additional account of `provider`. */
export function supportsAccountRelay(provider: AgentProviderRef, has: (capability: string) => boolean): boolean {
  return (
    isAgentProvider(provider) && has("provider-account-relay-v1") && isOneOf(PROVIDER_ACCOUNT_RELAY_PROVIDERS, provider)
  );
}

/**
 * The page of a relayed sign-in that the phone can open, or the key of why it cannot. The host
 * chose the page, so only a web page opens, and a page that returns to a loopback address must carry
 * `state`, which the pasted address must repeat.
 */
export function relayPage(
  address: string,
): { url: string; state: string | null; paste: boolean } | { error: MobileTextKey } {
  let page: URL;
  try {
    page = new URL(address);
  } catch {
    return { error: "mobile.server.providers.relayNotWebPage" };
  }
  if (page.protocol !== "https:") return { error: "mobile.server.providers.relayNotWebPage" };
  const state = page.searchParams.get("state");
  const returns = loopbackCallback(page.toString()) !== null;
  if (!state && returns) return { error: "mobile.server.providers.relayNoState" };
  return { url: page.toString(), state, paste: returns || state !== null };
}

/**
 * The Providers admin of one host (`providers-v1` through `providers-v8`, `provider-accounts-v1`,
 * `provider-account-pool-v1`, `provider-account-relay-v1`, `provider-usage-reset-v1`,
 * `claude-api-key-v1`, `sign-in-relay-v1`, `provider-sign-in-relay-v2`), delegating to the unified
 * `createHostProviderAdmin` client.
 */
export function createProviderAdmin(request: TeamApiRequest, capabilities: readonly string[]) {
  const has = (capability: string) => capabilities.includes(capability);
  const host = createHostProviderAdmin(() => request, has);

  return {
    capabilities,
    supports: {
      v8: has(PROVIDERS_V8_CAPABILITY),
      accounts: host.capabilities.accounts(),
      accountPools: host.capabilities.accountPools(),
      accountRelay: host.capabilities.accountRelay(),
      signInRelay: host.capabilities.signInRelay(),
      usageReset: host.capabilities.usageReset(),
      claudeApiKey: host.capabilities.claudeApiKey(),
      liveVoiceAccount: has(LIVE_VOICE_ACCOUNT_CAPABILITY),
    },
    readStatus: (): Promise<AgentStatus> => host.readStatus(),
    readRuntimes: (): Promise<ProviderRuntimeSnapshot> => host.getRuntimes(),
    download: (provider: ManagedProviderId): Promise<ProviderRuntimeSnapshot> => host.downloadRuntime(provider),
    /** The host asks for the newest version of each runtime that it manages. */
    checkUpdates: (): Promise<ProviderRuntimeSnapshot> => host.checkRuntimeUpdates(),
    cancelDownload: (provider: ManagedProviderId): Promise<ProviderRuntimeSnapshot> => host.cancelRuntime(provider),
    startCodeSignIn: (provider: AgentProviderId): Promise<ProviderCodeLoginStart> => host.startCodeLogin(provider),
    /** The code is a credential: it goes to the host in the body, and no reply carries it. */
    submitCode: (provider: AgentProviderId, code: string): Promise<AgentStatus> =>
      host.submitCodeLogin({ provider, code }),
    cancelCodeSignIn: (provider: AgentProviderId): Promise<AgentStatus> => host.cancelCodeLogin(provider),
    startRelay: async (provider: AgentProviderId): Promise<string> => (await host.startSignInRelay(provider)).flowId,
    startAccountRelay: async (input: ConnectProviderAccountInput): Promise<string> =>
      (await host.startAccountSignInRelay(input)).flowId,
    relayStatus: (flowId: string): Promise<SignInRelayStatus> => host.signInRelayStatus(flowId),
    /** `query` holds a grant. It goes only to the host, on the encrypted Team channel. */
    completeRelay: (flowId: string, query: string): Promise<SignInRelayStatus> =>
      host.completeSignInRelay(flowId, query),
    cancelRelay: (flowId: string): Promise<AgentStatus> => host.cancelSignInRelay(flowId),
    keyState: async (provider: AgentProviderId): Promise<ProviderApiKeyStatus> =>
      (await host.getApiKeyState(provider)).status,
    /** Only the key's state comes back. The phone does not keep the key. */
    setKey: (provider: AgentProviderId, key: string): Promise<AgentStatus> => host.setApiKey({ provider, key }),
    clearKey: (provider: AgentProviderId): Promise<AgentStatus> => host.clearApiKey(provider),
    accounts: (): Promise<HostProviderAccounts> =>
      has(LIVE_VOICE_ACCOUNT_CAPABILITY)
        ? runTeamRequest(listProviderAccountsWithPools(request, has(PROVIDER_ACCOUNT_POOL_CAPABILITY), true))
        : host.accounts(),
    setLiveVoiceAccount: has(LIVE_VOICE_ACCOUNT_CAPABILITY)
      ? (accountId: string | null): Promise<void> => runTeamRequest(setLiveVoiceAccount(request, { accountId }))
      : null,
    startAccountSignIn: (input: ConnectProviderAccountInput): Promise<void> => host.startAccountSignIn(input),
    accountSignInStatus: (provider: AgentProviderId): Promise<ProviderHostSignInStatus> =>
      host.accountSignInStatus(provider),
    cancelAccountSignIn: (provider: AgentProviderId): Promise<void> => host.cancelAccountSignIn(provider),
    renameAccount: (input: RenameProviderAccountInput): Promise<void> => host.renameAccount(input),
    removeAccount: (input: RemoveProviderAccountInput): Promise<void> => host.removeAccount(input),
    setAccountPool: (input: SetProviderAccountPoolInput): Promise<void> => host.setAccountPool(input),
    usageResets: (provider: AgentProviderId): Promise<ProviderUsageResets[]> => host.usageResets(provider),
    resetUsage: (input: ResetProviderUsageInput): Promise<ProviderUsageResetOutcome> => host.resetUsage(input),
    listCustomProviders: (): Promise<CustomProviderSummary[]> => host.listCustomProviders(),
    saveCustomProvider: (input: SaveCustomProviderInput): Promise<CustomProviderResult> =>
      host.saveCustomProvider(input),
    deleteCustomProvider: (input: DeleteCustomProviderInput): Promise<CustomProviderResult> =>
      host.deleteCustomProvider(input),
  };
}

export type ProviderAdmin = ReturnType<typeof createProviderAdmin>;
