import { type ConversationMessage, PLAN_CONTINUATION_ITEM_TYPE } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Cause, Effect, Schema } from "effect";
import type { AgentProvider } from "../agent-client";
import type { AgentStore } from "../agent-store";
import { mergeConversationSnapshots, reattributedAtelierPrompt } from "../conversation-snapshots";
import { databaseRow, decodeConversationMessageJson, requiredStringColumn } from "../database/database-rows";
import { causeHelpers, reportOriginalFailure } from "../effect-boundary";
import { LineTooLongError } from "../jsonl";
import type { DeliveryContext, MailboxStore } from "../mailbox-store";
import type { OpenBotDatabase } from "../openbot-database";
import { providerSync } from "../provider-client-effects";
import { importProviderHistory } from "../provider-history-import";
import type { ConversationRuntime } from "./conversation-runtime";
import type { DelegationFollowUp } from "./delegation-follow-up";
import { conversationContentSignature } from "./delivery-content";
import { markIncompleteImageGeneration } from "./image-generation";
import type { MailboxSync } from "./mailbox-sync";
import { earlierPlanOf, type PlanContinuation } from "./plan-continuation";
import type { ProviderRuntime } from "./provider-runtime";
import { RESTART_INTERRUPTION_REASON } from "./restart-interruption";
import { stopRunningSubagents } from "./subagent-updates";
import { isCodexMissingRollout, providerForAgent } from "./thread-items";
import type { ThreadLifecycle } from "./thread-lifecycle";

type UnresolvedDelivery = DeliveryContext["delivery"];

export interface BootRecoveryHooks {
  executionThreads?(): Array<{ id: string; threadId: string }>;
  /** The threads of the agents' tasks. Each runs in its own lane, beside the agent's own chat. */
  taskThreads?(): Array<{ id: string; threadId: string }>;
  deliveryThreadId?(deliveryId: string): string | null;
  /** Tells the external conversation of a delivery that the recovery settled it. */
  deliverySettled?(deliveryId: string, terminal: "completed" | "failed" | "interrupted"): void;
  /**
   * Whether this routine delivery can have ended quiet: a scheduled run, or a run of a deleted
   * routine, whose record is gone. A Test, script or webhook run cannot.
   */
  quietRoutineDelivery(deliveryId: string): boolean;
  /** Whether an own-chat delivery lost to a provider process exit may continue automatically. */
  continuesAfterProviderExit?(agentId: string, turnId: string, deliveryIds: readonly string[]): boolean;
  scheduleDrain?(agentId: string): void;
  emitError(code: string, error: unknown, agentId?: string): void;
}

export interface BootRecoveryOptions {
  store: AgentStore;
  mailbox: MailboxStore;
  providers: ProviderRuntime;
  conversation: ConversationRuntime;
  mailboxSync: MailboxSync;
  threads: ThreadLifecycle;
  followUp: DelegationFollowUp;
  planContinuation?: PlanContinuation;
  hooks: BootRecoveryHooks;
}

/**
 * Restart recovery: settles what the previous process left mid-flight.
 *
 * - `recoverPersistedTurns` runs at startup before providers start: clears
 *   stale active turns, expires unanswered prompts, marks streaming messages
 *   interrupted.
 * - `reconcileUnresolvedDeliveries` runs once providers are ready: asks the
 *   provider what really happened to each orphaned delivery instead of
 *   assuming, and conservatively keeps `interrupted` on any doubt — never
 *   repeats uncertain side effects. A delivery is orphaned when the process
 *   that ran it is gone: the previous OpenBot run, or a provider CLI that
 *   exited. Any other unsettled delivery is a live turn of this run.
 * - `backfillProviderHistory` merges provider-side turns that happened while
 *   OpenBot was down into the persisted conversation. It skips a thread with a
 *   running turn.
 *
 * Reads the store/mailbox/provider and writes the database plus in-memory
 * snapshots; delivery to the renderer goes through `mailboxSync` and
 * `emitError`. Never imports the facade.
 */
