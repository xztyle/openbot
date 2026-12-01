import { validateOwnerAwaySettings } from "@openbot/team-client/owner-away";
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { useUniwind } from "uniwind";
import { useOwnerAway } from "@/features/owner-away/model/use-owner-away";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/**
 * Form sheet for configuring quiet hours, IANA time zone, urgent money threshold, and held request
 * delivery time (`owner-away-v1`).
 */
export function OwnerAwaySettingsScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const serverId = params.serverId ?? activeServerId;
  const ownerAway = useOwnerAway(serverId, { poll: false });
  const state = ownerAway.state;
  const saved = state?.settings;

  const [enabled, setEnabled] = useState(saved?.quietHours.enabled ?? true);
  const [start, setStart] = useState(saved?.quietHours.start ?? "23:00");
  const [end, setEnd] = useState(saved?.quietHours.end ?? "08:00");
  const [timeZone, setTimeZone] = useState(saved?.quietHours.timeZone ?? deviceTimeZone());
  const [urgentMoneyUsd, setUrgentMoneyUsd] = useState(String(saved?.urgentMoneyUsd ?? 100));
  const [heldDeliverAt, setHeldDeliverAt] = useState(saved?.heldDeliverAt ?? "");
  const [initialized, setInitialized] = useState(Boolean(saved));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);

  // Load state when opened directly before Today polled it.
  useEffect(() => {
    if (saved) return;
    void ownerAway.refresh().catch(() => undefined);
  }, [ownerAway, saved]);

  useEffect(() => {
    if (!saved || initialized) return;
    setEnabled(saved.quietHours.enabled);
    setStart(saved.quietHours.start);
    setEnd(saved.quietHours.end);
    setTimeZone(saved.quietHours.timeZone ?? deviceTimeZone());
    setUrgentMoneyUsd(String(saved.urgentMoneyUsd));
    setHeldDeliverAt(saved.heldDeliverAt ?? "");
    setInitialized(true);
  }, [initialized, saved]);

  const validation = useMemo(
    () =>
      validateOwnerAwaySettings({
        enabled,
        start,
        end,
        timeZone: timeZone.trim() || null,
        urgentMoneyUsd,
        heldDeliverAt: heldDeliverAt.trim() || null,
      }),
    [enabled, end, heldDeliverAt, start, timeZone, urgentMoneyUsd],
  );

  const dirty = useMemo(() => {
    if (!saved) return false;
    const savedZone = saved.quietHours.timeZone ?? "";
    return (
      enabled !== saved.quietHours.enabled ||
      start.trim() !== saved.quietHours.start ||
      end.trim() !== saved.quietHours.end ||
      timeZone.trim() !== savedZone ||
      urgentMoneyUsd.trim() !== String(saved.urgentMoneyUsd) ||
      heldDeliverAt.trim() !== (saved.heldDeliverAt ?? "")
    );
  }, [enabled, end, heldDeliverAt, saved, start, timeZone, urgentMoneyUsd]);

  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && (dirty || saving), ({ repeat }) => {
    if (pendingRef.current) return;
    void haptics.notification("warning");
    Alert.alert(t("common.unsaved.title"), t("common.unsaved.description"), [
      { text: t("common.unsaved.keepEditing"), style: "cancel" },
      {
        text: t("common.unsaved.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  async function save(): Promise<void> {
    if (!dirty || !validation.valid || !validation.settings || pendingRef.current) return;
    pendingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await ownerAway.saveSettings(validation.settings);
      void haptics.notification("success");
      setDiscarding(true);
      router.back();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("workspace.away.saveFailed")));
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  }

  const ownZone = deviceTimeZone();

  if (!state) {
    return (
      <SettingsContent>
        <SettingsNote>{t("common.loading")}</SettingsNote>
      </SettingsContent>
    );
  }

  return (
    <SettingsContent>
      <SettingsNote>{t("workspace.away.settingsDescription")}</SettingsNote>

      <SettingsSection footer={t("workspace.away.quietOnDescription")}>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            value={enabled}
            disabled={saving}
            label={t("workspace.away.quietOn")}
            dark={isDarkTheme(theme)}
            onValueChange={(next) => {
              setEnabled(next);
              setError(null);
            }}
          />
        </SettingsRow>
      </SettingsSection>

      <View className="flex-row gap-3">
        <View className="flex-1">
          <SheetFormField
            label={t("workspace.away.start")}
            value={start}
            editable={enabled && !saving}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            maxLength={5}
            onChangeText={(value) => {
              setStart(value);
              setError(null);
            }}
          />
        </View>
        <View className="flex-1">
          <SheetFormField
            label={t("workspace.away.end")}
            value={end}
            editable={enabled && !saving}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            maxLength={5}
            onChangeText={(value) => {
              setEnd(value);
              setError(null);
            }}
          />
        </View>
      </View>

      <View className="gap-3">
        <SheetFormField
          label={t("workspace.away.zone")}
          value={timeZone}
          editable={!saving}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={t("workspace.away.zoneServer", { zone: state.systemTimezone })}
          maxLength={128}
          onChangeText={(value) => {
            setTimeZone(value);
            setError(null);
          }}
        />
        <SettingsSection>
          <SettingsRow
            disclosure={false}
            checked={timeZone.trim() === ""}
            disabled={saving}
            onPress={() => {
              setTimeZone("");
              setError(null);
            }}
          >
            <Typography.Paragraph>
              {t("workspace.away.zoneServer", { zone: state.systemTimezone })}
            </Typography.Paragraph>
          </SettingsRow>
          {ownZone && ownZone !== state.systemTimezone ? (
            <SettingsRow
              disclosure={false}
              checked={timeZone.trim() === ownZone}
              disabled={saving}
              onPress={() => {
                setTimeZone(ownZone);
                setError(null);
              }}
            >
              <Typography.Paragraph>{ownZone}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>
      </View>

      <SheetFormField
        label={t("workspace.away.money")}
        value={urgentMoneyUsd}
        editable={!saving}
        keyboardType="number-pad"
        maxLength={7}
        hint={!validation.moneyValid ? t("workspace.away.moneyInvalid") : undefined}
        onChangeText={(value) => {
          setUrgentMoneyUsd(value);
          setError(null);
        }}
      />

      <SheetFormField
        label={t("workspace.away.deliverAt")}
        value={heldDeliverAt}
        editable={!saving}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="numbers-and-punctuation"
        maxLength={5}
        hint={t("workspace.away.deliverAtDescription")}
        onChangeText={(value) => {
          setHeldDeliverAt(value);
          setError(null);
        }}
      />

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      <SheetSaveAction
        dirty={dirty}
        canSave={validation.valid && ownerAway.supported}
        pending={saving}
        label={t("workspace.away.save")}
        onSave={() => void save()}
      />
    </SettingsContent>
  );
}
