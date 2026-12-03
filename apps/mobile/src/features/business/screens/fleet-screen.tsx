import type { GuardrailsView } from "@openbot/contracts/guardrails";
import {
  canAdministerServer,
  type InsightSlowKind,
  type WorkspaceFleet,
  type WorkspaceFleetAgent,
  type WorkspaceWhySlow,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { shortModelName } from "@openbot/team-client/efficiency-port";
import { hostTrustCalls } from "@openbot/team-client/trust-port";
import * as Crypto from "expo-crypto";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Activity from "lucide-react-native/icons/activity";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Bot from "lucide-react-native/icons/bot";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CirclePause from "lucide-react-native/icons/circle-pause";
import Clock from "lucide-react-native/icons/clock";
import FolderKanban from "lucide-react-native/icons/folder-kanban";
import MessageSquare from "lucide-react-native/icons/message-square";
import Moon from "lucide-react-native/icons/moon";
import Plus from "lucide-react-native/icons/plus";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Settings from "lucide-react-native/icons/settings";
import Square from "lucide-react-native/icons/square";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Alert, Modal, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { agentSpaceFromSnapshot, createSpaceMembership } from "@/features/spaces/model/space-filter";
import { TicketChip } from "@/features/workspace/components/ticket-chip";
import { selectLiveState } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileAgentActivities } from "@/features/workspace/model/agent-activity";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { POLL_INTERVALS_MS, useForegroundPoll } from "@/shared/lib/use-foreground-poll";

const NO_ACTIVITIES: MobileAgentActivities = {};

type FleetCategory = "working" | "waiting" | "idle" | "sleeping";
type FleetFilter = "all" | FleetCategory;

const CATEGORY_RANK: Record<FleetCategory, number> = {
  working: 0,
  waiting: 1,
  idle: 2,
  sleeping: 3,
};

const SLOW_KIND_KEY: Record<InsightSlowKind, MobileTextKey> = {
  queued: "insight.slow.kind.queued",
  running: "insight.slow.kind.running",
  teammate: "insight.slow.kind.teammate",
  owner: "insight.slow.kind.owner",
  blocked: "insight.slow.kind.blocked",
  failed: "insight.slow.kind.failed",
};

interface FleetRowModel {
  agentId: string;
  agent: MobileAgent | undefined;
  entry: WorkspaceFleetAgent | undefined;
  category: FleetCategory;
  name: string;
  title: string;
  todayCostUsd: number;
  todayDurationMs: number;
  queueDepth: number;
  activeModel: string | undefined;
  channelId: string | undefined;
  taskId: string | undefined;
}

function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function isExpectedUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/403" || reference === "http/404";
}

function classifyAgent(agent: MobileAgent | undefined, entry: WorkspaceFleetAgent | undefined): FleetCategory {
  if (agent?.sleepingSince) return "sleeping";
  if (!entry) return "idle";
  if (entry.status.kind === "working") return "working";
  if (entry.status.kind === "waiting" || entry.status.kind === "queued") return "waiting";
  return "idle";
}

