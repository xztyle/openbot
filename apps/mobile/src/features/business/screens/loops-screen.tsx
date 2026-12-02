import {
  canAdministerServer,
  type Loop,
  type LoopDecision,
  type LoopEvent,
  type LoopExperiment,
  type LoopExperimentStatus,
  type LoopField,
  type LoopGateKind,
  type LoopItem,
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
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Check from "lucide-react-native/icons/check";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleDollarSign from "lucide-react-native/icons/circle-dollar-sign";
import Clock from "lucide-react-native/icons/clock";
import FolderKanban from "lucide-react-native/icons/folder-kanban";
import Globe from "lucide-react-native/icons/globe";
import ListChecks from "lucide-react-native/icons/list-checks";
import Lock from "lucide-react-native/icons/lock";
import MessageSquare from "lucide-react-native/icons/message-square";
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
import { SettingsPicker } from "@/features/settings/components/settings-controls";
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
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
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

/**
 * Loops screen (`/business/loops`): space-scoped pipelines with a one-stage-at-a-time phone board,
 * inline loop decisions, item detail modal (fields, checklist, move + force-move with note,
 * experiments, history), add-item modal, create-from-template modal, and read-only rules summary
 * with "Ask the lead".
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
    enabled: available && !unsupported,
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
        if (action.kind === "decide") {
          void refreshDecisionQueue(serverId);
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

  const closeItemDetail = useCallback(() => {
    setSelectedItemId(null);
    setBlockedReasons([]);
    setBlockedTargetStageId(null);
    setItemError(null);
  }, []);

  const openAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      router.push({ pathname: "/chat/[agentId]", params: { agentId } });
    },
    [actions.spacesStore, serverId],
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

  const now = Date.now();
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
                router.push("/space-switcher");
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

            {/* Read-only Loop Rules & Definition Summary (NO loop syntax editor on phone) */}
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
        onRequestClose={closeItemDetail}
      >
        {openedItem && activeLoop ? (
          <LoopItemDetailModal
            loop={activeLoop}
            item={openedItem}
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
              closeItemDetail();
              openAgentChat(agentId);
            }}
            onClose={closeItemDetail}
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

            {leadAgent ? (
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  setTemplateModalOpen(false);
                  openAgentChat(leadAgent.id);
                }}
              >
                <MessageSquare size={15} color={fgColor} strokeWidth={2} />
                <Button.Label>{t("workspace.loops.askLead")}</Button.Label>
              </Button>
            ) : null}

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
  onClose: () => void;
}) {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const [moveNote, setMoveNote] = useState("");
  const [invalidNumberFields, setInvalidNumberFields] = useState<string[]>([]);

  const stage = loop.stages.find((candidate) => candidate.id === item.stageId);
  const nextStages = stage ? loopNextStages(loop, stage) : [];
  const currentIndex = loop.stages.findIndex((candidate) => candidate.id === item.stageId);
  const earlierStages = loop.stages.slice(0, Math.max(currentIndex, 0)).filter((candidate) => !candidate.outcome);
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
            if (result) onClose();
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
        <Button variant="ghost" size="sm" onPress={onClose}>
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
