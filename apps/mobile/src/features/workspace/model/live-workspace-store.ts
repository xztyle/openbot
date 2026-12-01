import {
  type AgentAttentionItem,
  type AgentInputEscalation,
  type AgentStatus,
  type BrowserTakeoverRequest,
  CHANNEL_TYPING_TIMEOUT_MS,
  type ChannelTypingEntry,
} from "@openbot/contracts/ipc";
import type { MobileBrowserTabs } from "../../browser/model/browser-tabs";
import type { MobileAgentActivities } from "./agent-activity";
import type { PendingApproval } from "./pending-approvals";

export interface ChannelTypingRecord {
  entries: readonly ChannelTypingEntry[];
  updatedAt: number;
}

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
  /** Live `channel-typing` snapshots per server and channel, with automatic expiry for human typing. */
  typingByChannel: Record<string, Record<string, ChannelTypingRecord>>;
  /** Monotonic revision counter bumped on `workspace-read-state-changed` per server. */
  workspaceReadRevision: Record<string, number>;
  /** Monotonic revision counter bumped on `workspace-saved-changed` per server. */
  workspaceSavedRevision: Record<string, number>;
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
    typingByChannel: {},
    workspaceReadRevision: {},
    workspaceSavedRevision: {},
  };
  readonly #listeners = new Set<() => void>();
  readonly #typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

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

  /** Replaces the live typing list for one channel and schedules expiry for human typing entries. */
  setChannelTyping(serverId: string, channelId: string, entries: readonly ChannelTypingEntry[]) {
    const timerKey = `${serverId}\n${channelId}`;
    const existingTimer = this.#typingTimers.get(timerKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.#typingTimers.delete(timerKey);
    }
    const updatedAt = Date.now();
    this.update("typingByChannel", (current) => ({
      ...current,
      [serverId]: {
        ...current[serverId],
        [channelId]: { entries, updatedAt },
      },
    }));
    const hasHumanTyping = entries.some((entry) => entry.kind === "member");
    if (hasHumanTyping) {
      const timer = setTimeout(() => {
        this.#typingTimers.delete(timerKey);
        this.update("typingByChannel", (current) => {
          const serverMap = current[serverId];
          const record = serverMap?.[channelId];
          if (!record || record.updatedAt !== updatedAt) return current;
          const remaining = record.entries.filter((entry) => entry.kind !== "member");
          return {
            ...current,
            [serverId]: {
              ...serverMap,
              [channelId]: { entries: remaining, updatedAt: Date.now() },
            },
          };
        });
      }, CHANNEL_TYPING_TIMEOUT_MS + 250);
      this.#typingTimers.set(timerKey, timer);
    }
  }

  /** Clears typing state and timers for one server, such as on disconnect or server removal. */
  clearServerTyping(serverId: string) {
    const prefix = `${serverId}\n`;
    for (const [key, timer] of this.#typingTimers) {
      if (!key.startsWith(prefix)) continue;
      clearTimeout(timer);
      this.#typingTimers.delete(key);
    }
    this.update("typingByChannel", (current) => {
      if (!(serverId in current)) return current;
      const { [serverId]: _removed, ...rest } = current;
      return rest;
    });
  }

  dispose() {
    for (const timer of this.#typingTimers.values()) clearTimeout(timer);
    this.#typingTimers.clear();
  }
}
