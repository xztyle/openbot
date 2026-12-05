import {
  canAdministerServer,
  LOOP_FIELD_TYPES,
  LOOP_GATE_KINDS,
  LOOP_LIMITS,
  LOOP_METRIC_OPS,
  LOOP_OUTCOMES,
  type Loop,
  type LoopDecision,
  type LoopDefinition,
  type LoopEvent,
  type LoopExperiment,
  type LoopExperimentStatus,
  type LoopField,
  type LoopFieldType,
  type LoopGateKind,
  type LoopItem,
  type LoopMetricOp,
  type LoopMetricRule,
  type LoopOutcome,
  type LoopStage,
  type LoopValue,
  loopCheckKey,
  loopItemLate,
  loopNextStages,
  type WorkspaceLoopAction,
  type WorkspaceLoopActionResult,
  type WorkspaceLoops,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleDollarSign from "lucide-react-native/icons/circle-dollar-sign";
import Clock from "lucide-react-native/icons/clock";
import FolderKanban from "lucide-react-native/icons/folder-kanban";
import Globe from "lucide-react-native/icons/globe";
import ListChecks from "lucide-react-native/icons/list-checks";
import Lock from "lucide-react-native/icons/lock";
import MessageSquare from "lucide-react-native/icons/message-square";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Sparkles from "lucide-react-native/icons/sparkles";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { refreshDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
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
import { openAgentChat as navigateToAgentChat, pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { POLL_INTERVALS_MS, useForegroundPoll } from "@/shared/lib/use-foreground-poll";

const NONE_OWNER = "-";

const GATE_LABEL: Record<LoopGateKind, MobileTextKey> = {
  money: "workspace.loops.gate.money",
  publish: "workspace.loops.gate.publish",
  decision: "workspace.loops.gate.decision",
};

const OUTCOME_LABEL: Record<LoopOutcome, MobileTextKey> = {
  done: "workspace.loops.outcome.done",
  won: "workspace.loops.outcome.won",
  lost: "workspace.loops.outcome.lost",
  killed: "workspace.loops.outcome.killed",
};

const EXPERIMENT_LABEL: Record<LoopExperimentStatus, MobileTextKey> = {
  proposed: "workspace.loops.experiment.proposed",
  approved: "workspace.loops.experiment.approved",
  running: "workspace.loops.experiment.running",
  done: "workspace.loops.experiment.done",
  rejected: "workspace.loops.experiment.rejected",
  cancelled: "workspace.loops.experiment.cancelled",
};

function isExpectedUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/403" || reference === "http/404";
}

/** Parses phone numeric inputs like "1200", "1,200.50", "12,5", "$49", or "15 %". */
function parseLoopNumber(text: string): number | null {
  const bare = text.replace(/\s|[$€£%]|usd|eur/giu, "");
  if (!/^-?\d[\d.,]*$/u.test(bare)) return null;
  const comma = bare.lastIndexOf(",");
  const dot = bare.lastIndexOf(".");
  let plain = bare;
  if (comma !== -1 && dot !== -1) {
    const [group, decimal] = comma > dot ? [".", ","] : [",", "."];
    plain = bare.split(group).join("").replace(decimal, ".");
  } else if (comma !== -1) {
    plain = /^-?\d{1,3}(,\d{3})+$/u.test(bare) ? bare.replaceAll(",", "") : bare.replace(",", ".");
  } else if (/^-?\d{1,3}(\.\d{3}){2,}$/u.test(bare)) {
    plain = bare.replaceAll(".", "");
  }
  const value = Number(plain);
  return Number.isFinite(value) ? value : null;
}

function formatFieldValue(
  field: LoopField | undefined,
  value: LoopValue | undefined,
  format: ReturnType<typeof useText>["format"],
): string {
  if (value === undefined || value === "") return "";
  if (typeof value === "number") {
    if (field?.type === "money") return format.currencyUsd(value);
    if (field?.type === "percent") return format.percent(value / 100);
    return format.number(value);
  }
  return value;
}

function GateGlyph({ kind, color, size = 14 }: { kind: LoopGateKind; color: string; size?: number }) {
  if (kind === "money") return <CircleDollarSign size={size} color={color} strokeWidth={2} />;
  if (kind === "publish") return <Globe size={size} color={color} strokeWidth={2} />;
  return <Lock size={size} color={color} strokeWidth={2} />;
}

const MOTION_PROJECT_PATTERN = /^[A-Za-z0-9_-]{1,40}$/u;

function blankLoopDefinition(t: ReturnType<typeof useText>["t"]): LoopDefinition {
  return {
    name: "",
    fields: [],
    stages: [
      { id: "start", name: t("workspace.loops.editor.startStage") },
      { id: "done", name: t("workspace.loops.editor.doneStage"), outcome: "done" },
    ],
  };
}

function cloneLoopStages(stages: readonly LoopStage[]): LoopStage[] {
  return stages.map((stage) => ({
    ...stage,
    ...(stage.next ? { next: [...stage.next] } : {}),
    ...(stage.checklist ? { checklist: [...stage.checklist] } : {}),
    ...(stage.exitMetrics ? { exitMetrics: stage.exitMetrics.map((rule) => ({ ...rule })) } : {}),
    ...(stage.gate ? { gate: { ...stage.gate } } : {}),
    ...(stage.onEnter
      ? {
          onEnter: {
            ...stage.onEnter,
            ...(stage.onEnter.ticket ? { ticket: { ...stage.onEnter.ticket } } : {}),
            ...(stage.onEnter.routine ? { routine: { ...stage.onEnter.routine } } : {}),
          },
        }
      : {}),
  }));
}

function makeStageSlug(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/gu, "")
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 32) || "stage";
  const prefix = /^[a-z0-9]/u.test(base) ? base : `s-${base}`;
  let candidate = prefix.slice(0, LOOP_LIMITS.stageId);
  for (let index = 2; taken.has(candidate); index += 1) {
    const suffix = `-${index}`;
    candidate = `${prefix.slice(0, LOOP_LIMITS.stageId - suffix.length)}${suffix}`;
  }
  return candidate;
}

function formatLoopFields(fields: readonly LoopField[]): string {
  return fields
    .map((field) => [field.key, field.label, field.type, field.card ? "card" : ""].filter(Boolean).join(" | "))
    .join("\n");
}

function parseLoopFields(text: string): LoopField[] {
  const taken = new Set<string>();
  return text
    .split("\n")
    .map((line) => line.split("|").map((part) => part.trim()))
    .filter((parts) => Boolean(parts[0]))
    .slice(0, LOOP_LIMITS.fields)
    .map(([key = "", label, type, card]) => {
      const base =
        key
          .toLowerCase()
          .replace(/[^a-z0-9_]/gu, "_")
          .replace(/^[^a-z]+/u, "")
          .slice(0, LOOP_LIMITS.fieldKey) || "field";
      let cleanKey = base;
      for (let index = 2; taken.has(cleanKey); index += 1) {
        const suffix = `_${index}`;
        cleanKey = `${base.slice(0, LOOP_LIMITS.fieldKey - suffix.length)}${suffix}`;
      }
      taken.add(cleanKey);
      const fieldType: LoopFieldType = LOOP_FIELD_TYPES.find((candidate) => candidate === type) ?? "text";
      return {
        key: cleanKey,
        label: (label || key).slice(0, LOOP_LIMITS.label),
        type: fieldType,
        ...(card === "card" ? { card: true } : {}),
      };
    });
}

function formatMetricRules(rules: readonly LoopMetricRule[] | undefined): string {
  return (rules ?? []).map((rule) => `${rule.field} ${rule.op} ${rule.value}`).join("\n");
}

function parseMetricRule(line: string): LoopMetricRule | null {
  const match = /^\s*([a-z][a-z0-9_]*)\s*(>=|<=|>|<)\s*(-?[0-9.]+)\s*$/u.exec(line);
  const op = LOOP_METRIC_OPS.find((candidate) => candidate === match?.[2]);
  const value = Number(match?.[3]);
  return match?.[1] && op && Number.isFinite(value) ? { field: match[1], op: op satisfies LoopMetricOp, value } : null;
}

function parseMetricRules(text: string): LoopMetricRule[] {
  return text
    .split("\n")
    .flatMap((line) => {
      const rule = parseMetricRule(line);
      return rule ? [rule] : [];
    })
    .slice(0, LOOP_LIMITS.metrics);
}

function findWrongMetricLines(text: string, fields: readonly LoopField[]): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      const rule = parseMetricRule(line);
      return !rule || !fields.some((field) => field.key === rule.field);
    });
}

function parseChecklistLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, LOOP_LIMITS.checklist);
}

function normalizeLoopDefinition(
  name: string,
  description: string,
  motionProject: string,
  stages: readonly LoopStage[],
  fields: readonly LoopField[],
): LoopDefinition {
  const fieldKeys = new Set(fields.map((field) => field.key));
  const stageIds = new Set(stages.map((stage) => stage.id));
  const cleanStages: LoopStage[] = stages.map((stage) => {
    const nextIds = stage.next?.filter((id) => id !== stage.id && stageIds.has(id));
    const checklist = stage.checklist?.map((entry) => entry.trim()).filter(Boolean);
    const exitMetrics = stage.exitMetrics?.filter((rule) => fieldKeys.has(rule.field));
    const gateNote = stage.gate?.note?.trim();
    const amountField =
      stage.gate?.kind === "money" && stage.gate.amountField && fieldKeys.has(stage.gate.amountField)
        ? stage.gate.amountField
        : undefined;
    const ticketTitle = stage.onEnter?.ticket?.title.trim();
    const ticketBody = stage.onEnter?.ticket?.body?.trim();
    const notifyOwner = stage.onEnter?.notifyOwner === true;
    const routine = stage.onEnter?.routine;
    const onEnter =
      notifyOwner || ticketTitle || routine
        ? {
            ...(notifyOwner ? { notifyOwner: true } : {}),
            ...(ticketTitle ? { ticket: { title: ticketTitle, ...(ticketBody ? { body: ticketBody } : {}) } } : {}),
            ...(routine ? { routine } : {}),
          }
        : undefined;

    return {
      id: stage.id,
      name: stage.name.trim(),
      ...(stage.description?.trim() ? { description: stage.description.trim() } : {}),
      ...(stage.ownerAgentId ? { ownerAgentId: stage.ownerAgentId } : {}),
      ...(stage.ownerRole?.trim() ? { ownerRole: stage.ownerRole.trim() } : {}),
      ...(stage.outcome ? { outcome: stage.outcome } : {}),
      ...(nextIds && nextIds.length > 0 ? { next: nextIds } : {}),
      ...(checklist && checklist.length > 0 ? { checklist } : {}),
      ...(exitMetrics && exitMetrics.length > 0 ? { exitMetrics } : {}),
      ...(stage.gate
        ? {
            gate: {
              kind: stage.gate.kind,
              ...(gateNote ? { note: gateNote } : {}),
              ...(amountField ? { amountField } : {}),
            },
          }
        : {}),
      ...(stage.slaDays !== undefined && stage.slaDays > 0 ? { slaDays: stage.slaDays } : {}),
      ...(onEnter ? { onEnter } : {}),
    };
  });

  const cleanMotion = motionProject.trim();
  return {
    name: name.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    ...(cleanMotion ? { motionProject: cleanMotion } : {}),
    stages: cleanStages,
    fields: [...fields],
  };
}

