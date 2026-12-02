import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_CONVERSATION_UNREAD_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { type createRemoteReadRefresh, mergeRemoteUnreadIds, runTeamEffect } from "@openbot/team-client";
import { Effect } from "effect";
import { type RefObject, useCallback, useEffect, useRef } from "react";
import { showFailureAlert, showWarningAlert } from "@/features/analytics/failure-reports";
import type { WorkspaceRequest } from "@/features/workspace/context/host-request-actions";
import { decodeConversationPage } from "@/features/workspace/model/conversation";
import type { MobileConversationStore } from "@/features/workspace/model/conversation-store";
import type { LiveWorkspaceStore } from "@/features/workspace/model/live-workspace-store";
import { hasCapability, type ServerCapabilities } from "@/features/workspace/model/server-capabilities";
import { decodeConversationReads } from "@/features/workspace/model/workspace-records";
import type { MobileAgent, MobileWorkspaceContextValue } from "@/features/workspace/model/workspace-types";
import { currentText } from "@/shared/lib/text";

const TRAILING_READ_DEBOUNCE_MS = 300;

export interface RefreshConversationReadsOptions {
  /** Custom transport reader (used during `loadServer` before `connectionWaits` settles). */
  read?: () => Promise<Record<string, { unreadCount: number }>>;
  /** Extra currency guard for `loadServer` attempts. */
  isCurrent?: () => boolean;
  /** Runs right away instead of waiting for the trailing debounce window. */
  immediate?: boolean;
}

/**
 * The read state of the agent chats: the host's unread counts, and the read cursors that this phone
 * writes. Each returned function is stable for the session.
 */
