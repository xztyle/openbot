import {
  type ChannelSummary,
  channelKind,
  channelVisibility,
  WORKSPACE_NOTIFY_LEVELS,
  WORKSPACE_SIDEBAR_SHOWS,
  WORKSPACE_SIDEBAR_SORTS,
  type WorkspaceNotifyLevel,
  workspaceNotifyLevel,
} from "@openbot/contracts/ipc";
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import {
  agentDmConversationId,
  type SidebarChannelRow,
  type SidebarDirectRow,
  type SidebarSectionItem,
  type SidebarSectionView,
  type SidebarShow,
  type SidebarSort,
  sectionOf,
  sidebarSections,
  withConversationIn,
  withoutSection,
  withSectionOptions,
} from "@openbot/team-client/workspace-sidebar-state";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import BellOff from "lucide-react-native/icons/bell-off";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Compass from "lucide-react-native/icons/compass";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import Moon from "lucide-react-native/icons/moon";
import SquarePen from "lucide-react-native/icons/square-pen";
import Star from "lucide-react-native/icons/star";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Pressable, ScrollView, View, type ViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { AgentWaitBadge, AgentWaitChip } from "@/features/agents/components/agent-wait-badge";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { ChatLinkPressable } from "@/features/agents/components/chat-link-pressable";
import { EmptyAgentsScene } from "@/features/agents/components/empty-agents-scene";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { ChannelAvatar } from "@/features/channels/components/channel-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { NeedsYouEntry } from "@/features/needs-you/components/needs-you-entry";
import {
  HOME_SEARCH_HEIGHT,
  HomeSearchBar,
  HomeSearchList,
  HomeSearchResults,
  useHomeSearch,
} from "@/features/search/components/home-search";
import { setHomeSearchUnavailable } from "@/features/search/model/home-search-request";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useAgentWaitReason, useWaitingAgentIds } from "@/features/workspace/components/use-agent-activity";
import { useAgentFailedTurn, useUnreadAgentIds } from "@/features/workspace/components/use-live-workspace";
import { useServerSidebar, useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useAppLoadingOverlay, useScreenLoadingLabel } from "@/shared/components/app-loading-overlay";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

const EMPTY_DRAFTS: ReadonlySet<string> = new Set();

interface MobileChannelSidebarRow extends SidebarChannelRow {
  channel: ChannelSummary;
}

interface MobileDirectSidebarRow extends SidebarDirectRow {
  targetKind: "agent" | "channel";
  agent?: MobileAgent;
  channel?: ChannelSummary;
}

type FlatRow =
  | {
      kind: "section";
      id: string;
      section: SidebarSectionView<MobileChannelSidebarRow, MobileDirectSidebarRow>;
      collapsed: boolean;
      hasUnread: boolean;
    }
  | {
      kind: "empty-section";
      id: string;
    }
  | {
      kind: "item";
      id: string;
      item: SidebarSectionItem<MobileChannelSidebarRow, MobileDirectSidebarRow>;
    };

