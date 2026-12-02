import { CHAT_VISUAL_ITEM_TYPE_PREFIX, chatVisualReply } from "@openbot/contracts/chat-visual";
import { sortConversationMessages } from "@openbot/contracts/conversation-order";
import type {
  AgentExchangeSummary,
  AttachmentSummary,
  ChannelExternalAuthor,
  ChannelMessage,
  ChannelPin,
  ChannelReaction,
  ChannelRoutingConversationEvent,
  ChannelTask,
  ConversationMessage,
  ConversationMessageSender,
  ConversationQuestionPrompt,
  ConversationReaction,
  ConversationSubagent,
  ImageGenerationInfo,
  QueueDelivery,
  RoutineConversationEventAction,
  RoutineRunStatus,
} from "@openbot/contracts/ipc";
import {
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  mcpSignInEvent,
  parseChannelRoutingConversationEventItemType,
  parseConversationPlanText,
  routineConversationEvent,
  routineRunConversationEvent,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import {
  type ClassifiedConversationMarker,
  classifyConversationMarker,
  isCancelledByUser,
} from "@openbot/team-client/chat-action-marker";
import { chatCardOf } from "@openbot/team-client/portfolio-port";
import {
  agentNoteOf,
  type ChannelAgentNoteView,
  type ChannelDirectory,
  type ChannelDirectoryAgent,
  type ChannelDirectoryPerson,
  type ChannelFoldableRow,
  type ChannelReactionView,
  condensedOriginalText,
  foldProgressRows,
  isStepEntry,
  peopleNames,
  visibleEntry,
  withoutRestatedResults,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";

export type RoutineMarkerEvent = RoutineConversationEventAction | RoutineRunStatus;

export type ChatPlanStepState = "pending" | "active" | "done";

export type SystemChatMarker = Exclude<ClassifiedConversationMarker, { kind: "context-reset" }>;

export type ChatMessage =
  | {
      id: string;
      kind: "channel-routing";
      event:
        | ChannelRoutingConversationEvent
        | {
            action: ChannelRoutingConversationEvent["action"];
            agentId: null;
            agentName: string;
          };
    }
  | {
      id: string;
      kind: "exchange";
      exchange: AgentExchangeSummary;
      /** The message text sent between agents, shown when the reader peeks into the marker. */
      body: string;
      /** When the host stored the exchange message. */
      createdAt?: string;
      /** Files carried by this exchange message. */
      attachments?: AttachmentSummary[];
      /** Incoming files show under the marker, so the marker keeps a row of its own. */
      standalone: boolean;
    }
  /** Where a new chat started: the agent does not see the messages above it. */
  | { id: string; kind: "context-reset" }
  /** An MCP server that an agent saved and that waits for the user's sign-in. */
  | { id: string; kind: "mcp-sign-in"; mcpServerId: string }
  /** A system notice or lifecycle marker in an agent chat (model switch, mail, Motion, memory, etc.). */
  | { id: string; kind: "system-marker"; marker: SystemChatMarker }
  /** A routine created, changed, deleted, or run by the agent. The label matches the desktop marker. */
  | {
      id: string;
      kind: "routine";
      routineId: string;
      event: RoutineMarkerEvent;
      label: MobileTextKey;
      routineName: string;
    }
  | {
      id: string;
      kind: "question";
      turnId: string | undefined;
      prompt: ConversationQuestionPrompt;
      uiBlock?: ConversationMessage["uiBlock"];
      /** Agent that asked in a channel, when the chat has several agents. */
      speakerName?: string;
    }
  | {
      id: string;
      kind: "message";
      author: "agent" | "user";
      speaker?: ChannelMessage["author"];
      /** Another person who wrote this message in an agent chat. The reader's own messages have none. */
      sender?: ConversationMessageSender;
      superseded?: boolean;
      /** A queued message that the user cancelled before the agent read it. */
      cancelled?: boolean;
      /** Interactive portfolio card attached to this message via `[card:<uuid>]`. */
      cardId?: string;
      body: string;
      streaming: boolean;
      status?: ConversationMessage["status"];
      replyToMessageId?: string | null;
      attachments?: AttachmentSummary[];
      /** Inline voice recording captured when this message was sent by voice. */
      voiceRecording?: AttachmentSummary;
      /** A visual reply: its one attachment is an HTML page that the chat shows, at this height. */
      visual?: { height?: number };
      /** An image the agent is generating or generated. Its first attachment is the image. */
      imageGeneration?: ImageGenerationInfo;
      /** Why the turn of a failed user message stopped, as the host reported it. */
      failureReason?: string;
      /** When the host stored the message. A message that waits on the phone has none. */
      createdAt?: string;
      /** The reactions on the message: the reader's own and the agents'. */
      reactions?: readonly ConversationReaction[];
      /** Channel reactions resolved with counts and actor names. */
      channelReactions?: readonly ChannelReactionView[];
      /** The replies in the thread of a channel message. */
      thread?: { replyCount: number; lastReplyAt: string };
      /** Full original text when the host condensed a long agent reply. */
      condensedOriginal?: string;
      /** Collapsible one-line inter-agent note summary. */
      agentNote?: { from: string; to: readonly string[]; summary: string; expandable: boolean };
      /** ISO timestamp when a channel message was edited. */
      editedAt?: string;
      /** ISO timestamp when a channel message was deleted in place. */
      deletedAt?: string;
      /** Pin metadata when pinned in a channel. */
      pinned?: ChannelPin;
      /** Resolved display name of who pinned the message. */
      pinnedByName?: string;
      /** Thread reply also posted to the main channel transcript. */
      alsoInChannel?: boolean;
      /** Thread root id for replies (including broadcast replies in the main channel). */
      threadRootId?: string;
      /** Bridged external platform author (e.g. Discord). */
      externalAuthor?: ChannelExternalAuthor;
      /** True when the signed-in reader authored this channel message. */
      isOwn?: boolean;
      /** True when this channel agent message can have live host step trails (`workspaceSteps`). */
      hasStepsCandidate?: boolean;
    }
  /** The subagents started by an agent during a turn (`CONVERSATION_SUBAGENTS_ITEM_TYPE`). */
  | {
      id: string;
      kind: "subagents";
      subagents: readonly ConversationSubagent[];
      fallbackText: string;
    }
  /** A folded run of consecutive short agent progress updates (`foldProgressRows`). */
  | {
      id: string;
      kind: "progress-fold";
      head: ChatBubbleMessage;
      entries: readonly { id: string; text: string; createdAt?: string }[];
    }
  /** The task list of an agent plan. The header is `heading` when set, else a catalog title. */
  | {
      id: string;
      kind: "plan";
      heading: string | null;
      /** An explanation too long for the header. */
      explanation: string | null;
      stopped: boolean;
      steps: { id: string; text: string; state: ChatPlanStepState }[];
    }
  | { id: string; kind: "thinking"; turnId: string | undefined; steps: { id: string; text: string }[] };

/** A message that shows as a bubble: text, files or a generated image. */
export type ChatBubbleMessage = Extract<ChatMessage, { kind: "message" }>;

export type ExchangeMarker = Extract<ChatMessage, { kind: "exchange" }>;

/** An older host sends only the reader's own reaction, in `reaction`. */
function messageReactions(message: ConversationMessage): readonly ConversationReaction[] | undefined {
  if (message.reactions?.length) return message.reactions;
  return message.reaction ? [{ emoji: message.reaction, actor: { kind: "user" } }] : undefined;
}

/** Consecutive messages to and from other agents, drawn as one row as on desktop. */
export interface ExchangeGroup {
  /** The ID of the first marker, so the row stays the same while the exchange grows. */
  id: string;
  kind: "exchange-group";
  exchanges: ExchangeMarker[];
}

export interface PendingChatMessage {
  message: Extract<ChatMessage, { kind: "message" }>;
  /** The host rows drawn when the send started. Set only while the send waits for its receipt. */
  baseline: ReadonlySet<string> | null;
  serverId: string | null;
}

export function indexChatMessages(
  messages: readonly ChatMessage[],
  aliases: ReadonlyMap<string, string>,
  references: readonly ChatMessage[] = [],
) {
  const index = new Map([...references, ...messages].map((message) => [message.id, message]));
  // Reply references use host IDs even when a delivered bubble keeps its local render key.
  for (const [hostId, localId] of aliases) {
    const message = index.get(localId);
    if (message) index.set(hostId, message);
  }
  return index;
}

/** The host rows, then the messages the host has not drawn yet, in their send order. */
export function presentChatMessages(
  messages: ChatMessage[],
  pending: readonly PendingChatMessage[],
  aliases: ReadonlyMap<string, string>,
): ChatMessage[] {
  // Events can precede the receipt. Wait for its ID rather than matching by text,
  // which could incorrectly merge another member's identical message.
  const baseline = pending.find((item) => !item.serverId && item.baseline)?.baseline;
  const visible = baseline ? messages.filter((message) => baseline.has(message.id)) : messages;
  const received = new Map<string, PendingChatMessage["message"]>();
  for (const item of pending) if (item.serverId) received.set(item.serverId, item.message);
  const result = visible.map((message) => {
    // Keep the local image mounted until the caller caches the final attachment IDs.
    const local = received.get(message.id);
    if (local) return local;
    const alias = aliases.get(message.id);
    if (alias === undefined) return message;
    let aliased = aliasedMessages.get(message);
    if (aliased?.id !== alias) {
      aliased = { ...message, id: alias };
      aliasedMessages.set(message, aliased);
    }
    return aliased;
  });
  const drawn = new Set(visible.map((message) => message.id));
  for (const item of pending) if (!item.serverId || !drawn.has(item.serverId)) result.push(item.message);
  return result;
}

// The reader decides whether a user message is their own, so a bubble is kept for one reader.
const projectedBubbles = new WeakMap<ConversationMessage, { readerKey: string; bubble: ChatMessage }>();
const projectedExchanges = new WeakMap<ConversationMessage, ChatMessage>();
const projectedQuestions = new WeakMap<ConversationMessage, ChatMessage>();
const projectedRoutines = new WeakMap<ConversationMessage, ChatMessage>();
const projectedResets = new WeakMap<ConversationMessage, ChatMessage>();
const projectedMcpSignIns = new WeakMap<ConversationMessage, ChatMessage>();
const projectedSystemMarkers = new WeakMap<ConversationMessage, ChatMessage>();
const projectedSubagents = new WeakMap<ConversationMessage, ChatMessage>();

const ROUTINE_RUN_LABELS = {
  queued: "mobile.chat.routine.invoked",
  running: "mobile.chat.routine.running",
  "needs-attention": "mobile.chat.routine.needsAttention",
  succeeded: "mobile.chat.routine.completed",
  failed: "mobile.chat.routine.failed",
  interrupted: "mobile.chat.routine.interrupted",
  cancelled: "mobile.chat.routine.cancelled",
} as const satisfies Record<RoutineRunStatus, MobileTextKey>;

const ROUTINE_ACTION_LABELS = {
  created: "mobile.chat.routine.created",
  updated: "mobile.chat.routine.updated",
  deleted: "mobile.chat.routine.deleted",
} as const satisfies Record<RoutineConversationEventAction, MobileTextKey>;

/** The routine marker of a host message. A run has one marker per state; `runId` groups them. */
function routineMarker(message: ConversationMessage) {
  const lifecycle = routineConversationEvent(message);
  if (lifecycle) {
    return {
      runId: null,
      routineId: lifecycle.routineId,
      event: lifecycle.action,
      label: ROUTINE_ACTION_LABELS[lifecycle.action],
      routineName: lifecycle.routineName,
    };
  }
  const run = routineRunConversationEvent(message);
  if (run)
    return {
      runId: run.runId,
      routineId: run.routineId,
      event: run.status,
      label: ROUTINE_RUN_LABELS[run.status],
      routineName: run.routineName,
    };
  if (message.routine)
    return {
      runId: message.routine.runId,
      routineId: message.routine.routineId,
      event: "queued" as const,
      label: ROUTINE_RUN_LABELS.queued,
      routineName: message.routine.name,
    };
  return null;
}

/** Like desktop, a run shows only its latest state. Returns the ID of the latest message of each run. */
function latestRoutineRunMessages(messages: readonly ConversationMessage[]) {
  const latest = new Map<string, string>();
  for (const message of messages) {
    const runId = routineMarker(message)?.runId;
    if (runId) latest.set(runId, message.id);
  }
  return new Set(latest.values());
}

function projectRoutineMarker(message: ConversationMessage, latestRuns: ReadonlySet<string>): ChatMessage | null {
  const marker = routineMarker(message);
  if (!marker || (marker.runId && !latestRuns.has(message.id))) return null;
  return projectedMarker(projectedRoutines, message, () => ({
    id: `routine:${message.id}`,
    kind: "routine",
    routineId: marker.routineId,
    event: marker.event,
    label: marker.label,
    routineName: marker.routineName,
  }));
}
const aliasedMessages = new WeakMap<ChatMessage, ChatMessage>();

const PLAN_HEADING_LIMIT = 80;

/**
 * The task list of a `plan` message, as desktop shows it. A released host sends only the checklist
 * text, so the plan is read back from it. The last line of a streaming text can be incomplete, so
 * it is left out. Returns null when the text is not a checklist; the message then shows as text.
 */
function projectPlan(message: ConversationMessage): ChatMessage | null {
  if (message.author !== "assistant" || message.itemType !== CONVERSATION_PLAN_ITEM_TYPE) return null;
  const streaming = message.status === "streaming";
  const lastLine = message.text.lastIndexOf("\n");
  const plan =
    message.plan ??
    parseConversationPlanText(message.text) ??
    (streaming && lastLine > 0 ? parseConversationPlanText(message.text.slice(0, lastLine)) : null);
  if (!plan?.steps.length) return null;
  // A step runs only while its turn runs. After the turn ends, an unfinished step is not started.
  const steps = plan.steps.map((step) => {
    const state: ChatPlanStepState =
      step.status === "completed" ? "done" : step.status === "inProgress" && streaming ? "active" : "pending";
    return { id: step.id, text: state === "active" ? (step.activeText ?? step.text) : step.text, state };
  });
  const short = plan.explanation !== null && plan.explanation.length <= PLAN_HEADING_LIMIT;
  return {
    id: message.id,
    kind: "plan",
    heading: short ? plan.explanation : null,
    explanation: short ? null : plan.explanation,
    stopped:
      (message.status === "interrupted" || message.status === "failed") && steps.some((step) => step.state !== "done"),
    steps,
  };
}

/** Reuse the item projected from the same host message, so memoized rows skip unchanged items. */
function projectedMarker(
  cache: WeakMap<ConversationMessage, ChatMessage>,
  message: ConversationMessage,
  project: () => ChatMessage,
) {
  let item = cache.get(message);
  if (!item) {
    item = project();
    cache.set(message, item);
  }
  return item;
}

/** The order of the last sorted transcript, and the fields that decided it. */
let lastOrder: { key: string; ids: string[] } | null = null;

/**
 * The sort reads only these fields. A streamed chunk changes only text and status, so the order of
 * the previous frame applies and the transcript is not sorted again.
 */
function sortedConversationMessages(messages: readonly ConversationMessage[]) {
  const key = messages
    .map(
      (message) =>
        `${message.id}\u0000${message.turnId ?? ""}\u0000${message.createdAt}\u0000${message.author}\u0000${message.itemType ?? ""}\u0000${message.exchange?.direction ?? ""}`,
    )
    .join("\u0001");
  if (lastOrder?.key === key) {
    const byId = new Map(messages.map((message) => [message.id, message]));
    const ordered = lastOrder.ids.flatMap((id) => byId.get(id) ?? []);
    if (byId.size === messages.length && ordered.length === messages.length) return ordered;
  }
  const sorted = sortConversationMessages([...messages]);
  lastOrder = { key, ids: sorted.map((message) => message.id) };
  return sorted;
}

/**
 * `memberId` is the reader's membership on the server. A user message that another member wrote
 * gets their name. A message with no sender, from before senders
 * were kept, stays the reader's own, as it always showed.
 *
 * `accountUserId` is the reader's account. A host with no membership for its own user stamps
 * `local-user:<account>`, so that sender is also the reader when they read their own server.
 */
export function projectChatMessages(
  messages: ConversationMessage[],
  memberId: string | null = null,
  accountUserId: string | null = null,
): ChatMessage[] {
  // A server that is still connecting has an empty membership, which names no reader.
  const reader = memberId || null;
  const readerAccount = accountUserId ? `local-user:${accountUserId}` : null;
  const readerKey = `${reader ?? ""}\n${readerAccount ?? ""}`;
  const result: ChatMessage[] = [];
  const thinkingByTurn = new Map<string, Extract<ChatMessage, { kind: "thinking" }>>();
  const sorted = sortedConversationMessages(messages);
  const latestRuns = latestRoutineRunMessages(sorted);
  for (const message of sorted) {
    // Routine events are system messages, skipped below. Like desktop, a routine instruction shows only as its marker.
    const routine = projectRoutineMarker(message, latestRuns);
    if (routine) result.push(routine);
    if (message.routine) continue;
    // MCP sign-in cards take precedence over the generic system-marker branch.
    const signIn = mcpSignInEvent(message);
    if (signIn) {
      result.push(
        projectedMarker(projectedMcpSignIns, message, () => ({
          id: `mcp-sign-in:${message.id}`,
          kind: "mcp-sign-in",
          mcpServerId: signIn.mcpServerId,
        })),
      );
      continue;
    }
    // System notices, context resets, model switches, memory changes, event checks, skills, etc.
    const systemMarker = classifyConversationMarker(message);
    if (systemMarker) {
      if (systemMarker.kind === "context-reset") {
        result.push(
          projectedMarker(projectedResets, message, () => ({
            id: `context-reset:${message.id}`,
            kind: "context-reset",
          })),
        );
      } else {
        result.push(
          projectedMarker(projectedSystemMarkers, message, () => ({
            id: `system-marker:${message.id}`,
            kind: "system-marker",
            marker: systemMarker,
          })),
        );
      }
      continue;
    }
    const cancelled = isCancelledByUser(message);
    if (message.delivery?.status === "queued" || (message.delivery?.status === "cancelled" && !cancelled)) continue;
    if (message.exchange) {
      const { exchange } = message;
      result.push(
        projectedMarker(projectedExchanges, message, () => ({
          id: `exchange:${message.id}`,
          kind: "exchange",
          exchange,
          body: message.text,
          createdAt: message.createdAt,
          attachments: message.attachments,
          standalone: exchange.direction === "incoming" && Boolean(message.attachments?.length),
        })),
      );
      // Match desktop: exchanges have markers, not another agent's text bubble.
      // Incoming attachments remain visible below their marker.
      if (message.exchange.direction !== "incoming" || !message.attachments?.length) continue;
    }
    if (message.questionPrompt) {
      const prompt = message.questionPrompt;
      const uiBlock = message.uiBlock;
      result.push(
        projectedMarker(projectedQuestions, message, () => ({
          id: message.id,
          kind: "question",
          turnId: message.turnId,
          prompt,
          ...(uiBlock ? { uiBlock } : {}),
        })),
      );
      continue;
    }
    if (message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE) {
      result.push(
        projectedMarker(projectedSubagents, message, () => ({
          id: message.id,
          kind: "subagents",
          subagents: message.subagents ?? [],
          fallbackText: message.text,
        })),
      );
      continue;
    }
    const rawBody = message.exchange ? "" : message.text;
    const card = message.author === "assistant" ? chatCardOf(rawBody) : null;
    const body = card ? card.text : rawBody;
    // A generation or voice recording may carry no text and still needs its row.
    if (
      (!body.trim() && !card && !message.attachments?.length && !message.voiceRecording && !message.imageGeneration) ||
      message.author === "system"
    )
      continue;
    if (message.author === "assistant" && message.itemType === "commentary") {
      const key = message.turnId ?? message.id;
      let thinking = thinkingByTurn.get(key);
      if (!thinking) {
        thinking = { id: `thinking:${key}`, kind: "thinking", turnId: message.turnId, steps: [] };
        thinkingByTurn.set(key, thinking);
        result.push(thinking);
      }
      thinking.steps.push({ id: message.id, text: message.text });
    } else {
      const cached = projectedBubbles.get(message);
      let bubble = cached?.readerKey === readerKey ? cached.bubble : undefined;
      if (!bubble) {
        const sender = message.author === "user" ? message.senderMember : undefined;
        const otherMember =
          sender !== undefined && reader !== null && sender.id !== reader && sender.id !== readerAccount;
        const condensedOriginal = message.condensed?.original?.trim() || undefined;
        bubble = projectPlan(message) ?? {
          id: message.id,
          kind: "message",
          // Another person's message stays a person's bubble, on the right, and adds their name.
          author: message.author === "user" ? "user" : "agent",
          ...(otherMember ? { sender } : {}),
          ...(cancelled ? { cancelled: true } : {}),
          ...(card ? { cardId: card.cardId } : {}),
          body,
          streaming: message.status === "streaming",
          status: message.status,
          attachments: message.attachments,
          ...(message.voiceRecording ? { voiceRecording: message.voiceRecording } : {}),
          ...(condensedOriginal ? { condensedOriginal } : {}),
          ...visualReply(message),
          imageGeneration: message.imageGeneration,
          replyToMessageId: message.replyToMessageId,
          createdAt: message.createdAt,
          reactions: messageReactions(message),
        };
        projectedBubbles.set(message, { readerKey, bubble });
      }
      result.push(bubble);
    }
  }
  return result;
}

const exchangeGroups = new WeakMap<ExchangeMarker, ExchangeGroup>();

/**
 * Joins consecutive messages to and from other agents into one row, as desktop does, so a long
 * exchange between agents does not fill the chat. Give it the rows without thinking steps: desktop
 * does not draw them between the markers either. The messages stay unchanged.
 */
export function groupExchangeMarkers<T extends ChatMessage>(messages: readonly T[]): (T | ExchangeGroup)[] {
  const rows: (T | ExchangeGroup)[] = [];
  let run: (T & ExchangeMarker)[] = [];
  const closeRun = () => {
    const [first] = run;
    if (first) rows.push(run.length === 1 ? first : exchangeGroup(first, run));
    run = [];
  };
  for (const message of messages) {
    if (groupableExchange(message)) {
      run.push(message);
      continue;
    }
    closeRun();
    rows.push(message);
  }
  closeRun();
  return rows;
}

/**
 * The row that shows a host message, for a chat that opens at a search result. A marker row has the
 * message ID after its prefix, and a group row holds several markers. -1 when no row shows it.
 */
export function chatRowIndex(rows: readonly (ChatMessage | ExchangeGroup)[], messageId: string): number {
  const ids = new Set([
    messageId,
    `exchange:${messageId}`,
    `routine:${messageId}`,
    `context-reset:${messageId}`,
    `mcp-sign-in:${messageId}`,
    `system-marker:${messageId}`,
  ]);
  return rows.findIndex((row) =>
    row.kind === "exchange-group"
      ? row.exchanges.some((marker) => ids.has(marker.id))
      : row.kind === "progress-fold"
        ? ids.has(row.head.id) || row.entries.some((entry) => ids.has(entry.id))
        : ids.has(row.id),
  );
}

function groupableExchange<T extends ChatMessage>(message: T): message is T & ExchangeMarker {
  return message.kind === "exchange" && !message.standalone;
}

/** Reuse the group of the same markers, so a streamed reply does not draw the group row again. */
function exchangeGroup(first: ExchangeMarker, exchanges: ExchangeMarker[]): ExchangeGroup {
  const cached = exchangeGroups.get(first);
  if (
    cached?.exchanges.length === exchanges.length &&
    cached.exchanges.every((item, index) => item === exchanges[index])
  )
    return cached;
  const group: ExchangeGroup = { id: first.id, kind: "exchange-group", exchanges };
  exchangeGroups.set(first, group);
  return group;
}

const failedBubbles = new WeakMap<ChatMessage, ChatMessage>();

/**
 * Adds the reason the host keeps on each failed delivery to its user bubble. The conversation has
 * only the status; the reason comes with the queue. A user bubble has the ID of its delivery.
 */
export function withFailureReasons(messages: ChatMessage[], deliveries: readonly QueueDelivery[]): ChatMessage[] {
  const reasons = new Map<string, string>();
  for (const delivery of deliveries) {
    if (delivery.status === "failed" && delivery.error) reasons.set(delivery.id, delivery.error);
  }
  if (reasons.size === 0) return messages;
  return messages.map((message) => {
    if (message.kind !== "message" || message.author !== "user" || message.status !== "failed") return message;
    const failureReason = reasons.get(message.id);
    if (!failureReason) return message;
    let failed = failedBubbles.get(message);
    if (failed?.kind !== "message" || failed.failureReason !== failureReason) {
      failed = { ...message, failureReason };
      failedBubbles.set(message, failed);
    }
    return failed;
  });
}

function visualReply(message: Parameters<typeof chatVisualReply>[0]): { visual?: { height?: number } } {
  const visual = chatVisualReply(message);
  if (!visual) return {};
  return { visual: visual.height === undefined ? {} : { height: visual.height } };
}

/** Like the host read state, a plan or a visual page is not a readable message. */
export function latestReadableMessage(messages: ConversationMessage[]) {
  return messages.findLast(
    (message) =>
      Boolean(message.questionPrompt) ||
      (message.author !== "system" &&
        message.itemType !== CONVERSATION_PLAN_ITEM_TYPE &&
        message.itemType !== CONVERSATION_SUBAGENTS_ITEM_TYPE &&
        !message.itemType?.startsWith(CHAT_VISUAL_ITEM_TYPE_PREFIX) &&
        (message.text.trim().length > 0 || Boolean(message.attachments?.length) || Boolean(message.imageGeneration))),
  );
}

const PROGRESS_GROUP_WINDOW_MS = 5 * 60_000;

export interface ProjectChannelMessagesOptions {
  directory?: ChannelDirectory;
  tasks?: readonly ChannelTask[];
  /** Whether the channel uses per-member answer modes (for `withoutRestatedResults`). Defaults to true. */
  membersAnswer?: boolean;
  /** Keep this message id unfolded (e.g. a focused message from search). */
  keepId?: string;
}

interface ChannelProjectionRow extends ChannelFoldableRow {
  note: ChannelAgentNoteView | null;
}

interface IndexedChannelDirectory {
  directory: ChannelDirectory;
  agentsById: ReadonlyMap<string, ChannelDirectoryAgent>;
  peopleById: ReadonlyMap<string, ChannelDirectoryPerson>;
  peopleList: readonly string[];
}

interface CachedChannelProjection {
  directory: ChannelDirectory | undefined;
  memberId: string | null;
  note: ChannelAgentNoteView | null;
  message: ChatMessage;
}

interface CachedProgressFold {
  key: string;
  progress: readonly ChannelMessage[];
  row: Extract<ChatMessage, { kind: "progress-fold" }>;
}

const indexedDirectories = new WeakMap<ChannelDirectory, IndexedChannelDirectory>();
const projectedChannelMessages = new WeakMap<ChannelMessage, CachedChannelProjection>();
const projectedProgressFolds = new WeakMap<ChatBubbleMessage, CachedProgressFold>();

function indexChannelDirectory(directory: ChannelDirectory): IndexedChannelDirectory {
  let indexed = indexedDirectories.get(directory);
  if (!indexed) {
    const agentsById = new Map<string, ChannelDirectoryAgent>();
    for (const agent of directory.agents) {
      if (!agentsById.has(agent.id)) agentsById.set(agent.id, agent);
    }
    const peopleById = new Map<string, ChannelDirectoryPerson>();
    for (const person of directory.people) {
      if (!peopleById.has(person.id)) peopleById.set(person.id, person);
    }
    indexed = {
      directory,
      agentsById,
      peopleById,
      peopleList: peopleNames(directory),
    };
    indexedDirectories.set(directory, indexed);
  }
  return indexed;
}

function resolveIndexedMemberName(indexed: IndexedChannelDirectory, id: string, fallbackName?: string): string {
  const agent = indexed.agentsById.get(id);
  if (agent) return agent.name;
  const person = indexed.peopleById.get(id);
  if (indexed.directory.isReader(id)) {
    return indexed.directory.reader.name || person?.name || workspacePersonName({ name: fallbackName }) || id;
  }
  if (person) return person.name;
  const stored = indexed.directory.names?.[id] ?? fallbackName;
  return (stored && workspacePersonName({ username: stored })) || id;
}

function resolveIndexedAuthorName(indexed: IndexedChannelDirectory, entry: ChannelMessage): string {
  if (entry.externalAuthor) return entry.externalAuthor.name;
  if (entry.author.kind === "member") return resolveIndexedMemberName(indexed, entry.author.id, entry.author.name);
  return indexed.agentsById.get(entry.author.id)?.name || entry.author.name;
}

function resolveIndexedReactions(
  indexed: IndexedChannelDirectory,
  reactions: readonly ChannelReaction[] | undefined,
): ChannelReactionView[] {
  return (reactions ?? []).map((reaction) => ({
    emoji: reaction.emoji,
    count: reaction.actors.length,
    reacted: reaction.actors.some((actor) => actor.kind === "member" && indexed.directory.isReader(actor.id)),
    actors: reaction.actors.map((actor) => resolveIndexedMemberName(indexed, actor.id)),
  }));
}

function sameAgentNote(a: ChannelAgentNoteView | null, b: ChannelAgentNoteView | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.summary === b.summary &&
    a.expandable === b.expandable &&
    a.to.length === b.to.length &&
    a.to.every((id, index) => id === b.to[index])
  );
}

function projectChannelMessage(
  entry: ChannelMessage,
  memberId: string | null,
  self: boolean,
  latestRuns: ReadonlySet<string>,
  indexed: IndexedChannelDirectory | undefined,
  note: ChannelAgentNoteView | null,
): ChatMessage | null {
  const routine = routineMarker(entry.message);
  if (routine?.runId && !latestRuns.has(entry.message.id)) return null;

  const directory = indexed?.directory;
  const cached = projectedChannelMessages.get(entry);
  if (cached && cached.directory === directory && cached.memberId === memberId && sameAgentNote(cached.note, note)) {
    return cached.message;
  }

  let projected: ChatMessage;
  if (routine) {
    projected = {
      id: entry.id,
      kind: "routine",
      routineId: routine.routineId,
      event: routine.event,
      label: routine.label,
      routineName: routine.routineName,
    };
  } else if (entry.message.questionPrompt) {
    const uiBlock =
      entry.message.uiBlock && entry.superseded && entry.message.uiBlock.state.status === "pending"
        ? { ...entry.message.uiBlock, state: { ...entry.message.uiBlock.state, status: "expired" as const } }
        : entry.message.uiBlock;
    projected = {
      id: entry.id,
      kind: "question",
      turnId: entry.message.turnId,
      prompt:
        entry.superseded && !entry.message.questionPrompt.resolution
          ? { ...entry.message.questionPrompt, resolution: { status: "expired" } }
          : entry.message.questionPrompt,
      ...(uiBlock ? { uiBlock } : {}),
      ...(entry.author.name ? { speakerName: entry.author.name } : {}),
    };
  } else if (entry.message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE) {
    projected = {
      id: entry.id,
      kind: "subagents",
      subagents: entry.message.subagents ?? [],
      fallbackText: entry.message.text,
    };
  } else {
    // A plan card of channel work shows as in an agent chat.
    const plan = entry.author.kind === "agent" ? projectPlan(entry.message) : null;
    if (plan) {
      projected = { ...plan, id: entry.id };
    } else {
      const speaker: ChannelMessage["author"] = {
        kind: entry.author.kind,
        id: entry.author.id,
        name: (indexed ? resolveIndexedAuthorName(indexed, entry) : null) || entry.author.name,
      };
      const card = entry.author.kind === "agent" && !entry.deletedAt ? chatCardOf(entry.message.text) : null;
      const condensedOriginal = entry.deletedAt ? undefined : (condensedOriginalText(entry) ?? undefined);
      const channelReactions = indexed
        ? resolveIndexedReactions(indexed, entry.reactions)
        : (entry.reactions ?? []).map((reaction) => ({
            emoji: reaction.emoji,
            count: reaction.actors.length,
            reacted: false,
            actors: reaction.actors.map((actor) => actor.id),
          }));
      const agentNote = note
        ? {
            from: speaker.name,
            to: note.to.map((id) => (indexed ? resolveIndexedMemberName(indexed, id) : id)),
            summary: note.summary,
            expandable: note.expandable,
          }
        : undefined;

      projected = {
        id: entry.id,
        kind: "message",
        author: self ? "user" : "agent",
        speaker,
        superseded: entry.superseded,
        ...(card ? { cardId: card.cardId } : {}),
        body: entry.deletedAt ? "" : card ? card.text : entry.message.text,
        streaming: entry.message.status === "streaming",
        status: entry.message.status,
        replyToMessageId: entry.message.replyToMessageId,
        attachments: entry.deletedAt ? undefined : entry.message.attachments,
        ...(entry.message.voiceRecording && !entry.deletedAt ? { voiceRecording: entry.message.voiceRecording } : {}),
        ...visualReply(entry.message),
        imageGeneration: entry.deletedAt ? undefined : entry.message.imageGeneration,
        createdAt: entry.message.createdAt,
        ...(channelReactions.length > 0 ? { channelReactions } : {}),
        ...(entry.threadSummary?.replyCount
          ? { thread: { replyCount: entry.threadSummary.replyCount, lastReplyAt: entry.threadSummary.lastReplyAt } }
          : {}),
        ...(condensedOriginal ? { condensedOriginal } : {}),
        ...(agentNote ? { agentNote } : {}),
        ...(entry.editedAt ? { editedAt: entry.editedAt } : {}),
        ...(entry.deletedAt ? { deletedAt: entry.deletedAt } : {}),
        ...(entry.pinned
          ? {
              pinned: entry.pinned,
              ...(indexed ? { pinnedByName: resolveIndexedMemberName(indexed, entry.pinned.by.id) } : {}),
            }
          : {}),
        ...(entry.alsoInChannel ? { alsoInChannel: true } : {}),
        ...(entry.threadRootId ? { threadRootId: entry.threadRootId } : {}),
        ...(entry.externalAuthor ? { externalAuthor: entry.externalAuthor } : {}),
        isOwn: self,
        hasStepsCandidate: entry.author.kind === "agent" && !entry.deletedAt && !note,
      };
    }
  }

  projectedChannelMessages.set(entry, { directory, memberId, note, message: projected });
  return projected;
}

function progressFoldRow(
  key: string,
  head: ChatBubbleMessage,
  progress: readonly ChannelMessage[],
): Extract<ChatMessage, { kind: "progress-fold" }> {
  const cached = projectedProgressFolds.get(head);
  if (
    cached &&
    cached.key === key &&
    cached.progress.length === progress.length &&
    cached.progress.every((item, index) => item === progress[index])
  ) {
    return cached.row;
  }
  const row: Extract<ChatMessage, { kind: "progress-fold" }> = {
    id: key,
    kind: "progress-fold",
    head,
    entries: progress.map((item) => ({
      id: item.id,
      text: item.message.text,
      createdAt: item.message.createdAt,
    })),
  };
  projectedProgressFolds.set(head, { key, progress, row });
  return row;
}

function sameProgressGroup(previous: ChannelMessage | undefined, current: ChannelMessage): boolean {
  if (!previous) return false;
  if (previous.author.kind !== current.author.kind || previous.author.id !== current.author.id) return false;
  if (previous.deletedAt || current.deletedAt) return false;
  const previousTime = Date.parse(previous.message.createdAt);
  const currentTime = Date.parse(current.message.createdAt);
  if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime)) return true;
  return Math.abs(currentTime - previousTime) <= PROGRESS_GROUP_WINDOW_MS;
}

