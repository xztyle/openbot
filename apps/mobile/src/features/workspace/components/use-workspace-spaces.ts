import type { WorkspaceSidebarSnapshot } from "@openbot/team-client/workspace-sidebar-state";
import {
  computeSpaceUnreadCounts,
  type SpaceUnreadCountsResult,
  type WorkspaceSpacesSnapshot,
} from "@openbot/team-client/workspace-spaces-state";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useChannels } from "@/features/channels/components/use-channels";
import { useUnreadAgentIds } from "@/features/workspace/components/use-live-workspace";
import {
  type MobileWorkspaceContextValue,
  useMobileWorkspace,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";

const selectSpacesStore = (workspace: MobileWorkspaceContextValue) => workspace.spacesStore;
const selectSidebarStore = (workspace: MobileWorkspaceContextValue) => workspace.sidebarStore;

/** Subscribes to the workspace spaces snapshot for `serverId`. */
export function useServerSpaces(serverId: string): WorkspaceSpacesSnapshot {
  const spacesStore = useMobileWorkspaceSelector(selectSpacesStore);
  const subscribe = useCallback(
    (listener: () => void) => spacesStore.subscribe(serverId, listener),
    [spacesStore, serverId],
  );
  const getSnapshot = useCallback(() => spacesStore.get(serverId), [spacesStore, serverId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Subscribes to the synced workspace sidebar snapshot for `serverId`. */
export function useServerSidebar(serverId: string): WorkspaceSidebarSnapshot {
  const sidebarStore = useMobileWorkspaceSelector(selectSidebarStore);
  const subscribe = useCallback(
    (listener: () => void) => sidebarStore.subscribe(serverId, listener),
    [sidebarStore, serverId],
  );
  const getSnapshot = useCallback(() => sidebarStore.get(serverId), [sidebarStore, serverId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Computes per-space unread & mention counts plus "elsewhere" totals for `serverId`. */
export function useSpaceUnreadSummary(serverId: string): SpaceUnreadCountsResult {
  const { agents, spacesStore } = useMobileWorkspace();
  const spaces = useServerSpaces(serverId);
  const sidebar = useServerSidebar(serverId);
  const channelsState = useChannels(serverId);
  const unreadAgentIds = useUnreadAgentIds();

  return useMemo(() => {
    const controller = spacesStore.controller(serverId);
    const unreadSet = new Set(unreadAgentIds);
    const serverAgents = agents.filter((agent) => agent.serverId === serverId);
    const rows = [
      ...channelsState.channels
        .filter((channel) => !channel.archived)
        .map((channel) => ({
          id: channel.id,
          spaceId: controller.channelSpace(channel.id),
          unread: channel.unreadCount > 0,
          mentionCount: channel.kind === "dm" || channel.kind === "group" ? channel.unreadCount : 0,
        })),
      ...serverAgents.map((agent) => ({
        id: `agent:${agent.id}`,
        spaceId: controller.agentSpace(agent.id),
        unread: unreadSet.has(agent.id),
        mentionCount: 0,
      })),
    ];
    return computeSpaceUnreadCounts({
      rows,
      currentSpaceId: spaces.currentSpaceId,
      prefs: sidebar.prefs,
    });
  }, [agents, serverId, spacesStore, channelsState.channels, spaces, sidebar.prefs, unreadAgentIds]);
}
