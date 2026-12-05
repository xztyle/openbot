import {
  channelKind,
  type WorkspaceActivity,
  type WorkspaceActivityItem,
  type WorkspaceSavedItem,
  type WorkspaceSavedState,
  type WorkspaceSearchHit,
  type WorkspaceThreadActivity,
} from "@openbot/contracts/ipc";
import {
  activityGroupKey,
  type ChannelDirectory,
  conversationName,
  soleAgentOf,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import * as Crypto from "expo-crypto";
import { router, useIsFocused, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Bookmark from "lucide-react-native/icons/bookmark";
import CheckCheck from "lucide-react-native/icons/check-check";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import FilePenLine from "lucide-react-native/icons/file-pen-line";
import Hash from "lucide-react-native/icons/hash";
import Inbox from "lucide-react-native/icons/inbox";
import MessageSquare from "lucide-react-native/icons/message-square";
import Send from "lucide-react-native/icons/send";
import SquarePen from "lucide-react-native/icons/square-pen";
import Trash2 from "lucide-react-native/icons/trash";
import WifiOff from "lucide-react-native/icons/wifi-off";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import {
  createChannelReaderMatcher,
  isChannelReader,
  localUserReaderId,
  resolveChannelReaderId,
} from "@/features/channels/model/channel-reader";
import { registerWorkspaceLinkBridge } from "@/features/links/model/incoming-links";
import { AgentDecisionsSection } from "@/features/needs-you/components/agent-decisions-section";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import {
  useUnreadAgentIds,
  useWorkspaceReadRevision,
  useWorkspaceSavedRevision,
} from "@/features/workspace/components/use-live-workspace";
import { useServerSidebar, useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { serverStatusLabel, showsOnline } from "@/features/workspace/model/server-status";
import { markAgentDmOpened } from "@/features/workspace/screens/workspace-chat-tab-screen";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { openAgentChat, openChannelChat, openChannelThread, pushGuarded } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import {
  mobileWorkspaceDraftsStore,
  mobileWorkspaceFrecencyStore,
  useWorkspaceDrafts,
} from "@/shared/lib/workspace-local-stores";

type InboxSection = "activity" | "unreads" | "threads" | "later" | "drafts" | "dms";
type ActivityFilter = "all" | "mention" | "reply" | "dm" | "reaction";
type DraftsFilter = "drafts" | "sent";

const INBOX_SECTIONS: readonly InboxSection[] = ["activity", "unreads", "threads", "later", "drafts", "dms"];
const ACTIVITY_FILTERS: readonly ActivityFilter[] = ["all", "mention", "reply", "dm", "reaction"];
const LATER_FILTERS: readonly WorkspaceSavedState[] = ["saved", "done"];
const DRAFTS_FILTERS: readonly DraftsFilter[] = ["drafts", "sent"];
const EMPTY_FOLLOWED: Record<string, boolean> = {};

function isInboxSection(value: string | undefined): value is InboxSection {
  return (
    value === "activity" ||
    value === "unreads" ||
    value === "threads" ||
    value === "later" ||
    value === "drafts" ||
    value === "dms"
  );
}

interface InboxListEntry {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  preview: string;
  timeLabel: string;
  unread: boolean;
  onPress: () => void;
  agentAvatar?: {
    id: string;
    serverId: string;
    seed: string;
    hue: Parameters<typeof BloubAvatarThumbnail>[0]["hue"];
  };
  kind: "activity" | "thread" | "saved" | "draft" | "sent" | "channel" | "agent";
  menuActions?: MenuAction[];
  onMenuAction?: (eventId: string) => void;
  onDelete?: () => void;
  deleteLabel?: string;
}

const InboxEntryRow = memo(function InboxEntryRow({
  item,
  muted,
  accent,
}: {
  item: InboxListEntry;
  muted: string;
  accent: string;
}) {
  return (
    <View className="flex-row items-center gap-2 px-4 py-3">
      <Pressable
        accessibilityRole="button"
        onPress={item.onPress}
        className="min-w-0 flex-1 flex-row items-center gap-3"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        {item.agentAvatar ? (
          <BloubAvatarThumbnail
            agentId={item.agentAvatar.id}
            serverId={item.agentAvatar.serverId}
            seed={item.agentAvatar.seed}
            hue={item.agentAvatar.hue}
            size={38}
          />
        ) : (
          <View className="size-10 items-center justify-center rounded-xl bg-control">
            {item.kind === "saved" ? (
              <Bookmark size={18} color={muted} strokeWidth={2} />
            ) : item.kind === "thread" ? (
              <MessageSquare size={18} color={muted} strokeWidth={2} />
            ) : item.kind === "draft" ? (
              <FilePenLine size={18} color={muted} strokeWidth={2} />
            ) : item.kind === "sent" ? (
              <Send size={18} color={muted} strokeWidth={2} />
            ) : (
              <Hash size={18} color={muted} strokeWidth={2} />
            )}
          </View>
        )}
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            {item.unread ? <View className="size-2 rounded-full bg-accent" /> : null}
            <Typography.Paragraph
              className="min-w-0 flex-1"
              weight={item.unread ? "semibold" : "medium"}
              numberOfLines={1}
              style={typeScale.body}
            >
              {item.title}
            </Typography.Paragraph>
            {item.badge ? (
              <View className="rounded-full bg-accent/15 px-2 py-0.5">
                <Typography.Paragraph weight="semibold" style={{ ...typeScale.caption, color: accent }}>
                  {item.badge}
                </Typography.Paragraph>
              </View>
            ) : null}
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {item.timeLabel}
            </Typography.Paragraph>
          </View>
          {item.subtitle ? (
            <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.small}>
              {item.subtitle}
            </Typography.Paragraph>
          ) : null}
          <Typography.Paragraph className="text-text-secondary" numberOfLines={2} style={typeScale.preview}>
            {item.preview}
          </Typography.Paragraph>
        </View>
      </Pressable>

      {item.onDelete ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.deleteLabel}
          hitSlop={8}
          onPress={item.onDelete}
          className="size-9 items-center justify-center rounded-full"
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <Trash2 size={16} color={muted} strokeWidth={2} />
        </Pressable>
      ) : null}

      {item.menuActions && item.menuActions.length > 0 && item.onMenuAction ? (
        <MenuView
          actions={item.menuActions}
          onPressAction={({ nativeEvent }) => item.onMenuAction?.(nativeEvent.event)}
        >
          <View className="size-9 items-center justify-center rounded-full">
            <Ellipsis size={18} color={muted} strokeWidth={2} />
          </View>
        </MenuView>
      ) : null}
    </View>
  );
});

/**
 * Full Inbox tab: unified screen for Activity, Unreads, Threads, Later, Drafts & sent, and DMs
 * backed by `channelsApi`, local drafts store, and live unread state.
 */
