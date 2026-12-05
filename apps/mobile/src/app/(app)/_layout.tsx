import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { router, type UnknownOutputParams, useGlobalSearchParams, useSegments } from "expo-router";
import { Stack } from "expo-router/stack";
import { useThemeColor } from "heroui-native/hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import { TextInput } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { AgentPinTransitionProvider } from "@/features/agents/components/agent-pin-transition";
import { ChatNavigationGateContext } from "@/features/agents/components/chat-link-pressable";
import { createChatNavigationGate } from "@/features/agents/model/chat-navigation-gate";
import { whenUnlocked } from "@/features/app-lock/model/app-lock";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { AudioWaveformHost } from "@/features/chat/components/audio-waveform-host";
import { MermaidRendererHost } from "@/features/chat/components/mermaid-renderer-host";
import { OutboxProvider } from "@/features/chat/context/outbox-context";
import { QueuedMessagesProvider } from "@/features/chat/context/queued-messages-context";
import {
  applyWorkspaceTargetContext,
  navigateToWorkspaceTarget,
  type PendingIncomingLinkAction,
  registerWorkspaceLinkBridge,
  setIncomingLinkOpener,
} from "@/features/links/model/incoming-links";
import {
  type LiveActivityNavigationTarget,
  setLiveActivityNavigator,
} from "@/features/live-activity/model/live-activity-link";
import { AgentsWorkingNotification } from "@/features/needs-you/components/agents-working-notification";
import { NeedsYouNotifications } from "@/features/needs-you/components/needs-you-notifications";
import type { NotificationTarget } from "@/features/push-notifications/push-notifications-native.types";
import { useNotificationTaps } from "@/features/push-notifications/use-notification-taps";
import type { QuickActionTarget } from "@/features/quick-actions/model/quick-action-items";
import { setQuickActionNavigator } from "@/features/quick-actions/quick-actions-native";
import { requestHomeSearch } from "@/features/search/model/home-search-request";
import { AppDrawerShell, useAppDrawer } from "@/features/servers/components/app-drawer-shell";
import { setShareSheetOpener } from "@/features/share/model/share-sheet-opener";
import { WorkspaceThemeSync } from "@/features/workspace/components/workspace-theme-sync";
import {
  MobileWorkspaceProvider,
  useMobileWorkspaceReader,
} from "@/features/workspace/context/mobile-workspace-context";
import { androidBackOptions } from "@/shared/components/android-header-button";
import { themeHeaderFontOptions } from "@/shared/lib/app-font";
import { clearAppNavigationLock, registerAppNavigationBridge } from "@/shared/lib/app-navigation";
import { useReducedMotion } from "@/shared/lib/motion";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

/** How long a notification tap waits for the channel list of its server before it opens the agent chat. */
const NOTIFICATION_CHANNEL_WAIT_MS = 8_000;

/** Routes presented as `formSheet` modals in the `(app)` stack. */
const FORM_SHEET_ROUTES = new Set([
  "space-switcher",
  "browser-tabs/[agentId]",
  "browser-help",
  "channel-info/[channelId]",
  "channel-actions/[channelId]",
  "add-channel",
  "add-agent",
  "agent-info/[agentId]",
  "install-agent",
  "marketplace-listing",
  "section-form",
  "new-task",
  "add-server",
  "hosted-server",
  "needs-you",
  "hidden-chats",
  "deleted-chats",
  "server-settings",
  "server-motion-events",
  "owner-away-settings",
  "share",
  "plan-limits",
  "queued-messages",
  "settings",
  "browse-channels",
  "new-message",
  "workspace-search",
  "jump-to",
]);

function readNotificationField(
  target: NotificationTarget,
  key: "channelId" | "messageId" | "requestId" | "kind",
): string | null {
  if (!isDynamicRecord(target)) return null;
  const value = target[key];
  return isString(value) && value ? value : null;
}

export const unstable_settings = {
  anchor: "(tabs)",
};

