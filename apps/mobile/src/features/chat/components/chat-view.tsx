import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { type BusyMessageMode, DEFAULT_BUSY_MESSAGE_MODE, WORKSPACE_SHARED_SECRET_SCOPE } from "@openbot/contracts/ipc";
import { markdownPlainText } from "@openbot/contracts/markdown-preview-text";
import { type FoundSecret, freeSecretName, scanForSecrets } from "@openbot/contracts/secret-hygiene";
import { serializeSelectionInstruction } from "@openbot/contracts/selection-instruction";
import { type CauseCode, classifyFailure, type FailureProperties } from "@openbot/telemetry";
import { useQueryClient } from "@tanstack/react-query";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { router, useIsFocused } from "expo-router";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { type ParamListBase, useNavigation } from "expo-router/react-navigation";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import X from "lucide-react-native/icons/x";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Keyboard, type LayoutChangeEvent, Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardGestureArea } from "react-native-keyboard-controller";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useUniwind } from "uniwind";
import { resolveAtelierAgentHue } from "@/features/agents/components/atelier-face";
import { MobileConversationAnalytics } from "@/features/analytics/conversation";
import { reportMobileNotification } from "@/features/analytics/failure-reports";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import { useBrowserFeature } from "@/features/browser/components/use-browser-feature";
import { channelRecipient } from "@/features/channels/model/channel-draft";
import type { ApprovalDecision } from "@/features/chat/components/chat-approval-card";
import {
  ChatComposer,
  type MentionChannel,
  type MentionMember,
  type MentionSkill,
} from "@/features/chat/components/chat-composer";
import { ChatGlassIconButton } from "@/features/chat/components/chat-glass-icon-button";
import { CHAT_HEADER_TICKET_EXTRA_HEIGHT, ChatHeader } from "@/features/chat/components/chat-header";
import { type ChannelMessageHandlers, ChatMessageList } from "@/features/chat/components/chat-message-list";
import { useChatAttachments } from "@/features/chat/components/use-chat-attachments";
import { useChatMotion } from "@/features/chat/components/use-chat-motion";
import type { QuestionPromptController } from "@/features/chat/components/use-question-prompt";
import { useOutbox } from "@/features/chat/context/outbox-context";
import { usePublishedQueuedChat } from "@/features/chat/context/queued-messages-context";
import {
  type ChatBubbleMessage,
  type ChatMessage,
  chatRowIndex,
  type PendingChatMessage,
  presentChatMessages,
} from "@/features/chat/model/chat-messages";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { liveVoiceWebRtc } from "@/features/voice/model/live-voice-webrtc";
import { replyVoiceReady } from "@/features/voice/model/reply-voice";
import { speechNative } from "@/features/voice/model/speech-native";
import {
  beginVoiceCall,
  clearGptLiveMissing,
  showVoiceCallChat,
  useGptLiveMissing,
  useVoiceCallFor,
  useVoiceCallModeFor,
} from "@/features/voice/model/voice-call";
import { useVoiceSettings } from "@/features/voice/model/voice-settings";
import { ConnectionStatus } from "@/features/workspace/components/connection-status";
import { useBrowserRequests } from "@/features/workspace/components/use-live-workspace";
import type { MobileAgent } from "@/features/workspace/context/mobile-workspace-context";
import {
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileAgentActivity } from "@/features/workspace/model/agent-activity";
import type { PendingApproval } from "@/features/workspace/model/pending-approvals";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { useReducedTransparency } from "@/shared/lib/use-reduced-transparency";
import type { ChatTarget } from "../model/chat-target";
import { parseMentionDraft } from "../model/composer-mentions";
import {
  deleteComposerFiles,
  takeComposerFocus,
  takeComposerRequest,
  useComposerRequest,
} from "../model/composer-requests";
import { type OutboxMessage, outboxChatKey, outboxChatMessage, outboxRowId, outboxTargetKey } from "../model/outbox";
import type { OutboxDraft, OutboxStore } from "../model/outbox-store";
import { queueReceiptMessages, queueRowsWithHeldEdit } from "../model/queue-edit-draft";
import { retainConfirmedAttachments } from "../model/upload-chat-attachments";
import { voiceAccent, voicePalette } from "../model/voice-palette";
import { rememberImageDimensions } from "./attachment-preview";
import { asksForSecret, BrowserSecretComposer, BrowserTakeoverCard } from "./browser-secret-card";
import { ChatAttachmentPanel } from "./chat-attachment-panel";
import type { OutboxRowStatus } from "./chat-outbox-status";
import { ChatQueueButton } from "./chat-queue-button";
import { ChatSelectionBar } from "./chat-selection-bar";
import { type ComposerVoice, liveVoice } from "./composer-voice";
import type { ChatQueueController } from "./use-chat-queue";
import { useComposerDictation, useComposerDictationWithSettings } from "./use-composer-dictation";
import type { LiveConversation } from "./use-live-conversation";
import { useVoiceDictationAvailable } from "./use-voice-dictation";
import { VoiceAgentAvatar } from "./voice-call-bar";

export interface ChatViewProps {
  target: ChatTarget;
  queue?: ChatQueueController;
  agents: MobileAgent[];
  mentionAgents: MobileAgent[];
  /** Human workspace members offered after `@` in channels. */
  mentionMembers?: readonly MentionMember[];
  /** Channels offered after `#` in channels. */
  mentionChannels?: readonly MentionChannel[];
  /** Offer `@channel` and `@here` under `@`. */
  mentionBroadcasts?: boolean;
  /** The skills of the chat's agent, for `@` and for Use skill in the plus menu. */
  mentionSkills?: readonly MentionSkill[];
  projectedMessages: ChatMessage[];
  referenceMessages: ChatMessage[];
  ready: boolean;
  historyLoadFailed: boolean;
  /** Whether the person can write here. A message waits on this phone while the server is offline. */
  canSend: boolean;
  /** A note in place of the composer that says why the person cannot write here. */
  notice?: string | null;
  /** Non-blocking informational notice shown above the composer (for example, jump target unavailable). */
  statusNotice?: string | null;
  /** Custom footer rendered in place of the composer (for example, a Join channel banner). */
  composerReplacement?: ReactNode;
  /** The chat only shows its history, such as a deleted channel: no replies, answers or browser steps. */
  readOnly?: boolean;
  /** How this agent handles messages sent while a turn runs. Defaults to `"steer"`. */
  busyMessageMode?: BusyMessageMode;
  activity?: MobileAgentActivity;
  /** The activity of each member agent that works in a channel. */
  activities?: MobileAgentActivity[];
  activeTurnId: string | null;
  /** Absent for a chat that cannot stop a turn, such as a channel. */
  stopTurn?: (turnId: string) => Promise<void>;
  questionForm?: QuestionPromptController;
  /** Opens the form of an open question, in a channel where several agents can ask. */
  onSelectQuestion?: (messageId: string) => void;
  /** A channel task needs the user. */
  needsAction?: boolean;
  /** The lead of a channel. Its browser opens when no member asks for a browser step. */
  channelLeadAgentId?: string | null;
  /** Rows under the agent's activity, such as the tasks that the agent works on. */
  activityAccessory?: ReactNode;
  /** Interactive cards pinned above the composer, such as escalated teammate requests. */
  composerAccessory?: ReactNode;
  /** This chat's thread. Browser requests of the agent's other threads, such as its tasks, do not show here. */
  threadId?: string | null;
  /** The threads of a channel's member agents, from a host with `channel-attention-v1`. */
  channelThreadIds?: ReadonlySet<string> | null;
  /** The approvals of this chat's agents, from the caller that knows which thread is this chat's. */
  approvals?: readonly PendingApproval[];
  /** Optional explicit first unread message ID. When omitted, captured once on open before `markRead` clears it. */
  firstUnreadMessageId?: string | null;
  readBoundary: string | null;
  markRead: () => void;
  fetchHistory: () => void;
  hasOlder: boolean;
  olderLoading: boolean;
  olderError: boolean;
  loadOlder: () => void;
  /** A message from search that the chat opens at, once its page is loaded. */
  focusMessageId?: string | null;
  /** True while the chat opens at a message from search, also before its page loads. */
  holdOpening?: boolean;
  /** True while the chat shows the messages that the phone kept and reads its latest page. */
  catchingUp?: boolean;
  onFocusPlaced?: () => void;
  /** The loaded messages are a window around a searched message and do not reach the latest message. */
  detached?: boolean;
  /** Loads the latest messages in place of the window around a searched message. */
  showLatestMessages?: () => Promise<void>;
  /** Leaves the chat, from the back button and the Android edge swipe. */
  onLeave: () => void;
  /** Opens the thread of a channel message. Unset where the chat shows no thread, such as a thread. */
  onOpenThread?: (messageId: string) => void;
  /** Shown before the chat name in the header, such as "Thread". */
  headerKicker?: string;
  /** Optional custom trailing header control (e.g., thread Follow toggle). */
  headerTrailing?: ReactNode;
  /** Channel-specific message actions (reactions, edit, delete, pin, save, mark unread, copy link, steps). */
  channelActions?: ChannelMessageHandlers;
  /** Initial persisted draft restored for this chat. */
  initialDraft?: string;
  /** Notified after a short pause or on clear/blur/unmount for local persistence and outbound typing signals. */
  onDraftChange?: (text: string) => void;
  /** When true in a thread, also broadcasts sent messages to the parent channel via the outbox. */
  alsoToChannel?: boolean;
  /** Called right after a message is queued into the outbox. */
  onDidSend?: () => void;
}

