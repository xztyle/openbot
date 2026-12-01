import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import { answerTicket, ticketAnswers, ticketMessage, ticketTitle } from "@openbot/team-client/ticket-answers";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Ticket from "lucide-react-native/icons/ticket";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useTicketAnswerPort } from "@/features/needs-you/model/use-ticket-answer-port";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";

/**
 * A pinned card: a Motion ticket that waits on the owner, pinned above the agent's chat and listed in
 * Needs you. It says in plain words what the agent asks and what each answer does, and answers in
 * place with the same buttons as the web client (Approve / Decline, Accept as is / Send back, Sign
 * in). An answer goes to the agent as the owner's message and on the ticket, and the card leaves when
 * the host's list drops it.
 */
export function PinnedCard({
  item,
  serverId,
  agentName,
  canAnswer,
  onReply,
}: {
  item: AgentAttentionItem;
  serverId: string;
  /** Shown in Needs you, where cards of several agents mix. Omitted above the agent's own chat. */
  agentName?: string;
  canAnswer: boolean;
  /** Opens the chat to write an answer. Omitted in the chat itself, whose composer answers. */
  onReply?: () => void;
}) {
  const text = useText();
  const { t, errorMessage } = text;
  const port = useTicketAnswerPort(serverId);
  const [muted, foreground] = useThemeColor(["muted", "foreground"]);
  const [warning] = useCSSVariable(["--openbot-warning"]);
  const [busy, setBusy] = useState(false);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const answers = ticketAnswers(item, t);
  const plain = item.plain;

  async function send(answer: string, verdict?: "accept" | "send-back", decision?: "approve" | "decline") {
    if (busy || !canAnswer) return;
    setBusy(true);
    setFailure(null);
    void haptics.selection();
    try {
      await answerTicket(port, item, ticketMessage(item, answer, t), answer, verdict, decision);
      setSent(true);
      setNoting(false);
      void haptics.notification("success");
    } catch (error) {
      void haptics.notification("error");
      setFailure(errorMessage(error, t("mobile.workspace.needsYou.answerFailed")));
    } finally {
      setBusy(false);
    }
  }

  const secondary = answers.secondary;
  return (
    <View
      className="gap-2.5 rounded-[26px] bg-control/60 px-4 py-3"
      style={{ borderCurve: "continuous" }}
      accessibilityLabel={t("mobile.workspace.needsYou.pinned.label")}
      accessibilityState={{ busy }}
    >
      <View className="flex-row items-center gap-2">
        <Ticket color={String(warning)} size={16} strokeWidth={2.2} />
        <Typography.Paragraph type="body-xs" className="min-w-0 flex-1 text-text-secondary" numberOfLines={1}>
          {agentName
            ? t("mobile.workspace.needsYou.pinned.from", { name: agentName })
            : t("mobile.workspace.needsYou.pinned.title")}
        </Typography.Paragraph>
      </View>
      <Typography.Paragraph weight="semibold" accessibilityRole="header">
        {ticketTitle(item)}
      </Typography.Paragraph>
      {plain ? (
        <View className="gap-1">
          {plain.why ? <Typography.Paragraph type="body-sm">{plain.why}</Typography.Paragraph> : null}
          {plain.ifYes ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("mobile.workspace.needsYou.pinned.ifYes", { text: plain.ifYes })}
            </Typography.Paragraph>
          ) : null}
          {plain.ifNo ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("mobile.workspace.needsYou.pinned.ifNo", { text: plain.ifNo })}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}
      {item.escalatedBy ? (
        <Typography.Paragraph type="body-xs" style={{ color: String(muted) }}>
          {t("mobile.workspace.needsYou.pinned.escalatedBy", { name: item.escalatedBy })}
        </Typography.Paragraph>
      ) : null}
      {item.ownerAsked ? (
        <Typography.Paragraph type="body-xs" style={{ color: String(muted) }}>
          {t("workspace.needsYou.ticket.asked")}
        </Typography.Paragraph>
      ) : null}

      {sent ? (
        <Typography.Paragraph type="body-sm" weight="medium">
          {t("mobile.workspace.needsYou.pinned.sent")}
        </Typography.Paragraph>
      ) : noting && secondary ? (
        <View className="gap-2">
          <TextInput
            value={note}
            onChangeText={setNote}
            editable={!busy}
            multiline
            autoFocus
            placeholder={t(
              secondary.noteRequired
                ? "mobile.workspace.needsYou.pinned.noteRequired"
                : "mobile.workspace.needsYou.pinned.note",
            )}
            placeholderTextColor={String(muted)}
            accessibilityLabel={t("mobile.workspace.needsYou.pinned.note")}
            {...selectionColorProps(String(foreground))}
            className="min-h-11 rounded-2xl bg-control px-3 py-2 font-sans text-[16px]"
            style={{ color: String(foreground) }}
          />
          <View className="flex-row gap-2">
            <Button variant="tertiary" size="sm" onPress={() => setNoting(false)} isDisabled={busy}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
            <Button
              variant="danger-soft"
              size="sm"
              isDisabled={busy || (secondary.noteRequired && !note.trim())}
              onPress={() => void send(secondary.answer(note), secondary.verdict, secondary.decision)}
            >
              <Button.Label>{secondary.label}</Button.Label>
            </Button>
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          {answers.primary ? (
            <Button
              size="sm"
              isDisabled={busy || !canAnswer}
              onPress={() => {
                const primary = answers.primary;
                if (primary) void send(primary.answer, primary.verdict, primary.decision);
              }}
            >
              <Button.Label>{answers.primary.label}</Button.Label>
            </Button>
          ) : null}
          {secondary ? (
            <Button variant="secondary" size="sm" isDisabled={busy || !canAnswer} onPress={() => setNoting(true)}>
              <Button.Label>{secondary.label}</Button.Label>
            </Button>
          ) : null}
          {onReply ? (
            <Button variant="tertiary" size="sm" isDisabled={busy} onPress={onReply}>
              <Button.Label>{t("workspace.needsYou.ticket.reply")}</Button.Label>
            </Button>
          ) : null}
        </View>
      )}
      {failure ? (
        <Typography.Paragraph type="body-xs" accessibilityRole="alert" className="text-danger-text">
          {failure}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}
