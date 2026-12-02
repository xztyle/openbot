import {
  type AgentProviderId,
  agentProviderDescriptor,
  agentProviderName,
  isAgentProvider,
} from "@openbot/contracts/ipc";
import type { PlanLimitTone, PlanLimitWindow } from "@openbot/team-client/plan-limits";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useMemo, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { PlanLimitRing } from "@/features/servers/components/plan-limit-ring";
import {
  planLimitName,
  planLimitWindowKey,
  planLimitWindowLabel,
  usePlanLimits,
} from "@/features/servers/model/plan-limits";
import { useServerProviders } from "@/features/servers/model/use-server-providers";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useProviderStatus } from "@/features/workspace/components/use-live-workspace";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

const TONE_TEXT = {
  neutral: "",
  warning: "text-warning-text",
  critical: "text-danger-text",
} as const satisfies Record<PlanLimitTone, string>;

const RESET_FORMAT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

/** The limits of every provider of a server, the provider with the least left first. */
export function PlanLimitsScreen() {
  const { t, errorMessage } = useText();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const queryScope = useQueryScope();
  const workspace = useMobileWorkspaceActions();
  const canManageAccounts = useMobileWorkspaceSelector((current) => current.canManageProviderAccounts(serverId));
  const { rows, accounts, online, loading } = usePlanLimits(serverId);
  const limitsQuery = useQuery({
    queryKey: queryKeys.planLimits(queryScope, serverId),
    queryFn: () => workspace.loadPlanLimits(serverId, canManageAccounts),
    enabled: online,
    retry: false,
  });
  const liveStatus = useProviderStatus(serverId);
  const { available: canReadAdminStatus, status: adminStatus } = useServerProviders(serverId);
  const providerStatus = liveStatus ?? adminStatus.data;
  const [refreshing, setRefreshing] = useState(false);

  const lowest = useMemo(() => [...rows].sort((left, right) => left.remainingPercent - right.remainingPercent), [rows]);

  // Include connected providers that currently report no active rate windows instead of silently hiding them.
  const connectedWithoutWindows = useMemo(() => {
    const reported = new Set(rows.map((row) => row.provider));
    const providers = new Set<AgentProviderId>();
    for (const candidate of providerStatus?.providers ?? []) {
      if (isAgentProvider(candidate.id) && candidate.state === "available" && !reported.has(candidate.id)) {
        providers.add(candidate.id);
      }
    }
    for (const entry of accounts ?? []) {
      if (
        isAgentProvider(entry.provider) &&
        !reported.has(entry.provider) &&
        entry.accounts.some((account) => account.state === "connected")
      ) {
        providers.add(entry.provider);
      }
    }
    for (const limit of limitsQuery.data?.usage.limits ?? []) {
      if (isAgentProvider(limit.id) && !reported.has(limit.id)) {
        providers.add(limit.id);
      }
    }
    return [...providers].sort(
      (left, right) => agentProviderDescriptor(left).pickerOrder - agentProviderDescriptor(right).pickerOrder,
    );
  }, [accounts, limitsQuery.data?.usage.limits, providerStatus?.providers, rows]);

  async function handleRefresh() {
    if (!online || refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([limitsQuery.refetch(), canReadAdminStatus ? adminStatus.refetch() : Promise.resolve()]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <View className="flex-1 bg-sheet">
      <ScrollView
        className="flex-1"
        alwaysBounceVertical={online}
        nestedScrollEnabled={isAndroid}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-7 px-4 pb-safe-offset-5 pt-5"
        showsVerticalScrollIndicator={false}
        refreshControl={
          online ? <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} /> : undefined
        }
      >
        {limitsQuery.isError ? (
          <SettingsSection>
            <SettingsRow disclosure={false}>
              <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
                {errorMessage(limitsQuery.error, t("mobile.server.providers.loadFailed"))}
              </Typography.Paragraph>
            </SettingsRow>
            <SettingsRow disclosure={false} disabled={limitsQuery.isFetching} onPress={() => void handleRefresh()}>
              <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : null}
        {!online && lowest.length === 0 && connectedWithoutWindows.length === 0 ? (
          <SettingsNote>{t("mobile.browser.status.offline")}</SettingsNote>
        ) : !loading && !limitsQuery.isError && lowest.length === 0 && connectedWithoutWindows.length === 0 ? (
          <SettingsNote>{t("mobile.server.planLimits.empty")}</SettingsNote>
        ) : null}
        {lowest.map((row) => (
          <SettingsSection key={`${row.provider}-${row.accountId ?? ""}`}>
            <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
              <PlanLimitRing row={row} size={34} />
              <Typography.Paragraph className="min-w-0 flex-1 font-semibold" numberOfLines={1}>
                {planLimitName(row, accounts, t)}
              </Typography.Paragraph>
            </View>
            {row.windows.map((window, index) => (
              <PlanLimitWindowRow key={planLimitWindowKey(window, index)} window={window} />
            ))}
          </SettingsSection>
        ))}
        {connectedWithoutWindows.length > 0 ? (
          <SettingsSection
            title={t("provider.settings.connected")}
            footer={lowest.length === 0 ? t("mobile.server.planLimits.empty") : undefined}
          >
            {connectedWithoutWindows.map((provider) => (
              <SettingsRow
                key={provider}
                disclosure={false}
                trailing={
                  <Typography.Paragraph className="text-grouped-secondary">
                    {t("provider.status.connected")}
                  </Typography.Paragraph>
                }
              >
                <Typography.Paragraph numberOfLines={1}>{agentProviderName(provider)}</Typography.Paragraph>
              </SettingsRow>
            ))}
          </SettingsSection>
        ) : null}
      </ScrollView>
    </View>
  );
}

function PlanLimitWindowRow({ window }: { window: PlanLimitWindow }) {
  const { t, format } = useText();
  const track = String(useThemeColor("foreground"));
  const [success, warning, danger] = useCSSVariable(["--openbot-success", "--openbot-warning", "--openbot-danger"]);
  const fill = { neutral: success, warning, critical: danger }[window.tone];
  const resetsAt = window.resetsAt === null ? null : new Date(window.resetsAt * 1_000);
  return (
    <View className="gap-1.5 px-4 py-3">
      <View className="flex-row items-baseline justify-between gap-3">
        <Typography.Paragraph numberOfLines={1} className="shrink">
          {planLimitWindowLabel(window.durationMins, t)}
        </Typography.Paragraph>
        <Typography.Paragraph className={TONE_TEXT[window.tone]} style={{ fontVariant: ["tabular-nums"] }}>
          {t("mobile.server.planLimits.left", { percent: window.remainingPercent })}
        </Typography.Paragraph>
      </View>
      <View className="h-1.5 overflow-hidden rounded-full">
        {/* The track of the desktop rings: the text colour, faint. */}
        <View className="absolute inset-0" style={{ backgroundColor: track, opacity: 0.15 }} />
        <View
          className="h-full rounded-full"
          style={{ width: `${window.remainingPercent}%`, backgroundColor: String(fill) }}
        />
      </View>
      {resetsAt && !Number.isNaN(resetsAt.getTime()) ? (
        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
          {t("mobile.server.planLimits.resetsAt", { time: format.date(resetsAt, RESET_FORMAT) })}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}
