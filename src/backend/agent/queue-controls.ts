import { agentProviderDescriptor } from "@openbot/contracts/agent-providers";
import type {
  ConversationMessageSender,
  QueueSnapshot,
  ReorderQueueInput,
  SteerQueuedMessageInput,
  UpdateQueuedMessageInput,
} from "@openbot/contracts/ipc";
import { QueueEditRejectedError, type QueueEditRequest } from "@openbot/contracts/team-protocol/queue-edit-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import type { AgentStore } from "../agent-store";
import type { ChannelAssignment } from "../channel-store";
import { causeHelpers } from "../effect-boundary";
import { type MailboxStore, QUEUE_EDIT_HOLD_MS } from "../mailbox-store";
import { decodeRecordResponse } from "../protocol";
import type { ConversationRuntime } from "./conversation-runtime";
import type { CustomEndpoints } from "./custom-endpoints";
import type { DelegationFollowUp } from "./delegation-follow-up";
import { agentNamesById, deliveryPromptInput } from "./delivery-content";
import { type DrainScheduler, REMOVED_ENDPOINT_MESSAGE } from "./drain-scheduler";
import type { LiveVoiceRelayed } from "./live-voice";
import type { MailboxSync } from "./mailbox-sync";
import type { ProviderRuntime } from "./provider-runtime";
import type { RoutineScheduler } from "./routine-scheduler";
import { providerForAgent } from "./thread-items";

export interface QueueControlsHooks {
  /** The channel task that owns a delivery. Read late: the channel service is built after this. */
  channelAssignment(deliveryId: string): ChannelAssignment | null;
  /** The thread of the open task that a delivery runs in, or null for the agent's own chat. */
  taskThreadId(deliveryId: string): string | null;
  /**
   * Whether a running turn answers a Slack, Discord or Telegram message, whose answer goes there,
   * so `deliveryId` may not steer into it. A newer message of the same conversation may.
   */
  externalTurn?(turnId: string, deliveryId: string): boolean;
  /** The execution thread of a messaging delivery, or null for any other delivery. */
  messagingThreadId?(deliveryId: string): string | null;
  /** The provider text of a messaging delivery that joins the running turn of its conversation. */
  steerText?(deliveryId: string): string | undefined;
  /**
   * Hands back the browser tabs that the turn gave the user. A turn that waits on a takeover reads
   * nothing until the takeover ends, so a message steered into it would wait as long.
   */
  endTakeoversForTurn?(agentId: string, turnId: string): void;
  /** Live voice relay metadata for a delivery, or null for any other delivery. */
  liveVoiceRelayed?(deliveryId: string): LiveVoiceRelayed | null;
  /** Whether the delivery arrived from a Chrome extension that shares tabs. */
  fromChrome?(deliveryId: string): boolean;
}

export interface QueueControlsOptions {
  store: AgentStore;
  mailbox: MailboxStore;
  mailboxSync: MailboxSync;
  conversation: ConversationRuntime;
  providers: ProviderRuntime;
  endpoints: CustomEndpoints;
  drain: DrainScheduler;
  routines: RoutineScheduler;
  followUp: DelegationFollowUp;
  hooks: QueueControlsHooks;
}

/**
 * Owns the user's changes to messages that wait in an agent's queue: cancel, edit, update, reorder
 * and steer into the running turn. Channel work is refused here; the channel task controls own it.
 *
 * It never imports the agent service facade.
 */
export class QueueControls {
  readonly #store: AgentStore;
  readonly #mailbox: MailboxStore;
  readonly #mailboxSync: MailboxSync;
  readonly #conversation: ConversationRuntime;
  readonly #providers: ProviderRuntime;
  readonly #endpoints: CustomEndpoints;
  readonly #drain: DrainScheduler;
  readonly #routines: RoutineScheduler;
  readonly #followUp: DelegationFollowUp;
  readonly #hooks: QueueControlsHooks;
  /** The wakes for the end of edit holds. `dispose` clears them, so none runs after a stop. */
  readonly #holdWakes = new Set<ReturnType<typeof setTimeout>>();

  constructor(options: QueueControlsOptions) {
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#mailboxSync = options.mailboxSync;
    this.#conversation = options.conversation;
    this.#providers = options.providers;
    this.#endpoints = options.endpoints;
    this.#drain = options.drain;
    this.#routines = options.routines;
    this.#followUp = options.followUp;
    this.#hooks = options.hooks;
  }

