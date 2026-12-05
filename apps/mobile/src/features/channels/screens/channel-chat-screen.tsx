import {
  CHANNEL_TYPING_INTERVAL_MS,
  type ChannelMessage,
  type ChannelTask,
  canAdministerServer,
  channelKind,
  channelMembersAnswer,
  type RespondToPromptInput,
} from "@openbot/contracts/ipc";
import {
  type ChannelDirectory,
  conversationName,
  readerJoined,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
import { createWorkspaceLinkUrl } from "@openbot/team-client/workspace-location";
import * as Clipboard from "expo-clipboard";
import * as Crypto from "expo-crypto";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { type NavigationProp, type ParamListBase, useNavigation } from "expo-router/react-navigation";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Bell from "lucide-react-native/icons/bell";
import BellOff from "lucide-react-native/icons/bell-off";
import Check from "lucide-react-native/icons/check";
import Square from "lucide-react-native/icons/square";
import SquareCheck from "lucide-react-native/icons/square-check";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, TextInput, View, type ViewStyle } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { ChatGlassIconButton } from "@/features/chat/components/chat-glass-icon-button";
import type { ChannelMessageHandlers } from "@/features/chat/components/chat-message-list";
import { ChatView } from "@/features/chat/components/chat-view";
import { useLeaveChat } from "@/features/chat/components/use-leave-chat";
import { useQuestionPrompt } from "@/features/chat/components/use-question-prompt";
import { type ChatBubbleMessage, chatRowIndex, projectChannelMessages } from "@/features/chat/model/chat-messages";
import type { MentionChannel, MentionMember } from "@/features/chat/model/composer-mentions";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import {
  useApprovalRequests,
  useBrowserRequests,
  useChannelTyping,
  useWorkspaceReadRevision,
  useWorkspaceSavedRevision,
} from "@/features/workspace/components/use-live-workspace";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileAgentActivity, MobileAgentWaitReason } from "@/features/workspace/model/agent-activity";
import { showsOnline } from "@/features/workspace/model/server-status";
import { openChannelThread } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";
import { useReducedTransparency } from "@/shared/lib/use-reduced-transparency";
import {
  hydrateWorkspaceLocalStores,
  mobileWorkspaceDraftsStore,
  mobileWorkspaceFrecencyStore,
} from "@/shared/lib/workspace-local-stores";
import { ChannelTypingBar } from "../components/channel-typing-bar";
import { useChannels } from "../components/use-channels";
import { threadKey } from "../model/channel-store";
import { channelTaskActivities, channelTasksNeedingAction } from "../model/channel-task-actions";

const MAX_FOCUS_SEARCH_PAGES = 25;
const FOCUS_NOT_FOUND_NOTICE_MS = 4_000;
const EMPTY_CHANNEL_MESSAGES: ChannelMessage[] = [];
const EMPTY_CHANNEL_TASKS: ChannelTask[] = [];
const EMPTY_ACTIVITIES: MobileAgentActivity[] = [];

function sameAgentIdentity(left: MobileAgent, right: MobileAgent): boolean {
  return (
    left.id === right.id &&
    left.serverId === right.serverId &&
    left.name === right.name &&
    left.avatarUrl === right.avatarUrl &&
    left.avatarSeed === right.avatarSeed &&
    left.avatarHue === right.avatarHue &&
    left.sleepingSince === right.sleepingSince &&
    left.faceStyle === right.faceStyle &&
    left.faceSeed === right.faceSeed &&
    left.faceSkin === right.faceSkin
  );
}

interface InlineMessageEditorProps {
  messageId: string;
  initialText: string;
  saving: boolean;
  fieldBackground: ViewStyle["backgroundColor"];
  foreground: ViewStyle["backgroundColor"];
  muted: ViewStyle["backgroundColor"];
  accentForeground: ViewStyle["backgroundColor"];
  onCancel: () => void;
  onSave: (messageId: string, text: string) => void;
}

/** Keeps edit draft text local so typing does not re-render the channel screen or message list. */
const InlineMessageEditor = memo(function InlineMessageEditor({
  messageId,
  initialText,
  saving,
  fieldBackground,
  foreground,
  muted,
  accentForeground,
  onCancel,
  onSave,
}: InlineMessageEditorProps) {
  const { t } = useText();
  const [text, setText] = useState(initialText);
  return (
    <View
      className="mx-4 gap-2 rounded-2xl border border-border p-3"
      style={{ backgroundColor: fieldBackground, borderCurve: "continuous" }}
    >
      <View className="flex-row items-center justify-between">
        <Typography.Paragraph type="body-xs" className="font-semibold text-foreground">
          {t("workspace.app.edit.label")}
        </Typography.Paragraph>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("workspace.app.composer.cancelEdit")}
          hitSlop={8}
          onPress={onCancel}
        >
          <X size={16} color={String(muted)} />
        </Pressable>
      </View>
      <TextInput
        autoFocus
        multiline
        value={text}
        onChangeText={setText}
        className="min-h-10 max-h-28 font-sans text-foreground"
        {...selectionColorProps(foreground)}
        style={{ fontSize: 15, lineHeight: 20, textAlignVertical: "top" }}
      />
      <View className="flex-row justify-end gap-2">
        <Button size="sm" variant="ghost" isDisabled={saving} onPress={onCancel}>
          <Button.Label>{t("common.cancel")}</Button.Label>
        </Button>
        <Button size="sm" variant="primary" isDisabled={saving || !text.trim()} onPress={() => onSave(messageId, text)}>
          <Check size={14} color={String(accentForeground)} />
          <Button.Label>{t("common.save")}</Button.Label>
        </Button>
      </View>
    </View>
  );
});

