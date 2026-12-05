import {
  type AgentAttentionItem,
  type BusyMessageMode,
  canAdministerServer,
  DEFAULT_BUSY_MESSAGE_MODE,
  inputEscalationsForDelegator,
  type RespondToPromptInput,
} from "@openbot/contracts/ipc";
import { UI_CONFIRM_ACTION_QUESTION_ID } from "@openbot/contracts/ui-blocks";
import {
  type TeammatePromptEvent,
  teammateRequestsFor,
  teammateRequestViews,
} from "@openbot/team-client/teammate-requests";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { useQuery } from "@tanstack/react-query";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { type ParamListBase, useNavigation } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { useMobileSession, useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useBrowserFeature } from "@/features/browser/components/use-browser-feature";
import { ChatChannelWorkRow } from "@/features/channels/components/chat-channel-work-row";
import { useWorkChannelForThread } from "@/features/channels/components/use-channels";
import { PinnedCards } from "@/features/needs-you/components/pinned-cards";
import { useAgentViewOnly } from "@/features/servers/model/use-server-roles";
import { useAgentActivity } from "@/features/workspace/components/use-agent-activity";
import {
  useAgentFailedTurn,
  useApprovalRequests,
  useAttentionItems,
  useBrowserRequests,
  useConversationError,
  useInputEscalations,
} from "@/features/workspace/components/use-live-workspace";
import {
  type MobileAgent,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { openTurnActivity } from "@/features/workspace/model/agent-activity";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { openAgentChat, pushGuarded } from "@/shared/lib/app-navigation";
import { useText } from "@/shared/lib/text";
import {
  hydrateWorkspaceLocalStores,
  mobileWorkspaceDraftsStore,
  mobileWorkspaceFrecencyStore,
} from "@/shared/lib/workspace-local-stores";
import { chatRowIndex, latestReadableMessage, projectChatMessages, withFailureReasons } from "../model/chat-messages";
import { useAgentMentionSkills } from "../model/use-agent-mention-skills";
import { ChatErrorBanner } from "./chat-error-banner";
import { ChatTaskRows, useOpenAgentTasks } from "./chat-task-rows";
import { ChatView } from "./chat-view";
import { TeammateRequestCard } from "./teammate-request-card";
import { useChatQueue } from "./use-chat-queue";
import { useQuestionPrompt } from "./use-question-prompt";

function serverAgentsIdentityKey(agents: readonly MobileAgent[], serverId: string): string {
  const parts: string[] = [];
  for (const item of agents) {
    if (item.serverId !== serverId) continue;
    parts.push(
      JSON.stringify([
        item.id,
        item.serverId,
        item.name,
        item.avatarUrl === undefined ? 0 : item.avatarUrl,
        item.avatarSeed === undefined ? 0 : item.avatarSeed,
        item.avatarHue === undefined ? 0 : item.avatarHue,
        item.sleepingSince === undefined ? 0 : item.sleepingSince,
        item.faceStyle === undefined ? 0 : item.faceStyle,
        item.faceSeed === undefined ? 0 : item.faceSeed,
        item.faceSkin === undefined ? 0 : item.faceSkin,
        item.provider === undefined ? 0 : item.provider,
        item.model === undefined ? 0 : item.model,
      ]),
    );
  }
  return parts.join("\n");
}

/** `focusMessageId` opens the chat at a message from search instead of at the latest message. */
export function MobileChatView({
  agent,
  focusMessageId,
  onLeave,
}: {
  agent: MobileAgent;
  focusMessageId?: string;
  onLeave: () => void;
}) {
  const { t } = useText();
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const workspace = useMobileWorkspaceReader();
  const serverAgentsKey = useMobileWorkspaceSelector((current) =>
    serverAgentsIdentityKey(current.agents, agent.serverId),
  );
  const serverAgents = useMemo(() => {
    void serverAgentsKey;
    return workspace().agents.filter((item) => item.serverId === agent.serverId);
  }, [serverAgentsKey, workspace, agent.serverId]);
  const conversationStore = useMobileWorkspaceSelector((current) => current.conversationStore);
  const server = useMobileWorkspaceSelector((current) => current.servers.find((item) => item.id === agent.serverId));
  const draftKey = useMemo(
    () =>
      mobileWorkspaceDraftsStore.draftKey({
        serverId: agent.serverId,
        kind: "agent",
        targetId: agent.id,
      }),
    [agent.serverId, agent.id],
  );
  const [initialDraft, setInitialDraft] = useState(() => mobileWorkspaceDraftsStore.get(draftKey)?.text ?? "");
  useEffect(() => {
    void hydrateWorkspaceLocalStores().then(() => {
      mobileWorkspaceFrecencyStore.record(agentDmConversationId(agent.id));
      const saved = mobileWorkspaceDraftsStore.get(draftKey)?.text ?? "";
      if (saved) setInitialDraft((current) => current || saved);
    });
  }, [agent.id, draftKey]);
  const handleDraftChange = useCallback(
    (text: string) => {
      mobileWorkspaceDraftsStore.set({
        key: draftKey,
        serverId: agent.serverId,
        kind: "agent",
        targetId: agent.id,
        text,
      });
    },
    [draftKey, agent.serverId, agent.id],
  );
  const loadConversation = useMobileWorkspaceSelector((current) => current.loadConversation);
  const loadConversationAround = useMobileWorkspaceSelector((current) => current.loadConversationAround);
  const loadLatestMessages = useMobileWorkspaceSelector((current) => current.loadLatestMessages);
  const loadOlderMessages = useMobileWorkspaceSelector((current) => current.loadOlderMessages);
  const markAgentRead = useMobileWorkspaceSelector((current) => current.markAgentRead);
  const respondToPrompt = useCallback(
    (agentId: string, input: RespondToPromptInput) => workspace().respondToPrompt(agentId, input),
    [workspace],
  );
  const subscribe = useCallback(
    (notify: () => void) => conversationStore.subscribe(agent.id, notify),
    [agent.id, conversationStore],
  );
  const snapshot = useCallback(() => conversationStore.get(agent.id), [agent.id, conversationStore]);
  const stopTurn = useCallback(
    (turnId: string) => workspace().interruptTurn(agent.id, turnId, agent.serverId),
    [agent.id, agent.serverId, workspace],
  );
  const conversation = useSyncExternalStore(subscribe, snapshot);
  const mentionAgents = useMemo(() => serverAgents.filter((item) => item.id !== agent.id), [serverAgents, agent.id]);
  const memberId = server?.membershipId ?? null;
  const accountUserId = useMobileSession().session?.user.id ?? null;
  const projected = useMemo(
    () => projectChatMessages(conversation?.messages ?? [], memberId, accountUserId),
    [conversation?.messages, memberId, accountUserId],
  );
  const references = useMemo(
    () => projectChatMessages(Object.values(conversation?.references ?? {}), memberId, accountUserId),
    [conversation?.references, memberId, accountUserId],
  );
  const tasks = useOpenAgentTasks(agent.serverId, agent.id);
  const liveActivity = openTurnActivity(useAgentActivity(agent.id), conversation);
  const threadId = conversation?.threadId ?? null;
  // A turn on another thread, such as channel work, is not this chat's work, as on desktop. A host
  // with channel-attention-v1 names the channel of the thread, and a row below opens it.
  const otherThread = Boolean(liveActivity?.threadId && threadId && liveActivity.threadId !== threadId);
  const workChannel = useWorkChannelForThread(agent.serverId, otherThread ? liveActivity?.threadId : null);
  // A task turn is the task's work, not this chat's: its row below says that the agent works.
  const activity =
    otherThread || (liveActivity?.turnId && tasks.some((task) => task.activeTurnId === liveActivity.turnId))
      ? undefined
      : liveActivity;
  const serverApprovals = useApprovalRequests(agent.serverId);
  const serverBrowserRequests = useBrowserRequests(agent.serverId);
  const serverAttentionItems = useAttentionItems(agent.serverId);
  const serverEscalations = useInputEscalations(agent.serverId);
  const browserAllowed = useBrowserFeature();
  const browserViewAvailable = useMobileWorkspaceSelector((current) => current.browserViewSupport(agent.serverId).view);
  // As on the desktop, only this chat's thread. A channel task of the same agent asks in the channel.
  const approvals = useMemo(
    () =>
      serverApprovals.filter(
        (approval) => approval.agentId === agent.id && (threadId === null || approval.threadId === threadId),
      ),
    [serverApprovals, agent.id, threadId],
  );
  // The history and the queue load again when the connection is back, so they read the live state.
  const online = server?.state === "online";
  const serverOnline = showsOnline(server);
  const queryScope = useQueryScope();
  const canManageAgentHostSettings = useMobileWorkspaceSelector((current) =>
    current.canManageAgentHostSettings(agent.serverId),
  );
  const hostSettingsQuery = useQuery({
    queryKey: queryKeys.agentRecord(queryScope, agent.serverId, agent.id, "host"),
    queryFn: () => workspace().loadAgentHostSettings(agent.id, agent.serverId),
    enabled: online && canManageAgentHostSettings && canAdministerServer(server?.role),
    staleTime: 60_000,
    retry: false,
  });
  const busyMessageMode: BusyMessageMode = hostSettingsQuery.data
    ? (hostSettingsQuery.data.busyMessageMode ?? hostSettingsQuery.data.defaultBusyMessageMode)
    : DEFAULT_BUSY_MESSAGE_MODE;
  const activeTurnId = serverOnline ? (conversation?.activeTurnId ?? null) : null;
  const delegatorPromptEscalations = useMemo(
    () => inputEscalationsForDelegator(serverEscalations, agent.id).filter((item) => item.kind === "prompt"),
    [serverEscalations, agent.id],
  );
  const escalatedPromptAgentKey = useMemo(
    () => [...new Set(delegatorPromptEscalations.map((item) => item.agentId))].sort().join("\n"),
    [delegatorPromptEscalations],
  );
  const [teammateStoreTick, setTeammateStoreTick] = useState(0);
  useEffect(() => {
    if (!escalatedPromptAgentKey) return;
    const ids = escalatedPromptAgentKey.split("\n");
    const unsubscribes = ids.map((id) =>
      conversationStore.subscribe(id, () => setTeammateStoreTick((tick) => tick + 1)),
    );
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [conversationStore, escalatedPromptAgentKey]);
  const loadedEscalationKeys = useRef(new Set<string>());
  useEffect(() => {
    if (!online || delegatorPromptEscalations.length === 0) return;
    for (const escalation of delegatorPromptEscalations) {
      const requestKey = `${escalation.agentId}\n${String(escalation.requestId)}`;
      const existing = conversationStore
        .get(escalation.agentId)
        ?.messages.find(
          (item) =>
            item.questionPrompt &&
            !item.questionPrompt.resolution &&
            String(item.questionPrompt.requestId) === String(escalation.requestId),
        );
      if (existing || loadedEscalationKeys.current.has(requestKey)) continue;
      const attention = serverAttentionItems.find(
        (item) => item.agentId === escalation.agentId && String(item.requestId) === String(escalation.requestId),
      );
      if (
        attention?.kind === "api-key" ||
        (attention?.kind === "form" && attention.decision === true && Boolean(attention.options?.length))
      ) {
        continue;
      }
      loadedEscalationKeys.current.add(requestKey);
      void loadConversation(escalation.agentId, agent.serverId).catch(() => {
        loadedEscalationKeys.current.delete(requestKey);
      });
    }
  }, [online, delegatorPromptEscalations, conversationStore, serverAttentionItems, loadConversation, agent.serverId]);
  const teammatePrompts = useMemo<TeammatePromptEvent[]>(() => {
    // Re-read when any escalated teammate's conversation updates in the store.
    void teammateStoreTick;
    return delegatorPromptEscalations.map((escalation) => {
      const loadedPrompt = conversationStore
        .get(escalation.agentId)
        ?.messages.find(
          (item) =>
            item.questionPrompt &&
            !item.questionPrompt.resolution &&
            String(item.questionPrompt.requestId) === String(escalation.requestId),
        )?.questionPrompt;
      if (loadedPrompt) {
        return {
          type: "prompt",
          agentId: escalation.agentId,
          threadId: escalation.threadId,
          turnId: escalation.turnId,
          requestId: escalation.requestId,
          questions: loadedPrompt.questions,
        };
      }
      const attention = serverAttentionItems.find(
        (item) => item.agentId === escalation.agentId && String(item.requestId) === String(escalation.requestId),
      );
      if (attention?.kind === "form" && attention.decision === true && attention.options?.length) {
        return {
          type: "prompt",
          agentId: escalation.agentId,
          threadId: escalation.threadId,
          turnId: escalation.turnId,
          requestId: escalation.requestId,
          questions: [
            {
              id: UI_CONFIRM_ACTION_QUESTION_ID,
              header: attention.summary ?? "",
              question: attention.summary ?? "",
              isSecret: false,
              options: attention.options.map((option) => ({ label: option.label, description: "" })),
            },
          ],
        };
      }
      const isPrivate = attention?.kind === "api-key";
      return {
        type: "prompt",
        agentId: escalation.agentId,
        threadId: escalation.threadId,
        turnId: escalation.turnId,
        requestId: escalation.requestId,
        questions: isPrivate
          ? [
              {
                id: "private",
                header: attention?.summary ?? "",
                question: attention?.summary ?? "",
                isSecret: true,
                options: null,
              },
            ]
          : [],
      };
    });
  }, [teammateStoreTick, delegatorPromptEscalations, conversationStore, serverAttentionItems]);
  const teammateSources = useMemo(
    () =>
      teammateRequestsFor(agent.id, {
        escalations: serverEscalations,
        agents: serverAgents,
        prompts: teammatePrompts,
        approvals: serverApprovals,
        takeovers: serverBrowserRequests,
      }),
    [agent.id, serverEscalations, serverAgents, teammatePrompts, serverApprovals, serverBrowserRequests],
  );
  const teammateRequests = useMemo(
    () =>
      teammateRequestViews(teammateSources, {
        name: (candidate) => candidate?.name ?? t("mobile.workspace.needsYou.unknownAgent"),
        answer: async (teammateId, requestId, answers) => {
          try {
            await workspace().respondToTaskPrompt({ requestId, answers }, agent.serverId);
            void loadConversation(teammateId, agent.serverId).catch(() => undefined);
            return true;
          } catch {
            return false;
          }
        },
        respondToApproval: async (_teammateId, requestId, decision) => {
          try {
            await workspace().respondToApproval(agent.serverId, { requestId, decision });
            return true;
          } catch {
            return false;
          }
        },
        open: (teammateId) => {
          openAgentChat(teammateId);
        },
      }),
    [teammateSources, t, workspace, agent.serverId, loadConversation],
  );
  const attentionByKey = useMemo(() => {
    const map = new Map<string, AgentAttentionItem>();
    for (const item of serverAttentionItems) map.set(`${item.agentId}\n${String(item.requestId)}`, item);
    return map;
  }, [serverAttentionItems]);
  const takeoverByKey = useMemo(() => {
    const map = new Map<string, (typeof serverBrowserRequests)[number]>();
    for (const item of serverBrowserRequests) map.set(`${item.agentId}\n${String(item.requestId)}`, item);
    return map;
  }, [serverBrowserRequests]);
  const queue = useChatQueue(agent.id, agent.serverId, online, activeTurnId, conversation?.messages);
  const messages = useMemo(() => withFailureReasons(projected, queue.deliveries), [projected, queue.deliveries]);
  const [historyLoadFailed, setHistoryLoadFailed] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  // The message from search, until the chat shows it. `loaded` is set when its page is in the store.
  const [focus, setFocus] = useState(focusMessageId ? { messageId: focusMessageId, loaded: false } : null);
  const focusRef = useRef(focus);
  useEffect(() => {
    focusRef.current = focus;
  }, [focus]);
  const lastFocusMessageIdRef = useRef(focusMessageId);
  const clearFocus = useCallback(() => {
    focusRef.current = null;
    setFocus(null);
    if (lastFocusMessageIdRef.current !== undefined) {
      lastFocusMessageIdRef.current = undefined;
      navigation.setParams({ messageId: undefined });
    }
  }, [navigation]);
  const request = useRef(0);
  const fetchHistory = useCallback(() => {
    if (!online) return;
    const id = ++request.current;
    setHistoryLoadFailed(false);
    const messageId = focusRef.current?.loaded === false ? focusRef.current.messageId : null;
    const load = async () => {
      if (messageId && !conversationStore.get(agent.id)?.messages.some((message) => message.id === messageId)) {
        if (!(await loadConversationAround(agent.id, messageId, agent.serverId))) {
          // The host no longer has the message. The chat opens at the latest message.
          if (request.current === id) clearFocus();
          await loadLatestMessages(agent.id, agent.serverId);
          return;
        }
      }
      // The list can show the message, and clear the focus, before the request ends.
      if (messageId && request.current === id) {
        if (focusRef.current?.messageId === messageId) focusRef.current = { messageId, loaded: true };
        setFocus((current) => (current?.messageId === messageId ? { messageId, loaded: true } : current));
      }
      // Events keep a loaded chat up to date while the connection stays, so it opens without a read.
      if (conversationStore.isUpToDate(agent.id)) return;
      // The chat shows the messages that the phone kept while the latest page loads.
      const kept = Boolean(conversationStore.get(agent.id));
      if (kept) setCatchingUp(true);
      try {
        // A latest page that meets the window around the message joins the two.
        await loadConversation(agent.id, agent.serverId);
      } finally {
        if (kept && request.current === id) setCatchingUp(false);
      }
    };
    void load().catch(() => {
      if (request.current !== id) return;
      setHistoryLoadFailed(true);
      // Show what the phone has rather than wait for a message that did not load.
      clearFocus();
    });
  }, [
    agent.id,
    agent.serverId,
    online,
    conversationStore,
    loadConversation,
    loadConversationAround,
    loadLatestMessages,
    clearFocus,
  ]);
  useEffect(() => {
    if (lastFocusMessageIdRef.current === focusMessageId) return;
    lastFocusMessageIdRef.current = focusMessageId;
    const next = focusMessageId ? { messageId: focusMessageId, loaded: false } : null;
    focusRef.current = next;
    setFocus(next);
    if (focusMessageId) fetchHistory();
  }, [focusMessageId, fetchHistory]);
  useEffect(() => {
    fetchHistory();
    return () => {
      request.current += 1;
      // A run that ends after this cleanup does not clear the flag.
      setCatchingUp(false);
    };
  }, [fetchHistory]);
  const detached = conversation?.detached ?? false;
  // A message in the store that the chat shows no row for, such as a thinking step.
  const focusRowMissing = focus?.loaded === true && chatRowIndex(messages, focus.messageId) < 0;
  useEffect(() => {
    if (!focusRowMissing) return;
    clearFocus();
    if (detached) void loadLatestMessages(agent.id, agent.serverId).catch(() => undefined);
  }, [focusRowMissing, detached, agent.id, agent.serverId, loadLatestMessages, clearFocus]);
  const showLatestMessages = useCallback(
    () => loadLatestMessages(agent.id, agent.serverId),
    [agent.id, agent.serverId, loadLatestMessages],
  );
  const loadOlder = useCallback(() => {
    void loadOlderMessages(agent.id, agent.serverId);
  }, [agent.id, agent.serverId, loadOlderMessages]);
  const target = useMemo(() => ({ ...agent, kind: "agent" as const }), [agent]);
  const latest = latestReadableMessage(conversation?.messages ?? []);
  const latestId = latest?.id;
  const markRead = useCallback(() => {
    if (latestId) markAgentRead(agent.id, latestId, agent.serverId);
  }, [agent.id, agent.serverId, latestId, markAgentRead]);
  const activePrompt = messages.findLast(
    (message) =>
      message.kind === "question" &&
      !message.prompt.resolution &&
      Boolean(conversation?.activeTurnId) &&
      message.turnId === conversation?.activeTurnId,
  );
  const viewOnly = useAgentViewOnly(agent.serverId, agent.id);
  const mentionSkills = useAgentMentionSkills(agent.id, agent.serverId, serverOnline);
  const questionForm = useQuestionPrompt(
    agent.id,
    activePrompt?.kind === "question" ? activePrompt : undefined,
    serverOnline && !viewOnly,
    respondToPrompt,
  );
  const workActivity = workChannel ? liveActivity : undefined;
  const failedTurnId = useAgentFailedTurn(agent.serverId, agent.id);
  const conversationError = useConversationError(agent.serverId, agent.id);
  const dismissError = useCallback(
    () => workspace().dismissConversationError(agent.serverId, agent.id),
    [workspace, agent.serverId, agent.id],
  );
  const acknowledgeFailure = useCallback(
    (turnId: string) => void workspace().acknowledgeAgentFailure(agent.id, turnId, agent.serverId),
    [workspace, agent.id, agent.serverId],
  );
  // One element while its inputs stay, so a new render of this screen does not draw the list again.
  const activityAccessory = useMemo(
    () => (
      <>
        {workChannel && workActivity ? (
          <ChatChannelWorkRow channel={workChannel} activity={workActivity} serverId={agent.serverId} />
        ) : null}
        <ChatTaskRows tasks={tasks} serverId={agent.serverId} />
        <ChatErrorBanner
          error={conversationError}
          failedTurnId={failedTurnId}
          onDismissError={dismissError}
          onAcknowledgeFailure={acknowledgeFailure}
        />
        <PinnedCards serverId={agent.serverId} agentId={agent.id} canAnswer={serverOnline && !viewOnly} />
      </>
    ),
    [
      workChannel,
      workActivity,
      tasks,
      conversationError,
      failedTurnId,
      dismissError,
      acknowledgeFailure,
      agent.serverId,
      agent.id,
      serverOnline,
      viewOnly,
    ],
  );
  const canAnswerTeammate = serverOnline && !viewOnly;
  const composerAccessory = useMemo(() => {
    if (!canAnswerTeammate || teammateRequests.length === 0) return null;
    const cards = teammateRequests.map((view) => {
      const requestId = view.key.split("\n")[2] ?? "";
      const lookupKey = `${view.agentId}\n${requestId}`;
      const attention = attentionByKey.get(lookupKey);
      const takeover = view.kind === "browser-takeover" ? takeoverByKey.get(lookupKey) : undefined;
      const openBrowser =
        view.kind === "browser-takeover" && browserAllowed && browserViewAvailable
          ? () =>
              pushGuarded({
                pathname: "/browser/[agentId]",
                params: {
                  agentId: view.agentId,
                  serverId: agent.serverId,
                  ...(takeover?.tabId ? { tabId: takeover.tabId } : {}),
                },
              })
          : undefined;
      return (
        <TeammateRequestCard
          key={view.key}
          request={view}
          attention={attention}
          canAnswer={canAnswerTeammate}
          onOpenBrowser={openBrowser}
        />
      );
    });
    if (cards.length === 1) return <View className="px-4 pb-2">{cards}</View>;
    return (
      <ScrollView
        style={{ maxHeight: 260 }}
        contentContainerClassName="gap-2 px-4 pb-2"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {cards}
      </ScrollView>
    );
  }, [
    canAnswerTeammate,
    teammateRequests,
    attentionByKey,
    takeoverByKey,
    browserAllowed,
    browserViewAvailable,
    agent.serverId,
  ]);
  return (
    <ChatView
      target={target}
      queue={queue}
      agents={serverAgents}
      mentionAgents={mentionAgents}
      mentionSkills={mentionSkills}
      projectedMessages={messages}
      referenceMessages={references}
      ready={Boolean(conversation)}
      historyLoadFailed={historyLoadFailed}
      // The phone keeps a message while the server is offline and sends it when it is back.
      canSend={!viewOnly}
      readOnly={viewOnly}
      busyMessageMode={busyMessageMode}
      notice={viewOnly ? t("mobile.chat.viewOnly") : null}
      activity={serverOnline ? activity : undefined}
      activeTurnId={activeTurnId}
      stopTurn={stopTurn}
      questionForm={questionForm}
      activityAccessory={activityAccessory}
      composerAccessory={composerAccessory}
      threadId={threadId}
      approvals={approvals}
      readBoundary={latest ? `${latest.id}:${latest.status}` : null}
      markRead={markRead}
      fetchHistory={fetchHistory}
      hasOlder={conversation?.pageInfo.hasOlder ?? false}
      olderLoading={conversation?.olderLoading ?? false}
      olderError={conversation?.olderError ?? false}
      loadOlder={loadOlder}
      focusMessageId={focus?.messageId ?? null}
      // Offline, the chat shows what the phone has and moves to the message when its page loads.
      holdOpening={focus !== null && online}
      catchingUp={catchingUp}
      onFocusPlaced={clearFocus}
      detached={detached}
      showLatestMessages={showLatestMessages}
      onLeave={onLeave}
      initialDraft={initialDraft}
      onDraftChange={handleDraftChange}
    />
  );
}
