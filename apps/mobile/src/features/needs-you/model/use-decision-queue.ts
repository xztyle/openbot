import type { DecisionQueueEntry } from "@openbot/contracts/agent-learning";
import type { GuardrailsView } from "@openbot/contracts/guardrails";
import {
  type AgentAttentionItem,
  canAdministerServer,
  type InsightAlert,
  type LoopDecision,
} from "@openbot/contracts/ipc";
import { UI_CONFIRM_ACTION_QUESTION_ID } from "@openbot/contracts/ui-blocks";
import {
  buildDecisionQueue,
  createOptimisticDismissSet,
  type DecisionItem,
  type DecisionSpacePartition,
  type HeldPrompt,
  needsYouItems,
  partitionDecisionsBySpace,
} from "@openbot/team-client/decision-queue";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { answerTicket, ticketMessage } from "@openbot/team-client/ticket-answers";
import { hostTrustCalls } from "@openbot/team-client/trust-port";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { replaceEqualDeep } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useChannelList } from "@/features/channels/components/use-channels";
import {
  selectLiveState,
  useApprovalRequests,
  useBrowserRequests,
} from "@/features/workspace/components/use-live-workspace";
import { markAgentDmOpened, useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { openAgentChat, openBusinessScreen, openChannelChat } from "@/shared/lib/app-navigation";
import { mobileDeviceSeenStore, useDeviceSeenIds } from "@/shared/lib/device-seen-storage";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { POLL_INTERVALS_MS, useForegroundPoll } from "@/shared/lib/use-foreground-poll";

interface PolledDecisionSources {
  answered: boolean;
  loopDecisions: readonly LoopDecision[];
  insightAlerts: readonly InsightAlert[];
  learningProposals: readonly DecisionQueueEntry[];
  guardrails: GuardrailsView | null;
}

const EMPTY_SOURCES: PolledDecisionSources = {
  answered: false,
  loopDecisions: [],
  insightAlerts: [],
  learningProposals: [],
  guardrails: null,
};

const MAX_LOOP_SPACES = 8;

/** Shared per-server cache so the Today screen and the tab badge stay in sync without polling twice. */
const sourcesByServer = new Map<string, PolledDecisionSources>();
const sourceListeners = new Set<() => void>();

function readSources(serverId: string): PolledDecisionSources {
  return sourcesByServer.get(serverId) ?? EMPTY_SOURCES;
}

function writeSources(serverId: string, patch: Partial<PolledDecisionSources>): void {
  const previous = readSources(serverId);
  const next = replaceEqualDeep(previous, { ...previous, ...patch });
  if (next === previous) return;
  sourcesByServer.set(serverId, next);
  for (const listener of sourceListeners) listener();
}

function subscribeSources(listener: () => void): () => void {
  sourceListeners.add(listener);
  return () => {
    sourceListeners.delete(listener);
  };
}

interface PollerRegistration {
  token: symbol;
  /** True for `requireFocus: false` pollers (such as `(tabs)/_layout.tsx`), which take priority over screen-scoped pollers. */
  alwaysActive: boolean;
}

/** Shared leader registry so only one `poll: true` consumer drives polling per server. */
const pollerLeadersByServer = new Map<string, Map<symbol, PollerRegistration>>();
const pollerLeaderListeners = new Set<() => void>();
const refreshHandlersByServer = new Map<string, Map<symbol, () => Promise<void>>>();

function notifyPollerLeaders(): void {
  for (const listener of pollerLeaderListeners) listener();
}

function subscribePollerLeaders(listener: () => void): () => void {
  pollerLeaderListeners.add(listener);
  return () => {
    pollerLeaderListeners.delete(listener);
  };
}

function isPollerLeader(serverId: string, token: symbol): boolean {
  const registrations = pollerLeadersByServer.get(serverId);
  if (!registrations || registrations.size === 0) return false;
  let leaderToken: symbol | null = null;
  for (const registration of registrations.values()) {
    if (registration.alwaysActive) {
      leaderToken = registration.token;
      break;
    }
    leaderToken ??= registration.token;
  }
  return leaderToken === token;
}

function registerPoller(serverId: string, token: symbol, alwaysActive: boolean): () => void {
  let registrations = pollerLeadersByServer.get(serverId);
  if (!registrations) {
    registrations = new Map();
    pollerLeadersByServer.set(serverId, registrations);
  }
  registrations.set(token, { token, alwaysActive });
  notifyPollerLeaders();
  return () => {
    const current = pollerLeadersByServer.get(serverId);
    if (!current) return;
    current.delete(token);
    if (current.size === 0) pollerLeadersByServer.delete(serverId);
    notifyPollerLeaders();
  };
}

function registerRefreshHandler(serverId: string, token: symbol, run: () => Promise<void>): () => void {
  let map = refreshHandlersByServer.get(serverId);
  if (!map) {
    map = new Map();
    refreshHandlersByServer.set(serverId, map);
  }
  map.set(token, run);
  return () => {
    const current = refreshHandlersByServer.get(serverId);
    if (!current) return;
    current.delete(token);
    if (current.size === 0) refreshHandlersByServer.delete(serverId);
  };
}

/** Refreshes the shared decision queue for `serverId` (for screens that resolve items outside Today). */
export function refreshDecisionQueue(serverId: string): Promise<void> {
  const handler = refreshHandlersByServer.get(serverId)?.values().next().value;
  return handler ? handler() : Promise.resolve();
}

/** Shared post-resolution dismiss store per server so answered decisions stay hidden until the next poll. */
const dismissSetsByServer = new Map<string, ReturnType<typeof createOptimisticDismissSet>>();

function dismissSetFor(serverId: string) {
  let set = dismissSetsByServer.get(serverId);
  if (!set) {
    set = createOptimisticDismissSet();
    dismissSetsByServer.set(serverId, set);
  }
  return set;
}

interface DecisionActionSnapshot {
  readonly busyKeys: ReadonlySet<string>;
  readonly errorByKey: Readonly<Record<string, string>>;
}

interface DecisionActionStore {
  snapshot(): DecisionActionSnapshot;
  subscribe(listener: () => void): () => void;
  isBusy(key: string): boolean;
  setBusy(key: string, busy: boolean): void;
  setError(key: string, message: string | null): void;
  reconcile(presentKeys: Iterable<string>): void;
}

function createDecisionActionStore(): DecisionActionStore {
  let busyKeys = new Set<string>();
  let errorByKey: Record<string, string> = {};
  let current: DecisionActionSnapshot = { busyKeys, errorByKey };
  const listeners = new Set<() => void>();

  const emit = () => {
    current = { busyKeys, errorByKey };
    for (const listener of listeners) listener();
  };

  return {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isBusy: (key) => busyKeys.has(key),
    setBusy: (key, busy) => {
      if (busy === busyKeys.has(key)) return;
      const next = new Set(busyKeys);
      if (busy) next.add(key);
      else next.delete(key);
      busyKeys = next;
      emit();
    },
    setError: (key, message) => {
      if (message === null) {
        if (!(key in errorByKey)) return;
        const { [key]: _removed, ...rest } = errorByKey;
        errorByKey = rest;
        emit();
        return;
      }
      if (errorByKey[key] === message) return;
      errorByKey = { ...errorByKey, [key]: message };
      emit();
    },
    reconcile: (presentKeys) => {
      if (Object.keys(errorByKey).length === 0) return;
      const present = new Set(presentKeys);
      let changed = false;
      const next: Record<string, string> = {};
      for (const [key, value] of Object.entries(errorByKey)) {
        if (present.has(key)) next[key] = value;
        else changed = true;
      }
      if (!changed) return;
      errorByKey = next;
      emit();
    },
  };
}

const actionStoresByServer = new Map<string, DecisionActionStore>();

function actionStoreFor(serverId: string): DecisionActionStore {
  let store = actionStoresByServer.get(serverId);
  if (!store) {
    store = createDecisionActionStore();
    actionStoresByServer.set(serverId, store);
  }
  return store;
}

function isExpectedUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/403" || reference === "http/404";
}