/**
 * Loops screen (`/business/loops`): space-scoped pipelines with a one-stage-at-a-time phone board,
 * inline loop decisions, item detail modal (fields, checklist, move + force-move with note,
 * experiments, history), add-item modal, create-from-template / start-blank flow, and full loop
 * CRUD editor (stages, gates, owners, checklist, fields, and delete).
 */
export function LoopsScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string; loopId?: string; decisionId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const agents = useMobileWorkspaceSelector((current) => current.agents);

  const serverId = params.serverId ?? activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId);
  const spaces = useServerSpaces(serverId);
  const currentSpaceId = spaces.currentSpaceId;
  const currentSpaceName =
    spaces.data.spaces.find((space) => space.id === currentSpaceId)?.name ?? spaces.data.spaces[0]?.name;

  const online = Boolean(server && showsOnline(server));
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);
  const canEdit = Boolean(server && canAdministerServer(server.role));
  const available = online && forkHost;

  const [board, setBoard] = useState<WorkspaceLoops | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedLoopId, setSelectedLoopId] = useState<string | null>(params.loopId ?? null);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);

  // Create from template modal
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  // Loop CRUD editor modal
  const [loopEditorMode, setLoopEditorMode] = useState<"closed" | "new" | "edit">("closed");
  const [loopEditorError, setLoopEditorError] = useState<string | null>(null);
  // Add item modal
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [newItemTitle, setNewItemTitle] = useState("");
  const [addItemError, setAddItemError] = useState<string | null>(null);

  // Item detail modal state
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, Record<string, string>>>({});
  const [blockedReasons, setBlockedReasons] = useState<string[]>([]);
  const [blockedTargetStageId, setBlockedTargetStageId] = useState<string | null>(null);
  const [itemError, setItemError] = useState<string | null>(null);

  const askedRef = useRef(0);
  const currentSpaceRef = useRef(currentSpaceId);
  currentSpaceRef.current = currentSpaceId;

  const [foregroundColor, mutedColor, warningColor, accentForegroundColor, backgroundColor] = useThemeColor([
    "foreground",
    "muted",
    "warning",
    "accent-foreground",
    "background",
  ]);
  const fgColor = String(foregroundColor);
  const muted = String(mutedColor);
  const warning = String(warningColor);
  const accentFgColor = String(accentForegroundColor);
  const bgColor = String(backgroundColor);
  const dangerTextColor = String(useCSSVariable("--openbot-danger-text"));
  const successTextColor = String(useCSSVariable("--openbot-success-text"));

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const spaceAgents = useMemo(
    () => serverAgents.filter((agent) => membership.agentInCurrent(agent.id)),
    [membership, serverAgents],
  );
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const leadAgent = spaceAgents[0] ?? serverAgents[0];

  const loadBoardFor = useCallback(
    async (targetServerId: string, spaceId: string) => {
      if (!available) {
        setLoading(false);
        return;
      }
      const mine = ++askedRef.current;
      try {
        const next = await actions.channelsApi(targetServerId).workspaceLoops({ spaceId });
        if (mine !== askedRef.current || spaceId !== currentSpaceRef.current) return;
        setBoard(next);
        setLoadError(null);
        setUnsupported(false);
      } catch (caught: unknown) {
        if (mine !== askedRef.current) return;
        if (isExpectedUnsupportedError(caught)) {
          setUnsupported(true);
          setBoard(null);
          setLoadError(null);
          return;
        }
        setLoadError(errorMessage(caught, t("workspace.loops.loadFailed")));
      } finally {
        if (mine === askedRef.current) setLoading(false);
      }
    },
    [actions, available, errorMessage, t],
  );

  const loadBoard = useCallback(() => loadBoardFor(serverId, currentSpaceId), [currentSpaceId, loadBoardFor, serverId]);

  const poller = useForegroundPoll({
    enabled: live && forkHost && !unsupported,
    intervalMs: POLL_INTERVALS_MS.loops,
    run: loadBoard,
    tag: "business-loops",
    key: `${serverId}\n${currentSpaceId}`,
    requireFocus: true,
  });

  // Reset board when server or space changes; useForegroundPoll handles the fetch.
  useEffect(() => {
    void serverId;
    void currentSpaceId;
    askedRef.current += 1;
    setBoard(null);
    setSelectedItemId(null);
    setSelectedStageId(null);
    setFieldDrafts({});
    setLoopEditorMode("closed");
    setLoopEditorError(null);
    setLoadError(null);
    setUnsupported(false);
    setActionError(null);
    setLoading(true);
  }, [currentSpaceId, serverId]);

  useEffect(() => {
    if (!available) setLoading(false);
  }, [available]);

  useEffect(() => {
    if (params.loopId) {
      setSelectedLoopId(params.loopId);
      setSelectedStageId(null);
    }
  }, [params.loopId]);

  const onRefresh = useCallback(async () => {
    if (!available) return;
    setRefreshing(true);
    try {
      await loadBoard();
    } finally {
      setRefreshing(false);
    }
  }, [available, loadBoard]);

  const runAction = useCallback(
    async (
      action: WorkspaceLoopAction,
      onError?: (message: string) => void,
    ): Promise<WorkspaceLoopActionResult | null> => {
      setBusy(true);
      setActionError(null);
      setItemError(null);
      const mine = ++askedRef.current;
      try {
        const result = await actions.channelsApi(serverId).workspaceLoopAction(action);
        if (mine === askedRef.current && result.spaceId === currentSpaceRef.current) {
          setBoard(result);
        }
        setBlockedReasons(result.blocked ?? []);
        if (result.blocked?.length && action.kind === "move-item") {
          setBlockedTargetStageId(action.toStageId);
        } else {
          setBlockedTargetStageId(null);
        }
        if (
          action.kind === "decide" ||
          action.kind === "create-loop" ||
          action.kind === "update-loop" ||
          action.kind === "delete-loop" ||
          action.kind === "move-item" ||
          action.kind === "remove-item"
        ) {
          void refreshDecisionQueue(serverId);
        }
        if (action.kind === "create-loop" || action.kind === "update-loop" || action.kind === "delete-loop") {
          void loadBoard();
        }
        return result;
      } catch (caught: unknown) {
        const message = errorMessage(caught, t("workspace.loops.failed"));
        if (onError) onError(message);
        else if (selectedItemId) setItemError(message);
        else setActionError(message);
        void loadBoard();
        return null;
      } finally {
        setBusy(false);
      }
    },
    [actions, errorMessage, loadBoard, selectedItemId, serverId, t],
  );

  const loops = board?.loops ?? [];
  const activeLoop: Loop | null = useMemo(
    () => loops.find((candidate) => candidate.id === selectedLoopId) ?? loops[0] ?? null,
    [loops, selectedLoopId],
  );

  const loopItems = useMemo(
    () => (board?.items ?? []).filter((entry) => entry.loopId === activeLoop?.id),
    [activeLoop?.id, board?.items],
  );

  const pendingDecisions = useMemo(
    () =>
      (board?.decisions ?? []).filter(
        (decision) => decision.status === "pending" && decision.loopId === activeLoop?.id,
      ),
    [activeLoop?.id, board?.decisions],
  );

  const activeStage: LoopStage | null = useMemo(() => {
    if (!activeLoop || activeLoop.stages.length === 0) return null;
    return activeLoop.stages.find((stage) => stage.id === selectedStageId) ?? activeLoop.stages[0] ?? null;
  }, [activeLoop, selectedStageId]);

  const stageItems = useMemo(
    () => (activeStage ? loopItems.filter((entry) => entry.stageId === activeStage.id) : []),
    [activeStage, loopItems],
  );

  const openedItem = useMemo(
    () => (selectedItemId ? (loopItems.find((entry) => entry.id === selectedItemId) ?? null) : null),
    [loopItems, selectedItemId],
  );

  const openItemDetail = useCallback((itemId: string) => {
    void haptics.impact("soft");
    setBlockedReasons([]);
    setBlockedTargetStageId(null);
    setItemError(null);
    setSelectedItemId(itemId);
  }, []);

  const closeItemDetail = useCallback(
    (force = false) => {
      const activeItemId = selectedItemId;
      const hasDraft = Boolean(activeItemId && Object.keys(fieldDrafts[activeItemId] ?? {}).length > 0);
      if (!force && hasDraft) {
        Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
          { text: t("common.unsaved.keepEditing"), style: "cancel" },
          {
            text: t("common.unsaved.discard"),
            style: "destructive",
            onPress: () => closeItemDetail(true),
          },
        ]);
        return;
      }
      if (activeItemId) {
        setFieldDrafts((current) => {
          if (!(activeItemId in current)) return current;
          const next = { ...current };
          delete next[activeItemId];
          return next;
        });
      }
      setSelectedItemId(null);
      setBlockedReasons([]);
      setBlockedTargetStageId(null);
      setItemError(null);
    },
    [fieldDrafts, selectedItemId, t],
  );

  const openAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      navigateToAgentChat(agentId);
    },
    [actions.spacesStore, serverId],
  );

  const modalNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (modalNavTimerRef.current !== null) {
        clearTimeout(modalNavTimerRef.current);
        modalNavTimerRef.current = null;
      }
    };
  }, []);

  const openAgentChatAfterModal = useCallback(
    (agentId: string) => {
      if (modalNavTimerRef.current !== null) clearTimeout(modalNavTimerRef.current);
      modalNavTimerRef.current = setTimeout(() => {
        modalNavTimerRef.current = null;
        openAgentChat(agentId);
      }, 320);
    },
    [openAgentChat],
  );

  const createFromTemplate = useCallback(
    async (templateId: string) => {
      if (!board) return;
      void haptics.impact("medium");
      setTemplateError(null);
      const result = await runAction({ kind: "create-loop", spaceId: board.spaceId, templateId }, setTemplateError);
      if (!result) return;
      void haptics.notification("success");
      setTemplateModalOpen(false);
      setTemplateError(null);
      closeItemDetail();
      if (result.createdId) {
        setSelectedLoopId(result.createdId);
        setSelectedStageId(null);
      }
    },
    [board, closeItemDetail, runAction],
  );

  const openNewBlankLoop = useCallback(() => {
    void haptics.impact("soft");
    setTemplateError(null);
    setTemplateModalOpen(false);
    setLoopEditorError(null);
    setLoopEditorMode("new");
  }, []);

  const openEditLoop = useCallback(() => {
    if (!activeLoop) return;
    void haptics.impact("soft");
    setLoopEditorError(null);
    setLoopEditorMode("edit");
  }, [activeLoop]);

  const closeLoopEditor = useCallback(() => {
    if (busy) return;
    setLoopEditorMode("closed");
    setLoopEditorError(null);
  }, [busy]);

  const saveLoopDefinition = useCallback(
    async (definition: LoopDefinition) => {
      if (busy) return;
      setLoopEditorError(null);
      if (loopEditorMode === "new") {
        const spaceId = board?.spaceId ?? currentSpaceId;
        const result = await runAction({ kind: "create-loop", spaceId, definition }, setLoopEditorError);
        if (!result) return;
        void haptics.notification("success");
        setLoopEditorMode("closed");
        setLoopEditorError(null);
        closeItemDetail();
        if (result.createdId) {
          setSelectedLoopId(result.createdId);
          setSelectedStageId(null);
        }
        return;
      }
      if (loopEditorMode === "edit" && activeLoop) {
        const result = await runAction({ kind: "update-loop", loopId: activeLoop.id, definition }, setLoopEditorError);
        if (!result) return;
        void haptics.notification("success");
        setLoopEditorMode("closed");
        setLoopEditorError(null);
      }
    },
    [activeLoop, board?.spaceId, busy, closeItemDetail, currentSpaceId, loopEditorMode, runAction],
  );

  const deleteLoop = useCallback(
    async (loopId: string) => {
      if (busy) return;
      setLoopEditorError(null);
      const result = await runAction({ kind: "delete-loop", loopId }, setLoopEditorError);
      if (!result) return;
      void haptics.notification("success");
      setLoopEditorMode("closed");
      setLoopEditorError(null);
      closeItemDetail(true);
      setSelectedStageId(null);
      setSelectedLoopId(result.loops[0]?.id ?? null);
    },
    [busy, closeItemDetail, runAction],
  );

  const submitAddItem = useCallback(async () => {
    const trimmed = newItemTitle.trim();
    if (!activeLoop || !trimmed || busy) return;
    setAddItemError(null);
    const result = await runAction(
      {
        kind: "save-item",
        loopId: activeLoop.id,
        title: trimmed,
        ...(activeStage ? { stageId: activeStage.id } : {}),
      },
      setAddItemError,
    );
    if (!result) return;
    void haptics.notification("success");
    setAddItemOpen(false);
    setNewItemTitle("");
    if (result.createdId) openItemDetail(result.createdId);
  }, [activeLoop, activeStage, busy, newItemTitle, openItemDetail, runAction]);

  const screenFocused = useIsFocused();
  const appForeground = useAppForeground();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!screenFocused || !appForeground) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [appForeground, screenFocused]);
  const cardFields = useMemo(() => activeLoop?.fields.filter((field) => field.card) ?? [], [activeLoop]);

  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: t("workspace.view.loops") }} />
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        {/* Space bar + top actions */}
        <View className="flex-row items-center justify-between gap-2">
          {spaces.available && currentSpaceName ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.spaces.label")}
              onPress={() => {
                void haptics.impact("soft");
                pushGuarded("/space-switcher");
              }}
              className="min-w-0 shrink flex-row items-center gap-1.5 rounded-full bg-grouped px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <FolderKanban size={14} color={muted} strokeWidth={2} />
              <Typography.Paragraph weight="medium" numberOfLines={1} className="shrink" style={typeScale.caption}>
                {currentSpaceName}
              </Typography.Paragraph>
            </Pressable>
          ) : (
            <View />
          )}

          {canEdit && available && !unsupported ? (
            <Button
              size="sm"
              variant="primary"
              className="shrink-0"
              onPress={() => {
                void haptics.impact("soft");
                setTemplateError(null);
                setTemplateModalOpen(true);
              }}
            >
              <Plus size={14} color={accentFgColor} strokeWidth={2} />
              <Button.Label>{t("workspace.loops.new")}</Button.Label>
            </Button>
          ) : null}
        </View>

        {actionError ? (
          <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text" style={typeScale.small}>
            {actionError}
          </Typography.Paragraph>
        ) : null}

        {!server ? (
          <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
        ) : !online ? (
          <View className="rounded-grouped bg-grouped px-4 py-6">
            <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
              {t("mobile.browser.status.offline")}
            </Typography.Paragraph>
          </View>
        ) : !forkHost || unsupported ? (
          <View className="rounded-grouped bg-grouped px-4 py-6">
            <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
              {t("error.team.workspaceUnsupported")}
            </Typography.Paragraph>
          </View>
        ) : loading && !board ? (
          <SettingsNote>{t("common.loading")}</SettingsNote>
        ) : loadError && !board ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6">
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.preview}>
              {loadError}
            </Typography.Paragraph>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                setLoadError(null);
                setLoading(true);
                void poller.trigger();
              }}
            >
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : loops.length === 0 ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-8">
            <FolderKanban size={28} color={muted} strokeWidth={1.8} />
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {t("workspace.loops.empty")}
            </Typography.Paragraph>
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
              {t("workspace.loops.emptyHint")}
            </Typography.Paragraph>
            {canEdit ? (
              <Button
                size="sm"
                variant="primary"
                onPress={() => {
                  void haptics.impact("soft");
                  setTemplateError(null);
                  setTemplateModalOpen(true);
                }}
              >
                <Plus size={14} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{t("workspace.loops.new")}</Button.Label>
              </Button>
            ) : null}
          </View>
        ) : activeLoop ? (
          <>
            {/* Loop selector pill bar */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
              {loops.map((entry) => {
                const selected = entry.id === activeLoop.id;
                const hasPending = (board?.decisions ?? []).some(
                  (decision) => decision.loopId === entry.id && decision.status === "pending",
                );
                return (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      void haptics.selection();
                      setSelectedLoopId(entry.id);
                      setSelectedStageId(null);
                      setSelectedItemId(null);
                    }}
                    className={
                      selected
                        ? "flex-row items-center gap-1.5 rounded-full bg-accent px-3.5 py-2"
                        : "flex-row items-center gap-1.5 rounded-full bg-grouped px-3.5 py-2"
                    }
                    style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                  >
                    <Typography.Paragraph
                      weight={selected ? "semibold" : "medium"}
                      className={selected ? "text-accent-foreground" : "text-foreground"}
                      style={typeScale.caption}
                    >
                      {entry.name}
                    </Typography.Paragraph>
                    {hasPending ? (
                      <View
                        className="size-2 rounded-full"
                        style={{ backgroundColor: selected ? accentFgColor : warning }}
                      />
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Pending Loop Decisions */}
            {pendingDecisions.length > 0 ? (
              <View className="gap-3">
                <Typography.Heading type="h4" className="px-1">
                  {t("workspace.loops.decisions")}
                </Typography.Heading>
                {pendingDecisions.map((decision) => {
                  const requester = decision.requestedBy ? agentsById.get(decision.requestedBy) : undefined;
                  return (
                    <LoopDecisionCard
                      key={decision.id}
                      decision={decision}
                      requester={requester}
                      canEdit={canEdit}
                      busy={busy}
                      highlighted={decision.id === params.decisionId}
                      warningColor={warning}
                      onOpenItem={() => openItemDetail(decision.itemId)}
                      onOpenRequester={requester ? () => openAgentChat(requester.id) : undefined}
                      onDecide={(approve, note) => {
                        void haptics.impact("medium");
                        void runAction({
                          kind: "decide",
                          decisionId: decision.id,
                          approve,
                          ...(note ? { note } : {}),
                        });
                      }}
                    />
                  );
                })}
              </View>
            ) : null}

            {/* Simplified Phone Board: One Stage at a Time */}
            <View className="gap-3">
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
                {activeLoop.stages.map((stage) => {
                  const selected = stage.id === activeStage?.id;
                  const count = loopItems.filter((entry) => entry.stageId === stage.id).length;
                  return (
                    <Pressable
                      key={stage.id}
                      accessibilityRole="tab"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        void haptics.selection();
                        setSelectedStageId(stage.id);
                      }}
                      className={
                        selected
                          ? "flex-row items-center gap-1.5 rounded-grouped bg-foreground px-3.5 py-2"
                          : "flex-row items-center gap-1.5 rounded-grouped bg-grouped px-3.5 py-2"
                      }
                      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                    >
                      {stage.gate ? (
                        <GateGlyph kind={stage.gate.kind} color={selected ? bgColor : warning} size={13} />
                      ) : null}
                      <Typography.Paragraph
                        weight={selected ? "semibold" : "medium"}
                        className={selected ? "text-background" : "text-foreground"}
                        style={typeScale.caption}
                      >
                        {stage.name}
                      </Typography.Paragraph>
                      <Typography.Paragraph
                        className={selected ? "text-background opacity-75" : "text-muted"}
                        style={typeScale.small}
                      >
                        {format.number(count)}
                      </Typography.Paragraph>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {/* Selected Stage Header */}
              {activeStage ? (
                <View className="gap-3">
                  <View className="gap-1.5 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1 flex-row items-center gap-2">
                        {activeStage.gate ? <GateGlyph kind={activeStage.gate.kind} color={warning} size={15} /> : null}
                        <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                          {activeStage.name}
                        </Typography.Paragraph>
                      </View>
                      {canEdit ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onPress={() => {
                            void haptics.impact("soft");
                            setAddItemError(null);
                            setNewItemTitle("");
                            setAddItemOpen(true);
                          }}
                        >
                          <Plus size={14} color={fgColor} strokeWidth={2} />
                          <Button.Label>{t("workspace.loops.addItem")}</Button.Label>
                        </Button>
                      ) : null}
                    </View>
                    {activeStage.description ? (
                      <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                        {activeStage.description}
                      </Typography.Paragraph>
                    ) : null}
                    <View className="flex-row flex-wrap items-center gap-2">
                      {(() => {
                        const stageOwnerAgent = activeStage.ownerAgentId
                          ? agentsById.get(activeStage.ownerAgentId)
                          : undefined;
                        if (stageOwnerAgent) {
                          return (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={t("mobile.workspace.needsYou.openChat", {
                                name: stageOwnerAgent.name,
                              })}
                              onPress={() => openAgentChat(stageOwnerAgent.id)}
                              className="flex-row items-center gap-1.5"
                              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                            >
                              <BloubAvatarThumbnail
                                agentId={stageOwnerAgent.id}
                                serverId={serverId}
                                hue={stageOwnerAgent.avatarHue}
                                seed={stageOwnerAgent.avatarSeed}
                                size={18}
                              />
                              <Typography.Paragraph
                                weight="medium"
                                className="text-accent-text"
                                style={typeScale.small}
                              >
                                {stageOwnerAgent.name}
                              </Typography.Paragraph>
                            </Pressable>
                          );
                        }
                        if (activeStage.ownerRole) {
                          return (
                            <Typography.Paragraph className="text-muted" style={typeScale.small}>
                              {activeStage.ownerRole}
                            </Typography.Paragraph>
                          );
                        }
                        return null;
                      })()}
                      {activeStage.gate ? (
                        <Typography.Paragraph className="text-warning-text" style={typeScale.small}>
                          {t(GATE_LABEL[activeStage.gate.kind])}
                        </Typography.Paragraph>
                      ) : null}
                      {activeStage.slaDays !== undefined ? (
                        <Typography.Paragraph className="text-muted" style={typeScale.small}>
                          {t("workspace.loops.days", { count: activeStage.slaDays })}
                        </Typography.Paragraph>
                      ) : null}
                      {activeStage.outcome ? (
                        <Typography.Paragraph className="text-muted" style={typeScale.small}>
                          {t(OUTCOME_LABEL[activeStage.outcome])}
                        </Typography.Paragraph>
                      ) : null}
                    </View>
                  </View>

                  {/* Stage Items List */}
                  {stageItems.length === 0 ? (
                    <View className="rounded-grouped bg-grouped px-4 py-6">
                      <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                        {t("workspace.view.noMatch")}
                      </Typography.Paragraph>
                    </View>
                  ) : (
                    <View className="gap-2.5">
                      {stageItems.map((entry) => {
                        const owner = entry.ownerAgentId ? agentsById.get(entry.ownerAgentId) : undefined;
                        const late = loopItemLate(activeStage, entry, now);
                        return (
                          <Pressable
                            key={entry.id}
                            accessibilityRole="button"
                            onPress={() => openItemDetail(entry.id)}
                            className="gap-2 rounded-grouped bg-grouped p-3.5"
                            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, borderCurve: "continuous" })}
                          >
                            <View className="flex-row items-center justify-between gap-2">
                              <Typography.Paragraph
                                weight="semibold"
                                numberOfLines={2}
                                className="min-w-0 flex-1"
                                style={typeScale.body}
                              >
                                {entry.title}
                              </Typography.Paragraph>
                              {owner ? (
                                <BloubAvatarThumbnail
                                  agentId={owner.id}
                                  serverId={owner.serverId}
                                  hue={owner.avatarHue}
                                  seed={owner.avatarSeed}
                                  size={24}
                                />
                              ) : null}
                            </View>

                            {cardFields.length > 0 ? (
                              <View className="flex-row flex-wrap gap-x-3 gap-y-1">
                                {cardFields.map((field) => {
                                  const formatted = formatFieldValue(field, entry.values[field.key], format);
                                  if (!formatted) return null;
                                  return (
                                    <Typography.Paragraph
                                      key={field.key}
                                      className="text-muted"
                                      style={typeScale.small}
                                    >
                                      {`${field.label}: `}
                                      <Typography.Paragraph
                                        weight="medium"
                                        className="text-foreground"
                                        style={typeScale.small}
                                      >
                                        {formatted}
                                      </Typography.Paragraph>
                                    </Typography.Paragraph>
                                  );
                                })}
                              </View>
                            ) : null}

                            {entry.pendingDecisionId || late ? (
                              <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
                                {entry.pendingDecisionId ? (
                                  <View className="flex-row items-center gap-1 rounded-full bg-control px-2.5 py-0.5">
                                    <Lock size={11} color={warning} strokeWidth={2} />
                                    <Typography.Paragraph className="text-warning-text" style={typeScale.small}>
                                      {t("workspace.loops.waiting")}
                                    </Typography.Paragraph>
                                  </View>
                                ) : null}
                                {late ? (
                                  <View className="flex-row items-center gap-1 rounded-full bg-control px-2.5 py-0.5">
                                    <Clock size={11} color={dangerTextColor} strokeWidth={2} />
                                    <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                                      {t("workspace.loops.late")}
                                    </Typography.Paragraph>
                                  </View>
                                ) : null}
                              </View>
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                </View>
              ) : null}
            </View>

            {/* Loop Rules & Settings Summary */}
            <SettingsSection title={t("workspace.loops.editor.stages")}>
              <SettingsRow
                disclosure={false}
                expanded={showRules}
                supportingText={activeLoop.description ?? activeLoop.stages.map((stage) => stage.name).join(" → ")}
                onPress={() => setShowRules((current) => !current)}
              >
                <Typography.Paragraph weight="medium">{activeLoop.name}</Typography.Paragraph>
              </SettingsRow>
              {showRules
                ? activeLoop.stages.map((stage) => {
                    const stageOwnerAgent = stage.ownerAgentId ? agentsById.get(stage.ownerAgentId) : undefined;
                    const stageOwner = stageOwnerAgent?.name ?? stage.ownerRole;
                    const parts = [
                      stageOwner,
                      stage.gate ? `${t("workspace.loops.editor.gate")}: ${t(GATE_LABEL[stage.gate.kind])}` : null,
                      stage.slaDays !== undefined ? t("workspace.loops.days", { count: stage.slaDays }) : null,
                      stage.checklist?.length
                        ? `${t("workspace.loops.editor.checklist")}: ${format.number(stage.checklist.length)}`
                        : null,
                      stage.exitMetrics?.length
                        ? stage.exitMetrics
                            .map((rule) => {
                              const label =
                                activeLoop.fields.find((field) => field.key === rule.field)?.label ?? rule.field;
                              return `${label} ${rule.op} ${rule.value}`;
                            })
                            .join(", ")
                        : null,
                      stage.outcome ? t(OUTCOME_LABEL[stage.outcome]) : null,
                    ].filter(Boolean);
                    return (
                      <SettingsRow
                        key={stage.id}
                        disclosure={Boolean(stageOwnerAgent)}
                        supportingText={parts.join(" · ") || undefined}
                        onPress={stageOwnerAgent ? () => openAgentChat(stageOwnerAgent.id) : undefined}
                      >
                        <Typography.Paragraph>{stage.name}</Typography.Paragraph>
                      </SettingsRow>
                    );
                  })
                : null}
              {canEdit ? (
                <SettingsRow
                  leading={<Pencil size={17} color={muted} strokeWidth={1.8} />}
                  disabled={busy}
                  onPress={openEditLoop}
                >
                  <Typography.Paragraph className="text-accent-text">{t("workspace.loops.edit")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
              {leadAgent ? (
                <SettingsRow
                  leading={<MessageSquare size={17} color={muted} strokeWidth={1.8} />}
                  onPress={() => openAgentChat(leadAgent.id)}
                >
                  <Typography.Paragraph className="text-accent-text">
                    {t("workspace.loops.askLead")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          </>
        ) : null}
      </ScrollView>

      {/* Item Detail Modal */}
      <Modal
        visible={openedItem !== null && activeLoop !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => closeItemDetail()}
      >
        {openedItem && activeLoop ? (
          <LoopItemDetailModal
            loop={activeLoop}
            item={openedItem}
            pendingDecision={
              (board?.decisions ?? []).find(
                (decision) =>
                  decision.status === "pending" &&
                  (decision.id === openedItem.pendingDecisionId || decision.itemId === openedItem.id),
              ) ?? null
            }
            serverId={serverId}
            spaceAgents={spaceAgents}
            agentsById={agentsById}
            experiments={(board?.experiments ?? []).filter((experiment) => experiment.itemId === openedItem.id)}
            events={(board?.events ?? []).filter((event) => event.itemId === openedItem.id)}
            draft={fieldDrafts[openedItem.id] ?? {}}
            canEdit={canEdit}
            busy={busy}
            dark={isDarkTheme(theme)}
            error={itemError}
            blocked={blockedReasons}
            blockedTargetStageId={blockedTargetStageId}
            warningColor={warning}
            successTextColor={successTextColor}
            dangerTextColor={dangerTextColor}
            mutedColor={muted}
            accentForegroundColor={accentFgColor}
            onDraft={(nextDraft) => setFieldDrafts((current) => ({ ...current, [openedItem.id]: nextDraft }))}
            onAction={runAction}
            onOpenAgent={(agentId) => {
              closeItemDetail(true);
              openAgentChatAfterModal(agentId);
            }}
            onClose={(force) => closeItemDetail(force)}
          />
        ) : null}
      </Modal>

      {/* Add Item Modal */}
      <Modal
        visible={addItemOpen}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!busy) setAddItemOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => setAddItemOpen(false)}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
            <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
              {t("workspace.loops.addItem")}
            </Typography.Paragraph>
            <Button
              variant="primary"
              size="sm"
              isDisabled={busy || newItemTitle.trim() === ""}
              onPress={() => void submitAddItem()}
            >
              <Button.Label>{busy ? t("common.saving") : t("workspace.loops.addItem")}</Button.Label>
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
              label={t("workspace.loops.itemTitle")}
              isRequired
              value={newItemTitle}
              editable={!busy}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => void submitAddItem()}
              onChangeText={(value) => {
                setNewItemTitle(value);
                setAddItemError(null);
              }}
            />
            {addItemError ? (
              <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text" style={typeScale.small}>
                {addItemError}
              </Typography.Paragraph>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* Create From Template Modal */}
      <Modal
        visible={templateModalOpen}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!busy) {
            setTemplateError(null);
            setTemplateModalOpen(false);
          }
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <Button
              variant="ghost"
              size="sm"
              isDisabled={busy}
              onPress={() => {
                setTemplateError(null);
                setTemplateModalOpen(false);
              }}
            >
              <Button.Label>{t("common.close")}</Button.Label>
            </Button>
            <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
              {t("workspace.loops.new")}
            </Typography.Paragraph>
            <View className="w-14" />
          </View>
          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-4 py-4"
            contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
          >
            {templateError ? (
              <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text" style={typeScale.small}>
                {templateError}
              </Typography.Paragraph>
            ) : null}

            <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.caption}>
              {t("workspace.loops.newHint")}
            </Typography.Paragraph>

            <View className="flex-row flex-wrap gap-2">
              <Button variant="primary" size="sm" isDisabled={busy} onPress={openNewBlankLoop}>
                <Plus size={15} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{t("workspace.loops.blank")}</Button.Label>
              </Button>
              {leadAgent ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    setTemplateModalOpen(false);
                    openAgentChatAfterModal(leadAgent.id);
                  }}
                >
                  <MessageSquare size={15} color={fgColor} strokeWidth={2} />
                  <Button.Label>{t("workspace.loops.askLead")}</Button.Label>
                </Button>
              ) : null}
            </View>

            {(board?.templates ?? []).length === 0 ? (
              <View className="rounded-grouped bg-grouped px-4 py-5">
                <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                  {t("workspace.loops.noTemplates")}
                </Typography.Paragraph>
              </View>
            ) : (
              <View className="gap-3">
                {(board?.templates ?? []).map((template) => (
                  <Pressable
                    key={template.id}
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void createFromTemplate(template.id)}
                    className="gap-1.5 rounded-grouped bg-grouped p-4"
                    style={({ pressed }) => ({ opacity: busy ? 0.5 : pressed ? 0.7 : 1, borderCurve: "continuous" })}
                  >
                    <Typography.Paragraph weight="semibold" style={typeScale.body}>
                      {template.name}
                    </Typography.Paragraph>
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                      {template.description}
                    </Typography.Paragraph>
                    <Typography.Paragraph className="pt-0.5 text-muted" style={typeScale.caption}>
                      {template.stageNames.join(" → ")}
                    </Typography.Paragraph>
                  </Pressable>
                ))}
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* Loop Create / Edit Modal */}
      <Modal
        visible={loopEditorMode !== "closed" && (loopEditorMode === "new" || activeLoop !== null)}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={closeLoopEditor}
      >
        {loopEditorMode !== "closed" && (loopEditorMode === "new" || activeLoop !== null) ? (
          <LoopEditorModal
            key={loopEditorMode === "new" ? "new" : (activeLoop?.id ?? "edit")}
            loop={loopEditorMode === "edit" ? activeLoop : null}
            spaceAgents={spaceAgents}
            agentsById={agentsById}
            busy={busy}
            dark={isDarkTheme(theme)}
            error={loopEditorError}
            foregroundColor={fgColor}
            backgroundColor={bgColor}
            mutedColor={muted}
            warningColor={warning}
            dangerTextColor={dangerTextColor}
            accentForegroundColor={accentFgColor}
            onClearError={() => setLoopEditorError(null)}
            onSave={(definition) => void saveLoopDefinition(definition)}
            onDelete={
              loopEditorMode === "edit" && activeLoop
                ? () => {
                    void deleteLoop(activeLoop.id);
                  }
                : undefined
            }
            onClose={closeLoopEditor}
          />
        ) : null}
      </Modal>
    </View>
  );
}

function LoopDecisionCard({
  decision,
  requester,
  canEdit,
  busy,
  highlighted,
  warningColor,
  onOpenItem,
  onOpenRequester,
  onDecide,
}: {
  decision: LoopDecision;
  requester: MobileAgent | undefined;
  canEdit: boolean;
  busy: boolean;
  highlighted: boolean;
  warningColor: string;
  onOpenItem: () => void;
  onOpenRequester?: (() => void) | undefined;
  onDecide: (approve: boolean, note: string) => void;
}) {
  const { t, format } = useText();
  const [note, setNote] = useState("");
  const isQuestion = decision.subject === "question";

  return (
    <View
      className={
        highlighted
          ? "gap-3 rounded-grouped border border-warning bg-grouped p-3.5"
          : "gap-3 rounded-grouped bg-grouped p-3.5"
      }
      style={{ borderCurve: "continuous" }}
    >
      <View className="gap-1">
        <Pressable
          accessibilityRole="button"
          onPress={onOpenItem}
          className="flex-row items-start gap-2.5"
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <View className="pt-0.5">
            <GateGlyph kind={decision.kind} color={warningColor} size={16} />
          </View>
          <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={typeScale.body}>
            {decision.title}
          </Typography.Paragraph>
          {decision.amountUsd !== undefined ? (
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {format.currencyUsd(decision.amountUsd)}
            </Typography.Paragraph>
          ) : null}
        </Pressable>

        <View className="flex-row flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-6">
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {t(isQuestion ? "workspace.loops.question" : GATE_LABEL[decision.kind])}
          </Typography.Paragraph>
          {requester ? (
            <>
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                ·
              </Typography.Paragraph>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: requester.name })}
                disabled={!onOpenRequester}
                onPress={onOpenRequester}
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.small}>
                  {requester.name}
                </Typography.Paragraph>
              </Pressable>
            </>
          ) : null}
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {`· ${format.date(decision.createdAt, { dateStyle: "medium", timeStyle: "short" })}`}
          </Typography.Paragraph>
        </View>
      </View>

      {decision.detail ? (
        <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
          {decision.detail}
        </Typography.Paragraph>
      ) : null}

      {canEdit ? (
        <View className="gap-2.5">
          <SheetFormField
            label={t(isQuestion ? "workspace.loops.answerPlaceholder" : "workspace.loops.notePlaceholder")}
            hideLabel
            placeholder={t(isQuestion ? "workspace.loops.answerPlaceholder" : "workspace.loops.notePlaceholder")}
            value={note}
            editable={!busy}
            onChangeText={setNote}
          />
          {isQuestion ? (
            <Button
              size="sm"
              variant="primary"
              isDisabled={busy || note.trim() === ""}
              onPress={() => onDecide(true, note.trim())}
            >
              <Button.Label>{t("workspace.loops.answer")}</Button.Label>
            </Button>
          ) : (
            <View className="flex-row gap-2.5">
              <Button
                className="flex-1"
                size="sm"
                variant="secondary"
                isDisabled={busy}
                onPress={() => onDecide(false, note.trim())}
              >
                <Button.Label>{t("workspace.loops.reject")}</Button.Label>
              </Button>
              <Button
                className="flex-1"
                size="sm"
                variant="primary"
                isDisabled={busy}
                onPress={() => onDecide(true, note.trim())}
              >
                <Button.Label>{t("workspace.loops.approve")}</Button.Label>
              </Button>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

function LoopItemDetailModal({
  loop,
  item,
  pendingDecision,
  serverId,
  spaceAgents,
  agentsById,
  experiments,
  events,
  draft,
  canEdit,
  busy,
  dark,
  error,
  blocked,
  blockedTargetStageId,
  warningColor,
  successTextColor,
  dangerTextColor,
  mutedColor,
  accentForegroundColor,
  onDraft,
  onAction,
  onOpenAgent,
  onClose,
}: {
  loop: Loop;
  item: LoopItem;
  pendingDecision: LoopDecision | null;
  serverId: string;
  spaceAgents: readonly MobileAgent[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  experiments: readonly LoopExperiment[];
  events: readonly LoopEvent[];
  draft: Readonly<Record<string, string>>;
  canEdit: boolean;
  busy: boolean;
  dark: boolean;
  error: string | null;
  blocked: readonly string[];
  blockedTargetStageId: string | null;
  warningColor: string;
  successTextColor: string;
  dangerTextColor: string;
  mutedColor: string;
  accentForegroundColor: string;
  onDraft: (next: Record<string, string>) => void;
  onAction: (action: WorkspaceLoopAction) => Promise<WorkspaceLoopActionResult | null>;
  onOpenAgent: (agentId: string) => void;
  onClose: (force?: boolean) => void;
}) {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const [moveNote, setMoveNote] = useState("");
  const [invalidNumberFields, setInvalidNumberFields] = useState<string[]>([]);

  const stage = loop.stages.find((candidate) => candidate.id === item.stageId);
  const nextStages = stage ? loopNextStages(loop, stage) : [];
  const nextStageIds = new Set(nextStages.map((candidate) => candidate.id));
  const currentIndex = loop.stages.findIndex((candidate) => candidate.id === item.stageId);
  const earlierStages = loop.stages
    .slice(0, Math.max(currentIndex, 0))
    .filter((candidate) => !candidate.outcome && !nextStageIds.has(candidate.id));
  const stageName = (id: string | undefined) => loop.stages.find((candidate) => candidate.id === id)?.name ?? id ?? "";
  const forceTarget =
    (blockedTargetStageId ? loop.stages.find((candidate) => candidate.id === blockedTargetStageId) : undefined) ??
    nextStages[0];
  const hasDraftChanges = Object.keys(draft).length > 0;

  const saveFields = () => {
    const values: Record<string, LoopValue | null> = {};
    const bad: string[] = [];
    for (const [key, rawText] of Object.entries(draft)) {
      const field = loop.fields.find((candidate) => candidate.key === key);
      const trimmed = rawText.trim();
      const numeric = field && field.type !== "text" && field.type !== "url" && field.type !== "date";
      const parsed = numeric && trimmed !== "" ? parseLoopNumber(trimmed) : null;
      if (numeric && trimmed !== "" && parsed === null) bad.push(field.label);
      values[key] = trimmed === "" ? null : (parsed ?? trimmed);
    }
    setInvalidNumberFields(bad);
    if (bad.length > 0) return;
    void haptics.impact("soft");
    void onAction({ kind: "save-item", loopId: loop.id, itemId: item.id, values }).then((result) => {
      if (result) {
        void haptics.notification("success");
        onDraft({});
      }
    });
  };

  const moveItem = (toStageId: string, force = false) => {
    void haptics.impact("medium");
    const note = moveNote.trim();
    void onAction({
      kind: "move-item",
      itemId: item.id,
      toStageId,
      ...(note ? { note } : {}),
      ...(force ? { force: true } : {}),
    }).then((result) => {
      if (result && !result.blocked?.length) {
        void haptics.notification("success");
        setMoveNote("");
      }
    });
  };

  const confirmRemoveItem = () => {
    void haptics.notification("warning");
    Alert.alert(t("workspace.loops.removeItem"), item.title, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.delete"),
        style: "destructive",
        onPress: () => {
          void onAction({ kind: "remove-item", itemId: item.id }).then((result) => {
            if (result) onClose(true);
          });
        },
      },
    ]);
  };

  return (
    <KeyboardAvoidingView
      behavior={isIOS ? "padding" : "height"}
      className="flex-1 bg-sheet"
      style={{ paddingTop: isIOS ? 0 : insets.top }}
    >
      <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
        <View className="min-w-0 flex-1 pr-3">
          <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.barTitle}>
            {item.title}
          </Typography.Paragraph>
          {stage ? (
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {stage.name}
            </Typography.Paragraph>
          ) : null}
        </View>
        <Button variant="ghost" size="sm" onPress={() => onClose()}>
          <Button.Label>{t("common.close")}</Button.Label>
        </Button>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-5 px-4 py-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text" style={typeScale.small}>
            {error}
          </Typography.Paragraph>
        ) : null}

        {pendingDecision ? (
          <View className="gap-2">
            <Typography.Heading type="h4" className="px-1">
              {t("workspace.loops.decisions")}
            </Typography.Heading>
            <LoopDecisionCard
              decision={pendingDecision}
              requester={pendingDecision.requestedBy ? agentsById.get(pendingDecision.requestedBy) : undefined}
              canEdit={canEdit}
              busy={busy}
              highlighted
              warningColor={warningColor}
              onOpenItem={() => undefined}
              onOpenRequester={
                pendingDecision.requestedBy && agentsById.has(pendingDecision.requestedBy)
                  ? () => {
                      const requesterId = pendingDecision.requestedBy;
                      if (requesterId) onOpenAgent(requesterId);
                    }
                  : undefined
              }
              onDecide={(approve, note) => {
                void haptics.impact("medium");
                void onAction({
                  kind: "decide",
                  decisionId: pendingDecision.id,
                  approve,
                  ...(note ? { note } : {}),
                });
              }}
            />
          </View>
        ) : item.pendingDecisionId ? (
          <View
            className="gap-1 rounded-grouped border border-warning bg-grouped p-3.5"
            style={{ borderCurve: "continuous" }}
          >
            <Typography.Paragraph weight="semibold" className="text-warning-text" style={typeScale.small}>
              {t("workspace.loops.decisions")}
            </Typography.Paragraph>
          </View>
        ) : null}

        {/* Owner picker */}
        {canEdit ? (
          <SettingsSection>
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={item.ownerAgentId ?? NONE_OWNER}
                  options={[
                    { value: NONE_OWNER, label: t("workspace.loops.noOwner") },
                    ...spaceAgents.map((agent) => ({ value: agent.id, label: agent.name })),
                  ]}
                  enabled={!busy}
                  dark={dark}
                  label={t("workspace.loops.owner")}
                  onChange={(ownerAgentId) => {
                    void haptics.selection();
                    void onAction({
                      kind: "save-item",
                      loopId: loop.id,
                      itemId: item.id,
                      ownerAgentId: ownerAgentId === NONE_OWNER ? null : ownerAgentId,
                    });
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("workspace.loops.owner")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : null}

        {/* Fields */}
        {loop.fields.length > 0 ? (
          <View className="gap-3">
            <Typography.Heading type="h4" className="px-1">
              {t("workspace.loops.fields")}
            </Typography.Heading>
            {canEdit ? (
              <View className="gap-3">
                {loop.fields.map((field) => (
                  <SheetFormField
                    key={field.key}
                    label={field.label}
                    value={draft[field.key] ?? String(item.values[field.key] ?? "")}
                    editable={!busy}
                    keyboardType={
                      field.type === "text" || field.type === "url" || field.type === "date" ? "default" : "decimal-pad"
                    }
                    onChangeText={(value) => onDraft({ ...draft, [field.key]: value })}
                  />
                ))}
                {invalidNumberFields.length > 0 ? (
                  <Typography.Paragraph
                    accessibilityRole="alert"
                    className="px-1 text-danger-text"
                    style={typeScale.small}
                  >
                    {t("workspace.loops.notNumber", { fields: invalidNumberFields.join(", ") })}
                  </Typography.Paragraph>
                ) : null}
                {hasDraftChanges ? (
                  <View className="flex-row gap-2.5">
                    <Button className="flex-1" size="sm" variant="primary" isDisabled={busy} onPress={saveFields}>
                      <Button.Label>{t("workspace.loops.save")}</Button.Label>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => {
                        onDraft({});
                        setInvalidNumberFields([]);
                      }}
                    >
                      <Button.Label>{t("workspace.loops.cancel")}</Button.Label>
                    </Button>
                  </View>
                ) : null}
              </View>
            ) : (
              <SettingsSection>
                {loop.fields.map((field) => (
                  <SettingsRow
                    key={field.key}
                    disclosure={false}
                    trailing={
                      <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                        {formatFieldValue(field, item.values[field.key], format) || "—"}
                      </Typography.Paragraph>
                    }
                  >
                    <Typography.Paragraph>{field.label}</Typography.Paragraph>
                  </SettingsRow>
                ))}
              </SettingsSection>
            )}
          </View>
        ) : null}

        {/* Checklist, Exit Criteria & Move Stage Picker */}
        {stage ? (
          <View className="gap-3">
            <View className="flex-row items-center gap-2 px-1">
              <ListChecks size={16} color={mutedColor} strokeWidth={2} />
              <Typography.Heading type="h4">{t("workspace.loops.exit", { stage: stage.name })}</Typography.Heading>
            </View>
            {stage.description ? (
              <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.small}>
                {stage.description}
              </Typography.Paragraph>
            ) : null}

            {(stage.checklist ?? []).length > 0 ? (
              <SettingsSection>
                {(stage.checklist ?? []).map((entryText, index) => {
                  const key = loopCheckKey(stage.id, index);
                  const checked = item.checks.includes(key);
                  return (
                    <SettingsRow
                      key={key}
                      disclosure={false}
                      disabled={!canEdit || busy}
                      checked={checked}
                      leading={
                        checked ? (
                          <CircleCheck size={20} color={successTextColor} strokeWidth={2} />
                        ) : (
                          <Circle size={20} color={mutedColor} strokeWidth={1.8} />
                        )
                      }
                      onPress={
                        canEdit
                          ? () => {
                              void haptics.selection();
                              void onAction({ kind: "check", itemId: item.id, check: key, done: !checked });
                            }
                          : undefined
                      }
                    >
                      <Typography.Paragraph className={checked ? "text-muted line-through" : undefined}>
                        {entryText}
                      </Typography.Paragraph>
                    </SettingsRow>
                  );
                })}
              </SettingsSection>
            ) : null}

            {(stage.exitMetrics ?? []).length > 0 ? (
              <View className="gap-1 rounded-grouped bg-grouped px-4 py-3">
                {(stage.exitMetrics ?? []).map((rule) => {
                  const fieldLabel = loop.fields.find((field) => field.key === rule.field)?.label ?? rule.field;
                  return (
                    <Typography.Paragraph
                      key={`${rule.field}:${rule.op}:${rule.value}`}
                      className="text-text-secondary"
                      style={typeScale.small}
                    >
                      {`${fieldLabel} ${rule.op} ${rule.value}`}
                    </Typography.Paragraph>
                  );
                })}
              </View>
            ) : null}

            {blocked.length > 0 ? (
              <View
                className="gap-1.5 rounded-grouped border border-warning bg-grouped p-3.5"
                style={{ borderCurve: "continuous" }}
              >
                <Typography.Paragraph weight="semibold" className="text-warning-text" style={typeScale.small}>
                  {t("workspace.loops.blocked")}
                </Typography.Paragraph>
                {blocked.map((reason) => (
                  <Typography.Paragraph key={reason} className="text-text-secondary" style={typeScale.small}>
                    {`• ${reason}`}
                  </Typography.Paragraph>
                ))}
              </View>
            ) : null}

            {canEdit && (nextStages.length > 0 || earlierStages.length > 0) ? (
              <View className="gap-2.5">
                {item.pendingDecisionId ? (
                  <Typography.Paragraph className="px-1 text-warning-text" style={typeScale.caption}>
                    {t("workspace.loops.decisions")}
                  </Typography.Paragraph>
                ) : null}
                <SheetFormField
                  label={t("workspace.loops.moveNote")}
                  hideLabel
                  placeholder={t("workspace.loops.moveNote")}
                  value={moveNote}
                  editable={!busy}
                  onChangeText={setMoveNote}
                />
                <View className="flex-row flex-wrap gap-2">
                  {nextStages.map((target) => (
                    <Button
                      key={target.id}
                      size="sm"
                      variant={target.outcome ? "secondary" : "primary"}
                      isDisabled={busy || Boolean(item.pendingDecisionId)}
                      onPress={() => moveItem(target.id, false)}
                    >
                      <ArrowRight
                        size={14}
                        color={target.outcome ? mutedColor : accentForegroundColor}
                        strokeWidth={2}
                      />
                      <Button.Label>{target.name}</Button.Label>
                    </Button>
                  ))}
                  {blocked.length > 0 && forceTarget ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={busy}
                      onPress={() => moveItem(forceTarget.id, true)}
                    >
                      <Check size={14} color={warningColor} strokeWidth={2} />
                      <Button.Label>{t("workspace.loops.force", { stage: forceTarget.name })}</Button.Label>
                    </Button>
                  ) : null}
                  {earlierStages.map((target) => (
                    <Button
                      key={target.id}
                      size="sm"
                      variant="ghost"
                      isDisabled={busy}
                      onPress={() => moveItem(target.id, false)}
                    >
                      <Button.Label>{t("workspace.loops.back", { stage: target.name })}</Button.Label>
                    </Button>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Experiments */}
        <View className="gap-2.5">
          <View className="flex-row items-center gap-2 px-1">
            <Sparkles size={16} color={mutedColor} strokeWidth={2} />
            <Typography.Heading type="h4">{t("workspace.loops.experiments")}</Typography.Heading>
          </View>
          {experiments.length === 0 ? (
            <View className="rounded-grouped bg-grouped px-4 py-4">
              <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                {t("workspace.loops.noExperiments")}
              </Typography.Paragraph>
            </View>
          ) : (
            <View className="gap-2.5">
              {experiments.map((experiment) => {
                const statusColor =
                  experiment.status === "done"
                    ? "text-success-text"
                    : experiment.status === "proposed"
                      ? "text-warning-text"
                      : "text-muted";
                return (
                  <View
                    key={experiment.id}
                    className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                    style={{ borderCurve: "continuous" }}
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={typeScale.body}>
                        {experiment.title}
                      </Typography.Paragraph>
                      <Typography.Paragraph weight="medium" className={statusColor} style={typeScale.small}>
                        {t(EXPERIMENT_LABEL[experiment.status])}
                      </Typography.Paragraph>
                    </View>
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                      {experiment.hypothesis}
                    </Typography.Paragraph>
                    <Typography.Paragraph className="text-muted" style={typeScale.small}>
                      {[
                        experiment.variants.map((variant) => variant.name).join(" / "),
                        experiment.metric,
                        format.currencyUsd(experiment.budgetUsd),
                        t("workspace.loops.days", { count: experiment.durationDays }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Typography.Paragraph>
                    {experiment.winner || experiment.result ? (
                      <Typography.Paragraph style={typeScale.small}>
                        {experiment.winner ? `${t("workspace.loops.winner", { name: experiment.winner })} ` : ""}
                        {experiment.result ?? ""}
                      </Typography.Paragraph>
                    ) : null}
                    {canEdit && (experiment.status === "running" || experiment.status === "approved") ? (
                      <View className="pt-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          isDisabled={busy}
                          onPress={() => {
                            void haptics.impact("soft");
                            void onAction({
                              kind: "update-experiment",
                              experimentId: experiment.id,
                              status: "cancelled",
                            });
                          }}
                        >
                          <X size={14} color={mutedColor} strokeWidth={2} />
                          <Button.Label>{t("workspace.loops.cancelExperiment")}</Button.Label>
                        </Button>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* History Timeline */}
        <View className="gap-2.5">
          <View className="flex-row items-center gap-2 px-1">
            <Clock size={16} color={mutedColor} strokeWidth={2} />
            <Typography.Heading type="h4">{t("workspace.loops.history")}</Typography.Heading>
          </View>
          {events.length === 0 ? (
            <View className="rounded-grouped bg-grouped px-4 py-4">
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("workspace.view.noMatch")}
              </Typography.Paragraph>
            </View>
          ) : (
            <SettingsSection>
              {events.map((event) => {
                const actorAgent =
                  event.actorKind === "agent" && event.actorId ? agentsById.get(event.actorId) : undefined;
                const actorName =
                  event.actorKind === "person"
                    ? t("workspace.loops.you")
                    : (actorAgent?.name ??
                      (event.actorKind === "agent" ? t("mobile.workspace.needsYou.unknownAgent") : ""));
                const summary =
                  event.kind === "moved"
                    ? `${t("workspace.loops.moved", { from: stageName(event.from), to: stageName(event.to) })}${event.text ? `. ${event.text}` : ""}`
                    : (event.text ?? "");
                return (
                  <SettingsRow
                    key={event.id}
                    disclosure={Boolean(actorAgent)}
                    leading={
                      actorAgent ? (
                        <BloubAvatarThumbnail
                          agentId={actorAgent.id}
                          serverId={serverId}
                          hue={actorAgent.avatarHue}
                          seed={actorAgent.avatarSeed}
                          size={24}
                        />
                      ) : null
                    }
                    supportingText={format.date(event.at, { dateStyle: "short", timeStyle: "short" })}
                    onPress={actorAgent ? () => onOpenAgent(actorAgent.id) : undefined}
                  >
                    <Typography.Paragraph style={typeScale.small}>
                      {actorName ? `${actorName} ${summary}` : summary}
                    </Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          )}
        </View>

        {/* Remove Item */}
        {canEdit ? (
          <SettingsSection>
            <SettingsRow
              disclosure={false}
              disabled={busy}
              leading={<Trash2 size={17} color={dangerTextColor} strokeWidth={1.8} />}
              onPress={confirmRemoveItem}
            >
              <Typography.Paragraph className="text-danger-text">
                {t("workspace.loops.removeItem")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function LoopEditorModal({
  loop,
  spaceAgents,
  agentsById,
  busy,
  dark,
  error,
  foregroundColor,
  backgroundColor,
  mutedColor,
  warningColor,
  dangerTextColor,
  accentForegroundColor,
  onClearError,
  onSave,
  onDelete,
  onClose,
}: {
  loop: Loop | null;
  spaceAgents: readonly MobileAgent[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  busy: boolean;
  dark: boolean;
  error: string | null;
  foregroundColor: string;
  backgroundColor: string;
  mutedColor: string;
  warningColor: string;
  dangerTextColor: string;
  accentForegroundColor: string;
  onClearError: () => void;
  onSave: (definition: LoopDefinition) => void;
  onDelete?: (() => void) | undefined;
  onClose: () => void;
}) {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const initial = useMemo(() => loop ?? blankLoopDefinition(t), [loop, t]);

  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? "");
  const [motionProject, setMotionProject] = useState(initial.motionProject ?? "");
  const [stages, setStages] = useState<LoopStage[]>(() => cloneLoopStages(initial.stages));
  const [fieldsText, setFieldsText] = useState(() => formatLoopFields(initial.fields));
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [checklists, setChecklists] = useState<Record<string, string>>({});
  const [metrics, setMetrics] = useState<Record<string, string>>({});

  const parsedFields = useMemo(() => parseLoopFields(fieldsText), [fieldsText]);
  const draft = useMemo(
    () => normalizeLoopDefinition(name, description, motionProject, stages, parsedFields),
    [description, motionProject, name, parsedFields, stages],
  );
  const [baseline] = useState(() =>
    JSON.stringify(
      normalizeLoopDefinition(
        initial.name,
        initial.description ?? "",
        initial.motionProject ?? "",
        cloneLoopStages(initial.stages),
        initial.fields,
      ),
    ),
  );

  const currentStage = stages[selectedIndex] ?? stages[0];
  const stageMetricsText = (entry: LoopStage) => metrics[entry.id] ?? formatMetricRules(entry.exitMetrics);
  const wrongMetricLines = (entry: LoopStage) => findWrongMetricLines(stageMetricsText(entry), parsedFields);
  const hasWrongMetrics = stages.some((entry) => wrongMetricLines(entry).length > 0);
  const isDirty = JSON.stringify(draft) !== baseline || hasWrongMetrics;

  const trimmedMotion = motionProject.trim();
  const motionValid = trimmedMotion === "" || MOTION_PROJECT_PATTERN.test(trimmedMotion);
  const canSave =
    !busy &&
    name.trim() !== "" &&
    stages.length > 0 &&
    stages.every((entry) => entry.name.trim() !== "") &&
    !stages.every((entry) => Boolean(entry.outcome)) &&
    !hasWrongMetrics &&
    motionValid;

  const requestClose = () => {
    if (busy) return;
    if (!isDirty) {
      onClose();
      return;
    }
    Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
      { text: t("common.unsaved.keepEditing"), style: "cancel" },
      { text: t("common.unsaved.discard"), style: "destructive", onPress: onClose },
    ]);
  };

  const updateStage = (patch: Partial<LoopStage>, remove: (keyof LoopStage)[] = []) => {
    onClearError();
    setStages((current) =>
      current.map((entry, index) => {
        if (index !== selectedIndex) return entry;
        const next: LoopStage = { ...entry, ...patch };
        for (const key of remove) delete next[key];
        return next;
      }),
    );
  };

  const addStage = () => {
    if (stages.length >= LOOP_LIMITS.stages) return;
    void haptics.impact("soft");
    onClearError();
    const taken = new Set(stages.map((entry) => entry.id));
    const firstEnd = stages.findIndex((entry) => Boolean(entry.outcome));
    const insertAt = firstEnd === -1 ? stages.length : firstEnd;
    const defaultName = t("workspace.loops.editor.newStage");
    const created: LoopStage = { id: makeStageSlug(defaultName, taken), name: defaultName };
    setStages((current) => [...current.slice(0, insertAt), created, ...current.slice(insertAt)]);
    setSelectedIndex(insertAt);
  };

  const moveStage = (offset: -1 | 1) => {
    const target = selectedIndex + offset;
    if (target < 0 || target >= stages.length) return;
    void haptics.selection();
    onClearError();
    setStages((current) => {
      const copy = [...current];
      const [moved] = copy.splice(selectedIndex, 1);
      if (moved) copy.splice(target, 0, moved);
      return copy;
    });
    setSelectedIndex(target);
  };

  const removeStage = () => {
    if (!currentStage || stages.length <= 1) return;
    void haptics.impact("medium");
    onClearError();
    const removedId = currentStage.id;
    setStages((current) =>
      current
        .filter((_, index) => index !== selectedIndex)
        .map((entry) => {
          if (!entry.next) return entry;
          const remaining = entry.next.filter((id) => id !== removedId);
          if (remaining.length > 0) return { ...entry, next: remaining };
          const { next: _removed, ...rest } = entry;
          return rest;
        }),
    );
    setSelectedIndex(Math.max(0, selectedIndex - 1));
  };

  const confirmDeleteLoop = () => {
    if (!loop || !onDelete || busy) return;
    void haptics.notification("warning");
    Alert.alert(t("workspace.loops.editor.delete"), loop.name, [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("common.delete"), style: "destructive", onPress: onDelete },
    ]);
  };

  const ownerOptions = useMemo(() => {
    const list: { value: string; label: string }[] = [{ value: NONE_OWNER, label: t("workspace.loops.noOwner") }];
    const included = new Set<string>();
    for (const agent of spaceAgents) {
      included.add(agent.id);
      list.push({ value: agent.id, label: agent.name });
    }
    const assignedId = currentStage?.ownerAgentId;
    if (assignedId && !included.has(assignedId)) {
      const assigned = agentsById.get(assignedId);
      list.push({ value: assignedId, label: assigned?.name ?? assignedId });
    }
    return list;
  }, [agentsById, currentStage?.ownerAgentId, spaceAgents, t]);

  const gateOptions = useMemo(
    () => [
      { value: NONE_OWNER, label: t("workspace.loops.editor.noGate") },
      ...LOOP_GATE_KINDS.map((kind) => ({ value: kind, label: t(GATE_LABEL[kind]) })),
    ],
    [t],
  );

  const outcomeOptions = useMemo(
    () => [
      { value: NONE_OWNER, label: t("workspace.loops.editor.notEnd") },
      ...LOOP_OUTCOMES.map((outcome) => ({ value: outcome, label: t(OUTCOME_LABEL[outcome]) })),
    ],
    [t],
  );

  const amountFieldOptions = useMemo(
    () => [
      { value: NONE_OWNER, label: "—" },
      ...parsedFields
        .filter((field) => field.type === "money" || field.type === "number")
        .map((field) => ({ value: field.key, label: field.label })),
    ],
    [parsedFields],
  );

  return (
    <KeyboardAvoidingView
      behavior={isIOS ? "padding" : "height"}
      className="flex-1 bg-sheet"
      style={{ paddingTop: isIOS ? 0 : insets.top }}
    >
      <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
        <Button variant="ghost" size="sm" isDisabled={busy} onPress={requestClose}>
          <Button.Label>{t("common.cancel")}</Button.Label>
        </Button>
        <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
          {loop ? t("workspace.loops.edit") : t("workspace.loops.new")}
        </Typography.Paragraph>
        <Button
          variant="primary"
          size="sm"
          isDisabled={!canSave}
          onPress={() => {
            void haptics.impact("medium");
            onSave(draft);
          }}
        >
          <Button.Label>{busy ? t("common.saving") : t("workspace.loops.save")}</Button.Label>
        </Button>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-5 px-4 py-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text" style={typeScale.small}>
            {error}
          </Typography.Paragraph>
        ) : null}

        {/* Loop name & description */}
        <View className="gap-3">
          <SheetFormField
            label={t("workspace.loops.editor.name")}
            isRequired
            value={name}
            editable={!busy}
            autoFocus={!loop}
            maxLength={LOOP_LIMITS.name}
            onChangeText={(value) => {
              setName(value);
              onClearError();
            }}
          />
          <SheetFormField
            label={t("workspace.loops.editor.description")}
            multiline
            value={description}
            editable={!busy}
            maxLength={LOOP_LIMITS.description}
            onChangeText={(value) => {
              setDescription(value);
              onClearError();
            }}
          />
        </View>

        {/* Stages strip */}
        <View className="gap-3">
          <View className="flex-row items-center justify-between px-1">
            <Typography.Heading type="h4">{t("workspace.loops.editor.stages")}</Typography.Heading>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy || stages.length >= LOOP_LIMITS.stages}
              onPress={addStage}
            >
              <Plus size={14} color={foregroundColor} strokeWidth={2} />
              <Button.Label>{t("workspace.loops.editor.addStage")}</Button.Label>
            </Button>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="flex-row gap-2">
            {stages.map((entry, index) => {
              const selected = index === selectedIndex;
              return (
                <Pressable
                  key={entry.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    void haptics.selection();
                    setSelectedIndex(index);
                  }}
                  className={
                    selected
                      ? "flex-row items-center gap-1.5 rounded-grouped bg-foreground px-3.5 py-2"
                      : "flex-row items-center gap-1.5 rounded-grouped bg-grouped px-3.5 py-2"
                  }
                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                >
                  {entry.gate ? (
                    <GateGlyph kind={entry.gate.kind} color={selected ? backgroundColor : warningColor} size={13} />
                  ) : null}
                  <Typography.Paragraph
                    weight={selected ? "semibold" : "medium"}
                    className={selected ? "text-background" : "text-foreground"}
                    style={typeScale.caption}
                  >
                    {entry.name.trim() || t("workspace.loops.editor.newStage")}
                  </Typography.Paragraph>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Selected stage controls */}
          {currentStage ? (
            <View className="gap-4 rounded-grouped bg-grouped/60 p-3.5" style={{ borderCurve: "continuous" }}>
              <View className="flex-row items-center justify-between gap-2">
                <View className="flex-row items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    isIconOnly
                    isDisabled={busy || selectedIndex === 0}
                    accessibilityLabel={t("workspace.loops.editor.moveLeft")}
                    onPress={() => moveStage(-1)}
                  >
                    <ChevronUp size={15} color={foregroundColor} strokeWidth={2} />
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    isIconOnly
                    isDisabled={busy || selectedIndex >= stages.length - 1}
                    accessibilityLabel={t("workspace.loops.editor.moveRight")}
                    onPress={() => moveStage(1)}
                  >
                    <ChevronDown size={15} color={foregroundColor} strokeWidth={2} />
                  </Button>
                </View>
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {currentStage.id}
                </Typography.Paragraph>
                <Button
                  size="sm"
                  variant="ghost"
                  isIconOnly
                  isDisabled={busy || stages.length <= 1}
                  accessibilityLabel={t("workspace.loops.editor.removeStage")}
                  onPress={removeStage}
                >
                  <Trash2 size={15} color={stages.length <= 1 ? mutedColor : dangerTextColor} strokeWidth={2} />
                </Button>
              </View>

              <SheetFormField
                label={t("workspace.loops.editor.stageName")}
                isRequired
                value={currentStage.name}
                editable={!busy}
                maxLength={LOOP_LIMITS.label}
                onChangeText={(value) => updateStage({ name: value })}
              />

              <SheetFormField
                label={t("workspace.loops.editor.stageDescription")}
                multiline
                value={currentStage.description ?? ""}
                editable={!busy}
                maxLength={LOOP_LIMITS.text}
                onChangeText={(value) =>
                  value.trim() ? updateStage({ description: value }) : updateStage({}, ["description"])
                }
              />

              <SettingsSection>
                <SettingsRow
                  disclosure={false}
                  trailing={
                    <SettingsPicker
                      value={currentStage.ownerAgentId ?? NONE_OWNER}
                      options={ownerOptions}
                      enabled={!busy}
                      dark={dark}
                      label={t("workspace.loops.owner")}
                      onChange={(value) => {
                        void haptics.selection();
                        if (value !== NONE_OWNER) updateStage({ ownerAgentId: value });
                        else updateStage({}, ["ownerAgentId"]);
                      }}
                    />
                  }
                >
                  <Typography.Paragraph>{t("workspace.loops.owner")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow
                  disclosure={false}
                  trailing={
                    <SettingsPicker
                      value={currentStage.outcome ?? NONE_OWNER}
                      options={outcomeOptions}
                      enabled={!busy}
                      dark={dark}
                      label={t("workspace.loops.editor.end")}
                      onChange={(value) => {
                        void haptics.selection();
                        const outcome = LOOP_OUTCOMES.find((candidate) => candidate === value);
                        if (outcome) updateStage({ outcome });
                        else updateStage({}, ["outcome"]);
                      }}
                    />
                  }
                >
                  <Typography.Paragraph>{t("workspace.loops.editor.end")}</Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>

              <SheetFormField
                label={t("workspace.loops.editor.role")}
                value={currentStage.ownerRole ?? ""}
                editable={!busy}
                maxLength={LOOP_LIMITS.label}
                onChangeText={(value) =>
                  value.trim() ? updateStage({ ownerRole: value }) : updateStage({}, ["ownerRole"])
                }
              />

              {/* Approval gate */}
              <SettingsSection footer={t("workspace.loops.editor.gateHint")}>
                <SettingsRow
                  disclosure={false}
                  trailing={
                    <SettingsPicker
                      value={currentStage.gate?.kind ?? NONE_OWNER}
                      options={gateOptions}
                      enabled={!busy}
                      dark={dark}
                      label={t("workspace.loops.editor.gate")}
                      onChange={(value) => {
                        void haptics.selection();
                        const kind = LOOP_GATE_KINDS.find((candidate) => candidate === value);
                        if (kind) updateStage({ gate: { ...currentStage.gate, kind } });
                        else updateStage({}, ["gate"]);
                      }}
                    />
                  }
                >
                  <Typography.Paragraph>{t("workspace.loops.editor.gate")}</Typography.Paragraph>
                </SettingsRow>
                {currentStage.gate?.kind === "money" ? (
                  <SettingsRow
                    disclosure={false}
                    trailing={
                      <SettingsPicker
                        value={currentStage.gate.amountField ?? NONE_OWNER}
                        options={amountFieldOptions}
                        enabled={!busy}
                        dark={dark}
                        label={t("workspace.loops.editor.amountField")}
                        onChange={(value) => {
                          void haptics.selection();
                          const gate = currentStage.gate;
                          if (!gate) return;
                          const { amountField: _old, ...rest } = gate;
                          updateStage({ gate: value !== NONE_OWNER ? { ...rest, amountField: value } : rest });
                        }}
                      />
                    }
                  >
                    <Typography.Paragraph>{t("workspace.loops.editor.amountField")}</Typography.Paragraph>
                  </SettingsRow>
                ) : null}
              </SettingsSection>

              {currentStage.gate ? (
                <SheetFormField
                  label={t("workspace.loops.editor.gateNote")}
                  value={currentStage.gate.note ?? ""}
                  editable={!busy}
                  maxLength={LOOP_LIMITS.text}
                  onChangeText={(value) => {
                    const gate = currentStage.gate;
                    if (!gate) return;
                    updateStage({ gate: { ...gate, note: value } });
                  }}
                />
              ) : null}

              <SheetFormField
                label={t("workspace.loops.editor.sla")}
                keyboardType="number-pad"
                value={currentStage.slaDays === undefined ? "" : String(currentStage.slaDays)}
                editable={!busy}
                onChangeText={(value) => {
                  const days = Number.parseInt(value, 10);
                  if (Number.isFinite(days) && days > 0) updateStage({ slaDays: Math.min(days, 3650) });
                  else updateStage({}, ["slaDays"]);
                }}
              />

              <SheetFormField
                label={t("workspace.loops.editor.checklist")}
                hint={t("workspace.loops.editor.oneLine")}
                multiline
                value={checklists[currentStage.id] ?? (currentStage.checklist ?? []).join("\n")}
                editable={!busy}
                onChangeText={(value) => {
                  const lines = parseChecklistLines(value);
                  setChecklists((typed) => ({ ...typed, [currentStage.id]: value }));
                  if (lines.length > 0) updateStage({ checklist: lines });
                  else updateStage({}, ["checklist"]);
                }}
              />

              <View className="gap-1.5">
                <SheetFormField
                  label={t("workspace.loops.editor.metrics")}
                  hint={t("workspace.loops.editor.metricsHint")}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={stageMetricsText(currentStage)}
                  editable={!busy}
                  onChangeText={(value) => {
                    const rules = parseMetricRules(value);
                    setMetrics((typed) => ({ ...typed, [currentStage.id]: value }));
                    if (rules.length > 0) updateStage({ exitMetrics: rules });
                    else updateStage({}, ["exitMetrics"]);
                  }}
                />
                {wrongMetricLines(currentStage).length > 0 ? (
                  <Typography.Paragraph
                    accessibilityRole="alert"
                    className="px-2 text-danger-text"
                    style={typeScale.small}
                  >
                    {t("workspace.loops.editor.wrongMetrics", { lines: wrongMetricLines(currentStage).join("; ") })}
                  </Typography.Paragraph>
                ) : null}
              </View>

              {/* Next stages */}
              {stages.length > 1 ? (
                <View className="gap-2">
                  <Typography type="body-xs" className="px-4 text-grouped-secondary">
                    {t("workspace.loops.editor.next")}
                  </Typography>
                  <View className="flex-row flex-wrap gap-2 px-1">
                    {stages
                      .filter((entry) => entry.id !== currentStage.id)
                      .map((entry) => {
                        const selected = currentStage.next?.includes(entry.id) ?? false;
                        return (
                          <Pressable
                            key={entry.id}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: selected }}
                            disabled={busy}
                            onPress={() => {
                              void haptics.selection();
                              const nextSet = new Set(currentStage.next ?? []);
                              if (selected) nextSet.delete(entry.id);
                              else nextSet.add(entry.id);
                              if (nextSet.size > 0) updateStage({ next: [...nextSet] });
                              else updateStage({}, ["next"]);
                            }}
                            className={
                              selected
                                ? "flex-row items-center gap-1.5 rounded-full bg-accent px-3 py-1.5"
                                : "flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
                            }
                            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                          >
                            {selected ? <Check size={12} color={accentForegroundColor} strokeWidth={2.5} /> : null}
                            <Typography.Paragraph
                              weight={selected ? "semibold" : "medium"}
                              className={selected ? "text-accent-foreground" : "text-foreground"}
                              style={typeScale.small}
                            >
                              {entry.name.trim() || entry.id}
                            </Typography.Paragraph>
                          </Pressable>
                        );
                      })}
                  </View>
                  <Typography.Paragraph type="body-xs" className="px-1 text-text-secondary">
                    {t("workspace.loops.editor.nextHint")}
                  </Typography.Paragraph>
                </View>
              ) : null}

              {/* On enter actions */}
              <SettingsSection title={t("workspace.loops.editor.onEnter")}>
                <SettingsRow disclosure={false}>
                  <SettingsSwitch
                    value={currentStage.onEnter?.notifyOwner === true}
                    disabled={busy}
                    label={t("workspace.loops.editor.notifyOwner")}
                    dark={dark}
                    onValueChange={(notifyOwner) => {
                      void haptics.selection();
                      updateStage({ onEnter: { ...currentStage.onEnter, notifyOwner } });
                    }}
                  />
                </SettingsRow>
                {currentStage.onEnter?.routine ? (
                  <SettingsRow disclosure={false}>
                    <Typography.Paragraph className="text-muted" style={typeScale.small}>
                      {t("workspace.loops.editor.routine", {
                        agent:
                          agentsById.get(currentStage.onEnter.routine.agentId)?.name ??
                          currentStage.onEnter.routine.agentId,
                      })}
                    </Typography.Paragraph>
                  </SettingsRow>
                ) : null}
              </SettingsSection>

              <SheetFormField
                label={t("workspace.loops.editor.ticket")}
                hint={t("workspace.loops.editor.ticketHint", {
                  item: "{item}",
                  stage: "{stage}",
                  loop: "{loop}",
                })}
                value={currentStage.onEnter?.ticket?.title ?? ""}
                editable={!busy}
                maxLength={200}
                onChangeText={(title) => {
                  const { ticket: _old, ...rest } = currentStage.onEnter ?? {};
                  updateStage({
                    onEnter: title.trim() ? { ...rest, ticket: { ...currentStage.onEnter?.ticket, title } } : rest,
                  });
                }}
              />
            </View>
          ) : null}
        </View>

        {/* Loop-level fields & Motion project */}
        <View className="gap-3">
          <SheetFormField
            label={t("workspace.loops.editor.motion")}
            hint={t("workspace.loops.editor.motionHint")}
            autoCapitalize="characters"
            autoCorrect={false}
            value={motionProject}
            editable={!busy}
            maxLength={40}
            onChangeText={(value) => {
              setMotionProject(value);
              onClearError();
            }}
          />
          <SheetFormField
            label={t("workspace.loops.fields")}
            hint={t("workspace.loops.editor.fieldsHint")}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            value={fieldsText}
            editable={!busy}
            onChangeText={(value) => {
              setFieldsText(value);
              onClearError();
            }}
          />
        </View>

        {/* Delete loop */}
        {loop && onDelete ? (
          <SettingsSection>
            <SettingsRow
              disclosure={false}
              disabled={busy}
              leading={<Trash2 size={17} color={dangerTextColor} strokeWidth={1.8} />}
              onPress={confirmDeleteLoop}
            >
              <Typography.Paragraph className="text-danger-text">
                {t("workspace.loops.editor.delete")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
