import { workspaceNotifyLevel } from "@openbot/contracts/ipc";
import { NativeTabs } from "expo-router/native-tabs";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { useOwnerAway } from "@/features/owner-away/model/use-owner-away";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useWorkspaceReadRevision } from "@/features/workspace/components/use-live-workspace";
import {
  useServerSidebar,
  useServerSpaces,
  useSpaceUnreadSummary,
} from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

/** Coalesces rapid `workspace-read-state-changed` bursts into one `workspaceActivity` read. */
const ACTIVITY_DEBOUNCE_MS = 400;

const EMPTY_CHANNEL_IDS: readonly string[] = [];

const TODAY_ICON_SF = { default: "sun.max", selected: "sun.max.fill" } as const;
const TODAY_ICON_MD = { default: "wb_sunny", selected: "wb_sunny" } as const;
const CHAT_ICON_SF = {
  default: "bubble.left.and.bubble.right",
  selected: "bubble.left.and.bubble.right.fill",
} as const;
const CHAT_ICON_MD = { default: "chat_bubble_outline", selected: "chat_bubble" } as const;
const AGENTS_ICON_SF = { default: "person.2", selected: "person.2.fill" } as const;
const AGENTS_ICON_MD = { default: "groups", selected: "groups" } as const;
const INBOX_ICON_SF = { default: "tray", selected: "tray.fill" } as const;
const INBOX_ICON_MD = { default: "inbox", selected: "inbox" } as const;
const MORE_ICON_SF = { default: "ellipsis.circle", selected: "ellipsis.circle.fill" } as const;
const MORE_ICON_MD = { default: "more_horiz", selected: "more_horiz" } as const;

interface ServerActivityUnread {
  readonly serverId: string;
  readonly channelIds: readonly string[];
}

interface ServerTodayBadgeState {
  readonly serverId: string;
  readonly value: string | undefined;
}

