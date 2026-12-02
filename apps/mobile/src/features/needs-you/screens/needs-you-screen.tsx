import type { DecisionItem } from "@openbot/team-client/decision-queue";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { useDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { TodayDecisionCard } from "@/features/today/components/today-decision-card";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { markAgentDmOpened } from "@/features/workspace/screens/workspace-chat-tab-screen";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

/**
 * Needs you sheet: displays every unified decision item waiting on the owner for this server
 * (attention cards, approvals, browser takeovers, loop decisions, insight alerts, learning
 * proposals, and guardrail blocks) using the shared decision queue without starting a second poller.
 */
export function NeedsYouScreen() {
  const { t } = useText();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const queue = useDecisionQueue(serverId, { poll: false });
  const byId = useMemo(
    () => new Map(agents.filter((agent) => agent.serverId === serverId).map((agent) => [agent.id, agent])),
    [agents, serverId],
  );

  // Replace the formSheet cleanly when navigating to the underlying conversation or business view.
  const openItemFromSheet = useCallback(
    (item: DecisionItem) => {
      void haptics.impact("soft");
      switch (item.source.kind) {
        case "loop-decision":
          if (item.source.decision.spaceId) {
            actions.spacesStore.selectSpace(serverId, item.source.decision.spaceId);
          }
          router.replace({
            pathname: "/business/loops",
            params: {
              serverId,
              loopId: item.source.decision.loopId,
              decisionId: item.source.decision.id,
            },
          });
          return;
        case "insight-alert":
          router.replace({ pathname: "/business/money", params: { serverId, tab: "briefing" } });
          return;
        case "learning-proposal": {
          const entrySource = item.source.entry.source;
          const tab = entrySource === "playbook" ? "playbooks" : entrySource === "learning" ? "learning" : "reviews";
          router.replace({ pathname: "/business/reviews", params: { serverId, tab } });
          return;
        }
        case "guardrail-pause":
        case "injection-blocked":
          router.replace({ pathname: "/business/trust", params: { serverId, tab: "guardrails" } });
          return;
        case "attention":
          if (item.channelId) {
            actions.spacesStore.followConversation(serverId, { channelId: item.channelId });
            router.replace({ pathname: "/channel/[channelId]", params: { channelId: item.channelId, serverId } });
            return;
          }
          if (item.agentId) {
            actions.spacesStore.followConversation(serverId, { agentId: item.agentId });
            actions.sidebarStore.reopenDm(serverId, agentDmConversationId(item.agentId));
            markAgentDmOpened(serverId, item.agentId);
            router.replace({ pathname: "/chat/[agentId]", params: { agentId: item.agentId } });
          }
          return;
      }
    },
    [actions.sidebarStore, actions.spacesStore, serverId],
  );

  const sheetQueue = useMemo(() => ({ ...queue, openItem: openItemFromSheet }), [openItemFromSheet, queue]);

  return (
    <SheetScrollView
      contentContainerClassName="gap-4 px-5 pb-safe-offset-5 pt-7"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <View className="items-center gap-2 px-4">
        <Typography.Heading type="h4" align="center">
          {t("mobile.workspace.needsYou.title")}
        </Typography.Heading>
        <Typography.Paragraph type="body-xs" align="center" className="text-text-secondary">
          {queue.all.length === 0 ? t("mobile.workspace.needsYou.empty") : t("mobile.workspace.needsYou.body")}
        </Typography.Paragraph>
      </View>
      {queue.all.map((item) => (
        <TodayDecisionCard
          key={item.key}
          item={item}
          agent={item.agentId ? byId.get(item.agentId) : undefined}
          online={online}
          queue={sheetQueue}
        />
      ))}
    </SheetScrollView>
  );
}
