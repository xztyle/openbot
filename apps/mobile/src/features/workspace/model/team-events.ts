import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { type PlanLimits, withSignInUsage } from "@openbot/team-client/plan-limits";
import { reconcilePendingRequests } from "@openbot/team-client/runtime-attention";
import { type QueryClient, replaceEqualDeep } from "@tanstack/react-query";
import { decodeMobileBrowserTabs } from "@/features/browser/model/browser-tabs";
import type { LiveWorkspaceStore } from "./live-workspace-store";
import { reducePendingApprovals } from "./pending-approvals";
import { AGENT_SETTINGS_PARTS, type QueryScope, queryKeys } from "./query-keys";
import { applyMobileQueueEvent } from "./queue-cache";
import { applyTaskEvent } from "./task-cache";

export type WorkspaceTeamEvent = AgentEvent | TeamRealtimeEvent;

const agentRosterByClient = new WeakMap<QueryClient, Map<string, string>>();

function sameScopedRequest(
  item: { agentId: string; requestId: string | number },
  requestId: string | number,
  agentId?: string,
): boolean {
  return String(item.requestId) === String(requestId) && (!agentId || item.agentId === agentId);
}

/**
 * Updates pending approvals for `serverId`, keying live approval/resolved events on
 * `(agentId, requestId)` so concurrent requests from different agents never collide.
 */
export function applyApprovalEvent(liveState: LiveWorkspaceStore, serverId: string, event: WorkspaceTeamEvent): void {
  if (event.type === "approval") {
    liveState.update("approvalRequests", (current) => {
      const previous = current[serverId] ?? [];
      const next = replaceEqualDeep(previous, [
        ...previous.filter((item) => !sameScopedRequest(item, event.approval.requestId, event.approval.agentId)),
        event.approval,
      ]);
      return next === previous ? current : { ...current, [serverId]: next };
    });
    return;
  }
  if (event.type === "agent-input-resolved") {
    if (event.kind !== "approval") return;
    liveState.update("approvalRequests", (current) => {
      const previous = current[serverId];
      if (!previous?.length) return current;
      const next = previous.filter((item) => !sameScopedRequest(item, event.requestId, event.agentId));
      return next.length === previous.length ? current : { ...current, [serverId]: next };
    });
    return;
  }
  if (event.type === "runtime-snapshot" || event.type === "turn-completed") {
    liveState.update("approvalRequests", (current) => {
      const previous = current[serverId] ?? [];
      const next = reducePendingApprovals(previous, event);
      return next === previous ? current : { ...current, [serverId]: next };
    });
  }
}

/** The browser takeover requests and the browser tabs of a server that one host event changes. */
export function applyBrowserEvent(liveState: LiveWorkspaceStore, serverId: string, event: WorkspaceTeamEvent): void {
  if (event.type === "runtime-snapshot") {
    liveState.update("browserRequests", (current) => {
      const next = replaceEqualDeep(
        current[serverId],
        reconcilePendingRequests(
          current[serverId] ?? [],
          event.snapshot.pendingBrowserTakeovers,
          event.snapshot.attentionComplete,
        ),
      );
      return next === current[serverId] ? current : { ...current, [serverId]: next };
    });
  } else if (event.type === "browser-takeover-requested") {
    liveState.update("browserRequests", (current) => {
      const previous = current[serverId] ?? [];
      const next = replaceEqualDeep(previous, [
        ...previous.filter((item) => !sameScopedRequest(item, event.request.requestId, event.request.agentId)),
        event.request,
      ]);
      return next === previous ? current : { ...current, [serverId]: next };
    });
  } else if (event.type === "browser-takeover-resolved") {
    liveState.update("browserRequests", (current) => {
      const previous = current[serverId];
      if (!previous?.length) return current;
      const next = previous.filter((item) => !sameScopedRequest(item, event.requestId, event.agentId));
      return next.length === previous.length ? current : { ...current, [serverId]: next };
    });
  } else if (event.type === "browser-changed") {
    const tabs = decodeMobileBrowserTabs(event.tabs);
    liveState.update("browserTabs", (current) => {
      const next = replaceEqualDeep(current[serverId], { tabs, activeTabId: event.activeTabId });
      return next === current[serverId] ? current : { ...current, [serverId]: next };
    });
  }
}

function recordRosterChanged(
  queryClient: QueryClient,
  serverId: string,
  agents: readonly { id: string; name: string }[],
): boolean {
  let rosterMap = agentRosterByClient.get(queryClient);
  if (!rosterMap) {
    rosterMap = new Map();
    agentRosterByClient.set(queryClient, rosterMap);
  }
  const signature = agents
    .map((agent) => `${agent.id}\t${agent.name}`)
    .sort()
    .join("\n");
  const previous = rosterMap.get(serverId);
  rosterMap.set(serverId, signature);
  return previous !== undefined && previous !== signature;
}

