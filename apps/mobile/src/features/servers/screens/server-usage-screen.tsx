import { WORKFLOWS_USAGE_ID } from "@openbot/contracts/ipc";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, View } from "react-native";
import Animated from "react-native-reanimated";
import { useUniwind } from "uniwind";
import { AgentUsageReport } from "@/features/agents/components/agent-usage-report";
import { UsageLoading } from "@/features/agents/components/usage-motion";
import { lastUsageDays, UsageRangePicker } from "@/features/agents/components/usage-range-picker";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { MachineUsageSummary } from "@/features/servers/components/machine-usage-summary";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { LargeTitle, LargeTitleBar, LargeTitleScrollView, useLargeTitleScroll } from "@/shared/components/large-title";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

function isWorkflowsUsageId(id: string): boolean {
  return id === WORKFLOWS_USAGE_ID || id === "workflows";
}

/** The usage of every agent of one server, as the desktop Usage panel shows it, with an agent filter. */
export function ServerUsageScreen() {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const queryScope = useQueryScope();
  const { servers, agents, loadHostAnalytics } = useMobileWorkspace();
  const server = servers.find((item) => item.id === serverId);
  const online = server?.state === "online";
  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const [range, setRange] = useState(() => lastUsageDays());
  const [agentId, setAgentId] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const scroll = useLargeTitleScroll();
  useEffect(() => {
    mobileAnalytics.track("usage_viewed", { scope: "server" });
  }, []);
  const usage = useQuery({
    queryKey: queryKeys.serverUsage(queryScope, serverId, range, agentId),
    queryFn: () => loadHostAnalytics({ ...range, ...(agentId ? { agentId } : {}) }, serverId),
    enabled: online,
    // The last report stays on screen while the next range or agent loads, so its values change in place.
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

  // Remember the order of deleted agent IDs seen in the unfiltered report so selecting one keeps its label.
  const rememberedDeletedIds = useRef<string[]>([]);
  const knownAgentIds = useMemo(() => new Set(serverAgents.map((agent) => agent.id)), [serverAgents]);
  const currentDeletedIds = useMemo(
    () =>
      (usage.data?.agents ?? [])
        .map((row) => row.agentId)
        .filter((id) => !isWorkflowsUsageId(id) && !knownAgentIds.has(id)),
    [usage.data?.agents, knownAgentIds],
  );
  if (!agentId && usage.data) {
    rememberedDeletedIds.current = currentDeletedIds;
  }
  const deletedAgentIds = rememberedDeletedIds.current.length > 0 ? rememberedDeletedIds.current : currentDeletedIds;

  const agentName = useCallback(
    (id: string) => {
      if (isWorkflowsUsageId(id)) return t("workflow.canvas.switcher.label");
      const agent = serverAgents.find((candidate) => candidate.id === id);
      if (agent) return agent.name;
      const index = deletedAgentIds.indexOf(id);
      if (deletedAgentIds.length > 1 && index >= 0) {
        return `${t("mobile.server.storage.removedAgent")} ${format.number(index + 1)}`;
      }
      return t("mobile.server.storage.removedAgent");
    },
    [deletedAgentIds, format, serverAgents, t],
  );

  const workflowsFilterId =
    usage.data?.agents.find((row) => isWorkflowsUsageId(row.agentId))?.agentId ?? WORKFLOWS_USAGE_ID;

  const pickerOptions = useMemo(() => {
    const options = [
      { value: "", label: t("mobile.server.usage.allAgents") },
      ...serverAgents.map((agent) => ({ value: agent.id, label: agent.name })),
      { value: workflowsFilterId, label: t("workflow.canvas.switcher.label") },
    ];
    if (agentId && !options.some((option) => option.value === agentId)) {
      options.push({ value: agentId, label: agentName(agentId) });
    }
    return options;
  }, [agentId, agentName, serverAgents, t, workflowsFilterId]);

  function selectAgent(id: string | undefined) {
    void haptics.selection();
    setAgentId(id);
  }

  async function handleRefresh() {
    if (!online || refreshing) return;
    setRefreshing(true);
    try {
      await usage.refetch();
    } finally {
      setRefreshing(false);
    }
  }

  const title = t("mobile.app.route.usage");
  if (!server)
    return (
      <LargeTitleScrollView title={title} contentContainerClassName="px-4 pt-3">
        <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
      </LargeTitleScrollView>
    );

  return (
    <View className="flex-1 bg-sheet">
      <Animated.ScrollView
        className="flex-1"
        alwaysBounceVertical={online}
        contentInsetAdjustmentBehavior="always"
        contentContainerClassName="pb-safe-offset-5"
        contentContainerStyle={isAndroid ? { paddingTop: scroll.headerHeight } : undefined}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        onScroll={scroll.onScroll}
        refreshControl={
          online ? <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} /> : undefined
        }
      >
        <LargeTitle scroll={scroll} title={title} caption={server.name} />
        <View className="px-4 pt-3">
          <View className="gap-4">
            <MachineUsageSummary serverId={server.id} />
            <SettingsSection>
              <SettingsRow
                trailing={
                  <SettingsPicker
                    value={agentId ?? ""}
                    options={pickerOptions}
                    enabled
                    dark={isDarkTheme(theme)}
                    label={t("mobile.server.usage.agent")}
                    onChange={(value) => selectAgent(value || undefined)}
                  />
                }
              >
                <Typography.Paragraph>{t("mobile.server.usage.agent")}</Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
            <UsageRangePicker range={range} onChange={setRange} />
            {!online ? (
              <Typography.Paragraph>{t("mobile.agent.info.usage.reconnect")}</Typography.Paragraph>
            ) : usage.isPending ? (
              <Typography.Paragraph>{t("mobile.agent.info.usage.loading")}</Typography.Paragraph>
            ) : usage.isError ? (
              <View className="gap-2">
                <Typography.Paragraph accessibilityRole="alert">
                  {t("mobile.agent.info.usage.failed")}
                </Typography.Paragraph>
                <Button variant="ghost" onPress={() => void usage.refetch()}>
                  <Button.Label>{t("mobile.agent.info.usage.retry")}</Button.Label>
                </Button>
              </View>
            ) : usage.data ? (
              <UsageLoading loading={usage.isPlaceholderData}>
                <AgentUsageReport
                  result={usage.data}
                  // A filtered report splits into one row that restates the totals.
                  agents={
                    agentId
                      ? undefined
                      : usage.data.agents.map((agent) => ({ ...agent, name: agentName(agent.agentId) }))
                  }
                  onSelectAgent={selectAgent}
                />
              </UsageLoading>
            ) : (
              <Typography.Paragraph>{t("mobile.server.usage.unsupported")}</Typography.Paragraph>
            )}
          </View>
        </View>
      </Animated.ScrollView>
      <LargeTitleBar scroll={scroll} title={title} surface="sheet" />
    </View>
  );
}