  readonly cancel = Effect.fn("QueueControls.cancel")(function* (
    this: QueueControls,
    agentId: string,
    deliveryId: string,
  ): Effect.fn.Return<void, QueueOperationFailed> {
    if (this.#hooks.channelAssignment(deliveryId))
      return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.useChannelTaskControls")) });
    const sender = this.#mailbox.getDelivery(deliveryId)?.delivery.sender;
    yield* this.#mailbox.cancel(agentId, deliveryId).pipe(toQueueOperationFailed);
    this.#mailboxSync.emitQueue(agentId);
    this.#drain.scheduleDrain(agentId);
    // The requester may hold the other answers until this request ends.
    if (sender?.kind === "agent") {
      this.#drain.scheduleDrain(sender.agentId);
      // The requester may owe a result that waited for this request.
      yield* this.#followUp.settle(sender.agentId);
    }
  }, Effect.uninterruptible);

  /**
   * An edit that nobody saves or cancels stops holding the queue after `QUEUE_EDIT_HOLD_MS`, and this
   * starts the queue then, also when no other change wakes the agent.
   */
  wakeAfterEditHold(agentId: string): void {
    const timer = setTimeout(() => {
      this.#holdWakes.delete(timer);
      this.#drain.scheduleDrain(agentId);
    }, QUEUE_EDIT_HOLD_MS + 1_000);
    timer.unref();
    this.#holdWakes.add(timer);
  }

  dispose(): void {
    for (const timer of this.#holdWakes) clearTimeout(timer);
    this.#holdWakes.clear();
  }

  readonly edit = Effect.fn("QueueControls.edit")(function* (
    this: QueueControls,
    agentId: string,
    input: QueueEditRequest,
    sender?: ConversationMessageSender,
  ): Effect.fn.Return<QueueSnapshot, QueueOperationFailed> {
    const finished = yield* queueStep(() =>
      this.#mailbox.finishedQueueEditAction(agentId, input.deliveryId, input.editId),
    );
    if (finished) {
      if (input.action === "begin" || input.action === "retain-attachments")
        return yield* new QueueOperationFailed({
          cause: new QueueEditRejectedError(sourceText("error.backend.editFinished")),
        });
      // The uploads belong to an edit that is over, so they never stay behind.
      if (input.action === "save")
        yield* Effect.forEach(
          input.attachmentDraftIds,
          (id) => this.#mailbox.discardDraft(id).pipe(toQueueOperationFailed),
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      // Only a retry of the action that finished can report success. A Save that follows a
      // finished Cancel never reached the message, so the client must keep its text.
      if (input.action !== finished)
        return yield* new QueueOperationFailed({
          cause: new QueueEditRejectedError(
            finished === "cancel" ? sourceText("error.backend.editCancelled") : sourceText("error.backend.editSaved"),
          ),
        });
      if (
        input.action === "save" &&
        !this.#mailbox.matchesFinishedQueueSave(
          agentId,
          input.deliveryId,
          input.editId,
          input.text,
          input.keepAttachmentIds,
          input.attachmentDraftIds,
        )
      )
        return yield* new QueueOperationFailed({
          cause: new QueueEditRejectedError(sourceText("error.backend.editSavedDifferent")),
        });
      this.#drain.scheduleDrain(agentId);
      this.#mailboxSync.emitQueue(agentId);
      return this.#mailboxSync.queueSnapshot(agentId);
    }
    if (this.#hooks.channelAssignment(input.deliveryId))
      return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.useChannelTaskControls")) });
    if (input.action === "begin") {
      yield* queueStep(() => this.#mailbox.beginQueueEdit(agentId, input.deliveryId, input.editId));
      this.wakeAfterEditHold(agentId);
    } else {
      if (input.action === "retain-attachments")
        yield* queueStep(() =>
          this.#mailbox.retainQueueEditAttachments(agentId, input.deliveryId, input.editId, input.attachmentDraftIds),
        );
      if (input.action === "save") {
        yield* this.#mailbox
          .updateQueuedMessage(
            agentId,
            input.deliveryId,
            input.text,
            input.keepAttachmentIds,
            input.attachmentDraftIds,
            input.editId,
            sender,
          )
          .pipe(toQueueOperationFailed);
        const snapshot = this.#conversation.snapshotToUpdate(agentId);
        if (snapshot) {
          this.#mailboxSync.syncMailboxMessages(snapshot);
          this.#conversation.emitConversation(snapshot, "queue.message-updated");
        }
      }
      if (input.action === "cancel")
        yield* queueStep(() => this.#mailbox.finishQueueEdit(agentId, input.deliveryId, input.editId));
      this.#drain.scheduleDrain(agentId);
    }
    this.#mailboxSync.emitQueue(agentId);
    return this.#mailbox.listQueue(agentId);
  }, Effect.uninterruptible);

  readonly update = Effect.fn("QueueControls.update")(function* (
    this: QueueControls,
    input: UpdateQueuedMessageInput,
    sender?: ConversationMessageSender,
  ): Effect.fn.Return<void, QueueOperationFailed> {
    if (this.#hooks.channelAssignment(input.deliveryId))
      return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.useChannelTaskControls")) });
    yield* this.#mailbox
      .updateQueuedMessage(
        input.agentId,
        input.deliveryId,
        input.text,
        input.keepAttachmentIds,
        input.attachmentDraftIds,
        undefined,
        sender,
      )
      .pipe(toQueueOperationFailed);
    const snapshot = this.#conversation.snapshotToUpdate(input.agentId);
    if (snapshot) this.#mailboxSync.syncMailboxMessages(snapshot);
    this.#mailboxSync.emitQueue(input.agentId);
    if (snapshot) this.#conversation.emitConversation(snapshot, "queue.message-updated");
    this.#drain.scheduleDrain(input.agentId);
  }, Effect.uninterruptible);

  readonly reorder = Effect.fn("QueueControls.reorder")(function* (
    this: QueueControls,
    input: ReorderQueueInput,
  ): Effect.fn.Return<void, QueueOperationFailed> {
    if (input.deliveryIds.some((id) => this.#hooks.channelAssignment(id)))
      return yield* new QueueOperationFailed({
        cause: new Error(sourceText("error.backend.useChannelTaskControlsWork")),
      });
    // The queue the user reads holds no channel or messaging work, so the order it sends names the
    // normal messages alone, and the mailbox reads the whole queued order. That work stays at the
    // head: it reserved the agent before these messages arrived.
    const executionDeliveryIds = this.#mailbox.queuedExecutionDeliveryIds(input.agentId);
    yield* this.#mailbox
      .reorderQueue(input.agentId, [...executionDeliveryIds, ...input.deliveryIds])
      .pipe(toQueueOperationFailed);
    this.#mailboxSync.emitQueue(input.agentId);
  }, Effect.uninterruptible);

  readonly steer = Effect.fn("QueueControls.steer")(function* (this: QueueControls, input: SteerQueuedMessageInput) {
    const agent = yield* this.#store.existing(input.agentId).pipe(toQueueOperationFailed);
    const { client, session, snapshot, context, turnId, taskThreadId } = yield* queueStep(() => {
      const client = this.#providers.requireReadyClientForAgent(agent);
      // A task message steers the task's turn, in the task's own provider session, and a message of
      // an external conversation the turn of that conversation's thread.
      const messagingThreadId = this.#hooks.messagingThreadId?.(input.deliveryId) ?? null;
      const taskThreadId =
        this.#hooks.taskThreadId(input.deliveryId) ??
        (messagingThreadId && messagingThreadId !== agent.threadId ? messagingThreadId : null);
      const session = taskThreadId
        ? this.#store.database.activeProviderSession(taskThreadId, agent.provider)?.externalSessionId
        : this.#store.activeProviderSession(agent.id)?.externalSessionId;
      const snapshot = this.#conversation.ensureSnapshot(agent.id, taskThreadId ?? agent.threadId);
      if (!session || !snapshot.activeTurnId || snapshot.activeTurnId !== input.expectedTurnId)
        throw new Error(sourceText("error.backend.steerTurnChanged"));
      if (this.#hooks.channelAssignment(input.deliveryId))
        throw new Error(sourceText("error.backend.useChannelTaskControls"));
      // Its answer goes to the external conversation, so another message waits for its own turn.
      if (this.#hooks.externalTurn?.(snapshot.activeTurnId, input.deliveryId)) throw new SteerUnsupportedError();
      const context = this.#mailbox.getDelivery(input.deliveryId);
      if (!context || context.delivery.recipientAgentId !== agent.id || context.delivery.status !== "queued")
        throw new Error(sourceText("error.backend.steerQueuedOnly"));
      const turnId = snapshot.activeTurnId;
      // Steering uses the running turn's endpoint even when the saved model has changed.
      if (!this.#endpoints.serves(this.#drain.modelForTurn(agent.id, turnId) ?? agent.model))
        throw new Error(REMOVED_ENDPOINT_MESSAGE);
      return { client, session, snapshot, context, turnId, taskThreadId };
    });
    // A routine run in the agent's chat has its own session, which ends with the run. A message
    // steered into it would not stay in the chat's session, so it waits for the next turn.
    if (!taskThreadId && this.#conversation.routineSession(agent.id)) {
      yield* this.#mailbox.markSteerFallback(input.deliveryId, "steer-failed").pipe(toQueueOperationFailed);
      this.#mailboxSync.emitQueue(agent.id);
      return yield* new QueueOperationFailed({
        cause: new SteerUnsupportedError(sourceText("error.backend.steerRoutineRun")),
      });
    }
    if (agentProviderDescriptor(providerForAgent(agent)).steer !== "native") {
      yield* this.#mailbox.markSteerFallback(input.deliveryId, "provider-unsupported").pipe(toQueueOperationFailed);
      this.#mailboxSync.emitQueue(agent.id);
      return yield* new QueueOperationFailed({ cause: new SteerUnsupportedError() });
    }
    const executionText = this.#hooks.steerText?.(input.deliveryId);
    const steerText = executionText === undefined ? {} : { executionText };
    // The turn can end while the provider answers the steer: each step after the request reads the
    // live chat state, so a copy from before the request does not bring the ended turn back.
    const liveSnapshot = () => this.#conversation.ensureSnapshot(agent.id, taskThreadId ?? agent.threadId);
    yield* this.#mailbox.markSteering(input.deliveryId, turnId).pipe(toQueueOperationFailed);
    this.#mailboxSync.emitQueue(agent.id);
    yield* client
      .request(
        "turn/steer",
        {
          threadId: session,
          expectedTurnId: turnId,
          clientUserMessageId: input.deliveryId,
          input: deliveryPromptInput(context, {
            agentNames: agentNamesById(this.#store.list()),
            snapshot,
            ...steerText,
            routineRun:
              context.delivery.sender.kind === "routine" ? this.#routines.runForDelivery(input.deliveryId) : null,
            wokenWaits: context.delivery.sender.kind === "routine" ? this.#routines.wokenWaits(input.deliveryId) : [],
            liveVoice: this.#hooks.liveVoiceRelayed?.(input.deliveryId) ?? null,
            fromChrome: this.#hooks.fromChrome?.(input.deliveryId) ?? false,
            steer: {
              marker: this.#store.steerMarker(agent.id),
              senderName: this.#mailbox.senderMember(context.delivery.messageId)?.name ?? "the owner",
            },
          }),
        },
        decodeRecordResponse,
      )
      .pipe(
        toQueueOperationFailed,
        // The turn may have ended while the request was in flight, and found nothing else to start
        // with this message out of the queue, so the drain is asked again.
        Effect.tapError(() =>
          this.#mailbox.restoreUnsteered(input.deliveryId, turnId).pipe(
            toQueueOperationFailed,
            Effect.andThen(
              queueStep(() => {
                this.#mailboxSync.syncMailboxMessages(liveSnapshot());
                this.#mailboxSync.emitQueue(agent.id);
                this.#drain.scheduleDrain(agent.id);
              }),
            ),
          ),
        ),
      );
    yield* this.#mailbox.markRunning(input.deliveryId, turnId).pipe(toQueueOperationFailed);
    yield* queueStep(() => {
      const current = liveSnapshot();
      this.#mailboxSync.syncMailboxMessages(current);
      this.#mailboxSync.emitQueue(agent.id);
      this.#conversation.emitConversation(current, "queue.message-steered", { deliveryId: input.deliveryId });
      // The user who writes to an agent that waits for them is done with the tab, or has something to
      // say instead: "account created", "use the other account". A card they cannot see or did not
      // press would otherwise keep the agent from reading it.
      if (this.#mailbox.getDelivery(input.deliveryId)?.delivery.sender.kind === "user")
        this.#hooks.endTakeoversForTurn?.(agent.id, turnId);
    });
  }, Effect.uninterruptible);
}

/** The message cannot steer the running turn, so it stays queued. A refusal, not a failure. */
export class SteerUnsupportedError extends Error {
  constructor(message = sourceText("error.backend.steerUnsupported")) {
    super(message);
  }
}

export class QueueOperationFailed extends Schema.TaggedError<QueueOperationFailed>()("QueueOperationFailed", {
  cause: Schema.Defect(),
}) {}

const { sync: queueStep, rewrap: toQueueOperationFailed } = causeHelpers(QueueOperationFailed);