function channelActivityAt(channel: ChannelSummary): number {
  const ts = channel.lastMessage?.at ?? channel.createdAt;
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function sectionTitle(
  section: SidebarSectionView<MobileChannelSidebarRow, MobileDirectSidebarRow>,
  t: ReturnType<typeof useText>["t"],
): string {
  if (section.kind === "starred") return t("workspace.sidebar.starred");
  if (section.kind === "channels") return t("workspace.sidebar.channels");
  if (section.kind === "direct") return t("workspace.sidebar.directMessages");
  return section.name ?? section.id;
}

const WorkspaceSectionHeader = memo(function WorkspaceSectionHeader({
  serverId,
  section,
  collapsed,
  hasUnread,
  onToggle,
}: {
  serverId: string;
  section: SidebarSectionView<MobileChannelSidebarRow, MobileDirectSidebarRow>;
  collapsed: boolean;
  hasUnread: boolean;
  onToggle: (sectionId: string) => void;
}) {
  const { t } = useText();
  const { theme } = useUniwind();
  const workspace = useMobileWorkspaceReader();
  const muted = String(useThemeColor("muted"));
  const title = sectionTitle(section, t);

  const actions = useMemo<MenuAction[]>(() => {
    const sorts: { id: SidebarSort; title: string }[] = [
      { id: "custom", title: t("workspace.sidebar.sort.custom") },
      { id: "alpha", title: t("workspace.sidebar.sort.alpha") },
      { id: "recent", title: t("workspace.sidebar.sort.recent") },
      { id: "priority", title: t("workspace.sidebar.sort.priority") },
    ];
    const shows: { id: SidebarShow; title: string }[] = [
      { id: "all", title: t("workspace.sidebar.show.all") },
      { id: "unreads", title: t("workspace.sidebar.show.unreads") },
      { id: "mentions", title: t("workspace.sidebar.show.mentions") },
    ];
    const manageSubactions: MenuAction[] = [
      { id: "new-section", title: t("workspace.sidebar.section.new"), image: "folder.badge.plus" },
    ];
    if (section.kind === "custom") {
      manageSubactions.push(
        { id: "rename-section", title: t("workspace.sidebar.section.rename"), image: "pencil" },
        {
          id: "delete-section",
          title: t("workspace.sidebar.section.delete"),
          image: "trash",
          attributes: { destructive: true },
        },
      );
    }
    return [
      {
        id: "sort",
        title: t("workspace.sidebar.sort.label"),
        image: "arrow.up.arrow.down",
        subactions: sorts.map((opt) => ({
          id: `sort:${opt.id}`,
          title: opt.title,
          state: section.sort === opt.id ? "on" : "off",
        })),
      },
      {
        id: "show",
        title: t("workspace.sidebar.show.label"),
        image: "line.3.horizontal.decrease",
        subactions: shows.map((opt) => ({
          id: `show:${opt.id}`,
          title: opt.title,
          state: section.show === opt.id ? "on" : "off",
        })),
      },
      {
        id: "manage",
        title: "",
        displayInline: true,
        subactions: manageSubactions,
      },
    ];
  }, [section.kind, section.show, section.sort, t]);

  const handleAction = (eventId: string) => {
    const store = workspace().sidebarStore;
    if (eventId.startsWith("sort:")) {
      const sort = WORKSPACE_SIDEBAR_SORTS.find((candidate) => candidate === eventId.slice(5));
      if (!sort) return;
      void haptics.selection();
      store.save(serverId, (prefs) => withSectionOptions(prefs, section.id, { sort }));
      return;
    }
    if (eventId.startsWith("show:")) {
      const show = WORKSPACE_SIDEBAR_SHOWS.find((candidate) => candidate === eventId.slice(5));
      if (!show) return;
      void haptics.selection();
      store.save(serverId, (prefs) => withSectionOptions(prefs, section.id, { show }));
      return;
    }
    if (eventId === "new-section") {
      router.push({ pathname: "/section-form", params: { serverId, mode: "workspace" } });
      return;
    }
    if (eventId === "rename-section") {
      router.push({ pathname: "/section-form", params: { serverId, sectionId: section.id, mode: "workspace" } });
      return;
    }
    if (eventId === "delete-section") {
      Alert.alert(
        t("mobile.agent.section.deleteTitle", { name: title }),
        t("workspace.sidebar.section.deleted", { name: title }),
        [
          { text: t("common.cancel"), style: "cancel" },
          {
            text: t("common.delete"),
            style: "destructive",
            onPress: () => {
              void haptics.notification("success");
              store.save(serverId, (prefs) => withoutSection(prefs, section.id));
            },
          },
        ],
      );
    }
  };

  return (
    <View className="flex-row items-center justify-between pt-3 pr-3 pb-1 pl-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(collapsed ? "mobile.agent.section.expand" : "mobile.agent.section.collapse", {
          name: title,
        })}
        accessibilityState={{ expanded: !collapsed }}
        onPress={() => {
          void haptics.selection();
          onToggle(section.id);
        }}
        className="min-h-8 flex-1 flex-row items-center gap-1.5"
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <View style={{ transform: [{ rotate: collapsed ? "0deg" : "90deg" }] }}>
          <ChevronRight size={14} color={muted} strokeWidth={2.2} />
        </View>
        {section.kind === "starred" ? <Star size={13} color={muted} strokeWidth={2} /> : null}
        <Typography.Paragraph className="shrink font-semibold text-muted" numberOfLines={1} style={typeScale.caption}>
          {title}
        </Typography.Paragraph>
        {collapsed && hasUnread ? <View className="size-2 rounded-full bg-accent" /> : null}
      </Pressable>
      <MenuView
        colorScheme={isDarkTheme(theme) ? "dark" : "light"}
        actions={actions}
        onPressAction={({ nativeEvent }) => handleAction(nativeEvent.event)}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={t("workspace.sidebar.sectionMenu", { name: title })}
          className="size-8 items-center justify-center"
          hitSlop={8}
        >
          <Ellipsis size={17} color={muted} />
        </View>
      </MenuView>
    </View>
  );
});

