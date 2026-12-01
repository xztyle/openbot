import type {
  AgentCapability,
  ApprovalMode,
  Approver,
  ApproverVisibility,
  CapabilityType,
  ProposalStatus,
  UntrustedAgentsView,
} from "@openbot/contracts/untrusted-agents";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostUntrustedCalls } from "@openbot/team-client/untrusted-port";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import FileText from "lucide-react-native/icons/file-text";
import ListChecks from "lucide-react-native/icons/list-checks";
import ShieldAlert from "lucide-react-native/icons/shield-alert";
import AlertTriangle from "lucide-react-native/icons/triangle-alert";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const TYPE_TEXT = {
  "meta.comments.read": "agentSettings.trust.type.metaCommentsRead",
  "meta.comments.reply": "agentSettings.trust.type.metaCommentsReply",
  "agent.message": "agentSettings.trust.type.agentMessage",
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

function proposalToneClass(status: ProposalStatus) {
  if (status === "sent") return "text-success-text";
  if (status === "declined" || status === "failed" || status === "expired") return "text-danger-text";
  return "text-warning-text";
}

/**
 * Simplified Untrusted / Restricted Access screen for phone:
 * - Agent picker
 * - Restricted access mode switch (trusted vs untrusted, owner-only)
 * - Read-only fact sheet summary
 * - Read-only capabilities list with approval policies and notices
 * - Recent drafts / proposals list
 */
export function UntrustedAgentsScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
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

  const [muted, warning] = useThemeColor(["muted", "warning"]);
  const mutedColor = String(muted);
  const warningColor = String(warning);
  const dark = isDarkTheme(theme);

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

  const [selectedAgentId, setSelectedAgentId] = useState<string>(initialAgentId);
  const effectiveAgentId =
    selectedAgentId && pickerAgents.some((agent) => agent.id === selectedAgentId)
      ? selectedAgentId
      : (pickerAgents[0]?.id ?? "");

  const [view, setView] = useState<UntrustedAgentsView | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRunRef = useRef(0);

  const agentName = useCallback(
    (id: string) => serverAgents.find((agent) => agent.id === id)?.name ?? id,
    [serverAgents],
  );

  const approverLabel = useCallback(
    (approver: Approver) => (approver.kind === "owner" ? t("agentSettings.trust.owner") : agentName(approver.agentId)),
    [agentName, t],
  );

  const loadAgent = useCallback(
    async (agentId: string) => {
      if (!agentId || !online) return;
      const run = ++requestRunRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await calls.get(agentId);
        if (run !== requestRunRef.current) return;
        setView(next);
      } catch (failure) {
        if (run === requestRunRef.current) {
          setView(null);
          setError(errorMessage(failure, t("agentSettings.trust.loadFailed")));
        }
      } finally {
        if (run === requestRunRef.current) setLoading(false);
      }
    },
    [calls, errorMessage, online, t],
  );

  useEffect(() => {
    if (!effectiveAgentId) {
      setView(null);
      return;
    }
    setView(null);
    void loadAgent(effectiveAgentId);
  }, [effectiveAgentId, loadAgent]);

  const onRefresh = useCallback(async () => {
    if (!effectiveAgentId || !online) return;
    setRefreshing(true);
    try {
      await loadAgent(effectiveAgentId);
    } finally {
      setRefreshing(false);
    }
  }, [effectiveAgentId, loadAgent, online]);

  const toggleRestricted = useCallback(
    async (restricted: boolean) => {
      if (!view || !isOwner || saving || !online) return;
      void haptics.impact("medium");
      setSaving(true);
      try {
        const saved = await calls.save({
          ...view.settings,
          mode: restricted ? "untrusted" : "trusted",
        });
        setView(saved);
        void haptics.notification("success");
      } catch (failure) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(
          text.t("agentSettings.trust.restricted"),
          text.errorMessage(failure, text.t("agentSettings.trust.saveFailed")),
        );
      } finally {
        setSaving(false);
      }
    },
    [calls, isOwner, online, saving, view],
  );

  const isRestricted = view?.settings.mode === "untrusted";

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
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
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2"
            >
              {pickerAgents.map((agent) => {
                const selected = agent.id === effectiveAgentId;
                return (
                  <Pressable
                    key={agent.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      if (selected) return;
                      void haptics.selection();
                      setSelectedAgentId(agent.id);
                    }}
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

            {error ? (
              <View
                className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6"
                style={{ borderCurve: "continuous" }}
              >
                <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
                  {error}
                </Typography.Paragraph>
                <Button variant="secondary" size="sm" onPress={() => void loadAgent(effectiveAgentId)}>
                  <Button.Label>{t("common.retry")}</Button.Label>
                </Button>
              </View>
            ) : loading && !view ? (
              <View className="items-center justify-center py-10">
                <ActivityIndicator />
              </View>
            ) : view ? (
              <>
                {/* Mode switch */}
                <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                  <SettingsSwitch
                    label={t("agentSettings.trust.restricted")}
                    value={isRestricted}
                    disabled={!isOwner || !view.available || saving || !online}
                    dark={dark}
                    onValueChange={(next) => void toggleRestricted(next)}
                  />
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
                    {/* Fact sheet summary (read-only) */}
                    <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                      <View className="flex-row items-center gap-2">
                        <FileText size={16} color={mutedColor} strokeWidth={2} />
                        <Typography.Heading type="h4">{t("agentSettings.trust.sheet")}</Typography.Heading>
                      </View>
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("agentSettings.trust.sheetHint")}
                      </Typography.Paragraph>
                      <View className="rounded-xl bg-control/60 p-3" style={{ borderCurve: "continuous" }}>
                        <Typography.Paragraph
                          selectable
                          className={view.settings.sheet.trim() ? "text-foreground" : "text-muted"}
                          style={typeScale.small}
                        >
                          {view.settings.sheet.trim() || t("agentSettings.trust.sheetPlaceholder")}
                        </Typography.Paragraph>
                      </View>
                    </View>

                    {/* Capabilities list (read-only) */}
                    <View className="gap-2.5">
                      <View className="gap-0.5 px-1">
                        <View className="flex-row items-center gap-2">
                          <ListChecks size={16} color={mutedColor} strokeWidth={2} />
                          <Typography.Heading type="h4">{t("agentSettings.trust.tasks")}</Typography.Heading>
                        </View>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("agentSettings.trust.tasksHint")}
                        </Typography.Paragraph>
                      </View>

                      {view.settings.capabilities.length === 0 ? (
                        <View className="rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
                          <Typography.Paragraph className="text-muted" style={typeScale.small}>
                            {t("agentSettings.trust.noTasks")}
                          </Typography.Paragraph>
                        </View>
                      ) : (
                        view.settings.capabilities.map((capability) => {
                          const notice = view.notices?.find((entry) => entry.capabilityId === capability.id);
                          return (
                            <CapabilityReadOnlyCard
                              key={capability.id}
                              capability={capability}
                              problem={notice?.problem}
                              agentName={agentName}
                              approverLabel={approverLabel}
                              warningColor={warningColor}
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
    </View>
  );
}

function CapabilityReadOnlyCard({
  capability,
  problem,
  agentName,
  approverLabel,
  warningColor,
}: {
  capability: AgentCapability;
  problem: "meta-permission" | "meta-failed" | undefined;
  agentName: (id: string) => string;
  approverLabel: (approver: Approver) => string;
  warningColor: string;
}) {
  const { t } = useText();
  const title = capability.label?.trim() || t(TYPE_TEXT[capability.type]);
  const approversText =
    capability.policy.approvers.length > 0
      ? capability.policy.approvers.map(approverLabel).join(" → ")
      : t("agentSettings.trust.owner");

  return (
    <View className="gap-2 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-baseline justify-between gap-2">
        <Typography.Paragraph weight="semibold" numberOfLines={2} className="min-w-0 flex-1" style={typeScale.small}>
          {title}
        </Typography.Paragraph>
        <Typography.Paragraph
          weight="semibold"
          className={capability.enabled ? "text-success-text" : "text-muted"}
          style={typeScale.caption}
        >
          {capability.enabled ? t("workspace.debug.on") : t("workspace.debug.off")}
        </Typography.Paragraph>
      </View>

      {capability.label ? (
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {t(TYPE_TEXT[capability.type])}
        </Typography.Paragraph>
      ) : null}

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
        <View className="gap-1">
          {capability.config.targets && capability.config.targets.length > 0 ? (
            <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
              {`${t("agentSettings.trust.targets")}: ${capability.config.targets.join(", ")}`}
            </Typography.Paragraph>
          ) : null}
          {capability.everyMinutes !== undefined ? (
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {`${t("agentSettings.trust.every")}: ${t("agentSettings.trust.everyMinutes", {
                count: capability.everyMinutes,
              })}`}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}

      {capability.type === "agent.message" && capability.config.agentIds && capability.config.agentIds.length > 0 ? (
        <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
          {`${t("agentSettings.trust.agents")}: ${capability.config.agentIds.map(agentName).join(", ")}`}
        </Typography.Paragraph>
      ) : null}

      <View className="gap-1 border-t border-grouped-border pt-2">
        <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
          {`${t("agentSettings.trust.approval")}: ${t(MODE_TEXT[capability.policy.mode])}`}
        </Typography.Paragraph>
        {capability.policy.mode !== "auto" ? (
          <>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {`${t("agentSettings.trust.approvers")}: ${approversText}`}
            </Typography.Paragraph>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {`${t("agentSettings.trust.visibility")}: ${t(VISIBILITY_TEXT[capability.policy.visibility])}`}
            </Typography.Paragraph>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {`${t("agentSettings.trust.expires")}: ${t("agentSettings.trust.expiresHours", {
                count: capability.policy.expiresHours,
              })}`}
            </Typography.Paragraph>
          </>
        ) : null}
      </View>
    </View>
  );
}
