import type { AgentApproval, AgentApprovalsView } from "@openbot/contracts/agent-approvals";
import { canAdministerServer } from "@openbot/contracts/ipc";
import { agentDecisionRowKey, filterAgentDecisions } from "@openbot/team-client/today-helpers";
import { hostTrustCalls } from "@openbot/team-client/trust-port";
import { useIsFocused } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { mobileDeviceSeenStore, useDeviceSeenIds } from "@/shared/lib/device-seen-storage";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

function isExpectedUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/403" || reference === "http/404";
}

interface AgentDecisionsSectionProps {
  serverId: string;
  /** Increment to trigger a refresh (e.g. from pull-to-refresh). */
  refreshToken?: number;
}

/**
 * Inbox header section showing manager-decided approvals ("Decided by agents") with OK and Reopen
 * actions, plus the weekly "Your interventions" summary card.
 */
export function AgentDecisionsSection({ serverId, refreshToken = 0 }: AgentDecisionsSectionProps) {
  const { t, format } = useText();
  const isFocused = useIsFocused();
  const actions = useMobileWorkspaceActions();
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );
  const agents = useMobileWorkspaceSelector((workspace) => workspace.agents);
  const spaces = useServerSpaces(serverId);
  const seenKeys = useDeviceSeenIds("decided-by-agents-ok", serverId);

  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const eligible = isFocused && online && forkHost && isAdmin;

  const [viewState, setViewState] = useState<{ serverId: string; view: AgentApprovalsView | null }>({
    serverId,
    view: null,
  });
  const view = viewState.serverId === serverId ? viewState.view : null;
  const [busyId, setBusyId] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    void refreshToken;
    if (!eligible) return;
    let cancelled = false;
    void hostTrustCalls(() => actions.teamApi(serverId))
      .approvals()
      .then((next) => {
        if (!cancelled) setViewState({ serverId, view: next });
      })
      .catch((error: unknown) => {
        if (!cancelled && isExpectedUnsupportedError(error)) {
          setViewState({ serverId, view: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [actions, eligible, refreshToken, serverId]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);

  const rows = useMemo(() => {
    // Depend on seenKeys and space assignments so OK marks and space moves update the list immediately.
    void seenKeys;
    void spaces.data.agents;
    void spaces.data.spaces;
    void spaces.placed;
    if (!view) return [];
    const controller = actions.spacesStore.controller(serverId);
    return filterAgentDecisions(
      view.decided,
      spaces.available ? spaces.currentSpaceId : undefined,
      mobileDeviceSeenStore,
      serverId,
      (agentId) => controller.agentSpace(agentId),
    );
  }, [
    actions.spacesStore,
    seenKeys,
    serverId,
    spaces.available,
    spaces.currentSpaceId,
    spaces.data.agents,
    spaces.data.spaces,
    spaces.placed,
    view,
  ]);

  const keepItem = useCallback(
    (item: AgentApproval) => {
      void haptics.impact("light");
      mobileDeviceSeenStore.add("decided-by-agents-ok", serverId, agentDecisionRowKey(item));
    },
    [serverId],
  );

  const reopenItem = useCallback(
    async (item: AgentApproval) => {
      if (busyRef.current || busyId) return;
      busyRef.current = true;
      setBusyId(item.id);
      void haptics.impact("light");
      try {
        const next = await hostTrustCalls(() => actions.teamApi(serverId)).reopenApproval(item.id);
        setViewState({ serverId, view: next });
        void haptics.notification("success");
        const text = currentText();
        Alert.alert(text.t("workspace.agentDecisions.title"), text.t("workspace.agentDecisions.reopened"));
      } catch {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workspace.agentDecisions.title"), text.t("workspace.agentDecisions.reopenFailed"));
      } finally {
        busyRef.current = false;
        setBusyId(null);
      }
    },
    [actions, busyId, serverId],
  );

  if (!view) return null;

  const weekTotal = view.week.owner + view.week.agents;
  const previousTotal = view.previousWeek.owner + view.previousWeek.agents;
  const agentShare = weekTotal > 0 ? Math.round((view.week.agents / weekTotal) * 100) : 0;

  return (
    <View className="gap-4 px-4 pt-4 pb-2">
      {/* Your interventions weekly summary */}
      <View className="gap-1.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
        <Typography.Paragraph weight="semibold" style={typeScale.small}>
          {t("trust.interventions.title")}
        </Typography.Paragraph>
        {weekTotal === 0 ? (
          <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
            {t("trust.interventions.none")}
          </Typography.Paragraph>
        ) : (
          <>
            <Typography.Paragraph style={typeScale.small}>
              {t("trust.interventions.week", {
                owner: format.number(view.week.owner),
                agents: format.number(view.week.agents),
              })}
            </Typography.Paragraph>
            <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
              {t("trust.interventions.share", { share: format.number(agentShare) })}
            </Typography.Paragraph>
          </>
        )}
        {previousTotal > 0 ? (
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("trust.interventions.previous", {
              owner: format.number(view.previousWeek.owner),
              agents: format.number(view.previousWeek.agents),
            })}
          </Typography.Paragraph>
        ) : null}
      </View>

      {/* Decided by agents */}
      {rows.length > 0 ? (
        <View className="gap-2.5">
          <View className="gap-0.5 px-1">
            <Typography.Heading type="h4">{t("workspace.agentDecisions.title")}</Typography.Heading>
            <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
              {t("workspace.agentDecisions.description")}
            </Typography.Paragraph>
          </View>
          <View className="gap-2.5">
            {rows.map((item) => (
              <AgentDecisionRow
                key={agentDecisionRowKey(item)}
                item={item}
                manager={item.approverId ? agentsById.get(item.approverId) : undefined}
                asker={agentsById.get(item.askerId)}
                busy={busyId === item.id}
                onKeep={() => keepItem(item)}
                onReopen={() => void reopenItem(item)}
              />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function AgentDecisionRow({
  item,
  manager,
  asker,
  busy,
  onKeep,
  onReopen,
}: {
  item: AgentApproval;
  manager: MobileAgent | undefined;
  asker: MobileAgent | undefined;
  busy: boolean;
  onKeep: () => void;
  onReopen: () => void;
}) {
  const { t } = useText();
  const muted = String(useThemeColor("muted"));
  const [showTechnical, setShowTechnical] = useState(false);

  const managerName = manager?.name ?? t("mobile.workspace.needsYou.unknownAgent");
  const askerName = asker?.name ?? t("mobile.workspace.needsYou.unknownAgent");
  const summary = item.notice === "hands-free-summary";
  const heading = summary
    ? t("workspace.agentDecisions.handsFreeSummary", { space: item.title })
    : item.verdict === "approve"
      ? t("workspace.agentDecisions.approved", { manager: managerName, agent: askerName })
      : t("workspace.agentDecisions.declined", { manager: managerName, agent: askerName });
  const technical = summary ? "" : [item.title, item.reason, item.note].filter(Boolean).join("\n");
  const avatarAgent = manager ?? asker;

  return (
    <View className="gap-2.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-start gap-3">
        {avatarAgent ? (
          <BloubAvatar
            agentId={avatarAgent.id}
            serverId={avatarAgent.serverId}
            hue={avatarAgent.avatarHue}
            seed={avatarAgent.avatarSeed}
            size={36}
            animateIdle={false}
          />
        ) : null}
        <View className="min-w-0 flex-1 gap-1">
          <Typography.Paragraph weight="semibold" style={typeScale.small}>
            {heading}
          </Typography.Paragraph>
          {item.plain && summary ? (
            [item.plain.asks, item.plain.why, item.plain.ifYes, item.plain.ifNo].filter(Boolean).map((line) => (
              <Typography.Paragraph key={line} style={typeScale.small}>
                {line}
              </Typography.Paragraph>
            ))
          ) : item.plain ? (
            <>
              <Typography.Paragraph style={typeScale.small}>{item.plain.asks}</Typography.Paragraph>
              {item.plain.why ? (
                <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                  {item.plain.why}
                </Typography.Paragraph>
              ) : null}
            </>
          ) : null}
        </View>
      </View>

      {technical ? (
        <View className="gap-1.5">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showTechnical }}
            onPress={() => {
              void haptics.selection();
              setShowTechnical((current) => !current);
            }}
            className="flex-row items-center gap-1 self-start py-0.5"
          >
            {showTechnical ? (
              <ChevronDown size={14} color={muted} strokeWidth={2} />
            ) : (
              <ChevronRight size={14} color={muted} strokeWidth={2} />
            )}
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.today.technicalDetails")}
            </Typography.Paragraph>
          </Pressable>
          {showTechnical ? (
            <View className="rounded-xl bg-background px-3 py-2">
              <Typography.Paragraph selectable className="text-muted" style={typeScale.caption}>
                {technical}
              </Typography.Paragraph>
            </View>
          ) : null}
        </View>
      ) : null}

      <View className="flex-row items-center gap-2">
        <Button variant="secondary" size="sm" isDisabled={busy} onPress={onKeep}>
          <Button.Label>{t("workspace.agentDecisions.keep")}</Button.Label>
        </Button>
        {item.reopenable && !summary ? (
          <Button variant="ghost" size="sm" isDisabled={busy} onPress={onReopen}>
            <Button.Label>{t("workspace.agentDecisions.reopen")}</Button.Label>
          </Button>
        ) : null}
      </View>
    </View>
  );
}
