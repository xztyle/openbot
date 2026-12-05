import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { AnchoredEndSpaceConfig } from "@legendapp/list/react-native";
import { expandAttachmentReferences, withoutAttachmentReferences } from "@openbot/contracts/attachment-references";
import { expandChatTagReferences } from "@openbot/contracts/chat-tag-references";
import type { AttachmentSummary, BrowserTakeoverRequest } from "@openbot/contracts/ipc";
import { markdownPlainText } from "@openbot/contracts/markdown-preview-text";
import type { AgentActivitySource } from "@openbot/contracts/owner-conversation";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { createWorkspaceLinkUrl } from "@openbot/team-client/workspace-location";
import * as Clipboard from "expo-clipboard";
import { useIsFocused } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import type { LucideIcon } from "lucide-react-native";
import Activity from "lucide-react-native/icons/activity";
import Bookmark from "lucide-react-native/icons/bookmark";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import CalendarPlus from "lucide-react-native/icons/calendar-plus";
import CalendarX2 from "lucide-react-native/icons/calendar-x-2";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CirclePause from "lucide-react-native/icons/circle-pause";
import CircleX from "lucide-react-native/icons/circle-x";
import Clock3 from "lucide-react-native/icons/clock-3";
import CornerUpRight from "lucide-react-native/icons/corner-up-right";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Link2 from "lucide-react-native/icons/link-2";
import LoaderCircle from "lucide-react-native/icons/loader-circle";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import Pin from "lucide-react-native/icons/pin";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import {
  type ComponentProps,
  createContext,
  memo,
  type PropsWithChildren,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AccessibilityInfo,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Pressable,
  type StyleProp,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewInstance,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  FadeInDown,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useCSSVariable, useUniwind } from "uniwind";
import { resolveAtelierAgentHue } from "@/features/agents/components/atelier-face";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { ChannelReactionsRow } from "@/features/channels/components/channel-reactions-row";
import { ChannelStepTrail } from "@/features/channels/components/channel-step-trail";
import { ChatActivityRow, type ChatActivitySpec } from "@/features/chat/components/chat-activity-row";
import { type ApprovalDecision, approvalTitle, ChatApprovalCard } from "@/features/chat/components/chat-approval-card";
import {
  ChatExchangeGroup,
  ChatExchangeMarker,
  ExchangeDetailModal,
} from "@/features/chat/components/chat-exchange-marker";
import { ChatMarkdown } from "@/features/chat/components/chat-markdown";
import { ChatPlan } from "@/features/chat/components/chat-plan";
import { ChatQuestionPrompt } from "@/features/chat/components/chat-question-prompt";
import { useActivityPresence } from "@/features/chat/components/use-activity-presence";
import { CHAT_ROW_GAP, type ChatMotion } from "@/features/chat/components/use-chat-motion";
import { useMessageArrivals } from "@/features/chat/components/use-message-arrivals";
import type { QuestionPromptController } from "@/features/chat/components/use-question-prompt";
import {
  type BackgroundFoldMessage,
  type ChatBubbleMessage,
  type ChatMessage,
  chatRowIndex,
  type DayDividerMessage,
  type ExchangeGroup,
  type ExchangeMarker,
  expandBackgroundFolds,
  groupExchangeMarkers,
  indexChatMessages,
  type RoutineMarkerEvent,
  type UnreadDividerMessage,
  withUnreadDivider,
} from "@/features/chat/model/chat-messages";
import { useRemoteChatContent } from "@/features/servers/model/use-remote-chat-content";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useAgentColorMessages } from "@/features/settings/model/message-color";
import { stopReadAloud } from "@/features/voice/model/message-reading";
import { useConnectionAppearance } from "@/features/workspace/components/use-connection-appearance";
import type { MobileAgent } from "@/features/workspace/context/mobile-workspace-context";
import { agentActivityMood, type MobileAgentActivity } from "@/features/workspace/model/agent-activity";
import type { PendingApproval } from "@/features/workspace/model/pending-approvals";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { openAgentChat, pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useMotionPreference, useReducedMotion } from "@/shared/lib/motion";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import type { ChatTarget } from "../model/chat-target";
import { parseMentionDraft } from "../model/composer-mentions";
import { nativeTextSelection } from "../model/native-text-selection";
import { isStreamingReply } from "../model/reply-reveal";
import { uploadProgressAt } from "../model/upload-progress";
import { type AttachmentTint, ChatAttachmentView } from "./chat-attachment";
import { ChatAgentNoteRow, ChatCondensedNote } from "./chat-condensed-note";
import { NoticeRow, PlanStoppedNotice } from "./chat-event-rows";
import { ChatImageGallery } from "./chat-image-gallery";
import { ChatImageGeneration, imageGenerationStatus } from "./chat-image-generation";
import { ChatImageViewerProvider, isViewableImage } from "./chat-image-viewer";
import { ChatMessageActions } from "./chat-message-actions";
import { ChatMessageGesture } from "./chat-message-gesture";
import { ChatOutboxStatus, OutboxMessageMenu, type OutboxRowStatus } from "./chat-outbox-status";
import { ChatPortfolioCard } from "./chat-portfolio-card";
import { ChatProgressFold } from "./chat-progress-fold";
import { ChatSelectableText } from "./chat-selectable-text";
import { ChatSubagentsCard } from "./chat-subagents-card";
import { ChatSystemMarkerRow } from "./chat-system-marker";
import { ChatThreadReplies } from "./chat-thread-replies";
import { McpSignInChatCard } from "./mcp-sign-in-chat-card";
import { UiBlockPrompt } from "./ui-blocks/ui-block-prompt";
import { HistoryShownContext } from "./use-history-shown";
import { useReplyHaptics } from "./use-reply-haptics";

export interface ChannelMessageHandlers {
  onToggleReaction?: (message: ChatBubbleMessage, emoji: string) => void;
  onEditMessage?: (message: ChatBubbleMessage) => void;
  onDeleteMessage?: (message: ChatBubbleMessage) => void;
  canDeleteAny?: boolean;
  onMarkUnread?: (message: ChatBubbleMessage) => void;
  onTogglePin?: (message: ChatBubbleMessage) => void;
  onToggleSave?: (message: ChatBubbleMessage) => void;
  onToggleFollowThread?: (message: ChatBubbleMessage) => void;
  onCopyLink?: (message: ChatBubbleMessage) => void;
  onOpenThreadRoot?: (threadRootId: string) => void;
  savedMessageIds?: ReadonlySet<string>;
  followedThreadIds?: ReadonlySet<string>;
  isDirectConversation?: boolean;
  showSteps?: boolean;
}

/** The most movement and time of a touch that ends the selection: more is a scroll or a hold. */
const TAP_SLOP = 10;
const TAP_DURATION_MS = 400;
/** The selection handles stand this far out of the row of the selected message. */
const HANDLE_MARGIN = 24;

/** A row of the list. Thinking steps show in the activity row instead. */
type VisibleMessage = Exclude<ChatMessage, { kind: "thinking" }> | ExchangeGroup;
const NO_ROWS: VisibleMessage[] = [];
const NO_AGENTS: readonly MobileAgent[] = [];
/**
 * While the chat opens, the list renders only the latest rows, which the reader sees
 * first. The older rows come when the chat is in place, above the rows on screen.
 */
const OPENING_ROWS = 8;
/** The opening rows reach back to the latest user message when it is this near the end. */
const OPENING_ROWS_TO_USER = 12;
const ROW_STYLE = { paddingBottom: CHAT_ROW_GAP };
const LIST_STYLE = { flex: 1 };
/** The side padding of the list. */
const LIST_PADDING = 16;
/** A user's message is at most this part of the list width, as `max-w-[88%]` on its row. */
const USER_BUBBLE_WIDTH = 0.88;
/** Completed agent replies beyond either threshold start collapsed with Show more / Show less. */
const LONG_MESSAGE_CHAR_THRESHOLD = 1_800;
const LONG_MESSAGE_LINE_THRESHOLD = 28;
const LONG_MESSAGE_PREVIEW_CHARS = 1_400;
const LONG_MESSAGE_PREVIEW_LINES = 24;
const LONG_MESSAGE_COLLAPSED_MAX_HEIGHT = 360;
/** Persists reader expand/collapse choices across scroll and revisits during the session. */
const expandedLongMessageIds = new Set<string>();
const expandedBackgroundFoldIds = new Set<string>();

function isLongMessageBody(text: string): boolean {
  if (text.length > LONG_MESSAGE_CHAR_THRESHOLD) return true;
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) {
      lines += 1;
      if (lines > LONG_MESSAGE_LINE_THRESHOLD) return true;
    }
  }
  return false;
}

/** Slices a collapsed long reply before markdown parsing so offscreen content is not parsed until expanded. */
function previewLongBody(text: string): string {
  const limit = Math.min(text.length, LONG_MESSAGE_PREVIEW_CHARS);
  let lines = 1;
  let cut = limit;
  for (let index = 0; index < limit; index += 1) {
    if (text.charCodeAt(index) === 10) {
      lines += 1;
      if (lines > LONG_MESSAGE_PREVIEW_LINES) {
        cut = index;
        break;
      }
    }
  }
  if (cut === LONG_MESSAGE_PREVIEW_CHARS && cut < text.length) {
    const lastSpace = text.lastIndexOf(" ", cut);
    const lastNewline = text.lastIndexOf("\n", cut);
    const boundary = Math.max(lastSpace, lastNewline);
    if (boundary > 1_000) cut = boundary;
  }
  // Never split a UTF-16 surrogate pair when slicing at a character boundary.
  if (cut > 0 && cut < text.length) {
    const lead = text.charCodeAt(cut - 1);
    const trail = text.charCodeAt(cut);
    if (lead >= 0xd800 && lead <= 0xdbff && trail >= 0xdc00 && trail <= 0xdfff) {
      cut -= 1;
    }
  }
  const slice = text.slice(0, cut);
  let openFence: { char: "`" | "~"; length: number } | null = null;
  let inMathBlock = false;
  for (const line of slice.split("\n")) {
    const trimmed = line.replace(/^ {0,3}/u, "");
    if (openFence) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})\s*$/u);
      if (closeMatch?.[1] && closeMatch[1][0] === openFence.char && closeMatch[1].length >= openFence.length) {
        openFence = null;
      }
      continue;
    }
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/u);
    if (fenceMatch?.[1]) {
      const char = fenceMatch[1][0] === "~" ? "~" : "`";
      const rest = trimmed.slice(fenceMatch[1].length);
      if (char === "~" || !rest.includes("`")) {
        openFence = { char, length: fenceMatch[1].length };
        continue;
      }
    }
    if (trimmed.startsWith("$$")) {
      if (/^\$\$\s*$/u.test(trimmed) || !trimmed.slice(2).includes("$$")) {
        inMathBlock = !inMathBlock;
      }
    } else if (inMathBlock && /\$\$\s*$/u.test(trimmed)) {
      inMathBlock = false;
    }
  }
  if (openFence) return `${slice}\n${openFence.char.repeat(openFence.length)}`;
  if (inMathBlock) return `${slice}\n$$`;
  return slice;
}

/** The list keeps the sizes it measured by message, so rows that stay keep their place when the data changes. */
function rowKey(message: VisibleMessage): string {
  return message.id;
}
/** The size of a user bubble, an agent reply and a marker line differ a lot, so each kind has its own average. */
function rowType(message: VisibleMessage): string {
  return message.kind === "message" ? message.author : message.kind;
}
// A typical row of a mixed chat: a short reply with its action row. It decides how many rows the
// list prepares before it has measured any.
const ESTIMATED_ROW_SIZE = 150;
// Start with a smaller draw window on initial mount so LegendList does not mount offscreen markdown
// trees synchronously during the open transition, then widen slightly for smooth scrolling.
const INITIAL_DRAW_SCREENS = 0.5;
const DRAW_SCREENS = 0.6;
// A scroll faster than about a screen per half second marks the list "light". A row that mounts then
// keeps the space of its previews and media, and draws them when the list slows down. The
// default threshold is three times faster, so an ordinary quick scroll rendered every row in full.
const ADAPTIVE_RENDER = { enterVelocity: 1.5, exitVelocity: 0.5 };
// Older messages that a page adds at the top, and rows that change size above the visible rows, do
// not move the messages that the reader sees.
const KEEP_VISIBLE_POSITION = { data: true, size: true };
const FOLLOW_END = { animated: false, on: { dataChange: true, itemLayout: true, footerLayout: true, layout: true } };

const STARTER_OPTIONS = [
  { id: "plan", label: "mobile.chat.starter.planLabel", detail: "mobile.chat.starter.planDetail" },
  { id: "research", label: "mobile.chat.starter.researchLabel", detail: "mobile.chat.starter.researchDetail" },
  { id: "solve", label: "mobile.chat.starter.solveLabel", detail: "mobile.chat.starter.solveDetail" },
] as const satisfies readonly { id: string; label: MobileTextKey; detail: MobileTextKey }[];

const USER_MESSAGE_ENTRANCE = FadeInDown.duration(240)
  .easing(Easing.bezier(0.23, 1, 0.32, 1))
  .withInitialValues({ opacity: 0, transform: [{ translateY: 12 }] })
  .reduceMotion(ReduceMotion.System);
const REPLY_SIZE = { duration: 180, easing: Easing.bezier(0.23, 1, 0.32, 1), reduceMotion: ReduceMotion.System };
// The pill takes over from the activity row, so it fades rather than grows from nothing: its first
// measurement is already the size of the first revealed word.
const REPLY_APPEAR = { duration: 220, easing: Easing.bezier(0.23, 1, 0.32, 1), reduceMotion: ReduceMotion.Never };

