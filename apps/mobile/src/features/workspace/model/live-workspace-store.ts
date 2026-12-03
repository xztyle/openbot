import {
  type AgentAttentionItem,
  type AgentInputEscalation,
  type AgentStatus,
  type BrowserTakeoverRequest,
  CHANNEL_TYPING_TIMEOUT_MS,
  type ChannelTypingEntry,
} from "@openbot/contracts/ipc";
import { type TeammatePromptEvent, withTeammateAttention } from "@openbot/team-client/teammate-requests";
import type { MobileBrowserTabs } from "../../browser/model/browser-tabs";
import type { MobileAgentActivities, MobileAgentWaitReason } from "./agent-activity";
import type { PendingApproval } from "./pending-approvals";

const EMPTY_WAIT_REASONS: ReadonlyMap<string, MobileAgentWaitReason> = new Map();
const EMPTY_AGENT_REFS: readonly { id: string }[] = [];

const WAIT_RANK: Record<MobileAgentWaitReason, number> = {
  approval: 0,
  takeover: 1,
  question: 2,
};

function mergeWaitReason(
  current: MobileAgentWaitReason | undefined,
  next: MobileAgentWaitReason,
): MobileAgentWaitReason {
  if (!current) return next;
  return WAIT_RANK[next] > WAIT_RANK[current] ? next : current;
}

function attentionWaitReason(item: AgentAttentionItem): MobileAgentWaitReason {
  if (item.kind === "approval") return "approval";
  if (item.kind === "browser-takeover" || item.kind === "sign-in" || item.kind === "secret") return "takeover";
  return "question";
}

function computeServerWaitReasons(
  activities: MobileAgentActivities | undefined,
  attention: readonly AgentAttentionItem[] | undefined,
  escalations: readonly AgentInputEscalation[] | undefined,
  approvals: readonly PendingApproval[] | undefined,
  takeovers: BrowserTakeoverRequest[] | undefined,
): ReadonlyMap<string, MobileAgentWaitReason> {
  const waits = new Map<string, MobileAgentWaitReason>();

  if (activities) {
    for (const [agentId, activity] of Object.entries(activities)) {
      if (activity?.phase === "waiting" && activity.reason) {
        waits.set(agentId, mergeWaitReason(waits.get(agentId), activity.reason));
      }
    }
  }

  if (attention) {
    for (const item of attention) {
      waits.set(item.agentId, mergeWaitReason(waits.get(item.agentId), attentionWaitReason(item)));
    }
  }

  if (escalations && escalations.length > 0) {
    const prompts: TeammatePromptEvent[] = (attention ?? [])
      .filter((item) => item.kind === "question" || item.kind === "form" || item.kind === "api-key")
      .map((item) => ({
        type: "prompt",
        agentId: item.agentId,
        threadId: item.threadId,
        turnId: item.turnId,
        requestId: item.requestId,
        questions: item.summary ? [{ id: "q", header: "", question: item.summary, isSecret: false, options: [] }] : [],
      }));
    const mirrored = withTeammateAttention(
      { pendingPrompts: {}, pendingApprovals: {} },
      {
        escalations,
        agents: EMPTY_AGENT_REFS,
        prompts,
        approvals: approvals ?? [],
        takeovers: takeovers ?? [],
      },
    );
    for (const [delegatorId, prompt] of Object.entries(mirrored.pendingPrompts)) {
      if (!prompt) continue;
      const reason: MobileAgentWaitReason = prompt.type === "browser-takeover-requested" ? "takeover" : "question";
      waits.set(delegatorId, mergeWaitReason(waits.get(delegatorId), reason));
    }
    for (const [delegatorId, approval] of Object.entries(mirrored.pendingApprovals)) {
      if (!approval) continue;
      waits.set(delegatorId, mergeWaitReason(waits.get(delegatorId), "approval"));
    }
  }

  return waits.size === 0 ? EMPTY_WAIT_REASONS : waits;
}

function sameActivityWaits(left: MobileAgentActivities | undefined, right: MobileAgentActivities | undefined): boolean {
  if (left === right) return true;
  let leftCount = 0;
  if (left) {
    for (const [agentId, activity] of Object.entries(left)) {
      if (activity?.phase !== "waiting" || !activity.reason) continue;
      leftCount += 1;
      const other = right?.[agentId];
      if (other?.phase !== "waiting" || other.reason !== activity.reason) return false;
    }
  }
  let rightCount = 0;
  if (right) {
    for (const activity of Object.values(right)) {
      if (activity?.phase === "waiting" && activity.reason) rightCount += 1;
    }
  }
  return leftCount === rightCount;
}

function sameWaitReasons(
  left: ReadonlyMap<string, MobileAgentWaitReason>,
  right: ReadonlyMap<string, MobileAgentWaitReason>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [agentId, reason] of left) {
    if (right.get(agentId) !== reason) return false;
  }
  return true;
}

function sameChannelTypingEntries(left: readonly ChannelTypingEntry[], right: readonly ChannelTypingEntry[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!a || !b || a.kind !== b.kind || a.id !== b.id || a.state !== b.state || a.threadRootId !== b.threadRootId) {
      return false;
    }
  }
  return true;
}