export interface UseDecisionQueueOptions {
  /** Whether this consumer drives foreground polling. Defaults to `true`. */
  poll?: boolean;
  /** Whether polling requires the screen to be focused. Defaults to `true`. */
  requireFocus?: boolean;
}

export interface DecisionQueueHandle {
  /** True once the host has answered with live attention items or polled decisions. */
  answered: boolean;
  all: DecisionItem[];
  here: DecisionItem[];
  elsewhere: DecisionItem[];
  countsBySpace: Record<string, number>;
  busyKeys: ReadonlySet<string>;
  errorByKey: Readonly<Record<string, string>>;
  refresh: () => Promise<void>;
  approveOrDeny: (item: DecisionItem, allow: boolean, note?: string) => Promise<void>;
  chooseOption: (item: DecisionItem, label: string) => Promise<void>;
  answerLoop: (item: DecisionItem, decision: "approve" | "reject", note?: string) => Promise<void>;
  answerText: (item: DecisionItem, text: string) => Promise<void>;
  decideProposal: (item: DecisionItem, decision: "approve" | "dismiss") => Promise<void>;
  resumePause: (item: DecisionItem) => Promise<void>;
  allowInjectionOnce: (item: DecisionItem) => Promise<void>;
  dismissInjection: (item: DecisionItem) => void;
  dismissAlert: (item: DecisionItem) => Promise<void>;
  openItem: (item: DecisionItem) => void;
}

