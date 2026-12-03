import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  type MobileNotificationMode,
  type NotificationModesSettings,
  PUSHWARD_KEY_MAX_LENGTH,
  type UpdateNotificationModesInput,
} from "@openbot/contracts/team-protocol/notification-modes-v1";
import { useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Keyboard } from "react-native";
import { useUniwind } from "uniwind";
import {
  getServerNotificationModes,
  setServerNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  readHostNotificationModes,
  testHostPushward,
  updateHostNotificationModes,
} from "@/features/workspace/context/host-request-actions";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

/**
 * Server settings > Notification modes: per-surface delivery modes (Web: Native; Mobile: Native or
 * PushWard), write-only PushWard Integration Key setup, channel toggles, and test alert dispatch.
 */
export function ServerNotificationModesScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const accent = useThemeColor("accent");
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServerId;
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );

  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const available = online && forkHost && isAdmin;

  const [settings, setSettings] = useState<NotificationModesSettings | null>(() =>
    getServerNotificationModes(serverId),
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const pendingRef = useRef(false);

  const load = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const loaded = await readHostNotificationModes(actions.teamApi(serverId));
      if (loaded) {
        setSettings(loaded);
        setServerNotificationModes(serverId, loaded);
      } else {
        setError(t("mobile.server.notificationModes.loadFailed"));
      }
    } catch (caught: unknown) {
      setError(errorMessage(caught, t("mobile.server.notificationModes.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [actions, available, errorMessage, serverId, t]);

  useEffect(() => {
    setSettings(getServerNotificationModes(serverId));
    setKeyDraft("");
    setTestNotice(null);
    void load();
  }, [load, serverId]);

  async function applyUpdate(input: UpdateNotificationModesInput, onSuccess?: () => void): Promise<void> {
    if (!available || pendingRef.current) return;
    pendingRef.current = true;
    setSaving(true);
    setError(null);
    setTestNotice(null);
    try {
      const saved = await updateHostNotificationModes(actions.teamApi(serverId), input);
      setSettings(saved);
      setServerNotificationModes(serverId, saved);
      onSuccess?.();
      void haptics.notification("success");
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("mobile.server.notificationModes.saveFailed")));
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  }

  function selectMobileMode(next: MobileNotificationMode): void {
    if (!settings || saving || settings.mobileMode === next) return;
    void haptics.selection();
    void applyUpdate({ mobileMode: next });
  }

  function saveKey(): void {
    const trimmed = keyDraft.trim();
    if (!trimmed || saving) return;
    Keyboard.dismiss();
    void applyUpdate({ pushwardApiKey: trimmed }, () => setKeyDraft(""));
  }

  function confirmClearKey(): void {
    if (!settings?.pushward.configured || saving) return;
    Alert.alert(t("mobile.server.notificationModes.keyClear"), t("mobile.server.notificationModes.keyNotSet"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("mobile.server.notificationModes.keyClear"),
        style: "destructive",
        onPress: () => {
          void applyUpdate({ pushwardApiKey: null });
        },
      },
    ]);
  }

  async function sendTestAlert(): Promise<void> {
    if (!available || !settings?.pushward.configured || testing || saving) return;
    setTesting(true);
    setError(null);
    setTestNotice(null);
    try {
      const result = await testHostPushward(actions.teamApi(serverId));
      if (result.ok) {
        setTestNotice({ ok: true, message: t("mobile.server.notificationModes.testSent") });
        void haptics.notification("success");
      } else {
        setTestNotice({
          ok: false,
          message: result.detail || t("mobile.server.notificationModes.testFailed"),
        });
        void haptics.notification("error");
      }
    } catch (caught: unknown) {
      setTestNotice({
        ok: false,
        message: errorMessage(caught, t("mobile.server.notificationModes.testFailed")),
      });
      void haptics.notification("error");
    } finally {
      setTesting(false);
    }
  }

  if (!available) {
    return (
      <SettingsContent>
        <SettingsNote>{t("mobile.server.notificationModes.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (loading && !settings) {
    return (
      <SettingsContent>
        <SettingsNote>{t("mobile.server.notificationModes.loading")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (!settings) {
    return (
      <SettingsContent>
        {error ? (
          <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
            {error}
          </Typography.Paragraph>
        ) : null}
        <SettingsSection>
          <SettingsRow disclosure={false} onPress={() => void load()}>
            <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      </SettingsContent>
    );
  }

  const dark = isDarkTheme(theme);
  const showPushward = settings.mobileMode === "pushward" || settings.pushward.configured;
  const keyTrimmed = keyDraft.trim();
  const keyStatusHint = settings.pushward.configured
    ? t("mobile.server.notificationModes.keySaved", { hint: settings.pushward.keyHint ?? "••••" })
    : t("mobile.server.notificationModes.keyNotSet");

  return (
    <SettingsContent>
      <SettingsSection
        title={t("mobile.server.notificationModes.webSection")}
        footer={t("mobile.server.notificationModes.webHint")}
      >
        <SettingsRow
          disclosure={false}
          trailing={
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.notificationModes.modeNative")}
            </Typography.Paragraph>
          }
        >
          <Typography.Paragraph>{t("mobile.server.notificationModes.webSection")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={t("mobile.server.notificationModes.mobileSection")}
        footer={t("mobile.server.notificationModes.mobileHint")}
      >
        <SettingsRow
          disclosure={false}
          disabled={saving}
          checked={settings.mobileMode === "native"}
          trailing={settings.mobileMode === "native" ? <Check size={18} color={accent} strokeWidth={2} /> : null}
          onPress={() => selectMobileMode("native")}
        >
          <Typography.Paragraph>{t("mobile.server.notificationModes.modeNative")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow
          disclosure={false}
          disabled={saving}
          checked={settings.mobileMode === "pushward"}
          trailing={settings.mobileMode === "pushward" ? <Check size={18} color={accent} strokeWidth={2} /> : null}
          onPress={() => selectMobileMode("pushward")}
        >
          <Typography.Paragraph>{t("mobile.server.notificationModes.modePushward")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {showPushward ? (
        <>
          <SheetFormField
            label={t("mobile.server.notificationModes.keyLabel")}
            placeholder={t("mobile.server.notificationModes.keyPlaceholder")}
            hint={keyStatusHint}
            value={keyDraft}
            editable={!saving}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={PUSHWARD_KEY_MAX_LENGTH}
            returnKeyType="done"
            onChangeText={(value) => {
              setKeyDraft(value);
              setError(null);
            }}
            onSubmitEditing={saveKey}
          />

          <SettingsSection title={t("mobile.server.notificationModes.pushwardSection")}>
            <SettingsRow disclosure={false} disabled={saving || !keyTrimmed} onPress={saveKey}>
              <Typography.Paragraph className="text-accent">
                {t("mobile.server.notificationModes.keySave")}
              </Typography.Paragraph>
            </SettingsRow>
            {settings.pushward.configured ? (
              <SettingsRow disclosure={false} disabled={saving} onPress={confirmClearKey}>
                <Typography.Paragraph className="text-danger-text">
                  {t("mobile.server.notificationModes.keyClear")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>

          <SettingsSection>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={settings.pushward.pushNotifications}
                disabled={saving}
                label={t("mobile.server.notificationModes.pushToggle")}
                dark={dark}
                onValueChange={(next) => {
                  void haptics.selection();
                  void applyUpdate({ pushwardPushNotifications: next });
                }}
              />
            </SettingsRow>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={settings.pushward.liveActivities}
                disabled={saving}
                label={t("mobile.server.notificationModes.liveActivitiesToggle")}
                dark={dark}
                onValueChange={(next) => {
                  void haptics.selection();
                  void applyUpdate({ pushwardLiveActivities: next });
                }}
              />
            </SettingsRow>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={settings.pushward.reminders}
                disabled={saving}
                label={t("mobile.server.notificationModes.remindersToggle")}
                dark={dark}
                onValueChange={(next) => {
                  void haptics.selection();
                  void applyUpdate({ pushwardReminders: next });
                }}
              />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection footer={testNotice?.ok ? testNotice.message : undefined}>
            <SettingsRow
              disclosure={false}
              disabled={testing || saving || !settings.pushward.configured}
              onPress={() => void sendTestAlert()}
            >
              <Typography.Paragraph className="text-accent">
                {testing ? t("mobile.server.notificationModes.testing") : t("mobile.server.notificationModes.test")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </>
      ) : null}

      {testNotice && !testNotice.ok ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {testNotice.message}
        </Typography.Paragraph>
      ) : null}

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </SettingsContent>
  );
}
