import { parseTrustApprovalCard } from "@openbot/contracts/agent-approvals";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { AgentAttentionItem, AgentPromptQuestion } from "@openbot/contracts/ipc";
import type { TeammateRequestView } from "@openbot/team-client/teammate-requests";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Globe from "lucide-react-native/icons/globe";
import KeyRound from "lucide-react-native/icons/key-round";
import MessageSquare from "lucide-react-native/icons/message-square";
import ShieldAlert from "lucide-react-native/icons/shield-alert";
import { memo, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { nextUnansweredQuestion } from "@/features/chat/model/question-prompt";
import type { MobileAgent } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";

export interface TeammateRequestCardProps {
  request: TeammateRequestView<MobileAgent>;
  /** Matching host attention item, when present, for plain summary and site origin. */
  attention?: AgentAttentionItem;
  canAnswer: boolean;
  /** Opens the teammate's browser view directly for a browser takeover when supported. */
  onOpenBrowser?: () => void;
}

/**
 * Native card for a delegated teammate request mounted in the delegator's chat above the composer.
 * Non-secret prompts can be answered inline or opened in the teammate's chat; secret prompts,
 * approvals, and browser takeovers show a plain summary and an Open action.
 */
export const TeammateRequestCard = memo(function TeammateRequestCard({
  request,
  attention,
  canAnswer,
  onOpenBrowser,
}: TeammateRequestCardProps) {
  const { t, sourceText } = useText();
  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const [warningText] = useCSSVariable(["--openbot-warning-text"]);

  const questions = request.questions;
  const canAnswerInline = Boolean(request.kind === "prompt" && questions && questions.length > 0 && request.onAnswer);

  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [failed, setFailed] = useState(false);
  const busyRef = useRef(false);
  const submittedRef = useRef(false);
  const lastOpenAtRef = useRef(0);

  const currentQuestion: AgentPromptQuestion | undefined =
    canAnswerInline && questions ? (questions[index] ?? questions[0]) : undefined;
  const disabled = !canAnswer || busy || submitted;

  const submitAll = async (finalAnswers: Record<string, string[]>) => {
    if (!request.onAnswer || disabled || busyRef.current || submittedRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await request.onAnswer(finalAnswers);
      if (ok) {
        submittedRef.current = true;
        setSubmitted(true);
        void haptics.notification("success");
      } else {
        void haptics.notification("error");
        setFailed(true);
      }
    } catch {
      void haptics.notification("error");
      setFailed(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const answerQuestion = (values: string[]) => {
    if (!currentQuestion || !questions || disabled || busyRef.current || submittedRef.current) return;
    void haptics.selection();
    const nextAnswers = { ...answers, [currentQuestion.id]: values };
    const nextIndex = nextUnansweredQuestion(questions, nextAnswers, index);
    setAnswers(nextAnswers);
    setDrafts((current) => ({ ...current, [currentQuestion.id]: "" }));
    setFailed(false);
    if (nextIndex === null) {
      void submitAll(nextAnswers);
    } else {
      setIndex(nextIndex);
    }
  };

  const togglePick = (label: string) => {
    if (!currentQuestion?.multiSelect || disabled) return;
    void haptics.selection();
    setPicks((current) => {
      const existing = current[currentQuestion.id] ?? [];
      const next = existing.includes(label) ? existing.filter((item) => item !== label) : [...existing, label];
      return { ...current, [currentQuestion.id]: next };
    });
  };

  const summary = (() => {
    if (request.kind === "browser-takeover") {
      if (attention?.origin) {
        return attention.kind === "sign-in"
          ? t("workspace.needsYou.action.signInAt", { site: attention.origin })
          : t("workspace.needsYou.action.takeoverAt", { site: attention.origin });
      }
      return attention?.kind === "sign-in"
        ? t("workspace.needsYou.action.signIn")
        : t("workspace.needsYou.action.takeover");
    }
    if (request.kind === "approval") {
      const trust = request.approval?.kind === "permissions" ? parseTrustApprovalCard(request.approval.command) : null;
      if (trust?.purpose) return trust.purpose;
      const reason = request.approval?.reason
        ?.split("\n")
        .map((line) => line.trim())
        .find(Boolean);
      return reason ? sourceText(reason) : t("workspace.needsYou.action.approval");
    }
    if (attention?.kind === "api-key") {
      return attention.summary
        ? `${t("workspace.needsYou.action.apiKey")} · ${attention.summary}`
        : t("workspace.needsYou.action.apiKey");
    }
    if (attention?.kind === "secret") {
      if (attention.summary) return attention.summary;
      return attention.origin
        ? t("workspace.needsYou.action.secretAt", { site: attention.origin })
        : t("workspace.needsYou.action.secret");
    }
    if (attention?.summary) return attention.summary;
    if (attention?.kind === "form") {
      return attention.decision ? t("workspace.needsYou.action.decision") : t("workspace.needsYou.action.form");
    }
    return t("workspace.needsYou.action.question");
  })();

  const isSecretPrompt = attention?.kind === "api-key" || attention?.kind === "secret";

  const handleOpen = () => {
    const now = Date.now();
    if (now - lastOpenAtRef.current < 450) return;
    lastOpenAtRef.current = now;
    void haptics.selection();
    if (request.kind === "browser-takeover" && onOpenBrowser) {
      onOpenBrowser();
      return;
    }
    request.onOpen();
  };

  const openLabel =
    request.kind === "browser-takeover" && onOpenBrowser ? t("workspace.today.takeOver") : t("workspace.needsYou.open");

  const currentPicked = currentQuestion
    ? (currentQuestion.options ?? [])
        .map((option) => option.label)
        .filter((label) => picks[currentQuestion.id]?.includes(label))
    : [];
  const currentDraft = currentQuestion ? (drafts[currentQuestion.id] ?? "") : "";

  return (
    <View
      className="gap-2.5 rounded-[24px] bg-control px-4 py-3"
      style={{ borderCurve: "continuous" }}
      accessibilityLabel={t("workspace.needsYou.rowTitle", { name: request.name })}
      accessibilityState={{ busy }}
    >
      <View className="flex-row items-center gap-2.5">
        <BloubAvatarThumbnail
          agentId={request.agent?.id}
          serverId={request.agent?.serverId}
          seed={request.agent?.avatarSeed ?? request.agentId}
          hue={request.agent?.avatarHue ?? null}
          size={24}
        />
        <Typography.Paragraph type="body-sm" weight="semibold" className="min-w-0 flex-1" numberOfLines={1}>
          {t("workspace.needsYou.rowTitle", { name: request.name })}
        </Typography.Paragraph>
        <Button
          variant={canAnswerInline ? "ghost" : "primary"}
          size="sm"
          accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: request.name })}
          onPress={handleOpen}
        >
          <Button.Label>{openLabel}</Button.Label>
        </Button>
      </View>

      {canAnswerInline && currentQuestion ? (
        <View className="gap-2">
          {questions && questions.length > 1 ? (
            <View className="flex-row items-center justify-between gap-2">
              <Typography.Paragraph type="body-xs" className="text-text-secondary">
                {t("mobile.chat.question.position", { current: index + 1, total: questions.length })}
              </Typography.Paragraph>
              <View className="flex-row items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  accessibilityLabel={t("mobile.chat.question.previous")}
                  isDisabled={disabled || index === 0}
                  onPress={() => {
                    void haptics.selection();
                    setIndex((current) => Math.max(0, current - 1));
                  }}
                >
                  <ChevronLeft size={16} color={String(muted)} />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  accessibilityLabel={t("mobile.chat.question.next")}
                  isDisabled={disabled || index >= questions.length - 1}
                  onPress={() => {
                    void haptics.selection();
                    setIndex((current) => Math.min(questions.length - 1, current + 1));
                  }}
                >
                  <ChevronRight size={16} color={String(muted)} />
                </Button>
              </View>
            </View>
          ) : null}

          <Typography.Paragraph type="body-sm">{currentQuestion.question}</Typography.Paragraph>

          {currentQuestion.options?.length ? (
            <View className="flex-row flex-wrap gap-1.5">
              {currentQuestion.options.map((option) => {
                const multi = currentQuestion.multiSelect === true;
                const ticked = multi && currentPicked.includes(option.label);
                return (
                  <Button
                    key={option.label}
                    variant={ticked ? "primary" : "tertiary"}
                    size="sm"
                    className="rounded-full"
                    isDisabled={disabled}
                    accessibilityRole={multi ? "checkbox" : "button"}
                    accessibilityState={multi ? { checked: ticked, disabled } : { disabled }}
                    onPress={() => {
                      if (multi) togglePick(option.label);
                      else answerQuestion([option.label]);
                    }}
                  >
                    {ticked ? <Check size={14} color={String(accentForeground)} strokeWidth={2.4} /> : null}
                    <Button.Label>{option.label}</Button.Label>
                  </Button>
                );
              })}
            </View>
          ) : null}

          {currentQuestion.multiSelect ? (
            <View className="flex-row items-center justify-end">
              <Button
                variant="primary"
                size="sm"
                isDisabled={disabled || currentPicked.length === 0}
                onPress={() => answerQuestion(currentPicked)}
              >
                <Button.Label>{t("mobile.chat.question.sendPicks", { count: currentPicked.length })}</Button.Label>
              </Button>
            </View>
          ) : !currentQuestion.options?.length ? (
            <View className="flex-row items-center gap-2 rounded-[16px] bg-default px-3 py-1">
              <TextInput
                accessibilityLabel={t("workspace.today.answerLabel", { name: request.name })}
                editable={!disabled}
                maxLength={INPUT_LIMITS.promptAnswerText}
                placeholder={t("workspace.today.answerPlaceholder")}
                placeholderTextColor={muted}
                {...selectionColorProps(foreground)}
                className="min-h-10 min-w-0 flex-1 font-sans text-foreground"
                value={currentDraft}
                onChangeText={(value) => setDrafts((current) => ({ ...current, [currentQuestion.id]: value }))}
                onSubmitEditing={() => {
                  const trimmed = currentDraft.trim();
                  if (trimmed) answerQuestion([trimmed]);
                }}
              />
              <Button
                variant="primary"
                size="sm"
                isDisabled={disabled || currentDraft.trim() === ""}
                onPress={() => {
                  const trimmed = currentDraft.trim();
                  if (trimmed) answerQuestion([trimmed]);
                }}
              >
                <Button.Label>{t("workspace.today.send")}</Button.Label>
              </Button>
            </View>
          ) : null}

          {busy ? (
            <View className="flex-row items-center gap-1.5">
              <Spinner size="sm" />
              <Typography.Paragraph type="body-xs" className="text-text-secondary">
                {t("common.sending")}
              </Typography.Paragraph>
            </View>
          ) : null}

          {failed ? (
            <Typography.Paragraph type="body-xs" className="text-danger-text" accessibilityRole="alert">
              {t("mobile.workspace.needsYou.answerFailed")}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : (
        <View className="flex-row items-center gap-2">
          {request.kind === "approval" ? (
            <ShieldAlert size={15} color={String(warningText)} strokeWidth={2.2} />
          ) : request.kind === "browser-takeover" ? (
            <Globe size={15} color={String(muted)} strokeWidth={2} />
          ) : isSecretPrompt ? (
            <KeyRound size={15} color={String(warningText)} strokeWidth={2} />
          ) : (
            <MessageSquare size={15} color={String(muted)} strokeWidth={2} />
          )}
          <Typography.Paragraph type="body-sm" className="min-w-0 flex-1 text-text-secondary" numberOfLines={2}>
            {summary}
          </Typography.Paragraph>
        </View>
      )}
    </View>
  );
});
