/*
 * The agent mailboxes, as the web client reads them from the host (`agent-mailboxes-v1`, under
 * `fork-host-v1`): the business addresses bound to agents and the link to the mail Worker. Only the
 * owner and the admins have it. It is read when the Secrets view opens, not on a timer.
 */
import {
  AGENT_MAILBOXES_ROUTES,
  type AgentMailboxesState,
  type AgentMailboxInput,
  decodeAgentMailboxesState,
  decodeAgentMailSecret,
} from "@openbot/contracts/team-protocol/agent-mailboxes-v1";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { currentText } from "@openbot/ui/text";
import { createEffect, createSignal, untrack } from "solid-js";

export interface AgentMailboxesStore {
  /** The state, or null before the first read and on a host without it. */
  state: () => AgentMailboxesState | null;
  refresh: () => Promise<void>;
  save: (input: AgentMailboxInput) => Promise<void>;
  remove: (id: string) => Promise<void>;
  setWorker: (workerUrl: string) => Promise<void>;
  /** A new mail secret, shown once. */
  newSecret: () => Promise<string>;
}

export interface AgentMailboxesStoreInput {
  request: () => TeamApiRequest | undefined;
  /** The host is online, has `fork-host-v1`, and the reader is its owner or an admin. */
  enabled: () => boolean;
  /** The host the state belongs to: another host starts again. */
  hostId?: () => string;
}

export function createAgentMailboxesStore(input: AgentMailboxesStoreInput): AgentMailboxesStore {
  const [state, setState] = createSignal<AgentMailboxesState | null>(null);
  const [unsupported, setUnsupported] = createSignal(false);

  function available(): TeamApiRequest | null {
    const request = input.request();
    return request && input.enabled() && !unsupported() ? request : null;
  }

  /*
   * Each call counts one, and the state of an older call does not replace a newer one's: the read of
   * an opening view that answered after a save showed the list from before it.
   */
  let calls = 0;
  let shown = 0;
  let host = input.hostId ? untrack(input.hostId) : "";
  if (input.hostId) {
    createEffect(input.hostId, (next) => {
      if (next === host) return;
      host = next;
      shown = ++calls;
      setState(null);
      setUnsupported(false);
    });
  }
  const show = (mine: number, next: AgentMailboxesState, asked: string | undefined) => {
    if (asked !== input.hostId?.() || mine <= shown) return;
    shown = mine;
    setState(next);
  };

  /** A host that is away throws, so a dialog does not close or say "saved" for a change it never got. */
  async function call(path: string, body: Record<string, string> = {}): Promise<void> {
    const request = available();
    if (!request) throw new Error(currentText().t("webClient.error.connectionUnavailable"));
    const asked = input.hostId?.();
    const mine = ++calls;
    try {
      show(mine, await request("POST", path, decodeAgentMailboxesState, body), asked);
    } catch (error) {
      // A host without the routes answers 404: it has none of this, and the client asks no more.
      if (
        asked === input.hostId?.() &&
        error instanceof Error &&
        "reference" in error &&
        error.reference === "http/404"
      )
        setUnsupported(true);
      throw error;
    }
  }

  return {
    state,
    refresh: () => call(AGENT_MAILBOXES_ROUTES.state).catch(() => undefined),
    save: ({ id, address, agentId, mode, displayName }) =>
      call(AGENT_MAILBOXES_ROUTES.save, {
        address,
        agentId,
        mode,
        ...(id ? { id } : {}),
        ...(displayName ? { displayName } : {}),
      }),
    remove: (id) => call(AGENT_MAILBOXES_ROUTES.remove, { id }),
    setWorker: (workerUrl) => call(AGENT_MAILBOXES_ROUTES.worker, { workerUrl }),
    newSecret: async () => {
      const request = available();
      if (!request) throw new Error(currentText().t("webClient.error.connectionUnavailable"));
      const asked = input.hostId?.();
      const mine = ++calls;
      const created = await request("POST", AGENT_MAILBOXES_ROUTES.secret, decodeAgentMailSecret, {});
      show(mine, created.state, asked);
      return created.secret;
    },
  };
}
