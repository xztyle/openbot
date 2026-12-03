import { type ChannelSummary, channelKind, type WorkspaceSidebarPrefs } from "@openbot/contracts/ipc";
import { agentDmConversationId, type WorkspaceSidebarSnapshot } from "@openbot/team-client/workspace-sidebar-state";
import {
  computeSpaceUnreadCounts,
  type SpaceUnreadCountsResult,
  type WorkspaceSpacesSnapshot,
} from "@openbot/team-client/workspace-spaces-state";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannelList } from "@/features/channels/components/use-channels";
import { isChannelReader } from "@/features/channels/model/channel-reader";
import { useUnreadAgentIds } from "@/features/workspace/components/use-live-workspace";
import {
  type MobileAgent,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileSpacesStore } from "@/features/workspace/model/workspace-spaces-store";

const NO_AGENT_IDS: readonly string[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const MAX_CACHE_ENTRIES = 16;

const openedAgentIdsByServer = new Map<string, Set<string>>();
const openedAgentListeners = new Set<() => void>();
let openedAgentsVersion = 0;

/** Records that the reader opened an agent DM in this session so its row stays visible in Direct messages. */
export function markAgentDmOpened(serverId: string, agentId: string): void {
  if (!serverId || !agentId) return;
  let set = openedAgentIdsByServer.get(serverId);
  if (!set) {
    set = new Set<string>();
    openedAgentIdsByServer.set(serverId, set);
  }
  if (set.has(agentId)) return;
  set.add(agentId);
  openedAgentsVersion += 1;
  for (const listener of openedAgentListeners) listener();
}

function subscribeOpenedAgents(listener: () => void): () => void {
  openedAgentListeners.add(listener);
  return () => {
    openedAgentListeners.delete(listener);
  };
}

/** Subscribes to the set of agent ids whose DMs were opened on `serverId` during this session. */
export function useOpenedAgentIds(serverId: string): ReadonlySet<string> {
  const version = useSyncExternalStore(subscribeOpenedAgents, () => openedAgentsVersion);
  return useMemo(() => {
    void version;
    return openedAgentIdsByServer.get(serverId) ?? EMPTY_STRING_SET;
  }, [serverId, version]);
}

interface ServerAgentIdsCacheEntry {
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
  readerKey: string;
  result: SpaceUnreadCountsResult;
}

const serverAgentIdsCache = new Map<string, ServerAgentIdsCacheEntry>();
const spaceUnreadSummaryCache = new Map<string, SpaceUnreadSummaryCacheEntry>();

function setBounded<Key, Value>(cache: Map<Key, Value>, key: Key, value: Value): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function getCachedServerAgentIds(serverId: string, list: readonly MobileAgent[]): readonly string[] {
  const cached = serverAgentIdsCache.get(serverId);
  if (cached && cached.source === list) {
    return cached.ids;
  }
  const nextIds: string[] = [];
  for (const agent of list) {
    if (agent.serverId === serverId) {
      nextIds.push(agent.id);
    }
  }
  if (cached && cached.ids.length === nextIds.length && cached.ids.every((id, index) => id === nextIds[index])) {
    cached.source = list;
    return cached.ids;
  }
  const ids = nextIds.length === 0 ? NO_AGENT_IDS : nextIds;
  setBounded(serverAgentIdsCache, serverId, { source: list, ids });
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
  serverMembershipId: string | null,
  accountUserId: string | null,
  serverMemberId: string | null,
): SpaceUnreadCountsResult {
  const readerKey = `${serverMembershipId ?? ""}\0${accountUserId ?? ""}\0${serverMemberId ?? ""}`;
  const cached = spaceUnreadSummaryCache.get(serverId);
  if (
    cached &&
    cached.spacesStore === spacesStore &&
    cached.spaces === spaces &&
    cached.channels === channels &&
    cached.unreadAgentIds === unreadAgentIds &&
    cached.sidebarPrefs === sidebarPrefs &&
    cached.serverAgentIds === serverAgentIds &&
    cached.readerKey === readerKey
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
          isChannelReader(null, serverMembershipId, accountUserId, channel, serverMemberId) &&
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
  setBounded(spaceUnreadSummaryCache, serverId, {
    spacesStore,
    spaces,
    channels,
    unreadAgentIds,
    sidebarPrefs,
    serverAgentIds,
    readerKey,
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
  const { session } = useMobileSession();
  const serverAgentIds = useMobileWorkspaceSelector((workspace) => getCachedServerAgentIds(serverId, workspace.agents));
  const serverMembershipId = useMobileWorkspaceSelector((workspace) => {
    const server =
      serverId === workspace.activeServer.id
        ? workspace.activeServer
        : workspace.servers.find((candidate) => candidate.id === serverId);
    return server?.membershipId ?? null;
  });
  const serverMemberId = useMobileWorkspaceSelector((workspace) => {
    const server =
      serverId === workspace.activeServer.id
        ? workspace.activeServer
        : workspace.servers.find((candidate) => candidate.id === serverId);
    return server?.memberId ?? null;
  });
  const accountUserId = session?.user.id ?? null;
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
        serverMembershipId,
        accountUserId,
        serverMemberId,
      ),
    [
      accountUserId,
      channels,
      serverAgentIds,
      serverId,
      serverMemberId,
      serverMembershipId,
      sidebar.prefs,
      spaces,
      spacesStore,
      unreadAgentIds,
    ],
  );
}
