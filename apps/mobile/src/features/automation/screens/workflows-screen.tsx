import {
  isWorkflowStepKind,
  type RoutineFlowCanvas,
  type RoutineFlowLink,
  type RoutineFlowRoutine,
  type RoutineFlowStep,
  type RoutineFlowStepStatus,
  type WorkflowDetail,
  type WorkflowNode,
  type WorkflowNodeKind,
  type WorkflowRunDetail,
  type WorkflowRunStatus,
  type WorkflowStep,
  type WorkflowStepStatus,
  type WorkflowSummary,
} from "@openbot/contracts/ipc";
import { ROUTINE_FLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/routine-flows-v1";
import { WORKFLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/workflows-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { teamRoutineFlowsApi } from "@openbot/team-client/team-api-requests";
import { hostWorkflowsCalls } from "@openbot/team-client/workflow-client";
import * as Crypto from "expo-crypto";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import GitBranch from "lucide-react-native/icons/git-branch";
import Play from "lucide-react-native/icons/play";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import Square from "lucide-react-native/icons/square";
import WorkflowIcon from "lucide-react-native/icons/workflow";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { useForegroundPoll } from "@/shared/lib/use-foreground-poll";

type AutomationTab = "workflows" | "routine-flows";

const RUNS_PAGE_SIZE = 20;
const ACTIVE_RUN_POLL_MS = 4_000;

const NODE_KIND_LABEL = {
  trigger: "workflow.trigger.title",
  prompt: "workflow.prompt.title",
  asset: "workflow.asset.title",
  llm: "workflow.llm.title",
  agent: "workflow.agent.title",
  image: "workflow.image.title",
  condition: "workflow.condition.title",
  approval: "workflow.approval.title",
  output: "workflow.output.title",
  note: "workflow.note.title",
  text: "workflow.text.title",
  shape: "workflow.shape.title",
} as const satisfies Record<WorkflowNodeKind, MobileTextKey>;

const RUN_STATUS_LABEL = {
  running: "workflow.canvas.status.running",
  approval: "workflow.canvas.status.approval",
  stopping: "workspace.typing.stopping",
  done: "mobile.chat.plan.state.done",
  failed: "workflow.node.failed",
  stopped: "mobile.chat.plan.stopped",
} as const satisfies Record<WorkflowRunStatus, MobileTextKey>;

const STEP_STATUS_LABEL = {
  running: "workflow.node.running",
  approval: "workflow.canvas.status.approval",
  done: "mobile.chat.plan.state.done",
  failed: "workflow.node.failed",
  stopped: "mobile.chat.plan.stopped",
  skipped: "mobile.agent.webhook.activity.ignored",
} as const satisfies Record<WorkflowStepStatus, MobileTextKey>;

const FLOW_STEP_STATUS_LABEL = {
  running: "workflow.node.running",
  succeeded: "mobile.server.routines.status.completed",
  failed: "mobile.server.routines.status.failed",
  skipped: "mobile.agent.webhook.activity.ignored",
  cancelled: "mobile.agent.eventCheck.status.cancelled",
} as const satisfies Record<RoutineFlowStepStatus, MobileTextKey>;

function statusToneClass(status: WorkflowRunStatus | WorkflowStepStatus | RoutineFlowStepStatus) {
  if (status === "done" || status === "succeeded") return "text-success-text";
  if (status === "failed") return "text-danger-text";
  if (status === "approval") return "text-warning-text";
  if (status === "running" || status === "stopping") return "text-accent";
  return "text-muted";
}

function stringField(node: WorkflowNode | undefined, key: string): string | null {
  const value = node?.fields[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Workflows & routine flows screen (`/business/workflows`):
 * - Workflows tab: list workflows, view runs & read-only steps (no canvas editor), start/stop runs,
 *   retry/stop steps, and decide inline waiting approval steps.
 * - Routine flows tab: read-only list of an agent's routine flows, handoff links, and latest run steps.
 */
export function WorkflowsScreen() {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const supportsWorkflows = read().hasServerCapability(serverId, WORKFLOWS_CAPABILITY);
  const supportsRoutineFlows = read().hasServerCapability(serverId, ROUTINE_FLOWS_CAPABILITY);

  const spaces = useServerSpaces(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const [tab, setTab] = useState<AutomationTab>("workflows");
  const [refreshing, setRefreshing] = useState(false);

  const [muted, accent] = useThemeColor(["muted", "accent"]);
  const mutedColor = String(muted);
  const accentColor = String(accent);

  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const pickerAgents = useMemo(() => {
    const inSpace = serverAgents.filter((agent) => membership.agentInCurrent(agent.id));
    return inSpace.length > 0 ? inSpace : serverAgents;
  }, [membership, serverAgents]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const agentName = useCallback(
    (id: string | null) => (id ? (agentsById.get(id)?.name ?? t("workflow.agent.removed")) : t("workflow.agent.title")),
    [agentsById, t],
  );

  const workflowCalls = useMemo(() => hostWorkflowsCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  // --- Workflows list state ---
  const [workflows, setWorkflows] = useState<WorkflowSummary[] | null>(null);
  const [workflowsLoading, setWorkflowsLoading] = useState(false);
  const [workflowsError, setWorkflowsError] = useState<string | null>(null);
  const [startingWorkflowId, setStartingWorkflowId] = useState<string | null>(null);

  // --- Selected workflow & runs modal state ---
  const [selectedWorkflow, setSelectedWorkflow] = useState<WorkflowSummary | null>(null);
  const [workflowDetail, setWorkflowDetail] = useState<WorkflowDetail | null>(null);
  const [runs, setRuns] = useState<WorkflowRunDetail[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);

  // --- Selected run detail modal state ---
  const [selectedRun, setSelectedRun] = useState<WorkflowRunDetail | null>(null);
  const [runActionBusy, setRunActionBusy] = useState<string | null>(null);
  const workflowRequestRef = useRef(0);

  // --- Routine flows state ---
  const [selectedAgentId, setSelectedAgentId] = useState<string>(pickerAgents[0]?.id ?? "");
  const effectiveAgentId =
    selectedAgentId && pickerAgents.some((agent) => agent.id === selectedAgentId)
      ? selectedAgentId
      : (pickerAgents[0]?.id ?? "");
  const [canvas, setCanvas] = useState<RoutineFlowCanvas | null>(null);
  const [canvasLoading, setCanvasLoading] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const canvasRequestRef = useRef(0);

  const loadWorkflows = useCallback(async () => {
    if (!online || !supportsWorkflows) {
      setWorkflows([]);
      return;
    }
    setWorkflowsLoading(true);
    setWorkflowsError(null);
    try {
      const list = await workflowCalls.list();
      setWorkflows(list);
    } catch (caught: unknown) {
      setWorkflows((prev) => prev ?? []);
      setWorkflowsError(errorMessage(caught, t("workflow.page.failed")));
    } finally {
      setWorkflowsLoading(false);
    }
  }, [errorMessage, online, supportsWorkflows, t, workflowCalls]);

  const loadSelectedWorkflow = useCallback(
    async (workflowId: string, silent = false) => {
      if (!online || !supportsWorkflows) return;
      const ticket = ++workflowRequestRef.current;
      if (!silent) {
        setRunsLoading(true);
        setRunsError(null);
      }
      try {
        const [detail, page] = await Promise.all([
          workflowCalls.get(workflowId),
          workflowCalls.runs({ workflowId, limit: RUNS_PAGE_SIZE }),
        ]);
        if (ticket !== workflowRequestRef.current) return;
        setWorkflowDetail(detail);
        setRuns(page.runs);
        setNextBefore(page.nextBefore);
        setSelectedRun((current) => {
          if (!current) return null;
          return page.runs.find((candidate) => candidate.run.id === current.run.id) ?? current;
        });
      } catch (caught: unknown) {
        if (ticket === workflowRequestRef.current && !silent) {
          setRunsError(errorMessage(caught, t("workflow.page.failed")));
        }
      } finally {
        if (ticket === workflowRequestRef.current && !silent) setRunsLoading(false);
      }
    },
    [errorMessage, online, supportsWorkflows, t, workflowCalls],
  );

  const refreshRunDetail = useCallback(
    async (runId: string) => {
      if (!online || !supportsWorkflows) return;
      try {
        const next = await workflowCalls.run(runId);
        setSelectedRun((current) => (current?.run.id === runId ? next : current));
        setRuns((prev) => prev.map((entry) => (entry.run.id === runId ? next : entry)));
      } catch {
        // Ignore transient poll errors while run detail stays visible.
      }
    },
    [online, supportsWorkflows, workflowCalls],
  );

  const loadOlderRuns = useCallback(async () => {
    if (!selectedWorkflow || !nextBefore || loadingOlder || !online) return;
    setLoadingOlder(true);
    try {
      const page = await workflowCalls.runs({
        workflowId: selectedWorkflow.id,
        before: nextBefore,
        limit: RUNS_PAGE_SIZE,
      });
      setRuns((prev) => {
        const seen = new Set(prev.map((item) => item.run.id));
        const extra = page.runs.filter((item) => !seen.has(item.run.id));
        return [...prev, ...extra];
      });
      setNextBefore(page.nextBefore);
    } catch (caught: unknown) {
      setRunsError(errorMessage(caught, t("workflow.page.failed")));
    } finally {
      setLoadingOlder(false);
    }
  }, [errorMessage, loadingOlder, nextBefore, online, selectedWorkflow, t, workflowCalls]);

  const loadCanvas = useCallback(
    async (agentId: string) => {
      if (!agentId || !online || !supportsRoutineFlows) {
        setCanvas(null);
        return;
      }
      const ticket = ++canvasRequestRef.current;
      setCanvasLoading(true);
      setCanvasError(null);
      try {
        const next = await teamRoutineFlowsApi(actions.teamApi(serverId)).canvas(agentId);
        if (ticket !== canvasRequestRef.current) return;
        setCanvas(next);
      } catch (caught: unknown) {
        if (ticket === canvasRequestRef.current) {
          setCanvas(null);
          setCanvasError(errorMessage(caught, t("mobile.server.routines.loadFailed")));
        }
      } finally {
        if (ticket === canvasRequestRef.current) setCanvasLoading(false);
      }
    },
    [actions, errorMessage, online, serverId, supportsRoutineFlows, t],
  );

  useEffect(() => {
    if (tab === "workflows" && workflows === null) {
      void loadWorkflows();
    }
  }, [loadWorkflows, tab, workflows]);

  useEffect(() => {
    if (tab !== "routine-flows") return;
    if (!effectiveAgentId) {
      setCanvas(null);
      return;
    }
    void loadCanvas(effectiveAgentId);
  }, [effectiveAgentId, loadCanvas, tab]);

  const hasActiveSelectedRun =
    selectedRun !== null &&
    (selectedRun.run.status === "running" ||
      selectedRun.run.status === "approval" ||
      selectedRun.run.status === "stopping");
  const hasActiveWorkflowRuns =
    selectedWorkflow !== null &&
    runs.some(
      (item) => item.run.status === "running" || item.run.status === "approval" || item.run.status === "stopping",
    );

  useForegroundPoll({
    enabled: online && supportsWorkflows && (hasActiveSelectedRun || hasActiveWorkflowRuns),
    intervalMs: ACTIVE_RUN_POLL_MS,
    tag: "workflows",
    run: async () => {
      if (selectedRun) {
        await refreshRunDetail(selectedRun.run.id);
      } else if (selectedWorkflow) {
        await loadSelectedWorkflow(selectedWorkflow.id, true);
      }
    },
  });

  const onRefresh = useCallback(async () => {
    if (!online) return;
    setRefreshing(true);
    try {
      if (tab === "workflows") {
        await loadWorkflows();
      } else if (effectiveAgentId) {
        await loadCanvas(effectiveAgentId);
      }
    } finally {
      setRefreshing(false);
    }
  }, [effectiveAgentId, loadCanvas, loadWorkflows, online, tab]);

  const openWorkflow = useCallback(
    (summary: WorkflowSummary) => {
      void haptics.selection();
      setSelectedWorkflow(summary);
      setWorkflowDetail(null);
      setRuns([]);
      setNextBefore(null);
      setSelectedRun(null);
      void loadSelectedWorkflow(summary.id);
    },
    [loadSelectedWorkflow],
  );

  const startWorkflowRun = useCallback(
    async (summary: WorkflowSummary) => {
      if (!online || startingWorkflowId) return;
      void haptics.impact("medium");
      setStartingWorkflowId(summary.id);
      try {
        const started = await workflowCalls.startRun({
          workflowId: summary.id,
          requestId: Crypto.randomUUID(),
        });
        void haptics.notification("success");
        setSelectedWorkflow(summary);
        setSelectedRun(started);
        setRuns((prev) => [started, ...prev.filter((item) => item.run.id !== started.run.id)]);
        void loadSelectedWorkflow(summary.id, true);
        void loadWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.trigger.runWorkflow"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setStartingWorkflowId(null);
      }
    },
    [loadSelectedWorkflow, loadWorkflows, online, startingWorkflowId, workflowCalls],
  );

  const stopRun = useCallback(
    async (runId: string) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`stop-run:${runId}`);
      try {
        await workflowCalls.stopRun(runId);
        void haptics.notification("success");
        await refreshRunDetail(runId);
        void loadWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.node.stop"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [loadWorkflows, online, refreshRunDetail, runActionBusy, workflowCalls],
  );

  const stopStep = useCallback(
    async (step: WorkflowStep) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`stop-step:${step.id}`);
      try {
        await workflowCalls.stopStep(step.id);
        void haptics.notification("success");
        if (step.runId) await refreshRunDetail(step.runId);
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.node.stop"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [online, refreshRunDetail, runActionBusy, workflowCalls],
  );

  const retryStep = useCallback(
    async (step: WorkflowStep) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`retry-step:${step.id}`);
      try {
        await workflowCalls.retryStep({ stepId: step.id, requestId: Crypto.randomUUID() });
        void haptics.notification("success");
        if (step.runId) await refreshRunDetail(step.runId);
        void loadWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.node.retry"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [loadWorkflows, online, refreshRunDetail, runActionBusy, workflowCalls],
  );

  const decideStep = useCallback(
    async (step: WorkflowStep, approved: boolean) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`decide:${step.id}:${approved ? "yes" : "no"}`);
      try {
        await workflowCalls.decide({ stepId: step.id, approved });
        void haptics.notification("success");
        if (step.runId) await refreshRunDetail(step.runId);
        void loadWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.approval.title"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [loadWorkflows, online, refreshRunDetail, runActionBusy, workflowCalls],
  );

  const nodesById = useMemo(
    () => new Map((workflowDetail?.graph.nodes ?? []).map((node) => [node.id, node])),
    [workflowDetail],
  );
  const stepNodes = useMemo(
    () => (workflowDetail?.graph.nodes ?? []).filter((node) => isWorkflowStepKind(node.kind)),
    [workflowDetail],
  );

  const linksByRoutine = useMemo(() => {
    const map = new Map<string, RoutineFlowLink[]>();
    for (const link of canvas?.links ?? []) {
      const existing = map.get(link.routineId);
      if (existing) existing.push(link);
      else map.set(link.routineId, [link]);
    }
    return map;
  }, [canvas]);

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        <UsageSegments
          value={tab}
          onChange={setTab}
          options={[
            { value: "workflows", label: t("workflow.canvas.switcher.label") },
            {
              value: "routine-flows",
              label: `${t("mobile.server.drawer.routines")} · ${t("workflow.canvas.add.flow")}`,
            },
          ]}
        />

        {!online ? (
          <View
            className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
            style={{ borderCurve: "continuous" }}
          >
            <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
              {t("mobile.server.routines.offline")}
            </Typography.Paragraph>
          </View>
        ) : tab === "workflows" ? (
          !supportsWorkflows ? (
            <View
              className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
              style={{ borderCurve: "continuous" }}
            >
              <WorkflowIcon size={28} color={mutedColor} strokeWidth={1.6} />
              <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                {t("workflow.page.needsNewerApp")}
              </Typography.Paragraph>
            </View>
          ) : workflowsLoading && (workflows === null || workflows.length === 0) ? (
            <View className="items-center py-10">
              <ActivityIndicator />
            </View>
          ) : (
            <>
              {workflowsError ? (
                <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                    {workflowsError}
                  </Typography.Paragraph>
                  <Button size="sm" variant="secondary" onPress={() => void loadWorkflows()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </View>
              ) : null}

              {workflows && workflows.length === 0 && !workflowsError ? (
                <View
                  className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
                  style={{ borderCurve: "continuous" }}
                >
                  <WorkflowIcon size={28} color={mutedColor} strokeWidth={1.6} />
                  <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                    {t("workflow.picker.noMatches")}
                  </Typography.Paragraph>
                </View>
              ) : null}

              {workflows && workflows.length > 0 ? (
                <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
                  {workflows.map((summary, index) => {
                    const starting = startingWorkflowId === summary.id;
                    return (
                      <View key={summary.id}>
                        {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => openWorkflow(summary)}
                          className="flex-row items-center gap-3 px-4 py-3.5"
                          style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                        >
                          <View className="min-w-0 flex-1 gap-1">
                            <Typography.Paragraph weight="semibold" numberOfLines={1}>
                              {summary.title || t("workflow.canvas.untitled")}
                            </Typography.Paragraph>
                            <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                              {t("workflow.canvas.switcher.steps", { count: summary.steps })}
                              {summary.lastRun
                                ? ` · ${t(RUN_STATUS_LABEL[summary.lastRun.status])} · ${formatUpdatedAt(summary.lastRun.at, format)}`
                                : ""}
                            </Typography.Paragraph>
                          </View>
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={startingWorkflowId !== null}
                            onPress={() => void startWorkflowRun(summary)}
                          >
                            {starting ? (
                              <ActivityIndicator size="small" />
                            ) : (
                              <Play size={14} color={accentColor} strokeWidth={2} />
                            )}
                            <Button.Label>{t("workflow.trigger.runNow")}</Button.Label>
                          </Button>
                          <ChevronRight size={18} color={mutedColor} strokeWidth={1.6} />
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </>
          )
        ) : !supportsRoutineFlows ? (
          <View
            className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
            style={{ borderCurve: "continuous" }}
          >
            <GitBranch size={28} color={mutedColor} strokeWidth={1.6} />
            <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
              {t("mobile.agent.record.eventsUnsupported")}
            </Typography.Paragraph>
          </View>
        ) : pickerAgents.length === 0 ? (
          <View
            className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
            style={{ borderCurve: "continuous" }}
          >
            <GitBranch size={28} color={mutedColor} strokeWidth={1.6} />
            <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
              {t("workspace.spaces.noAgents")}
            </Typography.Paragraph>
          </View>
        ) : (
          <>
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
                        ? "flex-row items-center gap-2 rounded-full bg-accent/15 px-3 py-1.5"
                        : "flex-row items-center gap-2 rounded-full bg-grouped px-3 py-1.5"
                    }
                  >
                    <BloubAvatar
                      agentId={agent.id}
                      serverId={serverId}
                      hue={agent.avatarHue}
                      seed={agent.avatarSeed}
                      size={22}
                      animateIdle={false}
                    />
                    <Typography.Paragraph
                      weight={selected ? "semibold" : undefined}
                      className={selected ? "text-accent" : "text-foreground"}
                      style={typeScale.small}
                    >
                      {agent.name}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })}
            </ScrollView>

            {canvasLoading && !canvas ? (
              <View className="items-center py-10">
                <ActivityIndicator />
              </View>
            ) : canvasError ? (
              <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                  {canvasError}
                </Typography.Paragraph>
                <Button size="sm" variant="secondary" onPress={() => void loadCanvas(effectiveAgentId)}>
                  <Button.Label>{t("common.tryAgain")}</Button.Label>
                </Button>
              </View>
            ) : canvas && canvas.routines.length === 0 ? (
              <View
                className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8"
                style={{ borderCurve: "continuous" }}
              >
                <GitBranch size={28} color={mutedColor} strokeWidth={1.6} />
                <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                  {t("mobile.agent.info.noRoutines")}
                </Typography.Paragraph>
              </View>
            ) : (
              <View className="gap-3">
                {(canvas?.routines ?? []).map((entry) => (
                  <RoutineFlowCard
                    key={entry.routine.id}
                    entry={entry}
                    links={linksByRoutine.get(entry.routine.id) ?? []}
                    agentName={agentName}
                  />
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>

      {/* Workflow Runs & Read-Only Steps Modal */}
      <Modal
        visible={selectedWorkflow !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          setSelectedRun(null);
          setSelectedWorkflow(null);
        }}
      >
        <View className="flex-1 bg-background">
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <View className="min-w-0 flex-1 pr-3">
              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                {selectedRun
                  ? t("workflow.canvas.run.number", { number: selectedRun.run.number })
                  : selectedWorkflow?.title || t("workflow.canvas.untitled")}
              </Typography.Paragraph>
              {selectedRun ? (
                <Typography.Paragraph
                  className={statusToneClass(selectedRun.run.status)}
                  style={typeScale.caption}
                  weight="medium"
                >
                  {t(RUN_STATUS_LABEL[selectedRun.run.status])} · {formatUpdatedAt(selectedRun.run.startedAt, format)}
                </Typography.Paragraph>
              ) : null}
            </View>
            <View className="flex-row items-center gap-2">
              {selectedRun ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    void haptics.selection();
                    setSelectedRun(null);
                  }}
                >
                  <Button.Label>{t("common.back")}</Button.Label>
                </Button>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("common.close")}
                hitSlop={10}
                onPress={() => {
                  setSelectedRun(null);
                  setSelectedWorkflow(null);
                }}
              >
                <X size={22} color={mutedColor} />
              </Pressable>
            </View>
          </View>

          {selectedRun ? (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
            >
              {selectedRun.run.error ? (
                <View className="rounded-grouped bg-danger/10 px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                    {selectedRun.run.error}
                  </Typography.Paragraph>
                </View>
              ) : null}

              <View className="flex-row flex-wrap items-center gap-2">
                {selectedRun.run.status === "running" || selectedRun.run.status === "approval" ? (
                  <Button
                    size="sm"
                    variant="danger"
                    isDisabled={runActionBusy !== null}
                    onPress={() => void stopRun(selectedRun.run.id)}
                  >
                    <Square size={14} color="#ffffff" />
                    <Button.Label>{t("workflow.node.stop")}</Button.Label>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={runActionBusy !== null}
                  onPress={() => void refreshRunDetail(selectedRun.run.id)}
                >
                  <RotateCw size={14} color={mutedColor} />
                  <Button.Label>{t("common.retry")}</Button.Label>
                </Button>
              </View>

              <View className="gap-3">
                {selectedRun.steps.length === 0 ? (
                  <View className="rounded-grouped bg-grouped px-4 py-5" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                      {t("workflow.canvas.run.progress")}
                    </Typography.Paragraph>
                  </View>
                ) : (
                  selectedRun.steps.map((step) => {
                    const node = nodesById.get(step.nodeId);
                    const title = node ? t(NODE_KIND_LABEL[node.kind]) : t("workflow.canvas.step");
                    const question = stringField(node, "question");
                    const task = stringField(node, "task") ?? stringField(node, "rule") ?? stringField(node, "text");
                    const canStopStep = step.status === "running";
                    const canRetryStep = step.status === "failed" || step.status === "stopped";
                    const awaitingApproval = step.status === "approval";

                    return (
                      <View
                        key={step.id}
                        className="gap-2.5 rounded-grouped bg-grouped px-4 py-3.5"
                        style={{ borderCurve: "continuous" }}
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <View className="min-w-0 flex-1">
                            <Typography.Paragraph weight="semibold" numberOfLines={1}>
                              {title}
                              {step.agentId ? ` · ${agentName(step.agentId)}` : ""}
                            </Typography.Paragraph>
                            {step.startedAt ? (
                              <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                                {formatUpdatedAt(step.startedAt, format)}
                              </Typography.Paragraph>
                            ) : null}
                          </View>
                          <Typography.Paragraph
                            weight="semibold"
                            className={statusToneClass(step.status)}
                            style={typeScale.caption}
                          >
                            {t(STEP_STATUS_LABEL[step.status])}
                          </Typography.Paragraph>
                        </View>

                        {question ? (
                          <Typography.Paragraph style={typeScale.small}>{question}</Typography.Paragraph>
                        ) : task ? (
                          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                            {task}
                          </Typography.Paragraph>
                        ) : null}

                        {step.branch ? (
                          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                            {t("workflow.condition.taken")}:{" "}
                            {t(step.branch === "yes" ? "workflow.board.branch.yes" : "workflow.board.branch.no")}
                          </Typography.Paragraph>
                        ) : null}

                        {step.output ? (
                          <View className="rounded-xl bg-background/70 px-3 py-2">
                            <Typography.Paragraph style={typeScale.small} numberOfLines={12}>
                              {step.output}
                            </Typography.Paragraph>
                          </View>
                        ) : null}

                        {step.error ? (
                          <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                            {step.error}
                          </Typography.Paragraph>
                        ) : null}

                        {awaitingApproval ? (
                          <View className="flex-row items-center gap-2 pt-1">
                            <Button
                              size="sm"
                              variant="primary"
                              isDisabled={runActionBusy !== null}
                              onPress={() => void decideStep(step, true)}
                            >
                              <Check size={14} color="#ffffff" />
                              <Button.Label>{t("workflow.approval.approve")}</Button.Label>
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              isDisabled={runActionBusy !== null}
                              onPress={() => void decideStep(step, false)}
                            >
                              <X size={14} color="#ffffff" />
                              <Button.Label>{t("workflow.approval.reject")}</Button.Label>
                            </Button>
                          </View>
                        ) : null}

                        {canStopStep || canRetryStep ? (
                          <View className="flex-row items-center gap-2 pt-1">
                            {canStopStep ? (
                              <Button
                                size="sm"
                                variant="danger"
                                isDisabled={runActionBusy !== null}
                                onPress={() => void stopStep(step)}
                              >
                                <Button.Label>{t("workflow.node.stop")}</Button.Label>
                              </Button>
                            ) : null}
                            {canRetryStep ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                isDisabled={runActionBusy !== null}
                                onPress={() => void retryStep(step)}
                              >
                                <Button.Label>{t("workflow.node.retry")}</Button.Label>
                              </Button>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    );
                  })
                )}
              </View>
            </ScrollView>
          ) : (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
            >
              {selectedWorkflow ? (
                <View className="flex-row items-center gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    isDisabled={startingWorkflowId !== null}
                    onPress={() => void startWorkflowRun(selectedWorkflow)}
                  >
                    <Play size={14} color="#ffffff" />
                    <Button.Label>{t("workflow.trigger.runWorkflow")}</Button.Label>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={runsLoading}
                    onPress={() => void loadSelectedWorkflow(selectedWorkflow.id)}
                  >
                    <RotateCw size={14} color={mutedColor} />
                    <Button.Label>{t("common.retry")}</Button.Label>
                  </Button>
                </View>
              ) : null}

              {runsLoading && runs.length === 0 ? (
                <View className="items-center py-8">
                  <ActivityIndicator />
                </View>
              ) : null}

              {runsError ? (
                <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                  {runsError}
                </Typography.Paragraph>
              ) : null}

              {/* Read-only workflow steps summary */}
              {stepNodes.length > 0 ? (
                <View className="gap-2">
                  <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
                    {t("workflow.canvas.add.steps")}
                  </Typography.Paragraph>
                  <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
                    {stepNodes.map((node, index) => {
                      const detailText =
                        stringField(node, "task") ??
                        stringField(node, "question") ??
                        stringField(node, "rule") ??
                        stringField(node, "text") ??
                        (node.kind === "agent" ? agentName(stringField(node, "agentId")) : null);
                      return (
                        <View key={node.id}>
                          {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
                          <View className="gap-0.5 px-4 py-3">
                            <Typography.Paragraph weight="medium" style={typeScale.small}>
                              {t(NODE_KIND_LABEL[node.kind])}
                              {node.kind === "agent" && stringField(node, "agentId")
                                ? ` · ${agentName(stringField(node, "agentId"))}`
                                : ""}
                            </Typography.Paragraph>
                            {detailText ? (
                              <Typography.Paragraph
                                className="text-grouped-secondary"
                                style={typeScale.caption}
                                numberOfLines={2}
                              >
                                {detailText}
                              </Typography.Paragraph>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {/* Runs list */}
              <View className="gap-2">
                <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
                  {t("workflow.canvas.run.list")}
                </Typography.Paragraph>
                {runs.length === 0 && !runsLoading ? (
                  <View className="rounded-grouped bg-grouped px-4 py-5" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                      {t("workflow.picker.noMatches")}
                    </Typography.Paragraph>
                  </View>
                ) : (
                  <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
                    {runs.map((detail, index) => {
                      const waitingApprovals = detail.steps.filter((s) => s.status === "approval").length;
                      return (
                        <View key={detail.run.id}>
                          {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              void haptics.selection();
                              setSelectedRun(detail);
                            }}
                            className="flex-row items-center gap-3 px-4 py-3.5"
                            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                          >
                            <View className="min-w-0 flex-1 gap-0.5">
                              <Typography.Paragraph weight="semibold">
                                {t("workflow.canvas.run.number", { number: detail.run.number })}
                              </Typography.Paragraph>
                              <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                                {formatUpdatedAt(detail.run.startedAt, format)} ·{" "}
                                {t("workflow.canvas.switcher.steps", { count: detail.steps.length })}
                                {waitingApprovals > 0 ? ` · ${t("workflow.approval.title")}` : ""}
                              </Typography.Paragraph>
                            </View>
                            <Typography.Paragraph
                              weight="semibold"
                              className={statusToneClass(detail.run.status)}
                              style={typeScale.caption}
                            >
                              {t(RUN_STATUS_LABEL[detail.run.status])}
                            </Typography.Paragraph>
                            <ChevronRight size={18} color={mutedColor} strokeWidth={1.6} />
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                )}

                {nextBefore ? (
                  <Button size="sm" variant="secondary" isDisabled={loadingOlder} onPress={() => void loadOlderRuns()}>
                    <Button.Label>{t("workflow.canvas.run.older")}</Button.Label>
                  </Button>
                ) : null}
              </View>
            </ScrollView>
          )}
        </View>
      </Modal>
    </View>
  );
}

function RoutineFlowCard({
  entry,
  links,
  agentName,
}: {
  entry: RoutineFlowRoutine;
  links: readonly RoutineFlowLink[];
  agentName: (id: string | null) => string;
}) {
  const { t, format } = useText();
  const muted = useThemeColor("muted");
  const mutedColor = String(muted);
  const nextRun = entry.upcomingRuns[0] ?? null;
  const latestRun = entry.recentRuns[0] ?? null;

  return (
    <View className="gap-2.5 rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1">
          <Typography.Paragraph weight="semibold" numberOfLines={1}>
            {entry.routine.name}
          </Typography.Paragraph>
          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
            {agentName(entry.routine.agentId)}
            {nextRun ? ` · ${t("workflow.trigger.nextRun", { time: formatUpdatedAt(nextRun, format) })}` : ""}
          </Typography.Paragraph>
        </View>
        <Typography.Paragraph
          weight="semibold"
          className={entry.routine.active ? "text-success-text" : "text-muted"}
          style={typeScale.caption}
        >
          {t(entry.routine.active ? "mobile.server.routines.status.active" : "mobile.server.routines.status.paused")}
        </Typography.Paragraph>
      </View>

      {entry.routine.instruction ? (
        <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small} numberOfLines={3}>
          {entry.routine.instruction}
        </Typography.Paragraph>
      ) : null}

      {/* Handoff links (nodes/edges of this routine flow) */}
      {links.length > 0 ? (
        <View className="gap-1.5 rounded-xl bg-background/70 px-3 py-2.5">
          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption} weight="medium">
            {t("workflow.canvas.add.flow")}
          </Typography.Paragraph>
          {links.map((link) => (
            <View key={link.id} className="gap-0.5">
              <View className="flex-row items-center gap-1.5">
                <Typography.Paragraph weight="medium" style={typeScale.small}>
                  {agentName(link.fromAgentId)}
                </Typography.Paragraph>
                <ArrowRight size={14} color={mutedColor} />
                <Typography.Paragraph weight="medium" style={typeScale.small}>
                  {agentName(link.toAgentId)}
                </Typography.Paragraph>
              </View>
              {link.instruction ? (
                <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption} numberOfLines={2}>
                  {link.instruction}
                </Typography.Paragraph>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {/* Latest run steps */}
      {entry.steps.length > 0 ? (
        <View className="gap-1.5 pt-1">
          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption} weight="medium">
            {t("workflow.canvas.run.latest")}
            {latestRun ? ` · ${formatUpdatedAt(latestRun.createdAt, format)}` : ""}
          </Typography.Paragraph>
          {entry.steps.map((step: RoutineFlowStep) => (
            <View key={step.id} className="gap-0.5 rounded-xl bg-background/70 px-3 py-2">
              <View className="flex-row items-center justify-between gap-2">
                <Typography.Paragraph weight="medium" style={typeScale.small} numberOfLines={1}>
                  {agentName(step.agentId)}
                </Typography.Paragraph>
                <Typography.Paragraph
                  weight="semibold"
                  className={statusToneClass(step.status)}
                  style={typeScale.caption}
                >
                  {t(FLOW_STEP_STATUS_LABEL[step.status])}
                </Typography.Paragraph>
              </View>
              {step.output ? (
                <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption} numberOfLines={3}>
                  {step.output}
                </Typography.Paragraph>
              ) : null}
              {step.error ? (
                <Typography.Paragraph className="text-danger-text" style={typeScale.caption} numberOfLines={3}>
                  {step.error}
                </Typography.Paragraph>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
