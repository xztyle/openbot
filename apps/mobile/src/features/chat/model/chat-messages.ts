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
  isAgentNarration,
  isPlanContinuationMarker,
  isPlanStoppedNotice,
  mcpSignInEvent,
  parseChannelRoutingConversationEventItemType,
  parseConversationPlanText,
  routineConversationEvent,
  routineRunConversationEvent,
} from "@openbot/contracts/ipc";
import {
  type AgentActivitySource,
  isBackgroundRow,
  isOwnerAddressedItemType,
  storedBackgroundTurns,
  storedNoticeKind,
} from "@openbot/contracts/owner-conversation";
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

export type ChatNoticeKind = "plan-continuation";

export type SystemChatMarker =
  | Exclude<ClassifiedConversationMarker, { kind: "context-reset" | "skill-lifecycle" }>
  | (Extract<ClassifiedConversationMarker, { kind: "skill-lifecycle" }> & { agentIds?: string[] });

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
  | { id: string; kind: "context-reset"; createdAt?: string }
  /** Automatic continuation stopped after hitting its limit or leaving open plan steps. */
  | { id: string; kind: "plan-stopped"; text: string; createdAt?: string }
  /** Informational chat notice row such as automatic continuation progress. */
  | { id: string; kind: "notice"; notice: ChatNoticeKind; text: string; createdAt?: string }
  /** An MCP server that an agent saved and that waits for the user's sign-in. */
  | { id: string; kind: "mcp-sign-in"; mcpServerId: string; createdAt?: string }
  /** A system notice or lifecycle marker in an agent chat (model switch, mail, Motion, memory, etc.). */
  | { id: string; kind: "system-marker"; marker: SystemChatMarker; createdAt?: string }
  /** A routine created, changed, deleted, or run by the agent. The label matches the desktop marker. */
  | {
      id: string;
      kind: "routine";
      routineId: string;
      event: RoutineMarkerEvent;
      label: MobileTextKey;
      routineName: string;
      createdAt?: string;
    }
  | {
      id: string;
      kind: "question";
      turnId: string | undefined;
      prompt: ConversationQuestionPrompt;
      uiBlock?: ConversationMessage["uiBlock"];
      /** Agent that asked in a channel, when the chat has several agents. */
      speakerName?: string;
      createdAt?: string;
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
      createdAt?: string;
    }
  /** A folded run of consecutive short agent progress updates (`foldProgressRows`). */
  | {
      id: string;
      kind: "progress-fold";
      head: ChatBubbleMessage;
      entries: readonly { id: string; text: string; createdAt?: string }[];
    }
  /** A collapsed burst of 2+ consecutive background, routine, or autonomous agent turn rows. */
  | {
      id: string;
      kind: "background-fold";
      /** Stable key (first folded row's id) used to track expanded state across updates. */
      foldKey: string;
      /** Underlying projected rows hidden inside this fold (never includes thinking steps). */
      items: readonly ChatMessage[];
      /** Number of distinct background wakes/turns represented by this burst. */
      turnCount: number;
      /** What woke the agent for the turns in this burst. */
      sources: readonly AgentActivitySource[];
      /** True while any folded row is still streaming. */
      working: boolean;
      startTimestamp?: string;
      createdAt?: string;
    }
  /** Local calendar day separator inserted when adjacent messages fall on different days. */
  | {
      id: string;
      kind: "day-divider";
      /** Local calendar day key (`YYYY-MM-DD`). */
      dayKey: string;
      /** Representative timestamp (ms) for formatting. */
      timestamp: number;
    }
  /** Accent hairline placed above the first unread message when opening an unread chat. */
  | {
      id: string;
      kind: "unread-divider";
      /** Number of unread messages from this boundary onward, when known. */
      count?: number;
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
      createdAt?: string;
    }
  | { id: string; kind: "thinking"; turnId: string | undefined; steps: { id: string; text: string }[] };

/** A message that shows as a bubble: text, files or a generated image. */
export type ChatBubbleMessage = Extract<ChatMessage, { kind: "message" }>;

