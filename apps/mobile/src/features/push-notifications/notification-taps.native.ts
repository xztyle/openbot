import { isString } from "@openbot/contracts/runtime-values";
import * as Notifications from "expo-notifications";
import { useEffect, useLayoutEffect, useRef } from "react";
import { type NotificationTarget, SOUND_PREVIEW_KEY } from "./push-notifications-native.types";

/**
 * expo-notifications 58 shows a notification that arrives in the foreground when no handler is set.
 * `null` keeps the earlier behavior until `useNotificationTaps` sets its handler: at launch and on the
 * sign-in screens, the app does not show it.
 */
export function installNotificationHandler(): void {
  Notifications.setNotificationHandler(null);
}

/** Cold-start response already opened, so a remount does not reopen it if native clear is unavailable. */
let handledColdStartKey: string | null = null;

function isOpenAction(actionIdentifier: string): boolean {
  return actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER || actionIdentifier === "open";
}

function clearLastResponseSafely(): boolean {
  try {
    Notifications.clearLastNotificationResponse();
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens the chat of a notification that the user taps, also when the tap starts the app. The
 * Notification Service Extension on iOS, and `OpenBotMessagingService.kt` on Android, put the agent
 * into the notification data when they open the seal.
 * While the app is on screen, a notification of the chat that shows is not shown again.
 */
export function useNotificationTaps(open: (target: NotificationTarget) => void, openChat: () => string | null): void {
  const openRef = useRef(open);
  const openChatRef = useRef(openChat);
  useLayoutEffect(() => {
    openRef.current = open;
    openChatRef.current = openChat;
  }, [open, openChat]);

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
    let active = true;
    let deliveredLiveKey: string | null = null;
    let clearedLastResponse = false;

    // A tap, or the Open button of a Needs you reminder, opens the chat. Answer buttons are handled by
    // `NeedsYouNotifications` and must not clear the last notification response here.
    const handleResponse = (response: Notifications.NotificationResponse | null, fromColdStart: boolean) => {
      if (!active || !response || !isOpenAction(response.actionIdentifier)) return;
      const key = `${response.notification.request.identifier}:${response.actionIdentifier}`;
      if (fromColdStart) {
        if (deliveredLiveKey === key || handledColdStartKey === key) return;
        handledColdStartKey = key;
      } else {
        deliveredLiveKey = key;
        handledColdStartKey = key;
      }
      clearedLastResponse = clearLastResponseSafely();
      const target = notificationTarget(response.notification);
      if (target) openRef.current(target);
    };

    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      handleResponse(response, false);
    });

    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        handleResponse(response, true);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      subscription.remove();
      // Reset the cold-start guard on unmount (such as sign-out) once native storage has been cleared.
      if (clearedLastResponse) handledColdStartKey = null;
    };
  }, []);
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
