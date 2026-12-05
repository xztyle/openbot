import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useMemo, useState } from "react";
import { Linking } from "react-native";
import { useUniwind } from "uniwind";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import { NotificationExceptionEditor } from "@/features/push-notifications/components/notification-exception-editor";
import { NotificationRulesSettings } from "@/features/push-notifications/components/notification-rules-settings";
import {
  ServerNotificationSettings,
  ServerOwnerAwaySection,
} from "@/features/push-notifications/components/server-notification-settings";
import {
  isPushwardDeliveryActive,
  useServerNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { saveLiveActivitiesPreference, useLiveActivitiesPreference } from "@/features/settings/model/live-activities";
import { notificationSoundKey } from "@/features/settings/model/notification-sounds";
import {
  savePushNotificationPreference,
  usePushNotificationPreference,
} from "@/features/settings/model/push-notifications";
import { useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

export function NotificationsSettingsScreen() {
  const { t } = useText();
  const { theme } = useUniwind();
  const { serverId, agentId } = useLocalSearchParams<{ serverId?: string; agentId?: string }>();
  const { activeServer, servers, canSetNotificationRules } = useMobileWorkspace();
  const activeModes = useServerNotificationModes(activeServer.id);
  const activeUsesPushward = isPushwardDeliveryActive(activeModes);
  const preference = usePushNotificationPreference();
  const liveActivities = useLiveActivitiesPreference();
  const [error, setError] = useState<string | null>(null);
  const [liveActivitiesError, setLiveActivitiesError] = useState<string | null>(null);
  const dark = isDarkTheme(theme);
  const busy = !preference.ready || preference.saving;
  const denied = preference.enabled && preference.permission === "denied";
  const soundAvailable = !busy && (preference.enabled || (!isAndroid && liveActivities.enabled));
  const ruleServers = useMemo(
    () => servers.filter((server) => canSetNotificationRules(server.id)),
    [servers, canSetNotificationRules],
  );
  const legacyServers = useMemo(
    () => servers.filter((server) => !canSetNotificationRules(server.id)),
    [servers, canSetNotificationRules],
  );

  function save(change: Parameters<typeof savePushNotificationPreference>[0]) {
    setError(null);
    if (change.enabled !== undefined) {
      mobileAnalytics.track("notification_settings_action", {
        action: change.enabled ? "enabled" : "disabled",
        enabled: change.enabled,
      });
    }
    if (change.preview !== undefined) {
      mobileAnalytics.track("notification_settings_action", { action: "preview_toggled", enabled: change.preview });
    }
    void savePushNotificationPreference(change).catch(() => {
      setError(t("mobile.settings.saveFailed"));
      void haptics.notification("error");
    });
  }

  function saveLiveActivities(enabled: boolean) {
    setLiveActivitiesError(null);
    void saveLiveActivitiesPreference(enabled).catch(() => setLiveActivitiesError(t("mobile.settings.saveFailed")));
  }

  if (serverId && agentId && canSetNotificationRules(serverId))
    return <NotificationExceptionEditor serverId={serverId} scope="agent" id={agentId} />;

  return (
    <SettingsContent>
      {activeUsesPushward ? <SettingsNote>{t("mobile.settings.notifications.pushwardActive")}</SettingsNote> : null}
      {ruleServers.length > 0 ? (
        <>
          <NotificationRulesSettings servers={ruleServers} />
          {ruleServers.map((server) => (
            <ServerOwnerAwaySection
              key={`${server.id}:away`}
              server={server}
              title={ruleServers.length > 1 ? server.name : undefined}
            />
          ))}
          {legacyServers.map((server) => (
            <ServerNotificationSettings key={server.id} server={server} title={server.name} showAgentNoise />
          ))}
        </>
      ) : (
        servers.map((server) => (
          <ServerNotificationSettings key={server.id} server={server} title={server.name} showAgentNoise />
        ))
      )}
      <SettingsSection
        title={t("mobile.settings.notifications.thisPhone")}
        footer={
          error ??
          (denied
            ? t(isAndroid ? "mobile.settings.notifications.deniedAndroid" : "mobile.settings.notifications.denied")
            : undefined)
        }
      >
        <SettingsRow>
          <SettingsSwitch
            value={preference.enabled}
            disabled={busy}
            label={t("mobile.settings.notifications.toggle")}
            dark={dark}
            onValueChange={(enabled) => save({ enabled })}
          />
        </SettingsRow>
        {denied ? (
          <SettingsRow disclosure={false} onPress={() => void Linking.openSettings()}>
            <Typography.Paragraph>
              {t(
                isAndroid
                  ? "mobile.settings.notifications.openSettingsAndroid"
                  : "mobile.settings.notifications.openSettings",
              )}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        <SettingsRow>
          <SettingsSwitch
            value={preference.preview}
            disabled={busy || !preference.enabled}
            label={t("mobile.settings.notifications.preview")}
            dark={dark}
            onValueChange={(preview) => save({ preview })}
          />
        </SettingsRow>
        <SettingsRow
          disabled={!soundAvailable}
          onPress={() => router.push("/settings/notification-sound")}
          trailing={
            <TrailingValue
              value={
                preference.playSound
                  ? t(notificationSoundKey(preference.sound))
                  : t("mobile.settings.notifications.soundOff")
              }
            />
          }
        >
          <Typography.Paragraph>{t("mobile.settings.notifications.sound")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      {isAndroid ? null : (
        <SettingsSection
          title={t("mobile.settings.liveActivities.title")}
          footer={liveActivitiesError ?? t("mobile.settings.liveActivities.footer")}
        >
          <SettingsRow>
            <SettingsSwitch
              value={liveActivities.enabled}
              disabled={!liveActivities.ready || liveActivities.saving}
              label={t("mobile.settings.liveActivities.toggle")}
              dark={dark}
              onValueChange={(enabled) => {
                mobileAnalytics.track("notification_settings_action", { action: "live_activities_toggled", enabled });
                saveLiveActivities(enabled);
              }}
            />
          </SettingsRow>
          {liveActivitiesError ? (
            <SettingsRow
              disabled={liveActivities.saving}
              disclosure={false}
              onPress={() => saveLiveActivities(liveActivities.enabled)}
            >
              <Typography.Paragraph>{t("mobile.settings.liveActivities.retry")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>
      )}
    </SettingsContent>
  );
}
