import type { AgentApprovalsView } from "@openbot/contracts/agent-approvals";
import { agentManagers } from "@openbot/contracts/agent-org";
import {
  FAILOVER_STEPS,
  type FailoverStep,
  GUARDRAIL_LIMIT_KEYS,
  GUARDRAIL_PROVIDERS,
  type GuardrailChainChoice,
  type GuardrailEventKind,
  type GuardrailProvider,
  type GuardrailsView,
  type SubscriptionWindowMeter,
} from "@openbot/contracts/guardrails";
import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  resolveTrustRule,
  TRUST_ACTIONS,
  TRUST_AUDIT_CATEGORIES,
  TRUST_AUDIT_OUTCOMES,
  type TrustAction,
  type TrustAgentPlacement,
  type TrustAuditCategory,
  type TrustAuditEntry,
  type TrustAuditOutcome,
  type TrustBudget,
  type TrustBudgetScope,
  type TrustPolicyView,
  type TrustRule,
  type TrustRuleSource,
  trustAuditCsv,
} from "@openbot/contracts/trust-control";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostTrustCalls } from "@openbot/team-client/trust-port";
import { File, Paths } from "expo-file-system";
import { router, useLocalSearchParams } from "expo-router";
import * as Sharing from "expo-sharing";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import PauseCircle from "lucide-react-native/icons/circle-pause";
import Download from "lucide-react-native/icons/download";
import Play from "lucide-react-native/icons/play";
import Search from "lucide-react-native/icons/search";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Share, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { refreshDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type TrustTab = "permissions" | "audit" | "guardrails" | "failover";

const AUDIT_PAGE_SIZE = 100;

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
} as const satisfies Record<GuardrailProvider, MobileTextKey>;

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

function ruleToneClass(rule: TrustRule) {
  if (rule === "allow") return "text-success-text";
  if (rule === "deny") return "text-danger-text";
  return "text-warning-text";
}

function outcomeToneClass(outcome: TrustAuditOutcome) {
  if (outcome === "approved" || outcome === "allowed") return "text-success-text";
  if (outcome === "declined" || outcome === "refused") return "text-danger-text";
  if (outcome === "timed_out" || outcome === "changed") return "text-warning-text";
  return "text-muted";
}

/**
 * Trust screen for phone:
 * - Permissions (read-only agent rule summary, budgets, sandbox)
 * - Audit Trail (filterable by agent, category, outcome, search + Export CSV)
 * - Guardrails (KPIs, active pauses with Resume + Alert confirm, usage meters, recent events)
 * - Failover (read-only failover order, model chains, active failovers)
 */
