import { ticketTitle } from "@openbot/team-client/ticket-answers";
import { Typography } from "heroui-native";
import Ticket from "lucide-react-native/icons/ticket";
import { memo, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { PinnedCard } from "@/features/needs-you/components/pinned-card";
import { isPinnedCard } from "@/features/needs-you/model/needs-you";
import { useAttentionItems } from "@/features/workspace/components/use-live-workspace";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

/**
 * One wait of a ticket: its id stays the same for the ticket's whole life, so a ticket that waits on
 * the owner again (the agent asks once more) is a new card, not the old one that was answered.
 */
const pinnedWaitKey = (item: { requestId: string | number; createdAt: string }) =>
  `${String(item.requestId)}\n${item.createdAt}`;

/**
 * The pinned cards of one agent: the Motion tickets that the agent handed to the owner. On the web
 * they pin above the messages; on the phone they sit at the end of the chat, above the composer, so
 * they stay in view where the newest messages are. The newest ticket shows in full, and older ones
 * stack behind a compact toggle where each expands on tap.
 */
export const PinnedCards = memo(function PinnedCards({
  serverId,
  agentId,
  canAnswer,
}: {
  serverId: string;
  agentId: string;
  canAnswer: boolean;
}) {
  const { t } = useText();
  const [warning] = useCSSVariable(["--openbot-warning"]);
  const attention = useAttentionItems(serverId);
  const newestFirst = useMemo(
    () =>
      attention
        .filter((item) => item.agentId === agentId && isPinnedCard(item))
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || 0),
    [attention, agentId],
  );
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());

  const newest = newestFirst[0];
  if (!newest) return null;
  const older = newestFirst.slice(1);

  const toggleOpened = (key: string) => {
    void haptics.selection();
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  return (
    <View className="gap-2 px-4 pt-2">
      <PinnedCard key={pinnedWaitKey(newest)} item={newest} serverId={serverId} canAnswer={canAnswer} />
      {older.length > 0 ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() => {
              void haptics.selection();
              setExpanded((open) => !open);
            }}
            className="flex-row items-center justify-between rounded-[20px] bg-control/60 px-4 py-2.5"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1, borderCurve: "continuous" })}
          >
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("workspace.needsYou.stack.more", { count: older.length })}
            </Typography.Paragraph>
            <Typography.Paragraph type="body-xs" weight="semibold">
              {expanded ? t("workspace.needsYou.stack.hide") : t("workspace.needsYou.stack.showAll")}
            </Typography.Paragraph>
          </Pressable>
          {expanded
            ? older.map((item) => {
                const key = String(item.requestId);
                return opened.has(key) ? (
                  <PinnedCard key={pinnedWaitKey(item)} item={item} serverId={serverId} canAnswer={canAnswer} />
                ) : (
                  <Pressable
                    key={key}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: false }}
                    onPress={() => toggleOpened(key)}
                    className="flex-row items-center gap-2.5 rounded-[20px] bg-control/60 px-4 py-2.5"
                    style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1, borderCurve: "continuous" })}
                  >
                    <Ticket color={String(warning)} size={15} strokeWidth={2.2} />
                    <Typography.Paragraph type="body-sm" weight="medium" className="min-w-0 flex-1" numberOfLines={1}>
                      {ticketTitle(item)}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })
            : null}
        </>
      ) : null}
    </View>
  );
});
