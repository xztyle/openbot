import { canAdministerServer } from "@openbot/contracts/ipc";
import type {
  AgentQuality,
  QualityPage,
  RealityPage,
  RealityReport,
  SpaceTemplateSummary,
  SuiteRun,
  TemplateImport,
  TemplateImportState,
  ValueReport,
} from "@openbot/contracts/portfolio";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostPortfolioCalls } from "@openbot/team-client/portfolio-port";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Briefcase from "lucide-react-native/icons/briefcase";
import CheckCircle2 from "lucide-react-native/icons/circle-check";
import Play from "lucide-react-native/icons/play";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Sparkles from "lucide-react-native/icons/sparkles";
import Square from "lucide-react-native/icons/square";
import Star from "lucide-react-native/icons/star";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind, withUniwind } from "uniwind";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);

const PERIOD_DAYS = [7, 30, 90] as const;

const WEEKDAYS = [
  "portfolio.reality.day.0",
  "portfolio.reality.day.1",
  "portfolio.reality.day.2",
  "portfolio.reality.day.3",
  "portfolio.reality.day.4",
  "portfolio.reality.day.5",
  "portfolio.reality.day.6",
] as const satisfies readonly MobileTextKey[];

const EVIDENCE_LABEL = {
  found: "portfolio.reality.found",
  missing: "portfolio.reality.missing",
  unknown: "portfolio.reality.unknown",
} as const satisfies Record<RealityReport["claims"][number]["evidence"], MobileTextKey>;

const IMPORT_STATE_LABEL = {
  validating: "portfolio.templates.state.validating",
  ready: "portfolio.templates.state.ready",
  building: "portfolio.templates.state.building",
  stopped: "portfolio.templates.state.stopped",
} as const satisfies Record<TemplateImportState, MobileTextKey>;

const VERDICT_LABEL = {
  go: "portfolio.templates.verdict.go",
  test: "portfolio.templates.verdict.test",
  stop: "portfolio.templates.verdict.stop",
} as const satisfies Record<NonNullable<TemplateImport["validation"]>["verdict"], MobileTextKey>;

/**
 * Simplified Portfolio screen for phone:
 * - Value & rate summary with quick outcome rating
 * - Reality Check card with Run button
 * - Quality Score card with live-score toggle and Run test suite button per agent (no suite editor)
 * - Templates list with starter creation and Build / Stop controls (no JSON file import/export)
 */