/** Keep channel authors explicit: another human member is not the current user. */
export function projectChannelMessages(
  messages: ChannelMessage[],
  memberId: string | null,
  options?: ProjectChannelMessagesOptions,
): ChatMessage[] {
  const directory = options?.directory;
  const indexed = directory ? indexChannelDirectory(directory) : undefined;
  const deduped = withoutRestatedResults(messages, options?.membersAnswer ?? true);
  const latestRuns = latestRoutineRunMessages(deduped.map((entry) => entry.message));
  const visible = deduped.filter((entry) => {
    if (isStepEntry(entry)) return false;
    if (parseChannelRoutingConversationEventItemType(entry.message.itemType)) return false;
    // Skip legacy routing receipt system messages.
    if (
      !entry.message.itemType &&
      entry.author.kind === "agent" &&
      entry.message.author === "system" &&
      entry.message.status === "completed" &&
      entry.taskId &&
      /^(?:Assigned to|Continuing existing work with) .+\.$/.exec(entry.message.text) !== null
    ) {
      return false;
    }
    return (
      visibleEntry(entry) ||
      Boolean(entry.message.imageGeneration) ||
      Boolean(entry.message.voiceRecording) ||
      Boolean(routineMarker(entry.message)) ||
      entry.message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE
    );
  });

  const tasksById = new Map((options?.tasks ?? []).map((task) => [task.id, task]));
  const agents = directory?.agents ?? [];
  const people = indexed?.peopleList ?? [];

  const rows: ChannelProjectionRow[] = visible.map((entry, index) => {
    const note = agentNoteOf(entry, agents, tasksById, people);
    const broadcast = entry.alsoInChannel && entry.threadRootId ? { rootId: entry.threadRootId, rootText: null } : null;
    return {
      key: entry.id,
      entry,
      grouped: sameProgressGroup(visible[index - 1], entry),
      note,
      broadcast,
    };
  });

  const folded = foldProgressRows(rows, { keepId: options?.keepId });

  return folded.flatMap((row): ChatMessage[] => {
    const entry = row.entry;
    const self =
      entry.author.kind === "member" &&
      !entry.externalAuthor &&
      (directory ? directory.isReader(entry.author.id) : entry.author.id === memberId);
    const projected = projectChannelMessage(entry, memberId, self, latestRuns, indexed, row.note);
    if (!projected) return [];
    if (row.progress?.length && projected.kind === "message") {
      return [progressFoldRow(row.key, projected, row.progress)];
    }
    return [projected];
  });
}