/** Updates or invalidates the cached reads that one host event makes old. */
export function syncEventQueries(
  queryClient: QueryClient,
  scope: QueryScope,
  serverId: string,
  event: WorkspaceTeamEvent,
): void {
  if (event.type === "queue-changed" || event.type === "queue-invalidated") {
    applyMobileQueueEvent(queryClient, serverId, event);
  }
  applyTaskEvent(queryClient, scope, serverId, event);
  if (event.type === "usage-changed") {
    queryClient.setQueryData<PlanLimits>(queryKeys.planLimits(scope, serverId), (current) =>
      current ? { ...current, usage: withSignInUsage(current.usage, event.usage) } : current,
    );
    return;
  }
  if (event.type === "workspace-fleet-changed") {
    void queryClient.invalidateQueries({ queryKey: ["workspace-fleet", serverId] });
    return;
  }
  if (event.type === "workflows-changed") {
    void queryClient.invalidateQueries({ queryKey: ["workflows", serverId] });
    return;
  }
  if (event.type === "routine-flows-changed") {
    void queryClient.invalidateQueries({ queryKey: ["routine-flows", serverId, event.agentId] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.agentRecord(scope, serverId, event.agentId, "routines") });
    void queryClient.invalidateQueries({ queryKey: queryKeys.serverRoutines(scope, serverId) });
    return;
  }
  if (event.type === "agent-access-changed") {
    void queryClient.invalidateQueries({ queryKey: queryKeys.serverRoles(scope, serverId) });
    return;
  }
  if (
    event.type === "routines-changed" ||
    event.type === "channel-routines-changed" ||
    // A routine run ends as a turn: its slot changes from planned to its outcome.
    (event.type === "turn-completed" && event.origin === "routine")
  ) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.serverRoutines(scope, serverId) });
    // Webhook history: a host also sends a routine change when it ignores a request.
    void queryClient.invalidateQueries({ queryKey: queryKeys.routineWebhooks(serverId) });
  }
  if (
    event.type === "channels-changed" ||
    event.type === "channel-memories-changed" ||
    event.type === "channel-routines-changed"
  ) {
    const part =
      event.type === "channel-memories-changed"
        ? "memories"
        : event.type === "channel-routines-changed"
          ? "routines"
          : null;
    void queryClient.invalidateQueries({
      queryKey: part
        ? queryKeys.channelInfo(scope, serverId, event.channelId, part)
        : queryKeys.channelInfo(scope, serverId, event.channelId),
      // Message streaming also sends channels-changed. Only settings events need an immediate settings read.
      refetchType: event.type === "channels-changed" ? "none" : "active",
    });
    return;
  }
  if (event.type === "memories-changed") {
    void queryClient.invalidateQueries({ queryKey: queryKeys.agentRecord(scope, serverId, event.agentId, "memories") });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.agentRecord(scope, serverId, event.agentId, "memory-selection"),
    });
    return;
  }
  if (event.type === "routines-changed") {
    void queryClient.invalidateQueries({ queryKey: queryKeys.agentRecord(scope, serverId, event.agentId, "routines") });
    return;
  }
  if (event.type === "skills-changed") {
    void queryClient.invalidateQueries({
      queryKey: [...queryKeys.agentInfo(scope, serverId, event.agentId), "skills"],
    });
    return;
  }
  if (event.type === "turn-completed") {
    // Only usage and storage (plus routine runs when `origin === "routine"`) change when a turn ends;
    // avoid refetching `skills/list` and non-routine `routines` on every completed turn.
    void queryClient.invalidateQueries({
      queryKey: [...queryKeys.agentInfo(scope, serverId, event.agentId), "usage"],
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.agentRecord(scope, serverId, event.agentId, "storage") });
    if (event.origin === "routine") {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.agentRecord(scope, serverId, event.agentId, "routines"),
      });
    }
    return;
  }
  if (event.type === "agent-session-settings-changed") {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.agentInfo(scope, serverId, event.agentId),
      predicate: (query) => query.queryKey.at(-1) === "session-settings",
    });
    return;
  }
  if (event.type === "agents-changed") {
    // Every message delivery emits `agents-changed` to update preview/timestamp; only reload routines
    // when the agent roster (ids or names) actually changed.
    if (recordRosterChanged(queryClient, serverId, event.agents)) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.serverRoutines(scope, serverId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.routineWebhooks(serverId) });
    }
    // The host also sends this event when the roles change, and this client does not get `agent-access-changed`.
    void queryClient.invalidateQueries({ queryKey: queryKeys.serverRoles(scope, serverId) });
    // The admin and host settings and the provider account of an agent are not in the agent summary.
    // The host sends this event when one of them changes, so an open settings page reads them again.
    void queryClient.invalidateQueries({
      queryKey: queryKeys.agentInfo(scope, serverId),
      predicate: (query) => AGENT_SETTINGS_PARTS.includes(String(query.queryKey.at(-1))),
    });
  }
}
