import {
  isWorkflowStepKind,
  type RoutineFlowCanvas,
  type RoutineFlowLink,
  type RoutineFlowRoutine,
  type RoutineFlowStep,
  type RoutineFlowStepStatus,
  type WorkflowDetail,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
  type WorkflowRunDetail,
  type WorkflowRunPage,
  type WorkflowRunStatus,
  type WorkflowStep,
  type WorkflowStepStatus,
  type WorkflowSummary,
  type WorkflowVersion,
  type WorkflowVersionKind,
} from "@openbot/contracts/ipc";
import { ROUTINE_FLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/routine-flows-v1";
import { WORKFLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/workflows-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { teamRoutineFlowsApi } from "@openbot/team-client/team-api-requests";
import { hostWorkflowsCalls } from "@openbot/team-client/workflow-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import Clock from "lucide-react-native/icons/clock";
import GitBranch from "lucide-react-native/icons/git-branch";
import MessageSquare from "lucide-react-native/icons/message-square";
import Pencil from "lucide-react-native/icons/pencil";
import Play from "lucide-react-native/icons/play";
import Plus from "lucide-react-native/icons/plus";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import Square from "lucide-react-native/icons/square";
import Trash2 from "lucide-react-native/icons/trash";
import WorkflowIcon from "lucide-react-native/icons/workflow";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import {
  AgentPickerListContent,
  AgentPickerModal,
  AgentPickerTrigger,
} from "@/features/business/components/agent-picker-modal";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { openAgentChat, pushGuarded } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { useForegroundPoll } from "@/shared/lib/use-foreground-poll";

type AutomationTab = "workflows" | "routine-flows";
type WorkflowModalView = "overview" | "run" | "versions" | "rename" | "edit-step";

interface WorkflowDetailBundle {
  detail: WorkflowDetail;
  page: WorkflowRunPage;
}

interface OlderRunsState {
  workflowId: string;
  runs: WorkflowRunDetail[];
  nextBefore: string | null;
}

interface LinkEditorState {
  mode: "create" | "edit";
  routineId: string;
  routineName: string;
  linkId: string | null;
  fromAgentId: string;
  toAgentId: string;
  instruction: string;
}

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

const VERSION_KIND_LABEL = {
  auto: "workflow.canvas.version.auto",
  restore: "workflow.canvas.version.restore",
  run: "workflow.canvas.version.run",
} as const satisfies Record<WorkflowVersionKind, MobileTextKey>;

function statusToneClass(status: WorkflowRunStatus | WorkflowStepStatus | RoutineFlowStepStatus) {
  if (status === "done" || status === "succeeded") return "text-success-text";
  if (status === "failed") return "text-danger-text";
  if (status === "approval") return "text-warning-text";
  if (status === "running" || status === "stopping") return "text-accent";
  return "text-muted";
}

function isActiveRunStatus(status: WorkflowRunStatus): boolean {
  return status === "running" || status === "approval" || status === "stopping";
}

function isActiveStepStatus(status: WorkflowStepStatus): boolean {
  return status === "running" || status === "approval";
}

function stringField(node: WorkflowNode | undefined, key: string): string | null {
  const value = node?.fields[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function isRunnableNode(node: WorkflowNode): boolean {
  if (!isWorkflowStepKind(node.kind)) return false;
  if (node.kind === "image" || node.kind === "asset") return false;
  if (node.kind === "trigger") return node.fields.trigger !== "message";
  if (node.kind === "output") return node.fields.target !== "file";
  return true;
}

function editableNodeField(node: WorkflowNode): { key: string; label: MobileTextKey } | null {
  if (node.locked) return null;
  if (node.kind === "agent") return { key: "task", label: "workflow.agent.task" };
  if (node.kind === "llm") return { key: "prompt", label: "workflow.prompt.title" };
  if (node.kind === "prompt") return { key: "text", label: "workflow.prompt.title" };
  if (node.kind === "condition") return { key: "rule", label: "workflow.condition.rule" };
  if (node.kind === "approval") return { key: "question", label: "workflow.approval.question" };
  return null;
}

function ExpandableOutput({
  output,
  collapsedLines = 12,
  caption = false,
}: {
  output: string;
  collapsedLines?: number;
  caption?: boolean;
}) {
  const { t } = useText();
  const [expanded, setExpanded] = useState(false);
  const canExpand = useMemo(() => {
    const lineCount = output.split("\n").length;
    return lineCount > collapsedLines || output.length > collapsedLines * 42;
  }, [collapsedLines, output]);

  return (
    <View className="gap-1.5 rounded-xl bg-background/70 px-3 py-2">
      <Typography.Paragraph
        className={caption ? "text-grouped-secondary" : "text-foreground"}
        style={caption ? typeScale.caption : typeScale.small}
        numberOfLines={expanded ? undefined : collapsedLines}
        selectable={expanded}
      >
        {output}
      </Typography.Paragraph>
      {canExpand ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void haptics.selection();
            setExpanded((current) => !current);
          }}
          className="self-start py-0.5"
        >
          <Typography.Paragraph weight="medium" className="text-accent" style={typeScale.caption}>
            {t(expanded ? "workspace.message.showLess" : "workspace.message.showMore")}
          </Typography.Paragraph>
        </Pressable>
      ) : null}
    </View>
  );
}

function TechnicalErrorBanner({
  rawError,
  fallback,
  compact = false,
}: {
  rawError: string;
  fallback: string;
  compact?: boolean;
}) {
  const { t, errorMessage } = useText();
  const muted = useThemeColor("muted");
  const mutedColor = String(muted);
  const [showDetails, setShowDetails] = useState(false);

  const trimmed = rawError.trim();
  const plain = errorMessage(trimmed, fallback);
  const hasTechnicalDetail = trimmed.length > 0 && trimmed !== plain.trim();

  return (
    <View
      accessibilityRole="alert"
      className={compact ? "gap-1" : "gap-1.5 rounded-grouped bg-danger/10 px-4 py-3"}
      style={compact ? undefined : { borderCurve: "continuous" }}
    >
      <Typography.Paragraph className="text-danger-text" style={compact ? typeScale.caption : typeScale.small}>
        {plain}
      </Typography.Paragraph>
      {hasTechnicalDetail ? (
        <View className="gap-1">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showDetails }}
            onPress={() => {
              void haptics.selection();
              setShowDetails((current) => !current);
            }}
            className="flex-row items-center gap-1 self-start py-0.5"
          >
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("mobile.chat.error.technicalDetails")}
            </Typography.Paragraph>
            {showDetails ? (
              <ChevronUp size={13} color={mutedColor} strokeWidth={2} />
            ) : (
              <ChevronDown size={13} color={mutedColor} strokeWidth={2} />
            )}
          </Pressable>
          {showDetails ? (
            <Typography.Paragraph selectable className="text-muted" style={typeScale.caption}>
              {trimmed}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Workflows & routine flows screen (`/business/workflows`):
 * - Workflows tab: create, rename, delete workflows; inspect & edit steps; run whole workflow,
 *   from a step/trigger, or a single step; view version history & restore; manage active runs,
 *   retry/stop steps, and decide inline waiting approvals.
 * - Routine flows tab: view & run an agent's routines, create/edit/remove handoff links between
 *   agents, jump to agent chat or routine editor, and inspect latest run steps.
 */
export function WorkflowsScreen() {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const queryClient = useQueryClient();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);
  const supportsWorkflows = useMobileWorkspaceSelector(
    (state) =>
      Boolean(state.capabilitiesByServer.get(serverId)?.includes(WORKFLOWS_CAPABILITY)) ||
      state.hasServerCapability(serverId, WORKFLOWS_CAPABILITY),
  );
  const supportsRoutineFlows = useMobileWorkspaceSelector(
    (state) =>
      Boolean(state.capabilitiesByServer.get(serverId)?.includes(ROUTINE_FLOWS_CAPABILITY)) ||
      state.hasServerCapability(serverId, ROUTINE_FLOWS_CAPABILITY),
  );

  const spaces = useServerSpaces(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const [tab, setTab] = useState<AutomationTab>("workflows");
  const [refreshing, setRefreshing] = useState(false);

  const [muted, accent, foreground, accentForeground, dangerForeground] = useThemeColor([
    "muted",
    "accent",
    "foreground",
    "accent-foreground",
    "danger-foreground",
  ]);
  const mutedColor = String(muted);
  const accentColor = String(accent);
  const fgColor = String(foreground);
  const accentFgColor = String(accentForeground);
  const dangerFgColor = String(dangerForeground);

  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const pickerAgents = useMemo(() => {
    if (!forkHost) return serverAgents;
    const inSpace = serverAgents.filter((agent) => membership.agentInCurrent(agent.id));
    return inSpace.length > 0 ? inSpace : serverAgents;
  }, [forkHost, membership, serverAgents]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const agentName = useCallback(
    (id: string | null) => (id ? (agentsById.get(id)?.name ?? t("workflow.agent.removed")) : t("workflow.agent.title")),
    [agentsById, t],
  );

  const workflowCalls = useMemo(() => hostWorkflowsCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const routineFlowsApi = useMemo(() => teamRoutineFlowsApi(actions.teamApi(serverId)), [actions, serverId]);

  // --- Workflow selection & modal navigation state ---
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [selectedWorkflowFallback, setSelectedWorkflowFallback] = useState<WorkflowSummary | null>(null);
  const [workflowModalView, setWorkflowModalView] = useState<WorkflowModalView>("overview");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [startingWorkflowId, setStartingWorkflowId] = useState<string | null>(null);
  const [runActionBusy, setRunActionBusy] = useState<string | null>(null);
  const [olderRunsState, setOlderRunsState] = useState<OlderRunsState | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderRunsError, setOlderRunsError] = useState<string | null>(null);

  // Create workflow modal (standalone; never stacked over workflow detail modal)
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Rename & Edit-step state (rendered inside Workflow Detail modal to avoid stacked iOS modals)
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingFieldKey, setEditingFieldKey] = useState<string>("");
  const [editingFieldLabel, setEditingFieldLabel] = useState<MobileTextKey>("workflow.agent.task");
  const [editingFieldValue, setEditingFieldValue] = useState("");
  const [editStepBusy, setEditStepBusy] = useState(false);
  const [editStepError, setEditStepError] = useState<string | null>(null);

  // Version history preview & restore state
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null);
  const [previewGraph, setPreviewGraph] = useState<WorkflowGraph | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null);

  // Routine flows state
  const [selectedAgentId, setSelectedAgentId] = useState<string>(pickerAgents[0]?.id ?? "");
  const effectiveAgentId =
    selectedAgentId && pickerAgents.some((agent) => agent.id === selectedAgentId)
      ? selectedAgentId
      : (pickerAgents[0]?.id ?? "");
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);
  const [linkBusyId, setLinkBusyId] = useState<string | null>(null);
  const [linkEditor, setLinkEditor] = useState<LinkEditorState | null>(null);
  const [pickingField, setPickingField] = useState<"from" | "to" | null>(null);
  const [linkSaveBusy, setLinkSaveBusy] = useState(false);
  const [linkSaveError, setLinkSaveError] = useState<string | null>(null);

  const selectedWorkflowIdRef = useRef<string | null>(selectedWorkflowId);
  selectedWorkflowIdRef.current = selectedWorkflowId;
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  const olderRequestRef = useRef(0);
  const versionPreviewRequestRef = useRef(0);

  // Reset modal & pagination state cleanly when switching servers.
  useEffect(() => {
    void serverId;
    olderRequestRef.current += 1;
    versionPreviewRequestRef.current += 1;
    setSelectedWorkflowId(null);
    setSelectedWorkflowFallback(null);
    setSelectedRunId(null);
    setWorkflowModalView("overview");
    setOlderRunsState(null);
    setOlderRunsError(null);
    setPreviewVersionId(null);
    setPreviewGraph(null);
    setPreviewError(null);
    setCreateModalOpen(false);
    setPickingField(null);
    setLinkEditor(null);
  }, [serverId]);

  // --- Queries aligned with `team-events.ts` invalidation keys ---
  const workflowsQuery = useQuery<WorkflowSummary[]>({
    queryKey: ["workflows", serverId],
    queryFn: () => workflowCalls.list(),
    enabled: online && supportsWorkflows,
  });

  const detailQuery = useQuery<WorkflowDetailBundle>({
    queryKey: ["workflows", serverId, "detail", selectedWorkflowId],
    queryFn: async () => {
      if (!selectedWorkflowId) throw new Error("Missing workflow id.");
      const [detail, page] = await Promise.all([
        workflowCalls.get(selectedWorkflowId),
        workflowCalls.runs({ workflowId: selectedWorkflowId, limit: RUNS_PAGE_SIZE }),
      ]);
      return { detail, page };
    },
    enabled: online && supportsWorkflows && selectedWorkflowId !== null,
  });

  const selectedRunQuery = useQuery<WorkflowRunDetail>({
    queryKey: ["workflows", serverId, "run", selectedWorkflowId, selectedRunId],
    queryFn: () => {
      if (!selectedRunId) throw new Error("Missing run id.");
      return workflowCalls.run(selectedRunId);
    },
    enabled: online && supportsWorkflows && selectedWorkflowId !== null && selectedRunId !== null,
  });

  const versionsQuery = useQuery<WorkflowVersion[]>({
    queryKey: ["workflows", serverId, "versions", selectedWorkflowId],
    queryFn: () => {
      if (!selectedWorkflowId) throw new Error("Missing workflow id.");
      return workflowCalls.versions(selectedWorkflowId);
    },
    enabled: online && supportsWorkflows && selectedWorkflowId !== null && workflowModalView === "versions",
  });

  const canvasQuery = useQuery<RoutineFlowCanvas>({
    queryKey: ["routine-flows", serverId, effectiveAgentId],
    queryFn: () => routineFlowsApi.canvas(effectiveAgentId),
    enabled: online && supportsRoutineFlows && tab === "routine-flows" && effectiveAgentId.length > 0,
  });

  const workflows = workflowsQuery.data ?? null;
  const workflowDetail = detailQuery.data?.detail ?? null;
  const selectedWorkflow = useMemo(() => {
    if (!selectedWorkflowId) return null;
    return (
      workflowDetail?.summary ??
      workflows?.find((entry) => entry.id === selectedWorkflowId) ??
      (selectedWorkflowFallback?.id === selectedWorkflowId ? selectedWorkflowFallback : null)
    );
  }, [selectedWorkflowFallback, selectedWorkflowId, workflowDetail, workflows]);

  const runs = useMemo(() => {
    const firstPage = detailQuery.data?.page.runs ?? [];
    if (!olderRunsState || olderRunsState.workflowId !== selectedWorkflowId) return firstPage;
    const seen = new Set(firstPage.map((entry) => entry.run.id));
    const extras = olderRunsState.runs.filter((entry) => !seen.has(entry.run.id));
    return [...firstPage, ...extras];
  }, [detailQuery.data?.page.runs, olderRunsState, selectedWorkflowId]);

  const nextBefore =
    olderRunsState && olderRunsState.workflowId === selectedWorkflowId
      ? olderRunsState.nextBefore
      : (detailQuery.data?.page.nextBefore ?? null);

  const soloSteps = detailQuery.data?.page.soloSteps ?? [];
  const latestSoloStepByNode = useMemo(() => {
    const map = new Map<string, WorkflowStep>();
    for (const step of soloSteps) {
      if (!map.has(step.nodeId)) map.set(step.nodeId, step);
    }
    return map;
  }, [soloSteps]);

  const selectedRun = useMemo(() => {
    if (!selectedRunId) return null;
    if (selectedRunQuery.data && selectedRunQuery.data.run.id === selectedRunId) return selectedRunQuery.data;
    return runs.find((entry) => entry.run.id === selectedRunId) ?? null;
  }, [runs, selectedRunId, selectedRunQuery.data]);

  const canvas = canvasQuery.data ?? null;

  const hasActiveSelectedRun = selectedRun !== null && isActiveRunStatus(selectedRun.run.status);
  const hasActiveWorkflowRuns =
    selectedWorkflowId !== null &&
    (runs.some((entry) => isActiveRunStatus(entry.run.status)) ||
      soloSteps.some((step) => isActiveStepStatus(step.status)));
  const hasActiveRoutineFlow =
    tab === "routine-flows" &&
    Boolean(canvas?.routines.some((entry) => entry.steps.some((step) => step.status === "running")));

  useForegroundPoll({
    enabled:
      live &&
      ((supportsWorkflows && (hasActiveSelectedRun || hasActiveWorkflowRuns)) ||
        (supportsRoutineFlows && hasActiveRoutineFlow)),
    intervalMs: ACTIVE_RUN_POLL_MS,
    tag: "workflows",
    requireFocus: true,
    run: async () => {
      if (supportsWorkflows && (hasActiveSelectedRun || hasActiveWorkflowRuns)) {
        if (selectedRunId) {
          await selectedRunQuery.refetch();
        } else if (selectedWorkflowId) {
          await detailQuery.refetch();
        }
      }
      if (supportsRoutineFlows && hasActiveRoutineFlow) {
        await canvasQuery.refetch();
      }
    },
  });

  const invalidateWorkflows = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["workflows", serverId] });
  }, [queryClient, serverId]);

  const invalidateRoutineFlows = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["routine-flows", serverId] });
  }, [queryClient, serverId]);

  const onRefresh = useCallback(async () => {
    if (!online) return;
    setRefreshing(true);
    try {
      if (tab === "workflows") {
        await workflowsQuery.refetch();
      } else if (effectiveAgentId) {
        await canvasQuery.refetch();
      }
    } finally {
      setRefreshing(false);
    }
  }, [canvasQuery, effectiveAgentId, online, tab, workflowsQuery]);

  const modalSaving = renameBusy || editStepBusy;

  const goBackInWorkflowModal = useCallback(() => {
    if (renameBusy || editStepBusy) return;
    void haptics.selection();
    setSelectedRunId(null);
    setPreviewVersionId(null);
    setPreviewGraph(null);
    setPreviewError(null);
    setEditingNodeId(null);
    setEditStepError(null);
    setRenameError(null);
    setWorkflowModalView("overview");
  }, [editStepBusy, renameBusy]);

  const closeWorkflowModal = useCallback(() => {
    if (renameBusy || editStepBusy) return;
    olderRequestRef.current += 1;
    versionPreviewRequestRef.current += 1;
    setSelectedWorkflowId(null);
    setSelectedWorkflowFallback(null);
    setSelectedRunId(null);
    setWorkflowModalView("overview");
    setOlderRunsState(null);
    setOlderRunsError(null);
    setPreviewVersionId(null);
    setPreviewGraph(null);
    setPreviewError(null);
    setEditingNodeId(null);
    setEditStepError(null);
    setRenameError(null);
  }, [editStepBusy, renameBusy]);

  const openWorkflow = useCallback((summary: WorkflowSummary) => {
    void haptics.selection();
    olderRequestRef.current += 1;
    versionPreviewRequestRef.current += 1;
    setSelectedWorkflowId(summary.id);
    setSelectedWorkflowFallback(summary);
    setSelectedRunId(null);
    setWorkflowModalView("overview");
    setOlderRunsState(null);
    setOlderRunsError(null);
    setPreviewVersionId(null);
    setPreviewGraph(null);
    setPreviewError(null);
    setEditingNodeId(null);
    setEditStepError(null);
    setRenameError(null);
  }, []);

  const loadOlderRuns = useCallback(async () => {
    if (!selectedWorkflowId || !nextBefore || loadingOlder || !online) return;
    const workflowId = selectedWorkflowId;
    const activeServerId = serverId;
    const ticket = ++olderRequestRef.current;
    setLoadingOlder(true);
    setOlderRunsError(null);
    try {
      const page = await workflowCalls.runs({
        workflowId,
        before: nextBefore,
        limit: RUNS_PAGE_SIZE,
      });
      if (
        ticket !== olderRequestRef.current ||
        selectedWorkflowIdRef.current !== workflowId ||
        serverIdRef.current !== activeServerId
      ) {
        return;
      }
      setOlderRunsState((current) => {
        const previousRuns = current && current.workflowId === workflowId ? current.runs : [];
        const seen = new Set(previousRuns.map((item) => item.run.id));
        const extra = page.runs.filter((item) => !seen.has(item.run.id));
        return {
          workflowId,
          runs: [...previousRuns, ...extra],
          nextBefore: page.nextBefore,
        };
      });
    } catch (caught: unknown) {
      if (ticket === olderRequestRef.current && selectedWorkflowIdRef.current === workflowId) {
        setOlderRunsError(errorMessage(caught, t("workflow.page.failed")));
      }
    } finally {
      if (ticket === olderRequestRef.current) setLoadingOlder(false);
    }
  }, [errorMessage, loadingOlder, nextBefore, online, selectedWorkflowId, serverId, t, workflowCalls]);

  const startWorkflowRun = useCallback(
    async (summary: WorkflowSummary, fromNodeId?: string) => {
      if (!online || startingWorkflowId) return;
      void haptics.impact("medium");
      const activeServerId = serverId;
      const busyKey = fromNodeId ? `${summary.id}:${fromNodeId}` : summary.id;
      setStartingWorkflowId(busyKey);
      try {
        const started = await workflowCalls.startRun({
          workflowId: summary.id,
          requestId: Crypto.randomUUID(),
          ...(fromNodeId === undefined ? {} : { fromNodeId }),
        });
        if (serverIdRef.current !== activeServerId) return;
        void haptics.notification("success");
        // Reset pagination & preview cleanly if switching from another workflow.
        if (selectedWorkflowIdRef.current !== summary.id) {
          olderRequestRef.current += 1;
          versionPreviewRequestRef.current += 1;
          setOlderRunsState(null);
          setOlderRunsError(null);
          setPreviewVersionId(null);
          setPreviewGraph(null);
          setPreviewError(null);
        }
        setSelectedWorkflowId(summary.id);
        setSelectedWorkflowFallback(summary);
        setSelectedRunId(started.run.id);
        setWorkflowModalView("run");
        queryClient.setQueryData<WorkflowRunDetail>(
          ["workflows", activeServerId, "run", summary.id, started.run.id],
          started,
        );
        queryClient.setQueryData<WorkflowDetailBundle>(
          ["workflows", activeServerId, "detail", summary.id],
          (current) =>
            current
              ? {
                  ...current,
                  page: {
                    ...current.page,
                    runs: [started, ...current.page.runs.filter((entry) => entry.run.id !== started.run.id)],
                  },
                }
              : current,
        );
        void invalidateWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.trigger.runWorkflow"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setStartingWorkflowId(null);
      }
    },
    [invalidateWorkflows, online, queryClient, serverId, startingWorkflowId, workflowCalls],
  );

  const runSingleStep = useCallback(
    async (workflowId: string, nodeId: string) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      const activeServerId = serverId;
      setRunActionBusy(`run-step:${nodeId}`);
      try {
        const step = await workflowCalls.runStep({
          workflowId,
          nodeId,
          requestId: Crypto.randomUUID(),
        });
        if (serverIdRef.current !== activeServerId) return;
        void haptics.notification("success");
        queryClient.setQueryData<WorkflowDetailBundle>(
          ["workflows", activeServerId, "detail", workflowId],
          (current) =>
            current
              ? {
                  ...current,
                  page: {
                    ...current.page,
                    soloSteps: [step, ...current.page.soloSteps.filter((entry) => entry.id !== step.id)],
                  },
                }
              : current,
        );
        void invalidateWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(
          text.t("workflow.canvas.action.runStep"),
          text.errorMessage(caught, text.t("workflow.page.failed")),
        );
      } finally {
        setRunActionBusy(null);
      }
    },
    [invalidateWorkflows, online, queryClient, runActionBusy, serverId, workflowCalls],
  );

  const stopRun = useCallback(
    async (runId: string) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`stop-run:${runId}`);
      try {
        await workflowCalls.stopRun(runId);
        void haptics.notification("success");
        await invalidateWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.node.stop"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [invalidateWorkflows, online, runActionBusy, workflowCalls],
  );

  const stopStep = useCallback(
    async (step: WorkflowStep) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`stop-step:${step.id}`);
      try {
        await workflowCalls.stopStep(step.id);
        void haptics.notification("success");
        await invalidateWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.node.stop"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [invalidateWorkflows, online, runActionBusy, workflowCalls],
  );

  const retryStep = useCallback(
    async (step: WorkflowStep) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`retry-step:${step.id}`);
      try {
        await workflowCalls.retryStep({ stepId: step.id, requestId: Crypto.randomUUID() });
        void haptics.notification("success");
        await invalidateWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.node.retry"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [invalidateWorkflows, online, runActionBusy, workflowCalls],
  );

  const decideStep = useCallback(
    async (step: WorkflowStep, approved: boolean) => {
      if (!online || runActionBusy) return;
      void haptics.impact("medium");
      setRunActionBusy(`decide:${step.id}:${approved ? "yes" : "no"}`);
      try {
        await workflowCalls.decide({ stepId: step.id, approved });
        void haptics.notification("success");
        await invalidateWorkflows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workflow.approval.title"), text.errorMessage(caught, text.t("workflow.page.failed")));
      } finally {
        setRunActionBusy(null);
      }
    },
    [invalidateWorkflows, online, runActionBusy, workflowCalls],
  );

  // --- Workflow CRUD handlers ---
  const submitCreateWorkflow = useCallback(async () => {
    const trimmed = createTitle.trim();
    if (!online || createBusy || !trimmed) return;
    void haptics.impact("soft");
    setCreateBusy(true);
    setCreateError(null);
    try {
      const created = await workflowCalls.create({ title: trimmed });
      void haptics.notification("success");
      setCreateModalOpen(false);
      setCreateTitle("");
      await invalidateWorkflows();
      openWorkflow(created.summary);
    } catch (caught: unknown) {
      void haptics.notification("error");
      setCreateError(errorMessage(caught, t("workflow.page.failed")));
    } finally {
      setCreateBusy(false);
    }
  }, [createBusy, createTitle, errorMessage, invalidateWorkflows, online, openWorkflow, t, workflowCalls]);

  const openRenameView = useCallback(() => {
    if (!selectedWorkflow) return;
    void haptics.selection();
    setRenameDraft(selectedWorkflow.title);
    setRenameError(null);
    setWorkflowModalView("rename");
  }, [selectedWorkflow]);

  const submitRenameWorkflow = useCallback(async () => {
    const trimmed = renameDraft.trim();
    if (!online || !selectedWorkflowId || renameBusy || !trimmed) return;
    void haptics.impact("soft");
    setRenameBusy(true);
    setRenameError(null);
    try {
      const updated = await workflowCalls.rename({ workflowId: selectedWorkflowId, title: trimmed });
      void haptics.notification("success");
      setSelectedWorkflowFallback(updated);
      setWorkflowModalView("overview");
      await invalidateWorkflows();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setRenameError(errorMessage(caught, t("workflow.page.failed")));
    } finally {
      setRenameBusy(false);
    }
  }, [errorMessage, invalidateWorkflows, online, renameBusy, renameDraft, selectedWorkflowId, t, workflowCalls]);

  const openEditStepView = useCallback((node: WorkflowNode) => {
    const editable = editableNodeField(node);
    if (!editable) return;
    void haptics.selection();
    setEditingNodeId(node.id);
    setEditingFieldKey(editable.key);
    setEditingFieldLabel(editable.label);
    const currentVal = node.fields[editable.key];
    setEditingFieldValue(typeof currentVal === "string" ? currentVal : "");
    setEditStepError(null);
    setWorkflowModalView("edit-step");
  }, []);

  const submitEditStep = useCallback(async () => {
    if (!online || !selectedWorkflowId || !workflowDetail || !editingNodeId || !editingFieldKey || editStepBusy) return;
    void haptics.impact("soft");
    setEditStepBusy(true);
    setEditStepError(null);
    try {
      const nextGraph: WorkflowGraph = {
        ...workflowDetail.graph,
        nodes: workflowDetail.graph.nodes.map((node) =>
          node.id === editingNodeId
            ? {
                ...node,
                fields: {
                  ...node.fields,
                  [editingFieldKey]: editingFieldValue,
                },
              }
            : node,
        ),
      };
      const saved = await workflowCalls.saveGraph({
        workflowId: selectedWorkflowId,
        baseRevision: workflowDetail.revision,
        graph: nextGraph,
      });
      if (!saved.ok) {
        queryClient.setQueryData<WorkflowDetailBundle>(
          ["workflows", serverId, "detail", selectedWorkflowId],
          (current) => (current ? { ...current, detail: saved.conflict } : current),
        );
        setEditStepError(t("workflow.page.conflict"));
        return;
      }
      void haptics.notification("success");
      queryClient.setQueryData<WorkflowDetailBundle>(
        ["workflows", serverId, "detail", selectedWorkflowId],
        (current) =>
          current
            ? {
                ...current,
                detail: {
                  ...current.detail,
                  graph: nextGraph,
                  revision: saved.revision,
                },
              }
            : current,
      );
      setWorkflowModalView("overview");
      setEditingNodeId(null);
      void invalidateWorkflows();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setEditStepError(errorMessage(caught, t("workflow.page.failed")));
    } finally {
      setEditStepBusy(false);
    }
  }, [
    editStepBusy,
    editingFieldKey,
    editingFieldValue,
    editingNodeId,
    errorMessage,
    invalidateWorkflows,
    online,
    queryClient,
    selectedWorkflowId,
    serverId,
    t,
    workflowCalls,
    workflowDetail,
  ]);

  const confirmDeleteWorkflow = useCallback(
    (summary: WorkflowSummary) => {
      if (!online || runActionBusy) return;
      const text = currentText();
      Alert.alert(text.t("workflow.canvas.switcher.delete"), summary.title || text.t("workflow.canvas.untitled"), [
        { text: text.t("common.cancel"), style: "cancel" },
        {
          text: text.t("common.delete"),
          style: "destructive",
          onPress: () => {
            void (async () => {
              setRunActionBusy(`delete-workflow:${summary.id}`);
              try {
                await workflowCalls.delete(summary.id);
                void haptics.notification("success");
                if (selectedWorkflowIdRef.current === summary.id) closeWorkflowModal();
                await invalidateWorkflows();
              } catch (caught: unknown) {
                void haptics.notification("error");
                const errText = currentText();
                Alert.alert(
                  errText.t("workflow.canvas.switcher.delete"),
                  errText.errorMessage(caught, errText.t("workflow.page.failed")),
                );
              } finally {
                setRunActionBusy(null);
              }
            })();
          },
        },
      ]);
    },
    [closeWorkflowModal, invalidateWorkflows, online, runActionBusy, workflowCalls],
  );

  const toggleVersionPreview = useCallback(
    async (version: WorkflowVersion) => {
      if (!selectedWorkflowId) return;
      void haptics.selection();
      if (previewVersionId === version.id) {
        versionPreviewRequestRef.current += 1;
        setPreviewVersionId(null);
        setPreviewGraph(null);
        setPreviewError(null);
        setPreviewLoading(false);
        return;
      }
      if (!online) return;
      const workflowId = selectedWorkflowId;
      const ticket = ++versionPreviewRequestRef.current;
      setPreviewVersionId(version.id);
      setPreviewGraph(null);
      setPreviewError(null);
      setPreviewLoading(true);
      try {
        const graph = await workflowCalls.versionGraph({ workflowId, versionId: version.id });
        if (ticket !== versionPreviewRequestRef.current || selectedWorkflowIdRef.current !== workflowId) return;
        setPreviewGraph(graph);
      } catch (caught: unknown) {
        if (ticket === versionPreviewRequestRef.current) {
          setPreviewError(errorMessage(caught, t("workflow.page.failed")));
        }
      } finally {
        if (ticket === versionPreviewRequestRef.current) setPreviewLoading(false);
      }
    },
    [errorMessage, online, previewVersionId, selectedWorkflowId, t, workflowCalls],
  );

  const confirmRestoreVersion = useCallback(
    (version: WorkflowVersion) => {
      if (!online || !selectedWorkflowId || restoringVersionId) return;
      const workflowId = selectedWorkflowId;
      const text = currentText();
      Alert.alert(
        text.t("workflow.canvas.version.makeCurrent"),
        `${text.t(VERSION_KIND_LABEL[version.kind])} · ${formatUpdatedAt(version.at, text.format)}`,
        [
          { text: text.t("common.cancel"), style: "cancel" },
          {
            text: text.t("workflow.canvas.version.makeCurrent"),
            onPress: () => {
              void (async () => {
                setRestoringVersionId(version.id);
                try {
                  const restored = await workflowCalls.restoreVersion({ workflowId, versionId: version.id });
                  void haptics.notification("success");
                  queryClient.setQueryData<WorkflowDetailBundle>(
                    ["workflows", serverId, "detail", workflowId],
                    (current) => (current ? { ...current, detail: restored } : current),
                  );
                  setSelectedWorkflowFallback(restored.summary);
                  setPreviewVersionId(null);
                  setPreviewGraph(null);
                  setWorkflowModalView("overview");
                  await invalidateWorkflows();
                } catch (caught: unknown) {
                  void haptics.notification("error");
                  const errText = currentText();
                  Alert.alert(
                    errText.t("workflow.canvas.version.makeCurrent"),
                    errText.errorMessage(caught, errText.t("workflow.page.failed")),
                  );
                } finally {
                  setRestoringVersionId(null);
                }
              })();
            },
          },
        ],
      );
    },
    [invalidateWorkflows, online, queryClient, restoringVersionId, selectedWorkflowId, serverId, workflowCalls],
  );

  // --- Routine flow actions (run, jump to chat/routine editor, handoff link CRUD) ---
  const [routineAgentPickerOpen, setRoutineAgentPickerOpen] = useState(false);

  const handleOpenAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      openAgentChat(agentId);
    },
    [actions.spacesStore, serverId],
  );

  const openRoutineEditor = useCallback(
    (agentId: string, routineId: string) => {
      void haptics.selection();
      pushGuarded({
        pathname: "/agent-info/[agentId]/routine",
        params: { agentId, serverId, recordId: routineId },
      });
    },
    [serverId],
  );

  const runRoutineNow = useCallback(
    async (entry: RoutineFlowRoutine) => {
      if (!online || runningRoutineId) return;
      void haptics.impact("medium");
      setRunningRoutineId(entry.routine.id);
      try {
        if (entry.routine.trigger.kind === "webhook") {
          await actions.testEventRoutine(
            { id: entry.routine.id, owner: { kind: "agent", id: entry.routine.agentId } },
            serverId,
          );
        } else {
          await actions.testAgentRoutine(entry.routine.agentId, entry.routine.id, serverId);
        }
        void haptics.notification("success");
        await invalidateRoutineFlows();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(
          text.t("mobile.agent.record.testRun"),
          text.errorMessage(caught, text.t("mobile.agent.record.testFailed")),
        );
      } finally {
        setRunningRoutineId(null);
      }
    },
    [actions, invalidateRoutineFlows, online, runningRoutineId, serverId],
  );

  const openCreateLinkModal = useCallback(
    (entry: RoutineFlowRoutine) => {
      void haptics.selection();
      const defaultFrom = entry.routine.agentId;
      const defaultTo = serverAgents.find((agent) => agent.id !== defaultFrom)?.id ?? "";
      setLinkSaveError(null);
      setPickingField(null);
      setLinkEditor({
        mode: "create",
        routineId: entry.routine.id,
        routineName: entry.routine.name,
        linkId: null,
        fromAgentId: defaultFrom,
        toAgentId: defaultTo,
        instruction: "",
      });
    },
    [serverAgents],
  );

  const openEditLinkModal = useCallback((entry: RoutineFlowRoutine, link: RoutineFlowLink) => {
    void haptics.selection();
    setLinkSaveError(null);
    setPickingField(null);
    setLinkEditor({
      mode: "edit",
      routineId: entry.routine.id,
      routineName: entry.routine.name,
      linkId: link.id,
      fromAgentId: link.fromAgentId,
      toAgentId: link.toAgentId,
      instruction: link.instruction,
    });
  }, []);

  const submitLinkEditor = useCallback(async () => {
    if (!online || !linkEditor || linkSaveBusy) return;
    if (linkEditor.mode === "create" && (!linkEditor.fromAgentId || !linkEditor.toAgentId)) return;
    if (linkEditor.mode === "create" && linkEditor.fromAgentId === linkEditor.toAgentId) return;
    void haptics.impact("soft");
    setLinkSaveBusy(true);
    setLinkSaveError(null);
    try {
      if (linkEditor.mode === "create") {
        await routineFlowsApi.connect({
          routineId: linkEditor.routineId,
          fromAgentId: linkEditor.fromAgentId,
          toAgentId: linkEditor.toAgentId,
          instruction: linkEditor.instruction.trim(),
        });
      } else if (linkEditor.linkId) {
        await routineFlowsApi.updateLink({
          linkId: linkEditor.linkId,
          instruction: linkEditor.instruction.trim(),
        });
      }
      void haptics.notification("success");
      setPickingField(null);
      setLinkEditor(null);
      await invalidateRoutineFlows();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setLinkSaveError(errorMessage(caught, t("workflow.page.failed")));
    } finally {
      setLinkSaveBusy(false);
    }
  }, [errorMessage, invalidateRoutineFlows, linkEditor, linkSaveBusy, online, routineFlowsApi, t]);

  const confirmDisconnectLink = useCallback(
    (link: RoutineFlowLink) => {
      if (!online || linkBusyId) return;
      const text = currentText();
      Alert.alert(
        text.t("workflow.board.removeConnection"),
        `${agentName(link.fromAgentId)} → ${agentName(link.toAgentId)}`,
        [
          { text: text.t("common.cancel"), style: "cancel" },
          {
            text: text.t("common.remove"),
            style: "destructive",
            onPress: () => {
              void (async () => {
                setLinkBusyId(link.id);
                try {
                  await routineFlowsApi.disconnect({ linkId: link.id });
                  void haptics.notification("success");
                  await invalidateRoutineFlows();
                } catch (caught: unknown) {
                  void haptics.notification("error");
                  const errText = currentText();
                  Alert.alert(
                    errText.t("workflow.board.removeConnection"),
                    errText.errorMessage(caught, errText.t("workflow.page.failed")),
                  );
                } finally {
                  setLinkBusyId(null);
                }
              })();
            },
          },
        ],
      );
    },
    [agentName, invalidateRoutineFlows, linkBusyId, online, routineFlowsApi],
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

  const workflowsError = workflowsQuery.error ? errorMessage(workflowsQuery.error, t("workflow.page.failed")) : null;
  const detailError = detailQuery.error ? errorMessage(detailQuery.error, t("workflow.page.failed")) : null;
  const selectedRunError = selectedRunQuery.error
    ? errorMessage(selectedRunQuery.error, t("workflow.page.failed"))
    : null;
  const versionsError = versionsQuery.error ? errorMessage(versionsQuery.error, t("workflow.page.failed")) : null;
  const canvasError = canvasQuery.error
    ? errorMessage(canvasQuery.error, t("mobile.server.routines.loadFailed"))
    : null;

  const editingNode = editingNodeId ? (nodesById.get(editingNodeId) ?? null) : null;
  const editingNodeTitle = editingNode
    ? `${t(NODE_KIND_LABEL[editingNode.kind])}${
        editingNode.kind === "agent" && stringField(editingNode, "agentId")
          ? ` · ${agentName(stringField(editingNode, "agentId"))}`
          : ""
      }`
    : t("common.edit");

  const modalTitle =
    workflowModalView === "run"
      ? selectedRun
        ? t("workflow.canvas.run.number", { number: selectedRun.run.number })
        : t("workflow.canvas.run.list")
      : workflowModalView === "versions"
        ? t("workflow.canvas.switcher.versions")
        : workflowModalView === "rename"
          ? t("workflow.canvas.switcher.rename")
          : workflowModalView === "edit-step"
            ? editingNodeTitle
            : selectedWorkflow?.title || t("workflow.canvas.untitled");

  const canGoBackInModal = workflowModalView !== "overview";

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
          ) : workflowsQuery.isLoading && (workflows === null || workflows.length === 0) ? (
            <View className="items-center py-10">
              <ActivityIndicator />
            </View>
          ) : (
            <>
              <View className="flex-row items-center justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  onPress={() => {
                    void haptics.impact("soft");
                    setCreateTitle("");
                    setCreateError(null);
                    setCreateModalOpen(true);
                  }}
                >
                  <Plus size={14} color={accentFgColor} strokeWidth={2} />
                  <Button.Label>{t("workflow.canvas.switcher.new")}</Button.Label>
                </Button>
              </View>

              {workflowsError ? (
                <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                    {workflowsError}
                  </Typography.Paragraph>
                  <Button size="sm" variant="secondary" onPress={() => void workflowsQuery.refetch()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </View>
              ) : null}

              {workflows && workflows.length === 0 && !workflowsError ? (
                <View
                  className="items-center gap-3 rounded-grouped bg-grouped px-5 py-8"
                  style={{ borderCurve: "continuous" }}
                >
                  <WorkflowIcon size={28} color={mutedColor} strokeWidth={1.6} />
                  <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                    {t("workflow.picker.noMatches")}
                  </Typography.Paragraph>
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      void haptics.impact("soft");
                      setCreateTitle("");
                      setCreateError(null);
                      setCreateModalOpen(true);
                    }}
                  >
                    <Plus size={14} color={fgColor} strokeWidth={2} />
                    <Button.Label>{t("workflow.canvas.switcher.new")}</Button.Label>
                  </Button>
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
            <AgentPickerTrigger
              selectedAgent={pickerAgents.find((agent) => agent.id === effectiveAgentId)}
              serverId={serverId}
              fallbackLabel={t("workflow.agent.choose")}
              onPress={() => setRoutineAgentPickerOpen(true)}
            />
            <AgentPickerModal
              visible={routineAgentPickerOpen}
              agents={pickerAgents}
              serverId={serverId}
              selectedId={effectiveAgentId || null}
              onSelect={(agentId) => {
                if (!agentId || agentId === effectiveAgentId) return;
                setSelectedAgentId(agentId);
              }}
              onClose={() => setRoutineAgentPickerOpen(false)}
            />

            {canvasQuery.isLoading && !canvas ? (
              <View className="items-center py-10">
                <ActivityIndicator />
              </View>
            ) : canvasError ? (
              <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                  {canvasError}
                </Typography.Paragraph>
                <Button size="sm" variant="secondary" onPress={() => void canvasQuery.refetch()}>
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
                    canAddLink={serverAgents.length > 1}
                    runningRoutine={runningRoutineId === entry.routine.id}
                    busyAnyRoutine={runningRoutineId !== null}
                    linkBusyId={linkBusyId}
                    onRunRoutine={() => void runRoutineNow(entry)}
                    onOpenRoutine={() => openRoutineEditor(entry.routine.agentId, entry.routine.id)}
                    onOpenAgentChat={handleOpenAgentChat}
                    onAddLink={() => openCreateLinkModal(entry)}
                    onEditLink={(link) => openEditLinkModal(entry, link)}
                    onRemoveLink={confirmDisconnectLink}
                  />
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>

      {/* Create Workflow Modal */}
      <Modal
        visible={createModalOpen}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!createBusy) setCreateModalOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <Button variant="ghost" size="sm" isDisabled={createBusy} onPress={() => setCreateModalOpen(false)}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
            <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
              {t("workflow.canvas.switcher.new")}
            </Typography.Paragraph>
            <Button
              variant="primary"
              size="sm"
              isDisabled={!online || createBusy || createTitle.trim() === ""}
              onPress={() => void submitCreateWorkflow()}
            >
              <Button.Label>{createBusy ? t("common.saving") : t("workspace.connections.create")}</Button.Label>
            </Button>
          </View>
          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-4 py-4"
            contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
          >
            {!online ? (
              <View className="rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {t("mobile.server.routines.offline")}
                </Typography.Paragraph>
              </View>
            ) : null}
            <SheetFormField
              label={t("workflow.canvas.switcher.name")}
              isRequired
              value={createTitle}
              editable={!createBusy}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => void submitCreateWorkflow()}
              onChangeText={(value) => {
                setCreateTitle(value);
                setCreateError(null);
              }}
            />
            {createError ? (
              <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text" style={typeScale.small}>
                {createError}
              </Typography.Paragraph>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* Workflow Detail, Runs, Steps, Versions, Rename & Edit Step Modal */}
      <Modal
        visible={selectedWorkflowId !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (modalSaving) return;
          if (!isIOS && canGoBackInModal) {
            goBackInWorkflowModal();
            return;
          }
          closeWorkflowModal();
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          {workflowModalView === "rename" ? (
            <View className="flex-row items-center justify-between gap-2 border-b border-grouped-border px-4 py-3.5">
              <Button variant="ghost" size="sm" isDisabled={renameBusy} onPress={goBackInWorkflowModal}>
                <Button.Label>{t("common.cancel")}</Button.Label>
              </Button>
              <Typography.Paragraph
                weight="semibold"
                numberOfLines={1}
                className="min-w-0 flex-1 text-center"
                style={typeScale.barTitle}
              >
                {modalTitle}
              </Typography.Paragraph>
              <Button
                variant="primary"
                size="sm"
                isDisabled={!online || renameBusy || renameDraft.trim() === ""}
                onPress={() => void submitRenameWorkflow()}
              >
                <Button.Label>{renameBusy ? t("common.saving") : t("common.save")}</Button.Label>
              </Button>
            </View>
          ) : workflowModalView === "edit-step" ? (
            <View className="flex-row items-center justify-between gap-2 border-b border-grouped-border px-4 py-3.5">
              <Button variant="ghost" size="sm" isDisabled={editStepBusy} onPress={goBackInWorkflowModal}>
                <Button.Label>{t("common.cancel")}</Button.Label>
              </Button>
              <Typography.Paragraph
                weight="semibold"
                numberOfLines={1}
                className="min-w-0 flex-1 text-center"
                style={typeScale.barTitle}
              >
                {modalTitle}
              </Typography.Paragraph>
              <Button
                variant="primary"
                size="sm"
                isDisabled={!online || editStepBusy}
                onPress={() => void submitEditStep()}
              >
                <Button.Label>{editStepBusy ? t("common.saving") : t("common.save")}</Button.Label>
              </Button>
            </View>
          ) : (
            <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
              <View className="min-w-0 flex-1 pr-3">
                <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                  {modalTitle}
                </Typography.Paragraph>
                {workflowModalView === "run" && selectedRun ? (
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
                {canGoBackInModal ? (
                  <Button size="sm" variant="ghost" isDisabled={modalSaving} onPress={goBackInWorkflowModal}>
                    <Button.Label>{t("common.back")}</Button.Label>
                  </Button>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("common.close")}
                  disabled={modalSaving}
                  hitSlop={11}
                  onPress={closeWorkflowModal}
                >
                  <X size={22} color={mutedColor} />
                </Pressable>
              </View>
            </View>
          )}

          {!online ? (
            <View className="border-b border-grouped-border bg-grouped px-4 py-2.5">
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("mobile.server.routines.offline")}
              </Typography.Paragraph>
            </View>
          ) : null}

          {workflowModalView === "rename" ? (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              <SheetFormField
                label={t("workflow.canvas.switcher.name")}
                isRequired
                value={renameDraft}
                editable={!renameBusy}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={() => void submitRenameWorkflow()}
                onChangeText={(value) => {
                  setRenameDraft(value);
                  setRenameError(null);
                }}
              />
              {renameError ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-2 text-danger-text"
                  style={typeScale.small}
                >
                  {renameError}
                </Typography.Paragraph>
              ) : null}
            </ScrollView>
          ) : workflowModalView === "edit-step" ? (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              <SheetFormField
                label={`${editingNodeTitle} · ${t(editingFieldLabel)}`}
                multiline
                value={editingFieldValue}
                editable={!editStepBusy}
                autoFocus
                onChangeText={(value) => {
                  setEditingFieldValue(value);
                  setEditStepError(null);
                }}
              />
              {editStepError ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-2 text-danger-text"
                  style={typeScale.small}
                >
                  {editStepError}
                </Typography.Paragraph>
              ) : null}
            </ScrollView>
          ) : workflowModalView === "versions" ? (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-3 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              {versionsQuery.isLoading ? (
                <View className="items-center py-8">
                  <ActivityIndicator />
                </View>
              ) : versionsError ? (
                <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                    {versionsError}
                  </Typography.Paragraph>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!online}
                    onPress={() => void versionsQuery.refetch()}
                  >
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </View>
              ) : (versionsQuery.data?.length ?? 0) === 0 ? (
                <View className="rounded-grouped bg-grouped px-4 py-5" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                    {t("workflow.picker.noMatches")}
                  </Typography.Paragraph>
                </View>
              ) : (
                (versionsQuery.data ?? []).map((version) => {
                  const isPreview = previewVersionId === version.id;
                  const restoring = restoringVersionId === version.id;
                  const previewSteps = isPreview
                    ? (previewGraph?.nodes ?? []).filter((node) => isWorkflowStepKind(node.kind))
                    : [];
                  return (
                    <View
                      key={version.id}
                      className="gap-2.5 rounded-grouped bg-grouped px-4 py-3.5"
                      style={{ borderCurve: "continuous" }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        disabled={!online && !isPreview}
                        onPress={() => void toggleVersionPreview(version)}
                        className="flex-row items-center justify-between gap-2"
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Typography.Paragraph weight="semibold" style={typeScale.small}>
                            {t(VERSION_KIND_LABEL[version.kind])}
                          </Typography.Paragraph>
                          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                            {t("workflow.canvas.version.label")} {format.number(version.revision)} ·{" "}
                            {formatUpdatedAt(version.at, format)}
                          </Typography.Paragraph>
                        </View>
                        {isPreview ? (
                          <ChevronUp size={18} color={mutedColor} strokeWidth={1.6} />
                        ) : (
                          <ChevronDown size={18} color={mutedColor} strokeWidth={1.6} />
                        )}
                      </Pressable>

                      {isPreview ? (
                        <View className="gap-1.5 rounded-xl bg-background/70 px-3 py-2.5">
                          {previewLoading ? (
                            <ActivityIndicator size="small" />
                          ) : previewError ? (
                            <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
                              {previewError}
                            </Typography.Paragraph>
                          ) : (
                            <>
                              <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                                {t("workflow.canvas.switcher.steps", { count: previewSteps.length })}
                              </Typography.Paragraph>
                              {previewSteps.map((node) => (
                                <Typography.Paragraph key={node.id} style={typeScale.caption} numberOfLines={1}>
                                  {t(NODE_KIND_LABEL[node.kind])}
                                  {node.kind === "agent" && stringField(node, "agentId")
                                    ? ` · ${agentName(stringField(node, "agentId"))}`
                                    : ""}
                                </Typography.Paragraph>
                              ))}
                            </>
                          )}
                        </View>
                      ) : null}

                      <View className="flex-row items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          isDisabled={!online || restoringVersionId !== null}
                          onPress={() => confirmRestoreVersion(version)}
                        >
                          {restoring ? (
                            <ActivityIndicator size="small" />
                          ) : (
                            <RotateCcw size={14} color={fgColor} strokeWidth={1.8} />
                          )}
                          <Button.Label>{t("workflow.canvas.version.makeCurrent")}</Button.Label>
                        </Button>
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>
          ) : workflowModalView === "run" ? (
            !selectedRun ? (
              <ScrollView
                className="flex-1"
                contentContainerClassName="gap-4 px-4 py-4"
                contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              >
                {selectedRunQuery.isLoading ? (
                  <View className="items-center py-8">
                    <ActivityIndicator />
                  </View>
                ) : selectedRunError ? (
                  <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                      {selectedRunError}
                    </Typography.Paragraph>
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={!online}
                      onPress={() => void selectedRunQuery.refetch()}
                    >
                      <Button.Label>{t("common.tryAgain")}</Button.Label>
                    </Button>
                  </View>
                ) : (
                  <View className="gap-2 rounded-grouped bg-grouped px-4 py-5" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                      {t("workflow.picker.noMatches")}
                    </Typography.Paragraph>
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={!online}
                      onPress={() => void selectedRunQuery.refetch()}
                    >
                      <Button.Label>{t("common.tryAgain")}</Button.Label>
                    </Button>
                  </View>
                )}
              </ScrollView>
            ) : (
              <ScrollView
                className="flex-1"
                contentContainerClassName="gap-4 px-4 py-4"
                contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
              >
                {selectedRun.run.error ? (
                  <TechnicalErrorBanner rawError={selectedRun.run.error} fallback={t("workflow.page.failed")} />
                ) : null}

                <View className="flex-row flex-wrap items-center gap-2">
                  {selectedRun.run.status === "running" || selectedRun.run.status === "approval" ? (
                    <Button
                      size="sm"
                      variant="danger"
                      isDisabled={!online || runActionBusy !== null}
                      onPress={() => void stopRun(selectedRun.run.id)}
                    >
                      <Square size={14} color={dangerFgColor} />
                      <Button.Label>{t("workflow.node.stop")}</Button.Label>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!online || runActionBusy !== null}
                    onPress={() => void selectedRunQuery.refetch()}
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
                      const task =
                        stringField(node, "task") ??
                        stringField(node, "prompt") ??
                        stringField(node, "rule") ??
                        stringField(node, "text");
                      const canStopStep = step.status === "running";
                      const canRetryStep = step.status === "failed" || step.status === "stopped";
                      const awaitingApproval = step.status === "approval";
                      const canRunFromHere =
                        !canStopStep &&
                        !awaitingApproval &&
                        selectedWorkflow !== null &&
                        node !== undefined &&
                        isRunnableNode(node);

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

                          {step.output ? <ExpandableOutput output={step.output} collapsedLines={12} /> : null}

                          {step.error ? (
                            <TechnicalErrorBanner rawError={step.error} fallback={t("workflow.node.failed")} compact />
                          ) : null}

                          {awaitingApproval ? (
                            <View className="flex-row items-center gap-2 pt-1">
                              <Button
                                size="sm"
                                variant="primary"
                                isDisabled={!online || runActionBusy !== null}
                                onPress={() => void decideStep(step, true)}
                              >
                                <Check size={14} color={accentFgColor} />
                                <Button.Label>{t("workflow.approval.approve")}</Button.Label>
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                isDisabled={!online || runActionBusy !== null}
                                onPress={() => void decideStep(step, false)}
                              >
                                <X size={14} color={dangerFgColor} />
                                <Button.Label>{t("workflow.approval.reject")}</Button.Label>
                              </Button>
                            </View>
                          ) : null}

                          {canStopStep || canRetryStep || canRunFromHere ? (
                            <View className="flex-row flex-wrap items-center gap-2 pt-1">
                              {canStopStep ? (
                                <Button
                                  size="sm"
                                  variant="danger"
                                  isDisabled={!online || runActionBusy !== null}
                                  onPress={() => void stopStep(step)}
                                >
                                  <Button.Label>{t("workflow.node.stop")}</Button.Label>
                                </Button>
                              ) : null}
                              {canRetryStep ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  isDisabled={!online || runActionBusy !== null}
                                  onPress={() => void retryStep(step)}
                                >
                                  <Button.Label>{t("workflow.node.retry")}</Button.Label>
                                </Button>
                              ) : null}
                              {canRunFromHere && selectedWorkflow ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  isDisabled={!online || startingWorkflowId !== null || runActionBusy !== null}
                                  onPress={() => void startWorkflowRun(selectedWorkflow, step.nodeId)}
                                >
                                  <Play size={13} color={accentColor} strokeWidth={2} />
                                  <Button.Label>{t("workflow.trigger.runWorkflow")}</Button.Label>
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
            )
          ) : (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              {workflowDetail?.needsNewerApp ? (
                <View className="rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-muted" style={typeScale.small}>
                    {t("workflow.page.needsNewerApp")}
                  </Typography.Paragraph>
                </View>
              ) : null}

              {selectedWorkflow ? (
                <View className="flex-row flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    isDisabled={!online || startingWorkflowId !== null}
                    onPress={() => void startWorkflowRun(selectedWorkflow)}
                  >
                    <Play size={14} color={accentFgColor} />
                    <Button.Label>{t("workflow.trigger.runWorkflow")}</Button.Label>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!online || runActionBusy !== null}
                    onPress={openRenameView}
                  >
                    <Pencil size={14} color={fgColor} strokeWidth={1.8} />
                    <Button.Label>{t("workflow.canvas.switcher.rename")}</Button.Label>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      void haptics.selection();
                      setPreviewVersionId(null);
                      setPreviewGraph(null);
                      setPreviewError(null);
                      setWorkflowModalView("versions");
                    }}
                  >
                    <Clock size={14} color={fgColor} strokeWidth={1.8} />
                    <Button.Label>{t("workflow.canvas.switcher.versions")}</Button.Label>
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    isDisabled={!online || runActionBusy !== null}
                    onPress={() => confirmDeleteWorkflow(selectedWorkflow)}
                  >
                    <Trash2 size={14} color={dangerFgColor} strokeWidth={1.8} />
                    <Button.Label>{t("common.delete")}</Button.Label>
                  </Button>
                </View>
              ) : null}

              {detailQuery.isLoading && runs.length === 0 ? (
                <View className="items-center py-8">
                  <ActivityIndicator />
                </View>
              ) : null}

              {detailError ? (
                <View className="gap-2 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                    {detailError}
                  </Typography.Paragraph>
                  <Button size="sm" variant="secondary" isDisabled={!online} onPress={() => void detailQuery.refetch()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </View>
              ) : null}

              {/* Workflow steps with single-step run, run-from-step, and step editing */}
              {stepNodes.length > 0 ? (
                <View className="gap-2">
                  <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
                    {t("workflow.canvas.add.steps")}
                  </Typography.Paragraph>
                  <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
                    {stepNodes.map((node, index) => {
                      const detailText =
                        stringField(node, "task") ??
                        stringField(node, "prompt") ??
                        stringField(node, "question") ??
                        stringField(node, "rule") ??
                        stringField(node, "text") ??
                        (node.kind === "agent" ? agentName(stringField(node, "agentId")) : null);
                      const runnable = isRunnableNode(node);
                      const editable = !workflowDetail?.needsNewerApp && editableNodeField(node) !== null;
                      const solo = latestSoloStepByNode.get(node.id);
                      const runningSolo = runActionBusy === `run-step:${node.id}`;

                      return (
                        <View key={node.id}>
                          {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
                          <View className="gap-2 px-4 py-3">
                            <View className="flex-row items-center justify-between gap-2">
                              <Typography.Paragraph weight="medium" style={typeScale.small} className="min-w-0 flex-1">
                                {t(NODE_KIND_LABEL[node.kind])}
                                {node.kind === "agent" && stringField(node, "agentId")
                                  ? ` · ${agentName(stringField(node, "agentId"))}`
                                  : ""}
                              </Typography.Paragraph>
                              {solo ? (
                                <Typography.Paragraph
                                  weight="semibold"
                                  className={statusToneClass(solo.status)}
                                  style={typeScale.caption}
                                >
                                  {t(STEP_STATUS_LABEL[solo.status])}
                                </Typography.Paragraph>
                              ) : null}
                            </View>

                            {detailText ? (
                              <Typography.Paragraph
                                className="text-grouped-secondary"
                                style={typeScale.caption}
                                numberOfLines={3}
                              >
                                {detailText}
                              </Typography.Paragraph>
                            ) : null}

                            {solo?.output ? <ExpandableOutput output={solo.output} collapsedLines={6} caption /> : null}

                            {solo?.error ? (
                              <TechnicalErrorBanner
                                rawError={solo.error}
                                fallback={t("workflow.node.failed")}
                                compact
                              />
                            ) : null}

                            {solo?.status === "approval" ? (
                              <View className="flex-row items-center gap-2">
                                <Button
                                  size="sm"
                                  variant="primary"
                                  isDisabled={!online || runActionBusy !== null}
                                  onPress={() => void decideStep(solo, true)}
                                >
                                  <Check size={13} color={accentFgColor} />
                                  <Button.Label>{t("workflow.approval.approve")}</Button.Label>
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  isDisabled={!online || runActionBusy !== null}
                                  onPress={() => void decideStep(solo, false)}
                                >
                                  <X size={13} color={dangerFgColor} />
                                  <Button.Label>{t("workflow.approval.reject")}</Button.Label>
                                </Button>
                              </View>
                            ) : null}

                            <View className="flex-row flex-wrap items-center gap-2">
                              {solo?.status === "running" ? (
                                <Button
                                  size="sm"
                                  variant="danger"
                                  isDisabled={!online || runActionBusy !== null}
                                  onPress={() => void stopStep(solo)}
                                >
                                  <Square size={12} color={dangerFgColor} />
                                  <Button.Label>{t("workflow.node.stop")}</Button.Label>
                                </Button>
                              ) : runnable && selectedWorkflow ? (
                                node.kind === "trigger" ? (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    isDisabled={!online || startingWorkflowId !== null || runActionBusy !== null}
                                    onPress={() => void startWorkflowRun(selectedWorkflow, node.id)}
                                  >
                                    <Play size={13} color={accentColor} strokeWidth={2} />
                                    <Button.Label>{t("workflow.canvas.action.runFromTrigger")}</Button.Label>
                                  </Button>
                                ) : (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      isDisabled={!online || runActionBusy !== null || startingWorkflowId !== null}
                                      onPress={() => void runSingleStep(selectedWorkflow.id, node.id)}
                                    >
                                      {runningSolo ? (
                                        <ActivityIndicator size="small" />
                                      ) : (
                                        <Play size={13} color={accentColor} strokeWidth={2} />
                                      )}
                                      <Button.Label>{t("workflow.canvas.action.runStep")}</Button.Label>
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      isDisabled={!online || startingWorkflowId !== null || runActionBusy !== null}
                                      onPress={() => void startWorkflowRun(selectedWorkflow, node.id)}
                                    >
                                      <Button.Label>{t("workflow.trigger.runWorkflow")}</Button.Label>
                                    </Button>
                                  </>
                                )
                              ) : null}

                              {editable ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  isDisabled={!online || runActionBusy !== null}
                                  onPress={() => openEditStepView(node)}
                                >
                                  <Pencil size={13} color={mutedColor} strokeWidth={1.8} />
                                  <Button.Label>{t("common.edit")}</Button.Label>
                                </Button>
                              ) : null}
                            </View>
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
                {runs.length === 0 && !detailQuery.isLoading ? (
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
                              setSelectedRunId(detail.run.id);
                              setWorkflowModalView("run");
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

                {olderRunsError ? (
                  <Typography.Paragraph className="px-1 text-danger-text" style={typeScale.caption}>
                    {olderRunsError}
                  </Typography.Paragraph>
                ) : null}

                {nextBefore ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!online || loadingOlder}
                    onPress={() => void loadOlderRuns()}
                  >
                    <Button.Label>{t("workflow.canvas.run.older")}</Button.Label>
                  </Button>
                ) : null}
              </View>
            </ScrollView>
          )}
        </KeyboardAvoidingView>
      </Modal>

      {/* Routine Flow Handoff Link Create / Edit Modal */}
      <Modal
        visible={linkEditor !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!isIOS && pickingField !== null) {
            setPickingField(null);
            return;
          }
          if (!isIOS && linkSaveBusy) return;
          setPickingField(null);
          setLinkEditor(null);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            {pickingField !== null ? (
              <>
                <Button variant="ghost" size="sm" onPress={() => setPickingField(null)}>
                  <Button.Label>{t("common.back")}</Button.Label>
                </Button>
                <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
                  {pickingField === "from" ? t("mobile.agent.record.from") : t("mobile.agent.record.to")}
                </Typography.Paragraph>
                <View className="w-16" />
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={linkSaveBusy}
                  onPress={() => {
                    setPickingField(null);
                    setLinkEditor(null);
                  }}
                >
                  <Button.Label>{t("common.cancel")}</Button.Label>
                </Button>
                <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
                  {linkEditor?.mode === "edit" ? t("common.edit") : t("workflow.canvas.menu.edge")}
                </Typography.Paragraph>
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={
                    !online ||
                    linkSaveBusy ||
                    !linkEditor ||
                    (linkEditor.mode === "create" &&
                      (!linkEditor.fromAgentId ||
                        !linkEditor.toAgentId ||
                        linkEditor.fromAgentId === linkEditor.toAgentId))
                  }
                  onPress={() => void submitLinkEditor()}
                >
                  <Button.Label>{linkSaveBusy ? t("common.saving") : t("common.save")}</Button.Label>
                </Button>
              </>
            )}
          </View>
          {!online ? (
            <View className="border-b border-grouped-border bg-grouped px-4 py-2.5">
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("mobile.server.routines.offline")}
              </Typography.Paragraph>
            </View>
          ) : null}
          {linkEditor && pickingField !== null ? (
            <AgentPickerListContent
              agents={
                pickingField === "from"
                  ? serverAgents
                  : serverAgents.filter((agent) => agent.id !== linkEditor.fromAgentId)
              }
              serverId={serverId}
              selectedId={(pickingField === "from" ? linkEditor.fromAgentId : linkEditor.toAgentId) || null}
              onSelect={(agentId) => {
                if (!agentId) return;
                setLinkSaveError(null);
                if (pickingField === "from") {
                  setLinkEditor((current) => {
                    if (!current) return null;
                    const nextTo =
                      current.toAgentId === agentId
                        ? (serverAgents.find((a) => a.id !== agentId)?.id ?? "")
                        : current.toAgentId;
                    return { ...current, fromAgentId: agentId, toAgentId: nextTo };
                  });
                } else {
                  setLinkEditor((current) => (current ? { ...current, toAgentId: agentId } : null));
                }
                setPickingField(null);
              }}
            />
          ) : linkEditor ? (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-4 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              <View className="gap-1 rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="semibold" style={typeScale.small}>
                  {linkEditor.routineName}
                </Typography.Paragraph>
                {linkEditor.mode === "edit" ? (
                  <View className="flex-row items-center gap-1.5">
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                      {agentName(linkEditor.fromAgentId)}
                    </Typography.Paragraph>
                    <ArrowRight size={13} color={mutedColor} />
                    <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                      {agentName(linkEditor.toAgentId)}
                    </Typography.Paragraph>
                  </View>
                ) : null}
              </View>

              {linkEditor.mode === "create" ? (
                <>
                  <AgentPickerTrigger
                    label={t("mobile.agent.record.from")}
                    selectedAgent={agentsById.get(linkEditor.fromAgentId)}
                    serverId={serverId}
                    fallbackLabel={t("workflow.agent.choose")}
                    disabled={linkSaveBusy}
                    onPress={() => setPickingField("from")}
                  />
                  <AgentPickerTrigger
                    label={t("mobile.agent.record.to")}
                    selectedAgent={agentsById.get(linkEditor.toAgentId)}
                    serverId={serverId}
                    fallbackLabel={t("workflow.agent.choose")}
                    disabled={linkSaveBusy}
                    onPress={() => setPickingField("to")}
                  />
                </>
              ) : null}

              <SheetFormField
                label={t("mobile.agent.edit.instructions")}
                placeholder={t("workflow.agent.taskPlaceholder")}
                multiline
                value={linkEditor.instruction}
                editable={!linkSaveBusy}
                onChangeText={(value) => {
                  setLinkSaveError(null);
                  setLinkEditor((current) => (current ? { ...current, instruction: value } : null));
                }}
              />

              {linkSaveError ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-2 text-danger-text"
                  style={typeScale.small}
                >
                  {linkSaveError}
                </Typography.Paragraph>
              ) : null}
            </ScrollView>
          ) : null}
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function RoutineFlowCard({
  entry,
  links,
  agentName,
  canAddLink,
  runningRoutine,
  busyAnyRoutine,
  linkBusyId,
  onRunRoutine,
  onOpenRoutine,
  onOpenAgentChat,
  onAddLink,
  onEditLink,
  onRemoveLink,
}: {
  entry: RoutineFlowRoutine;
  links: readonly RoutineFlowLink[];
  agentName: (id: string | null) => string;
  canAddLink: boolean;
  runningRoutine: boolean;
  busyAnyRoutine: boolean;
  linkBusyId: string | null;
  onRunRoutine: () => void;
  onOpenRoutine: () => void;
  onOpenAgentChat: (agentId: string) => void;
  onAddLink: () => void;
  onEditLink: (link: RoutineFlowLink) => void;
  onRemoveLink: (link: RoutineFlowLink) => void;
}) {
  const { t, format } = useText();
  const [muted, accent, foreground] = useThemeColor(["muted", "accent", "foreground"]);
  const mutedColor = String(muted);
  const accentColor = String(accent);
  const fgColor = String(foreground);
  const nextRun = entry.upcomingRuns[0] ?? null;
  const latestRun = entry.recentRuns[0] ?? null;

  return (
    <View className="gap-2.5 rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
      <Pressable
        accessibilityRole="button"
        onPress={onOpenRoutine}
        className="flex-row items-center justify-between gap-2"
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        <View className="min-w-0 flex-1">
          <Typography.Paragraph weight="semibold" numberOfLines={1}>
            {entry.routine.name}
          </Typography.Paragraph>
          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
            {agentName(entry.routine.agentId)}
            {nextRun ? ` · ${t("workflow.trigger.nextRun", { time: formatUpdatedAt(nextRun, format) })}` : ""}
          </Typography.Paragraph>
        </View>
        <View className="flex-row items-center gap-1.5">
          <Typography.Paragraph
            weight="semibold"
            className={entry.routine.active ? "text-success-text" : "text-muted"}
            style={typeScale.caption}
          >
            {t(entry.routine.active ? "mobile.server.routines.status.active" : "mobile.server.routines.status.paused")}
          </Typography.Paragraph>
          <ChevronRight size={16} color={mutedColor} strokeWidth={1.6} />
        </View>
      </Pressable>

      {entry.routine.instruction ? (
        <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small} numberOfLines={3}>
          {entry.routine.instruction}
        </Typography.Paragraph>
      ) : null}

      {/* Routine actions: run now, add handoff link, open chat */}
      <View className="flex-row flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" isDisabled={busyAnyRoutine} onPress={onRunRoutine}>
          {runningRoutine ? <ActivityIndicator size="small" /> : <Play size={13} color={accentColor} strokeWidth={2} />}
          <Button.Label>
            {t(runningRoutine ? "mobile.agent.record.testStarting" : "mobile.agent.record.testRun")}
          </Button.Label>
        </Button>
        {canAddLink ? (
          <Button size="sm" variant="secondary" isDisabled={linkBusyId !== null} onPress={onAddLink}>
            <Plus size={13} color={fgColor} strokeWidth={2} />
            <Button.Label>{t("workflow.canvas.menu.edge")}</Button.Label>
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={() => onOpenAgentChat(entry.routine.agentId)}>
          <MessageSquare size={13} color={mutedColor} strokeWidth={1.8} />
          <Button.Label>{t("workspace.org.openChat")}</Button.Label>
        </Button>
      </View>

      {/* Handoff links (nodes/edges of this routine flow) */}
      {links.length > 0 ? (
        <View className="gap-2 rounded-xl bg-background/70 px-3 py-2.5">
          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption} weight="medium">
            {t("workflow.canvas.add.flow")}
          </Typography.Paragraph>
          {links.map((link) => {
            const busy = linkBusyId === link.id;
            return (
              <View key={link.id} className="gap-1">
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                    <Pressable accessibilityRole="button" onPress={() => onOpenAgentChat(link.fromAgentId)}>
                      <Typography.Paragraph weight="medium" className="text-accent" style={typeScale.small}>
                        {agentName(link.fromAgentId)}
                      </Typography.Paragraph>
                    </Pressable>
                    <ArrowRight size={14} color={mutedColor} />
                    <Pressable accessibilityRole="button" onPress={() => onOpenAgentChat(link.toAgentId)}>
                      <Typography.Paragraph weight="medium" className="text-accent" style={typeScale.small}>
                        {agentName(link.toAgentId)}
                      </Typography.Paragraph>
                    </Pressable>
                  </View>
                  <View className="flex-row items-center gap-1">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("common.edit")}
                      hitSlop={8}
                      disabled={linkBusyId !== null}
                      onPress={() => onEditLink(link)}
                      className="p-1"
                    >
                      <Pencil size={15} color={mutedColor} strokeWidth={1.8} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("workflow.board.removeConnection")}
                      hitSlop={8}
                      disabled={linkBusyId !== null}
                      onPress={() => onRemoveLink(link)}
                      className="p-1"
                    >
                      {busy ? (
                        <ActivityIndicator size="small" />
                      ) : (
                        <Trash2 size={15} color={mutedColor} strokeWidth={1.8} />
                      )}
                    </Pressable>
                  </View>
                </View>
                {link.instruction ? (
                  <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption} numberOfLines={3}>
                    {link.instruction}
                  </Typography.Paragraph>
                ) : null}
              </View>
            );
          })}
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
            <View key={step.id} className="gap-1 rounded-xl bg-background/70 px-3 py-2">
              <View className="flex-row items-center justify-between gap-2">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onOpenAgentChat(step.agentId)}
                  className="min-w-0 flex-1"
                >
                  <Typography.Paragraph
                    weight="medium"
                    className="text-accent"
                    style={typeScale.small}
                    numberOfLines={1}
                  >
                    {agentName(step.agentId)}
                  </Typography.Paragraph>
                </Pressable>
                <Typography.Paragraph
                  weight="semibold"
                  className={statusToneClass(step.status)}
                  style={typeScale.caption}
                >
                  {t(FLOW_STEP_STATUS_LABEL[step.status])}
                </Typography.Paragraph>
              </View>
              {step.output ? <ExpandableOutput output={step.output} collapsedLines={3} caption /> : null}
              {step.error ? (
                <TechnicalErrorBanner
                  rawError={step.error}
                  fallback={t("mobile.server.routines.status.failed")}
                  compact
                />
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