export function InboxTabScreen() {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const [mutedColorValue, accentColorValue, accentForegroundColorValue] = useThemeColor([
    "muted",
    "accent",
    "accent-foreground",
  ]);
  const muted = String(mutedColorValue);
  const accent = String(accentColorValue);
  const accentForeground = String(accentForegroundColorValue);
  const params = useLocalSearchParams<{ section?: string }>();
  const workspace = useMobileWorkspaceReader();
  const { session } = useMobileSession();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const hasSelectedServer = useMobileWorkspaceSelector((current) => current.servers.length > 0);
  const serverDirectoryState = useMobileWorkspaceSelector((current) => current.serverDirectoryState);
  const serverDirectoryError = useMobileWorkspaceSelector((current) => current.serverDirectoryError);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const spaces = useServerSpaces(activeServer.id);
  const sidebar = useServerSidebar(activeServer.id);
  const channelsState = useChannels(activeServer.id);
  const { activeMembers } = useServerMembers(activeServer.id);
  const unreadAgentIds = useUnreadAgentIds();

  const serverId = activeServer.id;
  const readerId = resolveChannelReaderId(activeServer.membershipId, session?.user.id, activeServer.memberId);
  const isReader = useMemo(
    () => createChannelReaderMatcher(activeServer.membershipId, session?.user.id, activeServer.memberId),
    [activeServer.memberId, activeServer.membershipId, session?.user.id],
  );
  const readerAuthorIds = useMemo(() => {
    const ids = new Set<string>();
    if (readerId) ids.add(readerId);
    if (activeServer.memberId) ids.add(activeServer.memberId);
    if (activeServer.membershipId) ids.add(activeServer.membershipId);
    const localId = localUserReaderId(session?.user.id);
    if (localId) ids.add(localId);
    return [...ids];
  }, [activeServer.memberId, activeServer.membershipId, readerId, session?.user.id]);
  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const directory = useMemo<ChannelDirectory>(() => {
    const people = (activeMembers ?? []).map((member) => ({
      id: member.membershipId,
      name: workspacePersonName({ name: member.name, email: member.email }),
      avatarUrl: member.avatarUrl ?? null,
      role: member.role,
    }));
    const readerName =
      workspacePersonName({ name: session?.user.name, email: session?.user.email }) ||
      people.find((person) => isReader(person.id))?.name ||
      "";
    return {
      agents: serverAgents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        avatarUrl: agent.avatarUrl ?? null,
        avatarSeed: agent.avatarSeed,
        avatarHue: agent.avatarHue,
        sleepingSince: agent.sleepingSince ?? null,
      })),
      people,
      isReader,
      reader: { id: readerId, name: readerName, avatarUrl: session?.user.avatarUrl ?? null },
    };
  }, [
    activeMembers,
    isReader,
    readerId,
    serverAgents,
    session?.user.avatarUrl,
    session?.user.email,
    session?.user.name,
  ]);
  const online = showsOnline(activeServer);
  const directoryError = serverDirectoryState === "error" && !hasSelectedServer;
  const forkHost = useIsForkHost(serverId);
  const readRevision = useWorkspaceReadRevision(serverId);
  const savedRevision = useWorkspaceSavedRevision(serverId);
  const drafts = useWorkspaceDrafts(serverId);
  const activeServerIdRef = useRef(serverId);
  activeServerIdRef.current = serverId;

  const requestedSection = Array.isArray(params.section) ? params.section[0] : params.section;
  const [section, setSection] = useState<InboxSection>(() =>
    isInboxSection(requestedSection) ? requestedSection : "activity",
  );
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");
  const [laterFilter, setLaterFilter] = useState<WorkspaceSavedState>("saved");
  const [draftsFilter, setDraftsFilter] = useState<DraftsFilter>("drafts");

  const [activityState, setActivityState] = useState<{ serverId: string; data: WorkspaceActivity | null }>({
    serverId,
    data: null,
  });
  const [savedState, setSavedState] = useState<{
    serverId: string;
    filter: WorkspaceSavedState;
    items: WorkspaceSavedItem[] | null;
  }>({ serverId, filter: laterFilter, items: null });
  const [savedOpenState, setSavedOpenState] = useState<{ serverId: string; items: WorkspaceSavedItem[] }>({
    serverId,
    items: [],
  });
  const [sentState, setSentState] = useState<{
    serverId: string;
    spaceId: string | undefined;
    hits: WorkspaceSearchHit[] | null;
  }>({ serverId, spaceId: undefined, hits: null });
  const [followedOverridesState, setFollowedOverridesState] = useState<{
    serverId: string;
    map: Record<string, boolean>;
  }>({ serverId, map: {} });
  const [errorBySection, setErrorBySection] = useState<{
    serverId: string;
    activity: string | null;
    saved: string | null;
    sent: string | null;
  }>({ serverId, activity: null, saved: null, sent: null });

  const [loadingActivity, setLoadingActivity] = useState(false);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [loadingSent, setLoadingSent] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const activitySeqRef = useRef(0);
  const savedSeqRef = useRef(0);
  const savedOpenSeqRef = useRef(0);
  const sentSeqRef = useRef(0);

  const currentSpaceId = spaces.available ? spaces.currentSpaceId : undefined;
  const activity = activityState.serverId === serverId ? activityState.data : null;
  const savedLoaded =
    savedState.serverId === serverId && savedState.filter === laterFilter && savedState.items !== null;
  const savedItems = savedLoaded && savedState.items ? savedState.items : [];
  const savedOpenItems = savedOpenState.serverId === serverId ? savedOpenState.items : [];
  const sentLoaded = sentState.serverId === serverId && sentState.spaceId === currentSpaceId && sentState.hits !== null;
  const sentHits = sentLoaded && sentState.hits ? sentState.hits : [];
  const followedOverrides = followedOverridesState.serverId === serverId ? followedOverridesState.map : EMPTY_FOLLOWED;
  const activeSectionLoading =
    section === "activity" || section === "threads"
      ? loadingActivity
      : section === "later"
        ? loadingSaved
        : section === "drafts" && draftsFilter === "sent"
          ? loadingSent
          : false;
  const error =
    errorBySection.serverId !== serverId
      ? null
      : section === "activity" || section === "threads"
        ? errorBySection.activity
        : section === "later"
          ? errorBySection.saved
          : section === "drafts" && draftsFilter === "sent"
            ? errorBySection.sent
            : null;

  useEffect(() => registerWorkspaceLinkBridge(workspace), [workspace]);

  useEffect(() => {
    if (!isInboxSection(requestedSection)) return;
    setSection(requestedSection);
    router.setParams({ section: undefined });
  }, [requestedSection]);

  const channelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel])),
    [channelsState.channels],
  );
  const agentsById = useMemo(() => new Map(activeAgents.map((agent) => [agent.id, agent])), [activeAgents]);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const unreadAgentSet = useMemo(() => new Set(unreadAgentIds), [unreadAgentIds]);
  const mutedSet = useMemo(
    () => new Set([...sidebar.prefs.muted, ...(sidebar.prefs.notifyNothing ?? [])]),
    [sidebar.prefs.muted, sidebar.prefs.notifyNothing],
  );

  const loadActivity = useCallback(async () => {
    if (!online || !forkHost) return;
    const seq = ++activitySeqRef.current;
    setLoadingActivity(true);
    setErrorBySection((current) =>
      current.serverId === serverId
        ? { ...current, activity: null }
        : { serverId, activity: null, saved: null, sent: null },
    );
    try {
      const value = await workspace().channelsApi(serverId).workspaceActivity({ limit: 80 });
      if (seq !== activitySeqRef.current || activeServerIdRef.current !== serverId) return;
      setActivityState({ serverId, data: value });
      setFollowedOverridesState({ serverId, map: {} });
    } catch (reason: unknown) {
      if (seq !== activitySeqRef.current || activeServerIdRef.current !== serverId) return;
      setErrorBySection((current) =>
        current.serverId === serverId
          ? { ...current, activity: errorMessage(reason, t("workspace.activity.loadFailed")) }
          : { serverId, activity: errorMessage(reason, t("workspace.activity.loadFailed")), saved: null, sent: null },
      );
    } finally {
      if (seq === activitySeqRef.current) setLoadingActivity(false);
    }
  }, [errorMessage, forkHost, online, serverId, t, workspace]);

  const loadSavedOpen = useCallback(async () => {
    if (!online || !forkHost) return;
    const seq = ++savedOpenSeqRef.current;
    try {
      const result = await workspace().channelsApi(serverId).workspaceSaved({ state: "saved", limit: 50 });
      if (seq !== savedOpenSeqRef.current || activeServerIdRef.current !== serverId) return;
      setSavedOpenState({ serverId, items: result.items });
    } catch {
      // Badge count keeps its last confirmed value on background refresh failure.
    }
  }, [forkHost, online, serverId, workspace]);

  const loadSaved = useCallback(async () => {
    if (!online || !forkHost) return;
    const seq = ++savedSeqRef.current;
    const targetFilter = laterFilter;
    setLoadingSaved(true);
    setErrorBySection((current) =>
      current.serverId === serverId
        ? { ...current, saved: null }
        : { serverId, activity: null, saved: null, sent: null },
    );
    try {
      const result = await workspace().channelsApi(serverId).workspaceSaved({ state: targetFilter, limit: 50 });
      if (seq !== savedSeqRef.current || activeServerIdRef.current !== serverId) return;
      setSavedState({ serverId, filter: targetFilter, items: result.items });
      if (targetFilter === "saved") {
        setSavedOpenState({ serverId, items: result.items });
      }
    } catch (reason: unknown) {
      if (seq !== savedSeqRef.current || activeServerIdRef.current !== serverId) return;
      setErrorBySection((current) =>
        current.serverId === serverId
          ? { ...current, saved: errorMessage(reason, t("workspace.later.loadFailed")) }
          : { serverId, activity: null, saved: errorMessage(reason, t("workspace.later.loadFailed")), sent: null },
      );
    } finally {
      if (seq === savedSeqRef.current) setLoadingSaved(false);
    }
  }, [errorMessage, forkHost, laterFilter, online, serverId, t, workspace]);

  const loadSent = useCallback(async () => {
    if (!online || !forkHost || readerAuthorIds.length === 0) return;
    const seq = ++sentSeqRef.current;
    const targetSpaceId = currentSpaceId;
    setLoadingSent(true);
    setErrorBySection((current) =>
      current.serverId === serverId
        ? { ...current, sent: null }
        : { serverId, activity: null, saved: null, sent: null },
    );
    try {
      const result = await workspace()
        .channelsApi(serverId)
        .workspaceSearch({
          query: "",
          authorIds: readerAuthorIds,
          ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
          sort: "recent",
          limit: 30,
        });
      if (seq !== sentSeqRef.current || activeServerIdRef.current !== serverId) return;
      setSentState({ serverId, spaceId: targetSpaceId, hits: result.hits });
    } catch (reason: unknown) {
      if (seq !== sentSeqRef.current || activeServerIdRef.current !== serverId) return;
      setErrorBySection((current) =>
        current.serverId === serverId
          ? { ...current, sent: errorMessage(reason, t("workspace.drafts.sentFailed")) }
          : { serverId, activity: null, saved: null, sent: errorMessage(reason, t("workspace.drafts.sentFailed")) },
      );
    } finally {
      if (seq === sentSeqRef.current) setLoadingSent(false);
    }
  }, [currentSpaceId, errorMessage, forkHost, online, readerAuthorIds, serverId, t, workspace]);

  const retryConnection = useCallback(() => {
    void haptics.impact("soft");
    if (hasSelectedServer) {
      return workspace()
        .refreshServer(serverId)
        .catch(() => undefined);
    }
    return workspace()
      .refreshServers()
      .catch(() => undefined);
  }, [hasSelectedServer, serverId, workspace]);

  const loadRemote = useCallback(async () => {
    if (!online || !forkHost) return;
    const shouldLoadSent = section === "drafts" && draftsFilter === "sent" && readerAuthorIds.length > 0;
    await Promise.allSettled([
      loadActivity(),
      loadSaved(),
      ...(laterFilter !== "saved" ? [loadSavedOpen()] : []),
      ...(shouldLoadSent ? [loadSent()] : []),
    ]);
  }, [
    draftsFilter,
    forkHost,
    laterFilter,
    loadActivity,
    loadSaved,
    loadSavedOpen,
    loadSent,
    online,
    readerAuthorIds.length,
    section,
  ]);

  const handleRefresh = useCallback(async () => {
    setManualRefreshing(true);
    try {
      if (!online) {
        await (hasSelectedServer ? workspace().refreshServer(serverId) : workspace().refreshServers()).catch(
          () => undefined,
        );
        return;
      }
      setRefreshToken((token) => token + 1);
      await loadRemote();
    } finally {
      setManualRefreshing(false);
    }
  }, [hasSelectedServer, loadRemote, online, serverId, workspace]);

  // Only fetch activity/saved while Inbox is focused; do not refetch on space switches.
  useEffect(() => {
    if (!isFocused || !online || !forkHost) return;
    void readRevision;
    void loadActivity();
  }, [forkHost, isFocused, loadActivity, online, readRevision]);

  useEffect(() => {
    if (!isFocused || !online || !forkHost) return;
    void savedRevision;
    void loadSaved();
    if (laterFilter !== "saved") void loadSavedOpen();
  }, [forkHost, isFocused, laterFilter, loadSaved, loadSavedOpen, online, savedRevision]);

  useEffect(() => {
    if (!isFocused || !online || !forkHost) return;
    if (section !== "drafts" || draftsFilter !== "sent" || readerAuthorIds.length === 0) return;
    void loadSent();
  }, [draftsFilter, forkHost, isFocused, loadSent, online, readerAuthorIds.length, section]);

  const markChannelRead = useCallback(
    async (channelId: string) => {
      const ws = workspace();
      const page = await ws.channelsApi(serverId).readChannel({ channelId });
      await ws.channelStore.command(serverId, {
        type: "read",
        operationId: Crypto.randomUUID(),
        channelId,
        throughSequence: page.throughSequence,
      });
    },
    [serverId, workspace],
  );

  const markThreadRead = useCallback(
    async (channelId: string, threadRootId: string) => {
      const api = workspace().channelsApi(serverId);
      const page = await api.readChannel({ channelId, threadRootId });
      await api.workspaceReadThread({
        operationId: Crypto.randomUUID(),
        channelId,
        threadRootId,
        throughSequence: page.throughSequence,
      });
    },
    [serverId, workspace],
  );

  const markThreadReadOptimistic = useCallback(
    (channelId: string, threadRootId: string) => {
      setActivityState((current) => {
        if (current.serverId !== serverId || !current.data) return current;
        return {
          serverId,
          data: {
            ...current.data,
            items: current.data.items.map((candidate) =>
              candidate.channelId === channelId && candidate.threadRootId === threadRootId
                ? { ...candidate, unread: false }
                : candidate,
            ),
            threads: current.data.threads.map((thread) =>
              thread.channelId === channelId && thread.rootId === threadRootId ? { ...thread, unreadCount: 0 } : thread,
            ),
          },
        };
      });
      void markThreadRead(channelId, threadRootId).catch(() => undefined);
    },
    [markThreadRead, serverId],
  );

  const markActivityItemReadOptimistic = useCallback(
    (item: WorkspaceActivityItem) => {
      if (!item.unread) return;
      setActivityState((current) => {
        if (current.serverId !== serverId || !current.data) return current;
        return {
          serverId,
          data: {
            ...current.data,
            items: current.data.items.map((candidate) =>
              candidate.channelId === item.channelId &&
              (item.threadRootId ? candidate.threadRootId === item.threadRootId : true)
                ? { ...candidate, unread: false }
                : candidate,
            ),
            threads: item.threadRootId
              ? current.data.threads.map((thread) =>
                  thread.channelId === item.channelId && thread.rootId === item.threadRootId
                    ? { ...thread, unreadCount: 0 }
                    : thread,
                )
              : current.data.threads,
          },
        };
      });
      if (item.threadRootId) {
        void markThreadRead(item.channelId, item.threadRootId).catch(() => undefined);
      } else {
        void markChannelRead(item.channelId)
          .then(() => workspace().channelStore.refresh(serverId))
          .catch(() => undefined);
      }
    },
    [markChannelRead, markThreadRead, serverId, workspace],
  );

  const handleToggleFollowThread = useCallback(
    (thread: WorkspaceThreadActivity, nextFollowed: boolean) => {
      const key = `${thread.channelId}:${thread.rootId}`;
      const previous = followedOverrides[key] ?? true;
      setFollowedOverridesState((current) => ({
        serverId,
        map: { ...(current.serverId === serverId ? current.map : {}), [key]: nextFollowed },
      }));
      void haptics.selection();
      void workspace()
        .channelsApi(serverId)
        .workspaceFollowThread({
          operationId: Crypto.randomUUID(),
          channelId: thread.channelId,
          threadRootId: thread.rootId,
          followed: nextFollowed,
        })
        .then(() => {
          void loadActivity();
        })
        .catch((cause: unknown) => {
          setFollowedOverridesState((current) => ({
            serverId,
            map: { ...(current.serverId === serverId ? current.map : {}), [key]: previous },
          }));
          void haptics.notification("error");
          const text = currentText();
          showFailureAlert(
            cause,
            "settings",
            text.t("workspace.message.actionFailed"),
            text.errorMessage(cause, text.t("workspace.message.actionFailed")),
          );
        });
    },
    [followedOverrides, loadActivity, serverId, workspace],
  );

  const handleSetSavedState = useCallback(
    (item: WorkspaceSavedItem, nextState: WorkspaceSavedState | null) => {
      void haptics.impact("soft");
      const targetFilter = laterFilter;
      const previous = savedItems;
      const previousOpen = savedOpenItems;
      setSavedState((current) =>
        current.serverId === serverId && current.filter === targetFilter && current.items !== null
          ? {
              serverId,
              filter: targetFilter,
              items: current.items.filter(
                (candidate) => !(candidate.channelId === item.channelId && candidate.messageId === item.messageId),
              ),
            }
          : current,
      );
      setSavedOpenState((current) => {
        if (current.serverId !== serverId) return current;
        const without = current.items.filter(
          (candidate) => !(candidate.channelId === item.channelId && candidate.messageId === item.messageId),
        );
        return {
          serverId,
          items: nextState === "saved" ? [{ ...item, state: "saved" }, ...without] : without,
        };
      });
      void workspace()
        .channelsApi(serverId)
        .workspaceSetSaved({
          operationId: Crypto.randomUUID(),
          channelId: item.channelId,
          messageId: item.messageId,
          state: nextState,
        })
        .then(() => {
          void haptics.notification("success");
        })
        .catch((cause: unknown) => {
          if (activeServerIdRef.current === serverId) {
            setSavedState({ serverId, filter: targetFilter, items: previous });
            setSavedOpenState({ serverId, items: previousOpen });
          }
          void haptics.notification("error");
          const text = currentText();
          showFailureAlert(
            cause,
            "settings",
            text.t("workspace.later.failed"),
            text.errorMessage(cause, text.t("workspace.later.failed")),
          );
        });
    },
    [laterFilter, savedItems, savedOpenItems, serverId, workspace],
  );

  const unreadChannelsInSpace = useMemo(
    () =>
      channelsState.channels.filter(
        (channel) =>
          !channel.archived &&
          channel.unreadCount > 0 &&
          !mutedSet.has(channel.id) &&
          isChannelReader(directory, activeServer.membershipId, session?.user.id, channel, activeServer.memberId) &&
          membership.channelInCurrent(channel.id),
      ),
    [
      activeServer.memberId,
      activeServer.membershipId,
      channelsState.channels,
      directory,
      membership,
      mutedSet,
      session?.user.id,
    ],
  );

  const unreadAgentsInSpace = useMemo(
    () =>
      activeAgents.filter(
        (agent) =>
          unreadAgentSet.has(agent.id) &&
          !mutedSet.has(agentDmConversationId(agent.id)) &&
          membership.agentInCurrent(agent.id),
      ),
    [activeAgents, membership, mutedSet, unreadAgentSet],
  );

  const unreadThreadsInSpace = useMemo(
    () =>
      (activity?.threads ?? []).filter(
        (thread) =>
          thread.unreadCount > 0 && !mutedSet.has(thread.channelId) && membership.channelInCurrent(thread.channelId),
      ),
    [activity?.threads, membership, mutedSet],
  );

  const sectionCounts = useMemo<Record<InboxSection, number>>(() => {
    const activityUnreadGroups = new Set<string>();
    for (const item of activity?.items ?? []) {
      if (!item.unread || mutedSet.has(item.channelId) || !membership.channelInCurrent(item.channelId)) continue;
      activityUnreadGroups.add(activityGroupKey(item));
    }
    const activityUnread = activityUnreadGroups.size;
    const unreadsCount = unreadAgentsInSpace.length + unreadChannelsInSpace.length + unreadThreadsInSpace.length;
    const threadsUnread = unreadThreadsInSpace.length;
    const laterCount = savedOpenItems.filter((item) => membership.channelInCurrent(item.channelId)).length;
    const draftsCount = drafts.filter((draft) =>
      draft.kind === "agent" ? membership.agentInCurrent(draft.targetId) : membership.channelInCurrent(draft.targetId),
    ).length;
    const dmChannelsUnread = unreadChannelsInSpace.filter((channel) => channelKind(channel) !== "channel").length;
    const dmsUnread = unreadAgentsInSpace.length + dmChannelsUnread;
    return {
      activity: activityUnread,
      unreads: unreadsCount,
      threads: threadsUnread,
      later: laterCount,
      drafts: draftsCount,
      dms: dmsUnread,
    };
  }, [
    activity?.items,
    drafts,
    membership,
    mutedSet,
    savedOpenItems,
    unreadAgentsInSpace.length,
    unreadChannelsInSpace,
    unreadThreadsInSpace.length,
  ]);

  const handleMarkAllUnreadsRead = useCallback(async () => {
    if (markingAllRead || !online) return;
    const hasWork =
      unreadAgentsInSpace.length > 0 || unreadChannelsInSpace.length > 0 || unreadThreadsInSpace.length > 0;
    if (!hasWork) return;
    void haptics.impact("soft");
    setMarkingAllRead(true);
    try {
      const ws = workspace();
      for (const agent of unreadAgentsInSpace) {
        ws.markAgentRead(agent.id, undefined, serverId);
      }
      const results = await Promise.allSettled([
        ...unreadChannelsInSpace.map((channel) => markChannelRead(channel.id)),
        ...unreadThreadsInSpace.map((thread) => markThreadRead(thread.channelId, thread.rootId)),
      ]);
      await ws.channelStore.refresh(serverId);
      await loadRemote();
      if (results.some((result) => result.status === "rejected")) {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(
          results.find((result) => result.status === "rejected")?.reason,
          "settings",
          text.t("workspace.unreads.markFailed"),
          text.t("workspace.unreads.markFailed"),
        );
      } else {
        void haptics.notification("success");
      }
    } catch (cause: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        cause,
        "settings",
        text.t("workspace.unreads.markFailed"),
        text.errorMessage(cause, text.t("workspace.unreads.markFailed")),
      );
    } finally {
      setMarkingAllRead(false);
    }
  }, [
    loadRemote,
    markChannelRead,
    markThreadRead,
    markingAllRead,
    online,
    serverId,
    unreadAgentsInSpace,
    unreadChannelsInSpace,
    unreadThreadsInSpace,
    workspace,
  ]);

  const sectionLabel = (key: InboxSection): string => {
    switch (key) {
      case "activity":
        return t("workspace.view.activity");
      case "unreads":
        return t("workspace.view.unreads");
      case "threads":
        return t("workspace.view.threads");
      case "later":
        return t("workspace.view.later");
      case "drafts":
        return t("workspace.view.drafts");
      case "dms":
        return t("workspace.view.dms");
    }
  };

  const activityFilterLabel = (key: ActivityFilter): string => {
    switch (key) {
      case "all":
        return t("workspace.activity.all");
      case "mention":
        return t("workspace.activity.mentions");
      case "reply":
        return t("workspace.activity.threads");
      case "dm":
        return t("workspace.activity.dms");
      case "reaction":
        return t("workspace.composer.emoji");
    }
  };

  const activityTitle = useCallback(
    (item: WorkspaceActivityItem, count: number): string => {
      if (item.kind === "mention") return t("workspace.activity.mention", { name: item.actor.name });
      if (item.kind === "reply") {
        return count > 1
          ? t("workspace.activity.replies", { name: item.actor.name, count })
          : t("workspace.activity.reply", { name: item.actor.name });
      }
      if (item.kind === "reaction") {
        return t("workspace.activity.reaction", { name: item.actor.name, emoji: item.emoji ?? "" });
      }
      return t("workspace.activity.dm", { name: item.actor.name });
    },
    [t],
  );

  const channelDisplayName = useCallback(
    (channelId: string): string | undefined => {
      const channel = channelsById.get(channelId);
      if (!channel) return undefined;
      return channelKind(channel) === "channel" ? `#${channel.name}` : conversationName(directory, channel);
    },
    [channelsById, directory],
  );

  const entries = useMemo<InboxListEntry[]>(() => {
    if (section === "activity") {
      const byKey = new Map<string, { item: WorkspaceActivityItem; count: number; unread: boolean }>();
      for (const item of activity?.items ?? []) {
        if (!membership.channelInCurrent(item.channelId)) continue;
        if (activityFilter !== "all" && item.kind !== activityFilter) continue;
        const itemUnread = item.unread && !mutedSet.has(item.channelId);
        const key = activityGroupKey(item);
        const existing = byKey.get(key);
        if (!existing) {
          byKey.set(key, { item, count: 1, unread: itemUnread });
        } else {
          existing.count += 1;
          existing.unread ||= itemUnread;
          if (Date.parse(item.at) > Date.parse(existing.item.at)) existing.item = item;
        }
      }
      return [...byKey.values()].map(({ item, count, unread }) => {
        const channel = channelsById.get(item.channelId);
        return {
          id: item.id,
          title: activityTitle(item, count),
          subtitle: channel
            ? channelKind(channel) === "channel"
              ? t("workspace.activity.in", { channel: channel.name })
              : t("workspace.activity.directMessage")
            : undefined,
          preview: item.preview,
          timeLabel: formatUpdatedAt(item.at, format),
          unread,
          kind: "activity",
          onPress: () => {
            void haptics.impact("soft");
            markActivityItemReadOptimistic(item);
            if (channel && channelKind(channel) !== "channel") {
              workspace().sidebarStore.reopenDm(serverId, item.channelId);
            }
            mobileWorkspaceFrecencyStore.record(item.channelId);
            if (item.threadRootId) {
              openChannelThread(item.channelId, item.threadRootId, serverId, { messageId: item.messageId });
            } else {
              openChannelChat(item.channelId, serverId, { messageId: item.messageId });
            }
          },
        };
      });
    }

    if (section === "unreads") {
      const unreadAgents: InboxListEntry[] = unreadAgentsInSpace.map((agent) => {
        const actions: MenuAction[] = [{ id: "mark-read", title: t("workspace.unreads.markRead") }];
        return {
          id: `ag:${agent.id}`,
          title: agent.name,
          preview: agent.preview,
          timeLabel: agent.updatedLabel,
          unread: true,
          kind: "agent",
          agentAvatar: { id: agent.id, serverId: agent.serverId, seed: agent.avatarSeed, hue: agent.avatarHue },
          menuActions: actions,
          onMenuAction: (eventId) => {
            if (eventId === "mark-read") {
              void haptics.selection();
              workspace().markAgentRead(agent.id, undefined, serverId);
            }
          },
          onPress: () => {
            void haptics.impact("soft");
            const conversationId = agentDmConversationId(agent.id);
            workspace().sidebarStore.reopenDm(serverId, conversationId);
            markAgentDmOpened(serverId, agent.id);
            mobileWorkspaceFrecencyStore.record(conversationId);
            openAgentChat(agent.id);
          },
        };
      });

      const unreadChannels: InboxListEntry[] = unreadChannelsInSpace.map((channel) => {
        const actions: MenuAction[] = [{ id: "mark-read", title: t("workspace.unreads.markRead") }];
        return {
          id: `ch:${channel.id}`,
          title: channelKind(channel) === "channel" ? `#${channel.name}` : conversationName(directory, channel),
          badge: t("workspace.unreads.count", { count: channel.unreadCount }),
          preview: channel.lastMessage?.text ?? t("mobile.channel.list.noMessages"),
          timeLabel: formatUpdatedAt(channel.lastMessage?.at ?? channel.createdAt, format),
          unread: true,
          kind: "channel",
          menuActions: actions,
          onMenuAction: (eventId) => {
            if (eventId !== "mark-read") return;
            void haptics.selection();
            void markChannelRead(channel.id)
              .then(() => workspace().channelStore.refresh(serverId))
              .catch((cause: unknown) => {
                const text = currentText();
                showFailureAlert(
                  cause,
                  "settings",
                  text.t("workspace.unreads.markFailed"),
                  text.errorMessage(cause, text.t("workspace.unreads.markFailed")),
                );
              });
          },
          onPress: () => {
            void haptics.impact("soft");
            if (channelKind(channel) !== "channel") {
              workspace().sidebarStore.reopenDm(serverId, channel.id);
            }
            mobileWorkspaceFrecencyStore.record(channel.id);
            openChannelChat(channel.id, serverId);
          },
        };
      });

      const unreadThreads: InboxListEntry[] = unreadThreadsInSpace.map((thread) => {
        const place = channelDisplayName(thread.channelId);
        const actions: MenuAction[] = [{ id: "mark-read", title: t("workspace.unreads.markRead") }];
        return {
          id: `th:${thread.channelId}:${thread.rootId}`,
          title: place ? t("workspace.drafts.inThread", { name: place }) : thread.rootAuthor.name,
          subtitle: t("workspace.thread.replies", { count: thread.replyCount }),
          badge: t("workspace.threads.new", { count: thread.unreadCount }),
          preview: thread.rootText,
          timeLabel: formatUpdatedAt(thread.lastReplyAt, format),
          unread: true,
          kind: "thread",
          menuActions: actions,
          onMenuAction: (eventId) => {
            if (eventId !== "mark-read") return;
            void haptics.selection();
            void markThreadRead(thread.channelId, thread.rootId)
              .then(() => loadActivity())
              .catch((cause: unknown) => {
                const text = currentText();
                showFailureAlert(
                  cause,
                  "settings",
                  text.t("workspace.threads.markFailed"),
                  text.errorMessage(cause, text.t("workspace.threads.markFailed")),
                );
              });
          },
          onPress: () => {
            void haptics.impact("soft");
            markThreadReadOptimistic(thread.channelId, thread.rootId);
            mobileWorkspaceFrecencyStore.record(thread.channelId);
            openChannelThread(thread.channelId, thread.rootId, serverId);
          },
        };
      });

      return [...unreadAgents, ...unreadChannels, ...unreadThreads];
    }

    if (section === "threads") {
      const isThreadUnread = (thread: WorkspaceThreadActivity) =>
        thread.unreadCount > 0 && !mutedSet.has(thread.channelId);
      const sortedThreads = [...(activity?.threads ?? [])]
        .filter((thread) => membership.channelInCurrent(thread.channelId))
        .sort(
          (left, right) =>
            Number(isThreadUnread(right)) - Number(isThreadUnread(left)) ||
            Date.parse(right.lastReplyAt) - Date.parse(left.lastReplyAt),
        );

      return sortedThreads.map((thread) => {
        const key = `${thread.channelId}:${thread.rootId}`;
        const followed = followedOverrides[key] ?? true;
        const place = channelDisplayName(thread.channelId);
        const threadUnread = isThreadUnread(thread);
        const actions: MenuAction[] = [];
        actions.push({
          id: followed ? "unfollow" : "follow",
          title: followed ? t("workspace.thread.unfollow") : t("workspace.thread.follow"),
        });
        if (thread.unreadCount > 0) {
          actions.push({ id: "mark-read", title: t("workspace.unreads.markRead") });
        }

        return {
          id: key,
          title: place ?? thread.rootAuthor.name,
          subtitle: t("workspace.thread.replies", { count: thread.replyCount }),
          badge: threadUnread ? t("workspace.threads.new", { count: thread.unreadCount }) : undefined,
          preview: thread.rootText,
          timeLabel: formatUpdatedAt(thread.lastReplyAt, format),
          unread: threadUnread,
          kind: "thread",
          menuActions: actions,
          onMenuAction: (eventId) => {
            if (eventId === "follow") handleToggleFollowThread(thread, true);
            else if (eventId === "unfollow") handleToggleFollowThread(thread, false);
            else if (eventId === "mark-read") {
              void haptics.selection();
              markThreadReadOptimistic(thread.channelId, thread.rootId);
            }
          },
          onPress: () => {
            void haptics.impact("soft");
            if (thread.unreadCount > 0) {
              markThreadReadOptimistic(thread.channelId, thread.rootId);
            }
            mobileWorkspaceFrecencyStore.record(thread.channelId);
            openChannelThread(thread.channelId, thread.rootId, serverId);
          },
        };
      });
    }

    if (section === "later") {
      return savedItems
        .filter((item) => membership.channelInCurrent(item.channelId))
        .map((item) => {
          const place = channelDisplayName(item.channelId);
          const subtitle = place
            ? item.threadRootId
              ? t("workspace.later.inThread", { where: place })
              : place
            : undefined;
          const actions: MenuAction[] = [];
          if (laterFilter === "saved") {
            actions.push({ id: "complete", title: t("workspace.later.complete") });
          } else {
            actions.push({ id: "reopen", title: t("workspace.later.reopen") });
          }
          actions.push({
            id: "remove",
            title: t("workspace.later.remove"),
            attributes: { destructive: true },
          });

          return {
            id: `${item.channelId}:${item.messageId}`,
            title: item.author.name,
            subtitle,
            preview: item.deleted ? t("workspace.later.deleted") : item.preview,
            timeLabel: formatUpdatedAt(item.savedAt, format),
            unread: false,
            kind: "saved",
            menuActions: actions,
            onMenuAction: (eventId) => {
              if (eventId === "complete") handleSetSavedState(item, "done");
              else if (eventId === "reopen") handleSetSavedState(item, "saved");
              else if (eventId === "remove") handleSetSavedState(item, null);
            },
            onPress: () => {
              void haptics.impact("soft");
              mobileWorkspaceFrecencyStore.record(item.channelId);
              if (item.threadRootId) {
                openChannelThread(item.channelId, item.threadRootId, serverId, { messageId: item.messageId });
              } else {
                openChannelChat(item.channelId, serverId, { messageId: item.messageId });
              }
            },
          };
        });
    }

    if (section === "drafts") {
      if (draftsFilter === "drafts") {
        return drafts
          .filter((draft) =>
            draft.kind === "agent"
              ? membership.agentInCurrent(draft.targetId)
              : membership.channelInCurrent(draft.targetId),
          )
          .map((draft) => {
            const agent = draft.kind === "agent" ? agentsById.get(draft.targetId) : undefined;
            const channelLabel = draft.kind !== "agent" ? channelDisplayName(draft.targetId) : undefined;
            const title =
              draft.kind === "agent"
                ? (agent?.name ?? t("workspace.drafts.unknown"))
                : draft.kind === "thread"
                  ? t("workspace.drafts.inThread", { name: channelLabel ?? t("workspace.drafts.unknown") })
                  : (channelLabel ?? t("workspace.drafts.unknown"));

            return {
              id: `draft:${draft.key}`,
              title,
              subtitle: t("workspace.sidebar.hasDraft"),
              preview: draft.text.replace(/\s+/gu, " ").trim(),
              timeLabel: formatUpdatedAt(new Date(draft.updatedAt).toISOString(), format),
              unread: false,
              kind: "draft",
              agentAvatar: agent
                ? { id: agent.id, serverId: agent.serverId, seed: agent.avatarSeed, hue: agent.avatarHue }
                : undefined,
              deleteLabel: t("workspace.drafts.delete"),
              onDelete: () => {
                void haptics.impact("soft");
                mobileWorkspaceDraftsStore.remove(draft.key);
              },
              onPress: () => {
                void haptics.impact("soft");
                if (draft.kind === "agent") {
                  const conversationId = agentDmConversationId(draft.targetId);
                  workspace().sidebarStore.reopenDm(serverId, conversationId);
                  markAgentDmOpened(serverId, draft.targetId);
                  mobileWorkspaceFrecencyStore.record(conversationId);
                  openAgentChat(draft.targetId);
                } else if (draft.kind === "thread" && draft.threadRootId) {
                  mobileWorkspaceFrecencyStore.record(draft.targetId);
                  openChannelThread(draft.targetId, draft.threadRootId, serverId);
                } else {
                  const targetChannel = channelsById.get(draft.targetId);
                  if (targetChannel && channelKind(targetChannel) !== "channel") {
                    workspace().sidebarStore.reopenDm(serverId, draft.targetId);
                  }
                  mobileWorkspaceFrecencyStore.record(draft.targetId);
                  openChannelChat(draft.targetId, serverId);
                }
              },
            };
          });
      }

      return sentHits
        .filter((hit) => membership.channelInCurrent(hit.channelId))
        .map((hit) => {
          const place = channelDisplayName(hit.channelId) ?? t("workspace.drafts.unknown");
          return {
            id: `sent:${hit.channelId}:${hit.messageId}`,
            title: hit.threadRootId ? t("workspace.drafts.inThread", { name: place }) : place,
            preview: hit.snippet.replace(/\s+/gu, " ").trim(),
            timeLabel: formatUpdatedAt(hit.at, format),
            unread: false,
            kind: "sent",
            onPress: () => {
              void haptics.impact("soft");
              mobileWorkspaceFrecencyStore.record(hit.channelId);
              if (hit.threadRootId) {
                openChannelThread(hit.channelId, hit.threadRootId, serverId, { messageId: hit.messageId });
              } else {
                openChannelChat(hit.channelId, serverId, { messageId: hit.messageId });
              }
            },
          };
        });
    }

    // DMs — deduplicate sole-agent DM channels against the agent list and filter unjoined channels.
    const isOwner = activeServer.role === "owner";
    const agentsWithChannel = new Set<string>();
    const dmChannels: InboxListEntry[] = [];
    for (const channel of channelsState.channels) {
      if (channel.archived || channelKind(channel) === "channel") continue;
      if (!isChannelReader(directory, activeServer.membershipId, session?.user.id, channel, activeServer.memberId)) {
        continue;
      }
      if (!membership.channelInCurrent(channel.id)) continue;
      const soleAgent = soleAgentOf(directory, channel);
      if (soleAgent && isOwner && !channel.lastMessage) continue;
      if (soleAgent) agentsWithChannel.add(soleAgent);
      const last = channel.lastMessage;
      const preview = last
        ? last.author?.id && isReader(last.author.id)
          ? t("workspace.dms.fromYou", { text: last.text })
          : last.authorName
            ? t("workspace.dms.fromName", { name: last.authorName, text: last.text })
            : last.text
        : t("mobile.channel.list.noMessages");
      const dmUnread = channel.unreadCount > 0 && !mutedSet.has(channel.id);
      dmChannels.push({
        id: `dm:${channel.id}`,
        title: conversationName(directory, channel),
        badge: dmUnread ? t("workspace.unreads.count", { count: channel.unreadCount }) : undefined,
        preview,
        timeLabel: formatUpdatedAt(last?.at ?? channel.createdAt, format),
        unread: dmUnread,
        kind: "channel",
        onPress: () => {
          void haptics.impact("soft");
          workspace().sidebarStore.reopenDm(serverId, channel.id);
          mobileWorkspaceFrecencyStore.record(channel.id);
          openChannelChat(channel.id, serverId);
        },
      });
    }

    const seenAgentIds = new Set<string>();
    const agentDms: InboxListEntry[] = [];
    for (const agent of activeAgents) {
      if (agent.serverId !== serverId) continue;
      if (seenAgentIds.has(agent.id) || agentsWithChannel.has(agent.id)) continue;
      if (!membership.agentInCurrent(agent.id)) continue;
      seenAgentIds.add(agent.id);
      const conversationId = agentDmConversationId(agent.id);
      const dmUnread = unreadAgentSet.has(agent.id) && !mutedSet.has(conversationId);
      agentDms.push({
        id: `agent-dm:${agent.id}`,
        title: agent.name,
        preview: agent.preview,
        timeLabel: agent.updatedLabel,
        unread: dmUnread,
        kind: "agent",
        agentAvatar: { id: agent.id, serverId: agent.serverId, seed: agent.avatarSeed, hue: agent.avatarHue },
        onPress: () => {
          void haptics.impact("soft");
          workspace().sidebarStore.reopenDm(serverId, conversationId);
          markAgentDmOpened(serverId, agent.id);
          mobileWorkspaceFrecencyStore.record(conversationId);
          openAgentChat(agent.id);
        },
      });
    }

    return [...agentDms, ...dmChannels];
  }, [
    activeAgents,
    activeServer.memberId,
    activeServer.membershipId,
    activeServer.role,
    activity?.items,
    activity?.threads,
    activityFilter,
    activityTitle,
    agentsById,
    channelDisplayName,
    channelsById,
    channelsState.channels,
    directory,
    drafts,
    draftsFilter,
    followedOverrides,
    format,
    handleSetSavedState,
    handleToggleFollowThread,
    isReader,
    laterFilter,
    loadActivity,
    markActivityItemReadOptimistic,
    markChannelRead,
    markThreadRead,
    markThreadReadOptimistic,
    membership,
    mutedSet,
    savedItems,
    section,
    sentHits,
    serverId,
    session?.user.id,
    t,
    unreadAgentSet,
    unreadAgentsInSpace,
    unreadChannelsInSpace,
    unreadThreadsInSpace,
    workspace,
  ]);

  const emptyCopy = (): { title: string; body: string } => {
    if (section === "unreads") return { title: t("workspace.unreads.emptyTitle"), body: t("workspace.unreads.empty") };
    if (section === "threads") return { title: t("workspace.threads.emptyTitle"), body: t("workspace.threads.empty") };
    if (section === "later") {
      return laterFilter === "saved"
        ? { title: t("workspace.later.emptyTitle"), body: t("workspace.later.empty") }
        : { title: t("workspace.later.emptyDoneTitle"), body: t("workspace.later.emptyDone") };
    }
    if (section === "drafts") {
      return draftsFilter === "drafts"
        ? { title: t("workspace.drafts.empty"), body: t("workspace.drafts.emptyHint") }
        : { title: t("workspace.drafts.sentEmpty"), body: t("workspace.drafts.sentEmptyHint") };
    }
    if (section === "dms") return { title: t("workspace.dms.emptyTitle"), body: t("workspace.dms.empty") };
    return { title: t("workspace.activity.empty"), body: t("workspace.activity.emptyHint") };
  };

  const renderSectionToolbar = () => {
    if (section === "activity") {
      return (
        <View className="border-b border-grouped-border/30 py-2">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-2 px-4"
          >
            {ACTIVITY_FILTERS.map((filter) => {
              const active = activityFilter === filter;
              return (
                <Pressable
                  key={filter}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void haptics.selection();
                    setActivityFilter(filter);
                  }}
                  className={
                    active ? "rounded-full bg-foreground/15 px-3 py-1" : "rounded-full bg-control/70 px-3 py-1"
                  }
                >
                  <Typography.Paragraph weight={active ? "semibold" : "medium"} style={typeScale.caption}>
                    {activityFilterLabel(filter)}
                  </Typography.Paragraph>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      );
    }

    if (section === "unreads" && entries.length > 0 && online) {
      return (
        <View className="flex-row items-center justify-end border-b border-grouped-border/30 px-4 py-2">
          <Pressable
            accessibilityRole="button"
            disabled={markingAllRead}
            onPress={() => void handleMarkAllUnreadsRead()}
            className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
            style={({ pressed }) => ({ opacity: markingAllRead || pressed ? 0.55 : 1 })}
          >
            <CheckCheck size={14} color={accent} strokeWidth={2} />
            <Typography.Paragraph weight="medium" style={{ ...typeScale.caption, color: accent }}>
              {t("workspace.unreads.markAllRead")}
            </Typography.Paragraph>
          </Pressable>
        </View>
      );
    }

    if (section === "later") {
      return (
        <View className="flex-row items-center gap-2 border-b border-grouped-border/30 px-4 py-2">
          {LATER_FILTERS.map((filter) => {
            const active = laterFilter === filter;
            return (
              <Pressable
                key={filter}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void haptics.selection();
                  setLaterFilter(filter);
                }}
                className={active ? "rounded-full bg-foreground/15 px-3 py-1" : "rounded-full bg-control/70 px-3 py-1"}
              >
                <Typography.Paragraph weight={active ? "semibold" : "medium"} style={typeScale.caption}>
                  {filter === "saved" ? t("workspace.later.inProgress") : t("workspace.later.completed")}
                </Typography.Paragraph>
              </Pressable>
            );
          })}
        </View>
      );
    }

    if (section === "drafts") {
      return (
        <View className="flex-row items-center gap-2 border-b border-grouped-border/30 px-4 py-2">
          {DRAFTS_FILTERS.map((filter) => {
            const active = draftsFilter === filter;
            return (
              <Pressable
                key={filter}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void haptics.selection();
                  setDraftsFilter(filter);
                }}
                className={active ? "rounded-full bg-foreground/15 px-3 py-1" : "rounded-full bg-control/70 px-3 py-1"}
              >
                <Typography.Paragraph weight={active ? "semibold" : "medium"} style={typeScale.caption}>
                  {filter === "drafts" ? t("workspace.drafts.tab.drafts") : t("workspace.drafts.tab.sent")}
                </Typography.Paragraph>
              </Pressable>
            );
          })}
        </View>
      );
    }

    if (section === "dms") {
      return (
        <View className="flex-row items-center justify-end border-b border-grouped-border/30 px-4 py-2">
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void haptics.impact("soft");
              pushGuarded({ pathname: "/new-message", params: { serverId } });
            }}
            className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <SquarePen size={14} color={accent} strokeWidth={2} />
            <Typography.Paragraph weight="medium" style={{ ...typeScale.caption, color: accent }}>
              {t("workspace.sidebar.newMessage")}
            </Typography.Paragraph>
          </Pressable>
        </View>
      );
    }

    return null;
  };

  const renderInboxItem = useCallback(
    ({ item }: { item: InboxListEntry }) => <InboxEntryRow item={item} muted={muted} accent={accent} />,
    [accent, muted],
  );

  const sectionLoading =
    activeSectionLoading ||
    (online &&
      forkHost &&
      isFocused &&
      !error &&
      (((section === "activity" || section === "threads") && activity === null) ||
        (section === "later" && !savedLoaded) ||
        (section === "drafts" && draftsFilter === "sent" && readerAuthorIds.length > 0 && !sentLoaded)));

  const offlineEmpty =
    (!online || directoryError) &&
    (((section === "activity" || section === "threads") && activity === null) ||
      (section === "later" && !savedLoaded) ||
      (section === "drafts" && draftsFilter === "sent" && !sentLoaded));

  const showInlineErrorBanner = Boolean(error && entries.length > 0);
  const showDecisionsHeader = section === "activity" && forkHost;

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar />

      <View className="border-b border-grouped-border/40 py-2.5">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row items-center gap-2 px-4"
        >
          {INBOX_SECTIONS.map((item) => {
            const active = section === item;
            const count = sectionCounts[item];
            return (
              <Pressable
                key={item}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void haptics.selection();
                  setSection(item);
                }}
                className={
                  active
                    ? "flex-row items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5"
                    : "flex-row items-center gap-1.5 rounded-full bg-control px-3.5 py-1.5"
                }
              >
                <Typography.Paragraph
                  weight={active ? "semibold" : "medium"}
                  style={{ ...typeScale.caption, ...(active ? { color: accentForeground } : undefined) }}
                >
                  {sectionLabel(item)}
                </Typography.Paragraph>
                {count > 0 ? (
                  <View
                    className={
                      active
                        ? "min-w-4 items-center justify-center rounded-full bg-background/25 px-1.5 py-0.5"
                        : "min-w-4 items-center justify-center rounded-full bg-accent px-1.5 py-0.5"
                    }
                  >
                    <Typography.Paragraph
                      weight="semibold"
                      style={{ fontSize: 10, lineHeight: 12, color: accentForeground }}
                    >
                      {count > 99 ? "99+" : String(count)}
                    </Typography.Paragraph>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {renderSectionToolbar()}

      <FlatList
        data={entries}
        keyExtractor={(entry) => entry.id}
        refreshControl={
          <RefreshControl
            refreshing={manualRefreshing || activeSectionLoading}
            onRefresh={() => void handleRefresh()}
          />
        }
        ListHeaderComponent={
          showDecisionsHeader || showInlineErrorBanner ? (
            <View>
              {showInlineErrorBanner ? (
                <View className="mx-4 mt-3 flex-row items-center justify-between gap-3 rounded-grouped bg-grouped px-3.5 py-2.5">
                  <Typography.Paragraph
                    accessibilityRole="alert"
                    className="min-w-0 flex-1 text-danger-text"
                    style={typeScale.small}
                  >
                    {error}
                  </Typography.Paragraph>
                  <Button variant="secondary" size="sm" onPress={() => void handleRefresh()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </View>
              ) : null}
              {showDecisionsHeader ? <AgentDecisionsSection serverId={serverId} refreshToken={refreshToken} /> : null}
            </View>
          ) : undefined
        }
        contentContainerStyle={{
          paddingBottom: insets.bottom + 32,
          ...(entries.length === 0 ? { flexGrow: 1 } : undefined),
        }}
        renderItem={renderInboxItem}
        ListEmptyComponent={
          sectionLoading ? (
            <View className="flex-1 items-center justify-center px-8 py-16">
              <ActivityIndicator size="small" color={muted} />
            </View>
          ) : (
            <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
              <View className="size-16 items-center justify-center rounded-3xl bg-control">
                {offlineEmpty ? (
                  <WifiOff size={28} color={muted} strokeWidth={1.6} />
                ) : (
                  <Inbox size={28} color={muted} strokeWidth={1.6} />
                )}
              </View>
              {error ? (
                <>
                  <Typography.Paragraph align="center" className="text-danger-text">
                    {error}
                  </Typography.Paragraph>
                  <Button variant="secondary" onPress={() => void handleRefresh()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </>
              ) : offlineEmpty ? (
                <>
                  <View className="items-center gap-1.5">
                    <Typography.Heading type="h4" align="center">
                      {directoryError ? t("mobile.workspace.status.offline") : serverStatusLabel(activeServer, t)}
                    </Typography.Heading>
                    <Typography.Paragraph align="center" className="text-text-secondary">
                      {directoryError && serverDirectoryError
                        ? serverDirectoryError
                        : t("mobile.browser.status.offline")}
                    </Typography.Paragraph>
                  </View>
                  <Button variant="secondary" onPress={() => void retryConnection()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </>
              ) : (
                <View className="items-center gap-1.5">
                  <Typography.Heading type="h4" align="center">
                    {emptyCopy().title}
                  </Typography.Heading>
                  <Typography.Paragraph align="center" className="text-text-secondary">
                    {emptyCopy().body}
                  </Typography.Paragraph>
                  {section === "dms" ? (
                    <View className="pt-2">
                      <Button
                        variant="secondary"
                        onPress={() => {
                          void haptics.impact("soft");
                          pushGuarded({ pathname: "/new-message", params: { serverId } });
                        }}
                      >
                        <Button.Label>{t("workspace.sidebar.newMessage")}</Button.Label>
                      </Button>
                    </View>
                  ) : null}
                </View>
              )}
            </View>
          )
        }
      />
    </View>
  );
}