/**
 * Unified owner decision queue for a server: merges live attention items, prompts, approvals,
 * browser takeovers, and foreground-polled loops, insight alerts, learning proposals, and
 * guardrails, partitioned by the active space with post-resolution dismissal and busy/error state.
 */
export function useDecisionQueue(serverId: string, options: UseDecisionQueueOptions = {}): DecisionQueueHandle {
  const { poll = true, requireFocus = true } = options;
  const { t, format, errorMessage, sourceText: localizeSourceText } = useText();
  const actions = useMobileWorkspaceActions();
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const conversationStore = useMobileWorkspaceSelector((workspace) => workspace.conversationStore);
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );
  const agents = useMobileWorkspaceSelector((workspace) => workspace.agents);
  const spaces = useServerSpaces(serverId);
  const channels = useChannelList(serverId);
  const approvals = useApprovalRequests(serverId);
  const browserRequests = useBrowserRequests(serverId);
  const seenInjections = useDeviceSeenIds("dismissed-injections", serverId);

  const selectRawAttention = useCallback(
    (): readonly AgentAttentionItem[] | undefined => liveState.get().attentionItems[serverId],
    [liveState, serverId],
  );
  const rawAttention = useSyncExternalStore(liveState.subscribe, selectRawAttention);

  const selectPromptSignal = useCallback((): string => {
    const activities = liveState.get().activityByServer[serverId];
    if (!activities) return "";
    const waiting: string[] = [];
    for (const [agentId, activity] of Object.entries(activities)) {
      if (activity?.phase === "waiting" && activity.reason === "question") {
        waiting.push(`${agentId}:${activity.turnId ?? ""}`);
      }
    }
    return waiting.sort().join("\n");
  }, [liveState, serverId]);
  const promptSignal = useSyncExternalStore(liveState.subscribe, selectPromptSignal);

  const selectPolled = useCallback(() => readSources(serverId), [serverId]);
  const polled = useSyncExternalStore(subscribeSources, selectPolled);

  const dismissSet = dismissSetFor(serverId);
  const selectHiddenKeys = useCallback(() => dismissSet.keys(), [dismissSet]);
  const hiddenKeys = useSyncExternalStore(dismissSet.subscribe, selectHiddenKeys);

  const actionStore = actionStoreFor(serverId);
  const selectActionState = useCallback(() => actionStore.snapshot(), [actionStore]);
  const actionState = useSyncExternalStore(actionStore.subscribe, selectActionState);

  const pollerToken = useMemo(() => Symbol("decision-queue-poller"), []);
  useEffect(() => {
    if (!poll) return;
    return registerPoller(serverId, pollerToken, !requireFocus);
  }, [poll, pollerToken, requireFocus, serverId]);
  const selectIsLeader = useCallback(
    () => (poll ? isPollerLeader(serverId, pollerToken) : false),
    [poll, pollerToken, serverId],
  );
  const isLeader = useSyncExternalStore(subscribePollerLeaders, selectIsLeader);

  const online = Boolean(server && showsOnline(server));
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const isOwner = server?.role === "owner";

  // Latch unsupported routes per server so polling stops cleanly on older hosts or restricted roles.
  const unsupportedRef = useRef<{
    serverId: string;
    loops: boolean;
    insight: boolean;
    proposals: boolean;
    guardrails: boolean;
  }>({ serverId, loops: false, insight: false, proposals: false, guardrails: false });
  if (unsupportedRef.current.serverId !== serverId) {
    unsupportedRef.current = { serverId, loops: false, insight: false, proposals: false, guardrails: false };
  }

  const spaceIds = useMemo(() => {
    if (!spaces.available || spaces.data.spaces.length === 0) return [spaces.currentSpaceId];
    const ordered = spaces.data.spaces.map((space) => space.id);
    if (ordered.length <= MAX_LOOP_SPACES) return ordered;
    const top = ordered.slice(0, MAX_LOOP_SPACES);
    if (!top.includes(spaces.currentSpaceId) && ordered.includes(spaces.currentSpaceId)) {
      return [spaces.currentSpaceId, ...top.slice(0, MAX_LOOP_SPACES - 1)];
    }
    return top;
  }, [spaces.available, spaces.currentSpaceId, spaces.data.spaces]);
  const spaceIdsRef = useRef(spaceIds);
  spaceIdsRef.current = spaceIds;
  const knownSpaceIds = useMemo(
    () => (spaces.available && spaces.data.spaces.length > 0 ? new Set(spaces.data.spaces.map((s) => s.id)) : null),
    [spaces.available, spaces.data.spaces],
  );
  const knownSpaceIdsRef = useRef(knownSpaceIds);
  knownSpaceIdsRef.current = knownSpaceIds;
  const currentSpaceIdRef = useRef(spaces.currentSpaceId);
  currentSpaceIdRef.current = spaces.currentSpaceId;

  const pollLoops = useCallback(async () => {
    if (unsupportedRef.current.loops) return;
    const api = actions.channelsApi(serverId);
    const targetSpaceIds = spaceIdsRef.current;
    const activeSpaceId = currentSpaceIdRef.current;
    const orderedSpaceIds = targetSpaceIds.includes(activeSpaceId)
      ? [activeSpaceId, ...targetSpaceIds.filter((id) => id !== activeSpaceId)]
      : targetSpaceIds;
    const polledSpaceIds = new Set<string>();
    const collected: LoopDecision[] = [];
    let sawSuccess = false;
    let sawUnsupported404 = false;
    let unsupportedCount = 0;
    let firstError: unknown = null;
    let queriedCount = 0;
    // Query the active space first and iterate sequentially so multi-space polling never starves the 2-slot background lane.
    for (const spaceId of orderedSpaceIds) {
      if (unsupportedRef.current.loops) return;
      queriedCount += 1;
      try {
        const response = await api.workspaceLoops({ spaceId, decisionsOnly: true });
        sawSuccess = true;
        polledSpaceIds.add(spaceId);
        for (const decision of response.decisions) {
          if (decision.status === "pending") collected.push(decision);
        }
      } catch (reason: unknown) {
        if (isExpectedUnsupportedError(reason)) {
          unsupportedCount += 1;
          if (reason instanceof Error && "reference" in reason && reason.reference === "http/404") {
            sawUnsupported404 = true;
            break;
          }
          continue;
        }
        firstError ??= reason;
      }
    }
    if (sawUnsupported404 || (!sawSuccess && unsupportedCount === queriedCount && queriedCount > 0)) {
      unsupportedRef.current.loops = true;
      writeSources(serverId, { answered: true, loopDecisions: [] });
      return;
    }
    if (!sawSuccess && firstError !== null) throw firstError;
    // Merge polled space results with retained decisions from unpolled spaces (e.g. beyond MAX_LOOP_SPACES).
    const knownSpaces = knownSpaceIdsRef.current;
    const retained = readSources(serverId).loopDecisions.filter(
      (decision) =>
        !polledSpaceIds.has(decision.spaceId) && (knownSpaces === null || knownSpaces.has(decision.spaceId)),
    );
    const seenIds = new Set<string>();
    const merged: LoopDecision[] = [];
    for (const decision of [...collected, ...retained]) {
      if (seenIds.has(decision.id)) continue;
      seenIds.add(decision.id);
      merged.push(decision);
    }
    writeSources(serverId, { answered: true, loopDecisions: merged });
  }, [actions, serverId]);

  const pollInsight = useCallback(async () => {
    if (unsupportedRef.current.insight) return;
    try {
      const report = await actions.channelsApi(serverId).workspaceInsight({ days: 1 });
      writeSources(serverId, { insightAlerts: report.alerts });
    } catch (error: unknown) {
      if (isExpectedUnsupportedError(error)) {
        unsupportedRef.current.insight = true;
        writeSources(serverId, { insightAlerts: [] });
        return;
      }
      throw error;
    }
  }, [actions, serverId]);

  const pollProposals = useCallback(async () => {
    if (unsupportedRef.current.proposals) return;
    try {
      const entries = await hostEfficiencyCalls(() => actions.teamApi(serverId)).decisionQueue();
      writeSources(serverId, { learningProposals: entries });
    } catch (error: unknown) {
      if (isExpectedUnsupportedError(error)) {
        unsupportedRef.current.proposals = true;
        writeSources(serverId, { learningProposals: [] });
        return;
      }
      throw error;
    }
  }, [actions, serverId]);

  const pollGuardrails = useCallback(async () => {
    if (unsupportedRef.current.guardrails) return;
    try {
      const view = await hostTrustCalls(() => actions.teamApi(serverId)).guardrails.view();
      writeSources(serverId, { guardrails: view });
    } catch (error: unknown) {
      if (isExpectedUnsupportedError(error)) {
        unsupportedRef.current.guardrails = true;
        writeSources(serverId, { guardrails: null });
        return;
      }
      throw error;
    }
  }, [actions, serverId]);

  const canPollFork = poll && isLeader && live && forkHost;
  const canPollAdmin = canPollFork && isAdmin;

  const spacesReady = spaces.settled || spaces.available;
  const loopsPoller = useForegroundPoll({
    enabled: canPollFork && spacesReady,
    intervalMs: POLL_INTERVALS_MS.decisions,
    run: pollLoops,
    tag: "decision-loops",
    key: serverId,
    requireFocus,
  });
  const insightPoller = useForegroundPoll({
    enabled: canPollAdmin,
    intervalMs: POLL_INTERVALS_MS.insight,
    run: pollInsight,
    tag: "decision-insight",
    key: serverId,
    requireFocus,
  });
  const proposalsPoller = useForegroundPoll({
    enabled: canPollAdmin,
    intervalMs: POLL_INTERVALS_MS.decisions,
    run: pollProposals,
    tag: "decision-proposals",
    key: serverId,
    requireFocus,
  });
  const guardrailsPoller = useForegroundPoll({
    enabled: canPollAdmin,
    intervalMs: POLL_INTERVALS_MS.decisions,
    run: pollGuardrails,
    tag: "decision-guardrails",
    key: serverId,
    requireFocus,
  });

  const triggerLocalPolls = useCallback(async () => {
    if (!online || !forkHost) return;
    const tasks: Promise<void>[] = [loopsPoller.trigger()];
    if (isAdmin) {
      tasks.push(insightPoller.trigger(), proposalsPoller.trigger(), guardrailsPoller.trigger());
    }
    await Promise.allSettled(tasks);
  }, [forkHost, guardrailsPoller, insightPoller, isAdmin, loopsPoller, online, proposalsPoller]);

  const triggerLocalPollsRef = useRef(triggerLocalPolls);
  triggerLocalPollsRef.current = triggerLocalPolls;

  useEffect(() => {
    if (!isLeader) return;
    return registerRefreshHandler(serverId, pollerToken, () => triggerLocalPollsRef.current());
  }, [isLeader, pollerToken, serverId]);

  const refresh = useCallback(async () => {
    if (!online || !forkHost) return;
    if (!isLeader) {
      const leaderHandler = refreshHandlersByServer.get(serverId)?.values().next().value;
      if (leaderHandler) {
        await leaderHandler();
        return;
      }
    }
    await triggerLocalPolls();
  }, [forkHost, isLeader, online, serverId, triggerLocalPolls]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const channelsById = useMemo(() => new Map(channels.map((channel) => [channel.id, channel])), [channels]);
  const channelByThreadId = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const channel of channels) {
      if (channel.archived || !channel.threads?.length) continue;
      for (const thread of channel.threads) {
        map.set(thread.threadId, { id: channel.id, name: channel.name });
      }
    }
    return map;
  }, [channels]);
  const spaceNamesById = useMemo(
    () => new Map(spaces.data.spaces.map((space) => [space.id, space.name])),
    [spaces.data.spaces],
  );
  const seenInjectionSet = useMemo(() => new Set(seenInjections), [seenInjections]);

  const livePrompts = useMemo<HeldPrompt[]>(() => {
    void promptSignal;
    void rawAttention;
    const collected: HeldPrompt[] = [];
    for (const agent of serverAgents) {
      const conversation = conversationStore.get(agent.id);
      if (!conversation) continue;
      for (const message of conversation.messages) {
        const prompt = message.questionPrompt;
        if (!prompt || prompt.resolution) continue;
        collected.push({
          requestId: prompt.requestId,
          agentId: agent.id,
          threadId: conversation.threadId ?? agent.threadId ?? "",
          turnId: message.turnId ?? conversation.activeTurnId ?? "",
          questions: prompt.questions,
        });
      }
    }
    return collected;
  }, [conversationStore, promptSignal, rawAttention, serverAgents]);

  const attention = useMemo(
    () =>
      needsYouItems({
        items: rawAttention ?? null,
        prompts: livePrompts,
        approvals,
        takeovers: browserRequests,
      }),
    [approvals, browserRequests, livePrompts, rawAttention],
  );

  const rawQueue = useMemo(() => {
    void spaces.data.agents;
    void spaces.data.channels;
    void spaces.placed;
    const spacesController = actions.spacesStore.controller(serverId);
    return buildDecisionQueue({
      attentionItems: attention,
      approvals,
      loopDecisions: polled.loopDecisions,
      insightAlerts: polled.insightAlerts,
      learningProposals: polled.learningProposals,
      guardrails: polled.guardrails,
      canAllowBlockedInjection: isOwner,
      seenStore: mobileDeviceSeenStore,
      serverId,
      seenInjectionIds: seenInjectionSet,
      t,
      localizeSourceText,
      formatUsd: (amount) => format.currencyUsd(amount),
      atelierSummaryLabel: t("mobile.chat.approval.atelierSummary"),
      agents: serverAgents,
      channelForItem: (item) => {
        if (item.channelId) {
          const found = channelsById.get(item.channelId);
          if (found) return { id: found.id, name: found.name };
        }
        return channelByThreadId.get(item.threadId);
      },
      channelById: (channelId) => {
        const found = channelsById.get(channelId);
        return found ? { id: found.id, name: found.name } : undefined;
      },
      spacesAvailable: spaces.available,
      spaceForAgent: (agentId) => spacesController.agentSpace(agentId),
      spaceForChannel: (channelId) => spacesController.channelSpace(channelId),
      spaceName: (spaceId) => spaceNamesById.get(spaceId),
    });
  }, [
    actions.spacesStore,
    approvals,
    attention,
    channelByThreadId,
    channelsById,
    format,
    isOwner,
    localizeSourceText,
    polled.guardrails,
    polled.insightAlerts,
    polled.learningProposals,
    polled.loopDecisions,
    seenInjectionSet,
    serverAgents,
    serverId,
    spaceNamesById,
    spaces.available,
    spaces.data.agents,
    spaces.data.channels,
    spaces.placed,
    t,
  ]);

  // Drop stale dismissed keys and errors once the host queue no longer reports them.
  useEffect(() => {
    const presentKeys = rawQueue.map((item) => item.key);
    dismissSet.reconcile(presentKeys);
    actionStore.reconcile(presentKeys);
  }, [actionStore, dismissSet, rawQueue]);

  const all = useMemo(
    () => (hiddenKeys.size > 0 ? rawQueue.filter((item) => !hiddenKeys.has(item.key)) : rawQueue),
    [hiddenKeys, rawQueue],
  );

  const partition = useMemo<DecisionSpacePartition<DecisionItem>>(
    () => partitionDecisionsBySpace(all, spaces.currentSpaceId, spaces.available),
    [all, spaces.available, spaces.currentSpaceId],
  );

  // Keep the card mounted while the host call runs so errors and typed answers stay intact.
  const runDecisionAction = useCallback(
    async (key: string, action: () => Promise<void>) => {
      if (actionStore.isBusy(key)) return;
      actionStore.setBusy(key, true);
      actionStore.setError(key, null);
      try {
        await action();
        dismissSet.hide(key);
      } catch (caught: unknown) {
        actionStore.setError(key, errorMessage(caught, t("workspace.today.answerFailed")));
        throw caught;
      } finally {
        actionStore.setBusy(key, false);
      }
    },
    [actionStore, dismissSet, errorMessage, t],
  );

  const approveOrDeny = useCallback(
    async (item: DecisionItem, allow: boolean, note?: string) => {
      if (item.source.kind !== "attention") return;
      const source = item.source;
      await runDecisionAction(item.key, async () => {
        if (source.item.kind === "approval") {
          await actions.respondToApproval(serverId, {
            requestId: source.item.requestId,
            decision: allow ? "accept" : "decline",
          });
          return;
        }
        if (source.isTicket) {
          const answers = source.ticketAnswers;
          const choice = allow
            ? answers?.primary && {
                answer: answers.primary.answer,
                verdict: answers.primary.verdict,
                decision: answers.primary.decision,
              }
            : answers?.secondary && {
                answer: answers.secondary.answer(note ?? ""),
                verdict: answers.secondary.verdict,
                decision: answers.secondary.decision,
              };
          if (!choice) {
            // Dismiss ticket via prompt response when no structured decline exists.
            await actions.respondToTaskPrompt(
              { requestId: source.item.requestId, answers: { ticket: [t("workspace.today.dismiss")] } },
              serverId,
            );
            return;
          }
          const port = {
            messageId: () => Crypto.randomUUID(),
            sendAgentMessage: ({
              agentId,
              text,
              clientMessageId,
            }: {
              agentId: string;
              text: string;
              clientMessageId: string;
            }) => actions.sendMessage(agentId, text, [], null, serverId, clientMessageId),
            agent: {
              respondToPrompt: (input: { requestId: string | number; answers: Record<string, string[]> }) =>
                actions.respondToTaskPrompt(input, serverId),
            },
          };
          await answerTicket(
            port,
            source.item,
            ticketMessage(source.item, choice.answer, t),
            choice.answer,
            choice.verdict,
            choice.decision,
          );
        }
      });
    },
    [actions, runDecisionAction, serverId, t],
  );

  const chooseOption = useCallback(
    async (item: DecisionItem, label: string) => {
      if (item.source.kind !== "attention") return;
      const requestId = item.source.item.requestId;
      await runDecisionAction(item.key, async () => {
        await actions.respondToTaskPrompt(
          { requestId, answers: { [UI_CONFIRM_ACTION_QUESTION_ID]: [label] } },
          serverId,
        );
      });
    },
    [actions, runDecisionAction, serverId],
  );

  const answerLoop = useCallback(
    async (item: DecisionItem, decision: "approve" | "reject", note?: string) => {
      if (item.source.kind !== "loop-decision") return;
      const decisionId = item.source.decision.id;
      const trimmedNote = note?.trim();
      await runDecisionAction(item.key, async () => {
        await actions.channelsApi(serverId).workspaceLoopAction({
          kind: "decide",
          decisionId,
          approve: decision === "approve",
          ...(trimmedNote ? { note: trimmedNote } : {}),
        });
        writeSources(serverId, {
          loopDecisions: readSources(serverId).loopDecisions.filter((entry) => entry.id !== decisionId),
        });
      });
    },
    [actions, runDecisionAction, serverId],
  );

  const answerText = useCallback(
    async (item: DecisionItem, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (item.source.kind === "loop-decision") {
        await answerLoop(item, "approve", trimmed);
        return;
      }
      if (item.source.kind === "attention" && item.source.isTicket) {
        const source = item.source;
        await runDecisionAction(item.key, async () => {
          const port = {
            messageId: () => Crypto.randomUUID(),
            sendAgentMessage: ({
              agentId,
              text: messageText,
              clientMessageId,
            }: {
              agentId: string;
              text: string;
              clientMessageId: string;
            }) => actions.sendMessage(agentId, messageText, [], null, serverId, clientMessageId),
            agent: {
              respondToPrompt: (input: { requestId: string | number; answers: Record<string, string[]> }) =>
                actions.respondToTaskPrompt(input, serverId),
            },
          };
          await answerTicket(port, source.item, ticketMessage(source.item, trimmed, t), trimmed);
        });
      }
    },
    [actions, answerLoop, runDecisionAction, serverId, t],
  );

  const decideProposal = useCallback(
    async (item: DecisionItem, decision: "approve" | "dismiss") => {
      if (item.source.kind !== "learning-proposal") return;
      const entryId = item.source.entry.id;
      await runDecisionAction(item.key, async () => {
        await hostEfficiencyCalls(() => actions.teamApi(serverId)).decideQueue(entryId, decision);
        writeSources(serverId, {
          learningProposals: readSources(serverId).learningProposals.filter((entry) => entry.id !== entryId),
        });
      });
    },
    [actions, runDecisionAction, serverId],
  );

  const resumePause = useCallback(
    async (item: DecisionItem) => {
      if (item.source.kind !== "guardrail-pause") return;
      const { scope, id } = item.source.pause;
      await runDecisionAction(item.key, async () => {
        const next = await hostTrustCalls(() => actions.teamApi(serverId)).guardrails.resume(scope, id);
        writeSources(serverId, { guardrails: next });
      });
    },
    [actions, runDecisionAction, serverId],
  );

  const allowInjectionOnce = useCallback(
    async (item: DecisionItem) => {
      if (item.source.kind !== "injection-blocked") return;
      const eventId = item.source.event.id;
      await runDecisionAction(item.key, async () => {
        const allowOnce = hostTrustCalls(() => actions.teamApi(serverId)).guardrails.allowOnce;
        if (allowOnce) {
          const next = await allowOnce(eventId);
          writeSources(serverId, { guardrails: next });
        }
        mobileDeviceSeenStore.add("dismissed-injections", serverId, eventId);
      });
    },
    [actions, runDecisionAction, serverId],
  );

  const dismissInjection = useCallback(
    (item: DecisionItem) => {
      if (item.source.kind !== "injection-blocked") return;
      mobileDeviceSeenStore.add("dismissed-injections", serverId, item.source.event.id);
    },
    [serverId],
  );

  const dismissAlert = useCallback(
    async (item: DecisionItem) => {
      if (item.source.kind !== "insight-alert") return;
      const alertId = item.source.alert.id;
      await runDecisionAction(item.key, async () => {
        const next = await actions.channelsApi(serverId).workspaceInsightAction({
          kind: "alert-dismiss",
          alertId,
        });
        writeSources(serverId, { insightAlerts: next.alerts });
      });
    },
    [actions, runDecisionAction, serverId],
  );

  const openItem = useCallback(
    (item: DecisionItem) => {
      void haptics.impact("soft");
      switch (item.source.kind) {
        case "loop-decision":
          if (item.source.decision.spaceId) {
            actions.spacesStore.selectSpace(serverId, item.source.decision.spaceId);
          }
          openBusinessScreen({
            pathname: "/business/loops",
            params: {
              serverId,
              loopId: item.source.decision.loopId,
              decisionId: item.source.decision.id,
            },
          });
          return;
        case "insight-alert":
          openBusinessScreen({ pathname: "/business/money", params: { serverId, tab: "briefing" } });
          return;
        case "learning-proposal": {
          const entrySource = item.source.entry.source;
          const tab = entrySource === "playbook" ? "playbooks" : entrySource === "learning" ? "learning" : "reviews";
          openBusinessScreen({ pathname: "/business/reviews", params: { serverId, tab } });
          return;
        }
        case "guardrail-pause":
        case "injection-blocked":
          openBusinessScreen({ pathname: "/business/trust", params: { serverId, tab: "guardrails" } });
          return;
        case "attention":
          if (item.channelId) {
            const channelId = item.channelId;
            openChannelChat(channelId, serverId);
            requestAnimationFrame(() => {
              actions.spacesStore.followConversation(serverId, { channelId });
              actions.sidebarStore.reopenDm(serverId, channelId);
            });
            return;
          }
          if (item.agentId) {
            const agentId = item.agentId;
            openAgentChat(agentId);
            requestAnimationFrame(() => {
              actions.spacesStore.followConversation(serverId, { agentId });
              actions.sidebarStore.reopenDm(serverId, agentDmConversationId(agentId));
              markAgentDmOpened(serverId, agentId);
            });
          }
          return;
      }
    },
    [actions.sidebarStore, actions.spacesStore, serverId],
  );

  const answered = forkHost ? polled.answered : rawAttention !== undefined;

  return useMemo(
    () => ({
      answered,
      all,
      here: partition.here,
      elsewhere: partition.elsewhere,
      countsBySpace: partition.countsBySpace,
      busyKeys: actionState.busyKeys,
      errorByKey: actionState.errorByKey,
      refresh,
      approveOrDeny,
      chooseOption,
      answerLoop,
      answerText,
      decideProposal,
      resumePause,
      allowInjectionOnce,
      dismissInjection,
      dismissAlert,
      openItem,
    }),
    [
      actionState.busyKeys,
      actionState.errorByKey,
      all,
      allowInjectionOnce,
      answerLoop,
      answered,
      answerText,
      approveOrDeny,
      chooseOption,
      decideProposal,
      dismissAlert,
      dismissInjection,
      openItem,
      partition.countsBySpace,
      partition.elsewhere,
      partition.here,
      refresh,
      resumePause,
    ],
  );
}