export type ExchangeMarker = Extract<ChatMessage, { kind: "exchange" }>;

export type DayDividerMessage = Extract<ChatMessage, { kind: "day-divider" }>;

export type UnreadDividerMessage = Extract<ChatMessage, { kind: "unread-divider" }>;

export type BackgroundFoldMessage = Extract<ChatMessage, { kind: "background-fold" }>;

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

const dayDividers = new Map<string, DayDividerMessage>();
const unreadDividers = new Map<number, UnreadDividerMessage>();

/** Local calendar day key (`YYYY-MM-DD`) for a timestamp in milliseconds. */
function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function parseTimestamp(iso: string | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function rowTimestamp(message: ChatMessage): number | null {
  switch (message.kind) {
    case "day-divider":
      return message.timestamp;
    case "unread-divider":
    case "thinking":
    case "channel-routing":
      return null;
    case "progress-fold":
      return parseTimestamp(message.head.createdAt);
    case "background-fold":
      return parseTimestamp(message.startTimestamp ?? message.createdAt);
    default:
      return parseTimestamp(message.createdAt);
  }
}

function cachedDayDivider(dayKey: string, occurrence: number, timestamp: number): DayDividerMessage {
  const id = occurrence === 0 ? `day-divider:${dayKey}` : `day-divider:${dayKey}:${occurrence}`;
  const cached = dayDividers.get(id);
  if (cached && cached.dayKey === dayKey) return cached;
  if (dayDividers.size > 400) dayDividers.clear();
  const divider: DayDividerMessage = { id, kind: "day-divider", dayKey, timestamp };
  dayDividers.set(id, divider);
  return divider;
}

/** Inserts lightweight `day-divider` rows whenever adjacent messages fall on different local calendar days. */
export function insertDayDividers(messages: readonly ChatMessage[]): ChatMessage[] {
  if (messages.length === 0) return [];
  const rows: ChatMessage[] = [];
  const seenCounts = new Map<string, number>();
  let previousDay: string | null = null;
  for (const message of messages) {
    if (message.kind === "day-divider" || message.kind === "unread-divider") continue;
    if (message.kind === "thinking") {
      rows.push(message);
      continue;
    }
    const timestamp = rowTimestamp(message);
    if (timestamp !== null) {
      const dayKey = localDayKey(timestamp);
      if (previousDay !== dayKey) {
        const occurrence = seenCounts.get(dayKey) ?? 0;
        seenCounts.set(dayKey, occurrence + 1);
        rows.push(cachedDayDivider(dayKey, occurrence, timestamp));
        previousDay = dayKey;
      }
    }
    rows.push(message);
  }
  return rows;
}

function cachedUnreadDivider(count: number | undefined): UnreadDividerMessage {
  const normalized = count && count > 0 ? count : 0;
  let divider = unreadDividers.get(normalized);
  if (!divider) {
    divider =
      normalized > 0
        ? { id: "unread-divider", kind: "unread-divider", count: normalized }
        : { id: "unread-divider", kind: "unread-divider" };
    unreadDividers.set(normalized, divider);
  }
  return divider;
}

export function indexChatMessages(
  messages: readonly ChatMessage[],
  aliases: ReadonlyMap<string, string>,
  references: readonly ChatMessage[] = [],
) {
  const index = new Map<string, ChatMessage>();
  const add = (message: ChatMessage) => {
    index.set(message.id, message);
    if (message.kind === "background-fold") {
      for (const item of message.items) index.set(item.id, item);
    } else if (message.kind === "progress-fold") {
      index.set(message.head.id, message.head);
    }
  };
  for (const message of references) add(message);
  for (const message of messages) add(message);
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
  if (pending.length === 0 && aliases.size === 0) return messages;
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
  const seenDays = new Map<string, number>();
  let lastDay: string | null = null;
  for (const row of result) {
    if (row.kind === "day-divider") {
      seenDays.set(row.dayKey, (seenDays.get(row.dayKey) ?? 0) + 1);
      lastDay = row.dayKey;
    } else {
      const ts = rowTimestamp(row);
      if (ts !== null) lastDay = localDayKey(ts);
    }
  }
  for (const item of pending) {
    if (item.serverId && drawn.has(item.serverId)) continue;
    const ts = rowTimestamp(item.message);
    if (ts !== null) {
      const dayKey = localDayKey(ts);
      if (lastDay !== dayKey) {
        const occurrence = seenDays.get(dayKey) ?? 0;
        seenDays.set(dayKey, occurrence + 1);
        result.push(cachedDayDivider(dayKey, occurrence, ts));
        lastDay = dayKey;
      }
    }
    result.push(item.message);
  }
  return result;
}

// The reader decides whether a user message is their own, so a bubble is kept for one reader.
const projectedBubbles = new WeakMap<ConversationMessage, { readerKey: string; bubble: ChatMessage | null }>();
const projectedExchanges = new WeakMap<ConversationMessage, ChatMessage>();
const projectedQuestions = new WeakMap<ConversationMessage, ChatMessage>();
const projectedRoutines = new WeakMap<ConversationMessage, ChatMessage>();
const projectedResets = new WeakMap<ConversationMessage, ChatMessage>();
const projectedPlanStops = new WeakMap<ConversationMessage, ChatMessage>();
const projectedNotices = new WeakMap<ConversationMessage, ChatMessage>();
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
    createdAt: message.createdAt,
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
    createdAt: message.createdAt,
  };
}

