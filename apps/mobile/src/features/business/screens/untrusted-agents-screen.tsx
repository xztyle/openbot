import {
  type AgentCapability,
  type AgentTrustSettings,
  type ApprovalMode,
  type Approver,
  type ApproverVisibility,
  CAPABILITY_TYPES,
  type CapabilityType,
  defaultApprovalPolicy,
  normalizeCapability,
  type ProposalStatus,
  UNTRUSTED_LIMITS,
  type UntrustedAgentsView,
} from "@openbot/contracts/untrusted-agents";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostUntrustedCalls } from "@openbot/team-client/untrusted-port";
import { useLocalSearchParams } from "expo-router";
import { HeaderHeightContext, usePreventRemove } from "expo-router/react-navigation";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import FileText from "lucide-react-native/icons/file-text";
import ListChecks from "lucide-react-native/icons/list-checks";
import Plus from "lucide-react-native/icons/plus";
import ShieldAlert from "lucide-react-native/icons/shield-alert";
import Trash2 from "lucide-react-native/icons/trash";
import AlertTriangle from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { AgentPickerModal, AgentPickerTrigger } from "@/features/business/components/agent-picker-modal";
import { refreshDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const TYPE_TEXT = {
  "meta.comments.read": "agentSettings.trust.type.metaCommentsRead",
  "meta.comments.reply": "agentSettings.trust.type.metaCommentsReply",
  "agent.message": "agentSettings.trust.type.agentMessage",
  "web.read": "agentSettings.trust.type.webRead",
} as const satisfies Record<CapabilityType, MobileTextKey>;

const MODE_TEXT = {
  auto: "agentSettings.trust.mode.auto",
  review: "agentSettings.trust.mode.review",
  "owner-final": "agentSettings.trust.mode.ownerFinal",
} as const satisfies Record<ApprovalMode, MobileTextKey>;

const VISIBILITY_TEXT = {
  blind: "agentSettings.trust.visibility.blind",
  context: "agentSettings.trust.visibility.context",
} as const satisfies Record<ApproverVisibility, MobileTextKey>;

const STATUS_TEXT = {
  "waiting-agent": "agentSettings.trust.status.waitingAgent",
  "waiting-owner": "agentSettings.trust.status.waitingOwner",
  sent: "agentSettings.trust.status.sent",
  declined: "agentSettings.trust.status.declined",
  expired: "agentSettings.trust.status.expired",
  failed: "agentSettings.trust.status.failed",
} as const satisfies Record<ProposalStatus, MobileTextKey>;

const EVERY_MINUTES = [5, 10, 15, 30, 60] as const;
const EXPIRES_HOURS = [6, 24, 72, 168] as const;
const APPROVAL_MODE_OPTIONS: readonly ApprovalMode[] = ["review", "owner-final", "auto"];
const VISIBILITY_OPTIONS: readonly ApproverVisibility[] = ["blind", "context"];

function cloneSettings(settings: AgentTrustSettings): AgentTrustSettings {
  return {
    ...settings,
    capabilities: settings.capabilities.map((capability) => ({
      ...capability,
      config: {
        ...(capability.config.targets ? { targets: [...capability.config.targets] } : {}),
        ...(capability.config.agentIds ? { agentIds: [...capability.config.agentIds] } : {}),
        ...(capability.config.maxLength === undefined ? {} : { maxLength: capability.config.maxLength }),
        ...(capability.config.allowDomains ? { allowDomains: [...capability.config.allowDomains] } : {}),
        ...(capability.config.denyDomains ? { denyDomains: [...capability.config.denyDomains] } : {}),
        ...(capability.config.perHour === undefined ? {} : { perHour: capability.config.perHour }),
      },
      policy: {
        ...capability.policy,
        approvers: capability.policy.approvers.map((entry) => ({ ...entry })),
      },
    })),
  };
}

function sameSettings(left: AgentTrustSettings | null, right: AgentTrustSettings | null): boolean {
  if (!left || !right) return left === right;
  const strip = ({ updatedAt: _updated, ...rest }: AgentTrustSettings) => rest;
  return JSON.stringify(strip(left)) === JSON.stringify(strip(right));
}

function newCapability(type: CapabilityType, existing: readonly AgentCapability[]): AgentCapability {
  let index = existing.length + 1;
  while (existing.some((capability) => capability.id === `task-${index}`)) index += 1;
  return (
    normalizeCapability({
      id: `task-${index}`,
      type,
      enabled: true,
      config: {},
      policy: defaultApprovalPolicy(type),
    }) ?? {
      id: `task-${index}`,
      type,
      enabled: true,
      config: {},
      policy: defaultApprovalPolicy(type),
    }
  );
}

function proposalToneClass(status: ProposalStatus) {
  if (status === "sent") return "text-success-text";
  if (status === "declined" || status === "failed" || status === "expired") return "text-danger-text";
  return "text-warning-text";
}

/**
 * Untrusted / Restricted Access screen for phone:
 * - Agent picker (with unsaved-change guard)
 * - Restricted access mode switch (trusted vs untrusted, owner-only, saves immediately)
 * - Editable fact sheet
 * - Editable tasks / capabilities (add, remove, enable/disable, targets, schedule, allowed agents, approval mode, approvers, visibility, expiry)
 * - Sticky dirty Save & Reset bar
 * - Recent drafts / proposals list
 */
export function UntrustedAgentsScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const params = useLocalSearchParams<{ serverId?: string; agentId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const isOwner = server.role === "owner";

  const spaces = useServerSpaces(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const calls = useMemo(() => hostUntrustedCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [foreground, muted, warning] = useThemeColor(["foreground", "muted", "warning"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const warningColor = String(warning);
  const dangerTextColor = String(useCSSVariable("--openbot-danger-text"));
  const dark = isDarkTheme(theme);
  const colorScheme = dark ? "dark" : "light";

  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const pickerAgents = useMemo(() => {
    const inSpace = serverAgents.filter((agent) => membership.agentInCurrent(agent.id));
    return inSpace.length > 0 ? inSpace : serverAgents;
  }, [membership, serverAgents]);

  const initialAgentId =
    typeof params.agentId === "string" && pickerAgents.some((agent) => agent.id === params.agentId)
      ? params.agentId
      : (pickerAgents[0]?.id ?? "");
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);

  const [selectedAgentId, setSelectedAgentId] = useState<string>(initialAgentId);
  const effectiveAgentId =
    selectedAgentId && pickerAgents.some((agent) => agent.id === selectedAgentId)
      ? selectedAgentId
      : (pickerAgents[0]?.id ?? "");

  const otherAgents = useMemo(
    () => serverAgents.filter((agent) => agent.id !== effectiveAgentId),
    [effectiveAgentId, serverAgents],
  );

  const [view, setView] = useState<UntrustedAgentsView | null>(null);
  const [draft, setDraft] = useState<AgentTrustSettings | null>(null);
  const [resetVersion, setResetVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingMode, setPendingMode] = useState<"trusted" | "untrusted" | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const requestRunRef = useRef(0);
  const saveLockRef = useRef(false);
  const pendingAlertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pendingAlertTimerRef.current !== null) {
        clearTimeout(pendingAlertTimerRef.current);
        pendingAlertTimerRef.current = null;
      }
    };
  }, []);

  const dirty = useMemo(() => !sameSettings(view?.settings ?? null, draft), [draft, view]);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  usePreventRemove(!discarding && dirty, ({ repeat }) => {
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

  const agentName = useCallback(
    (id: string) => serverAgents.find((agent) => agent.id === id)?.name ?? id,
    [serverAgents],
  );

  const approverLabel = useCallback(
    (approver: Approver) => (approver.kind === "owner" ? t("agentSettings.trust.owner") : agentName(approver.agentId)),
    [agentName, t],
  );

  const loadAgent = useCallback(
    async (agentId: string, forceResetDraft = false) => {
      if (!agentId || !online) return;
      const run = ++requestRunRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await calls.get(agentId);
        if (run !== requestRunRef.current) return;
        setView(next);
        setDraft((current) => {
          if (forceResetDraft || current === null || !dirtyRef.current) {
            setResetVersion((version) => version + 1);
            return cloneSettings(next.settings);
          }
          return current;
        });
      } catch (failure) {
        if (run === requestRunRef.current) {
          setView(null);
          setDraft(null);
          setError(errorMessage(failure, t("agentSettings.trust.loadFailed")));
        }
      } finally {
        if (run === requestRunRef.current) setLoading(false);
      }
    },
    [calls, errorMessage, online, t],
  );

  useEffect(() => {
    saveLockRef.current = false;
    setPendingMode(null);
    setSaveError(null);
    if (!effectiveAgentId) {
      setView(null);
      setDraft(null);
      return;
    }
    setView(null);
    setDraft(null);
    void loadAgent(effectiveAgentId, true);
  }, [effectiveAgentId, loadAgent]);

  const onRefresh = useCallback(async () => {
    if (!effectiveAgentId || !online) return;
    setRefreshing(true);
    try {
      await loadAgent(effectiveAgentId, false);
    } finally {
      setRefreshing(false);
    }
  }, [effectiveAgentId, loadAgent, online]);

  const changeDraft = useCallback((update: (settings: AgentTrustSettings) => AgentTrustSettings) => {
    setSaveError(null);
    setDraft((current) => (current ? update(cloneSettings(current)) : current));
  }, []);

  const changeCapability = useCallback(
    (id: string, update: (capability: AgentCapability) => AgentCapability) => {
      changeDraft((settings) => ({
        ...settings,
        capabilities: settings.capabilities.map((capability) =>
          capability.id === id ? update(capability) : capability,
        ),
      }));
    },
    [changeDraft],
  );

  const commitToggleRestricted = useCallback(
    async (restricted: boolean, discardDraft = false) => {
      if (!view || !isOwner || !online || saveLockRef.current) return;
      saveLockRef.current = true;
      void haptics.impact("medium");
      const nextMode = restricted ? "untrusted" : "trusted";
      setPendingMode(nextMode);
      setSaving(true);
      setSaveError(null);
      try {
        const saved = await calls.save({
          ...view.settings,
          mode: nextMode,
        });
        setView(saved);
        setDraft((current) => {
          if (discardDraft || !current || sameSettings(view.settings, current)) {
            setResetVersion((version) => version + 1);
            return cloneSettings(saved.settings);
          }
          return { ...current, mode: nextMode };
        });
        void refreshDecisionQueue(serverId);
        void haptics.notification("success");
      } catch (failure) {
        void haptics.notification("error");
        setSaveError(errorMessage(failure, t("agentSettings.trust.saveFailed")));
      } finally {
        saveLockRef.current = false;
        setPendingMode(null);
        setSaving(false);
      }
    },
    [calls, errorMessage, isOwner, online, serverId, t, view],
  );

  const toggleRestricted = useCallback(
    (restricted: boolean) => {
      if (!view || !isOwner || !online || saveLockRef.current) return;
      if (!restricted && dirtyRef.current) {
        Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
          { text: t("common.unsaved.keepEditing"), style: "cancel" },
          {
            text: t("common.unsaved.discard"),
            style: "destructive",
            onPress: () => {
              void commitToggleRestricted(false, true);
            },
          },
        ]);
        return;
      }
      void commitToggleRestricted(restricted, false);
    },
    [commitToggleRestricted, isOwner, online, t, view],
  );

  const saveDraft = useCallback(async () => {
    if (!draft || !isOwner || !online || saveLockRef.current) return;
    saveLockRef.current = true;
    void haptics.impact("medium");
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await calls.save(draft);
      setView(saved);
      setDraft(cloneSettings(saved.settings));
      setResetVersion((version) => version + 1);
      void refreshDecisionQueue(serverId);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setSaveError(errorMessage(failure, t("agentSettings.trust.saveFailed")));
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  }, [calls, draft, errorMessage, isOwner, online, serverId, t]);

  const resetDraft = useCallback(() => {
    if (!view || saving) return;
    void haptics.selection();
    setSaveError(null);
    setDraft(cloneSettings(view.settings));
    setResetVersion((version) => version + 1);
  }, [saving, view]);

  const selectAgent = useCallback(
    (nextAgentId: string) => {
      if (nextAgentId === effectiveAgentId) return;
      if (dirty) {
        setAgentPickerOpen(false);
        if (pendingAlertTimerRef.current !== null) {
          clearTimeout(pendingAlertTimerRef.current);
        }
        pendingAlertTimerRef.current = setTimeout(() => {
          pendingAlertTimerRef.current = null;
          Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
            { text: t("common.unsaved.keepEditing"), style: "cancel" },
            {
              text: t("common.unsaved.discard"),
              style: "destructive",
              onPress: () => {
                void haptics.selection();
                setSelectedAgentId(nextAgentId);
              },
            },
          ]);
        }, 350);
        return;
      }
      void haptics.selection();
      setSelectedAgentId(nextAgentId);
    },
    [dirty, effectiveAgentId, t],
  );

  const addTaskActions = useMemo<MenuAction[]>(
    () =>
      CAPABILITY_TYPES.map((type) => ({
        id: type,
        title: t(TYPE_TEXT[type]),
      })),
    [t],
  );

  const isRestricted = (draft?.mode ?? view?.settings.mode) === "untrusted";
  const locked = !isOwner || saving || !online;
  const showSaveBar = isOwner && dirty && isRestricted && draft !== null;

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
        contentContainerStyle={{ paddingBottom: showSaveBar ? 24 : insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        <Typography.Paragraph className="px-1 text-muted" style={typeScale.small}>
          {t("agentSettings.trust.description")}
        </Typography.Paragraph>

        {pickerAgents.length === 0 ? (
          <View
            className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
            style={{ borderCurve: "continuous" }}
          >
            <ShieldAlert size={28} color={mutedColor} strokeWidth={1.6} />
            <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
              {t("workspace.spaces.noAgents")}
            </Typography.Paragraph>
          </View>
        ) : (
          <>
            {/* Agent picker */}
            <AgentPickerTrigger
              selectedAgent={pickerAgents.find((agent) => agent.id === effectiveAgentId)}
              serverId={serverId}
              fallbackLabel={t("workflow.agent.choose")}
              onPress={() => setAgentPickerOpen(true)}
            />
            <AgentPickerModal
              visible={agentPickerOpen}
              agents={pickerAgents}
              serverId={serverId}
              selectedId={effectiveAgentId || null}
              onSelect={(agentId) => {
                if (agentId) selectAgent(agentId);
              }}
              onClose={() => setAgentPickerOpen(false)}
            />

            {error ? (
              <View
                className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6"
                style={{ borderCurve: "continuous" }}
              >
                <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
                  {error}
                </Typography.Paragraph>
                <Button variant="secondary" size="sm" onPress={() => void loadAgent(effectiveAgentId, true)}>
                  <Button.Label>{t("common.retry")}</Button.Label>
                </Button>
              </View>
            ) : loading && !view ? (
              <View className="items-center justify-center py-10">
                <ActivityIndicator />
              </View>
            ) : view && draft ? (
              <>
                {saveError ? (
                  <View
                    accessibilityRole="alert"
                    className="rounded-grouped border border-danger bg-grouped px-4 py-3"
                    style={{ borderCurve: "continuous" }}
                  >
                    <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                      {saveError}
                    </Typography.Paragraph>
                  </View>
                ) : null}

                {/* Mode switch */}
                <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                  <View className="flex-row items-center gap-2">
                    <View className="min-w-0 flex-1">
                      <SettingsSwitch
                        label={t("agentSettings.trust.restricted")}
                        value={(pendingMode ?? view.settings.mode) === "untrusted"}
                        disabled={!isOwner || !view.available || saving || !online}
                        dark={dark}
                        onValueChange={(next) => toggleRestricted(next)}
                      />
                    </View>
                    {pendingMode !== null ? <ActivityIndicator size="small" /> : null}
                  </View>
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("agentSettings.trust.restrictedHint")}
                  </Typography.Paragraph>
                  {!isOwner ? (
                    <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
                      {t("agentSettings.trust.ownerOnly")}
                    </Typography.Paragraph>
                  ) : null}
                  {!view.available ? (
                    <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
                      {t("agentSettings.trust.unavailable")}
                    </Typography.Paragraph>
                  ) : null}
                </View>

                {isRestricted ? (
                  <>
                    {/* Editable fact sheet */}
                    <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                      <View className="flex-row items-center gap-2">
                        <FileText size={16} color={mutedColor} strokeWidth={2} />
                        <Typography.Heading type="h4">{t("agentSettings.trust.sheet")}</Typography.Heading>
                      </View>
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("agentSettings.trust.sheetHint")}
                      </Typography.Paragraph>
                      <SheetFormField
                        label={t("agentSettings.trust.sheet")}
                        hideLabel
                        multiline
                        appearance="soft"
                        value={draft.sheet}
                        editable={!locked}
                        maxLength={UNTRUSTED_LIMITS.sheet}
                        placeholder={t("agentSettings.trust.sheetPlaceholder")}
                        hint={
                          draft.sheet.length > 0
                            ? t("agentSettings.limit.count", {
                                length: String(draft.sheet.length),
                                max: String(UNTRUSTED_LIMITS.sheet),
                              })
                            : undefined
                        }
                        onChangeText={(sheet) => changeDraft((current) => ({ ...current, sheet }))}
                      />
                    </View>

                    {/* Editable capabilities / tasks */}
                    <View className="gap-2.5">
                      <View className="flex-row items-center justify-between gap-2 px-1">
                        <View className="min-w-0 flex-1 gap-0.5">
                          <View className="flex-row items-center gap-2">
                            <ListChecks size={16} color={mutedColor} strokeWidth={2} />
                            <Typography.Heading type="h4">{t("agentSettings.trust.tasks")}</Typography.Heading>
                          </View>
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {t("agentSettings.trust.tasksHint")}
                          </Typography.Paragraph>
                        </View>
                        {isOwner && !locked && draft.capabilities.length < UNTRUSTED_LIMITS.capabilities ? (
                          <MenuView
                            colorScheme={colorScheme}
                            actions={addTaskActions}
                            onPressAction={({ nativeEvent }) => {
                              const type = CAPABILITY_TYPES.find((entry) => entry === nativeEvent.event);
                              if (!type) return;
                              void haptics.impact("soft");
                              changeDraft((current) => ({
                                ...current,
                                capabilities: [...current.capabilities, newCapability(type, current.capabilities)],
                              }));
                            }}
                          >
                            <View
                              accessible
                              accessibilityRole="button"
                              className="flex-row items-center gap-1.5 rounded-full bg-grouped px-3 py-2"
                            >
                              <Plus size={14} color={fgColor} strokeWidth={2} />
                              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                                {t("agentSettings.trust.addTask")}
                              </Typography.Paragraph>
                            </View>
                          </MenuView>
                        ) : null}
                      </View>

                      {draft.capabilities.length === 0 ? (
                        <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
                          <Typography.Paragraph className="text-muted" style={typeScale.small}>
                            {t("agentSettings.trust.noTasks")}
                          </Typography.Paragraph>
                        </View>
                      ) : (
                        draft.capabilities.map((capability) => {
                          const notice = view.notices?.find((entry) => entry.capabilityId === capability.id);
                          return (
                            <CapabilityEditorCard
                              key={capability.id}
                              capability={capability}
                              resetVersion={resetVersion}
                              locked={locked}
                              dark={dark}
                              problem={notice?.problem}
                              otherAgents={otherAgents}
                              approverLabel={approverLabel}
                              fgColor={fgColor}
                              mutedColor={mutedColor}
                              warningColor={warningColor}
                              dangerTextColor={dangerTextColor}
                              onChange={(update) => changeCapability(capability.id, update)}
                              onRemove={() => {
                                void haptics.impact("soft");
                                changeDraft((current) => ({
                                  ...current,
                                  capabilities: current.capabilities.filter((entry) => entry.id !== capability.id),
                                }));
                              }}
                            />
                          );
                        })
                      )}
                    </View>

                    {/* Recent drafts list */}
                    <View className="gap-2.5">
                      <Typography.Heading type="h4" className="px-1">
                        {t("agentSettings.trust.recent")}
                      </Typography.Heading>
                      {view.proposals.length === 0 ? (
                        <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
                          <Typography.Paragraph className="text-muted" style={typeScale.small}>
                            {t("agentSettings.trust.noRecent")}
                          </Typography.Paragraph>
                        </View>
                      ) : (
                        view.proposals.slice(0, 20).map((proposal) => {
                          const createdMs = Date.parse(proposal.createdAt);
                          return (
                            <View
                              key={proposal.id}
                              className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                              style={{ borderCurve: "continuous" }}
                            >
                              <View className="flex-row items-baseline justify-between gap-2">
                                <Typography.Paragraph
                                  weight="semibold"
                                  className={proposalToneClass(proposal.status)}
                                  style={typeScale.caption}
                                >
                                  {t(STATUS_TEXT[proposal.status])}
                                </Typography.Paragraph>
                                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                  {Number.isFinite(createdMs)
                                    ? format.date(createdMs, { dateStyle: "short", timeStyle: "short" })
                                    : proposal.createdAt}
                                </Typography.Paragraph>
                              </View>
                              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                                {t(TYPE_TEXT[proposal.type])}
                              </Typography.Paragraph>
                              <Typography.Paragraph selectable style={typeScale.small}>
                                {proposal.text}
                              </Typography.Paragraph>
                              {proposal.context ? (
                                <View
                                  className="rounded-lg bg-control/60 px-2.5 py-2"
                                  style={{ borderCurve: "continuous" }}
                                >
                                  <Typography.Paragraph
                                    numberOfLines={3}
                                    className="text-muted"
                                    style={typeScale.caption}
                                  >
                                    {proposal.context}
                                  </Typography.Paragraph>
                                </View>
                              ) : null}
                              {proposal.steps.length > 0 ? (
                                <View className="gap-0.5 border-t border-grouped-border pt-1.5">
                                  {proposal.steps.map((step) => (
                                    <Typography.Paragraph
                                      key={`${proposal.id}-${step.by}-${step.at}`}
                                      className="text-muted"
                                      style={typeScale.caption}
                                    >
                                      {step.note ? `${step.byName}: ${step.note}` : step.byName}
                                    </Typography.Paragraph>
                                  ))}
                                </View>
                              ) : null}
                            </View>
                          );
                        })
                      )}
                    </View>
                  </>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      {showSaveBar ? (
        <View
          className="gap-2 border-t border-grouped-border bg-background px-4 pt-3"
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
        >
          {saveError ? (
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
              {saveError}
            </Typography.Paragraph>
          ) : (
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("agentSettings.trust.saveLabel")}
            </Typography.Paragraph>
          )}
          <View className="flex-row items-center gap-2.5">
            <Button className="flex-1" variant="secondary" size="sm" isDisabled={saving} onPress={resetDraft}>
              <Button.Label>{t("agentSettings.eventCheck.reset")}</Button.Label>
            </Button>
            <Button
              className="flex-1"
              variant="primary"
              size="sm"
              isDisabled={saving || !online}
              onPress={() => void saveDraft()}
            >
              <Button.Label>{saving ? t("common.saving") : t("common.save")}</Button.Label>
            </Button>
          </View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

function CapabilityEditorCard({
  capability,
  resetVersion,
  locked,
  dark,
  problem,
  otherAgents,
  approverLabel,
  fgColor,
  mutedColor,
  warningColor,
  dangerTextColor,
  onChange,
  onRemove,
}: {
  capability: AgentCapability;
  resetVersion: number;
  locked: boolean;
  dark: boolean;
  problem: "meta-permission" | "meta-failed" | undefined;
  otherAgents: readonly MobileAgent[];
  approverLabel: (approver: Approver) => string;
  fgColor: string;
  mutedColor: string;
  warningColor: string;
  dangerTextColor: string;
  onChange: (update: (capability: AgentCapability) => AgentCapability) => void;
  onRemove: () => void;
}) {
  const { t } = useText();
  const colorScheme = dark ? "dark" : "light";
  const [targetsText, setTargetsText] = useState(() => (capability.config.targets ?? []).join("\n"));
  const lastResetRef = useRef(resetVersion);

  useEffect(() => {
    if (lastResetRef.current !== resetVersion) {
      lastResetRef.current = resetVersion;
      setTargetsText((capability.config.targets ?? []).join("\n"));
    }
  }, [capability.config.targets, resetVersion]);

  const setPolicy = (patch: Partial<AgentCapability["policy"]>) =>
    onChange((current) => ({ ...current, policy: { ...current.policy, ...patch } }));

  const currentEvery = capability.everyMinutes ?? 10;
  const everyOptions = (
    EVERY_MINUTES.some((minutes) => minutes === currentEvery)
      ? [...EVERY_MINUTES]
      : [...EVERY_MINUTES, currentEvery].sort((a, b) => a - b)
  ).map((minutes) => ({
    value: minutes,
    label: t("agentSettings.trust.everyMinutes", { count: minutes }),
  }));

  const currentExpires = capability.policy.expiresHours;
  const expiresOptions = (
    EXPIRES_HOURS.some((hours) => hours === currentExpires)
      ? [...EXPIRES_HOURS]
      : [...EXPIRES_HOURS, currentExpires].sort((a, b) => a - b)
  ).map((hours) => ({
    value: hours,
    label: t("agentSettings.trust.expiresHours", { count: hours }),
  }));

  const modeOptions = useMemo(
    () => APPROVAL_MODE_OPTIONS.map((mode) => ({ value: mode, label: t(MODE_TEXT[mode]) })),
    [t],
  );

  const visibilityOptions = useMemo(
    () => VISIBILITY_OPTIONS.map((visibility) => ({ value: visibility, label: t(VISIBILITY_TEXT[visibility]) })),
    [t],
  );

  const addableApprovers = useMemo<MenuAction[]>(() => {
    const approverAgentIds = new Set(
      capability.policy.approvers.flatMap((entry) => (entry.kind === "agent" ? [entry.agentId] : [])),
    );
    const hasOwnerApprover = capability.policy.approvers.some((entry) => entry.kind === "owner");
    const items: MenuAction[] = [];
    if (!hasOwnerApprover) items.push({ id: "__owner__", title: t("agentSettings.trust.owner") });
    for (const agent of otherAgents) {
      if (!approverAgentIds.has(agent.id)) {
        items.push({ id: agent.id, title: agent.name });
      }
    }
    return items;
  }, [capability.policy.approvers, otherAgents, t]);

  const canAddApprover =
    !locked && capability.policy.approvers.length < UNTRUSTED_LIMITS.approvers && addableApprovers.length > 0;

  return (
    <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
      <View className="gap-1">
        <SettingsSwitch
          label={capability.label?.trim() || t(TYPE_TEXT[capability.type])}
          value={capability.enabled}
          disabled={locked}
          dark={dark}
          onValueChange={(enabled) => {
            void haptics.selection();
            onChange((current) => ({ ...current, enabled }));
          }}
        />
        {capability.label?.trim() ? (
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t(TYPE_TEXT[capability.type])}
          </Typography.Paragraph>
        ) : null}
      </View>

      {problem ? (
        <View
          className="flex-row items-start gap-2 rounded-lg bg-warning/15 p-2.5"
          style={{ borderCurve: "continuous" }}
        >
          <AlertTriangle size={15} color={warningColor} strokeWidth={2} />
          <Typography.Paragraph className="min-w-0 flex-1 text-warning-text" style={typeScale.caption}>
            {problem === "meta-permission"
              ? t("agentSettings.trust.problem.metaPermission")
              : t("agentSettings.trust.problem.metaFailed")}
          </Typography.Paragraph>
        </View>
      ) : null}

      {capability.type === "meta.comments.read" ? (
        <View className="gap-3 border-t border-grouped-border pt-3">
          <SheetFormField
            label={t("agentSettings.trust.targets")}
            hint={t("agentSettings.trust.targetsHint")}
            multiline
            appearance="soft"
            value={targetsText}
            editable={!locked}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(next) => {
              setTargetsText(next);
              const targets = next
                .split(/[\s,]+/u)
                .map((entry) => entry.trim())
                .filter(Boolean);
              onChange((current) => ({
                ...current,
                config: { ...current.config, targets },
              }));
            }}
          />
          <View className="flex-row items-center justify-between gap-2">
            <Typography.Paragraph className="min-w-0 flex-1" style={typeScale.small}>
              {t("agentSettings.trust.every")}
            </Typography.Paragraph>
            <SettingsPicker<number>
              value={currentEvery}
              options={everyOptions}
              enabled={!locked}
              dark={dark}
              label={t("agentSettings.trust.every")}
              onChange={(everyMinutes) => {
                void haptics.selection();
                onChange((current) => ({ ...current, everyMinutes }));
              }}
            />
          </View>
        </View>
      ) : null}

      {capability.type === "agent.message" ? (
        <View className="gap-2 border-t border-grouped-border pt-3">
          <Typography.Paragraph weight="medium" style={typeScale.small}>
            {t("agentSettings.trust.agents")}
          </Typography.Paragraph>
          {otherAgents.length === 0 ? (
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.spaces.noAgents")}
            </Typography.Paragraph>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {otherAgents.map((agent) => {
                const chosen = (capability.config.agentIds ?? []).includes(agent.id);
                return (
                  <Pressable
                    key={agent.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: chosen, disabled: locked }}
                    disabled={locked}
                    onPress={() => {
                      void haptics.selection();
                      onChange((current) => {
                        const ids = current.config.agentIds ?? [];
                        return {
                          ...current,
                          config: {
                            ...current.config,
                            agentIds: ids.includes(agent.id)
                              ? ids.filter((entry) => entry !== agent.id)
                              : [...ids, agent.id],
                          },
                        };
                      });
                    }}
                    className={chosen ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"}
                    style={({ pressed }) => ({ opacity: locked ? 0.5 : pressed ? 0.7 : 1 })}
                  >
                    <Typography.Paragraph
                      weight={chosen ? "semibold" : "medium"}
                      className={chosen ? "text-accent-foreground" : "text-foreground"}
                      style={typeScale.caption}
                    >
                      {agent.name}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      ) : null}

      {/* Approval policy controls */}
      <View className="gap-2.5 border-t border-grouped-border pt-3">
        <SettingsSection>
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker<ApprovalMode>
                value={capability.policy.mode}
                options={modeOptions}
                enabled={!locked}
                dark={dark}
                label={t("agentSettings.trust.approval")}
                onChange={(mode) => {
                  void haptics.selection();
                  setPolicy({ mode });
                }}
              />
            }
          >
            <Typography.Paragraph style={typeScale.small}>{t("agentSettings.trust.approval")}</Typography.Paragraph>
          </SettingsRow>

          {capability.policy.mode !== "auto" ? (
            <>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker<ApproverVisibility>
                    value={capability.policy.visibility}
                    options={visibilityOptions}
                    enabled={!locked}
                    dark={dark}
                    label={t("agentSettings.trust.visibility")}
                    onChange={(visibility) => {
                      void haptics.selection();
                      setPolicy({ visibility });
                    }}
                  />
                }
              >
                <Typography.Paragraph style={typeScale.small}>
                  {t("agentSettings.trust.visibility")}
                </Typography.Paragraph>
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker<number>
                    value={currentExpires}
                    options={expiresOptions}
                    enabled={!locked}
                    dark={dark}
                    label={t("agentSettings.trust.expires")}
                    onChange={(expiresHours) => {
                      void haptics.selection();
                      setPolicy({ expiresHours });
                    }}
                  />
                }
              >
                <Typography.Paragraph style={typeScale.small}>{t("agentSettings.trust.expires")}</Typography.Paragraph>
              </SettingsRow>
            </>
          ) : null}
        </SettingsSection>

        {capability.policy.mode !== "auto" ? (
          <View className="gap-2">
            <View className="gap-0.5">
              <Typography.Paragraph weight="medium" style={typeScale.small}>
                {t("agentSettings.trust.approvers")}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("agentSettings.trust.approversHint")}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("agentSettings.trust.approverOnlyRestricted")}
              </Typography.Paragraph>
            </View>

            <View className="flex-row flex-wrap items-center gap-2">
              {capability.policy.approvers.length === 0 ? (
                <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                  {t("agentSettings.trust.owner")}
                </Typography.Paragraph>
              ) : (
                (() => {
                  const counts = new Map<string, number>();
                  return capability.policy.approvers.map((approver, index) => {
                    const name = approverLabel(approver);
                    const base = approver.kind === "owner" ? "owner" : `agent:${approver.agentId}`;
                    const seen = (counts.get(base) ?? 0) + 1;
                    counts.set(base, seen);
                    const itemKey = seen === 1 ? base : `${base}#${seen}`;
                    return (
                      <Pressable
                        key={itemKey}
                        accessibilityRole="button"
                        accessibilityLabel={t("agentSettings.trust.removeApprover", { name })}
                        disabled={locked}
                        onPress={() => {
                          void haptics.impact("soft");
                          setPolicy({
                            approvers: capability.policy.approvers.filter((_, at) => at !== index),
                          });
                        }}
                        className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
                        style={({ pressed }) => ({ opacity: locked ? 0.5 : pressed ? 0.7 : 1 })}
                      >
                        <Typography.Paragraph weight="medium" style={typeScale.caption}>
                          {`${index + 1}. ${name}`}
                        </Typography.Paragraph>
                        {!locked ? <X size={12} color={mutedColor} strokeWidth={2.2} /> : null}
                      </Pressable>
                    );
                  });
                })()
              )}

              {canAddApprover ? (
                <MenuView
                  colorScheme={colorScheme}
                  actions={addableApprovers}
                  onPressAction={({ nativeEvent }) => {
                    const choice = nativeEvent.event;
                    const next: Approver =
                      choice === "__owner__" ? { kind: "owner" } : { kind: "agent", agentId: choice };
                    void haptics.impact("soft");
                    setPolicy({ approvers: [...capability.policy.approvers, next] });
                  }}
                >
                  <View
                    accessible
                    accessibilityRole="button"
                    className="flex-row items-center gap-1 rounded-full border border-grouped-border px-3 py-1.5"
                  >
                    <Plus size={12} color={fgColor} strokeWidth={2} />
                    <Typography.Paragraph weight="medium" style={typeScale.caption}>
                      {t("agentSettings.trust.addApprover")}
                    </Typography.Paragraph>
                  </View>
                </MenuView>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      {!locked ? (
        <View className="flex-row justify-end border-t border-grouped-border pt-2">
          <Button variant="ghost" size="sm" onPress={onRemove}>
            <Trash2 size={13} color={dangerTextColor} strokeWidth={2} />
            <Button.Label className="text-danger-text">{t("agentSettings.trust.removeTask")}</Button.Label>
          </Button>
        </View>
      ) : null}
    </View>
  );
}
