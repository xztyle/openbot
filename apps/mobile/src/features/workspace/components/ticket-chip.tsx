import type { WorkspaceFleetTicket } from "@openbot/contracts/ipc";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Ticket from "lucide-react-native/icons/ticket";
import { Alert, Linking, Pressable } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

interface TicketChipProps {
  ticket: WorkspaceFleetTicket;
}

/**
 * Compact pill displaying the Motion ticket an agent is currently working on.
 * Tapping opens `ticket.url` in the system browser.
 */
export function TicketChip({ ticket }: TicketChipProps) {
  const { t } = useText();
  const accent = String(useThemeColor("accent"));

  const openTicket = () => {
    void haptics.impact("soft");
    void Linking.openURL(ticket.url).catch(() => {
      const text = currentText();
      Alert.alert(text.t("mobile.chat.markdown.linkFailedTitle"), text.t("mobile.chat.markdown.linkFailedMessage"));
    });
  };

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={t("workspace.ticket.open", { key: ticket.key, title: ticket.title })}
      hitSlop={{ top: 6, bottom: 10, left: 6, right: 6 }}
      onPress={openTicket}
      className="max-w-full flex-row items-center gap-1.5 self-start rounded-full bg-control px-2.5 py-1"
      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
    >
      <Ticket size={13} color={accent} strokeWidth={2} />
      <Typography.Paragraph
        weight="semibold"
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
        className="text-accent-text"
        style={typeScale.caption}
      >
        {ticket.key}
      </Typography.Paragraph>
      {ticket.title ? (
        <Typography.Paragraph
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          className="min-w-0 shrink text-text-secondary"
          style={typeScale.caption}
        >
          {ticket.title}
        </Typography.Paragraph>
      ) : null}
    </Pressable>
  );
}
