import { channelKind } from "@openbot/contracts/ipc";
import { agentDmConversationId, type WorkspaceSidebarSnapshot } from "@openbot/team-client/workspace-sidebar-state";
import {
  computeSpaceUnreadCounts,
  type SpaceUnreadCountsResult,
  type WorkspaceSpacesSnapshot,
} from "@openbot/team-client/workspace-spaces-state";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useChannels } from "@/features/channels/components/use-channels";
import { useUnreadAgentIds } from "@/features/workspace/components/use-live-workspace";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";

const NO_AGENT_IDS: readonly string[] = [];

function sameSpaceUnreadCounts(left: SpaceUnreadCountsResult, right: SpaceUnreadCountsResult): boolean {
  if (left.elsewhereUnread !== right.elsewhereUnread || left.elsewhereMentions !== right.elsewhereMentions) {
    return false;
  }
  const leftKeys = Object.keys(left.bySpace);
  const rightKeys = Object.keys(right.bySpace);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    const a = left.bySpace[key];
    const b = right.bySpace[key];
    if (!a || !b || a.unread !== b.unread || a.mentions !== b.mentions) return false;
  }
  return true;
}

/** Subscribes to the workspace spaces snapshot for `serverId`. */
export function useServerSpaces(serverId: string): WorkspaceSpacesSnapshot {
  const { spacesStore } = useMobileWorkspaceActions();
  const subscribe = useCallback(
    (listener: () => void) => spacesStore.subscribe(serverId, listener),
    [spacesStore, serverId],
  );
  const getSnapshot = useCallback(() => spacesStore.get(serverId), [spacesStore, serverId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Subscribes to the synced workspace sidebar snapshot for `serverId`. */
export function useServerSidebar(serverId: string): WorkspaceSidebarSnapshot {
  const { sidebarStore } = useMobileWorkspaceActions();
  const subscribe = useCallback(
    (listener: () => void) => sidebarStore.subscribe(serverId, listener),
    [sidebarStore, serverId],
  );
  const getSnapshot = useCallback(() => sidebarStore.get(serverId), [sidebarStore, serverId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Computes per-space unread & mention counts plus "elsewhere" totals for `serverId`. */
export function useSpaceUnreadSummary(serverId: string): SpaceUnreadCountsResult {
  const { spacesStore } = useMobileWorkspaceActions();
  const serverAgentIdsKey = useMobileWorkspaceSelector((workspace) => {
    const isActive = serverId === workspace.activeServer.id;
    const list = isActive ? workspace.activeAgents : workspace.agents;
    let key = "";
    for (const agent of list) {
      if (isActive || agent.serverId === serverId) {
        key = key ? `${key}\n${agent.id}` : agent.id;
      }
    }
    return key;
  });
  const serverAgentIds = useMemo(
    () => (serverAgentIdsKey ? serverAgentIdsKey.split("\n") : NO_AGENT_IDS),
    [serverAgentIdsKey],
  );
  const spaces = useServerSpaces(serverId);
  const sidebar = useServerSidebar(serverId);
  const channelsState = useChannels(serverId);
  const unreadAgentIds = useUnreadAgentIds();
  const previousSummary = useRef<SpaceUnreadCountsResult | null>(null);

  return useMemo(() => {
    const controller = spacesStore.controller(serverId);
    const unreadSet = new Set(unreadAgentIds);
    const closedSet = new Set(sidebar.prefs.closed ?? []);
    const rows = [
      ...channelsState.channels
        .filter(
          (channel) =>
            !channel.archived &&
            !(channelKind(channel) !== "channel" && closedSet.has(channel.id) && channel.unreadCount === 0),
        )
        .map((channel) => ({
          id: channel.id,
          spaceId: controller.channelSpace(channel.id),
          unread: channel.unreadCount > 0,
          mentionCount: channelKind(channel) !== "channel" ? channel.unreadCount : 0,
        })),
      ...serverAgentIds
        .filter((agentId) => !closedSet.has(agentDmConversationId(agentId)) || unreadSet.has(agentId))
        .map((agentId) => ({
          id: agentDmConversationId(agentId),
          spaceId: controller.agentSpace(agentId),
          unread: unreadSet.has(agentId),
          mentionCount: 0,
        })),
    ];
    const next = computeSpaceUnreadCounts({
      rows,
      currentSpaceId: spaces.currentSpaceId,
      prefs: sidebar.prefs,
    });
    const previous = previousSummary.current;
    if (previous && sameSpaceUnreadCounts(previous, next)) return previous;
    previousSummary.current = next;
    return next;
  }, [channelsState.channels, serverAgentIds, serverId, sidebar.prefs, spaces, spacesStore, unreadAgentIds]);
}
