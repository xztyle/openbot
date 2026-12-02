import { NativeTabs } from "expo-router/native-tabs";
import { useEffect, useMemo, useState } from "react";
import { useDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useWorkspaceReadRevision } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces, useSpaceUnreadSummary } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";

export const unstable_settings = {
  initialRouteName: "chat",
};

export default function WorkspaceTabsLayout() {
  const { t } = useText();
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const spaces = useServerSpaces(activeServer.id);
  const decisionQueue = useDecisionQueue(activeServer.id, { poll: false });
  const unreadSummary = useSpaceUnreadSummary(activeServer.id);
  const forkHost = useIsForkHost(activeServer.id);
  const online = showsOnline(activeServer);
  const readRevision = useWorkspaceReadRevision(activeServer.id);

  const [activityUnreadChannelIds, setActivityUnreadChannelIds] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!forkHost || !online) {
      setActivityUnreadChannelIds([]);
      return;
    }
    void readRevision;
    let cancelled = false;
    void workspace()
      .channelsApi(activeServer.id)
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
        setActivityUnreadChannelIds([...channelIds]);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeServer.id, forkHost, online, readRevision, workspace]);

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const hasUnreadActivity = useMemo(
    () => activityUnreadChannelIds.some((channelId) => membership.channelInCurrent(channelId)),
    [activityUnreadChannelIds, membership],
  );

  const needsYouCount = decisionQueue.all.length;

  const currentUnread = unreadSummary.bySpace[spaces.currentSpaceId];
  const chatBadge =
    currentUnread && currentUnread.mentions > 0
      ? currentUnread.mentions > 99
        ? "99+"
        : String(currentUnread.mentions)
      : currentUnread?.unread
        ? "•"
        : undefined;

  const todayBadge = needsYouCount > 0 ? (needsYouCount > 99 ? "99+" : String(needsYouCount)) : undefined;
  const inboxBadge = currentUnread?.unread || (currentUnread?.mentions ?? 0) > 0 || hasUnreadActivity ? "•" : undefined;

  return (
    <NativeTabs>
      <NativeTabs.Trigger name="today">
        <NativeTabs.Trigger.Icon
          sf={{ default: "sun.max", selected: "sun.max.fill" }}
          md={{ default: "wb_sunny", selected: "wb_sunny" }}
        />
        <NativeTabs.Trigger.Label>{t("workspace.view.today")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!todayBadge}>{todayBadge}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="chat">
        <NativeTabs.Trigger.Icon
          sf={{ default: "bubble.left.and.bubble.right", selected: "bubble.left.and.bubble.right.fill" }}
          md={{ default: "chat_bubble_outline", selected: "chat_bubble" }}
        />
        <NativeTabs.Trigger.Label>{t("workspace.phone.chat")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!chatBadge}>{chatBadge}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="agents">
        <NativeTabs.Trigger.Icon
          sf={{ default: "person.2", selected: "person.2.fill" }}
          md={{ default: "groups", selected: "groups" }}
        />
        <NativeTabs.Trigger.Label>{t("workspace.phone.agents")}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="inbox">
        <NativeTabs.Trigger.Icon
          sf={{ default: "tray", selected: "tray.fill" }}
          md={{ default: "inbox", selected: "inbox" }}
        />
        <NativeTabs.Trigger.Label>{t("workspace.phone.inbox")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!inboxBadge}>{inboxBadge}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="more">
        <NativeTabs.Trigger.Icon
          sf={{ default: "ellipsis.circle", selected: "ellipsis.circle.fill" }}
          md={{ default: "more_horiz", selected: "more_horiz" }}
        />
        <NativeTabs.Trigger.Label>{t("workspace.phone.more")}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
