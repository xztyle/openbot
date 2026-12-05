import type { AgentApprovalsView } from "@openbot/contracts/agent-approvals";
import { agentManagers } from "@openbot/contracts/agent-org";
import {
  FAILOVER_STEPS,
  type FailoverStep,
  GUARDRAIL_BOUNDS,
  GUARDRAIL_CHAIN_LIMIT,
  GUARDRAIL_LIMIT_KEYS,
  GUARDRAIL_PROVIDERS,
  GUARDRAIL_RUN_KEYS,
  type GuardrailChainChoice,
  type GuardrailEventKind,
  type GuardrailFullLimits,
  type GuardrailLimitKey,
  type GuardrailPolicy,
  type GuardrailProvider,
  type GuardrailRunKey,
  type GuardrailRunLimits,
  type GuardrailsView,
  type SubscriptionWindowMeter,
} from "@openbot/contracts/guardrails";
import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  OWNER_ONLY_TRUST_ACTIONS,
  resolveTrustRule,
  TRUST_ACTIONS,
  TRUST_AUDIT_CATEGORIES,
  TRUST_AUDIT_OUTCOMES,
  TRUST_BUDGET_SCOPES,
  TRUST_LIMITS,
  TRUST_ROLES,
  TRUST_RULES,
  type TrustAction,
  type TrustAgentPlacement,
  type TrustAuditCategory,
  type TrustAuditEntry,
  type TrustAuditOutcome,
  type TrustBudget,
  type TrustBudgetScope,
  type TrustOverrides,
  type TrustPolicy,
  type TrustPolicyView,
  type TrustRule,
  type TrustRuleSource,
  trustAuditCsv,
} from "@openbot/contracts/trust-control";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostTrustCalls } from "@openbot/team-client/trust-port";
import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { useLocalSearchParams } from "expo-router";
import { HeaderHeightContext, usePreventRemove } from "expo-router/react-navigation";
import * as Sharing from "expo-sharing";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import PauseCircle from "lucide-react-native/icons/circle-pause";
import Download from "lucide-react-native/icons/download";
import Pencil from "lucide-react-native/icons/pencil";
import Play from "lucide-react-native/icons/play";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { AgentPickerModal, AgentPickerTrigger } from "@/features/business/components/agent-picker-modal";
import { refreshDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { agentSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { openAgentChat } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type TrustTab = "permissions" | "audit" | "guardrails" | "failover";
type TrustOverrideLevel = "agents" | "teams" | "spaces";
type ProviderOffDuration = "always" | "hour" | "today";

const AUDIT_PAGE_SIZE = 100;
const PASS_MINUTES = [0, 10, 30, 60, 120, 240] as const;
const INHERIT_VALUE = "__inherit__";
const NONE_VALUE = "__none__";
const MILLION = 1_000_000;

function isTrustTab(value: string | undefined): value is TrustTab {
  return value === "permissions" || value === "audit" || value === "guardrails" || value === "failover";
}

const ACTION_LABEL = {
  pay: "trust.action.pay",
  launch_ads: "trust.action.launchAds",
  publish: "trust.action.publish",
  email: "trust.action.email",
  create_agent: "trust.action.createAgent",
  delete: "trust.action.delete",
} as const satisfies Record<TrustAction, MobileTextKey>;

const RULE_LABEL = {
  allow: "trust.rule.allow",
  ask: "trust.rule.ask",
  deny: "trust.rule.deny",
} as const satisfies Record<TrustRule, MobileTextKey>;

const SOURCE_LABEL = {
  agent: "trust.source.agent",
  team: "trust.source.team",
  space: "trust.source.space",
  role: "trust.source.role",
} as const satisfies Record<TrustRuleSource, MobileTextKey>;

const SCOPE_LABEL = {
  all: "trust.scope.all",
  space: "trust.scope.space",
  team: "trust.scope.team",
  agent: "trust.scope.agent",
} as const satisfies Record<TrustBudgetScope, MobileTextKey>;

const CATEGORY_LABEL = {
  spend: "trust.category.spend",
  publish: "trust.category.publish",
  send: "trust.category.send",
  delete: "trust.category.delete",
  create_agent: "trust.category.createAgent",
  policy: "trust.category.policy",
  approval: "trust.category.approval",
  decision: "trust.category.decision",
  secret: "trust.category.secret",
  sign_in: "trust.category.signIn",
} as const satisfies Record<TrustAuditCategory, MobileTextKey>;

const OUTCOME_LABEL = {
  allowed: "trust.outcome.allowed",
  approved: "trust.outcome.approved",
  declined: "trust.outcome.declined",
  refused: "trust.outcome.refused",
  answered: "trust.outcome.answered",
  timed_out: "trust.outcome.timedOut",
  changed: "trust.outcome.changed",
} as const satisfies Record<TrustAuditOutcome, MobileTextKey>;

const STEP_LABEL = {
  claude: "trust.guardrails.step.claude",
  "codex-plan": "trust.guardrails.step.codexPlan",
  "codex-credits": "trust.guardrails.step.codexCredits",
  none: "trust.guardrails.step.none",
} as const satisfies Record<FailoverStep, MobileTextKey>;

const PROVIDER_LABEL = {
  claude: "trust.guardrails.providers.claude",
  codex: "trust.guardrails.providers.codex",
  minimax: "trust.guardrails.providers.minimax",
  antigravity: "trust.guardrails.providers.antigravity",
} as const satisfies Record<GuardrailProvider, MobileTextKey>;

const OFF_FOR_LABEL = {
  always: "trust.guardrails.providers.for.always",
  hour: "trust.guardrails.providers.for.hour",
  today: "trust.guardrails.providers.for.today",
} as const satisfies Record<ProviderOffDuration, MobileTextKey>;

const LIMIT_LABEL = {
  turnsPerDay: "trust.guardrails.limit.turns",
  tokensPerDay: "trust.guardrails.limit.tokens",
  costUsdPerDay: "trust.guardrails.limit.cost",
  windowSharePercent: "trust.guardrails.limit.share",
} as const satisfies Record<GuardrailLimitKey, MobileTextKey>;

const RUN_LABEL = {
  maxSteps: "trust.guardrails.run.steps",
  maxTokens: "trust.guardrails.limit.tokens",
  maxMinutes: "trust.guardrails.run.minutes",
} as const satisfies Record<GuardrailRunKey, MobileTextKey>;

const SANDBOX_LABEL = {
  landings: "trust.sandbox.landings",
  ads: "trust.sandbox.ads",
  emails: "trust.sandbox.emails",
} as const;

function computePlacement(
  agents: readonly MobileAgent[],
  spaceOf: (agentId: string) => string,
  agentId: string,
): TrustAgentPlacement {
  const spaceId = spaceOf(agentId);
  const managers = agentManagers(agents.filter((agent) => spaceOf(agent.id) === spaceId));
  const chain: string[] = [];
  let current = managers.get(agentId) ?? null;
  while (current && !chain.includes(current) && chain.length < 32) {
    chain.push(current);
    current = managers.get(current) ?? null;
  }
  const leads = chain.length === 0 || [...managers.values()].includes(agentId);
  return { agentId, spaceId, role: leads ? "lead" : "member", managers: chain };
}

function withOverride(
  policy: TrustPolicy,
  level: TrustOverrideLevel,
  id: string,
  action: TrustAction,
  rule: TrustRule | null,
): TrustPolicy {
  const current: TrustOverrides = { ...(policy[level][id] ?? {}) };
  if (rule) current[action] = rule;
  else delete current[action];
  const map = { ...policy[level] };
  if (TRUST_ACTIONS.some((key) => current[key])) map[id] = current;
  else delete map[id];
  return { ...policy, [level]: map };
}

function withoutOverride(policy: TrustPolicy, level: TrustOverrideLevel, id: string): TrustPolicy {
  const map = { ...policy[level] };
  delete map[id];
  return { ...policy, [level]: map };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function parseBudgetAmount(raw: string): { value: number | undefined; invalid: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: undefined, invalid: false };
  const parsed = Number(trimmed.replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > TRUST_LIMITS.amount) {
    return { value: undefined, invalid: true };
  }
  return { value: parsed, invalid: false };
}

function chainChoiceKey(provider: string, model: string): string {
  return `${provider}:${model}`;
}

function outcomeToneClass(outcome: TrustAuditOutcome) {
  if (outcome === "approved" || outcome === "allowed") return "text-success-text";
  if (outcome === "declined" || outcome === "refused") return "text-danger-text";
  if (outcome === "timed_out" || outcome === "changed") return "text-warning-text";
  return "text-muted";
}

interface BudgetModalState {
  mode: "add" | "edit";
  budget: TrustBudget;
}

/**
 * Trust screen for phone:
 * - Permissions (editable policy: enforcement, role defaults, approvers, agent/team/space overrides, sandbox, pass duration, spending budgets)
 * - Audit Trail (filterable by agent, category, outcome, search + Export CSV)
 * - Guardrails (KPIs, active pauses with Resume, usage meters, editable daily/per-run/alert/stuck limits, recent events with Allow once)
 * - Failover (editable provider kill-switches, failover toggles/threshold, default and per-model fallback chains, live failover status)
 */
export function TrustScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const params = useLocalSearchParams<{ serverId?: string; tab?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = (Array.isArray(params.serverId) ? params.serverId[0] : params.serverId) || activeServer.id;
  const paramTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  const server = servers.find((item) => item.id === serverId);
  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const isOwner = server?.role === "owner";
  const canAccess = online && forkHost && isAdmin;

  const spaces = useServerSpaces(serverId);
  const calls = useMemo(() => hostTrustCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [foreground, muted, accentForeground, warning] = useThemeColor([
    "foreground",
    "muted",
    "accent-foreground",
    "warning",
  ]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const warningColor = String(warning);
  const dangerTextColor = String(useCSSVariable("--openbot-danger-text"));
  const dark = isDarkTheme(theme);
  const colorScheme = dark ? "dark" : "light";

  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const managers = useMemo(() => {
    const managerIds = new Set(
      serverAgents.flatMap((agent) => (agent.reportsToAgentId ? [agent.reportsToAgentId] : [])),
    );
    return serverAgents.filter((agent) => managerIds.has(agent.id));
  }, [serverAgents]);
  const agentName = useCallback((id: string) => agentsById.get(id)?.name ?? id, [agentsById]);
  const spaceName = useCallback(
    (id: string) => spaces.data.spaces.find((space) => space.id === id)?.name ?? id,
    [spaces.data.spaces],
  );
  const spaceOf = useCallback((agentId: string) => agentSpaceFromSnapshot(spaces, agentId), [spaces]);

  const [tab, setTab] = useState<TrustTab>(() => (isTrustTab(paramTab) ? paramTab : "permissions"));
  useEffect(() => {
    if (isTrustTab(paramTab)) setTab(paramTab);
  }, [paramTab]);
  const [refreshing, setRefreshing] = useState(false);

  // --- Permissions state ---
  const [policyView, setPolicyView] = useState<TrustPolicyView | null>(null);
  const [policyDraft, setPolicyDraft] = useState<TrustPolicy | null>(null);
  const [approvalsView, setApprovalsView] = useState<Pick<AgentApprovalsView, "week" | "previousWeek"> | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policySaveError, setPolicySaveError] = useState<string | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [budgetModal, setBudgetModal] = useState<BudgetModalState | null>(null);
  const policyRunRef = useRef(0);
  const policySaveLockRef = useRef(false);

  const policyDirty = useMemo(
    () => policyView !== null && policyDraft !== null && !sameJson(policyView.policy, policyDraft),
    [policyDraft, policyView],
  );
  const policyDirtyRef = useRef(false);
  policyDirtyRef.current = policyDirty;

  const effectiveAgentId =
    selectedAgentId && agentsById.has(selectedAgentId) ? selectedAgentId : (serverAgents[0]?.id ?? "");

  const loadPolicy = useCallback(
    async (forceResetDraft = false) => {
      if (!canAccess) return;
      const run = ++policyRunRef.current;
      setPolicyLoading(true);
      setPolicyError(null);
      try {
        const [nextPolicy, nextApprovals] = await Promise.allSettled([calls.policy(), calls.approvals()]);
        if (run !== policyRunRef.current) return;
        if (nextPolicy.status === "fulfilled") {
          setPolicyView(nextPolicy.value);
          setPolicyDraft((current) =>
            forceResetDraft || current === null || !policyDirtyRef.current ? nextPolicy.value.policy : current,
          );
        } else {
          setPolicyError(errorMessage(nextPolicy.reason, t("trust.loadFailed")));
        }
        if (nextApprovals.status === "fulfilled") {
          setApprovalsView({
            week: nextApprovals.value.week,
            previousWeek: nextApprovals.value.previousWeek,
          });
        }
      } finally {
        if (run === policyRunRef.current) setPolicyLoading(false);
      }
    },
    [calls, canAccess, errorMessage, t],
  );

  const updatePolicyDraft = useCallback((update: (policy: TrustPolicy) => TrustPolicy) => {
    setPolicySaveError(null);
    setPolicyDraft((current) => (current ? update(current) : current));
  }, []);

  const resetPolicyDraft = useCallback(() => {
    if (!policyView || policySaving) return;
    void haptics.selection();
    setPolicySaveError(null);
    setPolicyDraft(policyView.policy);
  }, [policySaving, policyView]);

  const savePolicy = useCallback(async () => {
    if (!policyDraft || !online || policySaveLockRef.current) return;
    policySaveLockRef.current = true;
    setPolicySaving(true);
    setPolicySaveError(null);
    void haptics.impact("medium");
    try {
      const saved = await calls.save(policyDraft);
      setPolicyView(saved);
      setPolicyDraft(saved.policy);
      void refreshDecisionQueue(serverId);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setPolicySaveError(errorMessage(failure, t("trust.saveFailed")));
    } finally {
      policySaveLockRef.current = false;
      setPolicySaving(false);
    }
  }, [calls, errorMessage, online, policyDraft, serverId, t]);

  // --- Audit state ---
  const [auditAgentId, setAuditAgentId] = useState<string>("");
  const [auditCategory, setAuditCategory] = useState<TrustAuditCategory | "">("");
  const [auditOutcome, setAuditOutcome] = useState<TrustAuditOutcome | "">("");
  const [auditSearch, setAuditSearch] = useState<string>("");
  const [debouncedAuditSearch, setDebouncedAuditSearch] = useState<string>("");
  useEffect(() => {
    const trimmed = auditSearch.trim();
    if (trimmed === debouncedAuditSearch) return;
    const timer = setTimeout(() => setDebouncedAuditSearch(trimmed), 250);
    return () => clearTimeout(timer);
  }, [auditSearch, debouncedAuditSearch]);
  const [auditEntries, setAuditEntries] = useState<TrustAuditEntry[] | null>(null);
  const auditEntriesRef = useRef<TrustAuditEntry[] | null>(null);
  auditEntriesRef.current = auditEntries;
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const auditRunRef = useRef(0);

  const buildAuditQuery = useCallback(
    (before?: string) => ({
      limit: AUDIT_PAGE_SIZE,
      ...(before ? { before } : {}),
      ...(auditCategory ? { category: auditCategory } : {}),
      ...(auditOutcome ? { outcome: auditOutcome } : {}),
      ...(auditAgentId ? { agentId: auditAgentId } : {}),
      ...(debouncedAuditSearch ? { text: debouncedAuditSearch } : {}),
    }),
    [auditAgentId, auditCategory, auditOutcome, debouncedAuditSearch],
  );

  const loadAudit = useCallback(
    async (append = false) => {
      if (!canAccess) return;
      const run = append ? auditRunRef.current : ++auditRunRef.current;
      setAuditLoading(true);
      setAuditError(null);
      try {
        const before = append ? auditEntriesRef.current?.at(-1)?.at : undefined;
        const page = await calls.audit(buildAuditQuery(before));
        if (run !== auditRunRef.current) return;
        setAuditEntries((current) => (append ? [...(current ?? []), ...page] : page));
        setAuditHasMore(page.length === AUDIT_PAGE_SIZE);
      } catch (failure) {
        if (run === auditRunRef.current) {
          setAuditError(errorMessage(failure, t("trust.audit.loadFailed")));
        }
      } finally {
        if (run === auditRunRef.current) setAuditLoading(false);
      }
    },
    [buildAuditQuery, calls, canAccess, errorMessage, t],
  );

  const exportCsv = useCallback(async () => {
    if (exportingCsv || !canAccess) return;
    void haptics.impact("soft");
    setExportingCsv(true);
    let tempFile: File | null = null;
    try {
      const rows = await calls.audit({ ...buildAuditQuery(), limit: 2_000 });
      const csv = trustAuditCsv(rows);
      const day = new Date().toISOString().slice(0, 10);
      if (await Sharing.isAvailableAsync()) {
        tempFile = new File(Paths.cache, `atelier-audit-${day}.csv`);
        tempFile.writeSync(csv);
        await Sharing.shareAsync(tempFile.uri, {
          mimeType: "text/csv",
          UTI: "public.comma-separated-values-text",
          dialogTitle: t("trust.audit.export"),
        });
      } else {
        await Share.share({ message: csv, title: `atelier-audit-${day}.csv` });
      }
    } catch (failure) {
      void haptics.notification("error");
      const text = currentText();
      Alert.alert(text.t("trust.audit.export"), text.errorMessage(failure, text.t("trust.audit.loadFailed")));
    } finally {
      if (tempFile?.exists) tempFile.delete();
      setExportingCsv(false);
    }
  }, [buildAuditQuery, calls, canAccess, exportingCsv, t]);

  // --- Guardrails & Failover state ---
  const [guardrailsView, setGuardrailsView] = useState<GuardrailsView | null>(null);
  const [guardrailsDraft, setGuardrailsDraft] = useState<GuardrailPolicy | null>(null);
  const [guardrailsResetVersion, setGuardrailsResetVersion] = useState(0);
  const [guardrailsError, setGuardrailsError] = useState<string | null>(null);
  const [guardrailsSaveError, setGuardrailsSaveError] = useState<string | null>(null);
  const [guardrailsLoading, setGuardrailsLoading] = useState(false);
  const [guardrailsSaving, setGuardrailsSaving] = useState(false);
  const [resumingKey, setResumingKey] = useState<string | null>(null);
  const [allowingEventId, setAllowingEventId] = useState<string | null>(null);
  const guardrailsRunRef = useRef(0);
  const guardrailsSaveLockRef = useRef(false);
  const guardrailsActionLockRef = useRef(false);

  const guardrailsDirty = useMemo(
    () => guardrailsView !== null && guardrailsDraft !== null && !sameJson(guardrailsView.policy, guardrailsDraft),
    [guardrailsDraft, guardrailsView],
  );
  const guardrailsDirtyRef = useRef(false);
  guardrailsDirtyRef.current = guardrailsDirty;

  const acceptGuardrailsView = useCallback((next: GuardrailsView, forceResetDraft = false) => {
    setGuardrailsView(next);
    setGuardrailsDraft((current) => {
      if (forceResetDraft || current === null || !guardrailsDirtyRef.current) {
        setGuardrailsResetVersion((version) => version + 1);
        return next.policy;
      }
      return current;
    });
  }, []);

  const loadGuardrails = useCallback(
    async (forceResetDraft = false) => {
      if (!canAccess) return;
      const run = ++guardrailsRunRef.current;
      setGuardrailsLoading(true);
      setGuardrailsError(null);
      try {
        const next = await calls.guardrails.view();
        if (run !== guardrailsRunRef.current) return;
        acceptGuardrailsView(next, forceResetDraft);
      } catch (failure) {
        if (run === guardrailsRunRef.current) {
          setGuardrailsError(errorMessage(failure, t("trust.guardrails.loadFailed")));
        }
      } finally {
        if (run === guardrailsRunRef.current) setGuardrailsLoading(false);
      }
    },
    [acceptGuardrailsView, calls, canAccess, errorMessage, t],
  );

  const updateGuardrailsDraft = useCallback((update: (policy: GuardrailPolicy) => GuardrailPolicy) => {
    setGuardrailsSaveError(null);
    setGuardrailsDraft((current) => (current ? update(current) : current));
  }, []);

  const resetGuardrailsDraft = useCallback(() => {
    if (!guardrailsView || guardrailsSaving) return;
    void haptics.selection();
    setGuardrailsSaveError(null);
    setGuardrailsDraft(guardrailsView.policy);
    setGuardrailsResetVersion((version) => version + 1);
  }, [guardrailsSaving, guardrailsView]);

  const saveGuardrails = useCallback(async () => {
    if (!guardrailsDraft || !online || guardrailsSaveLockRef.current) return;
    guardrailsSaveLockRef.current = true;
    setGuardrailsSaving(true);
    setGuardrailsSaveError(null);
    void haptics.impact("medium");
    try {
      const saved = await calls.guardrails.save(guardrailsDraft);
      acceptGuardrailsView(saved, true);
      void refreshDecisionQueue(serverId);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setGuardrailsSaveError(errorMessage(failure, t("trust.guardrails.saveFailed")));
    } finally {
      guardrailsSaveLockRef.current = false;
      setGuardrailsSaving(false);
    }
  }, [acceptGuardrailsView, calls, errorMessage, guardrailsDraft, online, serverId, t]);

  // Reset server-scoped state when switching servers.
  useEffect(() => {
    void serverId;
    policyRunRef.current += 1;
    auditRunRef.current += 1;
    guardrailsRunRef.current += 1;
    policySaveLockRef.current = false;
    guardrailsSaveLockRef.current = false;
    guardrailsActionLockRef.current = false;
    setPolicyView(null);
    setPolicyDraft(null);
    setApprovalsView(null);
    setPolicyError(null);
    setPolicySaveError(null);
    setPolicyLoading(false);
    setPolicySaving(false);
    setBudgetModal(null);
    setAuditEntries(null);
    setAuditHasMore(false);
    setAuditError(null);
    setAuditLoading(false);
    setGuardrailsView(null);
    setGuardrailsDraft(null);
    setGuardrailsResetVersion(0);
    setGuardrailsError(null);
    setGuardrailsSaveError(null);
    setGuardrailsLoading(false);
    setGuardrailsSaving(false);
    setResumingKey(null);
    setAllowingEventId(null);
  }, [serverId]);

  const confirmResumePause = useCallback(
    (scope: "agent" | "space", id: string, label: string) => {
      if (guardrailsActionLockRef.current) return;
      Alert.alert(t("trust.guardrails.resume"), label, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("trust.guardrails.resume"),
          onPress: () => {
            if (guardrailsActionLockRef.current) return;
            void (async () => {
              guardrailsActionLockRef.current = true;
              const key = `${scope}:${id}`;
              setResumingKey(key);
              void haptics.impact("medium");
              try {
                acceptGuardrailsView(await calls.guardrails.resume(scope, id));
                void refreshDecisionQueue(serverId);
                void haptics.notification("success");
              } catch (failure) {
                void haptics.notification("error");
                const text = currentText();
                Alert.alert(
                  text.t("trust.guardrails.resume"),
                  text.errorMessage(failure, text.t("trust.guardrails.saveFailed")),
                );
              } finally {
                guardrailsActionLockRef.current = false;
                setResumingKey(null);
              }
            })();
          },
        },
      ]);
    },
    [acceptGuardrailsView, calls, serverId, t],
  );

  const canAllowOnce = isOwner && Boolean(calls.guardrails.allowOnce);

  const confirmAllowOnce = useCallback(
    (eventId: string, label: string) => {
      const allowOnce = calls.guardrails.allowOnce;
      if (!allowOnce || !isOwner || guardrailsActionLockRef.current) return;
      Alert.alert(t("workspace.today.injectionAllow"), label, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("workspace.today.injectionAllow"),
          onPress: () => {
            if (guardrailsActionLockRef.current) return;
            void (async () => {
              guardrailsActionLockRef.current = true;
              setAllowingEventId(eventId);
              void haptics.impact("medium");
              try {
                acceptGuardrailsView(await allowOnce(eventId));
                void refreshDecisionQueue(serverId);
                void haptics.notification("success");
              } catch (failure) {
                void haptics.notification("error");
                const text = currentText();
                Alert.alert(
                  text.t("workspace.today.injectionAllow"),
                  text.errorMessage(failure, text.t("trust.guardrails.saveFailed")),
                );
              } finally {
                guardrailsActionLockRef.current = false;
                setAllowingEventId(null);
              }
            })();
          },
        },
      ]);
    },
    [acceptGuardrailsView, calls, isOwner, serverId, t],
  );

  // Lazy load per tab
  useEffect(() => {
    if (!canAccess) return;
    if (tab === "permissions" && policyView === null && !policyLoading && !policyError) {
      void loadPolicy(true);
    } else if (
      (tab === "guardrails" || tab === "failover") &&
      guardrailsView === null &&
      !guardrailsLoading &&
      !guardrailsError
    ) {
      void loadGuardrails(true);
    }
  }, [
    canAccess,
    guardrailsError,
    guardrailsLoading,
    guardrailsView,
    loadGuardrails,
    loadPolicy,
    policyError,
    policyLoading,
    policyView,
    tab,
  ]);

  // Reload audit when filters change while on audit tab
  useEffect(() => {
    if (!canAccess || tab !== "audit") return;
    void loadAudit(false);
  }, [canAccess, tab, loadAudit]);

  const onRefresh = useCallback(async () => {
    if (!canAccess) return;
    setRefreshing(true);
    try {
      if (tab === "permissions") await loadPolicy(false);
      else if (tab === "audit") await loadAudit(false);
      else await loadGuardrails(false);
    } finally {
      setRefreshing(false);
    }
  }, [canAccess, loadAudit, loadGuardrails, loadPolicy, tab]);

  const tabItems = useMemo(
    () => [
      { id: "permissions" as const, label: t("trust.org.permissions") },
      { id: "audit" as const, label: t("trust.tab.audit") },
      { id: "guardrails" as const, label: t("trust.tab.guardrails") },
      { id: "failover" as const, label: t("trust.guardrails.order") },
    ],
    [t],
  );

  const [auditAgentPickerOpen, setAuditAgentPickerOpen] = useState(false);

  const selectedAuditAgent = useMemo(
    () => (auditAgentId ? serverAgents.find((agent) => agent.id === auditAgentId) : undefined),
    [auditAgentId, serverAgents],
  );

  const categoryFilterActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [{ id: "__all__", title: t("trust.audit.allCategories") }];
    for (const category of TRUST_AUDIT_CATEGORIES) {
      items.push({ id: category, title: t(CATEGORY_LABEL[category]) });
    }
    return items;
  }, [t]);

  const outcomeFilterActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [{ id: "__all__", title: t("trust.audit.allOutcomes") }];
    for (const outcome of TRUST_AUDIT_OUTCOMES) {
      items.push({ id: outcome, title: t(OUTCOME_LABEL[outcome]) });
    }
    return items;
  }, [t]);

  const formatClock = useCallback(
    (isoOrSeconds: string | number) => {
      const ms = typeof isoOrSeconds === "number" ? isoOrSeconds * 1000 : Date.parse(isoOrSeconds);
      return Number.isFinite(ms) ? format.date(ms, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";
    },
    [format],
  );

  const windowLabel = useCallback(
    (window: SubscriptionWindowMeter) => {
      if (window.windowDurationMins === null) return t("trust.guardrails.meter");
      return window.windowDurationMins < 24 * 60
        ? t("trust.guardrails.window.hours", { count: Math.round(window.windowDurationMins / 60) })
        : t("trust.guardrails.window.days", { count: Math.round(window.windowDurationMins / (24 * 60)) });
    },
    [t],
  );

  const handleOpenAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      openAgentChat(agentId);
    },
    [actions.spacesStore, serverId],
  );

  const unavailableMessage = !server
    ? t("mobile.server.unavailable")
    : !online
      ? t("mobile.browser.status.offline")
      : !forkHost
        ? t("trust.unsupported")
        : !isAdmin
          ? t("error.team.adminRequired")
          : null;

  const showPolicySaveBar = !unavailableMessage && tab === "permissions" && policyDirty;
  const showGuardrailsSaveBar = !unavailableMessage && (tab === "guardrails" || tab === "failover") && guardrailsDirty;
  const hasStickyBar = showPolicySaveBar || showGuardrailsSaveBar;
  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && (policyDirty || guardrailsDirty), ({ repeat }) => {
    Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
      { text: t("common.unsaved.keepEditing"), style: "cancel" },
      {
        text: t("common.unsaved.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  return (
    <KeyboardAvoidingView
      behavior={isIOS ? "padding" : "height"}
      keyboardVerticalOffset={isIOS ? headerHeight : 0}
      className="flex-1 bg-background"
    >
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: hasStickyBar ? 24 : insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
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
        ) : (
          <>
            {/* 4-tab horizontal segmented selector */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2"
            >
              {tabItems.map((item) => {
                const active = tab === item.id;
                const hasUnsaved =
                  (item.id === "permissions" && policyDirty) ||
                  ((item.id === "guardrails" || item.id === "failover") && guardrailsDirty);
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      if (active) return;
                      void haptics.selection();
                      setTab(item.id);
                    }}
                    className={
                      active
                        ? "flex-row items-center gap-1.5 rounded-full bg-accent px-3.5 py-2"
                        : "flex-row items-center gap-1.5 rounded-full bg-grouped px-3.5 py-2"
                    }
                    style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                  >
                    <Typography.Paragraph
                      weight={active ? "semibold" : "medium"}
                      className={active ? "text-accent-foreground" : "text-foreground"}
                      style={typeScale.small}
                    >
                      {item.label}
                    </Typography.Paragraph>
                    {hasUnsaved ? (
                      <View
                        className="size-2 rounded-full"
                        style={{ backgroundColor: active ? accentFgColor : warningColor }}
                      />
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>

            {tab === "permissions" ? (
              <PermissionsSection
                policyView={policyView}
                draft={policyDraft}
                approvalsView={approvalsView}
                loading={policyLoading}
                saving={policySaving}
                online={online}
                dark={dark}
                error={policyError}
                saveError={policySaveError}
                agents={serverAgents}
                managers={managers}
                spaces={spaces.data.spaces}
                selectedAgentId={effectiveAgentId}
                fgColor={fgColor}
                dangerTextColor={dangerTextColor}
                onSelectAgent={(id) => {
                  void haptics.selection();
                  setSelectedAgentId(id);
                }}
                onChange={updatePolicyDraft}
                onOpenBudgetModal={(next) => {
                  void haptics.impact("soft");
                  setBudgetModal(next);
                }}
                agentName={agentName}
                spaceName={spaceName}
                spaceOf={spaceOf}
                onRetry={() => void loadPolicy(true)}
              />
            ) : null}

            {tab === "audit" ? (
              <View className="gap-3">
                {/* Search & Export row */}
                <View className="flex-row items-center gap-2">
                  <View className="min-w-0 flex-1 flex-row items-center gap-2 rounded-xl bg-grouped px-3 py-2">
                    <Search size={15} color={mutedColor} strokeWidth={2} />
                    <TextInput
                      value={auditSearch}
                      onChangeText={setAuditSearch}
                      onSubmitEditing={() => {
                        const trimmed = auditSearch.trim();
                        if (trimmed !== debouncedAuditSearch) {
                          setDebouncedAuditSearch(trimmed);
                        } else {
                          void loadAudit(false);
                        }
                      }}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="search"
                      placeholder={t("trust.audit.search")}
                      placeholderTextColor={mutedColor}
                      className="min-w-0 flex-1 text-foreground"
                    />
                    {auditLoading ? <ActivityIndicator size="small" /> : null}
                    {auditSearch.length > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("workspace.artifacts.clear")}
                        hitSlop={10}
                        onPress={() => {
                          void haptics.selection();
                          setAuditSearch("");
                          setDebouncedAuditSearch("");
                        }}
                      >
                        <X size={15} color={mutedColor} strokeWidth={2} />
                      </Pressable>
                    ) : null}
                  </View>
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={exportingCsv || !online}
                    onPress={() => void exportCsv()}
                  >
                    <Download size={14} color={fgColor} strokeWidth={2} />
                    <Button.Label>{exportingCsv ? t("common.loading") : t("trust.audit.export")}</Button.Label>
                  </Button>
                </View>

                {/* Filter dropdown menus */}
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerClassName="flex-row items-center gap-2"
                >
                  <AgentPickerTrigger
                    compact
                    selectedAgent={selectedAuditAgent}
                    serverId={serverId}
                    fallbackLabel={t("trust.audit.allAgents")}
                    active={Boolean(auditAgentId)}
                    onPress={() => setAuditAgentPickerOpen(true)}
                  />

                  <MenuView
                    colorScheme={colorScheme}
                    actions={categoryFilterActions}
                    onPressAction={({ nativeEvent }) => {
                      void haptics.selection();
                      const next = TRUST_AUDIT_CATEGORIES.find((item) => item === nativeEvent.event) ?? "";
                      setAuditCategory(next);
                    }}
                  >
                    <FilterChip
                      label={auditCategory ? t(CATEGORY_LABEL[auditCategory]) : t("trust.audit.allCategories")}
                      active={Boolean(auditCategory)}
                      iconColor={auditCategory ? accentFgColor : mutedColor}
                    />
                  </MenuView>

                  <MenuView
                    colorScheme={colorScheme}
                    actions={outcomeFilterActions}
                    onPressAction={({ nativeEvent }) => {
                      void haptics.selection();
                      const next = TRUST_AUDIT_OUTCOMES.find((item) => item === nativeEvent.event) ?? "";
                      setAuditOutcome(next);
                    }}
                  >
                    <FilterChip
                      label={auditOutcome ? t(OUTCOME_LABEL[auditOutcome]) : t("trust.audit.allOutcomes")}
                      active={Boolean(auditOutcome)}
                      iconColor={auditOutcome ? accentFgColor : mutedColor}
                    />
                  </MenuView>
                </ScrollView>

                {auditError ? (
                  <ErrorCard message={auditError} onRetry={() => void loadAudit(false)} />
                ) : auditEntries === null && auditLoading ? (
                  <LoadingBlock />
                ) : (auditEntries ?? []).length === 0 ? (
                  <View className="rounded-grouped bg-grouped px-5 py-8" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                      {t("trust.audit.empty")}
                    </Typography.Paragraph>
                  </View>
                ) : (
                  <View className="gap-2.5">
                    {(auditEntries ?? []).map((entry) => {
                      const actorName =
                        entry.actor.kind === "agent"
                          ? (entry.actor.name ?? agentName(entry.actor.id ?? ""))
                          : (entry.actor.name ?? t("trust.audit.person"));
                      const dateMs = Date.parse(entry.at);
                      return (
                        <View
                          key={entry.id}
                          className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                          style={{ borderCurve: "continuous" }}
                        >
                          <View className="flex-row flex-wrap items-center justify-between gap-2">
                            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                              {Number.isFinite(dateMs)
                                ? format.date(dateMs, { dateStyle: "medium", timeStyle: "short" })
                                : entry.at}
                            </Typography.Paragraph>
                            <View className="flex-row items-center gap-2">
                              <Typography.Paragraph weight="medium" className="text-muted" style={typeScale.caption}>
                                {t(CATEGORY_LABEL[entry.category])}
                              </Typography.Paragraph>
                              <Typography.Paragraph
                                weight="semibold"
                                className={outcomeToneClass(entry.outcome)}
                                style={typeScale.caption}
                              >
                                {t(OUTCOME_LABEL[entry.outcome])}
                              </Typography.Paragraph>
                            </View>
                          </View>

                          <View className="flex-row flex-wrap items-baseline gap-2">
                            <Typography.Paragraph weight="semibold" style={typeScale.small}>
                              {actorName}
                            </Typography.Paragraph>
                            {entry.amount !== undefined ? (
                              <Typography.Paragraph weight="semibold" style={typeScale.small}>
                                {entry.currency
                                  ? format.currency(entry.amount, entry.currency)
                                  : format.number(entry.amount)}
                              </Typography.Paragraph>
                            ) : null}
                            {entry.platform ? (
                              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                {entry.platform}
                              </Typography.Paragraph>
                            ) : null}
                          </View>

                          <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                            {entry.summary}
                          </Typography.Paragraph>

                          <View className="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
                            <View className="flex-row flex-wrap items-center gap-2">
                              {entry.answeredBy ? (
                                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                  {t("trust.audit.answeredBy", { name: entry.answeredBy })}
                                </Typography.Paragraph>
                              ) : null}
                              {entry.ticket ? (
                                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                  {`#${entry.ticket}`}
                                </Typography.Paragraph>
                              ) : null}
                            </View>
                            {entry.agentId ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onPress={() => {
                                  if (entry.agentId) handleOpenAgentChat(entry.agentId);
                                }}
                              >
                                <Button.Label>{t("trust.audit.openChat")}</Button.Label>
                              </Button>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                    {auditHasMore ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        isDisabled={auditLoading}
                        onPress={() => void loadAudit(true)}
                      >
                        <Button.Label>{auditLoading ? t("trust.audit.loading") : t("trust.audit.more")}</Button.Label>
                      </Button>
                    ) : null}
                  </View>
                )}
              </View>
            ) : null}

            {tab === "guardrails" ? (
              <GuardrailsSection
                view={guardrailsView}
                draft={guardrailsDraft}
                resetVersion={guardrailsResetVersion}
                loading={guardrailsLoading}
                saving={guardrailsSaving}
                online={online}
                dark={dark}
                error={guardrailsError}
                saveError={guardrailsSaveError}
                resumingKey={resumingKey}
                allowingEventId={allowingEventId}
                canAllowOnce={canAllowOnce}
                nameOf={(scope, id) => (scope === "agent" ? agentName(id) : spaceName(id))}
                formatClock={formatClock}
                windowLabel={windowLabel}
                onChange={updateGuardrailsDraft}
                onResume={confirmResumePause}
                onAllowOnce={confirmAllowOnce}
                onRetry={() => void loadGuardrails(true)}
              />
            ) : null}

            {tab === "failover" ? (
              <FailoverSection
                view={guardrailsView}
                draft={guardrailsDraft}
                resetVersion={guardrailsResetVersion}
                loading={guardrailsLoading}
                saving={guardrailsSaving}
                online={online}
                dark={dark}
                error={guardrailsError}
                saveError={guardrailsSaveError}
                fgColor={fgColor}
                mutedColor={mutedColor}
                dangerTextColor={dangerTextColor}
                agentName={agentName}
                formatClock={formatClock}
                onChange={updateGuardrailsDraft}
                onOpenAgent={handleOpenAgentChat}
                onRetry={() => void loadGuardrails(true)}
              />
            ) : null}
          </>
        )}
      </ScrollView>

      <AgentPickerModal
        visible={auditAgentPickerOpen}
        agents={serverAgents}
        serverId={serverId}
        selectedId={auditAgentId || null}
        title={t("trust.audit.allAgents")}
        allowAll
        allOptionLabel={t("trust.audit.allAgents")}
        onSelect={(agentId) => setAuditAgentId(agentId ?? "")}
        onClose={() => setAuditAgentPickerOpen(false)}
      />

      {showPolicySaveBar ? (
        <DirtySaveBar
          label={t("trust.unsaved")}
          error={policySaveError}
          saving={policySaving}
          disabled={!online}
          bottomInset={insets.bottom}
          onReset={resetPolicyDraft}
          onSave={() => void savePolicy()}
        />
      ) : null}

      {showGuardrailsSaveBar ? (
        <DirtySaveBar
          label={t("trust.unsaved")}
          error={guardrailsSaveError}
          saving={guardrailsSaving}
          disabled={!online}
          bottomInset={insets.bottom}
          onReset={resetGuardrailsDraft}
          onSave={() => void saveGuardrails()}
        />
      ) : null}

      <Modal
        visible={budgetModal !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => setBudgetModal(null)}
      >
        {budgetModal ? (
          <BudgetEditorModal
            key={`${budgetModal.mode}:${budgetModal.budget.id}`}
            mode={budgetModal.mode}
            initialBudget={budgetModal.budget}
            spaces={spaces.data.spaces}
            managers={managers}
            agents={serverAgents}
            agentName={agentName}
            spaceName={spaceName}
            dark={dark}
            dangerTextColor={dangerTextColor}
            onClose={() => setBudgetModal(null)}
            onSave={(nextBudget) => {
              updatePolicyDraft((current) => ({
                ...current,
                budgets:
                  budgetModal.mode === "add"
                    ? [...current.budgets, nextBudget]
                    : current.budgets.map((entry) => (entry.id === nextBudget.id ? nextBudget : entry)),
              }));
              setBudgetModal(null);
            }}
            onRemove={
              budgetModal.mode === "edit"
                ? () => {
                    updatePolicyDraft((current) => ({
                      ...current,
                      budgets: current.budgets.filter((entry) => entry.id !== budgetModal.budget.id),
                    }));
                    setBudgetModal(null);
                  }
                : undefined
            }
          />
        ) : null}
      </Modal>
    </KeyboardAvoidingView>
  );
}

function DirtySaveBar({
  label,
  error,
  saving,
  disabled,
  bottomInset,
  onReset,
  onSave,
}: {
  label: string;
  error: string | null;
  saving: boolean;
  disabled: boolean;
  bottomInset: number;
  onReset: () => void;
  onSave: () => void;
}) {
  const { t } = useText();
  return (
    <View
      className="gap-2 border-t border-grouped-border bg-background px-4 pt-3"
      style={{ paddingBottom: Math.max(bottomInset, 12) }}
    >
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
          {error}
        </Typography.Paragraph>
      ) : (
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {label}
        </Typography.Paragraph>
      )}
      <View className="flex-row items-center gap-2.5">
        <Button className="flex-1" variant="secondary" size="sm" isDisabled={saving} onPress={onReset}>
          <Button.Label>{t("agentSettings.eventCheck.reset")}</Button.Label>
        </Button>
        <Button className="flex-1" variant="primary" size="sm" isDisabled={saving || disabled} onPress={onSave}>
          <Button.Label>{saving ? t("common.saving") : t("common.save")}</Button.Label>
        </Button>
      </View>
    </View>
  );
}

function PermissionsSection({
  policyView,
  draft,
  approvalsView,
  loading,
  saving,
  online,
  dark,
  error,
  saveError,
  agents,
  managers,
  spaces,
  selectedAgentId,
  fgColor,
  dangerTextColor,
  onSelectAgent,
  onChange,
  onOpenBudgetModal,
  agentName,
  spaceName,
  spaceOf,
  onRetry,
}: {
  policyView: TrustPolicyView | null;
  draft: TrustPolicy | null;
  approvalsView: Pick<AgentApprovalsView, "week" | "previousWeek"> | null;
  loading: boolean;
  saving: boolean;
  online: boolean;
  dark: boolean;
  error: string | null;
  saveError: string | null;
  agents: readonly MobileAgent[];
  managers: readonly MobileAgent[];
  spaces: readonly { id: string; name: string }[];
  selectedAgentId: string;
  fgColor: string;
  dangerTextColor: string;
  onSelectAgent: (id: string) => void;
  onChange: (update: (policy: TrustPolicy) => TrustPolicy) => void;
  onOpenBudgetModal: (modal: BudgetModalState) => void;
  agentName: (id: string) => string;
  spaceName: (id: string) => string;
  spaceOf: (agentId: string) => string;
  onRetry: () => void;
}) {
  const { t, format } = useText();
  const [overrideLevel, setOverrideLevel] = useState<TrustOverrideLevel>("agents");
  const [overrideTargetId, setOverrideTargetId] = useState<string>("");
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);

  const ruleOptions = useMemo(() => TRUST_RULES.map((rule) => ({ value: rule, label: t(RULE_LABEL[rule]) })), [t]);
  const approverOptions = useMemo(
    () => [
      { value: "owner" as const, label: t("trust.approver.owner") },
      { value: "manager" as const, label: t("trust.approver.manager") },
    ],
    [t],
  );
  const overrideLevelOptions = useMemo(
    () => [
      { value: "agents" as const, label: t("trust.scope.agent") },
      { value: "teams" as const, label: t("trust.scope.team") },
      { value: "spaces" as const, label: t("trust.scope.space") },
    ],
    [t],
  );

  const selectedAgent = useMemo(() => agents.find((agent) => agent.id === selectedAgentId), [agents, selectedAgentId]);
  const placement = useMemo(
    () => (selectedAgent ? computePlacement(agents, spaceOf, selectedAgent.id) : null),
    [agents, selectedAgent, spaceOf],
  );

  if (error) return <ErrorCard message={error} onRetry={onRetry} />;
  if (loading && !policyView) return <LoadingBlock />;
  if (!policyView || !draft) return null;

  const locked = saving || !online;
  const { spend } = policyView;
  const totalDecisions = approvalsView ? approvalsView.week.owner + approvalsView.week.agents : 0;

  const passOptions = (
    PASS_MINUTES.some((minutes) => minutes === draft.approvalPassMinutes)
      ? [...PASS_MINUTES]
      : [...PASS_MINUTES, draft.approvalPassMinutes].sort((a, b) => a - b)
  ).map((minutes) => ({
    value: minutes,
    label: minutes === 0 ? t("trust.pass.none") : t("trust.pass.minutes", { count: minutes }),
  }));

  const overrideRows = (["agents", "teams", "spaces"] as const).flatMap((kind) =>
    Object.keys(draft[kind]).map((id) => ({ kind, id })),
  );
  const existingOverrides = draft[overrideLevel];
  const allOverrideTargets = overrideLevel === "agents" ? agents : overrideLevel === "teams" ? managers : spaces;
  const overrideTargets = allOverrideTargets.filter((entry) => !(entry.id in existingOverrides));
  const effectiveOverrideTarget = overrideTargets.some((entry) => entry.id === overrideTargetId)
    ? overrideTargetId
    : NONE_VALUE;
  const overrideTargetOptions = [
    { value: NONE_VALUE, label: t("trust.budget.pick") },
    ...overrideTargets.map((entry) => ({ value: entry.id, label: entry.name })),
  ];

  const overrideTitle = (kind: TrustOverrideLevel, id: string) =>
    kind === "agents"
      ? t("trust.override.agent", { name: agentName(id) })
      : kind === "teams"
        ? t("trust.override.team", { name: agentName(id) })
        : t("trust.override.space", { name: spaceName(id) });

  return (
    <View className="gap-4">
      {saveError ? <InlineAlert message={saveError} /> : null}

      {/* Policy enforcement switch */}
      <SettingsSection footer={t("trust.enabledDescription")}>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            label={t("trust.enabled")}
            value={draft.enabled}
            disabled={locked}
            dark={dark}
            onValueChange={(enabled) => {
              void haptics.selection();
              onChange((current) => ({ ...current, enabled }));
            }}
          />
        </SettingsRow>
      </SettingsSection>

      {!draft.enabled ? (
        <View
          accessibilityRole="alert"
          className="rounded-grouped border border-warning bg-grouped px-4 py-3"
          style={{ borderCurve: "continuous" }}
        >
          <Typography.Paragraph weight="medium" className="text-warning-text" style={typeScale.small}>
            {t("trust.enabledDescription")}
          </Typography.Paragraph>
        </View>
      ) : null}

      {/* Interventions summary */}
      {approvalsView ? (
        <View className="gap-1 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
          <Typography.Paragraph weight="semibold" style={typeScale.small}>
            {t("trust.interventions.title")}
          </Typography.Paragraph>
          <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
            {totalDecisions > 0
              ? t("trust.interventions.week", {
                  owner: String(approvalsView.week.owner),
                  agents: String(approvalsView.week.agents),
                })
              : t("trust.interventions.none")}
          </Typography.Paragraph>
          {totalDecisions > 0 ? (
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("trust.interventions.share", {
                share: String(Math.round((approvalsView.week.agents / totalDecisions) * 100)),
              })}
            </Typography.Paragraph>
          ) : null}
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.interventions.previous", {
              owner: String(approvalsView.previousWeek.owner),
              agents: String(approvalsView.previousWeek.agents),
            })}
          </Typography.Paragraph>
        </View>
      ) : null}

      {/* Selected agent effective rules + direct agent override editing */}
      {agents.length > 0 ? (
        <View className="gap-3">
          <AgentPickerTrigger
            selectedAgent={selectedAgent}
            fallbackLabel={t("workflow.agent.choose")}
            onPress={() => setAgentPickerOpen(true)}
          />
          <AgentPickerModal
            visible={agentPickerOpen}
            agents={agents}
            selectedId={selectedAgentId || null}
            onSelect={(agentId) => {
              if (agentId) onSelectAgent(agentId);
            }}
            onClose={() => setAgentPickerOpen(false)}
          />

          {selectedAgent && placement ? (
            <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
              <View className="gap-0.5">
                <Typography.Heading type="h4">
                  {t("trust.agent.title", { name: selectedAgent.name })}
                </Typography.Heading>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {placement.managers[0]
                    ? `${placement.role === "lead" ? t("trust.role.lead") : t("trust.role.member")} · ${t(
                        "trust.agent.reportsTo",
                        { name: agentName(placement.managers[0]) },
                      )}`
                    : placement.role === "lead"
                      ? t("trust.role.lead")
                      : t("trust.role.member")}
                </Typography.Paragraph>
              </View>

              <View className={draft.enabled ? "gap-1.5 pt-1" : "gap-1.5 pt-1 opacity-55"}>
                {TRUST_ACTIONS.map((action) => {
                  const resolved = resolveTrustRule(draft, placement, action);
                  const inherited = resolveTrustRule(
                    withoutOverride(draft, "agents", selectedAgent.id),
                    placement,
                    action,
                  );
                  const ownRule = draft.agents[selectedAgent.id]?.[action] ?? null;
                  const approver = draft.approvers[action];
                  const inheritLabel = t("trust.inherit", {
                    rule: t(RULE_LABEL[inherited.rule]),
                    source: t(SOURCE_LABEL[inherited.source]),
                  });
                  return (
                    <View
                      key={action}
                      className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2"
                    >
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Typography.Paragraph weight="medium" style={typeScale.small}>
                          {t(ACTION_LABEL[action])}
                        </Typography.Paragraph>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {resolved.rule === "ask"
                            ? `${t(SOURCE_LABEL[resolved.source])} · ${
                                approver === "owner" ? t("trust.approver.owner") : t("trust.approver.manager")
                              }`
                            : t(SOURCE_LABEL[resolved.source])}
                        </Typography.Paragraph>
                      </View>
                      <SettingsPicker<string>
                        value={ownRule ?? INHERIT_VALUE}
                        options={[{ value: INHERIT_VALUE, label: inheritLabel }, ...ruleOptions]}
                        enabled={!locked}
                        dark={dark}
                        label={t(ACTION_LABEL[action])}
                        onChange={(next) => {
                          void haptics.selection();
                          const rule = TRUST_RULES.find((entry) => entry === next) ?? null;
                          onChange((current) => withOverride(current, "agents", selectedAgent.id, action, rule));
                        }}
                      />
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Defaults by role */}
      <View className="gap-3">
        <View className="gap-0.5 px-1">
          <Typography.Heading type="h4">{t("trust.roles")}</Typography.Heading>
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.rolesDescription")}
          </Typography.Paragraph>
        </View>

        {TRUST_ROLES.map((role) => (
          <SettingsSection
            key={role}
            title={role === "lead" ? t("trust.roles.leadGroup") : t("trust.roles.memberGroup")}
          >
            {TRUST_ACTIONS.map((action) => (
              <SettingsRow
                key={`${role}-${action}`}
                disclosure={false}
                trailing={
                  <SettingsPicker<TrustRule>
                    value={draft.roles[role][action]}
                    options={ruleOptions}
                    enabled={!locked}
                    dark={dark}
                    label={t(ACTION_LABEL[action])}
                    onChange={(rule) => {
                      void haptics.selection();
                      onChange((current) => ({
                        ...current,
                        roles: {
                          ...current.roles,
                          [role]: { ...current.roles[role], [action]: rule },
                        },
                      }));
                    }}
                  />
                }
              >
                <Typography.Paragraph style={typeScale.small}>{t(ACTION_LABEL[action])}</Typography.Paragraph>
              </SettingsRow>
            ))}
          </SettingsSection>
        ))}

        {/* Who approves */}
        <SettingsSection title={t("trust.approverColumn")} footer={t("trust.approversDescription")}>
          {TRUST_ACTIONS.map((action) => {
            const ownerOnly = OWNER_ONLY_TRUST_ACTIONS.includes(action);
            return (
              <SettingsRow
                key={`approver-${action}`}
                disclosure={false}
                trailing={
                  <SettingsPicker<"owner" | "manager">
                    value={ownerOnly ? "owner" : draft.approvers[action]}
                    options={approverOptions}
                    enabled={!locked && !ownerOnly}
                    dark={dark}
                    label={t(ACTION_LABEL[action])}
                    onChange={(approver) => {
                      void haptics.selection();
                      onChange((current) => ({
                        ...current,
                        approvers: { ...current.approvers, [action]: approver },
                      }));
                    }}
                  />
                }
              >
                <Typography.Paragraph style={typeScale.small}>{t(ACTION_LABEL[action])}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      </View>

      {/* Sandbox & approval pass */}
      <SettingsSection title={t("trust.sandbox")} footer={t("trust.sandboxDescription")}>
        {(["landings", "ads", "emails"] as const).map((kind) => (
          <SettingsRow key={kind} disclosure={false}>
            <SettingsSwitch
              label={t(SANDBOX_LABEL[kind])}
              value={draft.sandbox[kind]}
              disabled={locked}
              dark={dark}
              onValueChange={(value) => {
                void haptics.selection();
                onChange((current) => ({ ...current, sandbox: { ...current.sandbox, [kind]: value } }));
              }}
            />
          </SettingsRow>
        ))}
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker<number>
              value={draft.approvalPassMinutes}
              options={passOptions}
              enabled={!locked}
              dark={dark}
              label={t("trust.pass")}
              onChange={(approvalPassMinutes) => {
                void haptics.selection();
                onChange((current) => ({ ...current, approvalPassMinutes }));
              }}
            />
          }
        >
          <Typography.Paragraph style={typeScale.small}>{t("trust.pass")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {/* Spending budgets CRUD */}
      <View className="gap-2.5">
        <View className="flex-row items-center justify-between gap-2 px-1">
          <View className="min-w-0 flex-1 gap-0.5">
            <Typography.Heading type="h4">{t("trust.budgets")}</Typography.Heading>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("trust.budgetsDescription")}
            </Typography.Paragraph>
          </View>
          <Button
            variant="secondary"
            size="sm"
            isDisabled={locked || draft.budgets.length >= TRUST_LIMITS.budgets}
            onPress={() =>
              onOpenBudgetModal({
                mode: "add",
                budget: {
                  id: Crypto.randomUUID(),
                  scope: "all",
                  platform: "meta",
                  perDay: 10,
                  currency: "USD",
                },
              })
            }
          >
            <Plus size={14} color={fgColor} strokeWidth={2} />
            <Button.Label>{t("trust.budgets.add")}</Button.Label>
          </Button>
        </View>

        {draft.budgets.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.budgets.empty")}
            </Typography.Paragraph>
          </View>
        ) : (
          draft.budgets.map((budget) => (
            <BudgetCard
              key={budget.id}
              budget={budget}
              spend={spend}
              disabled={locked}
              fgColor={fgColor}
              dangerTextColor={dangerTextColor}
              agentName={agentName}
              spaceName={spaceName}
              formatNumber={(value) => format.number(value)}
              onEdit={() => onOpenBudgetModal({ mode: "edit", budget })}
              onRemove={() => {
                void haptics.impact("soft");
                onChange((current) => ({
                  ...current,
                  budgets: current.budgets.filter((entry) => entry.id !== budget.id),
                }));
              }}
            />
          ))
        )}
      </View>

      {/* Overrides (agent / team / space) */}
      <View className="gap-3">
        <View className="gap-0.5 px-1">
          <Typography.Heading type="h4">{t("trust.overrides")}</Typography.Heading>
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.overridesDescription")}
          </Typography.Paragraph>
        </View>

        {overrideRows.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.overrides.empty")}
            </Typography.Paragraph>
          </View>
        ) : (
          overrideRows.map((row) => (
            <View
              key={`${row.kind}:${row.id}`}
              className="gap-2 rounded-grouped bg-grouped p-4"
              style={{ borderCurve: "continuous" }}
            >
              <View className="flex-row items-center justify-between gap-2">
                <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={typeScale.small}>
                  {overrideTitle(row.kind, row.id)}
                </Typography.Paragraph>
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={locked}
                  onPress={() => {
                    void haptics.impact("soft");
                    onChange((current) => withoutOverride(current, row.kind, row.id));
                  }}
                >
                  <Trash2 size={14} color={dangerTextColor} strokeWidth={2} />
                  <Button.Label className="text-danger-text">{t("trust.override.remove")}</Button.Label>
                </Button>
              </View>
              {TRUST_ACTIONS.map((action) => (
                <View
                  key={`${row.kind}:${row.id}:${action}`}
                  className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2"
                >
                  <Typography.Paragraph className="min-w-0 flex-1" style={typeScale.small}>
                    {t(ACTION_LABEL[action])}
                  </Typography.Paragraph>
                  <SettingsPicker<string>
                    value={draft[row.kind][row.id]?.[action] ?? INHERIT_VALUE}
                    options={[{ value: INHERIT_VALUE, label: t("trust.inheritShort") }, ...ruleOptions]}
                    enabled={!locked}
                    dark={dark}
                    label={t(ACTION_LABEL[action])}
                    onChange={(next) => {
                      void haptics.selection();
                      const rule = TRUST_RULES.find((entry) => entry === next) ?? null;
                      onChange((current) => withOverride(current, row.kind, row.id, action, rule));
                    }}
                  />
                </View>
              ))}
            </View>
          ))
        )}

        {/* New override card */}
        <SettingsSection title={t("trust.override.newTitle")} footer={t("trust.override.addDescription")}>
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker<TrustOverrideLevel>
                value={overrideLevel}
                options={overrideLevelOptions}
                enabled={!locked}
                dark={dark}
                label={t("trust.override.level")}
                onChange={(next) => {
                  void haptics.selection();
                  setOverrideLevel(next);
                  setOverrideTargetId("");
                }}
              />
            }
          >
            <Typography.Paragraph style={typeScale.small}>{t("trust.override.level")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker<string>
                value={effectiveOverrideTarget}
                options={overrideTargetOptions}
                enabled={!locked && overrideTargets.length > 0}
                dark={dark}
                label={t("trust.budget.pick")}
                onChange={(next) => {
                  void haptics.selection();
                  setOverrideTargetId(next === NONE_VALUE ? "" : next);
                }}
              />
            }
          >
            <Typography.Paragraph style={typeScale.small}>{t("trust.budget.pick")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            disclosure={false}
            trailing={
              <Button
                variant="secondary"
                size="sm"
                isDisabled={locked || effectiveOverrideTarget === NONE_VALUE}
                onPress={() => {
                  if (effectiveOverrideTarget === NONE_VALUE) return;
                  void haptics.impact("soft");
                  onChange((current) => withOverride(current, overrideLevel, effectiveOverrideTarget, "pay", "ask"));
                  setOverrideTargetId("");
                }}
              >
                <Button.Label>{t("common.add")}</Button.Label>
              </Button>
            }
          >
            <Typography.Paragraph style={typeScale.small}>{t("trust.override.add")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      </View>
    </View>
  );
}

function BudgetCard({
  budget,
  spend,
  disabled,
  fgColor,
  dangerTextColor,
  agentName,
  spaceName,
  formatNumber,
  onEdit,
  onRemove,
}: {
  budget: TrustBudget;
  spend: TrustPolicyView["spend"];
  disabled: boolean;
  fgColor: string;
  dangerTextColor: string;
  agentName: (id: string) => string;
  spaceName: (id: string) => string;
  formatNumber: (value: number) => string;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { t } = useText();
  const matchingSpend = spend.filter(
    (row) =>
      (budget.platform === "*" || row.platform === budget.platform) &&
      row.currency === budget.currency &&
      (budget.scope === "agent" ? row.agentId === budget.scopeId : row.agentId === undefined),
  );
  const spentToday = matchingSpend.reduce((sum, row) => sum + row.today, 0);
  const spentTotal = matchingSpend.reduce((sum, row) => sum + row.total, 0);
  const targetName =
    budget.scope === "space" && budget.scopeId
      ? spaceName(budget.scopeId)
      : (budget.scope === "agent" || budget.scope === "team") && budget.scopeId
        ? agentName(budget.scopeId)
        : undefined;

  const title = [budget.platform, t(SCOPE_LABEL[budget.scope]), targetName].filter(Boolean).join(" · ");

  return (
    <View className="gap-2 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1 gap-1">
          <Typography.Paragraph weight="semibold" style={typeScale.small}>
            {title}
          </Typography.Paragraph>
          <View className="flex-row flex-wrap gap-3">
            {budget.perDay !== undefined ? (
              <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                {`${t("trust.budget.perDay")}: ${formatNumber(budget.perDay)} ${budget.currency}`}
              </Typography.Paragraph>
            ) : null}
            {budget.total !== undefined ? (
              <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                {`${t("trust.budget.total")}: ${formatNumber(budget.total)} ${budget.currency}`}
              </Typography.Paragraph>
            ) : null}
          </View>
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.budget.spent", {
              today: formatNumber(spentToday),
              total: formatNumber(spentTotal),
              currency: budget.currency,
            })}
          </Typography.Paragraph>
        </View>
      </View>
      <View className="flex-row items-center justify-end gap-2 border-t border-grouped-border pt-2">
        <Button variant="secondary" size="sm" isDisabled={disabled} onPress={onEdit}>
          <Pencil size={13} color={fgColor} strokeWidth={2} />
          <Button.Label>{t("common.edit")}</Button.Label>
        </Button>
        <Button variant="ghost" size="sm" isDisabled={disabled} onPress={onRemove}>
          <Trash2 size={13} color={dangerTextColor} strokeWidth={2} />
          <Button.Label className="text-danger-text">{t("trust.budget.remove")}</Button.Label>
        </Button>
      </View>
    </View>
  );
}

function BudgetEditorModal({
  mode,
  initialBudget,
  spaces,
  managers,
  agents,
  agentName,
  spaceName,
  dark,
  dangerTextColor,
  onClose,
  onSave,
  onRemove,
}: {
  mode: "add" | "edit";
  initialBudget: TrustBudget;
  spaces: readonly { id: string; name: string }[];
  managers: readonly MobileAgent[];
  agents: readonly MobileAgent[];
  agentName: (id: string) => string;
  spaceName: (id: string) => string;
  dark: boolean;
  dangerTextColor: string;
  onClose: () => void;
  onSave: (budget: TrustBudget) => void;
  onRemove?: () => void;
}) {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const [platformText, setPlatformText] = useState(initialBudget.platform);
  const [scope, setScope] = useState<TrustBudgetScope>(initialBudget.scope);
  const [scopeId, setScopeId] = useState<string>(initialBudget.scopeId ?? "");
  const [perDayText, setPerDayText] = useState(initialBudget.perDay === undefined ? "" : String(initialBudget.perDay));
  const [totalText, setTotalText] = useState(initialBudget.total === undefined ? "" : String(initialBudget.total));
  const [currencyText, setCurrencyText] = useState(initialBudget.currency);

  const scopeOptions = useMemo(
    () => TRUST_BUDGET_SCOPES.map((value) => ({ value, label: t(SCOPE_LABEL[value]) })),
    [t],
  );
  const targets = scope === "space" ? spaces : scope === "team" ? managers : agents;
  const hasSavedTargetOutsideList = Boolean(scopeId && !targets.some((entry) => entry.id === scopeId));
  const effectiveTarget = scopeId || NONE_VALUE;
  const targetOptions = [
    { value: NONE_VALUE, label: t("trust.budget.pick") },
    ...(hasSavedTargetOutsideList
      ? [{ value: scopeId, label: scope === "space" ? spaceName(scopeId) : agentName(scopeId) }]
      : []),
    ...targets.map((entry) => ({ value: entry.id, label: entry.name })),
  ];

  const perDayParsed = parseBudgetAmount(perDayText);
  const totalParsed = parseBudgetAmount(totalText);
  const hasLimit = perDayParsed.value !== undefined || totalParsed.value !== undefined;
  const hasTarget = scope === "all" || effectiveTarget !== NONE_VALUE;
  const canSave = !perDayParsed.invalid && !totalParsed.invalid && hasLimit && hasTarget;

  const commit = () => {
    if (!canSave) return;
    void haptics.impact("soft");
    const platform = platformText.trim().toLowerCase().slice(0, TRUST_LIMITS.platform) || "*";
    const currency = currencyText.trim().toUpperCase().slice(0, TRUST_LIMITS.currency) || "USD";
    const next: TrustBudget = {
      id: initialBudget.id,
      scope,
      ...(scope !== "all" && effectiveTarget !== NONE_VALUE ? { scopeId: effectiveTarget } : {}),
      platform,
      ...(perDayParsed.value === undefined ? {} : { perDay: perDayParsed.value }),
      ...(totalParsed.value === undefined ? {} : { total: totalParsed.value }),
      currency,
    };
    onSave(next);
  };

  return (
    <KeyboardAvoidingView
      behavior={isIOS ? "padding" : "height"}
      className="flex-1 bg-sheet"
      style={{ paddingTop: isIOS ? 0 : insets.top }}
    >
      <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
        <Button variant="ghost" size="sm" onPress={onClose}>
          <Button.Label>{t("common.cancel")}</Button.Label>
        </Button>
        <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
          {mode === "add" ? t("trust.budgets.add") : t("common.edit")}
        </Typography.Paragraph>
        <Button variant="primary" size="sm" isDisabled={!canSave} onPress={commit}>
          <Button.Label>{t("common.done")}</Button.Label>
        </Button>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 py-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
        <SheetFormField
          label={t("trust.budget.platform")}
          placeholder={t("trust.budget.platformHint")}
          value={platformText}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={TRUST_LIMITS.platform}
          onChangeText={setPlatformText}
        />

        <SettingsSection>
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker<TrustBudgetScope>
                value={scope}
                options={scopeOptions}
                enabled
                dark={dark}
                label={t("trust.budget.scope")}
                onChange={(nextScope) => {
                  void haptics.selection();
                  setScope(nextScope);
                  setScopeId("");
                }}
              />
            }
          >
            <Typography.Paragraph style={typeScale.small}>{t("trust.budget.scope")}</Typography.Paragraph>
          </SettingsRow>

          {scope !== "all" ? (
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker<string>
                  value={effectiveTarget}
                  options={targetOptions}
                  enabled={targets.length > 0}
                  dark={dark}
                  label={t(SCOPE_LABEL[scope])}
                  onChange={(nextId) => {
                    void haptics.selection();
                    setScopeId(nextId === NONE_VALUE ? "" : nextId);
                  }}
                />
              }
            >
              <Typography.Paragraph style={typeScale.small}>{t(SCOPE_LABEL[scope])}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>

        <SheetFormField
          label={t("trust.budget.perDay")}
          value={perDayText}
          keyboardType="decimal-pad"
          onChangeText={setPerDayText}
        />

        <SheetFormField
          label={t("trust.budget.total")}
          value={totalText}
          keyboardType="decimal-pad"
          onChangeText={setTotalText}
        />

        <SheetFormField
          label={t("trust.budget.currency")}
          value={currencyText}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={TRUST_LIMITS.currency}
          onChangeText={setCurrencyText}
        />

        {onRemove ? (
          <SettingsSection>
            <SettingsRow
              disclosure={false}
              leading={<Trash2 size={16} color={dangerTextColor} strokeWidth={1.8} />}
              onPress={onRemove}
            >
              <Typography.Paragraph className="text-danger-text">{t("trust.budget.remove")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function NumericInputRow({
  label,
  value,
  resetVersion,
  nullable = false,
  million = false,
  min = 0,
  max,
  integerOnly = false,
  disabled,
  onChange,
}: {
  label: string;
  value: number | null;
  resetVersion: number;
  nullable?: boolean;
  million?: boolean;
  min?: number;
  max?: number;
  integerOnly?: boolean;
  disabled: boolean;
  onChange: (next: number | null) => void;
}) {
  const mutedColor = String(useThemeColor("muted"));
  const formatValue = useCallback(
    (entry: number | null) => {
      if (entry === null) return "";
      return million ? String(entry / MILLION) : String(entry);
    },
    [million],
  );
  const parseInput = useCallback(
    (raw: string): number | null | "invalid" => {
      const trimmed = raw.trim().replace(",", ".");
      if (!trimmed) return nullable ? null : "invalid";
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || parsed < 0) return "invalid";
      const scaled = million ? Math.round(parsed * MILLION) : parsed;
      if (integerOnly && !Number.isInteger(scaled)) return "invalid";
      if (scaled < min) return "invalid";
      if (max !== undefined && scaled > max) return "invalid";
      return scaled;
    },
    [integerOnly, max, million, min, nullable],
  );

  const [text, setText] = useState(() => formatValue(value));
  const lastValueRef = useRef(value);
  const lastResetRef = useRef(resetVersion);

  useEffect(() => {
    const resetChanged = lastResetRef.current !== resetVersion;
    const valueChanged = lastValueRef.current !== value;
    if (resetChanged || valueChanged) {
      lastResetRef.current = resetVersion;
      lastValueRef.current = value;
      setText((current) => {
        if (resetChanged) return formatValue(value);
        const parsed = parseInput(current);
        return parsed === "invalid" || parsed !== value ? formatValue(value) : current;
      });
    }
  }, [formatValue, parseInput, resetVersion, value]);

  return (
    <SettingsRow
      disclosure={false}
      trailing={
        <TextInput
          accessibilityLabel={label}
          value={text}
          editable={!disabled}
          keyboardType={integerOnly ? "number-pad" : "decimal-pad"}
          placeholder="—"
          placeholderTextColor={mutedColor}
          onChangeText={(next) => {
            setText(next);
            const parsed = parseInput(next);
            if (parsed !== "invalid") {
              lastValueRef.current = parsed;
              onChange(parsed);
            }
          }}
          onBlur={() => setText(formatValue(value))}
          className="min-h-9 min-w-20 rounded-xl bg-control/70 px-3 py-1.5 text-right text-foreground"
          style={{ opacity: disabled ? 0.5 : 1 }}
        />
      }
    >
      <Typography.Paragraph style={typeScale.small}>{label}</Typography.Paragraph>
    </SettingsRow>
  );
}

function GuardrailsSection({
  view,
  draft,
  resetVersion,
  loading,
  saving,
  online,
  dark,
  error,
  saveError,
  resumingKey,
  allowingEventId,
  canAllowOnce,
  nameOf,
  formatClock,
  windowLabel,
  onChange,
  onResume,
  onAllowOnce,
  onRetry,
}: {
  view: GuardrailsView | null;
  draft: GuardrailPolicy | null;
  resetVersion: number;
  loading: boolean;
  saving: boolean;
  online: boolean;
  dark: boolean;
  error: string | null;
  saveError: string | null;
  resumingKey: string | null;
  allowingEventId: string | null;
  canAllowOnce: boolean;
  nameOf: (scope: "agent" | "space", id: string) => string;
  formatClock: (value: string | number) => string;
  windowLabel: (window: SubscriptionWindowMeter) => string;
  onChange: (update: (policy: GuardrailPolicy) => GuardrailPolicy) => void;
  onResume: (scope: "agent" | "space", id: string, label: string) => void;
  onAllowOnce: (eventId: string, label: string) => void;
  onRetry: () => void;
}) {
  const { t, format } = useText();
  const fgColor = String(useThemeColor("foreground"));

  if (error) return <ErrorCard message={error} onRetry={onRetry} />;
  if (loading && !view) return <LoadingBlock />;
  if (!view || !draft) return null;

  const locked = saving || !online;
  const kpi = (kinds: readonly GuardrailEventKind[]) => kinds.reduce((sum, kind) => sum + (view.kpis[kind] ?? 0), 0);

  const busiest = view.usage
    .filter((row) => row.turns > 0)
    .map((row) => {
      const ratios = GUARDRAIL_LIMIT_KEYS.map((key) => {
        const limit = row.limits[key];
        const used =
          key === "turnsPerDay"
            ? row.turns
            : key === "tokensPerDay"
              ? row.tokens
              : key === "costUsdPerDay"
                ? row.costUsd
                : row.windowSharePercent;
        return limit && used !== null ? used / limit : 0;
      });
      return { row, ratio: Math.max(...ratios) };
    })
    .sort((left, right) => right.ratio - left.ratio)
    .slice(0, 20);

  const renderLimitGroup = (
    title: string,
    limits: GuardrailFullLimits,
    onLimitsChange: (next: GuardrailFullLimits) => void,
  ) => (
    <SettingsSection title={title}>
      {GUARDRAIL_LIMIT_KEYS.map((key) => (
        <NumericInputRow
          key={key}
          label={t(LIMIT_LABEL[key])}
          value={limits[key]}
          resetVersion={resetVersion}
          nullable
          million={key === "tokensPerDay"}
          max={GUARDRAIL_BOUNDS[key]}
          disabled={locked}
          onChange={(next) => onLimitsChange({ ...limits, [key]: next })}
        />
      ))}
    </SettingsSection>
  );

  const renderRunGroup = (
    title: string,
    limits: GuardrailRunLimits,
    onLimitsChange: (next: GuardrailRunLimits) => void,
  ) => (
    <SettingsSection title={title}>
      {GUARDRAIL_RUN_KEYS.map((key) => (
        <NumericInputRow
          key={key}
          label={t(RUN_LABEL[key])}
          value={limits[key]}
          resetVersion={resetVersion}
          nullable
          million={key === "maxTokens"}
          max={GUARDRAIL_BOUNDS[key]}
          disabled={locked}
          onChange={(next) => onLimitsChange({ ...limits, [key]: next })}
        />
      ))}
    </SettingsSection>
  );

  return (
    <View className="gap-4">
      {saveError ? <InlineAlert message={saveError} /> : null}

      {/* Last 7 days KPIs */}
      <View className="gap-2">
        <Typography.Heading type="h4" className="px-1">
          {t("trust.guardrails.week")}
        </Typography.Heading>
        <View className="flex-row flex-wrap gap-2.5">
          <KpiTile value={kpi(["injection-blocked"])} label={t("trust.guardrails.kpi.injections")} />
          <KpiTile value={kpi(["stuck-stop", "loop-stop"])} label={t("trust.guardrails.kpi.stuck")} />
          <KpiTile value={kpi(["breaker"])} label={t("trust.guardrails.kpi.breakers")} />
          <KpiTile value={kpi(["budget-pause"])} label={t("trust.guardrails.kpi.pauses")} />
        </View>
      </View>

      {/* Active pauses with Resume */}
      <View className="gap-2">
        <Typography.Heading type="h4" className="px-1">
          {t("trust.guardrails.paused")}
        </Typography.Heading>
        {view.pauses.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.guardrails.pausedEmpty")}
            </Typography.Paragraph>
          </View>
        ) : (
          <View className="gap-2.5">
            {view.pauses.map((pause) => {
              const key = `${pause.scope}:${pause.id}`;
              const label = nameOf(pause.scope, pause.id);
              return (
                <View
                  key={key}
                  className="flex-row items-center gap-3 rounded-grouped bg-grouped p-3.5"
                  style={{ borderCurve: "continuous" }}
                >
                  <PauseCircle size={18} color={fgColor} strokeWidth={1.8} />
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.small}>
                      {label}
                    </Typography.Paragraph>
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                      {`${pause.detail} · ${
                        pause.until
                          ? t("trust.guardrails.until", { time: formatClock(pause.until) })
                          : t("trust.guardrails.untilOwner")
                      }`}
                    </Typography.Paragraph>
                  </View>
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={resumingKey !== null || allowingEventId !== null || !online}
                    onPress={() => onResume(pause.scope, pause.id, label)}
                  >
                    <Play size={12} color={fgColor} strokeWidth={2} />
                    <Button.Label>
                      {resumingKey === key ? t("common.loading") : t("trust.guardrails.resume")}
                    </Button.Label>
                  </Button>
                </View>
              );
            })}
          </View>
        )}
      </View>

      {/* Subscription pool meters */}
      <View className="gap-2">
        <Typography.Heading type="h4" className="px-1">
          {t("trust.guardrails.meter")}
        </Typography.Heading>
        {view.meter.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.guardrails.meterEmpty")}
            </Typography.Paragraph>
          </View>
        ) : (
          view.meter.map((account) => (
            <View
              key={`${account.provider}:${account.accountId}`}
              className="gap-2.5 rounded-grouped bg-grouped p-4"
              style={{ borderCurve: "continuous" }}
            >
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <Typography.Paragraph weight="semibold" style={typeScale.small}>
                  {account.label ? `${account.provider} · ${account.label}` : account.provider}
                </Typography.Paragraph>
                <View className="flex-row flex-wrap items-center gap-2">
                  {account.nearlyExhausted ? (
                    <Typography.Paragraph weight="semibold" className="text-danger-text" style={typeScale.caption}>
                      {t("trust.guardrails.nearlyOut")}
                    </Typography.Paragraph>
                  ) : null}
                  {account.onCredits ? (
                    <Typography.Paragraph weight="medium" className="text-warning-text" style={typeScale.caption}>
                      {t("trust.guardrails.onCredits")}
                    </Typography.Paragraph>
                  ) : null}
                  {account.inUse ? (
                    <Typography.Paragraph weight="medium" className="text-success-text" style={typeScale.caption}>
                      {t("trust.guardrails.inUse")}
                    </Typography.Paragraph>
                  ) : null}
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("trust.guardrails.agents", { count: account.agents })}
                  </Typography.Paragraph>
                </View>
              </View>

              {account.creditBalance !== undefined ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("trust.guardrails.creditBalance", { balance: format.number(account.creditBalance) })}
                </Typography.Paragraph>
              ) : null}

              {(account.resetCredits ?? 0) > 0 ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("trust.guardrails.resetCredits", { count: account.resetCredits ?? 0 })}
                </Typography.Paragraph>
              ) : null}

              {account.windows.map((win) => {
                const percent = Math.min(100, Math.max(0, Math.round(win.usedPercent)));
                return (
                  <View
                    key={`${account.accountId}-${win.kind}-${win.windowDurationMins ?? "none"}-${win.resetsAt ?? "none"}`}
                    className="gap-1"
                  >
                    <View className="flex-row items-baseline justify-between gap-2">
                      <Typography.Paragraph weight="medium" style={typeScale.caption}>
                        {windowLabel(win)}
                      </Typography.Paragraph>
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {`${t("trust.guardrails.window.used", { percent })}${
                          win.resetsAt
                            ? ` · ${t("trust.guardrails.window.resets", { time: formatClock(win.resetsAt) })}`
                            : ""
                        }${
                          win.exhaustsAt
                            ? ` · ${t("trust.guardrails.window.runsOut", { time: formatClock(win.exhaustsAt) })}`
                            : ""
                        }`}
                      </Typography.Paragraph>
                    </View>
                    <View className="h-1.5 overflow-hidden rounded-full bg-control">
                      <View
                        className={
                          percent >= 95
                            ? "h-full rounded-full bg-danger"
                            : percent >= 75
                              ? "h-full rounded-full bg-warning"
                              : "h-full rounded-full bg-accent"
                        }
                        style={{ width: `${percent}%` }}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          ))
        )}
      </View>

      {/* Today's usage meters (cost / turns) */}
      <View className="gap-2">
        <Typography.Heading type="h4" className="px-1">
          {t("trust.guardrails.today")}
        </Typography.Heading>
        {busiest.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.guardrails.todayEmpty")}
            </Typography.Paragraph>
          </View>
        ) : (
          busiest.map(({ row, ratio }) => {
            const fillPct = Math.min(100, Math.max(0, Math.round(ratio * 100)));
            return (
              <View
                key={`${row.scope}:${row.id}`}
                className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                style={{ borderCurve: "continuous" }}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Typography.Paragraph
                    weight="semibold"
                    numberOfLines={1}
                    className="min-w-0 flex-1"
                    style={typeScale.small}
                  >
                    {nameOf(row.scope, row.id)}
                  </Typography.Paragraph>
                  {row.state !== "ok" ? (
                    <Typography.Paragraph
                      weight="semibold"
                      className={row.state === "paused" ? "text-danger-text" : "text-warning-text"}
                      style={typeScale.caption}
                    >
                      {row.state === "paused" ? t("trust.guardrails.state.paused") : t("trust.guardrails.state.warn")}
                    </Typography.Paragraph>
                  ) : null}
                </View>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {`${t("trust.guardrails.usage", {
                    turns: format.number(row.turns),
                    cost: format.currencyUsd(row.costUsd),
                    tokens: format.compact(row.tokens),
                  })}${
                    row.windowSharePercent !== null
                      ? ` · ${t("trust.guardrails.window.used", { percent: Math.round(row.windowSharePercent) })}`
                      : ""
                  }`}
                </Typography.Paragraph>
                {ratio > 0 ? (
                  <View className="h-1.5 overflow-hidden rounded-full bg-control">
                    <View
                      className={
                        row.state === "paused"
                          ? "h-full rounded-full bg-danger"
                          : row.state === "warn"
                            ? "h-full rounded-full bg-warning"
                            : "h-full rounded-full bg-accent"
                      }
                      style={{ width: `${fillPct}%` }}
                    />
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </View>

      {/* Editable Guardrail limits */}
      <View className="gap-3">
        <View className="gap-0.5 px-1">
          <Typography.Heading type="h4">{t("trust.guardrails.limits")}</Typography.Heading>
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.guardrails.limitsDescription")}
          </Typography.Paragraph>
        </View>

        <SettingsSection footer={t("trust.guardrails.enabledDescription")}>
          <SettingsRow disclosure={false}>
            <SettingsSwitch
              label={t("trust.guardrails.enabled")}
              value={draft.enabled}
              disabled={locked}
              dark={dark}
              onValueChange={(enabled) => {
                void haptics.selection();
                onChange((current) => ({ ...current, enabled }));
              }}
            />
          </SettingsRow>
        </SettingsSection>

        {renderLimitGroup(t("trust.guardrails.agentDefaults"), draft.agentDefaults, (agentDefaults) =>
          onChange((current) => ({ ...current, agentDefaults })),
        )}

        {renderLimitGroup(t("trust.guardrails.spaceDefaults"), draft.spaceDefaults, (spaceDefaults) =>
          onChange((current) => ({ ...current, spaceDefaults })),
        )}

        {renderRunGroup(t("trust.guardrails.turnBreaker"), draft.turn, (turn) =>
          onChange((current) => ({ ...current, turn })),
        )}

        {renderRunGroup(t("trust.guardrails.routineBreaker"), draft.routine, (routine) =>
          onChange((current) => ({ ...current, routine })),
        )}

        <SettingsSection title={t("trust.guardrails.group.alerts")}>
          <NumericInputRow
            label={t("trust.guardrails.warnPercent")}
            value={draft.warnPercent}
            resetVersion={resetVersion}
            min={10}
            max={99}
            integerOnly
            disabled={locked}
            onChange={(value) => value !== null && onChange((current) => ({ ...current, warnPercent: value }))}
          />
          <NumericInputRow
            label={t("trust.guardrails.moneyHours")}
            value={draft.moneyApprovalHours}
            resetVersion={resetVersion}
            min={1}
            max={24 * 14}
            integerOnly
            disabled={locked}
            onChange={(value) => value !== null && onChange((current) => ({ ...current, moneyApprovalHours: value }))}
          />
          <SettingsRow disclosure={false}>
            <SettingsSwitch
              label={t("trust.guardrails.injection")}
              value={draft.injection.enabled}
              disabled={locked}
              dark={dark}
              onValueChange={(enabled) => {
                void haptics.selection();
                onChange((current) => ({ ...current, injection: { enabled } }));
              }}
            />
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title={t("trust.guardrails.group.stuck")}>
          <SettingsRow disclosure={false}>
            <SettingsSwitch
              label={t("trust.guardrails.stuck")}
              value={draft.stuck.enabled}
              disabled={locked}
              dark={dark}
              onValueChange={(enabled) => {
                void haptics.selection();
                onChange((current) => ({ ...current, stuck: { ...current.stuck, enabled } }));
              }}
            />
          </SettingsRow>
          <NumericInputRow
            label={t("trust.guardrails.stuckRepeats")}
            value={draft.stuck.repeats}
            resetVersion={resetVersion}
            min={2}
            max={100}
            integerOnly
            disabled={locked}
            onChange={(value) =>
              value !== null && onChange((current) => ({ ...current, stuck: { ...current.stuck, repeats: value } }))
            }
          />
          <NumericInputRow
            label={t("trust.guardrails.pingPong")}
            value={draft.stuck.pingPong}
            resetVersion={resetVersion}
            min={4}
            max={200}
            integerOnly
            disabled={locked}
            onChange={(value) =>
              value !== null && onChange((current) => ({ ...current, stuck: { ...current.stuck, pingPong: value } }))
            }
          />
        </SettingsSection>
      </View>

      {/* Recent guardrail events (with Allow once for blocked injection actions) */}
      <View className="gap-2">
        <Typography.Heading type="h4" className="px-1">
          {t("trust.guardrails.events")}
        </Typography.Heading>
        {view.events.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.guardrails.eventsEmpty")}
            </Typography.Paragraph>
          </View>
        ) : (
          <View className="gap-2">
            {view.events.slice(0, 30).map((event) => {
              const showAllowOnce =
                canAllowOnce &&
                event.kind === "injection-blocked" &&
                Boolean(event.blocked) &&
                !event.blocked?.allowedAt;
              return (
                <View
                  key={event.id}
                  className="gap-1.5 rounded-grouped bg-grouped px-3.5 py-3"
                  style={{ borderCurve: "continuous" }}
                >
                  <Typography.Paragraph style={typeScale.small}>{event.summary}</Typography.Paragraph>
                  {event.blocked?.reason ? (
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                      {event.blocked.reason}
                    </Typography.Paragraph>
                  ) : null}
                  <View className="flex-row items-center justify-between gap-2">
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {formatClock(event.at)}
                    </Typography.Paragraph>
                    {showAllowOnce ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        isDisabled={allowingEventId !== null || resumingKey !== null || !online}
                        onPress={() => onAllowOnce(event.id, event.blocked?.label || event.summary)}
                      >
                        <Button.Label>
                          {allowingEventId === event.id ? t("common.loading") : t("workspace.today.injectionAllow")}
                        </Button.Label>
                      </Button>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}

function FailoverSection({
  view,
  draft,
  resetVersion,
  loading,
  saving,
  online,
  dark,
  error,
  saveError,
  fgColor,
  mutedColor,
  dangerTextColor,
  agentName,
  formatClock,
  onChange,
  onOpenAgent,
  onRetry,
}: {
  view: GuardrailsView | null;
  draft: GuardrailPolicy | null;
  resetVersion: number;
  loading: boolean;
  saving: boolean;
  online: boolean;
  dark: boolean;
  error: string | null;
  saveError: string | null;
  fgColor: string;
  mutedColor: string;
  dangerTextColor: string;
  agentName: (id: string) => string;
  formatClock: (value: string | number) => string;
  onChange: (update: (policy: GuardrailPolicy) => GuardrailPolicy) => void;
  onOpenAgent: (agentId: string) => void;
  onRetry: () => void;
}) {
  const { t } = useText();
  const [offFor, setOffFor] = useState<ProviderOffDuration>("always");
  const [selectedChainModel, setSelectedChainModel] = useState<string>("");

  const offForOptions = useMemo(
    () => (["always", "hour", "today"] as const).map((value) => ({ value, label: t(OFF_FOR_LABEL[value]) })),
    [t],
  );

  if (error) return <ErrorCard message={error} onRetry={onRetry} />;
  if (loading && !view) return <LoadingBlock />;
  if (!view || !draft) return null;

  const locked = saving || !online;
  const models = view.models ?? [];
  const chains = draft.failover.chains ?? {};
  const defaultChain = chains.default ?? [];
  const byModel = chains.byModel ?? {};

  const setChains = (next: { default?: GuardrailChainChoice[]; byModel?: Record<string, GuardrailChainChoice[]> }) =>
    onChange((current) => ({ ...current, failover: { ...current.failover, chains: next } }));

  const setDefaultChain = (chain: GuardrailChainChoice[]) => {
    const { default: _unused, ...rest } = chains;
    setChains(chain.length > 0 ? { ...rest, default: chain } : rest);
  };

  const setModelChain = (modelId: string, chain: GuardrailChainChoice[]) => {
    const { [modelId]: _unused, ...others } = byModel;
    const nextByModel = chain.length > 0 ? { ...others, [modelId]: chain } : others;
    const { byModel: _old, ...rest } = chains;
    setChains(Object.keys(nextByModel).length > 0 ? { ...rest, byModel: nextByModel } : rest);
  };

  const providerOff = (provider: GuardrailProvider) =>
    (draft.disabledProviders ?? []).find(
      (entry) =>
        entry.provider === provider &&
        entry.spaceId === undefined &&
        (entry.until === undefined || Date.parse(entry.until) > Date.now()),
    );

  const setProviderOff = (provider: GuardrailProvider, off: boolean) => {
    const untilIso = (): string | undefined => {
      if (offFor === "hour") return new Date(Date.now() + 3_600_000).toISOString();
      if (offFor === "today") {
        const end = new Date();
        end.setHours(23, 59, 59, 999);
        return end.toISOString();
      }
      return undefined;
    };
    const until = untilIso();
    onChange((current) => {
      const rest = (current.disabledProviders ?? []).filter(
        (entry) => !(entry.provider === provider && entry.spaceId === undefined),
      );
      const next = off ? [...rest, { provider, ...(until === undefined ? {} : { until }) }] : rest;
      const { disabledProviders: _old, ...others } = current;
      return next.length > 0 ? { ...others, disabledProviders: next } : others;
    });
  };

  const modelNameById = (id: string) => models.find((model) => model.id === id)?.name ?? id;
  const pickModelOptions = [
    { value: NONE_VALUE, label: t("trust.guardrails.chain.pickModel") },
    ...models.map((model) => ({ value: model.id, label: model.name })),
  ];
  const activeChainModel = models.some((model) => model.id === selectedChainModel) ? selectedChainModel : NONE_VALUE;
  const otherConfiguredModels = Object.keys(byModel).filter((modelId) => modelId !== activeChainModel);

  return (
    <View className="gap-4">
      {saveError ? <InlineAlert message={saveError} /> : null}

      {/* Provider kill-switches */}
      <SettingsSection title={t("trust.guardrails.group.providers")}>
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker<ProviderOffDuration>
              value={offFor}
              options={offForOptions}
              enabled={!locked}
              dark={dark}
              label={t("trust.guardrails.providers.offFor")}
              onChange={(next) => {
                void haptics.selection();
                setOffFor(next);
              }}
            />
          }
        >
          <Typography.Paragraph style={typeScale.small}>{t("trust.guardrails.providers.offFor")}</Typography.Paragraph>
        </SettingsRow>
        {GUARDRAIL_PROVIDERS.map((provider) => {
          const off = providerOff(provider);
          return (
            <SettingsRow
              key={provider}
              disclosure={false}
              supportingText={
                off
                  ? off.until
                    ? t("trust.guardrails.providers.offUntil", { time: formatClock(off.until) })
                    : t("trust.guardrails.providers.offAlways")
                  : undefined
              }
            >
              <SettingsSwitch
                label={t(PROVIDER_LABEL[provider])}
                value={!off}
                disabled={locked}
                dark={dark}
                onValueChange={(on) => {
                  void haptics.selection();
                  setProviderOff(provider, !on);
                }}
              />
            </SettingsRow>
          );
        })}
      </SettingsSection>

      {/* Failover configuration */}
      <SettingsSection title={t("trust.guardrails.group.failover")}>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            label={t("trust.guardrails.failover")}
            value={draft.failover.enabled}
            disabled={locked}
            dark={dark}
            onValueChange={(enabled) => {
              void haptics.selection();
              onChange((current) => ({ ...current, failover: { ...current.failover, enabled } }));
            }}
          />
        </SettingsRow>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            label={t("trust.guardrails.allowApiKey")}
            value={draft.failover.allowApiKey}
            disabled={locked}
            dark={dark}
            onValueChange={(allowApiKey) => {
              void haptics.selection();
              onChange((current) => ({ ...current, failover: { ...current.failover, allowApiKey } }));
            }}
          />
        </SettingsRow>
        <NumericInputRow
          label={t("trust.guardrails.failoverThreshold")}
          value={draft.failover.thresholdPercent}
          resetVersion={resetVersion}
          min={50}
          max={100}
          integerOnly
          disabled={locked}
          onChange={(value) =>
            value !== null &&
            onChange((current) => ({ ...current, failover: { ...current.failover, thresholdPercent: value } }))
          }
        />
      </SettingsSection>

      {/* Default failover chain */}
      <FailoverChainEditor
        title={t("trust.guardrails.chain.default")}
        description={t("trust.guardrails.chain.defaultHelp")}
        chain={defaultChain}
        models={models}
        disabled={locked}
        dark={dark}
        fgColor={fgColor}
        mutedColor={mutedColor}
        dangerTextColor={dangerTextColor}
        onChange={setDefaultChain}
      />

      {/* Per-model failover chains */}
      {models.length > 0 || otherConfiguredModels.length > 0 ? (
        <View className="gap-3">
          {models.length > 0 ? (
            <SettingsSection title={t("trust.guardrails.chain.forModel")}>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker<string>
                    value={activeChainModel}
                    options={pickModelOptions}
                    enabled={!locked}
                    dark={dark}
                    label={t("trust.guardrails.chain.forModel")}
                    onChange={(next) => {
                      void haptics.selection();
                      setSelectedChainModel(next === NONE_VALUE ? "" : next);
                    }}
                  />
                }
              >
                <Typography.Paragraph style={typeScale.small}>
                  {t("trust.guardrails.chain.pickModel")}
                </Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}

          {activeChainModel !== NONE_VALUE ? (
            <FailoverChainEditor
              title={`${t("trust.guardrails.chain.modelOrder")} · ${modelNameById(activeChainModel)}`}
              chain={byModel[activeChainModel] ?? []}
              models={models}
              disabled={locked}
              dark={dark}
              fgColor={fgColor}
              mutedColor={mutedColor}
              dangerTextColor={dangerTextColor}
              onChange={(chain) => setModelChain(activeChainModel, chain)}
            />
          ) : null}

          {otherConfiguredModels.map((modelId) => (
            <FailoverChainEditor
              key={modelId}
              title={modelNameById(modelId)}
              chain={byModel[modelId] ?? []}
              models={models}
              disabled={locked}
              dark={dark}
              fgColor={fgColor}
              mutedColor={mutedColor}
              dangerTextColor={dangerTextColor}
              onChange={(chain) => setModelChain(modelId, chain)}
            />
          ))}
        </View>
      ) : null}

      {/* Subscription failover order steps */}
      {view.steps ? (
        <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
          <Typography.Heading type="h4">{t("trust.guardrails.order")}</Typography.Heading>
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.guardrails.orderDescription")}
          </Typography.Paragraph>
          {FAILOVER_STEPS.map((step, index) => {
            const onStep = (view.steps ?? []).filter((row) => row.step === step);
            return (
              <View key={step} className="gap-0.5 border-t border-grouped-border pt-2">
                <Typography.Paragraph weight="semibold" style={typeScale.small}>
                  {step === "none" ? t(STEP_LABEL[step]) : `${index + 1}. ${t(STEP_LABEL[step])}`}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {onStep.length > 0
                    ? onStep.map((row) => agentName(row.agentId)).join(", ")
                    : t("trust.guardrails.stepEmpty")}
                </Typography.Paragraph>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Agents currently moved to another model */}
      {view.failovers.length > 0 ? (
        <View className="gap-2">
          <Typography.Heading type="h4" className="px-1">
            {t("trust.guardrails.failovers")}
          </Typography.Heading>
          {view.failovers.map((row) => (
            <View
              key={row.agentId}
              className="flex-row items-center justify-between gap-3 rounded-grouped bg-grouped p-3.5"
              style={{ borderCurve: "continuous" }}
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.small}>
                  {agentName(row.agentId)}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("trust.guardrails.failoverRow", {
                    from: `${row.from.provider}/${row.from.model}`,
                    to: `${row.to.provider}/${row.to.model}`,
                  })}
                </Typography.Paragraph>
              </View>
              <Button variant="secondary" size="sm" onPress={() => onOpenAgent(row.agentId)}>
                <Button.Label>{t("common.open")}</Button.Label>
              </Button>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function FailoverChainEditor({
  title,
  description,
  chain,
  models,
  disabled,
  dark,
  fgColor,
  mutedColor,
  dangerTextColor,
  onChange,
}: {
  title: string;
  description?: string;
  chain: readonly GuardrailChainChoice[];
  models: readonly { id: string; name: string; provider: GuardrailProvider }[];
  disabled: boolean;
  dark: boolean;
  fgColor: string;
  mutedColor: string;
  dangerTextColor: string;
  onChange: (next: GuardrailChainChoice[]) => void;
}) {
  const { t } = useText();
  const colorScheme = dark ? "dark" : "light";

  const choiceLabel = useCallback(
    (choice: GuardrailChainChoice) => {
      const found = models.find((model) => model.provider === choice.provider && model.id === choice.model);
      return found ? `${found.name} (${t(PROVIDER_LABEL[choice.provider])})` : `${choice.provider}/${choice.model}`;
    },
    [models, t],
  );

  const parseKey = useCallback(
    (key: string): GuardrailChainChoice | null => {
      const found = models.find((model) => chainChoiceKey(model.provider, model.id) === key);
      return found ? { provider: found.provider, model: found.id } : null;
    },
    [models],
  );

  const move = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= chain.length) return;
    void haptics.selection();
    const next = [...chain];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(nextIndex, 0, moved);
    onChange(next);
  };

  const baseOptions = useMemo(
    () =>
      models.map((model) => ({
        value: chainChoiceKey(model.provider, model.id),
        label: `${model.name} (${t(PROVIDER_LABEL[model.provider])})`,
      })),
    [models, t],
  );

  const addableActions = useMemo<MenuAction[]>(() => {
    const chosenKeys = new Set(chain.map((step) => chainChoiceKey(step.provider, step.model)));
    return models
      .filter((model) => !chosenKeys.has(chainChoiceKey(model.provider, model.id)))
      .map((model) => ({
        id: chainChoiceKey(model.provider, model.id),
        title: `${model.name} (${t(PROVIDER_LABEL[model.provider])})`,
      }));
  }, [chain, models, t]);

  return (
    <View className="gap-2.5 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
      <View className="gap-0.5">
        <Typography.Heading type="h4">{title}</Typography.Heading>
        {description ? (
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {description}
          </Typography.Paragraph>
        ) : null}
      </View>

      {chain.map((step, index) => {
        const key = chainChoiceKey(step.provider, step.model);
        const otherKeys = new Set(
          chain.filter((_, idx) => idx !== index).map((entry) => chainChoiceKey(entry.provider, entry.model)),
        );
        const availableOptions = baseOptions.filter((option) => !otherKeys.has(option.value));
        const options = availableOptions.some((option) => option.value === key)
          ? availableOptions
          : [{ value: key, label: choiceLabel(step) }, ...availableOptions];
        const canUp = !disabled && index > 0;
        const canDown = !disabled && index < chain.length - 1;

        return (
          <View key={key} className="gap-2 border-t border-grouped-border pt-2.5">
            <View className="flex-row items-center justify-between gap-2">
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("trust.guardrails.chain.step", { n: String(index + 1) })}
              </Typography.Paragraph>
              <SettingsPicker<string>
                value={key}
                options={options}
                enabled={!disabled && options.length > 1}
                dark={dark}
                label={t("trust.guardrails.chain.step", { n: String(index + 1) })}
                onChange={(nextKey) => {
                  const choice = parseKey(nextKey);
                  if (!choice) return;
                  void haptics.selection();
                  onChange(chain.map((entry, idx) => (idx === index ? choice : entry)));
                }}
              />
            </View>
            <View className="flex-row items-center justify-end gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                isDisabled={!canUp}
                accessibilityLabel={t("trust.guardrails.chain.up")}
                onPress={() => move(index, -1)}
              >
                <ChevronUp size={14} color={canUp ? fgColor : mutedColor} strokeWidth={2} />
                <Button.Label>{t("trust.guardrails.chain.up")}</Button.Label>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                isDisabled={!canDown}
                accessibilityLabel={t("trust.guardrails.chain.down")}
                onPress={() => move(index, 1)}
              >
                <ChevronDown size={14} color={canDown ? fgColor : mutedColor} strokeWidth={2} />
                <Button.Label>{t("trust.guardrails.chain.down")}</Button.Label>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                isDisabled={disabled}
                onPress={() => {
                  void haptics.impact("soft");
                  onChange(chain.filter((_, idx) => idx !== index));
                }}
              >
                <Trash2 size={13} color={dangerTextColor} strokeWidth={2} />
                <Button.Label className="text-danger-text">{t("trust.guardrails.chain.remove")}</Button.Label>
              </Button>
            </View>
          </View>
        );
      })}

      {chain.length < GUARDRAIL_CHAIN_LIMIT && addableActions.length > 0 && !disabled ? (
        <View className="border-t border-grouped-border pt-2.5">
          <MenuView
            colorScheme={colorScheme}
            actions={addableActions}
            onPressAction={({ nativeEvent }) => {
              const choice = parseKey(nativeEvent.event);
              if (!choice) return;
              void haptics.impact("soft");
              onChange([...chain, choice]);
            }}
          >
            <View
              accessible
              accessibilityRole="button"
              className="flex-row items-center justify-center gap-1.5 rounded-xl bg-control px-3 py-2"
            >
              <Plus size={14} color={fgColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.small}>
                {t("trust.guardrails.chain.add")}
              </Typography.Paragraph>
            </View>
          </MenuView>
        </View>
      ) : null}
    </View>
  );
}

function InlineAlert({ message }: { message: string }) {
  return (
    <View
      accessibilityRole="alert"
      className="rounded-grouped border border-danger bg-grouped px-4 py-3"
      style={{ borderCurve: "continuous" }}
    >
      <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
        {message}
      </Typography.Paragraph>
    </View>
  );
}

function KpiTile({ value, label }: { value: number; label: string }) {
  const { format } = useText();
  return (
    <View className="min-w-[46%] flex-1 gap-0.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <Typography.Heading type="h3">{format.number(value)}</Typography.Heading>
      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
        {label}
      </Typography.Paragraph>
    </View>
  );
}

function FilterChip({ label, active, iconColor }: { label: string; active: boolean; iconColor: string }) {
  return (
    <View
      accessible
      accessibilityRole="button"
      className={
        active
          ? "flex-row items-center gap-1 rounded-full bg-accent px-3 py-1.5"
          : "flex-row items-center gap-1 rounded-full bg-grouped px-3 py-1.5"
      }
    >
      <Typography.Paragraph
        weight={active ? "semibold" : "medium"}
        className={active ? "text-accent-foreground" : "text-foreground"}
        style={typeScale.caption}
      >
        {label}
      </Typography.Paragraph>
      <ChevronDown size={13} color={iconColor} strokeWidth={2} />
    </View>
  );
}

function LoadingBlock() {
  return (
    <View className="items-center justify-center py-10">
      <ActivityIndicator />
    </View>
  );
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useText();
  return (
    <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6" style={{ borderCurve: "continuous" }}>
      <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
        {message}
      </Typography.Paragraph>
      <Button variant="secondary" size="sm" onPress={onRetry}>
        <Button.Label>{t("common.retry")}</Button.Label>
      </Button>
    </View>
  );
}