export function PortfolioScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((item) => item.id === serverId);
  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const canAccess = online && forkHost && isAdmin;

  const spaces = useServerSpaces(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const currentSpaceId = spaces.currentSpaceId;

  const calls = useMemo(() => hostPortfolioCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const dark = isDarkTheme(theme);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const spaceAgents = useMemo(
    () => serverAgents.filter((agent) => membership.agentInCurrent(agent.id)),
    [membership, serverAgents],
  );
  const agentName = useCallback(
    (id: string) => serverAgents.find((agent) => agent.id === id)?.name ?? id,
    [serverAgents],
  );
  const spaceName = useCallback(
    (id: string) => spaces.data.spaces.find((space) => space.id === id)?.name ?? id,
    [spaces.data.spaces],
  );

  const formatUsdNumber = useCallback(
    (value: number) => {
      const digits = Math.abs(value) >= 100 ? 0 : 2;
      return format.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    },
    [format],
  );
  const formatTenths = useCallback(
    (value: number) => format.number(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    [format],
  );

  // --- Value state ---
  const [days, setDays] = useState<number>(30);
  const [valueReport, setValueReport] = useState<ValueReport | null>(null);
  const [rateOpen, setRateOpen] = useState(false);
  const [outcomeTitle, setOutcomeTitle] = useState("");
  const [outcomeWorth, setOutcomeWorth] = useState("");
  const [outcomeRating, setOutcomeRating] = useState(4);
  const [outcomeAgentId, setOutcomeAgentId] = useState<string | null>(null);
  const [savingRating, setSavingRating] = useState(false);

  // --- Reality check state ---
  const [realityPage, setRealityPage] = useState<RealityPage | null>(null);
  const [runningReality, setRunningReality] = useState(false);

  // --- Quality state ---
  const [qualityPage, setQualityPage] = useState<QualityPage | null>(null);
  const [togglingQuality, setTogglingQuality] = useState(false);
  const [runningSuiteAgentId, setRunningSuiteAgentId] = useState<string | null>(null);
  const [latestSuiteRuns, setLatestSuiteRuns] = useState<Record<string, SuiteRun>>({});

  // --- Templates state ---
  const [starters, setStarters] = useState<SpaceTemplateSummary[]>([]);
  const [imports, setImports] = useState<TemplateImport[]>([]);
  const [templateBusyId, setTemplateBusyId] = useState<string | null>(null);

  // --- Page loading state ---
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const daysRef = useRef(days);
  daysRef.current = days;
  const loadSeqRef = useRef(0);
  const valueSeqRef = useRef(0);

  const loadAll = useCallback(
    async (targetDays?: number) => {
      if (!canAccess) {
        setLoading(false);
        return;
      }
      const seq = ++loadSeqRef.current;
      const valSeq = ++valueSeqRef.current;
      const resolvedDays = targetDays ?? daysRef.current;
      setLoadError(null);
      const [valueRes, realityRes, qualityRes, templatesRes] = await Promise.allSettled([
        calls.value(resolvedDays),
        calls.reality({ spaceId: currentSpaceId }),
        calls.quality(),
        calls.templates(),
      ]);
      if (seq !== loadSeqRef.current) return;

      let anySucceeded = false;
      if (valueRes.status === "fulfilled") {
        if (valSeq === valueSeqRef.current) setValueReport(valueRes.value);
        anySucceeded = true;
      }
      if (realityRes.status === "fulfilled") {
        setRealityPage(realityRes.value);
        anySucceeded = true;
      }
      if (qualityRes.status === "fulfilled") {
        setQualityPage(qualityRes.value);
        anySucceeded = true;
      }
      if (templatesRes.status === "fulfilled") {
        setStarters(templatesRes.value.starters);
        setImports(templatesRes.value.imports);
        anySucceeded = true;
      }
      if (!anySucceeded) {
        const firstFailure = [valueRes, realityRes, qualityRes, templatesRes].find(
          (entry) => entry.status === "rejected",
        );
        const reason = firstFailure && firstFailure.status === "rejected" ? firstFailure.reason : undefined;
        setLoadError(errorMessage(reason, t("portfolio.loadFailed")));
      }
      setLoading(false);
    },
    [calls, canAccess, currentSpaceId, errorMessage, t],
  );

  // Reset server-scoped state when switching servers.
  useEffect(() => {
    void serverId;
    loadSeqRef.current += 1;
    valueSeqRef.current += 1;
    setValueReport(null);
    setRealityPage(null);
    setQualityPage(null);
    setStarters([]);
    setImports([]);
    setLatestSuiteRuns({});
    setLoadError(null);
    setLoading(canAccess);
  }, [canAccess, serverId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const onRefresh = useCallback(async () => {
    if (!canAccess) return;
    setRefreshing(true);
    try {
      await loadAll(daysRef.current);
    } finally {
      setRefreshing(false);
    }
  }, [canAccess, loadAll]);

  const changeDays = useCallback(
    async (nextDays: number) => {
      if (nextDays === daysRef.current) return;
      void haptics.selection();
      setDays(nextDays);
      daysRef.current = nextDays;
      if (!canAccess) return;
      const valSeq = ++valueSeqRef.current;
      try {
        const next = await calls.value(nextDays);
        if (valSeq === valueSeqRef.current) setValueReport(next);
      } catch (failure) {
        if (valSeq === valueSeqRef.current) {
          Alert.alert(t("portfolio.title"), errorMessage(failure, t("portfolio.loadFailed")));
        }
      }
    },
    [calls, canAccess, errorMessage, t],
  );

  const submitRating = useCallback(async () => {
    const trimmed = outcomeTitle.trim();
    if (!trimmed || savingRating || !online) return;
    const parsedWorth = Number(outcomeWorth.replace(",", "."));
    setSavingRating(true);
    try {
      const next = await calls.rate({
        spaceId: currentSpaceId,
        ...(outcomeAgentId ? { agentId: outcomeAgentId } : {}),
        title: trimmed,
        rating: outcomeRating,
        ...(outcomeWorth.trim() && Number.isFinite(parsedWorth) && parsedWorth >= 0 ? { valueUsd: parsedWorth } : {}),
      });
      setValueReport(next);
      setOutcomeTitle("");
      setOutcomeWorth("");
      setOutcomeAgentId(null);
      setRateOpen(false);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      const text = currentText();
      Alert.alert(
        text.t("portfolio.value.rateTitle"),
        text.errorMessage(failure, text.t("portfolio.value.rateFailed")),
      );
    } finally {
      setSavingRating(false);
    }
  }, [calls, currentSpaceId, online, outcomeAgentId, outcomeRating, outcomeTitle, outcomeWorth, savingRating]);

  const runRealityNow = useCallback(async () => {
    if (runningReality || !online) return;
    void haptics.impact("medium");
    setRunningReality(true);
    try {
      const report = await calls.runReality(currentSpaceId);
      setRealityPage((current) =>
        current
          ? { ...current, reports: [report, ...current.reports] }
          : { settings: { enabled: true, weekday: 1, hour: 9 }, reports: [report] },
      );
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      const text = currentText();
      Alert.alert(text.t("portfolio.tab.reality"), text.errorMessage(failure, text.t("portfolio.reality.runFailed")));
    } finally {
      setRunningReality(false);
    }
  }, [calls, currentSpaceId, online, runningReality]);

  const toggleLiveQuality = useCallback(
    async (enabled: boolean) => {
      if (togglingQuality || !online) return;
      setTogglingQuality(true);
      try {
        setQualityPage(await calls.quality({ enabled }));
        void haptics.selection();
      } catch (failure) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("portfolio.tab.quality"), text.errorMessage(failure, text.t("portfolio.loadFailed")));
      } finally {
        setTogglingQuality(false);
      }
    },
    [calls, online, togglingQuality],
  );

  const runAgentSuite = useCallback(
    async (agentId: string) => {
      if (runningSuiteAgentId !== null || !online) return;
      void haptics.impact("medium");
      setRunningSuiteAgentId(agentId);
      try {
        const result = await calls.runSuite(agentId);
        setLatestSuiteRuns((prev) => ({ ...prev, [agentId]: result }));
        void haptics.notification("success");
      } catch (failure) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("portfolio.tab.quality"), text.errorMessage(failure, text.t("portfolio.suite.failed")));
      } finally {
        setRunningSuiteAgentId(null);
      }
    },
    [calls, online, runningSuiteAgentId],
  );

  const createFromStarter = useCallback(
    async (starter: SpaceTemplateSummary) => {
      if (templateBusyId !== null || !online) return;
      void haptics.impact("medium");
      setTemplateBusyId(starter.id);
      try {
        const created = await calls.importTemplate({ starterId: starter.id });
        setImports((list) => [created, ...list.filter((entry) => entry.id !== created.id)]);
        void actions.spacesStore.load(serverId);
        void haptics.notification("success");
      } catch (failure) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(
          text.t("portfolio.tab.templates"),
          text.errorMessage(failure, text.t("portfolio.templates.importFailed")),
        );
      } finally {
        setTemplateBusyId(null);
      }
    },
    [actions.spacesStore, calls, online, serverId, templateBusyId],
  );

  const decideTemplateImport = useCallback(
    (record: TemplateImport, decision: "build" | "stop") => {
      if (templateBusyId !== null || !online) return;
      const run = async () => {
        void haptics.impact("medium");
        setTemplateBusyId(record.id);
        try {
          const updated = await calls.decideImport(record.id, decision);
          setImports((list) => [updated, ...list.filter((entry) => entry.id !== updated.id)]);
          void actions.spacesStore.load(serverId);
          void haptics.notification("success");
        } catch (failure) {
          void haptics.notification("error");
          const text = currentText();
          Alert.alert(
            text.t("portfolio.tab.templates"),
            text.errorMessage(failure, text.t("portfolio.templates.decideFailed")),
          );
        } finally {
          setTemplateBusyId(null);
        }
      };

      if (decision === "stop") {
        Alert.alert(t("portfolio.templates.stop"), spaceName(record.spaceId), [
          { text: t("common.cancel"), style: "cancel" },
          { text: t("portfolio.templates.stop"), style: "destructive", onPress: () => void run() },
        ]);
        return;
      }
      void run();
    },
    [actions.spacesStore, calls, online, serverId, spaceName, t, templateBusyId],
  );

  const spaceValueAgents = useMemo(
    () => (valueReport?.agents ?? []).filter((row) => membership.agentInCurrent(row.agentId)),
    [membership, valueReport?.agents],
  );

  const spaceRealityReports = useMemo(
    () => (realityPage?.reports ?? []).filter((report) => report.spaceId === currentSpaceId),
    [currentSpaceId, realityPage?.reports],
  );

  const qualityByAgent = useMemo(() => {
    const map = new Map<string, AgentQuality>();
    for (const entry of qualityPage?.agents ?? []) {
      map.set(entry.agentId, entry);
    }
    return map;
  }, [qualityPage?.agents]);

  const unavailableMessage = !server
    ? t("mobile.server.unavailable")
    : !online
      ? t("mobile.browser.status.offline")
      : !forkHost
        ? t("error.team.workspaceUnsupported")
        : !isAdmin
          ? t("error.team.adminRequired")
          : null;

  return (
    <View className="flex-1 bg-background">
      <StyledKeyboardAwareScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        bottomOffset={24}
        refreshControl={
          canAccess ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
        }
      >
        {unavailableMessage ? (
          <View className="rounded-grouped bg-grouped px-5 py-8" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.preview}>
              {unavailableMessage}
            </Typography.Paragraph>
          </View>
        ) : loading ? (
          <View className="items-center justify-center py-12">
            <ActivityIndicator />
          </View>
        ) : loadError ? (
          <View
            className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6"
            style={{ borderCurve: "continuous" }}
          >
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
              {loadError}
            </Typography.Paragraph>
            <Button variant="secondary" size="sm" onPress={() => void loadAll(days)}>
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : (
          <>
            {/* 1. Value & Rate Summary */}
            <View className="gap-3">
              <View className="flex-row items-center justify-between gap-2 px-1">
                <View className="flex-row items-center gap-2">
                  <Briefcase size={16} color={mutedColor} strokeWidth={2} />
                  <Typography.Heading type="h4">{t("portfolio.tab.value")}</Typography.Heading>
                </View>
                <View className="flex-row items-center gap-1.5">
                  {PERIOD_DAYS.map((count) => (
                    <Pressable
                      key={count}
                      accessibilityRole="button"
                      accessibilityState={{ selected: days === count }}
                      onPress={() => void changeDays(count)}
                      className={
                        days === count ? "rounded-full bg-accent px-2.5 py-1" : "rounded-full bg-grouped px-2.5 py-1"
                      }
                      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                    >
                      <Typography.Paragraph
                        weight={days === count ? "semibold" : "medium"}
                        className={days === count ? "text-accent-foreground" : "text-foreground"}
                        style={typeScale.caption}
                      >
                        {t("portfolio.value.daysOption", { count })}
                      </Typography.Paragraph>
                    </Pressable>
                  ))}
                </View>
              </View>

              <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
                {t("portfolio.value.hint")}
              </Typography.Paragraph>

              {valueReport && valueReport.spaces.length > 0 ? (
                <View className="gap-2">
                  <Typography.Paragraph weight="medium" className="px-1 text-muted" style={typeScale.caption}>
                    {t("portfolio.value.spaces")}
                  </Typography.Paragraph>
                  {valueReport.spaces.map((row) => (
                    <View
                      key={row.spaceId}
                      className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                      style={{ borderCurve: "continuous" }}
                    >
                      <View className="flex-row items-baseline justify-between gap-2">
                        <Typography.Paragraph weight="semibold" numberOfLines={1} className="min-w-0 flex-1">
                          {spaceName(row.spaceId)}
                        </Typography.Paragraph>
                        <Typography.Paragraph weight="semibold" className="text-accent-text" style={typeScale.small}>
                          {row.valuePerDollar === null
                            ? t("portfolio.value.noCost")
                            : t("portfolio.value.perDollar", { ratio: formatTenths(row.valuePerDollar) })}
                        </Typography.Paragraph>
                      </View>
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("portfolio.value.spaceLine", {
                          value: formatUsdNumber(row.valueUsd),
                          cost: formatUsdNumber(row.costUsd),
                          revenue: formatUsdNumber(row.revenueUsd),
                          ads: formatUsdNumber(row.adSpendUsd),
                          cards: row.cardsDone,
                        })}
                      </Typography.Paragraph>
                    </View>
                  ))}
                </View>
              ) : null}

              <View className="gap-2">
                <Typography.Paragraph weight="medium" className="px-1 text-muted" style={typeScale.caption}>
                  {t("portfolio.value.agents")}
                </Typography.Paragraph>
                {spaceValueAgents.length === 0 ? (
                  <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-muted" style={typeScale.small}>
                      {t("portfolio.value.noAgents")}
                    </Typography.Paragraph>
                  </View>
                ) : (
                  spaceValueAgents.map((row) => (
                    <View
                      key={row.agentId}
                      className="gap-1 rounded-grouped bg-grouped p-3.5"
                      style={{ borderCurve: "continuous" }}
                    >
                      <View className="flex-row items-baseline justify-between gap-2">
                        <Typography.Paragraph weight="semibold" numberOfLines={1} className="min-w-0 flex-1">
                          {agentName(row.agentId)}
                        </Typography.Paragraph>
                        <Typography.Paragraph weight="semibold" className="text-accent-text" style={typeScale.small}>
                          {row.valuePerDollar === null
                            ? t("portfolio.value.noCost")
                            : t("portfolio.value.perDollar", { ratio: formatTenths(row.valuePerDollar) })}
                        </Typography.Paragraph>
                      </View>
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {`${t("portfolio.value.agentLine", {
                          value: formatUsdNumber(row.valueUsd),
                          cost: formatUsdNumber(row.costUsd),
                          cards: row.cardsDone,
                        })}${
                          row.rating !== null
                            ? ` · ${t("portfolio.value.rating", { rating: formatTenths(row.rating) })}`
                            : ""
                        }`}
                      </Typography.Paragraph>
                    </View>
                  ))
                )}
              </View>

              {valueReport && valueReport.converted.length > 0 ? (
                <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
                  {t("portfolio.value.converted", { currencies: valueReport.converted.join(", ") })}
                </Typography.Paragraph>
              ) : null}

              {/* Rate an outcome card */}
              <View className="gap-3 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    void haptics.selection();
                    setRateOpen((open) => !open);
                  }}
                  className="flex-row items-center justify-between gap-2"
                >
                  <View className="flex-row items-center gap-2">
                    <Star size={16} color={mutedColor} strokeWidth={2} />
                    <Typography.Paragraph weight="semibold" style={typeScale.small}>
                      {t("portfolio.value.rateTitle")}
                    </Typography.Paragraph>
                  </View>
                  <Typography.Paragraph className="text-accent-text" style={typeScale.caption}>
                    {rateOpen ? t("common.close") : t("portfolio.value.rate")}
                  </Typography.Paragraph>
                </Pressable>
                {rateOpen ? (
                  <View className="gap-3 pt-1">
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("portfolio.value.rateHint")}
                    </Typography.Paragraph>
                    <View className="gap-1">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("portfolio.value.outcome")}
                      </Typography.Paragraph>
                      <TextInput
                        value={outcomeTitle}
                        onChangeText={setOutcomeTitle}
                        placeholder={t("portfolio.value.outcomePlaceholder")}
                        placeholderTextColor={mutedColor}
                        className="rounded-xl bg-control px-3 py-2.5 text-foreground"
                      />
                    </View>
                    <View className="gap-1.5">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("portfolio.value.stars")}
                      </Typography.Paragraph>
                      <View className="flex-row flex-wrap gap-1.5">
                        {[1, 2, 3, 4, 5].map((stars) => (
                          <Pressable
                            key={stars}
                            accessibilityRole="button"
                            accessibilityState={{ selected: outcomeRating === stars }}
                            onPress={() => {
                              void haptics.selection();
                              setOutcomeRating(stars);
                            }}
                            className={
                              outcomeRating === stars
                                ? "rounded-full bg-accent px-3 py-1.5"
                                : "rounded-full bg-control px-3 py-1.5"
                            }
                          >
                            <Typography.Paragraph
                              weight={outcomeRating === stars ? "semibold" : "medium"}
                              className={outcomeRating === stars ? "text-accent-foreground" : "text-foreground"}
                              style={typeScale.caption}
                            >
                              {t("portfolio.value.starsOption", { count: stars })}
                            </Typography.Paragraph>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                    <View className="gap-1">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("portfolio.value.worth")}
                      </Typography.Paragraph>
                      <TextInput
                        value={outcomeWorth}
                        onChangeText={setOutcomeWorth}
                        keyboardType="decimal-pad"
                        placeholder="0"
                        placeholderTextColor={mutedColor}
                        className="rounded-xl bg-control px-3 py-2.5 text-foreground"
                      />
                    </View>
                    <View className="gap-1.5">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("portfolio.value.who")}
                      </Typography.Paragraph>
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerClassName="flex-row gap-1.5"
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: outcomeAgentId === null }}
                          onPress={() => {
                            void haptics.selection();
                            setOutcomeAgentId(null);
                          }}
                          className={
                            outcomeAgentId === null
                              ? "rounded-full bg-accent px-3 py-1.5"
                              : "rounded-full bg-control px-3 py-1.5"
                          }
                        >
                          <Typography.Paragraph
                            weight={outcomeAgentId === null ? "semibold" : "medium"}
                            className={outcomeAgentId === null ? "text-accent-foreground" : "text-foreground"}
                            style={typeScale.caption}
                          >
                            {t("portfolio.value.wholeSpace")}
                          </Typography.Paragraph>
                        </Pressable>
                        {spaceAgents.map((agent) => (
                          <Pressable
                            key={agent.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected: outcomeAgentId === agent.id }}
                            onPress={() => {
                              void haptics.selection();
                              setOutcomeAgentId(agent.id);
                            }}
                            className={
                              outcomeAgentId === agent.id
                                ? "rounded-full bg-accent px-3 py-1.5"
                                : "rounded-full bg-control px-3 py-1.5"
                            }
                          >
                            <Typography.Paragraph
                              weight={outcomeAgentId === agent.id ? "semibold" : "medium"}
                              className={outcomeAgentId === agent.id ? "text-accent-foreground" : "text-foreground"}
                              style={typeScale.caption}
                            >
                              {agent.name}
                            </Typography.Paragraph>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                    <Button
                      variant="primary"
                      size="sm"
                      isDisabled={savingRating || !outcomeTitle.trim() || !online}
                      onPress={() => void submitRating()}
                    >
                      <Button.Label>{savingRating ? t("common.saving") : t("portfolio.value.rate")}</Button.Label>
                    </Button>
                  </View>
                ) : null}
              </View>
            </View>

            {/* 2. Reality Check Card */}
            <View className="gap-3">
              <View className="flex-row items-center gap-2 px-1">
                <ShieldCheck size={16} color={mutedColor} strokeWidth={2} />
                <Typography.Heading type="h4">{t("portfolio.tab.reality")}</Typography.Heading>
              </View>

              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                  {t("portfolio.reality.hint")}
                </Typography.Paragraph>

                {realityPage?.settings ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {`${t("portfolio.reality.weekly")}: ${t("portfolio.reality.weeklyHint", {
                      day: t(WEEKDAYS[realityPage.settings.weekday] ?? WEEKDAYS[1]),
                      hour: String(realityPage.settings.hour).padStart(2, "0"),
                    })}`}
                  </Typography.Paragraph>
                ) : null}

                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={runningReality || !online}
                  onPress={() => void runRealityNow()}
                >
                  <Play size={14} color={accentFgColor} strokeWidth={2} />
                  <Button.Label>
                    {runningReality ? t("portfolio.reality.running") : t("portfolio.reality.run")}
                  </Button.Label>
                </Button>

                {spaceRealityReports.length === 0 ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.small}>
                    {t("portfolio.reality.empty")}
                  </Typography.Paragraph>
                ) : (
                  <View className="gap-3 pt-1">
                    {spaceRealityReports.slice(0, 3).map((report) => {
                      const timestamp = Date.parse(report.at);
                      return (
                        <View
                          key={report.id}
                          className="gap-2 rounded-xl bg-control/60 p-3"
                          style={{ borderCurve: "continuous" }}
                        >
                          <View className="flex-row items-baseline justify-between gap-2">
                            <Typography.Paragraph weight="semibold" style={typeScale.small}>
                              {Number.isFinite(timestamp) ? format.date(timestamp, { dateStyle: "medium" }) : report.at}
                            </Typography.Paragraph>
                            <Typography.Paragraph
                              weight="semibold"
                              className={report.flagged > 0 ? "text-warning-text" : "text-muted"}
                              style={typeScale.caption}
                            >
                              {t("portfolio.reality.flagged", { count: report.flagged })}
                            </Typography.Paragraph>
                          </View>
                          <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                            {report.summary}
                          </Typography.Paragraph>
                          {report.claims.slice(0, 6).map((claim) => (
                            <View
                              key={`${report.id}-${claim.kind}-${claim.text}`}
                              className="gap-0.5 border-t border-grouped-border pt-2"
                            >
                              <Typography.Paragraph
                                weight="semibold"
                                className={
                                  claim.evidence === "missing"
                                    ? "text-danger-text"
                                    : claim.evidence === "found"
                                      ? "text-success-text"
                                      : "text-muted"
                                }
                                style={typeScale.caption}
                              >
                                {t(EVIDENCE_LABEL[claim.evidence])}
                              </Typography.Paragraph>
                              <Typography.Paragraph style={typeScale.small}>{claim.text}</Typography.Paragraph>
                              {claim.detail ? (
                                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                  {claim.detail}
                                </Typography.Paragraph>
                              ) : null}
                            </View>
                          ))}
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            </View>

            {/* 3. Quality Score Card */}
            <View className="gap-3">
              <View className="flex-row items-center gap-2 px-1">
                <CheckCircle2 size={16} color={mutedColor} strokeWidth={2} />
                <Typography.Heading type="h4">{t("portfolio.tab.quality")}</Typography.Heading>
              </View>

              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                  {t("portfolio.quality.hint")}
                </Typography.Paragraph>

                {qualityPage?.settings ? (
                  <View className="gap-1">
                    <SettingsSwitch
                      label={t("portfolio.quality.live")}
                      value={qualityPage.settings.enabled}
                      disabled={togglingQuality || !online}
                      dark={dark}
                      onValueChange={(enabled) => void toggleLiveQuality(enabled)}
                    />
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("portfolio.quality.liveHint", {
                        percent: Math.round(qualityPage.settings.sampleRate * 100),
                      })}
                    </Typography.Paragraph>
                  </View>
                ) : null}

                {spaceAgents.length === 0 ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.small}>
                    {t("portfolio.value.noAgents")}
                  </Typography.Paragraph>
                ) : (
                  <View className="gap-2.5 pt-1">
                    {spaceAgents.map((agent) => {
                      const entry = qualityByAgent.get(agent.id);
                      const runResult = latestSuiteRuns[agent.id];
                      const isRunning = runningSuiteAgentId === agent.id;
                      return (
                        <View
                          key={agent.id}
                          className="gap-2 rounded-xl bg-control/60 p-3"
                          style={{ borderCurve: "continuous" }}
                        >
                          <View className="flex-row items-center justify-between gap-2">
                            <View className="min-w-0 flex-1 gap-0.5">
                              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.small}>
                                {agent.name}
                              </Typography.Paragraph>
                              <Typography.Paragraph
                                className={entry?.dropped ? "text-warning-text" : "text-muted"}
                                style={typeScale.caption}
                              >
                                {entry?.average7 !== null && entry?.average7 !== undefined
                                  ? t("portfolio.quality.score", { score: formatTenths(entry.average7) })
                                  : t("portfolio.quality.noScore")}
                              </Typography.Paragraph>
                            </View>
                            <Button
                              variant="secondary"
                              size="sm"
                              isDisabled={runningSuiteAgentId !== null || !online}
                              onPress={() => void runAgentSuite(agent.id)}
                            >
                              <Play size={12} color={fgColor} strokeWidth={2} />
                              <Button.Label>
                                {isRunning ? t("portfolio.suite.running") : t("portfolio.suite.run")}
                              </Button.Label>
                            </Button>
                          </View>

                          {entry?.dropped && entry.previous7 !== null ? (
                            <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
                              {t("portfolio.quality.dropped", { before: formatTenths(entry.previous7) })}
                            </Typography.Paragraph>
                          ) : null}

                          {entry?.recent[0] ? (
                            <Typography.Paragraph className="text-muted" style={typeScale.caption} numberOfLines={2}>
                              {t("portfolio.quality.last", { note: entry.recent[0].note })}
                            </Typography.Paragraph>
                          ) : null}

                          {runResult ? (
                            <View className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2">
                              <Typography.Paragraph
                                weight="semibold"
                                className={runResult.passed ? "text-success-text" : "text-danger-text"}
                                style={typeScale.caption}
                              >
                                {runResult.status === "failed"
                                  ? t("portfolio.suite.runFailed")
                                  : t("portfolio.suite.passRate", {
                                      percent: Math.round(runResult.passRate * 100),
                                    })}
                              </Typography.Paragraph>
                              {runResult.regression ? (
                                <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
                                  {t("portfolio.suite.regression")}
                                </Typography.Paragraph>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            </View>

            {/* 4. Templates List */}
            <View className="gap-3">
              <View className="flex-row items-center gap-2 px-1">
                <Sparkles size={16} color={mutedColor} strokeWidth={2} />
                <Typography.Heading type="h4">{t("portfolio.tab.templates")}</Typography.Heading>
              </View>

              <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
                {t("portfolio.templates.hint")}
              </Typography.Paragraph>

              {imports.length > 0 ? (
                <View className="gap-2.5">
                  <Typography.Paragraph weight="medium" className="px-1 text-muted" style={typeScale.caption}>
                    {t("portfolio.templates.imports")}
                  </Typography.Paragraph>
                  {imports.map((record) => {
                    const busy = templateBusyId === record.id;
                    const actionable = record.state === "ready" || record.state === "validating";
                    return (
                      <View
                        key={record.id}
                        className="gap-2 rounded-grouped bg-grouped p-3.5"
                        style={{ borderCurve: "continuous" }}
                      >
                        <View className="flex-row items-baseline justify-between gap-2">
                          <Typography.Paragraph weight="semibold" numberOfLines={1} className="min-w-0 flex-1">
                            {spaceName(record.spaceId)}
                          </Typography.Paragraph>
                          <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                            {t(IMPORT_STATE_LABEL[record.state])}
                          </Typography.Paragraph>
                        </View>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("portfolio.templates.from", { template: record.templateName })}
                        </Typography.Paragraph>

                        {record.validation ? (
                          <View className="gap-1 rounded-xl bg-control/60 p-3" style={{ borderCurve: "continuous" }}>
                            <Typography.Paragraph weight="semibold" style={typeScale.small}>
                              {`${t("portfolio.templates.score", { score: record.validation.score })} · ${t(
                                VERDICT_LABEL[record.validation.verdict],
                              )}`}
                            </Typography.Paragraph>
                            <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                              {record.validation.summary}
                            </Typography.Paragraph>
                            {record.validation.demand ? (
                              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                {t("portfolio.templates.demand", { text: record.validation.demand })}
                              </Typography.Paragraph>
                            ) : null}
                            {record.validation.competition ? (
                              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                {t("portfolio.templates.competition", { text: record.validation.competition })}
                              </Typography.Paragraph>
                            ) : null}
                            {record.validation.risks ? (
                              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                {t("portfolio.templates.risks", { text: record.validation.risks })}
                              </Typography.Paragraph>
                            ) : null}
                          </View>
                        ) : record.state === "validating" ? (
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {t("portfolio.templates.validating")}
                          </Typography.Paragraph>
                        ) : null}

                        {record.notes.map((note) => (
                          <Typography.Paragraph
                            key={`${record.id}-${note}`}
                            className="text-warning-text"
                            style={typeScale.caption}
                          >
                            {note}
                          </Typography.Paragraph>
                        ))}

                        {actionable ? (
                          <View className="flex-row gap-2 pt-1">
                            <Button
                              variant="primary"
                              size="sm"
                              className="flex-1"
                              isDisabled={templateBusyId !== null || !online}
                              onPress={() => decideTemplateImport(record, "build")}
                            >
                              <Play size={12} color={accentFgColor} strokeWidth={2} />
                              <Button.Label>{busy ? t("common.loading") : t("portfolio.templates.build")}</Button.Label>
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              isDisabled={templateBusyId !== null || !online}
                              onPress={() => decideTemplateImport(record, "stop")}
                            >
                              <Square size={12} color={fgColor} strokeWidth={2} />
                              <Button.Label>{t("portfolio.templates.stop")}</Button.Label>
                            </Button>
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {starters.length > 0 ? (
                <View className="gap-2.5">
                  {starters.map((starter) => (
                    <View
                      key={starter.id}
                      className="gap-2 rounded-grouped bg-grouped p-3.5"
                      style={{ borderCurve: "continuous" }}
                    >
                      <View className="flex-row items-baseline justify-between gap-2">
                        <Typography.Paragraph weight="semibold" numberOfLines={1} className="min-w-0 flex-1">
                          {`${starter.icon ? `${starter.icon} ` : ""}${starter.name}`}
                        </Typography.Paragraph>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("portfolio.templates.agents", { count: starter.agents })}
                        </Typography.Paragraph>
                      </View>
                      {starter.description ? (
                        <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                          {starter.description}
                        </Typography.Paragraph>
                      ) : null}
                      <View className="flex-row pt-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          isDisabled={templateBusyId !== null || !online}
                          onPress={() => void createFromStarter(starter)}
                        >
                          <Button.Label>
                            {templateBusyId === starter.id ? t("common.loading") : t("portfolio.templates.create")}
                          </Button.Label>
                        </Button>
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          </>
        )}
      </StyledKeyboardAwareScrollView>
    </View>
  );
}
