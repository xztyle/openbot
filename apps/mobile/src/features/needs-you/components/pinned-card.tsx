import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import { answerTicket, ticketAnswers, ticketMessage, ticketTitle } from "@openbot/team-client/ticket-answers";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ExternalLink from "lucide-react-native/icons/external-link";
import Ticket from "lucide-react-native/icons/ticket";
import { memo, useEffect, useRef, useState } from "react";
import { Linking, Pressable, TextInput, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useTicketAnswerPort } from "@/features/needs-you/model/use-ticket-answer-port";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";

/** How long the card says "you asked" on its own, before the host's list reports `ownerAsked`. */
const ASKED_LOCAL_MS = 60_000;

function safeWebUrl(href: string | null | undefined): string | null {
  if (!href) return null;
  try {
    const parsed = new URL(href);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * A pinned card: a Motion ticket that waits on the owner, pinned above the agent's chat and listed in
 * Needs you. It says in plain words what the agent asks and what each answer does, and answers in
 * place with the same buttons as the web client (Approve / Decline, Accept as is / Send back, Sign
 * in, Reply, Dismiss, Open in Motion). An answer goes to the agent as the owner's message and on the
 * ticket, and the card leaves when the host's list drops it. On a ticket waiting for a decision, Reply
 * asks the agent a question only and keeps the card open with its decision buttons.
 */
export const PinnedCard = memo(function PinnedCard({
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
  /** Opens the agent's chat from the Needs you list. Omitted in the chat itself. */
  onReply?: () => void;
}) {
  const text = useText();
  const { t, errorMessage } = text;
  const port = useTicketAnswerPort(serverId);
  const [muted, foreground] = useThemeColor(["muted", "foreground"]);
  const [warning] = useCSSVariable(["--openbot-warning"]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const sentRef = useRef(false);
  const dismissedRef = useRef(false);
  const [dismissed, setDismissed] = useState(false);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const answers = ticketAnswers(item, t);
  const plain = item.plain;
  /** A ticket that waits for a decision: a reply is a question to the agent, not the decision. */
  const decides = answers.primary?.decision !== undefined;
  const technical = [item.summary, item.reason, item.escalationReason].filter(Boolean).join("\n");

  // Once the host reports `ownerAsked`, its state takes over; otherwise clear the local note after 60s.
  useEffect(() => {
    if (item.ownerAsked && askedAt !== null) {
      setAskedAt(null);
      return;
    }
    if (askedAt === null) return;
    const remaining = ASKED_LOCAL_MS - (Date.now() - askedAt);
    if (remaining <= 0) {
      setAskedAt(null);
      return;
    }
    const timer = setTimeout(() => setAskedAt(null), remaining);
    return () => clearTimeout(timer);
  }, [askedAt, item.ownerAsked]);

  if (dismissed) return null;

  async function send(answer: string, verdict?: "accept" | "send-back", decision?: "approve" | "decline") {
    const trimmed = answer.trim();
    if (!trimmed || busyRef.current || sentRef.current || dismissedRef.current || busy || sent || !canAnswer) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    void haptics.selection();
    try {
      const { commented } = await answerTicket(port, item, ticketMessage(item, trimmed, t), trimmed, verdict, decision);
      setNoting(false);
      setNote("");
      setReplying(false);
      setReply("");
      if (!commented) {
        void haptics.notification("error");
        setFailure(t("mobile.workspace.needsYou.answerFailed"));
      } else {
        sentRef.current = true;
        setSent(true);
        void haptics.notification("success");
      }
    } catch (error) {
      void haptics.notification("error");
      setFailure(errorMessage(error, t("mobile.workspace.needsYou.answerFailed")));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed || busyRef.current || sentRef.current || dismissedRef.current || busy || sent || !canAnswer) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    void haptics.selection();
    try {
      await port.sendAgentMessage({
        agentId: item.agentId,
        text: ticketMessage(item, trimmed, t),
        clientMessageId: port.messageId(),
      });
      setAskedAt(Date.now());
      setReplying(false);
      setReply("");
      void haptics.notification("success");
    } catch (error) {
      void haptics.notification("error");
      setFailure(errorMessage(error, t("mobile.workspace.needsYou.answerFailed")));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function dismiss() {
    if (busyRef.current || sentRef.current || dismissedRef.current || busy || dismissed || sent || !canAnswer) return;
    busyRef.current = true;
    dismissedRef.current = true;
    setBusy(true);
    setFailure(null);
    setDismissed(true);
    void haptics.selection();
    try {
      await port.agent.respondToPrompt({ requestId: item.requestId, answers: {} });
      void haptics.notification("success");
    } catch (error) {
      dismissedRef.current = false;
      setDismissed(false);
      void haptics.notification("error");
      setFailure(errorMessage(error, t("mobile.workspace.needsYou.answerFailed")));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const secondary = answers.secondary;
  const asked = Boolean(item.ownerAsked || askedAt !== null);
  const ticketUrl = safeWebUrl(item.url);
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
        {onReply ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void haptics.selection();
              onReply();
            }}
          >
            <Typography.Paragraph type="body-xs" weight="medium" className="text-accent">
              {t("workspace.needsYou.open")}
            </Typography.Paragraph>
          </Pressable>
        ) : null}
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
      {asked ? (
        <View className="gap-0.5">
          <Typography.Paragraph type="body-xs" weight="semibold">
            {t("workspace.needsYou.ticket.asked")}
          </Typography.Paragraph>
          <Typography.Paragraph type="body-xs" style={{ color: String(muted) }}>
            {t("workspace.needsYou.ticket.askedNote")}
          </Typography.Paragraph>
        </View>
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
              isDisabled={busy || !canAnswer || (secondary.noteRequired && !note.trim())}
              onPress={() => void send(secondary.answer(note), secondary.verdict, secondary.decision)}
            >
              <Button.Label>{secondary.label}</Button.Label>
            </Button>
          </View>
        </View>
      ) : replying ? (
        <View className="gap-2">
          <TextInput
            value={reply}
            onChangeText={setReply}
            editable={!busy}
            multiline
            autoFocus
            placeholder={t(
              decides ? "workspace.needsYou.ticket.askPlaceholder" : "workspace.needsYou.ticket.replyPlaceholder",
            )}
            placeholderTextColor={String(muted)}
            accessibilityLabel={t(
              decides ? "workspace.needsYou.ticket.askPlaceholder" : "workspace.needsYou.ticket.replyPlaceholder",
            )}
            {...selectionColorProps(String(foreground))}
            className="min-h-11 rounded-2xl bg-control px-3 py-2 font-sans text-[16px]"
            style={{ color: String(foreground) }}
          />
          <View className="flex-row gap-2">
            <Button
              variant="tertiary"
              size="sm"
              isDisabled={busy}
              onPress={() => {
                setReplying(false);
                setReply("");
              }}
            >
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
            <Button
              size="sm"
              isDisabled={busy || !canAnswer || !reply.trim()}
              onPress={() => void (decides ? ask(reply) : send(reply))}
            >
              <Button.Label>{t("workspace.needsYou.ticket.send")}</Button.Label>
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
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy || !canAnswer}
              onPress={() => {
                setReplying(false);
                setNoting(true);
              }}
            >
              <Button.Label>{secondary.label}</Button.Label>
            </Button>
          ) : null}
          <Button
            variant={answers.primary ? "tertiary" : "secondary"}
            size="sm"
            isDisabled={busy || !canAnswer}
            onPress={() => {
              setNoting(false);
              setReplying(true);
            }}
          >
            <Button.Label>{t("workspace.needsYou.ticket.reply")}</Button.Label>
          </Button>
          <Button variant="ghost" size="sm" isDisabled={busy || !canAnswer} onPress={() => void dismiss()}>
            <Button.Label>{t("workspace.today.dismiss")}</Button.Label>
          </Button>
          {ticketUrl ? (
            <Button
              variant="tertiary"
              size="sm"
              isDisabled={busy}
              onPress={() => {
                void haptics.selection();
                void Linking.openURL(ticketUrl).catch(() => undefined);
              }}
            >
              <ExternalLink color={String(foreground)} size={14} strokeWidth={2} />
              <Button.Label>{t("workspace.needsYou.banner.openTicket")}</Button.Label>
            </Button>
          ) : null}
        </View>
      )}
      {technical ? (
        <View className="gap-1.5">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: technicalOpen }}
            onPress={() => {
              void haptics.selection();
              setTechnicalOpen((open) => !open);
            }}
          >
            <Typography.Paragraph type="body-xs" className="text-muted">
              {t("workspace.today.technicalDetails")}
            </Typography.Paragraph>
          </Pressable>
          {technicalOpen ? (
            <View className="rounded-[18px] bg-control px-3 py-2" style={{ borderCurve: "continuous" }}>
              <Typography.Paragraph type="body-xs" className="text-text-secondary" selectable>
                {technical}
              </Typography.Paragraph>
            </View>
          ) : null}
        </View>
      ) : null}
      {failure ? (
        <Typography.Paragraph type="body-xs" accessibilityRole="alert" className="text-danger-text">
          {failure}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
});