interface LiveChannelTypingBarProps {
  serverId: string;
  channelId: string;
  threadRootId: string | null;
  messages: readonly ChannelMessage[];
  allMessages?: readonly (readonly ChannelMessage[] | undefined)[];
  tasks: readonly ChannelTask[];
  leadAgentId: string | null;
  directory: ChannelDirectory;
  agentsById: ReadonlyMap<string, MobileAgent>;
  stoppingAgentIds: ReadonlySet<string>;
  onStopAgent: (agentId: string, taskIds: string[]) => void;
}

/** Isolates typing subscriptions from `ChannelChat` and `ChatView` so typing events only re-render the bar. */
const LiveChannelTypingBar = memo(function LiveChannelTypingBar({
  serverId,
  channelId,
  threadRootId,
  messages,
  allMessages,
  tasks,
  leadAgentId,
  directory,
  agentsById,
  stoppingAgentIds,
  onStopAgent,
}: LiveChannelTypingBarProps) {
  const typingEntries = useChannelTyping(serverId, channelId);
  return (
    <ChannelTypingBar
      typingEntries={typingEntries}
      threadRootId={threadRootId}
      messages={messages}
      allMessages={allMessages}
      tasks={tasks}
      leadAgentId={leadAgentId}
      directory={directory}
      agentsById={agentsById}
      stoppingAgentIds={stoppingAgentIds}
      onStopAgent={onStopAgent}
    />
  );
});

/** A channel, or with `rootId` one thread of it: the root message and its replies. */
export function ChannelChatScreen() {
  const { channelId, serverId, rootId, messageId, focusNonce } = useLocalSearchParams<{
    channelId: string;
    serverId: string;
    rootId?: string;
    messageId?: string;
    focusNonce?: string;
  }>();
  return (
    <ChannelChat
      key={`${serverId}:${channelId}:${rootId ?? ""}`}
      channelId={channelId}
      serverId={serverId}
      rootId={rootId || null}
      focusMessageId={messageId || null}
      focusNonce={focusNonce || null}
    />
  );
}

