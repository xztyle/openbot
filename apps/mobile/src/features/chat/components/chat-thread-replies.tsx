import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import { memo } from "react";
import { Pressable } from "react-native";
import { useText } from "@/shared/lib/text";

/** The replies under a channel message. A tap opens its thread, as on the desktop. */
export const ChatThreadReplies = memo(function ChatThreadReplies({
  align,
  thread,
  onPress,
}: {
  align: "start" | "end";
  thread: { replyCount: number; lastReplyAt: string };
  onPress: () => void;
}) {
  const { t, format } = useText();
  const accent = useThemeColor("accent");
  const replies = t("mobile.channel.thread.replies", { count: thread.replyCount });
  const last = Date.parse(thread.lastReplyAt);
  const lastReply = Number.isFinite(last) ? format.date(new Date(last), { timeStyle: "short" }) : null;
  return (
    <Pressable
      accessibilityRole="button"
      className={`${align === "end" ? "self-end" : "self-start"} min-h-8 flex-row items-center gap-1.5 rounded-full px-2 py-1 active:bg-default-hover/30`}
      style={({ pressed }) => (pressed ? { opacity: 0.65 } : undefined)}
      accessibilityLabel={lastReply ? t("mobile.channel.thread.openWithTime", { replies, time: lastReply }) : replies}
      onPress={onPress}
    >
      <MessagesSquare size={16} color={String(accent)} />
      <Typography.Paragraph type="body-xs" className="font-medium text-accent-text">
        {replies}
      </Typography.Paragraph>
      {lastReply ? (
        <Typography.Paragraph type="body-xs" className="text-muted">
          {lastReply}
        </Typography.Paragraph>
      ) : null}
    </Pressable>
  );
});