const WorkspaceConversationRow = memo(function WorkspaceConversationRow({
  serverId,
  item,
  agentsMap,
  customSections,
  currentSectionId,
  starred,
  muted,
  notifyLevel,
  onMarkChannelRead,
  onMarkChannelUnread,
}: {
  serverId: string;
  item: SidebarSectionItem<MobileChannelSidebarRow, MobileDirectSidebarRow>;
  agentsMap: ReadonlyMap<string, MobileAgent>;
  customSections: readonly { id: string; name: string }[];
  currentSectionId: string | null;
  starred: boolean;
  muted: boolean;
  notifyLevel: WorkspaceNotifyLevel | null;
  onMarkChannelRead: (channel: ChannelSummary) => void;
  onMarkChannelUnread: (channel: ChannelSummary) => void;
}) {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const workspace = useMobileWorkspaceReader();
  const [mutedColor, foreground] = useThemeColor(["muted", "foreground"]);
  const iconColor = String(mutedColor);
  const textColor = String(foreground);

  const isAgentDm = item.type === "direct" && item.row.targetKind === "agent" && Boolean(item.row.agent);
  const agent = isAgentDm ? item.row.agent : undefined;
  const channel = item.type === "channel" ? item.row.channel : item.row.channel;
  const conversationId = item.row.id;
  const unread = Boolean(item.row.unread);
  const mentionCount = item.row.mentionCount ?? 0;

  const waitReason = useAgentWaitReason(agent?.id ?? "");
  const hasFailedTurn = Boolean(useAgentFailedTurn(serverId, agent?.id ?? ""));

  const label = agent ? agent.name : (channel?.name ?? "");
  const preview = useMemo(() => {
    if (agent) return markdownPreviewText(agent.preview);
    if (channel?.lastMessage) return markdownPreviewText(channel.lastMessage.text);
    return t("mobile.channel.list.noMessages");
  }, [agent, channel?.lastMessage, t]);

  const timeLabel = agent
    ? agent.updatedLabel
    : channel
      ? formatUpdatedAt(channel.lastMessage?.at ?? channel.createdAt, format)
      : "";

  const isPrivateChannel = channel ? channelVisibility(channel) === "private" : false;

  const rowActions = useMemo<MenuAction[]>(() => {
    const moveTargets: MenuAction[] = [
      ...customSections.map(
        (sec): MenuAction => ({
          id: `move:${sec.id}`,
          title: t("workspace.sidebar.section.moveTo", { name: sec.name }),
          state: currentSectionId === sec.id ? "on" : "off",
        }),
      ),
      ...(currentSectionId && currentSectionId !== "starred"
        ? [
            {
              id: "move:none",
              title: t("workspace.sidebar.section.removeFrom", {
                name: customSections.find((sec) => sec.id === currentSectionId)?.name ?? "",
              }),
            },
          ]
        : []),
      { id: "move:new", title: t("workspace.sidebar.section.moveToNew"), image: "folder.badge.plus" },
    ];

    const notifySubactions: MenuAction[] = [
      {
        id: "notify:default",
        title: t("workspace.header.notifyDefault"),
        state: notifyLevel === null ? "on" : "off",
      },
      {
        id: "notify:all",
        title: t("workspace.header.notifyAll"),
        state: notifyLevel === "all" ? "on" : "off",
      },
      {
        id: "notify:mentions",
        title: t("workspace.header.notifyMentions"),
        state: notifyLevel === "mentions" ? "on" : "off",
      },
      {
        id: "notify:nothing",
        title: t("workspace.header.notifyNothing"),
        state: notifyLevel === "nothing" ? "on" : "off",
      },
    ];

    const actions: MenuAction[] = [
      {
        id: "star",
        title: t(starred ? "workspace.sidebar.unstar" : "workspace.sidebar.star"),
        image: starred ? "star.slash" : "star",
      },
      {
        id: "move-group",
        title: t("mobile.agent.section.moveTo"),
        image: "folder",
        subactions: moveTargets,
      },
      {
        id: "read-toggle",
        title: t(unread ? "workspace.app.channel.markRead" : "workspace.message.markUnread"),
        image: unread ? "envelope.open" : "envelope.badge",
      },
      {
        id: "mute",
        title: t(muted ? "workspace.sidebar.unmute" : "workspace.sidebar.mute"),
        image: muted ? "bell" : "bell.slash",
      },
      {
        id: "notify-group",
        title: t("workspace.header.notifications", { name: label }),
        image: "bell.badge",
        subactions: notifySubactions,
      },
    ];
    if (item.type === "direct") {
      actions.push({
        id: "close-group",
        title: "",
        displayInline: true,
        subactions: [
          {
            id: "close-dm",
            title: t("workspace.sidebar.close"),
            image: "xmark",
          },
        ],
      });
    }
    return actions;
  }, [currentSectionId, customSections, item.type, label, muted, notifyLevel, starred, t, unread]);

  const handleRowAction = (eventId: string) => {
    const store = workspace().sidebarStore;
    if (eventId === "star") {
      void haptics.selection();
      store.toggleStarred(serverId, conversationId);
      return;
    }
    if (eventId === "mute") {
      void haptics.selection();
      store.toggleMuted(serverId, conversationId);
      return;
    }
    if (eventId === "close-dm") {
      void haptics.impact("soft");
      store.closeDm(serverId, conversationId);
      return;
    }
    if (eventId === "read-toggle") {
      void haptics.selection();
      if (agent) {
        if (unread) workspace().markAgentRead(agent.id, undefined, serverId);
        else workspace().markAgentUnread(agent.id);
      } else if (channel) {
        if (unread) onMarkChannelRead(channel);
        else onMarkChannelUnread(channel);
      }
      return;
    }
    if (eventId.startsWith("notify:")) {
      const chosen = eventId.slice(7);
      const level = chosen === "default" ? null : WORKSPACE_NOTIFY_LEVELS.find((candidate) => candidate === chosen);
      if (level === undefined) return;
      void haptics.selection();
      store.setNotifyLevel(serverId, conversationId, level);
      return;
    }
    if (eventId === "move:new") {
      router.push({ pathname: "/section-form", params: { serverId, mode: "workspace", conversationId } });
      return;
    }
    if (eventId === "move:none") {
      void haptics.selection();
      store.save(serverId, (prefs) => withConversationIn(prefs, conversationId, null));
      return;
    }
    if (eventId.startsWith("move:")) {
      void haptics.selection();
      const targetId = eventId.slice(5);
      store.save(serverId, (prefs) => withConversationIn(prefs, conversationId, targetId));
    }
  };

  const handleOpen = () => {
    mobileWorkspaceFrecencyStore.record(conversationId);
    if (agent) {
      workspace().sidebarStore.reopenDm(serverId, conversationId);
      router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
    } else if (channel) {
      if (item.type === "direct") workspace().sidebarStore.reopenDm(serverId, channel.id);
      router.push({ pathname: "/channel/[channelId]", params: { channelId: channel.id, serverId } });
    }
  };

  return (
    <View className="flex-row items-center pr-2">
      <ChatLinkPressable
        chatId={agent?.id ?? channel?.id}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={handleOpen}
        className="min-w-0 flex-1"
      >
        {({ pressed }) => (
          <View
            className="min-h-16 flex-row items-center gap-3 py-2 pl-4"
            style={{ opacity: pressed ? 0.58 : muted ? 0.65 : 1 }}
          >
            {agent ? (
              <View className="relative">
                <BloubAvatar
                  agentId={agent.id}
                  serverId={agent.serverId}
                  hue={agent.avatarHue}
                  seed={agent.avatarSeed}
                  size={44}
                  animateIdle={false}
                  rings
                />
                {waitReason ? <AgentWaitBadge reason={waitReason} /> : null}
              </View>
            ) : channel && item.type === "direct" ? (
              <ChannelAvatar channel={channel} agents={agentsMap} size={44} />
            ) : (
              <View className="size-10 items-center justify-center rounded-xl bg-control">
                {isPrivateChannel ? (
                  <Lock size={18} color={textColor} strokeWidth={2} />
                ) : (
                  <Hash size={19} color={textColor} strokeWidth={2} />
                )}
              </View>
            )}

            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-1.5">
                {unread && !muted ? <View className="size-2 rounded-full bg-accent" /> : null}
                <Typography.Paragraph
                  className="min-w-0 flex-1"
                  weight={unread && !muted ? "semibold" : "medium"}
                  numberOfLines={1}
                  style={typeScale.rowTitle}
                >
                  {label}
                </Typography.Paragraph>
                {agent?.sleepingSince ? <Moon size={13} color={iconColor} strokeWidth={2} /> : null}
                {muted ? <BellOff size={13} color={iconColor} strokeWidth={2} /> : null}
                {waitReason ? (
                  <AgentWaitChip reason={waitReason} />
                ) : hasFailedTurn ? (
                  <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
                    {t("mobile.workspace.status.failedTurn")}
                  </Typography.Paragraph>
                ) : mentionCount > 0 && !muted ? (
                  <View className="min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5">
                    <Typography.Paragraph weight="semibold" style={{ fontSize: 11, lineHeight: 13, color: "#ffffff" }}>
                      {mentionCount > 99 ? "99+" : String(mentionCount)}
                    </Typography.Paragraph>
                  </View>
                ) : (
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {timeLabel}
                  </Typography.Paragraph>
                )}
              </View>
              <Typography.Paragraph className="text-text-secondary" numberOfLines={1} style={typeScale.preview}>
                {preview}
              </Typography.Paragraph>
            </View>
          </View>
        )}
      </ChatLinkPressable>

      <MenuView
        colorScheme={isDarkTheme(theme) ? "dark" : "light"}
        actions={rowActions}
        onPressAction={({ nativeEvent }) => handleRowAction(nativeEvent.event)}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={t("workspace.sidebar.rowMenu", { name: label })}
          className="size-9 items-center justify-center rounded-full"
          hitSlop={6}
        >
          <Ellipsis size={17} color={iconColor} />
        </View>
      </MenuView>
    </View>
  );
});