export function useConversationReads({
  liveState,
  readRefresh,
  request,
  loadConversation,
  conversationStore,
  loadGeneration,
  removedServers,
  capabilities,
  activeServerId,
  agents,
}: {
  liveState: LiveWorkspaceStore;
  readRefresh: ReturnType<typeof createRemoteReadRefresh>;
  request: WorkspaceRequest;
  loadConversation: MobileWorkspaceContextValue["loadConversation"];
  conversationStore: MobileConversationStore;
  /** Changes when the app leaves or another server is selected, so older reads do not apply. */
  loadGeneration: RefObject<number>;
  removedServers: RefObject<Set<string>>;
  capabilities: ServerCapabilities;
  activeServerId: RefObject<string | null>;
  agents: RefObject<MobileAgent[]>;
}) {
  const readWrites = useRef(new Map<string, Promise<void>>());
  const lastReadMessageIds = useRef(new Map<string, string>());
  const readLoads = useRef(new Map<string, { promise: Promise<void>; again: boolean }>());
  const readTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastReadFinishedAt = useRef(new Map<string, number>());

  useEffect(
    () => () => {
      for (const timer of readTimers.current.values()) clearTimeout(timer);
      readTimers.current.clear();
    },
    [],
  );

  /** Applies host read state. The Live Activity also shows the message counts. */
  const applyConversationReads = useCallback(
    (reads: Record<string, { unreadCount: number; throughMessageId?: string | null }>) => {
      for (const [agentId, read] of Object.entries(reads)) {
        if (read.unreadCount > 0) lastReadMessageIds.current.delete(agentId);
        else if (read.throughMessageId) lastReadMessageIds.current.set(agentId, read.throughMessageId);
      }
      liveState.update("unreadAgentIds", (current) => mergeRemoteUnreadIds(current, reads));
      liveState.update("unreadCounts", (current) => {
        let next: Record<string, number> | null = null;
        for (const [agentId, read] of Object.entries(reads)) {
          if (current[agentId] === read.unreadCount) continue;
          next ??= { ...current };
          next[agentId] = read.unreadCount;
        }
        return next ?? current;
      });
    },
    [liveState],
  );

  /**
   * Reads the host read state. Concurrent callers share the active read via `readLoads`; trailing
   * calls arriving during or right after a read coalesce into one debounced refresh (~300ms).
   */
  const refreshConversationReads = useCallback(
    (serverId = activeServerId.current, options?: RefreshConversationReadsOptions): Promise<void> => {
      if (!serverId || removedServers.current.has(serverId)) return Promise.resolve();

      const scheduleTrailing = () => {
        const existingTimer = readTimers.current.get(serverId);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          readTimers.current.delete(serverId);
          if (removedServers.current.has(serverId)) return;
          void refreshConversationReads(serverId, { immediate: true }).catch(() => undefined);
        }, TRAILING_READ_DEBOUNCE_MS);
        readTimers.current.set(serverId, timer);
      };

      const pending = readLoads.current.get(serverId);
      if (pending && !options?.read) {
        pending.again = true;
        return pending.promise;
      }

      if (!options?.immediate) {
        if (readTimers.current.has(serverId)) {
          scheduleTrailing();
          return Promise.resolve();
        }
        const lastFinished = lastReadFinishedAt.current.get(serverId);
        if (lastFinished !== undefined && Date.now() - lastFinished < TRAILING_READ_DEBOUNCE_MS) {
          scheduleTrailing();
          return Promise.resolve();
        }
      }

      const existingTimer = readTimers.current.get(serverId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        readTimers.current.delete(serverId);
      }

      const read = () =>
        runTeamEffect(
          readRefresh.refresh(
            serverId,
            () =>
              Effect.tryPromise(() =>
                options?.read
                  ? options.read()
                  : request(
                      "GET",
                      TEAM_API_ROUTES.agents.conversationReads,
                      decodeConversationReads,
                      undefined,
                      serverId,
                    ),
              ),
            applyConversationReads,
            () => (options?.isCurrent ? options.isCurrent() : true) && !removedServers.current.has(serverId),
          ),
        );

      const load = { again: false, promise: Promise.resolve() };
      load.promise = read().finally(() => {
        if (readLoads.current.get(serverId) === load) readLoads.current.delete(serverId);
        lastReadFinishedAt.current.set(serverId, Date.now());
        if (load.again && !removedServers.current.has(serverId)) scheduleTrailing();
      });
      readLoads.current.set(serverId, load);
      return load.promise;
    },
    [request, readRefresh, applyConversationReads, activeServerId, removedServers],
  );

  const isAlreadyReadForMessage = useCallback(
    (serverId: string, agentId: string, throughMessageId: string, ignorePendingWrite: boolean): boolean => {
      const state = liveState.get();
      if (state.unreadCounts[agentId] !== 0 || state.unreadAgentIds.includes(agentId)) return false;
      if (lastReadMessageIds.current.get(agentId) === throughMessageId) return true;
      const cachedReadState = conversationStore.get(agentId)?.readState;
      if (cachedReadState?.unreadCount === 0 && cachedReadState.throughMessageId === throughMessageId) return true;
      if (
        !readLoads.current.has(serverId) &&
        !readTimers.current.has(serverId) &&
        (ignorePendingWrite || !readWrites.current.has(agentId)) &&
        !state.activityByServer[serverId]?.[agentId]
      ) {
        return true;
      }
      return false;
    },
    [conversationStore, liveState],
  );

  /**
   * Writes one agent's read cursor on `serverId` after its earlier writes. It rejects when the host refuses it.
   */
  const writeAgentRead = useCallback(
    (agentId: string, visibleMessageId?: string | null, serverId = activeServerId.current): Promise<void> => {
      if (!serverId) return Promise.resolve();
      const hadUnreadBeforeWrite = liveState.get().unreadAgentIds.includes(agentId);
      if (visibleMessageId === null) {
        lastReadMessageIds.current.delete(agentId);
      } else if (
        visibleMessageId !== undefined &&
        isAlreadyReadForMessage(serverId, agentId, visibleMessageId, false)
      ) {
        return Promise.resolve();
      }
      const isCurrentRead = readRefresh.invalidate(serverId);
      const generation = loadGeneration.current;
      liveState.update("unreadAgentIds", (current) => {
        if (visibleMessageId === null) return current.includes(agentId) ? current : [...current, agentId];
        return current.includes(agentId) ? current.filter((id) => id !== agentId) : current;
      });
      const write = (readWrites.current.get(agentId) ?? Promise.resolve())
        .then(async () => {
          if (generation !== loadGeneration.current) return;
          const cached = conversationStore.get(agentId);
          // A window around a searched message, or a chat that missed changes, does not hold the latest message.
          const snapshot =
            visibleMessageId !== undefined
              ? null
              : cached && conversationStore.isUpToDate(agentId)
                ? cached
                : await loadConversation(agentId, serverId);
          if (generation !== loadGeneration.current) return;
          const throughMessageId = visibleMessageId !== undefined ? visibleMessageId : snapshot?.messages.at(-1)?.id;
          if (throughMessageId === undefined) return;
          if (
            !hadUnreadBeforeWrite &&
            throughMessageId !== null &&
            isAlreadyReadForMessage(serverId, agentId, throughMessageId, true)
          ) {
            return;
          }
          const reads = await request(
            "POST",
            visibleMessageId === null
              ? TEAM_API_ROUTES.agent.conversationUnread(agentId)
              : TEAM_API_ROUTES.agent.conversationRead(agentId),
            (value) => decodeConversationReads({ [agentId]: value }),
            visibleMessageId === null ? {} : { throughMessageId },
            serverId,
          );
          if (generation === loadGeneration.current && isCurrentRead()) {
            readRefresh.invalidate(serverId);
            if (throughMessageId !== null && reads[agentId]?.unreadCount === 0) {
              lastReadMessageIds.current.set(agentId, throughMessageId);
            }
            applyConversationReads(reads);
          }
        })
        .catch((error: unknown) => {
          if (generation === loadGeneration.current) void refreshConversationReads(serverId).catch(() => undefined);
          throw error;
        });
      // A failed write must not stop the next write for this agent.
      const settled = write.catch(() => undefined);
      readWrites.current.set(agentId, settled);
      void settled.finally(() => {
        if (readWrites.current.get(agentId) === settled) readWrites.current.delete(agentId);
      });
      return write;
    },
    [
      liveState,
      request,
      refreshConversationReads,
      loadConversation,
      activeServerId,
      loadGeneration,
      readRefresh,
      conversationStore,
      applyConversationReads,
      isAlreadyReadForMessage,
    ],
  );

  const markAgentRead = useCallback(
    (agentId: string, visibleMessageId?: string | null, targetServerId?: string) => {
      const serverId = targetServerId ?? activeServerId.current;
      if (visibleMessageId === null && !hasCapability(capabilities, serverId, TEAM_CONVERSATION_UNREAD_CAPABILITY)) {
        showWarningAlert(
          "team",
          currentText().t("mobile.workspace.alert.updateRequiredTitle"),
          currentText().t("mobile.workspace.alert.updateRequiredUnread"),
        );
        return;
      }
      void writeAgentRead(agentId, visibleMessageId, serverId ?? undefined).catch((error: unknown) => {
        if (visibleMessageId === null)
          showFailureAlert(
            error,
            "settings",
            currentText().t("mobile.workspace.alert.markUnreadTitle"),
            currentText().t("mobile.workspace.alert.markUnreadBody"),
          );
      });
    },
    [activeServerId, capabilities, writeAgentRead],
  );

  /** Marks every unread agent of the active server read through its newest message. */
  const markAllRead = useCallback(async () => {
    const serverId = activeServerId.current;
    if (!serverId) return;
    // Only listed agents: a read of an id the host no longer knows creates that agent again.
    const listed = new Set(agents.current.filter((agent) => agent.serverId === serverId).map((agent) => agent.id));
    const unread = liveState.get().unreadAgentIds.filter((agentId) => listed.has(agentId));
    // A cached chat can be older than the read state, so each receipt uses the host's newest message.
    const results = await Promise.allSettled(
      unread.map(async (agentId) => {
        const page = await request(
          "GET",
          `${TEAM_API_ROUTES.agent.conversationPage(agentId)}?limit=1`,
          decodeConversationPage,
          undefined,
          serverId,
        );
        const latestId = page.messages.at(-1)?.id;
        if (latestId) await writeAgentRead(agentId, latestId, serverId);
      }),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (!failure) return;
    // A later successful write discards the refresh of a refused one, so read the host state once more.
    await refreshConversationReads(serverId, { immediate: true }).catch(() => undefined);
    throw failure.reason;
  }, [activeServerId, agents, liveState, request, writeAgentRead, refreshConversationReads]);

  return { applyConversationReads, refreshConversationReads, markAgentRead, markAllRead };
}
