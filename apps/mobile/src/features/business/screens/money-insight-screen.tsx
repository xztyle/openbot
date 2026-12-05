import {
  canAdministerServer,
  GENERAL_SPACE_ID,
  INSIGHT_GOAL_SOURCES,
  type InsightAgentCost,
  type InsightAlert,
  type InsightAlertKind,
  type InsightBriefingSettings,
  type InsightDataSource,
  type InsightGoal,
  type InsightGoalDraft,
  type InsightGoalPace,
  type InsightGoalSource,
  type InsightMoneyDraft,
  type InsightMoneyEntry,
  type InsightMoneyKind,
  insightGoalPace,
  type WorkspaceFleet,
  type WorkspaceInsight,
  type WorkspaceInsightAction,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { goalGap, zoneDay } from "@openbot/team-client/today-helpers";
import { Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Bell from "lucide-react-native/icons/bell";
import Coins from "lucide-react-native/icons/coins";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Send from "lucide-react-native/icons/send";
import Sunrise from "lucide-react-native/icons/sunrise";
import Target from "lucide-react-native/icons/target";
import Trash2 from "lucide-react-native/icons/trash";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind, withUniwind } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { openAgentChat, openChannelChat, pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { POLL_INTERVALS_MS, useForegroundPoll } from "@/shared/lib/use-foreground-poll";

type MoneyInsightTab = "money" | "goals" | "costs" | "briefing";
type InsightCostSort = "cost" | "idle" | "side" | "tokens" | "name";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);

const PERIOD_OPTIONS = [7, 30, 90] as const;
const COST_SORTS: readonly InsightCostSort[] = ["cost", "idle", "side", "tokens", "name"];

const ALERT_KEY: Record<InsightAlertKind, MobileTextKey> = {
  "spend-no-sales": "insight.alert.spendNoSales",
  "goal-behind": "insight.alert.goalBehind",
  "sync-failed": "insight.alert.syncFailed",
};

const SOURCE_KEY: Record<InsightGoalSource | InsightDataSource["kind"], MobileTextKey> = {
  manual: "insight.source.manual",
  "hotmart-sales": "insight.source.hotmartSales",
  "hotmart-revenue": "insight.source.hotmartRevenue",
  "meta-spend": "insight.source.metaSpend",
  "motion-closed": "insight.source.motionClosed",
  meta: "insight.source.meta",
  hotmart: "insight.source.hotmart",
  motion: "insight.source.motion",
};

const SOURCE_STATE_KEY: Record<InsightDataSource["state"], MobileTextKey> = {
  ready: "insight.sourceState.ready",
  missing: "insight.sourceState.missing",
  error: "insight.sourceState.error",
};

const PACE_KEY: Record<InsightGoalPace, MobileTextKey> = {
  done: "insight.pace.done",
  ahead: "insight.pace.ahead",
  "on-track": "insight.pace.onTrack",
  behind: "insight.pace.behind",
  unknown: "insight.pace.unknown",
};

const MONEY_KIND_KEY: Record<InsightMoneyKind, MobileTextKey> = {
  spend: "insight.money.kind.spend",
  revenue: "insight.money.kind.revenue",
};

const SORT_KEY: Record<InsightCostSort, MobileTextKey> = {
  cost: "insight.costs.sortBy.cost",
  idle: "insight.costs.sortBy.idle",
  side: "insight.costs.sortBy.side",
  tokens: "insight.costs.sortBy.tokens",
  name: "insight.costs.sortBy.name",
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const CURRENCY_PATTERN = /^[A-Z]{3,8}$/u;

interface MoneyTotals {
  spend: Map<string, number>;
  revenue: Map<string, number>;
  sales: number;
}

interface BriefingFormDraft extends InsightBriefingSettings {
  alertMinSpendText: string;
  alertDaysText: string;
}

function summarizeMoney(entries: readonly InsightMoneyEntry[]): MoneyTotals {
  const result: MoneyTotals = { spend: new Map(), revenue: new Map(), sales: 0 };
  for (const entry of entries) {
    const target = entry.kind === "spend" ? result.spend : result.revenue;
    target.set(entry.currency, (target.get(entry.currency) ?? 0) + entry.amount);
    if (entry.kind === "revenue") result.sales += entry.sales ?? 0;
  }
  return result;
}

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function isExpectedUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/403" || reference === "http/404";
}

function parseInitialTab(value: string | undefined): MoneyInsightTab {
  if (value === "goals" || value === "costs" || value === "briefing" || value === "money") return value;
  return "money";
}

/**
 * Money & Insight screen (`/business/money`): segmented tabs for Money overview (totals, Meta &
 * Hotmart sync with plain-word source status, daily breakdown, manual entries), Goals (pace,
 * progress, inline progress update, create/edit/delete), Agent Costs (period & today breakdown,
 * sort & space filter), and Briefing & Alerts (daily briefing settings, send now, active alerts).
 */
export function MoneyInsightScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string; tab?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const agents = useMobileWorkspaceSelector((current) => current.agents);

  const serverId = params.serverId ?? activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId);
  const spaces = useServerSpaces(serverId);
  const online = Boolean(server && showsOnline(server));
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const available = online && forkHost && isAdmin;

  const [tab, setTab] = useState<MoneyInsightTab>(() => parseInitialTab(params.tab));
  useEffect(() => {
    if (params.tab) setTab(parseInitialTab(params.tab));
  }, [params.tab]);
  const [days, setDays] = useState<number>(30);
  const [serverData, setServerData] = useState<{
    serverId: string;
    report: WorkspaceInsight | null;
    fleet: WorkspaceFleet | null;
    loading: boolean;
    loadError: string | null;
    unsupported: boolean;
  }>({ serverId, report: null, fleet: null, loading: true, loadError: null, unsupported: false });
  const report = serverData.serverId === serverId ? serverData.report : null;
  const fleet = serverData.serverId === serverId ? serverData.fleet : null;
  const loading = serverData.serverId === serverId ? serverData.loading : true;
  const loadError = serverData.serverId === serverId ? serverData.loadError : null;
  const unsupported = serverData.serverId === serverId ? serverData.unsupported : false;
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Money add-entry modal state
  const [moneyModalOpen, setMoneyModalOpen] = useState(false);
  const [moneyDraft, setMoneyDraft] = useState<{
    spaceId: string;
    date: string;
    kind: InsightMoneyKind;
    amountText: string;
    currency: string;
    salesText: string;
    note: string;
  } | null>(null);
  const [moneySaving, setMoneySaving] = useState(false);
  const [moneyFormError, setMoneyFormError] = useState<string | null>(null);

  // Goal create/edit modal state
  const [goalDraft, setGoalDraft] = useState<{
    id?: string;
    spaceId: string;
    title: string;
    metric: string;
    targetText: string;
    currentText: string;
    deadline: string;
    source: InsightGoalSource;
    product: string;
    agentIds: string[];
  } | null>(null);
  const [goalSaving, setGoalSaving] = useState(false);
  const [goalFormError, setGoalFormError] = useState<string | null>(null);
  const [progressEdit, setProgressEdit] = useState<{ id: string; valueText: string } | null>(null);
  const [progressSaving, setProgressSaving] = useState(false);

  // Agent costs filters
  const [costSort, setCostSort] = useState<InsightCostSort>("cost");
  const [costSpace, setCostSpace] = useState<string>("all");

  // Briefing settings draft
  const [briefingDraft, setBriefingDraft] = useState<BriefingFormDraft | null>(null);
  const [briefingSaving, setBriefingSaving] = useState(false);
  const [briefingSending, setBriefingSending] = useState(false);
  const [briefingNotice, setBriefingNotice] = useState<string | null>(null);

  const askedRef = useRef(0);
  const daysRef = useRef(days);
  daysRef.current = days;
  const briefingDirtyRef = useRef(false);

  useEffect(() => {
    void serverId;
    askedRef.current += 1;
    briefingDirtyRef.current = false;
    setBriefingDraft(null);
    setBriefingNotice(null);
    setCostSpace("all");
    setProgressEdit(null);
    setMoneyModalOpen(false);
    setMoneyDraft(null);
    setMoneyFormError(null);
    setGoalDraft(null);
    setGoalFormError(null);
    setActionError(null);
  }, [serverId]);

  const [mutedColor, warningColor] = useThemeColor(["muted", "warning"]);
  const muted = String(mutedColor);
  const warning = String(warningColor);
  const successTextColor = String(useCSSVariable("--openbot-success-text"));

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);

  const spaceList = useMemo(() => {
    if (spaces.available && spaces.data.spaces.length > 0) {
      return spaces.data.spaces.map((space) => ({ id: space.id, name: space.name }));
    }
    return [{ id: GENERAL_SPACE_ID, name: server?.name ?? t("insight.allSpaces") }];
  }, [server?.name, spaces.available, spaces.data.spaces, t]);

  const spaceName = useCallback(
    (spaceId: string) => spaceList.find((space) => space.id === spaceId)?.name ?? spaceList[0]?.name ?? "",
    [spaceList],
  );

  const syncBriefingDraft = useCallback(
    (next: WorkspaceInsight) => {
      if (briefingDirtyRef.current) return;
      const fresh = next.briefing.lastSentAt === null;
      setBriefingDraft({
        ...next.briefing.settings,
        timeZone: next.briefing.settings.timeZone || next.timeZone || deviceTimeZone(),
        ...(fresh && !format.locale.toLowerCase().startsWith("es") ? { language: "en" as const } : {}),
        alertMinSpendText: String(next.briefing.settings.alertMinSpend),
        alertDaysText: String(next.briefing.settings.alertDays),
      });
    },
    [format.locale],
  );

  const loadAll = useCallback(
    async (requestedDays?: number) => {
      if (!available) {
        setServerData((current) =>
          current.serverId === serverId
            ? { ...current, loading: false }
            : { serverId, report: null, fleet: null, loading: false, loadError: null, unsupported: false },
        );
        return;
      }
      const targetDays = requestedDays ?? daysRef.current;
      const mine = ++askedRef.current;
      try {
        const api = actions.channelsApi(serverId);
        const zone = deviceTimeZone();
        const [nextInsight, nextFleet] = await Promise.all([
          api.workspaceInsight({ days: targetDays, timeZone: zone, language: format.locale }),
          api.workspaceFleet({ timeZone: zone }).catch(() => null),
        ]);
        if (mine !== askedRef.current) return;
        setServerData((current) => ({
          serverId,
          report: nextInsight,
          fleet: nextFleet ?? (current.serverId === serverId ? current.fleet : null),
          loading: false,
          loadError: null,
          unsupported: false,
        }));
        syncBriefingDraft(nextInsight);
      } catch (caught: unknown) {
        if (mine !== askedRef.current) return;
        if (isExpectedUnsupportedError(caught)) {
          setServerData({ serverId, report: null, fleet: null, loading: false, loadError: null, unsupported: true });
          return;
        }
        setServerData((current) => ({
          serverId,
          report: current.serverId === serverId ? current.report : null,
          fleet: current.serverId === serverId ? current.fleet : null,
          loading: false,
          loadError: errorMessage(caught, t("insight.loadFailed")),
          unsupported: false,
        }));
      }
    },
    [actions, available, errorMessage, format.locale, serverId, syncBriefingDraft, t],
  );

  const poller = useForegroundPoll({
    enabled: live && forkHost && isAdmin && !unsupported,
    intervalMs: POLL_INTERVALS_MS.insight,
    run: () => loadAll(),
    tag: "business-money-insight",
    requireFocus: true,
  });

  const onRefresh = useCallback(async () => {
    if (!available) return;
    setRefreshing(true);
    try {
      await loadAll();
    } finally {
      setRefreshing(false);
    }
  }, [available, loadAll]);

  const runAction = useCallback(
    async (action: WorkspaceInsightAction): Promise<WorkspaceInsight> => {
      const mine = ++askedRef.current;
      const next = await actions.channelsApi(serverId).workspaceInsightAction(action);
      if (mine === askedRef.current) {
        if (next.days === daysRef.current) {
          setServerData((current) => ({
            serverId,
            report: next,
            fleet: current.serverId === serverId ? current.fleet : null,
            loading: false,
            loadError: null,
            unsupported: false,
          }));
          if (action.kind === "briefing-save") briefingDirtyRef.current = false;
          syncBriefingDraft(next);
        } else {
          setServerData((current) => ({
            serverId,
            report:
              current.serverId === serverId && current.report
                ? { ...current.report, alerts: next.alerts, briefing: next.briefing }
                : next,
            fleet: current.serverId === serverId ? current.fleet : null,
            loading: false,
            loadError: null,
            unsupported: false,
          }));
          if (action.kind === "briefing-save") briefingDirtyRef.current = false;
          void loadAll(daysRef.current);
        }
      }
      return next;
    },
    [actions, loadAll, serverId, syncBriefingDraft],
  );

  const changeDays = useCallback(
    (nextDays: number) => {
      if (nextDays === days) return;
      void haptics.selection();
      setDays(nextDays);
      daysRef.current = nextDays;
      void loadAll(nextDays);
    },
    [days, loadAll],
  );

  const formatCalendarDay = useCallback(
    (day: string) => {
      const at = Date.parse(`${day}T12:00:00Z`);
      return Number.isNaN(at) ? day : format.date(at, { dateStyle: "medium", timeZone: "UTC" });
    },
    [format],
  );

  const formatAmounts = useCallback(
    (values: ReadonlyMap<string, number>, fallbackCurrency?: string) => {
      if (values.size === 0) {
        return fallbackCurrency ? format.currency(0, fallbackCurrency, { maximumFractionDigits: 2 }) : format.number(0);
      }
      return [...values]
        .map(([currency, amount]) => format.currency(amount, currency, { maximumFractionDigits: 2 }))
        .join(" + ");
    },
    [format],
  );

  const formatNet = useCallback(
    (money: MoneyTotals): string | null => {
      const currencies = new Set([...money.spend.keys(), ...money.revenue.keys()]);
      if (currencies.size !== 1) return null;
      const [currency] = currencies;
      if (!currency) return null;
      const value = (money.revenue.get(currency) ?? 0) - (money.spend.get(currency) ?? 0);
      return format.currency(value, currency, { maximumFractionDigits: 2, signDisplay: "exceptZero" });
    },
    [format],
  );

  const fleetTodayByAgent = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of fleet?.agents ?? []) {
      if (typeof entry.todayCostUsd === "number") map.set(entry.agentId, entry.todayCostUsd);
    }
    return map;
  }, [fleet]);

  const fleetTodayTotalUsd = useMemo(() => {
    let total = 0;
    for (const value of fleetTodayByAgent.values()) total += value;
    return total;
  }, [fleetTodayByAgent]);

  const moneyBySpace = useMemo(() => {
    if (!report) return [];
    const daySet = new Set(report.costs.days);
    return spaceList
      .map((space) => {
        const entries = report.money.filter((entry) => entry.spaceId === space.id && daySet.has(entry.date));
        const sources = report.sources.filter((source) => source.spaceId === space.id);
        const byDay = [...new Set(entries.map((entry) => entry.date))]
          .sort((left, right) => right.localeCompare(left))
          .map((date) => ({
            date,
            money: summarizeMoney(entries.filter((entry) => entry.date === date)),
          }));
        const manualEntries = entries
          .filter((entry) => entry.source === "manual")
          .sort((left, right) => right.date.localeCompare(left.date));
        return { space, entries, manualEntries, sources, money: summarizeMoney(entries), byDay };
      })
      .filter((item) => item.entries.length > 0 || item.sources.length > 0);
  }, [report, spaceList]);

  const goalsBySpace = useMemo(() => {
    if (!report) return [];
    const knownSpaceIds = new Set(spaceList.map((space) => space.id));
    const grouped = spaceList
      .map((space) => ({
        space,
        goals: report.goals.filter((goal) => goal.spaceId === space.id),
      }))
      .filter((group) => group.goals.length > 0);
    const ungrouped = report.goals.filter((goal) => !knownSpaceIds.has(goal.spaceId));
    if (ungrouped.length > 0) {
      grouped.push({ space: { id: "other", name: t("insight.allSpaces") }, goals: ungrouped });
    }
    return grouped;
  }, [report, spaceList, t]);

  const costRows = useMemo(() => {
    if (!report) return [];
    const filtered = report.costs.agents.filter((agent) => costSpace === "all" || agent.spaceId === costSpace);
    const keyOf: Record<InsightCostSort, (row: InsightAgentCost) => number | string> = {
      cost: (row) => -row.costUsd,
      idle: (row) => -row.idleCostUsd,
      side: (row) => -row.sideCostUsd,
      tokens: (row) => -row.tokens,
      name: (row) => (agentsById.get(row.agentId)?.name ?? "").toLocaleLowerCase(),
    };
    const pick = keyOf[costSort];
    return [...filtered].sort((left, right) => {
      const a = pick(left);
      const b = pick(right);
      return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    });
  }, [agentsById, costSort, costSpace, report]);

  const spaceCostTotals = useMemo(() => {
    if (!report) return [];
    return spaceList
      .map((space) => ({
        ...space,
        cost: report.costs.agents
          .filter((entry) => entry.spaceId === space.id)
          .reduce((sum, entry) => sum + entry.costUsd, 0),
      }))
      .filter((entry) => entry.cost > 0)
      .sort((left, right) => right.cost - left.cost);
  }, [report, spaceList]);

  // Actions
  const syncSources = useCallback(
    async (spaceId?: string) => {
      if (syncing) return;
      void haptics.impact("soft");
      setSyncing(true);
      setActionError(null);
      try {
        await runAction(spaceId ? { kind: "money-sync", spaceId } : { kind: "money-sync" });
        void haptics.notification("success");
      } catch (caught: unknown) {
        void haptics.notification("error");
        setActionError(errorMessage(caught, t("insight.failed")));
      } finally {
        setSyncing(false);
      }
    },
    [errorMessage, runAction, syncing, t],
  );

  const openAddMoney = useCallback(() => {
    void haptics.impact("soft");
    setMoneyFormError(null);
    setMoneyDraft({
      spaceId: spaces.currentSpaceId || spaceList[0]?.id || GENERAL_SPACE_ID,
      date: zoneDay(report?.at ?? Date.now(), report?.timeZone ?? deviceTimeZone()),
      kind: "spend",
      amountText: "",
      currency: "USD",
      salesText: "",
      note: "",
    });
    setMoneyModalOpen(true);
  }, [report?.at, report?.timeZone, spaceList, spaces.currentSpaceId]);

  const saveMoneyEntry = useCallback(async () => {
    if (!moneyDraft || moneySaving) return;
    const amount = Number(moneyDraft.amountText.replace(",", "."));
    const currency = moneyDraft.currency.trim().toUpperCase();
    const date = moneyDraft.date.trim();
    if (!Number.isFinite(amount) || amount < 0 || !CURRENCY_PATTERN.test(currency) || !DATE_PATTERN.test(date)) {
      setMoneyFormError(t("insight.failed"));
      return;
    }
    const salesTrimmed = moneyDraft.salesText.trim();
    const parsedSales =
      moneyDraft.kind === "revenue" && salesTrimmed !== "" ? Math.max(0, Math.round(Number(salesTrimmed))) : null;
    if (parsedSales !== null && !Number.isFinite(parsedSales)) {
      setMoneyFormError(t("insight.failed"));
      return;
    }
    const entry: InsightMoneyDraft = {
      spaceId: moneyDraft.spaceId,
      date,
      kind: moneyDraft.kind,
      amount,
      currency,
      sales: parsedSales,
      note: moneyDraft.note.trim() || null,
    };
    setMoneySaving(true);
    setMoneyFormError(null);
    try {
      await runAction({ kind: "money-add", entry });
      void haptics.notification("success");
      setMoneyModalOpen(false);
      setMoneyDraft(null);
    } catch (caught: unknown) {
      void haptics.notification("error");
      setMoneyFormError(errorMessage(caught, t("insight.failed")));
    } finally {
      setMoneySaving(false);
    }
  }, [errorMessage, moneyDraft, moneySaving, runAction, t]);

  const confirmRemoveMoney = useCallback(
    (entry: InsightMoneyEntry) => {
      void haptics.notification("warning");
      Alert.alert(t("insight.money.remove"), format.currency(entry.amount, entry.currency), [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.delete"),
          style: "destructive",
          onPress: () => {
            setActionError(null);
            void runAction({ kind: "money-remove", entryId: entry.id }).catch((caught: unknown) => {
              setActionError(errorMessage(caught, t("insight.failed")));
            });
          },
        },
      ]);
    },
    [errorMessage, format, runAction, t],
  );

  const openNewGoal = useCallback(() => {
    void haptics.impact("soft");
    setGoalFormError(null);
    setGoalDraft({
      spaceId: spaces.currentSpaceId || spaceList[0]?.id || GENERAL_SPACE_ID,
      title: "",
      metric: "",
      targetText: "",
      currentText: "0",
      deadline: "",
      source: "manual",
      product: "",
      agentIds: [],
    });
  }, [spaceList, spaces.currentSpaceId]);

  const openEditGoal = useCallback((goal: InsightGoal) => {
    void haptics.impact("soft");
    setGoalFormError(null);
    setGoalDraft({
      id: goal.id,
      spaceId: goal.spaceId,
      title: goal.title,
      metric: goal.metric,
      targetText: String(goal.target),
      currentText: String(goal.current),
      deadline: goal.deadline ?? "",
      source: goal.source,
      product: goal.product ?? "",
      agentIds: [...goal.agentIds],
    });
  }, []);

  const saveGoal = useCallback(async () => {
    if (!goalDraft || goalSaving) return;
    const title = goalDraft.title.trim();
    const metric = goalDraft.metric.trim();
    const target = Number(goalDraft.targetText.replace(",", "."));
    const current = Number(goalDraft.currentText.replace(",", "."));
    const deadline = goalDraft.deadline.trim() || null;
    if (
      !title ||
      !metric ||
      !Number.isFinite(target) ||
      (goalDraft.source === "manual" && !Number.isFinite(current)) ||
      (deadline !== null && !DATE_PATTERN.test(deadline))
    ) {
      setGoalFormError(t("insight.failed"));
      return;
    }
    const draft: InsightGoalDraft = {
      ...(goalDraft.id ? { id: goalDraft.id } : {}),
      spaceId: goalDraft.spaceId,
      title,
      metric,
      target,
      ...(goalDraft.source === "manual" ? { current } : {}),
      deadline,
      source: goalDraft.source,
      product: goalDraft.product.trim() || null,
      agentIds: goalDraft.agentIds,
    };
    setGoalSaving(true);
    setGoalFormError(null);
    try {
      await runAction({ kind: "goal-save", goal: draft });
      void haptics.notification("success");
      setGoalDraft(null);
    } catch (caught: unknown) {
      void haptics.notification("error");
      setGoalFormError(errorMessage(caught, t("insight.failed")));
    } finally {
      setGoalSaving(false);
    }
  }, [errorMessage, goalDraft, goalSaving, runAction, t]);

  const confirmRemoveGoal = useCallback(
    (goal: InsightGoal) => {
      void haptics.notification("warning");
      Alert.alert(t("insight.goal.remove"), goal.title, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.delete"),
          style: "destructive",
          onPress: () => {
            setActionError(null);
            void runAction({ kind: "goal-remove", goalId: goal.id }).catch((caught: unknown) => {
              setActionError(errorMessage(caught, t("insight.failed")));
            });
          },
        },
      ]);
    },
    [errorMessage, runAction, t],
  );

  const saveGoalProgress = useCallback(async () => {
    if (!progressEdit || progressSaving) return;
    const raw = progressEdit.valueText.trim();
    const value = Number(raw.replace(",", "."));
    if (!raw || !Number.isFinite(value)) {
      setActionError(t("insight.failed"));
      return;
    }
    setProgressSaving(true);
    setActionError(null);
    try {
      await runAction({ kind: "goal-progress", goalId: progressEdit.id, value });
      void haptics.notification("success");
      setProgressEdit(null);
    } catch (caught: unknown) {
      void haptics.notification("error");
      setActionError(errorMessage(caught, t("insight.failed")));
    } finally {
      setProgressSaving(false);
    }
  }, [errorMessage, progressEdit, progressSaving, runAction, t]);

  const dismissAlert = useCallback(
    async (alertId: string) => {
      void haptics.selection();
      setActionError(null);
      try {
        await runAction({ kind: "alert-dismiss", alertId });
      } catch (caught: unknown) {
        setActionError(errorMessage(caught, t("insight.failed")));
      }
    },
    [errorMessage, runAction, t],
  );

  const updateBriefingDraft = useCallback((patch: Partial<BriefingFormDraft>) => {
    briefingDirtyRef.current = true;
    setBriefingNotice(null);
    setActionError(null);
    setBriefingDraft((current) => (current ? { ...current, ...patch } : current));
  }, []);

  const saveBriefing = useCallback(async () => {
    if (!briefingDraft || briefingSaving) return;
    const trimmedTime = briefingDraft.time.trim();
    const rawMinSpend = briefingDraft.alertMinSpendText.trim();
    const parsedMinSpend = Number(rawMinSpend.replace(",", "."));
    const rawAlertDays = briefingDraft.alertDaysText.trim();
    const parsedAlertDays = Number(rawAlertDays);
    if (
      !TIME_PATTERN.test(trimmedTime) ||
      !rawMinSpend ||
      !Number.isFinite(parsedMinSpend) ||
      parsedMinSpend < 0 ||
      !rawAlertDays ||
      !Number.isInteger(parsedAlertDays) ||
      parsedAlertDays < 1 ||
      parsedAlertDays > 14
    ) {
      setActionError(t("insight.failed"));
      return;
    }
    const { alertMinSpendText: _minText, alertDaysText: _daysText, ...baseSettings } = briefingDraft;
    setBriefingSaving(true);
    setActionError(null);
    setBriefingNotice(null);
    try {
      await runAction({
        kind: "briefing-save",
        settings: {
          ...baseSettings,
          alertMinSpend: parsedMinSpend,
          alertDays: parsedAlertDays,
          time: trimmedTime,
          timeZone: briefingDraft.timeZone.trim(),
        },
      });
      void haptics.notification("success");
      setBriefingNotice(t("insight.saved"));
    } catch (caught: unknown) {
      void haptics.notification("error");
      setActionError(errorMessage(caught, t("insight.failed")));
    } finally {
      setBriefingSaving(false);
    }
  }, [briefingDraft, briefingSaving, errorMessage, runAction, t]);

  const sendBriefingNow = useCallback(async () => {
    if (briefingSending) return;
    void haptics.impact("medium");
    setBriefingSending(true);
    setActionError(null);
    setBriefingNotice(null);
    try {
      await runAction({ kind: "briefing-send" });
      void haptics.notification("success");
      setBriefingNotice(t("workspace.today.sent"));
    } catch (caught: unknown) {
      void haptics.notification("error");
      setActionError(errorMessage(caught, t("insight.failed")));
    } finally {
      setBriefingSending(false);
    }
  }, [briefingSending, errorMessage, runAction, t]);

  const weekChangePercent = useMemo(() => {
    if (!report || report.costs.previousWeekUsd <= 0) return null;
    return (report.costs.weekUsd - report.costs.previousWeekUsd) / report.costs.previousWeekUsd;
  }, [report]);

  const overallMoney = useMemo(() => summarizeMoney(report?.money ?? []), [report]);
  const alertCount = report?.alerts.length ?? 0;

  const tabOptions = useMemo(
    () => [
      { value: "money" as const, label: t("insight.tab.money") },
      { value: "goals" as const, label: t("insight.tab.goals") },
      { value: "costs" as const, label: t("insight.tab.costs") },
      {
        value: "briefing" as const,
        label:
          alertCount > 0 ? `${t("insight.tab.briefing")} (${format.number(alertCount)})` : t("insight.tab.briefing"),
      },
    ],
    [alertCount, format, t],
  );

  const handleOpenAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      openAgentChat(agentId);
    },
    [actions.spacesStore, serverId],
  );

  const openBriefingChannel = useCallback(
    (channelId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { channelId });
      openChannelChat(channelId, serverId);
    },
    [actions.spacesStore, serverId],
  );

  const screenTitle = t("workspace.view.money");

  const handleChangeCostSort = useCallback((next: InsightCostSort) => {
    void haptics.selection();
    setCostSort(next);
  }, []);

  const handleChangeCostSpace = useCallback((next: string) => {
    void haptics.selection();
    setCostSpace(next);
  }, []);

  const topChrome = (
    <View className="gap-5">
      <UsageSegments
        options={tabOptions}
        value={tab}
        onChange={(next) => {
          setTab(next);
          setActionError(null);
          setBriefingNotice(null);
        }}
      />

      {tab !== "briefing" && available && !unsupported ? (
        <View className="flex-row items-center gap-2">
          {PERIOD_OPTIONS.map((option) => {
            const selected = days === option;
            return (
              <Pressable
                key={option}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                onPress={() => changeDays(option)}
                className={selected ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-grouped px-3.5 py-1.5"}
                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
              >
                <Typography.Paragraph
                  weight={selected ? "semibold" : "medium"}
                  className={selected ? "text-accent-foreground" : "text-foreground"}
                  style={typeScale.caption}
                >
                  {t("insight.lastDays", { days: option })}
                </Typography.Paragraph>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {actionError ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text" style={typeScale.small}>
          {actionError}
        </Typography.Paragraph>
      ) : null}

      {loadError && report && available && !unsupported ? (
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
              setServerData((current) => ({ ...current, loadError: null }));
              void loadAll(days);
            }}
          >
            <Button.Label>{t("common.retry")}</Button.Label>
          </Button>
        </View>
      ) : null}
    </View>
  );

  const canRenderVirtualizedCosts = Boolean(
    server && online && forkHost && !unsupported && isAdmin && report && tab === "costs",
  );

  const costKeyExtractor = useCallback((row: InsightAgentCost) => row.agentId, []);

  const renderCostItem = useCallback(
    ({ item }: { item: InsightAgentCost }) => (
      <CostAgentRow
        row={item}
        agent={agentsById.get(item.agentId)}
        todayUsd={fleetTodayByAgent.get(item.agentId)}
        onOpenAgent={handleOpenAgentChat}
      />
    ),
    [agentsById, fleetTodayByAgent, handleOpenAgentChat],
  );

  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: screenTitle }} />
      {canRenderVirtualizedCosts && report ? (
        <FlatList
          className="flex-1"
          data={costRows}
          keyExtractor={costKeyExtractor}
          renderItem={renderCostItem}
          ItemSeparatorComponent={CostRowSeparator}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: insets.bottom + 32,
          }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={7}
          ListHeaderComponent={
            <View className="gap-5 pb-4">
              {topChrome}
              <CostsHeaderContent
                report={report}
                days={days}
                weekChangePercent={weekChangePercent}
                spaceList={spaceList}
                spaceCostTotals={spaceCostTotals}
                costSort={costSort}
                costSpace={costSpace}
                onChangeSort={handleChangeCostSort}
                onChangeSpace={handleChangeCostSpace}
              />
            </View>
          }
          ListEmptyComponent={
            <View className="items-center gap-2 rounded-grouped bg-grouped px-5 py-7">
              <Coins size={26} color={muted} strokeWidth={1.8} />
              <Typography.Paragraph weight="semibold" style={typeScale.body}>
                {t("insight.costs.emptyTitle")}
              </Typography.Paragraph>
              <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
                {t("insight.costs.empty")}
              </Typography.Paragraph>
            </View>
          }
        />
      ) : (
        <StyledKeyboardAwareScrollView
          className="flex-1"
          bottomOffset={80}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-5 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
        >
          {topChrome}

          {!server ? (
            <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
          ) : !online ? (
            <View className="gap-2 rounded-grouped bg-grouped px-4 py-6">
              <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                {t("mobile.browser.status.offline")}
              </Typography.Paragraph>
            </View>
          ) : !forkHost || unsupported ? (
            <View className="gap-2 rounded-grouped bg-grouped px-4 py-6">
              <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                {t("error.team.workspaceUnsupported")}
              </Typography.Paragraph>
            </View>
          ) : !isAdmin ? (
            <View className="gap-2 rounded-grouped bg-grouped px-4 py-6">
              <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                {t("error.team.adminRequired")}
              </Typography.Paragraph>
            </View>
          ) : loading && !report ? (
            <SettingsNote>{t("common.loading")}</SettingsNote>
          ) : loadError && !report ? (
            <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6">
              <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.preview}>
                {loadError}
              </Typography.Paragraph>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  setServerData({
                    serverId,
                    report: null,
                    fleet: null,
                    loading: true,
                    loadError: null,
                    unsupported: false,
                  });
                  void poller.trigger();
                }}
              >
                <Button.Label>{t("common.retry")}</Button.Label>
              </Button>
            </View>
          ) : report ? (
            <>
              {tab === "money" ? (
                <MoneyTabContent
                  report={report}
                  fleetTodayTotalUsd={fleetTodayTotalUsd}
                  weekChangePercent={weekChangePercent}
                  overallMoney={overallMoney}
                  moneyBySpace={moneyBySpace}
                  syncing={syncing}
                  serverId={serverId}
                  formatAmounts={formatAmounts}
                  formatNet={formatNet}
                  formatCalendarDay={formatCalendarDay}
                  onSync={(spaceId) => void syncSources(spaceId)}
                  onAddMoney={openAddMoney}
                  onRemoveMoney={confirmRemoveMoney}
                />
              ) : null}

              {tab === "goals" ? (
                <GoalsTabContent
                  report={report}
                  days={days}
                  goalsBySpace={goalsBySpace}
                  progressEdit={progressEdit}
                  progressSaving={progressSaving}
                  formatCalendarDay={formatCalendarDay}
                  onAddGoal={openNewGoal}
                  onEditGoal={openEditGoal}
                  onRemoveGoal={confirmRemoveGoal}
                  onStartProgress={(goal) => {
                    void haptics.selection();
                    setProgressEdit({ id: goal.id, valueText: String(goal.current) });
                  }}
                  onChangeProgress={(valueText) =>
                    setProgressEdit((current) => (current ? { ...current, valueText } : current))
                  }
                  onCancelProgress={() => setProgressEdit(null)}
                  onSaveProgress={() => void saveGoalProgress()}
                />
              ) : null}

              {tab === "briefing" ? (
                <BriefingAlertsTabContent
                  report={report}
                  draft={briefingDraft}
                  spaceList={spaceList}
                  agentsById={agentsById}
                  dark={isDarkTheme(theme)}
                  saving={briefingSaving}
                  sending={briefingSending}
                  notice={briefingNotice}
                  warningColor={warning}
                  mutedColor={muted}
                  successTextColor={successTextColor}
                  spaceName={spaceName}
                  onDismissAlert={(alertId) => void dismissAlert(alertId)}
                  onUpdateDraft={updateBriefingDraft}
                  onSave={() => void saveBriefing()}
                  onSendNow={() => void sendBriefingNow()}
                  onOpenChannel={openBriefingChannel}
                />
              ) : null}
            </>
          ) : null}
        </StyledKeyboardAwareScrollView>
      )}

      {/* Add Manual Money Entry Modal */}
      <Modal
        visible={moneyModalOpen && moneyDraft !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!moneySaving) {
            setMoneyModalOpen(false);
            setMoneyDraft(null);
          }
        }}
      >
        {moneyDraft ? (
          <KeyboardAvoidingView
            behavior={isIOS ? "padding" : "height"}
            className="flex-1 bg-sheet"
            style={{ paddingTop: isIOS ? 0 : insets.top }}
          >
            <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
              <Button
                variant="ghost"
                size="sm"
                isDisabled={moneySaving}
                onPress={() => {
                  setMoneyModalOpen(false);
                  setMoneyDraft(null);
                }}
              >
                <Button.Label>{t("common.cancel")}</Button.Label>
              </Button>
              <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
                {t("insight.money.add")}
              </Typography.Paragraph>
              <Button variant="primary" size="sm" isDisabled={moneySaving} onPress={() => void saveMoneyEntry()}>
                <Button.Label>{moneySaving ? t("common.saving") : t("insight.save")}</Button.Label>
              </Button>
            </View>
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.caption}>
                {t("insight.money.addDescription")}
              </Typography.Paragraph>

              {spaceList.length > 1 ? (
                <SettingsSection>
                  <SettingsRow
                    disclosure={false}
                    trailing={
                      <SettingsPicker
                        value={moneyDraft.spaceId}
                        options={spaceList.map((space) => ({ value: space.id, label: space.name }))}
                        enabled={!moneySaving}
                        dark={isDarkTheme(theme)}
                        label={t("insight.space")}
                        onChange={(spaceId) =>
                          setMoneyDraft((current) => (current ? { ...current, spaceId } : current))
                        }
                      />
                    }
                  >
                    <Typography.Paragraph>{t("insight.space")}</Typography.Paragraph>
                  </SettingsRow>
                </SettingsSection>
              ) : null}

              <UsageSegments
                options={[
                  { value: "spend" as const, label: t("insight.money.kind.spend") },
                  { value: "revenue" as const, label: t("insight.money.kind.revenue") },
                ]}
                value={moneyDraft.kind}
                onChange={(kind) => setMoneyDraft((current) => (current ? { ...current, kind } : current))}
              />

              <View className="flex-row gap-3">
                <View className="flex-1">
                  <SheetFormField
                    label={t("insight.money.amount")}
                    isRequired
                    value={moneyDraft.amountText}
                    editable={!moneySaving}
                    keyboardType="decimal-pad"
                    onChangeText={(amountText) =>
                      setMoneyDraft((current) => (current ? { ...current, amountText } : current))
                    }
                  />
                </View>
                <View className="w-28">
                  <SheetFormField
                    label={t("insight.money.currency")}
                    value={moneyDraft.currency}
                    editable={!moneySaving}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={8}
                    onChangeText={(value) =>
                      setMoneyDraft((current) =>
                        current ? { ...current, currency: value.toUpperCase().replace(/[^A-Z]/gu, "") } : current,
                      )
                    }
                  />
                </View>
              </View>

              <SheetFormField
                label={t("insight.money.date")}
                value={moneyDraft.date}
                editable={!moneySaving}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                onChangeText={(date) => setMoneyDraft((current) => (current ? { ...current, date } : current))}
              />

              {moneyDraft.kind === "revenue" ? (
                <SheetFormField
                  label={t("insight.money.sales")}
                  value={moneyDraft.salesText}
                  editable={!moneySaving}
                  keyboardType="number-pad"
                  onChangeText={(salesText) =>
                    setMoneyDraft((current) => (current ? { ...current, salesText } : current))
                  }
                />
              ) : null}

              <SheetFormField
                label={t("insight.money.note")}
                value={moneyDraft.note}
                editable={!moneySaving}
                onChangeText={(note) => setMoneyDraft((current) => (current ? { ...current, note } : current))}
              />

              {moneyFormError ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-2 text-danger-text"
                  style={typeScale.small}
                >
                  {moneyFormError}
                </Typography.Paragraph>
              ) : null}
            </ScrollView>
          </KeyboardAvoidingView>
        ) : null}
      </Modal>

      {/* Create / Edit Goal Modal */}
      <Modal
        visible={goalDraft !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!goalSaving) setGoalDraft(null);
        }}
      >
        {goalDraft ? (
          <KeyboardAvoidingView
            behavior={isIOS ? "padding" : "height"}
            className="flex-1 bg-sheet"
            style={{ paddingTop: isIOS ? 0 : insets.top }}
          >
            <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
              <Button variant="ghost" size="sm" isDisabled={goalSaving} onPress={() => setGoalDraft(null)}>
                <Button.Label>{t("common.cancel")}</Button.Label>
              </Button>
              <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
                {goalDraft.id ? t("insight.goal.edit") : t("insight.goal.add")}
              </Typography.Paragraph>
              <Button variant="primary" size="sm" isDisabled={goalSaving} onPress={() => void saveGoal()}>
                <Button.Label>{goalSaving ? t("common.saving") : t("insight.save")}</Button.Label>
              </Button>
            </View>
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.caption}>
                {t("insight.goal.description")}
              </Typography.Paragraph>

              {spaceList.length > 1 ? (
                <SettingsSection>
                  <SettingsRow
                    disclosure={false}
                    trailing={
                      <SettingsPicker
                        value={goalDraft.spaceId}
                        options={spaceList.map((space) => ({ value: space.id, label: space.name }))}
                        enabled={!goalSaving}
                        dark={isDarkTheme(theme)}
                        label={t("insight.space")}
                        onChange={(spaceId) => setGoalDraft((current) => (current ? { ...current, spaceId } : current))}
                      />
                    }
                  >
                    <Typography.Paragraph>{t("insight.space")}</Typography.Paragraph>
                  </SettingsRow>
                </SettingsSection>
              ) : null}

              <SheetFormField
                label={t("insight.goal.title")}
                isRequired
                value={goalDraft.title}
                editable={!goalSaving}
                onChangeText={(title) => setGoalDraft((current) => (current ? { ...current, title } : current))}
              />

              <View className="flex-row gap-3">
                <View className="flex-1">
                  <SheetFormField
                    label={t("insight.goal.target")}
                    isRequired
                    value={goalDraft.targetText}
                    editable={!goalSaving}
                    keyboardType="decimal-pad"
                    onChangeText={(targetText) =>
                      setGoalDraft((current) => (current ? { ...current, targetText } : current))
                    }
                  />
                </View>
                <View className="flex-1">
                  <SheetFormField
                    label={t("insight.goal.metric")}
                    isRequired
                    value={goalDraft.metric}
                    placeholder={t("insight.goal.metricHint")}
                    editable={!goalSaving}
                    onChangeText={(metric) => setGoalDraft((current) => (current ? { ...current, metric } : current))}
                  />
                </View>
              </View>

              <SettingsSection>
                <SettingsRow
                  disclosure={false}
                  trailing={
                    <SettingsPicker
                      value={goalDraft.source}
                      options={INSIGHT_GOAL_SOURCES.map((source) => ({ value: source, label: t(SOURCE_KEY[source]) }))}
                      enabled={!goalSaving}
                      dark={isDarkTheme(theme)}
                      label={t("insight.goal.source")}
                      onChange={(source) => setGoalDraft((current) => (current ? { ...current, source } : current))}
                    />
                  }
                >
                  <Typography.Paragraph>{t("insight.goal.source")}</Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>

              {goalDraft.source === "manual" ? (
                <SheetFormField
                  label={t("insight.goal.current")}
                  value={goalDraft.currentText}
                  editable={!goalSaving}
                  keyboardType="decimal-pad"
                  onChangeText={(currentText) =>
                    setGoalDraft((current) => (current ? { ...current, currentText } : current))
                  }
                />
              ) : null}

              <SheetFormField
                label={t("insight.goal.deadline")}
                value={goalDraft.deadline}
                editable={!goalSaving}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                onChangeText={(deadline) => setGoalDraft((current) => (current ? { ...current, deadline } : current))}
              />

              <SheetFormField
                label={t("insight.goal.product")}
                value={goalDraft.product}
                editable={!goalSaving}
                onChangeText={(product) => setGoalDraft((current) => (current ? { ...current, product } : current))}
              />

              {goalFormError ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-2 text-danger-text"
                  style={typeScale.small}
                >
                  {goalFormError}
                </Typography.Paragraph>
              ) : null}
            </ScrollView>
          </KeyboardAvoidingView>
        ) : null}
      </Modal>
    </View>
  );
}

