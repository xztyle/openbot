import { type AgentActivitySource, isBackgroundRow } from "@openbot/contracts/owner-conversation";
import { createScrollFades } from "@openbot/ui/components/createScrollFades";
import type { AgentMessage } from "@openbot/ui/data";
import type { RoutineRunToggleMarkerModel } from "@openbot/ui/features/conversation/ChatActionMarker";
import {
  type ChatFlow,
  chatHistoryBoundaryReached,
  createChatFlow,
} from "@openbot/ui/features/conversation/createChatFlow";
import { scrollToLatestMessage } from "@openbot/ui/features/conversation/MessageNavigation";
import {
  anchorNewMessages,
  countableTimelineMessage,
  type NewMessageTally,
  silentAgentAnswer,
  tallyNewMessages,
} from "@openbot/ui/features/conversation/new-message-tally";
import {
  scrollToUnreadBoundary,
  unreadMessagesDividerIsVisible,
} from "@openbot/ui/features/conversation/UnreadMessages";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { eventCheckOrigins, eventCheckOriginsEqual, isEventCheckMarkerMessage } from "../../../app-message-projection";
import { useShowAgentMessages, useShowAgentReasoning } from "../../../chat-visibility-preferences";
import { groupAgentMessageMarkers, groupSkillInstallMarkers, markOpenAgentMessages } from "../agent-message-timeline";
import { agentActivityTurns, foldAgentTurns } from "../agent-turn-folds";
import type { ConversationProps, ConversationTarget } from "../conversation-types";
import {
  expandRoutineRunGroups,
  groupRoutineRunMarkers,
  placeRoutineRunTurns,
  type RoutineRunOpenState,
  routineRunToggleKey,
  routineRunTurnMessages,
  summarizeRoutineRunMessages,
} from "../routine-run-timeline";
import { isTurnAnswer } from "../turn-steps";
import { conversationOwnerId } from "./composer-store";

interface ScrollElements {
  scrollElement: () => HTMLDivElement | undefined;
  unreadMessagesDivider: () => HTMLDivElement | undefined;
}

interface ScrollStickyState {
  getStickToLatest: () => boolean;
  setStickToLatest: (value: boolean) => void;
  getCurrentUnreadCount: () => number;
}

export interface ScrollStoreDeps {
  props: ConversationProps;
  markingRead: () => boolean;
  setMarkingRead: (reading: boolean) => void;
  setComposerError: (error: string | null, targetOverride?: ConversationTarget) => void;
  /** The user's messages the host has not drawn yet. They follow the transcript. */
  pendingMessages: () => AgentMessage[];
  elements: ScrollElements;
  sticky: ScrollStickyState;
  /** While true, every row is drawn: the in-chat search reads the text of the drawn rows. */
  drawAll: () => boolean;
}

/** Two values that draw the same: equal, or plain objects and arrays whose items are equal in turn. */
function sameValue(left: unknown, right: unknown, depth: number): boolean {
  if (Object.is(left, right)) return true;
  if (depth === 0 || typeof left !== "object" || typeof right !== "object" || left === null || right === null)
    return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameValue(left[index], right[index], depth - 1)) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const leftEntries = Object.entries(left);
  const rightValues = new Map(Object.entries(right));
  if (leftEntries.length !== rightValues.size) return false;
  return leftEntries.every(([key, value]) => rightValues.has(key) && sameValue(value, rightValues.get(key), depth - 1));
}

function foldedTurnsEqual(
  left: ReadonlyMap<string, readonly AgentActivitySource[]>,
  right: ReadonlyMap<string, readonly AgentActivitySource[]>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [turnId, sources] of left) {
    const other = right.get(turnId);
    if (!other || other.length !== sources.length) return false;
    for (let index = 0; index < sources.length; index += 1) {
      const a = sources[index];
      const b = other[index];
      if (!a || !b || a.kind !== b.kind || (a.kind === "agent" && b.kind === "agent" && a.agentId !== b.agentId))
        return false;
    }
  }
  return true;
}

/**
 * The rows of the timeline, with each message that did not change kept as the same object. Each
 * streamed delta builds the timeline again; a row whose message is the same object draws nothing
 * again, so a delta costs the one row it changes, not every row in the page.
 */