const CHAT_BACK_EDGE_WIDTH = 24;
/** A host starts a turn within a second or two; this only ends a wait for a turn that never shows. */
const AWAIT_TURN_MS = 10_000;
const DRAFT_PERSIST_DEBOUNCE_MS = 400;
const SECRET_OFFER_DURATION_MS = 60_000;
const SECRET_OFFERS_LIMIT = 3;
const SECRET_SAVED_NOTICE_MS = 4_000;

interface SecretOffer {
  id: number;
  secret: FoundSecret;
  saving: boolean;
  error: string | null;
}

// One row object per outbox message state, so a list row draws again only when its message changes.
const outboxRows = new WeakMap<OutboxMessage, ChatBubbleMessage>();

function outboxRow(outbox: OutboxStore, message: OutboxMessage): ChatBubbleMessage {
  let row = outboxRows.get(message);
  if (!row) {
    // The row draws these images before the host knows them, at their real shape.
    for (const file of message.files) if (file.dimensions) rememberImageDimensions(file.id, file.dimensions);
    row = outboxChatMessage(message, (file) => outbox.previewUri(message, file));
    outboxRows.set(message, row);
  }
  return row;
}

function resolveFirstUnreadDivider(
  messages: readonly ChatMessage[],
  explicitFirstUnreadId: string | null,
  unreadCount: number,
): { firstUnreadId: string; unreadCount?: number } | null {
  if (explicitFirstUnreadId && chatRowIndex(messages, explicitFirstUnreadId) >= 0) {
    return unreadCount > 0
      ? { firstUnreadId: explicitFirstUnreadId, unreadCount }
      : { firstUnreadId: explicitFirstUnreadId };
  }
  if (unreadCount <= 0) return null;
  let earliestId: string | null = null;
  let found = 0;
  for (let index = messages.length - 1; index >= 0 && found < unreadCount; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.kind === "message") {
      if (message.author === "user" || message.isOwn) break;
      if (message.deletedAt) continue;
      earliestId = message.id;
      found += 1;
    } else if (message.kind === "question") {
      earliestId = message.id;
      found += 1;
    } else if (message.kind === "progress-fold") {
      if (message.head.author === "user" || message.head.isOwn) break;
      earliestId = message.id;
      found += 1;
    }
  }
  return earliestId ? { firstUnreadId: earliestId, unreadCount: found } : null;
}

/** The longest wait for the open transition, for a chat that opens without one. */
const OPEN_TRANSITION_DEADLINE_MS = isIOS ? 180 : 500;

/**
 * Whether the full message list renders. While a chat pushes onto the stack, the list stages only
 * its latest opening rows (after frame 1 on Android, immediately on frame 1 on iOS), then expands
 * to the full message list once the open transition completes or the short fallback deadline fires.
 */
export function useRowsAfterOpenTransition(): boolean {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (shown) return;
    const unsubscribe = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) setShown(true);
    });
    const deadline = setTimeout(() => setShown(true), OPEN_TRANSITION_DEADLINE_MS);
    return () => {
      unsubscribe();
      clearTimeout(deadline);
    };
  }, [navigation, shown]);
  return shown;
}