export class BootRecovery {
  readonly #store: AgentStore;
  readonly #mailbox: MailboxStore;
  readonly #providers: ProviderRuntime;
  readonly #conversation: ConversationRuntime;
  readonly #mailboxSync: MailboxSync;
  readonly #threads: ThreadLifecycle;
  readonly #followUp: DelegationFollowUp;
  readonly #planContinuation: PlanContinuation | undefined;
  readonly #hooks: BootRecoveryHooks;
  /**
   * Readiness also follows a provider restart, and startup readiness can come after the user's
   * first message has started on a provider that was ready sooner. Settling every unresolved
   * delivery then read a live turn as finished: its reply arrived in a chat that already showed
   * no active turn, and `markTerminal` cannot correct a terminal status.
   */
  readonly #orphanedDeliveryIds = new Set<string>();
  /** Deliveries orphaned by a live provider process exit (eligible for automatic provider-exit continuation). */
  readonly #lostToProviderExit = new Set<string>();
  /** Whether queued plan continuations left from before this process started have been settled. */
  #settledBootContinuations = false;
  /**
   * Do not read again, after the provider restarts, a history that is too large or that the
   * process has no rollout for.
   */
  readonly #unreadableHistory = new Set<string>();

  constructor(options: BootRecoveryOptions) {
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#providers = options.providers;
    this.#conversation = options.conversation;
    this.#mailboxSync = options.mailboxSync;
    this.#threads = options.threads;
    this.#followUp = options.followUp;
    this.#planContinuation = options.planContinuation;
    this.#hooks = options.hooks;
  }