function AnimatedAgentBackground({
  collapsed,
  sized,
  layoutListenerRef,
}: {
  collapsed: boolean;
  sized: boolean;
  layoutListenerRef: { current: ((width: number, height: number) => void) | null };
}) {
  const size = useSharedValue({ width: 0, height: 0, measured: false });
  const shown = useSharedValue(collapsed ? 0 : 1);
  useLayoutEffect(() => {
    if (!sized) {
      layoutListenerRef.current = null;
      return;
    }
    layoutListenerRef.current = (width, height) => {
      const previous = size.get();
      size.set({
        width,
        height,
        measured: previous.measured || previous.width > 0,
      });
    };
    return () => {
      layoutListenerRef.current = null;
    };
  }, [sized, size, layoutListenerRef]);
  useEffect(() => {
    shown.set(collapsed ? 0 : withTiming(1, REPLY_APPEAR));
  }, [collapsed, shown]);
  const background = useAnimatedStyle(() => {
    if (!sized) return { opacity: shown.get() };
    const { width, height, measured } = size.get();
    // The first measurement is adopted without motion; only later growth during streaming animates.
    return {
      opacity: shown.get(),
      width: measured ? withTiming(width, REPLY_SIZE) : width,
      height: measured ? withTiming(height, REPLY_SIZE) : height,
    };
  });
  return (
    <Animated.View
      // A new view when the setting changes, so a filled background keeps no animated size.
      key={sized ? "sized" : "filled"}
      pointerEvents="none"
      className="absolute left-0 top-0 rounded-[30px] bg-control/60"
      style={[{ borderCurve: "circular" }, sized ? null : StyleSheet.absoluteFill, background]}
    />
  );
}

const ChatBubble = memo(function ChatBubble({
  children,
  agent,
  collapsed = false,
  animateSize,
  animatedBackgroundStyle,
  className,
  style,
}: PropsWithChildren<{
  agent: boolean;
  collapsed?: boolean;
  /** True only while an agent reply actively streams or reveals; completed historical bubbles use a plain View. */
  animateSize: boolean;
  /** Reanimated style for agent-colored user bubbles when active. */
  animatedBackgroundStyle?: ComponentProps<typeof Animated.View>["style"];
  className: string;
  style: StyleProp<ViewStyle>;
}>) {
  const layoutListenerRef = useRef<((width: number, height: number) => void) | null>(null);
  const handleLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    layoutListenerRef.current?.(nativeEvent.layout.width, nativeEvent.layout.height);
  }, []);
  if (agent) {
    const showAnimatedBackground = animateSize || collapsed;
    // An animated size needs a layout event in JS for each new size. Android sends them late enough
    // that the background trails the text, so there, as with the animation off, the background fills
    // the bubble in the same layout pass as the text.
    const sized = animateSize && !isAndroid;
    // Keep one stable outer View so toggling animateSize or collapsed never unmounts ChatMarkdown.
    return (
      <View
        className={showAnimatedBackground ? className : `${className} bg-control/60`}
        style={style}
        onLayout={sized ? handleLayout : undefined}
      >
        {/* Only the childless background resizes. The list measures the actual
            content once, without a layout animation moving its native anchor. */}
        {showAnimatedBackground ? (
          <AnimatedAgentBackground collapsed={collapsed} sized={sized} layoutListenerRef={layoutListenerRef} />
        ) : null}
        {children}
      </View>
    );
  }
  if (animatedBackgroundStyle) {
    return (
      <Animated.View className={className} style={[style, animatedBackgroundStyle]}>
        {children}
      </Animated.View>
    );
  }
  return (
    <View className={className} style={style}>
      {children}
    </View>
  );
});

interface ChatMessageListProps {
  target: ChatTarget;
  /** False while the chat opens on Android: the list has only its latest rows until the chat is in place. */
  rowsShown: boolean;
  /** Something covers the list, such as the voice mode, so screen readers skip it. */
  accessibilityHidden?: boolean;
  activity?: MobileAgentActivity;
  /** The activity of each member agent that works in a channel. An agent chat has only `activity`. */
  activities?: MobileAgentActivity[];
  agents: MobileAgent[];
  motion: ChatMotion;
  sending: boolean;
  /** The host accepted the sent message, and its turn does not show yet. */
  awaitingTurn: boolean;
  keyboardOffset: number;
  canSend: boolean;
  online: boolean;
  appActive: boolean;
  activeTurnId: string | null;
  questionForm?: QuestionPromptController;
  /** Opens the form of an open question, in a channel where several agents can ask. */
  onSelectQuestion?: (messageId: string) => void;
  /** Rows under the activity, such as the tasks that the agent works on. */
  activityAccessory?: ReactNode;
  /** The approvals that this chat's agents wait on, shown below the activity as on the desktop. */
  approvals?: readonly PendingApproval[];
  /** The browser requests that this chat's agents wait on. The phone shows them above the composer. */
  browserRequests?: readonly BrowserTakeoverRequest[];
  serverName?: string;
  onRespondApproval?: (approval: PendingApproval, decision: ApprovalDecision) => Promise<void>;
  fieldBackground: ViewStyle["backgroundColor"];
  foreground: ViewStyle["backgroundColor"];
  historyState: "ready" | "connecting" | "waiting" | "loading" | "error";
  messages: ChatMessage[];
  messageAliases: ReadonlyMap<string, string>;
  referenceMessages: ChatMessage[];
  hasOlder: boolean;
  olderLoading: boolean;
  olderError: boolean;
  onLoadOlder: () => void;
  muted: ViewStyle["backgroundColor"];
  raised: ViewStyle["backgroundColor"];
  showStarter: boolean;
  topInset: number;
  onDismissStarter: () => void;
  onSelectStarter: (value: string) => void;
  /** Sends a message from an inline chat card, such as MCP sign-in Continue. */
  onSendMessage?: (text: string) => void;
  onRetryHistory: () => void;
  onReply?: (message: ChatBubbleMessage) => void;
  /** Opens the thread of a channel message that has replies. */
  onOpenThread?: (message: ChatBubbleMessage) => void;
  /** Sets the reader's reaction on a message. `null` removes it. */
  onReact?: (message: ChatBubbleMessage, emoji: string | null) => Promise<void>;
  /** The message whose text the reader selects in its bubble. */
  selectingMessageId?: string | null;
  onSelectText?: (message: ChatBubbleMessage) => void;
  /** The selected part of the message text, or an empty string. */
  onSelectionChange?: (selected: string) => void;
  /** Native text views report the text selected in a message, or an empty string at its end. */
  onNativeSelection?: (message: ChatBubbleMessage, selected: string) => void;
  /** A tap outside the selected text ends the selection. */
  onDismissSelection?: () => void;
  /** The message whose files are uploading, how many finished, and how to stop the rest. */
  upload?: {
    messageId: string;
    completed: number;
    /** The sent fraction of file number `completed`, from 0 to 1. */
    current: number;
    cancelling: boolean;
    cancel: () => void;
  } | null;
  /** The messages of this chat that wait on the phone or failed, by row id. */
  outboxStatuses?: ReadonlyMap<string, OutboxRowStatus>;
  /** A message from search. The chat opens at its row. */
  focusMessageId?: string | null;
  onFocusPlaced?: () => void;
  /** First unread message ID captured when opening a chat with unread messages. */
  firstUnreadMessageId?: string | null;
  /** Number of unread messages from `firstUnreadMessageId` onward, when known. */
  unreadCount?: number;
  /** Channel-specific message actions (reactions, edit, delete, pin, save, mark unread, copy link, steps). */
  channelActions?: ChannelMessageHandlers;
}

type ChatUpload = NonNullable<ChatMessageListProps["upload"]>;

/**
 * The inputs every row shares. The list keeps this object stable while a reply streams, so a
 * streamed chunk re-renders only the row whose message changed.
 */
interface MessageRowShared {
  agents: MobileAgent[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  serverId: string;
  remoteContent: boolean;
  channelId: string | undefined;
  isThread: boolean;
  isDirectConversation: boolean;
  showChannelSteps: boolean;
  agentId: string | undefined;
  askerName: string | undefined;
  isChannel: boolean;
  canSend: boolean;
  accentColor: string;
  accentTextColor: string;
  muted: ViewStyle["backgroundColor"];
  themeMuted: string;
  foreground: ViewStyle["backgroundColor"];
  userForeground: string;
  /** Unset when the user's messages do not use the agent color. */
  userBubbleStyle: ComponentProps<typeof Animated.View>["style"] | undefined;
  /** The agent color for the controls of an attachment, unset with the same setting. */
  attachmentTint: AttachmentTint | undefined;
  firstMessageStyle: ComponentProps<typeof Animated.View>["style"];
  /** Arriving replies animate: the screen is focused, online, active, and shows the response. */
  animationActive: boolean;
  /** Arriving replies also play back word by word: motion and screen reader settings allow it. */
  playbackActive: boolean;
  /** Replies animate as they arrive: Settings and reduced motion allow it. */
  textReveal: boolean;
  replySession: { progress: Map<string, number>; revealed: Set<string> };
  markRevealed: (id: string) => void;
  replyHaptics: ReturnType<typeof useReplyHaptics>;
  canReply: boolean;
  canOpenThread: boolean;
  canReact: boolean;
  canChannelReact: boolean;
  canEditMessage: boolean;
  canDeleteMessage: boolean;
  canDeleteAnyMessage: boolean;
  canMarkUnread: boolean;
  canTogglePin: boolean;
  canToggleSave: boolean;
  canToggleFollowThread: boolean;
  canCopyLink: boolean;
  canOpenThreadRoot: boolean;
  canSelectText: boolean;
  canSelectQuestion: boolean;
  canSendMessage: boolean;
  /** The width inside the list padding. The iOS menu of a queued message does not limit its width. */
  listWidth: number;
  actions: {
    reply: (message: ChatBubbleMessage) => void;
    openThread: (message: ChatBubbleMessage) => void;
    selectQuestion: (messageId: string) => void;
    sendMessage: (text: string) => void;
    react: (message: ChatBubbleMessage, emoji: string | null) => Promise<void>;
    channelReact: (message: ChatBubbleMessage, emoji: string) => void;
    editMessage: (message: ChatBubbleMessage) => void;
    deleteMessage: (message: ChatBubbleMessage) => void;
    markUnread: (message: ChatBubbleMessage) => void;
    togglePin: (message: ChatBubbleMessage) => void;
    toggleSave: (message: ChatBubbleMessage) => void;
    toggleFollowThread: (message: ChatBubbleMessage) => void;
    copyLink: (message: ChatBubbleMessage) => void;
    copyAgentMessageLink: (message: ChatBubbleMessage) => void;
    openThreadRoot: (threadRootId: string) => void;
    jumpToMessage: (messageId: string) => void;
    openExchangeDetail: (message: ExchangeMarker) => void;
    toggleBackgroundFold: (foldKey: string) => void;
    selectText: (message: ChatBubbleMessage) => void;
    selectionChange: (selected: string) => void;
    nativeSelection: (message: ChatBubbleMessage, selected: string) => void;
    /** The row of the selected message. A tap outside it ends the selection. */
    selectionArea: (view: ViewInstance | null) => void;
  };
}

const ROUTINE_MARKER_ICONS: Record<RoutineMarkerEvent, LucideIcon> = {
  created: CalendarPlus,
  updated: CalendarClock,
  deleted: CalendarX2,
  queued: Clock3,
  running: LoaderCircle,
  "needs-attention": TriangleAlert,
  succeeded: CircleCheck,
  failed: CircleX,
  interrupted: CirclePause,
  cancelled: CirclePause,
};

function RoutineMarkerRow({
  message,
  muted,
  agentId,
  channelId,
  serverId,
}: {
  message: Extract<ChatMessage, { kind: "routine" }>;
  muted: ViewStyle["backgroundColor"];
  agentId?: string;
  channelId?: string;
  serverId: string;
}) {
  const { t } = useText();
  const [success, danger] = useCSSVariable(["--openbot-success-text", "--openbot-danger-text"]);
  const Icon = ROUTINE_MARKER_ICONS[message.event];
  const color =
    message.event === "succeeded"
      ? String(success)
      : message.event === "failed" || message.event === "needs-attention"
        ? String(danger)
        : String(muted);
  const label = `${t(message.label)}, ${message.routineName}`;
  const content = (
    <>
      <Icon size={16} color={color} strokeWidth={1.75} />
      <Typography.Paragraph type="body-sm" style={{ color: muted }}>
        {t(message.label)}
      </Typography.Paragraph>
      <Typography.Paragraph type="body-sm" className="font-medium" style={{ color: muted }}>
        {message.routineName}
      </Typography.Paragraph>
    </>
  );
  if (agentId) {
    return (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={label}
        hitSlop={6}
        onPress={() => {
          void haptics.selection();
          pushGuarded({ pathname: "/agent-info/[agentId]/routines", params: { agentId, serverId } });
        }}
        className="flex-row flex-wrap items-center justify-center gap-1.5 py-2"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        {content}
      </Pressable>
    );
  }
  if (channelId) {
    return (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={label}
        hitSlop={6}
        onPress={() => {
          void haptics.selection();
          pushGuarded({ pathname: "/channel-info/[channelId]/routines", params: { channelId, serverId } });
        }}
        className="flex-row flex-wrap items-center justify-center gap-1.5 py-2"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View accessible accessibilityLabel={label} className="flex-row flex-wrap items-center justify-center gap-1.5 py-2">
      {content}
    </View>
  );
}

/** Where a new chat started, as the desktop divider shows it. The agent does not see the messages above. */
function ContextResetMarkerRow({ muted }: { muted: ViewStyle["backgroundColor"] }) {
  const { t } = useText();
  return (
    <View accessible className="flex-row items-center gap-3 py-2">
      <View className="h-px flex-1" style={{ backgroundColor: muted, opacity: 0.35 }} />
      <Typography.Paragraph type="body-sm" style={{ color: muted }}>
        {t("mobile.chat.contextReset")}
      </Typography.Paragraph>
      <View className="h-px flex-1" style={{ backgroundColor: muted, opacity: 0.35 }} />
    </View>
  );
}

function sameLocalCalendarDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** Centered muted date pill with hairlines between messages on different local calendar days. */
function DayDividerRow({ message, muted }: { message: DayDividerMessage; muted: ViewStyle["backgroundColor"] }) {
  const { t, format } = useText();
  const label = useMemo(() => {
    const now = new Date();
    const day = new Date(message.timestamp);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameLocalCalendarDay(day, now)) return t("workspace.day.today");
    if (sameLocalCalendarDay(day, yesterday)) return t("workspace.day.yesterday");
    const sameYear = day.getFullYear() === now.getFullYear();
    return format.date(day, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    });
  }, [format, message.timestamp, t]);

