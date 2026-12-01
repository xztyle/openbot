import type { RoutineRunFields, RoutineRunStatus } from "@openbot/contracts/ipc";
import type { EventRoutineOwner, WebhookReceiptReason } from "@openbot/contracts/ipc-events";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { teamAgentRoutinesApi } from "@openbot/team-client/team-api-requests";
import { useQuery } from "@tanstack/react-query";
import { Spinner, Typography } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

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

export function routineRunsQueryKey(serverId: string, owner: EventRoutineOwner, routineId: string) {
  return ["routine-runs", serverId, owner.kind, owner.id, routineId] as const;
}

/**
 * Past runs for a routine (status, timestamp, duration, error/instruction preview), plus
 * ignored webhook receipts for webhook routines.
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
  const workspace = useMobileWorkspaceActions();
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const runsQuery = useQuery<RoutineRunFields[]>({
    queryKey: routineRunsQueryKey(serverId, owner, routineId),
    retry: false,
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

  function formatDuration(run: RoutineRunFields): string | null {
    if (run.status === "queued" || run.status === "running") return null;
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

  const runs = runsQuery.data ?? [];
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
          <SettingsRow>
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
            const when = format.date(new Date(run.createdAt), { dateStyle: "medium", timeStyle: "short" });
            const duration = formatDuration(run);
            const meta = duration ? `${when} · ${duration}` : when;
            const errorText = run.error ? sourceText(run.error) : null;
            const statusClass =
              run.status === "failed"
                ? "text-danger-text"
                : run.status === "needs-attention"
                  ? "text-warning-text"
                  : undefined;

            return (
              <SettingsRow
                key={run.id}
                disclosure={false}
                expanded={expanded}
                supportingText={meta}
                onPress={() => {
                  void haptics.selection();
                  setExpandedRunId((current) => (current === run.id ? null : run.id));
                }}
              >
                <Typography.Paragraph weight="medium" className={statusClass} numberOfLines={1}>
                  {t(RUN_STATUS_KEYS[run.status])}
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