  private threads() {
    const agents = this.#store.list();
    return [
      ...agents,
      ...(this.#hooks.executionThreads?.() ?? []).flatMap((context) => {
        const agent = agents.find((item) => item.id === context.id);
        // A thread that is also the agent's own chat is in the list already.
        if (!agent || agent.threadId === context.threadId) return [];
        this.#conversation.registerExecutionThread(agent.id, context.threadId);
        return [{ ...agent, threadId: context.threadId }];
      }),
      ...(this.#hooks.taskThreads?.() ?? []).flatMap((context) => {
        const agent = agents.find((item) => item.id === context.id);
        if (!agent || agent.threadId === context.threadId) return [];
        this.#conversation.registerTaskThread(agent.id, context.threadId);
        return [{ ...agent, threadId: context.threadId }];
      }),
    ];
  }

  /**
   * The provider's shared CLI exited, so the deliveries it was running have no turn left to finish.
   * An agent that runs on a process of its own (`runsOnOwnProcess`) keeps its turn.
   */
  orphanDeliveriesOf(provider: AgentProvider, runsOnOwnProcess: (agentId: string) => boolean): void {
    const agents = this.#store.list();
    for (const { delivery } of this.#mailbox.unresolvedDeliveries()) {
      const agent = agents.find((candidate) => candidate.id === delivery.recipientAgentId);
      if (agent && providerForAgent(agent) === provider && !runsOnOwnProcess(agent.id)) {
        this.#orphanedDeliveryIds.add(delivery.id);
        this.#lostToProviderExit.add(delivery.id);
      }
    }
  }

  /** Like `orphanDeliveriesOf`, for one agent whose own provider process exited. */
  orphanDeliveriesOfAgent(agentId: string): void {
    for (const { delivery } of this.#mailbox.unresolvedDeliveries()) {
      if (delivery.recipientAgentId === agentId) {
        this.#orphanedDeliveryIds.add(delivery.id);
        this.#lostToProviderExit.add(delivery.id);
      }
    }
  }

  /** Whether a delivery of this agent's own chat is still marked orphaned and starting or running. */
  hasOrphanedOwnChatDelivery(agentId: string): boolean {
    for (const id of this.#orphanedDeliveryIds) {
      const delivery = this.#mailbox.getDelivery(id)?.delivery;
      if (
        delivery &&
        (delivery.status === "starting" || delivery.status === "running") &&
        this.#inOwnChatOf(delivery, agentId)
      )
        return true;
    }
    return false;
  }

  #inOwnChatOf(delivery: { id: string; recipientAgentId: string }, agentId: string): boolean {
    return delivery.recipientAgentId === agentId && this.#mailbox.taskIdForDelivery(delivery.id) === null;
  }

  /** `ownChatAgentId` settles only the deliveries of that agent's own chat. */
  readonly reconcileUnresolvedDeliveries = Effect.fn("BootRecovery.reconcileUnresolvedDeliveries")(function* (
    this: BootRecovery,
    ownChatAgentId?: string,
  ) {
    const unresolved = yield* recoveryStep(() => this.#mailbox.unresolvedDeliveries());
    // A delivery settled by another path never becomes unresolved again, so its mark goes too.
    const unresolvedIds = new Set(unresolved.map(({ delivery }) => delivery.id));
    for (const id of this.#orphanedDeliveryIds) {
      if (!unresolvedIds.has(id)) {
        this.#orphanedDeliveryIds.delete(id);
        this.#lostToProviderExit.delete(id);
      }
    }
    if (!this.#settledBootContinuations) {
      this.#settledBootContinuations = true;
      for (const agent of yield* recoveryStep(() => this.#store.list())) {
        const settled = yield* this.#mailbox
          .settlePlanContinuations(agent.id)
          .pipe(Effect.catch(() => Effect.succeed<string[]>([])));
        if (settled.length > 0) this.#mailboxSync.emitQueue(agent.id);
      }
    }
    // Each lane of an agent (its own chat, or one task) starts one turn at a time, so the unconfirmed
    // deliveries of a lane are one batch. The turn names only the first of them as its client id, and
    // the others ran in that same turn.
    const laneOf = (delivery: { id: string; recipientAgentId: string }) =>
      `${delivery.recipientAgentId}\u0000${this.#mailbox.taskIdForDelivery(delivery.id) ?? ""}`;
    const unconfirmedStarts = new Map<string, Set<string>>();
    for (const { delivery } of unresolved) {
      if (delivery.status !== "starting" || delivery.turnId) continue;
      const ids = unconfirmedStarts.get(laneOf(delivery)) ?? new Set<string>();
      unconfirmedStarts.set(laneOf(delivery), ids.add(delivery.id));
    }
    for (const { delivery } of unresolved) {
      if (ownChatAgentId !== undefined && !this.#inOwnChatOf(delivery, ownChatAgentId)) continue;
      if (!this.#orphanedDeliveryIds.delete(delivery.id)) continue;
      const batchIds = delivery.turnId ? null : (unconfirmedStarts.get(laneOf(delivery)) ?? null);
      // One delivery that cannot settle must not leave the others of this pass running (#2214).
      yield* this.#reconcileOrphanedDelivery(delivery, batchIds).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : reportOriginalFailure(cause, (failure) => {
                // Keep the mark, so the next provider readiness tries this delivery again.
                this.#orphanedDeliveryIds.add(delivery.id);
                this.#hooks.emitError("delivery_reconcile_failed", failure, delivery.recipientAgentId);
              }),
        ),
      );
    }
    // A result that waited for answers can have lost its wave to the restart.
    yield* this.#followUp.settleAll();
  });

  /** Asks the provider how one orphaned delivery ended, then records that end. */
  readonly #reconcileOrphanedDelivery = Effect.fn("BootRecovery.reconcileOrphanedDelivery")(function* (
    this: BootRecovery,
    delivery: UnresolvedDelivery,
    batchIds: ReadonlySet<string> | null,
  ) {
    const interrupted = {
      terminal: "interrupted" as const,
      reason: RESTART_INTERRUPTION_REASON,
    };
    const { terminal, reason } = yield* Effect.gen({ self: this }, function* () {
      const { agent, client, session } = yield* recoveryStep(() => {
        const agent = this.#store.list().find((candidate) => candidate.id === delivery.recipientAgentId);
        const client = agent ? this.#providers.clientForAgent(agent) : null;
        const threadId = this.#hooks.deliveryThreadId?.(delivery.id) ?? agent?.threadId;
        const session = agent && threadId ? this.#store.database.activeProviderSession(threadId, agent.provider) : null;
        return { agent, client, session };
      });
      if (agent && session && client) {
        const historyKey = `${session.provider}:${session.externalSessionId}`;
        if (this.#unreadableHistory.has(historyKey)) return interrupted;
        if (!client.readHistory) return interrupted;
        let recovered: { turnId: string; status?: string } | undefined;
        yield* client
          .readHistory(
            {
              threadId: session.externalSessionId,
              cwd: agent.workspacePath,
              items: delivery.turnId ? "none" : "full",
            },
            (fragment) =>
              providerSync(() => {
                const matches =
                  fragment.turnId === delivery.turnId ||
                  fragment.items.some(
                    (item) =>
                      item.type === "userMessage" &&
                      !!item.clientId &&
                      (item.clientId === delivery.id || batchIds?.has(item.clientId) === true),
                  );
                if (matches) {
                  recovered =
                    fragment.status === undefined
                      ? { turnId: fragment.turnId }
                      : { turnId: fragment.turnId, status: fragment.status };
                }
                return !matches;
              }),
          )
          .pipe(
            Effect.tapError((failure) =>
              Effect.sync(() => {
                if (unreadableHistory(failure)) this.#unreadableHistory.add(historyKey);
              }),
            ),
            toBootRecoveryFailed,
          );
        const turn = recovered ? { id: recovered.turnId, status: recovered.status } : undefined;
        if (turn && !delivery.turnId) {
          yield* this.#mailbox.markRunning(delivery.id, turn.id).pipe(toBootRecoveryFailed);
        }
        if (turn?.status === "completed") {
          return { terminal: "completed" as const, reason: null };
        } else if (turn?.status === "failed") {
          return { terminal: "failed" as const, reason: "The recovered Codex turn failed." };
        }
      }
      return interrupted;
    }).pipe(Effect.catch(() => Effect.succeed(interrupted)));
    // A failed provider read keeps the conservative interrupted result; never replay side effects.
    const lostToExit = this.#lostToProviderExit.delete(delivery.id);
    const continued = yield* recoveryStep(() => {
      if (!lostToExit || terminal !== "interrupted" || !this.#planContinuation || !delivery.turnId) return null;
      if (this.#hooks.deliveryThreadId?.(delivery.id)) return null;
      const agent = this.#store.list().find((candidate) => candidate.id === delivery.recipientAgentId);
      if (!agent?.threadId) return null;
      if (!this.#hooks.continuesAfterProviderExit?.(agent.id, delivery.turnId, [delivery.id])) return null;
      const { messages } = this.#conversation.ensureSnapshot(agent.id, agent.threadId);
      const next = this.#planContinuation.afterProviderExit({
        agentId: agent.id,
        taskId: null,
        deliveryIds: [delivery.id],
        plan: messages.find((message) => message.id === `${delivery.turnId}:plan`)?.plan ?? null,
        earlierPlan: earlierPlanOf(messages, delivery.turnId),
      });
      return next ? { agentId: agent.id, threadId: agent.threadId, turnId: delivery.turnId } : null;
    });
    if (continued) {
      yield* this.#mailbox.requeueForPlan(delivery.id, continued.turnId).pipe(toBootRecoveryFailed);
      yield* recoveryStep(() => {
        const snapshot = structuredClone(this.#conversation.ensureSnapshot(continued.agentId, continued.threadId));
        snapshot.activeTurnId = null;
        snapshot.messages.push({
          id: `${continued.turnId}:plan-continuation`,
          author: "system",
          source: "system",
          status: "completed",
          createdAt: new Date().toISOString(),
          itemType: PLAN_CONTINUATION_ITEM_TYPE,
          text: sourceText("status.agent.providerExitContinues"),
        });
        snapshot.revision = this.#store.database.persistConversationChanges({
          agentId: continued.agentId,
          threadId: continued.threadId,
          activeTurnId: null,
          changedMessages: snapshot.messages.slice(-1),
          eventType: "turn.reconciled-after-restart",
          detail: { turnId: continued.turnId, status: "interrupted" },
        });
        this.#conversation.setSnapshot(continued.agentId, snapshot);
        this.#conversation.publishConversation(snapshot);
        this.#mailboxSync.emitQueue(continued.agentId);
        this.#hooks.scheduleDrain?.(continued.agentId);
      });
      return;
    }
    yield* this.#mailbox.markTerminal(delivery.id, terminal, reason).pipe(toBootRecoveryFailed);
    yield* recoveryStep(() => {
      const agent = this.#store.list().find((candidate) => candidate.id === delivery.recipientAgentId);
      const threadId = this.#hooks.deliveryThreadId?.(delivery.id) ?? agent?.threadId;
      if (agent && threadId) {
        const recoveryTurnId =
          delivery.turnId ?? this.#store.database.readConversationRuntime(agent.id, threadId).activeTurnId;
        const changedMessages = this.#store.database
          .readConversationRecoveryMessages(agent.id, threadId, recoveryTurnId)
          .filter((message) => message.turnId === recoveryTurnId && message.status === "streaming")
          .map((message) => {
            const changed = structuredClone(message);
            changed.status = terminal;
            markIncompleteImageGeneration(changed, terminal);
            return changed;
          });
        const revision = this.#store.database.persistConversationChanges({
          agentId: agent.id,
          threadId,
          activeTurnId: null,
          changedMessages,
          eventType: "turn.reconciled-after-restart",
          detail: { turnId: delivery.turnId, status: terminal },
        });
        const snapshot = structuredClone(this.#conversation.ensureSnapshot(agent.id, threadId));
        const changedById = new Map(changedMessages.map((message) => [message.id, message]));
        snapshot.messages = snapshot.messages.map((message) => changedById.get(message.id) ?? message);
        snapshot.activeTurnId = null;
        snapshot.revision = revision;
        // Clear the cached turn before queue listeners can read or change the agent.
        this.#conversation.setSnapshot(agent.id, snapshot);
        this.#conversation.publishConversation(snapshot);
      }
      this.#mailboxSync.emitQueue(delivery.recipientAgentId);
      this.#hooks.deliverySettled?.(delivery.id, terminal);
    });
    // The requester of this delivery hears how it ended: a restart sent no result on. External-chat
    // work has no agent requester.
    if (delivery.sender.kind === "agent" && !this.#hooks.deliveryThreadId?.(delivery.id)) {
      yield* this.#followUp.noteEnded(
        delivery,
        terminal === "completed"
          ? { kind: "restarted-completed" }
          : terminal === "failed"
            ? { kind: "failed", reason }
            : { kind: "restarted" },
      );
    }
  });

  recoverPersistedTurns(): void {
    for (const { delivery } of this.#mailbox.unresolvedDeliveries()) this.#orphanedDeliveryIds.add(delivery.id);
    const runningTurns = this.#store.database.readRunningTurnIds();
    for (const agent of this.threads()) {
      if (!agent.threadId) continue;
      const turnId = this.#store.database.readConversationRuntime(agent.id, agent.threadId).activeTurnId;
      // A running turn that is not the thread's active turn has no writer left, and no turn of
      // this process runs yet, so the recovery write below closes it too (#2214).
      const staleTurns = (runningTurns.get(agent.threadId) ?? []).filter((candidate) => candidate !== turnId);
      const changedMessages = this.#store.database
        .readConversationRecoveryMessages(agent.id, agent.threadId, turnId)
        .flatMap((message) => {
          const changed = structuredClone(message);
          if (changed.questionPrompt?.resolution === null) {
            changed.questionPrompt.resolution = { status: "expired" };
            // An ask_ui block is a question prompt; it freezes with its question.
            if (changed.uiBlock?.state.status === "pending") changed.uiBlock.state = { status: "expired" };
          }
          if (turnId && changed.turnId === turnId && changed.status === "streaming") {
            changed.status = "interrupted";
            markIncompleteImageGeneration(changed, "interrupted");
          }
          // A background subagent ran in the provider process, which ended with the previous run.
          const stopped = stopRunningSubagents(changed.subagents, new Date().toISOString(), { background: true });
          return stopped || changed.questionPrompt?.resolution?.status === "expired" || changed.status === "interrupted"
            ? [changed]
            : [];
        });
      const changed = turnId !== null || changedMessages.length > 0 || staleTurns.length > 0;
      if (!changed) continue;
      const revision = this.#store.database.persistConversationChanges({
        agentId: agent.id,
        threadId: agent.threadId,
        activeTurnId: null,
        changedMessages,
        eventType: "turn.interrupted-by-restart",
        detail: { turnId },
      });
      const snapshot = structuredClone(this.#conversation.ensureSnapshot(agent.id, agent.threadId));
      const changedById = new Map(changedMessages.map((message) => [message.id, message]));
      snapshot.messages = snapshot.messages.map((message) => changedById.get(message.id) ?? message);
      snapshot.activeTurnId = null;
      snapshot.revision = revision;
      this.#conversation.setSnapshot(agent.id, snapshot);
    }
  }

  /** Repairs the notes that an import stored as the owner's messages (`reattributeAtelierPrompts`). */
  reattributeAtelierPrompts(): void {
    for (const { agentId, messages, revision } of reattributeAtelierPrompts(this.#store.database, this.threads())) {
      const loaded = this.#conversation.loadedSnapshot(agentId);
      if (!loaded) continue;
      const changedById = new Map(messages.map((message) => [message.id, message]));
      const snapshot = structuredClone(loaded);
      snapshot.messages = snapshot.messages.map((message) => changedById.get(message.id) ?? message);
      snapshot.revision = revision;
      this.#conversation.setSnapshot(agentId, snapshot);
    }
  }

  readonly backfillProviderHistory = Effect.fn("BootRecovery.backfillProviderHistory")(function* (this: BootRecovery) {
    for (const agent of yield* recoveryStep(() => this.threads())) {
      const publicThreadId = agent.threadId;
      if (!publicThreadId) continue;
      // Readiness also follows a provider restart, while other agents work. A running turn shows
      // its messages live, and its transcript already holds some of them: an import would store a
      // second copy under the transcript's IDs. Its history is read at the next readiness.
      if (this.#store.database.readActiveTurnId(agent.id, publicThreadId)) continue;
      // Inactive sessions still own history after an upgrade or provider switch. A session that
      // was retired before its last complete import has no new turns, so it is not read again.
      const active = this.#store.database.activeProviderSession(publicThreadId, agent.provider);
      for (const session of this.#store.database.listProviderSessions(publicThreadId)) {
        if (session.state === "inactive") {
          const imported = this.#store.database.providerHistoryImport(session.id);
          if (imported?.state === "complete" && imported.updatedAt >= session.updatedAt) continue;
        }
        // The active session is in the folder of the agent's provider account. An account change
        // retires the sessions, so a retired one can be in the folder of an earlier account.
        const client =
          session.externalSessionId === active?.externalSessionId
            ? this.#providers.historyClientForAgent(agent)
            : this.#providers.clientFor(session.provider);
        if (!client) continue;
        const historyKey = `${session.provider}:${session.externalSessionId}`;
        if (this.#unreadableHistory.has(historyKey)) continue;
        yield* Effect.gen({ self: this }, function* () {
          // The full parameters for the session the agent still runs on, and the id alone for the
          // retired ones: a client that loads a session to read it must not reopen a session that
          // was deliberately replaced.
          const params =
            session.externalSessionId === active?.externalSessionId
              ? yield* this.#threads.threadParams(agent, client, session.externalSessionId).pipe(toBootRecoveryFailed)
              : { threadId: session.externalSessionId };
          if (!client.readHistory) return;
          yield* importProviderHistory({
            database: this.#store.database,
            readHistory: client.readHistory.bind(client),
            sessionId: session.id,
            provider: session.provider,
            externalSessionId: session.externalSessionId,
            agentId: agent.id,
            publicThreadId,
            cwd: typeof params.cwd === "string" ? params.cwd : agent.workspacePath,
            findDelivery: (deliveryId) => this.#mailbox.deliveryForProviderMessage(agent.id, deliveryId),
            findMessageDelivery: (messageId) => this.#mailbox.deliveryForMessage(messageId, agent.id),
            quietRoutineDelivery: (deliveryId) => this.#hooks.quietRoutineDelivery(deliveryId),
          }).pipe(toBootRecoveryFailed);
          yield* recoveryStep(() => this.#refreshBackfilledConversation(agent.id, publicThreadId));
        }).pipe(
          Effect.catch((failure) =>
            Effect.sync(() => {
              if (unreadableHistory(failure)) this.#unreadableHistory.add(historyKey);
              try {
                this.#refreshBackfilledConversation(agent.id, publicThreadId);
              } catch (refreshFailure) {
                this.#hooks.emitError("provider_history_backfill_pending", refreshFailure, agent.id);
              }
              // No rollout means no history to import, so it is not an error to show.
              if (!containsCause(failure, isCodexMissingRollout))
                this.#hooks.emitError("provider_history_backfill_pending", failure.cause, agent.id);
            }),
          ),
        );
      }
    }
  });

  #refreshBackfilledConversation(agentId: string, threadId: string): void {
    const page = this.#store.database.readConversationPage(agentId, threadId, { type: "latest" }, 100);
    const persisted = {
      agentId: page.agentId,
      threadId: page.threadId,
      activeTurnId: page.activeTurnId,
      revision: page.revision,
      messages: page.messages,
    };
    const live = this.#conversation.loadedSnapshot(agentId);
    const next = live?.activeTurnId ? mergeConversationSnapshots(persisted, live) : persisted;
    const previousSignature = live ? conversationContentSignature(live) : null;
    this.#conversation.setSnapshot(agentId, next);
    const published = this.#conversation.loadedSnapshot(agentId) ?? next;
    const signature = conversationContentSignature(published);
    if (!live || signature !== previousSignature) this.#conversation.publishConversation(published, signature);
  }
}

/**
 * Gives back their author to the notes that Atelier wrote for an agent but that a provider-history
 * import stored as the owner's messages (`reattributedAtelierPrompt`): Motion notes, teammates'
 * messages and guardrail notes that Claude Code joined into one prompt. Each becomes the note it is,
 * with its text and ID, through a new event; no row or event is deleted or edited. A repaired row no
 * longer matches, so a later start writes nothing.
 */
export function reattributeAtelierPrompts(
  database: OpenBotDatabase,
  threads: readonly { id: string; threadId: string | null }[],
): { agentId: string; threadId: string; revision: number; messages: ConversationMessage[] }[] {
  const rows = database.connection
    .prepare(
      `SELECT thread_id, message_json FROM projection_thread_messages
       WHERE author = 'user' AND (item_type LIKE 'system-notice:%'
           OR json_extract(message_json, '$.text') LIKE 'Motion · %'
           OR json_extract(message_json, '$.text') LIKE 'Message from OpenBot teammate %'
           OR json_extract(message_json, '$.text') LIKE 'This turn starts with %'
           OR json_extract(message_json, '$.text') LIKE 'Atelier %'
           OR json_extract(message_json, '$.text') LIKE 'OpenBot restarted during your last turn%')`,
    )
    .all();
  const byThread = new Map<string, ConversationMessage[]>();
  for (const row of rows) {
    const value = databaseRow(row);
    if (!value) continue;
    const repaired = reattributedAtelierPrompt(
      decodeConversationMessageJson(requiredStringColumn(value, "message_json")),
    );
    if (!repaired) continue;
    const threadId = requiredStringColumn(value, "thread_id");
    byThread.set(threadId, [...(byThread.get(threadId) ?? []), repaired]);
  }
  const repaired: { agentId: string; threadId: string; revision: number; messages: ConversationMessage[] }[] = [];
  for (const { id: agentId, threadId } of threads) {
    const messages = threadId ? byThread.get(threadId) : undefined;
    if (!threadId || !messages) continue;
    byThread.delete(threadId);
    const revision = database.persistConversationChanges({
      agentId,
      threadId,
      activeTurnId: database.readActiveTurnId(agentId, threadId),
      changedMessages: messages,
      eventType: "conversation.atelier-prompts-reattributed",
      detail: { messageIds: messages.map((message) => message.id) },
    });
    repaired.push({ agentId, threadId, revision, messages });
  }
  return repaired;
}

class BootRecoveryFailed extends Schema.TaggedError<BootRecoveryFailed>()("BootRecoveryFailed", {
  cause: Schema.Defect(),
}) {}

const { sync: recoveryStep, rewrap: toBootRecoveryFailed } = causeHelpers(BootRecoveryFailed);

function unreadableHistory(failure: unknown): boolean {
  return containsCause(failure, (cause) => cause instanceof LineTooLongError || isCodexMissingRollout(cause));
}

function containsCause(value: unknown, matches: (cause: unknown) => boolean): boolean {
  const seen = new Set<unknown>();
  let current = value;
  while (current && (typeof current === "object" || typeof current === "function") && !seen.has(current)) {
    seen.add(current);
    if (matches(current)) return true;
    current = "cause" in current && typeof current === "object" ? current.cause : undefined;
  }
  return false;
}