  return (
    <View accessible accessibilityRole="header" accessibilityLabel={label} className="flex-row items-center gap-3 py-2">
      <View className="h-px flex-1" style={{ backgroundColor: muted, opacity: 0.25 }} />
      <View className="rounded-full bg-control/50 px-3 py-0.5">
        <Typography.Paragraph type="body-xs" className="font-medium" style={{ color: muted }}>
          {label}
        </Typography.Paragraph>
      </View>
      <View className="h-px flex-1" style={{ backgroundColor: muted, opacity: 0.25 }} />
    </View>
  );
}

/** Accent hairline rendered above the first unread message when opening an unread chat. */
function UnreadDividerRow({
  message,
  accentColor,
  accentTextColor,
}: {
  message: UnreadDividerMessage;
  accentColor: string;
  accentTextColor: string;
}) {
  const { t } = useText();
  const label =
    message.count && message.count > 0
      ? t("workspace.app.channel.newMessages", { count: message.count })
      : t("workspace.divider.new");
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={label} className="flex-row items-center gap-3 py-2">
      <View className="h-px flex-1" style={{ backgroundColor: accentColor, opacity: 0.55 }} />
      <View
        className="rounded-full border px-3 py-0.5"
        style={{ backgroundColor: `${accentColor}1f`, borderColor: `${accentColor}4d` }}
      >
        <Typography.Paragraph type="body-xs" className="font-semibold" style={{ color: accentTextColor }}>
          {label}
        </Typography.Paragraph>
      </View>
      <View className="h-px flex-1" style={{ backgroundColor: accentColor, opacity: 0.55 }} />
    </View>
  );
}

function backgroundSourceName(
  source: AgentActivitySource,
  agentsById: ReadonlyMap<string, MobileAgent>,
  t: ReturnType<typeof useText>["t"],
): string {
  switch (source.kind) {
    case "agent":
      return agentsById.get(source.agentId)?.name ?? t("mobile.chat.exchange.unavailableAgent");
    case "routine":
      return t("mobile.agent.record.routine");
    case "motion":
      return t("mobile.chat.marker.notice.motionEvent");
    case "mail":
      return t("mobile.chat.marker.notice.inboundMail");
    case "atelier":
      return t("mobile.chat.marker.notice.operatorNote");
  }
}

