import { ROUTINE_MISSED_COUNT_LIMIT, type RoutineRunFields, type RoutineRunStatus } from "@openbot/contracts/ipc";
import type { EventRoutineOwner, WebhookReceiptReason } from "@openbot/contracts/ipc-events";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { teamAgentRoutinesApi } from "@openbot/team-client/team-api-requests";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import MessageSquare from "lucide-react-native/icons/message-square";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useIsServerLive, useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { useForegroundPoll } from "@/shared/lib/use-foreground-poll";

const IGNORED_KEYS = {
  "event-type": "mobile.agent.webhook.activity.ignoredEventType",
  filter: "mobile.agent.webhook.activity.ignoredFilter",
  inactive: "mobile.agent.webhook.activity.ignoredInactive",
} as const satisfies Record<WebhookReceiptReason, MobileTextKey>;

const RUN_STATUS_KEYS = {
  queued: "mobile.server.tasks.state.queued",
  running: "mobile.server.tasks.state.running",
  "needs-attention": "mobile.server.tasks.section.needsYou",
  succeeded: "mobile.server.routines.status.completed",
  failed: "mobile.server.routines.status.failed",
  interrupted: "mobile.server.tasks.state.interrupted",
  cancelled: "agentSettings.eventCheck.cancelled",
} as const satisfies Record<RoutineRunStatus, MobileTextKey>;

/** A scheduled run that started this long after its scheduled time ran late. */
const LATE_RUN_MS = 60_000;
const ACTIVE_RUN_POLL_MS = 3_000;

function isLateRun(run: RoutineRunFields): boolean {
  if (run.kind !== "scheduled" || run.missed) return false;
  const startedAt = Date.parse(run.createdAt);
  const scheduledFor = Date.parse(run.scheduledFor);
  return Number.isFinite(startedAt) && Number.isFinite(scheduledFor) && startedAt - scheduledFor >= LATE_RUN_MS;
}

/** Nested under `queryKeys.routineWebhooks(serverId)` so host routine and turn events invalidate run history. */
export function routineRunsQueryKey(serverId: string, owner: EventRoutineOwner, routineId: string) {
  return [...queryKeys.routineWebhooks(serverId), owner.kind, owner.id, routineId, "runs"] as const;
}

/**
 * Past runs for a routine (status, timestamp, duration, missed/late status, error/instruction preview,
 * and tap-to-open chat), plus ignored webhook receipts for webhook routines.
 */
