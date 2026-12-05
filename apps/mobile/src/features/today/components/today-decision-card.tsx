import type { DecisionItem, DecisionKind } from "@openbot/team-client/decision-queue";
import { Button, Input, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CirclePause from "lucide-react-native/icons/circle-pause";
import CircleQuestionMark from "lucide-react-native/icons/circle-question-mark";
import Globe2 from "lucide-react-native/icons/globe";
import KeyRound from "lucide-react-native/icons/key-round";
import LogIn from "lucide-react-native/icons/log-in";
import Send from "lucide-react-native/icons/send";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Sparkles from "lucide-react-native/icons/sparkles";
import Ticket from "lucide-react-native/icons/ticket";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { memo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import type { DecisionQueueHandle } from "@/features/needs-you/model/use-decision-queue";
import type { MobileAgent } from "@/features/workspace/context/mobile-workspace-context";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

function DecisionKindIcon({ kind, color }: { kind: DecisionKind; color: string }) {
  const size = 18;
  switch (kind) {
    case "question":
    case "form":
      return <CircleQuestionMark size={size} color={color} strokeWidth={2} />;
    case "api-key":
    case "secret":
      return <KeyRound size={size} color={color} strokeWidth={2} />;
    case "browser-takeover":
      return <Globe2 size={size} color={color} strokeWidth={2} />;
    case "sign-in":
      return <LogIn size={size} color={color} strokeWidth={2} />;
    case "ticket":
      return <Ticket size={size} color={color} strokeWidth={2} />;
    case "alert":
      return <TriangleAlert size={size} color={color} strokeWidth={2} />;
    case "proposal":
      return <Sparkles size={size} color={color} strokeWidth={2} />;
    case "pause":
      return <CirclePause size={size} color={color} strokeWidth={2} />;
    case "approval":
    case "decision":
    case "injection":
      return <ShieldCheck size={size} color={color} strokeWidth={2} />;
  }
}

interface TodayDecisionCardProps {
  item: DecisionItem;
  agent: MobileAgent | undefined;
  online: boolean;
  queue: Pick<
    DecisionQueueHandle,
    | "busyKeys"
    | "errorByKey"
    | "approveOrDeny"
    | "chooseOption"
    | "answerLoop"
    | "answerText"
    | "decideProposal"
    | "resumePause"
    | "allowInjectionOnce"
    | "dismissInjection"
    | "dismissAlert"
    | "openItem"
  >;
}

/**
 * Unified decision card for Today: displays the actor, plain-language summary/detail, optional
 * collapsed technical details, and one-tap or inline answer actions with rollback on failure.
 */
export const TodayDecisionCard = memo(function TodayDecisionCard({
  item,
  agent,
  online,
  queue,
}: TodayDecisionCardProps) {
  const { t, format } = useText();
  const [muted, warning, accentForeground] = useThemeColor(["muted", "warning", "accent-foreground"]);
  const mutedColor = String(muted);
  const warningColor = String(warning);
  const accentForegroundColor = String(accentForeground);

  const busyRef = useRef(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);
  const [notingReject, setNotingReject] = useState(false);
  const [rejectNote, setRejectNote] = useState("");
  const [answerText, setAnswerText] = useState("");

  const queueBusy = queue.busyKeys.has(item.key);
  const error = queue.errorByKey[item.key] ?? null;
  const busy = localBusy || queueBusy;

  const canOpen = item.source.kind !== "attention" || Boolean(item.channelId || item.agentId);
  const headerInteractive = canOpen && !busy;
  const hasLongDetails =
    (item.summary?.length ?? 0) > 140 ||
    (item.summary?.split("\n").length ?? 0) > 3 ||
    (item.detail?.length ?? 0) > 160 ||
    (item.detail?.split("\n").length ?? 0) > 3;

  const runAction = async (actionId: string, action: () => Promise<void>): Promise<boolean> => {
    if (busyRef.current || busy || !online) return false;
    busyRef.current = true;
    setLocalBusy(true);
    setBusyAction(actionId);
    void haptics.impact("light");
    try {
      await action();
      void haptics.notification("success");
      return true;
    } catch {
      void haptics.notification("error");
      return false;
    } finally {
      busyRef.current = false;
      setLocalBusy(false);
      setBusyAction(null);
    }
  };

  const handlePrimaryApprove = () => {
    switch (item.source.kind) {
      case "attention":
        void runAction("approve", () => queue.approveOrDeny(item, true));
        break;
      case "loop-decision":
        void runAction("approve", () => queue.answerLoop(item, "approve"));
        break;
      case "learning-proposal":
        void runAction("approve", () => queue.decideProposal(item, "approve"));
        break;
      case "guardrail-pause":
        void runAction("approve", () => queue.resumePause(item));
        break;
      case "injection-blocked":
        void runAction("approve", () => queue.allowInjectionOnce(item));
        break;
      case "insight-alert":
        break;
    }
  };

  const handleReject = () => {
    if (busyRef.current || busy) return;
    if (item.rejectTakesNote && !notingReject) {
      void haptics.impact("soft");
      setNotingReject(true);
      return;
    }
    switch (item.source.kind) {
      case "attention":
        void runAction("reject", () => queue.approveOrDeny(item, false, rejectNote.trim() || undefined)).then(
          (succeeded) => {
            if (succeeded) {
              setRejectNote("");
              setNotingReject(false);
            }
          },
        );
        break;
      case "loop-decision":
        void runAction("reject", () => queue.answerLoop(item, "reject"));
        break;
      case "learning-proposal":
        void runAction("reject", () => queue.decideProposal(item, "dismiss"));
        break;
      case "insight-alert":
        void runAction("reject", () => queue.dismissAlert(item));
        break;
      case "injection-blocked":
        void haptics.impact("light");
        queue.dismissInjection(item);
        break;
      case "guardrail-pause":
        break;
    }
  };

  const handleWrittenAnswerSubmit = () => {
    const trimmed = answerText.trim();
    if (!trimmed || busyRef.current || busy || !online) return;
    void runAction("answer", () => queue.answerText(item, trimmed)).then((succeeded) => {
      if (succeeded) setAnswerText("");
    });
  };

  const canAnswerInline = item.canAnswer;
  const hasOptions = Boolean(item.options?.length);
  const showApprove = !hasOptions && !canAnswerInline && item.canApprove;
  const showReject = !hasOptions && item.canReject && !notingReject;

  return (
    <View
      accessibilityLabel={t("workspace.needsYou.rowLabel", { name: item.actor.name, action: item.action })}
      className="gap-3 rounded-grouped bg-grouped p-3.5"
      style={{ borderCurve: "continuous" }}
    >
      <Pressable
        accessibilityRole={canOpen ? "button" : undefined}
        accessibilityState={canOpen ? { disabled: busy, busy } : undefined}
        disabled={!headerInteractive}
        onPress={headerInteractive ? () => queue.openItem(item) : undefined}
        className="flex-row items-start gap-3"
        style={({ pressed }) => ({ opacity: headerInteractive && pressed ? 0.7 : 1 })}
      >
        {agent ? (
          <BloubAvatarThumbnail
            agentId={agent.id}
            serverId={agent.serverId}
            hue={agent.avatarHue}
            seed={agent.avatarSeed}
            size={38}
          />
        ) : (
          <View className="size-10 items-center justify-center rounded-xl bg-control">
            <DecisionKindIcon kind={item.kind} color={item.blocking ? warningColor : mutedColor} />
          </View>
        )}

        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.small}>
              {item.actor.name}
            </Typography.Paragraph>
            {item.where ? (
              <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.caption}>
                {item.where}
              </Typography.Paragraph>
            ) : null}
            {item.at > 0 ? (
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {formatUpdatedAt(new Date(item.at).toISOString(), format)}
              </Typography.Paragraph>
            ) : null}
          </View>

          <View className="flex-row flex-wrap items-center gap-2">
            <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={typeScale.body}>
              {item.action}
            </Typography.Paragraph>
            {item.amountUsd !== undefined ? (
              <View className="rounded-full bg-control px-2 py-0.5">
                <Typography.Paragraph weight="semibold" className="text-warning-text" style={typeScale.caption}>
                  {format.currencyUsd(item.amountUsd)}
                </Typography.Paragraph>
              </View>
            ) : null}
          </View>

          {item.summary ? (
            <Typography.Paragraph
              className="text-foreground"
              numberOfLines={showDetails ? undefined : 3}
              style={typeScale.small}
            >
              {item.summary}
            </Typography.Paragraph>
          ) : null}
          {item.detail ? (
            <Typography.Paragraph
              className="text-text-secondary"
              numberOfLines={showDetails ? undefined : 4}
              style={typeScale.caption}
            >
              {item.detail}
            </Typography.Paragraph>
          ) : null}
        </View>
      </Pressable>

      {hasLongDetails ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showDetails }}
          onPress={() => {
            void haptics.selection();
            setShowDetails((current) => !current);
          }}
          className="self-start py-0.5"
        >
          <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
            {t(showDetails ? "workspace.today.lessDetail" : "workspace.today.moreDetail")}
          </Typography.Paragraph>
        </Pressable>
      ) : null}

      {item.technical ? (
        <View className="gap-1.5">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showTechnical }}
            onPress={() => {
              void haptics.selection();
              setShowTechnical((current) => !current);
            }}
            className="flex-row items-center gap-1 self-start py-0.5"
          >
            {showTechnical ? (
              <ChevronDown size={14} color={mutedColor} strokeWidth={2} />
            ) : (
              <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
            )}
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.today.technicalDetails")}
            </Typography.Paragraph>
          </Pressable>
          {showTechnical ? (
            <View className="rounded-xl bg-background px-3 py-2">
              <Typography.Paragraph selectable className="text-muted" style={typeScale.caption}>
                {item.technical}
              </Typography.Paragraph>
            </View>
          ) : null}
        </View>
      ) : null}

      {item.options?.length ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {item.options.map((option) => {
            const optionActionId = `option:${option.label}`;
            const optionBusy = busy && busyAction === optionActionId;
            return (
              <Button
                key={option.label}
                size="sm"
                variant={option.recommended ? "primary" : option.decline ? "ghost" : "secondary"}
                isDisabled={busy || !online}
                onPress={() => void runAction(optionActionId, () => queue.chooseOption(item, option.label))}
              >
                {optionBusy ? (
                  <Spinner size="sm" color={option.recommended ? accentForegroundColor : mutedColor} />
                ) : null}
                <Button.Label>{option.label}</Button.Label>
                {option.recommended ? (
                  <View
                    className="rounded-full px-1.5 py-0.5"
                    style={{ backgroundColor: `${accentForegroundColor}24` }}
                  >
                    <Typography.Paragraph
                      weight="semibold"
                      style={[typeScale.caption, { color: accentForegroundColor }]}
                    >
                      {t("uiBlock.decision.recommended")}
                    </Typography.Paragraph>
                  </View>
                ) : null}
              </Button>
            );
          })}
        </View>
      ) : null}

      {canAnswerInline ? (
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <Input
              value={answerText}
              maxLength={2000}
              editable={!busy && online}
              placeholder={t(
                item.source.kind === "loop-decision"
                  ? "workspace.loops.answerPlaceholder"
                  : "workspace.today.answerPlaceholder",
              )}
              accessibilityLabel={t("workspace.today.answerLabel", { name: item.actor.name })}
              returnKeyType="send"
              onChangeText={setAnswerText}
              onSubmitEditing={handleWrittenAnswerSubmit}
              className="min-h-10 rounded-xl bg-background px-3 font-sans text-body"
            />
          </View>
          <Button
            variant="primary"
            size="sm"
            isIconOnly
            isDisabled={busy || !online || !answerText.trim()}
            accessibilityLabel={t("workspace.today.send")}
            onPress={handleWrittenAnswerSubmit}
          >
            {busy && busyAction === "answer" ? (
              <Spinner size="sm" color={accentForegroundColor} />
            ) : (
              <Send size={15} color={accentForegroundColor} strokeWidth={2} />
            )}
          </Button>
        </View>
      ) : null}

      {showApprove || showReject || canOpen ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {showApprove ? (
            <Button variant="primary" size="sm" isDisabled={busy || !online} onPress={handlePrimaryApprove}>
              {busy && busyAction === "approve" ? <Spinner size="sm" color={accentForegroundColor} /> : null}
              <Button.Label>{item.approveLabel ?? t("workspace.today.approve")}</Button.Label>
            </Button>
          ) : null}

          {showReject ? (
            <Button variant="secondary" size="sm" isDisabled={busy || !online} onPress={handleReject}>
              {busy && busyAction === "reject" ? <Spinner size="sm" color={mutedColor} /> : null}
              <Button.Label>{item.rejectLabel ?? t("workspace.today.decline")}</Button.Label>
            </Button>
          ) : null}

          {canOpen ? (
            <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => queue.openItem(item)}>
              <Button.Label>{item.openLabel}</Button.Label>
            </Button>
          ) : null}
        </View>
      ) : null}

      {notingReject ? (
        <View className="gap-2">
          <Input
            value={rejectNote}
            maxLength={1000}
            editable={!busy && online}
            placeholder={t(
              item.rejectNoteRequired ? "workspace.today.notePlaceholderRequired" : "workspace.today.notePlaceholder",
            )}
            accessibilityLabel={t("workspace.today.noteLabel")}
            returnKeyType="send"
            onChangeText={setRejectNote}
            onSubmitEditing={() => {
              if (!item.rejectNoteRequired || rejectNote.trim()) handleReject();
            }}
            className="min-h-10 rounded-xl bg-background px-3 font-sans text-body"
          />
          <View className="flex-row items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              isDisabled={busy || !online || (item.rejectNoteRequired && !rejectNote.trim())}
              onPress={handleReject}
            >
              {busy && busyAction === "reject" ? <Spinner size="sm" color={accentForegroundColor} /> : null}
              <Button.Label>{item.rejectLabel ?? t("workspace.today.send")}</Button.Label>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              isDisabled={busy}
              onPress={() => {
                setNotingReject(false);
                setRejectNote("");
              }}
            >
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
          </View>
        </View>
      ) : null}

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
          {error}
        </Typography.Paragraph>
      ) : null}

      {!online && (item.canApprove || item.canReject || hasOptions || canAnswerInline) ? (
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {t("mobile.workspace.error.approvalOffline")}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
});
