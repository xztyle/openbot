import { isString } from "@openbot/contracts/runtime-values";
import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";
import { type NotificationTarget, SOUND_PREVIEW_KEY } from "./push-notifications-native.types";

/**
 * expo-notifications 58 shows a notification that arrives in the foreground when no handler is set.
 * `null` keeps the earlier behavior until `useNotificationTaps` sets its handler: at launch and on the
 * sign-in screens, the app does not show it.
 */
export function installNotificationHandler(): void {
  Notifications.setNotificationHandler(null);
}

/** The response that opened a chat last. A remount must not open it again. */
let handled: string | null = null;

/**
 * Opens the chat of a notification that the user taps, also when the tap starts the app. The
 * Notification Service Extension on iOS, and `OpenBotMessagingService.kt` on Android, put the agent
 * into the notification data when they open the seal.
 * While the app is on screen, a notification of the chat that shows is not shown again.
 */
export function useNotificationTaps(open: (target: NotificationTarget) => void, openChat: () => string | null): void {
  const response = Notifications.useLastNotificationResponse();
  const openRef = useRef(open);
  openRef.current = open;
  const openChatRef = useRef(openChat);
  openChatRef.current = openChat;

  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        // A sound preview from Settings only plays its sound.
        if (notification.request.content.data?.[SOUND_PREVIEW_KEY] === true) {
          return { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: true, shouldSetBadge: false };
        }
        const target = notificationTarget(notification);
        if (target?.kind === "resolved") {
          return { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false };
        }
        const shownId = target?.channelId || target?.agentId || null;
        const shown = shownId !== null && shownId === openChatRef.current();
        return { shouldShowBanner: !shown, shouldShowList: !shown, shouldPlaySound: !shown, shouldSetBadge: false };
      },
    });
    return () => Notifications.setNotificationHandler(null);
  }, []);

  useEffect(() => {
    // A tap, or the Open button of a Needs you reminder, opens the chat. Answer buttons are handled by
    // `NeedsYouNotifications`.
    if (
      !response ||
      (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER && response.actionIdentifier !== "open")
    )
      return;
    const identifier = response.notification.request.identifier;
    if (handled === identifier) return;
    handled = identifier;
    const target = notificationTarget(response.notification);
    if (target) openRef.current(target);
  }, [response]);
}

interface ExtendedNotificationTarget extends NotificationTarget {
  channelId: string | null;
  messageId: string | null;
  requestId: string | null;
  kind: string | null;
}

function optionalString(value: unknown): string | null {
  return isString(value) && value ? value : null;
}

function notificationTarget(notification: Notifications.Notification): ExtendedNotificationTarget | null {
  // A notification that the extension could not open has no data.
  const data = notification.request.content.data;
  const agentId = isString(data?.agentId) ? data.agentId : "";
  const serverId = optionalString(data?.serverId);
  const threadId = optionalString(data?.threadId);
  const channelId = optionalString(data?.channelId);
  const messageId = optionalString(data?.messageId);
  const requestId = optionalString(data?.requestId);
  const kind = optionalString(data?.kind);
  if (!agentId && !channelId && !serverId && !kind) return null;
  return {
    agentId,
    serverId,
    threadId,
    channelId,
    messageId,
    requestId,
    kind,
  };
}