function ChannelChat({
  channelId,
  serverId,
  rootId,
  focusMessageId,
  focusNonce,
}: {
  channelId: string;
  serverId: string;
  rootId: string | null;
  focusMessageId: string | null;
  focusNonce: string | null;
}) {
  const { t } = useText();
  const isFocused = useIsFocused();
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const { session } = useMobileSession();
  const leaveChat = useLeaveChat();
  const { channelsApi } = useMobileWorkspaceActions();
  const serverAgentsRef = useRef<MobileAgent[]>([]);
  const serverAgents = useMobileWorkspaceSelector((current) => {
    const next = current.agents.filter((agent) => agent.serverId === serverId);
    const prev = serverAgentsRef.current;
    if (
      prev.length === next.length &&
      prev.every((item, index) => {
        const candidate = next[index];
        return candidate !== undefined && sameAgentIdentity(item, candidate);
      })
    ) {
      return prev;
    }
    serverAgentsRef.current = next;
    return next;
  });
  const server = useMobileWorkspaceSelector((current) => current.servers.find((item) => item.id === serverId));
  const { activeMembers } = useServerMembers(serverId);
  const [foreground, muted, fieldBackground, accent, accentForeground] = useThemeColor([
    "foreground",
    "muted",
    "default",
    "accent",
    "accent-foreground",
  ]);
  const reducedTransparency = useReducedTransparency();
  const liquidGlassAvailable = isLiquidGlassAvailable() && !reducedTransparency;

  // A sheet removes focus, but the chat remains mounted behind it. Release history
  // only when this route unmounts; the workspace pauses network reads in the background.
  const state = useChannels(serverId, channelId);
  const store = state.store;
  useEffect(
    () => (rootId ? store.observeThread(serverId, channelId, rootId) : undefined),
    [store, serverId, channelId, rootId],
  );

  // Record channel visit for frecency sorting and hydrate local drafts store.
  const draftKey = useMemo(
    () =>
      mobileWorkspaceDraftsStore.draftKey({
        serverId,
        kind: rootId ? "thread" : "channel",
        targetId: channelId,
        threadRootId: rootId ?? undefined,
      }),
    [serverId, channelId, rootId],
  );
  const [initialDraft, setInitialDraft] = useState(() => mobileWorkspaceDraftsStore.get(draftKey)?.text ?? "");
  useEffect(() => {
    void hydrateWorkspaceLocalStores().then(() => {
      mobileWorkspaceFrecencyStore.record(channelId);
      const saved = mobileWorkspaceDraftsStore.get(draftKey)?.text ?? "";
      if (saved) setInitialDraft((current) => current || saved);
    });
  }, [channelId, draftKey]);

  const activeThreadKey = rootId ? threadKey(channelId, rootId) : null;
  const channelPage = state.pages.get(channelId);
  const page = activeThreadKey ? state.threads.get(activeThreadKey) : channelPage;
  const summary = state.channels.find((item) => item.id === channelId);
  const channel = summary ?? page?.channel;
  const online = server?.state === "online";
  const isAdmin = canAdministerServer(server?.role);
  const archived = Boolean(channel?.archived);
  const forkHost = useIsForkHost(serverId);

  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const members = useMemo(
    () => serverAgents.filter((agent) => channel?.members.some((member) => member.agentId === agent.id)),
    [serverAgents, channel?.members],
  );

  const localUserId = session?.user.id ? `local-user:${session.user.id}` : null;
  const readerId = server?.memberId || server?.membershipId || localUserId || "";
  const directory = useMemo<ChannelDirectory>(() => {
    const people = (activeMembers ?? []).map((member) => ({
      id: member.membershipId,
      name: workspacePersonName({ name: member.name, email: member.email }),
      avatarUrl: member.avatarUrl ?? null,
      role: member.role,
    }));
    return {
      agents: serverAgents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        avatarUrl: agent.avatarUrl ?? null,
        avatarSeed: agent.avatarSeed,
        avatarHue: agent.avatarHue,
        sleepingSince: agent.sleepingSince ?? null,
      })),
      people,
      reader: {
        id: readerId || null,
        name: session?.user.name ?? "",
      },
      isReader: (id) =>
        Boolean(
          id &&
            (id === server?.memberId || id === server?.membershipId || (localUserId !== null && id === localUserId)),
        ),
    };
  }, [activeMembers, serverAgents, readerId, session?.user.name, server?.memberId, server?.membershipId, localUserId]);

  const mentionMembers = useMemo<MentionMember[]>(
    () =>
      (activeMembers ?? [])
        .filter((member) => !directory.isReader(member.membershipId))
        .map((member) => ({
          id: member.membershipId,
          name: workspacePersonName({ name: member.name, email: member.email }),
          avatarUrl: member.avatarUrl ?? null,
        })),
    [activeMembers, directory],
  );

  const mentionChannels = useMemo<MentionChannel[]>(
    () =>
      state.channels
        .filter((item) => !item.archived && channelKind(item) === "channel")
        .map((item) => ({
          id: item.id,
          name: item.name,
          private: item.visibility === "private",
        })),
    [state.channels],
  );

  const joined = channel ? readerJoined(directory, channel) : true;
  const readOnly = archived || !joined;

  const [joining, setJoining] = useState(false);
  const handleJoin = useCallback(() => {
    if (!online || joining) return;
    setJoining(true);
    void haptics.selection();
    void store
      .command(serverId, { type: "join", operationId: Crypto.randomUUID(), channelId })
      .then(() => haptics.notification("success"))
      .catch((error: unknown) => {
        void haptics.notification("error");
        showFailureAlert(error, "turn", t("workspace.app.error.join"), t("mobile.chat.tryAgain"));
      })
      .finally(() => setJoining(false));
  }, [online, joining, store, serverId, channelId, t]);

  const [activeFocusMessageId, setActiveFocusMessageId] = useState<string | null>(focusMessageId);
  const [focusNotFound, setFocusNotFound] = useState(false);
  const focusNotFoundTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFocusNotFound = useCallback(() => {
    setFocusNotFound(true);
    if (focusNotFoundTimer.current !== null) clearTimeout(focusNotFoundTimer.current);
    focusNotFoundTimer.current = setTimeout(() => {
      focusNotFoundTimer.current = null;
      setFocusNotFound(false);
    }, FOCUS_NOT_FOUND_NOTICE_MS);
  }, []);
  useEffect(
    () => () => {
      if (focusNotFoundTimer.current !== null) clearTimeout(focusNotFoundTimer.current);
    },
    [],
  );
  const clearFocus = useCallback(() => {
    setActiveFocusMessageId(null);
    navigation.setParams({ messageId: undefined, focusNonce: undefined });
  }, [navigation]);
  useEffect(() => {
    void focusNonce;
    setActiveFocusMessageId(focusMessageId);
    if (focusMessageId) setFocusNotFound(false);
  }, [focusMessageId, focusNonce]);

  const membersAnswer = channel ? channelMembersAnswer(channel) : true;
  const messages = useMemo(
    () =>
      projectChannelMessages(page?.messages ?? [], server?.membershipId ?? null, {
        directory,
        tasks: page?.tasks,
        membersAnswer,
        keepId: activeFocusMessageId ?? undefined,
      }),
    [page?.messages, page?.tasks, server?.membershipId, directory, membersAnswer, activeFocusMessageId],
  );

  // When opening at a focused message not present in the initial page, walk up to 25 older pages.
  const hasPage = Boolean(page);
  const hasFocusInPage = Boolean(
    activeFocusMessageId && page?.messages.some((item) => item.id === activeFocusMessageId),
  );
  const hasFocusInMessages = Boolean(activeFocusMessageId && chatRowIndex(messages, activeFocusMessageId) >= 0);
  useEffect(() => {
    if (!activeFocusMessageId || !hasPage || !online || hasFocusInMessages) return;
    if (hasFocusInPage) {
      // The message is in the page but produces no visible row (e.g. deleted or a filtered step entry).
      clearFocus();
      showFocusNotFound();
      return;
    }
    let active = true;
    void (async () => {
      let pagesLoaded = 0;
      while (active && pagesLoaded < MAX_FOCUS_SEARCH_PAGES) {
        const currentState = store.get(serverId);
        const currentPage = rootId
          ? currentState.threads.get(threadKey(channelId, rootId))
          : currentState.pages.get(channelId);
        if (!currentPage) break;
        if (currentPage.messages.some((item) => item.id === activeFocusMessageId)) return;
        if (currentPage.olderCursor == null) break;
        pagesLoaded += 1;
        try {
          await (rootId ? store.olderThread(serverId, channelId, rootId) : store.older(serverId, channelId));
        } catch {
          break;
        }
      }
      if (!active) return;
      const finalState = store.get(serverId);
      const finalPage = rootId ? finalState.threads.get(threadKey(channelId, rootId)) : finalState.pages.get(channelId);
      if (!finalPage?.messages.some((item) => item.id === activeFocusMessageId)) {
        clearFocus();
        showFocusNotFound();
      }
    })();
    return () => {
      active = false;
    };
  }, [
    activeFocusMessageId,
    clearFocus,
    hasPage,
    hasFocusInPage,
    online,
    hasFocusInMessages,
    store,
    serverId,
    channelId,
    rootId,
    showFocusNotFound,
  ]);

  // Saved items state for this channel (refreshes when `workspace-saved-changed` arrives while focused).
  const savedRevision = useWorkspaceSavedRevision(serverId);
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    void savedRevision;
    if (!isFocused || !online || !forkHost) return;
    let active = true;
    void channelsApi(serverId)
      .workspaceSaved({ channelId, state: "saved" })
      .then((result) => {
        if (!active) return;
        setSavedIds(new Set(result.items.map((item) => item.messageId)));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isFocused, online, forkHost, serverId, channelId, savedRevision, channelsApi]);

  // Thread follow state (when viewing a thread, or for root messages with replies in the channel).
  const readRevision = useWorkspaceReadRevision(serverId);
  const [threadFollowed, setThreadFollowed] = useState<boolean | null>(null);
  const [followPending, setFollowPending] = useState(false);
  const [followedThreadIds, setFollowedThreadIds] = useState<ReadonlySet<string>>(() => new Set());
  const channelThreadRootKey = useMemo(() => {
    if (rootId) return "";
    return messages
      .flatMap((item) => (item.kind === "message" && item.thread ? [item.id] : []))
      .sort()
      .join("\n");
  }, [messages, rootId]);
  useEffect(() => {
    void readRevision;
    if (!isFocused || !online || !forkHost) return;
    if (rootId) {
      let active = true;
      void channelsApi(serverId)
        .workspaceThreadStates({ channelId, rootIds: [rootId] })
        .then((result) => {
          if (!active) return;
          const found = result.threads.find((item) => item.rootId === rootId);
          setThreadFollowed(found ? found.followed : false);
        })
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }
    if (!channelThreadRootKey) {
      setFollowedThreadIds((current) => (current.size === 0 ? current : new Set()));
      return;
    }
    const rootIds = channelThreadRootKey.split("\n");
    let active = true;
    void channelsApi(serverId)
      .workspaceThreadStates({ channelId, rootIds })
      .then((result) => {
        if (!active) return;
        setFollowedThreadIds(new Set(result.threads.filter((item) => item.followed).map((item) => item.rootId)));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isFocused, rootId, channelThreadRootKey, online, forkHost, serverId, channelId, readRevision, channelsApi]);

  const toggleFollowThread = useCallback(() => {
    if (!rootId || !online || !forkHost || followPending) return;
    const nextFollowed = !(threadFollowed ?? false);
    setThreadFollowed(nextFollowed);
    setFollowPending(true);
    void haptics.selection();
    void channelsApi(serverId)
      .workspaceFollowThread({
        operationId: Crypto.randomUUID(),
        channelId,
        threadRootId: rootId,
        followed: nextFollowed,
      })
      .then((updated) => {
        setThreadFollowed(updated.followed);
      })
      .catch((error: unknown) => {
        setThreadFollowed(!nextFollowed);
        void haptics.notification("error");
        showFailureAlert(error, "turn", t("workspace.message.actionFailed"), t("mobile.chat.tryAgain"));
      })
      .finally(() => setFollowPending(false));
  }, [rootId, online, forkHost, followPending, threadFollowed, channelsApi, serverId, channelId, t]);

  // Outbound throttled typing signal (~every 3s while typing).
  const lastTypingSentAt = useRef(0);
  const typingActiveRef = useRef(false);
  const isFocusedRef = useRef(isFocused);
  const mountedRef = useRef(true);
  // Sync focus and mount refs before passive child effects flush drafts on blur or unmount.
  useLayoutEffect(() => {
    isFocusedRef.current = isFocused;
  }, [isFocused]);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const sendTypingSignal = useCallback(
    (typing: boolean) => {
      if (!online || archived || !joined || !forkHost) return;
      const now = Date.now();
      if (typing) {
        if (!mountedRef.current || !isFocusedRef.current) return;
        if (typingActiveRef.current && now - lastTypingSentAt.current < CHANNEL_TYPING_INTERVAL_MS) return;
        lastTypingSentAt.current = now;
        typingActiveRef.current = true;
      } else {
        if (!typingActiveRef.current) return;
        typingActiveRef.current = false;
        lastTypingSentAt.current = 0;
      }
      void channelsApi(serverId)
        .channelTyping({
          channelId,
          ...(rootId ? { threadRootId: rootId } : {}),
          typing,
        })
        .catch(() => undefined);
    },
    [online, archived, joined, forkHost, channelsApi, serverId, channelId, rootId],
  );
  useEffect(() => {
    if (!isFocused) sendTypingSignal(false);
  }, [isFocused, sendTypingSignal]);
  useEffect(() => () => sendTypingSignal(false), [sendTypingSignal]);

  const handleDraftChange = useCallback(
    (text: string) => {
      mobileWorkspaceDraftsStore.set({
        key: draftKey,
        serverId,
        kind: rootId ? "thread" : "channel",
        targetId: channelId,
        threadRootId: rootId ?? undefined,
        text,
      });
      sendTypingSignal(text.trim().length > 0);
    },
    [draftKey, serverId, rootId, channelId, sendTypingSignal],
  );

  // Thread "Also send to #channel" checkbox state (routed through the standard outbox).
  const [alsoToChannel, setAlsoToChannel] = useState(false);
  const handleDidSend = useCallback(() => {
    sendTypingSignal(false);
    setAlsoToChannel(false);
  }, [sendTypingSignal]);

  // Inline message editor state for "Edit message" (draft text lives inside `InlineMessageEditor`).
  const [editingMessage, setEditingMessage] = useState<{ id: string; initialText: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const handleCancelEdit = useCallback(() => {
    void haptics.selection();
    setEditingMessage(null);
  }, []);
  const handleSaveEdit = useCallback(
    (messageId: string, text: string) => {
      if (savingEdit) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      setSavingEdit(true);
      void haptics.selection();
      const revert = store.applyOptimisticEdit(
        serverId,
        channelId,
        messageId,
        trimmed,
        new Date().toISOString(),
        rootId,
      );
      void channelsApi(serverId)
        .channelCommand({
          type: "edit",
          operationId: Crypto.randomUUID(),
          channelId,
          messageId,
          text: trimmed,
        })
        .then(() => {
          setEditingMessage(null);
        })
        .catch((error: unknown) => {
          revert?.();
          void haptics.notification("error");
          showFailureAlert(error, "turn", t("workspace.app.error.edit"), t("mobile.chat.tryAgain"));
        })
        .finally(() => setSavingEdit(false));
    },
    [savingEdit, store, serverId, channelId, rootId, channelsApi, t],
  );

  // Stop running agent tasks from the live typing bar.
  const [stoppingAgentIds, setStoppingAgentIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleStopAgent = useCallback(
    (agentId: string, taskIds: string[]) => {
      if (taskIds.length === 0) return;
      setStoppingAgentIds((current) => new Set([...current, agentId]));
      const agentName = agentsById.get(agentId)?.name ?? t("mobile.workspace.needsYou.unknownAgent");
      void Promise.all(
        taskIds.map((taskId) =>
          channelsApi(serverId).channelCommand({
            type: "stop",
            operationId: Crypto.randomUUID(),
            channelId,
            taskId,
            recipientAgentId: null,
          }),
        ),
      )
        .catch((error: unknown) => {
          void haptics.notification("error");
          showFailureAlert(
            error,
            "turn",
            t("workspace.typing.stopFailed", { name: agentName }),
            t("mobile.chat.tryAgain"),
          );
        })
        .finally(() => {
          setStoppingAgentIds((current) => {
            if (!current.has(agentId)) return current;
            const next = new Set(current);
            next.delete(agentId);
            return next;
          });
        });
    },
    [agentsById, channelsApi, serverId, channelId, t],
  );

  // A host with channel-attention-v1 names the thread of each member in this channel. A request on
  // one of them belongs here, and not in the agent's own chat.
  const threadIds = useMemo(
    () => (summary?.threads?.length ? new Set(summary.threads.map((thread) => thread.threadId)) : null),
    [summary?.threads],
  );
  const serverApprovals = useApprovalRequests(serverId);
  const approvals = useMemo(() => {
    if (archived) return [];
    if (threadIds) return serverApprovals.filter((approval) => threadIds.has(approval.threadId));
    // An older host: as on the desktop, a member's approval belongs here while that member runs a task of this channel.
    const workers = new Set(
      (page?.tasks ?? []).flatMap((task) => (task.state === "running" && task.ownerAgentId ? [task.ownerAgentId] : [])),
    );
    return serverApprovals.filter((approval) => workers.has(approval.agentId));
  }, [serverApprovals, archived, threadIds, page?.tasks]);
  const serverBrowserRequests = useBrowserRequests(serverId);

  // A member that asks in this channel waits for the person, and its row says what for.
  // Fork hosts render live thinking/working/routing/waiting in `ChannelTypingBar` instead of duplicate rows.
  const activities = useMemo(() => {
    if (!online || archived || forkHost) return EMPTY_ACTIVITIES;
    const working = channelTaskActivities(page?.tasks ?? [], page?.messages ?? [], channel?.leadAgentId ?? null);
    const waits = new Map<string, MobileAgentWaitReason>();
    for (const approval of approvals) waits.set(approval.agentId, "approval");
    for (const request of serverBrowserRequests)
      if (threadIds?.has(request.threadId)) waits.set(request.agentId, "takeover");
    for (const entry of page?.messages ?? [])
      if (
        entry.author.kind === "agent" &&
        !entry.superseded &&
        entry.message.questionPrompt &&
        !entry.message.questionPrompt.resolution
      )
        waits.set(entry.author.id, "question");
    if (waits.size === 0) return working.length === 0 ? EMPTY_ACTIVITIES : working;
    const waiting = (activity: MobileAgentActivity, reason: MobileAgentWaitReason): MobileAgentActivity => ({
      ...activity,
      phase: "waiting",
      detail: null,
      reason,
    });
    const next = working.map((activity) => {
      const reason = activity.agentId ? waits.get(activity.agentId) : undefined;
      return reason ? waiting(activity, reason) : activity;
    });
    for (const [agentId, reason] of waits)
      if (!next.some((activity) => activity.agentId === agentId))
        next.push(waiting({ agentId, turnId: null, phase: "working", detail: null }, reason));
    return next;
  }, [
    online,
    archived,
    forkHost,
    channel?.leadAgentId,
    page?.tasks,
    page?.messages,
    approvals,
    serverBrowserRequests,
    threadIds,
  ]);

  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const readThrough = useRef(0);
  const markedUnreadRef = useRef(false);
  const throughSequence = page?.throughSequence ?? 0;

  const markRead = useCallback(() => {
    if (markedUnreadRef.current) return;
    if (throughSequence <= readThrough.current) return;
    readThrough.current = throughSequence;
    if (rootId) {
      if (!forkHost) return;
      void channelsApi(serverId)
        .workspaceReadThread({
          operationId: Crypto.randomUUID(),
          channelId,
          threadRootId: rootId,
          throughSequence,
        })
        .catch(() => {
          readThrough.current = 0;
        });
      return;
    }
    void store
      .command(serverId, { type: "read", operationId: Crypto.randomUUID(), channelId, throughSequence })
      .catch(() => {
        readThrough.current = 0;
      });
  }, [store, serverId, channelId, rootId, forkHost, throughSequence, channelsApi]);

  const fetchHistory = useCallback(() => {
    void store.refresh(serverId);
  }, [store, serverId]);
  const loadOlder = useCallback(() => {
    if (olderLoading) return;
    setOlderLoading(true);
    setOlderError(false);
    void (rootId ? store.olderThread(serverId, channelId, rootId) : store.older(serverId, channelId))
      .catch(() => setOlderError(true))
      .finally(() => setOlderLoading(false));
  }, [store, serverId, channelId, rootId, olderLoading]);
  const openThread = useCallback(
    (messageId: string) => openChannelThread(channelId, messageId, serverId),
    [channelId, serverId],
  );

  // Channel message actions (4.1 reactions + 4.4 edit, delete, mark unread, pin, save, copy link).
  const isDirectConversation = channel ? channelKind(channel) !== "channel" : false;
  const channelActions = useMemo<ChannelMessageHandlers>(() => {
    const canMutate = forkHost && online && !archived && joined;
    return {
      savedMessageIds: savedIds,
      followedThreadIds,
      canDeleteAny: isAdmin,
      isDirectConversation,
      showSteps: forkHost && online,
      onOpenThreadRoot: rootId ? undefined : openThread,
      onCopyLink: (message: ChatBubbleMessage) => {
        const url = createWorkspaceLinkUrl(
          "openbot://workspace",
          rootId
            ? { kind: "thread", hostId: serverId, channelId, threadRootId: rootId, messageId: message.id }
            : { kind: "channel", hostId: serverId, channelId, messageId: message.id },
        );
        void Clipboard.setStringAsync(url)
          .then(() => haptics.notification("success"))
          .catch((error: unknown) => {
            void haptics.notification("error");
            showFailureAlert(error, "turn", t("mobile.chat.message.copyFailed"), t("mobile.chat.copyFailedMessage"));
          });
      },
      onToggleReaction: canMutate
        ? (message: ChatBubbleMessage, emoji: string) => {
            const optimistic = store.applyOptimisticReaction(
              serverId,
              channelId,
              message.id,
              emoji,
              readerId,
              directory.isReader,
              rootId,
            );
            const action = optimistic?.action ?? "add";
            void channelsApi(serverId)
              .channelCommand({
                type: "react",
                operationId: Crypto.randomUUID(),
                channelId,
                messageId: message.id,
                emoji,
                action,
              })
              .catch((error: unknown) => {
                optimistic?.revert();
                void haptics.notification("error");
                showFailureAlert(error, "turn", t("workspace.app.error.react"), t("mobile.chat.tryAgain"));
              });
          }
        : undefined,
      onEditMessage: canMutate
        ? (message: ChatBubbleMessage) => {
            setEditingMessage({ id: message.id, initialText: message.body });
          }
        : undefined,
      onDeleteMessage: canMutate
        ? (message: ChatBubbleMessage) => {
            Alert.alert(t("workspace.app.message.deleteTitle"), t("workspace.app.message.deleteDescription"), [
              { text: t("common.cancel"), style: "cancel" },
              {
                text: t("common.delete"),
                style: "destructive",
                onPress: () => {
                  const revert = store.applyOptimisticDelete(
                    serverId,
                    channelId,
                    message.id,
                    new Date().toISOString(),
                    rootId,
                  );
                  void channelsApi(serverId)
                    .channelCommand({
                      type: "delete",
                      operationId: Crypto.randomUUID(),
                      channelId,
                      messageId: message.id,
                    })
                    .catch((error: unknown) => {
                      revert?.();
                      void haptics.notification("error");
                      showFailureAlert(error, "turn", t("workspace.app.error.delete"), t("mobile.chat.tryAgain"));
                    });
                },
              },
            ]);
          }
        : undefined,
      onMarkUnread:
        forkHost && online
          ? (message: ChatBubbleMessage) => {
              markedUnreadRef.current = true;
              readThrough.current = 0;
              void channelsApi(serverId)
                .workspaceMarkUnread({
                  operationId: Crypto.randomUUID(),
                  channelId,
                  messageId: message.id,
                  ...(rootId ? { threadRootId: rootId } : {}),
                })
                .then(() => haptics.notification("success"))
                .catch((error: unknown) => {
                  markedUnreadRef.current = false;
                  void haptics.notification("error");
                  showFailureAlert(error, "turn", t("workspace.message.actionFailed"), t("mobile.chat.tryAgain"));
                });
            }
          : undefined,
      onTogglePin: canMutate
        ? (message: ChatBubbleMessage) => {
            void channelsApi(serverId)
              .workspaceSetPinned({
                operationId: Crypto.randomUUID(),
                channelId,
                messageId: message.id,
                pinned: !message.pinned,
              })
              .then(() => haptics.notification("success"))
              .catch((error: unknown) => {
                void haptics.notification("error");
                showFailureAlert(error, "turn", t("workspace.message.actionFailed"), t("mobile.chat.tryAgain"));
              });
          }
        : undefined,
      onToggleFollowThread:
        !rootId && forkHost && online
          ? (message: ChatBubbleMessage) => {
              const wasFollowed = followedThreadIds.has(message.id);
              const nextFollowed = !wasFollowed;
              setFollowedThreadIds((current) => {
                const next = new Set(current);
                if (nextFollowed) next.add(message.id);
                else next.delete(message.id);
                return next;
              });
              void channelsApi(serverId)
                .workspaceFollowThread({
                  operationId: Crypto.randomUUID(),
                  channelId,
                  threadRootId: message.id,
                  followed: nextFollowed,
                })
                .then((updated) => {
                  setFollowedThreadIds((current) => {
                    const next = new Set(current);
                    if (updated.followed) next.add(message.id);
                    else next.delete(message.id);
                    return next;
                  });
                  void haptics.notification("success");
                })
                .catch((error: unknown) => {
                  setFollowedThreadIds((current) => {
                    const next = new Set(current);
                    if (wasFollowed) next.add(message.id);
                    else next.delete(message.id);
                    return next;
                  });
                  void haptics.notification("error");
                  showFailureAlert(error, "turn", t("workspace.message.actionFailed"), t("mobile.chat.tryAgain"));
                });
            }
          : undefined,
      onToggleSave:
        forkHost && online
          ? (message: ChatBubbleMessage) => {
              const wasSaved = savedIds.has(message.id);
              setSavedIds((current) => {
                const next = new Set(current);
                if (wasSaved) next.delete(message.id);
                else next.add(message.id);
                return next;
              });
              void channelsApi(serverId)
                .workspaceSetSaved({
                  operationId: Crypto.randomUUID(),
                  channelId,
                  messageId: message.id,
                  state: wasSaved ? null : "saved",
                })
                .then(() => haptics.notification("success"))
                .catch((error: unknown) => {
                  setSavedIds((current) => {
                    const next = new Set(current);
                    if (wasSaved) next.add(message.id);
                    else next.delete(message.id);
                    return next;
                  });
                  void haptics.notification("error");
                  showFailureAlert(error, "turn", t("workspace.message.actionFailed"), t("mobile.chat.tryAgain"));
                });
            }
          : undefined,
    };
  }, [
    forkHost,
    online,
    archived,
    joined,
    isAdmin,
    savedIds,
    followedThreadIds,
    isDirectConversation,
    rootId,
    openThread,
    serverId,
    channelId,
    store,
    readerId,
    directory.isReader,
    channelsApi,
    t,
  ]);

  // The phone keeps a message while the server is offline and sends it when it is back.
  const canSend = Boolean(channel) && !archived && joined;
  const [selectedPromptId, selectPrompt] = useState<string | null>(null);
  const pendingPrompts = useMemo(
    () => messages.filter((message) => message.kind === "question" && !message.prompt.resolution),
    [messages],
  );
  const activePrompt = useMemo(
    () => pendingPrompts.find((message) => message.id === selectedPromptId) ?? pendingPrompts[0],
    [pendingPrompts, selectedPromptId],
  );
  const promptAuthor = useMemo(
    () => (activePrompt ? page?.messages.find((message) => message.id === activePrompt.id)?.author : undefined),
    [activePrompt, page?.messages],
  );
  const respondToPrompt = useCallback(
    (agentId: string, input: RespondToPromptInput) => store.respondToPrompt(serverId, channelId, agentId, input),
    [store, serverId, channelId],
  );
  const questionForm = useQuestionPrompt(
    promptAuthor?.kind === "agent" ? promptAuthor.id : "",
    activePrompt?.kind === "question" ? activePrompt : undefined,
    showsOnline(server) && canSend,
    respondToPrompt,
  );
  const name = channel ? conversationName(directory, channel) : t("mobile.channel.chat.fallbackName");
  const target = useMemo(
    () => ({
      kind: "channel" as const,
      id: channelId,
      serverId,
      name,
      members,
      ...(rootId ? { threadRootId: rootId } : {}),
    }),
    [channelId, serverId, name, members, rootId],
  );

  // Thread header trailing button: Follow / Following toggle.
  const headerTrailing = useMemo(() => {
    if (!rootId || !forkHost || !online) return undefined;
    const followed = threadFollowed === true;
    return (
      <ChatGlassIconButton
        accessibilityLabel={t(followed ? "workspace.thread.unfollow" : "workspace.thread.follow")}
        fallbackBackground={fieldBackground}
        liquidGlassAvailable={liquidGlassAvailable}
        onPress={toggleFollowThread}
      >
        {followed ? (
          <Bell color={String(accent)} size={21} strokeWidth={2} />
        ) : (
          <BellOff color={String(muted)} size={21} strokeWidth={2} />
        )}
      </ChatGlassIconButton>
    );
  }, [
    rootId,
    forkHost,
    online,
    threadFollowed,
    t,
    fieldBackground,
    liquidGlassAvailable,
    toggleFollowThread,
    accent,
    muted,
  ]);

  const pageMessages = page?.messages ?? EMPTY_CHANNEL_MESSAGES;
  const pageTasks = page?.tasks ?? EMPTY_CHANNEL_TASKS;
  const allMessages = useMemo(
    () => (rootId && channelPage?.messages ? [channelPage.messages] : undefined),
    [rootId, channelPage?.messages],
  );

  const composerAccessory = useMemo(() => {
    const showTyping = isFocused && forkHost && online && !archived && joined;
    const showAlsoSend = Boolean(rootId) && forkHost && !archived && joined;
    if (!showTyping && !showAlsoSend && !editingMessage) return null;
    return (
      <View className="gap-1.5">
        {showTyping ? (
          <LiveChannelTypingBar
            serverId={serverId}
            channelId={channelId}
            threadRootId={rootId}
            messages={pageMessages}
            allMessages={allMessages}
            tasks={pageTasks}
            leadAgentId={channel?.leadAgentId ?? null}
            directory={directory}
            agentsById={agentsById}
            stoppingAgentIds={stoppingAgentIds}
            onStopAgent={handleStopAgent}
          />
        ) : null}
        {editingMessage ? (
          <InlineMessageEditor
            key={editingMessage.id}
            messageId={editingMessage.id}
            initialText={editingMessage.initialText}
            saving={savingEdit}
            fieldBackground={fieldBackground}
            foreground={foreground}
            muted={muted}
            accentForeground={accentForeground}
            onCancel={handleCancelEdit}
            onSave={handleSaveEdit}
          />
        ) : null}
        {showAlsoSend ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: alsoToChannel }}
            accessibilityLabel={t("workspace.composer.alsoSend", { channel: name })}
            onPress={() => {
              void haptics.selection();
              setAlsoToChannel((value) => !value);
            }}
            className="flex-row items-center gap-2 self-start px-5 py-1"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            {alsoToChannel ? (
              <SquareCheck size={16} color={String(accent)} />
            ) : (
              <Square size={16} color={String(muted)} />
            )}
            <Typography.Paragraph type="body-xs" className="text-muted">
              {t("workspace.composer.alsoSend", { channel: name })}
            </Typography.Paragraph>
          </Pressable>
        ) : null}
      </View>
    );
  }, [
    isFocused,
    forkHost,
    online,
    archived,
    joined,
    serverId,
    channelId,
    rootId,
    editingMessage,
    pageMessages,
    pageTasks,
    allMessages,
    channel?.leadAgentId,
    directory,
    agentsById,
    stoppingAgentIds,
    handleStopAgent,
    fieldBackground,
    t,
    muted,
    foreground,
    savingEdit,
    handleCancelEdit,
    handleSaveEdit,
    alsoToChannel,
    name,
    accent,
    accentForeground,
  ]);

  const joinBanner = useMemo(() => {
    if (archived || joined || !channel) return undefined;
    return (
      <View
        className="flex-row items-center justify-between gap-3 rounded-2xl border border-border px-4 py-3"
        style={{ backgroundColor: fieldBackground, borderCurve: "continuous" }}
      >
        <Typography.Paragraph type="body-sm" className="min-w-0 shrink text-foreground">
          {t("workspace.app.channel.notMember", { name })}
        </Typography.Paragraph>
        <Button size="sm" variant="primary" isDisabled={!online || joining} onPress={handleJoin}>
          <Button.Label>{t("workspace.app.channel.join")}</Button.Label>
        </Button>
      </View>
    );
  }, [archived, joined, channel, fieldBackground, t, name, online, joining, handleJoin]);

  return (
    <ChatView
      target={target}
      agents={serverAgents}
      mentionAgents={members}
      mentionMembers={forkHost ? mentionMembers : undefined}
      mentionChannels={forkHost ? mentionChannels : undefined}
      mentionBroadcasts={forkHost}
      projectedMessages={messages}
      referenceMessages={messages}
      ready={Boolean(page)}
      historyLoadFailed={
        activeThreadKey
          ? Boolean(state.threadErrors.get(activeThreadKey)) ||
            (!page && Boolean(state.error)) ||
            (!state.supported && state.listed)
          : Boolean(state.pageErrors.get(channelId)) || (!page && Boolean(state.error)) || (!state.loading && !channel)
      }
      canSend={canSend}
      readOnly={readOnly}
      notice={archived ? t("mobile.channel.chat.deletedNotice") : null}
      statusNotice={focusNotFound ? t("mobile.channel.records.gone") : null}
      composerReplacement={joinBanner}
      activities={activities}
      activeTurnId={null}
      questionForm={questionForm}
      onSelectQuestion={selectPrompt}
      approvals={approvals}
      channelThreadIds={threadIds}
      readBoundary={throughSequence ? String(throughSequence) : null}
      markRead={markRead}
      fetchHistory={fetchHistory}
      hasOlder={page?.olderCursor != null}
      olderLoading={olderLoading}
      olderError={olderError}
      loadOlder={loadOlder}
      focusMessageId={activeFocusMessageId}
      holdOpening={Boolean(activeFocusMessageId) && online}
      onFocusPlaced={clearFocus}
      needsAction={channelTasksNeedingAction(page?.tasks ?? []).length > 0}
      channelLeadAgentId={channel?.leadAgentId ?? null}
      onLeave={leaveChat}
      onOpenThread={rootId || !state.threadsSupported ? undefined : openThread}
      headerKicker={rootId ? t("mobile.channel.thread.kicker") : undefined}
      headerTrailing={headerTrailing}
      composerAccessory={composerAccessory}
      channelActions={channelActions}
      initialDraft={initialDraft}
      onDraftChange={handleDraftChange}
      alsoToChannel={Boolean(rootId && alsoToChannel && forkHost)}
      onDidSend={handleDidSend}
    />
  );
}