/** Reuse the item projected from the same host message, so memoized rows skip unchanged items. */
/**
 * An agent that installs a skill for several agents stores one event each. A install that follows
 * one of the same skill joins its row, as on desktop: the row lists the agents and keeps the first id.
 */
function joinSkillInstall(
  entries: Array<{ item: ChatMessage; createdAt?: string | undefined }>,
  marker: SystemChatMarker,
  message: ConversationMessage,
): boolean {
  if (marker.kind !== "skill-lifecycle" || marker.action !== "installed") return false;
  const last = entries.at(-1);
  const item = last?.item;
  if (!last || item?.kind !== "system-marker") return false;
  const previous = item.marker;
  if (previous.kind !== "skill-lifecycle" || previous.action !== "installed" || previous.skillId !== marker.skillId)
    return false;
  const agentIds = [...(previous.agentIds ?? (previous.agentId ? [previous.agentId] : []))];
  if (marker.agentId && !agentIds.includes(marker.agentId)) agentIds.push(marker.agentId);
  last.item = { ...item, marker: { ...previous, timestamp: message.createdAt, agentIds } };
  return true;
}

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

interface ProjectedChatEntry {
  item: ChatMessage;
  turnId?: string;
  isBackground: boolean;
  toOwner: boolean;
  sources: readonly AgentActivitySource[];
  streaming: boolean;
  createdAt?: string;
}

const projectedBackgroundFolds = new WeakMap<ChatMessage, BackgroundFoldMessage>();

function sameActivitySource(left: AgentActivitySource, right: AgentActivitySource): boolean {
  return (
    left.kind === right.kind && (left.kind !== "agent" || (right.kind === "agent" && left.agentId === right.agentId))
  );
}

function sameActivitySourceList(left: readonly AgentActivitySource[], right: readonly AgentActivitySource[]): boolean {
  return (
    left.length === right.length &&
    left.every((source, index) => {
      const candidate = right[index];
      return candidate !== undefined && sameActivitySource(source, candidate);
    })
  );
}

