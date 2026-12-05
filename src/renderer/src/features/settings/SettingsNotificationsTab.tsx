import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
  SwitchField,
  toast,
} from "@openbot/ui";
import type { GeneralSettingsValue } from "@openbot/ui/features/settings/app-settings";
import { NotificationRules, NotificationScopeTitle } from "@openbot/ui/features/settings/NotificationRules";
import { SoundThemePicker } from "@openbot/ui/features/settings/SoundThemePicker";
import { Show } from "solid-js";
import { replayActionSoundChoice } from "../../action-sounds";
import { useI18n } from "../../i18n-context";
import type { NotificationRulesStore } from "./notification-rules-store";

interface SettingsNotificationsTabProps {
  value: GeneralSettingsValue;
  onUpdateSetting: <Key extends keyof GeneralSettingsValue>(key: Key, value: GeneralSettingsValue[Key]) => void;
  onUpdateSettings: (patch: Partial<GeneralSettingsValue>) => void;
  /** Shows one desktop notification now. Absent where there is no operating system to show it. */
  onTestNotification?: (() => void | Promise<void>) | undefined;
  /** Opens the operating system notification settings. Absent where the system has no such page. */
  onOpenNotificationSettings?: (() => void | Promise<void>) | undefined;
  rules?: NotificationRulesStore | undefined;
  focusRequest?: { serverId: string; nonce: number } | null | undefined;
  menuMount?: HTMLElement | undefined;
}

export function SettingsNotificationsTab(props: SettingsNotificationsTabProps) {
  const i18n = useI18n();
  const runNotificationAction = (
    action: () => void | Promise<void>,
    failed: "settings.testNotification.failed" | "settings.testNotification.openSettingsFailed",
  ) => {
    void Promise.resolve()
      .then(action)
      .catch(() =>
        toast.error(i18n.t(failed), { report: { operation: "settings", source: "system", cause_code: "unknown" } }),
      );
  };
  const rulesFocus = () => {
    const request = props.focusRequest;
    const rules = props.rules;
    return request && rules && !rules.legacyServerIds().has(request.serverId) ? request : null;
  };
  return (
    <>
      <Show when={props.rules?.hasRulesServers() ? props.rules : undefined}>
        {(rules) => (
          <NotificationRules
            servers={rules().servers()}
            defaults={rules().defaults()}
            onSetDefaults={rules().setDefaults}
            onSetException={rules().setException}
            onRemoveException={rules().removeException}
            onRetry={rules().retry}
            focusRequest={rulesFocus()}
            menuMount={props.menuMount}
          />
        )}
      </Show>

      <SettingsSection
        title={
          props.rules?.hasRulesServers() ? (
            <NotificationScopeTitle
              title={i18n.t("settings.alerts.title")}
              scope="settings.notifications.thisComputer"
            />
          ) : (
            i18n.t("settings.alerts.title")
          )
        }
      >
        <ItemGroup class="settings-modal-card">
          <SwitchField
            data-settings-row="settings.desktopNotifications.title"
            checked={props.value.desktopNotifications}
            onChange={(checked) => props.onUpdateSetting("desktopNotifications", checked)}
            label={i18n.t("settings.desktopNotifications.title")}
            description={i18n.t("settings.desktopNotifications.description")}
          />
          <SwitchField
            data-settings-row="settings.notificationPreview.title"
            checked={props.value.notificationPreview}
            disabled={!props.value.desktopNotifications}
            onChange={(checked) => props.onUpdateSetting("notificationPreview", checked)}
            label={i18n.t("settings.notificationPreview.title")}
            description={i18n.t("settings.notificationPreview.description")}
          />
          <Show when={props.onTestNotification}>
            {(onTestNotification) => (
              <Item data-settings-row="settings.testNotification.title">
                <ItemContent>
                  <ItemTitle>{i18n.t("settings.testNotification.title")}</ItemTitle>
                  <ItemDescription>{i18n.t("settings.testNotification.description")}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Show when={props.onOpenNotificationSettings}>
                    {(onOpenNotificationSettings) => (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          runNotificationAction(
                            onOpenNotificationSettings(),
                            "settings.testNotification.openSettingsFailed",
                          )
                        }
                      >
                        {i18n.t("settings.testNotification.openSettings")}
                      </Button>
                    )}
                  </Show>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => runNotificationAction(onTestNotification(), "settings.testNotification.failed")}
                  >
                    {i18n.t("settings.testNotification.action")}
                  </Button>
                </ItemActions>
              </Item>
            )}
          </Show>
        </ItemGroup>
      </SettingsSection>

      <SettingsSection title={i18n.t("settings.sounds.title")}>
        <ItemGroup class="settings-modal-card">
          <SwitchField
            data-settings-row="settings.taskSound.title"
            checked={props.value.taskCompletionSound}
            onChange={(checked) => props.onUpdateSetting("taskCompletionSound", checked)}
            label={i18n.t("settings.taskSound.title")}
            description={i18n.t("settings.taskSound.description")}
          />
          <SwitchField
            data-settings-row="settings.attentionSound.title"
            checked={props.value.attentionSound}
            onChange={(checked) => props.onUpdateSetting("attentionSound", checked)}
            label={i18n.t("settings.attentionSound.title")}
            description={i18n.t("settings.attentionSound.description")}
          />
          <Item data-settings-row="settings.soundFeedback.title" class="settings-modal-row settings-sound-theme-row">
            <ItemContent>
              <ItemTitle>{i18n.t("settings.soundFeedback.title")}</ItemTitle>
              <ItemDescription>{i18n.t("settings.soundFeedback.description")}</ItemDescription>
            </ItemContent>
            <SoundThemePicker
              value={props.value.soundFeedback ? props.value.soundTheme : "off"}
              onChange={(value) =>
                props.onUpdateSettings(
                  value === "off" ? { soundFeedback: false } : { soundFeedback: true, soundTheme: value },
                )
              }
              onReplay={replayActionSoundChoice}
            />
          </Item>
        </ItemGroup>
      </SettingsSection>
    </>
  );
}
