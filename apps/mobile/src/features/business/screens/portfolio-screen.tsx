import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  type AgentQuality,
  type AgentSuite,
  type AgentSuitePage,
  PORTFOLIO_LIMITS,
  parseSpaceTemplate,
  type QualityPage,
  type QualityPoint,
  type RealityClaim,
  type RealityPage,
  type RealityReport,
  type RealitySettings,
  type SpaceTemplateSummary,
  type SuiteGate,
  type SuiteRun,
  type SuiteScenario,
  type TemplateImport,
  type TemplateImportState,
  type ValueReport,
} from "@openbot/contracts/portfolio";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostPortfolioCalls, type PortfolioCalls } from "@openbot/team-client/portfolio-port";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Briefcase from "lucide-react-native/icons/briefcase";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CheckCircle2 from "lucide-react-native/icons/circle-check";
import CircleX from "lucide-react-native/icons/circle-x";
import FlaskConical from "lucide-react-native/icons/flask-conical";
import Minus from "lucide-react-native/icons/minus";
import Play from "lucide-react-native/icons/play";
import Plus from "lucide-react-native/icons/plus";
import ShareIcon from "lucide-react-native/icons/share";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Sparkles from "lucide-react-native/icons/sparkles";
import Square from "lucide-react-native/icons/square";
import Star from "lucide-react-native/icons/star";
import Trash from "lucide-react-native/icons/trash";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewProps,
  Share,
  TextInput,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind, withUniwind } from "uniwind";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import { AgentPickerModal, AgentPickerTrigger } from "@/features/business/components/agent-picker-modal";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);

function renderKeyboardAwareScroll(props: ScrollViewProps) {
  return (
    <KeyboardAwareScrollView
      {...props}
      bottomOffset={180}
      disableScrollOnKeyboardHide
      mode="insets"
      automaticallyAdjustKeyboardInsets={false}
    />
  );
}

const PERIOD_DAYS = [7, 30, 90] as const;
const VALIDATION_POLL_MS = 15_000;
const SCENARIO_TURN_OPTIONS = [1, 2, 3, 4] as const;
const SUITE_TRIAL_OPTIONS = [1, 2, 3] as const;
const EVIDENCE_ORDER = ["missing", "unknown", "found"] as const satisfies readonly RealityClaim["evidence"][];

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

const SUITE_GATE_OPTIONS = [
  { gate: "off", label: "portfolio.suite.gate.off" },
  { gate: "warn", label: "portfolio.suite.gate.warn" },
  { gate: "block", label: "portfolio.suite.gate.block" },
] as const satisfies readonly { gate: SuiteGate; label: MobileTextKey }[];

const SUITE_TRIGGER_LABEL = {
  manual: "portfolio.suite.trigger.manual",
  settings: "portfolio.suite.trigger.settings",
  learning: "portfolio.suite.trigger.learning",
} as const satisfies Record<SuiteRun["trigger"], MobileTextKey>;

function keyedEntries<T>(items: readonly T[], baseKey: (item: T) => string): { item: T; key: string }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = baseKey(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { item, key: count === 0 ? base : `${base}#${count}` };
  });
}

function uniqueScenarioId(raw: string, suffix: string, existing: ReadonlySet<string>): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .slice(0, 22);
  const base = cleaned || "s";
  let candidate = `${base}-${suffix}`.slice(0, 40);
  let counter = 1;
  while (existing.has(candidate)) {
    candidate = `${base.slice(0, 18)}-${suffix}-${counter}`.slice(0, 40);
    counter += 1;
  }
  return candidate;
}

function makeBlankScenario(index: number, existing: ReadonlySet<string>): SuiteScenario {
  const suffix = `${Date.now().toString(36)}${index}`;
  return {
    id: uniqueScenarioId("s", suffix, existing),
    name: "",
    persona: "",
    input: "",
    rubric: "",
    turns: 2,
  };
}

function normalizeScenarioForCompare(scenario: SuiteScenario): SuiteScenario {
  const mustNot = scenario.mustNot?.trim();
  return {
    id: scenario.id,
    name: scenario.name.trim(),
    persona: scenario.persona.trim(),
    input: scenario.input.trim(),
    rubric: scenario.rubric.trim(),
    ...(mustNot ? { mustNot } : {}),
    turns: scenario.turns,
  };
}

function isSuiteDirty(
  saved: AgentSuite | null,
  draft: { scenarios: SuiteScenario[]; autoRun: boolean; gate: SuiteGate; trials: number },
): boolean {
  const baseAutoRun = saved?.autoRun ?? true;
  const baseGate = saved?.gate ?? "warn";
  const baseTrials = saved?.trials ?? 1;
  const baseScenarios = saved?.scenarios ?? [];

  if (draft.autoRun !== baseAutoRun || draft.gate !== baseGate || draft.trials !== baseTrials) return true;
  if (draft.scenarios.length !== baseScenarios.length) return true;

  for (let i = 0; i < draft.scenarios.length; i += 1) {
    const draftItem = draft.scenarios[i];
    const baseItem = baseScenarios[i];
    if (!draftItem || !baseItem) return true;
    const left = normalizeScenarioForCompare(draftItem);
    const right = normalizeScenarioForCompare(baseItem);
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.persona !== right.persona ||
      left.input !== right.input ||
      left.rubric !== right.rubric ||
      left.mustNot !== right.mustNot ||
      left.turns !== right.turns
    ) {
      return true;
    }
  }
  return false;
}

function QualityTrendBars({
  trend,
  dropped,
  label,
}: {
  trend: readonly QualityPoint[];
  dropped?: boolean;
  label: string;
}) {
  if (trend.length <= 1) return null;
  const recent = trend.slice(-14);
  return (
    <View accessible accessibilityLabel={label} className="h-8 flex-row items-end gap-1 pt-1">
      {recent.map((point, index) => {
        const clamped = Math.max(0, Math.min(10, point.average));
        const height = Math.max(4, Math.round((clamped / 10) * 26));
        const isTrailingDrop = Boolean(dropped && index >= recent.length - 3);
        return (
          <View
            key={point.date}
            className={isTrailingDrop ? "flex-1 rounded-sm bg-warning" : "flex-1 rounded-sm bg-accent"}
            style={{ height }}
          />
        );
      })}
    </View>
  );
}

