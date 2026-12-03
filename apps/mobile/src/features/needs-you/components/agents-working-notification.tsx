import * as Notifications from "expo-notifications";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  isPushwardDeliveryActive,
  useServerNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import { usePushNotificationPreference } from "@/features/settings/model/push-notifications";
import { selectLiveState } from "@/features/workspace/components/use-live-workspace";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { isAndroid } from "@/shared/lib/platform";
import { currentText } from "@/shared/lib/text";

/** The one ongoing notification. Showing it again with this id replaces it. */
const ONGOING_ID = "atelier.agents-working";
/** A quiet channel of its own: an update must not ring or pop up again. */
const ONGOING_CHANNEL = "atelier.ongoing";

let channelReady: Promise<void> | null = null;
function ongoingChannel(): Promise<void> {
  channelReady ??= Notifications.setNotificationChannelAsync(ONGOING_CHANNEL, {
    name: currentText().t("mobile.workspace.needsYou.ongoing.channel"),
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
    enableVibrate: false,
    showBadge: false,
  }).then(
    () => undefined,
    () => {
      channelReady = null;
    },
  );
  return channelReady;
}

/**
 * Android's stand-in for the iPhone Live Activity: one ongoing (sticky, silent) notification that says
 * how many agents work and how many Needs you items wait. It follows the app's live connection, so it
 * is current while the app runs or is in the recent apps with its connection; it leaves when nothing
 * works and nothing waits, or when notifications are off.
 */
export function AgentsWorkingNotification() {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const online = useMobileWorkspaceSelector((workspace) => showsOnline(workspace.activeServer));
  const serverId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const notificationModes = useServerNotificationModes(serverId);
  const pushwardActive = isPushwardDeliveryActive(notificationModes);
  const enabled = usePushNotificationPreference((preference) => preference.ready && preference.enabled);
  // One key holds both counts, so an unrelated change does not render again.
  const select = useCallback(() => {
    if (!online) return "0:0";
    const state = liveState.get();
    const activities = Object.values(state.activityByServer[serverId] ?? {});
    const working = activities.filter((activity) => activity.phase !== "waiting").length;
    const waiting = state.attentionItems[serverId]?.length ?? 0;
    return `${working}:${waiting}`;
  }, [liveState, online, serverId]);
  const key = useSyncExternalStore(liveState.subscribe, select);

  useEffect(() => {
    if (!isAndroid) return;
    const [working = 0, waiting = 0] = key.split(":").map(Number);
    if (!enabled || pushwardActive || (working === 0 && waiting === 0)) {
      void Notifications.dismissNotificationAsync(ONGOING_ID).catch(() => undefined);
      return;
    }
    const { t } = currentText();
    const lines = [
      ...(working > 0 ? [t("mobile.workspace.needsYou.ongoing.working", { count: working })] : []),
      ...(waiting > 0 ? [t("mobile.workspace.needsYou.ongoing.waiting", { count: waiting })] : []),
    ];
    void ongoingChannel()
      .then(() =>
        Notifications.scheduleNotificationAsync({
          identifier: ONGOING_ID,
          content: {
            title: lines[0] ?? "",
            body: lines.slice(1).join(" · "),
            sticky: true,
            autoDismiss: false,
            sound: false,
            priority: Notifications.AndroidNotificationPriority.LOW,
            data: { ongoing: true },
          },
          trigger: { channelId: ONGOING_CHANNEL },
        }),
      )
      .catch(() => undefined);
  }, [key, enabled, pushwardActive]);

  // Signing out or leaving the server removes it.
  useEffect(
    () => () => {
      if (isAndroid) void Notifications.dismissNotificationAsync(ONGOING_ID).catch(() => undefined);
    },
    [],
  );
  return null;
}
