import type {
  AgentAttentionItem,
  AgentInputEscalation,
  AgentStatus,
  BrowserTakeoverRequest,
} from "@openbot/contracts/ipc";
import type { MobileBrowserTabs } from "../../browser/model/browser-tabs";
import type { MobileAgentActivities } from "./agent-activity";
import type { PendingApproval } from "./pending-approvals";

export interface HostRestartBannerState {
  state: "waiting" | "restarting";
  version: string | null;
}

export interface MobileConversationError {
  message: string;
  provider?: string;
  model?: string;
}

/** Workspace state that host events change many times in one turn. */
export interface LiveWorkspaceState {
  activityByServer: Record<string, MobileAgentActivities>;
  /** Unacknowledged failed turns by server and agent id (from `runtime-snapshot` and `turn-completed`). */
  failedTurnsByServer: Record<string, Record<string, string>>;
  unreadAgentIds: string[];
  /** The unread message count of each agent, from the host read state. `unreadAgentIds` decides which count. */
  unreadCounts: Record<string, number>;
  browserRequests: Record<string, BrowserTakeoverRequest[]>;
  /** The host's browser tabs, by server. Absent for a host that serves no live view. */
  browserTabs: Record<string, MobileBrowserTabs>;
  approvalRequests: Record<string, readonly PendingApproval[]>;
  /**
   * The Needs you items of each server: every chat card and pinned card that waits for the user, as
   * the host lists them (`agent-attention-changed`). Absent for a host that does not send the list.
   */
  attentionItems: Record<string, readonly AgentAttentionItem[]>;
  /** Escalations from teammates waiting for a delegator or owner (`agent-input-escalations-changed`). */
  inputEscalationsByServer: Record<string, readonly AgentInputEscalation[]>;
  /** Host restart/update state reported by `host-restart`. */
  hostRestartByServer: Record<string, HostRestartBannerState | null>;
  /** Provider status reported by `status` events. */
  providerStatusByServer: Record<string, AgentStatus>;
  /** Latest provider/runtime error per agent chat, cleared on next turn or dismiss. */
  conversationErrorsByServer: Record<string, Record<string, MobileConversationError>>;
  /** Latest server-wide error (without an agentId), cleared on dismiss or reconnect. */
  serverErrorsByServer: Record<string, { message: string } | null>;
}

/**
 * Keeps this state out of the workspace context value. A context change re-renders every consumer,
 * so each consumer reads only the part it shows through a selector, and only that part re-renders.
 */
export class LiveWorkspaceStore {
  #state: LiveWorkspaceState = {
    activityByServer: {},
    failedTurnsByServer: {},
    unreadAgentIds: [],
    unreadCounts: {},
    browserRequests: {},
    browserTabs: {},
    approvalRequests: {},
    attentionItems: {},
    inputEscalationsByServer: {},
    hostRestartByServer: {},
    providerStatusByServer: {},
    conversationErrorsByServer: {},
    serverErrorsByServer: {},
  };
  readonly #listeners = new Set<() => void>();

  get = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Applies `change` to one field. An unchanged result notifies no subscriber. */
  update<Key extends keyof LiveWorkspaceState>(
    key: Key,
    change: (current: LiveWorkspaceState[Key]) => LiveWorkspaceState[Key],
  ) {
    const current = this.#state[key];
    const next = change(current);
    if (next === current) return;
    this.#state = { ...this.#state, [key]: next };
    for (const listener of this.#listeners) listener();
  }
}