/** Collapsible summary row for a burst of 2+ consecutive background/routine/autonomous agent turns. */
function BackgroundFoldRow({
  fold,
  expanded,
  agentsById,
  muted,
  onToggle,
}: {
  fold: BackgroundFoldMessage;
  expanded: boolean;
  agentsById: ReadonlyMap<string, MobileAgent>;
  muted: ViewStyle["backgroundColor"];
  onToggle: (foldKey: string) => void;
}) {
  const { t, format } = useText();
  const mutedStr = String(muted);
  const sourcesText = useMemo(() => {
    const names = [...new Set(fold.sources.map((source) => backgroundSourceName(source, agentsById, t)))];
    if (names.length === 0) return "";
    return names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
  }, [agentsById, fold.sources, t]);

  const timeText = useMemo(() => {
    const endIso = fold.createdAt ?? fold.startTimestamp;
    if (!endIso) return null;
    const endDate = new Date(endIso);
    if (Number.isNaN(endDate.getTime())) return null;
    const endFormatted = format.date(endDate, { timeStyle: "short" });
    if (fold.startTimestamp && fold.startTimestamp !== endIso) {
      const startDate = new Date(fold.startTimestamp);
      if (!Number.isNaN(startDate.getTime())) {
        const startFormatted = format.date(startDate, { timeStyle: "short" });
        if (startFormatted !== endFormatted) return `${startFormatted}–${endFormatted}`;
      }
    }
    return endFormatted;
  }, [fold.createdAt, fold.startTimestamp, format]);

  const summary = [
    t("mobile.agent.noise.title"),
    t("workspace.agentTalk.count", { count: fold.items.length }),
    sourcesText,
  ]
    .filter(Boolean)
    .join(" · ");
  const actionLabel = t(expanded ? "workspace.message.showLess" : "workspace.message.showMore");

  return (
    <View className="w-full items-center py-1.5">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${summary}. ${actionLabel}`}
        onPress={() => {
          void haptics.selection();
          onToggle(fold.foldKey);
        }}
        className="max-w-full flex-row flex-wrap items-center justify-center gap-1.5 rounded-full bg-control/45 px-3.5 py-1.5"
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        {fold.working ? (
          <LoaderCircle size={14} color={mutedStr} strokeWidth={2} />
        ) : (
          <Activity size={14} color={mutedStr} strokeWidth={2} />
        )}
        <Typography.Paragraph type="body-xs" className="shrink font-medium" style={{ color: muted }}>
          {summary}
        </Typography.Paragraph>
        {fold.working ? (
          <Typography.Paragraph type="body-xs" style={{ color: muted }}>
            {t("workspace.org.state.working")}
          </Typography.Paragraph>
        ) : null}
        {timeText ? (
          <Typography.Paragraph type="body-xs" style={{ color: muted, opacity: 0.85 }}>
            {timeText}
          </Typography.Paragraph>
        ) : null}
        <ChevronDown
          size={14}
          color={mutedStr}
          strokeWidth={2}
          style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}
        />
      </Pressable>
    </View>
  );
}

function playbackEligible(message: VisibleMessage) {
  return (
    message.kind === "message" &&
    message.author === "agent" &&
    (message.streaming || message.status === "completed") &&
    !message.superseded &&
    (!message.speaker || message.speaker.kind === "agent")
  );
}

function playbackEnabled(message: VisibleMessage, shared: MessageRowShared, arriving: boolean) {
  return playbackEligible(message) && shared.playbackActive && arriving;
}

// The activity row stands in for a reply until its first word is played back. Rendering the
// padded bubble before then leaves an empty pill beside the row.
function awaitingFirstWord(message: VisibleMessage, shared: MessageRowShared, arriving: boolean, revealed: boolean) {
  return (
    message.kind === "message" &&
    message.body.trim().length > 0 &&
    playbackEnabled(message, shared, arriving) &&
    !revealed &&
    (shared.replySession.progress.get(message.id) ?? 0) === 0
  );
}

function speakerInitials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const second = parts.length > 1 ? (parts[1]?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

function AgentCopyLinkButton({ muted, onPress }: { muted: ViewStyle["backgroundColor"]; onPress: () => void }) {
  const { t } = useText();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("workspace.app.message.copyLink")}
      onPress={() => {
        onPress();
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1_600);
      }}
      className="h-10 w-10 items-center justify-center rounded-full active:bg-default-hover/30"
      style={({ pressed }) => (pressed ? { transform: [{ scale: 0.94 }] } : undefined)}
    >
      {copied ? <Check size={18} color={String(muted)} /> : <Link2 size={18} color={String(muted)} />}
    </Pressable>
  );
}

function ChannelMessageMoreMenu({
  message,
  saved,
  followedThread,
  shared,
}: {
  message: ChatBubbleMessage;
  saved: boolean;
  followedThread: boolean;
  shared: MessageRowShared;
}) {
  const { t } = useText();
  const { theme } = useUniwind();

  const menuActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [];
    if (shared.canCopyLink) {
      items.push({ id: "copy-link", title: t("workspace.app.message.copyLink"), image: "link" });
    }
    if (shared.canMarkUnread) {
      items.push({ id: "mark-unread", title: t("workspace.message.markUnread"), image: "envelope.badge" });
    }
    if (!shared.isThread && message.thread && shared.canToggleFollowThread) {
      items.push({
        id: "toggle-follow-thread",
        title: t(followedThread ? "workspace.thread.unfollow" : "workspace.thread.follow"),
        image: followedThread ? "bell.slash" : "bell",
      });
    }
    if (shared.canTogglePin) {
      const pinned = Boolean(message.pinned);
      const pinKey = shared.isDirectConversation
        ? pinned
          ? "workspace.message.unpinConversation"
          : "workspace.message.pinConversation"
        : pinned
          ? "workspace.message.unpinChannel"
          : "workspace.message.pinChannel";
      items.push({ id: "toggle-pin", title: t(pinKey), image: pinned ? "pin.slash" : "pin" });
    }
    if (shared.canToggleSave) {
      items.push({
        id: "toggle-save",
        title: t(saved ? "workspace.message.unsave" : "workspace.message.save"),
        image: saved ? "bookmark.slash" : "bookmark",
      });
    }
    if (shared.canEditMessage && message.isOwn) {
      items.push({ id: "edit", title: t("workspace.app.message.edit"), image: "pencil" });
    }
    if (shared.canDeleteMessage && (message.isOwn || shared.canDeleteAnyMessage)) {
      items.push({
        id: "delete",
        title: t("workspace.app.message.delete"),
        image: "trash",
        attributes: { destructive: true },
      });
    }
    return items;
  }, [
    followedThread,
    message.isOwn,
    message.pinned,
    message.thread,
    saved,
    shared.canCopyLink,
    shared.canDeleteAnyMessage,
    shared.canDeleteMessage,
    shared.canEditMessage,
    shared.canMarkUnread,
    shared.canToggleFollowThread,
    shared.canTogglePin,
    shared.canToggleSave,
    shared.isDirectConversation,
    shared.isThread,
    t,
  ]);

  if (menuActions.length === 0) return null;

  return (
    <MenuView
      colorScheme={isDarkTheme(theme) ? "dark" : "light"}
      actions={menuActions}
      onPressAction={({ nativeEvent }) => {
        void haptics.selection();
        switch (nativeEvent.event) {
          case "copy-link":
            shared.actions.copyLink(message);
            break;
          case "mark-unread":
            shared.actions.markUnread(message);
            break;
          case "toggle-follow-thread":
            shared.actions.toggleFollowThread(message);
            break;
          case "toggle-pin":
            shared.actions.togglePin(message);
            break;
          case "toggle-save":
            shared.actions.toggleSave(message);
            break;
          case "edit":
            shared.actions.editMessage(message);
            break;
          case "delete":
            shared.actions.deleteMessage(message);
            break;
        }
      }}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={t("workspace.message.more")}
        className="size-10 items-center justify-center rounded-full"
      >
        <Ellipsis size={18} color={String(shared.muted)} />
      </View>
    </MenuView>
  );
}

const MessageRow = memo(function MessageRow({
  message,
  isFirstUser,
  source,
  threadRoot,
  saved = false,
  followedThread = false,
  backgroundFoldExpanded = false,
  canKeepWorking = false,
  questionForm,
  upload,
  outbox,
  selecting = false,
  arriving,
  revealed,
  shared,
}: {
  message: VisibleMessage;
  /** The first message of the chat, sent from this phone: it rises from the composer. */
  isFirstUser: boolean;
  arriving: boolean;
  revealed: boolean;
  /** The message this one replies to. */
  source?: ChatMessage;
  /** The thread root when this channel message is a broadcast thread reply. */
  threadRoot?: ChatMessage;
  /** True when the reader saved this channel message for later. */
  saved?: boolean;
  /** True when the reader follows the thread rooted at this message. */
  followedThread?: boolean;
  /** True when a `background-fold` row is currently expanded. */
  backgroundFoldExpanded?: boolean;
  /** True on the latest `plan-stopped` notice when the reader can tap Keep working. */
  canKeepWorking?: boolean;
  /** Set only on the row of the question it controls. */
  questionForm?: QuestionPromptController;
  /** Set only on the row whose files are uploading. */
  upload?: ChatUpload;
  /** Set only on a message that waits on the phone or failed. */
  outbox?: OutboxRowStatus;
  /** The reader selects the text of this message in its bubble. */
  selecting?: boolean;
  shared: MessageRowShared;
}) {
  const { t } = useText();
  const { theme: uniwindTheme } = useUniwind();
  const [selectionHeight, setSelectionHeight] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [longExpanded, setLongExpanded] = useState(() => expandedLongMessageIds.has(message.id));
  // Native text views keep a selection until they draw again. When the chat ends the selection
  // from outside, such as with a tap elsewhere, the next generation draws them without it.
  const [selectionGeneration, setSelectionGeneration] = useState(0);
  const wasSelecting = useRef(selecting);
  useEffect(() => {
    if (wasSelecting.current && !selecting) setSelectionGeneration((generation) => generation + 1);
    wasSelecting.current = selecting;
  }, [selecting]);
  const waiting = !showOriginal && awaitingFirstWord(message, shared, arriving, revealed);
  // A message that the host does not have yet, or that still streams, has no host ID to act on:
  // it has no actions and no native selection.
  const bubble =
    message.kind === "message" && !outbox && !message.streaming && !waiting && !message.deletedAt ? message : null;
  const nativeSelect = shared.actions.nativeSelection;
  // Mount native UITextView selection only when this bubble is actively being selected.
  const nativeSelection = useMemo(
    () =>
      selecting && bubble && nativeTextSelection && shared.canSelectText
        ? { generation: selectionGeneration, onSelect: (selected: string) => nativeSelect(bubble, selected) }
        : undefined,
    [selecting, bubble, nativeSelect, selectionGeneration, shared.canSelectText],
  );
  const {
    agents,
    agentsById,
    serverId,
    canSend,
    muted,
    themeMuted,
    foreground,
    userForeground,
    userBubbleStyle,
    firstMessageStyle,
    replySession,
    markRevealed,
    replyHaptics,
    actions,
  } = shared;
  const eligible = !showOriginal && playbackEligible(message);
  const enabled = !showOriginal && playbackEnabled(message, shared, arriving);
  const complete = message.kind === "message" && message.status === "completed";
  const playback = useMemo(
    () =>
      eligible && enabled
        ? {
            id: message.id,
            complete,
            progress: replySession.progress,
            enabled,
            onWord: (word: string, index: number) => {
              markRevealed(message.id);
              replyHaptics.onWord(word, index);
            },
            onFlush: () => {
              markRevealed(message.id);
              replyHaptics.onFlush();
            },
            onComplete: replyHaptics.onComplete,
          }
        : undefined,
    [eligible, message.id, complete, replySession.progress, enabled, markRevealed, replyHaptics],
  );
  // Native text views select in place, so only the fallback covers the text with a field.
  const overlaySelecting = selecting && !nativeTextSelection;
  // The author of a channel message: its agent, or a person.
  const speaker = message.kind === "message" && message.speaker ? agentsById.get(message.speaker.id) : undefined;
  // Another person in an agent chat: a person's bubble in their own colour, seeded by the member id
  // as on desktop, so it does not read as the reader's own.
  const memberColor =
    message.kind === "message" && message.sender
      ? resolveAtelierAgentHue(message.sender.id, uniwindTheme).tile
      : undefined;
  const textColor =
    message.kind === "message" && message.author === "user" && userBubbleStyle && !memberColor
      ? userForeground
      : foreground;
  // A generation owns its first attachment, the image; any further files follow in order.
  const files =
    message.kind === "message"
      ? ((message.imageGeneration ? message.attachments?.slice(1) : message.attachments) ?? [])
      : [];
  // Two or more images in an agent's reply show together, as on desktop.
  const gallery =
    message.kind === "message" && message.author === "agent" && !upload ? files.filter(isViewableImage) : [];
  const shownBody =
    message.kind === "message"
      ? showOriginal && message.condensedOriginal
        ? message.condensedOriginal
        : message.body
      : "";
  const getCopyText = useCallback(
    () => (message.kind === "message" ? messageCopyText(message, shownBody) : ""),
    [message, shownBody],
  );
  const cleanBody = message.kind === "message" ? withoutAttachmentReferences(shownBody) : "";
  const streamingReply = message.kind === "message" && isStreamingReply(message);
  const collapsibleLong =
    message.kind === "message" &&
    message.author === "agent" &&
    !message.streaming &&
    !streamingReply &&
    !message.deletedAt &&
    !showOriginal &&
    !waiting &&
    isLongMessageBody(cleanBody);
  const collapsedLong = collapsibleLong && !longExpanded && !selecting;
  const markdownBody = collapsedLong ? previewLongBody(cleanBody) : cleanBody;
  const markdownAgents = markdownBody.includes("@") ? agents : NO_AGENTS;
  const animateBubbleSize =
    shared.textReveal &&
    (streamingReply || enabled || (message.kind === "message" && message.author === "agent" && arriving));
  const useAnimatedUserBubbleStyle =
    message.kind === "message" && message.author === "user" && !memberColor && Boolean(userBubbleStyle);
  const renderedBodyBubble =
    message.kind === "message" && cleanBody.trim() ? (
      <ChatBubble
        agent={message.author === "agent"}
        collapsed={waiting}
        animateSize={animateBubbleSize}
        animatedBackgroundStyle={useAnimatedUserBubbleStyle ? userBubbleStyle : undefined}
        className={
          message.author === "user"
            ? `self-end rounded-[30px] px-4 py-3 ${userBubbleStyle || memberColor ? "" : "bg-control/60"} ${message.attachments?.length ? "max-w-[88%]" : "max-w-full"}`
            : `max-w-full self-start rounded-[30px] ${waiting ? "" : "px-4 py-3"}`
        }
        style={[
          { borderCurve: "circular", overflow: "hidden" },
          message.author === "user" && memberColor ? { backgroundColor: `${memberColor}38` } : undefined,
        ]}
      >
        {/* The message text stays mounted while the reader selects, so it does not change size or
            play its reveal again. Without native text views, the selectable text covers it at
            the same place. */}
        <View style={overlaySelecting ? { minHeight: selectionHeight } : undefined}>
          <View
            style={[
              overlaySelecting ? { opacity: 0 } : undefined,
              collapsedLong ? { maxHeight: LONG_MESSAGE_COLLAPSED_MAX_HEIGHT, overflow: "hidden" } : undefined,
            ]}
            accessibilityElementsHidden={overlaySelecting}
            importantForAccessibility={overlaySelecting ? "no-hide-descendants" : "auto"}
          >
            <ChatMarkdown
              agents={markdownAgents}
              serverId={serverId}
              agentId={
                message.author === "agent"
                  ? message.speaker?.kind === "agent"
                    ? message.speaker.id
                    : (shared.agentId ?? null)
                  : null
              }
              body={markdownBody}
              streaming={streamingReply}
              finished={!streamingReply}
              selectable={message.author === "user"}
              color={textColor}
              playback={playback}
              animationEnabled={shared.animationActive && arriving && !showOriginal}
              nativeSelection={nativeSelection}
              remoteContent={shared.remoteContent}
            />
          </View>
          {overlaySelecting ? (
            <ChatSelectableText
              text={markdownPlainText(shownBody)}
              color={textColor}
              onHeight={setSelectionHeight}
              onSelectionChange={actions.selectionChange}
            />
          ) : null}
        </View>
        {collapsibleLong && !selecting ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !collapsedLong }}
            accessibilityLabel={t(collapsedLong ? "workspace.message.showMore" : "workspace.message.showLess")}
            hitSlop={6}
            onPress={() => {
              void haptics.selection();
              setLongExpanded((value) => {
                const next = !value;
                if (next) expandedLongMessageIds.add(message.id);
                else expandedLongMessageIds.delete(message.id);
                return next;
              });
            }}
            className="mt-2 flex-row items-center gap-1 self-start border-t border-border/60 pt-2"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Typography.Paragraph type="body-xs" className="font-semibold" style={{ color: shared.accentTextColor }}>
              {t(collapsedLong ? "workspace.message.showMore" : "workspace.message.showLess")}
            </Typography.Paragraph>
            {collapsedLong ? (
              <ChevronDown size={14} color={shared.accentTextColor} strokeWidth={2} />
            ) : (
              <ChevronUp size={14} color={shared.accentTextColor} strokeWidth={2} />
            )}
          </Pressable>
        ) : null}
        {message.condensedOriginal ? (
          <ChatCondensedNote showingOriginal={showOriginal} onToggle={() => setShowOriginal((value) => !value)} />
        ) : null}
      </ChatBubble>
    ) : null;
  const rendered =
    message.kind === "day-divider" ? (
      <DayDividerRow key={message.id} message={message} muted={muted} />
    ) : message.kind === "unread-divider" ? (
      <UnreadDividerRow
        key={message.id}
        message={message}
        accentColor={shared.accentColor}
        accentTextColor={shared.accentTextColor}
      />
    ) : message.kind === "background-fold" ? (
      <BackgroundFoldRow
        key={message.id}
        fold={message}
        expanded={backgroundFoldExpanded}
        agentsById={agentsById}
        muted={muted}
        onToggle={actions.toggleBackgroundFold}
      />
    ) : message.kind === "routine" ? (
      <RoutineMarkerRow
        key={message.id}
        message={message}
        muted={muted}
        agentId={shared.agentId}
        channelId={shared.channelId}
        serverId={serverId}
      />
    ) : message.kind === "context-reset" ? (
      <ContextResetMarkerRow key={message.id} muted={muted} />
    ) : message.kind === "plan-stopped" ? (
      <PlanStoppedNotice
        key={message.id}
        text={message.text}
        muted={muted}
        onKeepWorking={
          canKeepWorking && shared.canSendMessage
            ? () => actions.sendMessage(t("mobile.chat.keepWorkingMessage"))
            : undefined
        }
      />
    ) : message.kind === "notice" ? (
      <NoticeRow key={message.id} message={message} muted={muted} />
    ) : message.kind === "mcp-sign-in" ? (
      <McpSignInChatCard
        key={message.id}
        mcpServerId={message.mcpServerId}
        serverId={serverId}
        canSend={canSend}
        onSendMessage={shared.canSendMessage ? actions.sendMessage : undefined}
      />
    ) : message.kind === "system-marker" ? (
      <ChatSystemMarkerRow
        key={message.id}
        marker={message.marker}
        muted={muted}
        agentId={shared.agentId}
        serverId={serverId}
      />
    ) : message.kind === "exchange-group" ? (
      <ChatExchangeGroup
        key={message.id}
        group={message}
        agents={agents}
        agentsById={agentsById}
        muted={muted}
        serverId={serverId}
        onOpenDetail={actions.openExchangeDetail}
      />
    ) : message.kind === "exchange" || message.kind === "channel-routing" ? (
      <ChatExchangeMarker
        key={message.id}
        message={message}
        agents={agents}
        agentsById={agentsById}
        muted={muted}
        serverId={serverId}
        onOpenDetail={actions.openExchangeDetail}
      />
    ) : message.kind === "plan" ? (
      <ChatPlan key={message.id} message={message} />
    ) : message.kind === "subagents" ? (
      <ChatSubagentsCard key={message.id} subagents={message.subagents} fallbackText={message.fallbackText} />
    ) : message.kind === "progress-fold" ? (
      <ChatProgressFold
        key={message.id}
        head={message.head}
        entries={message.entries}
        speakerAgent={message.head.speaker ? agentsById.get(message.head.speaker.id) : undefined}
      />
    ) : message.kind === "question" ? (
      message.uiBlock ? (
        <UiBlockPrompt
          key={message.id}
          block={message.uiBlock}
          requestId={message.prompt.requestId}
          serverId={serverId}
          agentId={shared.agentId}
          askerName={message.speakerName ?? shared.askerName}
          agents={agents}
          canSend={canSend}
          live={!message.prompt.resolution && (Boolean(questionForm) || shared.isChannel)}
          onSendMessage={shared.canSendMessage ? actions.sendMessage : undefined}
        />
      ) : (
        <ChatQuestionPrompt
          key={message.id}
          prompt={message.prompt}
          controller={questionForm}
          canSend={canSend}
          onActivate={shared.canSelectQuestion ? () => actions.selectQuestion(message.id) : undefined}
        />
      )
    ) : message.deletedAt ? (
      <View
        className="max-w-full self-start rounded-[22px] bg-control/35 px-4 py-2.5"
        style={{ borderCurve: "continuous" }}
      >
        <Typography.Paragraph type="body-sm" className="italic text-muted">
          {t("workspace.message.deleted")}
        </Typography.Paragraph>
      </View>
    ) : (
      <Animated.View
        key={message.id}
        entering={
          arriving && !isFirstUser ? (message.author === "user" ? USER_MESSAGE_ENTRANCE : undefined) : undefined
        }
        className={
          message.author === "user" ? "max-w-full items-end self-end gap-2" : "max-w-full items-start self-start gap-2"
        }
        style={[
          { borderCurve: "circular" },
          isFirstUser ? firstMessageStyle : undefined,
          message.cancelled ? { opacity: 0.6 } : undefined,
        ]}
      >
        {memberColor && message.sender ? (
          <Typography.Paragraph type="body-xs" className="shrink px-1" numberOfLines={1} style={{ color: memberColor }}>
            {message.sender.name.trim() || t("mobile.chat.speaker.memberFallback")}
          </Typography.Paragraph>
        ) : null}
        {message.speaker && message.author !== "user" && !message.agentNote ? (
          message.speaker.kind === "agent" ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={t("mobile.chat.exchange.openChat", { name: message.speaker.name })}
              hitSlop={6}
              onPress={() => {
                void haptics.selection();
                const speakerAgentId = speaker?.id ?? message.speaker?.id;
                if (speakerAgentId) openAgentChat(speakerAgentId);
              }}
              className="flex-row items-center gap-1.5 px-1"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <BloubAvatarThumbnail
                agentId={speaker?.id}
                serverId={speaker?.serverId}
                seed={speaker?.avatarSeed ?? message.speaker.id}
                hue={speaker?.avatarHue ?? null}
                size={20}
              />
              <Typography.Paragraph type="body-xs" className="shrink text-muted" numberOfLines={1}>
                {message.superseded
                  ? t("mobile.chat.speaker.superseded", { name: message.speaker.name })
                  : message.speaker.name}
              </Typography.Paragraph>
              {message.externalAuthor ? (
                <View className="rounded-full bg-control px-1.5 py-0.5">
                  <Typography type="body-xs" className="text-muted" style={{ fontSize: 10 }}>
                    {t("workspace.member.external")}
                  </Typography>
                </View>
              ) : null}
            </Pressable>
          ) : (
            <View className="flex-row items-center gap-1.5 px-1">
              <View
                className="size-5 items-center justify-center rounded-full"
                style={{ backgroundColor: resolveAtelierAgentHue(message.speaker.id, uniwindTheme).tint }}
              >
                <Typography
                  type="body-xs"
                  className="font-semibold"
                  style={{ color: resolveAtelierAgentHue(message.speaker.id, uniwindTheme).text, fontSize: 10 }}
                >
                  {speakerInitials(message.speaker.name)}
                </Typography>
              </View>
              <Typography.Paragraph type="body-xs" className="shrink text-muted" numberOfLines={1}>
                {message.superseded
                  ? t("mobile.chat.speaker.superseded", { name: message.speaker.name })
                  : message.speaker.name}
              </Typography.Paragraph>
              {message.externalAuthor ? (
                <View className="rounded-full bg-control px-1.5 py-0.5">
                  <Typography type="body-xs" className="text-muted" style={{ fontSize: 10 }}>
                    {t("workspace.member.external")}
                  </Typography>
                </View>
              ) : null}
            </View>
          )
        ) : null}
        {message.pinned || saved ? (
          <View className="flex-row flex-wrap items-center gap-2 px-1">
            {message.pinned ? (
              <View className="flex-row items-center gap-1">
                <Pin size={12} color={themeMuted} />
                <Typography.Paragraph type="body-xs" className="text-muted">
                  {t("workspace.message.pinnedBy", {
                    name:
                      message.pinnedByName ??
                      agentsById.get(message.pinned.by.id)?.name ??
                      t("mobile.chat.speaker.memberFallback"),
                  })}
                </Typography.Paragraph>
              </View>
            ) : null}
            {saved ? (
              <View className="flex-row items-center gap-1">
                <Bookmark size={12} color={themeMuted} />
                <Typography.Paragraph type="body-xs" className="text-muted">
                  {t("workspace.message.savedMark")}
                </Typography.Paragraph>
              </View>
            ) : null}
          </View>
        ) : null}
        {message.imageGeneration ? (
          <ChatImageGeneration
            generation={message.imageGeneration}
            status={imageGenerationStatus(message.streaming, message.status)}
            attachment={message.attachments?.[0]}
            serverId={serverId}
          />
        ) : null}
        {message.voiceRecording ? (
          <ChatAttachmentView
            attachment={message.voiceRecording}
            serverId={serverId}
            alignment={message.author === "user" ? "right" : "left"}
            tint={shared.attachmentTint}
          />
        ) : null}
        {gallery.length > 1 ? <ChatImageGallery attachments={gallery} serverId={serverId} /> : null}
        {(gallery.length > 1 ? files.filter((attachment) => !isViewableImage(attachment)) : files).map(
          (attachment, index) => (
            <ChatAttachmentView
              key={attachment.id}
              attachment={attachment}
              serverId={serverId}
              alignment={message.author === "user" ? "right" : "left"}
              upload={upload ? uploadProgressAt(index, upload.completed, upload.current) : undefined}
              tint={shared.attachmentTint}
              visual={message.visual}
            />
          ),
        )}
        {upload && upload.completed < (message.attachments?.length ?? 0) ? (
          <Button variant="ghost" size="sm" className="self-end" isDisabled={upload.cancelling} onPress={upload.cancel}>
            <Button.Label>
              {upload.cancelling
                ? t("mobile.chat.upload.cancelling")
                : t("mobile.chat.upload.cancel", {
                    completed: upload.completed,
                    total: message.attachments?.length ?? 0,
                  })}
            </Button.Label>
          </Button>
        ) : null}
        {/* A file shows under the text, never in it. */}
        {message.agentNote ? (
          <ChatAgentNoteRow
            from={message.agentNote.from}
            to={message.agentNote.to}
            summary={message.agentNote.summary}
            expandable={message.agentNote.expandable}
          >
            {renderedBodyBubble}
          </ChatAgentNoteRow>
        ) : (
          renderedBodyBubble
        )}
        {message.cardId ? <ChatPortfolioCard cardId={message.cardId} serverId={serverId} canSend={canSend} /> : null}
      </Animated.View>
    );
  if (message.kind !== "message") return rendered;
  // Selection starts from Select text or a touch and hold; on iOS that upgrades this bubble to
  // native UITextView selection on demand, and elsewhere it mounts the read-only text overlay.
  const selectable = shared.canSelectText && Boolean(shownBody.trim()) && !message.deletedAt;
  const replyPreview =
    source?.kind === "message"
      ? parseMentionDraft(source.body).text || t("mobile.chat.reply.attachment")
      : t("mobile.chat.reply.unavailable");
  const broadcastRootId =
    shared.isChannel && !shared.isThread && message.alsoInChannel && message.threadRootId ? message.threadRootId : null;
  const broadcastRootText = threadRoot?.kind === "message" ? parseMentionDraft(threadRoot.body).text.trim() : "";
  const broadcastLabel = broadcastRootText
    ? t("workspace.message.repliedTo", { text: broadcastRootText })
    : t("workspace.message.repliedToThread");

  return (
    <View
      key={message.id}
      // The selected text and its action row: a tap here does not end the selection, so the Select
      // text button can end it on its own.
      ref={selecting ? actions.selectionArea : undefined}
      className={
        message.author === "agent"
          ? "max-w-full self-start gap-1"
          : message.attachments?.length
            ? "max-w-full self-end gap-1"
            : "max-w-[88%] self-end gap-1"
      }
    >
      {broadcastRootId ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={broadcastLabel}
          disabled={!shared.canOpenThreadRoot}
          onPress={() => {
            void haptics.selection();
            actions.openThreadRoot(broadcastRootId);
          }}
          className={`flex-row items-center gap-1 px-1 ${message.author === "user" ? "self-end" : "self-start"}`}
          style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
        >
          <MessagesSquare size={13} color={themeMuted} />
          <Typography.Paragraph type="body-xs" numberOfLines={1} className="shrink text-muted">
            {broadcastLabel}
          </Typography.Paragraph>
        </Pressable>
      ) : null}
      {message.replyToMessageId ? (
        source ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.chat.reply.to", { text: replyPreview })}
            hitSlop={6}
            onPress={() => {
              const targetId = message.replyToMessageId;
              if (targetId) actions.jumpToMessage(targetId);
            }}
            className={`flex-row items-center gap-1 ${message.author === "user" ? "self-end" : "self-start"}`}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <CornerUpRight size={14} color={themeMuted} />
            <Typography.Paragraph type="body-xs" numberOfLines={1} className="shrink text-muted">
              {replyPreview}
            </Typography.Paragraph>
          </Pressable>
        ) : (
          <View className={`flex-row items-center gap-1 ${message.author === "user" ? "self-end" : "self-start"}`}>
            <CornerUpRight size={14} color={themeMuted} />
            <Typography.Paragraph
              type="body-xs"
              numberOfLines={1}
              className="shrink text-muted"
              accessibilityLabel={t("mobile.chat.reply.to", { text: replyPreview })}
            >
              {replyPreview}
            </Typography.Paragraph>
          </View>
        )
      ) : null}
      {message.author === "agent" && !message.deletedAt ? (
        <ChatMessageGesture
          selecting={selecting}
          onReply={shared.canReply ? () => actions.reply(message) : undefined}
          onSelectText={selectable ? () => actions.selectText(message) : undefined}
        >
          {rendered}
        </ChatMessageGesture>
      ) : outbox ? (
        <OutboxMessageMenu
          status={outbox}
          maxWidth={message.attachments?.length ? shared.listWidth : shared.listWidth * USER_BUBBLE_WIDTH}
        >
          {rendered}
        </OutboxMessageMenu>
      ) : (
        rendered
      )}
      {message.author === "user" && message.cancelled ? (
        <Typography.Paragraph type="body-xs" className="self-end px-1 text-muted">
          {t("mobile.chat.cancelled")}
        </Typography.Paragraph>
      ) : null}
      {message.author === "user" && message.status === "failed" ? <TurnFailure reason={message.failureReason} /> : null}
      {outbox ? <ChatOutboxStatus status={outbox} /> : null}
      {shared.isChannel && shared.showChannelSteps && shared.channelId && message.hasStepsCandidate && !outbox ? (
        <ChannelStepTrail
          serverId={serverId}
          channelId={shared.channelId}
          messageId={message.id}
          streaming={message.streaming}
          enabled={canSend}
        />
      ) : null}
      {shared.isChannel && bubble && (message.channelReactions?.length || shared.canChannelReact) ? (
        <ChannelReactionsRow
          reactions={message.channelReactions ?? []}
          align={message.author === "user" ? "end" : "start"}
          disabled={!canSend}
          showAddButton={shared.canChannelReact && canSend}
          onToggleReaction={(emoji) => actions.channelReact(message, emoji)}
        />
      ) : null}
      {bubble ? (
        <View
          className={`flex-row items-center ${message.author === "user" ? "justify-end self-end" : "justify-start self-start"}`}
        >
          <ChatMessageActions
            align={message.author === "user" ? "end" : "start"}
            hasCopyText={Boolean(shownBody.trim())}
            getCopyText={getCopyText}
            readAloudId={message.author === "agent" && shownBody.trim() ? message.id : undefined}
            createdAt={message.createdAt}
            reactions={message.reactions}
            agentsById={agentsById}
            onReact={shared.canReact ? (emoji) => actions.react(message, emoji) : undefined}
            onReply={shared.canReply ? () => actions.reply(message) : undefined}
            onSelectText={selectable ? () => actions.selectText(message) : undefined}
            selecting={selecting}
          />
          {message.editedAt ? (
            <Typography.Paragraph type="body-xs" className="pb-2 pr-1 text-muted">
              {t("workspace.message.edited")}
            </Typography.Paragraph>
          ) : null}
          {shared.isChannel ? (
            <View className="pb-2">
              <ChannelMessageMoreMenu message={message} saved={saved} followedThread={followedThread} shared={shared} />
            </View>
          ) : shared.agentId ? (
            <View className="pb-2">
              <AgentCopyLinkButton muted={muted} onPress={() => actions.copyAgentMessageLink(message)} />
            </View>
          ) : null}
        </View>
      ) : null}
      {!outbox && !message.streaming && message.thread && shared.canOpenThread ? (
        <ChatThreadReplies
          align={message.author === "user" ? "end" : "start"}
          thread={message.thread}
          onPress={() => actions.openThread(message)}
        />
      ) : null}
    </View>
  );
});

/**
 * Subscription-backed lookup of messages by ID so streaming chunks do not invalidate RowContext
 * for unrelated rows; each row re-renders only when its own reply source or thread root changes.
 */
interface MessageLookupStore {
  get: (id: string) => ChatMessage | undefined;
  subscribe: (listener: () => void) => () => void;
  publish: (map: ReadonlyMap<string, ChatMessage>) => void;
}

function createMessageLookupStore(initial: ReadonlyMap<string, ChatMessage>): MessageLookupStore {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: (id) => current.get(id),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (map) => {
      if (map === current) return;
      current = map;
      for (const listener of listeners) listener();
    },
  };
}

/**
 * What the rows read besides their message. The list renders a row again only when its message
 * changes, so the rows read the rest from this context and render again when it changes.
 */
interface RowContextValue {
  shared: MessageRowShared;
  arrivals: ReadonlySet<string>;
  revealedIds: ReadonlySet<string>;
  /** The rows after the latest user message, which hide while the first message rises. */
  responseIds: ReadonlySet<string>;
  responseVisible: boolean;
  responseStyle: ComponentProps<typeof Animated.View>["style"];
  firstUserId: string | null;
  messageLookup: MessageLookupStore;
  savedMessageIds: ReadonlySet<string> | undefined;
  followedThreadIds: ReadonlySet<string> | undefined;
  expandedBackgroundFolds: ReadonlySet<string>;
  keepWorkingRowId: string | null;
  highlightedMessageId: string | null;
  promptController: QuestionPromptController | undefined;
  upload: ChatUpload | null | undefined;
  outboxStatuses: ReadonlyMap<string, OutboxRowStatus> | undefined;
  selectingMessageId: string | null;
}

const RowContext = createContext<RowContextValue | null>(null);
const NOOP_SUBSCRIBE = () => () => {};

function ChatRow({ message }: { message: VisibleMessage }) {
  const row = useContext(RowContext);
  const replyToMessageId = message.kind === "message" ? (message.replyToMessageId ?? null) : null;
  const threadRootId = message.kind === "message" ? (message.threadRootId ?? null) : null;
  const subscribeLookup = row?.messageLookup.subscribe ?? NOOP_SUBSCRIBE;
  const source = useSyncExternalStore(subscribeLookup, () =>
    row && replyToMessageId ? row.messageLookup.get(replyToMessageId) : undefined,
  );
  const threadRoot = useSyncExternalStore(subscribeLookup, () =>
    row && threadRootId ? row.messageLookup.get(threadRootId) : undefined,
  );
  if (!row) return null;
  const response = row.responseIds.has(message.id);
  const highlighted = row.highlightedMessageId === message.id;
  return (
    <Animated.View
      style={[
        ROW_STYLE,
        response ? row.responseStyle : undefined,
        highlighted
          ? {
              backgroundColor: `${row.shared.accentColor}20`,
              borderColor: `${row.shared.accentColor}66`,
              borderWidth: 1,
              borderRadius: 20,
              borderCurve: "continuous",
              paddingHorizontal: 8,
              paddingTop: 8,
              marginHorizontal: -8,
            }
          : undefined,
      ]}
      accessibilityElementsHidden={response && !row.responseVisible}
      importantForAccessibility={response && !row.responseVisible ? "no-hide-descendants" : "auto"}
    >
      <MessageRow
        message={message}
        isFirstUser={message.id === row.firstUserId}
        source={source}
        threadRoot={threadRoot}
        saved={row.savedMessageIds?.has(message.id) ?? false}
        followedThread={row.followedThreadIds?.has(message.id) ?? false}
        backgroundFoldExpanded={
          message.kind === "background-fold" ? row.expandedBackgroundFolds.has(message.foldKey) : false
        }
        canKeepWorking={message.id === row.keepWorkingRowId}
        questionForm={message.id === row.promptController?.messageId ? row.promptController : undefined}
        upload={row.upload?.messageId === message.id ? row.upload : undefined}
        outbox={row.outboxStatuses?.get(message.id)}
        selecting={message.id === row.selectingMessageId}
        arriving={row.arrivals.has(message.id)}
        revealed={row.revealedIds.has(message.id)}
        shared={row.shared}
      />
    </Animated.View>
  );
}

function renderRow({ item }: { item: VisibleMessage }) {
  return <ChatRow message={item} />;
}

/**
 * The latest rows of the chat. They include the latest user message when it is near, so the list
 * keeps the same space under that message when the older rows come.
 */
function openingRows(rows: VisibleMessage[]): VisibleMessage[] {
  const start = Math.max(0, rows.length - OPENING_ROWS);
  const user = rows.findLastIndex((message) => message.kind === "message" && message.author === "user");
  const from = user >= 0 && user >= rows.length - OPENING_ROWS_TO_USER ? Math.min(start, user) : start;
  return from === 0 ? rows : rows.slice(from);
}

/** Every image the chat can show itself in the loaded messages, in chat order. */
function conversationImages(messages: readonly VisibleMessage[]): AttachmentSummary[] {
  return messages.flatMap((message) =>
    message.kind === "message" ? (message.attachments ?? []).filter(isViewableImage) : [],
  );
}

/** The text that Copy puts on the clipboard: tags and file references show their names. */
function messageCopyText(message: ChatBubbleMessage, body = message.body): string {
  const attachmentNames = new Map((message.attachments ?? []).map((attachment) => [attachment.id, attachment.name]));
  return expandAttachmentReferences(expandChatTagReferences(body), (reference) =>
    attachmentNames.get(reference.attachmentId),
  ).trim();
}

/** Under a user message whose turn failed. A reason that is missing or not safe to show uses the fallback. */
function TurnFailure({ reason }: { reason: string | undefined }) {
  const { t, errorMessage } = useText();
  const [danger] = useCSSVariable(["--openbot-danger-text"]);
  const text = errorMessage(reason, t("mobile.chat.failure.fallback"));
  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLabel={`${t("mobile.chat.failure.title")}. ${text}`}
      className="flex-row items-start gap-1.5 self-end px-1"
    >
      <CircleX size={14} color={String(danger)} strokeWidth={2} style={{ marginTop: 2 }} />
      <Typography.Paragraph type="body-xs" numberOfLines={6} className="shrink text-danger-text">
        {text}
      </Typography.Paragraph>
    </View>
  );
}

/** The motion state that only the screen reads. It changes while the reader scrolls. */
const SCREEN_MOTION = new Set(["atLatest"]);
const LIST_IGNORED_PROPS = new Set(["motion"]);

/** Whether the props or the motion state hold the same values, apart from the keys in `ignored`. */
function sameValues<T extends object>(a: T, b: T, ignored?: ReadonlySet<string>): boolean {
  let countA = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    countA += 1;
    if (ignored?.has(key)) continue;
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) return false;
  }
  let countB = 0;
  for (const key in b) {
    if (Object.hasOwn(b, key)) countB += 1;
  }
  return countA === countB;
}

/**
 * The list draws again when a prop changes, but not when only the motion state that the screen
 * reads changes. Remove a key from `SCREEN_MOTION` before the list reads it.
 */
function sameListProps(previous: ChatMessageListProps, next: ChatMessageListProps): boolean {
  return sameValues(previous, next, LIST_IGNORED_PROPS) && sameValues(previous.motion, next.motion, SCREEN_MOTION);
}

const NO_APPROVALS: readonly PendingApproval[] = [];
const NO_BROWSER_REQUESTS: readonly BrowserTakeoverRequest[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_ACTIVITY_SPECS: readonly ChatActivitySpec[] = [];

function sameActivitySpecs(left: readonly ChatActivitySpec[], right: readonly ChatActivitySpec[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (
      !a ||
      !b ||
      a.key !== b.key ||
      a.label !== b.label ||
      a.accessibilityLabel !== b.accessibilityLabel ||
      a.agent !== b.agent ||
      a.mood !== b.mood ||
      a.online !== b.online ||
      a.animateAvatar !== b.animateAvatar ||
      a.shimmer !== b.shimmer
    ) {
      return false;
    }
  }
  return true;
}

export const ChatMessageList = memo(function ChatMessageList({
  upload,
  outboxStatuses,
  target,
  rowsShown,
  accessibilityHidden = false,
  activity,
  activities,
  agents,
  motion,
  sending,
  awaitingTurn,
  keyboardOffset,
  canSend,
  online,
  appActive,
  activeTurnId,
  questionForm,
  onSelectQuestion,
  activityAccessory,
  approvals = NO_APPROVALS,
  browserRequests = NO_BROWSER_REQUESTS,
  serverName = "",
  onRespondApproval,
  fieldBackground,
  foreground,
  historyState,
  messages,
  messageAliases,
  referenceMessages,
  hasOlder,
  olderLoading,
  olderError,
  onLoadOlder,
  muted,
  raised,
  showStarter,
  topInset,
  onDismissStarter,
  onSelectStarter,
  onSendMessage,
  onRetryHistory,
  onReply,
  onOpenThread,
  onReact,
  selectingMessageId = null,
  onSelectText,
  onSelectionChange,
  onNativeSelection,
  onDismissSelection,
  focusMessageId = null,
  onFocusPlaced,
  firstUnreadMessageId = null,
  unreadCount,
  channelActions,
}: ChatMessageListProps) {
  const { t, sourceText } = useText();
  const isFocused = useIsFocused();
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const messagesById = useMemo(
    () => indexChatMessages(messages, messageAliases, referenceMessages),
    [messages, messageAliases, referenceMessages],
  );
  const [messageLookup] = useState(() => createMessageLookupStore(messagesById));
  useLayoutEffect(() => {
    messageLookup.publish(messagesById);
  }, [messageLookup, messagesById]);
  const [screenReaderEnabled, setScreenReaderEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (active) setScreenReaderEnabled(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", setScreenReaderEnabled);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  const announcedPromptId = useRef<string | null>(null);
  useEffect(() => () => stopReadAloud(), []);
  useEffect(() => {
    const promptId = questionForm?.messageId ?? null;
    if (!questionForm?.question || !promptId || announcedPromptId.current === promptId) return;
    announcedPromptId.current = promptId;
    AccessibilityInfo.announceForAccessibility(
      t("mobile.chat.question.inputRequired", { question: questionForm.question.question }),
    );
  }, [questionForm?.messageId, questionForm?.question, t]);
  const announcedApprovals = useRef(new Set<string>());
  useEffect(() => {
    for (const approval of approvals) {
      const key = String(approval.requestId);
      if (announcedApprovals.current.has(key)) continue;
      announcedApprovals.current.add(key);
      AccessibilityInfo.announceForAccessibility(
        t("mobile.chat.approval.inputRequired", {
          name: agentsById.get(approval.agentId)?.name ?? target.name,
          title: approvalTitle(approval, t),
        }),
      );
    }
  }, [approvals, agentsById, target.name, t]);
  const { theme: listTheme } = useUniwind();
  const [themeForegroundColor, themeMutedColor, accentColorVar, accentTextColorVar] = useCSSVariable([
    "--openbot-text-primary",
    "--openbot-text-muted",
    "--openbot-accent",
    "--openbot-accent-text",
  ]);
  const userBubbleHue = resolveAtelierAgentHue(target.kind === "agent" ? target.avatarSeed : target.id, listTheme);
  const userForeground = userBubbleHue.fg;
  const themeForeground = String(themeForegroundColor);
  const themeMuted = String(themeMutedColor);
  const accentColor = String(accentColorVar);
  const accentTextColor = String(accentTextColorVar);
  const reducedMotion = useReducedMotion();
  const textReveal = useMotionPreference("textReveal");
  const animateMessages = isFocused && online && appActive;
  const replyHaptics = useReplyHaptics(animateMessages && historyState === "ready" && motion.responseVisible);
  const conversationKey = JSON.stringify([target.serverId, target.kind, target.id]);
  const conversationKeyRef = useRef(conversationKey);
  conversationKeyRef.current = conversationKey;
  const [openExchangeState, setOpenExchangeState] = useState<{
    conversationKey: string;
    message: ExchangeMarker;
  } | null>(null);
  const openExchange = openExchangeState?.conversationKey === conversationKey ? openExchangeState.message : null;
  const closeExchangeDetail = useCallback(() => setOpenExchangeState(null), []);
  const replySession = useMemo(
    () => ({ key: conversationKey, progress: new Map<string, number>(), revealed: new Set<string>() }),
    [conversationKey],
  );
  const [revealedState, setRevealedState] = useState<{ session: typeof replySession; ids: ReadonlySet<string> }>({
    session: replySession,
    ids: NO_IDS,
  });
  const revealedIds = revealedState.session === replySession ? revealedState.ids : NO_IDS;
  const markRevealed = useCallback(
    (id: string) => {
      if (replySession.revealed.has(id)) return;
      replySession.revealed.add(id);
      setRevealedState({ session: replySession, ids: new Set(replySession.revealed) });
    },
    [replySession],
  );
  const arrivals = useMessageArrivals(replySession.key, messages, animateMessages && historyState === "ready");
  const agentColorMessages = useAgentColorMessages((state) => state.enabled);
  const userBubbleColor = userBubbleHue.tile;
  const appearance = useConnectionAppearance(!canSend);
  const red = Number.parseInt(userBubbleColor.slice(1, 3), 16);
  const green = Number.parseInt(userBubbleColor.slice(3, 5), 16);
  const blue = Number.parseInt(userBubbleColor.slice(5, 7), 16);
  const gray = red * 0.213 + green * 0.715 + blue * 0.072;
  const userBubbleStyle = useAnimatedStyle(() => {
    const { saturation } = appearance.get();
    const r = Math.round(gray + (red - gray) * saturation);
    const g = Math.round(gray + (green - gray) * saturation);
    const b = Math.round(gray + (blue - gray) * saturation);
    // Fade the color while keeping message text fully readable.
    return { backgroundColor: `rgb(${r}, ${g}, ${b})` };
  });

  const [expandedBackgroundFolds, setExpandedBackgroundFolds] = useState<ReadonlySet<string>>(
    () => new Set(expandedBackgroundFoldIds),
  );
  // Auto-expand any collapsed background fold that contains a focused search message.
  useEffect(() => {
    if (!focusMessageId) return;
    const match = messages.find(
      (message) =>
        message.kind === "background-fold" &&
        !expandedBackgroundFoldIds.has(message.foldKey) &&
        chatRowIndex(message.items, focusMessageId) >= 0,
    );
    if (match?.kind === "background-fold") {
      expandedBackgroundFoldIds.add(match.foldKey);
      setExpandedBackgroundFolds(new Set(expandedBackgroundFoldIds));
    }
  }, [focusMessageId, messages]);

  const visibleMessages = useMemo<VisibleMessage[]>(() => {
    const expanded = expandBackgroundFolds(messages, expandedBackgroundFolds);
    const nonThinking = expanded.filter(
      (message): message is Exclude<ChatMessage, { kind: "thinking" }> => message.kind !== "thinking",
    );
    const grouped = groupExchangeMarkers(nonThinking, firstUnreadMessageId);
    const withUnread = withUnreadDivider(grouped, firstUnreadMessageId, unreadCount);
    return withUnread === grouped ? grouped : [...withUnread];
  }, [messages, expandedBackgroundFolds, firstUnreadMessageId, unreadCount]);
  // Every image of the loaded messages, in chat order, for the viewer's carousel.
  const images = useMemo(() => conversationImages(visibleMessages), [visibleMessages]);
  // Frame 1 commits no message rows so native navigation begins the open/replace transition on the
  // next vsync without blocking JS on Markdown parsing. Frame 2 mounts the latest opening rows, and
  // the full list expands once `rowsShown` flips.
  const [openingShown, setOpeningShown] = useState(false);
  useEffect(() => {
    if (rowsShown || openingShown) return;
    const frame = requestAnimationFrame(() => setOpeningShown(true));
    return () => cancelAnimationFrame(frame);
  }, [rowsShown, openingShown]);
  const startsAtEnd = motion.startsAtEnd;
  // The list renders only the rows in and near the view, so it gets every loaded message.
  const rows = useMemo(
    () => (rowsShown ? visibleMessages : openingShown && startsAtEnd ? openingRows(visibleMessages) : NO_ROWS),
    [rowsShown, openingShown, startsAtEnd, visibleMessages],
  );
  const tailIndex = rows.findLastIndex((message) => message.kind === "message" && message.author === "user");
  const focusIndex = focusMessageId ? chatRowIndex(rows, focusMessageId) : -1;
  const canLoadOlder = online && hasOlder && !olderLoading;
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerHighlight = useCallback((rowId: string) => {
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    setHighlightedMessageId(rowId);
    highlightTimer.current = setTimeout(() => {
      highlightTimer.current = null;
      setHighlightedMessageId((current) => (current === rowId ? null : current));
    }, 2_600);
  }, []);
  useEffect(
    () => () => {
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    },
    [],
  );
  // The chat opens at the row of a message from search after the list has its rows in place.
  const placedFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focusMessageId) placedFocus.current = null;
  }, [focusMessageId]);
  const focusId = historyState === "ready" && rowsShown && focusIndex >= 0 ? (rows[focusIndex]?.id ?? null) : null;
  const focusHandlers = useRef({ openAt: motion.openAt, onFocusPlaced });
  focusHandlers.current = { openAt: motion.openAt, onFocusPlaced };
  useEffect(() => {
    if (!focusId || !motion.listPlaced || placedFocus.current === focusId) return;
    placedFocus.current = focusId;
    triggerHighlight(focusId);
    // The search hold ends after the row is in view, so the chat does not move to the latest message first.
    void focusHandlers.current.openAt(focusIndex).then(() => focusHandlers.current.onFocusPlaced?.());
  }, [focusId, focusIndex, motion.listPlaced, triggerHighlight]);
  const header = topInset + 84;
  // The latest user message can always move to the top of the chat: the list adds blank space
  // under it while the rows after it are shorter than the screen.
  const anchoredEndSpace = useMemo<AnchoredEndSpaceConfig | undefined>(
    () =>
      tailIndex >= 0 ? { anchorIndex: tailIndex, anchorOffset: header, onReady: motion.onAnchorReady } : undefined,
    [tailIndex, header, motion.onAnchorReady],
  );
  const sharedValues = useMemo(() => ({ scrollOffset: motion.scrollOffset }), [motion.scrollOffset]);
  const screen = useWindowDimensions();
  const estimatedListSize = useMemo(
    () => ({ width: screen.width, height: screen.height }),
    [screen.width, screen.height],
  );
  const onListReady = motion.onListReady;
  const hasRows = rows.length > 0;
  const onReady = useCallback(() => onListReady(hasRows), [onListReady, hasRows]);
  const selectionArea = useRef<ViewInstance | null>(null);
  const hostIdByRowId = useMemo(
    () => new Map([...messageAliases].map(([hostId, rowId]) => [rowId, hostId])),
    [messageAliases],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const aliasesRef = useRef(messageAliases);
  aliasesRef.current = messageAliases;
  const hostIdByRowIdRef = useRef(hostIdByRowId);
  hostIdByRowIdRef.current = hostIdByRowId;
  const targetRef = useRef(target);
  targetRef.current = target;
  const translateRef = useRef(t);
  translateRef.current = t;
  const actionHandlers = useRef({
    onReply,
    onOpenThread,
    onReact,
    onSelectText,
    onSelectionChange,
    onNativeSelection,
    onSelectQuestion,
    onSendMessage,
    channelActions,
    openAt: motion.openAt,
    triggerHighlight,
  });
  actionHandlers.current = {
    onReply,
    onOpenThread,
    onReact,
    onSelectText,
    onSelectionChange,
    onNativeSelection,
    onSelectQuestion,
    onSendMessage,
    channelActions,
    openAt: motion.openAt,
    triggerHighlight,
  };
  const actions = useMemo<MessageRowShared["actions"]>(
    () => ({
      reply: (message) => actionHandlers.current.onReply?.(message),
      openThread: (message) => actionHandlers.current.onOpenThread?.(message),
      selectQuestion: (messageId) => actionHandlers.current.onSelectQuestion?.(messageId),
      sendMessage: (text) => actionHandlers.current.onSendMessage?.(text),
      react: async (message, emoji) => actionHandlers.current.onReact?.(message, emoji),
      channelReact: (message, emoji) => actionHandlers.current.channelActions?.onToggleReaction?.(message, emoji),
      editMessage: (message) => actionHandlers.current.channelActions?.onEditMessage?.(message),
      deleteMessage: (message) => actionHandlers.current.channelActions?.onDeleteMessage?.(message),
      markUnread: (message) => actionHandlers.current.channelActions?.onMarkUnread?.(message),
      togglePin: (message) => actionHandlers.current.channelActions?.onTogglePin?.(message),
      toggleSave: (message) => actionHandlers.current.channelActions?.onToggleSave?.(message),
      toggleFollowThread: (message) => actionHandlers.current.channelActions?.onToggleFollowThread?.(message),
      copyLink: (message) => actionHandlers.current.channelActions?.onCopyLink?.(message),
      copyAgentMessageLink: (message) => {
        const currentTarget = targetRef.current;
        if (currentTarget.kind !== "agent") return;
        const resolvedMessageId = hostIdByRowIdRef.current.get(message.id) ?? message.id;
        const url = createWorkspaceLinkUrl("https://openbot.run", {
          kind: "agent",
          hostId: currentTarget.serverId,
          agentId: currentTarget.id,
          messageId: resolvedMessageId,
        });
        void Clipboard.setStringAsync(url)
          .then(() => haptics.notification("success"))
          .catch((error: unknown) => {
            void haptics.notification("error");
            const tr = translateRef.current;
            showFailureAlert(error, "turn", tr("mobile.chat.message.copyFailed"), tr("mobile.chat.copyFailedMessage"));
          });
      },
      openThreadRoot: (threadRootId) => actionHandlers.current.channelActions?.onOpenThreadRoot?.(threadRootId),
      jumpToMessage: (messageId) => {
        const mappedId = aliasesRef.current.get(messageId) ?? messageId;
        const index = chatRowIndex(rowsRef.current, mappedId);
        if (index < 0) return;
        const row = rowsRef.current[index];
        void haptics.selection();
        void actionHandlers.current.openAt(index);
        if (row) actionHandlers.current.triggerHighlight(row.id);
      },
      openExchangeDetail: (message) => setOpenExchangeState({ conversationKey: conversationKeyRef.current, message }),
      toggleBackgroundFold: (foldKey) => {
        if (expandedBackgroundFoldIds.has(foldKey)) expandedBackgroundFoldIds.delete(foldKey);
        else expandedBackgroundFoldIds.add(foldKey);
        setExpandedBackgroundFolds(new Set(expandedBackgroundFoldIds));
      },
      selectText: (message) => actionHandlers.current.onSelectText?.(message),
      selectionChange: (selected) => actionHandlers.current.onSelectionChange?.(selected),
      nativeSelection: (message, selected) => actionHandlers.current.onNativeSelection?.(message, selected),
      selectionArea: (view) => {
        selectionArea.current = view;
      },
    }),
    [],
  );
  // A tap, not a scroll, outside the selected text ends the selection. Touch events only listen, so
  // the tap still reaches the button or the text under it.
  const touchStart = useRef<{ x: number; y: number; time: number } | null>(null);
  const dismissSelection = useRef(onDismissSelection);
  dismissSelection.current = onDismissSelection;
  const onTouchStart = ({ nativeEvent }: GestureResponderEvent) => {
    touchStart.current = { x: nativeEvent.pageX, y: nativeEvent.pageY, time: nativeEvent.timestamp };
  };
  const onTouchEnd = ({ nativeEvent }: GestureResponderEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    const area = selectionArea.current;
    if (!start || !area || !dismissSelection.current) return;
    const moved = Math.hypot(nativeEvent.pageX - start.x, nativeEvent.pageY - start.y);
    if (moved > TAP_SLOP || nativeEvent.timestamp - start.time > TAP_DURATION_MS) return;
    const { pageX, pageY } = nativeEvent;
    area.measureInWindow((x, y, width, height) => {
      // The selection handles stand out of the row, so a touch near it is still on the selection.
      const inside =
        pageX >= x - HANDLE_MARGIN &&
        pageX <= x + width + HANDLE_MARGIN &&
        pageY >= y - HANDLE_MARGIN &&
        pageY <= y + height + HANDLE_MARGIN;
      if (!inside) dismissSelection.current?.();
    });
  };
  const animationActive = animateMessages && motion.responseVisible;
  // The parent passes new handler functions on each render. The rows call them through
  // `actionHandlers`, so only their presence keeps `shared`, and every row, from rendering again.
  const canReply = Boolean(onReply);
  const canOpenThread = Boolean(onOpenThread);
  const canReact = Boolean(onReact);
  const canChannelReact = Boolean(channelActions?.onToggleReaction);
  const canEditMessage = Boolean(channelActions?.onEditMessage);
  const canDeleteMessage = Boolean(channelActions?.onDeleteMessage);
  const canDeleteAnyMessage = Boolean(channelActions?.canDeleteAny);
  const canMarkUnread = Boolean(channelActions?.onMarkUnread);
  const canTogglePin = Boolean(channelActions?.onTogglePin);
  const canToggleSave = Boolean(channelActions?.onToggleSave);
  const canToggleFollowThread = Boolean(channelActions?.onToggleFollowThread);
  const canCopyLink = Boolean(channelActions?.onCopyLink);
  const canOpenThreadRoot = Boolean(channelActions?.onOpenThreadRoot);
  const isDirectConversation = Boolean(channelActions?.isDirectConversation);
  const showChannelSteps = Boolean(channelActions?.showSteps);
  const savedMessageIds = channelActions?.savedMessageIds;
  const followedThreadIds = channelActions?.followedThreadIds;
  const canSelectText = Boolean(onSelectText);
  const canSelectQuestion = Boolean(onSelectQuestion);
  const canSendMessage = Boolean(onSendMessage);
  const listWidth = screen.width - LIST_PADDING * 2;
  const isThread = target.kind === "channel" && Boolean(target.threadRootId);
  const remoteContent = useRemoteChatContent(target.serverId);
  const shared = useMemo<MessageRowShared>(
    () => ({
      agents,
      agentsById,
      serverId: target.serverId,
      remoteContent,
      channelId: target.kind === "channel" ? target.id : undefined,
      isThread,
      isDirectConversation,
      showChannelSteps,
      agentId: target.kind === "agent" ? target.id : undefined,
      askerName: target.kind === "agent" ? target.name : undefined,
      isChannel: target.kind === "channel",
      canSend,
      accentColor,
      accentTextColor,
      muted,
      themeMuted,
      foreground,
      userForeground,
      // A channel has no one agent color for the reader's messages.
      userBubbleStyle: target.kind === "agent" && agentColorMessages ? userBubbleStyle : undefined,
      attachmentTint:
        target.kind === "agent" && agentColorMessages
          ? { color: userBubbleColor, foreground: userForeground }
          : undefined,
      firstMessageStyle: motion.firstMessageStyle,
      animationActive,
      playbackActive: animationActive && textReveal && !screenReaderEnabled,
      textReveal,
      replySession,
      markRevealed,
      replyHaptics,
      canReply,
      canOpenThread,
      canReact,
      canChannelReact,
      canEditMessage,
      canDeleteMessage,
      canDeleteAnyMessage,
      canMarkUnread,
      canTogglePin,
      canToggleSave,
      canToggleFollowThread,
      canCopyLink,
      canOpenThreadRoot,
      canSelectText,
      canSelectQuestion,
      canSendMessage,
      listWidth,
      actions,
    }),
    [
      agents,
      agentsById,
      target.kind,
      target.id,
      target.name,
      target.serverId,
      remoteContent,
      isThread,
      isDirectConversation,
      showChannelSteps,
      canSend,
      accentColor,
      accentTextColor,
      muted,
      themeMuted,
      foreground,
      userForeground,
      userBubbleStyle,
      userBubbleColor,
      agentColorMessages,
      motion.firstMessageStyle,
      screenReaderEnabled,
      animationActive,
      textReveal,
      replySession,
      markRevealed,
      replyHaptics,
      canReply,
      canOpenThread,
      canReact,
      canChannelReact,
      canEditMessage,
      canDeleteMessage,
      canDeleteAnyMessage,
      canMarkUnread,
      canTogglePin,
      canToggleSave,
      canToggleFollowThread,
      canCopyLink,
      canOpenThreadRoot,
      canSelectText,
      canSelectQuestion,
      canSendMessage,
      listWidth,
      actions,
    ],
  );
  const pendingReveal = visibleMessages.some((message) =>
    awaitingFirstWord(message, shared, arrivals.has(message.id), revealedIds.has(message.id)),
  );
  const { responseStyle, responseVisible } = motion;
  // The prompt controller is a new object on each render. Without a prompt it is left out, so the
  // list does not render every row again.
  const promptController = questionForm?.messageId ? questionForm : undefined;
  const responseIdKey = useMemo(() => {
    if (tailIndex < 0 || tailIndex >= rows.length - 1) return "";
    let key = "";
    for (let index = tailIndex + 1; index < rows.length; index += 1) {
      const row = rows[index];
      if (row) key += `${row.id}\n`;
    }
    return key;
  }, [rows, tailIndex]);
  const responseIds = useMemo<ReadonlySet<string>>(
    () => (responseIdKey ? new Set(responseIdKey.slice(0, -1).split("\n")) : NO_IDS),
    [responseIdKey],
  );
  // The opening rows do not start at the first message of the chat. Ignore leading dividers.
  const firstContentIndex = rows.findIndex((row) => row.kind !== "day-divider" && row.kind !== "unread-divider");
  const firstUserId =
    rowsShown && tailIndex >= 0 && tailIndex === firstContentIndex && !hasOlder ? (rows[tailIndex]?.id ?? null) : null;
  const lastContentMessage = messages.findLast((message) => message.kind !== "notice");
  const keepWorkingRowId =
    canSend && !activeTurnId && !sending && !awaitingTurn && lastContentMessage?.kind === "plan-stopped"
      ? lastContentMessage.id
      : null;
  const rowContext = useMemo<RowContextValue>(
    () => ({
      shared,
      arrivals,
      revealedIds,
      responseIds,
      responseVisible,
      responseStyle,
      firstUserId,
      messageLookup,
      savedMessageIds,
      followedThreadIds,
      expandedBackgroundFolds,
      keepWorkingRowId,
      highlightedMessageId,
      promptController,
      upload,
      outboxStatuses,
      selectingMessageId,
    }),
    [
      shared,
      arrivals,
      revealedIds,
      responseIds,
      responseVisible,
      responseStyle,
      firstUserId,
      messageLookup,
      savedMessageIds,
      followedThreadIds,
      expandedBackgroundFolds,
      keepWorkingRowId,
      highlightedMessageId,
      promptController,
      upload,
      outboxStatuses,
      selectingMessageId,
    ],
  );
  const activitySpec = (activity?: MobileAgentActivity): ChatActivitySpec | null => {
    const latestThinking = messages.findLast(
      (message) => message.kind === "thinking" && message.turnId === (activity?.turnId ?? activeTurnId),
    );
    // In a channel, only the reply of this activity's agent counts.
    const replying = messages.some(
      (message) =>
        isStreamingReply(message) &&
        message.kind === "message" &&
        message.body.trim() &&
        (!activity?.agentId || !message.speaker || message.speaker.id === activity.agentId),
    );
    // One run of text, as desktop shows it: the row clamps the label, and blank lines would fill it.
    const thinkingDetail =
      !replying && latestThinking?.kind === "thinking"
        ? latestThinking.steps.at(-1)?.text.replace(/\s+/gu, " ").trim()
        : null;
    const activityLabel =
      sending && !activity
        ? t("common.sending")
        : activity?.phase === "waiting"
          ? // The reason of the wait names it first. A channel has no active turn of its own.
            activity.reason === "question" ||
            messages.some(
              (message) =>
                message.kind === "question" &&
                !message.prompt.resolution &&
                message.turnId === (activity.turnId ?? activeTurnId),
            )
            ? t("mobile.chat.activity.waitingForAnswer")
            : activity.reason === "approval" ||
                approvals.some((approval) => approval.agentId === (activity.agentId ?? target.id))
              ? t("mobile.chat.activity.waitingForApproval")
              : activity.reason === "takeover" ||
                  browserRequests.some((request) => request.agentId === (activity.agentId ?? target.id))
                ? t("mobile.chat.activity.waitingForBrowser")
                : t("mobile.chat.activity.waitingOnDesktop")
          : thinkingDetail
            ? thinkingDetail
            : activity?.phase === "responding"
              ? t("mobile.chat.activity.responding")
              : activity?.detail
                ? sourceText(activity.detail)
                : replying
                  ? t("mobile.chat.activity.responding")
                  : t("mobile.chat.activity.thinking");
    const activityAgent = activity?.agentId
      ? agentsById.get(activity.agentId)
      : target.kind === "agent"
        ? target
        : undefined;
    // As on desktop, the conversation's own turn keeps the row: turn events can arrive late.
    if (!(activity || sending || awaitingTurn || activeTurnId || messages.some(isStreamingReply) || pendingReveal))
      return null;
    return {
      // The agent, not the signal that reported it: a turn moves from the local send flag to the
      // host's activity to the reply without remounting the avatar.
      key: activity?.agentId ?? activityAgent?.id ?? target.id,
      label: activityLabel,
      accessibilityLabel: `${activityAgent?.name ?? target.name}: ${activityLabel}`,
      agent: activityAgent,
      mood: animateMessages ? agentActivityMood(activity) : "idle",
      online,
      animateAvatar: animateMessages,
      shimmer:
        animateMessages &&
        motion.historyVisible &&
        motion.responseVisible &&
        !reducedMotion &&
        activity?.phase !== "waiting",
    };
  };
  const liveActivitySpecs = (activities?.length ? activities : [activity]).flatMap(
    (entry) => activitySpec(entry) ?? [],
  );
  const [stableLiveActivityRows, setStableLiveActivityRows] = useState<readonly ChatActivitySpec[]>(() =>
    liveActivitySpecs.length === 0 ? NO_ACTIVITY_SPECS : liveActivitySpecs,
  );
  if (!sameActivitySpecs(stableLiveActivityRows, liveActivitySpecs)) {
    setStableLiveActivityRows(liveActivitySpecs.length === 0 ? NO_ACTIVITY_SPECS : liveActivitySpecs);
  }
  const activityRows = useActivityPresence(stableLiveActivityRows);
  const startReachedEnabled = rowsShown && motion.historyVisible && canLoadOlder && !olderError && motion.userScrolled;
  const onStartReached = useCallback(() => {
    if (startReachedEnabled) onLoadOlder();
  }, [startReachedEnabled, onLoadOlder]);
  const contentContainerStyle = useMemo(() => ({ paddingHorizontal: LIST_PADDING, paddingTop: header }), [header]);
  const listHeaderComponent = useMemo(
    () => (
      <>
        {hasOlder ? (
          <View className="items-center pb-3">
            <Button variant="tertiary" isDisabled={!canLoadOlder} onPress={onLoadOlder}>
              <Button.Label>
                {olderLoading
                  ? t("mobile.chat.history.loadingOlder")
                  : olderError
                    ? t("mobile.chat.history.retryOlder")
                    : t("mobile.chat.history.loadOlder")}
              </Button.Label>
            </Button>
          </View>
        ) : null}
        {historyState === "connecting" || historyState === "loading" ? (
          <View
            className="flex-1 items-center justify-center py-12"
            accessible
            accessibilityLabel={
              historyState === "connecting" ? t("mobile.chat.history.connecting") : t("mobile.chat.history.loading")
            }
            accessibilityState={{ busy: true }}
          >
            <Spinner size="sm" />
          </View>
        ) : historyState === "error" ? (
          <View className="flex-1 items-center justify-center gap-2">
            <Typography.Paragraph align="center" className="text-text-secondary">
              {t("mobile.chat.history.loadFailed")}
            </Typography.Paragraph>
            <Button variant="tertiary" onPress={onRetryHistory}>
              <Button.Label>{t("common.tryAgain")}</Button.Label>
            </Button>
          </View>
        ) : null}
      </>
    ),
    [hasOlder, canLoadOlder, onLoadOlder, olderLoading, olderError, historyState, onRetryHistory, t],
  );
  const listFooterComponent = useMemo(
    () => (
      <>
        <Animated.View style={motion.responseStyle}>
          {activityRows.map((spec) => (
            <ChatActivityRow
              key={spec.key}
              spec={spec}
              foreground={foreground ?? themeForeground}
              muted={muted ?? themeMuted}
            />
          ))}
        </Animated.View>
        {activityAccessory}
        {onRespondApproval && approvals.length ? (
          <View className="gap-3 pb-3">
            {approvals.map((approval) => (
              <ChatApprovalCard
                key={String(approval.requestId)}
                approval={approval}
                agentName={agentsById.get(approval.agentId)?.name ?? target.name}
                showAgentName={target.kind === "channel"}
                serverId={target.serverId}
                serverName={serverName}
                canAnswer={canSend}
                respond={(decision) => onRespondApproval(approval, decision)}
              />
            ))}
          </View>
        ) : null}
        {showStarter ? (
          <View
            className="gap-4 rounded-[26px] p-4"
            style={{ backgroundColor: fieldBackground, borderCurve: "continuous" }}
          >
            <View className="flex-row items-start gap-3">
              <View className="min-w-0 flex-1 gap-1">
                <Typography.Heading type="h4">{t("mobile.chat.starter.title")}</Typography.Heading>
                <Typography.Paragraph className="text-text-secondary">
                  {t("mobile.chat.starter.body")}
                </Typography.Paragraph>
              </View>
              <Pressable
                accessibilityLabel={t("mobile.chat.starter.dismiss")}
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => {
                  void haptics.selection();
                  onDismissStarter();
                }}
              >
                <X color={String(muted)} size={21} strokeWidth={1.8} />
              </Pressable>
            </View>

            <View className="overflow-hidden rounded-[18px]" style={{ backgroundColor: raised }}>
              {STARTER_OPTIONS.map((option, index) => (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !canSend }}
                  disabled={!canSend}
                  className="flex-row gap-3 px-3 py-3"
                  style={({ pressed }) => ({
                    borderBottomColor: index < STARTER_OPTIONS.length - 1 ? String(muted) : "transparent",
                    borderBottomWidth: index < STARTER_OPTIONS.length - 1 ? 0.5 : 0,
                    opacity: !canSend ? 0.45 : pressed ? 0.55 : 1,
                  })}
                  onPress={() => onSelectStarter(t(option.label))}
                >
                  <View className="size-7 items-center justify-center rounded-lg bg-control">
                    <Typography.Paragraph type="body-xs" className="text-text-secondary">
                      {String.fromCharCode(65 + index)}
                    </Typography.Paragraph>
                  </View>
                  <View className="min-w-0 flex-1">
                    <Typography.Paragraph weight="medium">{t(option.label)}</Typography.Paragraph>
                    <Typography.Paragraph type="body-xs" className="text-text-secondary">
                      {t(option.detail)}
                    </Typography.Paragraph>
                  </View>
                </Pressable>
              ))}
            </View>

            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("mobile.chat.starter.orAnswer")}
            </Typography.Paragraph>
          </View>
        ) : null}
      </>
    ),
    [
      motion.responseStyle,
      activityRows,
      foreground,
      themeForeground,
      muted,
      themeMuted,
      activityAccessory,
      onRespondApproval,
      approvals,
      agentsById,
      target.name,
      target.kind,
      target.serverId,
      serverName,
      canSend,
      showStarter,
      fieldBackground,
      raised,
      onDismissStarter,
      onSelectStarter,
      t,
    ],
  );

  return (
    <Animated.View
      onTouchStart={selectingMessageId ? onTouchStart : undefined}
      onTouchEnd={selectingMessageId ? onTouchEnd : undefined}
      style={[{ flex: 1 }, historyState === "ready" ? motion.historyStyle : undefined]}
      accessibilityElementsHidden={accessibilityHidden || (historyState === "ready" && !motion.historyVisible)}
      importantForAccessibility={
        !accessibilityHidden && (historyState !== "ready" || motion.historyVisible) ? "auto" : "no-hide-descendants"
      }
    >
      <ChatImageViewerProvider serverId={target.serverId} images={images}>
        {/* The history hides only once it is ready: a loading list shows what it has. */}
        <HistoryShownContext value={historyState !== "ready" || motion.historyVisible}>
          <RowContext value={rowContext}>
            <KeyboardAwareLegendList
              ref={motion.listRef}
              data={rows}
              // A new data set when the latest messages replace a window around a searched message.
              dataKey={`${conversationKey}:${motion.latestGeneration}`}
              keyExtractor={rowKey}
              getItemType={rowType}
              renderItem={renderRow}
              // Rows hold their own state: reveal progress, selection, media and animated sizes. A row
              // reused for another message would show the state of the message before it.
              recycleItems={false}
              estimatedItemSize={ESTIMATED_ROW_SIZE}
              estimatedListSize={estimatedListSize}
              drawDistance={Math.round(screen.height * (rowsShown ? DRAW_SCREENS : INITIAL_DRAW_SCREENS))}
              experimental_adaptiveRender={ADAPTIVE_RENDER}
              // A reply can be many times taller than the estimate. Until the list has its size, the row
              // is laid out but not drawn, so the reader never sees it cut by the next row.
              experimental_hideItemsUntilMeasured
              initialScrollAtEnd={motion.startsAtEnd}
              anchoredEndSpace={anchoredEndSpace}
              maintainVisibleContentPosition={KEEP_VISIBLE_POSITION}
              maintainScrollAtEnd={motion.followsEnd ? FOLLOW_END : false}
              sharedValues={sharedValues}
              contentInsetEndAdjustment={motion.composerHeight}
              keyboardOffset={keyboardOffset}
              keyboardLiftBehavior={motion.keyboardLiftBehavior}
              applyWorkaroundForContentInsetHitTestBug
              automaticallyAdjustKeyboardInsets={false}
              onReady={onReady}
              onStartReached={startReachedEnabled ? onStartReached : undefined}
              onStartReachedThreshold={0.5}
              style={LIST_STYLE}
              contentContainerStyle={contentContainerStyle}
              contentInsetAdjustmentBehavior="never"
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              alwaysBounceVertical
              onContentSizeChange={motion.onContentSizeChange}
              onLayout={motion.onViewportLayout}
              onScrollBeginDrag={motion.onScrollBeginDrag}
              onScrollEndDrag={motion.onScrollEndDrag}
              onMomentumScrollEnd={motion.onScrollEndDrag}
              showsVerticalScrollIndicator={false}
              ListHeaderComponent={listHeaderComponent}
              ListFooterComponent={listFooterComponent}
            />
          </RowContext>
        </HistoryShownContext>
        {openExchange ? (
          <ExchangeDetailModal
            message={openExchange}
            agents={agents}
            agentsById={agentsById}
            serverId={target.serverId}
            onClose={closeExchangeDetail}
          />
        ) : null}
      </ChatImageViewerProvider>
    </Animated.View>
  );
}, sameListProps);