export function WorkspaceChatTabScreen() {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const { isLoaderPresent } = useAppLoadingOverlay();
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const serverDirectoryState = useMobileWorkspaceSelector((current) => current.serverDirectoryState);

  const serverId = activeServer.id;
  const spaces = useServerSpaces(serverId);
  const sidebar = useServerSidebar(serverId);
  const channelsState = useChannels(serverId);
  const unreadAgentIds = useUnreadAgentIds();
  const waitingAgentIds = useWaitingAgentIds();

  const search = useHomeSearch();
  const searchBlurTarget = useRef<ViewInstance>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const hasSelectedServer = servers.some((server) => server.id === serverId);
  const online = showsOnline(activeServer);
  const forkHost = useIsForkHost(serverId);
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const iconColor = String(foreground);
  const mutedColor = String(muted);
  const showLoader =
    (serverDirectoryState === "loading" && servers.length === 0) ||
    (hasSelectedServer && activeServer.initialConnectionPending);
  const listReady = !showLoader && !isLoaderPresent;

  useScreenLoadingLabel(
    "/chat",
    showLoader ? t(hasSelectedServer ? "mobile.agent.home.connecting" : "mobile.agent.home.loadingServers") : null,
  );

  useEffect(() => {
    setHomeSearchUnavailable(!listReady || !hasSelectedServer);
    return () => setHomeSearchUnavailable(false);
  }, [hasSelectedServer, listReady]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsMap = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const openChannels = useMemo(
    () => channelsState.channels.filter((channel) => !channel.archived),
    [channelsState.channels],
  );

  // Notify spaces controller of newly discovered agent/channel ids so it refreshes assignments once.
  useEffect(() => {
    if (!spaces.available) return;
    workspace().spacesStore.noteKnownIds(
      serverId,
      serverAgents.map((agent) => agent.id),
      openChannels.map((channel) => channel.id),
    );
  }, [openChannels, serverAgents, serverId, spaces.available, workspace]);

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const unreadAgentSet = useMemo(() => new Set(unreadAgentIds), [unreadAgentIds]);
  const closedSet = useMemo(() => new Set(sidebar.prefs.closed ?? []), [sidebar.prefs.closed]);
  const mutedSet = useMemo(() => new Set(sidebar.prefs.muted), [sidebar.prefs.muted]);
  const starredSet = useMemo(() => new Set(sidebar.prefs.starred ?? []), [sidebar.prefs.starred]);
  const collapsedSet = useMemo(() => new Set(sidebar.prefs.collapsed ?? []), [sidebar.prefs.collapsed]);

  const spaceChannels = useMemo(
    () => openChannels.filter((channel) => membership.channelInCurrent(channel.id)),
    [membership, openChannels],
  );

  const spaceAgents = useMemo(
    () => activeAgents.filter((agent) => membership.agentInCurrent(agent.id)),
    [activeAgents, membership],
  );

  const channelRows = useMemo<MobileChannelSidebarRow[]>(
    () =>
      spaceChannels
        .filter((channel) => channelKind(channel) === "channel")
        .map((channel) => ({
          id: channel.id,
          name: channel.name,
          unread: channel.unreadCount > 0,
          mentionCount: 0,
          muted: mutedSet.has(channel.id),
          activityAt: channelActivityAt(channel),
          channel,
        })),
    [mutedSet, spaceChannels],
  );

  const directRows = useMemo<MobileDirectSidebarRow[]>(() => {
    const channelDms: MobileDirectSidebarRow[] = spaceChannels
      .filter((channel) => channelKind(channel) !== "channel")
      .filter((channel) => !closedSet.has(channel.id) || channel.unreadCount > 0)
      .map((channel) => ({
        id: channel.id,
        members: [{ name: channel.name }],
        unread: channel.unreadCount > 0,
        mentionCount: channel.unreadCount,
        muted: mutedSet.has(channel.id),
        activityAt: channelActivityAt(channel),
        targetKind: "channel",
        channel,
      }));
    const agentDms: MobileDirectSidebarRow[] = spaceAgents
      .map((agent) => {
        const id = agentDmConversationId(agent.id);
        const isUnread = unreadAgentSet.has(agent.id);
        return {
          id,
          members: [{ name: agent.name }],
          unread: isUnread,
          mentionCount: 0,
          muted: mutedSet.has(id),
          needsYou: waitingAgentIds.has(agent.id),
          targetKind: "agent" as const,
          agent,
        };
      })
      .filter((row) => !closedSet.has(row.id) || row.unread || row.needsYou);
    return [...agentDms, ...channelDms];
  }, [closedSet, mutedSet, spaceAgents, spaceChannels, unreadAgentSet, waitingAgentIds]);

  const sections = useMemo(
    () =>
      sidebarSections({
        channels: channelRows,
        direct: directRows,
        prefs: sidebar.prefs,
        activeId: undefined,
        draftIds: EMPTY_DRAFTS,
        filtering: false,
      }),
    [channelRows, directRows, sidebar.prefs],
  );

  const flatRows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    for (const section of sections) {
      const collapsed = collapsedSet.has(section.id);
      const hasUnread = section.items.some(
        (item) => (!item.row.muted && item.row.unread) || (item.row.mentionCount ?? 0) > 0,
      );
      out.push({ kind: "section", id: `sec:${section.id}`, section, collapsed, hasUnread });
      if (!collapsed) {
        if (section.items.length === 0 && section.kind === "custom") {
          out.push({ kind: "empty-section", id: `empty:${section.id}` });
        } else {
          for (const item of section.items) {
            out.push({ kind: "item", id: `item:${section.id}:${item.row.id}`, item });
          }
        }
      }
    }
    return out;
  }, [collapsedSet, sections]);

  const hasUnreadInSpace = useMemo(
    () =>
      spaceChannels.some((channel) => channel.unreadCount > 0) ||
      spaceAgents.some((agent) => unreadAgentSet.has(agent.id)),
    [spaceAgents, spaceChannels, unreadAgentSet],
  );

  const handleMarkSpaceAllRead = useCallback(async () => {
    if (markingAllRead || !online || !hasUnreadInSpace) return;
    void haptics.impact("soft");
    setMarkingAllRead(true);
    try {
      const ws = workspace();
      for (const agent of spaceAgents) {
        if (unreadAgentSet.has(agent.id)) ws.markAgentRead(agent.id, undefined, serverId);
      }
      const unreadChannels = spaceChannels.filter((channel) => channel.unreadCount > 0);
      await Promise.allSettled(
        unreadChannels.map(async (channel) => {
          const page = await ws.channelsApi(serverId).readChannel({ channelId: channel.id });
          await ws.channelStore.command(serverId, {
            type: "read",
            operationId: Crypto.randomUUID(),
            channelId: channel.id,
            throughSequence: page.throughSequence,
          });
        }),
      );
      await ws.channelStore.refresh(serverId);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        cause,
        "settings",
        text.t("mobile.workspace.alert.markAllReadTitle"),
        text.errorMessage(cause, text.t("mobile.workspace.alert.markAllReadBody")),
      );
    } finally {
      setMarkingAllRead(false);
    }
  }, [hasUnreadInSpace, markingAllRead, online, serverId, spaceAgents, spaceChannels, unreadAgentSet, workspace]);

  const handleMarkChannelRead = useCallback(
    (channel: ChannelSummary) => {
      void (async () => {
        try {
          const ws = workspace();
          const page = await ws.channelsApi(serverId).readChannel({ channelId: channel.id });
          await ws.channelStore.command(serverId, {
            type: "read",
            operationId: Crypto.randomUUID(),
            channelId: channel.id,
            throughSequence: page.throughSequence,
          });
          await ws.channelStore.refresh(serverId);
        } catch (cause) {
          const text = currentText();
          showFailureAlert(
            cause,
            "settings",
            text.t("workspace.unreads.markFailed"),
            text.errorMessage(cause, text.t("workspace.unreads.markFailed")),
          );
        }
      })();
    },
    [serverId, workspace],
  );

  const handleMarkChannelUnread = useCallback(
    (channel: ChannelSummary) => {
      void (async () => {
        try {
          const ws = workspace();
          const page = await ws.channelsApi(serverId).readChannel({ channelId: channel.id });
          const latest = page.messages.at(-1);
          if (!latest) return;
          await ws.channelsApi(serverId).workspaceMarkUnread({
            operationId: Crypto.randomUUID(),
            channelId: channel.id,
            messageId: latest.id,
          });
          await ws.channelStore.refresh(serverId);
        } catch (cause) {
          const text = currentText();
          showFailureAlert(
            cause,
            "settings",
            text.t("mobile.workspace.alert.markUnreadTitle"),
            text.errorMessage(cause, text.t("mobile.workspace.alert.markUnreadBody")),
          );
        }
      })();
    },
    [serverId, workspace],
  );

  const handleToggleSection = useCallback(
    (sectionId: string) => {
      workspace().sidebarStore.toggleCollapsed(serverId, sectionId);
    },
    [serverId, workspace],
  );

  const overflowActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [
      {
        id: "jump-to",
        title: t("workspace.app.switcher.title"),
        image: "arrow.uturn.forward",
      },
      {
        id: "new-message",
        title: t("workspace.sidebar.newMessage"),
        image: "square.and.pencil",
      },
    ];
    if (channelsState.supported) {
      actions.push({
        id: "browse-channels",
        title: t("workspace.app.menu.browseChannels"),
        image: "list.bullet",
      });
    }
    if (forkHost) {
      actions.push({
        id: "workspace-search",
        title: t("workspace.app.menu.search"),
        image: "magnifyingglass",
      });
    }
    actions.push(
      {
        id: "mark-all-read",
        title: t("workspace.app.menu.markAllRead"),
        image: "checkmark.circle",
        attributes: { disabled: !hasUnreadInSpace || markingAllRead || !online },
      },
      {
        id: "new-section",
        title: t("workspace.sidebar.section.new"),
        image: "folder.badge.plus",
      },
    );
    return actions;
  }, [channelsState.supported, forkHost, hasUnreadInSpace, markingAllRead, online, t]);

  const customSections = sidebar.prefs.sections ?? [];
  const hasAnyConversations = channelRows.length > 0 || directRows.length > 0;

  const renderRow = useCallback(
    ({ item }: { item: FlatRow }) => {
      if (item.kind === "section") {
        return (
          <WorkspaceSectionHeader
            serverId={serverId}
            section={item.section}
            collapsed={item.collapsed}
            hasUnread={item.hasUnread}
            onToggle={handleToggleSection}
          />
        );
      }
      if (item.kind === "empty-section") {
        return (
          <Typography.Paragraph className="px-4 py-2 text-muted" style={typeScale.caption}>
            {t("workspace.sidebar.sectionEmpty")}
          </Typography.Paragraph>
        );
      }
      const id = item.item.row.id;
      return (
        <WorkspaceConversationRow
          serverId={serverId}
          item={item.item}
          agentsMap={agentsMap}
          customSections={customSections}
          currentSectionId={sectionOf(sidebar.prefs, id)}
          starred={starredSet.has(id)}
          muted={mutedSet.has(id)}
          notifyLevel={workspaceNotifyLevel(sidebar.prefs, id)}
          onMarkChannelRead={handleMarkChannelRead}
          onMarkChannelUnread={handleMarkChannelUnread}
        />
      );
    },
    [
      agentsMap,
      customSections,
      handleMarkChannelRead,
      handleMarkChannelUnread,
      handleToggleSection,
      mutedSet,
      serverId,
      sidebar.prefs,
      starredSet,
      t,
    ],
  );

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar
        onSearch={() => {
          if (forkHost) {
            router.push({ pathname: "/workspace-search", params: { serverId } });
          } else {
            search.openSearch();
          }
        }}
        trailing={
          hasSelectedServer ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.sidebar.newMessage")}
              onPress={() => {
                void haptics.impact("soft");
                router.push({ pathname: "/new-message", params: { serverId } });
              }}
              hitSlop={6}
              className="size-10 items-center justify-center rounded-full bg-control/80"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <SquarePen size={17} color={iconColor} strokeWidth={2} />
            </Pressable>
          ) : undefined
        }
        overflowActions={overflowActions}
        onOverflowAction={(actionId) => {
          if (actionId === "jump-to") router.push({ pathname: "/jump-to", params: { serverId } });
          else if (actionId === "new-message") router.push({ pathname: "/new-message", params: { serverId } });
          else if (actionId === "browse-channels") router.push({ pathname: "/browse-channels", params: { serverId } });
          else if (actionId === "workspace-search")
            router.push({ pathname: "/workspace-search", params: { serverId } });
          else if (actionId === "mark-all-read") void handleMarkSpaceAllRead();
          else if (actionId === "new-section")
            router.push({ pathname: "/section-form", params: { serverId, mode: "workspace" } });
        }}
      />

      {listReady && hasSelectedServer ? (
        <View className="border-b border-grouped-border/40 py-2">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-2 px-4"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.app.switcher.jump")}
              onPress={() => {
                void haptics.impact("soft");
                router.push({ pathname: "/jump-to", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Compass size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.app.switcher.jump")}
              </Typography.Paragraph>
            </Pressable>

            {channelsState.supported ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("workspace.app.menu.browseChannels")}
                onPress={() => {
                  void haptics.impact("soft");
                  router.push({ pathname: "/browse-channels", params: { serverId } });
                }}
                className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Hash size={14} color={mutedColor} strokeWidth={2} />
                <Typography.Paragraph weight="medium" style={typeScale.caption}>
                  {t("workspace.app.menu.browseChannels")}
                </Typography.Paragraph>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.sidebar.newMessage")}
              onPress={() => {
                void haptics.impact("soft");
                router.push({ pathname: "/new-message", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <SquarePen size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.sidebar.newMessage")}
              </Typography.Paragraph>
            </Pressable>
          </ScrollView>
        </View>
      ) : null}

      <HomeSearchList search={search} barHeight={0}>
        {!listReady ? null : !hasAnyConversations && online ? (
          <View className="flex-1 items-center justify-center px-6">
            <EmptyAgentsScene onAddAgent={() => router.push("/add-agent")} />
            {channelsState.supported ? (
              <Button
                variant="secondary"
                className="mt-3"
                onPress={() => router.push({ pathname: "/add-channel", params: { serverId } })}
              >
                <Button.Label>{t("workspace.app.menu.createChannel")}</Button.Label>
              </Button>
            ) : null}
          </View>
        ) : (
          <FlatList
            data={flatRows}
            keyExtractor={(row) => row.id}
            renderItem={renderRow}
            contentContainerStyle={{ paddingBottom: insets.bottom + HOME_SEARCH_HEIGHT + 24 }}
            ListHeaderComponent={hasSelectedServer ? <NeedsYouEntry serverId={serverId} /> : undefined}
          />
        )}
      </HomeSearchList>

      {listReady && hasSelectedServer ? <HomeSearchResults search={search} barHeight={0} /> : null}
      {listReady && hasSelectedServer && search.open ? (
        <HomeSearchBar search={search} blurTarget={searchBlurTarget} />
      ) : null}
    </View>
  );
}
