import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { playableMediaKind } from "@openbot/contracts/attachment-files";
import { rewriteAttachmentReferences } from "@openbot/contracts/attachment-references";
import type { EventCheckOrigin } from "@openbot/contracts/event-checks";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type {
  AgentRuntimeWorkItem,
  AttachmentDataInput,
  AttachmentSummary,
  ConversationMessage,
  ConversationMessageSender,
  ConversationReaction,
  ConversationReactionActor,
  ConversationSnapshot,
  DraftAttachment,
  MessageReaction,
  QueueDelivery,
  QueueDeliveryStatus,
  QueuedMessageReceipt,
  QueueSnapshot,
  QueueSteerFallback,
  SystemNoticeKind,
} from "@openbot/contracts/ipc";
import {
  AGENT_EXCHANGE_ITEM_TYPE,
  AGENT_RUNTIME_ATTENTION_LIMIT,
  AGENT_RUNTIME_TEXT_LIMIT,
  AGENT_RUNTIME_WORKING_ITEMS_LIMIT,
  isConversationMessageSender,
  isMessageReaction,
  isSystemNoticeKind,
  QUEUE_STEER_FALLBACKS,
  systemNoticeFields,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isNumber, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { QueueEditRejectedError } from "@openbot/contracts/team-protocol/queue-edit-v1";
import { sourceText } from "@openbot/i18n/source";
import { redactText } from "@openbot/logging";
import { Effect, Result } from "effect";
import {
  AttachmentFiles,
  type ExportedAttachmentFile,
  type GeneratedAttachmentSource,
  type StoredAttachment,
  type StoredDraft,
  type StoredGeneratedAttachment,
  toAttachmentSummary,
} from "./attachment-files";
import {
  AGENT_WAKE_COALESCE_MS,
  ANSWER_HOLD_LIMIT_MS,
  NOTE_HOLD_LIMIT_MS,
  NOTE_STALE_LIMIT_MS,
} from "./collaboration-limits";
import { eventCheckMarker, isEventCheckOrigin } from "./event-check-marker";
import { normalizeIdempotencyKey } from "./idempotency-key";
import { StoredStateFailure, storedIO, storedSync, toStoredStateFailure } from "./stored-state-effects";

export type { ExportedAttachmentFile, GeneratedAttachmentSource } from "./attachment-files";

import { isEmptyStoredFile, parseStoredJson } from "./atomic-json-file";
import { type MailboxProjectionChanges, mailboxReactionRowKey } from "./database/mailbox-projection";
import { MailboxDeliveryGate } from "./mailbox-delivery-gate";
import { OpenBotDatabase } from "./openbot-database";
import { isRecord } from "./protocol";
import { recordRestartActivity } from "./restart-activity";
import type { SpaceStore } from "./spaces/space-store";

const MAX_ATTACHMENTS = INPUT_LIMITS.attachments;
/**
 * The external conversation a message came from. Such a message runs in the execution thread of
 * that conversation, so the queue and the public chat do not show it, like channel work.
 */
export interface MessagingOrigin {
  linkId: string;
  authorId: string;
  authorName: string;
  platformMessageId: string;
  /** The person's message that this one replies to, given to the agent as context. */
  replyTo?: { authorName: string; text: string; sentAt: string };
}

interface StoredMessage {
  eventCheck?: EventCheckOrigin;
  /**
   * Set on a note that OpenBot sends, not a person: the agent reads the text, and the chat shows a
   * marker of this kind instead of a message from the owner. A notice has no `senderMember`.
   */
  notice?: SystemNoticeKind;
  channelId?: string | undefined;
  messaging?: MessagingOrigin;
  /**
   * A request an agent sent from an external conversation, such as a Slack thread. The teammate's
   * answer to it goes back to that conversation, not to the agent's own chat. Never sent to a client.
   */
  messagingReturn?: MessagingOrigin;
  /**
   * The task this message runs in, a conversation of its recipient beside its own chat. The queue
   * and the public chat do not show it, like channel work. A task message has one recipient.
   */
  taskId?: string;
  /** The task that sent this message (a teammate request from a task, or a task report to the parent chat). */
  senderTaskId?: string;
  /** Teammate request message IDs that a task holds until it finishes and reports back. */
  heldRequestIds?: string[];
  id: string;
  sender:
    | { kind: "user" }
    | { kind: "agent"; agentId: string }
    | { kind: "routine"; routineId: string; runId: string; routineName: string; scheduledFor: string };
  /**
   * The person who wrote a user message, stamped by the host. It sits beside `sender`, not in it,
   * because `sender` is also the queue's and the transfer manifest's. Absent on older messages.
   */
  senderMember?: ConversationMessageSender;
  /**
   * On an agent's message: the team members whose request started this work (upstream c57e4cb20).
   * The next agent in a chain keeps to the levels of these members.
   */
  requesterIds?: string[];
  text: string;
  attachments: StoredAttachment[];
  /**
   * What the user said, when a voice turn sent the text. It sits beside `attachments`, not in them,
   * and in its own transfer folder, so the agent's prompt and the transfer manifest never name it.
   */
  voiceRecording?: StoredAttachment;
  replyToMessageId: string | null;
  /**
   * Written only when the sender asked for no answer. Absent means an answer is expected, which is
   * what every message stored before this field existed meant.
   */
  expectsReply?: false;
  /**
   * Written only on a message from an agent that marked it as information nobody must act on now.
   * Such a message expects no reply. See `isNote`.
   */
  fyi?: true;
  createdAt: string;
}

type QueueEditOutcome = "save" | "cancel";

interface StoredFinishedEdit {
  action: QueueEditOutcome;
  saveHash?: string;
}

export interface UsageLimitContinuation {
  turnId: string;
  workSteps: string;
  previousTurnIds: string[];
}

export interface PlanContinuationMarker {
  turnIds: string[];
  queued?: true;
}

export interface TaskWork {
  queuedMessages: Array<{ deliveryId: string; text: string; createdAt: string }>;
  queue: QueueDelivery[];
  active: boolean;
}

interface StoredDelivery {
  editId?: string | undefined;
  finishedEditOutcomes?: Record<string, StoredFinishedEdit> | undefined;
  id: string;
  messageId: string;
  recipientAgentId: string;
  queueOrder: number;
  status: QueueDeliveryStatus;
  turnId: string | null;
  error: string | null;
  createdAt: string;
  /** Time this delivery joined a running turn. The mailbox keeps the original send time. */
  steeredAt?: string;
  /** Sent to steer the running turn, and waiting in the queue instead. Shown only while queued. */
  steerFallback?: QueueSteerFallback;
  /**
   * Written when this recipient ended its turn for a request while it waited for answers to
   * requests of its own: the ids of those requests. The result for the sender waits until they
   * are resolved. Absent means no result is owed. Never sent to a client.
   */
  resultAwaiting?: string[];
  /** The interrupted turn whose work continues after a usage-limit switch. Kept out of queue snapshots. */
  resumeAfterUsageLimit?: UsageLimitContinuation;
  /** Automatic continuation of an open plan, announced next step, or failed compaction/exit. */
  planContinuation?: PlanContinuationMarker;
}

function waitsForPlanContinuation(delivery: StoredDelivery): boolean {
  return delivery.status === "queued" && delivery.planContinuation?.queued === true;
}

function isActiveDelivery(delivery: StoredDelivery): boolean {
  return delivery.status === "queued" || delivery.status === "starting" || delivery.status === "running";
}

interface OpenDeliveryIndex {
  source: StoredDelivery[];
  length: number;
  positions: Map<StoredDelivery, number>;
  openByAgent: Map<string, Set<StoredDelivery>>;
}

interface StoredState {
  version: 3;
  messages: StoredMessage[];
  deliveries: StoredDelivery[];
  drafts: StoredDraft[];
  generatedAttachments: StoredGeneratedAttachment[];
  pausedAgentIds: string[];
  idempotency: Record<string, string>;
  reactions: StoredReaction[];
}

interface StoredReaction {
  agentId: string;
  messageId: string;
  emoji: MessageReaction;
  actor: ConversationReactionActor;
  updatedAt: string;
}

interface EnqueueInput {
  eventCheck?: EventCheckOrigin;
  notice?: SystemNoticeKind;
  validateBeforeCommit?: () => void;
  channelId?: string;
  messaging?: MessagingOrigin;
  messagingReturn?: MessagingOrigin;
  taskId?: string;
  senderTaskId?: string;
  heldRequestIds?: readonly string[];
  sender: StoredMessage["sender"];
  senderMember?: ConversationMessageSender;
  requesterIds?: readonly string[];
  recipientAgentIds: string[];
  text: string;
  replyToMessageId?: string | null;
  /** False marks information the recipient must not answer. Defaults to an expected answer. */
  expectsReply?: boolean | undefined;
  /** True marks information from an agent that nobody must act on now. It wakes nobody and expects no reply. */
  fyi?: boolean | undefined;
  draftIds?: string[];
  /** An audio draft of what the user said. Kept with the message, not sent to the recipient. */
  voiceRecordingDraftId?: string;
  sourcePaths?: string[];
  idempotencyKey?: string;
  /**
   * One short line about an agent's message for the people of a team channel, which the sender wrote.
   * Not stored: `onAgentMessage` passes it on.
   */
  summary?: string | undefined;
}

/** A new message from one agent to others, outside channel work: what a team channel shows of it. */
export interface MailboxAgentMessage {
  messageId: string;
  senderAgentId: string;
  recipientAgentIds: string[];
  text: string;
  summary?: string | undefined;
}

/** The work of one agent for the workspace fleet: the delivery its turn runs, and the waiting ones. */
export interface MailboxFleetWork {
  running: {
    deliveryId: string;
    turnId: string | null;
    text: string;
    channelId?: string;
    taskId?: string;
    routineName?: string;
    senderMemberId?: string;
    createdAt: string;
  } | null;
  queued: number;
}

/** A file a chat message carries or an agent made, as the Storage view lists it. */
export interface MailboxStoredFile {
  attachment: AttachmentSummary;
  path: string;
  source: "attachment" | "generated";
  /** The mailbox message that carries an attachment. Null for a generated file. */
  messageId: string | null;
  /** The agent that sent the message or made the file, else the first recipient. */
  agentId: string | null;
  /** Null for a generated file: its record has no time. */
  createdAt: string | null;
}

export interface DeliveryContext {
  eventCheck?: EventCheckOrigin;
  notice?: SystemNoticeKind;
  delivery: QueueDelivery;
  managedAttachments: Array<AttachmentSummary & { path: string }>;
  resumeAfterUsageLimit?: UsageLimitContinuation;
  planContinuation?: PlanContinuationMarker;
  channelId?: string;
  senderTaskId?: string;
}

const EMPTY_STATE: StoredState = {
  version: 3,
  messages: [],
  deliveries: [],
  drafts: [],
  generatedAttachments: [],
  pausedAgentIds: [],
  idempotency: {},
  reactions: [],
};

/**
 * Files a channel request holds before the channel stores it. Run `accept` once the channel stored
 * the request, or `revert` when it refused it: until then the drafts can still be restored.
 */
export interface CommittedChannelAttachments {
  text: string;
  attachments: AttachmentSummary[];
  accept: Effect.Effect<void>;
  revert: Effect.Effect<void, StoredStateFailure>;
}

/**
 * How long a queue edit keeps its message from starting. The editor can close or lose its edit with no
 * Save or Cancel, and a message that waits for that edit stops all of its lane (#7750). After this
 * time the message starts with its original text, and the edit ends as cancelled. An edit from before
 * a restart gets this time again from the start, so an editor that comes back with it can still save.
 */
export const QUEUE_EDIT_HOLD_MS = 10 * 60_000;

/**
 * A message the owner or the operator wrote: a guardrails pause never holds it. A Motion wake, an
 * inbound email and a restart resume come as user messages with a notice, and they are the agent's
 * own work, as teammates' messages and routines are.
 */
export function isOwnerWork(message: { sender: { kind: string }; notice?: SystemNoticeKind | undefined }): boolean {
  return message.sender.kind === "user" && (message.notice === undefined || message.notice === "operator-note");
}

/**
 * Lookups over the stored messages and deliveries. Valid while the two arrays are the same objects
 * with the same lengths: the store replaces an array to remove rows and only pushes to add them, and a
 * delivery or message changes in place only in fields that this index does not key on.
 */
interface MailIndex {
  messages: readonly StoredMessage[];
  messageCount: number;
  deliveries: readonly StoredDelivery[];
  deliveryCount: number;
  messageById: ReadonlyMap<string, StoredMessage>;
  /** The position of each message in the stored order. */
  messagePosition: ReadonlyMap<string, number>;
  deliveryById: ReadonlyMap<string, StoredDelivery>;
  /** In stored order. */
  deliveriesByRecipient: ReadonlyMap<string, readonly StoredDelivery[]>;
  /** In stored order. */
  deliveriesByMessage: ReadonlyMap<string, readonly StoredDelivery[]>;
  /** The messages that each agent sent, in stored order. */
  messagesBySenderAgent: ReadonlyMap<string, readonly StoredMessage[]>;
}

const NO_DELIVERIES: readonly StoredDelivery[] = [];
const NO_MESSAGES: readonly StoredMessage[] = [];

export class MailboxStore {
  readonly #statePath: string;
  readonly #files: AttachmentFiles;
  readonly #database: OpenBotDatabase;
  readonly #queueUpdates = new Set<string>();
  /** When each edit began, or when this run found it, by delivery id. Only memory. */
  readonly #editHolds = new Map<string, { editId: string; startedAt: number }>();
  readonly #deliveryGate = new MailboxDeliveryGate();
  readonly #stagedGeneratedAttachments = new Map<string, StoredGeneratedAttachment>();
  #stateValue: StoredState = structuredClone(EMPTY_STATE);
  #revision = 0;
  #keptOpenDeliveries: OpenDeliveryIndex | undefined;
  #taskRunsInProvider: (agentId: string, taskId: string) => boolean = () => false;
  /** Every replacement of the state moves the revision, a load and a rollback included. */
  get #state(): StoredState {
    return this.#stateValue;
  }
  set #state(value: StoredState) {
    this.#stateValue = value;
    this.#keptOpenDeliveries = undefined;
    this.#revision += 1;
    this.#idempotencyChanged = true;
    this.#idempotencyVersion += 1;
  }
  #mailIndex: MailIndex | null = null;

  /**
   * The lookups of the stored mail, built again only after rows were added or removed. Each queue
   * change and each chat read scanned every stored message and delivery, often several times, and
   * built a map of all messages for each call.
   */
  #index(): MailIndex {
    const { messages, deliveries } = this.#state;
    const known = this.#mailIndex;
    if (
      known &&
      known.messages === messages &&
      known.messageCount === messages.length &&
      known.deliveries === deliveries &&
      known.deliveryCount === deliveries.length
    )
      return known;
    const messageById = new Map<string, StoredMessage>();
    const messagePosition = new Map<string, number>();
    const messagesBySenderAgent = new Map<string, StoredMessage[]>();
    messages.forEach((message, position) => {
      messageById.set(message.id, message);
      messagePosition.set(message.id, position);
      if (message.sender.kind === "agent") {
        const sent = messagesBySenderAgent.get(message.sender.agentId);
        if (sent) sent.push(message);
        else messagesBySenderAgent.set(message.sender.agentId, [message]);
      }
    });
    const deliveryById = new Map<string, StoredDelivery>();
    const deliveriesByRecipient = new Map<string, StoredDelivery[]>();
    const deliveriesByMessage = new Map<string, StoredDelivery[]>();
    for (const delivery of deliveries) {
      deliveryById.set(delivery.id, delivery);
      const received = deliveriesByRecipient.get(delivery.recipientAgentId);
      if (received) received.push(delivery);
      else deliveriesByRecipient.set(delivery.recipientAgentId, [delivery]);
      const ofMessage = deliveriesByMessage.get(delivery.messageId);
      if (ofMessage) ofMessage.push(delivery);
      else deliveriesByMessage.set(delivery.messageId, [delivery]);
    }
    const index: MailIndex = {
      messages,
      messageCount: messages.length,
      deliveries,
      deliveryCount: deliveries.length,
      messageById,
      messagePosition,
      deliveryById,
      deliveriesByRecipient,
      deliveriesByMessage,
      messagesBySenderAgent,
    };
    this.#mailIndex = index;
    return index;
  }

  #deliveriesTo(agentId: string): readonly StoredDelivery[] {
    return this.#index().deliveriesByRecipient.get(agentId) ?? NO_DELIVERIES;
  }
  /**
   * Moves at each write and each replacement of the state. A reader that keeps something it derived
   * from the mailbox compares it: an unchanged revision means no committed change since. A change in
   * memory that is not written yet does not move it, so such a reader also keeps a short age limit.
   */
  get revision(): number {
    return this.#revision;
  }
  /** Told of each new message from an agent to other agents, outside channel work, once it is saved. */
  onAgentMessage: ((message: MailboxAgentMessage) => void) | null = null;
  /**
   * The connection on which `initialize` last finished. A failed attempt leaves it unset, so the next
   * call retries, and a database that was closed since then has no such connection, so it runs again.
   */
  #initializedOn: DatabaseSync | null = null;
  /** The rows changed, added or removed, since the last committed write. `#persist` writes only these. */
  readonly #changes = {
    messageIds: new Set<string>(),
    deliveryIds: new Set<string>(),
    draftIds: new Set<string>(),
    generatedAttachmentIds: new Set<string>(),
    reactionKeys: new Set<string>(),
  };
  /**
   * Whether the idempotency keys changed since the last committed write. Change them only through
   * `#setIdempotencyKey`, `#deleteIdempotencyKey` and `#replaceIdempotency`, which set this: a write
   * stores the keys only when it is set. A new state sets it too.
   */
  #idempotencyChanged = true;
  /** Moves with each change of the idempotency keys, for `#sourceTurnIds`. */
  #idempotencyVersion = 0;
  #turnIdsByMessage: { version: number; turnIds: ReadonlyMap<string, string | undefined> } | null = null;

  #setIdempotencyKey(key: string, messageId: string): void {
    this.#state.idempotency[key] = messageId;
    this.#idempotencyChanged = true;
    this.#idempotencyVersion += 1;
  }

  #deleteIdempotencyKey(key: string): void {
    delete this.#state.idempotency[key];
    this.#idempotencyChanged = true;
    this.#idempotencyVersion += 1;
  }

  #replaceIdempotency(keys: Record<string, string>): void {
    this.#state.idempotency = keys;
    this.#idempotencyChanged = true;
    this.#idempotencyVersion += 1;
  }

  /** The rows that the next write stores. */
  #pendingChanges(): MailboxProjectionChanges {
    return { ...this.#changes, idempotency: this.#idempotencyChanged };
  }

  /** The spaces: a message from an agent reaches only agents of its own space. */
  readonly #spaces: Pick<SpaceStore, "sameSpace" | "agentSharedDirectory" | "list" | "sharedDirectory"> | undefined;

  constructor(
    userDataPath: string,
    sharedRoot: string,
    database = new OpenBotDatabase(userDataPath),
    spaces?: Pick<SpaceStore, "sameSpace" | "agentSharedDirectory" | "list" | "sharedDirectory">,
  ) {
    this.#statePath = join(userDataPath, "mailbox.json");
    this.#spaces = spaces;
    this.#files = new AttachmentFiles({
      userDataPath,
      sharedRoot,
      ...(spaces
        ? {
            spaceTransfers: {
              rootFor: (agentIds) => join(spaces.agentSharedDirectory(agentIds[0] ?? ""), "Transfers"),
              all: () => spaces.list().map((space) => join(spaces.sharedDirectory(space), "Transfers")),
            },
          }
        : {}),
    });
    this.#database = database;
  }

  initialize = Effect.fn("MailboxStore.initialize")(function* (
    this: MailboxStore,
  ): Effect.fn.Return<void, StoredStateFailure> {
    // The application and `AgentService` both call this. A second run would clear the drafts that
    // were created between the two calls, because this method resets every draft it does not retain.
    if (this.#isInitialized()) return;
    try {
      yield* Effect.all(
        [
          storedIO(() => mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 })),
          this.#files.initialize().pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause }))),
        ],
        { concurrency: "unbounded" },
      );
      yield* this.#database.initialize();
      const stored = this.#database.readMailboxState();
      if (stored !== null && stored !== undefined) {
        const persisted = toCurrentMailboxState(stored);
        if (!persisted || !isStoredState(persisted)) throw new Error("Stored mailbox projection is invalid.");
        this.#state = normalizeStoredState(persisted);
        // Each read accepts rows in an older form, and a write stores only the rows that changed. So
        // rows that the read had to bring to the current form are all written once, here.
        if (JSON.stringify(this.#state) !== JSON.stringify(stored)) {
          this.#persist("mailbox.normalized", undefined, [], true);
        }
      } else {
        this.#state = normalizeStoredState(yield* this.#readStateEffect());
        yield* this.#database.backupLegacyFile(this.#statePath);
        this.#persist("mailbox.legacy-imported", "legacy-import:mailbox:v1", [], true);
      }
      const startedAt = Date.now();
      for (const delivery of this.#state.deliveries)
        if (delivery.status === "queued" && delivery.editId)
          this.#editHolds.set(delivery.id, { editId: delivery.editId, startedAt });
      const activeEdits = new Set([...this.#editHolds.values()].map((hold) => hold.editId));
      const retainedDrafts = this.#state.drafts.filter(
        (draft) => draft.preserveOnRestart || (draft.ownerEditId && activeEdits.has(draft.ownerEditId)),
      );
      if (retainedDrafts.length !== this.#state.drafts.length) {
        for (const draft of this.#state.drafts) this.#changes.draftIds.add(draft.id);
        this.#state.drafts = retainedDrafts;
        this.#persist("mailbox.drafts-cleared");
      }
      yield* this.#files
        .resetDrafts(retainedDrafts.map((draft) => draft.id))
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      yield* this.#drainFileDeletionOutboxEffect();
      this.#initializedOn = this.#database.connection;
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  #isInitialized(): boolean {
    try {
      return this.#initializedOn !== null && this.#database.connection === this.#initializedOn;
    } catch {
      // The connection getter throws while the database is closed.
      return false;
    }
  }

  prepareAttachments = Effect.fn("MailboxStore.prepareAttachments")(function* (
    this: MailboxStore,
    paths: string[],
  ): Effect.fn.Return<DraftAttachment[], StoredStateFailure> {
    try {
      return yield* this.prepareImportedAttachments(paths, []);
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  prepareImportedAttachments = Effect.fn("MailboxStore.prepareImportedAttachments")(function* (
    this: MailboxStore,
    paths: string[],
    data: AttachmentDataInput[],
    options: { voiceRecording?: boolean } = {},
  ): Effect.fn.Return<DraftAttachment[], StoredStateFailure> {
    try {
      if (paths.length + data.length === 0) return [];
      if (paths.length + data.length > MAX_ATTACHMENTS) {
        throw new Error(sourceText("error.attachment.tooMany", { limit: MAX_ATTACHMENTS }));
      }
      if (this.#state.drafts.length + paths.length + data.length > INPUT_LIMITS.draftAttachments) {
        throw new Error(sourceText("error.backend.draftAttachmentLimit", { limit: INPUT_LIMITS.draftAttachments }));
      }
      const prepared = yield* this.#files
        .prepareDrafts(paths, data, options)
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      this.#state.drafts.push(...prepared);
      for (const draft of prepared) this.#changes.draftIds.add(draft.id);
      try {
        this.#persist("attachments.prepared");
        return prepared.map(toAttachmentSummary);
      } catch (error) {
        const preparedIds = new Set(prepared.map((draft) => draft.id));
        this.#state.drafts = this.#state.drafts.filter((draft) => !preparedIds.has(draft.id));
        yield* this.#files
          .removeAttachmentDirectories(prepared.map((draft) => draft.path))
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
        throw error;
      }
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  discardDraft = Effect.fn("MailboxStore.discardDraft")(function* (
    this: MailboxStore,
    id: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const index = this.#state.drafts.findIndex((draft) => draft.id === id);
      if (index < 0) return;
      // A queue edit holds this composer backup until its Save or Cancel, which return it to the
      // normal lifetime. A client's cleanup of leftover uploads must not take it before then.
      if (this.#state.drafts[index]?.ownerEditId) return;
      const [draft] = this.#state.drafts.splice(index, 1);
      if (!draft) return;
      this.#changes.draftIds.add(draft.id);
      try {
        this.#persist("attachment-draft.discarded");
      } catch (error) {
        this.#state.drafts.splice(index, 0, draft);
        throw error;
      }
      yield* this.#files
        .removeAttachmentDirectories([draft.path])
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  blockAgentDeliveries(agentId: string): () => void {
    return this.#deliveryGate.block(agentId);
  }

  prepareDelivery(agentIds: string[]): () => void {
    return this.#deliveryGate.prepare(agentIds);
  }

  /**
   * Forgets the idempotency keys with `prefix` whose message is older than `createdBefore`, or gone.
   * The next persist writes the shorter map, so a key kind that grows with every message stays bounded.
   */
  forgetIdempotencyKeys(prefix: string, createdBefore: Date): void {
    const createdAt = new Map(this.#state.messages.map((message) => [message.id, Date.parse(message.createdAt)]));
    const cutoff = createdBefore.getTime();
    const kept = Object.entries(this.#state.idempotency).filter(
      ([key, messageId]) => !key.startsWith(prefix) || (createdAt.get(messageId) ?? Number.NEGATIVE_INFINITY) >= cutoff,
    );
    // Each user message asks this; most often no key is old enough to go.
    if (kept.length !== Object.keys(this.#state.idempotency).length) this.#replaceIdempotency(Object.fromEntries(kept));
  }

  /** The receipt of the message an idempotency key already stored, or null. */
  receiptForKey(key: string): QueuedMessageReceipt | null {
    const messageId = this.#state.idempotency[normalizeIdempotencyKey(key)];
    return messageId ? this.#receipt(messageId) : null;
  }

  deliveryForKey(key: string): DeliveryContext | null {
    const messageId = this.#state.idempotency[normalizeIdempotencyKey(key)];
    const delivery = this.#state.deliveries.find((item) => item.messageId === messageId);
    return delivery ? this.#context(delivery) : null;
  }

  /** The external conversation this delivery came from, or null for any other delivery. */
  messagingOrigin(deliveryId: string): MessagingOrigin | null {
    const delivery = this.#state.deliveries.find((item) => item.id === deliveryId);
    const message = delivery ? this.#state.messages.find((item) => item.id === delivery.messageId) : undefined;
    return message?.messaging ? structuredClone(message.messaging) : null;
  }

  /**
   * The external conversation an agent's answer goes back to: the one the request was sent from,
   * when the answer goes to the agent that sent it and to no one else. Every delivery of a message
   * runs in the conversation of its `messaging` origin, so an answer with a second recipient stays
   * in the chats.
   */
  #answerReturn(input: EnqueueInput, recipients: readonly string[]): MessagingOrigin | undefined {
    if (input.sender.kind !== "agent" || !input.replyToMessageId || recipients.length !== 1) return undefined;
    const request = this.#state.messages.find((message) => message.id === input.replyToMessageId);
    if (!request?.messagingReturn || request.sender.kind !== "agent" || request.sender.agentId !== recipients[0])
      return undefined;
    return structuredClone(request.messagingReturn);
  }

  /**
   * The task a teammate's answer returns to: the task the request was sent from, when the answer
   * goes to the agent that sent it and to no one else.
   */
  answerTaskId(senderAgentId: string, replyToMessageId: string, recipientAgentIds: readonly string[]): string | null {
    if (recipientAgentIds.length !== 1) return null;
    const request = this.#index().messageById.get(replyToMessageId);
    if (!request?.senderTaskId || request.sender.kind !== "agent" || request.sender.agentId !== recipientAgentIds[0])
      return null;
    const received = (this.#index().deliveriesByMessage.get(request.id) ?? []).some(
      (delivery) => delivery.recipientAgentId === senderAgentId,
    );
    return received ? request.senderTaskId : null;
  }

  /**
   * The deliveries of requests that an agent sent from one messaging link, whose answer goes back to
   * it, and that have not ended.
   */
  pendingMessagingReturns(linkId: string): number {
    const messageIds = new Set(
      this.#state.messages.filter((message) => message.messagingReturn?.linkId === linkId).map((message) => message.id),
    );
    return this.#state.deliveries.filter(
      (delivery) =>
        messageIds.has(delivery.messageId) &&
        (delivery.status === "queued" || delivery.status === "starting" || delivery.status === "running"),
    ).length;
  }

  /** The deliveries of one messaging link that have not ended, oldest first. */
  unresolvedMessagingDeliveries(linkId: string): DeliveryContext[] {
    const messageIds = new Set(
      this.#state.messages.filter((message) => message.messaging?.linkId === linkId).map((message) => message.id),
    );
    return this.#contexts(
      this.#state.deliveries
        .filter(
          (delivery) =>
            messageIds.has(delivery.messageId) &&
            (delivery.status === "queued" || delivery.status === "starting" || delivery.status === "running"),
        )
        .sort(compareQueueOrder),
    );
  }

  enqueue = Effect.fn("MailboxStore.enqueue")(function* (
    this: MailboxStore,
    input: EnqueueInput,
  ): Effect.fn.Return<QueuedMessageReceipt, StoredStateFailure> {
    try {
      // Every caller's key takes one form here, so a long provider id never fails a message.
      const idempotencyKey =
        input.idempotencyKey === undefined ? undefined : normalizeIdempotencyKey(input.idempotencyKey);
      if (idempotencyKey) {
        const existingMessageId = this.#state.idempotency[idempotencyKey];
        if (existingMessageId) return this.#receipt(existingMessageId);
      }

      const recipients = [...new Set(input.recipientAgentIds)];
      const validateRecipients = this.prepareDelivery(recipients);
      if (recipients.length === 0) throw new Error(sourceText("error.backend.recipientRequired"));
      if (input.taskId !== undefined && recipients.length !== 1) throw new Error("A task message has one recipient.");
      if (recipients.length > INPUT_LIMITS.messageRecipients) {
        throw new Error(sourceText("error.backend.recipientLimit", { limit: INPUT_LIMITS.messageRecipients }));
      }
      if (recipients.some((id) => !id || id.length > INPUT_LIMITS.identifier)) {
        throw new Error("A message recipient is invalid.");
      }
      // The last check of every route from one agent to another: tools, follow-ups, handoffs, relays.
      const sender = input.sender;
      if (sender.kind === "agent" && this.#spaces) {
        const foreign = recipients.find((id) => !this.#spaces?.sameSpace(sender.agentId, id));
        if (foreign) throw new Error(sourceText("error.backend.spaceOtherAgent", { agent: foreign }));
      }

      const text = input.text.trim();
      if (text.length > INPUT_LIMITS.messageText) throw new Error(sourceText("error.agent.messageTooLong"));

      const drafts = (input.draftIds ?? []).map((id) => {
        const draft = this.#state.drafts.find((candidate) => candidate.id === id);
        if (!draft) throw new Error(sourceText("error.backend.attachmentDraftGone", { id }));
        if (draft.ownerEditId) throw new Error(sourceText("error.backend.attachmentInQueueEdit"));
        return draft;
      });
      if (drafts.length !== new Set(input.draftIds ?? []).size) {
        throw new Error("Duplicate attachment draft.");
      }
      const voiceDraft =
        input.voiceRecordingDraftId === undefined
          ? undefined
          : this.#state.drafts.find((candidate) => candidate.id === input.voiceRecordingDraftId);
      if (input.voiceRecordingDraftId !== undefined) {
        if (
          !voiceDraft ||
          voiceDraft.ownerEditId ||
          input.sender.kind !== "user" ||
          drafts.includes(voiceDraft) ||
          playableMediaKind(voiceDraft.mimeType) !== "audio"
        )
          throw new Error("Invalid voice recording draft.");
      }
      const sourcePaths = [...drafts.map((draft) => draft.path), ...(input.sourcePaths ?? [])];
      if (!text && sourcePaths.length === 0) throw new Error(sourceText("error.backend.messageEmpty"));
      if (sourcePaths.length > MAX_ATTACHMENTS) {
        throw new Error(sourceText("error.backend.attachLimit", { limit: MAX_ATTACHMENTS }));
      }

      // Only an agent, or a Motion event that needs no action, marks information that wakes nobody; it
      // expects no reply either.
      const fyi =
        input.fyi === true &&
        (input.sender.kind === "agent" || (input.sender.kind === "user" && input.notice === "motion-event"));
      const createdAt = new Date().toISOString();
      const messageId = randomUUID();
      const attachments = yield* this.#files
        .commitMessageTransfer(messageId, input.sender, recipients, messageId, createdAt, sourcePaths)
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      const voiceTransferId = voiceRecordingTransferId(messageId);
      const removeTransfers = Effect.all(
        [this.#files.removeTransfer(messageId), this.#files.removeTransfer(voiceTransferId)],
        { discard: true },
      ).pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      const voiceRecording = voiceDraft
        ? yield* this.#files
            .commitMessageTransfer(voiceTransferId, input.sender, recipients, messageId, createdAt, [voiceDraft.path])
            .pipe(
              // The commit types a file by its name, and WebM has no type there; the draft has it.
              Effect.map(([committed]) => committed && { ...committed, mimeType: voiceDraft.mimeType }),
              Effect.mapError(({ cause }) => new StoredStateFailure({ cause })),
              Effect.tapError(() => removeTransfers),
            )
        : undefined;
      try {
        validateRecipients();
        input.validateBeforeCommit?.();
      } catch (error) {
        yield* removeTransfers;
        throw error;
      }
      const committedByDraftId = new Map(drafts.map((draft, index) => [draft.id, attachments[index]] as const));
      const messaging = input.messaging ?? this.#answerReturn(input, recipients);
      const message: StoredMessage = {
        ...(input.channelId === undefined ? {} : { channelId: input.channelId }),
        ...(messaging ? { messaging } : {}),
        ...(input.messagingReturn ? { messagingReturn: input.messagingReturn } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.senderTaskId ? { senderTaskId: input.senderTaskId } : {}),
        ...((input.taskId || input.senderTaskId) && input.heldRequestIds?.length
          ? { heldRequestIds: [...input.heldRequestIds] }
          : {}),
        id: messageId,
        sender: input.sender,
        ...(input.eventCheck ? { eventCheck: input.eventCheck } : {}),
        ...(input.sender.kind === "user" && input.notice ? { notice: input.notice } : {}),
        ...(input.sender.kind === "user" && input.senderMember && !input.notice
          ? { senderMember: input.senderMember }
          : {}),
        ...(input.sender.kind === "agent" && input.requesterIds?.length
          ? { requesterIds: [...input.requesterIds] }
          : {}),
        text: rewriteAttachmentReferences(text, (reference) => {
          const attachment = committedByDraftId.get(reference.attachmentId);
          return attachment ? { attachmentId: attachment.id, name: attachment.name } : null;
        }),
        attachments,
        ...(voiceRecording ? { voiceRecording } : {}),
        replyToMessageId: input.replyToMessageId ?? null,
        ...(input.expectsReply === false || fyi ? { expectsReply: false as const } : {}),
        ...(fyi ? { fyi: true as const } : {}),
        createdAt,
      };
      const deliveries = recipients.map<StoredDelivery>((recipientAgentId) => ({
        id: randomUUID(),
        messageId,
        recipientAgentId,
        queueOrder: this.#nextQueueOrder(recipientAgentId),
        status: "queued",
        turnId: null,
        error: null,
        createdAt,
      }));

      this.#state.messages.push(message);
      recordRestartActivity();
      this.#state.deliveries.push(...deliveries);
      if (idempotencyKey) this.#setIdempotencyKey(idempotencyKey, messageId);
      const usedDrafts = voiceDraft ? [...drafts, voiceDraft] : drafts;
      this.#state.drafts = this.#state.drafts.filter((draft) => !usedDrafts.includes(draft));
      this.#changes.messageIds.add(messageId);
      for (const delivery of deliveries) this.#changes.deliveryIds.add(delivery.id);
      for (const draft of usedDrafts) this.#changes.draftIds.add(draft.id);
      try {
        this.#persist();
      } catch (error) {
        const deliveryIds = new Set(deliveries.map((delivery) => delivery.id));
        this.#state.messages = this.#state.messages.filter((candidate) => candidate.id !== messageId);
        this.#state.deliveries = this.#state.deliveries.filter((candidate) => !deliveryIds.has(candidate.id));
        if (idempotencyKey && this.#state.idempotency[idempotencyKey] === messageId) {
          this.#deleteIdempotencyKey(idempotencyKey);
        }
        for (const draft of usedDrafts) {
          if (!this.#state.drafts.some((candidate) => candidate.id === draft.id)) {
            this.#state.drafts.push(draft);
          }
        }
        yield* removeTransfers;
        throw error;
      }
      // The message is saved: failing now would hide a delivery that runs from its caller. A draft
      // folder left behind holds copies only, and a restart clears it with the other drafts.
      yield* this.#files.removeAttachmentDirectories(usedDrafts.map((draft) => draft.path)).pipe(Effect.ignore);
      if (
        input.sender.kind === "agent" &&
        input.channelId === undefined &&
        input.taskId === undefined &&
        input.senderTaskId === undefined
      ) {
        const senderAgentId = input.sender.agentId;
        try {
          this.onAgentMessage?.({
            messageId,
            senderAgentId,
            recipientAgentIds: recipients,
            text,
            ...(input.summary ? { summary: input.summary } : {}),
          });
        } catch {
          // What a channel shows of the message never fails the send.
        }
      }
      return this.#receipt(messageId);
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /**
   * Commits the uploads of one channel request before any member holds it. A channel dispatches
   * when a member is free, which can be after a restart, and a restart clears every draft and its
   * files. The files therefore become a channel-owned message here, with no delivery: the request
   * keeps durable references, every later dispatch re-sends the stored copies, and the files leave
   * with the channel through `deleteChannelData`.
   */

  commitChannelAttachments = Effect.fn("MailboxStore.commitChannelAttachments")(function* (
    this: MailboxStore,
    input: {
      channelId: string;
      messageId: string;
      text: string;
      draftIds: string[];
      /** Throws when the channel can no longer take the request; runs after the copy. */
      assertOpen?: () => void;
    },
  ): Effect.fn.Return<CommittedChannelAttachments, StoredStateFailure> {
    try {
      const ids = new Set(input.draftIds);
      if (ids.size !== input.draftIds.length) throw new Error("Duplicate attachment drafts.");
      const drafts = input.draftIds.map((id) => {
        const draft = this.#state.drafts.find((candidate) => candidate.id === id);
        if (!draft) throw new Error(sourceText("error.backend.attachmentDraftGone", { id }));
        if (draft.ownerEditId) throw new Error(sourceText("error.backend.attachmentInQueueEdit"));
        return draft;
      });
      if (drafts.length > MAX_ATTACHMENTS)
        throw new Error(sourceText("error.backend.attachLimit", { limit: MAX_ATTACHMENTS }));
      const sender: StoredMessage["sender"] = { kind: "user" };
      const createdAt = new Date().toISOString();
      const attachments = yield* this.#files
        .commitMessageTransfer(
          input.messageId,
          sender,
          [],
          input.messageId,
          createdAt,
          drafts.map((draft) => draft.path),
        )
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      // The channel can be archived or deleted during the copy. Refuse before the drafts are
      // consumed, so the composer can send the same files again.
      let refusal: unknown = null;
      try {
        input.assertOpen?.();
      } catch (error) {
        refusal = error;
      }
      if (refusal !== null) {
        yield* this.#files
          .removeTransfer(input.messageId)
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
        throw refusal;
      }
      const committedByDraftId = new Map(drafts.map((draft, index) => [draft.id, attachments[index]] as const));
      const message: StoredMessage = {
        channelId: input.channelId,
        id: input.messageId,
        sender,
        text: rewriteAttachmentReferences(input.text, (reference) => {
          const attachment = committedByDraftId.get(reference.attachmentId);
          return attachment ? { attachmentId: attachment.id, name: attachment.name } : null;
        }),
        attachments,
        replyToMessageId: null,
        createdAt,
      };
      this.#state.messages.push(message);
      this.#state.drafts = this.#state.drafts.filter((draft) => !ids.has(draft.id));
      this.#changes.messageIds.add(message.id);
      for (const id of ids) this.#changes.draftIds.add(id);
      try {
        this.#persist("channel.attachments-committed", `mailbox:channel-attachments:${input.messageId}`);
      } catch (error) {
        this.#state.messages = this.#state.messages.filter((candidate) => candidate !== message);
        for (const draft of drafts)
          if (!this.#state.drafts.some((candidate) => candidate.id === draft.id)) this.#state.drafts.push(draft);
        yield* this.#files
          .removeTransfer(input.messageId)
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
        throw error;
      }
      // The draft folders stay until the channel accepts the request. A send the channel refuses
      // after this point (archived meanwhile, a reply target gone, a failed write) reverts, and the
      // composer can send the same drafts again.
      const accept = this.#files.removeAttachmentDirectories(drafts.map((draft) => draft.path)).pipe(Effect.ignore);
      const revert = Effect.gen({ self: this }, function* () {
        const before = { messages: this.#state.messages, drafts: this.#state.drafts };
        this.#state.messages = before.messages.filter((candidate) => candidate !== message);
        this.#state.drafts = [
          ...before.drafts,
          ...drafts.filter((draft) => !before.drafts.some((candidate) => candidate.id === draft.id)),
        ];
        this.#changes.messageIds.add(message.id);
        for (const draft of drafts) this.#changes.draftIds.add(draft.id);
        try {
          this.#persist("channel.attachments-reverted", `mailbox:channel-attachments-reverted:${input.messageId}`);
        } catch (cause) {
          // The database still holds the committed request. Memory must say the same, or the drafts
          // would show as restored now and be gone after a restart.
          this.#state.messages = before.messages;
          this.#state.drafts = before.drafts;
          return yield* new StoredStateFailure({ cause });
        }
        yield* this.#files.removeTransfer(input.messageId).pipe(Effect.ignore);
      }).pipe(Effect.uninterruptible);
      return { text: message.text, attachments: attachments.map(toAttachmentSummary), accept, revert };
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /**
   * A delivery held for editing stays listed, marked `editing`, and keeps its position. Hiding it
   * removed the row on every other device and renumbered the rest for as long as the edit ran,
   * which reads as lost messages.
   */
  listQueue(agentId: string): QueueSnapshot {
    // Only this agent's deliveries and their messages are indexed. Indexing the whole mailbox cost
    // about 1.4 ms for each call with a few thousand stored messages, and a client reads the queue of
    // each agent when it connects and again after each queue change.
    const own = this.#deliveriesTo(agentId);
    const messages = this.#index().messageById;
    // A queued channel, messaging or task delivery takes a place in the agent's queue too.
    const positions = new Map(
      own
        .filter((delivery) => delivery.status === "queued" && !waitsForPlanContinuation(delivery))
        .sort(compareQueueOrder)
        .map((delivery, index) => [delivery.id, index + 1] as const),
    );
    return {
      agentId,
      // Queue order, not storage order: a restart reads the deliveries back sorted by their
      // creation time and identity, which would otherwise reorder rows a client already saw.
      deliveries: own
        .filter((delivery) => {
          const message = messages.get(delivery.messageId);
          return !(message?.channelId || message?.messaging || message?.taskId);
        })
        .sort(compareQueueOrder)
        .map((delivery) =>
          this.#publicDelivery(delivery, positions, this.#requireMessage(delivery.messageId, messages)),
        ),
    };
  }

  /**
   * The queued channel, messaging and task work of this agent, in queue order. `listQueue` hides it, so a
   * caller that reorders the queue the user sees has to put these ids back before the mailbox reads
   * the order.
   */
  queuedExecutionDeliveryIds(agentId: string): string[] {
    const executionMessageIds = this.#executionMessageIds();
    return this.#openDeliveriesOf(agentId)
      .filter(
        (delivery) =>
          delivery.status === "queued" &&
          !waitsForPlanContinuation(delivery) &&
          executionMessageIds.has(delivery.messageId),
      )
      .sort(compareQueueOrder)
      .map((delivery) => delivery.id);
  }

  /** Indexed once for a whole read: a queue holds one delivery for each message the agent has. */
  #executionMessageIds(): Set<string> {
    const ids = new Set<string>();
    for (const message of this.#state.messages)
      if (message.channelId || message.messaging || message.taskId) ids.add(message.id);
    return ids;
  }

  /** Indexed once for a whole read, so a read over many deliveries does not scan the messages for each one. */
  #messagesById(): ReadonlyMap<string, StoredMessage> {
    return this.#index().messageById;
  }

  /** The task a delivery runs in, or null for the agent's own chat. */
  taskIdForDelivery(deliveryId: string): string | null {
    const delivery = this.#index().deliveryById.get(deliveryId);
    return delivery ? this.#taskIdOf(delivery) : null;
  }

  #taskIdOf(delivery: StoredDelivery, messages?: ReadonlyMap<string, StoredMessage>): string | null {
    return (messages ?? this.#index().messageById).get(delivery.messageId)?.taskId ?? null;
  }

  /**
   * Indexes the positions and messages once, so a list of contexts does not sort or scan for each one.
   * Only a queued delivery has a position, so a list of started deliveries does not sort the queue.
   */
  #contexts(deliveries: StoredDelivery[]): DeliveryContext[] {
    if (deliveries.length === 0) return [];
    const positions = deliveries.some((delivery) => delivery.status === "queued")
      ? this.#queuedPositions()
      : new Map<string, number>();
    const messages = this.#messagesById();
    return deliveries.map((delivery) => this.#context(delivery, positions, messages));
  }

  /** The tasks of this agent that have a queued message, in queue order of their first one. */
  queuedTaskIds(agentId: string): string[] {
    const ids = new Set<string>();
    for (const delivery of this.#queuedFor(agentId)) {
      const taskId = this.#taskIdOf(delivery);
      if (taskId) ids.add(taskId);
    }
    return [...ids];
  }

  /** The messages of one task that wait to start, in queue order, for the task's panel. */
  queuedTaskMessages(agentId: string, taskId: string): Array<{ deliveryId: string; text: string; createdAt: string }> {
    return this.#queuedFor(agentId).flatMap((delivery) => {
      if (waitsForPlanContinuation(delivery)) return [];
      const message = this.#requireMessage(delivery.messageId);
      return message.taskId === taskId
        ? [{ deliveryId: delivery.id, text: message.text, createdAt: message.createdAt }]
        : [];
    });
  }

  /** Queued and active work per task for one agent, in a single pass over its open deliveries. */
  taskWork(agentId: string): Map<string, TaskWork> {
    const works = new Map<string, TaskWork>();
    const workOf = (taskId: string): TaskWork => {
      const existing = works.get(taskId);
      if (existing) return existing;
      const work: TaskWork = { queuedMessages: [], queue: [], active: false };
      works.set(taskId, work);
      return work;
    };
    const queued: StoredDelivery[] = [];
    const active: StoredDelivery[] = [];
    for (const delivery of this.#openDeliveriesOf(agentId)) {
      if (delivery.status === "queued") {
        if (!waitsForPlanContinuation(delivery)) queued.push(delivery);
      } else if (delivery.status === "starting" || delivery.status === "running") {
        active.push(delivery);
      }
    }
    if (queued.length === 0 && active.length === 0) return works;
    const messages = this.#messagesById();
    for (const delivery of active) {
      const taskId = this.#taskIdOf(delivery, messages);
      if (taskId) workOf(taskId).active = true;
    }
    const queuedByTask = new Map<string, Array<{ delivery: StoredDelivery; message: StoredMessage }>>();
    for (const delivery of queued.sort(compareQueueOrder)) {
      const message = messages.get(delivery.messageId);
      if (!message?.taskId) continue;
      const items = queuedByTask.get(message.taskId) ?? [];
      items.push({ delivery, message });
      queuedByTask.set(message.taskId, items);
    }
    for (const [taskId, items] of queuedByTask) {
      const work = workOf(taskId);
      const positions = new Map(items.map(({ delivery }, index) => [delivery.id, index + 1]));
      for (const { delivery, message } of items) {
        work.queuedMessages.push({ deliveryId: delivery.id, text: message.text, createdAt: message.createdAt });
        work.queue.push(this.#publicDelivery(delivery, positions, message));
      }
    }
    return works;
  }

  /** Whether a delivery of this lane is starting or running: the agent's own chat when `taskId` is null. */
  laneActive(agentId: string, taskId: string | null): boolean {
    const messages = this.#messagesById();
    return this.#openDeliveriesOf(agentId).some(
      (delivery) =>
        (delivery.status === "starting" || delivery.status === "running") &&
        this.#taskIdOf(delivery, messages) === taskId,
    );
  }

  /** Queued deliveries of this lane that are not waiting for an automatic plan continuation. */
  laneQueuedIds(agentId: string, taskId: string | null): string[] {
    const messages = this.#messagesById();
    return this.#queuedFor(agentId)
      .filter((delivery) => !waitsForPlanContinuation(delivery) && this.#taskIdOf(delivery, messages) === taskId)
      .map((delivery) => delivery.id);
  }

  /** Whether a message of this task is queued, starting or running. */
  taskBusy(agentId: string, taskId: string): boolean {
    const messages = this.#messagesById();
    return this.#openDeliveriesOf(agentId).some(
      (delivery) => isActiveDelivery(delivery) && this.#taskIdOf(delivery, messages) === taskId,
    );
  }

  /** Whether a message from an agent is still queued, starting, or running in this task. */
  taskAwaitsAgent(agentId: string, taskId: string): boolean {
    const messages = this.#messagesById();
    return this.#openDeliveriesOf(agentId).some((delivery) => {
      if (!isActiveDelivery(delivery)) return false;
      const message = messages.get(delivery.messageId);
      return message?.taskId === taskId && message.sender.kind === "agent";
    });
  }

  /** Whether a person has ever sent a message directly into this task. */
  hasTaskUserMessage(taskId: string): boolean {
    return this.#state.messages.some((message) => message.taskId === taskId && message.sender.kind === "user");
  }

  /** Whether this lane still awaits a reply from a teammate for a request sent from `turnIds` (or any turn when null). */
  awaitsTeammate(agentId: string, taskId: string | null, turnIds: ReadonlySet<string> | null): boolean {
    const messages = this.#messagesById();
    const sourceTurnIds = this.#sourceTurnIds();
    return this.#state.deliveries.some((delivery) => {
      if (!isActiveDelivery(delivery)) return false;
      const request = messages.get(delivery.messageId);
      if (
        request?.sender.kind !== "agent" ||
        request.sender.agentId !== agentId ||
        request.expectsReply === false ||
        (request.senderTaskId ?? null) !== taskId ||
        delivery.recipientAgentId === agentId
      )
        return false;
      return turnIds === null || turnIds.has(sourceTurnIds.get(delivery.messageId) ?? "");
    });
  }

  taskRequesterIds(taskId: string): string[] {
    const ids = new Set<string>();
    for (const message of this.#state.messages)
      if (message.taskId === taskId && message.sender.kind === "agent")
        for (const id of message.requesterIds ?? []) ids.add(id);
    return [...ids];
  }

  openTeammateRequestIds(agentId: string, turnId: string): string[] {
    return this.findDeliveriesByTurn(agentId, turnId).flatMap(({ delivery, channelId }) =>
      delivery.sender.kind === "agent" &&
      delivery.sender.agentId !== agentId &&
      channelId === undefined &&
      delivery.replyToMessageId === null &&
      this.expectsReply(delivery.messageId) &&
      !this.hasReplyFrom(agentId, delivery.messageId)
        ? [delivery.messageId]
        : [],
    );
  }

  requestsHeldByTask(agentId: string, taskId: string): string[] {
    const ids = new Set<string>();
    for (const message of this.#state.messages)
      if (heldTaskId(message) === taskId && message.sender.kind === "agent" && message.sender.agentId === agentId)
        for (const id of message.heldRequestIds ?? []) ids.add(id);
    return [...ids];
  }

  openRequestsHeldByTask(agentId: string, taskId: string): string[] {
    return this.requestsHeldByTask(agentId, taskId).filter((requestId) => !this.hasReplyFrom(agentId, requestId));
  }

  requestsLeftByTask(agentId: string, taskId: string): string[] {
    if (this.#taskHasOwnWork(agentId, taskId)) return [];
    return this.openRequestsHeldByTask(agentId, taskId).filter(
      (requestId) =>
        !this.heldByTask(agentId, requestId, new Set([taskId])) &&
        !this.#answeredInReportTurn(agentId, taskId, requestId),
    );
  }

  #answeredInReportTurn(agentId: string, taskId: string, requestId: string): boolean {
    const requesterId = this.requestSenderAgentId(requestId);
    if (!requesterId) return false;
    const messages = this.#messagesById();
    return this.#deliveriesTo(agentId).some((delivery) => {
      const turnId = delivery.turnId;
      if (delivery.status !== "completed" || turnId === null) return false;
      const report = messages.get(delivery.messageId);
      if (report?.senderTaskId !== taskId || !report.heldRequestIds?.includes(requestId)) return false;
      const turnRequestIds = new Set(
        this.#deliveriesTo(agentId)
          .filter((candidate) => candidate.turnId === turnId)
          .map((candidate) => candidate.messageId),
      );
      return this.hasAgentMessageFromTurnTo(agentId, turnId, requesterId, turnRequestIds);
    });
  }

  useTaskRunsInProvider(probe: (agentId: string, taskId: string) => boolean): void {
    this.#taskRunsInProvider = probe;
  }

  taskRunsInProvider(agentId: string, taskId: string): boolean {
    return this.#taskRunsInProvider(agentId, taskId);
  }

  heldRequestIdsOf(messageId: string): string[] {
    return this.#messagesById().get(messageId)?.heldRequestIds ?? [];
  }

  requestSenderAgentId(requestId: string): string | null {
    const request = this.#index().messageById.get(requestId);
    return request?.sender.kind === "agent" ? request.sender.agentId : null;
  }

  heldByTask(agentId: string, requestId: string, exceptTaskIds: ReadonlySet<string> = new Set()): boolean {
    if (this.hasReplyFrom(agentId, requestId)) return false;
    const taskIds = new Set<string>();
    for (const message of this.#index().messagesBySenderAgent.get(agentId) ?? NO_MESSAGES) {
      const taskId = heldTaskId(message);
      if (!taskId || exceptTaskIds.has(taskId) || !message.heldRequestIds?.includes(requestId)) continue;
      taskIds.add(taskId);
    }
    return [...taskIds].some((taskId) => this.taskStillWorks(agentId, taskId));
  }

  taskStillWorks(agentId: string, taskId: string): boolean {
    return this.#taskWorksItself(agentId, taskId) || this.taskAwaitsTeammate(agentId, taskId);
  }

  taskAwaitsTeammate(agentId: string, taskId: string): boolean {
    const messages = this.#messagesById();
    return this.#openDeliveries().some((delivery) => {
      const message = messages.get(delivery.messageId);
      return (
        message?.senderTaskId === taskId &&
        message.sender.kind === "agent" &&
        message.sender.agentId === agentId &&
        message.expectsReply !== false &&
        delivery.recipientAgentId !== agentId
      );
    });
  }

  #taskHasOwnWork(agentId: string, taskId: string): boolean {
    const messages = this.#messagesById();
    return this.#openDeliveriesOf(agentId).some((delivery) => {
      const message = messages.get(delivery.messageId);
      return (
        message?.taskId === taskId ||
        (message?.senderTaskId === taskId && message.sender.kind === "agent" && message.sender.agentId === agentId)
      );
    });
  }

  #taskWorksItself(agentId: string, taskId: string): boolean {
    return this.#taskHasOwnWork(agentId, taskId) || this.#taskRunsInProvider(agentId, taskId);
  }

  /**
   * Moves a queued message of the person into a task, so it runs beside the agent's own chat. Only a
   * message with one recipient and no channel or external origin can move.
   */
  /**
   * Gives a queued messaging delivery the text of a newer message of the same conversation, so one
   * turn answers both. The origin becomes the newer message, which the answer replies to, and its
   * idempotency key names this message. False when the delivery left the queue, is being edited, or
   * the text is too long.
   */
  joinQueuedMessaging = Effect.fn("MailboxStore.joinQueuedMessaging")(function* (
    this: MailboxStore,
    deliveryId: string,
    text: string,
    origin: MessagingOrigin,
    idempotencyKey: string,
  ): Effect.fn.Return<boolean, StoredStateFailure> {
    try {
      const key = normalizeIdempotencyKey(idempotencyKey);
      const delivery = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
      if (delivery?.status !== "queued" || delivery.editId || this.#queueUpdates.has(deliveryId)) return false;
      if (text.length > INPUT_LIMITS.messageText || this.#state.idempotency[key]) return false;
      const message = this.#requireMessage(delivery.messageId);
      if (message.messaging?.linkId !== origin.linkId) return false;
      const previous = this.#state.messages;
      this.#state.messages = previous.map((candidate) =>
        candidate === message ? { ...message, text, messaging: structuredClone(origin) } : candidate,
      );
      this.#setIdempotencyKey(key, message.id);
      this.#changes.messageIds.add(message.id);
      try {
        this.#persist("mailbox.messaging-joined");
      } catch (error) {
        this.#state.messages = previous;
        this.#deleteIdempotencyKey(key);
        throw error;
      }
      return true;
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  moveToTask = Effect.fn("MailboxStore.moveToTask")(function* (
    this: MailboxStore,
    agentId: string,
    deliveryId: string,
    taskId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find(
        (candidate) => candidate.id === deliveryId && candidate.recipientAgentId === agentId,
      );
      if (delivery?.status !== "queued" || delivery.editId || this.#queueUpdates.has(deliveryId))
        throw new Error(sourceText("error.backend.queuedMessageUnavailable"));
      const message = this.#requireMessage(delivery.messageId);
      const recipients = this.#state.deliveries.filter((candidate) => candidate.messageId === message.id);
      if (
        message.sender.kind !== "user" ||
        message.channelId ||
        message.messaging ||
        message.taskId ||
        recipients.length !== 1
      )
        throw new Error(sourceText("error.backend.taskMoveRefused"));
      const previous = this.#state.messages;
      this.#state.messages = previous.map((candidate) => (candidate === message ? { ...message, taskId } : candidate));
      this.#changes.messageIds.add(message.id);
      try {
        this.#persist("mailbox.task-assigned", `mailbox:task-assigned:${deliveryId}`);
      } catch (error) {
        this.#state.messages = previous;
        throw error;
      }
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  listRuntimeWork(agentIds: readonly string[], failedTurns: ReadonlyMap<string, string>): AgentRuntimeWorkItem[] {
    const targetAgentIds = new Set(agentIds);
    const working: StoredDelivery[] = [];
    const failed: StoredDelivery[] = [];
    const workingAgentIds = new Set<string>();
    const failedAgentIds = new Set<string>();
    for (const delivery of this.#state.deliveries) {
      if (!targetAgentIds.has(delivery.recipientAgentId)) continue;
      const isWorking = delivery.status === "starting" || delivery.status === "running";
      const isCurrentFailure =
        delivery.status === "failed" && delivery.turnId === failedTurns.get(delivery.recipientAgentId);
      if (!isWorking && !isCurrentFailure) continue;
      const seenAgentIds = isCurrentFailure ? failedAgentIds : workingAgentIds;
      if (seenAgentIds.has(delivery.recipientAgentId)) continue;
      seenAgentIds.add(delivery.recipientAgentId);
      (isCurrentFailure ? failed : working).push(delivery);
    }
    const selected = [
      ...failed.slice(0, AGENT_RUNTIME_ATTENTION_LIMIT),
      ...working.slice(0, AGENT_RUNTIME_WORKING_ITEMS_LIMIT),
    ];
    const messageIds = new Set(selected.map((delivery) => delivery.messageId));
    const messages = new Map(
      this.#state.messages.filter((message) => messageIds.has(message.id)).map((message) => [message.id, message]),
    );
    return selected.map((delivery) => {
      const message = messages.get(delivery.messageId);
      if (!message) throw new Error(`Mailbox message is missing: ${delivery.messageId}`);
      if (delivery.status !== "starting" && delivery.status !== "running" && delivery.status !== "failed") {
        throw new Error(`Mailbox runtime delivery has an invalid status: ${delivery.status}`);
      }
      return {
        id: delivery.id,
        agentId: delivery.recipientAgentId,
        turnId: delivery.turnId,
        status: delivery.status,
        text: message.text.slice(0, AGENT_RUNTIME_TEXT_LIMIT),
        error: delivery.error?.slice(0, AGENT_RUNTIME_TEXT_LIMIT) ?? null,
      };
    });
  }

  /**
   * For each agent with work: the delivery its turn runs now, if any, and how many deliveries wait.
   * A paused queue still counts its waiting deliveries. The text is cut to `textLimit`.
   */
  fleetWork(textLimit: number): Map<string, MailboxFleetWork> {
    const result = new Map<string, MailboxFleetWork>();
    const entry = (agentId: string) => {
      let work = result.get(agentId);
      if (!work) {
        work = { running: null, queued: 0 };
        result.set(agentId, work);
      }
      return work;
    };
    const running = new Map<string, StoredDelivery>();
    for (const delivery of this.#state.deliveries) {
      if (delivery.status === "queued") {
        // A held note starts no turn, so it does not make the agent read as queued.
        if (!this.#isHeldNote(delivery)) entry(delivery.recipientAgentId).queued += 1;
      } else if (
        (delivery.status === "starting" || delivery.status === "running") &&
        !running.has(delivery.recipientAgentId)
      )
        running.set(delivery.recipientAgentId, delivery);
    }
    if (running.size === 0) return result;
    const messageIds = new Set([...running.values()].map((delivery) => delivery.messageId));
    const messages = new Map(
      this.#state.messages.filter((message) => messageIds.has(message.id)).map((message) => [message.id, message]),
    );
    for (const [agentId, delivery] of running) {
      const message = messages.get(delivery.messageId);
      if (!message) continue;
      entry(agentId).running = {
        deliveryId: delivery.id,
        turnId: delivery.turnId,
        text: message.text.slice(0, textLimit),
        ...(message.channelId ? { channelId: message.channelId } : {}),
        ...(message.taskId ? { taskId: message.taskId } : {}),
        ...(message.sender.kind === "routine" ? { routineName: message.sender.routineName } : {}),
        ...(message.senderMember ? { senderMemberId: message.senderMember.id } : {}),
        createdAt: delivery.createdAt,
      };
    }
    return result;
  }

  conversationMessages(
    agentId: string,
    options: { fromCreatedAt?: string; limit?: number } = {},
  ): ConversationMessage[] {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 100));
    // Only the messages this agent sent or got are indexed: the rest are skipped below anyway, and
    // indexing the deliveries of the whole mailbox took most of each call. A queue change reads this
    // for the agent and for every agent that ever sent it a message.
    const mail = this.#index();
    const relevantMessageIds = new Set<string>();
    for (const delivery of this.#deliveriesTo(agentId)) relevantMessageIds.add(delivery.messageId);
    for (const message of mail.messagesBySenderAgent.get(agentId) ?? NO_MESSAGES) relevantMessageIds.add(message.id);
    const deliveriesByMessage = mail.deliveriesByMessage;
    // The relevant messages, newest first in stored order: the others were skipped below anyway.
    const relevantMessages = [...relevantMessageIds]
      .flatMap((id) => {
        const message = mail.messageById.get(id);
        return message ? [message] : [];
      })
      .sort((left, right) => (mail.messagePosition.get(right.id) ?? 0) - (mail.messagePosition.get(left.id) ?? 0));
    const selectedStoredMessages: StoredMessage[] = [];
    let completedCount = 0;
    for (const message of relevantMessages) {
      if (message.channelId || message.messaging || message.taskId) continue;
      // A request the agent sent from a Slack thread or a sub-task belongs there, not to its own chat.
      // The teammate it went to still sees it.
      if (
        (message.messagingReturn || message.senderTaskId) &&
        message.sender.kind === "agent" &&
        message.sender.agentId === agentId
      )
        continue;
      const deliveries = deliveriesByMessage.get(message.id) ?? [];
      const ownMessage = message.sender.kind === "agent" && message.sender.agentId === agentId;
      let relevant = ownMessage;
      let active = false;
      for (const delivery of deliveries) {
        if (!ownMessage && delivery.recipientAgentId !== agentId) continue;
        relevant = true;
        if (isActiveDelivery(delivery)) active = true;
      }
      if (!relevant) continue;
      const conversationTime = ownMessage
        ? message.createdAt
        : (deliveries.find((delivery) => delivery.recipientAgentId === agentId)?.steeredAt ?? message.createdAt);
      if (!active && options.fromCreatedAt && conversationTime < options.fromCreatedAt) continue;
      if (!active && completedCount >= limit) continue;
      selectedStoredMessages.push(message);
      if (!active) completedCount += 1;
    }
    selectedStoredMessages.reverse();
    const messages: ConversationMessage[] = [];
    const positions = this.#queuedPositions();
    const turnIds = this.#sourceTurnIds(
      new Set(
        selectedStoredMessages
          .filter((message) => message.sender.kind === "agent" && message.sender.agentId === agentId)
          .map((message) => message.id),
      ),
    );
    for (const message of selectedStoredMessages) {
      const deliveries = deliveriesByMessage.get(message.id) ?? [];
      if (message.sender.kind === "agent" && message.sender.agentId === agentId) {
        messages.push({
          id: `outbox-${message.id}`,
          turnId: turnIds.get(message.id),
          author: "system",
          source: "system",
          text: message.text,
          attachments: message.attachments.map(toAttachmentSummary),
          replyToMessageId: message.replyToMessageId,
          exchange: {
            direction: "outgoing",
            messageId: message.id,
            senderAgentId: agentId,
            recipientAgentIds: deliveries.map((item) => item.recipientAgentId),
            replyToMessageId: message.replyToMessageId,
            ...(message.expectsReply === false ? { expectsReply: false } : {}),
            deliveries: deliveries.map((item) => {
              const delivery = this.#publicDelivery(item, positions, message);
              return {
                id: delivery.id,
                recipientAgentId: delivery.recipientAgentId,
                status: delivery.status,
                position: delivery.position,
                error: delivery.error,
              };
            }),
          },
          createdAt: message.createdAt,
          status: "completed",
          itemType: AGENT_EXCHANGE_ITEM_TYPE,
        });
      }

      for (const storedDelivery of deliveries) {
        if (storedDelivery.recipientAgentId !== agentId) continue;
        const delivery = this.#publicDelivery(storedDelivery, positions, message);
        messages.push({
          id: delivery.id,
          turnId:
            storedDelivery.planContinuation?.turnIds[0] ??
            storedDelivery.resumeAfterUsageLimit?.previousTurnIds[0] ??
            storedDelivery.turnId ??
            undefined,
          author: message.sender.kind === "agent" ? "agent" : "user",
          source: message.sender.kind === "agent" ? "agent" : message.sender.kind === "routine" ? "routine" : "user",
          text: message.text,
          senderAgentId: message.sender.kind === "agent" ? message.sender.agentId : undefined,
          ...(message.senderMember ? { senderMember: { ...message.senderMember } } : {}),
          attachments: message.attachments.map(toAttachmentSummary),
          ...(message.voiceRecording && !message.voiceRecording.deletedAt
            ? { voiceRecording: toAttachmentSummary(message.voiceRecording) }
            : {}),
          replyToMessageId: message.replyToMessageId,
          delivery: {
            id: delivery.id,
            status: delivery.status,
            position: delivery.position,
          },
          exchange:
            message.sender.kind === "agent"
              ? {
                  direction: "incoming",
                  messageId: message.id,
                  senderAgentId: message.sender.agentId,
                  recipientAgentIds: deliveries.map((item) => item.recipientAgentId),
                  replyToMessageId: message.replyToMessageId,
                  ...(message.expectsReply === false ? { expectsReply: false } : {}),
                  deliveries: deliveries.map((item) => {
                    const publicItem = this.#publicDelivery(item, positions, message);
                    return {
                      id: publicItem.id,
                      recipientAgentId: publicItem.recipientAgentId,
                      status: publicItem.status,
                      position: publicItem.position,
                      error: publicItem.error,
                    };
                  }),
                }
              : undefined,
          routine:
            message.sender.kind === "routine"
              ? {
                  routineId: message.sender.routineId,
                  runId: message.sender.runId,
                  name: message.sender.routineName,
                  scheduledFor: message.sender.scheduledFor,
                }
              : undefined,
          createdAt: storedDelivery.steeredAt ?? message.createdAt,
          status: delivery.status === "failed" ? "failed" : "completed",
          itemType:
            message.sender.kind === "agent"
              ? AGENT_EXCHANGE_ITEM_TYPE
              : message.sender.kind === "routine"
                ? "routine"
                : undefined,
          ...eventCheckMarker(message.eventCheck),
          ...systemNoticeFields(message.notice),
        });
      }
    }
    return messages;
  }

  reactionFor(
    agentId: string,
    messageId: string,
    actor: ConversationReactionActor = { kind: "user" },
  ): MessageReaction | null {
    return (
      this.#state.reactions.find(
        (reaction) =>
          reaction.agentId === agentId &&
          reaction.messageId === messageId &&
          reactionActorsEqual(reaction.actor, actor),
      )?.emoji ?? null
    );
  }

  reactionsFor(agentId: string): Map<string, ConversationReaction[]> {
    const result = new Map<string, ConversationReaction[]>();
    for (const reaction of this.#state.reactions) {
      if (reaction.agentId !== agentId) continue;
      const reactions = result.get(reaction.messageId) ?? [];
      reactions.push({ emoji: reaction.emoji, actor: reaction.actor });
      result.set(reaction.messageId, reactions);
    }
    for (const reactions of result.values()) reactions.sort(compareReactionActors);
    return result;
  }

  setReaction = Effect.fn("MailboxStore.setReaction")(function* (
    this: MailboxStore,
    agentId: string,
    messageId: string,
    actor: ConversationReactionActor,
    emoji: MessageReaction | null,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const index = this.#state.reactions.findIndex(
        (reaction) =>
          reaction.agentId === agentId &&
          reaction.messageId === messageId &&
          reactionActorsEqual(reaction.actor, actor),
      );
      if (emoji === null) {
        if (index < 0) return;
        this.#state.reactions.splice(index, 1);
      } else if (index >= 0) {
        this.#state.reactions[index] = {
          agentId,
          messageId,
          emoji,
          actor,
          updatedAt: new Date().toISOString(),
        };
      } else {
        this.#state.reactions.push({
          agentId,
          messageId,
          emoji,
          actor,
          updatedAt: new Date().toISOString(),
        });
      }
      this.#changes.reactionKeys.add(mailboxReactionRowKey(agentId, messageId, actor));
      this.#persist("reaction.updated");
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /**
   * The turn that sent each message, by message id, read once for a whole lookup: agent keys are
   * kept for good, so a scan of every key for each message grows with the square of the history.
   * `only` limits the result to those messages: splitting every key of a large mailbox took about
   * 5 ms, and a conversation read needs the turns of a few messages.
   */
  #sourceTurnIds(only?: ReadonlySet<string>): Map<string, string | undefined> {
    // Every key is read once for each change of the keys, not once for each read of a chat.
    let cached = this.#turnIdsByMessage;
    if (cached?.version !== this.#idempotencyVersion) {
      const all = new Map<string, string | undefined>();
      for (const [key, messageId] of Object.entries(this.#state.idempotency)) {
        if (all.has(messageId)) continue;
        const parts = key.split(":");
        all.set(messageId, parts.length >= 3 ? parts.at(-2) : undefined);
      }
      cached = { version: this.#idempotencyVersion, turnIds: all };
      this.#turnIdsByMessage = cached;
    }
    const turnIds = new Map<string, string | undefined>();
    if (only) {
      for (const messageId of only)
        if (cached.turnIds.has(messageId)) turnIds.set(messageId, cached.turnIds.get(messageId));
    } else for (const [messageId, turnId] of cached.turnIds) turnIds.set(messageId, turnId);
    return turnIds;
  }

  /**
   * What the chat of each agent that wrote to `agentId` shows of its deliveries to it, by delivery
   * id: the sender and a key of the status, the queue position and the error, the fields of an
   * outbox copy that a queue change moves.
   */
  agentSenderDeliveryKeys(agentId: string): Map<string, { senderAgentId: string; key: string }> {
    const own = this.#deliveriesTo(agentId);
    const messages = this.#index().messageById;
    const senders = new Map<string, string>();
    for (const delivery of own) {
      const sender = messages.get(delivery.messageId)?.sender;
      if (sender?.kind === "agent") senders.set(delivery.messageId, sender.agentId);
    }
    // The position as `#queuedPositions` counts it: in the recipient's own queue order.
    const positions = new Map(
      own
        .filter((delivery) => delivery.status === "queued" && !waitsForPlanContinuation(delivery))
        .sort(compareQueueOrder)
        .map((delivery, index) => [delivery.id, index + 1] as const),
    );
    const keys = new Map<string, { senderAgentId: string; key: string }>();
    for (const delivery of own) {
      const senderAgentId = senders.get(delivery.messageId);
      if (senderAgentId === undefined) continue;
      keys.set(delivery.id, {
        senderAgentId,
        key: `${delivery.status}\u0000${positions.get(delivery.id) ?? ""}\u0000${delivery.error ?? ""}`,
      });
    }
    return keys;
  }

  senderAgentIdsForRecipient(agentId: string): string[] {
    const deliveries = this.#deliveriesTo(agentId);
    const messages = this.#index().messageById;
    const result = new Set<string>();
    for (const delivery of deliveries) {
      const sender = this.#requireMessage(delivery.messageId, messages).sender;
      if (sender.kind === "agent") result.add(sender.agentId);
    }
    return [...result];
  }

  /**
   * The delivery that starts the next turn in one lane of this agent: its own chat (`taskId` null,
   * with its channel and messaging work), or one task. Each lane runs one turn at a time.
   */
  nextQueued(agentId: string, taskId: string | null = null, ownerOnly = false): DeliveryContext | null {
    if (this.laneActive(agentId, taskId)) return null;
    const now = Date.now();
    const messages = this.#messagesById();
    const delivery = this.#queuedFor(agentId).find(
      (candidate) =>
        this.#taskIdOf(candidate, messages) === taskId &&
        // A guardrails pause holds the agent's own work: the owner's messages pass the work it holds.
        (!ownerOnly || isOwnerWork(this.#requireMessage(candidate.messageId, messages))) &&
        !this.#holdsReply(candidate, now) &&
        !this.#isHeldNote(candidate, messages) &&
        !this.#coalesces(candidate, now, messages),
    );
    return delivery && this.#mayStart(delivery) ? this.#context(delivery, undefined, messages) : null;
  }

  /**
   * The held notes that join the turn of this delivery: every queued note to the same agent. Only a
   * turn of the agent's own chat takes them, so a task message starts alone. The drain decides for
   * channel, messaging and routine-session turns, which do not run in that chat either.
   */
  notesToStartWith(deliveryId: string): DeliveryContext[] {
    const next = this.#index().deliveryById.get(deliveryId);
    if (!next) return [];
    const messages = this.#messagesById();
    if (this.#taskIdOf(next, messages)) return [];
    // A teammate message that waits to start with the rest of its burst joins this turn too.
    const now = Date.now();
    return this.#contexts(
      this.#queuedFor(next.recipientAgentId).filter(
        (candidate) =>
          candidate.id !== next.id &&
          this.#mayStart(candidate) &&
          (this.#isHeldNote(candidate, messages) || this.#coalesces(candidate, now, messages)),
      ),
    );
  }

  /**
   * A new message from a teammate in the agent's own chat that is younger than
   * `AGENT_WAKE_COALESCE_MS`: it starts no turn yet, so the messages of a burst start one turn. An
   * answer that waits for other teammates keeps its own hold, and a note is held anyway.
   */
  #coalesces(delivery: StoredDelivery, now: number, messages?: ReadonlyMap<string, StoredMessage>): boolean {
    if (delivery.status !== "queued" || delivery.resumeAfterUsageLimit) return false;
    if (now - (Date.parse(delivery.createdAt) || 0) >= AGENT_WAKE_COALESCE_MS) return false;
    const message = (messages ?? this.#index().messageById).get(delivery.messageId);
    return (
      message !== undefined &&
      message.sender.kind === "agent" &&
      message.sender.agentId !== delivery.recipientAgentId &&
      !message.notice &&
      !message.channelId &&
      !message.messaging &&
      !message.taskId &&
      !message.eventCheck &&
      !isNote(message, delivery.recipientAgentId) &&
      !this.#holdsReply(delivery, now)
    );
  }

  /**
   * Information from a teammate that nobody must act on now: a new message from another agent that
   * it marked `fyi`. It starts no turn of its own. It waits in the queue and joins the next turn
   * of the agent's own chat that something else starts, so a status update does not cost a turn.
   * After `NOTE_HOLD_LIMIT_MS` it is held no longer: an agent that stays idle would never read it.
   */
  #isHeldNote(delivery: StoredDelivery, messages?: ReadonlyMap<string, StoredMessage>): boolean {
    if (delivery.status !== "queued" || delivery.resumeAfterUsageLimit) return false;
    if (Date.now() - (Date.parse(delivery.createdAt) || 0) >= NOTE_HOLD_LIMIT_MS) return false;
    const message = (messages ?? this.#index().messageById).get(delivery.messageId);
    return message !== undefined && isNote(message, delivery.recipientAgentId);
  }

  /**
   * Startup reconcile of notes that waited for a turn that never came. A note older than
   * `NOTE_STALE_LIMIT_MS` is closed as cancelled with a reason, never deleted. Younger notes whose
   * hold ended stay queued and start a turn. Returns the agents with closed notes (with counts) and
   * the agents whose notes are due now.
   */
  closeStaleNotes(reason: string, now = Date.now()): { closed: Map<string, number>; due: string[] } {
    const closed = new Map<string, number>();
    const due = new Set<string>();
    const stale: StoredDelivery[] = [];
    const messages = this.#messagesById();
    for (const delivery of this.#state.deliveries) {
      if (delivery.status !== "queued" || delivery.resumeAfterUsageLimit) continue;
      const message = messages.get(delivery.messageId);
      if (!message || !isNote(message, delivery.recipientAgentId)) continue;
      const age = now - (Date.parse(delivery.createdAt) || 0);
      if (age >= NOTE_STALE_LIMIT_MS) stale.push(delivery);
      else if (age >= NOTE_HOLD_LIMIT_MS) due.add(delivery.recipientAgentId);
    }
    if (stale.length === 0) return { closed, due: [...due] };
    for (const delivery of stale) {
      delivery.status = "cancelled";
      delivery.error = redactText(reason);
      this.#changes.deliveryIds.add(delivery.id);
    }
    try {
      this.#persist("delivery.stale-notes-closed");
    } catch (error) {
      for (const delivery of stale) {
        delivery.status = "queued";
        delivery.error = null;
      }
      throw error;
    }
    for (const delivery of stale) {
      closed.set(delivery.recipientAgentId, (closed.get(delivery.recipientAgentId) ?? 0) + 1);
      due.delete(delivery.recipientAgentId);
    }
    return { closed, due: [...due] };
  }

  /**
   * The deliveries of one turn, the one that started it first. A held note is older than the message
   * that it joined, and a reader of the first delivery, such as the turn's origin, means that message.
   */
  #leadFirst(deliveries: StoredDelivery[]): StoredDelivery[] {
    const messages = this.#index().messageById;
    const joined = (delivery: StoredDelivery) => {
      const message = messages.get(delivery.messageId);
      return message !== undefined && isNote(message, delivery.recipientAgentId) ? 1 : 0;
    };
    return [...deliveries].sort((left, right) => joined(left) - joined(right));
  }

  /**
   * The teammate answers that start in the same turn as this delivery. For an answer, these are the
   * other answers to the same request. For a message from the person, these are the answers that
   * wait for a slow teammate: the person writes before all answers are in, so they are read now.
   */
  repliesToStartWith(deliveryId: string): DeliveryContext[] {
    const next = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
    if (!next) return [];
    const message = this.#requireMessage(next.messageId);
    const requestId = isAnswer(message) ? message.replyToMessageId : null;
    if (message.sender.kind !== "user" && !requestId) return [];
    // A teammate's answer runs in the agent's own chat, so a task message starts alone.
    if (message.taskId) return [];
    const messages = this.#messagesById();
    return this.#contexts(
      this.#queuedFor(next.recipientAgentId).filter((candidate) => {
        if (candidate.id === next.id || !this.#mayStart(candidate) || this.#taskIdOf(candidate, messages)) return false;
        // Also an answer that a later turn released: the person's message reads it now.
        if (!requestId) return this.#awaitsTeammates(candidate);
        const reply = this.#requireMessage(candidate.messageId, messages);
        return isAnswer(reply) && reply.replyToMessageId === requestId;
      }),
    );
  }

  /**
   * The receipt of an identical request that `senderAgentId` already sent, when every recipient
   * still has it queued, starting or running. The text and the link must match, and a message with
   * a file never matches. An agent that repeats itself to a busy teammate adds nothing.
   */
  activeDuplicate(input: {
    senderAgentId: string;
    recipientAgentIds: readonly string[];
    text: string;
    replyToMessageId: string | null;
    expectsReply: boolean;
    fyi: boolean;
  }): QueuedMessageReceipt | null {
    const [first, ...others] = input.recipientAgentIds;
    if (!first) return null;
    const text = input.text.trim();
    const activeFor = (agentId: string) =>
      this.#state.deliveries.filter((delivery) => delivery.recipientAgentId === agentId && isActiveDelivery(delivery));
    const candidates = new Set(activeFor(first).map((delivery) => delivery.messageId));
    const otherActive = others.map((agentId) => new Set(activeFor(agentId).map((delivery) => delivery.messageId)));
    for (const message of this.#state.messages) {
      if (
        !candidates.has(message.id) ||
        message.sender.kind !== "agent" ||
        message.sender.agentId !== input.senderAgentId ||
        message.text !== text ||
        message.attachments.length > 0 ||
        message.replyToMessageId !== input.replyToMessageId ||
        (message.expectsReply === false) !== !(input.expectsReply && !input.fyi) ||
        (message.fyi === true) !== input.fyi ||
        !otherActive.every((active) => active.has(message.id))
      )
        continue;
      return this.#receipt(message.id);
    }
    return null;
  }

  /** How many messages `senderAgentId` sent to `recipientAgentId` since `since`, answers and notes included. */
  agentMessagesBetween(senderAgentId: string, recipientAgentId: string, since: Date): number {
    const sinceMs = since.getTime();
    const toRecipient = new Set(
      this.#state.deliveries
        .filter((delivery) => delivery.recipientAgentId === recipientAgentId)
        .map((delivery) => delivery.messageId),
    );
    return this.#state.messages.filter(
      (message) =>
        message.sender.kind === "agent" &&
        message.sender.agentId === senderAgentId &&
        toRecipient.has(message.id) &&
        Date.parse(message.createdAt) >= sinceMs,
    ).length;
  }

  /** Whether this is the first message that ever reached the agent. */
  isFirstDeliveryTo(agentId: string, deliveryId: string): boolean {
    return this.#state.deliveries.find((delivery) => delivery.recipientAgentId === agentId)?.id === deliveryId;
  }

  /**
   * The messages an agent sent from one turn that ask for a reply. A turn sends such a message
   * through the `send_message` tool, which keys the message by the turn.
   */
  requestsSentInTurn(agentId: string, turnId: string): string[] {
    const ids: string[] = [];
    for (const [key, messageId] of Object.entries(this.#state.idempotency)) {
      const parts = key.split(":");
      if (parts.length < 3 || parts.at(-2) !== turnId) continue;
      const message = this.#state.messages.find((candidate) => candidate.id === messageId);
      if (message?.sender.kind === "agent" && message.sender.agentId === agentId && message.expectsReply !== false) {
        ids.push(message.id);
      }
    }
    return ids;
  }

  /**
   * Whether a request still waits for its recipients: a copy is queued, starting or running; a
   * recipient ended its turn and owes the requester a deferred result; or a message from a
   * recipient is on its way to the requester, so the requester has a turn to come.
   */
  requestPending(requestId: string): boolean {
    const request = this.#state.messages.find((candidate) => candidate.id === requestId);
    if (!request) return false;
    const copies = this.#state.deliveries.filter((delivery) => delivery.messageId === requestId);
    if (copies.some((delivery) => isActiveDelivery(delivery) || (delivery.resultAwaiting?.length ?? 0) > 0)) {
      return true;
    }
    if (request.sender.kind !== "agent") return false;
    const requesterId = request.sender.agentId;
    const recipients = new Set(copies.map((delivery) => delivery.recipientAgentId));
    return this.#state.deliveries.some((delivery) => {
      if (delivery.recipientAgentId !== requesterId || !isActiveDelivery(delivery)) return false;
      const sender = this.#state.messages.find((candidate) => candidate.id === delivery.messageId)?.sender;
      return sender?.kind === "agent" && recipients.has(sender.agentId);
    });
  }

  /** The requests that an agent ended a turn on, whose results for the sender wait. */
  deferredResults(agentId: string): Array<{
    deliveryId: string;
    messageId: string;
    turnId: string | null;
    senderAgentId: string;
    awaiting: string[];
  }> {
    return this.#state.deliveries.flatMap((delivery) => {
      if (delivery.recipientAgentId !== agentId || !delivery.resultAwaiting?.length) return [];
      const sender = this.#state.messages.find((candidate) => candidate.id === delivery.messageId)?.sender;
      if (sender?.kind !== "agent") return [];
      return [
        {
          deliveryId: delivery.id,
          messageId: delivery.messageId,
          turnId: delivery.turnId,
          senderAgentId: sender.agentId,
          awaiting: [...delivery.resultAwaiting],
        },
      ];
    });
  }

  /** The ids of every agent that has a deferred result. */
  agentsWithDeferredResults(): string[] {
    return [
      ...new Set(
        this.#state.deliveries.flatMap((delivery) =>
          delivery.resultAwaiting?.length ? [delivery.recipientAgentId] : [],
        ),
      ),
    ];
  }

  /** Records the requests a delivery's result waits for, or clears the record with an empty list. */
  setResultAwaiting = Effect.fn("MailboxStore.setResultAwaiting")(function* (
    this: MailboxStore,
    deliveryId: string,
    awaiting: readonly string[],
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
      if (!delivery) return;
      const current = delivery.resultAwaiting ?? [];
      if (current.length === awaiting.length && current.every((id, index) => id === awaiting[index])) return;
      if (awaiting.length === 0) delete delivery.resultAwaiting;
      else delivery.resultAwaiting = [...awaiting];
      this.#changes.deliveryIds.add(delivery.id);
      this.#persist("delivery.result-deferred");
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /** The agents that were sent a request and whose delivery ended with no answer. */
  unansweredRecipients(requestId: string): string[] {
    return this.#state.deliveries
      .filter(
        (delivery) =>
          delivery.messageId === requestId &&
          (delivery.status === "failed" || delivery.status === "interrupted" || delivery.status === "cancelled") &&
          // A linked question from this agent is not an answer.
          !this.#state.messages.some(
            (message) =>
              isAnswer(message) &&
              message.sender.agentId === delivery.recipientAgentId &&
              message.replyToMessageId === requestId,
          ),
      )
      .map((delivery) => delivery.recipientAgentId);
  }

  #queuedFor(agentId: string): StoredDelivery[] {
    return this.#openDeliveriesOf(agentId)
      .filter((candidate) => candidate.status === "queued")
      .sort(compareQueueOrder);
  }

  planContinuationsToStartWith(deliveryId: string): DeliveryContext[] {
    const next = this.#index().deliveryById.get(deliveryId);
    if (!next || !waitsForPlanContinuation(next)) return [];
    const messages = this.#messagesById();
    const lane = this.#taskIdOf(next, messages);
    return this.#contexts(
      this.#queuedFor(next.recipientAgentId).filter(
        (candidate) =>
          candidate.id !== next.id &&
          waitsForPlanContinuation(candidate) &&
          this.#taskIdOf(candidate, messages) === lane,
      ),
    );
  }

  #openDeliveryIndex(): OpenDeliveryIndex {
    const deliveries = this.#state.deliveries;
    const kept = this.#keptOpenDeliveries;
    const index =
      kept?.source === deliveries && kept.length <= deliveries.length
        ? kept
        : {
            source: deliveries,
            length: 0,
            positions: new Map<StoredDelivery, number>(),
            openByAgent: new Map<string, Set<StoredDelivery>>(),
          };
    for (let position = index.length; position < deliveries.length; position += 1) {
      const delivery = deliveries[position];
      if (!delivery) continue;
      index.positions.set(delivery, position);
      placeOpenDelivery(index, delivery);
    }
    index.length = deliveries.length;
    const deliveryById = this.#index().deliveryById;
    for (const id of this.#changes.deliveryIds) {
      const delivery = deliveryById.get(id);
      if (delivery) placeOpenDelivery(index, delivery);
    }
    this.#keptOpenDeliveries = index;
    return index;
  }

  #openDeliveriesOf(agentId: string): StoredDelivery[] {
    const index = this.#openDeliveryIndex();
    return inArrayOrder(index, index.openByAgent.get(agentId) ?? []);
  }

  #openDeliveries(): StoredDelivery[] {
    const index = this.#openDeliveryIndex();
    return inArrayOrder(
      index,
      [...index.openByAgent.values()].flatMap((deliveries) => [...deliveries]),
    );
  }

  #mayStart(delivery: StoredDelivery): boolean {
    return !this.#isHeldByEdit(delivery) && !this.#queueUpdates.has(delivery.id);
  }

  /** The agents with a queued message that an edit holds now. */
  agentsWithEditHolds(): string[] {
    return [
      ...new Set(
        this.#state.deliveries
          .filter((delivery) => delivery.status === "queued" && this.#isHeldByEdit(delivery))
          .map((delivery) => delivery.recipientAgentId),
      ),
    ];
  }

  /** True while an edit that began, or that this run found, less than `QUEUE_EDIT_HOLD_MS` ago holds the message. */
  #isHeldByEdit(delivery: StoredDelivery): boolean {
    const hold = delivery.editId ? this.#editHolds.get(delivery.id) : undefined;
    return hold !== undefined && hold.editId === delivery.editId && Date.now() - hold.startedAt < QUEUE_EDIT_HOLD_MS;
  }

  /**
   * A held answer that has waited `ANSWER_HOLD_LIMIT_MS` is held no longer. A teammate that is slow
   * or stuck cannot keep the answers of the others from their requester without end.
   */
  #holdsReply(delivery: StoredDelivery, now: number): boolean {
    return now - (Date.parse(delivery.createdAt) || 0) < ANSWER_HOLD_LIMIT_MS && this.#isHeldReply(delivery);
  }

  /**
   * When each agent's oldest held answer stops being held, in epoch milliseconds. The drain
   * scheduler arms a timer for the earliest one, because nothing else wakes a requester whose
   * teammate stays silent.
   */
  heldReplyReleaseTimes(): Map<string, number> {
    const releases = new Map<string, number>();
    const now = Date.now();
    const messages = this.#index().messageById;
    for (const delivery of this.#state.deliveries) {
      if (delivery.status !== "queued") continue;
      const created = Date.parse(delivery.createdAt) || 0;
      const release = this.#holdsReply(delivery, now)
        ? created + ANSWER_HOLD_LIMIT_MS
        : this.#coalesces(delivery, now, messages)
          ? created + AGENT_WAKE_COALESCE_MS
          : this.#isHeldNote(delivery, messages)
            ? created + NOTE_HOLD_LIMIT_MS
            : null;
      if (release === null) continue;
      releases.set(delivery.recipientAgentId, Math.min(releases.get(delivery.recipientAgentId) ?? release, release));
    }
    return releases;
  }

  /** Every agent that was sent this message. */
  recipientsOf(messageId: string): string[] {
    return this.#state.deliveries
      .filter((delivery) => delivery.messageId === messageId)
      .map((delivery) => delivery.recipientAgentId);
  }

  /** The agents whose copy of this request is still queued, starting or running. */
  outstandingRecipients(requestId: string): string[] {
    return this.#state.deliveries
      .filter((delivery) => delivery.messageId === requestId && isActiveDelivery(delivery))
      .map((delivery) => delivery.recipientAgentId);
  }

  /**
   * An answer to a request that its recipient sent to several teammates waits while another of them
   * has the request still queued or running. So the requester reads all the answers in one turn,
   * not one turn for each answer. `#holdsReply` adds the time limit.
   *
   * It waits no longer once a later turn of the requester in the same lane (its own chat, or the same
   * task) has ended, such as its next routine run or a person's message (upstream 0.74, #12859): the
   * answers that came then start together in one turn, and its prompt names the teammates that still
   * work. A turn that the message was steered into started before the answer, so it does not count.
   */
  #isHeldReply(delivery: StoredDelivery): boolean {
    return this.#awaitsTeammates(delivery) && !this.#laterTurnEnded(delivery);
  }

  #laterTurnEnded(held: StoredDelivery): boolean {
    const lane = this.#taskIdOf(held);
    return this.#deliveriesTo(held.recipientAgentId).some(
      (candidate) =>
        candidate.turnId !== null &&
        candidate.steeredAt === undefined &&
        !isActiveDelivery(candidate) &&
        candidate.createdAt > held.createdAt &&
        this.#taskIdOf(candidate) === lane,
    );
  }

  /** An answer whose request another teammate still has queued or running. */
  #awaitsTeammates(delivery: StoredDelivery): boolean {
    const reply = this.#requireMessage(delivery.messageId);
    if (!isAnswer(reply)) return false;
    const request = this.#state.messages.find((message) => message.id === reply.replyToMessageId);
    if (
      request?.sender.kind !== "agent" ||
      request.sender.agentId !== delivery.recipientAgentId ||
      request.expectsReply === false
    )
      return false;
    const answeredBy = reply.sender.agentId;
    return this.#state.deliveries.some(
      (candidate) =>
        candidate.messageId === request.id &&
        candidate.recipientAgentId !== answeredBy &&
        (candidate.status === "queued" || candidate.status === "starting" || candidate.status === "running"),
    );
  }

  queuedDeliveryIds(agentId: string): string[] {
    return this.#state.deliveries
      .filter((delivery) => delivery.recipientAgentId === agentId && delivery.status === "queued")
      .sort(compareQueueOrder)
      .map((delivery) => delivery.id);
  }

  getDelivery(deliveryId: string): DeliveryContext | null {
    const delivery = this.#index().deliveryById.get(deliveryId);
    return delivery ? this.#context(delivery) : null;
  }

  /** Provider history can name a continuation turn instead of the original delivery. */
  deliveryForProviderMessage(agentId: string, messageId: string): DeliveryContext | null {
    const delivery = this.#state.deliveries.find(
      (candidate) =>
        candidate.recipientAgentId === agentId &&
        (candidate.id === messageId ||
          (candidate.resumeAfterUsageLimit !== undefined &&
            (candidate.turnId === messageId || candidate.resumeAfterUsageLimit.previousTurnIds.includes(messageId))) ||
          candidate.planContinuation?.turnIds.includes(messageId) === true),
    );
    return delivery ? this.#context(delivery) : null;
  }

  /** The delivery of one message to one recipient. A message reaches each recipient once. */
  deliveryForMessage(messageId: string, recipientAgentId: string): DeliveryContext | null {
    const delivery = this.#state.deliveries.find(
      (candidate) => candidate.messageId === messageId && candidate.recipientAgentId === recipientAgentId,
    );
    return delivery ? this.#context(delivery) : null;
  }

  findDeliveryByTurn(turnId: string): DeliveryContext | null {
    const delivery = this.#state.deliveries.find((candidate) => candidate.turnId === turnId);
    return delivery ? this.#context(delivery) : null;
  }

  findDeliveriesByTurn(agentId: string, turnId: string): DeliveryContext[] {
    return this.#contexts(
      this.#leadFirst(
        this.#openDeliveriesOf(agentId).filter(
          (delivery) => delivery.turnId === turnId && (delivery.status === "starting" || delivery.status === "running"),
        ),
      ),
    );
  }

  /** Without `taskId`, any lane of the agent; with it, only that lane (null: the agent's own chat). */
  startingDeliveryForAgent(agentId: string, taskId?: string | null): DeliveryContext | null {
    const [delivery] = this.#leadFirst(
      this.#state.deliveries.filter((candidate) => this.#startingIn(candidate, agentId, taskId)),
    );
    return delivery ? this.#context(delivery) : null;
  }

  /**
   * Every delivery that starts the next turn of this agent: one, or several teammate answers.
   * Without `taskId`, any lane of the agent; with it, only that lane (null: the agent's own chat).
   */
  startingDeliveriesForAgent(agentId: string, taskId?: string | null): DeliveryContext[] {
    return this.#contexts(
      this.#leadFirst(this.#state.deliveries.filter((candidate) => this.#startingIn(candidate, agentId, taskId))),
    );
  }

  #startingIn(delivery: StoredDelivery, agentId: string, taskId: string | null | undefined): boolean {
    return (
      delivery.recipientAgentId === agentId &&
      delivery.status === "starting" &&
      delivery.turnId === null &&
      (taskId === undefined || this.#taskIdOf(delivery) === taskId)
    );
  }

  /**
   * Removes the mailbox of one agent. What the agent shared in a channel stays: the message a
   * channel shows carries the uploaded files of that message, and a file the agent generated
   * inside a channel thread is part of the shared transcript as well. Both are owned by the
   * channel and leave with it, through `deleteChannelData`. `channelThreadIds` names the threads
   * the channels hold, because a generated file records the thread it was made in.
   */

  deleteAgentData = Effect.fn("MailboxStore.deleteAgentData")(function* (
    this: MailboxStore,
    agentId: string,
    channelThreadIds: readonly string[] = [],
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const previous = structuredClone(this.#state);
      const removedMessageIds = new Set<string>();
      const channelThreads = new Set(channelThreadIds);
      const removedGenerated = this.#state.generatedAttachments.filter(
        (attachment) =>
          attachment.ownerAgentId === agentId &&
          !(attachment.ownerThreadId && channelThreads.has(attachment.ownerThreadId)),
      );
      const removedTransferRoots = new Set<string>();
      this.#state.deliveries = this.#state.deliveries.filter((delivery) => delivery.recipientAgentId !== agentId);
      const remainingMessageIds = new Set(this.#state.deliveries.map((delivery) => delivery.messageId));
      this.#state.messages = this.#state.messages.filter((message) => {
        const keep = remainingMessageIds.has(message.id) || message.channelId !== undefined;
        if (!keep) removedMessageIds.add(message.id);
        if (!keep) {
          for (const attachment of messageFiles(message)) {
            const transferRoot = this.#files.transferRootForPath(attachment.path);
            if (transferRoot) removedTransferRoots.add(transferRoot);
          }
        }
        return keep;
      });
      for (const messageId of removedMessageIds)
        for (const root of this.#files.transferRoots(messageId)) removedTransferRoots.add(root);
      this.#state.pausedAgentIds = this.#state.pausedAgentIds.filter((id) => id !== agentId);
      this.#state.reactions = this.#state.reactions.filter(
        (reaction) => reaction.agentId !== agentId && !removedMessageIds.has(reaction.messageId),
      );
      this.#replaceIdempotency(
        Object.fromEntries(
          Object.entries(this.#state.idempotency).filter(([, messageId]) => !removedMessageIds.has(messageId)),
        ),
      );
      this.#state.generatedAttachments = this.#state.generatedAttachments.filter(
        (attachment) => !removedGenerated.includes(attachment),
      );
      try {
        this.#persist(
          "mailbox.agent-data-deleted",
          `mailbox:hard-delete:${randomUUID()}`,
          [
            ...removedTransferRoots,
            ...removedGenerated
              .map((attachment) => this.#files.generatedRootForPath(attachment.path))
              .filter((path): path is string => path !== null),
          ],
          true,
        );
      } catch (error) {
        this.#state = previous;
        throw error;
      }
      yield* this.#drainFileDeletionOutboxEffect();
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /** Removes messages, deliveries, reactions and attachments that belong to a channel. */

  deleteChannelData = Effect.fn("MailboxStore.deleteChannelData")(function* (
    this: MailboxStore,
    channelId: string,
    threadIds: readonly string[] = [],
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const previous = structuredClone(this.#state);
      const removedMessageIds = new Set(
        this.#state.messages.filter((message) => message.channelId === channelId).map((message) => message.id),
      );
      const removedThreadIds = new Set(threadIds);
      const removedTransferRoots = new Set<string>();
      for (const message of this.#state.messages) {
        if (!removedMessageIds.has(message.id)) continue;
        for (const root of this.#files.transferRoots(message.id)) removedTransferRoots.add(root);
        for (const attachment of messageFiles(message)) {
          const transferRoot = this.#files.transferRootForPath(attachment.path);
          if (transferRoot) removedTransferRoots.add(transferRoot);
        }
      }
      const removedGenerated = this.#state.generatedAttachments.filter(
        (attachment) =>
          attachment.ownerThreadId !== undefined &&
          attachment.ownerThreadId !== null &&
          removedThreadIds.has(attachment.ownerThreadId),
      );
      this.#state.messages = this.#state.messages.filter((message) => message.channelId !== channelId);
      this.#state.deliveries = this.#state.deliveries.filter((delivery) => !removedMessageIds.has(delivery.messageId));
      this.#state.reactions = this.#state.reactions.filter((reaction) => !removedMessageIds.has(reaction.messageId));
      this.#replaceIdempotency(
        Object.fromEntries(
          Object.entries(this.#state.idempotency).filter(([, messageId]) => !removedMessageIds.has(messageId)),
        ),
      );
      this.#state.generatedAttachments = this.#state.generatedAttachments.filter(
        (attachment) => !removedGenerated.includes(attachment),
      );
      for (const attachment of removedGenerated) {
        const generatedRoot = this.#files.generatedRootForPath(attachment.path);
        if (generatedRoot) removedTransferRoots.add(generatedRoot);
      }
      try {
        this.#persist(
          "mailbox.channel-data-deleted",
          `mailbox:channel-delete:${randomUUID()}`,
          [...removedTransferRoots],
          true,
        );
      } catch (error) {
        this.#state = previous;
        throw error;
      }
      yield* this.#drainFileDeletionOutboxEffect();
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  chainOriginAgentId(messageId: string): string | null {
    const visited = new Set<string>();
    let message = this.#state.messages.find((candidate) => candidate.id === messageId);
    while (message && !visited.has(message.id)) {
      visited.add(message.id);
      const parent = message.replyToMessageId
        ? this.#state.messages.find((candidate) => candidate.id === message?.replyToMessageId)
        : undefined;
      if (!parent) return message.sender.kind === "agent" ? message.sender.agentId : null;
      message = parent;
    }
    return null;
  }

  /**
   * The agents that delegated the turn `turnId` of `agentId`: first the agent whose request started
   * the turn, then the agent whose request started the turn that sent that request, and so on to the
   * root of the chain. A request is an agent message that waits for an answer, outside a channel. A
   * message steered into a running turn did not start it. A turn that a teammate's answer started
   * continues the work for the request whose result the agent still owes, so that request counts.
   * The walk stops at a user or routine message, at a cycle, and at `limit` agents.
   */
  delegationChain(agentId: string, turnId: string, limit: number): string[] {
    const turnIds = this.#sourceTurnIds();
    const messages = this.#messagesById();
    const chain: string[] = [];
    const seen = new Set([agentId]);
    let current: { agentId: string; turnId: string } | null = { agentId, turnId };
    while (current && chain.length < limit) {
      const request = this.#delegatingRequest(current.agentId, current.turnId, messages);
      if (request?.sender.kind !== "agent" || seen.has(request.sender.agentId)) break;
      seen.add(request.sender.agentId);
      chain.push(request.sender.agentId);
      const sourceTurnId = turnIds.get(request.id);
      current = sourceTurnId ? { agentId: request.sender.agentId, turnId: sourceTurnId } : null;
    }
    return chain;
  }

  /**
   * The owner's own request that this turn's work comes from: the turn is started by a person's
   * message, or by a teammate's request that was sent in a turn of such a chain, at any depth (the same
   * walk as `delegationChain`). Answers the person's messages that started the root turn, the id of the
   * first, when it was sent, and the agents on the way, nearest first. Null when the chain starts at a
   * routine, a Motion wake, a mail, a channel or Atelier's own note, or is longer than `limit` hops.
   */
  ownerRequestChain(
    agentId: string,
    turnId: string,
    limit = 8,
  ): { messageId: string; texts: string[]; sentAt: string; agentIds: string[] } | null {
    const turnIds = this.#sourceTurnIds();
    const messages = this.#messagesById();
    const agentIds: string[] = [];
    const seen = new Set<string>();
    let current: { agentId: string; turnId: string } | null = { agentId, turnId };
    for (let hop = 0; current && hop <= limit; hop += 1) {
      const key = `${current.agentId}\n${current.turnId}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const starters = this.#state.deliveries
        .filter(
          (delivery) =>
            delivery.recipientAgentId === current?.agentId && delivery.turnId === current.turnId && !delivery.steeredAt,
        )
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .flatMap((delivery) => messages.get(delivery.messageId) ?? []);
      const first = starters[0];
      if (!first) return null;
      const own = (message: StoredMessage) =>
        message.sender.kind === "user" &&
        !message.notice &&
        !message.eventCheck &&
        !message.channelId &&
        !message.messaging;
      // A turn that a person's own message started is theirs, also when teammates' answers waited with it.
      const ownMessages = starters.filter(own);
      const firstOwn = ownMessages[0];
      if (firstOwn) {
        return {
          messageId: firstOwn.id,
          texts: ownMessages.map((message) => message.text),
          sentAt: firstOwn.createdAt,
          agentIds,
        };
      }
      const request = this.#delegatingRequest(current.agentId, current.turnId, messages);
      if (request?.sender.kind !== "agent") return null;
      agentIds.push(request.sender.agentId);
      const sourceTurnId = turnIds.get(request.id);
      current = sourceTurnId ? { agentId: request.sender.agentId, turnId: sourceTurnId } : null;
    }
    return null;
  }

  #delegatingRequest(
    agentId: string,
    turnId: string,
    messages: ReadonlyMap<string, StoredMessage>,
  ): StoredMessage | null {
    const isRequest = (message: StoredMessage | undefined): message is StoredMessage =>
      message?.sender.kind === "agent" &&
      message.sender.agentId !== agentId &&
      message.expectsReply !== false &&
      !message.channelId;
    const byAge = (a: StoredDelivery, b: StoredDelivery) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
    const started = this.#state.deliveries
      .filter((delivery) => delivery.recipientAgentId === agentId && delivery.turnId === turnId && !delivery.steeredAt)
      .sort(byAge)[0];
    const first = started ? messages.get(started.messageId) : undefined;
    if (isRequest(first)) return first;
    if (!first || !isAnswer(first)) return null;
    const owed = this.#state.deliveries
      .filter((delivery) => delivery.recipientAgentId === agentId && (delivery.resultAwaiting?.length ?? 0) > 0)
      .sort(byAge)
      .at(-1);
    const request = owed ? messages.get(owed.messageId) : undefined;
    return isRequest(request) ? request : null;
  }

  /** Whether the message's sender waits for an answer. Unknown messages count as expecting one. */
  expectsReply(messageId: string): boolean {
    return this.#state.messages.find((message) => message.id === messageId)?.expectsReply !== false;
  }

  /** The person who wrote a user message, as the host stamped it. */
  senderMember(messageId: string): ConversationMessageSender | undefined {
    return this.#state.messages.find((message) => message.id === messageId)?.senderMember;
  }

  requesterIds(messageId: string): readonly string[] {
    return this.#state.messages.find((message) => message.id === messageId)?.requesterIds ?? [];
  }

  hasReplyFrom(agentId: string, messageId: string): boolean {
    return this.#state.messages.some(
      (message) =>
        message.sender.kind === "agent" && message.sender.agentId === agentId && message.replyToMessageId === messageId,
    );
  }

  hasAgentMessageFromTurnTo(
    agentId: string,
    turnId: string,
    recipientAgentId: string,
    ignoreMessageIds?: ReadonlySet<string>,
  ): boolean {
    const turnIds = this.#sourceTurnIds();
    return this.#state.messages.some((message) => {
      if (message.sender.kind !== "agent" || message.sender.agentId !== agentId) return false;
      if (ignoreMessageIds?.has(message.id)) return false;
      if (turnIds.get(message.id) !== turnId) return false;
      return this.#state.deliveries.some(
        (delivery) => delivery.messageId === message.id && delivery.recipientAgentId === recipientAgentId,
      );
    });
  }

  #answeredRequestOf(agentId: string, reply: StoredMessage): StoredMessage | undefined {
    if (!reply.replyToMessageId) return undefined;
    const request = this.#index().messageById.get(reply.replyToMessageId);
    return request && request.sender.kind === "agent" && request.sender.agentId === agentId ? request : undefined;
  }

  answersRequestOf(agentId: string, messageId: string): boolean {
    const reply = this.#index().messageById.get(messageId);
    return reply !== undefined && isAnswer(reply) && this.#answeredRequestOf(agentId, reply) !== undefined;
  }

  userRequestOfReply(agentId: string, messageId: string): DeliveryContext | null {
    const sourceTurnIds = this.#sourceTurnIds();
    const seen = new Set<string>();
    const messages = this.#messagesById();
    let reply = messages.get(messageId);
    while (reply && isAnswer(reply) && !seen.has(reply.id)) {
      seen.add(reply.id);
      const request = this.#answeredRequestOf(agentId, reply);
      const turnId = request ? sourceTurnIds.get(request.id) : undefined;
      if (!turnId) return null;
      const started = this.#deliveriesTo(agentId).filter(
        (delivery) =>
          delivery.turnId === turnId ||
          delivery.planContinuation?.turnIds.includes(turnId) === true ||
          delivery.resumeAfterUsageLimit?.previousTurnIds.includes(turnId) === true,
      );
      const fromUser = started.find((delivery) => messages.get(delivery.messageId)?.sender.kind === "user");
      if (fromUser) {
        const context = this.#context(fromUser, undefined, messages);
        return context.channelId === undefined ? context : null;
      }
      reply = started
        .map((delivery) => messages.get(delivery.messageId))
        .find((message) => message !== undefined && isAnswer(message) && this.#answeredRequestOf(agentId, message));
    }
    return null;
  }

  markStarting = Effect.fn("MailboxStore.markStarting")(function* (
    this: MailboxStore,
    deliveryId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
      // An edit that no longer holds its message ends here: the message starts with its original text.
      if (delivery?.status === "queued" && delivery.editId && !this.#isHeldByEdit(delivery))
        this.#finishCancellation(delivery, false);
      this.#assertQueueNotEditing(deliveryId);
      this.#clearSteerFallback(deliveryId);
      yield* this.#updateDeliveryEffect(deliveryId, ["queued"], { status: "starting", error: null });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  markRunning = Effect.fn("MailboxStore.markRunning")(function* (
    this: MailboxStore,
    deliveryId: string,
    turnId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const continuation = this.#state.deliveries.find(
        (candidate) => candidate.id === deliveryId,
      )?.resumeAfterUsageLimit;
      yield* this.#updateDeliveryEffect(deliveryId, ["starting", "running"], {
        status: "running",
        turnId,
        error: null,
        ...(continuation
          ? {
              resumeAfterUsageLimit: {
                ...continuation,
                previousTurnIds: [...new Set([...continuation.previousTurnIds, turnId])],
              },
            }
          : {}),
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  markTerminal = Effect.fn("MailboxStore.markTerminal")(function* (
    this: MailboxStore,
    deliveryId: string,
    status: Extract<QueueDeliveryStatus, "completed" | "failed" | "interrupted">,
    error: string | null = null,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      // A teammate that already sent its answer to this request did answer it, also when its turn
      // then failed or stopped. The request ends completed, so "Waiting for replies" shows Replied,
      // not Failed (upstream 0.72, #8002). The turn keeps its own failure.
      const answered = status !== "completed" && this.#answeredRequest(deliveryId);
      // Redacted here, not at the call site: this text is written to the database and read back by
      // the renderer through the queue. A provider CLI quotes what it was given, so a failure against
      // a custom endpoint can carry that endpoint's API key or a header value.
      yield* this.#updateDeliveryEffect(deliveryId, ["starting", "running"], {
        status: answered ? "completed" : status,
        error: answered || error === null ? null : redactText(error),
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /** Whether the delivery is a teammate request outside a channel that its recipient has answered. */
  #answeredRequest(deliveryId: string): boolean {
    const delivery = this.#index().deliveryById.get(deliveryId);
    if (!delivery) return false;
    const request = this.#index().messageById.get(delivery.messageId);
    if (request?.sender.kind !== "agent" || request.channelId) return false;
    // A linked question from this agent is not an answer.
    return this.#state.messages.some(
      (message) =>
        isAnswer(message) &&
        message.sender.agentId === delivery.recipientAgentId &&
        message.replyToMessageId === request.id,
    );
  }

  cancel = Effect.fn("MailboxStore.cancel")(function* (
    this: MailboxStore,
    agentId: string,
    deliveryId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      this.cancelNow(agentId, deliveryId);
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  cancelNow(agentId: string, deliveryId: string): void {
    this.#assertQueueNotUpdating(deliveryId);
    const delivery = this.#state.deliveries.find(
      (candidate) => candidate.id === deliveryId && candidate.recipientAgentId === agentId,
    );
    if (!delivery) throw new Error(sourceText("error.backend.queuedMessageNotFound"));
    if (delivery.status !== "queued") throw new Error(sourceText("error.backend.cancelQueuedOnly"));
    this.#finishCancellation(delivery, true);
  }

  restorePersistedState(): void {
    const persisted = toCurrentMailboxState(this.#database.readMailboxState());
    if (!persisted || !isStoredState(persisted)) throw new Error("Stored mailbox projection is invalid.");
    this.#state = normalizeStoredState(persisted);
    // Inside a transaction this read sees rows that a later ROLLBACK can still undo, so the keys stay.
    if (!this.#database.connection.isTransaction) this.#clearChanges();
  }

  #assertQueueNotEditing(deliveryId: string): void {
    this.#assertQueueNotUpdating(deliveryId);
    if (this.#state.deliveries.find((item) => item.id === deliveryId)?.editId)
      throw new Error(sourceText("error.backend.messageBeingEdited"));
  }

  beginQueueEdit(agentId: string, deliveryId: string, editId: string): void {
    this.#assertQueueNotUpdating(deliveryId);
    const delivery = this.#state.deliveries.find((item) => item.id === deliveryId && item.recipientAgentId === agentId);
    if (delivery?.status !== "queued")
      throw new QueueEditRejectedError(sourceText("error.backend.queuedMessageUnavailable"));
    if (delivery.editId && delivery.editId !== editId)
      throw new QueueEditRejectedError(sourceText("error.backend.editedOnOtherDevice"));
    const previous = delivery.editId;
    delivery.editId = editId;
    this.#changes.deliveryIds.add(delivery.id);
    try {
      this.#persist("delivery.edit-started");
    } catch (error) {
      if (previous === undefined) delete delivery.editId;
      else delivery.editId = previous;
      throw error;
    }
    // A Begin again from the same editor, as each Save sends, gives it the full time again.
    this.#editHolds.set(delivery.id, { editId, startedAt: Date.now() });
  }

  retainQueueEditAttachments(agentId: string, deliveryId: string, editId: string, draftIds: string[]): void {
    this.#assertQueueNotUpdating(deliveryId);
    const delivery = this.#state.deliveries.find((item) => item.id === deliveryId && item.recipientAgentId === agentId);
    if (delivery?.status !== "queued" || delivery.editId !== editId)
      throw new QueueEditRejectedError(sourceText("error.backend.editUnavailable"));
    if (draftIds.length > MAX_ATTACHMENTS || new Set(draftIds).size !== draftIds.length)
      throw new Error("Invalid edit attachment count.");
    const drafts = draftIds.map((id) => {
      const draft = this.#state.drafts.find((item) => item.id === id);
      if (!draft) throw new Error(sourceText("error.backend.attachmentDraftGone", { id }));
      return draft;
    });
    if (drafts.some((draft) => draft.ownerEditId && draft.ownerEditId !== editId))
      throw new Error(sourceText("error.backend.attachmentInOtherEdit"));
    const previous = drafts.map((draft) => draft.ownerEditId);
    for (const draft of drafts) {
      draft.ownerEditId = editId;
      this.#changes.draftIds.add(draft.id);
    }
    try {
      this.#persist("delivery.edit-attachments-retained");
    } catch (error) {
      drafts.forEach((draft, index) => {
        const ownerEditId = previous[index];
        if (ownerEditId === undefined) delete draft.ownerEditId;
        else draft.ownerEditId = ownerEditId;
      });
      throw error;
    }
  }

  /**
   * Reports which action completed an edit, so a retry that lost its response can tell a
   * finished Save from a finished Cancel. A Save that repeats a Cancel must not report
   * success: the host never applied that text.
   */
  finishedQueueEditAction(agentId: string, deliveryId: string, editId: string): QueueEditOutcome | undefined {
    const delivery = this.#state.deliveries.find((item) => item.id === deliveryId && item.recipientAgentId === agentId);
    return delivery?.finishedEditOutcomes?.[editId]?.action;
  }

  matchesFinishedQueueSave(
    agentId: string,
    deliveryId: string,
    editId: string,
    text: string,
    keepAttachmentIds: string[],
    attachmentDraftIds: string[],
  ): boolean {
    const delivery = this.#state.deliveries.find((item) => item.id === deliveryId && item.recipientAgentId === agentId);
    const outcome = delivery?.finishedEditOutcomes?.[editId];
    return (
      outcome !== undefined &&
      outcome.action === "save" &&
      outcome.saveHash === queueSaveHash(text, keepAttachmentIds, attachmentDraftIds)
    );
  }

  finishQueueEdit(agentId: string, deliveryId: string, editId: string): void {
    this.#assertQueueNotUpdating(deliveryId);
    const delivery = this.#state.deliveries.find((item) => item.id === deliveryId && item.recipientAgentId === agentId);
    if (!delivery || delivery.editId !== editId)
      throw new QueueEditRejectedError(sourceText("error.backend.editUnavailable"));
    this.#finishCancellation(delivery, false);
  }

  #finishCancellation(delivery: StoredDelivery, cancelDelivery: boolean): void {
    const editId = delivery.editId;
    const previousStatus = delivery.status;
    const previousOutcomes = delivery.finishedEditOutcomes;
    const released = editId ? this.#state.drafts.filter((draft) => draft.ownerEditId === editId) : [];
    const previousRetention = released.map((draft) => draft.preserveOnRestart);
    if (cancelDelivery) delivery.status = "cancelled";
    if (editId) recordFinishedQueueEdit(delivery, editId, { action: "cancel" });
    delete delivery.editId;
    for (const draft of released) {
      delete draft.ownerEditId;
      // Release the lock, not the bytes: a disconnected editor can still restore its
      // backup, including after a lost cancellation response and host restart.
      draft.preserveOnRestart = true;
      this.#changes.draftIds.add(draft.id);
    }
    this.#changes.deliveryIds.add(delivery.id);
    try {
      this.#persist(cancelDelivery ? "delivery.cancelled" : "delivery.edit-finished");
    } catch (error) {
      delivery.status = previousStatus;
      if (editId === undefined) delete delivery.editId;
      else delivery.editId = editId;
      if (previousOutcomes === undefined) delete delivery.finishedEditOutcomes;
      else delivery.finishedEditOutcomes = previousOutcomes;
      released.forEach((draft, index) => {
        // `released` is empty when there is no edit id.
        if (editId !== undefined) draft.ownerEditId = editId;
        const preserveOnRestart = previousRetention[index];
        if (preserveOnRestart === undefined) delete draft.preserveOnRestart;
        else draft.preserveOnRestart = preserveOnRestart;
      });
      throw error;
    }
    this.#editHolds.delete(delivery.id);
  }

  #assertQueueNotUpdating(deliveryId: string): void {
    if (this.#queueUpdates.has(deliveryId)) throw new Error(sourceText("error.backend.messageBeingSaved"));
  }

  updateQueuedMessage(
    agentId: string,
    deliveryId: string,
    text: string,
    keepAttachmentIds: string[],
    attachmentDraftIds: string[],
    editId?: string,
    sender?: ConversationMessageSender,
  ) {
    return Effect.gen({ self: this }, function* () {
      yield* storedSync(() => this.#assertQueueNotUpdating(deliveryId));
      this.#queueUpdates.add(deliveryId);
      yield* this.#updateQueuedMessageEffect(
        agentId,
        deliveryId,
        text,
        keepAttachmentIds,
        attachmentDraftIds,
        editId,
        sender,
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#queueUpdates.delete(deliveryId);
          }),
        ),
      );
    }).pipe(Effect.uninterruptible);
  }

  #updateQueuedMessageEffect = Effect.fn("MailboxStore.updateQueuedMessage")(function* (
    this: MailboxStore,
    agentId: string,
    deliveryId: string,
    text: string,
    keepAttachmentIds: string[],
    attachmentDraftIds: string[],
    editId: string | undefined,
    sender: ConversationMessageSender | undefined,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find(
        (candidate) => candidate.id === deliveryId && candidate.recipientAgentId === agentId,
      );
      if (!delivery) throw new Error(sourceText("error.backend.queuedMessageNotFound"));
      if (delivery.status !== "queued") throw new Error(sourceText("error.backend.editQueuedOnly"));
      if (delivery.editId !== editId) throw new Error(sourceText("error.backend.editedOnOtherDevice"));

      const message = this.#requireMessage(delivery.messageId);
      const keepIds = new Set(keepAttachmentIds);
      if (keepIds.size !== keepAttachmentIds.length) throw new Error("Duplicate attachments.");
      if (keepAttachmentIds.some((id) => !message.attachments.some((item) => item.id === id))) {
        throw new Error(sourceText("error.backend.attachmentNotInMessage"));
      }

      const draftIds = new Set(attachmentDraftIds);
      if (draftIds.size !== attachmentDraftIds.length) throw new Error("Duplicate attachment drafts.");
      const drafts = attachmentDraftIds.map((id) => {
        const draft = this.#state.drafts.find((candidate) => candidate.id === id);
        if (!draft) throw new Error(sourceText("error.backend.attachmentDraftGone", { id }));
        if (draft.ownerEditId && draft.ownerEditId !== editId)
          throw new Error(sourceText("error.backend.attachmentInOtherEdit"));
        return draft;
      });
      if (keepAttachmentIds.length + drafts.length > MAX_ATTACHMENTS) {
        throw new Error(sourceText("error.backend.attachLimit", { limit: MAX_ATTACHMENTS }));
      }

      const normalizedText = text.trim();
      if (!normalizedText && keepAttachmentIds.length === 0 && drafts.length === 0) {
        throw new Error(sourceText("error.backend.messageEmpty"));
      }

      const previous = structuredClone(message);
      const previousOutcomes = delivery.finishedEditOutcomes ? { ...delivery.finishedEditOutcomes } : undefined;
      const oldAttachmentPaths = message.attachments
        .filter((attachment) => !keepIds.has(attachment.id))
        .map((attachment) => attachment.path);
      const draftAttachmentPaths = drafts.map((draft) => draft.path);
      let newAttachmentPaths: string[] = [];
      let releasedOwned: StoredDraft[] = [];
      {
        const updated = yield* Effect.result(
          Effect.gen({ self: this }, function* () {
            try {
              const keptAttachments = keepAttachmentIds.flatMap((id) =>
                message.attachments.filter((attachment) => attachment.id === id),
              );
              const committedDrafts = draftAttachmentPaths.length
                ? yield* this.#files
                    .commitMessageTransfer(
                      `${message.id}-edit-${randomUUID()}`,
                      message.sender,
                      this.#state.deliveries
                        .filter((candidate) => candidate.messageId === message.id)
                        .map((candidate) => candidate.recipientAgentId),
                      message.id,
                      new Date().toISOString(),
                      draftAttachmentPaths,
                    )
                    .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })))
                : [];
              const replacementAttachments = [...keptAttachments, ...committedDrafts];
              const replacementByReferenceId = new Map([
                ...keptAttachments.map((attachment) => [attachment.id, attachment] as const),
                ...drafts.map((draft, index) => [draft.id, committedDrafts[index]] as const),
              ]);
              newAttachmentPaths = replacementAttachments
                .filter((attachment) => !message.attachments.some((item) => item.id === attachment.id))
                .map((attachment) => attachment.path);
              message.text = rewriteAttachmentReferences(normalizedText, (reference) => {
                const attachment = replacementByReferenceId.get(reference.attachmentId);
                return attachment ? { attachmentId: attachment.id, name: attachment.name } : null;
              });
              message.attachments = replacementAttachments;
              // The saved text is the editor's, so the editor is its sender. A member can edit another
              // member's queued message, and the first name must not stay on words that person did not write.
              if (message.sender.kind === "user") setSenderMember(message, sender);
              if (editId) {
                delete delivery.editId;
                recordFinishedQueueEdit(delivery, editId, {
                  action: "save",
                  saveHash: queueSaveHash(text, keepAttachmentIds, attachmentDraftIds),
                });
              }
              this.#state.drafts = this.#state.drafts.filter((draft) => !draftIds.has(draft.id));
              if (editId) {
                // A durable composer backup retained for this edit is no longer owned by it:
                // the client puts the backup back in the composer after a save or a cancel, and
                // its drafts return to normal lifetime instead of staying edit-owned.
                releasedOwned = this.#state.drafts.filter((draft) => draft.ownerEditId === editId);
                for (const draft of releasedOwned) delete draft.ownerEditId;
              }
              this.#changes.messageIds.add(message.id);
              this.#changes.deliveryIds.add(delivery.id);
              for (const id of [...draftIds, ...releasedOwned.map((draft) => draft.id)]) this.#changes.draftIds.add(id);
              this.#persist(
                "message.updated",
                `mailbox:message-updated:${deliveryId}:${randomUUID()}`,
                oldAttachmentPaths,
              );
            } catch (cause) {
              return yield* new StoredStateFailure({ cause });
            }
          }),
        );
        if (Result.isFailure(updated)) {
          const error = updated.failure.cause;
          message.text = previous.text;
          message.attachments = previous.attachments;
          setSenderMember(message, previous.senderMember);
          if (editId) {
            delivery.editId = editId;
            if (previousOutcomes) delivery.finishedEditOutcomes = previousOutcomes;
            else delete delivery.finishedEditOutcomes;
            for (const draft of releasedOwned) draft.ownerEditId = editId;
          }
          for (const draft of drafts) {
            if (!this.#state.drafts.some((candidate) => candidate.id === draft.id)) {
              this.#state.drafts.push(draft);
            }
          }
          yield* this.#files
            .removeAttachmentDirectories(newAttachmentPaths)
            .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
          throw error;
        }
      }
      yield* this.#files
        .removeAttachmentDirectories(drafts.map((draft) => draft.path))
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      yield* this.#drainFileDeletionOutboxEffect();
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible);

  /**
   * A held delivery keeps its place. `listQueue` reports it now, so a caller may send its id with
   * the rest; both that list and one without it are accepted, and neither moves the held message.
   */

  reorderQueue = Effect.fn("MailboxStore.reorderQueue")(function* (
    this: MailboxStore,
    agentId: string,
    deliveryIds: string[],
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const allQueued = this.#openDeliveriesOf(agentId).filter((delivery) => delivery.status === "queued");
      const held = (delivery: StoredDelivery) => Boolean(delivery.editId) || waitsForPlanContinuation(delivery);
      const heldIds = new Set(allQueued.filter(held).map((delivery) => delivery.id));
      const requested = deliveryIds.filter((deliveryId) => !heldIds.has(deliveryId));
      const queued = allQueued.filter((delivery) => !held(delivery));
      const expected = new Set(queued.map((delivery) => delivery.id));
      if (
        requested.length !== queued.length ||
        new Set(requested).size !== requested.length ||
        requested.some((deliveryId) => !expected.has(deliveryId))
      ) {
        throw new Error(sourceText("error.backend.queueOrderStale"));
      }
      let nextVisible = 0;
      const orderedIds = [...allQueued]
        .sort(compareQueueOrder)
        .map((delivery) => (held(delivery) ? delivery.id : requested[nextVisible++]));
      const orders = new Map(orderedIds.map((deliveryId, index) => [deliveryId, index]));
      for (const delivery of allQueued) {
        delivery.queueOrder = orders.get(delivery.id) ?? delivery.queueOrder;
        this.#changes.deliveryIds.add(delivery.id);
      }
      this.#persist("queue.reordered");
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  markSteering = Effect.fn("MailboxStore.markSteering")(function* (
    this: MailboxStore,
    deliveryId: string,
    turnId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      this.#assertQueueNotEditing(deliveryId);
      this.#clearSteerFallback(deliveryId);
      yield* this.#updateDeliveryEffect(deliveryId, ["queued"], {
        status: "starting",
        turnId,
        steeredAt: new Date().toISOString(),
        error: null,
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /**
   * A steer the provider did not take, back at its place in the queue. The turn it was sent to can
   * end while the request is in flight, and its end stamps every delivery of that turn, this one
   * too, so a terminal state from that turn is undone as well: the agent never read the message.
   */
  restoreUnsteered = Effect.fn("MailboxStore.restoreUnsteered")(function* (
    this: MailboxStore,
    deliveryId: string,
    turnId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
      if (!delivery || delivery.turnId !== turnId || delivery.status === "queued" || delivery.status === "cancelled") {
        return;
      }
      Object.assign(delivery, { status: "queued", turnId: null, error: null });
      delete delivery.steeredAt;
      this.#changes.deliveryIds.add(delivery.id);
      this.#persist("delivery.updated");
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /** Says why a message sent to steer waits in the queue. A message that has left the queue keeps its state. */
  markSteerFallback = Effect.fn("MailboxStore.markSteerFallback")(function* (
    this: MailboxStore,
    deliveryId: string,
    steerFallback: QueueSteerFallback,
  ): Effect.fn.Return<void, StoredStateFailure> {
    yield* this.#updateDeliveryEffect(deliveryId, ["queued"], { steerFallback });
  }, Effect.uninterruptible).bind(this);

  restoreQueued = Effect.fn("MailboxStore.restoreQueued")(function* (
    this: MailboxStore,
    deliveryId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      yield* this.#updateDeliveryEffect(deliveryId, ["starting"], {
        status: "queued",
        turnId: null,
        error: null,
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /** A refused delivery, or unfinished work that a backup continues, back at its place in the queue. */

  requeueRefused = Effect.fn("MailboxStore.requeueRefused")(function* (
    this: MailboxStore,
    deliveryId: string,
    resumeAfterUsageLimit?: UsageLimitContinuation,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      yield* this.#updateDeliveryEffect(deliveryId, ["starting", "running"], {
        status: "queued",
        turnId: null,
        error: null,
        ...(resumeAfterUsageLimit ? { resumeAfterUsageLimit } : {}),
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  requeueForPlan = Effect.fn("MailboxStore.requeueForPlan")(function* (
    this: MailboxStore,
    deliveryId: string,
    turnId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const turnIds = this.#index().deliveryById.get(deliveryId)?.planContinuation?.turnIds;
      yield* this.#updateDeliveryEffect(deliveryId, ["starting", "running"], {
        status: "queued",
        turnId: null,
        error: null,
        planContinuation: { turnIds: [...new Set([...(turnIds ?? []), turnId])], queued: true },
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  settlePlanContinuations = Effect.fn("MailboxStore.settlePlanContinuations")(function* (
    this: MailboxStore,
    agentId: string,
    taskId?: string | null,
  ): Effect.fn.Return<string[], StoredStateFailure> {
    try {
      const messages = this.#messagesById();
      const snapshots: Array<[StoredDelivery, StoredDelivery]> = [];
      const settled: string[] = [];
      for (const delivery of this.#openDeliveriesOf(agentId)) {
        if (!waitsForPlanContinuation(delivery)) continue;
        if (taskId !== undefined && this.#taskIdOf(delivery, messages) !== taskId) continue;
        snapshots.push([delivery, structuredClone(delivery)]);
        const turnIds = delivery.planContinuation?.turnIds ?? [];
        Object.assign(delivery, {
          status: "completed",
          turnId: turnIds.at(-1) ?? null,
          error: null,
          planContinuation: { turnIds },
        });
        this.#changes.deliveryIds.add(delivery.id);
        settled.push(delivery.id);
      }
      if (settled.length === 0) return [];
      try {
        this.#persist("delivery.plan-continuation-settled");
      } catch (error) {
        for (const [delivery, previous] of snapshots) Object.assign(delivery, previous);
        throw error;
      }
      return settled;
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /**
   * Both guards that ask this - agent deletion and the provider switch - have to see a channel
   * delivery as well as a normal one, so neither can use {@link listQueue}, which hides channel
   * messages. `queued` counts: one agent runs at most one work turn across all chats, so a normal
   * request can wait behind another agent's channel work for as long as that work runs, and
   * deletion would take its message and files away while it waited.
   *
   * A held note does not count: it can wait for days, and it starts no work. A restart and a provider
   * switch keep it queued; only the deletion of the agent drops it.
   */
  hasUnfinishedDelivery(agentId: string): boolean {
    return this.#openDeliveriesOf(agentId).some((delivery) => !this.#isHeldNote(delivery));
  }

  /** As {@link hasUnfinishedDelivery}, without the `queued` deliveries that a usage limit holds. */
  hasStartedDelivery(agentId: string): boolean {
    return this.#openDeliveriesOf(agentId).some(
      (delivery) => delivery.status === "starting" || delivery.status === "running",
    );
  }

  /**
   * Whether the agent has work after the turn that just ended: a delivery that waits to start or
   * runs, or a request the agent sent to a teammate that has not ended and so still owes a reply.
   * An agent with neither is idle, which is when a "Finished" notification says something true.
   */
  hasFollowUpWork(agentId: string): boolean {
    if (this.hasUnfinishedDelivery(agentId)) return true;
    const messages = this.#messagesById();
    return this.#openDeliveries().some((delivery) => {
      const message = messages.get(delivery.messageId);
      return message?.sender.kind === "agent" && message.sender.agentId === agentId && message.expectsReply !== false;
    });
  }

  unresolvedDeliveries(): DeliveryContext[] {
    return this.#contexts(
      this.#openDeliveries().filter((delivery) => delivery.status === "starting" || delivery.status === "running"),
    );
  }

  recoverAsInterrupted = Effect.fn("MailboxStore.recoverAsInterrupted")(function* (
    this: MailboxStore,
    deliveryId: string,
    reason: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      yield* this.#updateDeliveryEffect(deliveryId, ["starting", "running"], {
        status: "interrupted",
        error: redactText(reason),
      });
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  resolveAttachment = Effect.fn("MailboxStore.resolveAttachment")(function* (
    this: MailboxStore,
    id: string,
  ): Effect.fn.Return<{ path: string; mimeType: string; name: string } | null, StoredStateFailure> {
    try {
      const draft = this.#state.drafts.find((candidate) => candidate.id === id);
      if (draft)
        return yield* this.#files
          .resolveDraft(draft)
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      for (const message of this.#state.messages) {
        const attachment = messageFiles(message).find((candidate) => candidate.id === id);
        if (attachment)
          return attachment.deletedAt
            ? null
            : yield* this.#files
                .resolveTransfer(attachment)
                .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      }
      const generated = this.#state.generatedAttachments.find((candidate) => candidate.id === id);
      if (generated)
        return generated.deletedAt
          ? null
          : yield* this.#files
              .resolveTransfer(generated)
              .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      return null;
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /** Every sent, spoken and generated file that the user has not deleted, from the in-memory state. */
  listStoredFiles(): MailboxStoredFile[] {
    const firstRecipient = new Map<string, string>();
    for (const delivery of this.#state.deliveries)
      if (!firstRecipient.has(delivery.messageId)) firstRecipient.set(delivery.messageId, delivery.recipientAgentId);
    const files: MailboxStoredFile[] = [];
    for (const message of this.#state.messages) {
      const agentId =
        message.sender.kind === "agent" ? message.sender.agentId : (firstRecipient.get(message.id) ?? null);
      for (const attachment of messageFiles(message)) {
        if (attachment.deletedAt) continue;
        files.push({
          attachment: toAttachmentSummary(attachment),
          path: attachment.path,
          source: "attachment",
          messageId: message.id,
          agentId,
          createdAt: message.createdAt,
        });
      }
    }
    for (const attachment of this.#state.generatedAttachments) {
      if (attachment.deletedAt) continue;
      files.push({
        attachment: toAttachmentSummary(attachment),
        path: attachment.path,
        source: "generated",
        messageId: null,
        agentId: attachment.ownerAgentId ?? null,
        createdAt: null,
      });
    }
    return files;
  }

  /**
   * Deletes one sent or generated file from the disk and keeps its record with a `deletedAt`
   * marker, so the chat still shows where the file was. A file that is already gone gets only the
   * marker. The file is removed through the deletion outbox, and only when it resolves inside the
   * Transfers folder and no other record that is not deleted uses the same path.
   */

  deleteStoredFile = Effect.fn("MailboxStore.deleteStoredFile")(function* (
    this: MailboxStore,
    fileId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      // The path checks wait, so they run before the state changes. Then no other write can save the
      // markers without their outbox entry, and a failed save restores a copy that has all other changes.
      const managedPaths = new Map<string, string | null>();
      for (const path of new Set(this.#undeletedFileRecords(fileId).map((target) => target.path))) {
        managedPaths.set(path, yield* this.#files.managedTransferFile(path).pipe(toStoredStateFailure));
      }
      const records = this.#fileRecords();
      const targets = this.#undeletedFileRecords(fileId);
      const previous = structuredClone(this.#state);
      const deletedAt = new Date().toISOString();
      for (const target of targets) target.deletedAt = deletedAt;
      for (const message of this.#state.messages) {
        if (messageFiles(message).some((attachment) => targets.includes(attachment))) {
          this.#changes.messageIds.add(message.id);
        }
      }
      for (const attachment of this.#state.generatedAttachments) {
        if (targets.includes(attachment)) this.#changes.generatedAttachmentIds.add(attachment.id);
      }
      const inUse = new Set(records.filter((record) => !record.deletedAt).map((record) => record.path));
      const deletions: string[] = [];
      for (const path of new Set(targets.map((target) => target.path))) {
        const managed = inUse.has(path) ? null : managedPaths.get(path);
        if (managed) deletions.push(managed);
      }
      try {
        this.#persist("mailbox.file-deleted", `mailbox:file-deleted:${randomUUID()}`, deletions);
      } catch (error) {
        this.#state = previous;
        throw error;
      }
      yield* this.#drainFileDeletionOutboxEffect();
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  #fileRecords(): StoredAttachment[] {
    return [...this.#state.messages.flatMap(messageFiles), ...this.#state.generatedAttachments];
  }

  #undeletedFileRecords(fileId: string): StoredAttachment[] {
    const targets = this.#fileRecords().filter((record) => record.id === fileId && !record.deletedAt);
    if (targets.length === 0) throw new Error(sourceText("error.backend.fileGone"));
    return targets;
  }

  verifyDeliveryAttachments = Effect.fn("MailboxStore.verifyDeliveryAttachments")(function* (
    this: MailboxStore,
    deliveryId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
      if (!delivery) throw new Error(`Unknown delivery: ${deliveryId}`);
      const message = this.#requireMessage(delivery.messageId);
      for (const attachment of message.attachments) {
        const resolved = yield* this.#files
          .resolveTransfer(attachment)
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
        if (!resolved) throw new Error(sourceText("error.backend.managedAttachmentChanged", { name: attachment.name }));
      }
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  stageGeneratedAttachments = Effect.fn("MailboxStore.stageGeneratedAttachments")(function* (
    this: MailboxStore,
    input: {
      sources: GeneratedAttachmentSource[];
      ownerAgentId?: string;
      ownerThreadId?: string | null;
    },
  ): Effect.fn.Return<AttachmentSummary[], StoredStateFailure> {
    try {
      const attachments = yield* this.#files
        .stageGenerated(input)
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      for (const attachment of attachments) this.#stagedGeneratedAttachments.set(attachment.id, attachment);
      return attachments.map(toAttachmentSummary);
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  persistGeneratedAttachmentsWithConversation(
    snapshot: ConversationSnapshot,
    eventType: string,
    detail: unknown,
    attachmentIds: string[],
  ): ConversationSnapshot {
    const staged = attachmentIds.map((id) => {
      const attachment = this.#stagedGeneratedAttachments.get(id);
      if (!attachment) throw new Error(`Staged generated attachment is missing: ${id}`);
      return attachment;
    });
    const nextState: StoredState = {
      ...this.#state,
      generatedAttachments: [...this.#state.generatedAttachments, ...staged],
    };
    const changedMessages = snapshot.messages.filter((message) =>
      message.attachments?.some((attachment) => attachmentIds.includes(attachment.id)),
    );
    for (const attachment of staged) this.#changes.generatedAttachmentIds.add(attachment.id);
    const persisted = this.#database.persistConversationChangesAndMailbox(
      snapshot,
      changedMessages,
      eventType,
      detail,
      nextState,
      this.#pendingChanges(),
      "attachment.generated-batch",
    );
    this.#state = nextState;
    this.#clearChanges();
    for (const id of attachmentIds) this.#stagedGeneratedAttachments.delete(id);
    return persisted;
  }

  discardStagedGeneratedAttachments = Effect.fn("MailboxStore.discardStagedGeneratedAttachments")(function* (
    this: MailboxStore,
    attachmentIds: string[],
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const ids = new Set(attachmentIds);
      const removed = attachmentIds.flatMap((id) => {
        const attachment = this.#stagedGeneratedAttachments.get(id);
        return attachment ? [attachment] : [];
      });
      if (removed.length === 0) return;

      for (const id of ids) this.#stagedGeneratedAttachments.delete(id);
      yield* this.#files
        .discardGenerated(removed)
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  storeGeneratedAttachment = Effect.fn("MailboxStore.storeGeneratedAttachment")(function* (
    this: MailboxStore,
    input: {
      sourcePath?: string;
      bytes?: Uint8Array;
      name?: string;
      mimeType?: string;
      ownerAgentId?: string;
      ownerThreadId?: string | null;
    },
  ): Effect.fn.Return<AttachmentSummary, StoredStateFailure> {
    try {
      const attachment = yield* this.#files
        .storeGenerated(input)
        .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
      this.#state.generatedAttachments.push(attachment);
      this.#changes.generatedAttachmentIds.add(attachment.id);
      try {
        this.#persist("attachment.generated");
        return toAttachmentSummary(attachment);
      } catch (error) {
        this.#state.generatedAttachments = this.#state.generatedAttachments.filter(
          (candidate) => candidate.id !== attachment.id,
        );
        yield* this.#files
          .removeAttachmentDirectories([attachment.path])
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
        throw error;
      }
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  /**
   * Writes generated bytes as a staged attachment. `persistGeneratedAttachmentsWithConversation`
   * saves it with the message that names it; `discardStagedGeneratedAttachments` removes it.
   */
  stageGeneratedBytes = Effect.fn("MailboxStore.stageGeneratedBytes")(function* (
    this: MailboxStore,
    input: {
      bytes: Uint8Array;
      name: string;
      mimeType: string;
      ownerAgentId?: string;
      ownerThreadId?: string | null;
    },
  ): Effect.fn.Return<AttachmentSummary, StoredStateFailure> {
    const attachment = yield* this.#files
      .storeGenerated(input)
      .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
    this.#stagedGeneratedAttachments.set(attachment.id, attachment);
    return toAttachmentSummary(attachment);
  }, Effect.uninterruptible).bind(this);

  listExportAttachments = Effect.fn("MailboxStore.listExportAttachments")(function* (
    this: MailboxStore,
  ): Effect.fn.Return<ExportedAttachmentFile[], StoredStateFailure> {
    try {
      const files: ExportedAttachmentFile[] = [];
      for (const [index, message] of this.#state.messages.entries()) {
        for (const attachment of messageFiles(message)) {
          if (attachment.deletedAt) continue;
          const file = yield* this.#files
            .exportAttachment(attachment, { id: message.id, index })
            .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
          if (file) files.push(file);
        }
      }
      for (const attachment of this.#state.generatedAttachments) {
        if (attachment.deletedAt) continue;
        const file = yield* this.#files
          .exportAttachment(attachment)
          .pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
        if (file) files.push(file);
      }
      return files;
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible).bind(this);

  #context(
    delivery: StoredDelivery,
    positions?: ReadonlyMap<string, number>,
    messages?: ReadonlyMap<string, StoredMessage>,
  ): DeliveryContext {
    const message = this.#requireMessage(delivery.messageId, messages);
    return {
      delivery: this.#publicDelivery(delivery, positions, message),
      ...(delivery.resumeAfterUsageLimit ? { resumeAfterUsageLimit: delivery.resumeAfterUsageLimit } : {}),
      ...(delivery.planContinuation ? { planContinuation: delivery.planContinuation } : {}),
      ...(message.channelId ? { channelId: message.channelId } : {}),
      ...(message.senderTaskId ? { senderTaskId: message.senderTaskId } : {}),
      ...(message.eventCheck ? { eventCheck: message.eventCheck } : {}),
      ...(message.notice ? { notice: message.notice } : {}),
      managedAttachments: message.attachments.map((attachment) => ({
        ...toAttachmentSummary(attachment),
        path: attachment.path,
      })),
    };
  }

  #nextQueueOrder(agentId: string): number {
    return (
      this.#state.deliveries
        .filter((delivery) => delivery.recipientAgentId === agentId)
        .reduce((max, delivery) => Math.max(max, delivery.queueOrder), -1) + 1
    );
  }

  #publicDelivery(
    delivery: StoredDelivery,
    positions?: ReadonlyMap<string, number>,
    message = this.#requireMessage(delivery.messageId),
  ): QueueDelivery {
    const {
      editId: _editId,
      finishedEditOutcomes: _finishedEditOutcomes,
      resultAwaiting: _resultAwaiting,
      steeredAt: _steeredAt,
      steerFallback,
      resumeAfterUsageLimit: _resumeAfterUsageLimit,
      planContinuation: _planContinuation,
      ...publicDelivery
    } = delivery;
    if (waitsForPlanContinuation(delivery)) {
      publicDelivery.status = "running";
      publicDelivery.turnId = delivery.planContinuation?.turnIds.at(-1) ?? null;
    }
    return {
      ...publicDelivery,
      ...(steerFallback && delivery.status === "queued" && !waitsForPlanContinuation(delivery)
        ? { steerFallback }
        : {}),
      // Each kind of sender holds only strings, so a spread is a full copy; a queue read makes one for
      // each delivery of the agent's history, and structuredClone took about 1 µs each.
      sender: { ...message.sender },
      text: message.text,
      attachments: message.attachments.map(toAttachmentSummary),
      replyToMessageId: message.replyToMessageId,
      ...(message.expectsReply === false ? { expectsReply: false } : {}),
      ...(message.fyi ? { fyi: true } : {}),
      // Atelier sent it (a Motion note, a note, a mail), not the person: the queue offers no actions on it.
      ...(message.notice ? { atelierNote: true } : {}),
      position:
        delivery.status === "queued" && !waitsForPlanContinuation(delivery)
          ? positions
            ? (positions.get(delivery.id) ?? null)
            : this.#queuedPosition(delivery)
          : null,
      editing: Boolean(delivery.editId),
    };
  }

  #queuedPositions(): Map<string, number> {
    const counts = new Map<string, number>();
    const positions = new Map<string, number>();
    const queued = this.#openDeliveries()
      .filter((delivery) => delivery.status === "queued" && !waitsForPlanContinuation(delivery))
      .sort(compareQueueOrder);
    for (const delivery of queued) {
      const position = (counts.get(delivery.recipientAgentId) ?? 0) + 1;
      counts.set(delivery.recipientAgentId, position);
      positions.set(delivery.id, position);
    }
    return positions;
  }

  /** The queue position of one queued delivery, without sorting the whole mailbox. */
  #queuedPosition(delivery: StoredDelivery): number {
    let position = 1;
    for (const candidate of this.#openDeliveriesOf(delivery.recipientAgentId))
      if (
        candidate.status === "queued" &&
        !waitsForPlanContinuation(candidate) &&
        compareQueueOrder(candidate, delivery) < 0
      )
        position += 1;
    return position;
  }

  #receipt(messageId: string): QueuedMessageReceipt {
    const positions = this.#queuedPositions();
    return {
      messageId,
      deliveries: this.#state.deliveries
        .filter((delivery) => delivery.messageId === messageId)
        .map((delivery) => {
          const item = this.#publicDelivery(delivery, positions);
          return {
            id: item.id,
            recipientAgentId: item.recipientAgentId,
            status: item.status,
            position: item.position,
          };
        }),
    };
  }

  #updateDeliveryEffect = Effect.fn("MailboxStore.updateDelivery")(function* (
    this: MailboxStore,
    id: string,
    allowed: QueueDeliveryStatus[],
    patch: Partial<StoredDelivery>,
  ): Effect.fn.Return<void, StoredStateFailure> {
    try {
      const delivery = this.#state.deliveries.find((candidate) => candidate.id === id);
      if (!delivery) throw new Error(`Unknown delivery: ${id}`);
      if (!allowed.includes(delivery.status)) return;
      Object.assign(delivery, patch);
      if (patch.status === "queued") delete delivery.steeredAt;
      this.#changes.deliveryIds.add(delivery.id);
      this.#persist("delivery.updated");
    } catch (cause) {
      return yield* new StoredStateFailure({ cause });
    }
  }, Effect.uninterruptible);

  /** The reason a steer waits is shown only while queued, so it goes when the delivery leaves the queue. */
  #clearSteerFallback(deliveryId: string): void {
    const delivery = this.#state.deliveries.find((candidate) => candidate.id === deliveryId);
    if (delivery?.status !== "queued") return;
    delete delivery.steerFallback;
    this.#changes.deliveryIds.add(delivery.id);
  }

  #requireMessage(id: string, messages?: ReadonlyMap<string, StoredMessage>): StoredMessage {
    const message = (messages ?? this.#index().messageById).get(id);
    if (!message) throw new Error(`Mailbox message is missing: ${id}`);
    return message;
  }

  #readStateEffect = Effect.fn("MailboxStore.readState")(function* (
    this: MailboxStore,
  ): Effect.fn.Return<StoredState, StoredStateFailure> {
    const loaded = yield* Effect.result(storedIO(() => readFile(this.#statePath, "utf8")));
    if (Result.isFailure(loaded)) {
      const error = loaded.failure.cause;
      if (isRecord(error) && error.code === "ENOENT") return structuredClone(EMPTY_STATE);
      return yield* loaded.failure;
    }
    // A power loss left the file without content: no message in it can be recovered.
    if (isEmptyStoredFile(loaded.success)) return structuredClone(EMPTY_STATE);
    return yield* storedSync(() => {
      const value = parseStoredJson(this.#statePath, loaded.success, toCurrentMailboxState);
      if (!value || !isStoredState(value)) throw new Error(sourceText("error.backend.mailboxStateCorrupt"));
      return value;
    });
  });

  /**
   * Writes the rows in `#changes`, or with `replaceAll` the whole state. The keys are cleared only
   * after a write that committed its own transaction: a caller's transaction can still roll back,
   * and the next write must then write those rows again. A command that was already applied writes
   * no row, so it keeps the keys too.
   */
  #persist(
    eventType = "mailbox.updated",
    commandId = `mailbox:${eventType}:${randomUUID()}`,
    fileDeletions: string[] = [],
    replaceAll = false,
  ): void {
    this.#revision += 1;
    const ownsTransaction = !this.#database.connection.isTransaction;
    const wrote = replaceAll
      ? this.#database.replaceMailboxState(commandId, this.#state, eventType, fileDeletions, true)
      : this.#database.applyMailboxChanges(commandId, this.#state, this.#pendingChanges(), eventType, fileDeletions);
    if (wrote && ownsTransaction) this.#clearChanges();
  }

  #clearChanges(): void {
    if (this.#keptOpenDeliveries?.source === this.#state.deliveries) this.#openDeliveryIndex();
    else this.#keptOpenDeliveries = undefined;
    for (const keys of Object.values(this.#changes)) keys.clear();
    this.#idempotencyChanged = false;
  }

  #drainFileDeletionOutboxEffect = Effect.fn("MailboxStore.drainFileDeletionOutbox")(function* (this: MailboxStore) {
    const pending = yield* storedSync(() => this.#database.pendingFileDeletions());
    for (const item of pending) {
      const removed = yield* Effect.result(
        Effect.gen({ self: this }, function* () {
          yield* this.#files.remove(item.path).pipe(Effect.mapError(({ cause }) => new StoredStateFailure({ cause })));
          yield* storedSync(() => this.#database.completeFileDeletion(item.id));
        }),
      );
      if (Result.isFailure(removed)) {
        const error = removed.failure.cause;
        yield* storedSync(() =>
          this.#database.failFileDeletion(item.id, error instanceof Error ? error.message : String(error)),
        );
      }
    }
  }, Effect.uninterruptible);
}

function normalizeStoredState(value: StoredState): StoredState {
  const nextOrderByAgent = new Map<string, number>();
  const deliveries = value.deliveries.map((delivery) => {
    const fallback = nextOrderByAgent.get(delivery.recipientAgentId) ?? 0;
    const queueOrder = Number.isFinite(delivery.queueOrder) ? delivery.queueOrder : fallback;
    nextOrderByAgent.set(delivery.recipientAgentId, Math.max(fallback, queueOrder + 1));
    return { ...delivery, queueOrder };
  });
  return {
    ...value,
    version: 3,
    generatedAttachments: value.generatedAttachments ?? [],
    deliveries,
    reactions: value.reactions.map((reaction) => ({
      ...reaction,
      actor: reaction.actor ?? { kind: "user" },
    })),
  };
}

function compareQueueOrder(left: StoredDelivery, right: StoredDelivery): number {
  return (
    left.queueOrder - right.queueOrder ||
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

/**
 * Mailbox state written before the bot-to-agent rename spells the product agent `bot`. The validators
 * below run *before* normalization and throw "Stored mailbox projection is invalid.", so an old
 * spelling does not degrade -- it blocks startup outright. Migration v13 rewrites the database, but a
 * user who restores `openbot.db` from their own copy of the file never runs it, and `mailbox.json`
 * predates the database entirely. So every read tolerates both spellings and every write emits only
 * the new one. This renames keys and the `sender.kind` / `actor.kind` discriminant, never message text.
 */
function toCurrentMailboxState(value: unknown): DynamicRecord | null {
  if (!isRecord(value)) return null;
  const state = withCurrentAgentKeys(value, { pausedBotIds: "pausedAgentIds" });
  return {
    ...state,
    ...(Array.isArray(state.messages) ? { messages: state.messages.map(toCurrentMailboxMessage) } : {}),
    ...(Array.isArray(state.deliveries) ? { deliveries: state.deliveries.map(toCurrentDelivery) } : {}),
    ...(Array.isArray(state.generatedAttachments)
      ? { generatedAttachments: state.generatedAttachments.map(toCurrentGeneratedAttachment) }
      : {}),
    ...(Array.isArray(state.reactions) ? { reactions: state.reactions.map(toCurrentMailboxReaction) } : {}),
  };
}

const ACTOR_AGENT_KEYS: Readonly<Record<string, string>> = { botId: "agentId" };

function toCurrentDelivery(value: unknown): DynamicRecord | null {
  return isRecord(value) ? withCurrentAgentKeys(value, { recipientBotId: "recipientAgentId" }) : null;
}

function toCurrentGeneratedAttachment(value: unknown): DynamicRecord | null {
  return isRecord(value) ? withCurrentAgentKeys(value, { ownerBotId: "ownerAgentId" }) : null;
}

function setSenderMember(message: StoredMessage, sender: ConversationMessageSender | undefined): void {
  if (sender) message.senderMember = sender;
  else delete message.senderMember;
}

function toCurrentMailboxMessage(value: unknown): DynamicRecord | null {
  if (!isRecord(value)) return null;
  const { senderMember, ...message } = value;
  // A sender that does not decode only loses the name on its message; it must not stop the whole
  // mailbox from loading.
  return {
    ...message,
    sender: toCurrentMailboxActor(value.sender),
    ...(isConversationMessageSender(senderMember) ? { senderMember } : {}),
    // Released builds kept an agent's `replyToMessageId: ""`, which refers to no message, and every
    // conversation that showed the message then failed to read.
    ...(message.replyToMessageId === "" ? { replyToMessageId: null } : {}),
  };
}

function toCurrentMailboxReaction(value: unknown): DynamicRecord | null {
  if (!isRecord(value)) return null;
  const reaction = withCurrentAgentKeys(value, ACTOR_AGENT_KEYS);
  return reaction.actor === undefined ? reaction : { ...reaction, actor: toCurrentMailboxActor(reaction.actor) };
}

function toCurrentMailboxActor(value: unknown): DynamicRecord | null {
  if (!isRecord(value)) return null;
  const actor = withCurrentAgentKeys(value, ACTOR_AGENT_KEYS);
  return actor.kind === "bot" ? { ...actor, kind: "agent" } : actor;
}

/**
 * Rewrites the legacy keys onto their current names, dropping a legacy key whose current name is
 * already present so a half-migrated record cannot resurrect a stale value.
 */
function withCurrentAgentKeys(value: DynamicRecord, renames: Readonly<Record<string, string>>): DynamicRecord {
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => {
      const current = renames[key];
      if (current === undefined) return [[key, entry]];
      return value[current] === undefined ? [[current, entry]] : [];
    }),
  );
}

function isStoredState(value: unknown): value is StoredState {
  return (
    isRecord(value) &&
    (value.version === 1 || value.version === 2 || value.version === 3) &&
    Array.isArray(value.messages) &&
    value.messages.every(isStoredMessage) &&
    Array.isArray(value.deliveries) &&
    value.deliveries.every(isStoredDelivery) &&
    Array.isArray(value.drafts) &&
    value.drafts.every(isStoredDraft) &&
    (value.generatedAttachments === undefined ||
      (Array.isArray(value.generatedAttachments) && value.generatedAttachments.every(isStoredGeneratedAttachment))) &&
    Array.isArray(value.pausedAgentIds) &&
    value.pausedAgentIds.every((item) => isString(item)) &&
    isRecord(value.idempotency) &&
    Object.values(value.idempotency).every((item) => isString(item)) &&
    Array.isArray(value.reactions) &&
    value.reactions.every(isStoredReaction)
  );
}

function isStoredAttachment(value: unknown): value is StoredAttachment {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.name) &&
    isNumber(value.size) &&
    (value.kind === "image" || value.kind === "file") &&
    isString(value.mimeType) &&
    (value.previewKind === "image" ||
      value.previewKind === "pdf" ||
      value.previewKind === "text" ||
      value.previewKind === "none") &&
    (isString(value.previewUrl) || value.previewUrl === undefined) &&
    isString(value.path) &&
    isString(value.sha256) &&
    (value.deletedAt === undefined || isString(value.deletedAt))
  );
}

function isStoredGeneratedAttachment(value: unknown): value is StoredGeneratedAttachment {
  if (!isRecord(value)) return false;
  if (!isStoredAttachment(value)) return false;
  return (
    (value.ownerAgentId === undefined || isString(value.ownerAgentId)) &&
    (value.ownerThreadId === undefined || value.ownerThreadId === null || isString(value.ownerThreadId))
  );
}

function isStoredDraft(value: unknown): value is StoredDraft {
  return (
    isRecord(value) &&
    isString(value.createdAt) &&
    (value.ownerEditId === undefined || isString(value.ownerEditId)) &&
    (value.preserveOnRestart === undefined || typeof value.preserveOnRestart === "boolean") &&
    isStoredAttachment(value)
  );
}

function isMessagingOrigin(value: unknown): value is MessagingOrigin {
  return (
    isRecord(value) &&
    isString(value.linkId) &&
    isString(value.authorId) &&
    isString(value.authorName) &&
    isString(value.platformMessageId) &&
    (value.replyTo === undefined ||
      (isRecord(value.replyTo) &&
        isString(value.replyTo.authorName) &&
        isString(value.replyTo.text) &&
        isString(value.replyTo.sentAt)))
  );
}

/** The transfer folder of a message's voice recording, beside the message's own. */
function voiceRecordingTransferId(messageId: string): string {
  return `voice-${messageId}`;
}

/** The files a message keeps: its attachments and its voice recording. */
function messageFiles(message: StoredMessage): StoredAttachment[] {
  return message.voiceRecording ? [...message.attachments, message.voiceRecording] : message.attachments;
}

function placeOpenDelivery(index: OpenDeliveryIndex, delivery: StoredDelivery): void {
  const agentId = delivery.recipientAgentId;
  const open = index.openByAgent.get(agentId);
  if (isActiveDelivery(delivery)) {
    if (open) open.add(delivery);
    else index.openByAgent.set(agentId, new Set([delivery]));
  } else open?.delete(delivery);
}

function inArrayOrder(index: OpenDeliveryIndex, deliveries: Iterable<StoredDelivery>): StoredDelivery[] {
  return [...deliveries].sort((left, right) => (index.positions.get(left) ?? 0) - (index.positions.get(right) ?? 0));
}

function heldTaskId(message: StoredMessage): string | undefined {
  return message.taskId ?? message.senderTaskId;
}

function isStoredMessage(value: unknown): value is StoredMessage {
  return (
    isRecord(value) &&
    (value.eventCheck === undefined || isEventCheckOrigin(value.eventCheck)) &&
    (value.notice === undefined || isSystemNoticeKind(value.notice)) &&
    (value.channelId === undefined || isString(value.channelId)) &&
    (value.messaging === undefined || isMessagingOrigin(value.messaging)) &&
    (value.messagingReturn === undefined || isMessagingOrigin(value.messagingReturn)) &&
    (value.taskId === undefined || isString(value.taskId)) &&
    (value.senderTaskId === undefined || isString(value.senderTaskId)) &&
    (value.heldRequestIds === undefined ||
      (Array.isArray(value.heldRequestIds) && value.heldRequestIds.every(isString))) &&
    isString(value.id) &&
    isRecord(value.sender) &&
    (value.sender.kind === "user" ||
      (value.sender.kind === "agent" && isString(value.sender.agentId)) ||
      (value.sender.kind === "routine" &&
        isString(value.sender.routineId) &&
        isString(value.sender.runId) &&
        isString(value.sender.routineName) &&
        isString(value.sender.scheduledFor))) &&
    (value.senderMember === undefined || isConversationMessageSender(value.senderMember)) &&
    (value.requesterIds === undefined || (Array.isArray(value.requesterIds) && value.requesterIds.every(isString))) &&
    isString(value.text) &&
    Array.isArray(value.attachments) &&
    value.attachments.every(isStoredAttachment) &&
    (value.voiceRecording === undefined || isStoredAttachment(value.voiceRecording)) &&
    (isString(value.replyToMessageId) || value.replyToMessageId === null) &&
    (value.expectsReply === undefined || value.expectsReply === false) &&
    (value.fyi === undefined || value.fyi === true) &&
    isString(value.createdAt)
  );
}

function isStoredDelivery(value: unknown): value is StoredDelivery {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.messageId) &&
    isString(value.recipientAgentId) &&
    (value.editId === undefined || isString(value.editId)) &&
    (value.finishedEditOutcomes === undefined || isFinishedEditOutcomes(value.finishedEditOutcomes)) &&
    (value.queueOrder === undefined || (isNumber(value.queueOrder) && Number.isFinite(value.queueOrder))) &&
    (value.status === "queued" ||
      value.status === "starting" ||
      value.status === "running" ||
      value.status === "completed" ||
      value.status === "failed" ||
      value.status === "interrupted" ||
      value.status === "cancelled") &&
    (isString(value.turnId) || value.turnId === null) &&
    (isString(value.error) || value.error === null) &&
    isString(value.createdAt) &&
    (value.steeredAt === undefined || (isString(value.steeredAt) && Number.isFinite(Date.parse(value.steeredAt)))) &&
    (value.steerFallback === undefined || isOneOf(QUEUE_STEER_FALLBACKS, value.steerFallback)) &&
    (value.resultAwaiting === undefined ||
      (Array.isArray(value.resultAwaiting) && value.resultAwaiting.every((item) => isString(item)))) &&
    (value.resumeAfterUsageLimit === undefined ||
      (isRecord(value.resumeAfterUsageLimit) &&
        isString(value.resumeAfterUsageLimit.turnId) &&
        isString(value.resumeAfterUsageLimit.workSteps) &&
        Array.isArray(value.resumeAfterUsageLimit.previousTurnIds) &&
        value.resumeAfterUsageLimit.previousTurnIds.every(isString))) &&
    (value.planContinuation === undefined ||
      (isRecord(value.planContinuation) &&
        Array.isArray(value.planContinuation.turnIds) &&
        value.planContinuation.turnIds.every(isString) &&
        (value.planContinuation.queued === undefined || value.planContinuation.queued === true)))
  );
}