interface ServerUnreadBadgesState {
  readonly serverId: string;
  readonly chat: string | undefined;
  readonly inbox: string | undefined;
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export const unstable_settings = {
  initialRouteName: "chat",
};

/** Keeps the shared foreground owner-away heartbeat active without re-rendering `<NativeTabs>`. */
function OwnerAwayPoller({ serverId }: { serverId: string }) {
  useOwnerAway(serverId);
  return null;
}

/** Owns the shared decision-queue foreground poller and emits only scalar Today badge changes. */
function DecisionQueueBadgePoller({
  serverId,
  onBadgeChange,
}: {
  serverId: string;
  onBadgeChange: (serverId: string, value: string | undefined) => void;
}) {
  const decisionQueue = useDecisionQueue(serverId, { poll: true, requireFocus: false });
  const needsYouCount = decisionQueue.all.length;
  const todayBadge = needsYouCount > 0 ? (needsYouCount > 99 ? "99+" : String(needsYouCount)) : undefined;

  useLayoutEffect(() => {
    onBadgeChange(serverId, todayBadge);
  }, [onBadgeChange, serverId, todayBadge]);

  return null;
}

/** Tracks per-server space unread and activity state and emits only scalar Chat/Inbox badge changes. */
function TabUnreadBadgeWatcher({
  serverId,
  onBadgesChange,
}: {
  serverId: string;
  onBadgesChange: (serverId: string, chat: string | undefined, inbox: string | undefined) => void;
}) {
  const workspace = useMobileWorkspaceReader();
  const foreground = useAppForeground();
  const online = useMobileWorkspaceSelector((current) => {
    const server = current.servers.find((candidate) => candidate.id === serverId);
    return server ? showsOnline(server) : false;
  });
  const spaces = useServerSpaces(serverId);
  const sidebar = useServerSidebar(serverId);
  const unreadSummary = useSpaceUnreadSummary(serverId);
  const forkHost = useIsForkHost(serverId);
  const live = useIsServerLive(serverId);
  const readRevision = useWorkspaceReadRevision(serverId);

  const [activityUnread, setActivityUnread] = useState<ServerActivityUnread>(() => ({
    serverId,
    channelIds: EMPTY_CHANNEL_IDS,
  }));

  useEffect(() => {
    if (!forkHost || !online || !live) {
      setActivityUnread((current) =>
        current.serverId === serverId && current.channelIds.length === 0
          ? current
          : { serverId, channelIds: EMPTY_CHANNEL_IDS },
      );
      return;
    }
    if (!foreground) return;
    void readRevision;
    let cancelled = false;
    const timer = setTimeout(() => {
      void workspace()
        .channelsApi(serverId)
        .workspaceActivity({ limit: 30 })
        .then((activity) => {
          if (cancelled) return;
          const channelIds = new Set<string>();
          for (const item of activity.items) {
            if (item.unread) channelIds.add(item.channelId);
          }
          for (const thread of activity.threads) {
            if (thread.unreadCount > 0) channelIds.add(thread.channelId);
          }
          const nextChannelIds = channelIds.size === 0 ? EMPTY_CHANNEL_IDS : [...channelIds].sort();
          setActivityUnread((current) =>
            current.serverId === serverId && sameStringList(current.channelIds, nextChannelIds)
              ? current
              : { serverId, channelIds: nextChannelIds },
          );
        })
        .catch(() => undefined);
    }, ACTIVITY_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [foreground, forkHost, live, online, readRevision, serverId, workspace]);

  const activeActivityChannelIds =
    live && activityUnread.serverId === serverId ? activityUnread.channelIds : EMPTY_CHANNEL_IDS;

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const mutedChannelIds = useMemo(() => new Set(sidebar.prefs.muted ?? []), [sidebar.prefs.muted]);
  const hasUnreadActivity = useMemo(
    () =>
      activeActivityChannelIds.some(
        (channelId) =>
          !mutedChannelIds.has(channelId) &&
          workspaceNotifyLevel(sidebar.prefs, channelId) !== "nothing" &&
          membership.channelInCurrent(channelId),
      ),
    [activeActivityChannelIds, membership, mutedChannelIds, sidebar.prefs],
  );

  const currentUnread = unreadSummary.bySpace[spaces.currentSpaceId];
  const chatBadge =
    currentUnread && currentUnread.mentions > 0
      ? currentUnread.mentions > 99
        ? "99+"
        : String(currentUnread.mentions)
      : currentUnread?.unread
        ? "•"
        : undefined;
  const inboxBadge = currentUnread?.unread || (currentUnread?.mentions ?? 0) > 0 || hasUnreadActivity ? "•" : undefined;

  useLayoutEffect(() => {
    onBadgesChange(serverId, chatBadge, inboxBadge);
  }, [chatBadge, inboxBadge, onBadgesChange, serverId]);

  return null;
}

const WorkspaceTabsNavigator = memo(function WorkspaceTabsNavigator({
  todayBadge,
  chatBadge,
  inboxBadge,
}: {
  todayBadge: string | undefined;
  chatBadge: string | undefined;
  inboxBadge: string | undefined;
}) {
  const { t } = useText();

  return (
    <NativeTabs>
      <NativeTabs.Trigger name="today">
        <NativeTabs.Trigger.Icon sf={TODAY_ICON_SF} md={TODAY_ICON_MD} />
        <NativeTabs.Trigger.Label>{t("workspace.view.today")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!todayBadge}>{todayBadge}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="chat">
        <NativeTabs.Trigger.Icon sf={CHAT_ICON_SF} md={CHAT_ICON_MD} />
        <NativeTabs.Trigger.Label>{t("workspace.phone.chat")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!chatBadge}>{chatBadge}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="agents">
        <NativeTabs.Trigger.Icon sf={AGENTS_ICON_SF} md={AGENTS_ICON_MD} />
        <NativeTabs.Trigger.Label>{t("workspace.phone.agents")}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="inbox">
        <NativeTabs.Trigger.Icon sf={INBOX_ICON_SF} md={INBOX_ICON_MD} />
        <NativeTabs.Trigger.Label>{t("workspace.phone.inbox")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!inboxBadge}>{inboxBadge}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="more">
        <NativeTabs.Trigger.Icon sf={MORE_ICON_SF} md={MORE_ICON_MD} />
        <NativeTabs.Trigger.Label>{t("workspace.phone.more")}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
});

export default function WorkspaceTabsLayout() {
  const activeServerId = useMobileWorkspaceSelector((current) => current.activeServer.id);
  const [todayBadgeState, setTodayBadgeState] = useState<ServerTodayBadgeState>(() => ({
    serverId: activeServerId,
    value: undefined,
  }));
  const [unreadBadgesState, setUnreadBadgesState] = useState<ServerUnreadBadgesState>(() => ({
    serverId: activeServerId,
    chat: undefined,
    inbox: undefined,
  }));

  const handleTodayBadgeChange = useCallback((serverId: string, value: string | undefined) => {
    setTodayBadgeState((current) =>
      current.serverId === serverId && current.value === value ? current : { serverId, value },
    );
  }, []);

  const handleUnreadBadgesChange = useCallback(
    (serverId: string, chat: string | undefined, inbox: string | undefined) => {
      setUnreadBadgesState((current) =>
        current.serverId === serverId && current.chat === chat && current.inbox === inbox
          ? current
          : { serverId, chat, inbox },
      );
    },
    [],
  );

  const todayBadge = todayBadgeState.serverId === activeServerId ? todayBadgeState.value : undefined;
  const chatBadge = unreadBadgesState.serverId === activeServerId ? unreadBadgesState.chat : undefined;
  const inboxBadge = unreadBadgesState.serverId === activeServerId ? unreadBadgesState.inbox : undefined;

  return (
    <>
      <OwnerAwayPoller serverId={activeServerId} />
      <DecisionQueueBadgePoller serverId={activeServerId} onBadgeChange={handleTodayBadgeChange} />
      <TabUnreadBadgeWatcher serverId={activeServerId} onBadgesChange={handleUnreadBadgesChange} />
      <WorkspaceTabsNavigator todayBadge={todayBadge} chatBadge={chatBadge} inboxBadge={inboxBadge} />
    </>
  );
}
