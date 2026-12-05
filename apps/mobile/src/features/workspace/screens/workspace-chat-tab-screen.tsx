import {
  CHANNEL_CHATS_CAPABILITY,
  type ChannelSummary,
  canAdministerServer,
  channelKind,
  channelVisibility,
  WORKSPACE_ACTIVITY_LIMIT,
  WORKSPACE_NOTIFY_LEVELS,
  WORKSPACE_SIDEBAR_SHOWS,
  WORKSPACE_SIDEBAR_SORTS,
  type WorkspaceNotifyLevel,
  workspaceNotifyLevel,
} from "@openbot/contracts/ipc";
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import {
  type ChannelDirectory,
  conversationName,
  otherMembers,
  soleAgentOf,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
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
import { useIsFocused } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Activity from "lucide-react-native/icons/activity";
import BellOff from "lucide-react-native/icons/bell-off";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Compass from "lucide-react-native/icons/compass";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import Moon from "lucide-react-native/icons/moon";
import Pencil from "lucide-react-native/icons/pencil";
import SquarePen from "lucide-react-native/icons/square-pen";
import Star from "lucide-react-native/icons/star";
import WifiOff from "lucide-react-native/icons/wifi-off";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert, FlatList, Pressable, ScrollView, View, type ViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { AgentWaitBadge, AgentWaitChip } from "@/features/agents/components/agent-wait-badge";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { ChatLinkPressable } from "@/features/agents/components/chat-link-pressable";
import { EmptyAgentsScene } from "@/features/agents/components/empty-agents-scene";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { ChannelAvatar } from "@/features/channels/components/channel-avatar";
import { useChannelList } from "@/features/channels/components/use-channels";
import {
  createChannelReaderMatcher,
  isChannelReader,
  isSoleAgentDmChannel,
  resolveChannelReaderId,
} from "@/features/channels/model/channel-reader";
import { NeedsYouEntry } from "@/features/needs-you/components/needs-you-entry";
import {
  HOME_SEARCH_HEIGHT,
  HomeSearchBar,
  HomeSearchList,
  HomeSearchResults,
  useHomeSearch,
} from "@/features/search/components/home-search";
import { setHomeSearchOpener, setHomeSearchUnavailable } from "@/features/search/model/home-search-request";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { recordConnectTiming } from "@/features/support/model/connect-timing";
import {
  useAgentActivity,
  useAgentWaitReason,
  useWaitingAgentIds,
} from "@/features/workspace/components/use-agent-activity";
import {
  selectLiveState,
  useAgentFailedTurn,
  useUnreadAgentIds,
  useWorkspaceReadRevision,
} from "@/features/workspace/components/use-live-workspace";
import {
  markAgentDmOpened,
  useOpenedAgentIds,
  useServerSidebar,
  useServerSpaces,
} from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { registerWorkspaceCacheCleanup } from "@/features/workspace/model/live-workspace-store";
import { serverStatusLabel, showsOnline } from "@/features/workspace/model/server-status";
import { useAppLoadingOverlay, useScreenLoadingLabel } from "@/shared/components/app-loading-overlay";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { openAgentChat, openBusinessScreen, openChannelChat, pushGuarded } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { mobileWorkspaceFrecencyStore, useWorkspaceDrafts } from "@/shared/lib/workspace-local-stores";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_CUSTOM_SECTIONS: readonly { id: string; name: string }[] = [];
const EMPTY_OTHER_SPACES: readonly { id: string; name: string }[] = [];

const SECTION_ROW_HEIGHT = 48;
const EMPTY_SECTION_ROW_HEIGHT = 36;
const CONVERSATION_ROW_HEIGHT = 64;

export { markAgentDmOpened };

function useUnreadCounts(): Readonly<Record<string, number>> {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const subscribe = useCallback(
    (listener: () => void) => liveState.subscribeKey("unreadCounts", listener),
    [liveState],
  );
  const select = useCallback(() => liveState.get().unreadCounts, [liveState]);
  return useSyncExternalStore(subscribe, select);
}

interface ServerDmAgentsState {
  dmAgentIds: readonly string[] | null;
  mainChatAgentIds: readonly string[];
  recentAgentIds: readonly string[] | null;
  settled: boolean;
}

const EMPTY_DM_AGENTS: ServerDmAgentsState = {
  dmAgentIds: null,
  mainChatAgentIds: [],
  recentAgentIds: null,
  settled: false,
};

const MAX_DM_AGENTS_CACHE = 16;
const dmAgentsCacheByServer = new Map<string, ServerDmAgentsState>();

function cacheServerDmAgents(serverId: string, state: ServerDmAgentsState): void {
  if (dmAgentsCacheByServer.has(serverId)) dmAgentsCacheByServer.delete(serverId);
  dmAgentsCacheByServer.set(serverId, state);
  while (dmAgentsCacheByServer.size > MAX_DM_AGENTS_CACHE) {
    const oldest = dmAgentsCacheByServer.keys().next().value;
    if (oldest === undefined) break;
    dmAgentsCacheByServer.delete(oldest);
  }
}

registerWorkspaceCacheCleanup({
  onEvictServers: (serverIds) => {
    for (const serverId of serverIds) dmAgentsCacheByServer.delete(serverId);
  },
  onReset: () => {
    dmAgentsCacheByServer.clear();
  },
});

interface SharedRowMenuTemplates {
  notifyByLevel: Record<"default" | WorkspaceNotifyLevel, MenuAction[]>;
  moveSpaceSubactions: MenuAction[];
  customSections: readonly { id: string; name: string }[];
  sectionNameById: ReadonlyMap<string, string>;
}

interface ChannelMentionCounts {
  all: Readonly<Record<string, number>>;
  onlyMentions: Readonly<Record<string, number>>;
}

const EMPTY_MENTION_COUNTS: ChannelMentionCounts = {
  all: {},
  onlyMentions: {},
};

const ACTIVITY_REFRESH_DEBOUNCE_MS = 300;

/** Rows in the reader's saved order: placed items first, then the remaining items in their existing order. */
function inOrder<Row extends { id: string }>(rows: Row[], order: readonly string[]): Row[] {
  if (!order.length) return rows;
  const place = new Map(order.map((id, index) => [id, index]));
  return rows
    .map((row, index) => ({ row, index, at: place.get(row.id) }))
    .sort((left, right) =>
      left.at !== undefined && right.at !== undefined
        ? left.at - right.at
        : left.at !== undefined
          ? -1
          : right.at !== undefined
            ? 1
            : left.index - right.index,
    )
    .map((entry) => entry.row);
}

/** A row that stays visible when its section is collapsed and marks the section header unread. */
function rowNeedsReader(row: SidebarChannelRow | SidebarDirectRow): boolean {
  return (row.unread === true && !row.muted) || (row.mentionCount ?? 0) > 0 || row.needsYou === true;
}

interface MobileChannelSidebarRow extends SidebarChannelRow {
  channel: ChannelSummary;
}

interface MobileDirectSidebarRow extends SidebarDirectRow {
  targetKind: "agent" | "channel";
  displayName: string;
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
      pushGuarded({ pathname: "/section-form", params: { serverId, mode: "workspace" } });
      return;
    }
    if (eventId === "rename-section") {
      pushGuarded({ pathname: "/section-form", params: { serverId, sectionId: section.id, mode: "workspace" } });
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
    <View className="h-12 flex-row items-center justify-between pt-3 pr-3 pb-1 pl-4">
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
  conversationId,
  rowType,
  label,
  unread,
  hasDraft,
  mentionCount,
  agent,
  channel,
  agentsMap,
  menuTemplates,
  canMoveSpace,
  forkHost,
  currentSectionId,
  starred,
  muted,
  notifyLevel,
  onMarkChannelRead,
  onMarkChannelUnread,
  onLeaveChannel,
}: {
  serverId: string;
  conversationId: string;
  rowType: "channel" | "direct";
  label: string;
  unread: boolean;
  hasDraft: boolean;
  mentionCount: number;
  agent: MobileAgent | undefined;
  channel: ChannelSummary | undefined;
  agentsMap: ReadonlyMap<string, MobileAgent> | undefined;
  menuTemplates: SharedRowMenuTemplates;
  canMoveSpace: boolean;
  forkHost: boolean;
  currentSectionId: string | null;
  starred: boolean;
  muted: boolean;
  notifyLevel: WorkspaceNotifyLevel | null;
  onMarkChannelRead: (channel: ChannelSummary) => void;
  onMarkChannelUnread: (channel: ChannelSummary) => void;
  onLeaveChannel: (channel: ChannelSummary) => void;
}) {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const workspace = useMobileWorkspaceReader();
  const [mutedColor, foreground] = useThemeColor(["muted", "foreground"]);
  const iconColor = String(mutedColor);
  const textColor = String(foreground);

  const effectivelyMuted = muted || notifyLevel === "nothing";

  const activity = useAgentActivity(agent?.id ?? "");
  const waitReason = useAgentWaitReason(agent?.id ?? "");
  const hasFailedTurn = Boolean(useAgentFailedTurn(serverId, agent?.id ?? ""));
  const isWorking = Boolean(agent) && (activity?.phase === "working" || activity?.phase === "responding");
  const isSleeping = Boolean(agent?.sleepingSince) && !isWorking && !waitReason;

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
    const moveTargets: MenuAction[] = menuTemplates.customSections.map(
      (sec): MenuAction => ({
        id: `move:${sec.id}`,
        title: t("workspace.sidebar.section.moveTo", { name: sec.name }),
        state: currentSectionId === sec.id ? "on" : "off",
      }),
    );
    if (currentSectionId && currentSectionId !== "starred") {
      moveTargets.push({
        id: "move:none",
        title: t("workspace.sidebar.section.removeFrom", {
          name: menuTemplates.sectionNameById.get(currentSectionId) ?? "",
        }),
      });
    }
    moveTargets.push({ id: "move:new", title: t("workspace.sidebar.section.moveToNew"), image: "folder.badge.plus" });

    const notifySubactions = menuTemplates.notifyByLevel[notifyLevel ?? "default"];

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

    if (agent) {
      actions.push({
        id: "agent-settings",
        title: t("workspace.fleet.settingsShort"),
        image: "gearshape",
      });
      if (forkHost) {
        actions.push({
          id: "between-agents",
          title: t("workspace.view.agents"),
          image: "arrow.left.arrow.right",
        });
      }
    } else if (channel) {
      actions.push({
        id: "channel-details",
        title: t("workspace.header.details"),
        image: "info.circle",
      });
    }

    if (canMoveSpace && menuTemplates.moveSpaceSubactions.length > 0) {
      actions.push({
        id: "move-space-group",
        title: t("workspace.spaces.moveToSpace"),
        image: "arrow.right.circle",
        subactions: menuTemplates.moveSpaceSubactions,
      });
    }

    if (rowType === "direct") {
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
    } else if (channel) {
      actions.push({
        id: "leave-group",
        title: "",
        displayInline: true,
        subactions: [
          {
            id: "leave-channel",
            title: t("workspace.details.leaveButton"),
            image: "rectangle.portrait.and.arrow.right",
            attributes: { destructive: true },
          },
        ],
      });
    }
    return actions;
  }, [
    agent,
    canMoveSpace,
    channel,
    currentSectionId,
    forkHost,
    label,
    menuTemplates,
    muted,
    notifyLevel,
    rowType,
    starred,
    t,
    unread,
  ]);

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
    if (eventId === "leave-channel" && channel) {
      void haptics.impact("soft");
      onLeaveChannel(channel);
      return;
    }
    if (eventId === "agent-settings" && agent) {
      void haptics.impact("soft");
      pushGuarded({ pathname: "/agent-info/[agentId]", params: { agentId: agent.id, serverId: agent.serverId } });
      return;
    }
    if (eventId === "between-agents" && agent) {
      void haptics.impact("soft");
      openBusinessScreen({ pathname: "/business/between-agents", params: { serverId, agentId: agent.id } });
      return;
    }
    if (eventId === "channel-details" && channel) {
      void haptics.impact("soft");
      pushGuarded({ pathname: "/channel-info/[channelId]", params: { channelId: channel.id, serverId } });
      return;
    }
    if (eventId.startsWith("move-space:")) {
      const targetSpaceId = eventId.slice(11);
      if (!targetSpaceId || !canMoveSpace) return;
      void haptics.impact("soft");
      const action = agent
        ? { kind: "move" as const, spaceId: targetSpaceId, agentIds: [agent.id] }
        : channel
          ? { kind: "move" as const, spaceId: targetSpaceId, channelIds: [channel.id] }
          : null;
      if (!action) return;
      void workspace()
        .spacesStore.act(serverId, action)
        .then(() => {
          void haptics.notification("success");
        })
        .catch((cause: unknown) => {
          void haptics.notification("error");
          const text = currentText();
          showFailureAlert(
            cause,
            "settings",
            text.t("workspace.spaces.moveFailed"),
            text.errorMessage(cause, text.t("workspace.spaces.moveFailed")),
          );
        });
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
      pushGuarded({ pathname: "/section-form", params: { serverId, mode: "workspace", conversationId } });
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
    if (agent) {
      openAgentChat(agent.id);
      requestAnimationFrame(() => {
        workspace().sidebarStore.reopenDm(serverId, conversationId);
        markAgentDmOpened(serverId, agent.id);
        mobileWorkspaceFrecencyStore.record(conversationId);
      });
    } else if (channel) {
      openChannelChat(channel.id, serverId);
      requestAnimationFrame(() => {
        if (rowType === "direct") workspace().sidebarStore.reopenDm(serverId, channel.id);
        mobileWorkspaceFrecencyStore.record(conversationId);
      });
    }
  };

  return (
    <View className="h-16 flex-row items-center pr-2">
      <ChatLinkPressable
        chatId={agent?.id ?? channel?.id}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={handleOpen}
        className="min-w-0 flex-1"
      >
        {({ pressed }) => (
          <View
            className="h-16 flex-row items-center gap-3 py-2 pl-4"
            style={{ opacity: pressed ? 0.58 : effectivelyMuted ? 0.65 : isSleeping ? 0.78 : 1 }}
          >
            {agent ? (
              <View className="relative">
                <BloubAvatarThumbnail
                  agentId={agent.id}
                  serverId={agent.serverId}
                  hue={agent.avatarHue}
                  seed={agent.avatarSeed}
                  size={44}
                />
                {waitReason ? <AgentWaitBadge reason={waitReason} /> : null}
              </View>
            ) : channel && rowType === "direct" && agentsMap ? (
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
                {unread && !effectivelyMuted ? <View className="size-2 rounded-full bg-accent" /> : null}
                <Typography.Paragraph
                  className="min-w-0 shrink"
                  weight={unread && !effectivelyMuted ? "semibold" : "medium"}
                  numberOfLines={1}
                  style={typeScale.rowTitle}
                >
                  {label}
                </Typography.Paragraph>
                {agent ? (
                  <View className="rounded bg-control px-1 py-0.5">
                    <Typography.Paragraph
                      weight="semibold"
                      className="text-muted"
                      style={{ fontSize: 10, lineHeight: 12 }}
                    >
                      {t("workspace.member.ai")}
                    </Typography.Paragraph>
                  </View>
                ) : null}
                {isWorking && !waitReason ? <Activity size={13} color={iconColor} strokeWidth={2.2} /> : null}
                <View className="flex-1" />
                {hasDraft ? <Pencil size={12} color={iconColor} strokeWidth={2} /> : null}
                {isSleeping ? <Moon size={13} color={iconColor} strokeWidth={2} /> : null}
                {effectivelyMuted ? <BellOff size={13} color={iconColor} strokeWidth={2} /> : null}
                {waitReason ? (
                  <AgentWaitChip reason={waitReason} />
                ) : hasFailedTurn ? (
                  <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
                    {t("mobile.workspace.status.failedTurn")}
                  </Typography.Paragraph>
                ) : mentionCount > 0 && !effectivelyMuted ? (
                  <View className="min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5">
                    <Typography.Paragraph
                      weight="semibold"
                      className="text-accent-foreground"
                      style={{ fontSize: 11, lineHeight: 13 }}
                    >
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
  const isFocused = useIsFocused();
  const { isLoaderPresent } = useAppLoadingOverlay();
  const workspace = useMobileWorkspaceReader();
  const { session } = useMobileSession();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const hasHiddenChats = useMobileWorkspaceSelector(
    (current) => current.hiddenAgents.length > 0 || current.hiddenChannelIds.length > 0,
  );
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const serverDirectoryState = useMobileWorkspaceSelector((current) => current.serverDirectoryState);
  const serverDirectoryError = useMobileWorkspaceSelector((current) => current.serverDirectoryError);
  const showingCopy = useMobileWorkspaceSelector((current) => current.showingCopy);

  const serverId = activeServer.id;
  const spaces = useServerSpaces(serverId);
  const sidebar = useServerSidebar(serverId);
  const channels = useChannelList(serverId);
  const channelsSupported = useMobileWorkspaceSelector((current) =>
    Boolean(current.capabilitiesByServer.get(current.activeServer.id)?.includes(CHANNEL_CHATS_CAPABILITY)),
  );
  const { activeMembers } = useServerMembers(serverId);
  const unreadAgentIds = useUnreadAgentIds();
  const unreadCounts = useUnreadCounts();
  const waitingAgentIds = useWaitingAgentIds();
  const readRevision = useWorkspaceReadRevision(serverId);
  const openedAgentIds = useOpenedAgentIds(serverId);
  const drafts = useWorkspaceDrafts(serverId);

  const search = useHomeSearch();
  const searchBlurTarget = useRef<ViewInstance>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [dmAgentsByServer, setDmAgentsByServer] = useState<Record<string, ServerDmAgentsState>>(() =>
    Object.fromEntries(dmAgentsCacheByServer),
  );
  const dmAgentsRunRef = useRef(0);
  const [mentionsByServer, setMentionsByServer] = useState<Record<string, ChannelMentionCounts>>({});
  const activityRunRef = useRef(0);

  const hasSelectedServer = servers.some((server) => server.id === serverId);
  const directoryError = serverDirectoryState === "error" && !hasSelectedServer;
  const online = showsOnline(activeServer);
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = canAdministerServer(activeServer.role);
  const mutedColor = String(useThemeColor("muted"));
  const showLoader =
    (serverDirectoryState === "loading" && servers.length === 0) ||
    (hasSelectedServer && activeServer.initialConnectionPending && !showingCopy);
  const listReady = !showLoader && !isLoaderPresent;

  useEffect(() => {
    if (!listReady || !hasSelectedServer) return;
    if (agents.length > 0 || channels.length > 0 || online) {
      recordConnectTiming("first_content_painted", showingCopy ? "local_copy" : "live", true);
    }
  }, [agents.length, channels.length, hasSelectedServer, listReady, online, showingCopy]);

  useScreenLoadingLabel(
    "/chat",
    showLoader ? t(hasSelectedServer ? "mobile.agent.home.connecting" : "mobile.agent.home.loadingServers") : null,
  );

  // Register the home-search opener even before `HomeSearchBar` mounts so requests from Today,
  // Inbox, More, or quick actions open search immediately.
  const openSearchRef = useRef(search.openSearch);
  openSearchRef.current = search.openSearch;
  const forkHostRef = useRef(forkHost);
  forkHostRef.current = forkHost;
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  const showSearchBar = search.open || search.mounted || search.result !== null;
  useEffect(() => {
    if (!listReady) return;
    if (!hasSelectedServer) {
      setHomeSearchUnavailable(true);
      return () => setHomeSearchUnavailable(false);
    }
    setHomeSearchUnavailable(false);
    if (showSearchBar) return;
    setHomeSearchOpener(() => {
      if (forkHostRef.current) {
        pushGuarded({ pathname: "/workspace-search", params: { serverId: serverIdRef.current } });
      } else {
        openSearchRef.current();
      }
    });
    return () => setHomeSearchOpener(null);
  }, [hasSelectedServer, listReady, showSearchBar]);

  useEffect(() => {
    if (!search.open) return;
    const frame = requestAnimationFrame(() => {
      if (!search.input.current?.isFocused()) search.input.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [search.input, search.open]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsMap = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const activeAgentIdsKey = useMemo(() => activeAgents.map((agent) => agent.id).join(","), [activeAgents]);
  const hasDeletedChannels = useMemo(() => channels.some((channel) => channel.archived), [channels]);
  const openChannels = useMemo(() => channels.filter((channel) => !channel.archived), [channels]);
  const channelUnreadKey = useMemo(
    () => openChannels.map((channel) => `${channel.id}:${channel.unreadCount}`).join(","),
    [openChannels],
  );

  const readerId = resolveChannelReaderId(activeServer.membershipId, session?.user.id, activeServer.memberId);
  const directory = useMemo<ChannelDirectory>(() => {
    const isReader = createChannelReaderMatcher(activeServer.membershipId, session?.user.id, activeServer.memberId);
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
    activeServer.memberId,
    activeServer.membershipId,
    readerId,
    serverAgents,
    session?.user.avatarUrl,
    session?.user.email,
    session?.user.id,
    session?.user.name,
  ]);

  // Fetch unread mentions/replies per channel from workspaceActivity (matches desktop `mentionCounts`).
  useEffect(() => {
    if (!forkHost || !live || !isFocused || !hasSelectedServer || !channelsSupported) return;
    void readRevision;
    void channelUnreadKey;
    const run = ++activityRunRef.current;
    const timer = setTimeout(() => {
      void workspace()
        .channelsApi(serverId)
        .workspaceActivity({ limit: WORKSPACE_ACTIVITY_LIMIT })
        .then((data) => {
          if (run !== activityRunRef.current) return;
          const all: Record<string, number> = {};
          const onlyMentions: Record<string, number> = {};
          for (const item of data.items) {
            if (!item.unread) continue;
            if (item.kind === "mention" || item.kind === "reply") {
              all[item.channelId] = (all[item.channelId] ?? 0) + 1;
            }
            if (item.kind === "mention") {
              onlyMentions[item.channelId] = (onlyMentions[item.channelId] ?? 0) + 1;
            }
          }
          setMentionsByServer((current) => ({ ...current, [serverId]: { all, onlyMentions } }));
        })
        .catch(() => undefined);
    }, ACTIVITY_REFRESH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    channelUnreadKey,
    channelsSupported,
    forkHost,
    hasSelectedServer,
    isFocused,
    live,
    readRevision,
    serverId,
    workspace,
  ]);

  // Fetch DM eligibility and recents per server (matches Web `workspace-controller.ts` refreshDmAgents).
  useEffect(() => {
    if (!forkHost || !live || !isFocused || !hasSelectedServer) return;
    void activeAgentIdsKey;
    const run = ++dmAgentsRunRef.current;
    void workspace()
      .channelsApi(serverId)
      .workspaceDmAgents()
      .then((result) => {
        if (run !== dmAgentsRunRef.current) return;
        const nextState: ServerDmAgentsState = {
          dmAgentIds: result.agentIds,
          mainChatAgentIds: result.mainChatAgentIds ?? [],
          recentAgentIds: result.recentAgentIds ?? null,
          settled: true,
        };
        cacheServerDmAgents(serverId, nextState);
        setDmAgentsByServer((current) => ({ ...current, [serverId]: nextState }));
      })
      .catch(() => {
        if (run !== dmAgentsRunRef.current) return;
        // Older hosts without the route let the reader message every agent the list shows.
        setDmAgentsByServer((current) => {
          if (current[serverId]?.settled) return current;
          const fallbackState: ServerDmAgentsState = {
            dmAgentIds: null,
            mainChatAgentIds: [],
            recentAgentIds: null,
            settled: true,
          };
          return { ...current, [serverId]: fallbackState };
        });
      });
  }, [activeAgentIdsKey, forkHost, hasSelectedServer, isFocused, live, serverId, workspace]);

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

  const dmAgentsState = dmAgentsByServer[serverId] ?? EMPTY_DM_AGENTS;
  const dmAgentSet = useMemo(
    () => (dmAgentsState.dmAgentIds ? new Set(dmAgentsState.dmAgentIds) : null),
    [dmAgentsState.dmAgentIds],
  );
  const mainChatAgentSet = useMemo(() => new Set(dmAgentsState.mainChatAgentIds), [dmAgentsState.mainChatAgentIds]);
  const recentAgentSet = useMemo(
    () => (dmAgentsState.recentAgentIds ? new Set(dmAgentsState.recentAgentIds) : null),
    [dmAgentsState.recentAgentIds],
  );

  const draftIds = useMemo<ReadonlySet<string>>(() => {
    if (drafts.length === 0) return EMPTY_STRING_SET;
    const ids = new Set<string>();
    for (const draft of drafts) {
      if (!draft.text.trim()) continue;
      ids.add(draft.kind === "agent" ? agentDmConversationId(draft.targetId) : draft.targetId);
    }
    return ids;
  }, [drafts]);

  const mentionCounts = mentionsByServer[serverId] ?? EMPTY_MENTION_COUNTS;

  const spaceChannels = useMemo(
    () =>
      openChannels.filter(
        (channel) =>
          membership.channelInCurrent(channel.id) &&
          isChannelReader(directory, activeServer.membershipId, session?.user.id, channel, activeServer.memberId),
      ),
    [activeServer.memberId, activeServer.membershipId, directory, membership, openChannels, session?.user.id],
  );

  const spaceAgents = useMemo(
    () => activeAgents.filter((agent) => membership.agentInCurrent(agent.id)),
    [activeAgents, membership],
  );

  const channelRows = useMemo<MobileChannelSidebarRow[]>(() => {
    const base: MobileChannelSidebarRow[] = spaceChannels
      .filter((channel) => channelKind(channel) === "channel")
      .map((channel) => {
        const level = workspaceNotifyLevel(sidebar.prefs, channel.id);
        const isMuted = mutedSet.has(channel.id) || level === "nothing";
        const mentions =
          channel.unreadCount <= 0 || isMuted
            ? 0
            : level === "mentions"
              ? (mentionCounts.onlyMentions[channel.id] ?? 0)
              : (mentionCounts.all[channel.id] ?? 0);
        return {
          id: channel.id,
          name: channel.name,
          unread: channel.unreadCount > 0,
          mentionCount: mentions,
          muted: isMuted,
          activityAt: channelActivityAt(channel),
          channel,
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));
    return inOrder(base, sidebar.prefs.order.channels);
  }, [mentionCounts, mutedSet, sidebar.prefs, spaceChannels]);

  const directRows = useMemo<MobileDirectSidebarRow[]>(() => {
    const isOwner = activeServer.role === "owner";
    const agentDmIsMainChat = (agentId: string) => isOwner || mainChatAgentSet.has(agentId);
    const agentsWithChannel = new Set<string>();
    const channelDms: MobileDirectSidebarRow[] = [];

    for (const channel of spaceChannels) {
      if (channelKind(channel) === "channel") continue;
      if (closedSet.has(channel.id) && channel.unreadCount === 0) continue;
      const soleAgent = soleAgentOf(directory, channel);
      if (soleAgent && agentDmIsMainChat(soleAgent) && !channel.lastMessage) continue;
      if (soleAgent && !agentDmIsMainChat(soleAgent)) agentsWithChannel.add(soleAgent);
      const displayName = conversationName(directory, channel);
      const others = otherMembers(directory, channel);
      const level = workspaceNotifyLevel(sidebar.prefs, channel.id);
      const isMuted = mutedSet.has(channel.id) || level === "nothing";
      const mentions =
        channel.unreadCount <= 0 || isMuted
          ? 0
          : level === "mentions"
            ? (mentionCounts.onlyMentions[channel.id] ?? 0)
            : channel.unreadCount;
      channelDms.push({
        id: channel.id,
        members: others.length > 0 ? others.map((member) => ({ name: member.name })) : [{ name: displayName }],
        displayName,
        unread: channel.unreadCount > 0,
        mentionCount: mentions,
        muted: isMuted,
        activityAt: channelActivityAt(channel),
        targetKind: "channel",
        channel,
      });
    }
    channelDms.sort((left, right) => (right.activityAt ?? 0) - (left.activityAt ?? 0));

    const showAgentRow = (agentId: string): boolean => {
      if (waitingAgentIds.has(agentId) || unreadAgentSet.has(agentId)) return true;
      if (closedSet.has(agentDmConversationId(agentId))) return false;
      // Avoid flashing all 152 agents on a forkHost before workspaceDmAgents resolves its recents list.
      if (forkHost && !dmAgentsState.settled) return openedAgentIds.has(agentId);
      return !recentAgentSet || recentAgentSet.has(agentId) || openedAgentIds.has(agentId);
    };

    const agentDms: MobileDirectSidebarRow[] = spaceAgents
      .filter(
        (agent) =>
          !agentsWithChannel.has(agent.id) &&
          (dmAgentSet === null || dmAgentSet.has(agent.id)) &&
          showAgentRow(agent.id),
      )
      .map((agent) => {
        const id = agentDmConversationId(agent.id);
        const isUnread = unreadAgentSet.has(agent.id);
        const isWaiting = waitingAgentIds.has(agent.id);
        const level = workspaceNotifyLevel(sidebar.prefs, id);
        const isMuted = mutedSet.has(id) || level === "nothing";
        const unreadCount = isUnread ? Math.max(1, unreadCounts[agent.id] ?? 1) : isWaiting ? 1 : 0;
        const countAsMainChat = agentDmIsMainChat(agent.id) || !dmAgentsState.settled;
        return {
          id,
          members: [{ name: agent.name }],
          displayName: agent.name,
          unread: isUnread,
          mentionCount: !isMuted && countAsMainChat ? unreadCount : 0,
          muted: isMuted,
          needsYou: isWaiting,
          targetKind: "agent" as const,
          agent,
        };
      });

    return inOrder([...channelDms, ...agentDms], sidebar.prefs.order.direct);
  }, [
    activeServer.role,
    closedSet,
    directory,
    dmAgentSet,
    dmAgentsState.settled,
    forkHost,
    mainChatAgentSet,
    mentionCounts,
    mutedSet,
    openedAgentIds,
    recentAgentSet,
    sidebar.prefs,
    spaceAgents,
    spaceChannels,
    unreadAgentSet,
    unreadCounts,
    waitingAgentIds,
  ]);

  const sections = useMemo(
    () =>
      sidebarSections({
        channels: channelRows,
        direct: directRows,
        prefs: sidebar.prefs,
        activeId: undefined,
        draftIds,
        filtering: false,
      }),
    [channelRows, directRows, draftIds, sidebar.prefs],
  );

  const flatRows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    for (const section of sections) {
      const collapsed = collapsedSet.has(section.id);
      const hasUnread = section.items.some((item) => rowNeedsReader(item.row));
      out.push({ kind: "section", id: `sec:${section.id}`, section, collapsed, hasUnread });
      const visibleItems = collapsed ? section.items.filter((item) => rowNeedsReader(item.row)) : section.items;
      if (!collapsed && section.items.length === 0 && section.kind === "custom") {
        out.push({ kind: "empty-section", id: `empty:${section.id}` });
      } else {
        for (const item of visibleItems) {
          out.push({ kind: "item", id: `item:${section.id}:${item.row.id}`, item });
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

  const handleLeaveChannel = useCallback(
    (channel: ChannelSummary) => {
      const text = currentText();
      const visibility = channelVisibility(channel);
      Alert.alert(
        text.t("workspace.confirm.leaveTitle", { name: `#${channel.name}` }),
        visibility === "private" ? text.t("workspace.confirm.leaveDescription") : text.t("workspace.details.leaveHint"),
        [
          { text: text.t("common.cancel"), style: "cancel" },
          {
            text: text.t("workspace.details.leaveButton"),
            style: "destructive",
            onPress: () => {
              void (async () => {
                try {
                  const ws = workspace();
                  await ws.channelStore.command(serverId, {
                    type: "leave",
                    operationId: Crypto.randomUUID(),
                    channelId: channel.id,
                  });
                  await ws.channelStore.refresh(serverId);
                  void haptics.notification("success");
                } catch (cause) {
                  void haptics.notification("error");
                  const errText = currentText();
                  showFailureAlert(
                    cause,
                    "settings",
                    errText.t("workspace.app.error.leave"),
                    errText.errorMessage(cause, errText.t("workspace.app.error.leave")),
                  );
                }
              })();
            },
          },
        ],
      );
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
    if (channelsSupported) {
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
    if (hasHiddenChats) {
      actions.push({
        id: "hidden-chats",
        title: t("mobile.agent.hidden.title"),
        image: "eye.slash",
      });
    }
    if (hasDeletedChannels) {
      actions.push({
        id: "deleted-chats",
        title: t("mobile.app.route.deletedChannels"),
        image: "archivebox",
      });
    }
    return actions;
  }, [channelsSupported, forkHost, hasDeletedChannels, hasHiddenChats, hasUnreadInSpace, markingAllRead, online, t]);

  const customSections = sidebar.prefs.sections ?? EMPTY_CUSTOM_SECTIONS;
  const otherSpaces = useMemo(
    () =>
      spaces.available && isAdmin
        ? spaces.data.spaces
            .filter((space) => space.id !== spaces.currentSpaceId)
            .map((space) => ({ id: space.id, name: space.name }))
        : EMPTY_OTHER_SPACES,
    [isAdmin, spaces.available, spaces.currentSpaceId, spaces.data.spaces],
  );

  const menuTemplates = useMemo<SharedRowMenuTemplates>(() => {
    const buildNotify = (active: "default" | WorkspaceNotifyLevel): MenuAction[] => [
      { id: "notify:default", title: t("workspace.header.notifyDefault"), state: active === "default" ? "on" : "off" },
      { id: "notify:all", title: t("workspace.header.notifyAll"), state: active === "all" ? "on" : "off" },
      {
        id: "notify:mentions",
        title: t("workspace.header.notifyMentions"),
        state: active === "mentions" ? "on" : "off",
      },
      {
        id: "notify:nothing",
        title: t("workspace.header.notifyNothing"),
        state: active === "nothing" ? "on" : "off",
      },
    ];
    return {
      notifyByLevel: {
        default: buildNotify("default"),
        all: buildNotify("all"),
        mentions: buildNotify("mentions"),
        nothing: buildNotify("nothing"),
      },
      moveSpaceSubactions: otherSpaces.map((space) => ({ id: `move-space:${space.id}`, title: space.name })),
      customSections,
      sectionNameById: new Map(customSections.map((sec) => [sec.id, sec.name])),
    };
  }, [customSections, otherSpaces, t]);

  const rowLayouts = useMemo(() => {
    const layouts: { length: number; offset: number }[] = [];
    let offset = 0;
    for (const row of flatRows) {
      const length =
        row.kind === "section"
          ? SECTION_ROW_HEIGHT
          : row.kind === "empty-section"
            ? EMPTY_SECTION_ROW_HEIGHT
            : CONVERSATION_ROW_HEIGHT;
      layouts.push({ length, offset });
      offset += length;
    }
    return layouts;
  }, [flatRows]);

  const getItemLayout = useCallback(
    (_data: ArrayLike<FlatRow> | null | undefined, index: number) => {
      const layout = rowLayouts[index];
      if (layout) return { length: layout.length, offset: layout.offset, index };
      return { length: CONVERSATION_ROW_HEIGHT, offset: index * CONVERSATION_ROW_HEIGHT, index };
    },
    [rowLayouts],
  );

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
          <View className="h-9 justify-center px-4">
            <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.caption}>
              {t("workspace.sidebar.sectionEmpty")}
            </Typography.Paragraph>
          </View>
        );
      }
      const sectionItem = item.item;
      const id = sectionItem.row.id;
      const isAgentDm =
        sectionItem.type === "direct" && sectionItem.row.targetKind === "agent" && Boolean(sectionItem.row.agent);
      const agent = isAgentDm ? sectionItem.row.agent : undefined;
      const channel = sectionItem.type === "channel" ? sectionItem.row.channel : sectionItem.row.channel;
      const label = agent
        ? agent.name
        : sectionItem.type === "direct"
          ? sectionItem.row.displayName
          : (channel?.name ?? "");
      const canMoveSpace =
        sectionItem.type === "channel"
          ? true
          : sectionItem.row.targetKind === "agent"
            ? Boolean(sectionItem.row.agent)
            : Boolean(sectionItem.row.channel && !isSoleAgentDmChannel(sectionItem.row.channel));
      return (
        <WorkspaceConversationRow
          serverId={serverId}
          conversationId={id}
          rowType={sectionItem.type}
          label={label}
          unread={Boolean(sectionItem.row.unread)}
          hasDraft={Boolean(sectionItem.row.draft)}
          mentionCount={sectionItem.row.mentionCount ?? 0}
          agent={agent}
          channel={channel}
          agentsMap={sectionItem.type === "direct" && !agent ? agentsMap : undefined}
          menuTemplates={menuTemplates}
          canMoveSpace={canMoveSpace}
          forkHost={forkHost}
          currentSectionId={sectionOf(sidebar.prefs, id)}
          starred={starredSet.has(id)}
          muted={mutedSet.has(id)}
          notifyLevel={workspaceNotifyLevel(sidebar.prefs, id)}
          onMarkChannelRead={handleMarkChannelRead}
          onMarkChannelUnread={handleMarkChannelUnread}
          onLeaveChannel={handleLeaveChannel}
        />
      );
    },
    [
      agentsMap,
      forkHost,
      handleLeaveChannel,
      handleMarkChannelRead,
      handleMarkChannelUnread,
      handleToggleSection,
      menuTemplates,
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
        onSearch={forkHost ? undefined : search.openSearch}
        overflowActions={overflowActions}
        onOverflowAction={(actionId) => {
          if (actionId === "jump-to") pushGuarded({ pathname: "/jump-to", params: { serverId } });
          else if (actionId === "new-message") pushGuarded({ pathname: "/new-message", params: { serverId } });
          else if (actionId === "browse-channels") pushGuarded({ pathname: "/browse-channels", params: { serverId } });
          else if (actionId === "workspace-search")
            pushGuarded({ pathname: "/workspace-search", params: { serverId } });
          else if (actionId === "mark-all-read") void handleMarkSpaceAllRead();
          else if (actionId === "new-section")
            pushGuarded({ pathname: "/section-form", params: { serverId, mode: "workspace" } });
          else if (actionId === "hidden-chats") pushGuarded("/hidden-chats");
          else if (actionId === "deleted-chats") pushGuarded({ pathname: "/deleted-chats", params: { serverId } });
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
                pushGuarded({ pathname: "/jump-to", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Compass size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.app.switcher.jump")}
              </Typography.Paragraph>
            </Pressable>

            {channelsSupported ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("workspace.app.menu.browseChannels")}
                onPress={() => {
                  void haptics.impact("soft");
                  pushGuarded({ pathname: "/browse-channels", params: { serverId } });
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
                pushGuarded({ pathname: "/new-message", params: { serverId } });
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
        {!listReady ? null : !hasAnyConversations && online && !directoryError ? (
          <View className="flex-1">
            {hasSelectedServer ? <NeedsYouEntry serverId={serverId} /> : null}
            {spaceAgents.length === 0 ? (
              <View className="flex-1 items-center justify-center px-6">
                <EmptyAgentsScene onAddAgent={() => pushGuarded("/add-agent")} />
                {channelsSupported ? (
                  <Button
                    variant="secondary"
                    className="mt-3"
                    onPress={() => pushGuarded({ pathname: "/add-channel", params: { serverId } })}
                  >
                    <Button.Label>{t("workspace.app.menu.createChannel")}</Button.Label>
                  </Button>
                ) : null}
              </View>
            ) : (
              <View className="flex-1 items-center justify-center gap-3 px-8 py-16">
                <Typography.Heading type="h4" align="center">
                  {t("workspace.dms.emptyTitle")}
                </Typography.Heading>
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {t("workspace.dms.empty")}
                </Typography.Paragraph>
                <View className="flex-row items-center gap-2 pt-1">
                  <Button
                    variant="secondary"
                    onPress={() => pushGuarded({ pathname: "/new-message", params: { serverId } })}
                  >
                    <Button.Label>{t("workspace.sidebar.newMessage")}</Button.Label>
                  </Button>
                  {channelsSupported ? (
                    <Button
                      variant="secondary"
                      onPress={() => pushGuarded({ pathname: "/add-channel", params: { serverId } })}
                    >
                      <Button.Label>{t("workspace.app.menu.createChannel")}</Button.Label>
                    </Button>
                  ) : null}
                </View>
              </View>
            )}
          </View>
        ) : !hasAnyConversations && (!online || directoryError) ? (
          <View className="flex-1">
            {hasSelectedServer ? <NeedsYouEntry serverId={serverId} /> : null}
            <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
              <View className="size-16 items-center justify-center rounded-3xl bg-control">
                <WifiOff size={28} color={mutedColor} strokeWidth={1.6} />
              </View>
              <View className="items-center gap-1.5">
                <Typography.Heading type="h4" align="center">
                  {directoryError ? t("mobile.workspace.status.offline") : serverStatusLabel(activeServer, t)}
                </Typography.Heading>
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {directoryError && serverDirectoryError ? serverDirectoryError : t("mobile.browser.status.offline")}
                </Typography.Paragraph>
              </View>
              {hasSelectedServer || directoryError ? (
                <Button
                  variant="secondary"
                  onPress={() => {
                    void haptics.impact("soft");
                    if (hasSelectedServer) {
                      void workspace()
                        .refreshServer(serverId)
                        .catch(() => undefined);
                    } else {
                      void workspace()
                        .refreshServers()
                        .catch(() => undefined);
                    }
                  }}
                >
                  <Button.Label>{t("common.tryAgain")}</Button.Label>
                </Button>
              ) : null}
            </View>
          </View>
        ) : (
          <FlatList
            data={flatRows}
            keyExtractor={(row) => row.id}
            renderItem={renderRow}
            getItemLayout={getItemLayout}
            windowSize={7}
            maxToRenderPerBatch={10}
            initialNumToRender={14}
            contentContainerStyle={{ paddingBottom: insets.bottom + HOME_SEARCH_HEIGHT + 24 }}
            ListHeaderComponent={hasSelectedServer ? <NeedsYouEntry serverId={serverId} /> : undefined}
          />
        )}
      </HomeSearchList>

      {listReady && hasSelectedServer ? <HomeSearchResults search={search} barHeight={0} /> : null}
      {listReady && hasSelectedServer && showSearchBar ? (
        <HomeSearchBar search={search} blurTarget={searchBlurTarget} />
      ) : null}
    </View>
  );
}
