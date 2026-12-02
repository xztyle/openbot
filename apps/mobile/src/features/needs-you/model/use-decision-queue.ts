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
  needsYouItems,
  partitionDecisionsBySpace,
} from "@openbot/team-client/decision-queue";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { answerTicket, ticketMessage } from "@openbot/team-client/ticket-answers";
import { hostTrustCalls } from "@openbot/team-client/trust-port";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useChannels } from "@/features/channels/components/use-channels";
import {
  selectLiveState,
  useApprovalRequests,
  useBrowserRequests,
} from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { mobileDeviceSeenStore, useDeviceSeenIds } from "@/shared/lib/device-seen-storage";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { POLL_INTERVALS_MS, useForegroundPoll } from "@/shared/lib/use-foreground-poll";

interface PolledDecisionSources {
  loopDecisions: readonly LoopDecision[];
  insightAlerts: readonly InsightAlert[];
  learningProposals: readonly DecisionQueueEntry[];
  guardrails: GuardrailsView | null;
}

const EMPTY_SOURCES: PolledDecisionSources = {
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
  const next: PolledDecisionSources = { ...previous, ...patch };
  sourcesByServer.set(serverId, next);
  for (const listener of sourceListeners) listener();
}

function subscribeSources(listener: () => void): () => void {
  sourceListeners.add(listener);
  return () => {
    sourceListeners.delete(listener);
  };
}

/** Shared optimistic-dismiss store per server so answering a decision hides it everywhere immediately. */
const dismissSetsByServer = new Map<string, ReturnType<typeof createOptimisticDismissSet>>();

