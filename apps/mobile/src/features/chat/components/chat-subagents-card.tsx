import type { ConversationSubagent, ConversationSubagentStatus } from "@openbot/contracts/ipc";
import { redactText } from "@openbot/logging";
import { classifyUserError } from "@openbot/user-errors";
import { Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Bot from "lucide-react-native/icons/bot";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CirclePause from "lucide-react-native/icons/circle-pause";
import CircleX from "lucide-react-native/icons/circle-x";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { useScreenFocusedWhile } from "@/shared/lib/use-screen-focused-while";

interface ChatSubagentsCardProps {
  subagents: readonly ConversationSubagent[];
  fallbackText: string;
}

function subagentDurationMs(subagent: ConversationSubagent, now: number): number | null {
  const start = Date.parse(subagent.startedAt);
  if (!Number.isFinite(start)) return null;
  const end = subagent.endedAt ? Date.parse(subagent.endedAt) : now;
  if (!Number.isFinite(end) || end < start) return null;
  return end - start;
}

function formatDuration(durationMs: number, t: ReturnType<typeof useText>["t"]): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return t("workspace.duration.seconds", { seconds: totalSeconds });
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return t("workspace.duration.minutes", { minutes: totalMinutes, seconds: totalSeconds % 60 });
  }
  const hours = Math.floor(totalMinutes / 60);
  return t("workspace.duration.hours", { hours, minutes: totalMinutes % 60 });
}

function StatusIcon({
  status,
  muted,
  success,
  danger,
}: {
  status: ConversationSubagentStatus;
  muted: string;
  success: string;
  danger: string;
}) {
  switch (status) {
    case "running":
      return <Spinner size="sm" color={muted} />;
    case "completed":
      return <CircleCheck size={15} color={success} />;
    case "failed":
      return <CircleX size={15} color={danger} />;
    case "stopped":
      return <CirclePause size={15} color={muted} />;
  }
}