export function RoutineWebhookActivity({
  serverId,
  owner,
  routineId,
  showWebhookActivity = true,
}: {
  serverId: string;
  owner: EventRoutineOwner;
  routineId: string;
  showWebhookActivity?: boolean;
}) {
  const { t, format, sourceText } = useText();
  const accent = String(useCSSVariable("--openbot-accent"));
  const workspace = useMobileWorkspaceActions();
  const live = useIsServerLive(serverId);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const runsQuery = useQuery<RoutineRunFields[]>({
    queryKey: routineRunsQueryKey(serverId, owner, routineId),
    retry: false,
    refetchOnMount: "always",
    queryFn: async () => {
      if (owner.kind === "agent") {
        return teamAgentRoutinesApi(workspace.teamApi(serverId)).listRoutineRuns({
          agentId: owner.id,
          routineId,
          limit: 20,
        });
      }
      return workspace.channelsApi(serverId).listChannelRoutineRuns({
        channelId: owner.id,
        routineId,
        limit: 20,
      });
    },
  });

  const activity = useQuery({
    queryKey: queryKeys.routineWebhookActivity(serverId, owner.kind, owner.id, routineId),
    enabled: showWebhookActivity,
    retry: false,
    queryFn: () => workspace.listEventActivity({ owner, routineId, limit: 50 }, serverId),
  });

  const runs = runsQuery.data ?? [];
  const hasActiveRun = runs.some((run) => run.status === "queued" || run.status === "running");

  useForegroundPoll({
    enabled: live && hasActiveRun,
    intervalMs: ACTIVE_RUN_POLL_MS,
    tag: "routine-runs",
    run: async () => {
      await runsQuery.refetch();
    },
  });

  function openOwnerChat() {
    void haptics.selection();
    if (owner.kind === "agent") {
      router.push({ pathname: "/chat/[agentId]", params: { agentId: owner.id } });
    } else {
      router.push({ pathname: "/channel/[channelId]", params: { channelId: owner.id, serverId } });
    }
  }

  function formatDuration(run: RoutineRunFields): string | null {
    if (run.missed || run.status === "queued" || run.status === "running") return null;
    const start = Date.parse(run.createdAt);
    const end = Date.parse(run.updatedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const totalSeconds = Math.max(1, Math.round((end - start) / 1000));
    if (totalSeconds < 60) return t("workspace.duration.seconds", { seconds: totalSeconds });
    if (totalSeconds < 3600) {
      return t("workspace.duration.minutes", {
        minutes: Math.floor(totalSeconds / 60),
        seconds: totalSeconds % 60,
      });
    }
    return t("workspace.duration.hours", {
      hours: Math.floor(totalSeconds / 3600),
      minutes: Math.floor((totalSeconds % 3600) / 60),
    });
  }

  const ignoredRows = showWebhookActivity ? (activity.data ?? []).filter((entry) => entry.status === "ignored") : [];

  return (
    <View className="gap-4">
      <SettingsSection title={t("workspace.loops.history")}>
        {runsQuery.isPending ? (
          <SettingsRow>
            <View className="flex-row items-center gap-2.5">
              <Spinner size="sm" />
              <Typography.Paragraph className="text-grouped-secondary">{t("common.loading")}</Typography.Paragraph>
            </View>
          </SettingsRow>
        ) : runsQuery.isError ? (
          <SettingsRow disclosure={false} onPress={() => void runsQuery.refetch()}>
            <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
              {t("mobile.agent.webhook.activityFailed")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : runs.length === 0 ? (
          <SettingsRow>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.settings.support.empty")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : (
          runs.map((run) => {
            const expanded = expandedRunId === run.id;
            const missed = run.missed;
            const late = isLateRun(run);
            const startTime = format.date(new Date(missed ? run.scheduledFor : run.createdAt), {
              dateStyle: "medium",
              timeStyle: "short",
            });
            const missedRange =
              missed?.until && missed.until !== run.scheduledFor
                ? `${startTime} – ${format.date(new Date(missed.until), { dateStyle: "medium", timeStyle: "short" })}`
                : startTime;
            const duration = formatDuration(run);
            const metaParts = [
              missed ? missedRange : startTime,
              late ? t("workspace.loops.late") : null,
              duration,
            ].filter(Boolean);
            const meta = metaParts.join(" · ");
            const errorText = run.error ? sourceText(run.error) : null;
            const statusLabel = missed
              ? `${t("mobile.chat.question.answerSkipped")} (${
                  missed.count > ROUTINE_MISSED_COUNT_LIMIT ? `${ROUTINE_MISSED_COUNT_LIMIT}+` : missed.count
                })`
              : late
                ? `${t(RUN_STATUS_KEYS[run.status])} · ${t("workspace.loops.late")}`
                : t(RUN_STATUS_KEYS[run.status]);
            const statusClass =
              run.status === "failed"
                ? "text-danger-text"
                : run.status === "needs-attention" || missed || late
                  ? "text-warning-text"
                  : undefined;

            return (
              <SettingsRow
                key={run.id}
                disclosure={false}
                expanded={expanded}
                supportingText={meta}
                trailing={
                  !missed ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("workspace.org.openChat")}
                      hitSlop={8}
                      className="min-h-9 min-w-9 items-center justify-center rounded-full"
                      style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
                      onPress={openOwnerChat}
                    >
                      <MessageSquare size={16} color={accent} strokeWidth={1.8} />
                    </Pressable>
                  ) : undefined
                }
                onPress={() => {
                  void haptics.selection();
                  setExpandedRunId((current) => (current === run.id ? null : run.id));
                }}
              >
                <Typography.Paragraph weight="medium" className={statusClass} numberOfLines={1}>
                  {statusLabel}
                </Typography.Paragraph>
                {errorText ? (
                  <Typography.Paragraph
                    className="text-danger-text"
                    style={typeScale.caption}
                    numberOfLines={expanded ? undefined : 2}
                  >
                    {errorText}
                  </Typography.Paragraph>
                ) : expanded && run.instruction ? (
                  <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                    {run.instruction}
                  </Typography.Paragraph>
                ) : null}
                {expanded && !missed ? (
                  <View className="mt-2 self-start">
                    <Button size="sm" variant="secondary" onPress={openOwnerChat}>
                      <Button.Label>{t("workspace.org.openChat")}</Button.Label>
                    </Button>
                  </View>
                ) : null}
              </SettingsRow>
            );
          })
        )}
      </SettingsSection>

      {ignoredRows.length ? (
        <SettingsSection title={t("mobile.agent.webhook.activity")}>
          {ignoredRows.map((entry) => (
            <SettingsRow
              key={entry.id}
              supportingText={format.date(new Date(entry.occurredAt), { dateStyle: "medium", timeStyle: "short" })}
            >
              <Typography.Paragraph numberOfLines={1}>
                {t(entry.reason ? IGNORED_KEYS[entry.reason] : "mobile.agent.webhook.activity.ignored")}
              </Typography.Paragraph>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
      {showWebhookActivity && activity.isError ? (
        <SettingsNote>{t("mobile.agent.webhook.activityFailed")}</SettingsNote>
      ) : null}
    </View>
  );
}
