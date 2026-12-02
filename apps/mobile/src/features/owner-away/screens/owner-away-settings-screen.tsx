import { canAdministerServer } from "@openbot/contracts/ipc";
import { validateOwnerAwaySettings } from "@openbot/team-client/owner-away";
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { useIsForkHost, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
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

function isUnsupported404(error: unknown): boolean {
  return error instanceof Error && "reference" in error && error.reference === "http/404";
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
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );
  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const ownerAway = useOwnerAway(serverId, { poll: false });
  const state = ownerAway.state;
  const saved = state?.settings;

  const [enabled, setEnabled] = useState(saved?.quietHours.enabled ?? true);
  const [start, setStart] = useState(saved?.quietHours.start ?? "23:00");
  const [end, setEnd] = useState(saved?.quietHours.end ?? "08:00");
  // `null` on the host means the server's time zone, represented by `""` in the draft.
  const [timeZone, setTimeZone] = useState(saved?.quietHours.timeZone ?? "");
  const [urgentMoneyUsd, setUrgentMoneyUsd] = useState(String(saved?.urgentMoneyUsd ?? 100));
  const [heldDeliverAt, setHeldDeliverAt] = useState(saved?.heldDeliverAt ?? "");
  const [initializedServerId, setInitializedServerId] = useState<string | null>(() => (saved ? serverId : null));
  const initialized = initializedServerId === serverId;

  const canLoad = online && forkHost && isAdmin && !ownerAway.unsupported;
  const [loading, setLoading] = useState(() => !saved && canLoad);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [finished, setFinished] = useState(false);
  const pendingRef = useRef(false);
  const loadSeqRef = useRef(0);

  const loadState = useCallback(async () => {
    if (!canLoad) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await ownerAway.refresh();
      if (seq !== loadSeqRef.current) return;
      if (!next && !ownerAway.unsupported) {
        setLoadError(t("error.kind.network"));
      }
    } catch (caught: unknown) {
      if (seq !== loadSeqRef.current) return;
      if (!isUnsupported404(caught)) {
        setLoadError(errorMessage(caught, t("error.kind.network")));
      }
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [canLoad, errorMessage, ownerAway, t]);

  // Load state when opened directly before polling populated it.
  useEffect(() => {
    if (saved || !canLoad) {
      setLoading(false);
      setLoadError(null);
      return;
    }
    void loadState();
  }, [canLoad, loadState, saved]);

  useEffect(() => {
    if (!saved || initialized) return;
    setEnabled(saved.quietHours.enabled);
    setStart(saved.quietHours.start);
    setEnd(saved.quietHours.end);
    setTimeZone(saved.quietHours.timeZone ?? "");
    setUrgentMoneyUsd(String(saved.urgentMoneyUsd));
    setHeldDeliverAt(saved.heldDeliverAt ?? "");
    setInitializedServerId(serverId);
  }, [initialized, saved, serverId]);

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
    if (!saved || !initialized) return false;
    const savedZone = saved.quietHours.timeZone ?? "";
    return (
      enabled !== saved.quietHours.enabled ||
      start.trim() !== saved.quietHours.start ||
      end.trim() !== saved.quietHours.end ||
      timeZone.trim() !== savedZone ||
      urgentMoneyUsd.trim() !== String(saved.urgentMoneyUsd) ||
      heldDeliverAt.trim() !== (saved.heldDeliverAt ?? "")
    );
  }, [enabled, end, heldDeliverAt, initialized, saved, start, timeZone, urgentMoneyUsd]);

  usePreventRemove(!discarding && !finished && (dirty || saving), ({ repeat }) => {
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

  // Dismiss only after `usePreventRemove` disarms on the re-render triggered by `finished`.
  useEffect(() => {
    if (finished) router.back();
  }, [finished]);

  async function save(): Promise<void> {
    if (!dirty || !validation.valid || !validation.settings || pendingRef.current || finished) return;
    pendingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await ownerAway.saveSettings(validation.settings);
      void haptics.notification("success");
      setFinished(true);
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("workspace.away.saveFailed")));
      pendingRef.current = false;
      setSaving(false);
    }
  }

  const ownZone = deviceTimeZone();

  if (!state) {
    if (server && !isAdmin) {
      return (
        <SettingsContent>
          <SettingsNote>{t("error.kind.permission")}</SettingsNote>
        </SettingsContent>
      );
    }
    if (!online) {
      return (
        <SettingsContent>
          <SettingsNote>{t("mobile.browser.status.offline")}</SettingsNote>
        </SettingsContent>
      );
    }
    if (!forkHost || ownerAway.unsupported) {
      return (
        <SettingsContent>
          <SettingsNote>{t("mobile.agent.host.unsupported")}</SettingsNote>
        </SettingsContent>
      );
    }
    if (loadError) {
      return (
        <SettingsContent>
          <SettingsNote>{loadError}</SettingsNote>
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={loading} onPress={() => void loadState()}>
              <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </SettingsContent>
      );
    }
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

      <View className="gap-1.5">
        <View className="flex-row gap-3">
          <View className="flex-1">
            <SheetFormField
              label={t("workspace.away.start")}
              value={start}
              placeholder="23:00"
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
              placeholder="08:00"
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
        {!validation.startValid ? (
          <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
            {`${t("workspace.away.start")}: 00:00–23:59`}
          </Typography.Paragraph>
        ) : null}
        {!validation.endValid ? (
          <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
            {`${t("workspace.away.end")}: 00:00–23:59`}
          </Typography.Paragraph>
        ) : null}
      </View>

      <View className="gap-3">
        <View className="gap-1.5">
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
          {!validation.timeZoneValid ? (
            <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
              {t("error.host.timezoneInvalid")}
            </Typography.Paragraph>
          ) : null}
        </View>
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

      <View className="gap-1.5">
        <SheetFormField
          label={t("workspace.away.money")}
          value={urgentMoneyUsd}
          editable={!saving}
          keyboardType="number-pad"
          maxLength={7}
          onChangeText={(value) => {
            setUrgentMoneyUsd(value);
            setError(null);
          }}
        />
        {!validation.moneyValid ? (
          <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
            {t("workspace.away.moneyInvalid")}
          </Typography.Paragraph>
        ) : null}
      </View>

      <View className="gap-1.5">
        <SheetFormField
          label={t("workspace.away.deliverAt")}
          value={heldDeliverAt}
          placeholder="08:00"
          editable={!saving}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="numbers-and-punctuation"
          maxLength={5}
          hint={validation.deliverAtValid ? t("workspace.away.deliverAtDescription") : undefined}
          onChangeText={(value) => {
            setHeldDeliverAt(value);
            setError(null);
          }}
        />
        {!validation.deliverAtValid ? (
          <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
            {`${t("workspace.away.deliverAt")}: 00:00–23:59`}
          </Typography.Paragraph>
        ) : null}
      </View>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      <SheetSaveAction
        dirty={dirty}
        canSave={online && validation.valid && ownerAway.supported && !finished}
        pending={saving}
        label={t("workspace.away.save")}
        onSave={() => void save()}
      />
    </SettingsContent>
  );
}