export function ChatView({
  target,
  queue,
  agents: serverAgents,
  mentionAgents,
  mentionMembers,
  mentionChannels,
  mentionBroadcasts = false,
  mentionSkills,
  projectedMessages,
  referenceMessages,
  ready,
  historyLoadFailed,
  canSend,
  notice = null,
  statusNotice = null,
  composerReplacement,
  readOnly = false,
  busyMessageMode = DEFAULT_BUSY_MESSAGE_MODE,
  activity,
  activities,
  activeTurnId,
  stopTurn,
  questionForm,
  onSelectQuestion,
  needsAction = false,
  channelLeadAgentId = null,
  activityAccessory,
  composerAccessory,
  threadId = null,
  channelThreadIds = null,
  approvals,
  firstUnreadMessageId = null,
  readBoundary,
  markRead,
  fetchHistory,
  hasOlder,
  olderLoading,
  olderError,
  loadOlder,
  focusMessageId = null,
  holdOpening = false,
  catchingUp = false,
  onFocusPlaced,
  detached = false,
  showLatestMessages,
  onLeave: leaveConversation,
  onOpenThread,
  headerKicker,
  headerTrailing,
  channelActions,
  initialDraft = "",
  onDraftChange,
  alsoToChannel = false,
  onDidSend,
}: ChatViewProps) {
  const { t, errorMessage } = useText();
  const workspace = useMobileWorkspaceReader();
  const forkHost = useIsForkHost(target.serverId);
  const browserViewAvailable = useMobileWorkspaceSelector(
    (current) => current.browserViewSupport(target.serverId).view,
  );
  const browserRequests = useBrowserRequests(target.serverId);
  const chatBrowserRequests = useMemo(
    () =>
      browserRequests.filter((request) =>
        target.kind === "agent"
          ? request.agentId === target.id && (threadId === null || request.threadId === threadId)
          : // A host with channel-attention-v1 names the channel's threads; an older host only its members.
            channelThreadIds?.size
            ? channelThreadIds.has(request.threadId)
            : target.members.some((member) => member.id === request.agentId),
      ),
    [browserRequests, target, threadId, channelThreadIds],
  );
  const browserAllowed = useBrowserFeature();
  // A channel always has the browser of one member: the member that asks for a browser step, else
  // the lead, else the first member. The browser screen switches to the browser of any member.
  const channelBrowser = useMemo(() => {
    if (target.kind !== "channel") return null;
    const memberIds = target.members.map((member) => member.id);
    const request = chatBrowserRequests.find((item) => memberIds.includes(item.agentId));
    const agentId =
      request?.agentId ??
      (channelLeadAgentId && memberIds.includes(channelLeadAgentId) ? channelLeadAgentId : memberIds[0]);
    if (!agentId) return null;
    return { agentId, agentIds: memberIds, ...(request ? { tabId: request.tabId } : {}) };
  }, [target, chatBrowserRequests, channelLeadAgentId]);
  const isFocused = useIsFocused();
  const foregroundVisit = useAppForeground();
  const [conversationAnalytics] = useState(() => new MobileConversationAnalytics(mobileAnalytics));
  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const reducedTransparency = useReducedTransparency();
  const server = useMobileWorkspaceSelector((current) => current.servers.find((item) => item.id === target.serverId));
  // A quiet return to the app counts as online: the chat keeps its look, and its requests wait.
  const serverOnline = showsOnline(server);
  const effectiveActiveTurnId = serverOnline ? activeTurnId : null;
  const effectiveActivity = serverOnline ? activity : undefined;
  const effectiveActivities = serverOnline ? activities : undefined;
  const insets = useSafeAreaInsets();
  const [ticketHeaderExtra, setTicketHeaderExtra] = useState(0);
  const handleActiveTicketChange = useCallback((hasTicket: boolean) => {
    setTicketHeaderExtra(hasTicket ? CHAT_HEADER_TICKET_EXTRA_HEIGHT : 0);
  }, []);
  const headerTopInset = insets.top + ticketHeaderExtra;
  const keyboardOffset = Math.max(insets.bottom, 10) - 10;
  const [foreground, muted, fieldBackground, raised, action, actionForeground, background] = useThemeColor([
    "foreground",
    "muted",
    "default",
    "surface-tertiary",
    "accent",
    "accent-foreground",
    "background",
  ]);
  const [replyTarget, setReplyTarget] = useState<ChatBubbleMessage | null>(null);
  // The message whose text the reader selects in its bubble, and the selected part of it.
  const [selection, setSelection] = useState<{ message: ChatBubbleMessage; selected: string } | null>(null);
  const selectionQuote = selection ? selection.selected.trim() || markdownPlainText(selection.message.body) : "";
  const [replyFocusVersion, setReplyFocusVersion] = useState(0);
  const [draft, setDraftState] = useState(initialDraft);
  const draftRef = useRef(draft);
  const draftEditedRef = useRef(false);
  const lastPersistedDraftRef = useRef(initialDraft);
  // The messages whose text and files are in the composer. The outbox keeps them until sent,
  // and they return stopped when the chat closes, so their restored text is never persisted as a draft.
  const editedMessages = useRef(new Set<string>());
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const flushDraftPersistence = useCallback((value?: string) => {
    if (draftTimerRef.current !== null) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (editedMessages.current.size > 0) return;
    const text = value ?? draftRef.current;
    if (!draftEditedRef.current || text === lastPersistedDraftRef.current) return;
    lastPersistedDraftRef.current = text;
    onDraftChangeRef.current?.(text);
  }, []);
  const scheduleDraftPersistence = useCallback(
    (resolved: string) => {
      if (editedMessages.current.size > 0) return;
      if (!resolved.trim()) {
        flushDraftPersistence(resolved);
        return;
      }
      if (draftTimerRef.current !== null) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        draftTimerRef.current = null;
        flushDraftPersistence();
      }, DRAFT_PERSIST_DEBOUNCE_MS);
    },
    [flushDraftPersistence],
  );
  useEffect(() => {
    if (!draftEditedRef.current && initialDraft && !draftRef.current) {
      draftRef.current = initialDraft;
      lastPersistedDraftRef.current = initialDraft;
      setDraftState(initialDraft);
    }
  }, [initialDraft]);
  useEffect(() => {
    if (!isFocused) flushDraftPersistence();
  }, [isFocused, flushDraftPersistence]);
  useEffect(() => () => flushDraftPersistence(), [flushDraftPersistence]);
  const setDraft = useCallback(
    (next: string | ((current: string) => string)) => {
      draftEditedRef.current = true;
      const resolved = typeof next === "function" ? next(draftRef.current) : next;
      if (resolved === draftRef.current) return;
      draftRef.current = resolved;
      setDraftState(resolved);
      scheduleDraftPersistence(resolved);
    },
    [scheduleDraftPersistence],
  );
  // Pre-send secret hygiene offers: secrets stay only in memory until saved or dismissed.
  const [secretOffers, setSecretOffers] = useState<readonly SecretOffer[]>([]);
  const [secretSavedNotice, setSecretSavedNotice] = useState<string | null>(null);
  const secretOfferIdRef = useRef(0);
  const secretOfferTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const secretSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissSecretOffer = useCallback((id: number) => {
    const timer = secretOfferTimers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      secretOfferTimers.current.delete(id);
    }
    setSecretOffers((current) => current.filter((item) => item.id !== id));
  }, []);
  const offerSecrets = useCallback((found: readonly FoundSecret[]) => {
    const additions: SecretOffer[] = found.slice(0, SECRET_OFFERS_LIMIT).map((secret) => {
      const id = ++secretOfferIdRef.current;
      const timer = setTimeout(() => {
        secretOfferTimers.current.delete(id);
        setSecretOffers((current) => current.filter((item) => item.id !== id));
      }, SECRET_OFFER_DURATION_MS);
      secretOfferTimers.current.set(id, timer);
      return { id, secret, saving: false, error: null };
    });
    if (additions.length === 0) return;
    setSecretOffers((current) => {
      const combined = [...current, ...additions];
      if (combined.length <= SECRET_OFFERS_LIMIT) return combined;
      const evicted = combined.slice(0, combined.length - SECRET_OFFERS_LIMIT);
      for (const item of evicted) {
        const timer = secretOfferTimers.current.get(item.id);
        if (timer !== undefined) {
          clearTimeout(timer);
          secretOfferTimers.current.delete(item.id);
        }
      }
      return combined.slice(combined.length - SECRET_OFFERS_LIMIT);
    });
  }, []);
  const saveSecretOffer = useCallback(
    async (offer: SecretOffer) => {
      setSecretOffers((current) =>
        current.map((item) => (item.id === offer.id ? { ...item, saving: true, error: null } : item)),
      );
      try {
        const api = workspace().channelsApi(target.serverId);
        const taken = new Set(
          (await api.workspaceSecrets()).secrets
            .filter((item) => item.scope === WORKSPACE_SHARED_SECRET_SCOPE)
            .map((item) => item.name),
        );
        const name = freeSecretName(offer.secret.name, taken);
        await api.workspaceSecretSave({
          scope: WORKSPACE_SHARED_SECRET_SCOPE,
          name,
          value: offer.secret.value,
        });
        dismissSecretOffer(offer.id);
        void haptics.notification("success");
        setSecretSavedNotice(t("workspace.secretHygiene.saved", { name }));
        if (secretSavedTimer.current !== null) clearTimeout(secretSavedTimer.current);
        secretSavedTimer.current = setTimeout(() => {
          secretSavedTimer.current = null;
          setSecretSavedNotice(null);
        }, SECRET_SAVED_NOTICE_MS);
      } catch {
        void haptics.notification("error");
        setSecretOffers((current) =>
          current.map((item) =>
            item.id === offer.id ? { ...item, saving: false, error: t("workspace.secretHygiene.saveFailed") } : item,
          ),
        );
      }
    },
    [dismissSecretOffer, t, target.serverId, workspace],
  );
  useEffect(
    () => () => {
      for (const timer of secretOfferTimers.current.values()) clearTimeout(timer);
      secretOfferTimers.current.clear();
      if (secretSavedTimer.current !== null) clearTimeout(secretSavedTimer.current);
    },
    [],
  );
  const [sendError, setSendError] = useState<{
    agentId: string;
    message: string;
    cause: CauseCode;
    context: Partial<Pick<FailureProperties, "provider" | "model">>;
  } | null>(null);
  const failureAgent = target.kind === "agent" ? serverAgents.find((agent) => agent.id === target.id) : undefined;
  const failureContext = useMemo(
    () => (failureAgent ? { provider: failureAgent.provider, model: failureAgent.model } : {}),
    [failureAgent],
  );
  const reportedError = useRef<typeof sendError>(null);
  useEffect(() => {
    if (!isFocused || !sendError || sendError.agentId !== target.id || reportedError.current === sendError) return;
    reportedError.current = sendError;
    reportMobileNotification({ code: sendError.cause }, "turn", "banner", sendError.context);
  }, [isFocused, sendError, target.id]);
  const [sendRetryVersion, setSendRetryVersion] = useState(0);
  const queryClient = useQueryClient();
  // Use skill in the plus menu bumps it; the composer then writes `@` and offers the skills.
  const [skillPickerVersion, setSkillPickerVersion] = useState(0);
  // On Android a drag in the open `@` list was also the swipe that hides the keyboard: the composer
  // followed the finger down behind the keyboard, which stayed. iOS keeps the swipe.
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const composerAttachments = useChatAttachments([], undefined, () => workspace().attachmentSupport(target.serverId));
  const attachments = composerAttachments;
  const [messageAliases, setMessageAliases] = useState<ReadonlyMap<string, string>>(new Map());
  // A message sent from this phone keeps its local row ID after the host names it. The host knows
  // only its own ID, so a reaction or a reply sends that one.
  const hostMessageIds = useMemo(
    () => new Map([...messageAliases].map(([hostId, rowId]) => [rowId, hostId])),
    [messageAliases],
  );
  const hostMessageId = useCallback((id: string) => hostMessageIds.get(id) ?? id, [hostMessageIds]);
  const [showStarter, setShowStarter] = useState(true);
  // The messages of this chat that the host has not drawn yet. They wait for the connection, in order.
  const { store: outbox, snapshot: outboxSnapshot } = useOutbox();
  const outboxKey = outboxChatKey(target);
  const outboxMessages = useMemo(
    () =>
      outboxSnapshot.messages.filter(
        (message) =>
          outboxTargetKey(message.target) === outboxKey && !outboxSnapshot.editing.has(message.clientMessageId),
      ),
    [outboxSnapshot.messages, outboxSnapshot.editing, outboxKey],
  );
  const sendingMessage = outboxMessages.find((message) => message.state === "sending") ?? null;
  const sendingUpload = sendingMessage ? outboxSnapshot.uploads.get(sendingMessage.clientMessageId) : undefined;
  // Only agents configured to queue busy messages move in-flight sends to the queue sheet.
  // Steered busy sends (the default) stay inline in `pendingMessages` until the transcript confirms them.
  const sendsToQueue = Boolean(
    serverOnline &&
      queue &&
      busyMessageMode === "queue" &&
      (effectiveActiveTurnId || queue.queued.length || queue.replies.length),
  );
  const queuePending = useMemo(
    () =>
      sendsToQueue && sendingMessage
        ? {
            message: outboxRow(outbox, sendingMessage),
            progress: sendingUpload?.completed ?? 0,
            total: sendingMessage.files.length,
            cancel: () => outbox.cancelUpload(sendingMessage.clientMessageId),
          }
        : null,
    [sendsToQueue, sendingMessage, sendingUpload?.completed, outbox],
  );
  // The sheet keeps a held edit in its rows when the host hides it. Count it here as
  // well, so a saved edit with a lost response stays reachable after a restart.
  const queued = queue?.queued;
  const heldQueueEdit = queue?.edit?.delivery ?? null;
  const queueCount = useMemo(
    () => (queued ? queueRowsWithHeldEdit(queued, heldQueueEdit).length : 0) + (queuePending ? 1 : 0),
    [queued, heldQueueEdit, queuePending],
  );
  usePublishedQueuedChat(queue?.chatId ?? `${target.serverId}:${target.id}`, queue ?? null, queuePending);
  const queuedMessageIds = useMemo(
    () =>
      new Set(
        queue?.deliveries
          // Like desktop, a routine instruction stays in the chat below its marker.
          .filter((item) => (item.status === "queued" || item.status === "cancelled") && item.sender.kind !== "routine")
          .map((item) => item.id) ?? [],
      ),
    [queue?.deliveries],
  );
  // The host rows drawn when the request that stores a message started. Rows that arrive before its
  // receipt wait for it: one of them can be the same message. An upload stores nothing yet.
  const sendBaselines = useRef(new Map<string, ReadonlySet<string>>());
  if (
    sendingMessage &&
    outboxSnapshot.storing.has(sendingMessage.clientMessageId) &&
    !sendBaselines.current.has(sendingMessage.clientMessageId)
  )
    sendBaselines.current.set(sendingMessage.clientMessageId, new Set(projectedMessages.map((message) => message.id)));
  // A message sent while the agent works stays in the queue sheet until the chat draws the host row.
  const queueSends = useRef(new Set<string>());
  if (sendingMessage && sendsToQueue) queueSends.current.add(sendingMessage.clientMessageId);
  const pendingMessages = useMemo(
    () =>
      outboxMessages.flatMap((message): PendingChatMessage[] =>
        (message.state === "sending" && sendsToQueue) ||
        (message.state === "sent" && queueSends.current.has(message.clientMessageId)) ||
        (message.messageId !== null && queuedMessageIds.has(message.messageId))
          ? []
          : [
              {
                message: outboxRow(outbox, message),
                baseline: outboxSnapshot.storing.has(message.clientMessageId)
                  ? (sendBaselines.current.get(message.clientMessageId) ?? null)
                  : null,
                serverId: message.messageId,
              },
            ],
      ),
    [outboxMessages, outboxSnapshot.storing, sendsToQueue, queuedMessageIds, outbox],
  );
  const messages = useMemo(
    () =>
      presentChatMessages(
        queuedMessageIds.size > 0
          ? projectedMessages.filter((item) => !queuedMessageIds.has(item.id))
          : projectedMessages,
        pendingMessages,
        messageAliases,
      ),
    [projectedMessages, pendingMessages, messageAliases, queuedMessageIds],
  );
  // Capture the unread boundary once on chat open before `markRead` clears the host/store counts.
  const unreadSessionKey = JSON.stringify([
    target.serverId,
    target.kind,
    target.id,
    target.kind === "channel" ? (target.threadRootId ?? "") : "",
  ]);
  const initialUnreadHintRef = useRef<{
    key: string;
    firstUnreadId: string | null;
    unreadCount: number;
  } | null>(null);
  if (initialUnreadHintRef.current?.key !== unreadSessionKey) {
    const ws = workspace();
    if (target.kind === "agent") {
      const conv = ws.conversationStore.get(target.id);
      const live = ws.liveState.get();
      const fromReadState = conv?.readState?.firstUnreadMessageId ?? null;
      const countFromReadState = conv?.readState?.unreadCount ?? 0;
      const countFromLive = live.unreadCounts[target.id] ?? (live.unreadAgentIds.includes(target.id) ? 1 : 0);
      initialUnreadHintRef.current = {
        key: unreadSessionKey,
        firstUnreadId: fromReadState,
        unreadCount: Math.max(countFromReadState, countFromLive),
      };
    } else if (target.threadRootId) {
      initialUnreadHintRef.current = { key: unreadSessionKey, firstUnreadId: null, unreadCount: 0 };
    } else {
      const channel = ws.channelStore.get(target.serverId).channels.find((item) => item.id === target.id);
      initialUnreadHintRef.current = {
        key: unreadSessionKey,
        firstUnreadId: null,
        unreadCount: channel?.unreadCount ?? 0,
      };
    }
  }
  const [unreadDividerState, setUnreadDividerState] = useState<{
    key: string;
    divider: { firstUnreadId: string; unreadCount?: number } | null;
    settled: boolean;
  }>(() => {
    if (!ready) return { key: unreadSessionKey, divider: null, settled: false };
    const hint = initialUnreadHintRef.current;
    const convFirstUnreadId =
      target.kind === "agent"
        ? (workspace().conversationStore.get(target.id)?.readState?.firstUnreadMessageId ?? null)
        : null;
    const divider = resolveFirstUnreadDivider(
      messages,
      firstUnreadMessageId ?? hint?.firstUnreadId ?? convFirstUnreadId,
      hint?.unreadCount ?? 0,
    );
    return { key: unreadSessionKey, divider, settled: true };
  });
  useEffect(() => {
    if (!ready) return;
    if (unreadDividerState.key === unreadSessionKey && unreadDividerState.settled) return;
    const hint = initialUnreadHintRef.current;
    const convFirstUnreadId =
      target.kind === "agent"
        ? (workspace().conversationStore.get(target.id)?.readState?.firstUnreadMessageId ?? null)
        : null;
    const divider = resolveFirstUnreadDivider(
      messages,
      firstUnreadMessageId ?? hint?.firstUnreadId ?? convFirstUnreadId,
      hint?.unreadCount ?? 0,
    );
    setUnreadDividerState({ key: unreadSessionKey, divider, settled: true });
  }, [
    ready,
    messages,
    firstUnreadMessageId,
    unreadSessionKey,
    unreadDividerState.key,
    unreadDividerState.settled,
    target,
    workspace,
  ]);
  const activeUnreadDivider =
    firstUnreadMessageId !== null
      ? {
          firstUnreadId: firstUnreadMessageId,
          unreadCount:
            unreadDividerState.key === unreadSessionKey ? unreadDividerState.divider?.unreadCount : undefined,
        }
      : unreadDividerState.key === unreadSessionKey
        ? unreadDividerState.divider
        : null;
  useEffect(() => {
    for (const id of sendBaselines.current.keys())
      if (!outboxSnapshot.storing.has(id)) sendBaselines.current.delete(id);
    for (const id of queueSends.current)
      if (!outboxMessages.some((message) => message.clientMessageId === id)) queueSends.current.delete(id);
    // Replies and the list key keep the local row after the host names the message.
    const received = outboxMessages.filter((message) => message.messageId !== null);
    if (received.some((message) => message.messageId !== null && !messageAliases.has(message.messageId)))
      setMessageAliases((current) => {
        const next = new Map(current);
        for (const message of received) if (message.messageId) next.set(message.messageId, outboxRowId(message));
        return next;
      });
    const drawn = [...projectedMessages, ...queueReceiptMessages(queue?.deliveries ?? [])];
    const settled = received.filter(
      (message) =>
        message.messageId !== null &&
        retainConfirmedAttachments(
          drawn,
          message.messageId,
          [...outbox.filesInMemory(message.clientMessageId)],
          (id, file) => {
            queryClient.setQueryData(queryKeys.chatAttachment(target.serverId, id), file);
          },
        ),
    );
    if (settled.length) outbox.settle(settled.map((message) => message.clientMessageId));
  }, [
    outboxMessages,
    outboxSnapshot.storing,
    messageAliases,
    projectedMessages,
    queue?.deliveries,
    outbox,
    queryClient,
    target.serverId,
  ]);
  // The composer answers only after the person chooses it in the form. A private answer has its
  // own masked field in the form, never the composer.
  const answersQuestion = Boolean(
    questionForm?.question && !questionForm.question.isSecret && questionForm.replyInChat,
  );
  const [answerFocusVersion, setAnswerFocusVersion] = useState(0);
  useEffect(() => {
    if (answersQuestion) setAnswerFocusVersion((version) => version + 1);
  }, [answersQuestion]);
  // Another screen, such as Agent info > Skills or a share from another app, can put text and files
  // in this composer and close itself. Only a chat in front takes it: a chat under that screen is not
  // the one the user returns to.
  const composerRequest = useComposerRequest((state) => state.request);
  useEffect(() => {
    if (!isFocused || !composerRequest || target.kind !== "agent") return;
    const request = takeComposerRequest(target.serverId, target.id);
    if (!request) return;
    const files = request.files ?? [];
    void composerAttachments
      .addShared(request.text, files, (text) => setDraft((current) => (current ? `${current}\n${text}` : text)))
      .finally(() => deleteComposerFiles(files));
  }, [isFocused, composerRequest, target.kind, target.serverId, target.id, composerAttachments.addShared, setDraft]);
  const composerFocus = useComposerRequest((state) => state.focus);
  const [handoffFocusVersion, setHandoffFocusVersion] = useState(0);
  useEffect(() => {
    if (!isFocused || !composerFocus || target.kind !== "agent") return;
    if (takeComposerFocus(target.serverId, target.id)) setHandoffFocusVersion((version) => version + 1);
  }, [isFocused, composerFocus, target.kind, target.serverId, target.id]);
  const { lastUserId, tailUserIndex, hasNonThinkingRows, hasContentRows } = useMemo(() => {
    let foundTailUserIndex = -1;
    let foundNonThinking = false;
    let foundContent = false;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!message) continue;
      if (!foundNonThinking && message.kind !== "thinking") foundNonThinking = true;
      if (
        !foundContent &&
        message.kind !== "thinking" &&
        message.kind !== "day-divider" &&
        message.kind !== "unread-divider"
      ) {
        foundContent = true;
      }
      if (foundTailUserIndex < 0 && message.kind === "message" && message.author === "user") {
        foundTailUserIndex = index;
      }
      if (foundTailUserIndex >= 0 && foundNonThinking && foundContent) break;
    }
    return {
      tailUserIndex: foundTailUserIndex,
      lastUserId: foundTailUserIndex >= 0 ? (messages[foundTailUserIndex]?.id ?? null) : null,
      hasNonThinkingRows: foundNonThinking,
      hasContentRows: foundContent,
    };
  }, [messages]);
  // The host accepted a message to an idle agent, and nothing shows its turn yet. Turn events can
  // arrive after the read that holds the reply, so the activity row waits for the turn, the reply or
  // a failure in the conversation. The deadline only ends a turn that never shows.
  const [awaitingTurn, setAwaitingTurn] = useState(false);
  const tailUser = messages[tailUserIndex];
  const turnShown =
    Boolean(effectiveActivity || effectiveActiveTurnId) ||
    tailUserIndex < messages.length - 1 ||
    (tailUser?.kind === "message" && tailUser.status === "failed");
  useEffect(() => {
    if (awaitingTurn && (!serverOnline || turnShown)) setAwaitingTurn(false);
  }, [awaitingTurn, serverOnline, turnShown]);
  useEffect(() => {
    if (!awaitingTurn) return;
    const timer = setTimeout(() => setAwaitingTurn(false), AWAIT_TURN_MS);
    return () => clearTimeout(timer);
  }, [awaitingTurn]);
  // Each receipt starts the wait once. A message that the host queues behind a turn has its own row.
  const awaitedReceipts = useRef(new Set<string>());
  useEffect(() => {
    // A channel message gets no receipt with a message ID, and its routing can start no turn.
    if (target.kind !== "agent") return;
    for (const message of outboxMessages)
      if (
        message.messageId !== null &&
        !queueSends.current.has(message.clientMessageId) &&
        !awaitedReceipts.current.has(message.clientMessageId)
      ) {
        awaitedReceipts.current.add(message.clientMessageId);
        if (serverOnline) setAwaitingTurn(true);
      }
  }, [outboxMessages, target.kind, serverOnline]);
  const rowsShown = useRowsAfterOpenTransition();
  // On iOS, the latest opening rows render on frame 1 so the chat can reveal immediately during the
  // push transition, then expand to the full message list once `rowsShown` flips.
  const motionRowsReady = rowsShown || (!isAndroid && !holdOpening);
  const motion = useChatMotion(
    headerTopInset + 84,
    keyboardOffset,
    // The list takes its place at the latest message once its rows render.
    ready && motionRowsReady,
    // The list draws a row for each message except the thinking steps, which the activity row shows.
    motionRowsReady && hasNonThinkingRows,
    lastUserId,
    questionForm?.question ? (questionForm.messageId ?? null) : null,
    holdOpening,
    catchingUp,
  );
  const atLatest = motion.atLatest;
  const composerBoxHeight = useSharedValue(0);
  const onComposerLayout = motion.onComposerLayout;
  const handleComposerLayout = useCallback(
    (event: LayoutChangeEvent) => {
      composerBoxHeight.set(event.nativeEvent.layout.height);
      onComposerLayout(event);
    },
    [composerBoxHeight, onComposerLayout],
  );
  const scrollToLatestStyle = useAnimatedStyle(() => {
    const height = composerBoxHeight.get();
    return {
      bottom: height + 12,
      opacity: height > 0 ? 1 : 0,
      transform: [{ translateY: -Math.max(0, motion.keyboardHeight.get() - keyboardOffset) }],
    };
  });
  // The end of a window around a searched message is not the latest message.
  const showLatest = () => {
    if (!detached || !showLatestMessages) {
      motion.scrollToLatest();
      return;
    }
    void showLatestMessages().then(motion.returnToLatest, () => undefined);
  };
  const liquidGlassAvailable = isLiquidGlassAvailable() && !reducedTransparency;
  const writable = canSend && !readOnly && !notice && !composerReplacement;
  const dictation = useComposerDictation({
    enabled: isFocused && writable,
    focused: isFocused,
    readDraft: () => draftRef.current,
    onDraft: setDraft,
  });
  const composerDictation = useComposerDictationWithSettings(dictation);
  const voiceMissing = !speechNative;
  const gptLiveChosen = useVoiceSettings((state) => state.gptLive);
  const serverLiveVoice = useMobileWorkspaceSelector((current) => current.canUseLiveVoice(target.serverId));
  const gptLiveMissing = useGptLiveMissing(target.serverId);
  useEffect(() => {
    if (!isFocused) clearGptLiveMissing(target.serverId);
  }, [isFocused, target.serverId]);
  const gptLiveAvailable =
    target.kind === "agent" && gptLiveChosen && serverLiveVoice && liveVoiceWebRtc !== null && !gptLiveMissing;
  const phoneLiveAvailable = useVoiceDictationAvailable() && Boolean(speechNative);
  const call = useVoiceCallFor(outboxKey);
  const callMode = useVoiceCallModeFor(outboxKey);
  useEffect(() => (isFocused ? showVoiceCallChat(outboxKey) : undefined), [isFocused, outboxKey]);
  const idleLevel = useSharedValue(0);
  const idlePresence = useSharedValue(0);
  const usesGptLive = callMode ? callMode === "gpt" : gptLiveAvailable;
  const startCall = useCallback(() => {
    if (!isFocused || !writable) return;
    beginVoiceCall({ kind: target.kind, serverId: target.serverId, id: target.id }, usesGptLive ? "gpt" : "phone");
  }, [isFocused, writable, target.kind, target.serverId, target.id, usesGptLive]);
  const live = useMemo(
    (): LiveConversation =>
      call ?? {
        available: gptLiveAvailable || phoneLiveAvailable,
        open: false,
        phase: "starting",
        muted: false,
        caption: "",
        error: null,
        exit: null,
        speakerId: null,
        micOpen: false,
        spoke: false,
        level: idleLevel,
        presence: idlePresence,
        start: startCall,
        toggleMute: () => {},
        interrupt: () => {},
        sendNow: () => {},
        end: () => {},
      },
    [call, gptLiveAvailable, phoneLiveAvailable, idleLevel, idlePresence, startCall],
  );
  const voiceAgent =
    target.kind === "agent"
      ? target
      : (target.members.find((member) => member.id === (live.speakerId ?? channelLeadAgentId)) ?? null);
  const showBrowserRequests = serverOnline && foregroundVisit && isFocused && !readOnly;
  const voiceOpen = live.open;
  const voiceName = voiceAgent?.name ?? target.name;
  const composerVoice = useMemo((): ComposerVoice | undefined => {
    if (!live.available && !live.open && !voiceMissing) return undefined;
    const openSettings = () => router.push("/settings/voice");
    if (!live.available && !live.open)
      return { ...liveVoice(live, voiceName, t), available: true, start: openSettings };
    return {
      ...liveVoice(live, voiceName, t),
      start: () => (usesGptLive || replyVoiceReady() ? live.start() : openSettings()),
    };
  }, [live, voiceName, usesGptLive, voiceMissing, t]);
  const voiceAvatar =
    voiceAgent && voiceOpen ? (
      <VoiceAgentAvatar
        agentId={voiceAgent.id}
        serverId={target.serverId}
        seed={voiceAgent.avatarSeed}
        hue={voiceAgent.avatarHue ?? null}
      />
    ) : undefined;
  // A password or a code is typed where the composer is, so the screen has one field. The voice
  // call, dictation, and the attachment card keep the composer until they close. Other secret requests wait.
  const secretRequest =
    showBrowserRequests && !voiceOpen && !dictation.active && !attachments.menuOpen
      ? chatBrowserRequests.find(asksForSecret)
      : undefined;
  const { theme: uniwindTheme } = useUniwind();
  const dark = isDarkTheme(uniwindTheme);
  // The glow and the filled voice controls take the agent's own Atelier colour. A channel mixes
  // the colours of its first members.
  const voiceColors = useMemo(
    () =>
      target.kind === "agent"
        ? [resolveAtelierAgentHue(target.avatarSeed, uniwindTheme).tile]
        : target.members.slice(0, 4).map((member) => resolveAtelierAgentHue(member.avatarSeed, uniwindTheme).tile),
    [target, uniwindTheme],
  );
  const palette = useMemo(() => voicePalette(voiceColors, dark), [voiceColors, dark]);
  const accent = useMemo(() => voiceAccent(palette), [palette]);
  useEffect(() => {
    conversationAnalytics.update(
      isFocused && foregroundVisit,
      ready,
      historyLoadFailed || (!serverOnline && server?.initialConnectionPending === false),
    );
  }, [
    conversationAnalytics,
    isFocused,
    foregroundVisit,
    ready,
    historyLoadFailed,
    serverOnline,
    server?.initialConnectionPending,
  ]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setAppActive(state === "active");
      if (state !== "active") flushDraftPersistence();
    });
    return () => subscription.remove();
  }, [flushDraftPersistence]);

  // Opening a chat reads it, as on desktop. After the user scrolls away, only the latest message in view reads it.
  const seesLatest = !detached && (atLatest || (motion.historyVisible && !motion.userScrolled));
  useEffect(() => {
    if (!sendingMessage && isFocused && appActive && seesLatest && serverOnline && readBoundary) markRead();
  }, [sendingMessage, isFocused, appActive, seesLatest, serverOnline, readBoundary, markRead]);

  // The attachment card must not rebuild this gesture. A new gesture object
  // makes GestureDetector re-attach around the whole chat, the input inside it
  // is recreated, and the keyboard goes with it. Read the card's state in the
  // gesture instead, so opening the card leaves the detector untouched.
  const menuOpenValue = useSharedValue(false);
  // The card's own open progress, shared with the composer: the plus fades
  // back in on the frames the card fades out, so the corner is never empty.
  const menuProgress = useSharedValue(0);
  useEffect(() => {
    menuOpenValue.set(attachments.menuOpen);
  }, [attachments.menuOpen, menuOpenValue]);
  const closeAttachmentMenu = attachments.closeMenu;
  useEffect(() => {
    if (!isFocused) {
      closeAttachmentMenu();
      cancelAnimation(menuProgress);
      menuProgress.set(0);
    }
  }, [isFocused, closeAttachmentMenu, menuProgress]);
  const voiceEnd = useRef(live.end);
  useEffect(() => {
    voiceEnd.current = live.end;
  });
  const leaveVoiceMode = useCallback(() => voiceEnd.current(), []);
  const voiceOpenValue = useSharedValue(false);
  useEffect(() => {
    voiceOpenValue.set(voiceOpen);
  }, [voiceOpen, voiceOpenValue]);
  const edgeBackGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!isIOS)
        .hitSlop({ left: 0, width: CHAT_BACK_EDGE_WIDTH })
        .activeOffsetX(12)
        .failOffsetX(-8)
        .failOffsetY([-16, 16])
        .onEnd((event) => {
          if (menuOpenValue.get()) return;
          if (event.translationX < 48 && event.velocityX < 650) return;
          scheduleOnRN(voiceOpenValue.get() ? leaveVoiceMode : leaveConversation);
        }),
    [menuOpenValue, voiceOpenValue, leaveVoiceMode, leaveConversation],
  );

  // Hold the turn the stop was asked for, not a flag: the host clears the turn
  // when the stop lands, and the next turn must not inherit a pending state.
  const [stoppingTurnId, setStoppingTurnId] = useState<string | null>(null);
  const stopping = stoppingTurnId !== null && stoppingTurnId === effectiveActiveTurnId;

  const requestStop = useMemo(() => {
    if (!serverOnline || !stopTurn || !effectiveActiveTurnId) return undefined;
    const turnId = effectiveActiveTurnId;
    return () => {
      setStoppingTurnId(turnId);
      setSendError(null);
      void haptics.impact();
      stopTurn(turnId).catch((error: unknown) => {
        void haptics.notification("error");
        setStoppingTurnId((current) => (current === turnId ? null : current));
        setSendError({
          cause: classifyFailure(error),
          context: failureContext,
          agentId: target.id,
          message: errorMessage(error, t("mobile.chat.composer.stopFailed")),
        });
      });
    };
  }, [serverOnline, stopTurn, effectiveActiveTurnId, target.id, errorMessage, t, failureContext]);

  function sendMessage(value: string): void {
    if (!canSend) return;
    const body = value.trim();
    const files = attachments.items;
    if (!body && files.length === 0) return;
    // Files given back by Edit can add up to more than one message takes.
    if (files.length > INPUT_LIMITS.attachments) {
      const message = t("mobile.chat.attachment.limit", { limit: INPUT_LIMITS.attachments });
      void haptics.notification("error");
      setSendError({
        cause: classifyFailure(new Error(message)),
        context: failureContext,
        agentId: target.id,
        message,
      });
      return;
    }
    const scanned = body
      ? scanForSecrets(body, (secret) => t("workspace.secretHygiene.marker", { label: secret.label }))
      : { text: body, found: [] };
    const safeBody = scanned.text;
    // While the agent asks a question, the composer text is the answer. Files still go as a message.
    if (answersQuestion && questionForm && files.length === 0) {
      if (!safeBody || questionForm.disabled) return;
      Keyboard.dismiss();
      void haptics.impact();
      const cancelled = takeEditedMessages();
      setDraft("");
      // A multi-select answer keeps the ticked options before the typed one, as on the desktop.
      if (questionForm.question?.multiSelect) questionForm.sendPicks(parseMentionDraft(safeBody).text);
      else questionForm.answer([parseMentionDraft(safeBody).text]);
      if (scanned.found.length > 0) offerSecrets(scanned.found);
      for (const id of cancelled) void outbox.cancel(id);
      return;
    }

    const replaces = takeEditedMessages();
    setDraft("");
    const submittedReply = replyTarget;
    setReplyTarget(null);
    // While text of a message is selected, the composer text says how to change it, as Describe
    // edits on desktop. A message with files goes as a usual message.
    if (selection && safeBody && files.length === 0) {
      deliver(
        serializeSelectionInstruction(safeBody, selectionQuote),
        hostMessageId(selection.message.id),
        files,
        replaces,
      );
    } else {
      deliver(safeBody, submittedReply ? hostMessageId(submittedReply.id) : null, files, replaces);
    }
    if (scanned.found.length > 0) offerSecrets(scanned.found);
    attachments.clear();
  }

  /** The composer sends what Edit gave it: the messages it came from are replaced. */
  function takeEditedMessages(): string[] {
    const ids = [...editedMessages.current];
    editedMessages.current.clear();
    return ids;
  }

  function deliver(
    text: string,
    replyToMessageId: string | null,
    files: typeof attachments.items,
    replaces: readonly string[] = [],
  ): void {
    setSendError(null);
    setSelection(null);
    setUnreadDividerState({ key: unreadSessionKey, divider: null, settled: true });
    // The reply comes at the latest message, which a window around a searched message does not show.
    if (detached) showLatest();
    // The send animation starts from the loaded history. Without it, as offline, the row shows at once:
    // the animation would hide the first message until a history that does not load.
    if (!sendsToQueue && ready) motion.beginSend(rowsShown && !hasOlder && !hasContentRows);
    Keyboard.dismiss();
    void haptics.impact();
    setShowStarter(false);
    // The outbox keeps the message on this phone and sends it while the server is online.
    outbox.add(
      target.kind === "agent"
        ? { kind: "agent", serverId: target.serverId, agentId: target.id }
        : {
            kind: "channel",
            serverId: target.serverId,
            channelId: target.id,
            recipientAgentId: channelRecipient(
              text,
              target.members.map((member) => ({ agentId: member.id })),
            ),
            ...(target.threadRootId ? { threadRootId: target.threadRootId } : {}),
            ...(target.threadRootId && alsoToChannel ? { alsoToChannel: true } : {}),
          },
      { text, replyToMessageId, files },
      replaces,
    );
    onDidSend?.();
  }

  /** Explain, Improve and the other selection actions send at once, as on desktop. */
  function sendSelectionAction(instruction: string): void {
    if (!canSend || !selection) return;
    deliver(serializeSelectionInstruction(instruction, selectionQuote), hostMessageId(selection.message.id), []);
  }

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const edited = editedMessages.current;
    return () => {
      mounted.current = false;
      outbox.stopEditing(edited);
    };
  }, [outbox]);
  /**
   * Puts the text, reply and files of an outbox message in the composer. A ref, so that a streamed
   * reply does not draw the pending rows again.
   */
  const editOutboxMessage = useRef<(clientMessageId: string) => Promise<void>>(async () => {});
  editOutboxMessage.current = async (clientMessageId) => {
    let restored: OutboxDraft | null;
    try {
      restored = await outbox.edit(clientMessageId);
    } catch (error) {
      void haptics.notification("error");
      setSendError({
        cause: classifyFailure(error),
        context: failureContext,
        agentId: target.id,
        message: errorMessage(error, t("mobile.chat.outbox.editFailed")),
      });
      return;
    }
    if (!restored) return;
    // The chat closed while Edit read the message: no composer has it.
    if (!mounted.current) {
      outbox.stopEditing([clientMessageId]);
      return;
    }
    // Persist any unsaved user draft before entering outbox-edit mode so restored outbox text
    // never overwrites or leaks into the persisted draft on leave.
    flushDraftPersistence();
    editedMessages.current.add(clientMessageId);
    const { text: body, replyToMessageId, files } = restored;
    if (body) setDraft((current) => (current ? `${body}\n${current}` : body));
    const reply = projectedMessages.find(
      (message): message is ChatBubbleMessage => message.kind === "message" && message.id === replyToMessageId,
    );
    if (reply) setReplyTarget((current) => current ?? reply);
    if (files.length) attachments.restore(files);
    setSendRetryVersion((version) => version + 1);
  };
  const cancelSend = useRef(motion.cancelSend);
  useEffect(() => {
    cancelSend.current = motion.cancelSend;
  });
  // A stopped upload is the person's own choice: the text and files go back to the composer, and no
  // error is needed to explain it.
  useEffect(() => {
    const returned = outboxMessages.filter((message) => message.returned);
    if (!returned.length) return;
    cancelSend.current();
    for (const message of returned) void editOutboxMessage.current(message.clientMessageId);
  }, [outboxMessages]);
  const outboxStatuses = useMemo(() => {
    const statuses = new Map<string, OutboxRowStatus>();
    // The waiting messages share one status line, under the last of them.
    const lastWaiting = outboxMessages.findLast((message) => message.state === "waiting");
    for (const message of outboxMessages)
      if (message.state === "waiting" || message.state === "failed")
        statuses.set(outboxRowId(message), {
          message,
          online: serverOnline,
          showStatus: message.state === "failed" || message === lastWaiting,
          retry: () => outbox.retry(message.clientMessageId),
          edit: () => void editOutboxMessage.current(message.clientMessageId),
          cancel: () => void outbox.cancel(message.clientMessageId),
        });
    return statuses;
  }, [outboxMessages, serverOnline, outbox]);

  const replyToMessage = useCallback((message: ChatBubbleMessage) => {
    setReplyTarget(message);
    setReplyFocusVersion((version) => version + 1);
  }, []);
  const handleOpenThreadMessage = useCallback(
    (message: ChatBubbleMessage) => {
      onOpenThread?.(hostMessageId(message.id));
    },
    [onOpenThread, hostMessageId],
  );
  const canReply = !readOnly && serverOnline;
  const stableOnReply = useMemo(
    () => (canReply ? (onOpenThread ? handleOpenThreadMessage : replyToMessage) : undefined),
    [canReply, onOpenThread, handleOpenThreadMessage, replyToMessage],
  );
  const stableOnOpenThread = onOpenThread ? handleOpenThreadMessage : undefined;
  const canSaveSecretToVault = serverOnline && forkHost;
  const latestSend = useRef(sendMessage);
  latestSend.current = sendMessage;
  const send = useCallback((value: string) => latestSend.current(value), []);
  const cancelReply = useCallback(() => setReplyTarget(null), []);
  const dismissStarter = useCallback(() => setShowStarter(false), []);
  const respondToApproval = useCallback(
    (approval: PendingApproval, decision: ApprovalDecision) =>
      workspace().respondToApproval(target.serverId, { requestId: approval.requestId, decision }),
    [workspace, target.serverId],
  );
  const react = useCallback(
    (message: ChatBubbleMessage, emoji: string | null) =>
      workspace().setMessageReaction(target.id, target.serverId, hostMessageIds.get(message.id) ?? message.id, emoji),
    [workspace, target.id, target.serverId, hostMessageIds],
  );
  // The reaction route is an agent route. A channel message has no reaction.
  const canReact = target.kind === "agent";
  // Select text starts the selection, and a second tap on it ends the selection.
  const selectText = useCallback((message: ChatBubbleMessage) => {
    Keyboard.dismiss();
    setSelection((current) => (current?.message.id === message.id ? null : { message, selected: "" }));
  }, []);
  const changeSelection = useCallback(
    (selected: string) =>
      setSelection((current) => (current && current.selected !== selected ? { ...current, selected } : current)),
    [],
  );
  const selectNatively = useCallback(
    (message: ChatBubbleMessage, selected: string) =>
      setSelection((current) => {
        if (selected) {
          return current?.message.id === message.id && current.selected === selected ? current : { message, selected };
        }
        // An empty selection ends only the selection of its own message.
        return current?.message.id === message.id ? null : current;
      }),
    [],
  );
  const dismissSelection = useCallback(() => setSelection(null), []);
  const listUpload = useMemo(
    () =>
      sendingMessage && sendingUpload && !sendsToQueue
        ? {
            messageId: outboxRowId(sendingMessage),
            ...sendingUpload,
            cancel: () => outbox.cancelUpload(sendingMessage.clientMessageId),
          }
        : null,
    [sendingMessage, sendingUpload, sendsToQueue, outbox],
  );

  return (
    <GestureDetector gesture={edgeBackGesture}>
      <View className="flex-1" style={{ backgroundColor: background }}>
        <View
          className="flex-1"
          // Nothing here may switch on the card: this view is an ancestor of
          // the focused input, and each of pointerEvents and
          // accessibilityElementsHidden can take first responder with it, and
          // the keyboard with that. The card's own backdrop absorbs the taps,
          // and its accessibilityViewIsModal hides this from VoiceOver on iOS.
          // Android has no such flag, so it keeps the one prop that is its own.
          importantForAccessibility={attachments.menuOpen ? "no-hide-descendants" : "auto"}
        >
          <KeyboardGestureArea
            style={{ flex: 1 }}
            textInputNativeID="chat-composer-input"
            interpolator="ios"
            // No offset. KeyboardGestureArea turns one into an invisible
            // inputAccessoryView on the focused input, which makes the strip
            // over the composer part of the keyboard: iOS then refuses to put
            // the attachment menu on the plus it belongs to and floats it above
            // that strip instead. A swipe down still dismisses the keyboard
            // from the message list, only not from the composer itself.
            enableSwipeToDismiss={!(isAndroid && suggestionsOpen)}
          >
            <ChatHeader
              target={target}
              needsAction={needsAction && !readOnly}
              channelBrowser={readOnly ? null : channelBrowser}
              fallbackBackground={fieldBackground}
              foreground={foreground}
              liquidGlassAvailable={liquidGlassAvailable}
              topInset={insets.top}
              onBack={leaveConversation}
              kicker={headerKicker}
              trailing={headerTrailing}
              onActiveTicketChange={handleActiveTicketChange}
              // The voice overlay covers the chat. It blocks touches, and this
              // keeps screen readers on the transcript and the voice controls.
              accessibilityHidden={voiceOpen}
            />
            <ChatMessageList
              agents={serverAgents}
              rowsShown={rowsShown}
              target={target}
              accessibilityHidden={voiceOpen}
              motion={motion}
              sending={Boolean(sendingMessage)}
              awaitingTurn={serverOnline && awaitingTurn}
              keyboardOffset={keyboardOffset}
              canSend={serverOnline && canSend}
              online={serverOnline}
              activity={effectiveActivity}
              activities={effectiveActivities}
              historyState={
                ready
                  ? "ready"
                  : server?.initialConnectionPending
                    ? "connecting"
                    : !serverOnline
                      ? "waiting"
                      : historyLoadFailed
                        ? "error"
                        : "loading"
              }
              appActive={appActive}
              activeTurnId={effectiveActiveTurnId}
              // The form is a new object on each render. Without a question the list does not read it,
              // so it is left out and does not draw the list again.
              questionForm={questionForm?.messageId ? questionForm : undefined}
              onSelectQuestion={readOnly ? undefined : onSelectQuestion}
              activityAccessory={activityAccessory}
              approvals={readOnly ? undefined : approvals}
              browserRequests={chatBrowserRequests}
              serverName={server?.name ?? ""}
              onRespondApproval={respondToApproval}
              fieldBackground={fieldBackground}
              foreground={foreground}
              messages={messages}
              messageAliases={messageAliases}
              referenceMessages={referenceMessages}
              hasOlder={hasOlder}
              olderLoading={olderLoading}
              olderError={olderError}
              onLoadOlder={loadOlder}
              // In a channel with threads, Reply opens the message's thread, as on the desktop.
              onReply={stableOnReply}
              onOpenThread={stableOnOpenThread}
              onReact={canReact && !readOnly && serverOnline ? react : undefined}
              selectingMessageId={selection?.message.id ?? null}
              onSelectText={selectText}
              onSelectionChange={changeSelection}
              onNativeSelection={selectNatively}
              onDismissSelection={dismissSelection}
              muted={muted}
              raised={raised}
              showStarter={
                showStarter && serverOnline && canSend && ready && !effectiveActivity && projectedMessages.length === 0
              }
              topInset={headerTopInset}
              onDismissStarter={dismissStarter}
              onSelectStarter={send}
              onSendMessage={readOnly ? undefined : send}
              onRetryHistory={fetchHistory}
              focusMessageId={focusMessageId}
              onFocusPlaced={onFocusPlaced}
              firstUnreadMessageId={activeUnreadDivider?.firstUnreadId ?? null}
              unreadCount={activeUnreadDivider?.unreadCount}
              upload={listUpload}
              outboxStatuses={outboxStatuses}
              channelActions={channelActions}
            />
            {!voiceOpen &&
            !suggestionsOpen &&
            !attachments.menuOpen &&
            (detached || !atLatest) &&
            motion.historyVisible &&
            messages.length > 0 ? (
              <Animated.View
                pointerEvents="box-none"
                style={[
                  { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 15 },
                  scrollToLatestStyle,
                ]}
              >
                <ChatGlassIconButton
                  accessibilityLabel={t("mobile.chat.scrollToLatest")}
                  fallbackBackground={fieldBackground}
                  liquidGlassAvailable={liquidGlassAvailable}
                  onPress={showLatest}
                >
                  <ArrowDown color={String(foreground)} size={22} />
                </ChatGlassIconButton>
              </Animated.View>
            ) : null}
            <Animated.View
              style={[
                // Above the voice overlay, which covers the header, while the voice mode is open.
                { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: voiceOpen ? 31 : 20 },
                motion.composerStyle,
              ]}
              pointerEvents="box-none"
              onLayout={handleComposerLayout}
            >
              <ConnectionStatus
                server={server}
                // The history waits for the server: the chat says so under the reconnect status.
                note={
                  !ready && !server?.initialConnectionPending && !serverOnline ? t("mobile.chat.history.waiting") : null
                }
              />
              {showBrowserRequests
                ? chatBrowserRequests
                    .filter((request) => !asksForSecret(request))
                    .map((request) => (
                      <BrowserTakeoverCard
                        key={`${target.serverId}:${request.requestId}`}
                        request={request}
                        serverId={target.serverId}
                        serverName={server?.name}
                        agentName={serverAgents.find((agent) => agent.id === request.agentId)?.name ?? target.name}
                        respondToTakeover={(decision) =>
                          workspace().respondToBrowserTakeover(target.serverId, {
                            requestId: request.requestId,
                            decision,
                          })
                        }
                        openBrowser={
                          browserAllowed && browserViewAvailable
                            ? () =>
                                pushGuarded({
                                  pathname: "/browser/[agentId]",
                                  params: {
                                    agentId: request.agentId,
                                    serverId: target.serverId,
                                    tabId: request.tabId,
                                  },
                                })
                            : undefined
                        }
                      />
                    ))
                : null}
              {!voiceOpen && !readOnly ? composerAccessory : null}
              {statusNotice ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  type="body-xs"
                  className="mx-4 mb-1.5 rounded-xl bg-surface-secondary px-3 py-2 text-foreground"
                >
                  {statusNotice}
                </Typography.Paragraph>
              ) : null}
              {secretSavedNotice ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  type="body-xs"
                  className="mx-4 mb-1.5 rounded-xl bg-surface-secondary px-3 py-2 text-foreground"
                >
                  {secretSavedNotice}
                </Typography.Paragraph>
              ) : null}
              {secretOffers.length > 0 ? (
                <View className="mx-4 mb-1.5 gap-1.5">
                  {secretOffers.map((offer) => (
                    <View
                      key={offer.id}
                      accessibilityRole="alert"
                      className="gap-1.5 rounded-2xl border border-border px-3 py-2.5"
                      style={{ backgroundColor: fieldBackground, borderCurve: "continuous" }}
                    >
                      <View className="flex-row items-start justify-between gap-2">
                        <Typography.Paragraph type="body-xs" className="min-w-0 shrink font-semibold text-foreground">
                          {t("workspace.secretHygiene.title", { label: offer.secret.label })}
                        </Typography.Paragraph>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("common.close")}
                          hitSlop={8}
                          onPress={() => dismissSecretOffer(offer.id)}
                        >
                          <X size={16} color={String(muted)} />
                        </Pressable>
                      </View>
                      <Typography.Paragraph type="body-xs" className="text-muted">
                        {t("workspace.secretHygiene.body")}
                      </Typography.Paragraph>
                      {offer.error ? (
                        <Typography.Paragraph type="body-xs" className="text-danger-text">
                          {offer.error}
                        </Typography.Paragraph>
                      ) : null}
                      {canSaveSecretToVault ? (
                        <View className="flex-row justify-end">
                          <Button
                            size="sm"
                            variant="primary"
                            isDisabled={offer.saving}
                            onPress={() => void saveSecretOffer(offer)}
                          >
                            <Button.Label>{t("workspace.secretHygiene.save")}</Button.Label>
                          </Button>
                        </View>
                      ) : null}
                    </View>
                  ))}
                </View>
              ) : null}
              {sendError?.agentId === target.id ? (
                <Typography.Paragraph accessibilityRole="alert" className="bg-background px-4 py-2 text-danger-text">
                  {sendError.message}
                </Typography.Paragraph>
              ) : null}
              {outboxSnapshot.storageFailed && outboxMessages.length ? (
                <Typography.Paragraph accessibilityRole="alert" className="bg-background px-4 py-2 text-danger-text">
                  {t("mobile.chat.outbox.saveFailed")}
                </Typography.Paragraph>
              ) : null}
              {queue && !notice && !composerReplacement ? (
                <ChatQueueButton
                  chatId={queue.chatId}
                  count={queueCount}
                  error={Boolean(queue.error)}
                  waiting={queue.waiting.length > 0}
                  liquidGlassAvailable={liquidGlassAvailable}
                  fallbackBackground={fieldBackground}
                />
              ) : null}
              {/* Mounted while it leaves, so its capsules can animate out. */}
              <ChatSelectionBar
                visible={Boolean(selection) && !voiceOpen}
                canSend={canSend}
                liquidGlassAvailable={liquidGlassAvailable}
                fallbackBackground={fieldBackground}
                onAction={sendSelectionAction}
              />
              {notice ? (
                // As a closed task: the chat takes no messages, and a note takes the place of the composer.
                <Typography.Paragraph
                  type="body-xs"
                  align="center"
                  className="px-6 pt-2 text-text-secondary"
                  style={{ paddingBottom: Math.max(insets.bottom, 10) + 6 }}
                >
                  {notice}
                </Typography.Paragraph>
              ) : composerReplacement ? (
                <View className="bg-background px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 10) + 8 }}>
                  {composerReplacement}
                </View>
              ) : secretRequest ? (
                <BrowserSecretComposer
                  key={`${target.serverId}:${secretRequest.requestId}`}
                  request={secretRequest}
                  respond={(input) => workspace().respondToBrowserSecret(target.serverId, input)}
                  bottomInset={insets.bottom}
                  liquidGlassAvailable={liquidGlassAvailable}
                  fallbackBackground={fieldBackground}
                  foreground={foreground}
                  muted={muted}
                  action={action}
                  actionForeground={actionForeground}
                />
              ) : (
                <ChatComposer
                  sendRetryVersion={sendRetryVersion}
                  replyTarget={replyTarget}
                  replyFocusVersion={replyFocusVersion}
                  focusVersion={answerFocusVersion}
                  handoffFocusVersion={handoffFocusVersion}
                  onCancelReply={cancelReply}
                  mentionAgents={mentionAgents}
                  mentionMembers={mentionMembers}
                  mentionChannels={mentionChannels}
                  mentionBroadcasts={mentionBroadcasts}
                  mentionSkills={mentionSkills}
                  skillPickerVersion={skillPickerVersion}
                  onSuggestionsVisibleChange={setSuggestionsOpen}
                  key={target.id}
                  action={action}
                  actionForeground={actionForeground}
                  agentName={target.name}
                  placeholder={
                    answersQuestion
                      ? t("mobile.chat.question.answerPlaceholder")
                      : selection
                        ? t("mobile.chat.selection.describe")
                        : undefined
                  }
                  bottomInset={insets.bottom}
                  disabled={!canSend}
                  attachments={attachments}
                  draft={draft}
                  fallbackBackground={fieldBackground}
                  foreground={foreground}
                  liquidGlassAvailable={liquidGlassAvailable}
                  muted={muted}
                  raised={raised}
                  onChangeDraft={setDraft}
                  onSend={send}
                  onStop={requestStop}
                  keyboardProgress={motion.keyboardProgress}
                  menuOpen={attachments.menuOpen}
                  menuProgress={menuProgress}
                  stopping={stopping}
                  dictation={composerDictation}
                  voice={composerVoice}
                  voiceAvatar={voiceAvatar}
                  voicePalette={palette}
                  voiceAccent={accent}
                />
              )}
            </Animated.View>
          </KeyboardGestureArea>
        </View>
        {/* Not gated on `appActive`. The camera permission prompt makes iOS
            report the app inactive, and unmounting the card under it lost the
            selection that asked for the prompt: the card came back on the
            options and the first Camera never opened. The card stays and stops
            its preview instead. */}
        {attachments.menuAnchor && isFocused ? (
          <ChatAttachmentPanel
            anchor={attachments.menuAnchor}
            appActive={appActive}
            attachments={attachments}
            fallbackBackground={fieldBackground}
            foreground={foreground}
            keyboardHeight={motion.keyboardHeight}
            keyboardOffset={keyboardOffset}
            liquidGlassAvailable={liquidGlassAvailable}
            onClose={attachments.closeMenu}
            onUseSkill={mentionSkills?.length ? () => setSkillPickerVersion((version) => version + 1) : undefined}
            progress={menuProgress}
          />
        ) : null}
      </View>
    </GestureDetector>
  );
}
