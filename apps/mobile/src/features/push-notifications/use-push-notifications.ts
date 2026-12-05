import {
  ANDROID_PUSH_NOTIFICATIONS_ROUTES,
  type AndroidPushNotificationRegistration,
} from "@openbot/contracts/team-protocol/push-notifications-android-v1";
import {
  PUSH_NOTIFICATIONS_ROUTES,
  type PushNotificationRegistration,
} from "@openbot/contracts/team-protocol/push-notifications-v1";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { encodeLiveActivityBytes } from "@openbot/team-client/live-activity-seal";
import { pushNotificationKeys } from "@openbot/team-client/push-notification-seal";
import { useCallback, useEffect, useRef, useState } from "react";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import { useLiveActivityHost } from "@/features/live-activity/model/live-activity-host";
import { liveActivityHostKeys, loadLiveActivitySecret } from "@/features/live-activity/model/live-activity-keys";
import {
  clearNotificationModesCache,
  invalidateServerNotificationModesFetch,
  isPushwardDeliveryActive,
  useAllServerNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import { useLiveActivitiesPreference } from "@/features/settings/model/live-activities";
import {
  loadPushNotificationPreference,
  mutedUntil,
  registeredSound,
  serverNotificationSetting,
  setNotificationPermission,
  usePushNotificationPreference,
} from "@/features/settings/model/push-notifications";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";
import type { MobileServer } from "@/features/workspace/model/workspace-types";
import { isAndroid } from "@/shared/lib/platform";
import { pushEnvironment } from "@/shared/lib/push-environment";
import { currentLocale } from "@/shared/lib/text";
import { drainPushNotificationInbox } from "./push-notification-inbox";
import type { PushNotificationPreview } from "./push-notification-inbox-model";
import { pushNotificationsNative as native } from "./push-notifications-native";

interface PushNotificationsInput {
  servers: readonly Pick<MobileServer, "id" | "name" | "state">[];
  /** While the app is on screen, the hosts send nothing: the app shows the event itself. */
  foreground: boolean;
  post(serverId: string, path: string, body: TeamProtocolV2Json): Promise<unknown>;
  supportsPush(serverId: string): boolean;
  onPushPreviews?(previews: readonly PushNotificationPreview[]): void;
}

/** A request that failed is sent again after this time, or at the next change or connection. */
const RETRY_MS = 30_000;
/** An iPhone registers through `push-notifications-v1`, an Android phone through `push-notifications-android-v1`. */
const ROUTES = isAndroid ? ANDROID_PUSH_NOTIFICATIONS_ROUTES : PUSH_NOTIFICATIONS_ROUTES;

/**
 * Gives each connected server that supports the notifications of this platform the push token of the
 * app, the events that the user chose, and whether the app is on screen. With notifications off, an
 * iPhone still registers without a token when the Live Activity plays the sound, because the host
 * decides when it does. A host keeps the registration also when it restarts, so the phone tells each
 * host again after each connection, and removes it when the user turns both off for that host or
 * signs out.
 */
export function usePushNotifications({
  servers,
  foreground,
  post,
  supportsPush,
  onPushPreviews,
}: PushNotificationsInput): void {
  const preference = usePushNotificationPreference();
  const liveActivities = useLiveActivitiesPreference();
  const activityHost = useLiveActivityHost();
  const notificationModesByServer = useAllServerNotificationModes();
  const [token, setToken] = useState<string | null>(null);
  const [secret, setSecret] = useState<Uint8Array | null>(null);
  /** What the phone last told each host, so an unchanged state is not sent again. */
  const registered = useRef(new Map<string, { key: string; seq: number; removed: boolean }>());
  const nextSeq = useRef(0);
  const postRef = useRef(post);
  postRef.current = post;
  const onPushPreviewsRef = useRef(onPushPreviews);
  onPushPreviewsRef.current = onPushPreviews;
  const queues = useRef(new Map<string, Promise<void>>());
  /**
   * A removal cannot reach a host before the registration that it removes. Each server has its own
   * queue, so a host that does not answer does not hold the others.
   */
  const enqueue = useCallback((serverId: string, run: () => Promise<void>) => {
    queues.current.set(
      serverId,
      (queues.current.get(serverId) ?? Promise.resolve()).then(run).catch(() => undefined),
    );
  }, []);
  const [attempt, setAttempt] = useState(0);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tokenAttempt, setTokenAttempt] = useState(0);
  const tokenRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enabled = preference.ready && preference.enabled;

  useEffect(() => {
    if (!native) return;
    let current = true;
    void loadLiveActivitySecret().then(
      (loaded) => {
        if (current) setSecret(loaded);
      },
      (error: unknown) => {
        supportLog.add("warn", "app", `Push notification secret load failed: ${supportLogValue(error)}`);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (native && foreground)
      void loadPushNotificationPreference().catch((error: unknown) => {
        supportLog.add("warn", "app", `Push notification preference load failed: ${supportLogValue(error)}`);
      });
  }, [foreground]);

  useEffect(() => {
    if (!native || isAndroid || !foreground || !secret) return;
    try {
      const previews = drainPushNotificationInbox(secret);
      if (previews.length) onPushPreviewsRef.current?.(previews);
    } catch (error: unknown) {
      supportLog.add("warn", "app", `Push notification inbox read failed: ${supportLogValue(error)}`);
    }
  }, [foreground, secret]);

  // The phone asks once. The answer can change in the phone settings while the app is away, so it is read again.
  useEffect(() => {
    void tokenAttempt;
    if (!native || !enabled || !foreground) return;
    let current = true;
    const scheduleTokenRetry = () => {
      if (!current || tokenRetry.current !== null) return;
      tokenRetry.current = setTimeout(() => {
        tokenRetry.current = null;
        setTokenAttempt((count) => count + 1);
      }, RETRY_MS);
    };
    void (async () => {
      const permission = await native.permission((answer) =>
        mobileAnalytics.track("notification_settings_action", { action: "permission_prompted", permission: answer }),
      );
      if (!current) return;
      setNotificationPermission(permission);
      if (permission !== "granted") return;
      const device = await native.deviceToken();
      if (!current) return;
      if (device) {
        if (tokenRetry.current !== null) {
          clearTimeout(tokenRetry.current);
          tokenRetry.current = null;
        }
        setToken(device);
      } else {
        setToken(null);
        scheduleTokenRetry();
      }
    })().catch((error: unknown) => {
      supportLog.add("warn", "app", `Push notification permission or token read failed: ${supportLogValue(error)}`);
      scheduleTokenRetry();
    });
    return () => {
      current = false;
      if (tokenRetry.current !== null) {
        clearTimeout(tokenRetry.current);
        tokenRetry.current = null;
      }
    };
  }, [enabled, foreground, tokenAttempt]);

  useEffect(
    () =>
      native?.onDeviceToken((nextToken) => {
        if (nextToken && tokenRetry.current !== null) {
          clearTimeout(tokenRetry.current);
          tokenRetry.current = null;
        }
        setToken(nextToken);
      }),
    [],
  );

  // The file is written again only when a server or its name changes.
  useEffect(() => {
    if (!native || !secret) return;
    try {
      native.writeKeys(
        servers.map(({ id, name }) => {
          const keys = pushNotificationKeys(liveActivityHostKeys(secret, id).secret);
          // `NotificationService.swift` and `SealedNotification.kt` read these field names.
          return {
            serverId: id,
            name,
            seal: encodeLiveActivityBytes(keys.seal),
            tag: encodeLiveActivityBytes(keys.tag),
          };
        }),
      );
    } catch (error: unknown) {
      // Without the file the extension shows the app name only.
      supportLog.add("warn", "app", `Push notification key file write failed: ${supportLogValue(error)}`);
    }
  }, [secret, servers]);

  useEffect(() => {
    void attempt;
    if (!native || !preference.ready || !liveActivities.ready || !secret) return;
    // Wait for iOS permission before changing registrations so launch does not remove existing ones.
    if (preference.enabled && preference.permission === null) return;
    const deliverable = preference.enabled && preference.permission === "granted";
    // With notifications off, the Live Activity of an iPhone can still play the sound, which the host
    // starts. Android has no Live Activity.
    const activitySound = !isAndroid && liveActivities.enabled && preference.playSound;
    const now = Date.now();
    for (const server of servers) {
      // A host forgets nothing when the phone goes offline, but the phone tells it again on reconnect.
      if (server.state !== "online") {
        registered.current.delete(server.id);
        invalidateServerNotificationModesFetch(server.id);
        continue;
      }
      if (!supportsPush(server.id)) continue;
      // When PushWard handles mobile push notifications for this server, suppress duplicate native registration.
      const pushwardActive = isPushwardDeliveryActive(notificationModesByServer.get(server.id), "pushNotifications");
      const setting = serverNotificationSetting(preference, server.id);
      const muted = mutedUntil(setting, now);
      const wantsPush = !pushwardActive && setting.level !== "nothing" && muted !== Number.POSITIVE_INFINITY;
      // Wait for the device token before sending a registration/removal when push is deliverable and
      // no iOS Live Activity sound fallback can register without a token.
      if (wantsPush && deliverable && !token && !activitySound) continue;
      let registration: PushNotificationRegistration | AndroidPushNotificationRegistration | null = null;
      if (wantsPush && setting.level !== "nothing" && ((deliverable && token) || activitySound)) {
        const common = {
          serverId: server.id,
          secret: encodeLiveActivityBytes(liveActivityHostKeys(secret, server.id).secret),
          locale: currentLocale(),
          away: !foreground,
          level: setting.level,
          mutedUntil: muted === null ? null : Math.ceil(muted / 1_000),
          preview: preference.preview,
          sound: registeredSound(preference),
        };
        if (isAndroid) registration = token ? { ...common, token } : null;
        else {
          registration = {
            ...common,
            token: deliverable && token ? token : null,
            environment: pushEnvironment(),
            liveActivityStartedAt:
              activityHost.serverId === server.id && activityHost.startedAt !== null
                ? Math.floor(activityHost.startedAt / 1_000)
                : null,
          };
        }
      }
      // Keep the dedup key independent of `attempt` so retrying one failed server does not re-POST healthy servers.
      const key = JSON.stringify(registration);
      if (registered.current.get(server.id)?.key === key) continue;
      const seq = ++nextSeq.current;
      registered.current.set(server.id, { key, seq, removed: registration === null });
      const serverId = server.id;
      enqueue(serverId, async () => {
        try {
          await postRef.current(
            serverId,
            registration ? ROUTES.register : ROUTES.remove,
            registration ? { ...registration } : {},
          );
        } catch (error: unknown) {
          supportLog.add(
            "warn",
            "connection",
            `Push ${registration ? "registration" : "removal"} failed for ${serverId}: ${supportLogValue(error)}`,
          );
          if (registered.current.get(serverId)?.seq !== seq) return;
          registered.current.delete(serverId);
          retry.current ??= setTimeout(() => {
            retry.current = null;
            setAttempt((count) => count + 1);
          }, RETRY_MS);
        }
      });
    }
  }, [
    servers,
    foreground,
    token,
    secret,
    preference,
    liveActivities,
    activityHost,
    supportsPush,
    enqueue,
    attempt,
    notificationModesByServer,
  ]);

  useEffect(() => {
    const sent = registered.current;
    return () => {
      if (retry.current) clearTimeout(retry.current);
      retry.current = null;
      if (tokenRetry.current) clearTimeout(tokenRetry.current);
      tokenRetry.current = null;
      // Sign-out removes the workspace. Its hosts must not notify about it, and the extension must not
      // open a notification of it. The requests go at once: the server connections close after this
      // cleanup. A host that does not get one learns it from the account service, which refuses the
      // ended session.
      for (const [serverId, { removed }] of sent) {
        if (!removed) void postRef.current(serverId, ROUTES.remove, {}).catch(() => undefined);
      }
      sent.clear();
      clearNotificationModesCache();
      try {
        native?.removeKeys();
      } catch {
        // The keys open nothing after sign-out: the phone secret changes.
      }
    };
  }, []);
}