function isFinishedEditOutcomes(value: unknown): value is Record<string, StoredFinishedEdit> {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (item) =>
        isRecord(item) &&
        (item.action === "save" || item.action === "cancel") &&
        (item.saveHash === undefined || isString(item.saveHash)),
    )
  );
}

function isStoredReaction(value: unknown): value is StoredReaction {
  return (
    isRecord(value) &&
    isString(value.agentId) &&
    isString(value.messageId) &&
    isMessageReaction(value.emoji) &&
    (value.actor === undefined || isStoredReactionActor(value.actor)) &&
    isString(value.updatedAt)
  );
}

function isStoredReactionActor(value: unknown): value is ConversationReactionActor {
  return (
    isRecord(value) &&
    (value.kind === "user" || (value.kind === "agent" && isString(value.agentId) && value.agentId.length > 0))
  );
}

function reactionActorsEqual(left: ConversationReactionActor, right: ConversationReactionActor): boolean {
  return (
    left.kind === right.kind && (left.kind === "user" || (right.kind === "agent" && left.agentId === right.agentId))
  );
}

function compareReactionActors(left: ConversationReaction, right: ConversationReaction): number {
  if (left.actor.kind !== right.actor.kind) return left.actor.kind === "user" ? -1 : 1;
  if (left.actor.kind === "user" || right.actor.kind === "user") return 0;
  return left.actor.agentId.localeCompare(right.actor.agentId);
}