function dismissSetFor(serverId: string) {
  let set = dismissSetsByServer.get(serverId);
  if (!set) {
    set = createOptimisticDismissSet();
    dismissSetsByServer.set(serverId, set);
  }
  return set;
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
  all: DecisionItem[];
  here: DecisionItem[];
  elsewhere: DecisionItem[];
  countsBySpace: Record<string, number>;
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
 * Unified owner decision queue for a server: merges live attention items, approvals, browser
 * takeovers, and foreground-polled loops, insight alerts, learning proposals, and guardrails,
 * partitioned by the active space with optimistic dismissal and rollback.
 */
export function useDecisionQueue(serverId: string, options: UseDecisionQueueOptions = {}): DecisionQueueHandle {
  const { poll = true, requireFocus = true } = options;
  const { t, format, sourceText: localizeSourceText } = useText();
  const actions = useMobileWorkspaceActions();
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );
  const agents = useMobileWorkspaceSelector((workspace) => workspace.agents);
  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);
  const approvals = useApprovalRequests(serverId);
  const browserRequests = useBrowserRequests(serverId);
  const seenInjections = useDeviceSeenIds("dismissed-injections", serverId);

  const selectRawAttention = useCallback(
    (): readonly AgentAttentionItem[] | undefined => liveState.get().attentionItems[serverId],
    [liveState, serverId],
  );
  const rawAttention = useSyncExternalStore(liveState.subscribe, selectRawAttention);

  const selectPolled = useCallback(() => readSources(serverId), [serverId]);
  const polled = useSyncExternalStore(subscribeSources, selectPolled);

  const dismissSet = dismissSetFor(serverId);
  const selectHiddenKeys = useCallback(() => dismissSet.keys(), [dismissSet]);
  const hiddenKeys = useSyncExternalStore(dismissSet.subscribe, selectHiddenKeys);

  const online = Boolean(server && showsOnline(server));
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
    return spaces.data.spaces.slice(0, MAX_LOOP_SPACES).map((space) => space.id);
  }, [spaces.available, spaces.currentSpaceId, spaces.data.spaces]);

  const pollLoops = useCallback(async () => {
    if (unsupportedRef.current.loops) return;
    const api = actions.channelsApi(serverId);
    const collected: LoopDecision[] = [];
    for (const spaceId of spaceIds) {
      try {
        const board = await api.workspaceLoops({ spaceId, decisionsOnly: true });
        for (const decision of board.decisions) {
          if (decision.status === "pending") collected.push(decision);
        }
      } catch (error: unknown) {
        if (isExpectedUnsupportedError(error)) {
          unsupportedRef.current.loops = true;
          writeSources(serverId, { loopDecisions: [] });
          return;
        }
        throw error;
      }
    }
    writeSources(serverId, { loopDecisions: collected });
  }, [actions, serverId, spaceIds]);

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

  const canPollFork = poll && online && forkHost;
  const canPollAdmin = canPollFork && isAdmin;

  const loopsPoller = useForegroundPoll({
    enabled: canPollFork,
    intervalMs: POLL_INTERVALS_MS.loops,
    run: pollLoops,
    tag: "decision-loops",
    requireFocus,
  });
  const insightPoller = useForegroundPoll({
    enabled: canPollAdmin,
    intervalMs: POLL_INTERVALS_MS.insight,
    run: pollInsight,
    tag: "decision-insight",
    requireFocus,
  });
  const proposalsPoller = useForegroundPoll({
    enabled: canPollAdmin,
    intervalMs: POLL_INTERVALS_MS.decisions,
    run: pollProposals,
    tag: "decision-proposals",
    requireFocus,
  });
  const guardrailsPoller = useForegroundPoll({
    enabled: canPollAdmin,
    intervalMs: POLL_INTERVALS_MS.alerts,
    run: pollGuardrails,
    tag: "decision-guardrails",
    requireFocus,
  });

  const refresh = useCallback(async () => {
    if (!online || !forkHost) return;
    const tasks: Promise<void>[] = [loopsPoller.trigger()];
    if (isAdmin) {
      tasks.push(insightPoller.trigger(), proposalsPoller.trigger(), guardrailsPoller.trigger());
    }
    await Promise.allSettled(tasks);
  }, [forkHost, guardrailsPoller, insightPoller, isAdmin, loopsPoller, online, proposalsPoller]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const channelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel])),
    [channelsState.channels],
  );
  const channelByThreadId = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const channel of channelsState.channels) {
      if (channel.archived || !channel.threads?.length) continue;
      for (const thread of channel.threads) {
        map.set(thread.threadId, { id: channel.id, name: channel.name });
      }
    }
    return map;
  }, [channelsState.channels]);
  const spaceNamesById = useMemo(
    () => new Map(spaces.data.spaces.map((space) => [space.id, space.name])),
    [spaces.data.spaces],
  );
  const seenInjectionSet = useMemo(() => new Set(seenInjections), [seenInjections]);

  const attention = useMemo(
    () =>
      needsYouItems({
        items: rawAttention ?? null,
        prompts: [],
        approvals,
        takeovers: browserRequests,
      }),
    [approvals, browserRequests, rawAttention],
  );

  const rawQueue = useMemo(() => {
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
    t,
  ]);

  // Drop stale optimistic keys once the host queue no longer reports them.
  useEffect(() => {
    dismissSet.reconcile(rawQueue.map((item) => item.key));
  }, [dismissSet, rawQueue]);

  const all = useMemo(
    () => (hiddenKeys.size > 0 ? rawQueue.filter((item) => !hiddenKeys.has(item.key)) : rawQueue),
    [hiddenKeys, rawQueue],
  );

  const partition = useMemo<DecisionSpacePartition<DecisionItem>>(
    () => partitionDecisionsBySpace(all, spaces.currentSpaceId, spaces.available),
    [all, spaces.available, spaces.currentSpaceId],
  );

  const approveOrDeny = useCallback(
    async (item: DecisionItem, allow: boolean, note?: string) => {
      if (item.source.kind !== "attention") return;
      const source = item.source;
      await dismissSet.run(item.key, async () => {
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
    [actions, dismissSet, serverId, t],
  );

  const chooseOption = useCallback(
    async (item: DecisionItem, label: string) => {
      if (item.source.kind !== "attention") return;
      const requestId = item.source.item.requestId;
      await dismissSet.run(item.key, async () => {
        await actions.respondToTaskPrompt(
          { requestId, answers: { [UI_CONFIRM_ACTION_QUESTION_ID]: [label] } },
          serverId,
        );
      });
    },
    [actions, dismissSet, serverId],
  );

  const answerLoop = useCallback(
    async (item: DecisionItem, decision: "approve" | "reject", note?: string) => {
      if (item.source.kind !== "loop-decision") return;
      const decisionId = item.source.decision.id;
      const trimmedNote = note?.trim();
      await dismissSet.run(item.key, async () => {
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
    [actions, dismissSet, serverId],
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
        await dismissSet.run(item.key, async () => {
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
    [actions, answerLoop, dismissSet, serverId, t],
  );

  const decideProposal = useCallback(
    async (item: DecisionItem, decision: "approve" | "dismiss") => {
      if (item.source.kind !== "learning-proposal") return;
      const entryId = item.source.entry.id;
      await dismissSet.run(item.key, async () => {
        await hostEfficiencyCalls(() => actions.teamApi(serverId)).decideQueue(entryId, decision);
        writeSources(serverId, {
          learningProposals: readSources(serverId).learningProposals.filter((entry) => entry.id !== entryId),
        });
      });
    },
    [actions, dismissSet, serverId],
  );

  const resumePause = useCallback(
    async (item: DecisionItem) => {
      if (item.source.kind !== "guardrail-pause") return;
      const { scope, id } = item.source.pause;
      await dismissSet.run(item.key, async () => {
        const next = await hostTrustCalls(() => actions.teamApi(serverId)).guardrails.resume(scope, id);
        writeSources(serverId, { guardrails: next });
      });
    },
    [actions, dismissSet, serverId],
  );

  const allowInjectionOnce = useCallback(
    async (item: DecisionItem) => {
      if (item.source.kind !== "injection-blocked") return;
      const eventId = item.source.event.id;
      await dismissSet.run(item.key, async () => {
        const allowOnce = hostTrustCalls(() => actions.teamApi(serverId)).guardrails.allowOnce;
        if (allowOnce) {
          const next = await allowOnce(eventId);
          writeSources(serverId, { guardrails: next });
        }
        mobileDeviceSeenStore.add("dismissed-injections", serverId, eventId);
      });
    },
    [actions, dismissSet, serverId],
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
      await dismissSet.run(item.key, async () => {
        const next = await actions.channelsApi(serverId).workspaceInsightAction({
          kind: "alert-dismiss",
          alertId,
        });
        writeSources(serverId, { insightAlerts: next.alerts });
      });
    },
    [actions, dismissSet, serverId],
  );

  const openItem = useCallback(
    (item: DecisionItem) => {
      void haptics.impact("soft");
      switch (item.source.kind) {
        case "loop-decision":
          router.push({
            pathname: "/business/loops",
            params: {
              serverId,
              loopId: item.source.decision.loopId,
              decisionId: item.source.decision.id,
            },
          });
          return;
        case "insight-alert":
          router.push({ pathname: "/business/money", params: { serverId, tab: "briefing" } });
          return;
        case "learning-proposal": {
          const entrySource = item.source.entry.source;
          const tab = entrySource === "playbook" ? "playbooks" : entrySource === "learning" ? "learning" : "reviews";
          router.push({ pathname: "/business/reviews", params: { serverId, tab } });
          return;
        }
        case "guardrail-pause":
        case "injection-blocked":
          router.push({ pathname: "/business/trust", params: { serverId, tab: "guardrails" } });
          return;
        case "attention":
          if (item.channelId) {
            actions.spacesStore.followConversation(serverId, { channelId: item.channelId });
            router.push({ pathname: "/channel/[channelId]", params: { channelId: item.channelId, serverId } });
            return;
          }
          if (item.agentId) {
            actions.spacesStore.followConversation(serverId, { agentId: item.agentId });
            router.push({ pathname: "/chat/[agentId]", params: { agentId: item.agentId } });
          }
          return;
      }
    },
    [actions.spacesStore, serverId],
  );

  return {
    all,
    here: partition.here,
    elsewhere: partition.elsewhere,
    countsBySpace: partition.countsBySpace,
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
  };
}