function SuiteRunCard({
  run,
  expanded,
  onToggleExpand,
}: {
  run: SuiteRun;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const { t, format } = useText();
  const [mutedColor, successColor, dangerColor] = useThemeColor(["muted", "success", "danger"]);
  const [expandedTranscripts, setExpandedTranscripts] = useState<Record<string, boolean>>({});
  const timestamp = Date.parse(run.at);

  const toggleTranscript = useCallback((scenarioId: string) => {
    void haptics.selection();
    setExpandedTranscripts((prev) => ({ ...prev, [scenarioId]: !prev[scenarioId] }));
  }, []);

  return (
    <View className="gap-2.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-baseline justify-between gap-2">
        <Typography.Paragraph
          weight="semibold"
          className={run.passed ? "text-success-text" : "text-danger-text"}
          style={typeScale.small}
        >
          {run.status === "failed"
            ? t("portfolio.suite.runFailed")
            : t("portfolio.suite.passRate", { percent: Math.round(run.passRate * 100) })}
        </Typography.Paragraph>
        <View className="flex-row items-center gap-2">
          {run.regression ? (
            <Typography.Paragraph weight="semibold" className="text-danger-text" style={typeScale.caption}>
              {t("portfolio.suite.regression")}
            </Typography.Paragraph>
          ) : null}
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t(SUITE_TRIGGER_LABEL[run.trigger])}
          </Typography.Paragraph>
        </View>
      </View>

      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
        {`${
          Number.isFinite(timestamp) ? format.date(timestamp, { dateStyle: "medium", timeStyle: "short" }) : run.at
        }${run.label ? ` · ${run.label}` : ""}`}
      </Typography.Paragraph>

      {run.error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
          {run.error}
        </Typography.Paragraph>
      ) : null}

      {run.diff.length > 0 ? (
        <View className="gap-1.5 rounded-xl bg-control/60 p-2.5" style={{ borderCurve: "continuous" }}>
          {run.diff.map((line) => {
            const diffLabel =
              line.before === null
                ? t("portfolio.suite.diff.new")
                : line.after
                  ? t("portfolio.suite.diff.fixed")
                  : t("portfolio.suite.diff.broke");
            const diffColor =
              line.before === null ? "text-accent-text" : line.after ? "text-success-text" : "text-danger-text";
            return (
              <View key={`${run.id}-diff-${line.scenarioId}`} className="flex-row items-baseline gap-2">
                <Typography.Paragraph weight="semibold" className={diffColor} style={typeScale.caption}>
                  {diffLabel}
                </Typography.Paragraph>
                <Typography.Paragraph numberOfLines={2} className="min-w-0 flex-1" style={typeScale.caption}>
                  {line.name}
                </Typography.Paragraph>
              </View>
            );
          })}
        </View>
      ) : null}

      {run.results.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => {
            void haptics.selection();
            onToggleExpand();
          }}
          className="flex-row items-center justify-between border-t border-grouped-border pt-2"
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
            {expanded ? t("portfolio.suite.hideResults") : t("portfolio.suite.showResults")}
          </Typography.Paragraph>
          {expanded ? (
            <ChevronDown size={15} color={String(mutedColor)} strokeWidth={2} />
          ) : (
            <ChevronRight size={15} color={String(mutedColor)} strokeWidth={2} />
          )}
        </Pressable>
      ) : null}

      {expanded && run.results.length > 0 ? (
        <View className="gap-2.5 pt-0.5">
          {run.results.map((result) => {
            const transcriptOpen = Boolean(expandedTranscripts[result.scenarioId]);
            return (
              <View
                key={`${run.id}-res-${result.scenarioId}`}
                className="gap-1.5 rounded-xl bg-control/60 p-3"
                style={{ borderCurve: "continuous" }}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                    {result.pass ? (
                      <CheckCircle2 size={14} color={String(successColor)} strokeWidth={2.2} />
                    ) : (
                      <CircleX size={14} color={String(dangerColor)} strokeWidth={2.2} />
                    )}
                    <Typography.Paragraph
                      weight="semibold"
                      numberOfLines={2}
                      className="min-w-0 flex-1"
                      style={typeScale.small}
                    >
                      {result.name}
                    </Typography.Paragraph>
                  </View>
                  <Typography.Paragraph
                    weight="semibold"
                    className={result.pass ? "text-success-text" : "text-danger-text"}
                    style={typeScale.caption}
                  >
                    {t("portfolio.suite.resultLine", {
                      score: result.score,
                      passes: result.passes,
                      trials: result.trials,
                    })}
                  </Typography.Paragraph>
                </View>

                {result.note ? (
                  <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                    {result.note}
                  </Typography.Paragraph>
                ) : null}

                {result.tools.length > 0 ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("portfolio.suite.tools", { tools: result.tools.join(", ") })}
                  </Typography.Paragraph>
                ) : null}

                {result.transcript.length > 0 ? (
                  <View className="gap-2 border-t border-grouped-border pt-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: transcriptOpen }}
                      onPress={() => toggleTranscript(result.scenarioId)}
                      className="flex-row items-center justify-between gap-2"
                      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                    >
                      <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                        {t("portfolio.suite.turnsOption", { count: result.transcript.length })}
                      </Typography.Paragraph>
                      {transcriptOpen ? (
                        <ChevronDown size={14} color={String(mutedColor)} strokeWidth={2} />
                      ) : (
                        <ChevronRight size={14} color={String(mutedColor)} strokeWidth={2} />
                      )}
                    </Pressable>
                    {transcriptOpen ? (
                      <View className="gap-2">
                        {keyedEntries(
                          result.transcript,
                          (line) => `${run.id}-${result.scenarioId}-${line.from}-${line.text}`,
                        ).map(({ item: line, key }) => (
                          <View
                            key={key}
                            className={
                              line.from === "customer"
                                ? "gap-0.5 rounded-lg bg-grouped p-2.5"
                                : "gap-0.5 rounded-lg bg-sheet p-2.5"
                            }
                            style={{ borderCurve: "continuous" }}
                          >
                            <Typography.Paragraph
                              weight="semibold"
                              className={line.from === "customer" ? "text-accent-text" : "text-muted"}
                              style={typeScale.caption}
                            >
                              {line.from === "customer" ? t("portfolio.suite.customer") : t("portfolio.suite.agent")}
                            </Typography.Paragraph>
                            <Typography.Paragraph className="text-foreground" style={typeScale.caption}>
                              {line.text}
                            </Typography.Paragraph>
                          </View>
                        ))}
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

function SuiteModal({
  agentId,
  agentName,
  quality,
  calls,
  online,
  dark,
  insets,
  onClose,
  onRunCompleted,
  onSuiteLoaded,
}: {
  agentId: string | null;
  agentName: string;
  quality: AgentQuality | undefined;
  calls: PortfolioCalls;
  online: boolean;
  dark: boolean;
  insets: EdgeInsets;
  onClose: () => void;
  onRunCompleted: (agentId: string, run: SuiteRun) => void;
  onSuiteLoaded: (agentId: string, latestRun: SuiteRun | undefined) => void;
}) {
  const { t, format, errorMessage } = useText();
  const [foreground, muted, accentForeground, danger] = useThemeColor([
    "foreground",
    "muted",
    "accent-foreground",
    "danger",
  ]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const dangerColor = String(danger);

  const [page, setPage] = useState<AgentSuitePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [scenarios, setScenarios] = useState<SuiteScenario[]>([]);
  const [autoRun, setAutoRun] = useState(true);
  const [gate, setGate] = useState<SuiteGate>("warn");
  const [trials, setTrials] = useState(1);
  const [busy, setBusy] = useState<"save" | "run" | "draft" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsedScenarios, setCollapsedScenarios] = useState<Record<string, boolean>>({});
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});

  const loadSeqRef = useRef(0);

  const formatTenths = useCallback(
    (value: number) => format.number(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    [format],
  );

  const applySuitePage = useCallback((next: AgentSuitePage) => {
    setPage(next);
    if (next.suite) {
      setScenarios(next.suite.scenarios);
      setAutoRun(next.suite.autoRun);
      setGate(next.suite.gate);
      setTrials(next.suite.trials);
    } else {
      setScenarios([]);
      setAutoRun(true);
      setGate("warn");
      setTrials(1);
    }
  }, []);

  const loadSuite = useCallback(
    async (targetAgentId: string) => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      setNotice(null);
      try {
        const result = await calls.suite(targetAgentId);
        if (seq !== loadSeqRef.current) return;
        applySuitePage(result);
        const latestRun = result.runs[0];
        onSuiteLoaded(targetAgentId, latestRun);
        if (result.suite && result.suite.scenarios.length > 4) {
          const initialCollapsed: Record<string, boolean> = {};
          for (const scenario of result.suite.scenarios) {
            initialCollapsed[scenario.id] = true;
          }
          setCollapsedScenarios(initialCollapsed);
        } else {
          setCollapsedScenarios({});
        }
        setExpandedRuns(latestRun ? { [latestRun.id]: true } : {});
      } catch (failure) {
        if (seq !== loadSeqRef.current) return;
        setError(errorMessage(failure, t("portfolio.loadFailed")));
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [applySuitePage, calls, errorMessage, onSuiteLoaded, t],
  );

  useEffect(() => {
    loadSeqRef.current += 1;
    setPage(null);
    setScenarios([]);
    setAutoRun(true);
    setGate("warn");
    setTrials(1);
    setBusy(null);
    setError(null);
    setNotice(null);
    setCollapsedScenarios({});
    setExpandedRuns({});
    if (agentId) {
      void loadSuite(agentId);
    }
  }, [agentId, loadSuite]);

  const complete = useMemo(
    () =>
      scenarios.every(
        (scenario) =>
          scenario.name.trim().length > 0 &&
          scenario.persona.trim().length > 0 &&
          scenario.input.trim().length > 0 &&
          scenario.rubric.trim().length > 0,
      ),
    [scenarios],
  );

  const dirty = useMemo(
    () => (page !== null ? isSuiteDirty(page.suite, { scenarios, autoRun, gate, trials }) : false),
    [autoRun, gate, page, scenarios, trials],
  );

  const handleClose = useCallback(() => {
    if (busy !== null) return;
    if (dirty) {
      Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
        { text: t("common.unsaved.keepEditing"), style: "cancel" },
        { text: t("common.unsaved.discard"), style: "destructive", onPress: onClose },
      ]);
      return;
    }
    onClose();
  }, [busy, dirty, onClose, t]);

  const editScenario = useCallback((id: string, change: Partial<SuiteScenario>) => {
    setNotice(null);
    setScenarios((list) => list.map((scenario) => (scenario.id === id ? { ...scenario, ...change } : scenario)));
  }, []);

  const addScenario = useCallback(() => {
    if (scenarios.length >= PORTFOLIO_LIMITS.scenarios) return;
    void haptics.selection();
    setNotice(null);
    const existing = new Set(scenarios.map((scenario) => scenario.id));
    const next = makeBlankScenario(scenarios.length, existing);
    setScenarios((list) => [...list, next]);
    setCollapsedScenarios((prev) => ({ ...prev, [next.id]: false }));
  }, [scenarios]);

  const removeScenario = useCallback((id: string) => {
    void haptics.selection();
    setNotice(null);
    setScenarios((list) => list.filter((scenario) => scenario.id !== id));
    setCollapsedScenarios((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleSave = useCallback(async () => {
    if (!agentId || busy !== null || !online || !complete) return;
    void haptics.impact("medium");
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      const updated = await calls.saveSuite({
        agentId,
        scenarios: scenarios.map((scenario) => {
          const mustNot = scenario.mustNot?.trim();
          return {
            id: scenario.id,
            name: scenario.name.trim(),
            persona: scenario.persona.trim(),
            input: scenario.input.trim(),
            rubric: scenario.rubric.trim(),
            ...(mustNot ? { mustNot } : {}),
            turns: scenario.turns,
          };
        }),
        autoRun,
        gate,
        trials,
        passMark: page?.suite?.passMark ?? 0.8,
      });
      applySuitePage(updated);
      setNotice(t("portfolio.suite.saved"));
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setError(errorMessage(failure, t("portfolio.suite.failed")));
    } finally {
      setBusy(null);
    }
  }, [
    agentId,
    applySuitePage,
    autoRun,
    busy,
    calls,
    complete,
    errorMessage,
    gate,
    online,
    page?.suite?.passMark,
    scenarios,
    t,
    trials,
  ]);

  const handleDraft = useCallback(async () => {
    if (!agentId || busy !== null || !online) return;
    void haptics.impact("medium");
    setBusy("draft");
    setError(null);
    setNotice(null);
    try {
      const drafted = await calls.draftSuite(agentId);
      if (drafted.length === 0) {
        setError(t("portfolio.suite.draftEmpty"));
        void haptics.notification("warning");
        return;
      }
      const stamp = Date.now().toString(36);
      setScenarios((list) => {
        const existing = new Set(list.map((item) => item.id));
        const appended: SuiteScenario[] = [];
        for (const [i, scenario] of drafted.entries()) {
          const nextId = uniqueScenarioId(scenario.id, `${stamp}${i}`, existing);
          existing.add(nextId);
          appended.push({ ...scenario, id: nextId });
        }
        return [...list, ...appended].slice(0, PORTFOLIO_LIMITS.scenarios);
      });
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setError(errorMessage(failure, t("portfolio.suite.failed")));
    } finally {
      setBusy(null);
    }
  }, [agentId, busy, calls, errorMessage, online, t]);

  const handleRun = useCallback(async () => {
    if (!agentId || busy !== null || !online || !(page?.suite?.scenarios.length ?? 0)) return;
    void haptics.impact("medium");
    setBusy("run");
    setError(null);
    setNotice(null);
    try {
      const result = await calls.runSuite(agentId);
      setPage((current) => (current ? { ...current, runs: [result, ...current.runs] } : current));
      setExpandedRuns((prev) => ({ ...prev, [result.id]: true }));
      onRunCompleted(agentId, result);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setError(errorMessage(failure, t("portfolio.suite.failed")));
    } finally {
      setBusy(null);
    }
  }, [agentId, busy, calls, errorMessage, onRunCompleted, online, page?.suite?.scenarios.length, t]);

  const canRun = busy === null && online && (page?.suite?.scenarios.length ?? 0) > 0;
  const canSave = !loading && busy === null && online && complete && page !== null;

  return (
    <Modal
      visible={agentId !== null}
      animationType="slide"
      presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
      onRequestClose={handleClose}
    >
      <KeyboardAvoidingView
        behavior={isIOS ? "padding" : "height"}
        className="flex-1 bg-sheet"
        style={{ paddingTop: isIOS ? 0 : insets.top }}
      >
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
          <Button variant="ghost" size="sm" isDisabled={busy !== null} onPress={handleClose}>
            <Button.Label>{t("common.close")}</Button.Label>
          </Button>
          <View className="min-w-0 flex-1 items-center px-2">
            <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.barTitle}>
              {agentName}
            </Typography.Paragraph>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("portfolio.suite.open")}
            </Typography.Paragraph>
          </View>
          <Button variant="primary" size="sm" isDisabled={!canSave} onPress={() => void handleSave()}>
            <Button.Label>{busy === "save" ? t("common.saving") : t("portfolio.suite.save")}</Button.Label>
          </Button>
        </View>

        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-5 px-4 py-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 36 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
          {loading ? (
            <View className="items-center justify-center py-12">
              <ActivityIndicator />
            </View>
          ) : page === null && error ? (
            <View
              className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6"
              style={{ borderCurve: "continuous" }}
            >
              <Typography.Paragraph
                accessibilityRole="alert"
                align="center"
                className="text-danger-text"
                style={typeScale.small}
              >
                {error}
              </Typography.Paragraph>
              {agentId ? (
                <Button variant="secondary" size="sm" onPress={() => void loadSuite(agentId)}>
                  <Button.Label>{t("common.retry")}</Button.Label>
                </Button>
              ) : null}
            </View>
          ) : (
            <>
              {error ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-1 text-danger-text"
                  style={typeScale.small}
                >
                  {error}
                </Typography.Paragraph>
              ) : null}

              {notice ? (
                <Typography.Paragraph className="px-1 text-success-text" style={typeScale.small}>
                  {notice}
                </Typography.Paragraph>
              ) : null}

              {/* Quality & recent pass rates summary */}
              <View className="gap-2 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
                <View className="flex-row items-baseline justify-between gap-2">
                  <Typography.Paragraph weight="semibold" style={typeScale.small}>
                    {t("portfolio.tab.quality")}
                  </Typography.Paragraph>
                  <Typography.Paragraph
                    weight="semibold"
                    className={quality?.dropped ? "text-warning-text" : "text-accent-text"}
                    style={typeScale.caption}
                  >
                    {quality?.average7 !== null && quality?.average7 !== undefined
                      ? t("portfolio.quality.score", { score: formatTenths(quality.average7) })
                      : t("portfolio.quality.noScore")}
                  </Typography.Paragraph>
                </View>

                {quality?.dropped && quality.previous7 !== null ? (
                  <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
                    {t("portfolio.quality.dropped", { before: formatTenths(quality.previous7) })}
                  </Typography.Paragraph>
                ) : null}

                {quality && quality.trend.length > 1 ? (
                  <QualityTrendBars
                    trend={quality.trend}
                    dropped={quality.dropped}
                    label={t("portfolio.quality.trend")}
                  />
                ) : null}

                {quality?.recent[0] ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("portfolio.quality.last", { note: quality.recent[0].note })}
                  </Typography.Paragraph>
                ) : null}

                {page && page.runs.length > 0 ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerClassName="flex-row gap-1.5 pt-1"
                  >
                    {page.runs.slice(0, 6).map((entry) => (
                      <Pressable
                        key={`recent-pill-${entry.id}`}
                        accessibilityRole="button"
                        onPress={() => {
                          void haptics.selection();
                          setExpandedRuns((prev) => ({ ...prev, [entry.id]: true }));
                        }}
                        className="rounded-full bg-control px-2.5 py-1"
                        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                      >
                        <Typography.Paragraph
                          weight="semibold"
                          className={entry.passed ? "text-success-text" : "text-danger-text"}
                          style={typeScale.caption}
                        >
                          {entry.status === "failed"
                            ? t("portfolio.suite.runFailed")
                            : t("portfolio.suite.passRate", { percent: Math.round(entry.passRate * 100) })}
                        </Typography.Paragraph>
                      </Pressable>
                    ))}
                  </ScrollView>
                ) : null}
              </View>

              <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
                {t("portfolio.suite.hint")}
              </Typography.Paragraph>

              {/* Run & AI Draft action bar */}
              <View className="flex-row flex-wrap gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  className="flex-1"
                  isDisabled={!canRun}
                  onPress={() => void handleRun()}
                >
                  <Play size={13} color={accentFgColor} strokeWidth={2} />
                  <Button.Label>
                    {busy === "run" ? t("portfolio.suite.running") : t("portfolio.suite.run")}
                  </Button.Label>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="flex-1"
                  isDisabled={busy !== null || !online || scenarios.length >= PORTFOLIO_LIMITS.scenarios}
                  onPress={() => void handleDraft()}
                >
                  <Sparkles size={13} color={fgColor} strokeWidth={2} />
                  <Button.Label>
                    {busy === "draft" ? t("portfolio.suite.drafting") : t("portfolio.suite.draft")}
                  </Button.Label>
                </Button>
              </View>

              {/* Suite settings */}
              <View className="gap-3.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
                <View className="gap-1">
                  <SettingsSwitch
                    label={t("portfolio.suite.autoRun")}
                    value={autoRun}
                    disabled={busy !== null || !online}
                    dark={dark}
                    onValueChange={(next) => {
                      setNotice(null);
                      setAutoRun(next);
                    }}
                  />
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("portfolio.suite.autoRunHint")}
                  </Typography.Paragraph>
                </View>

                <View className="gap-1.5 border-t border-grouped-border pt-3">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("portfolio.suite.gateLabel")}
                  </Typography.Paragraph>
                  <View className="flex-row flex-wrap gap-1.5">
                    {SUITE_GATE_OPTIONS.map((option) => {
                      const selected = gate === option.gate;
                      return (
                        <Pressable
                          key={option.gate}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={busy !== null || !online}
                          onPress={() => {
                            void haptics.selection();
                            setNotice(null);
                            setGate(option.gate);
                          }}
                          className={
                            selected ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"
                          }
                          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                        >
                          <Typography.Paragraph
                            weight={selected ? "semibold" : "medium"}
                            className={selected ? "text-accent-foreground" : "text-foreground"}
                            style={typeScale.caption}
                          >
                            {t(option.label)}
                          </Typography.Paragraph>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View className="gap-1.5 border-t border-grouped-border pt-3">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("portfolio.suite.trials")}
                  </Typography.Paragraph>
                  <View className="flex-row flex-wrap gap-1.5">
                    {SUITE_TRIAL_OPTIONS.map((count) => {
                      const selected = trials === count;
                      return (
                        <Pressable
                          key={count}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={busy !== null || !online}
                          onPress={() => {
                            void haptics.selection();
                            setNotice(null);
                            setTrials(count);
                          }}
                          className={
                            selected ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"
                          }
                          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                        >
                          <Typography.Paragraph
                            weight={selected ? "semibold" : "medium"}
                            className={selected ? "text-accent-foreground" : "text-foreground"}
                            style={typeScale.caption}
                          >
                            {t("portfolio.suite.trialsOption", { count })}
                          </Typography.Paragraph>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </View>

              {/* Scenarios Editor */}
              <View className="gap-3">
                <View className="flex-row items-center justify-between gap-2 px-1">
                  <Typography.Paragraph weight="semibold" style={typeScale.small}>
                    {`${t("portfolio.suite.open")} (${scenarios.length}/${PORTFOLIO_LIMITS.scenarios})`}
                  </Typography.Paragraph>
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={busy !== null || !online || scenarios.length >= PORTFOLIO_LIMITS.scenarios}
                    onPress={addScenario}
                  >
                    <Plus size={13} color={fgColor} strokeWidth={2} />
                    <Button.Label>{t("portfolio.suite.add")}</Button.Label>
                  </Button>
                </View>

                {scenarios.map((scenario, index) => {
                  const collapsed = Boolean(collapsedScenarios[scenario.id]);
                  return (
                    <View
                      key={scenario.id}
                      className="gap-3 rounded-grouped bg-grouped p-3.5"
                      style={{ borderCurve: "continuous" }}
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded: !collapsed }}
                          onPress={() => {
                            void haptics.selection();
                            setCollapsedScenarios((prev) => ({ ...prev, [scenario.id]: !collapsed }));
                          }}
                          className="min-w-0 flex-1 flex-row items-center gap-1.5"
                        >
                          {collapsed ? (
                            <ChevronRight size={15} color={mutedColor} strokeWidth={2} />
                          ) : (
                            <ChevronDown size={15} color={mutedColor} strokeWidth={2} />
                          )}
                          <Typography.Paragraph
                            weight="semibold"
                            numberOfLines={1}
                            className="min-w-0 flex-1"
                            style={typeScale.small}
                          >
                            {scenario.name.trim()
                              ? `${t("portfolio.suite.scenario", { number: index + 1 })} · ${scenario.name.trim()}`
                              : t("portfolio.suite.scenario", { number: index + 1 })}
                          </Typography.Paragraph>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("portfolio.suite.remove")}
                          disabled={busy !== null}
                          onPress={() => removeScenario(scenario.id)}
                          className="flex-row items-center gap-1 rounded-full px-2 py-1"
                          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                        >
                          <Trash size={13} color={dangerColor} strokeWidth={2} />
                          <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
                            {t("portfolio.suite.remove")}
                          </Typography.Paragraph>
                        </Pressable>
                      </View>

                      {!collapsed ? (
                        <View className="gap-3 pt-0.5">
                          <View className="gap-1">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.suite.name")}
                            </Typography.Paragraph>
                            <TextInput
                              value={scenario.name}
                              onChangeText={(name) => editScenario(scenario.id, { name })}
                              maxLength={PORTFOLIO_LIMITS.name}
                              placeholder={t("portfolio.suite.name")}
                              placeholderTextColor={mutedColor}
                              className="rounded-xl bg-control px-3 py-2.5 text-foreground"
                            />
                          </View>

                          <View className="gap-1">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.suite.persona")}
                            </Typography.Paragraph>
                            <TextInput
                              value={scenario.persona}
                              onChangeText={(persona) => editScenario(scenario.id, { persona })}
                              maxLength={PORTFOLIO_LIMITS.persona}
                              multiline
                              textAlignVertical="top"
                              placeholder={t("portfolio.suite.personaPlaceholder")}
                              placeholderTextColor={mutedColor}
                              className="min-h-16 rounded-xl bg-control px-3 py-2.5 text-foreground"
                            />
                          </View>

                          <View className="gap-1">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.suite.input")}
                            </Typography.Paragraph>
                            <TextInput
                              value={scenario.input}
                              onChangeText={(input) => editScenario(scenario.id, { input })}
                              maxLength={PORTFOLIO_LIMITS.input}
                              multiline
                              textAlignVertical="top"
                              placeholder={t("portfolio.suite.input")}
                              placeholderTextColor={mutedColor}
                              className="min-h-16 rounded-xl bg-control px-3 py-2.5 text-foreground"
                            />
                          </View>

                          <View className="gap-1">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.suite.rubric")}
                            </Typography.Paragraph>
                            <TextInput
                              value={scenario.rubric}
                              onChangeText={(rubric) => editScenario(scenario.id, { rubric })}
                              maxLength={PORTFOLIO_LIMITS.rubric}
                              multiline
                              textAlignVertical="top"
                              placeholder={t("portfolio.suite.rubric")}
                              placeholderTextColor={mutedColor}
                              className="min-h-16 rounded-xl bg-control px-3 py-2.5 text-foreground"
                            />
                          </View>

                          <View className="gap-1">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.suite.mustNot")}
                            </Typography.Paragraph>
                            <TextInput
                              value={scenario.mustNot ?? ""}
                              onChangeText={(mustNot) => editScenario(scenario.id, { mustNot })}
                              maxLength={PORTFOLIO_LIMITS.mustNot}
                              placeholder={t("portfolio.suite.mustNot")}
                              placeholderTextColor={mutedColor}
                              className="rounded-xl bg-control px-3 py-2.5 text-foreground"
                            />
                          </View>

                          <View className="gap-1.5">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.suite.turns")}
                            </Typography.Paragraph>
                            <View className="flex-row flex-wrap gap-1.5">
                              {SCENARIO_TURN_OPTIONS.map((turns) => {
                                const selected = scenario.turns === turns;
                                return (
                                  <Pressable
                                    key={turns}
                                    accessibilityRole="button"
                                    accessibilityState={{ selected }}
                                    onPress={() => {
                                      void haptics.selection();
                                      editScenario(scenario.id, { turns });
                                    }}
                                    className={
                                      selected
                                        ? "rounded-full bg-accent px-3 py-1.5"
                                        : "rounded-full bg-control px-3 py-1.5"
                                    }
                                    style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                                  >
                                    <Typography.Paragraph
                                      weight={selected ? "semibold" : "medium"}
                                      className={selected ? "text-accent-foreground" : "text-foreground"}
                                      style={typeScale.caption}
                                    >
                                      {t("portfolio.suite.turnsOption", { count: turns })}
                                    </Typography.Paragraph>
                                  </Pressable>
                                );
                              })}
                            </View>
                          </View>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>

              {/* Run history */}
              {page && page.runs.length > 0 ? (
                <View className="gap-3">
                  {page.runs.map((run) => (
                    <SuiteRunCard
                      key={run.id}
                      run={run}
                      expanded={Boolean(expandedRuns[run.id])}
                      onToggleExpand={() => setExpandedRuns((prev) => ({ ...prev, [run.id]: !prev[run.id] }))}
                    />
                  ))}
                </View>
              ) : null}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function RealityReportModal({
  report,
  agentName,
  insets,
  onClose,
}: {
  report: RealityReport | null;
  agentName: (id: string) => string;
  insets: EdgeInsets;
  onClose: () => void;
}) {
  const { t, format } = useText();
  const mutedColor = String(useThemeColor("muted"));
  const [evidenceFilter, setEvidenceFilter] = useState<RealityClaim["evidence"] | null>(null);
  const [expandedClaims, setExpandedClaims] = useState<Record<string, boolean>>({});

  const keyedClaims = useMemo(
    () =>
      report
        ? keyedEntries(
            report.claims,
            (claim) => `${report.id}-${claim.kind}-${claim.evidence}-${claim.agentId ?? ""}-${claim.text}`,
          )
        : [],
    [report],
  );

  useEffect(() => {
    setEvidenceFilter(null);
    const defaults: Record<string, boolean> = {};
    for (const entry of keyedClaims) {
      if (entry.item.evidence === "missing") {
        defaults[entry.key] = true;
      }
    }
    setExpandedClaims(defaults);
  }, [keyedClaims]);

  const counts = useMemo(() => {
    const tally: Record<RealityClaim["evidence"], number> = { found: 0, missing: 0, unknown: 0 };
    for (const claim of report?.claims ?? []) {
      tally[claim.evidence] += 1;
    }
    return tally;
  }, [report?.claims]);

  const visibleClaims = useMemo(
    () => keyedClaims.filter((entry) => evidenceFilter === null || entry.item.evidence === evidenceFilter),
    [evidenceFilter, keyedClaims],
  );

  const timestamp = report ? Date.parse(report.at) : Number.NaN;

  return (
    <Modal
      visible={report !== null}
      animationType="slide"
      presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={isIOS ? "padding" : "height"}
        className="flex-1 bg-sheet"
        style={{ paddingTop: isIOS ? 0 : insets.top }}
      >
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
          <Button variant="ghost" size="sm" onPress={onClose}>
            <Button.Label>{t("common.close")}</Button.Label>
          </Button>
          <Typography.Paragraph
            weight="semibold"
            numberOfLines={1}
            className="min-w-0 flex-1 px-2 text-center"
            style={typeScale.barTitle}
          >
            {t("portfolio.tab.reality")}
          </Typography.Paragraph>
          <View className="w-16" />
        </View>

        {report ? (
          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-4 py-4"
            contentContainerStyle={{ paddingBottom: insets.bottom + 36 }}
          >
            <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
              <View className="flex-row items-baseline justify-between gap-2">
                <Typography.Paragraph weight="semibold" style={typeScale.small}>
                  {Number.isFinite(timestamp)
                    ? format.date(timestamp, { dateStyle: "medium", timeStyle: "short" })
                    : report.at}
                </Typography.Paragraph>
                <Typography.Paragraph
                  weight="semibold"
                  className={report.flagged > 0 ? "text-warning-text" : "text-muted"}
                  style={typeScale.caption}
                >
                  {t("portfolio.reality.flagged", { count: report.flagged })}
                </Typography.Paragraph>
              </View>
              <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                {report.summary}
              </Typography.Paragraph>
            </View>

            {report.claims.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerClassName="flex-row gap-1.5"
              >
                {EVIDENCE_ORDER.map((evidence) => {
                  const selected = evidenceFilter === evidence;
                  return (
                    <Pressable
                      key={evidence}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        void haptics.selection();
                        setEvidenceFilter((current) => (current === evidence ? null : evidence));
                      }}
                      className={
                        selected ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-grouped px-3 py-1.5"
                      }
                      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                    >
                      <Typography.Paragraph
                        weight={selected ? "semibold" : "medium"}
                        className={selected ? "text-accent-foreground" : "text-foreground"}
                        style={typeScale.caption}
                      >
                        {`${t(EVIDENCE_LABEL[evidence])} · ${counts[evidence]}`}
                      </Typography.Paragraph>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            <View className="gap-2.5">
              {visibleClaims.map(({ item: claim, key }) => {
                const expanded = Boolean(expandedClaims[key]);
                const hasDetail = claim.detail.trim().length > 0;
                const evidenceColor =
                  claim.evidence === "missing"
                    ? "text-danger-text"
                    : claim.evidence === "found"
                      ? "text-success-text"
                      : "text-muted";
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="button"
                    accessibilityState={hasDetail ? { expanded } : undefined}
                    disabled={!hasDetail}
                    onPress={() => {
                      if (!hasDetail) return;
                      void haptics.selection();
                      setExpandedClaims((prev) => ({ ...prev, [key]: !prev[key] }));
                    }}
                    className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                    style={({ pressed }) => ({
                      borderCurve: "continuous",
                      opacity: hasDetail && pressed ? 0.78 : 1,
                    })}
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
                        <Typography.Paragraph weight="semibold" className={evidenceColor} style={typeScale.caption}>
                          {t(EVIDENCE_LABEL[claim.evidence])}
                        </Typography.Paragraph>
                        {claim.agentId ? (
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {agentName(claim.agentId)}
                          </Typography.Paragraph>
                        ) : null}
                      </View>
                      {hasDetail ? (
                        expanded ? (
                          <ChevronDown size={15} color={mutedColor} strokeWidth={2} />
                        ) : (
                          <ChevronRight size={15} color={mutedColor} strokeWidth={2} />
                        )
                      ) : null}
                    </View>
                    <Typography.Paragraph style={typeScale.small}>{claim.text}</Typography.Paragraph>
                    {hasDetail && expanded ? (
                      <Typography.Paragraph
                        className="border-t border-grouped-border pt-2 text-text-secondary"
                        style={typeScale.caption}
                      >
                        {claim.detail}
                      </Typography.Paragraph>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        ) : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

type PortfolioTab = "value" | "reality" | "quality" | "templates";

function PortfolioRowSeparator() {
  return <View className="h-2.5" />;
}

const ValueAgentCard = memo(function ValueAgentCard({
  row,
  name,
  formatUsdNumber,
  formatTenths,
}: {
  row: ValueReport["agents"][number];
  name: string;
  formatUsdNumber: (value: number) => string;
  formatTenths: (value: number) => string;
}) {
  const { t } = useText();
  return (
    <View className="gap-1 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-baseline justify-between gap-2">
        <Typography.Paragraph weight="semibold" numberOfLines={1} className="min-w-0 flex-1">
          {name}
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
        })}${row.rating !== null ? ` · ${t("portfolio.value.rating", { rating: formatTenths(row.rating) })}` : ""}`}
      </Typography.Paragraph>
    </View>
  );
});

const QualityAgentCard = memo(function QualityAgentCard({
  agent,
  entry,
  runResult,
  fgColor,
  mutedColor,
  formatTenths,
  onOpenSuite,
}: {
  agent: MobileAgent;
  entry: AgentQuality | undefined;
  runResult: SuiteRun | undefined;
  fgColor: string;
  mutedColor: string;
  formatTenths: (value: number) => string;
  onOpenSuite: (agentId: string) => void;
}) {
  const { t } = useText();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => {
        void haptics.selection();
        onOpenSuite(agent.id);
      }}
      className="gap-2 rounded-grouped bg-grouped p-3.5"
      style={({ pressed }) => ({
        borderCurve: "continuous",
        opacity: pressed ? 0.78 : 1,
      })}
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
        <View className="flex-row items-center gap-1.5 rounded-full bg-control px-2.5 py-1.5">
          <FlaskConical size={12} color={fgColor} strokeWidth={2} />
          <Typography.Paragraph weight="medium" className="text-foreground" style={typeScale.caption}>
            {t("portfolio.suite.open")}
          </Typography.Paragraph>
          <ChevronRight size={13} color={mutedColor} strokeWidth={2} />
        </View>
      </View>

      {entry?.dropped && entry.previous7 !== null ? (
        <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
          {t("portfolio.quality.dropped", { before: formatTenths(entry.previous7) })}
        </Typography.Paragraph>
      ) : null}

      {entry && entry.trend.length > 1 ? (
        <QualityTrendBars trend={entry.trend} dropped={entry.dropped} label={t("portfolio.quality.trend")} />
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
    </Pressable>
  );
});

/**
 * Portfolio screen for mobile:
 * - Value & rate summary with quick outcome rating
 * - Reality Check card with weekly schedule editing, Run button, and full report drilldown
 * - Quality Score card with live-score toggle, trend bars, and full Test Suite editor/AI draft/history modal
 * - Templates list with custom naming, starter creation, JSON import/export, and Build / Stop controls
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
  const agentNameById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent.name])), [serverAgents]);
  const agentName = useCallback((id: string) => agentNameById.get(id) ?? id, [agentNameById]);
  const spaceName = useCallback(
    (id: string) => spaces.data.spaces.find((space) => space.id === id)?.name ?? id,
    [spaces.data.spaces],
  );

  const [tab, setTab] = useState<PortfolioTab>("value");
  const [rateAgentPickerOpen, setRateAgentPickerOpen] = useState(false);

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
  const [valueError, setValueError] = useState<string | null>(null);
  const [rateOpen, setRateOpen] = useState(false);
  const [outcomeTitle, setOutcomeTitle] = useState("");
  const [outcomeWorth, setOutcomeWorth] = useState("");
  const [outcomeRating, setOutcomeRating] = useState(4);
  const [outcomeAgentId, setOutcomeAgentId] = useState<string | null>(null);
  const [savingRating, setSavingRating] = useState(false);
  const [ratingError, setRatingError] = useState<string | null>(null);

  // --- Reality check state ---
  const [realityPage, setRealityPage] = useState<RealityPage | null>(null);
  const [runningReality, setRunningReality] = useState(false);
  const [updatingRealitySettings, setUpdatingRealitySettings] = useState(false);
  const [realityError, setRealityError] = useState<string | null>(null);
  const [selectedRealityReportId, setSelectedRealityReportId] = useState<string | null>(null);

  // --- Quality state ---
  const [qualityPage, setQualityPage] = useState<QualityPage | null>(null);
  const [togglingQuality, setTogglingQuality] = useState(false);
  const [qualityError, setQualityError] = useState<string | null>(null);
  const [latestSuiteRuns, setLatestSuiteRuns] = useState<Record<string, SuiteRun>>({});
  const [suiteModalAgentId, setSuiteModalAgentId] = useState<string | null>(null);

  // --- Templates state ---
  const [starters, setStarters] = useState<SpaceTemplateSummary[]>([]);
  const [imports, setImports] = useState<TemplateImport[]>([]);
  const [templateBusyId, setTemplateBusyId] = useState<string | null>(null);
  const [templateSpaceName, setTemplateSpaceName] = useState("");
  const [templateFileOpen, setTemplateFileOpen] = useState(false);
  const [templateFileJson, setTemplateFileJson] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);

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
        if (valSeq === valueSeqRef.current) {
          setValueReport(valueRes.value);
          setValueError(null);
        }
        anySucceeded = true;
      } else if (valSeq === valueSeqRef.current) {
        setValueError(errorMessage(valueRes.reason, t("portfolio.loadFailed")));
      }
      if (realityRes.status === "fulfilled") {
        setRealityPage(realityRes.value);
        setRealityError(null);
        anySucceeded = true;
      } else {
        setRealityError(errorMessage(realityRes.reason, t("portfolio.loadFailed")));
      }
      if (qualityRes.status === "fulfilled") {
        setQualityPage(qualityRes.value);
        setQualityError(null);
        anySucceeded = true;
      } else {
        setQualityError(errorMessage(qualityRes.reason, t("portfolio.loadFailed")));
      }
      if (templatesRes.status === "fulfilled") {
        setStarters(templatesRes.value.starters);
        setImports(templatesRes.value.imports);
        setTemplateError(null);
        anySucceeded = true;
      } else {
        setTemplateError(errorMessage(templatesRes.reason, t("portfolio.loadFailed")));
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
    setValueError(null);
    setRatingError(null);
    setRealityPage(null);
    setRealityError(null);
    setSelectedRealityReportId(null);
    setQualityPage(null);
    setQualityError(null);
    setSuiteModalAgentId(null);
    setStarters([]);
    setImports([]);
    setTemplateSpaceName("");
    setTemplateFileJson("");
    setTemplateFileOpen(false);
    setTemplateError(null);
    setTemplateNotice(null);
    setLatestSuiteRuns({});
    setLoadError(null);
    setLoading(canAccess);
  }, [canAccess, serverId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Poll templates while any import is validating.
  const hasValidatingImport = useMemo(() => imports.some((entry) => entry.state === "validating"), [imports]);
  useEffect(() => {
    if (!canAccess || !hasValidatingImport) return;
    let active = true;
    const timer = setInterval(() => {
      void calls.templates().then(
        (page) => {
          if (!active) return;
          setStarters(page.starters);
          setImports(page.imports);
        },
        () => undefined,
      );
    }, VALIDATION_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [calls, canAccess, hasValidatingImport]);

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
      setValueError(null);
      if (!canAccess) return;
      const valSeq = ++valueSeqRef.current;
      try {
        const next = await calls.value(nextDays);
        if (valSeq === valueSeqRef.current) setValueReport(next);
      } catch (failure) {
        if (valSeq === valueSeqRef.current) {
          setValueError(errorMessage(failure, t("portfolio.loadFailed")));
        }
      }
    },
    [calls, canAccess, errorMessage, t],
  );

  const submitRating = useCallback(async () => {
    const trimmed = outcomeTitle.trim();
    if (!trimmed || savingRating || !online) return;
    const rawWorth = outcomeWorth.trim();
    let valueUsd: number | undefined;
    if (rawWorth) {
      const parsedWorth = Number(rawWorth.replace(",", "."));
      if (!Number.isFinite(parsedWorth) || parsedWorth < 0) {
        void haptics.notification("error");
        setRatingError(t("workspace.loops.notNumber", { fields: t("portfolio.value.worth") }));
        return;
      }
      valueUsd = parsedWorth;
    }
    setSavingRating(true);
    setRatingError(null);
    try {
      const next = await calls.rate({
        spaceId: currentSpaceId,
        ...(outcomeAgentId ? { agentId: outcomeAgentId } : {}),
        title: trimmed,
        rating: outcomeRating,
        ...(valueUsd === undefined ? {} : { valueUsd }),
      });
      setValueReport(next);
      setOutcomeTitle("");
      setOutcomeWorth("");
      setOutcomeAgentId(null);
      setRateOpen(false);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setRatingError(errorMessage(failure, t("portfolio.value.rateFailed")));
    } finally {
      setSavingRating(false);
    }
  }, [
    calls,
    currentSpaceId,
    errorMessage,
    online,
    outcomeAgentId,
    outcomeRating,
    outcomeTitle,
    outcomeWorth,
    savingRating,
    t,
  ]);

  const updateRealitySettings = useCallback(
    async (patch: Partial<RealitySettings>) => {
      const current = realityPage?.settings;
      if (!current || updatingRealitySettings || !online) return;
      setUpdatingRealitySettings(true);
      setRealityError(null);
      try {
        const updated = await calls.reality({
          spaceId: currentSpaceId,
          settings: { ...current, ...patch },
        });
        setRealityPage(updated);
        void haptics.selection();
      } catch (failure) {
        void haptics.notification("error");
        setRealityError(errorMessage(failure, t("portfolio.loadFailed")));
      } finally {
        setUpdatingRealitySettings(false);
      }
    },
    [calls, currentSpaceId, errorMessage, online, realityPage?.settings, t, updatingRealitySettings],
  );

  const runRealityNow = useCallback(async () => {
    if (runningReality || !online) return;
    void haptics.impact("medium");
    setRunningReality(true);
    setRealityError(null);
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
      setRealityError(errorMessage(failure, t("portfolio.reality.runFailed")));
    } finally {
      setRunningReality(false);
    }
  }, [calls, currentSpaceId, errorMessage, online, runningReality, t]);

  const toggleLiveQuality = useCallback(
    async (enabled: boolean) => {
      if (togglingQuality || !online) return;
      setTogglingQuality(true);
      setQualityError(null);
      try {
        setQualityPage(await calls.quality({ enabled }));
        void haptics.selection();
      } catch (failure) {
        void haptics.notification("error");
        setQualityError(errorMessage(failure, t("portfolio.loadFailed")));
      } finally {
        setTogglingQuality(false);
      }
    },
    [calls, errorMessage, online, t, togglingQuality],
  );

  const handleSuiteRunCompleted = useCallback((agentId: string, result: SuiteRun) => {
    setLatestSuiteRuns((prev) => ({ ...prev, [agentId]: result }));
  }, []);

  const handleSuiteLoaded = useCallback((agentId: string, latestRun: SuiteRun | undefined) => {
    if (!latestRun) return;
    setLatestSuiteRuns((prev) => ({ ...prev, [agentId]: latestRun }));
  }, []);

  const createFromStarter = useCallback(
    async (starter: SpaceTemplateSummary) => {
      if (templateBusyId !== null || !online) return;
      void haptics.impact("medium");
      setTemplateBusyId(starter.id);
      setTemplateError(null);
      setTemplateNotice(null);
      const customName = templateSpaceName.trim();
      try {
        const created = await calls.importTemplate({
          starterId: starter.id,
          ...(customName ? { name: customName } : {}),
        });
        setImports((list) => [created, ...list.filter((entry) => entry.id !== created.id)]);
        setTemplateSpaceName("");
        void actions.spacesStore.load(serverId);
        void haptics.notification("success");
      } catch (failure) {
        void haptics.notification("error");
        setTemplateError(errorMessage(failure, t("portfolio.templates.importFailed")));
      } finally {
        setTemplateBusyId(null);
      }
    },
    [actions.spacesStore, calls, errorMessage, online, serverId, t, templateBusyId, templateSpaceName],
  );

  const importFromTemplateFile = useCallback(async () => {
    if (templateBusyId !== null || !online || !templateFileJson.trim()) return;
    setTemplateError(null);
    setTemplateNotice(null);
    let parsed: ReturnType<typeof parseSpaceTemplate>;
    try {
      parsed = parseSpaceTemplate(JSON.parse(templateFileJson));
    } catch {
      void haptics.notification("error");
      setTemplateError(t("portfolio.templates.fileInvalid"));
      return;
    }
    void haptics.impact("medium");
    setTemplateBusyId("file-import");
    const customName = templateSpaceName.trim();
    try {
      const created = await calls.importTemplate({
        template: parsed,
        ...(customName ? { name: customName } : {}),
      });
      setImports((list) => [created, ...list.filter((entry) => entry.id !== created.id)]);
      setTemplateFileJson("");
      setTemplateSpaceName("");
      setTemplateFileOpen(false);
      void actions.spacesStore.load(serverId);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setTemplateError(errorMessage(failure, t("portfolio.templates.importFailed")));
    } finally {
      setTemplateBusyId(null);
    }
  }, [
    actions.spacesStore,
    calls,
    errorMessage,
    online,
    serverId,
    t,
    templateBusyId,
    templateFileJson,
    templateSpaceName,
  ]);

  const exportCurrentSpace = useCallback(async () => {
    if (templateBusyId !== null || !online) return;
    void haptics.impact("medium");
    setTemplateBusyId("export-space");
    setTemplateError(null);
    setTemplateNotice(null);
    try {
      const exported = await calls.exportTemplate(currentSpaceId);
      const customName = templateSpaceName.trim();
      const payload = customName ? { ...exported, name: customName } : exported;
      await Share.share({
        title: payload.name,
        message: JSON.stringify(payload, null, 2),
      });
      setTemplateNotice(t("portfolio.templates.exported"));
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setTemplateError(errorMessage(failure, t("portfolio.templates.exportFailed")));
    } finally {
      setTemplateBusyId(null);
    }
  }, [calls, currentSpaceId, errorMessage, online, t, templateBusyId, templateSpaceName]);

  const decideTemplateImport = useCallback(
    (record: TemplateImport, decision: "build" | "stop") => {
      if (templateBusyId !== null || !online) return;
      const run = async () => {
        void haptics.impact("medium");
        setTemplateBusyId(record.id);
        setTemplateError(null);
        setTemplateNotice(null);
        try {
          const updated = await calls.decideImport(record.id, decision);
          setImports((list) => [updated, ...list.filter((entry) => entry.id !== updated.id)]);
          void actions.spacesStore.load(serverId);
          void haptics.notification("success");
        } catch (failure) {
          void haptics.notification("error");
          setTemplateError(errorMessage(failure, t("portfolio.templates.decideFailed")));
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
    [actions.spacesStore, calls, errorMessage, online, serverId, spaceName, t, templateBusyId],
  );

  const spaceValueAgents = useMemo(
    () => (valueReport?.agents ?? []).filter((row) => membership.agentInCurrent(row.agentId)),
    [membership, valueReport?.agents],
  );

  const spaceRealityReports = useMemo(
    () => (realityPage?.reports ?? []).filter((report) => report.spaceId === currentSpaceId),
    [currentSpaceId, realityPage?.reports],
  );

  const selectedRealityReport = useMemo(
    () => spaceRealityReports.find((report) => report.id === selectedRealityReportId) ?? null,
    [selectedRealityReportId, spaceRealityReports],
  );

  const qualityByAgent = useMemo(() => {
    const map = new Map<string, AgentQuality>();
    for (const entry of qualityPage?.agents ?? []) {
      map.set(entry.agentId, entry);
    }
    return map;
  }, [qualityPage?.agents]);

  const tabOptions = useMemo(
    () => [
      { value: "value" as const, label: t("portfolio.tab.value") },
      { value: "reality" as const, label: t("portfolio.tab.reality") },
      { value: "quality" as const, label: t("portfolio.tab.quality") },
      { value: "templates" as const, label: t("portfolio.tab.templates") },
    ],
    [t],
  );

  const selectedOutcomeAgent = useMemo(
    () => (outcomeAgentId ? spaceAgents.find((agent) => agent.id === outcomeAgentId) : undefined),
    [outcomeAgentId, spaceAgents],
  );

  const valueKeyExtractor = useCallback((row: ValueReport["agents"][number]) => row.agentId, []);
  const qualityKeyExtractor = useCallback((agent: MobileAgent) => agent.id, []);

  const renderValueAgent = useCallback(
    ({ item }: { item: ValueReport["agents"][number] }) => (
      <ValueAgentCard
        row={item}
        name={agentName(item.agentId)}
        formatUsdNumber={formatUsdNumber}
        formatTenths={formatTenths}
      />
    ),
    [agentName, formatTenths, formatUsdNumber],
  );

  const handleOpenSuite = useCallback((agentId: string) => {
    setSuiteModalAgentId(agentId);
  }, []);

  const renderQualityAgent = useCallback(
    ({ item }: { item: MobileAgent }) => (
      <QualityAgentCard
        agent={item}
        entry={qualityByAgent.get(item.id)}
        runResult={latestSuiteRuns[item.id]}
        fgColor={fgColor}
        mutedColor={mutedColor}
        formatTenths={formatTenths}
        onOpenSuite={handleOpenSuite}
      />
    ),
    [fgColor, formatTenths, handleOpenSuite, latestSuiteRuns, mutedColor, qualityByAgent],
  );

  const unavailableMessage = !server
    ? t("mobile.server.unavailable")
    : !online
      ? t("mobile.browser.status.offline")
      : !forkHost
        ? t("error.team.workspaceUnsupported")
        : !isAdmin
          ? t("error.team.adminRequired")
          : null;

  const ready = !unavailableMessage && !loading && !loadError;

  const segmentBar = <UsageSegments options={tabOptions} value={tab} onChange={setTab} />;

  const valueHeader = (
    <View className="gap-4 pb-3">
      {segmentBar}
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

        {valueError ? (
          <View className="flex-row items-center justify-between gap-3 rounded-grouped bg-grouped px-3.5 py-2.5">
            <Typography.Paragraph
              accessibilityRole="alert"
              className="min-w-0 flex-1 text-danger-text"
              style={typeScale.small}
            >
              {valueError}
            </Typography.Paragraph>
            <Button variant="secondary" size="sm" onPress={() => void loadAll(days)}>
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : null}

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

        <Typography.Paragraph weight="medium" className="px-1 text-muted" style={typeScale.caption}>
          {t("portfolio.value.agents")}
        </Typography.Paragraph>
      </View>
    </View>
  );

  const valueFooter = (
    <View className="gap-3 pt-4">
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
            setRatingError(null);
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
                onChangeText={(next) => {
                  setOutcomeTitle(next);
                  setRatingError(null);
                }}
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
                onChangeText={(next) => {
                  setOutcomeWorth(next);
                  setRatingError(null);
                }}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={mutedColor}
                className="rounded-xl bg-control px-3 py-2.5 text-foreground"
              />
            </View>
            <AgentPickerTrigger
              label={t("portfolio.value.who")}
              selectedAgent={selectedOutcomeAgent}
              serverId={serverId}
              fallbackLabel={t("portfolio.value.wholeSpace")}
              onPress={() => setRateAgentPickerOpen(true)}
            />
            {ratingError ? (
              <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.small}>
                {ratingError}
              </Typography.Paragraph>
            ) : null}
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
  );

  const qualityHeader = (
    <View className="gap-4 pb-3">
      {segmentBar}
      <View className="gap-3">
        <View className="flex-row items-center gap-2 px-1">
          <CheckCircle2 size={16} color={mutedColor} strokeWidth={2} />
          <Typography.Heading type="h4">{t("portfolio.tab.quality")}</Typography.Heading>
        </View>

        <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
          <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
            {t("portfolio.quality.hint")}
          </Typography.Paragraph>

          {qualityError ? (
            <View className="flex-row items-center justify-between gap-3">
              <Typography.Paragraph
                accessibilityRole="alert"
                className="min-w-0 flex-1 text-danger-text"
                style={typeScale.small}
              >
                {qualityError}
              </Typography.Paragraph>
              <Button variant="secondary" size="sm" onPress={() => void loadAll(days)}>
                <Button.Label>{t("common.retry")}</Button.Label>
              </Button>
            </View>
          ) : null}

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
        </View>
      </View>
    </View>
  );

  return (
    <View className="flex-1 bg-background">
      {ready && tab === "value" ? (
        <FlatList
          className="flex-1"
          data={spaceValueAgents}
          keyExtractor={valueKeyExtractor}
          renderItem={renderValueAgent}
          ItemSeparatorComponent={PortfolioRowSeparator}
          ListHeaderComponent={valueHeader}
          ListFooterComponent={valueFooter}
          ListEmptyComponent={
            <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("portfolio.value.noAgents")}
              </Typography.Paragraph>
            </View>
          }
          renderScrollComponent={renderKeyboardAwareScroll}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 32 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            canAccess ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
          }
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={7}
        />
      ) : ready && tab === "quality" ? (
        <FlatList
          className="flex-1"
          data={spaceAgents}
          keyExtractor={qualityKeyExtractor}
          renderItem={renderQualityAgent}
          ItemSeparatorComponent={PortfolioRowSeparator}
          ListHeaderComponent={qualityHeader}
          ListEmptyComponent={
            <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("portfolio.value.noAgents")}
              </Typography.Paragraph>
            </View>
          }
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 32 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            canAccess ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
          }
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={7}
        />
      ) : (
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
              {segmentBar}

              {/* 2. Reality Check Card */}
              {tab === "reality" ? (
                <View className="gap-3">
                  <View className="flex-row items-center gap-2 px-1">
                    <ShieldCheck size={16} color={mutedColor} strokeWidth={2} />
                    <Typography.Heading type="h4">{t("portfolio.tab.reality")}</Typography.Heading>
                  </View>

                  <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                      {t("portfolio.reality.hint")}
                    </Typography.Paragraph>

                    {realityError ? (
                      <View className="flex-row items-center justify-between gap-3">
                        <Typography.Paragraph
                          accessibilityRole="alert"
                          className="min-w-0 flex-1 text-danger-text"
                          style={typeScale.small}
                        >
                          {realityError}
                        </Typography.Paragraph>
                        <Button variant="secondary" size="sm" onPress={() => void loadAll(days)}>
                          <Button.Label>{t("common.retry")}</Button.Label>
                        </Button>
                      </View>
                    ) : null}

                    {realityPage?.settings ? (
                      <View className="gap-2.5">
                        <View className="gap-1">
                          <SettingsSwitch
                            label={t("portfolio.reality.weekly")}
                            value={realityPage.settings.enabled}
                            disabled={updatingRealitySettings || !online}
                            dark={dark}
                            onValueChange={(enabled) => void updateRealitySettings({ enabled })}
                          />
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {t("portfolio.reality.weeklyHint", {
                              day: t(WEEKDAYS[realityPage.settings.weekday] ?? WEEKDAYS[1]),
                              hour: String(realityPage.settings.hour).padStart(2, "0"),
                            })}
                          </Typography.Paragraph>
                        </View>

                        <View className="gap-1.5">
                          <View className="flex-row items-center justify-between gap-2">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.reality.dayLabel")}
                            </Typography.Paragraph>
                            <View className="flex-row items-center gap-1.5">
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t("portfolio.reality.weeklyHint", {
                                  day: t(WEEKDAYS[realityPage.settings.weekday] ?? WEEKDAYS[1]),
                                  hour: String((realityPage.settings.hour + 23) % 24).padStart(2, "0"),
                                })}
                                disabled={updatingRealitySettings || !online}
                                onPress={() =>
                                  void updateRealitySettings({
                                    hour: (realityPage.settings.hour + 23) % 24,
                                  })
                                }
                                className="h-7 w-7 items-center justify-center rounded-full bg-control"
                                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                              >
                                <Minus size={13} color={fgColor} strokeWidth={2} />
                              </Pressable>
                              <Typography.Paragraph
                                weight="medium"
                                className="text-foreground"
                                style={typeScale.caption}
                              >
                                {`${String(realityPage.settings.hour).padStart(2, "0")}:00`}
                              </Typography.Paragraph>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t("portfolio.reality.weeklyHint", {
                                  day: t(WEEKDAYS[realityPage.settings.weekday] ?? WEEKDAYS[1]),
                                  hour: String((realityPage.settings.hour + 1) % 24).padStart(2, "0"),
                                })}
                                disabled={updatingRealitySettings || !online}
                                onPress={() =>
                                  void updateRealitySettings({
                                    hour: (realityPage.settings.hour + 1) % 24,
                                  })
                                }
                                className="h-7 w-7 items-center justify-center rounded-full bg-control"
                                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                              >
                                <Plus size={13} color={fgColor} strokeWidth={2} />
                              </Pressable>
                            </View>
                          </View>
                          <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerClassName="flex-row gap-1.5"
                          >
                            {WEEKDAYS.map((dayKey, index) => {
                              const selected = realityPage.settings.weekday === index;
                              return (
                                <Pressable
                                  key={dayKey}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected }}
                                  disabled={updatingRealitySettings || !online}
                                  onPress={() => void updateRealitySettings({ weekday: index })}
                                  className={
                                    selected
                                      ? "rounded-full bg-accent px-3 py-1.5"
                                      : "rounded-full bg-control px-3 py-1.5"
                                  }
                                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                                >
                                  <Typography.Paragraph
                                    weight={selected ? "semibold" : "medium"}
                                    className={selected ? "text-accent-foreground" : "text-foreground"}
                                    style={typeScale.caption}
                                  >
                                    {t(dayKey)}
                                  </Typography.Paragraph>
                                </Pressable>
                              );
                            })}
                          </ScrollView>
                        </View>
                      </View>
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
                        {spaceRealityReports.map((report) => {
                          const timestamp = Date.parse(report.at);
                          const previewClaims = [
                            ...report.claims.filter((claim) => claim.evidence === "missing"),
                            ...report.claims.filter((claim) => claim.evidence !== "missing"),
                          ].slice(0, 2);
                          return (
                            <Pressable
                              key={report.id}
                              accessibilityRole="button"
                              onPress={() => {
                                void haptics.selection();
                                setSelectedRealityReportId(report.id);
                              }}
                              className="gap-2 rounded-xl bg-control/60 p-3"
                              style={({ pressed }) => ({
                                borderCurve: "continuous",
                                opacity: pressed ? 0.78 : 1,
                              })}
                            >
                              <View className="flex-row items-center justify-between gap-2">
                                <Typography.Paragraph weight="semibold" style={typeScale.small}>
                                  {Number.isFinite(timestamp)
                                    ? format.date(timestamp, { dateStyle: "medium" })
                                    : report.at}
                                </Typography.Paragraph>
                                <View className="flex-row items-center gap-1.5">
                                  <Typography.Paragraph
                                    weight="semibold"
                                    className={report.flagged > 0 ? "text-warning-text" : "text-muted"}
                                    style={typeScale.caption}
                                  >
                                    {t("portfolio.reality.flagged", { count: report.flagged })}
                                  </Typography.Paragraph>
                                  <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                                </View>
                              </View>
                              <Typography.Paragraph
                                className="text-text-secondary"
                                numberOfLines={3}
                                style={typeScale.small}
                              >
                                {report.summary}
                              </Typography.Paragraph>
                              {keyedEntries(
                                previewClaims,
                                (claim) => `${report.id}-${claim.kind}-${claim.evidence}-${claim.text}`,
                              ).map(({ item: claim, key }) => (
                                <View key={key} className="gap-0.5 border-t border-grouped-border pt-2">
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
                                  <Typography.Paragraph numberOfLines={2} style={typeScale.small}>
                                    {claim.text}
                                  </Typography.Paragraph>
                                </View>
                              ))}
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                </View>
              ) : null}

              {/* 4. Templates List */}
              {tab === "templates" ? (
                <View className="gap-3">
                  <View className="flex-row items-center gap-2 px-1">
                    <Sparkles size={16} color={mutedColor} strokeWidth={2} />
                    <Typography.Heading type="h4">{t("portfolio.tab.templates")}</Typography.Heading>
                  </View>

                  <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
                    {t("portfolio.templates.hint")}
                  </Typography.Paragraph>

                  {templateError ? (
                    <View className="flex-row items-center justify-between gap-3 rounded-grouped bg-grouped px-3.5 py-2.5">
                      <Typography.Paragraph
                        accessibilityRole="alert"
                        className="min-w-0 flex-1 text-danger-text"
                        style={typeScale.small}
                      >
                        {templateError}
                      </Typography.Paragraph>
                      <Button variant="secondary" size="sm" onPress={() => void loadAll(days)}>
                        <Button.Label>{t("common.retry")}</Button.Label>
                      </Button>
                    </View>
                  ) : null}

                  {templateNotice ? (
                    <Typography.Paragraph className="px-1 text-success-text" style={typeScale.small}>
                      {templateNotice}
                    </Typography.Paragraph>
                  ) : null}

                  {/* Optional custom space name for template creation / export */}
                  <View className="gap-1.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("portfolio.templates.name")}
                    </Typography.Paragraph>
                    <TextInput
                      value={templateSpaceName}
                      onChangeText={setTemplateSpaceName}
                      maxLength={60}
                      placeholder={t("portfolio.templates.namePlaceholder")}
                      placeholderTextColor={mutedColor}
                      className="rounded-xl bg-control px-3 py-2.5 text-foreground"
                    />
                  </View>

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
                              <Typography.Paragraph
                                weight="medium"
                                className="text-accent-text"
                                style={typeScale.caption}
                              >
                                {t(IMPORT_STATE_LABEL[record.state])}
                              </Typography.Paragraph>
                            </View>
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {t("portfolio.templates.from", { template: record.templateName })}
                            </Typography.Paragraph>

                            {record.validation ? (
                              <View
                                className="gap-1 rounded-xl bg-control/60 p-3"
                                style={{ borderCurve: "continuous" }}
                              >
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
                                  <Button.Label>
                                    {busy ? t("common.loading") : t("portfolio.templates.build")}
                                  </Button.Label>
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

                  {/* Template JSON import & current space export */}
                  <View className="gap-3 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: templateFileOpen }}
                      onPress={() => {
                        void haptics.selection();
                        setTemplateFileOpen((open) => !open);
                      }}
                      className="flex-row items-center justify-between gap-2"
                    >
                      <Typography.Paragraph weight="semibold" style={typeScale.small}>
                        {t("portfolio.templates.fileTitle")}
                      </Typography.Paragraph>
                      {templateFileOpen ? (
                        <ChevronDown size={15} color={mutedColor} strokeWidth={2} />
                      ) : (
                        <ChevronRight size={15} color={mutedColor} strokeWidth={2} />
                      )}
                    </Pressable>

                    {templateFileOpen ? (
                      <View className="gap-3 pt-0.5">
                        <TextInput
                          value={templateFileJson}
                          onChangeText={setTemplateFileJson}
                          multiline
                          textAlignVertical="top"
                          placeholder={t("portfolio.templates.filePlaceholder")}
                          placeholderTextColor={mutedColor}
                          className="min-h-24 rounded-xl bg-control px-3 py-2.5 text-foreground"
                        />
                        <View className="flex-row flex-wrap gap-2">
                          <Button
                            variant="primary"
                            size="sm"
                            className="flex-1"
                            isDisabled={templateBusyId !== null || !online || !templateFileJson.trim()}
                            onPress={() => void importFromTemplateFile()}
                          >
                            <Button.Label>
                              {templateBusyId === "file-import" ? t("common.loading") : t("portfolio.templates.import")}
                            </Button.Label>
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            isDisabled={templateBusyId !== null || !online}
                            onPress={() => void exportCurrentSpace()}
                          >
                            <ShareIcon size={13} color={fgColor} strokeWidth={2} />
                            <Button.Label>
                              {templateBusyId === "export-space"
                                ? t("common.loading")
                                : t("portfolio.templates.export", { space: spaceName(currentSpaceId) })}
                            </Button.Label>
                          </Button>
                        </View>
                      </View>
                    ) : null}
                  </View>
                </View>
              ) : null}
            </>
          )}
        </StyledKeyboardAwareScrollView>
      )}

      <AgentPickerModal
        visible={rateAgentPickerOpen}
        agents={spaceAgents}
        serverId={serverId}
        selectedId={outcomeAgentId}
        title={t("portfolio.value.who")}
        allowAll
        allOptionLabel={t("portfolio.value.wholeSpace")}
        onSelect={setOutcomeAgentId}
        onClose={() => setRateAgentPickerOpen(false)}
      />

      <SuiteModal
        agentId={suiteModalAgentId}
        agentName={suiteModalAgentId ? agentName(suiteModalAgentId) : ""}
        quality={suiteModalAgentId ? qualityByAgent.get(suiteModalAgentId) : undefined}
        calls={calls}
        online={online}
        dark={dark}
        insets={insets}
        onClose={() => setSuiteModalAgentId(null)}
        onRunCompleted={handleSuiteRunCompleted}
        onSuiteLoaded={handleSuiteLoaded}
      />

      <RealityReportModal
        report={selectedRealityReport}
        agentName={agentName}
        insets={insets}
        onClose={() => setSelectedRealityReportId(null)}
      />
    </View>
  );
}
