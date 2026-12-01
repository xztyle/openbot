import { Button } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import { useText } from "@/shared/lib/text";

/** The replies under a channel message. A tap opens its thread, as on the desktop. */
export function ChatThreadReplies({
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
    <Button
      variant="ghost"
      size="sm"
      className={`${align === "end" ? "self-end" : "self-start"} px-2`}
      accessibilityLabel={lastReply ? t("mobile.channel.thread.openWithTime", { replies, time: lastReply }) : replies}
      onPress={onPress}
    >
      <MessagesSquare size={16} color={String(accent)} />
      <Button.Label className="text-accent-text">{replies}</Button.Label>
      {lastReply ? <Button.Label className="text-muted">{lastReply}</Button.Label> : null}
    </Button>
  );
}