function formatDurationMs(ms: number, t: ReturnType<typeof useText>["t"]): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1_000));
  if (totalSeconds < 60) return t("workspace.duration.seconds", { seconds: totalSeconds });
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return t("workspace.duration.minutes", { minutes, seconds: totalSeconds % 60 });
  return t("workspace.duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/**
 * Fleet & "Why is this slow" screen (`/business/fleet`): foreground-polled live fleet with
 * All/Working/Waiting/Idle/Sleeping filters, per-agent avatar, status, current step, today's cost,
 * queue depth, Motion TicketChip, active model, Stop control, and a "Why is this slow?" diagnostic
 * modal showing plain-language bottlenecks and direct links to the slow agent.
 */
export function FleetScreen() {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const liveState = useMobileWorkspaceSelector(selectLiveState);

  const serverId = params.serverId ?? activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId);
  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);
  const currentSpaceName =
    spaces.data.spaces.find((space) => space.id === spaces.currentSpaceId)?.name ?? spaces.data.spaces[0]?.name;

  const online = Boolean(server && showsOnline(server));
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const available = online && forkHost;

  const selectActivities = useCallback(
    () => (online ? (liveState.get().activityByServer[serverId] ?? NO_ACTIVITIES) : NO_ACTIVITIES),
    [liveState, online, serverId],
  );
  const serverActivities = useSyncExternalStore(liveState.subscribe, selectActivities);

  const [fleetState, setFleetState] = useState<{
    serverId: string;
    data: WorkspaceFleet | null;
    loading: boolean;
    loadError: string | null;
    unsupported: boolean;
  }>({ serverId, data: null, loading: true, loadError: null, unsupported: false });
  const fleet = fleetState.serverId === serverId ? fleetState.data : null;
  const loading = fleetState.serverId === serverId ? fleetState.loading : true;
  const loadError = fleetState.serverId === serverId ? fleetState.loadError : null;
  const unsupported = fleetState.serverId === serverId ? fleetState.unsupported : false;
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<FleetFilter>("all");
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());

  // "Why is this slow?" modal state
  const [slowModalOpen, setSlowModalOpen] = useState(false);
  const [slowAgentId, setSlowAgentId] = useState<string | null>(null);
  const [slowTimeline, setSlowTimeline] = useState<WorkspaceWhySlow | null>(null);
  const [slowGuardrails, setSlowGuardrails] = useState<GuardrailsView | null>(null);
  const [slowLoading, setSlowLoading] = useState(false);
  const [slowError, setSlowError] = useState<string | null>(null);
  const [slowNow, setSlowNow] = useState(() => Date.now());

  const [foregroundColor, mutedColor, warningColor, accentForegroundColor] = useThemeColor([
    "foreground",
    "muted",
    "warning",
    "accent-foreground",
  ]);
  const fgColor = String(foregroundColor);
  const muted = String(mutedColor);
  const warning = String(warningColor);
  const accentFgColor = String(accentForegroundColor);
  const successTextColor = String(useCSSVariable("--openbot-success-text"));

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const channelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel.name])),
    [channelsState.channels],
  );

  const pollFleet = useCallback(async () => {
    if (!available) {
      setFleetState((current) =>
        current.serverId === serverId
          ? { ...current, loading: false }
          : { serverId, data: null, loading: false, loadError: null, unsupported: false },
      );
      return;
    }
    try {
      const next = await actions.channelsApi(serverId).workspaceFleet({ timeZone: deviceTimeZone() });
      setFleetState({ serverId, data: next, loading: false, loadError: null, unsupported: false });
    } catch (caught: unknown) {
      if (isExpectedUnsupportedError(caught)) {
        setFleetState({ serverId, data: null, loading: false, loadError: null, unsupported: true });
        return;
      }
      setFleetState((current) => ({
        serverId,
        data: current.serverId === serverId ? current.data : null,
        loading: false,
        loadError: errorMessage(caught, t("insight.loadFailed")),
        unsupported: false,
      }));
    }
  }, [actions, available, errorMessage, serverId, t]);

  const poller = useForegroundPoll({
    enabled: live && forkHost && !unsupported,
    intervalMs: POLL_INTERVALS_MS.loops,
    run: pollFleet,
    tag: "business-fleet",
    requireFocus: true,
  });

  const onRefresh = useCallback(async () => {
    if (!available) return;
    setRefreshing(true);
    try {
      await pollFleet();
    } finally {
      setRefreshing(false);
    }
  }, [available, pollFleet]);

  const rows = useMemo<FleetRowModel[]>(() => {
    const entryById = new Map((fleet?.agents ?? []).map((entry) => [entry.agentId, entry]));
    const allIds = new Set<string>();
    for (const agent of serverAgents) {
      if (membership.agentInCurrent(agent.id)) allIds.add(agent.id);
    }
    for (const entry of fleet?.agents ?? []) {
      if (membership.agentInCurrent(entry.agentId)) allIds.add(entry.agentId);
    }

    const built: FleetRowModel[] = [];
    for (const agentId of allIds) {
      const agent = agentsById.get(agentId);
      const entry = entryById.get(agentId);
      const category = classifyAgent(agent, entry);
      const status = entry?.status;
      const queueDepth = status?.kind === "queued" ? status.count : (entry?.queued ?? 0);
      const activeModel = status?.kind === "working" ? (status.model ?? agent?.model) : agent?.model;
      const channelId = status?.kind === "working" || status?.kind === "waiting" ? status.channelId : undefined;
      const taskId = status?.kind === "working" ? status.taskId : undefined;
      built.push({
        agentId,
        agent,
        entry,
        category,
        name: agent?.name ?? t("mobile.workspace.needsYou.unknownAgent"),
        title: agent?.title ?? "",
        todayCostUsd: entry?.todayCostUsd ?? 0,
        todayDurationMs: entry?.todayDurationMs ?? 0,
        queueDepth,
        activeModel,
        channelId,
        taskId,
      });
    }

    return built.sort((left, right) => {
      const rankDiff = CATEGORY_RANK[left.category] - CATEGORY_RANK[right.category];
      if (rankDiff !== 0) return rankDiff;
      if (right.todayCostUsd !== left.todayCostUsd) return right.todayCostUsd - left.todayCostUsd;
      return left.name.localeCompare(right.name);
    });
  }, [agentsById, fleet?.agents, membership, serverAgents, t]);

  const counts = useMemo(() => {
    const result: Record<FleetFilter, number> = {
      all: rows.length,
      working: 0,
      waiting: 0,
      idle: 0,
      sleeping: 0,
    };
    for (const row of rows) result[row.category] += 1;
    return result;
  }, [rows]);

  const visibleRows = useMemo(
    () => (filter === "all" ? rows : rows.filter((row) => row.category === filter)),
    [filter, rows],
  );

  const totals = useMemo(() => {
    let cost = 0;
    let duration = 0;
    for (const row of rows) {
      cost += row.todayCostUsd;
      duration += row.todayDurationMs;
    }
    return { cost, duration };
  }, [rows]);

  const openAgent = useCallback(
    (row: Pick<FleetRowModel, "agentId" | "channelId">) => {
      void haptics.impact("soft");
      if (row.channelId) {
        actions.spacesStore.followConversation(serverId, { channelId: row.channelId });
        router.push({ pathname: "/channel/[channelId]", params: { channelId: row.channelId, serverId } });
        return;
      }
      actions.spacesStore.followConversation(serverId, { agentId: row.agentId });
      router.push({ pathname: "/chat/[agentId]", params: { agentId: row.agentId } });
    },
    [actions.spacesStore, serverId],
  );

  const openAgentDirectChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      router.push({ pathname: "/chat/[agentId]", params: { agentId } });
    },
    [actions.spacesStore, serverId],
  );

  const openAgentSettings = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      router.push({ pathname: "/agent-info/[agentId]", params: { agentId, serverId } });
    },
    [serverId],
  );

  const openAddAgent = useCallback(() => {
    void haptics.impact("soft");
    router.push("/add-agent");
  }, []);

  const stopWorker = useCallback(
    async (row: FleetRowModel) => {
      const liveTurnId = serverActivities[row.agentId]?.turnId ?? null;
      const canChannelStop = Boolean(row.channelId && row.taskId);
      if (!canChannelStop && !liveTurnId) return;

      void haptics.impact("medium");
      setStoppingIds((current) => new Set([...current, row.agentId]));
      try {
        if (row.channelId && row.taskId) {
          await actions.channelStore.command(serverId, {
            type: "stop",
            operationId: Crypto.randomUUID(),
            channelId: row.channelId,
            taskId: row.taskId,
            recipientAgentId: row.agentId,
          });
        } else if (liveTurnId) {
          await actions.interruptTurn(row.agentId, liveTurnId, serverId);
        }
        void haptics.notification("success");
        void poller.trigger();
      } catch {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workspace.typing.stop"), text.t("mobile.chat.composer.stopFailed"));
      } finally {
        setStoppingIds((current) => {
          const next = new Set(current);
          next.delete(row.agentId);
          return next;
        });
      }
    },
    [actions, poller, serverActivities, serverId],
  );

  const loadWhySlow = useCallback(
    async (agentId: string) => {
      const targetRow = rows.find((candidate) => candidate.agentId === agentId);
      setSlowLoading(true);
      setSlowError(null);
      setSlowTimeline(null);
      setSlowNow(Date.now());
      try {
        const timelinePromise = actions.channelsApi(serverId).workspaceWhySlow({
          agentId,
          ...(targetRow?.channelId ? { channelId: targetRow.channelId } : {}),
        });
        const guardrailsPromise = isAdmin
          ? hostTrustCalls(() => actions.teamApi(serverId))
              .guardrails.view()
              .catch(() => null)
          : Promise.resolve(null);
        const [timeline, guardrails] = await Promise.all([timelinePromise, guardrailsPromise]);
        setSlowTimeline(timeline);
        setSlowGuardrails(guardrails);
      } catch {
        setSlowError(t("insight.slow.failed"));
      } finally {
        setSlowLoading(false);
      }
    },
    [actions, isAdmin, rows, serverId, t],
  );

  const openWhySlow = useCallback(
    (preferredAgentId?: string) => {
      void haptics.impact("soft");
      const candidate =
        preferredAgentId ??
        rows.find((row) => row.category === "working" || row.category === "waiting")?.agentId ??
        rows[0]?.agentId ??
        null;
      setSlowAgentId(candidate);
      setSlowModalOpen(true);
      if (candidate) void loadWhySlow(candidate);
    },
    [loadWhySlow, rows],
  );

  // Live 1-second timer while the Why-is-this-slow modal is open on an ongoing request.
  useEffect(() => {
    if (!slowModalOpen) return;
    const handle = setInterval(() => setSlowNow(Date.now()), 1_000);
    return () => clearInterval(handle);
  }, [slowModalOpen]);

  const statusLineForRow = useCallback(
    (row: FleetRowModel): string => {
      if (row.category === "sleeping") return t("efficiency.sleep.label");
      const status = row.entry?.status;
      if (!status || status.kind === "idle") return t("workspace.agent.idle");
      if (status.kind === "working") {
        const channelName = status.channelId ? channelsById.get(status.channelId) : undefined;
        return channelName
          ? t("workspace.agent.workingIn", { task: status.what, channel: channelName })
          : t("workspace.agent.working", { task: status.what });
      }
      if (status.kind === "queued") {
        return t("workspace.org.queued", { count: status.count });
      }
      if (status.reason === "usage-limit") {
        return status.resetsAt
          ? t("workspace.agent.usageLimitUntil", { time: format.date(status.resetsAt, { timeStyle: "short" }) })
          : t("workspace.agent.usageLimit");
      }
      const channelName = status.channelId ? channelsById.get(status.channelId) : undefined;
      const waitingName = t("workspace.loops.you");
      return channelName
        ? t("workspace.agent.waitingIn", { name: waitingName, channel: channelName })
        : t("workspace.agent.waiting", { name: waitingName });
    },
    [channelsById, format, t],
  );

  const selectedSlowRow = useMemo(
    () => (slowAgentId ? rows.find((row) => row.agentId === slowAgentId) : undefined),
    [rows, slowAgentId],
  );

  const selectedSlowSpaceId = useMemo(
    () => (slowAgentId ? agentSpaceFromSnapshot(spaces, slowAgentId) : null),
    [slowAgentId, spaces],
  );

  const slowPauses = useMemo(() => {
    if (!slowGuardrails || !slowAgentId) return [];
    return slowGuardrails.pauses.filter(
      (pause) =>
        (pause.scope === "agent" && pause.id === slowAgentId) ||
        (pause.scope === "space" && selectedSlowSpaceId !== null && pause.id === selectedSlowSpaceId),
    );
  }, [selectedSlowSpaceId, slowAgentId, slowGuardrails]);

  const slowFailover = useMemo(() => {
    if (!slowGuardrails || !slowAgentId) return null;
    return slowGuardrails.failovers.find((entry) => entry.agentId === slowAgentId) ?? null;
  }, [slowAgentId, slowGuardrails]);

  const filterPills: { id: FleetFilter; label: string }[] = useMemo(
    () => [
      { id: "all", label: t("workspace.fleet.all", { count: counts.all }) },
      { id: "working", label: t("workspace.fleet.working", { count: counts.working }) },
      { id: "waiting", label: t("workspace.fleet.waiting", { count: counts.waiting }) },
      { id: "idle", label: t("workspace.fleet.idle", { count: counts.idle }) },
      { id: "sleeping", label: `${t("efficiency.sleep.label")} ${format.number(counts.sleeping)}` },
    ],
    [counts.all, counts.idle, counts.sleeping, counts.waiting, counts.working, format, t],
  );

  const costText = (usd: number) => format.currencyUsd(usd, { maximumFractionDigits: usd > 0 && usd < 0.01 ? 3 : 2 });

  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: t("workspace.view.fleet") }} />
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        {/* Top bar: Space pill + Today's total + "Why is this slow?" button */}
        <View className="gap-3 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            {spaces.available && currentSpaceName ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("workspace.spaces.label")}
                onPress={() => {
                  void haptics.impact("soft");
                  router.push("/space-switcher");
                }}
                className="min-w-0 shrink flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1"
                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
              >
                <FolderKanban size={13} color={muted} strokeWidth={2} />
                <Typography.Paragraph weight="medium" numberOfLines={1} className="shrink" style={typeScale.caption}>
                  {currentSpaceName}
                </Typography.Paragraph>
              </Pressable>
            ) : (
              <View className="min-w-0 shrink flex-row items-center gap-1.5">
                <Activity size={15} color={muted} strokeWidth={2} />
                <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                  {t("workspace.view.fleet")}
                </Typography.Paragraph>
              </View>
            )}

            <View className="flex-row flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                isDisabled={!available || unsupported || rows.length === 0}
                onPress={() => openWhySlow()}
              >
                <Clock size={14} color={fgColor} strokeWidth={2} />
                <Button.Label>{t("insight.slow.button")}</Button.Label>
              </Button>
              {isAdmin && available && !unsupported ? (
                <Button size="sm" variant="primary" onPress={openAddAgent}>
                  <Plus size={14} color={accentFgColor} strokeWidth={2} />
                  <Button.Label>{t("workspace.fleet.addAgent")}</Button.Label>
                </Button>
              ) : null}
            </View>
          </View>

          {isAdmin ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.today.openMoney")}
              onPress={() => {
                void haptics.impact("soft");
                router.push({ pathname: "/business/money", params: { serverId, tab: "costs" } });
              }}
              className="flex-row items-center justify-between gap-2 py-0.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.caption}>
                {t("workspace.fleet.today", {
                  cost: costText(totals.cost),
                  time: formatDurationMs(totals.duration, t),
                })}
              </Typography.Paragraph>
              <ChevronRight size={14} color={muted} strokeWidth={2} />
            </Pressable>
          ) : (
            <Typography.Paragraph className="py-0.5 text-text-secondary" style={typeScale.caption}>
              {t("workspace.fleet.today", {
                cost: costText(totals.cost),
                time: formatDurationMs(totals.duration, t),
              })}
            </Typography.Paragraph>
          )}
        </View>

        {/* Filter pills: All | Working | Waiting | Idle | Sleeping */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
          {filterPills.map((pill) => {
            const active = filter === pill.id;
            return (
              <Pressable
                key={pill.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void haptics.selection();
                  setFilter(pill.id);
                }}
                className={active ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-grouped px-3.5 py-1.5"}
                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
              >
                <Typography.Paragraph
                  weight={active ? "semibold" : "medium"}
                  className={active ? "text-accent-foreground" : "text-foreground"}
                  style={typeScale.caption}
                >
                  {pill.label}
                </Typography.Paragraph>
              </Pressable>
            );
          })}
        </ScrollView>

        {loadError && available && !unsupported && rows.length > 0 ? (
          <View
            className="flex-row items-center justify-between gap-2 rounded-grouped bg-grouped px-4 py-3"
            style={{ borderCurve: "continuous" }}
          >
            <Typography.Paragraph className="min-w-0 flex-1 text-danger-text" style={typeScale.caption}>
              {loadError}
            </Typography.Paragraph>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                setFleetState((current) => ({ ...current, loadError: null }));
                void poller.trigger();
              }}
            >
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : null}

        {!server ? (
          <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
        ) : !online ? (
          <View className="rounded-grouped bg-grouped px-4 py-6">
            <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
              {t("mobile.browser.status.offline")}
            </Typography.Paragraph>
          </View>
        ) : !forkHost || unsupported ? (
          <View className="rounded-grouped bg-grouped px-4 py-6">
            <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
              {t("error.team.workspaceUnsupported")}
            </Typography.Paragraph>
          </View>
        ) : loading && !fleet && rows.length === 0 ? (
          <SettingsNote>{t("common.loading")}</SettingsNote>
        ) : loadError && !fleet && rows.length === 0 ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6">
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.preview}>
              {loadError}
            </Typography.Paragraph>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                setFleetState({ serverId, data: null, loading: true, loadError: null, unsupported: false });
                void poller.trigger();
              }}
            >
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : rows.length === 0 ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-8">
            <Bot size={28} color={muted} strokeWidth={1.8} />
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {t("workspace.fleet.noAgents")}
            </Typography.Paragraph>
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
              {t("workspace.fleet.noAgentsHint")}
            </Typography.Paragraph>
            {isAdmin ? (
              <Button size="sm" variant="primary" onPress={openAddAgent}>
                <Plus size={14} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{t("workspace.fleet.addAgent")}</Button.Label>
              </Button>
            ) : null}
          </View>
        ) : visibleRows.length === 0 ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-7">
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {t("workspace.view.noMatch")}
            </Typography.Paragraph>
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
              {t("workspace.view.noMatchHint")}
            </Typography.Paragraph>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                void haptics.selection();
                setFilter("all");
              }}
            >
              <Button.Label>{t("workspace.view.clearFilters")}</Button.Label>
            </Button>
          </View>
        ) : (
          <View className="gap-3">
            {visibleRows.map((row) => {
              const liveTurnId = serverActivities[row.agentId]?.turnId ?? null;
              const isWorking = row.category === "working";
              const canStop = online && isWorking && Boolean((row.channelId && row.taskId) || liveTurnId);
              const stopping = stoppingIds.has(row.agentId);
              const badgeColor =
                row.category === "working" ? successTextColor : row.category === "waiting" ? warning : muted;
              const badgeLabel =
                row.category === "working"
                  ? t("workspace.org.state.working")
                  : row.category === "waiting"
                    ? t("workspace.org.state.waiting")
                    : row.category === "sleeping"
                      ? t("efficiency.sleep.label")
                      : t("workspace.org.state.idle");

              return (
                <View
                  key={row.agentId}
                  className="gap-2.5 rounded-grouped bg-grouped p-3.5"
                  style={{ borderCurve: "continuous" }}
                >
                  {/* Identity + Status Badge */}
                  <View className="flex-row items-center gap-3">
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openAgent(row)}
                      className="min-w-0 flex-1 flex-row items-center gap-3"
                      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                    >
                      {row.agent ? (
                        <BloubAvatarThumbnail
                          agentId={row.agent.id}
                          serverId={row.agent.serverId}
                          hue={row.agent.avatarHue}
                          seed={row.agent.avatarSeed}
                          size={40}
                          disconnected={row.category === "sleeping" || !online}
                        />
                      ) : (
                        <View className="size-10 items-center justify-center rounded-full bg-control">
                          <Bot size={18} color={muted} strokeWidth={1.8} />
                        </View>
                      )}
                      <View className="min-w-0 flex-1 gap-0.5">
                        <View className="flex-row items-center gap-2">
                          <Typography.Paragraph
                            weight="semibold"
                            numberOfLines={1}
                            className="min-w-0 shrink"
                            style={typeScale.body}
                          >
                            {row.name}
                          </Typography.Paragraph>
                          <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-control px-2 py-0.5">
                            {row.category === "sleeping" ? (
                              <Moon size={10} color={badgeColor} strokeWidth={2} />
                            ) : (
                              <View className="size-1.5 rounded-full" style={{ backgroundColor: badgeColor }} />
                            )}
                            <Typography.Paragraph weight="medium" style={{ ...typeScale.small, color: badgeColor }}>
                              {badgeLabel}
                            </Typography.Paragraph>
                          </View>
                        </View>
                        {row.title ? (
                          <Typography.Paragraph numberOfLines={1} className="text-muted" style={typeScale.small}>
                            {row.title}
                          </Typography.Paragraph>
                        ) : null}
                      </View>
                    </Pressable>

                    {canStop ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={stopping}
                        accessibilityLabel={t("workspace.typing.stopLabel", { name: row.name })}
                        onPress={() => void stopWorker(row)}
                      >
                        <Square size={11} color={fgColor} fill={fgColor} />
                        <Button.Label>
                          {stopping ? t("workspace.typing.stopping") : t("workspace.typing.stop")}
                        </Button.Label>
                      </Button>
                    ) : null}
                  </View>

                  {/* Live status detail & current step */}
                  <Typography.Paragraph numberOfLines={2} className="text-text-secondary" style={typeScale.small}>
                    {statusLineForRow(row)}
                  </Typography.Paragraph>

                  {row.entry?.currentStep ? (
                    <Typography.Paragraph numberOfLines={2} className="text-muted" style={typeScale.small}>
                      {row.entry.currentStep}
                    </Typography.Paragraph>
                  ) : null}

                  {/* Motion TicketChip */}
                  {row.entry?.currentTicket ? <TicketChip ticket={row.entry.currentTicket} /> : null}

                  {/* Metrics row: cost today, time today, queue depth, active model */}
                  <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                    <Typography.Paragraph className="text-muted" style={typeScale.small}>
                      {`${t("workspace.fleet.costToday")}: ${costText(row.todayCostUsd)}`}
                    </Typography.Paragraph>
                    {row.todayDurationMs > 0 ? (
                      <Typography.Paragraph className="text-muted" style={typeScale.small}>
                        {`${t("workspace.fleet.timeToday")}: ${formatDurationMs(row.todayDurationMs, t)}`}
                      </Typography.Paragraph>
                    ) : null}
                    {row.queueDepth > 0 ? (
                      <Typography.Paragraph weight="medium" className="text-warning-text" style={typeScale.small}>
                        {t("workspace.org.queued", { count: row.queueDepth })}
                      </Typography.Paragraph>
                    ) : null}
                    {row.activeModel ? (
                      <Typography.Paragraph className="text-muted" style={typeScale.small}>
                        {t("efficiency.model.working", { model: shortModelName(row.activeModel) })}
                      </Typography.Paragraph>
                    ) : null}
                  </View>

                  {/* Card actions */}
                  <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
                    <Button size="sm" variant="secondary" onPress={() => openAgentDirectChat(row.agentId)}>
                      <MessageSquare size={13} color={fgColor} strokeWidth={2} />
                      <Button.Label>{t("workspace.fleet.message")}</Button.Label>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      accessibilityLabel={t("workspace.fleet.settings", { name: row.name })}
                      onPress={() => openAgentSettings(row.agentId)}
                    >
                      <Settings size={13} color={muted} strokeWidth={2} />
                      <Button.Label>{t("workspace.fleet.settingsShort")}</Button.Label>
                    </Button>
                    {row.category === "working" || row.category === "waiting" || row.queueDepth > 0 ? (
                      <Button size="sm" variant="ghost" onPress={() => openWhySlow(row.agentId)}>
                        <Clock size={13} color={muted} strokeWidth={2} />
                        <Button.Label>{t("insight.slow.button")}</Button.Label>
                      </Button>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* "Why is this slow?" Modal */}
      <Modal
        visible={slowModalOpen}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => setSlowModalOpen(false)}
      >
        <View className="flex-1 bg-sheet" style={{ paddingTop: isIOS ? 0 : insets.top }}>
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <Button variant="ghost" size="sm" onPress={() => setSlowModalOpen(false)}>
              <Button.Label>{t("common.close")}</Button.Label>
            </Button>
            <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
              {t("insight.slow.title")}
            </Typography.Paragraph>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              accessibilityLabel={t("common.retry")}
              isDisabled={!slowAgentId || slowLoading}
              onPress={() => {
                if (slowAgentId) void loadWhySlow(slowAgentId);
              }}
            >
              <RefreshCw size={16} color={fgColor} strokeWidth={2} />
            </Button>
          </View>

          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-4 py-4"
            contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          >
            {/* Agent picker pills */}
            {rows.length > 1 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
                {rows.map((row) => {
                  const selected = row.agentId === slowAgentId;
                  return (
                    <Pressable
                      key={row.agentId}
                      accessibilityRole="tab"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        void haptics.selection();
                        setSlowAgentId(row.agentId);
                        void loadWhySlow(row.agentId);
                      }}
                      className={
                        selected ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-grouped px-3.5 py-1.5"
                      }
                    >
                      <Typography.Paragraph
                        weight={selected ? "semibold" : "medium"}
                        className={selected ? "text-accent-foreground" : "text-foreground"}
                        style={typeScale.caption}
                      >
                        {row.name}
                      </Typography.Paragraph>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            {/* Plain-language rate limit / guardrail pause / model fallback banners */}
            {selectedSlowRow?.entry?.status.kind === "waiting" &&
            selectedSlowRow.entry.status.reason === "usage-limit" ? (
              <View
                className="flex-row items-start gap-2.5 rounded-grouped border border-warning bg-grouped p-3.5"
                style={{ borderCurve: "continuous" }}
              >
                <TriangleAlert size={16} color={warning} strokeWidth={2} />
                <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.small}>
                  {selectedSlowRow.entry.status.resetsAt
                    ? t("workspace.agent.usageLimitUntil", {
                        time: format.date(selectedSlowRow.entry.status.resetsAt, { timeStyle: "short" }),
                      })
                    : t("workspace.agent.usageLimit")}
                </Typography.Paragraph>
              </View>
            ) : null}

            {slowPauses.map((pause) => {
              const untilMs = pause.until ? Date.parse(pause.until) : Number.NaN;
              const untilText =
                pause.until === null
                  ? t("trust.guardrails.untilOwner")
                  : Number.isFinite(untilMs)
                    ? t("trust.guardrails.until", {
                        time: format.date(untilMs, { weekday: "short", hour: "numeric", minute: "2-digit" }),
                      })
                    : null;
              return (
                <View
                  key={`${pause.scope}:${pause.id}`}
                  className="flex-row items-start gap-2.5 rounded-grouped border border-warning bg-grouped p-3.5"
                  style={{ borderCurve: "continuous" }}
                >
                  <CirclePause size={16} color={warning} strokeWidth={2} />
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Typography.Paragraph weight="semibold" style={typeScale.small}>
                      {t("trust.guardrails.paused")}
                    </Typography.Paragraph>
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                      {[pause.detail, untilText].filter(Boolean).join(" · ")}
                    </Typography.Paragraph>
                  </View>
                </View>
              );
            })}

            {slowFailover ? (
              <View className="flex-row items-start gap-2.5 rounded-grouped bg-grouped p-3.5">
                <ArrowRight size={16} color={muted} strokeWidth={2} />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Typography.Paragraph weight="semibold" style={typeScale.small}>
                    {t("trust.guardrails.failovers")}
                  </Typography.Paragraph>
                  <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                    {t("trust.guardrails.failoverRow", {
                      from: shortModelName(slowFailover.from.model),
                      to: shortModelName(slowFailover.to.model),
                    })}
                  </Typography.Paragraph>
                </View>
              </View>
            ) : null}

            {/* Timeline breakdown */}
            {slowLoading && !slowTimeline ? (
              <SettingsNote>{t("insight.slow.loading")}</SettingsNote>
            ) : slowError ? (
              <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6">
                <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                  {slowError}
                </Typography.Paragraph>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    if (slowAgentId) void loadWhySlow(slowAgentId);
                  }}
                >
                  <Button.Label>{t("common.retry")}</Button.Label>
                </Button>
              </View>
            ) : slowTimeline ? (
              slowTimeline.segments.length === 0 ? (
                <View className="rounded-grouped bg-grouped px-4 py-5">
                  <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                    {t("insight.slow.none")}
                  </Typography.Paragraph>
                </View>
              ) : (
                <View className="gap-3">
                  <Typography.Paragraph weight="semibold" className="px-1" style={typeScale.body}>
                    {slowTimeline.endedAt === null
                      ? t("insight.slow.total", {
                          duration: formatDurationMs(slowNow - (slowTimeline.startedAt ?? slowNow), t),
                        })
                      : t("insight.slow.totalDone", {
                          duration: formatDurationMs((slowTimeline.endedAt ?? 0) - (slowTimeline.startedAt ?? 0), t),
                        })}
                  </Typography.Paragraph>

                  {slowTimeline.queueAhead > 0 ? (
                    <View className="rounded-grouped bg-grouped px-4 py-3">
                      <Typography.Paragraph weight="medium" className="text-warning-text" style={typeScale.small}>
                        {t("insight.slow.ahead", { count: slowTimeline.queueAhead })}
                      </Typography.Paragraph>
                    </View>
                  ) : null}

                  <SettingsSection>
                    {slowTimeline.segments.map((segment) => {
                      const durationLabel =
                        segment.kind === "failed"
                          ? ""
                          : segment.endAt === null
                            ? `${formatDurationMs(slowNow - segment.startAt, t)} · ${t("insight.slow.open")}`
                            : formatDurationMs(segment.endAt - segment.startAt, t);
                      const kindColorClass =
                        segment.kind === "failed"
                          ? "text-danger-text"
                          : segment.kind === "blocked" || segment.kind === "owner" || segment.kind === "queued"
                            ? "text-warning-text"
                            : undefined;
                      return (
                        <SettingsRow
                          key={`${segment.kind}:${segment.startAt}`}
                          disclosure={false}
                          supportingText={segment.detail ?? undefined}
                          trailing={
                            durationLabel ? (
                              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                {durationLabel}
                              </Typography.Paragraph>
                            ) : null
                          }
                        >
                          <Typography.Paragraph weight="medium" className={kindColorClass}>
                            {t(SLOW_KIND_KEY[segment.kind])}
                          </Typography.Paragraph>
                        </SettingsRow>
                      );
                    })}
                  </SettingsSection>
                </View>
              )
            ) : null}

            {/* Direct link to the slow agent */}
            {selectedSlowRow ? (
              <Button
                variant="primary"
                size="sm"
                onPress={() => {
                  setSlowModalOpen(false);
                  openAgent(selectedSlowRow);
                }}
              >
                <MessageSquare size={15} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{`${t("workspace.org.openChat")} · ${selectedSlowRow.name}`}</Button.Label>
              </Button>
            ) : null}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}