interface WaitReasonsCacheEntry {
  activities: MobileAgentActivities | undefined;
  attention: readonly AgentAttentionItem[] | undefined;
  escalations: readonly AgentInputEscalation[] | undefined;
  approvals: readonly PendingApproval[] | undefined;
  takeovers: BrowserTakeoverRequest[] | undefined;
  reasons: ReadonlyMap<string, MobileAgentWaitReason>;
  sortedKey: string | null;
}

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
  readonly #waitReasonsCache = new Map<string, WaitReasonsCacheEntry>();

  get = () => this.#state;

  #waitReasonsEntry(serverId: string): WaitReasonsCacheEntry | null {
    const state = this.#state;
    const activities = state.activityByServer[serverId];
    const attention = state.attentionItems[serverId];
    const escalations = state.inputEscalationsByServer[serverId];
    const hasEscalations = Boolean(escalations && escalations.length > 0);
    const approvals = hasEscalations ? state.approvalRequests[serverId] : undefined;
    const takeovers = hasEscalations ? state.browserRequests[serverId] : undefined;

    if (!activities && !attention && !hasEscalations) {
      this.#waitReasonsCache.delete(serverId);
      return null;
    }

    const cached = this.#waitReasonsCache.get(serverId);
    if (
      cached &&
      cached.attention === attention &&
      cached.escalations === escalations &&
      cached.approvals === approvals &&
      cached.takeovers === takeovers
    ) {
      if (cached.activities === activities) return cached;
      if (sameActivityWaits(cached.activities, activities)) {
        cached.activities = activities;
        return cached;
      }
    }

    const reasons = computeServerWaitReasons(activities, attention, escalations, approvals, takeovers);
    if (cached && sameWaitReasons(cached.reasons, reasons)) {
      cached.activities = activities;
      cached.attention = attention;
      cached.escalations = escalations;
      cached.approvals = approvals;
      cached.takeovers = takeovers;
      return cached;
    }

    const entry: WaitReasonsCacheEntry = {
      activities,
      attention,
      escalations,
      approvals,
      takeovers,
      reasons,
      sortedKey: null,
    };
    this.#waitReasonsCache.set(serverId, entry);
    return entry;
  }

  /**
   * Effective wait reason per agent on `serverId`, memoized per server until its activity,
   * attention items, or escalations change.
   */
  waitReasons(serverId: string): ReadonlyMap<string, MobileAgentWaitReason> {
    return this.#waitReasonsEntry(serverId)?.reasons ?? EMPTY_WAIT_REASONS;
  }

  /** Sorted newline-joined key of waiting agent ids on `serverId`, memoized with `waitReasons`. */
  waitingAgentKey(serverId: string): string {
    const entry = this.#waitReasonsEntry(serverId);
    if (!entry || entry.reasons.size === 0) return "";
    if (entry.sortedKey === null) {
      entry.sortedKey = [...entry.reasons.keys()].sort().join("\n");
    }
    return entry.sortedKey;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #pruneWaitReasonsCache() {
    if (this.#waitReasonsCache.size === 0) return;
    const state = this.#state;
    for (const serverId of this.#waitReasonsCache.keys()) {
      const hasEscalations = Boolean(state.inputEscalationsByServer[serverId]?.length);
      if (!state.activityByServer[serverId] && !state.attentionItems[serverId] && !hasEscalations) {
        this.#waitReasonsCache.delete(serverId);
      }
    }
  }

  /** Applies `change` to one field. An unchanged result notifies no subscriber. */
  update<Key extends keyof LiveWorkspaceState>(
    key: Key,
    change: (current: LiveWorkspaceState[Key]) => LiveWorkspaceState[Key],
  ) {
    const current = this.#state[key];
    const next = change(current);
    if (next === current) return;
    this.#state = { ...this.#state, [key]: next };
    if (key === "activityByServer" || key === "attentionItems" || key === "inputEscalationsByServer") {
      this.#pruneWaitReasonsCache();
    }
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
    const existingRecord = this.#state.typingByChannel[serverId]?.[channelId];
    const unchanged = existingRecord !== undefined && sameChannelTypingEntries(existingRecord.entries, entries);
    if (!unchanged) {
      const updatedAt = Date.now();
      this.update("typingByChannel", (current) => ({
        ...current,
        [serverId]: {
          ...current[serverId],
          [channelId]: { entries, updatedAt },
        },
      }));
    }
    const hasHumanTyping = entries.some((entry) => entry.kind === "member");
    if (hasHumanTyping) {
      const timer = setTimeout(() => {
        if (this.#typingTimers.get(timerKey) !== timer) return;
        this.#typingTimers.delete(timerKey);
        this.update("typingByChannel", (current) => {
          const serverMap = current[serverId];
          const record = serverMap?.[channelId];
          if (!record) return current;
          const remaining = record.entries.filter((entry) => entry.kind !== "member");
          if (remaining.length === record.entries.length) return current;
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

  /** Clears typing state, timers, and cached wait reasons for one server, such as on disconnect or server removal. */
  clearServerTyping(serverId: string) {
    this.#waitReasonsCache.delete(serverId);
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
    this.#waitReasonsCache.clear();
  }
}
