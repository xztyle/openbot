import { Button, Typography } from "heroui-native";
import type { LucideIcon } from "lucide-react-native";
import ListChecks from "lucide-react-native/icons/list-checks";
import { View, type ViewStyle } from "react-native";
import type { ChatMessage, ChatNoticeKind } from "@/features/chat/model/chat-messages";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

type NoticeMessage = Extract<ChatMessage, { kind: "notice" }>;

const NOTICE_ICON_SIZE = 15;

const NOTICE_ICONS = {
  "plan-continuation": ListChecks,
} as const satisfies Record<ChatNoticeKind, LucideIcon>;

export function NoticeRow({ message, muted }: { message: NoticeMessage; muted: ViewStyle["backgroundColor"] }) {
  const { sourceText } = useText();
  const text = sourceText(message.text);
  const Icon = NOTICE_ICONS[message.notice];
  return (
    <View accessible accessibilityLabel={text} className="max-w-full flex-row items-start gap-1.5 self-start px-1 py-1">
      <Icon size={NOTICE_ICON_SIZE} color={String(muted)} style={{ marginTop: 2 }} />
      <Typography.Paragraph type="body-xs" numberOfLines={6} className="shrink" style={{ color: muted }}>
        {text}
      </Typography.Paragraph>
    </View>
  );
}

export function PlanStoppedNotice({
  text,
  muted,
  onKeepWorking,
}: {
  text: string;
  muted: ViewStyle["backgroundColor"];
  onKeepWorking?: (() => void) | undefined;
}) {
  const { t, sourceText } = useText();
  const notice = sourceText(text);
  return (
    <View className="max-w-full items-start gap-2 self-start px-1 py-1">
      <View accessible accessibilityLabel={notice} className="max-w-full flex-row items-start gap-1.5">
        <ListChecks size={NOTICE_ICON_SIZE} color={String(muted)} style={{ marginTop: 2 }} />
        <Typography.Paragraph type="body-xs" numberOfLines={6} className="shrink" style={{ color: muted }}>
          {notice}
        </Typography.Paragraph>
      </View>
      {onKeepWorking ? (
        <Button
          size="sm"
          variant="tertiary"
          className="self-start rounded-full"
          onPress={() => {
            void haptics.selection();
            onKeepWorking();
          }}
        >
          <Button.Label className="font-sans font-semibold">{t("mobile.chat.keepWorking")}</Button.Label>
        </Button>
      ) : null}
    </View>
  );
}
