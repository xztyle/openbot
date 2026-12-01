import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useMemo } from "react";
import { Pressable, View } from "react-native";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { PinnedCard } from "@/features/needs-you/components/pinned-card";
import { CHAT_CARD_KIND, isPinnedCard, sortNeedsYou } from "@/features/needs-you/model/needs-you";
import { waitedText } from "@/features/needs-you/model/waited-text";
import { useAttentionItems } from "@/features/workspace/components/use-live-workspace";
import { type MobileAgent, useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

/**
 * Needs you: every chat card and pinned card that waits for the owner on this server, the oldest first.
 * A pinned card answers in place. A chat card opens its chat, where the card is (a decision, a question,
 * an approval or a browser step), because its full content lives there.
 */
export function NeedsYouScreen() {
  const { t } = useText();
  const { activeServer, agents } = useMobileWorkspace();
  const items = sortNeedsYou(useAttentionItems(activeServer.id));
  const byId = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const online = activeServer.state === "online";

  return (
    <SheetScrollView contentContainerClassName="gap-4 px-5 pb-safe-offset-5 pt-7">
      <View className="items-center gap-2 px-4">
        <Typography.Heading type="h4" align="center">
          {t("mobile.workspace.needsYou.title")}
        </Typography.Heading>
        <Typography.Paragraph type="body-xs" align="center" className="text-text-secondary">
          {items.length === 0 ? t("mobile.workspace.needsYou.empty") : t("mobile.workspace.needsYou.body")}
        </Typography.Paragraph>
      </View>
      {items.map((item) => {
        const agent = byId.get(item.agentId);
        const open = () => openChat(item);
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
          <ChatCardRow key={`${item.kind}:${String(item.requestId)}`} item={item} agent={agent} onPress={open} />
        );
      })}
    </SheetScrollView>
  );
}

function openChat(item: AgentAttentionItem) {
  void haptics.impact("soft");
  router.dismissTo({ pathname: "/chat/[agentId]", params: { agentId: item.agentId } });
}

/** A chat card in the list: who asks, what for, and how long it has waited. A tap opens the chat. */
function ChatCardRow({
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
      className="flex-row items-center gap-3 rounded-[26px] bg-control/60 px-3 py-3"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, borderCurve: "continuous" })}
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
        <Typography.Paragraph weight="semibold" numberOfLines={1}>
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