function keepUnchangedMessages(next: AgentMessage[], previous: AgentMessage[] | undefined): AgentMessage[] {
  if (!previous) return next;
  const byId = new Map(previous.map((message) => [message.id, message]));
  const kept = next.map((message) => {
    const before = byId.get(message.id);
    // Folded agent-turns and grouped markers nest up to 6-7 levels deep.
    return before && sameValue(before, message, 8) ? before : message;
  });
  return kept.length === previous.length && kept.every((message, index) => message === previous[index])
    ? previous
    : kept;
}

/**
 * A row the person switched off: the reasoning of a turn, or a message between agents. The timeline
 * draws it collapsed, so nothing is left out. The count of new messages still skips it, as it did
 * when the row was left out, so a switch does not change what the count says.
 */
function switchedOff(message: AgentMessage, showReasoning: boolean, showAgentMessages: boolean): boolean {
  if (message.kind === "thinking") return !showReasoning;
  return !showAgentMessages && message.exchange !== undefined;
}

export function createScrollStore(deps: ScrollStoreDeps) {
  /** The flow, once it exists: the row keys below are read when it is made. */
  let rowFlow: ChatFlow | undefined;
  const scrollFades = createScrollFades();
  const showReasoning = useShowAgentReasoning();
  const showAgentMessages = useShowAgentMessages();
  const [showScrollToLatest, setShowScrollToLatest] = createSignal(false);
  const [atHistoryBoundary, setAtHistoryBoundary] = createSignal(false);
  const [unreadDividerVisible, setUnreadDividerVisible] = createSignal(false);
  const [newMessageCount, setNewMessageCount] = createSignal(0);
  let unreadVisibilityFrame: number | undefined;
  let newMessages: NewMessageTally = { count: 0, anchorId: undefined };
  let talliedConversationIdentity: string | undefined;

  const [openRoutineRuns, setOpenRoutineRuns] = createSignal<RoutineRunOpenState>(new Map());
  // The thinking and the memory changes of a turn show in the steps above its answer. A turn with
  // no answer shows its memory changes in a row of their own.
  const answeredTurns = createMemo(
    () => new Set(deps.props.messages.flatMap((message) => (isTurnAnswer(message) ? [message.turnId] : []))),
  );
  /*
   * An event check writes a marker when it wakes the agent. The marker stays in the conversation, so
   * read state and counts see it as before, but it has no row: the agent messages of its interaction
   * carry a chip with the name of the check instead.
   */
  const shownMessages = createMemo(() =>
    deps.props.messages.filter(
      (message) =>
        message.kind !== "thinking" &&
        !(message.kind === "memory-changes" && answeredTurns().has(message.turnId)) &&
        !isEventCheckMarkerMessage(message) &&
        !silentAgentAnswer(message),
    ),
  );
  const routineRunTurns = createMemo(() => routineRunTurnMessages(deps.props.messages, shownMessages()));
  /*
   * In the agent's own chat, the agent's own activity (turns that a Motion event, a teammate, a note
   * from Atelier or a routine run started) folds into one "Agent activity" row for each burst. A
   * channel draws every turn.
   */
  const foldedTurns = createMemo(() => agentActivityTurns(deps.props.messages), { equals: foldedTurnsEqual });
  /* The keys of the folded rows that the person opened. */
  const [openAgentTurns, setOpenAgentTurns] = createSignal<ReadonlySet<string>>(new Set());
  function toggleAgentTurns(key: string): void {
    setOpenAgentTurns((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  /*
   * The messages of a routine run follow its row and open and close with it. The messages of a
   * folded run of agent turns follow its row in the same way.
   */
  const drawnMessages = createMemo(() => {
    const rows = placeRoutineRunTurns(
      summarizeRoutineRunMessages(shownMessages()),
      routineRunTurns(),
      openRoutineRuns(),
    );
    return [
      ...(deps.props.channel
        ? rows
        : foldAgentTurns(rows, {
            turns: foldedTurns(),
            open: openAgentTurns(),
            activeTurnId: deps.props.activeTurnId,
          })),
      ...deps.pendingMessages(),
    ];
  });
  /* The chip of an event check, by the id of the agent message that carries it. */
  const eventCheckOriginById = createMemo(
    () => eventCheckOrigins(deps.props.messages, { activeTurnId: deps.props.activeTurnId }),
    { equals: eventCheckOriginsEqual },
  );
  function toggleRoutineRun(marker: RoutineRunToggleMarkerModel): void {
    const key = routineRunToggleKey(marker);
    setOpenRoutineRuns((open) => new Map(open).set(key, marker.expanded !== true));
  }
  /* The exchange ids of the agent messages whose text shows under their marker. */
  const [openAgentMessages, setOpenAgentMessages] = createSignal<ReadonlySet<string>>(new Set());
  function toggleAgentMessage(messageId: string): void {
    setOpenAgentMessages((open) => {
      const next = new Set(open);
      if (!next.delete(messageId)) next.add(messageId);
      return next;
    });
  }
  /*
   * An open chat marks its messages read at once, so read state loses the first unread message.
   * The visit keeps it until the reader opens another chat. A newer unread message replaces it.
   */
  const visitUnread = createMemo<{ identity: string; messageId: string | null }>((previous) => {
    const identity = `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`;
    const messageId = deps.props.firstUnreadMessageId;
    if (previous?.identity === identity && !messageId) return previous;
    return { identity, messageId };
  });
  /*
   * The unread divider sits on the first unread row the timeline draws. A silent answer has no row,
   * so the divider moves to the next row that has one; read state keeps the stored message. A
   * message that is not loaded keeps its id, so the jump can open its page.
   */
  const unreadBoundaryMessageId = createMemo(() => {
    const firstUnreadMessageId = visitUnread().messageId;
    const start = deps.props.messages.findIndex((message) => message.id === firstUnreadMessageId);
    if (start < 0) return firstUnreadMessageId;
    const drawn = new Set(drawnMessages().map((message) => message.id));
    return deps.props.messages.slice(start).find((message) => drawn.has(message.id))?.id ?? null;
  });
  /*
   * A group of agent messages or routine runs stops at the unread divider, so the divider keeps its
   * row. With messages between agents switched off, each run is one collapsed row; nothing is removed.
   */
  const timelineMessages = createMemo<AgentMessage[]>((previous) => keepUnchangedMessages(projectTimeline(), previous));
  function projectTimeline(): AgentMessage[] {
    const group = (messages: readonly AgentMessage[]) =>
      groupRoutineRunMarkers(
        groupAgentMessageMarkers(groupSkillInstallMarkers(messages), unreadBoundaryMessageId(), {
          collapsed: !showAgentMessages(),
        }),
        unreadBoundaryMessageId(),
      );
    const state = deps.props.contextState;
    const startedAt =
      state?.agentId === deps.props.agent?.id && state?.threadId === deps.props.agent?.threadId
        ? state?.compaction?.startedAt
        : undefined;
    const messages = markOpenAgentMessages(drawnMessages(), openAgentMessages());
    const boundary =
      startedAt === undefined
        ? -1
        : messages.findIndex((message) => message.createdAt && Date.parse(message.createdAt) > startedAt);
    const rows =
      boundary < 0 ? group(messages) : [...group(messages.slice(0, boundary)), ...group(messages.slice(boundary))];
    return expandRoutineRunGroups(rows, messages, routineRunTurns(), openRoutineRuns());
  }
  /* A row finds its message by id, so a row keeps its message when rows are added above it. */
  const timelineIndexById = createMemo(
    () => new Map<string, number>(timelineMessages().map((message, index) => [message.id, index])),
  );
  /*
   * The ids of the rows, in order: the timeline draws one row per id, so a row stays the same element
   * while its message changes, such as a reply that streams.
   */
  const timelineRowKeys = createMemo<readonly string[]>((previous) => {
    const keys = timelineMessages().map((message) => message.id);
    if (previous && previous.length === keys.length && previous.every((key, index) => key === keys[index]))
      return previous;
    // The rows change before they are drawn: take the reader's place now, so the flow keeps it.
    rowFlow?.notePlace();
    return keys;
  });
  /*
   * The rows are in the normal flow of the page, so a row can never be drawn over another; a long
   * chat draws only the rows around the view. See `createChatFlow`.
   */
  const messageFlow = createChatFlow({
    following: deps.sticky.getStickToLatest,
    keys: timelineRowKeys,
    drawAll: deps.drawAll,
  });
  rowFlow = messageFlow;
  /*
   * Every row anchors the count, but only some rows add to it. A message of the agent's own activity
   * does not add to it, as it does not add to the unread count.
   */
  const timelineRows = createMemo(() =>
    deps.props.messages.map((message) => ({
      id: message.id,
      countable:
        countableTimelineMessage(message) &&
        !switchedOff(message, showReasoning(), showAgentMessages()) &&
        !(!deps.props.channel && isBackgroundRow(message, foldedTurns())),
    })),
  );

  function clearNewMessages(): void {
    newMessages = anchorNewMessages(timelineRows());
    setNewMessageCount(0);
  }

  /*
   * The count owns its identity guard instead of leaning on the effect that follows the bottom:
   * that one is created later, so on a thread switch this would run first and carry the count of
   * the thread the reader left into the thread they opened.
   */
  createEffect(
    () => {
      const rows = timelineRows();
      return {
        identity: `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`,
        rows,
        length: rows.length,
        lastId: rows.at(-1)?.id,
      };
    },
    ({ identity, rows }) => {
      if (identity !== talliedConversationIdentity) {
        talliedConversationIdentity = identity;
        newMessages = anchorNewMessages(rows);
        setNewMessageCount(0);
        return;
      }
      newMessages = tallyNewMessages(newMessages, rows, deps.sticky.getStickToLatest());
      setNewMessageCount(newMessages.count);
    },
  );

  createEffect(
    () =>
      deps.props.loaded &&
      (timelineMessages().length === 0 || atHistoryBoundary()) &&
      deps.props.hasOlder &&
      !deps.props.loadingOlder &&
      !deps.props.olderError,
    (needsOlderPage) => {
      if (needsOlderPage) deps.props.onLoadOlder?.();
    },
  );

  function updateHistoryBoundary(element = deps.elements.scrollElement()): void {
    setAtHistoryBoundary(chatHistoryBoundaryReached(element));
  }

  function updateScrollFade(element = deps.elements.scrollElement()) {
    if (!element) return;
    scrollFades.measure();
    updateHistoryBoundary(element);
    const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
    setShowScrollToLatest(remaining > 80);
    if (remaining <= 80) clearNewMessages();
  }

  function updateUnreadDividerVisibility(): void {
    const scrollElement = deps.elements.scrollElement();
    const unreadMessagesDivider = deps.elements.unreadMessagesDivider();
    setUnreadDividerVisible(
      Boolean(
        deps.sticky.getCurrentUnreadCount() > 0 &&
          scrollElement &&
          unreadMessagesDivider &&
          unreadMessagesDividerIsVisible(scrollElement, unreadMessagesDivider),
      ),
    );
  }

  function scheduleUnreadDividerVisibilityUpdate(): void {
    if (unreadVisibilityFrame !== undefined) cancelAnimationFrame(unreadVisibilityFrame);
    unreadVisibilityFrame = requestAnimationFrame(() => {
      unreadVisibilityFrame = undefined;
      updateUnreadDividerVisibility();
    });
  }

  onCleanup(() => {
    if (unreadVisibilityFrame !== undefined) cancelAnimationFrame(unreadVisibilityFrame);
    unreadVisibilityFrame = undefined;
  });

  async function markUnreadMessages(): Promise<void> {
    if (deps.markingRead()) return;
    const agentId = conversationOwnerId(deps.props);
    const target = agentId ? { agentId, serverId: deps.props.server?.id ?? "local" } : undefined;
    deps.setMarkingRead(true);
    deps.setComposerError(null, target);
    try {
      await deps.props.onMarkRead();
    } catch (error) {
      deps.setComposerError(currentText().errorMessage(error, currentText().t("chat.unread.markReadFailed")), target);
    } finally {
      deps.setMarkingRead(false);
    }
  }

  /** Expands any collapsed fold or grouped marker containing `messageId`. Returns true when state changed. */
  function expandMessage(messageId: string): boolean {
    let changed = false;
    const rows = untrack(timelineMessages);
    const turns = untrack(routineRunTurns);
    for (const row of rows) {
      if (row.agentTurns && !row.agentTurns.expanded && row.agentTurns.messageIds.includes(messageId)) {
        toggleAgentTurns(row.agentTurns.key);
        changed = true;
      }
      const marker = row.actionMarker;
      if (marker?.kind === "routine-run-group" && marker.expanded !== true) {
        if (
          marker.runs.some(
            (run) => run.id === messageId || turns.get(run.marker.runId)?.some((message) => message.id === messageId),
          )
        ) {
          toggleRoutineRun(marker);
          changed = true;
        }
      } else if (marker?.kind === "routine-run" && marker.expanded !== true) {
        if (row.id === messageId || turns.get(marker.runId)?.some((message) => message.id === messageId)) {
          toggleRoutineRun(marker);
          changed = true;
        }
      } else if (marker?.kind === "agent-message-group") {
        for (const item of marker.messages) {
          if (item.id === messageId && item.marker.expanded === false) {
            toggleAgentMessage(item.marker.messageId);
            changed = true;
          }
        }
      } else if (marker?.kind === "agent-message" && row.id === messageId && marker.expanded === false) {
        toggleAgentMessage(marker.messageId);
        changed = true;
      }
    }
    return changed;
  }

  async function jumpToUnreadMessages(): Promise<void> {
    if (!deps.elements.scrollElement()) return;
    let unreadMessagesDivider = deps.elements.unreadMessagesDivider();
    const unreadBoundary = unreadBoundaryMessageId();
    if (!unreadBoundary) {
      // Every unread row is a silent answer: there is no row to scroll to, only read state to move.
      if (deps.props.firstUnreadMessageId) await markUnreadMessages();
      return;
    }
    if (!unreadMessagesDivider && deps.props.onOpenSearchMessage) {
      await deps.props.onOpenSearchMessage(unreadBoundary);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      unreadMessagesDivider = deps.elements.unreadMessagesDivider();
    }
    if (!unreadMessagesDivider) {
      const index = timelineIndexById().get(unreadBoundary);
      if (index !== undefined) {
        deps.sticky.setStickToLatest(false);
        messageFlow.scrollToIndex(index);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        unreadMessagesDivider = deps.elements.unreadMessagesDivider();
      }
    }
    const scrollElement = deps.elements.scrollElement();
    if (!scrollElement || !unreadMessagesDivider) return;
    const divider = unreadMessagesDivider;
    const firstUnreadMessage = divider.nextElementSibling instanceof HTMLElement ? divider.nextElementSibling : divider;
    deps.sticky.setStickToLatest(false);
    scrollToUnreadBoundary(scrollElement, firstUnreadMessage);
    await markUnreadMessages();
    requestAnimationFrame(() => {
      const currentScrollElement = deps.elements.scrollElement();
      if (!currentScrollElement) return;
      const settledBoundary = divider.isConnected ? divider : firstUnreadMessage;
      if (settledBoundary.isConnected) {
        scrollToUnreadBoundary(currentScrollElement, settledBoundary);
      }
    });
  }

  async function jumpToLatestMessage(): Promise<void> {
    const scrollElement = deps.elements.scrollElement();
    if (!scrollElement) return;
    deps.sticky.setStickToLatest(true);
    // A smooth scroll fires no scroll event in a test environment, so the count clears here too.
    clearNewMessages();
    if (deps.props.discontinuous) {
      await deps.props.onLoadLatest?.();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    scrollToLatestMessage(scrollElement);
  }

  return {
    scrollFades,
    showScrollToLatest,
    setShowScrollToLatest,
    unreadDividerVisible,
    setUnreadDividerVisible,
    newMessageCount,
    clearNewMessages,
    messageFlow,
    timelineRowKeys,
    timelineMessages,
    toggleRoutineRun,
    toggleAgentMessage,
    toggleAgentTurns,
    expandMessage,
    timelineIndexById,
    eventCheckOriginById,
    unreadBoundaryMessageId,
    updateScrollFade,
    updateUnreadDividerVisibility,
    scheduleUnreadDividerVisibilityUpdate,
    markUnreadMessages,
    jumpToUnreadMessages,
    jumpToLatestMessage,
  };
}