function backgroundFoldRow(
  run: readonly ProjectedChatEntry[],
  bgTurns: ReadonlyMap<string, AgentActivitySource[]>,
): BackgroundFoldMessage {
  const first = run[0];
  if (!first) {
    throw new Error("backgroundFoldRow requires at least one entry");
  }
  const items = run.map((entry) => entry.item);
  const turnKeys = new Set(
    run.map((entry) => (entry.turnId && bgTurns.has(entry.turnId) ? entry.turnId : `row:${entry.item.id}`)),
  );
  const turnCount = turnKeys.size;
  const sources: AgentActivitySource[] = [];
  for (const entry of run) {
    for (const source of entry.sources) {
      if (!sources.some((known) => sameActivitySource(known, source))) sources.push(source);
    }
  }
  const working = run.some((entry) => entry.streaming);
  const startTimestamp = run.find((entry) => entry.createdAt !== undefined)?.createdAt;
  const createdAt = run.findLast((entry) => entry.createdAt !== undefined)?.createdAt;

  const cached = projectedBackgroundFolds.get(first.item);
  if (
    cached &&
    cached.turnCount === turnCount &&
    cached.working === working &&
    cached.startTimestamp === startTimestamp &&
    cached.createdAt === createdAt &&
    cached.items.length === items.length &&
    cached.items.every((item, index) => item === items[index]) &&
    sameActivitySourceList(cached.sources, sources)
  ) {
    return cached;
  }

  const fold: BackgroundFoldMessage = {
    id: `background-fold:${first.item.id}`,
    kind: "background-fold",
    foldKey: first.item.id,
    items,
    turnCount,
    sources,
    working,
    ...(startTimestamp ? { startTimestamp } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
  projectedBackgroundFolds.set(first.item, fold);
  return fold;
}

function sameEntryLocalDay(left: ProjectedChatEntry, right: ProjectedChatEntry): boolean {
  const leftTs = parseTimestamp(left.createdAt);
  const rightTs = parseTimestamp(right.createdAt);
  if (leftTs === null || rightTs === null) return true;
  return localDayKey(leftTs) === localDayKey(rightTs);
}

/**
 * Collapses bursts of 2+ consecutive background/routine/autonomous turn rows into one expandable
 * `background-fold` row, matching desktop/web `foldAgentTurns` semantics while keeping pure
 * exchange-marker streaks on their dedicated `ExchangeGroup` presentation.
 */
function foldBackgroundEntries(
  entries: readonly ProjectedChatEntry[],
  bgTurns: ReadonlyMap<string, AgentActivitySource[]>,
): ChatMessage[] {
  const result: ChatMessage[] = [];
  let run: ProjectedChatEntry[] = [];
  let toOwner: ChatMessage[] = [];

  const closeRun = () => {
    if (run.length > 0) {
      const onlyGroupableExchanges = run.every((entry) => groupableExchange(entry.item));
      if (run.length >= 2 && !onlyGroupableExchanges) {
        result.push(backgroundFoldRow(run, bgTurns));
      } else {
        for (const entry of run) result.push(entry.item);
      }
      run = [];
    }
    if (toOwner.length > 0) {
      result.push(...toOwner);
      toOwner = [];
    }
  };

  for (const entry of entries) {
    if (entry.item.kind === "thinking") {
      result.push(entry.item);
      continue;
    }
    if (run.length > 0 && entry.turnId !== undefined && bgTurns.has(entry.turnId) && entry.toOwner) {
      toOwner.push(entry.item);
      continue;
    }
    if (!entry.isBackground) {
      closeRun();
      result.push(entry.item);
      continue;
    }
    const previous = run.at(-1);
    if (previous && previous.turnId !== entry.turnId && !sameEntryLocalDay(previous, entry)) {
      closeRun();
    }
    run.push(entry);
  }
  closeRun();
  return result;
}

function backgroundSourcesFor(
  message: ConversationMessage,
  bgTurns: ReadonlyMap<string, AgentActivitySource[]>,
  hasRoutine: boolean,
): readonly AgentActivitySource[] {
  const turnSources = message.turnId ? bgTurns.get(message.turnId) : undefined;
  if (turnSources?.length) return turnSources;
  if (hasRoutine) return [{ kind: "routine" }];
  const notice = storedNoticeKind(message.itemType);
  if (notice === "motion-event") return [{ kind: "motion" }];
  if (notice === "inbound-email") return [{ kind: "mail" }];
  if (notice && notice !== "restart-resume") return [{ kind: "atelier" }];
  if (message.exchange?.direction === "incoming") {
    return [{ kind: "agent", agentId: message.exchange.senderAgentId }];
  }
  return [];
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
  const entries: ProjectedChatEntry[] = [];
  const thinkingByTurn = new Map<string, Extract<ChatMessage, { kind: "thinking" }>>();
  const sorted = sortedConversationMessages(messages);
  const latestRuns = latestRoutineRunMessages(sorted);
  const bgTurns = storedBackgroundTurns(sorted);

  const pushEntry = (
    item: ChatMessage,
    message: ConversationMessage,
    options: { isBackground: boolean; toOwner?: boolean; hasRoutine?: boolean },
  ) => {
    entries.push({
      item,
      turnId: message.turnId,
      isBackground: options.isBackground,
      toOwner: options.toOwner ?? false,
      sources: options.isBackground ? backgroundSourcesFor(message, bgTurns, Boolean(options.hasRoutine)) : [],
      streaming: message.status === "streaming",
      createdAt: message.createdAt,
    });
  };

  for (const message of sorted) {
    // Routine events are system messages, skipped below. Like desktop, a routine instruction shows only as its marker.
    const routine = projectRoutineMarker(message, latestRuns);
    if (routine) {
      pushEntry(routine, message, { isBackground: true, hasRoutine: true });
    }
    if (message.routine) continue;
    // MCP sign-in cards take precedence over the generic system-marker branch.
    const signIn = mcpSignInEvent(message);
    if (signIn) {
      pushEntry(
        projectedMarker(projectedMcpSignIns, message, () => ({
          id: `mcp-sign-in:${message.id}`,
          kind: "mcp-sign-in",
          mcpServerId: signIn.mcpServerId,
          createdAt: message.createdAt,
        })),
        message,
        { isBackground: false, toOwner: true },
      );
      continue;
    }
    if (isPlanStoppedNotice(message)) {
      pushEntry(
        projectedMarker(projectedPlanStops, message, () => ({
          id: message.id,
          kind: "plan-stopped",
          text: message.text,
          createdAt: message.createdAt,
        })),
        message,
        { isBackground: false },
      );
      continue;
    }
    if (isPlanContinuationMarker(message)) {
      pushEntry(
        projectedMarker(projectedNotices, message, () => ({
          id: message.id,
          kind: "notice",
          notice: "plan-continuation",
          text: message.text,
          createdAt: message.createdAt,
        })),
        message,
        { isBackground: false },
      );
      continue;
    }
    // System notices, context resets, model switches, memory changes, event checks, skills, etc.
    const systemMarker = classifyConversationMarker(message);
    if (systemMarker) {
      if (systemMarker.kind === "context-reset") {
        pushEntry(
          projectedMarker(projectedResets, message, () => ({
            id: `context-reset:${message.id}`,
            kind: "context-reset",
            createdAt: message.createdAt,
          })),
          message,
          { isBackground: false },
        );
      } else if (joinSkillInstall(entries, systemMarker, message)) {
        continue;
      } else {
        const notice = storedNoticeKind(message.itemType);
        const isBackground = isBackgroundRow(message, bgTurns) || notice !== "restart-resume";
        pushEntry(
          projectedMarker(projectedSystemMarkers, message, () => ({
            id: `system-marker:${message.id}`,
            kind: "system-marker",
            marker: systemMarker,
            createdAt: message.createdAt,
          })),
          message,
          { isBackground },
        );
      }
      continue;
    }
    const cancelled = isCancelledByUser(message);
    if (message.delivery?.status === "queued" || (message.delivery?.status === "cancelled" && !cancelled)) continue;
    if (message.exchange) {
      const { exchange } = message;
      const isBackgroundExchange =
        isBackgroundRow(message, bgTurns) ||
        !message.turnId ||
        (exchange.direction === "incoming" && !exchange.replyToMessageId);
      pushEntry(
        projectedMarker(projectedExchanges, message, () => ({
          id: `exchange:${message.id}`,
          kind: "exchange",
          exchange,
          body: message.text,
          createdAt: message.createdAt,
          attachments: message.attachments,
          standalone: exchange.direction === "incoming" && Boolean(message.attachments?.length),
        })),
        message,
        { isBackground: isBackgroundExchange },
      );
      // Match desktop: exchanges have markers, not another agent's text bubble.
      // Incoming attachments remain visible below their marker.
      if (message.exchange.direction !== "incoming" || !message.attachments?.length) continue;
    }
    if (message.questionPrompt) {
      const prompt = message.questionPrompt;
      const uiBlock = message.uiBlock;
      pushEntry(
        projectedMarker(projectedQuestions, message, () => ({
          id: message.id,
          kind: "question",
          turnId: message.turnId,
          prompt,
          ...(uiBlock ? { uiBlock } : {}),
          createdAt: message.createdAt,
        })),
        message,
        { isBackground: false, toOwner: true },
      );
      continue;
    }
    if (message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE) {
      pushEntry(
        projectedMarker(projectedSubagents, message, () => ({
          id: message.id,
          kind: "subagents",
          subagents: message.subagents ?? [],
          fallbackText: message.text,
          createdAt: message.createdAt,
        })),
        message,
        { isBackground: isBackgroundRow(message, bgTurns) },
      );
      continue;
    }
    if (message.author === "system") continue;
    // Narration, the text the agent wrote between its tool calls, is a message to the reader as it
    // arrives, as on desktop. Only the reasoning folds into the thinking steps.
    if (message.author === "assistant" && message.itemType === "commentary" && !isAgentNarration(message)) {
      const rawBody = message.exchange ? "" : message.text;
      if (!rawBody.trim() && !message.attachments?.length && !message.voiceRecording && !message.imageGeneration) {
        continue;
      }
      const key = message.turnId ?? message.id;
      let thinking = thinkingByTurn.get(key);
      if (!thinking) {
        thinking = { id: `thinking:${key}`, kind: "thinking", turnId: message.turnId, steps: [] };
        thinkingByTurn.set(key, thinking);
        entries.push({
          item: thinking,
          turnId: message.turnId,
          isBackground: false,
          toOwner: false,
          sources: [],
          streaming: message.status === "streaming",
          createdAt: message.createdAt,
        });
      }
      thinking.steps.push({ id: message.id, text: message.text });
    } else {
      const cached = projectedBubbles.get(message);
      let bubble: ChatMessage | null | undefined = cached?.readerKey === readerKey ? cached.bubble : undefined;
      if (bubble === null) continue;
      if (!bubble) {
        const rawBody = message.exchange ? "" : message.text;
        const card = message.author === "assistant" ? chatCardOf(rawBody) : null;
        const body = card ? card.text : rawBody;
        // A generation or voice recording may carry no text and still needs its row.
        if (
          !body.trim() &&
          !card &&
          !message.attachments?.length &&
          !message.voiceRecording &&
          !message.imageGeneration
        ) {
          projectedBubbles.set(message, { readerKey, bubble: null });
          continue;
        }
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
      const ownerAddressed = isOwnerAddressedItemType(message.itemType);
      pushEntry(bubble, message, {
        isBackground: !ownerAddressed && message.author !== "user" && isBackgroundRow(message, bgTurns),
        toOwner: ownerAddressed,
      });
    }
  }
  return insertDayDividers(foldBackgroundEntries(entries, bgTurns));
}

const exchangeGroups = new WeakMap<ExchangeMarker, ExchangeGroup>();

/**
 * Expands opened `background-fold` rows inline so their hidden messages render as full list rows.
 * Keeps the fold header row directly above its expanded rows so the reader can collapse it again.
 */
export function expandBackgroundFolds(
  messages: readonly ChatMessage[],
  expandedKeys: ReadonlySet<string>,
): readonly ChatMessage[] {
  if (expandedKeys.size === 0) return messages;
  const rows: ChatMessage[] = [];
  for (const message of messages) {
    rows.push(message);
    if (message.kind === "background-fold" && expandedKeys.has(message.foldKey)) {
      rows.push(...message.items);
    }
  }
  return rows;
}

/**
 * Joins consecutive messages to and from other agents into one row, as desktop does, so a long
 * exchange between agents does not fill the chat. Give it the rows without thinking steps: desktop
 * does not draw them between the markers either. The messages stay unchanged.
 */
export function groupExchangeMarkers<T extends ChatMessage>(
  messages: readonly T[],
  firstUnreadMessageId?: string | null,
): (T | ExchangeGroup)[] {
  const rows: (T | ExchangeGroup)[] = [];
  let run: (T & ExchangeMarker)[] = [];
  const closeRun = () => {
    const [first] = run;
    if (first) rows.push(run.length === 1 ? first : exchangeGroup(first, run));
    run = [];
  };
  for (const message of messages) {
    if (groupableExchange(message)) {
      if (
        run.length > 0 &&
        firstUnreadMessageId &&
        (message.id === firstUnreadMessageId || message.id === `exchange:${firstUnreadMessageId}`)
      ) {
        closeRun();
      }
      run.push(message);
      continue;
    }
    closeRun();
    rows.push(message);
  }
  closeRun();
  return rows;
}

function rowMatchesIds(row: ChatMessage | ExchangeGroup, ids: ReadonlySet<string>): boolean {
  if (row.kind === "exchange-group") return row.exchanges.some((marker) => ids.has(marker.id));
  if (row.kind === "progress-fold") return ids.has(row.head.id) || row.entries.some((entry) => ids.has(entry.id));
  if (row.kind === "background-fold") return ids.has(row.id) || row.items.some((item) => rowMatchesIds(item, ids));
  return ids.has(row.id);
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
  return rows.findIndex((row) => rowMatchesIds(row, ids));
}

/**
 * Inserts an `unread-divider` directly above `firstUnreadMessageId`, after any leading `day-divider`.
 */
export function withUnreadDivider<T extends ChatMessage | ExchangeGroup>(
  rows: readonly T[],
  firstUnreadMessageId: string | null | undefined,
  unreadCount?: number,
): readonly (T | UnreadDividerMessage)[] {
  if (!firstUnreadMessageId) return rows;
  const index = chatRowIndex(rows, firstUnreadMessageId);
  if (index < 0) return rows;
  const divider = cachedUnreadDivider(unreadCount);
  return [...rows.slice(0, index), divider, ...rows.slice(index)];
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
  /** Stable fingerprint of names and reader identity so fresh directory objects keep cached rows. */
  directoryKey: string;
  agentsById: ReadonlyMap<string, ChannelDirectoryAgent>;
  peopleById: ReadonlyMap<string, ChannelDirectoryPerson>;
  peopleList: readonly string[];
}

interface CachedChannelProjection {
  directoryKey: string;
  memberId: string | null;
  self: boolean;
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
    const keyParts: string[] = [directory.reader.id ?? "", directory.reader.name];
    for (const agent of directory.agents) {
      if (!agentsById.has(agent.id)) {
        agentsById.set(agent.id, agent);
        keyParts.push(`a:${agent.id}=${agent.name}`);
      }
    }
    const peopleById = new Map<string, ChannelDirectoryPerson>();
    for (const person of directory.people) {
      if (!peopleById.has(person.id)) {
        peopleById.set(person.id, person);
        keyParts.push(`p:${person.id}=${person.name}`);
      }
    }
    if (directory.names) {
      for (const [id, name] of Object.entries(directory.names)) {
        keyParts.push(`n:${id}=${name}`);
      }
    }
    indexed = {
      directory,
      directoryKey: keyParts.join("\u0000"),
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

  const directoryKey = indexed?.directoryKey ?? "";
  const cached = projectedChannelMessages.get(entry);
  if (
    cached &&
    cached.directoryKey === directoryKey &&
    cached.memberId === memberId &&
    cached.self === self &&
    sameAgentNote(cached.note, note)
  ) {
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
      createdAt: entry.message.createdAt,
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
      createdAt: entry.message.createdAt,
    };
  } else if (entry.message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE) {
    projected = {
      id: entry.id,
      kind: "subagents",
      subagents: entry.message.subagents ?? [],
      fallbackText: entry.message.text,
      createdAt: entry.message.createdAt,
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

  projectedChannelMessages.set(entry, { directoryKey, memberId, self, note, message: projected });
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

  const projectedRows = folded.flatMap((row): ChatMessage[] => {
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

  return insertDayDividers(projectedRows);
}
