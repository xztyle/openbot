import {
  AGENT_REASONING_EFFORTS,
  CHANNEL_ANSWER_MODES,
  type ChannelAnswerMode,
  CONDENSE_WORD_THRESHOLDS,
  canAdministerServer,
  DEFAULT_WORKSPACE_APPEARANCE,
  DEFAULT_WORKSPACE_CONDENSE,
  DEFAULT_WORKSPACE_LEARNING,
  HOST_AGENT_TASK_LIMIT_MAX,
  HOST_TURN_LIMIT_MAX,
  type HostTurnLimit,
  type HostTurnLimits,
  type HostTurnLimitsInput,
  MEMORY_REVIEW_INTERVALS,
  type MemoryReviewInterval,
  WORKSPACE_FACE_DEFAULTS,
  WORKSPACE_SKIN_DEFAULTS,
  WORKSPACE_THEMES,
  type WorkspaceAppearance,
  type WorkspaceCondenseSettings,
  type WorkspaceFaceDefault,
  type WorkspaceLearningSettings,
  type WorkspaceSettings,
  type WorkspaceSkinDefault,
  type WorkspaceTheme,
  workspaceAppearanceOf,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostTurnLimitsCalls, hostWorkspaceSettingsCalls } from "@openbot/team-client/host-feature-clients";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { useUniwind } from "uniwind";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { notifyWorkspaceThemeChanged } from "@/features/workspace/components/workspace-theme-sync";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const ANSWER_MODE_TEXT = {
  mention: { label: "workspace.answerMode.mention", hint: "workspace.answerMode.mentionHint" },
  always: { label: "workspace.answerMode.always", hint: "workspace.answerMode.alwaysHint" },
  "always-no-gate": { label: "workspace.answerMode.alwaysNoGate", hint: "workspace.answerMode.alwaysNoGateHint" },
  lead: { label: "workspace.answerMode.lead", hint: "workspace.answerMode.leadHint" },
} as const satisfies Record<ChannelAnswerMode, { label: MobileTextKey; hint: MobileTextKey }>;

const WORKSPACE_THEME_LABELS: Record<WorkspaceTheme, string> = {
  craft: "Craft Studio",
  modern: "Modern Atelier",
  riso: "Riso Press",
};

const WORKSPACE_FACE_LABELS: Record<WorkspaceFaceDefault, string> = {
  portrait: "Portrait",
  sketch: "Sketch",
  flat: "Flat",
  clay: "Clay",
  character: "Character",
  mixed: "Mixed",
};

const GATE_TIMEOUT_PRESETS_MS = [2_000, 4_000, 6_000, 10_000, 15_000, 30_000, 60_000] as const;
const DAILY_REVIEW_LIMIT_PRESETS = [10, 20, 40, 80, 200] as const;

type LimitChoice = "default" | `${number}`;
type TurnLimitChoice = LimitChoice | "unlimited";

const TURN_LIMIT_PRESETS: readonly TurnLimitChoice[] = [
  "default",
  "unlimited",
  "1",
  "2",
  "4",
  "8",
  "16",
  "32",
  "64",
  `${HOST_TURN_LIMIT_MAX}`,
];

const AGENT_TASK_LIMIT_PRESETS: readonly LimitChoice[] = [
  "default",
  "1",
  "2",
  "4",
  "8",
  "16",
  "32",
  `${HOST_AGENT_TASK_LIMIT_MAX}`,
];

interface WorkspaceDraft {
  appearance: WorkspaceAppearance;
  agentAnswerMode: ChannelAnswerMode;
  gateProvider: string;
  gateModel: string;
  gateEffort: string;
  gateTimeoutMs: number;
  condense: WorkspaceCondenseSettings;
  learning: WorkspaceLearningSettings;
}

