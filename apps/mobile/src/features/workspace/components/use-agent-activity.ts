import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  type MobileWorkspaceContextValue,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileAgentWaitReason } from "@/features/workspace/model/agent-activity";
import { showsOnline } from "@/features/workspace/model/server-status";
import { selectLiveState } from "./use-live-workspace";

function selectServerOnline(workspace: MobileWorkspaceContextValue, serverId?: string): boolean {
  const id = serverId ?? workspace.activeServer.id;
  const server =
    id === workspace.activeServer.id ? workspace.activeServer : workspace.servers.find((item) => item.id === id);
  return showsOnline(server);
}

export function useAgentActivity(agentId: string, serverId?: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const resolvedServerId = useMobileWorkspaceSelector((workspace) => serverId ?? workspace.activeServer.id);
  const online = useMobileWorkspaceSelector((workspace) => selectServerOnline(workspace, serverId));
  const select = useCallback(
    () => (online ? liveState.get().activityByServer[resolvedServerId]?.[agentId] : undefined),
    [liveState, online, resolvedServerId, agentId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** What this agent waits on from the user (including Motion tickets and delegated requests), or undefined. */
export function useAgentWaitReason(agentId: string, serverId?: string): MobileAgentWaitReason | undefined {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const resolvedServerId = useMobileWorkspaceSelector((workspace) => serverId ?? workspace.activeServer.id);
  const online = useMobileWorkspaceSelector((workspace) => selectServerOnline(workspace, serverId));
  const select = useCallback(() => {
    if (!online || !agentId) return undefined;
    return liveState.waitReasons(resolvedServerId).get(agentId);
  }, [agentId, liveState, online, resolvedServerId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/**
 * The agents of `serverId` (or the active server) that wait for the user, including host-only
 * attention items (Motion tickets) and delegators waiting on teammate requests. Returns a sorted
 * key so unrelated activity does not re-render consumers.
 */
export function useWaitingAgentIds(serverId?: string): ReadonlySet<string> {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const resolvedServerId = useMobileWorkspaceSelector((workspace) => serverId ?? workspace.activeServer.id);
  const online = useMobileWorkspaceSelector((workspace) => selectServerOnline(workspace, serverId));
  const select = useCallback(() => {
    if (!online) return "";
    return liveState.waitingAgentKey(resolvedServerId);
  }, [liveState, online, resolvedServerId]);
  const key = useSyncExternalStore(liveState.subscribe, select);
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}
