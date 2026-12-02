import {
  canAdministerServer,
  DEFAULT_WORKSPACE_MOTION_EVENTS,
  MOTION_WARN_HOURS,
  type WorkspaceMotionEventsSettings,
} from "@openbot/contracts/ipc";
import { hostWorkspaceSettingsCalls } from "@openbot/team-client/host-feature-clients";
import { sameMotionEvents } from "@openbot/team-client/today-helpers";
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { useUniwind } from "uniwind";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const WARN_PRESETS = ["24,2", "48,24,2", "24", "2", "none"] as const;
const QUIET_PRESETS = ["off", "22-7", "23-7", "0-8", "21-8"] as const;
const BURST_PRESETS = [5, 15, 30, 60] as const;

function warnValue(settings: WorkspaceMotionEventsSettings): string {
  return settings.warnHours.length > 0 ? settings.warnHours.join(",") : "none";
}

function quietValue(settings: WorkspaceMotionEventsSettings): string {
  return settings.quietHours.enabled ? `${settings.quietHours.start}-${settings.quietHours.end}` : "off";
}

function hourText(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function cloneMotionEvents(settings: WorkspaceMotionEventsSettings): WorkspaceMotionEventsSettings {
  return {
    enabled: settings.enabled,
    warnHours: [...settings.warnHours],
    overdueToManager: settings.overdueToManager,
    waitingToNeedsYou: settings.waitingToNeedsYou,
    quietHours: { ...settings.quietHours },
    burstMinutes: settings.burstMinutes,
  };
}

/**
 * Form sheet for configuring Motion board event rules on a fork host (`workspace-v1` settings):
 * enabled, due-date warnings, overdue escalation, waiting-on-you Needs you items, quiet hours,
 * and burst suppression.
 */
export function ServerMotionEventsScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const serverId = params.serverId ?? activeServerId;
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );

  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const available = online && forkHost && isAdmin;

  const [saved, setSaved] = useState<WorkspaceMotionEventsSettings | null>(null);
  const [draft, setDraft] = useState<WorkspaceMotionEventsSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);

  const load = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const settings = await hostWorkspaceSettingsCalls(() => actions.teamApi(serverId)).getWorkspaceSettings();
      const motion = cloneMotionEvents(settings.motionEvents ?? DEFAULT_WORKSPACE_MOTION_EVENTS);
      setSaved(motion);
      setDraft(cloneMotionEvents(motion));
    } catch (caught: unknown) {
      setError(errorMessage(caught, t("mobile.server.motion.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [actions, available, errorMessage, serverId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => {
    if (!saved || !draft) return false;
    return !sameMotionEvents(saved, draft);
  }, [draft, saved]);

  const [discarding, setDiscarding] = useState(false);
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

  useEffect(() => {
    if (finished) router.back();
  }, [finished]);

  const updateDraft = (updater: (current: WorkspaceMotionEventsSettings) => WorkspaceMotionEventsSettings) => {
    setDraft((current) => (current ? updater(current) : current));
    setError(null);
  };

  async function save(): Promise<void> {
    if (!dirty || !draft || !available || pendingRef.current) return;
    pendingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const client = hostWorkspaceSettingsCalls(() => actions.teamApi(serverId));
      const latest = await client.getWorkspaceSettings();
      const next = await client.setWorkspaceSettings({
        ...latest,
        // Omit `defaults.agents` so per-agent channel overrides stay intact on the host.
        defaults: {
          agentAnswerMode: latest.defaults.agentAnswerMode,
        },
        motionEvents: cloneMotionEvents(draft),
      });
      const motion = cloneMotionEvents(next.motionEvents ?? draft);
      setSaved(motion);
      setDraft(cloneMotionEvents(motion));
      void haptics.notification("success");
      setFinished(true);
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("mobile.server.motion.saveFailed")));
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  }

  if (!available) {
    return (
      <SettingsContent>
        <SettingsNote>{t("mobile.server.motion.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (loading && !draft) {
    return (
      <SettingsContent>
        <SettingsNote>{t("common.loading")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (!draft) {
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

  const off = saving || !draft.enabled;
  const currentWarn = warnValue(draft);
  const warnOptions = [...new Set([...WARN_PRESETS, currentWarn])].map((value) => ({
    value,
    label:
      value === "none"
        ? t("mobile.server.motion.warnNone")
        : t("mobile.server.motion.warnHours", { hours: value.split(",").join(" h, ") }),
  }));

  const currentQuiet = quietValue(draft);
  const quietOptions = [...new Set([...QUIET_PRESETS, currentQuiet])].map((value) => {
    if (value === "off") return { value, label: t("mobile.server.motion.quietOff") };
    const [startHour = 0, endHour = 0] = value.split("-").map(Number);
    return { value, label: `${hourText(startHour)}–${hourText(endHour)}` };
  });

  const burstOptions = [...new Set([...BURST_PRESETS.map(String), String(draft.burstMinutes)])].map((value) => ({
    value,
    label: t("mobile.server.motion.burstMinutes", { minutes: value }),
  }));

  return (
    <SettingsContent>
      <SettingsNote>{t("mobile.server.motion.description")}</SettingsNote>

      <SettingsSection footer={t("mobile.server.motion.enabledHint")}>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            value={draft.enabled}
            disabled={saving}
            label={t("mobile.server.motion.enabled")}
            dark={isDarkTheme(theme)}
            onValueChange={(next) => {
              void haptics.selection();
              updateDraft((current) => ({ ...current, enabled: next }));
            }}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection footer={t("mobile.server.motion.warnHint")}>
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker
              value={currentWarn}
              options={warnOptions}
              enabled={!off}
              dark={isDarkTheme(theme)}
              label={t("mobile.server.motion.warn")}
              onChange={(value) => {
                void haptics.selection();
                const hours =
                  value === "none"
                    ? []
                    : value
                        .split(",")
                        .map(Number)
                        .filter((hour) => MOTION_WARN_HOURS.some((allowed) => allowed === hour));
                updateDraft((current) => ({ ...current, warnHours: hours }));
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.server.motion.warn")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection footer={t("mobile.server.motion.overdueHint")}>
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker
              value={draft.overdueToManager ? "manager" : "assignee"}
              options={[
                { value: "manager", label: t("mobile.server.motion.overdueManager") },
                { value: "assignee", label: t("mobile.server.motion.overdueAssignee") },
              ]}
              enabled={!off}
              dark={isDarkTheme(theme)}
              label={t("mobile.server.motion.overdue")}
              onChange={(value) => {
                void haptics.selection();
                updateDraft((current) => ({ ...current, overdueToManager: value === "manager" }));
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.server.motion.overdue")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection footer={t("mobile.server.motion.waitingHint")}>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            value={draft.waitingToNeedsYou}
            disabled={off}
            label={t("mobile.server.motion.waiting")}
            dark={isDarkTheme(theme)}
            onValueChange={(next) => {
              void haptics.selection();
              updateDraft((current) => ({ ...current, waitingToNeedsYou: next }));
            }}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection footer={t("mobile.server.motion.quietHint")}>
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker
              value={currentQuiet}
              options={quietOptions}
              enabled={!off}
              dark={isDarkTheme(theme)}
              label={t("mobile.server.motion.quiet")}
              onChange={(value) => {
                void haptics.selection();
                const [startHour = 23, endHour = 7] = value.split("-").map(Number);
                updateDraft((current) => ({
                  ...current,
                  quietHours:
                    value === "off"
                      ? { ...current.quietHours, enabled: false }
                      : { enabled: true, start: startHour, end: endHour },
                }));
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.server.motion.quiet")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection footer={t("mobile.server.motion.burstHint")}>
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker
              value={String(draft.burstMinutes)}
              options={burstOptions}
              enabled={!off}
              dark={isDarkTheme(theme)}
              label={t("mobile.server.motion.burst")}
              onChange={(value) => {
                void haptics.selection();
                updateDraft((current) => ({ ...current, burstMinutes: Number(value) }));
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.server.motion.burst")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      <SheetSaveAction dirty={dirty} canSave={available} pending={saving} onSave={() => void save()} />
    </SettingsContent>
  );
}
