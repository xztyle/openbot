import { type ChannelSummary, channelKind, type WorkspaceSidebarPrefs } from "@openbot/contracts/ipc";
import { agentDmConversationId, type WorkspaceSidebarSnapshot } from "@openbot/team-client/workspace-sidebar-state";
import {
  computeSpaceUnreadCounts,
  type SpaceUnreadCountsResult,
  type WorkspaceSpacesSnapshot,
} from "@openbot/team-client/workspace-spaces-state";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useChannelList } from "@/features/channels/components/use-channels";
import { useUnreadAgentIds } from "@/features/workspace/components/use-live-workspace";
import {
  type MobileAgent,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileSpacesStore } from "@/features/workspace/model/workspace-spaces-store";

const NO_AGENT_IDS: readonly string[] = [];

interface ServerAgentIdsCacheEntry {
  isActive: boolean;
  source: readonly MobileAgent[];
  ids: readonly string[];
}

interface SpaceUnreadSummaryCacheEntry {
  spacesStore: MobileSpacesStore;
  spaces: WorkspaceSpacesSnapshot;
  channels: readonly ChannelSummary[];
  unreadAgentIds: readonly string[];
  sidebarPrefs: WorkspaceSidebarPrefs;
  serverAgentIds: readonly string[];
  result: SpaceUnreadCountsResult;
}

const serverAgentIdsCache = new Map<string, ServerAgentIdsCacheEntry>();
const spaceUnreadSummaryCache = new Map<string, SpaceUnreadSummaryCacheEntry>();

function getCachedServerAgentIds(serverId: string, isActive: boolean, list: readonly MobileAgent[]): readonly string[] {
  const cached = serverAgentIdsCache.get(serverId);
  if (cached && cached.isActive === isActive && cached.source === list) {
    return cached.ids;
  }
  const nextIds: string[] = [];
  for (const agent of list) {
    if (isActive || agent.serverId === serverId) {
      nextIds.push(agent.id);
    }
  }
  if (cached && cached.ids.length === nextIds.length && cached.ids.every((id, index) => id === nextIds[index])) {
    cached.isActive = isActive;
    cached.source = list;
    return cached.ids;
  }
  const ids = nextIds.length === 0 ? NO_AGENT_IDS : nextIds;
  serverAgentIdsCache.set(serverId, { isActive, source: list, ids });
  return ids;
}

function getCachedSpaceUnreadSummary(
  serverId: string,
  spacesStore: MobileSpacesStore,
  spaces: WorkspaceSpacesSnapshot,
  channels: readonly ChannelSummary[],
  unreadAgentIds: readonly string[],
  sidebarPrefs: WorkspaceSidebarPrefs,
  serverAgentIds: readonly string[],
): SpaceUnreadCountsResult {
  const cached = spaceUnreadSummaryCache.get(serverId);
  if (
    cached &&
    cached.spacesStore === spacesStore &&
    cached.spaces === spaces &&
    cached.channels === channels &&
    cached.unreadAgentIds === unreadAgentIds &&
    cached.sidebarPrefs === sidebarPrefs &&
    cached.serverAgentIds === serverAgentIds
  ) {
    return cached.result;
  }
  const controller = spacesStore.controller(serverId);
  const unreadSet = new Set(unreadAgentIds);
  const closedSet = new Set(sidebarPrefs.closed ?? []);
  const rows = [
    ...channels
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
    prefs: sidebarPrefs,
  });
  const result = cached && sameSpaceUnreadCounts(cached.result, next) ? cached.result : next;
  spaceUnreadSummaryCache.set(serverId, {
    spacesStore,
    spaces,
    channels,
    unreadAgentIds,
    sidebarPrefs,
    serverAgentIds,
    result,
  });
  return result;
}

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
  const serverAgentIds = useMobileWorkspaceSelector((workspace) => {
    const isActive = serverId === workspace.activeServer.id;
    const list = isActive ? workspace.activeAgents : workspace.agents;
    return getCachedServerAgentIds(serverId, isActive, list);
  });
  const spaces = useServerSpaces(serverId);
  const sidebar = useServerSidebar(serverId);
  const channels = useChannelList(serverId);
  const unreadAgentIds = useUnreadAgentIds();

  return useMemo(
    () =>
      getCachedSpaceUnreadSummary(
        serverId,
        spacesStore,
        spaces,
        channels,
        unreadAgentIds,
        sidebar.prefs,
        serverAgentIds,
      ),
    [channels, serverAgentIds, serverId, sidebar.prefs, spaces, spacesStore, unreadAgentIds],
  );
}
