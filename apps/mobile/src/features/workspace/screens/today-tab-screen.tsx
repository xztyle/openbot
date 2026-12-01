import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import CheckCircle2 from "lucide-react-native/icons/circle-check";
import { useMemo } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { PinnedCard } from "@/features/needs-you/components/pinned-card";
import { CHAT_CARD_KIND, isPinnedCard, sortNeedsYou } from "@/features/needs-you/model/needs-you";
import { waitedText } from "@/features/needs-you/model/waited-text";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useAttentionItems } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import { type MobileAgent, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

function openAttentionChat(item: AgentAttentionItem) {
  void haptics.impact("soft");
  router.push({ pathname: "/chat/[agentId]", params: { agentId: item.agentId } });
}

function TodayChatCardRow({
  item,
  agent,
  onPress,
}: {
  item: AgentAttentionItem;
  agent: MobileAgent | undefined;
  onPress: () => void;
}) {
  const text = useText();
  const { t } = text;
  const name = agent?.name ?? t("mobile.workspace.needsYou.unknownAgent");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name })}
      onPress={onPress}
      className="flex-row items-center gap-3 rounded-[22px] bg-grouped px-3.5 py-3"
      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1, borderCurve: "continuous" })}
    >
      {agent ? (
        <BloubAvatar
          agentId={agent.id}
          serverId={agent.serverId}
          hue={agent.avatarHue}
          seed={agent.avatarSeed}
          size={40}
          animateIdle={false}
        />
      ) : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
          {t("mobile.workspace.needsYou.row", { name, what: t(CHAT_CARD_KIND[item.kind]) })}
        </Typography.Paragraph>
        {item.summary ? (
          <Typography.Paragraph type="body-sm" numberOfLines={2} className="text-text-secondary">
            {item.summary}
          </Typography.Paragraph>
        ) : null}
        <Typography.Paragraph type="body-xs" className="text-muted">
          {waitedText(Date.now() - Date.parse(item.createdAt), text)}
        </Typography.Paragraph>
      </View>
    </Pressable>
  );
}

/**
 * Today tab: space-scoped Needs you items and quick overview of what waits on the owner.
 * Ready for Phase 3 expansion (working now, morning briefing, spend, and goals).
 */
export function TodayTabScreen() {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const spaces = useServerSpaces(activeServer.id);
  const allAttention = useAttentionItems(activeServer.id);
  const successColor = String(useCSSVariable("--openbot-success-text"));

  const online = showsOnline(activeServer);
  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === activeServer.id),
    [agents, activeServer.id],
  );
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const { spaceItems, otherSpacesCount } = useMemo(() => {
    const sorted = sortNeedsYou(allAttention);
    const inSpace: AgentAttentionItem[] = [];
    let elsewhere = 0;
    for (const item of sorted) {
      if (membership.agentInCurrent(item.agentId)) inSpace.push(item);
      else elsewhere += 1;
    }
    return { spaceItems: inSpace, otherSpacesCount: elsewhere };
  }, [allAttention, membership]);

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar />
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
      >
        <View className="flex-row items-baseline justify-between px-1">
          <Typography.Heading type="h3">{t("workspace.view.today")}</Typography.Heading>
          {spaceItems.length > 0 ? (
            <Typography.Paragraph type="body-xs" className="font-medium text-accent-text">
              {t("workspace.today.waiting", { count: spaceItems.length })}
            </Typography.Paragraph>
          ) : null}
        </View>

        {spaceItems.length === 0 ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped px-6 py-10">
            <CheckCircle2 size={32} color={successColor} strokeWidth={1.8} />
            <Typography.Heading type="h4" align="center">
              {t("workspace.needsYou.title")}
            </Typography.Heading>
            <Typography.Paragraph align="center" className="text-text-secondary">
              {t("workspace.today.nothingWaits")}
            </Typography.Paragraph>
          </View>
        ) : (
          <View className="gap-3">
            {spaceItems.map((item) => {
              const agent = agentsById.get(item.agentId);
              const open = () => openAttentionChat(item);
              return isPinnedCard(item) ? (
                <PinnedCard
                  key={`${item.kind}:${String(item.requestId)}`}
                  item={item}
                  serverId={activeServer.id}
                  agentName={agent?.name ?? t("mobile.workspace.needsYou.unknownAgent")}
                  canAnswer={online}
                  onReply={agent ? open : undefined}
                />
              ) : (
                <TodayChatCardRow
                  key={`${item.kind}:${String(item.requestId)}`}
                  item={item}
                  agent={agent}
                  onPress={open}
                />
              );
            })}
          </View>
        )}

        {otherSpacesCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void haptics.impact("soft");
              router.push("/space-switcher");
            }}
            className="items-center rounded-grouped bg-grouped px-4 py-3"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Typography.Paragraph type="body-sm" className="font-medium text-accent-text">
              {t("workspace.needsYou.otherSpaces", { count: otherSpacesCount })}
            </Typography.Paragraph>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}