export function TrustScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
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
  const canAccess = online && forkHost && isAdmin;

  const spaces = useServerSpaces(serverId);
  const calls = useMemo(() => hostTrustCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const colorScheme = isDarkTheme(theme) ? "dark" : "light";

  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const agentName = useCallback((id: string) => agentsById.get(id)?.name ?? id, [agentsById]);
  const spaceName = useCallback(
    (id: string) => spaces.data.spaces.find((space) => space.id === id)?.name ?? id,
    [spaces.data.spaces],
  );
  const spaceOf = useCallback(
    (agentId: string) => actions.spacesStore.controller(serverId).agentSpace(agentId),
    [actions.spacesStore, serverId],
  );

  const [tab, setTab] = useState<TrustTab>(() => (isTrustTab(paramTab) ? paramTab : "permissions"));
  useEffect(() => {
    if (isTrustTab(paramTab)) setTab(paramTab);
  }, [paramTab]);
  const [refreshing, setRefreshing] = useState(false);

  // --- Permissions state ---
  const [policyView, setPolicyView] = useState<TrustPolicyView | null>(null);
  const [approvalsView, setApprovalsView] = useState<Pick<AgentApprovalsView, "week" | "previousWeek"> | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const policyRunRef = useRef(0);

  const effectiveAgentId =
    selectedAgentId && agentsById.has(selectedAgentId) ? selectedAgentId : (serverAgents[0]?.id ?? "");

  const loadPolicy = useCallback(async () => {
    if (!canAccess) return;
    const run = ++policyRunRef.current;
    setPolicyLoading(true);
    setPolicyError(null);
    try {
      const [nextPolicy, nextApprovals] = await Promise.allSettled([calls.policy(), calls.approvals()]);
      if (run !== policyRunRef.current) return;
      if (nextPolicy.status === "fulfilled") {
        setPolicyView(nextPolicy.value);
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
  }, [calls, canAccess, errorMessage, t]);

  // --- Audit state ---
  const [auditAgentId, setAuditAgentId] = useState<string>("");
  const [auditCategory, setAuditCategory] = useState<TrustAuditCategory | "">("");
  const [auditOutcome, setAuditOutcome] = useState<TrustAuditOutcome | "">("");
  const [auditSearch, setAuditSearch] = useState<string>("");
  const auditSearchRef = useRef("");
  auditSearchRef.current = auditSearch;
  const [auditEntries, setAuditEntries] = useState<TrustAuditEntry[] | null>(null);
  const auditEntriesRef = useRef<TrustAuditEntry[] | null>(null);
  auditEntriesRef.current = auditEntries;
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const auditRunRef = useRef(0);

  const buildAuditQuery = useCallback(
    (before?: string) => {
      const searchText = auditSearchRef.current.trim();
      return {
        limit: AUDIT_PAGE_SIZE,
        ...(before ? { before } : {}),
        ...(auditCategory ? { category: auditCategory } : {}),
        ...(auditOutcome ? { outcome: auditOutcome } : {}),
        ...(auditAgentId ? { agentId: auditAgentId } : {}),
        ...(searchText ? { text: searchText } : {}),
      };
    },
    [auditAgentId, auditCategory, auditOutcome],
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
  const [guardrailsError, setGuardrailsError] = useState<string | null>(null);
  const [guardrailsLoading, setGuardrailsLoading] = useState(false);
  const [resumingKey, setResumingKey] = useState<string | null>(null);
  const guardrailsRunRef = useRef(0);

  const loadGuardrails = useCallback(async () => {
    if (!canAccess) return;
    const run = ++guardrailsRunRef.current;
    setGuardrailsLoading(true);
    setGuardrailsError(null);
    try {
      const next = await calls.guardrails.view();
      if (run !== guardrailsRunRef.current) return;
      setGuardrailsView(next);
    } catch (failure) {
      if (run === guardrailsRunRef.current) {
        setGuardrailsError(errorMessage(failure, t("trust.guardrails.loadFailed")));
      }
    } finally {
      if (run === guardrailsRunRef.current) setGuardrailsLoading(false);
    }
  }, [calls, canAccess, errorMessage, t]);

  // Reset server-scoped state when switching servers.
  useEffect(() => {
    void serverId;
    policyRunRef.current += 1;
    auditRunRef.current += 1;
    guardrailsRunRef.current += 1;
    setPolicyView(null);
    setApprovalsView(null);
    setPolicyError(null);
    setPolicyLoading(false);
    setAuditEntries(null);
    setAuditHasMore(false);
    setAuditError(null);
    setAuditLoading(false);
    setGuardrailsView(null);
    setGuardrailsError(null);
    setGuardrailsLoading(false);
  }, [serverId]);

  const confirmResumePause = useCallback(
    (scope: "agent" | "space", id: string, label: string) => {
      Alert.alert(t("trust.guardrails.resume"), label, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("trust.guardrails.resume"),
          onPress: () => {
            void (async () => {
              const key = `${scope}:${id}`;
              setResumingKey(key);
              void haptics.impact("medium");
              try {
                setGuardrailsView(await calls.guardrails.resume(scope, id));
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
                setResumingKey(null);
              }
            })();
          },
        },
      ]);
    },
    [calls, serverId, t],
  );

  // Lazy load per tab
  useEffect(() => {
    if (!canAccess) return;
    if (tab === "permissions" && policyView === null && !policyLoading && !policyError) {
      void loadPolicy();
    } else if (
      (tab === "guardrails" || tab === "failover") &&
      guardrailsView === null &&
      !guardrailsLoading &&
      !guardrailsError
    ) {
      void loadGuardrails();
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
      if (tab === "permissions") await loadPolicy();
      else if (tab === "audit") await loadAudit(false);
      else await loadGuardrails();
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

  const agentFilterActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [{ id: "__all__", title: t("trust.audit.allAgents") }];
    for (const agent of serverAgents) {
      items.push({ id: agent.id, title: agent.name });
    }
    return items;
  }, [serverAgents, t]);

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

  const openAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      router.push({ pathname: "/chat/[agentId]", params: { agentId } });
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

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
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
                    className={active ? "rounded-full bg-accent px-3.5 py-2" : "rounded-full bg-grouped px-3.5 py-2"}
                    style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                  >
                    <Typography.Paragraph
                      weight={active ? "semibold" : "medium"}
                      className={active ? "text-accent-foreground" : "text-foreground"}
                      style={typeScale.small}
                    >
                      {item.label}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })}
            </ScrollView>

            {tab === "permissions" ? (
              <PermissionsSection
                policyView={policyView}
                approvalsView={approvalsView}
                loading={policyLoading}
                error={policyError}
                agents={serverAgents}
                selectedAgentId={effectiveAgentId}
                onSelectAgent={(id) => {
                  void haptics.selection();
                  setSelectedAgentId(id);
                }}
                agentName={agentName}
                spaceName={spaceName}
                spaceOf={spaceOf}
                onRetry={() => void loadPolicy()}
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
                      onSubmitEditing={() => void loadAudit(false)}
                      returnKeyType="search"
                      placeholder={t("trust.audit.search")}
                      placeholderTextColor={mutedColor}
                      className="min-w-0 flex-1 text-foreground"
                    />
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
                  <MenuView
                    colorScheme={colorScheme}
                    actions={agentFilterActions}
                    onPressAction={({ nativeEvent }) => {
                      void haptics.selection();
                      setAuditAgentId(nativeEvent.event === "__all__" ? "" : nativeEvent.event);
                    }}
                  >
                    <FilterChip
                      label={auditAgentId ? agentName(auditAgentId) : t("trust.audit.allAgents")}
                      active={Boolean(auditAgentId)}
                      iconColor={auditAgentId ? accentFgColor : mutedColor}
                    />
                  </MenuView>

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
                                  if (entry.agentId) openAgentChat(entry.agentId);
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
                loading={guardrailsLoading}
                error={guardrailsError}
                online={online}
                resumingKey={resumingKey}
                nameOf={(scope, id) => (scope === "agent" ? agentName(id) : spaceName(id))}
                formatClock={formatClock}
                windowLabel={windowLabel}
                onResume={confirmResumePause}
                onRetry={() => void loadGuardrails()}
              />
            ) : null}

            {tab === "failover" ? (
              <FailoverSection
                view={guardrailsView}
                loading={guardrailsLoading}
                error={guardrailsError}
                agentName={agentName}
                formatClock={formatClock}
                onOpenAgent={openAgentChat}
                onRetry={() => void loadGuardrails()}
              />
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function PermissionsSection({
  policyView,
  approvalsView,
  loading,
  error,
  agents,
  selectedAgentId,
  onSelectAgent,
  agentName,
  spaceName,
  spaceOf,
  onRetry,
}: {
  policyView: TrustPolicyView | null;
  approvalsView: Pick<AgentApprovalsView, "week" | "previousWeek"> | null;
  loading: boolean;
  error: string | null;
  agents: readonly MobileAgent[];
  selectedAgentId: string;
  onSelectAgent: (id: string) => void;
  agentName: (id: string) => string;
  spaceName: (id: string) => string;
  spaceOf: (agentId: string) => string;
  onRetry: () => void;
}) {
  const { t, format } = useText();

  if (error) return <ErrorCard message={error} onRetry={onRetry} />;
  if (loading && !policyView) return <LoadingBlock />;
  if (!policyView) return null;

  const { policy, spend } = policyView;
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId);
  const placement = selectedAgent ? computePlacement(agents, spaceOf, selectedAgent.id) : null;

  const totalDecisions = approvalsView ? approvalsView.week.owner + approvalsView.week.agents : 0;

  return (
    <View className="gap-4">
      {/* Policy enforcement status */}
      <View className="gap-1.5 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
        <View className="flex-row items-center justify-between gap-2">
          <Typography.Paragraph weight="semibold">{t("trust.enabled")}</Typography.Paragraph>
          <Typography.Paragraph
            weight="semibold"
            className={policy.enabled ? "text-success-text" : "text-warning-text"}
            style={typeScale.small}
          >
            {policy.enabled ? t("workspace.debug.on") : t("workspace.debug.off")}
          </Typography.Paragraph>
        </View>
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {t("trust.enabledDescription")}
        </Typography.Paragraph>
      </View>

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

      {/* Agent picker + read-only effective capabilities */}
      {agents.length > 0 ? (
        <View className="gap-3">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-2"
          >
            {agents.map((agent) => {
              const selected = agent.id === selectedAgentId;
              return (
                <Pressable
                  key={agent.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => onSelectAgent(agent.id)}
                  className={
                    selected
                      ? "flex-row items-center gap-2 rounded-full bg-accent px-3 py-1.5"
                      : "flex-row items-center gap-2 rounded-full bg-grouped px-3 py-1.5"
                  }
                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                >
                  <BloubAvatar
                    agentId={agent.id}
                    serverId={agent.serverId}
                    hue={agent.avatarHue}
                    seed={agent.avatarSeed}
                    size={20}
                    animateIdle={false}
                  />
                  <Typography.Paragraph
                    weight={selected ? "semibold" : "medium"}
                    className={selected ? "text-accent-foreground" : "text-foreground"}
                    style={typeScale.caption}
                  >
                    {agent.name}
                  </Typography.Paragraph>
                </Pressable>
              );
            })}
          </ScrollView>

          {selectedAgent && placement ? (
            <View className="gap-2.5 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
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

              <View className="gap-2 pt-1">
                {TRUST_ACTIONS.map((action) => {
                  const resolved = resolveTrustRule(policy, placement, action);
                  const approver = policy.approvers[action];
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
                      <Typography.Paragraph
                        weight="semibold"
                        className={ruleToneClass(resolved.rule)}
                        style={typeScale.small}
                      >
                        {t(RULE_LABEL[resolved.rule])}
                      </Typography.Paragraph>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Sandbox & approval pass summary */}
      <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
        <Typography.Heading type="h4">{t("trust.sandbox")}</Typography.Heading>
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {t("trust.sandboxDescription")}
        </Typography.Paragraph>
        <SandboxRow label={t("trust.sandbox.landings")} enabled={policy.sandbox.landings} />
        <SandboxRow label={t("trust.sandbox.ads")} enabled={policy.sandbox.ads} />
        <SandboxRow label={t("trust.sandbox.emails")} enabled={policy.sandbox.emails} />
        <View className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2">
          <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.small}>
            {t("trust.pass")}
          </Typography.Paragraph>
          <Typography.Paragraph weight="semibold" style={typeScale.small}>
            {policy.approvalPassMinutes === 0
              ? t("trust.pass.none")
              : t("trust.pass.minutes", { count: policy.approvalPassMinutes })}
          </Typography.Paragraph>
        </View>
      </View>

      {/* Budgets summary (read-only) */}
      <View className="gap-2.5">
        <View className="gap-0.5 px-1">
          <Typography.Heading type="h4">{t("trust.budgets")}</Typography.Heading>
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.budgetsDescription")}
          </Typography.Paragraph>
        </View>

        {policy.budgets.length === 0 ? (
          <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("trust.budgets.empty")}
            </Typography.Paragraph>
          </View>
        ) : (
          policy.budgets.map((budget) => (
            <BudgetReadOnlyCard
              key={budget.id}
              budget={budget}
              spend={spend}
              agentName={agentName}
              spaceName={spaceName}
              formatNumber={(value) => format.number(value)}
            />
          ))
        )}
      </View>
    </View>
  );
}

function SandboxRow({ label, enabled }: { label: string; enabled: boolean }) {
  const { t } = useText();
  return (
    <View className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2">
      <Typography.Paragraph style={typeScale.small}>{label}</Typography.Paragraph>
      <Typography.Paragraph
        weight="semibold"
        className={enabled ? "text-success-text" : "text-muted"}
        style={typeScale.caption}
      >
        {enabled ? t("workspace.debug.on") : t("workspace.debug.off")}
      </Typography.Paragraph>
    </View>
  );
}

function BudgetReadOnlyCard({
  budget,
  spend,
  agentName,
  spaceName,
  formatNumber,
}: {
  budget: TrustBudget;
  spend: TrustPolicyView["spend"];
  agentName: (id: string) => string;
  spaceName: (id: string) => string;
  formatNumber: (value: number) => string;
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
    <View className="gap-1.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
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
  );
}

function GuardrailsSection({
  view,
  loading,
  error,
  online,
  resumingKey,
  nameOf,
  formatClock,
  windowLabel,
  onResume,
  onRetry,
}: {
  view: GuardrailsView | null;
  loading: boolean;
  error: string | null;
  online: boolean;
  resumingKey: string | null;
  nameOf: (scope: "agent" | "space", id: string) => string;
  formatClock: (value: string | number) => string;
  windowLabel: (window: SubscriptionWindowMeter) => string;
  onResume: (scope: "agent" | "space", id: string, label: string) => void;
  onRetry: () => void;
}) {
  const { t, format } = useText();
  const fgColor = String(useThemeColor("foreground"));

  if (error) return <ErrorCard message={error} onRetry={onRetry} />;
  if (loading && !view) return <LoadingBlock />;
  if (!view) return null;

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

  return (
    <View className="gap-4">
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
                    isDisabled={resumingKey !== null || !online}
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

      {/* Recent guardrail events */}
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
            {view.events.slice(0, 30).map((event) => (
              <View
                key={event.id}
                className="gap-0.5 rounded-grouped bg-grouped px-3.5 py-3"
                style={{ borderCurve: "continuous" }}
              >
                <Typography.Paragraph style={typeScale.small}>{event.summary}</Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {formatClock(event.at)}
                </Typography.Paragraph>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

function FailoverSection({
  view,
  loading,
  error,
  agentName,
  formatClock,
  onOpenAgent,
  onRetry,
}: {
  view: GuardrailsView | null;
  loading: boolean;
  error: string | null;
  agentName: (id: string) => string;
  formatClock: (value: string | number) => string;
  onOpenAgent: (agentId: string) => void;
  onRetry: () => void;
}) {
  const { t } = useText();

  if (error) return <ErrorCard message={error} onRetry={onRetry} />;
  if (loading && !view) return <LoadingBlock />;
  if (!view) return null;

  const { failover } = view.policy;
  const models = view.models ?? [];
  const defaultChain = failover.chains?.default ?? [];
  const modelChains = Object.entries(failover.chains?.byModel ?? {});
  const disabledProviders = (view.policy.disabledProviders ?? []).filter(
    (entry) => entry.spaceId === undefined && (entry.until === undefined || Date.parse(entry.until) > Date.now()),
  );

  const modelLabel = (choice: GuardrailChainChoice) => {
    const found = models.find((model) => model.provider === choice.provider && model.id === choice.model);
    return found ? `${found.name} (${t(PROVIDER_LABEL[choice.provider])})` : `${choice.provider}/${choice.model}`;
  };

  const modelNameById = (id: string) => models.find((model) => model.id === id)?.name ?? id;

  return (
    <View className="gap-4">
      {/* Failover configuration summary */}
      <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
        <Typography.Heading type="h4">{t("trust.guardrails.group.failover")}</Typography.Heading>
        <SandboxRow label={t("trust.guardrails.failover")} enabled={failover.enabled} />
        <SandboxRow label={t("trust.guardrails.allowApiKey")} enabled={failover.allowApiKey} />
        <View className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2">
          <Typography.Paragraph style={typeScale.small}>{t("trust.guardrails.failoverThreshold")}</Typography.Paragraph>
          <Typography.Paragraph weight="semibold" style={typeScale.small}>
            {`${failover.thresholdPercent}%`}
          </Typography.Paragraph>
        </View>
      </View>

      {/* Disabled providers (if any) */}
      {disabledProviders.length > 0 ? (
        <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
          <Typography.Heading type="h4">{t("trust.guardrails.group.providers")}</Typography.Heading>
          {GUARDRAIL_PROVIDERS.map((provider) => {
            const off = disabledProviders.find((entry) => entry.provider === provider);
            if (!off) return null;
            return (
              <View key={provider} className="gap-0.5 border-t border-grouped-border pt-2">
                <Typography.Paragraph weight="semibold" style={typeScale.small}>
                  {t(PROVIDER_LABEL[provider])}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
                  {off.until
                    ? t("trust.guardrails.providers.offUntil", { time: formatClock(off.until) })
                    : t("trust.guardrails.providers.offAlways")}
                </Typography.Paragraph>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Default failover chain */}
      <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
        <Typography.Heading type="h4">{t("trust.guardrails.chain.default")}</Typography.Heading>
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {t("trust.guardrails.chain.defaultHelp")}
        </Typography.Paragraph>
        {defaultChain.length > 0 ? (
          <View className="gap-1.5 pt-1">
            {defaultChain.map((choice, index) => (
              <View
                key={`${choice.provider}:${choice.model}`}
                className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2"
              >
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("trust.guardrails.chain.step", { n: String(index + 1) })}
                </Typography.Paragraph>
                <Typography.Paragraph
                  weight="medium"
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-right"
                  style={typeScale.small}
                >
                  {modelLabel(choice)}
                </Typography.Paragraph>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* Per-model failover chains */}
      {modelChains.length > 0 ? (
        <View className="gap-2.5">
          <Typography.Heading type="h4" className="px-1">
            {t("trust.guardrails.chain.forModel")}
          </Typography.Heading>
          {modelChains.map(([modelId, chain]) => (
            <View
              key={modelId}
              className="gap-1.5 rounded-grouped bg-grouped p-4"
              style={{ borderCurve: "continuous" }}
            >
              <Typography.Paragraph weight="semibold" style={typeScale.small}>
                {modelNameById(modelId)}
              </Typography.Paragraph>
              {chain.map((choice, index) => (
                <View
                  key={`${modelId}-${choice.provider}:${choice.model}`}
                  className="flex-row items-center justify-between gap-2 border-t border-grouped-border pt-2"
                >
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("trust.guardrails.chain.step", { n: String(index + 1) })}
                  </Typography.Paragraph>
                  <Typography.Paragraph
                    weight="medium"
                    numberOfLines={1}
                    className="min-w-0 flex-1 text-right"
                    style={typeScale.small}
                  >
                    {modelLabel(choice)}
                  </Typography.Paragraph>
                </View>
              ))}
            </View>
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