function AuthenticatedStack() {
  const segments = useSegments();
  // Reduced motion, from the device or from Settings, replaces the full-screen slide with a cross-fade.
  const pushAnimation = useReducedMotion() ? "fade" : "slide_from_right";
  const { t } = useText();
  const { theme } = useUniwind();
  const background = useThemeColor("background");
  const sheetBackground = String(useCSSVariable("--openbot-bg-sheet") ?? background);
  const largeTitlePage = {
    animation: pushAnimation,
    contentStyle: { backgroundColor: sheetBackground },
    headerTransparent: true,
    scrollEdgeEffects: { top: "hidden", bottom: "soft" },
    title: "",
  } as const;
  const [navigationGate] = useState(createChatNavigationGate);
  const { closeDrawer } = useAppDrawer();
  const workspace = useMobileWorkspaceReader();
  const {
    agentId: openAgentId,
    channelId: openChannelId,
    rootId: openRootId,
  } = useGlobalSearchParams<{
    agentId?: string;
    channelId?: string;
    rootId?: string;
  }>();
  const openChat = useRef<string | null>(null);
  openChat.current =
    segments.at(-2) === "chat" && typeof openAgentId === "string"
      ? openAgentId
      : (segments.at(-2) === "channel" || segments.at(-2) === "channel-thread") && typeof openChannelId === "string"
        ? openChannelId
        : null;
  const activeTargetKeyRef = useRef<string | null>(null);
  activeTargetKeyRef.current =
    segments.at(-2) === "chat" && typeof openAgentId === "string"
      ? `chat:${openAgentId}`
      : segments.at(-2) === "channel" && typeof openChannelId === "string"
        ? `channel:${openChannelId}`
        : segments.at(-2) === "channel-thread" && typeof openChannelId === "string" && typeof openRootId === "string"
          ? `thread:${openChannelId}:${openRootId}`
          : segments.at(-2) === "business" && typeof segments.at(-1) === "string"
            ? `business:/business/${segments.at(-1)}`
            : null;
  const onChatList = useRef(false);
  onChatList.current = segments.at(-1) === "connected" || segments.some((segment) => segment === "(tabs)");
  const stackDepthRef = useRef(1);
  const topIsModalRef = useRef(false);
  useEffect(
    () =>
      registerAppNavigationBridge({
        isAtTabs: () => onChatList.current,
        stackDepth: () => (onChatList.current ? 1 : Math.max(2, stackDepthRef.current)),
        isTopModal: () => topIsModalRef.current,
        activeTargetKey: () => activeTargetKeyRef.current,
        afterReturnToTabs: (navigate) => navigationGate.request(navigate, () => onChatList.current),
        closeDrawer,
      }),
    [closeDrawer, navigationGate],
  );
  /** Selects `serverId` when it is a known non-active server, returning the resolved server id. */
  const focusServer = useCallback(
    (serverId?: string | null): string => {
      const ws = workspace();
      const targetServerId =
        serverId && ws.servers.some((server) => server.id === serverId) ? serverId : ws.activeServer.id;
      if (targetServerId !== ws.activeServer.id) {
        ws.selectServer(targetServerId);
      }
      return targetServerId;
    },
    [workspace],
  );
  /** Opens a chat, or the chat list for `null`, from a Live Activity or a notification. */
  const openFromOutside = useCallback(
    (agentId: string | null, serverId?: string) =>
      // A locked app opens the chat after the user unlocks it.
      whenUnlocked(() => {
        closeDrawer();
        const ws = workspace();
        const targetServerId =
          serverId ??
          (agentId ? ws.agents.find((agent) => agent.id === agentId)?.serverId : undefined) ??
          ws.activeServer.id;
        const resolvedServerId = focusServer(targetServerId);
        // Opening the chat that shows already would mount it again and load it again.
        if (agentId !== null && openChat.current === agentId) return;
        // The chat opens on top of the main screen, so Back returns there and not to an earlier chat.
        if (router.canDismiss()) router.dismissAll();
        if (agentId === null) return;
        ws.spacesStore.followConversation(resolvedServerId, { agentId });
        ws.sidebarStore.reopenDm(resolvedServerId, agentDmConversationId(agentId));
        // The home row opens the chat, as it does for search, so the chat zooms from the row avatar
        // and back. The gate waits until the list shows. A chat without a row opens without zoom.
        navigationGate.request(
          () => {
            if (!navigationGate.openFromHome(agentId))
              router.push({ pathname: "/chat/[agentId]", params: { agentId } });
          },
          () => onChatList.current,
        );
      }),
    [closeDrawer, focusServer, navigationGate, workspace],
  );
  /** Opens the screen of a quick action of the app icon, on top of the main screen. */
  const openQuickAction = useCallback(
    (target: QuickActionTarget) => {
      if (target.type === "chat") {
        openFromOutside(target.agentId);
        return;
      }
      whenUnlocked(() => {
        closeDrawer();
        if (router.canDismiss()) router.dismissAll();
        navigationGate.request(
          () =>
            target.type === "routines"
              ? router.push({ pathname: "/server-routines", params: { serverId: target.serverId } })
              : requestHomeSearch(),
          () => onChatList.current,
        );
      });
    },
    [closeDrawer, navigationGate, openFromOutside],
  );
  const openIncomingLink = useCallback(
    (action: PendingIncomingLinkAction) =>
      whenUnlocked(() => {
        closeDrawer();
        const run = () => {
          if (action.kind === "push") {
            router.push(action.href);
            return;
          }
          const serverId = applyWorkspaceTargetContext(action.target, workspace());
          navigateToWorkspaceTarget(action.target, serverId, "incoming");
        };
        if (router.canDismiss()) {
          router.dismissAll();
          navigationGate.request(run, () => onChatList.current);
          return;
        }
        run();
      }),
    [closeDrawer, navigationGate, workspace],
  );
  useEffect(() => registerWorkspaceLinkBridge(workspace), [workspace]);
  useEffect(() => setIncomingLinkOpener(openIncomingLink), [openIncomingLink]);
  useEffect(() => setQuickActionNavigator(openQuickAction), [openQuickAction]);
  useEffect(
    () =>
      setShareSheetOpener(() =>
        whenUnlocked(() => {
          closeDrawer();
          router.push("/share");
        }),
      ),
    [closeDrawer],
  );
  /** Opens a channel or a channel thread from a notification tap, switching servers first when needed. */
  const openChannelFromNotification = useCallback(
    (targetServerId: string | null, channelId: string, rootId: string | null, messageId: string | null) => {
      whenUnlocked(() => {
        closeDrawer();
        if (!rootId && !messageId && activeTargetKeyRef.current === `channel:${channelId}`) return;
        if (router.canDismiss()) router.dismissAll();
        const ws = workspace();
        const resolvedServerId = focusServer(targetServerId);
        ws.spacesStore.followConversation(resolvedServerId, { channelId });
        ws.sidebarStore.reopenDm(resolvedServerId, channelId);
        navigationGate.request(
          () => {
            if (rootId) {
              router.push({
                pathname: "/channel-thread/[channelId]",
                params: {
                  channelId,
                  rootId,
                  serverId: resolvedServerId,
                  ...(messageId ? { messageId } : {}),
                },
              });
              return;
            }
            if (!messageId && navigationGate.openFromHome(channelId)) return;
            router.push({
              pathname: "/channel/[channelId]",
              params: {
                channelId,
                serverId: resolvedServerId,
                ...(messageId ? { messageId } : {}),
              },
            });
          },
          () => onChatList.current,
        );
      });
    },
    [closeDrawer, focusServer, navigationGate, workspace],
  );
  const openFromLiveActivity = useCallback(
    (target: LiveActivityNavigationTarget) => {
      if (target.type === "list") {
        openFromOutside(null);
        return;
      }
      if (target.type === "agent") {
        if (target.serverId) focusServer(target.serverId);
        openFromOutside(target.agentId);
        return;
      }
      if (target.type === "channel") {
        openChannelFromNotification(target.serverId ?? null, target.channelId, null, null);
        return;
      }
      whenUnlocked(() => {
        closeDrawer();
        if (router.canDismiss()) router.dismissAll();
        if (target.serverId) focusServer(target.serverId);
        navigationGate.request(
          () => router.push("/needs-you"),
          () => onChatList.current,
        );
      });
    },
    [closeDrawer, focusServer, navigationGate, openChannelFromNotification, openFromOutside],
  );
  useEffect(() => setLiveActivityNavigator(openFromLiveActivity), [openFromLiveActivity]);
  /**
   * Routes a notification tap to its channel, channel thread, agent chat, or digest inbox.
   * Switches to the notification's server first so non-active-server taps and replies target it.
   */
  const openFromNotification = useCallback(
    (target: NotificationTarget) => {
      const { agentId, serverId, threadId } = target;
      const channelId = readNotificationField(target, "channelId");
      const messageId = readNotificationField(target, "messageId");
      const kind = readNotificationField(target, "kind");
      if (kind === "resolved") return;
      if (channelId) {
        // Channel message notifications carry `messageId` and use `threadId` for the thread root id.
        const rootId = messageId && threadId ? threadId : null;
        openChannelFromNotification(serverId, channelId, rootId, messageId);
        return;
      }
      if (!agentId) {
        if (kind === "summary") {
          whenUnlocked(() => {
            closeDrawer();
            if (router.canDismiss()) router.dismissAll();
            focusServer(serverId);
            router.navigate({ pathname: "/(app)/(tabs)/inbox", params: { section: "activity" } });
          });
          return;
        }
        openFromOutside(null, serverId ?? undefined);
        return;
      }
      if (!serverId || !threadId) {
        openFromOutside(agentId, serverId ?? undefined);
        return;
      }
      const ws = workspace();
      const cachedState = ws.channelStore.get(serverId);
      const cachedChannel = cachedState.channels.find(
        (item) => !item.archived && item.threads?.some((thread) => thread.threadId === threadId),
      );
      if (cachedChannel) {
        openChannelFromNotification(serverId, cachedChannel.id, null, null);
        return;
      }
      const targetServer = ws.servers.find((server) => server.id === serverId);
      // Paint from the local copy right away on cold start or while connecting instead of blocking
      // navigation up to 8 s for the live channel list.
      if (cachedState.channels.length > 0 || targetServer?.state !== "online") {
        openFromOutside(agentId, serverId);
        return;
      }
      void ws.channelStore.whenListed(serverId, NOTIFICATION_CHANNEL_WAIT_MS).then((state) => {
        const channel = state.channels.find(
          (item) => !item.archived && item.threads?.some((thread) => thread.threadId === threadId),
        );
        if (!channel) {
          openFromOutside(agentId, serverId);
          return;
        }
        openChannelFromNotification(serverId, channel.id, null, null);
      });
    },
    [closeDrawer, focusServer, openChannelFromNotification, openFromOutside, workspace],
  );
  useNotificationTaps(openFromNotification, () => openChat.current);

  const singularParam = (key: string) => (name: string, params: UnknownOutputParams) =>
    isDynamicRecord(params) && isString(params[key]) && params[key] ? `${name}:${params[key]}` : name;
  const singularThread = (name: string, params: UnknownOutputParams) => {
    const channel = isDynamicRecord(params) && isString(params.channelId) ? params.channelId : "";
    const root = isDynamicRecord(params) && isString(params.rootId) ? params.rootId : "";
    return `${name}:${channel}:${root}`;
  };

  return (
    <ChatNavigationGateContext value={navigationGate}>
      <Stack
        screenListeners={({ route, navigation }) => {
          const syncDepth = () => {
            const state = navigation.getState();
            if (!state?.routes) return;
            const activeIndex = state.index ?? state.routes.length - 1;
            stackDepthRef.current = activeIndex + 1;
            const activeRoute = state.routes[activeIndex];
            topIsModalRef.current = Boolean(activeRoute && FORM_SHEET_ROUTES.has(activeRoute.name));
          };
          return route.name === "(tabs)" || route.name === "connected"
            ? {
                transitionStart: () => {
                  syncDepth();
                  navigationGate.start();
                },
                transitionEnd: () => {
                  syncDepth();
                  clearAppNavigationLock();
                  navigationGate.finish();
                },
                focus: () => {
                  syncDepth();
                  navigationGate.focus();
                },
                blur: () => {
                  syncDepth();
                  navigationGate.blur();
                },
              }
            : {
                focus: syncDepth,
                transitionEnd: () => {
                  syncDepth();
                  clearAppNavigationLock();
                },
                gestureCancel: () => {
                  clearAppNavigationLock();
                  navigationGate.cancel();
                },
              };
        }}
        screenOptions={(props) => ({
          // The full screens put the back arrow in the glass circle, as the home buttons are.
          ...androidBackOptions(props, { glass: true }),
          headerBackButtonDisplayMode: "minimal",
          ...themeHeaderFontOptions(theme),
          headerShadowVisible: false,
          headerTransparent: isIOS,
          sheetExpandsWhenScrolledToEdge: false,
          // iOS rounds a sheet by default. Android uses 0, so it gets the Material 3 sheet corner.
          ...(isAndroid && { sheetCornerRadius: 28 }),
        })}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: "fade", gestureEnabled: false }} />
        <Stack.Screen name="connected" options={{ animation: "fade", gestureEnabled: false, title: "" }} />
        <Stack.Screen
          name="space-switcher"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="chat/[agentId]"
          dangerouslySingular={singularParam("agentId")}
          options={{
            animation: pushAnimation,
            animationTypeForReplace: "push",
            contentStyle: { backgroundColor: background },
            fullScreenGestureEnabled: true,
            gestureEnabled: true,
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="task/[taskId]"
          dangerouslySingular={singularParam("taskId")}
          // A task is a chat of its own, so it opens as the agent's chat does.
          options={{
            animation: pushAnimation,
            animationTypeForReplace: "push",
            contentStyle: { backgroundColor: background },
            fullScreenGestureEnabled: true,
            gestureEnabled: true,
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="code-preview/[previewId]"
          dangerouslySingular={singularParam("previewId")}
          options={{
            animation: pushAnimation,
            contentStyle: { backgroundColor: background },
            // The diagram pans with one finger, so only the screen edge goes back.
            fullScreenGestureEnabled: false,
            gestureEnabled: true,
            // The screen draws the app's glass header, as the chat does.
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="browser/[agentId]"
          dangerouslySingular={singularParam("agentId")}
          options={{
            animation: pushAnimation,
            contentStyle: { backgroundColor: background },
            // Every finger on the page is the page's mouse, so only the screen edge goes back.
            fullScreenGestureEnabled: false,
            gestureEnabled: true,
            // The screen draws the app's glass header over the page, as the chat does.
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="browser-tabs/[agentId]"
          // No header: the address bar is the sheet's first row, and the page shows above it.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.6],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="browser-help"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="channel/[channelId]"
          dangerouslySingular={singularParam("channelId")}
          options={{
            animation: pushAnimation,
            animationTypeForReplace: "push",
            contentStyle: { backgroundColor: background },
            fullScreenGestureEnabled: true,
            gestureEnabled: true,
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="channel-thread/[channelId]"
          dangerouslySingular={singularThread}
          options={{
            animation: pushAnimation,
            contentStyle: { backgroundColor: background },
            fullScreenGestureEnabled: true,
            gestureEnabled: true,
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="channel-info/[channelId]"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="channel-actions/[channelId]"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.6],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="add-channel"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="add-agent"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="agent-info/[agentId]"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="install-agent"
          // The header comes from the stack in `install-agent/_layout.tsx`: Android draws no header on
          // a formSheet route, so Close and Add agent would not show there.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            // A page to read before adding: full height, as the agent search. On Android a full-height
            // sheet goes under the status bar and covers its header, so it uses the form height.
            sheetAllowedDetents: isAndroid ? [0.85] : [1],
            sheetInitialDetentIndex: "last",
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="marketplace-listing"
          // The header comes from the stack in `marketplace-listing/_layout.tsx`: Android draws no header
          // on a formSheet route, so Close would not show there.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            // A page to read before installing, as a shared agent: full height on iOS. On Android a
            // full-height sheet goes under the status bar and covers its header.
            sheetAllowedDetents: isAndroid ? [0.85] : [1],
            sheetInitialDetentIndex: "last",
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="section-form"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          // Android: autoFocus focuses the name field while the sheet opens, and Android does not show
          // the keyboard then. Focusing the field again after the opening shows it.
          listeners={
            isAndroid
              ? {
                  transitionEnd: (event) => {
                    if (event.data.closing) return;
                    const input = TextInput.State.currentlyFocusedInput();
                    if (!input) return;
                    input.blur();
                    input.focus();
                  },
                }
              : undefined
          }
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="new-task"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="add-server"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="hosted-server"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="needs-you"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="hidden-chats"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="deleted-chats"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="server-settings"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="server-motion-events"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="owner-away-settings"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        {/* Full screens with a big header that the screen draws: the native bar keeps only its buttons. */}
        <Stack.Screen name="server-routines/index" dangerouslySingular options={largeTitlePage} />
        <Stack.Screen
          name="server-routines/agent-routine"
          dangerouslySingular
          options={{
            animation: pushAnimation,
            contentStyle: { backgroundColor: sheetBackground },
            headerStyle: { backgroundColor: isIOS ? "transparent" : sheetBackground },
            headerBlurEffect: "none",
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            title: t("mobile.app.route.routine"),
          }}
        />
        <Stack.Screen
          name="server-routines/channel-routine"
          dangerouslySingular
          options={{
            animation: pushAnimation,
            contentStyle: { backgroundColor: sheetBackground },
            headerStyle: { backgroundColor: isIOS ? "transparent" : sheetBackground },
            headerBlurEffect: "none",
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            title: t("mobile.app.route.routine"),
          }}
        />
        <Stack.Screen name="server-tasks" dangerouslySingular options={largeTitlePage} />
        <Stack.Screen name="server-usage/index" dangerouslySingular options={largeTitlePage} />
        <Stack.Screen name="server-marketplace/index" dangerouslySingular options={largeTitlePage} />
        <Stack.Screen
          name="share"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="plan-limits"
          // The header comes from the route's `_layout.tsx`: Android draws no header on a formSheet route.
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="queued-messages"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="settings"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="browse-channels"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="new-message"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: [0.85],
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="workspace-search"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: isAndroid ? [0.85] : [1],
            sheetInitialDetentIndex: "last",
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="jump-to"
          options={{
            contentStyle: { backgroundColor: sheetBackground },
            headerShown: false,
            scrollEdgeEffects: { top: "hidden", bottom: "soft" },
            presentation: "formSheet",
            sheetAllowedDetents: isAndroid ? [0.85] : [1],
            sheetInitialDetentIndex: "last",
            sheetGrabberVisible: true,
          }}
        />
        <Stack.Screen
          name="business"
          dangerouslySingular
          options={{
            animation: pushAnimation,
            animationTypeForReplace: "push",
            fullScreenGestureEnabled: true,
            gestureEnabled: true,
            headerShown: false,
          }}
        />
      </Stack>
    </ChatNavigationGateContext>
  );
}

export default function AuthenticatedLayout() {
  const { session } = useMobileSession();
  const workspaceKey = session ? `${session.apiUrl}:${session.user.id}` : "signed-out";

  return (
    <MobileWorkspaceProvider key={workspaceKey}>
      <OutboxProvider>
        <AgentPinTransitionProvider>
          <AppDrawerShell>
            <QueuedMessagesProvider>
              <AuthenticatedStack />
              <MermaidRendererHost />
              <AudioWaveformHost />
              <NeedsYouNotifications />
              <AgentsWorkingNotification />
              <WorkspaceThemeSync />
            </QueuedMessagesProvider>
          </AppDrawerShell>
        </AgentPinTransitionProvider>
      </OutboxProvider>
    </MobileWorkspaceProvider>
  );
}
