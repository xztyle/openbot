import type {
  AgentAttentionItem,
  AgentInputEscalation,
  AgentStatus,
  BrowserTakeoverRequest,
  ChannelTypingEntry,
} from "@openbot/contracts/ipc";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { agentBrowserTab, agentBrowserTabs, type MobileBrowserTabs } from "@/features/browser/model/browser-tabs";
import {
  type MobileWorkspaceContextValue,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { HostRestartBannerState, MobileConversationError } from "@/features/workspace/model/live-workspace-store";
import type { PendingApproval } from "@/features/workspace/model/pending-approvals";

const NO_REQUESTS: BrowserTakeoverRequest[] = [];
const NO_APPROVALS: readonly PendingApproval[] = [];
const NO_ITEMS: readonly AgentAttentionItem[] = [];
const NO_ESCALATIONS: readonly AgentInputEscalation[] = [];
const NO_SERVER_ITEMS: Record<string, readonly AgentAttentionItem[]> = {};

/** The store does not change, so reading it does not render the component again. */
export function selectLiveState(workspace: MobileWorkspaceContextValue) {
  return workspace.liveState;
}

/** Re-renders only when this agent's unread state changes. */
export function useAgentUnread(agentId: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().unreadAgentIds.includes(agentId), [liveState, agentId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** The agents with unread messages, on every server. Re-renders only when that list changes. */
export function useUnreadAgentIds() {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().unreadAgentIds, [liveState]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** The browser takeovers this server waits on. Re-renders only when that list changes. */
export function useBrowserRequests(serverId: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().browserRequests[serverId] ?? NO_REQUESTS, [liveState, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/**
 * The browser tab this agent works in on its host, or null. `threadId` is the agent's thread, when the
 * phone knows it. Re-renders only when that tab changes.
 */
export function useAgentBrowserTab(
  serverId: string,
  agentId: string,
  preferredTabId?: string,
  threadId: string | null = null,
) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => agentBrowserTab(liveState.get().browserTabs[serverId], agentId, preferredTabId, threadId),
    [liveState, serverId, agentId, preferredTabId, threadId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** All of this agent's browser tabs on its host, oldest first. Re-renders only when the host's tab list changes. */
export function useAgentBrowserTabs(serverId: string, agentId: string, threadId: string | null = null) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    (): MobileBrowserTabs | undefined => liveState.get().browserTabs[serverId],
    [liveState, serverId],
  );
  const state = useSyncExternalStore(liveState.subscribe, select);
  return useMemo(() => agentBrowserTabs(state, agentId, threadId), [state, agentId, threadId]);
}

/** Whether the host's browser tab list has arrived. Re-renders only when that changes. */
export function useBrowserTabsLoaded(serverId: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().browserTabs[serverId] !== undefined, [liveState, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** The approvals this server waits on, in the order they arrived. Re-renders only when that list changes. */
export function useApprovalRequests(serverId: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().approvalRequests[serverId] ?? NO_APPROVALS, [liveState, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** The Needs you items of this server (chat cards and pinned cards). Re-renders only when that list changes. */
export function useAttentionItems(serverId: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().attentionItems[serverId] ?? NO_ITEMS, [liveState, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** The Needs you items of every server, by server. Re-renders only when one list changes. */
export function useAllAttentionItems() {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().attentionItems ?? NO_SERVER_ITEMS, [liveState]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Unacknowledged failed turn id for an agent, or undefined. */
export function useAgentFailedTurn(serverId: string, agentId: string): string | undefined {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => liveState.get().failedTurnsByServer[serverId]?.[agentId],
    [liveState, serverId, agentId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Host restart/update state reported for a server, or null. */
export function useHostRestart(serverId: string | undefined): HostRestartBannerState | null {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => (serverId ? (liveState.get().hostRestartByServer[serverId] ?? null) : null),
    [liveState, serverId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Provider status snapshot reported for a server, or undefined. */
export function useProviderStatus(serverId: string | undefined): AgentStatus | undefined {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => (serverId ? liveState.get().providerStatusByServer[serverId] : undefined),
    [liveState, serverId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Latest conversation error reported for an agent, or undefined. */
export function useConversationError(serverId: string, agentId: string): MobileConversationError | undefined {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => liveState.get().conversationErrorsByServer[serverId]?.[agentId],
    [liveState, serverId, agentId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Latest server-wide error, or null. */
export function useServerError(serverId: string | undefined): { message: string } | null {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => (serverId ? (liveState.get().serverErrorsByServer[serverId] ?? null) : null),
    [liveState, serverId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Escalations from teammates on this server. */
export function useInputEscalations(serverId: string): readonly AgentInputEscalation[] {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => liveState.get().inputEscalationsByServer[serverId] ?? NO_ESCALATIONS,
    [liveState, serverId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/**
 * Live `channel-typing` entries for one channel, or `undefined` when the host has not sent one yet.
 * Preserving `undefined` allows `resolveChannelAgentStates` to fall back to tasks and streaming replies.
 */
export function useChannelTyping(serverId: string, channelId: string): readonly ChannelTypingEntry[] | undefined {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(
    () => liveState.get().typingByChannel[serverId]?.[channelId]?.entries,
    [liveState, serverId, channelId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Monotonic revision counter bumped whenever `workspace-read-state-changed` arrives for this server. */
export function useWorkspaceReadRevision(serverId: string): number {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().workspaceReadRevision[serverId] ?? 0, [liveState, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/** Monotonic revision counter bumped whenever `workspace-saved-changed` arrives for this server. */
export function useWorkspaceSavedRevision(serverId: string): number {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const select = useCallback(() => liveState.get().workspaceSavedRevision[serverId] ?? 0, [liveState, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}