function MoneyTabContent({
  report,
  fleetTodayTotalUsd,
  weekChangePercent,
  overallMoney,
  moneyBySpace,
  syncing,
  serverId,
  formatAmounts,
  formatNet,
  formatCalendarDay,
  onSync,
  onAddMoney,
  onRemoveMoney,
}: {
  report: WorkspaceInsight;
  fleetTodayTotalUsd: number;
  weekChangePercent: number | null;
  overallMoney: MoneyTotals;
  moneyBySpace: readonly {
    space: { id: string; name: string };
    entries: readonly InsightMoneyEntry[];
    manualEntries: readonly InsightMoneyEntry[];
    sources: readonly InsightDataSource[];
    money: MoneyTotals;
    byDay: readonly { date: string; money: MoneyTotals }[];
  }[];
  syncing: boolean;
  serverId: string;
  formatAmounts: (values: ReadonlyMap<string, number>, fallbackCurrency?: string) => string;
  formatNet: (money: MoneyTotals) => string | null;
  formatCalendarDay: (day: string) => string;
  onSync: (spaceId?: string) => void;
  onAddMoney: () => void;
  onRemoveMoney: (entry: InsightMoneyEntry) => void;
}) {
  const { t, format } = useText();
  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const overallNet = formatNet(overallMoney);
  const siblingCurrency = (other: ReadonlyMap<string, number>): string | undefined =>
    other.size === 1 ? other.keys().next().value : undefined;

  return (
    <View className="gap-5">
      {/* Top summary figures */}
      <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
        <View className="flex-row gap-3">
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.today.spendToday")}
            </Typography.Paragraph>
            <Typography.Heading type="h4">
              {format.currencyUsd(fleetTodayTotalUsd, {
                maximumFractionDigits: fleetTodayTotalUsd > 0 && fleetTodayTotalUsd < 0.01 ? 3 : 2,
              })}
            </Typography.Heading>
          </View>
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.today.spendWeek")}
            </Typography.Paragraph>
            <Typography.Heading type="h4">{format.currencyUsd(report.costs.weekUsd)}</Typography.Heading>
            {weekChangePercent !== null ? (
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("workspace.today.vsLastWeek", {
                  change: format.percent(weekChangePercent, {
                    signDisplay: "exceptZero",
                    maximumFractionDigits: 0,
                  }),
                })}
              </Typography.Paragraph>
            ) : null}
          </View>
        </View>

        <View className="h-px bg-grouped-border" />

        <View className="flex-row gap-3">
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.money.spend")}
            </Typography.Paragraph>
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {formatAmounts(overallMoney.spend, siblingCurrency(overallMoney.revenue))}
            </Typography.Paragraph>
          </View>
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.money.revenue")}
            </Typography.Paragraph>
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {formatAmounts(overallMoney.revenue, siblingCurrency(overallMoney.spend))}
            </Typography.Paragraph>
          </View>
        </View>

        <View className="flex-row gap-3">
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.money.net")}
            </Typography.Paragraph>
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {overallNet ?? "—"}
            </Typography.Paragraph>
          </View>
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.money.sales")}
            </Typography.Paragraph>
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {format.number(overallMoney.sales)}
            </Typography.Paragraph>
          </View>
        </View>
      </View>

      {/* Primary actions: Sync Meta & Hotmart, Add manual entry */}
      <View className="flex-row gap-2.5">
        <Button className="flex-1" variant="secondary" size="sm" isDisabled={syncing} onPress={() => onSync()}>
          <RefreshCw size={15} color={fgColor} strokeWidth={2} />
          <Button.Label>{t("insight.money.sync")}</Button.Label>
        </Button>
        <Button className="flex-1" variant="primary" size="sm" onPress={onAddMoney}>
          <Plus size={15} color={accentFgColor} strokeWidth={2} />
          <Button.Label>{t("insight.money.add")}</Button.Label>
        </Button>
      </View>

      {moneyBySpace.length === 0 ? (
        <View className="items-center gap-2 rounded-grouped bg-grouped px-5 py-7">
          <Coins size={26} color={mutedColor} strokeWidth={1.8} />
          <Typography.Paragraph weight="semibold" style={typeScale.body}>
            {t("insight.money.emptyTitle")}
          </Typography.Paragraph>
          <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
            {t("insight.money.empty")}
          </Typography.Paragraph>
        </View>
      ) : (
        moneyBySpace.map((item) => (
          <View key={item.space.id} className="gap-3">
            <View className="flex-row items-center justify-between px-1">
              <Typography.Heading type="h4">{item.space.name}</Typography.Heading>
              {item.sources.some((source) => source.kind === "meta" || source.kind === "hotmart") ? (
                <Button size="sm" variant="ghost" isDisabled={syncing} onPress={() => onSync(item.space.id)}>
                  <RefreshCw size={13} color={fgColor} strokeWidth={2} />
                  <Button.Label>{t("insight.money.sync")}</Button.Label>
                </Button>
              ) : null}
            </View>

            {/* Plain-word Meta & Hotmart / Motion data source statuses */}
            {item.sources.length > 0 ? (
              <SettingsSection>
                {item.sources.map((source) => {
                  const syncedMs = source.syncedAt ? Date.parse(source.syncedAt) : Number.NaN;
                  const stateColorClass =
                    source.state === "ready"
                      ? "text-success-text"
                      : source.state === "error"
                        ? "text-danger-text"
                        : "text-muted";
                  const subtitle = Number.isFinite(syncedMs)
                    ? t("insight.money.synced", {
                        time: format.date(syncedMs, { dateStyle: "medium", timeStyle: "short" }),
                      })
                    : undefined;
                  return (
                    <SettingsRow
                      key={`${source.spaceId}:${source.kind}`}
                      disclosure={false}
                      supportingText={subtitle}
                      trailing={
                        <Typography.Paragraph weight="medium" className={stateColorClass} style={typeScale.caption}>
                          {t(SOURCE_STATE_KEY[source.state])}
                        </Typography.Paragraph>
                      }
                    >
                      <Typography.Paragraph weight="medium">{t(SOURCE_KEY[source.kind])}</Typography.Paragraph>
                    </SettingsRow>
                  );
                })}
              </SettingsSection>
            ) : null}

            {/* Daily breakdown */}
            {item.byDay.length > 0 ? (
              <SettingsSection title={t("insight.money.days")}>
                {item.byDay.slice(0, 14).map((day) => {
                  const dayAt = Date.parse(`${day.date}T12:00:00Z`);
                  const dayLabel = Number.isFinite(dayAt)
                    ? format.date(dayAt, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
                    : day.date;
                  const dayNet = formatNet(day.money);
                  return (
                    <SettingsRow
                      key={day.date}
                      disclosure={false}
                      supportingText={t("insight.money.dayLine", {
                        spend: formatAmounts(day.money.spend, siblingCurrency(day.money.revenue)),
                        revenue: formatAmounts(day.money.revenue, siblingCurrency(day.money.spend)),
                        sales: day.money.sales,
                      })}
                      trailing={
                        dayNet ? (
                          <Typography.Paragraph weight="semibold" style={typeScale.caption}>
                            {dayNet}
                          </Typography.Paragraph>
                        ) : null
                      }
                    >
                      <Typography.Paragraph weight="medium">{dayLabel}</Typography.Paragraph>
                    </SettingsRow>
                  );
                })}
              </SettingsSection>
            ) : null}

            {/* Manual entries */}
            {item.manualEntries.length > 0 ? (
              <SettingsSection title={t("insight.money.manual")}>
                {item.manualEntries.map((entry) => (
                  <SettingsRow
                    key={entry.id}
                    disclosure={false}
                    supportingText={entry.note ?? undefined}
                    trailing={
                      <View className="flex-row items-center gap-2">
                        <Typography.Paragraph weight="semibold" style={typeScale.caption}>
                          {format.currency(entry.amount, entry.currency, { maximumFractionDigits: 2 })}
                        </Typography.Paragraph>
                        <Button
                          variant="ghost"
                          size="sm"
                          isIconOnly
                          accessibilityLabel={t("insight.money.remove")}
                          onPress={() => onRemoveMoney(entry)}
                        >
                          <Trash2 size={15} color={mutedColor} strokeWidth={1.8} />
                        </Button>
                      </View>
                    }
                  >
                    <Typography.Paragraph>
                      {`${formatCalendarDay(entry.date)} · ${t(MONEY_KIND_KEY[entry.kind])}`}
                    </Typography.Paragraph>
                  </SettingsRow>
                ))}
              </SettingsSection>
            ) : null}
          </View>
        ))
      )}

      {/* Link to plan limits / server usage */}
      <SettingsSection title={t("workspace.money.plan")} footer={t("workspace.money.planHint")}>
        <SettingsRow onPress={() => pushGuarded({ pathname: "/server-usage", params: { serverId } })}>
          <Typography.Paragraph>{t("workspace.money.openPlan")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    </View>
  );
}

function GoalsTabContent({
  report,
  days,
  goalsBySpace,
  progressEdit,
  progressSaving,
  formatCalendarDay,
  onAddGoal,
  onEditGoal,
  onRemoveGoal,
  onStartProgress,
  onChangeProgress,
  onCancelProgress,
  onSaveProgress,
}: {
  report: WorkspaceInsight;
  days: number;
  goalsBySpace: readonly { space: { id: string; name: string }; goals: readonly InsightGoal[] }[];
  progressEdit: { id: string; valueText: string } | null;
  progressSaving: boolean;
  formatCalendarDay: (day: string) => string;
  onAddGoal: () => void;
  onEditGoal: (goal: InsightGoal) => void;
  onRemoveGoal: (goal: InsightGoal) => void;
  onStartProgress: (goal: InsightGoal) => void;
  onChangeProgress: (valueText: string) => void;
  onCancelProgress: () => void;
  onSaveProgress: () => void;
}) {
  const { t, format } = useText();
  const [mutedColor, accentForeground] = useThemeColor(["muted", "accent-foreground"]);
  const muted = String(mutedColor);
  const accentFgColor = String(accentForeground);

  return (
    <View className="gap-4">
      <Button variant="primary" size="sm" onPress={onAddGoal}>
        <Plus size={15} color={accentFgColor} strokeWidth={2} />
        <Button.Label>{t("insight.goal.add")}</Button.Label>
      </Button>

      {goalsBySpace.length === 0 ? (
        <View className="items-center gap-2 rounded-grouped bg-grouped px-5 py-7">
          <Target size={26} color={muted} strokeWidth={1.8} />
          <Typography.Paragraph weight="semibold" style={typeScale.body}>
            {t("insight.goal.emptyTitle")}
          </Typography.Paragraph>
          <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
            {t("insight.goal.empty")}
          </Typography.Paragraph>
        </View>
      ) : (
        goalsBySpace.map((group) => (
          <View key={group.space.id} className="gap-2.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {group.space.name}
            </Typography.Paragraph>
            {group.goals.map((goal) => {
              const pace = insightGoalPace(goal, report.at);
              const pct =
                goal.target === 0 ? 0 : Math.max(0, Math.min(100, Math.round((goal.current / goal.target) * 100)));
              const gap = pace === "behind" ? goalGap(goal, report.at, report.timeZone) : null;
              const paceClass =
                pace === "behind"
                  ? "text-warning-text"
                  : pace === "done" || pace === "ahead"
                    ? "text-success-text"
                    : "text-muted";
              const barClass =
                pace === "behind"
                  ? "h-full rounded-full bg-warning"
                  : pace === "done" || pace === "ahead"
                    ? "h-full rounded-full bg-success"
                    : "h-full rounded-full bg-accent";
              const editingProgress = progressEdit?.id === goal.id;

              return (
                <View
                  key={goal.id}
                  className="gap-2.5 rounded-grouped bg-grouped p-4"
                  style={{ borderCurve: "continuous" }}
                >
                  <View className="flex-row items-start justify-between gap-2">
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Typography.Paragraph weight="semibold" style={typeScale.body}>
                        {goal.title}
                      </Typography.Paragraph>
                      <Typography.Paragraph className={paceClass} style={typeScale.caption}>
                        {gap
                          ? `${t(PACE_KEY[pace])} · ${
                              gap.days === null
                                ? t("workspace.today.goalNeeds", { count: gap.needed })
                                : t("workspace.today.goalNeedsBy", { count: gap.needed, days: gap.days })
                            }`
                          : t(PACE_KEY[pace])}
                      </Typography.Paragraph>
                    </View>
                    <Typography.Paragraph weight="semibold" className="text-muted" style={typeScale.caption}>
                      {format.percent(pct / 100, { maximumFractionDigits: 0 })}
                    </Typography.Paragraph>
                  </View>

                  <View className="h-2 overflow-hidden rounded-full bg-control">
                    <View className={barClass} style={{ width: `${pct}%` }} />
                  </View>

                  <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                    {[
                      t("insight.goal.line", {
                        current: format.number(goal.current),
                        target: format.number(goal.target),
                        metric: goal.metric,
                      }),
                      goal.deadline ? t("insight.goal.by", { date: formatCalendarDay(goal.deadline) }) : null,
                      t(SOURCE_KEY[goal.source]),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Typography.Paragraph>

                  {(goal.costUsd ?? 0) > 0 ? (
                    <Typography.Paragraph className="text-muted" style={typeScale.small}>
                      {t("insight.goal.cost", { cost: format.currencyUsd(goal.costUsd ?? 0), days })}
                    </Typography.Paragraph>
                  ) : null}

                  {goal.note ? (
                    <Typography.Paragraph className="text-muted" style={typeScale.small}>
                      {goal.note}
                    </Typography.Paragraph>
                  ) : null}

                  {editingProgress ? (
                    <View className="gap-2 pt-1">
                      <SheetFormField
                        label={t("insight.goal.current")}
                        value={progressEdit.valueText}
                        editable={!progressSaving}
                        keyboardType="decimal-pad"
                        onChangeText={onChangeProgress}
                      />
                      <View className="flex-row gap-2">
                        <Button
                          size="sm"
                          variant="primary"
                          className="flex-1"
                          isDisabled={progressSaving}
                          onPress={onSaveProgress}
                        >
                          <Button.Label>{t("insight.save")}</Button.Label>
                        </Button>
                        <Button size="sm" variant="ghost" isDisabled={progressSaving} onPress={onCancelProgress}>
                          <Button.Label>{t("common.cancel")}</Button.Label>
                        </Button>
                      </View>
                    </View>
                  ) : (
                    <View className="flex-row items-center gap-2 pt-1">
                      {goal.source === "manual" ? (
                        <Button size="sm" variant="secondary" onPress={() => onStartProgress(goal)}>
                          <Plus size={14} color={muted} strokeWidth={2} />
                          <Button.Label>{t("insight.goal.progress")}</Button.Label>
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        accessibilityLabel={t("insight.goal.edit")}
                        onPress={() => onEditGoal(goal)}
                      >
                        <Pencil size={14} color={muted} strokeWidth={1.8} />
                        <Button.Label>{t("common.edit")}</Button.Label>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        isIconOnly
                        accessibilityLabel={t("insight.goal.remove")}
                        onPress={() => onRemoveGoal(goal)}
                      >
                        <Trash2 size={15} color={muted} strokeWidth={1.8} />
                      </Button>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        ))
      )}
    </View>
  );
}

function CostRowSeparator() {
  return <View className="h-2" />;
}

const CostAgentRow = memo(function CostAgentRow({
  row,
  agent,
  todayUsd,
  onOpenAgent,
}: {
  row: InsightAgentCost;
  agent: MobileAgent | undefined;
  todayUsd: number | undefined;
  onOpenAgent: (agentId: string) => void;
}) {
  const { t, format } = useText();
  const name = agent?.name ?? t("mobile.workspace.needsYou.unknownAgent");
  const idleShare = row.costUsd > 0 ? row.idleCostUsd / row.costUsd : 0;
  const formatUsd = (amount: number) =>
    format.currencyUsd(amount, { maximumFractionDigits: amount > 0 && amount < 0.01 ? 3 : 2 });
  const summaryLine = t("insight.costs.line", {
    turns: format.number(row.turns),
    tokens: format.compact(row.tokens),
    side: formatUsd(row.sideCostUsd),
  });

  return (
    <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
      <SettingsRow
        leading={
          agent ? (
            <BloubAvatarThumbnail
              agentId={agent.id}
              serverId={agent.serverId}
              hue={agent.avatarHue}
              seed={agent.avatarSeed}
              size={36}
            />
          ) : null
        }
        trailing={
          <View className="items-end">
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {formatUsd(row.costUsd)}
            </Typography.Paragraph>
            {todayUsd !== undefined && todayUsd > 0 ? (
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("workspace.today.costToday", { cost: formatUsd(todayUsd) })}
              </Typography.Paragraph>
            ) : null}
          </View>
        }
        onPress={() => onOpenAgent(row.agentId)}
      >
        <Typography.Paragraph weight="medium" numberOfLines={1}>
          {name}
        </Typography.Paragraph>
        <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
          {summaryLine}
        </Typography.Paragraph>
        {row.idleTurns > 0 ? (
          <Typography.Paragraph
            className={idleShare >= 0.3 ? "text-warning-text" : "text-muted"}
            style={typeScale.small}
          >
            {t("insight.costs.idleLine", {
              count: row.idleTurns,
              cost: formatUsd(row.idleCostUsd),
            })}
          </Typography.Paragraph>
        ) : null}
      </SettingsRow>
    </View>
  );
});

function CostsHeaderContent({
  report,
  days,
  weekChangePercent,
  spaceList,
  spaceCostTotals,
  costSort,
  costSpace,
  onChangeSort,
  onChangeSpace,
}: {
  report: WorkspaceInsight;
  days: number;
  weekChangePercent: number | null;
  spaceList: readonly { id: string; name: string }[];
  spaceCostTotals: readonly { id: string; name: string; cost: number }[];
  costSort: InsightCostSort;
  costSpace: string;
  onChangeSort: (sort: InsightCostSort) => void;
  onChangeSpace: (spaceId: string) => void;
}) {
  const { t, format } = useText();

  return (
    <View className="gap-4">
      <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
        <View className="flex-row gap-3">
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.costs.total", { days })}
            </Typography.Paragraph>
            <Typography.Heading type="h4">{format.currencyUsd(report.costs.totalUsd)}</Typography.Heading>
          </View>
          {days !== 7 ? (
            <View className="flex-1 gap-0.5">
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("insight.costs.week")}
              </Typography.Paragraph>
              <Typography.Heading type="h4">{format.currencyUsd(report.costs.weekUsd)}</Typography.Heading>
              {weekChangePercent !== null ? (
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {format.percent(weekChangePercent, { signDisplay: "exceptZero", maximumFractionDigits: 0 })}
                </Typography.Paragraph>
              ) : null}
            </View>
          ) : null}
        </View>
        <View className="h-px bg-grouped-border" />
        <View className="flex-row gap-3">
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.costs.side")}
            </Typography.Paragraph>
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {format.currencyUsd(report.costs.sideUsd)}
            </Typography.Paragraph>
          </View>
          <View className="flex-1 gap-0.5">
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("insight.costs.idle")}
            </Typography.Paragraph>
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {format.currencyUsd(report.costs.idleUsd)}
            </Typography.Paragraph>
          </View>
        </View>
      </View>

      <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.small}>
        {t("insight.costs.note")}
      </Typography.Paragraph>

      {spaceCostTotals.length > 1 ? (
        <SettingsSection title={t("insight.costs.bySpace")}>
          {spaceCostTotals.map((item) => (
            <SettingsRow
              key={item.id}
              disclosure={false}
              trailing={
                <Typography.Paragraph weight="semibold" style={typeScale.caption}>
                  {format.currencyUsd(item.cost)}
                </Typography.Paragraph>
              }
            >
              <Typography.Paragraph>{item.name}</Typography.Paragraph>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}

      {/* Sort pills */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
        {COST_SORTS.map((option) => {
          const active = costSort === option;
          return (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
              onPress={() => onChangeSort(option)}
              className={active ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-grouped px-3 py-1.5"}
            >
              <Typography.Paragraph
                weight={active ? "semibold" : "medium"}
                className={active ? "text-accent-foreground" : "text-foreground"}
                style={typeScale.caption}
              >
                {t(SORT_KEY[option])}
              </Typography.Paragraph>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Space filter pills */}
      {spaceList.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
          {[{ id: "all", name: t("insight.allSpaces") }, ...spaceList].map((option) => {
            const active = costSpace === option.id;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                onPress={() => onChangeSpace(option.id)}
                className={active ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-grouped px-3 py-1.5"}
              >
                <Typography.Paragraph
                  weight={active ? "semibold" : "medium"}
                  className={active ? "text-accent-foreground" : "text-foreground"}
                  style={typeScale.caption}
                >
                  {option.name}
                </Typography.Paragraph>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}

function BriefingAlertsTabContent({
  report,
  draft,
  spaceList,
  agentsById,
  dark,
  saving,
  sending,
  notice,
  warningColor,
  mutedColor,
  successTextColor,
  spaceName,
  onDismissAlert,
  onUpdateDraft,
  onSave,
  onSendNow,
  onOpenChannel,
}: {
  report: WorkspaceInsight;
  draft: BriefingFormDraft | null;
  spaceList: readonly { id: string; name: string }[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  dark: boolean;
  saving: boolean;
  sending: boolean;
  notice: string | null;
  warningColor: string;
  mutedColor: string;
  successTextColor: string;
  spaceName: (spaceId: string) => string;
  onDismissAlert: (alertId: string) => void;
  onUpdateDraft: (patch: Partial<BriefingFormDraft>) => void;
  onSave: () => void;
  onSendNow: () => void;
  onOpenChannel: (channelId: string) => void;
}) {
  const { t, format } = useText();
  const fgColor = String(useThemeColor("foreground"));
  const briefing = report.briefing;
  const lastSentMs = briefing.lastSentAt ? Date.parse(briefing.lastSentAt) : Number.NaN;

  const toggleId = (list: readonly string[], id: string, on: boolean) =>
    on ? [...new Set([...list, id])] : list.filter((entry) => entry !== id);

  return (
    <View className="gap-5">
      {/* Active Insight Alerts */}
      <View className="gap-2.5">
        <View className="flex-row items-center gap-2 px-1">
          <Bell size={16} color={report.alerts.length > 0 ? warningColor : mutedColor} strokeWidth={2} />
          <Typography.Heading type="h4">{t("insight.alerts")}</Typography.Heading>
        </View>
        {report.alerts.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-4">
            <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
              {t("workspace.today.nothingWaits")}
            </Typography.Paragraph>
          </View>
        ) : (
          <SettingsSection>
            {report.alerts.map((alert: InsightAlert) => (
              <SettingsRow
                key={alert.id}
                disclosure={false}
                leading={<TriangleAlert size={18} color={warningColor} strokeWidth={2} />}
                supportingText={`${spaceName(alert.spaceId)} · ${alert.text}`}
                trailing={
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    accessibilityLabel={t("insight.dismiss")}
                    onPress={() => onDismissAlert(alert.id)}
                  >
                    <X size={16} color={mutedColor} strokeWidth={2} />
                  </Button>
                }
              >
                <Typography.Paragraph weight="semibold">{t(ALERT_KEY[alert.kind])}</Typography.Paragraph>
              </SettingsRow>
            ))}
          </SettingsSection>
        )}
      </View>

      {/* Morning Briefing Settings */}
      {draft ? (
        <View className="gap-4">
          <SettingsSection footer={t("insight.briefing.enabledHint")}>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={draft.enabled}
                disabled={saving}
                label={t("insight.briefing.enabled")}
                dark={dark}
                onValueChange={(enabled) => {
                  void haptics.selection();
                  onUpdateDraft({ enabled });
                }}
              />
            </SettingsRow>
          </SettingsSection>

          <View className="flex-row gap-3">
            <View className="flex-1">
              <SheetFormField
                label={t("insight.briefing.time")}
                value={draft.time}
                editable={!saving}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="numbers-and-punctuation"
                maxLength={5}
                onChangeText={(time) => onUpdateDraft({ time })}
              />
            </View>
            <View className="flex-1">
              <SheetFormField
                label={t("insight.briefing.timeZone")}
                value={draft.timeZone}
                placeholder={report.timeZone}
                editable={!saving}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(timeZone) => onUpdateDraft({ timeZone })}
              />
            </View>
          </View>

          <SettingsSection>
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draft.language}
                  options={[
                    { value: "es" as const, label: "Español" },
                    { value: "en" as const, label: "English" },
                  ]}
                  enabled={!saving}
                  dark={dark}
                  label={t("insight.briefing.language")}
                  onChange={(language) => {
                    void haptics.selection();
                    onUpdateDraft({ language });
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("insight.briefing.language")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={draft.allSpaces}
                disabled={saving}
                label={t("insight.briefing.allSpaces")}
                dark={dark}
                onValueChange={(allSpaces) => {
                  void haptics.selection();
                  onUpdateDraft({ allSpaces });
                }}
              />
            </SettingsRow>
          </SettingsSection>

          {spaceList.length > 1 ? (
            <SettingsSection title={t("insight.briefing.perSpace")}>
              {spaceList.map((space) => (
                <SettingsRow key={space.id} disclosure={false}>
                  <SettingsSwitch
                    value={draft.spaceIds.includes(space.id)}
                    disabled={saving}
                    label={space.name}
                    dark={dark}
                    onValueChange={(on) => {
                      void haptics.selection();
                      onUpdateDraft({ spaceIds: toggleId(draft.spaceIds, space.id, on) });
                    }}
                  />
                </SettingsRow>
              ))}
            </SettingsSection>
          ) : null}

          <View className="gap-2">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("insight.briefing.alertRule")}
            </Typography.Paragraph>
            <View className="flex-row gap-3">
              <View className="flex-1">
                <SheetFormField
                  label={t("insight.briefing.alertMinSpend")}
                  value={draft.alertMinSpendText}
                  editable={!saving}
                  keyboardType="decimal-pad"
                  onChangeText={(alertMinSpendText) => onUpdateDraft({ alertMinSpendText })}
                />
              </View>
              <View className="flex-1">
                <SheetFormField
                  label={t("insight.briefing.alertDays")}
                  value={draft.alertDaysText}
                  editable={!saving}
                  keyboardType="number-pad"
                  onChangeText={(alertDaysText) => onUpdateDraft({ alertDaysText })}
                />
              </View>
            </View>
          </View>

          {briefing.routines.length > 0 ? (
            <SettingsSection title={t("insight.briefing.replace")} footer={t("insight.briefing.replaceHint")}>
              {briefing.routines.map((routine) => {
                const ownerName = agentsById.get(routine.agentId)?.name ?? t("mobile.workspace.needsYou.unknownAgent");
                const statusWord = routine.active ? t("insight.briefing.routineOn") : t("insight.briefing.routineOff");
                return (
                  <SettingsRow
                    key={routine.routineId}
                    disclosure={false}
                    supportingText={`${ownerName} · ${statusWord}`}
                  >
                    <SettingsSwitch
                      value={draft.replaceRoutineIds.includes(routine.routineId)}
                      disabled={saving}
                      label={routine.name}
                      dark={dark}
                      onValueChange={(on) => {
                        void haptics.selection();
                        onUpdateDraft({
                          replaceRoutineIds: toggleId(draft.replaceRoutineIds, routine.routineId, on),
                        });
                      }}
                    />
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          ) : null}

          {notice ? (
            <Typography.Paragraph style={{ ...typeScale.small, color: successTextColor }} className="px-1">
              {notice}
            </Typography.Paragraph>
          ) : null}

          <View className="flex-row gap-2.5">
            <Button className="flex-1" variant="primary" size="sm" isDisabled={saving} onPress={onSave}>
              <Button.Label>{saving ? t("common.saving") : t("insight.save")}</Button.Label>
            </Button>
            <Button className="flex-1" variant="secondary" size="sm" isDisabled={sending} onPress={onSendNow}>
              <Send size={14} color={fgColor} strokeWidth={2} />
              <Button.Label>{sending ? t("common.sending") : t("insight.briefing.sendNow")}</Button.Label>
            </Button>
          </View>

          {briefing.channelId ? (
            <Button
              variant="ghost"
              size="sm"
              onPress={() => {
                if (briefing.channelId) onOpenChannel(briefing.channelId);
              }}
            >
              <Button.Label>{t("insight.briefing.open")}</Button.Label>
            </Button>
          ) : null}
        </View>
      ) : null}

      {/* Latest briefing preview */}
      {briefing.lastText ? (
        <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
          <View className="flex-row items-center gap-2">
            <Sunrise size={16} color={mutedColor} strokeWidth={2} />
            <Typography.Paragraph weight="semibold" style={typeScale.small}>
              {Number.isFinite(lastSentMs)
                ? t("insight.briefing.last", {
                    time: format.date(lastSentMs, { dateStyle: "medium", timeStyle: "short" }),
                  })
                : t("workspace.today.lastBriefing")}
            </Typography.Paragraph>
          </View>
          <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
            {briefing.lastText}
          </Typography.Paragraph>
        </View>
      ) : null}
    </View>
  );
}