/** Collapsible card rendering `CONVERSATION_SUBAGENTS_ITEM_TYPE` subagent activity in chat. */
export function ChatSubagentsCard({ subagents, fallbackText }: ChatSubagentsCardProps) {
  const { t, errorMessage } = useText();
  const [foregroundColor, mutedColor, successColor, dangerColor, borderColor] = useThemeColor([
    "foreground",
    "muted",
    "success",
    "danger",
    "border",
  ]);
  const runningCount = subagents.filter((item) => item.status === "running").length;
  const hasRunning = runningCount > 0;
  const [open, setOpen] = useState(hasRunning);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [technicalErrorIds, setTechnicalErrorIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const timerActive = open && hasRunning;
  const focused = useScreenFocusedWhile(timerActive);

  useEffect(() => {
    if (!timerActive || !focused) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [timerActive, focused]);

  if (subagents.length === 0) {
    if (!fallbackText.trim()) return null;
    return (
      <View className="w-full rounded-[14px] border border-border bg-control/40 p-3">
        <Typography.Paragraph type="body-sm" className="text-muted">
          {fallbackText}
        </Typography.Paragraph>
      </View>
    );
  }

  const foreground = String(foregroundColor);
  const muted = String(mutedColor);
  const success = String(successColor);
  const danger = String(dangerColor);
  const border = String(borderColor);
  const doneCount = subagents.filter((item) => item.status === "completed").length;
  const failedCount = subagents.filter((item) => item.status === "failed").length;
  const headerLabel =
    runningCount > 0
      ? t("workspace.sidebar.workingCount", { count: runningCount })
      : t("workspace.org.agents", { count: subagents.length });

  const toggleSubagent = (id: string) => {
    void haptics.selection();
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTechnicalError = (id: string) => {
    void haptics.selection();
    setTechnicalErrorIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <View
      className="w-full self-stretch overflow-hidden rounded-[14px] border bg-control/30"
      style={{ borderColor: border, borderCurve: "continuous" }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${headerLabel}, ${t("mobile.chat.plan.count", { done: doneCount, total: subagents.length })}`}
        onPress={() => {
          void haptics.selection();
          setOpen((value) => !value);
        }}
        className="flex-row items-center gap-2.5 p-3"
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        {runningCount > 0 ? <Spinner size="sm" color={muted} /> : <Bot size={16} color={muted} />}
        <Typography.Paragraph numberOfLines={1} className="min-w-0 flex-1 font-medium text-foreground">
          {headerLabel}
        </Typography.Paragraph>
        {failedCount > 0 ? (
          <Typography.Paragraph type="body-xs" className="text-danger-text">
            {t("workspace.steps.failed", { count: failedCount })}
          </Typography.Paragraph>
        ) : null}
        <Typography.Paragraph type="body-xs" className="text-muted" style={{ fontVariant: ["tabular-nums"] }}>
          {t("mobile.chat.plan.count", { done: doneCount, total: subagents.length })}
        </Typography.Paragraph>
        {open ? <ChevronDown size={16} color={muted} /> : <ChevronRight size={16} color={muted} />}
      </Pressable>

      {open ? (
        <View className="gap-2 border-t px-3 py-2.5" style={{ borderTopColor: border }}>
          {subagents.map((subagent) => {
            const title = subagent.title.trim() || t("mobile.chat.queue.replyAgentFallback");
            const durationMs = subagentDurationMs(subagent, now);
            const promptText = subagent.prompt?.trim() ?? "";
            const rawError = subagent.error?.trim() ?? "";
            const plainError = rawError
              ? classifyUserError(rawError) !== "unknown"
                ? errorMessage(rawError, t("mobile.chat.failure.fallback"))
                : t("mobile.chat.failure.fallback")
              : "";
            const technicalError = rawError ? redactText(rawError) : "";
            const hasTechnicalError = Boolean(technicalError);
            const technicalOpen = technicalErrorIds.has(subagent.id);
            const hasDetails = subagent.steps.length > 0 || Boolean(rawError) || Boolean(promptText);
            const detailOpen = expandedIds.has(subagent.id);
            const statusText =
              subagent.status === "running"
                ? t("workspace.org.state.working")
                : subagent.status === "completed"
                  ? t("mobile.chat.plan.state.done")
                  : subagent.status === "failed"
                    ? t("workspace.org.state.failed")
                    : t("mobile.chat.plan.stopped");
            return (
              <View key={subagent.id} className="gap-1">
                <Pressable
                  accessibilityRole={hasDetails ? "button" : "text"}
                  accessibilityState={hasDetails ? { expanded: detailOpen } : undefined}
                  accessibilityLabel={`${title}, ${statusText}`}
                  disabled={!hasDetails}
                  onPress={() => toggleSubagent(subagent.id)}
                  className="flex-row items-center gap-2"
                >
                  <View className="w-4 items-center justify-center">
                    <StatusIcon status={subagent.status} muted={muted} success={success} danger={danger} />
                  </View>
                  <View className="min-w-0 flex-1">
                    <Typography.Paragraph type="body-sm" numberOfLines={2} className="text-foreground">
                      {title}
                    </Typography.Paragraph>
                    <Typography.Paragraph type="body-xs" className="text-muted">
                      {subagent.steps.length > 0
                        ? `${statusText} · ${t("workspace.steps.count", { count: subagent.steps.length })}`
                        : statusText}
                    </Typography.Paragraph>
                  </View>
                  {durationMs !== null && durationMs > 0 ? (
                    <Typography.Paragraph
                      type="body-xs"
                      className="text-muted"
                      style={{ fontVariant: ["tabular-nums"] }}
                    >
                      {formatDuration(durationMs, t)}
                    </Typography.Paragraph>
                  ) : null}
                  {hasDetails ? (
                    detailOpen ? (
                      <ChevronDown size={14} color={muted} />
                    ) : (
                      <ChevronRight size={14} color={muted} />
                    )
                  ) : null}
                </Pressable>

                {detailOpen && hasDetails ? (
                  <View className="ml-6 gap-1.5 border-l border-border pl-2.5">
                    {promptText ? (
                      <Typography.Paragraph type="body-xs" className="text-text-secondary">
                        {promptText}
                      </Typography.Paragraph>
                    ) : null}
                    {subagent.steps.map((step) => (
                      <Typography.Paragraph key={step.id} type="body-xs" className="text-muted">
                        {step.text}
                      </Typography.Paragraph>
                    ))}
                    {plainError ? (
                      <View className="gap-1">
                        <Typography.Paragraph type="body-xs" className="text-danger-text">
                          {plainError}
                        </Typography.Paragraph>
                        {hasTechnicalError ? (
                          <View className="gap-1.5">
                            <Pressable
                              accessibilityRole="button"
                              accessibilityState={{ expanded: technicalOpen }}
                              onPress={() => toggleTechnicalError(subagent.id)}
                            >
                              <Typography.Paragraph type="body-xs" className="text-muted">
                                {t("mobile.chat.error.technicalDetails")}
                              </Typography.Paragraph>
                            </Pressable>
                            {technicalOpen ? (
                              <View
                                className="rounded-[12px] bg-control px-2.5 py-2"
                                style={{ borderCurve: "continuous" }}
                              >
                                <Typography.Code
                                  selectable
                                  className="bg-transparent p-0"
                                  style={{ color: foreground, fontSize: 12, lineHeight: 17 }}
                                >
                                  {technicalError}
                                </Typography.Code>
                              </View>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
