import { View } from "react-native";
import { PinnedCard } from "@/features/needs-you/components/pinned-card";
import { isPinnedCard } from "@/features/needs-you/model/needs-you";
import { useAttentionItems } from "@/features/workspace/components/use-live-workspace";

/**
 * The pinned cards of one agent: the Motion tickets that the agent handed to the owner. On the web
 * they pin above the messages; on the phone they sit at the end of the chat, above the composer, so
 * they stay in view where the newest messages are. The chat composer answers them in writing.
 */
export function PinnedCards({
  serverId,
  agentId,
  canAnswer,
}: {
  serverId: string;
  agentId: string;
  canAnswer: boolean;
}) {
  const items = useAttentionItems(serverId).filter((item) => item.agentId === agentId && isPinnedCard(item));
  if (items.length === 0) return null;
  return (
    <View className="gap-2 px-4 pt-2">
      {items.map((item) => (
        <PinnedCard key={String(item.requestId)} item={item} serverId={serverId} canAnswer={canAnswer} />
      ))}
    </View>
  );
}