function draftFromSettings(settings: WorkspaceSettings): WorkspaceDraft {
  return {
    appearance: workspaceAppearanceOf(settings.appearance ?? DEFAULT_WORKSPACE_APPEARANCE),
    agentAnswerMode: settings.defaults.agentAnswerMode,
    gateProvider: settings.gate.provider,
    gateModel: settings.gate.model,
    gateEffort: settings.gate.effort ?? "",
    gateTimeoutMs: settings.gate.timeoutMs,
    condense: { ...(settings.condense ?? DEFAULT_WORKSPACE_CONDENSE) },
    learning: { ...(settings.learning ?? DEFAULT_WORKSPACE_LEARNING) },
  };
}

function sameWorkspaceDraft(left: WorkspaceDraft, right: WorkspaceDraft): boolean {
  return (
    left.appearance.theme === right.appearance.theme &&
    left.appearance.faces === right.appearance.faces &&
    left.appearance.skin === right.appearance.skin &&
    left.agentAnswerMode === right.agentAnswerMode &&
    left.gateProvider === right.gateProvider &&
    left.gateModel === right.gateModel &&
    left.gateEffort === right.gateEffort &&
    left.gateTimeoutMs === right.gateTimeoutMs &&
    left.condense.enabled === right.condense.enabled &&
    left.condense.words === right.condense.words &&
    left.learning.memoryReviewTurns === right.learning.memoryReviewTurns &&
    left.learning.skillLearning === right.learning.skillLearning &&
    left.learning.dailyReviewLimit === right.learning.dailyReviewLimit
  );
}

function sameTurnLimits(left: HostTurnLimitsInput, right: HostTurnLimitsInput): boolean {
  return left.turnLimit === right.turnLimit && left.agentTaskLimit === right.agentTaskLimit;
}

function toTurnLimitChoice(limit: HostTurnLimit | null): TurnLimitChoice {
  return limit === null ? "default" : `${limit}`;
}

function fromTurnLimitChoice(choice: string): HostTurnLimit | null {
  if (choice === "default") return null;
  if (choice === "unlimited") return "unlimited";
  const parsed = Number(choice);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= HOST_TURN_LIMIT_MAX ? parsed : null;
}

function toAgentTaskLimitChoice(limit: number | null): LimitChoice {
  return limit === null ? "default" : `${limit}`;
}

function fromAgentTaskLimitChoice(choice: string): number | null {
  if (choice === "default") return null;
  const parsed = Number(choice);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= HOST_AGENT_TASK_LIMIT_MAX ? parsed : null;
}

/**
 * Server settings > Workspace: appearance theme/faces, conversation defaults (answer mode, gate,
 * condense long replies), background learning, link to Motion events, and host turn limits
 * (`workspace-v1` + `host-turn-limits-v1`).
 */
export function ServerWorkspaceSettingsScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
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

  const [fullSettings, setFullSettings] = useState<WorkspaceSettings | null>(null);
  const [savedWorkspace, setSavedWorkspace] = useState<WorkspaceDraft | null>(null);
  const [draftWorkspace, setDraftWorkspace] = useState<WorkspaceDraft | null>(null);

  const [turnLimitsInfo, setTurnLimitsInfo] = useState<HostTurnLimits | null>(null);
  const [savedTurnLimits, setSavedTurnLimits] = useState<HostTurnLimitsInput | null>(null);
  const [draftTurnLimits, setDraftTurnLimits] = useState<HostTurnLimitsInput | null>(null);
  const [turnLimitsError, setTurnLimitsError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const workspaceDirtyRef = useRef(false);

  const load = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setTurnLimitsError(null);
    try {
      const request = () => actions.teamApi(serverId);
      const [wsResult, limitsResult] = await Promise.allSettled([
        hostWorkspaceSettingsCalls(request).getWorkspaceSettings(),
        hostTurnLimitsCalls(request).getTurnLimits(),
      ]);

      if (wsResult.status === "fulfilled") {
        const ws = wsResult.value;
        const initial = draftFromSettings(ws);
        setFullSettings(ws);
        setSavedWorkspace(initial);
        setDraftWorkspace(draftFromSettings(ws));
        hasLoadedRef.current = true;
      } else {
        setError(errorMessage(wsResult.reason, t("mobile.server.settings.updateFailed")));
      }

      if (limitsResult.status === "fulfilled") {
        const limits = limitsResult.value;
        setTurnLimitsInfo(limits);
        const input: HostTurnLimitsInput = {
          turnLimit: limits.turnLimit,
          agentTaskLimit: limits.agentTaskLimit,
        };
        setSavedTurnLimits(input);
        setDraftTurnLimits({ ...input });
      } else {
        setTurnLimitsError(errorMessage(limitsResult.reason, t("mobile.server.settings.updateFailed")));
      }
    } finally {
      setLoading(false);
    }
  }, [actions, available, errorMessage, serverId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Refresh latest workspace settings when returning from nested screens (e.g. Motion Events)
  // so displayed status stays current without clobbering unsaved draft edits.
  useFocusEffect(
    useCallback(() => {
      if (!available || !hasLoadedRef.current) return;
      let active = true;
      void hostWorkspaceSettingsCalls(() => actions.teamApi(serverId))
        .getWorkspaceSettings()
        .then((ws) => {
          if (!active) return;
          setFullSettings(ws);
          if (!workspaceDirtyRef.current) {
            setSavedWorkspace(draftFromSettings(ws));
            setDraftWorkspace(draftFromSettings(ws));
          }
        })
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }, [actions, available, serverId]),
  );

  const workspaceDirty = useMemo(
    () => Boolean(savedWorkspace && draftWorkspace && !sameWorkspaceDraft(savedWorkspace, draftWorkspace)),
    [draftWorkspace, savedWorkspace],
  );
  workspaceDirtyRef.current = workspaceDirty;

  const turnLimitsDirty = useMemo(
    () => Boolean(savedTurnLimits && draftTurnLimits && !sameTurnLimits(savedTurnLimits, draftTurnLimits)),
    [draftTurnLimits, savedTurnLimits],
  );

  const dirty = workspaceDirty || turnLimitsDirty;
  const gateProviderEmpty = Boolean(draftWorkspace && draftWorkspace.gateProvider.trim() === "");
  const gateModelEmpty = Boolean(draftWorkspace && draftWorkspace.gateModel.trim() === "");
  const gateValid = !gateProviderEmpty && !gateModelEmpty;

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

  const updateWorkspace = (updater: (current: WorkspaceDraft) => WorkspaceDraft) => {
    setDraftWorkspace((current) => (current ? updater(current) : current));
    setError(null);
  };

  async function save(): Promise<void> {
    if (!dirty || !available || !gateValid || pendingRef.current) return;
    pendingRef.current = true;
    setSaving(true);
    setError(null);
    setTurnLimitsError(null);
    const request = () => actions.teamApi(serverId);
    try {
      if (workspaceDirty && draftWorkspace) {
        const effort = draftWorkspace.gateEffort.trim();
        const payload: WorkspaceSettings = {
          gate: {
            provider: draftWorkspace.gateProvider.trim(),
            model: draftWorkspace.gateModel.trim(),
            ...(effort ? { effort } : {}),
            timeoutMs: draftWorkspace.gateTimeoutMs,
          },
          // Omit `defaults.agents`, `handsOffChannelIds`, and `motionEvents` so the host preserves
          // per-agent channel overrides, hands-off channels, and Motion Events rules without stale overwrites.
          defaults: {
            agentAnswerMode: draftWorkspace.agentAnswerMode,
          },
          appearance: { ...draftWorkspace.appearance },
          condense: { ...draftWorkspace.condense },
          learning: { ...draftWorkspace.learning },
        };
        const updated = await hostWorkspaceSettingsCalls(request).setWorkspaceSettings(payload);
        notifyWorkspaceThemeChanged(serverId, updated.appearance?.theme ?? null);
        setFullSettings(updated);
        const refreshed = draftFromSettings(updated);
        setSavedWorkspace(refreshed);
        setDraftWorkspace(draftFromSettings(updated));
      }

      if (turnLimitsDirty && draftTurnLimits) {
        const updatedLimits = await hostTurnLimitsCalls(request).setTurnLimits(draftTurnLimits);
        setTurnLimitsInfo(updatedLimits);
        const nextInput: HostTurnLimitsInput = {
          turnLimit: updatedLimits.turnLimit,
          agentTaskLimit: updatedLimits.agentTaskLimit,
        };
        setSavedTurnLimits(nextInput);
        setDraftTurnLimits({ ...nextInput });
      }

      void haptics.notification("success");
    } catch (caught: unknown) {
      void haptics.notification("error");
      const fallback = t("mobile.server.settings.updateFailed");
      const message = errorMessage(caught, fallback);
      setError(message);
      Alert.alert(fallback, message === fallback ? undefined : message);
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  }

  if (!available) {
    return (
      <SettingsContent>
        <SettingsNote>
          {!online || !isAdmin ? t("mobile.server.unavailable") : t("error.team.workspaceUnsupported")}
        </SettingsNote>
      </SettingsContent>
    );
  }

  if (loading && !draftWorkspace && !draftTurnLimits) {
    return (
      <SettingsContent>
        <SettingsNote>{t("common.loading")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (!draftWorkspace && !draftTurnLimits) {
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

  const themeOptions = WORKSPACE_THEMES.map((value) => ({
    value,
    label: WORKSPACE_THEME_LABELS[value],
  }));

  const faceOptions = WORKSPACE_FACE_DEFAULTS.map((value) => ({
    value,
    label: WORKSPACE_FACE_LABELS[value],
  }));

  const skinOptions = WORKSPACE_SKIN_DEFAULTS.map((value) => ({
    value,
    label: value === "varied" ? t("mobile.agent.appearance.automatic") : format.number(Number(value)),
  }));

  const answerModeOptions = CHANNEL_ANSWER_MODES.map((mode) => ({
    value: mode,
    label: t(ANSWER_MODE_TEXT[mode].label),
  }));

  const effortOptions = [
    { value: "", label: t("mobile.agent.appearance.automatic") },
    ...AGENT_REASONING_EFFORTS.map((effort) => ({ value: effort, label: effort })),
  ];

  const timeoutValues = draftWorkspace
    ? [...new Set([...GATE_TIMEOUT_PRESETS_MS, draftWorkspace.gateTimeoutMs])].sort((a, b) => a - b)
    : [...GATE_TIMEOUT_PRESETS_MS];
  const timeoutOptions = timeoutValues.map((ms) => ({
    value: ms,
    label: t("workspace.duration.seconds", { seconds: Math.round(ms / 100) / 10 }),
  }));

  const condenseWordValues = draftWorkspace
    ? [...new Set([...CONDENSE_WORD_THRESHOLDS, draftWorkspace.condense.words])].sort((a, b) => a - b)
    : [...CONDENSE_WORD_THRESHOLDS];
  const condenseWordOptions = condenseWordValues.map((words) => ({
    value: words,
    label: format.number(words),
  }));

  const memoryIntervalOptions = MEMORY_REVIEW_INTERVALS.map((interval) => ({
    value: interval,
    label: interval === 0 ? t("mobile.server.motion.quietOff") : format.number(interval),
  }));

  const dailyLimitValues = draftWorkspace
    ? [...new Set([...DAILY_REVIEW_LIMIT_PRESETS, draftWorkspace.learning.dailyReviewLimit])].sort((a, b) => a - b)
    : [...DAILY_REVIEW_LIMIT_PRESETS];
  const dailyLimitOptions = dailyLimitValues.map((limit) => ({
    value: limit,
    label: format.number(limit),
  }));

  const currentTurnChoice = draftTurnLimits ? toTurnLimitChoice(draftTurnLimits.turnLimit) : "default";
  const turnLimitOptions = [...new Set([...TURN_LIMIT_PRESETS, currentTurnChoice])].map((choice) => {
    if (choice === "default") {
      const auto = turnLimitsInfo?.automaticTurnLimit ?? null;
      return {
        value: choice,
        label:
          auto === null
            ? t("mobile.server.settings.timezoneAutomatic")
            : `${t("mobile.server.settings.timezoneAutomatic")} (${format.number(auto)})`,
      };
    }
    if (choice === "unlimited") {
      return { value: choice, label: "∞" };
    }
    return { value: choice, label: format.number(Number(choice)) };
  });

  const currentTaskChoice = draftTurnLimits ? toAgentTaskLimitChoice(draftTurnLimits.agentTaskLimit) : "default";
  const agentTaskLimitOptions = [...new Set([...AGENT_TASK_LIMIT_PRESETS, currentTaskChoice])].map((choice) => ({
    value: choice,
    label:
      choice === "default"
        ? t("agentSettings.taskLimit.default", { count: turnLimitsInfo?.defaultAgentTaskLimit ?? 0 })
        : format.number(Number(choice)),
  }));

  const motionEnabled = fullSettings?.motionEvents?.enabled !== false;

  return (
    <SettingsContent>
      <SheetSaveAction dirty={dirty} canSave={available && gateValid} pending={saving} onSave={() => void save()} />

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      {draftWorkspace ? (
        <>
          <SettingsSection title={t("mobile.settings.appearance.title")}>
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.appearance.theme}
                  options={themeOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("mobile.settings.appearance.theme")}
                  onChange={(next: WorkspaceTheme) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({
                      ...current,
                      appearance: { ...current.appearance, theme: next },
                    }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("mobile.settings.appearance.theme")}</Typography.Paragraph>
            </SettingsRow>

            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.appearance.faces}
                  options={faceOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("agentSettings.face.family")}
                  onChange={(next: WorkspaceFaceDefault) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({
                      ...current,
                      appearance: { ...current.appearance, faces: next },
                    }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("agentSettings.face.family")}</Typography.Paragraph>
            </SettingsRow>

            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.appearance.skin}
                  options={skinOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("agentSettings.face.skin")}
                  onChange={(next: WorkspaceSkinDefault) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({
                      ...current,
                      appearance: { ...current.appearance, skin: next },
                    }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("agentSettings.face.skin")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title={t("mobile.settings.conversations.title")}
            footer={t(ANSWER_MODE_TEXT[draftWorkspace.agentAnswerMode].hint)}
          >
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.agentAnswerMode}
                  options={answerModeOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("agentSettings.channels.answerMode")}
                  onChange={(next: ChannelAnswerMode) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({ ...current, agentAnswerMode: next }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("agentSettings.channels.answerMode")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title={t("workspace.loops.editor.gate")}>
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.gateEffort}
                  options={effortOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("agentSettings.runtime.reasoning")}
                  onChange={(next: string) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({ ...current, gateEffort: next }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("agentSettings.runtime.reasoning")}</Typography.Paragraph>
            </SettingsRow>

            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.gateTimeoutMs}
                  options={timeoutOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("workspace.app.gate.title")}
                  onChange={(next: number) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({ ...current, gateTimeoutMs: next }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("workspace.app.gate.title")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          <SheetFormField
            label={t("mobile.server.route.provider")}
            isRequired
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            value={draftWorkspace.gateProvider}
            hint={gateProviderEmpty ? t("agentSettings.eventCheck.required") : undefined}
            onChangeText={(value) => updateWorkspace((current) => ({ ...current, gateProvider: value }))}
          />

          <SheetFormField
            label={t("agentSettings.runtime.model")}
            isRequired
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            value={draftWorkspace.gateModel}
            hint={gateModelEmpty ? t("agentSettings.eventCheck.required") : undefined}
            onChangeText={(value) => updateWorkspace((current) => ({ ...current, gateModel: value }))}
          />

          <SettingsSection footer={t("workspace.message.condensedHint")}>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={draftWorkspace.condense.enabled}
                disabled={saving}
                label={t("workspace.message.condensed")}
                dark={dark}
                onValueChange={(next) => {
                  void haptics.selection();
                  updateWorkspace((current) => ({
                    ...current,
                    condense: { ...current.condense, enabled: next },
                  }));
                }}
              />
            </SettingsRow>

            {draftWorkspace.condense.enabled ? (
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftWorkspace.condense.words}
                    options={condenseWordOptions}
                    enabled={!saving}
                    dark={dark}
                    label={t("workspace.message.showCondensed")}
                    onChange={(next: number) => {
                      void haptics.selection();
                      updateWorkspace((current) => ({
                        ...current,
                        condense: { ...current.condense, words: next },
                      }));
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("workspace.message.showCondensed")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>

          <SettingsSection title={t("workspace.today.learning")} footer={t("efficiency.learning.hint")}>
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.learning.memoryReviewTurns}
                  options={memoryIntervalOptions}
                  enabled={!saving}
                  dark={dark}
                  label={t("efficiency.learning.dreaming")}
                  onChange={(next: MemoryReviewInterval) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({
                      ...current,
                      learning: { ...current.learning, memoryReviewTurns: next },
                    }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("efficiency.learning.dreaming")}</Typography.Paragraph>
            </SettingsRow>

            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={draftWorkspace.learning.skillLearning === "automatic"}
                disabled={saving || draftWorkspace.learning.memoryReviewTurns === 0}
                label={t("efficiency.learning.taskLearning")}
                dark={dark}
                onValueChange={(next) => {
                  void haptics.selection();
                  updateWorkspace((current) => ({
                    ...current,
                    learning: { ...current.learning, skillLearning: next ? "automatic" : "off" },
                  }));
                }}
              />
            </SettingsRow>

            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker
                  value={draftWorkspace.learning.dailyReviewLimit}
                  options={dailyLimitOptions}
                  enabled={!saving && draftWorkspace.learning.memoryReviewTurns !== 0}
                  dark={dark}
                  label={t("mobile.server.planLimits.window.daily")}
                  onChange={(next: number) => {
                    void haptics.selection();
                    updateWorkspace((current) => ({
                      ...current,
                      learning: { ...current.learning, dailyReviewLimit: next },
                    }));
                  }}
                />
              }
            >
              <Typography.Paragraph>{t("mobile.server.planLimits.window.daily")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title={t("mobile.server.motion.section")} footer={t("mobile.server.motion.description")}>
            <SettingsRow
              trailing={
                <TrailingValue
                  value={motionEnabled ? t("mobile.server.mcp.enabled") : t("mobile.server.mcp.disabled")}
                />
              }
              onPress={() => router.push({ pathname: "/server-motion-events", params: { serverId } })}
            >
              <Typography.Paragraph>{t("mobile.server.motion.enabled")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </>
      ) : null}

      {draftTurnLimits ? (
        <SettingsSection
          title={t("mobile.server.planLimits.window.limit")}
          footer={turnLimitsError ?? t("agentSettings.runtime.taskLimitDescription")}
        >
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker
                value={currentTurnChoice}
                options={turnLimitOptions}
                enabled={!saving}
                dark={dark}
                label={t("agentSettings.runtime.taskLimitLabel")}
                onChange={(next: string) => {
                  void haptics.selection();
                  setDraftTurnLimits((current) =>
                    current ? { ...current, turnLimit: fromTurnLimitChoice(next) } : current,
                  );
                  setError(null);
                }}
              />
            }
          >
            <Typography.Paragraph>{t("agentSettings.runtime.taskLimitLabel")}</Typography.Paragraph>
          </SettingsRow>

          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker
                value={currentTaskChoice}
                options={agentTaskLimitOptions}
                enabled={!saving}
                dark={dark}
                label={t("agentSettings.runtime.taskLimit")}
                onChange={(next: string) => {
                  void haptics.selection();
                  setDraftTurnLimits((current) =>
                    current ? { ...current, agentTaskLimit: fromAgentTaskLimitChoice(next) } : current,
                  );
                  setError(null);
                }}
              />
            }
          >
            <Typography.Paragraph>{t("agentSettings.runtime.taskLimit")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : turnLimitsError ? (
        <SettingsSection title={t("mobile.server.planLimits.window.limit")} footer={turnLimitsError}>
          <SettingsRow disclosure={false} onPress={() => void load()}>
            <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}