function queueSaveHash(text: string, keepAttachmentIds: string[], attachmentDraftIds: string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([text, keepAttachmentIds, attachmentDraftIds]))
    .digest("hex");
}

/**
 * Completed edit outcomes live on by edit identity, so a lost Save response stays
 * confirmable after another device edits and saves the same message again. A single
 * latest-only record would forget the first save the moment the second one commits.
 * Entries are kept while the delivery stays queued: both clients retain `pendingSave`
 * without an expiry, so the host cannot assume an older result is unused. Each entry
 * is one edit id plus one action and hash, so the map grows only with human edits of
 * one queued message.
 */
function recordFinishedQueueEdit(delivery: StoredDelivery, editId: string, outcome: StoredFinishedEdit): void {
  delivery.finishedEditOutcomes = { ...(delivery.finishedEditOutcomes ?? {}), [editId]: outcome };
}

/**
 * A new message from another agent marked `fyi`, or a Motion event marked so, outside channel, messaging
 * and task work. A message that only asks for no answer is no note: agents send orders that way, so it
 * wakes the recipient.
 * See `MailboxStore.#isHeldNote`.
 */
function isNote(message: StoredMessage, recipientAgentId: string): boolean {
  const fromTeammate =
    message.sender.kind === "agent" && message.sender.agentId !== recipientAgentId && !message.notice;
  // A Motion event that needs no action (`motion-events.ts`): a change by the owner, or one of a burst.
  const fromMotion = message.sender.kind === "user" && message.notice === "motion-event";
  return (
    (fromTeammate || fromMotion) &&
    message.fyi === true &&
    message.replyToMessageId === null &&
    !message.channelId &&
    !message.messaging &&
    !message.taskId &&
    !message.eventCheck
  );
}

/** An agent's answer to a request. A linked message that asks for a reply is a new request. */
function isAnswer(
  message: StoredMessage,
): message is StoredMessage & { sender: { kind: "agent"; agentId: string }; replyToMessageId: string } {
  return message.sender.kind === "agent" && message.replyToMessageId !== null && message.expectsReply === false;
}
