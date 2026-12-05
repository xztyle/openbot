import {
  AGENT_ROLE_LIMIT,
  type AgentModelPolicy,
  type PerformanceGrade,
  type PerformanceReview,
} from "@openbot/contracts/agent-efficiency";
import { agentManagerRefusal, agentManagers } from "@openbot/contracts/agent-org";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_BACKUP_MODEL_LIMIT,
  AGENT_TASK_LIMIT_DEFAULT,
  AGENT_TASK_LIMIT_MAX,
  type AgentBackupModelSettings,
  type AgentBackupModels,
  type AgentBrowserProfile,
  type AgentModelChoice,
  type AgentProviderStatus,
  type AvatarHue,
  agentPermissionLevel,
  type BrowserProfileList,
  CHANNEL_ANSWER_MODES,
  CHANNEL_FOCUS_LIMIT,
  type ChannelAnswerMode,
  canAdministerServer,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  type HostProviderAccounts,
  type ProviderAccountStatus,
  sameAgentModelChoice,
  type UpdateAgentInput,
  type WorkspaceAgentChannelDefaults,
  type WorkspaceSettings,
} from "@openbot/contracts/ipc";
import { AGENT_BACKUP_MODELS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-backup-models-v1";
import { AGENT_TASK_LIMIT_CAPABILITY } from "@openbot/contracts/team-protocol/agent-task-limit-v1";
import { BROWSER_PROFILES_CAPABILITY } from "@openbot/contracts/team-protocol/browser-profiles-v1";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { WORKSPACE_CAPABILITY } from "@openbot/contracts/team-protocol/workspace-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostBrowserProfileCalls } from "@openbot/team-client/browser-profiles-port";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { hostAgentAdminCalls, hostWorkspaceSettingsCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Pencil from "lucide-react-native/icons/pencil";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import {
  AgentAccessFields,
  PERMISSION_LABEL,
  useAgentAdminSettings,
} from "@/features/agents/components/agent-access-fields";
import { AgentAppearancePicker, type AgentFaceChange } from "@/features/agents/components/agent-appearance-picker";
import {
  AgentNewChatSection,
  AgentNoiseRow,
  AgentNotificationsRow,
} from "@/features/agents/components/agent-chat-settings";
import { AgentBusyMessageField, AgentHostPermissionFields } from "@/features/agents/components/agent-host-fields";
import { AgentInformation } from "@/features/agents/components/agent-information";
import { type AgentPhotoDraft, AgentPhotoPicker } from "@/features/agents/components/agent-photo-picker";
import { AgentPublish } from "@/features/agents/components/agent-publish";
import { AgentRuntimeFields, useProviderAccounts } from "@/features/agents/components/agent-runtime-fields";
import { AgentSessionSettingsSection } from "@/features/agents/components/agent-session-settings";
import { AgentSharedTables } from "@/features/agents/components/agent-shared-tables";
import { AgentTasksRow } from "@/features/agents/components/agent-tasks-row";
import { BloubAvatarPreview } from "@/features/agents/components/bloub-avatar";
import { InstructionsLimit, instructionsTooLong } from "@/features/agents/components/instructions-limit";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { agentSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  type MobileServer,
  useMobileWorkspace,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type AgentEdits = Pick<
  UpdateAgentInput,
  | "name"
  | "title"
  | "description"
  | "playbookRole"
  | "avatarSeed"
  | "avatarHue"
  | "faceStyle"
  | "faceSeed"
  | "faceSkin"
  | "provider"
  | "model"
  | "reasoningEffort"
>;

const GRADE_LABEL = {
  great: "efficiency.review.grade.great",
  good: "efficiency.review.grade.good",
  watch: "efficiency.review.grade.watch",
  poor: "efficiency.review.grade.poor",
} as const satisfies Record<PerformanceGrade, MobileTextKey>;

const ANSWER_MODE_LABEL = {
  mention: "workspace.answerMode.mention",
  always: "workspace.answerMode.always",
  "always-no-gate": "workspace.answerMode.alwaysNoGate",
  lead: "workspace.answerMode.lead",
} as const satisfies Record<ChannelAnswerMode, MobileTextKey>;

const WORKSPACE_DEFAULT_MODE = "workspace-default";
type ChannelModeChoice = ChannelAnswerMode | typeof WORKSPACE_DEFAULT_MODE;

function withAgentChannelDefaults(
  settings: WorkspaceSettings,
  agentId: string,
  change: WorkspaceAgentChannelDefaults,
): WorkspaceSettings {
  const next: WorkspaceAgentChannelDefaults = { ...settings.defaults.agents?.[agentId], ...change };
  const entry: WorkspaceAgentChannelDefaults = {
    ...(next.answerMode === undefined ? {} : { answerMode: next.answerMode }),
    ...(next.focus === undefined || !next.focus.trim() ? {} : { focus: next.focus.trim() }),
    ...(next.shareMainChat ? { shareMainChat: true } : {}),
  };
  const rest = Object.fromEntries(Object.entries(settings.defaults.agents ?? {}).filter(([id]) => id !== agentId));
  return {
    ...settings,
    defaults: {
      ...settings.defaults,
      agents: Object.keys(entry).length > 0 ? { ...rest, [agentId]: entry } : rest,
    },
  };
}

function browserProfileKey(profile: AgentBrowserProfile): string {
  return profile.kind === "profile" ? `profile:${profile.profileId}` : profile.kind;
}

function parseBrowserProfileKey(key: string): AgentBrowserProfile {
  if (key === "shared") return { kind: "shared" };
  if (key === "agent") return { kind: "agent" };
  return { kind: "profile", profileId: key.replace(/^profile:/, "") };
}

type AgentPage =
  | "info"
  | "appearance"
  | "usage"
  | "memories"
  | "skills"
  | "files"
  | "routines"
  | "eventChecks"
  | "tables"
  | "publish"
  | "runtime"
  | "permissions"
  | "advanced"
  | "memory"
  | "routine";

export function EditAgentScreen({ page = "info" }: { page?: AgentPage }) {
  const { t } = useText();
  const { agentId, serverId } = useLocalSearchParams<{ agentId: string; serverId?: string }>();
  const workspace = useMobileWorkspace();
  const [hostId] = useState(serverId ?? workspace.activeServer.id);
  const agent = workspace.agents.find((candidate) => candidate.id === agentId && candidate.serverId === hostId);
  const host = workspace.servers.find((candidate) => candidate.id === hostId);
  // Keep the mounted form and its edits if the agent disappears during a reconnect or deletion.
  const lastAgent = useRef(agent);
  if (agent) lastAgent.current = agent;
  const displayed = agent ?? lastAgent.current;
  if (displayed) {
    return <AgentForm agent={displayed} host={host} available={Boolean(agent && showsOnline(host))} page={page} />;
  }
  return (
    <SheetScrollView className="bg-sheet" contentContainerClassName="p-5 pb-safe-offset-5">
      <Typography.Paragraph>
        {t(host?.initialConnectionPending ? "mobile.agent.edit.loading" : "mobile.agent.edit.gone")}
      </Typography.Paragraph>
    </SheetScrollView>
  );
}

function AgentForm({
  agent,
  host,
  available,
  page,
}: {
  agent: MobileAgent;
  host: MobileServer | undefined;
  available: boolean;
  page: AgentPage;
}) {
  const { t, errorMessage } = useText();
  const {
    updateAgent,
    setAgentAvatar,
    canManageEventChecks,
    canManageSharedTables,
    canPublishAgent,
    canStartNewChat,
    canManageAgentAccess,
    canManageAgentHostSettings,
    isForkHost,
    setAgentProviderAccount,
  } = useMobileWorkspace();
  const queryClient = useQueryClient();
  // The Permissions row shows the access, as on desktop. Its page reads the same host answer.
  const { settings: adminSettings } = useAgentAdminSettings(agent, host, available && page === "info");
  const showPermissions = canManageAgentAccess(agent.serverId) || canManageAgentHostSettings(agent.serverId);
  const showNotifications = agent.notifications !== undefined;
  const showAgentNoise = isForkHost(agent.serverId);
  const isAdmin = Boolean(host && canAdministerServer(host.role));
  const showAdvanced =
    Boolean(agent.workspacePath) || canStartNewChat(agent.serverId) || canManageAgentHostSettings(agent.serverId);
  const [edits, setEdits] = useState<AgentEdits>({});
  const foreground = useThemeColor("foreground");
  const [photo, setPhoto] = useState<AgentPhotoDraft | null | undefined>();
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [channelFocusDirty, setChannelFocusDirty] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!savedNote) return;
    const timer = setTimeout(() => setSavedNote(false), 4_000);
    return () => clearTimeout(timer);
  }, [savedNote]);
  // The account is not in the agent summary. Only an owner or admin of a host with
  // `provider-accounts-v1` reads it.
  const { queryKey: accountsKey, accounts: hostAccounts } = useProviderAccounts(agent, available && page === "runtime");
  const [account, setAccount] = useState<string | undefined>();
  const provider = edits.provider ?? agent.provider;
  const providerAccounts = hostAccounts?.providers.find((entry) => entry.provider === provider)?.accounts ?? [];
  // A provider change returns the agent to the new provider's own sign-in.
  const savedAccount =
    provider === agent.provider
      ? (hostAccounts?.agents.find((entry) => entry.agentId === agent.id)?.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID)
      : DEFAULT_PROVIDER_ACCOUNT_ID;
  const accountChanged = account !== undefined && account !== savedAccount;
  const name = edits.name ?? agent.name;
  const title = edits.title ?? agent.title;
  const description = edits.description ?? agent.description;
  const playbookRole = edits.playbookRole !== undefined ? (edits.playbookRole ?? "") : (agent.playbookRole ?? "");
  const avatarSeed = edits.avatarSeed ?? agent.avatarSeed;
  const avatarHue = edits.avatarHue === undefined ? agent.avatarHue : edits.avatarHue;
  const faceStyle = edits.faceStyle === undefined ? (agent.faceStyle ?? null) : edits.faceStyle;
  const faceSeed = edits.faceSeed === undefined ? (agent.faceSeed ?? null) : edits.faceSeed;
  const faceSkin = edits.faceSkin === undefined ? (agent.faceSkin ?? null) : edits.faceSkin;
  const photoChanged = photo !== undefined && (photo !== null || Boolean(agent.avatarUrl));
  const dirty =
    photoChanged ||
    name.trim() !== agent.name ||
    title.trim() !== agent.title ||
    description.trim() !== agent.description ||
    playbookRole.trim() !== (agent.playbookRole ?? "") ||
    avatarSeed !== agent.avatarSeed ||
    avatarHue !== agent.avatarHue ||
    faceStyle !== (agent.faceStyle ?? null) ||
    faceSeed !== (agent.faceSeed ?? null) ||
    faceSkin !== (agent.faceSkin ?? null) ||
    (edits.provider !== undefined && edits.provider !== agent.provider) ||
    (edits.model !== undefined && edits.model !== agent.model) ||
    (edits.reasoningEffort !== undefined && edits.reasoningEffort !== agent.reasoningEffort) ||
    accountChanged;
  const valid =
    page !== "info" ||
    (Boolean(name.trim()) &&
      name.length <= INPUT_LIMITS.agentName &&
      title.length <= INPUT_LIMITS.agentTitle &&
      playbookRole.length <= AGENT_ROLE_LIMIT &&
      !instructionsTooLong(description));

  // Discard turns prevention off before it repeats the action, so the hook does not warn.
  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && (dirty || channelFocusDirty || saving || pickingPhoto), ({ repeat }) => {
    if (pending.current || pickingPhoto) return;
    Alert.alert(t("mobile.agent.discard.title"), t("mobile.agent.discard.body"), [
      { text: t("mobile.agent.discard.keepEditing"), style: "cancel" },
      {
        text: t("mobile.agent.discard.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  function change(value: AgentEdits) {
    setEdits((current) => ({ ...current, ...value }));
    setError(null);
    setSavedNote(false);
  }
  // Stable handlers let the memoized face and color choices skip unrelated renders.
  const changeAvatarSeed = useCallback((avatarSeed: string) => {
    setEdits((current) => ({ ...current, avatarSeed }));
    setError(null);
    setSavedNote(false);
  }, []);
  const changeAvatarHue = useCallback((avatarHue: AvatarHue | null) => {
    setEdits((current) => ({ ...current, avatarHue }));
    setError(null);
    setSavedNote(false);
  }, []);
  const changeFace = useCallback((change: AgentFaceChange) => {
    setEdits((current) => ({ ...current, ...change }));
    setError(null);
    setSavedNote(false);
  }, []);
  const hasPhoto = photo === undefined ? Boolean(agent.avatarUrl) : Boolean(photo);
  const photoField = useMemo(
    () => (
      <AgentPhotoPicker
        hasPhoto={hasPhoto}
        cropRoute={{
          pathname: "/agent-info/[agentId]/crop-photo",
          params: { agentId: agent.id, serverId: agent.serverId },
        }}
        disabled={saving || pickingPhoto}
        onChange={(value) => {
          setPhoto(value);
          setError(null);
          setSavedNote(false);
        }}
        onBusyChange={setPickingPhoto}
      />
    ),
    [hasPhoto, agent.id, agent.serverId, saving, pickingPhoto],
  );

  async function submit(): Promise<void> {
    if (!valid || !dirty || !available || pickingPhoto || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    setSavedNote(false);
    try {
      if (Object.keys(edits).length > 0)
        await updateAgent(
          {
            agentId: agent.id,
            ...(edits.name === undefined ? {} : { name: name.trim() }),
            ...(edits.title === undefined ? {} : { title: title.trim() }),
            ...(edits.description === undefined ? {} : { description: description.trim() }),
            ...(edits.playbookRole === undefined ? {} : { playbookRole: playbookRole.trim() || null }),
            ...(edits.avatarSeed === undefined ? {} : { avatarSeed }),
            ...(edits.avatarHue === undefined ? {} : { avatarHue }),
            ...(edits.faceStyle === undefined ? {} : { faceStyle: edits.faceStyle }),
            ...(edits.faceSeed === undefined ? {} : { faceSeed: edits.faceSeed }),
            ...(edits.faceSkin === undefined ? {} : { faceSkin: edits.faceSkin }),
            ...(edits.provider === undefined ? {} : { provider: edits.provider }),
            ...(edits.model === undefined ? {} : { model: edits.model }),
            ...(edits.reasoningEffort === undefined ? {} : { reasoningEffort: edits.reasoningEffort }),
          },
          agent.serverId,
        );
      setEdits({});
      if (accountChanged || (edits.provider !== undefined && edits.provider !== agent.provider)) {
        const accountId = account === undefined || account === DEFAULT_PROVIDER_ACCOUNT_ID ? null : account;
        if (accountChanged) await setAgentProviderAccount({ agentId: agent.id, accountId }, agent.serverId);
        setAccount(undefined);
        queryClient.setQueryData<HostProviderAccounts | null>(accountsKey, (current) =>
          current
            ? {
                ...current,
                agents: [
                  ...current.agents.filter((entry) => entry.agentId !== agent.id),
                  ...(accountId ? [{ agentId: agent.id, accountId }] : []),
                ],
              }
            : current,
        );
      }
      if (photoChanged) {
        await setAgentAvatar(agent.id, photo ?? null, agent.serverId);
        setPhoto(undefined);
      }
      setSavedNote(true);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("mobile.agent.edit.failed")));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName={page === "info" ? "gap-5 px-5 pb-safe-offset-5" : "gap-5 px-5 pb-safe-offset-5 pt-5"}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {page === "info" ? (
        <>
          <View className="gap-6">
            <Pressable
              className="self-center"
              accessibilityRole="button"
              accessibilityLabel={t("mobile.agent.edit.appearance")}
              onPress={() => {
                void haptics.impact("soft");
                router.push({
                  pathname: "/agent-info/[agentId]/appearance",
                  params: { agentId: agent.id, serverId: agent.serverId },
                });
              }}
            >
              <BloubAvatarPreview
                agentId={agent.id}
                serverId={agent.serverId}
                seed={avatarSeed}
                hue={avatarHue}
                name={name}
                title={title}
                faceStyle={faceStyle}
                faceSeed={faceSeed}
                faceSkin={faceSkin}
                size={112}
              />
              {/* A photo fills the circle; the generated avatar leaves space around its shape. */}
              <View
                className={`absolute size-9 items-center justify-center rounded-full border-4 border-sheet bg-grouped ${agent.avatarUrl ? "right-0 bottom-0" : "right-3 bottom-3"}`}
              >
                <Pencil color={foreground} size={14} />
              </View>
            </Pressable>
            <SheetFormField
              label={t("mobile.agent.form.name")}
              appearance="soft"
              autoCapitalize="words"
              maxLength={INPUT_LIMITS.agentName}
              value={name}
              editable={!saving}
              onChangeText={(value) => change({ name: value })}
            />
          </View>
          <SheetFormField
            label={t("mobile.agent.edit.title")}
            appearance="soft"
            placeholder={t("mobile.agent.edit.titlePlaceholder")}
            maxLength={INPUT_LIMITS.agentTitle}
            value={title}
            editable={!saving}
            onChangeText={(value) => change({ title: value })}
          />
          {showAgentNoise ? (
            <SheetFormField
              label={t("efficiency.role.label")}
              appearance="soft"
              placeholder={t("efficiency.role.placeholderNone")}
              hint={t("efficiency.role.hint")}
              maxLength={AGENT_ROLE_LIMIT}
              value={playbookRole}
              editable={!saving}
              onChangeText={(value) => change({ playbookRole: value })}
            />
          ) : null}
          <SheetFormField
            label={t("mobile.agent.edit.instructions")}
            appearance="soft"
            placeholder={t("mobile.agent.edit.instructionsPlaceholder")}
            multiline
            value={description}
            editable={!saving}
            onChangeText={(value) => change({ description: value })}
          />
          <InstructionsLimit text={description} />
        </>
      ) : null}
      {page === "appearance" ? (
        <AgentAppearancePicker
          agentId={agent.id}
          serverId={agent.serverId}
          imageUrl={photo === undefined ? undefined : (photo?.uri ?? null)}
          seed={avatarSeed}
          hue={avatarHue}
          name={name}
          title={title}
          nameField={null}
          showFaces={!hasPhoto}
          photoField={photoField}
          disabled={saving || pickingPhoto}
          onSeedChange={changeAvatarSeed}
          onHueChange={changeAvatarHue}
          faceStyle={showAgentNoise ? faceStyle : undefined}
          faceSeed={showAgentNoise ? faceSeed : undefined}
          faceSkin={showAgentNoise ? faceSkin : undefined}
          onFaceChange={showAgentNoise ? changeFace : undefined}
        />
      ) : null}
      {page === "runtime" ? (
        <AgentRuntimeFields
          serverId={agent.serverId}
          available={available}
          saving={saving}
          provider={provider}
          foreignProvider={edits.provider === undefined ? agent.foreignProvider : undefined}
          model={edits.model ?? agent.model}
          reasoningEffort={edits.reasoningEffort ?? agent.reasoningEffort}
          accounts={providerAccounts}
          accountId={account ?? savedAccount}
          onChange={(value) => {
            change(value);
            // An account belongs to one provider.
            if (value.provider !== undefined) setAccount(undefined);
          }}
          onAccountChange={(value) => {
            setAccount(value);
            setError(null);
            setSavedNote(false);
          }}
        />
      ) : null}
      {page === "permissions" ? (
        <>
          <AgentAccessFields agent={agent} server={host} available={available} />
          <AgentHostPermissionFields agent={agent} server={host} available={available} />
        </>
      ) : null}
      {page === "advanced" ? (
        <>
          <AgentBusyMessageField agent={agent} server={host} available={available} />
          {agent.workspacePath ? (
            <SettingsSection title={t("mobile.agent.workspace.title")} footer={t("mobile.agent.workspace.footer")}>
              <SettingsRow>
                <Typography.Paragraph selectable type="body-sm">
                  {agent.workspacePath}
                </Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}
          {canStartNewChat(agent.serverId) ? <AgentNewChatSection agent={agent} available={available} /> : null}
        </>
      ) : null}
      {page === "tables" ? <AgentSharedTables agent={agent} available={available} /> : null}
      {page === "publish" ? <AgentPublish agent={agent} available={available} /> : null}
      {page === "usage" ||
      page === "memories" ||
      page === "skills" ||
      page === "files" ||
      page === "routines" ||
      page === "eventChecks" ||
      page === "memory" ||
      page === "routine" ? (
        <AgentInformation agent={agent} available={available} section={page} />
      ) : null}
      {!available ? <Typography.Paragraph>{t("mobile.agent.edit.unavailable")}</Typography.Paragraph> : null}
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
      {savedNote && !error ? (
        <Typography.Paragraph
          accessibilityLiveRegion="polite"
          className="text-grouped-secondary"
          style={typeScale.caption}
        >
          {t("agentSettings.trust.saved")}
        </Typography.Paragraph>
      ) : null}
      {page === "info" || page === "appearance" || page === "runtime" ? (
        <SheetSaveAction
          dirty={dirty}
          canSave={valid && available}
          pending={saving || pickingPhoto}
          onSave={() => void submit()}
        />
      ) : null}
      {/* The groups and their order follow the desktop agent settings. */}
      {page === "info" ? (
        <>
          <SettingsSection title={t("mobile.agent.groups.brain")}>
            <SettingsRow
              supportingText={agent.model}
              onPress={() =>
                router.push({
                  pathname: "/agent-info/[agentId]/runtime",
                  params: { agentId: agent.id, serverId: agent.serverId },
                })
              }
            >
              <Typography.Paragraph>{t("mobile.agent.runtime.model")}</Typography.Paragraph>
            </SettingsRow>
            {showAgentNoise ? <AgentModelPolicyRow agent={agent} available={available} /> : null}
            {showAgentNoise && host && canAdministerServer(host.role) ? (
              <AgentBackupModelsRow agent={agent} available={available} />
            ) : null}
          </SettingsSection>
          {showAgentNoise ? <AgentWhereSection agent={agent} available={available} /> : null}
          {showAgentNoise && host && canAdministerServer(host.role) ? (
            <AgentChannelDefaultsSection
              key={`${agent.serverId}:${agent.id}`}
              agent={agent}
              available={available}
              onFocusDirtyChange={setChannelFocusDirty}
            />
          ) : null}
          <SettingsSection title={t("mobile.agent.groups.knows")}>
            <SettingsRow
              onPress={() =>
                router.push({
                  pathname: "/agent-info/[agentId]/memories",
                  params: { agentId: agent.id, serverId: agent.serverId },
                })
              }
            >
              <Typography.Paragraph>{t("mobile.agent.info.memories.title")}</Typography.Paragraph>
            </SettingsRow>
            {showAgentNoise && host && canAdministerServer(host.role) ? (
              <AgentMemoryTidyRow agent={agent} available={available} />
            ) : null}
            <SettingsRow
              onPress={() =>
                router.push({
                  pathname: "/agent-info/[agentId]/skills",
                  params: { agentId: agent.id, serverId: agent.serverId },
                })
              }
            >
              <Typography.Paragraph>{t("mobile.agent.info.skills.title")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              onPress={() =>
                router.push({
                  pathname: "/agent-info/[agentId]/files",
                  params: { agentId: agent.id, serverId: agent.serverId },
                })
              }
            >
              <Typography.Paragraph>{t("mobile.agent.info.files.title")}</Typography.Paragraph>
            </SettingsRow>
            {canManageSharedTables(agent.serverId) ? (
              <SettingsRow
                onPress={() =>
                  router.push({
                    pathname: "/agent-info/[agentId]/tables",
                    params: { agentId: agent.id, serverId: agent.serverId },
                  })
                }
              >
                <Typography.Paragraph>{t("mobile.agent.tables.title")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
          <SettingsSection title={t("mobile.agent.groups.does")}>
            <AgentTasksRow agent={agent} />
            <SettingsRow
              onPress={() =>
                router.push({
                  pathname: "/agent-info/[agentId]/routines",
                  params: { agentId: agent.id, serverId: agent.serverId },
                })
              }
            >
              <Typography.Paragraph>{t("mobile.agent.info.routines.title")}</Typography.Paragraph>
            </SettingsRow>
            {canManageEventChecks(agent.serverId) ? (
              <SettingsRow
                onPress={() =>
                  router.push({
                    pathname: "/agent-info/[agentId]/event-checks",
                    params: { agentId: agent.id, serverId: agent.serverId },
                  })
                }
              >
                <Typography.Paragraph>{t("mobile.agent.info.eventChecks.title")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow
              onPress={() =>
                router.push({
                  pathname: "/agent-info/[agentId]/usage",
                  params: { agentId: agent.id, serverId: agent.serverId },
                })
              }
            >
              <Typography.Paragraph>{t("mobile.agent.info.usage.title")}</Typography.Paragraph>
            </SettingsRow>
            {canPublishAgent(agent.serverId) ? (
              <SettingsRow
                onPress={() =>
                  router.push({
                    pathname: "/agent-info/[agentId]/publish",
                    params: { agentId: agent.id, serverId: agent.serverId },
                  })
                }
              >
                <Typography.Paragraph>{t("mobile.agent.publish.title")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
          {showAgentNoise && host && canAdministerServer(host.role) ? (
            <AgentPerformanceReviewSection key={`${agent.serverId}:${agent.id}`} agent={agent} available={available} />
          ) : null}
          {showAgentNoise ? <AgentStatusAndWorkSection agent={agent} host={host} available={available} /> : null}
          {host && canAdministerServer(host.role) ? (
            <AgentSessionSettingsSection key={`${agent.serverId}:${agent.id}`} agent={agent} available={available} />
          ) : null}
          {showPermissions || showNotifications || showAgentNoise || showAdvanced ? (
            <SettingsSection
              title={t("mobile.agent.groups.rules")}
              footer={showNotifications ? t("mobile.agent.notifications.footer") : undefined}
            >
              {showPermissions ? (
                <SettingsRow
                  supportingText={adminSettings ? t(PERMISSION_LABEL[agentPermissionLevel(adminSettings)]) : undefined}
                  onPress={() =>
                    router.push({
                      pathname: "/agent-info/[agentId]/permissions",
                      params: { agentId: agent.id, serverId: agent.serverId },
                    })
                  }
                >
                  <Typography.Paragraph>{t("mobile.agent.permissions.title")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
              {showNotifications ? <AgentNotificationsRow agent={agent} available={available} /> : null}
              {showAgentNoise ? <AgentNoiseRow agent={agent} available={available} /> : null}
              {showAgentNoise && isAdmin ? (
                <SettingsRow
                  supportingText={t("agentSettings.group.historyDescription")}
                  onPress={() =>
                    router.push({
                      pathname: "/agent-info/[agentId]/history",
                      params: { agentId: agent.id, serverId: agent.serverId },
                    })
                  }
                >
                  <Typography.Paragraph>{t("efficiency.history.title")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
              {showAgentNoise && isAdmin ? (
                <SettingsRow
                  supportingText={t("efficiency.learning.forgetHint")}
                  onPress={() =>
                    router.push({
                      pathname: "/agent-info/[agentId]/history",
                      params: { agentId: agent.id, serverId: agent.serverId },
                    })
                  }
                >
                  <Typography.Paragraph>{t("efficiency.learning.forget")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
              {showAdvanced ? (
                <SettingsRow
                  onPress={() =>
                    router.push({
                      pathname: "/agent-info/[agentId]/advanced",
                      params: { agentId: agent.id, serverId: agent.serverId },
                    })
                  }
                >
                  <Typography.Paragraph>{t("mobile.agent.advanced.title")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          ) : null}
        </>
      ) : null}
    </SheetScrollView>
  );
}

/** Fixed vs Automatic model policy row under Brain. */
function AgentModelPolicyRow({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const { updateAgent } = useMobileWorkspace();
  const [pending, setPending] = useState<AgentModelPolicy | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value: AgentModelPolicy = pending ?? agent.modelPolicy ?? "fixed";

  useEffect(() => {
    if (!savedNote) return;
    const timer = setTimeout(() => setSavedNote(false), 4_000);
    return () => clearTimeout(timer);
  }, [savedNote]);

  async function save(next: AgentModelPolicy) {
    if (next === value || !available || pending !== null) return;
    void haptics.selection();
    setPending(next);
    setSavedNote(false);
    setError(null);
    try {
      await updateAgent({ agentId: agent.id, modelPolicy: next }, agent.serverId);
      setSavedNote(true);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.saveFailed")));
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <SettingsRow
        disclosure={false}
        supportingText={t("efficiency.policy.hint")}
        trailing={
          pending !== null ? (
            <Spinner size="sm" />
          ) : (
            <SettingsPicker<AgentModelPolicy>
              value={value}
              options={[
                { value: "fixed", label: t("efficiency.policy.fixed") },
                { value: "auto", label: t("efficiency.policy.auto") },
              ]}
              enabled={available && pending === null}
              dark={isDarkTheme(theme)}
              label={t("efficiency.policy.label")}
              onChange={(next) => void save(next)}
            />
          )
        }
      >
        <Typography.Paragraph>{t("efficiency.policy.label")}</Typography.Paragraph>
      </SettingsRow>
      {savedNote && !error ? <SettingsNote>{t("agentSettings.trust.saved")}</SettingsNote> : null}
      {error ? (
        <View className="px-4 pb-3">
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        </View>
      ) : null}
    </>
  );
}

/** Backup models & failover modal row under Brain. */
function AgentBackupModelsRow({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const { theme } = useUniwind();
  const muted = String(useThemeColor("muted"));
  const foreground = String(useThemeColor("foreground"));
  const { teamApi, hasServerCapability, loadAgentModels, canManageProviders, providerAdmin } = useMobileWorkspace();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const supported = hasServerCapability(agent.serverId, AGENT_BACKUP_MODELS_CAPABILITY);
  const canReadProviders = canManageProviders(agent.serverId);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingModelKey, setAddingModelKey] = useState("");

  useEffect(() => {
    if (!savedNote) return;
    const timer = setTimeout(() => setSavedNote(false), 4_000);
    return () => clearTimeout(timer);
  }, [savedNote]);

  const adminCalls = useMemo(() => hostAgentAdminCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);
  const queryKey = queryKeys.agentRecord(queryScope, agent.serverId, agent.id, "backup-models");
  const backupQuery = useQuery({
    queryKey,
    queryFn: () => adminCalls.getAgentBackupModels(agent.id),
    enabled: available && supported,
    retry: false,
    staleTime: 0,
  });
  const modelsQuery = useQuery({
    queryKey: queryKeys.agentModels(queryScope, agent.serverId),
    queryFn: () => loadAgentModels(agent.serverId),
    enabled: available && open && supported,
    retry: false,
  });
  const providerStatusQuery = useQuery({
    queryKey: queryKeys.providerStatus(queryScope, agent.serverId),
    queryFn: () => providerAdmin(agent.serverId).readStatus(),
    enabled: available && open && supported && canReadProviders,
    retry: false,
    staleTime: 0,
  });
  const { accounts: hostAccounts } = useProviderAccounts(agent, available && open && supported);

  if (!supported) return null;

  const current: AgentBackupModels = backupQuery.data?.backupModels ?? { automatic: false, order: [] };
  const modeLabel = t(
    current.automatic ? "agentSettings.backupModels.valueAutomatic" : "agentSettings.backupModels.valueAsk",
  );
  const summary =
    current.order.length > 0
      ? t("agentSettings.backupModels.valueCount", { mode: modeLabel, count: current.order.length })
      : modeLabel;

  async function save(next: AgentBackupModels | null) {
    if (!available || saving) return;
    const bounded = next ? { automatic: next.automatic, order: next.order.slice(0, AGENT_BACKUP_MODEL_LIMIT) } : null;
    setSaving(true);
    setSavedNote(false);
    setError(null);
    const previous = backupQuery.data;
    queryClient.setQueryData<AgentBackupModelSettings>(queryKey, {
      backupModels: bounded,
      usageLimitReturn: previous?.usageLimitReturn ?? null,
    });
    try {
      const saved = await adminCalls.updateAgentBackupModels({ agentId: agent.id, backupModels: bounded });
      queryClient.setQueryData(queryKey, saved);
      setSavedNote(true);
      void haptics.notification("success");
    } catch (cause) {
      if (previous !== undefined) queryClient.setQueryData(queryKey, previous);
      else queryClient.removeQueries({ queryKey, exact: true });
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  const providers: readonly AgentProviderStatus[] | undefined = providerStatusQuery.data?.providers;
  const models = modelsQuery.data;
  const availabilityLoading = modelsQuery.isPending || (canReadProviders && providerStatusQuery.isPending);

  const ownAccountId =
    hostAccounts?.agents.find((entry) => entry.agentId === agent.id)?.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  const ownChoice: AgentModelChoice | null =
    agent.provider && agent.model
      ? {
          provider: agent.provider,
          model: agent.model,
          ...(ownAccountId === DEFAULT_PROVIDER_ACCOUNT_ID ? {} : { providerAccountId: ownAccountId }),
        }
      : null;

  const providerAccountsFor = (
    providerId: AgentModelChoice["provider"],
  ): readonly ProviderAccountStatus[] | undefined =>
    providers?.find((status) => status.id === providerId)?.accounts ??
    hostAccounts?.providers.find((entry) => entry.provider === providerId)?.accounts;

  const formatAccountName = (accounts: readonly ProviderAccountStatus[], accountId: string): string | null => {
    if (accounts.length <= 1) return null;
    const index = accounts.findIndex((entry) => entry.id === accountId);
    const entry = index >= 0 ? accounts[index] : undefined;
    if (!entry) return null;
    return (
      entry.label ||
      entry.email ||
      (entry.id === CLAUDE_API_KEY_ACCOUNT_ID
        ? t("mobile.agent.runtime.accountApiKey")
        : t("mobile.agent.runtime.accountNumbered", { number: index + 1 }))
    );
  };

  const isChoiceUsable = (choice: AgentModelChoice): boolean => {
    if (models && !models.some((option) => option.provider === choice.provider && option.id === choice.model)) {
      return false;
    }
    if (!providers) return true;
    const status = providers.find((entry) => entry.id === choice.provider);
    if (!status || status.off === true || status.state !== "available") return false;
    const accountId = choice.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
    if (status.accounts !== undefined) {
      return status.accounts.some((account) => account.id === accountId && account.state === "connected");
    }
    return accountId === DEFAULT_PROVIDER_ACCOUNT_ID;
  };

  const modelLabel = (choice: AgentModelChoice): string => {
    const base =
      models?.find((option) => option.provider === choice.provider && option.id === choice.model)?.name ?? choice.model;
    const accounts = providerAccountsFor(choice.provider);
    const accountId = choice.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
    const account = accounts ? formatAccountName(accounts, accountId) : null;
    return account ? t("agentSettings.backupModels.withAccount", { model: base, account }) : base;
  };

  const addableOptions: { key: string; choice: AgentModelChoice; label: string }[] = availabilityLoading
    ? []
    : (models ?? []).flatMap((option) => {
        const status = providers?.find((entry) => entry.id === option.provider);
        if (providers) {
          if (!status || status.off === true || status.state !== "available") return [];
        }
        const accounts = status?.accounts;
        const accountIds =
          accounts !== undefined
            ? accounts.filter((account) => account.state === "connected").map((account) => account.id)
            : [DEFAULT_PROVIDER_ACCOUNT_ID];
        return accountIds.flatMap((accountId) => {
          const choice: AgentModelChoice = {
            provider: option.provider,
            model: option.id,
            ...(accountId === DEFAULT_PROVIDER_ACCOUNT_ID ? {} : { providerAccountId: accountId }),
          };
          if (ownChoice && sameAgentModelChoice(ownChoice, choice)) return [];
          if (current.order.some((saved) => sameAgentModelChoice(saved, choice))) return [];
          return [{ key: `${choice.provider}:${accountId}:${choice.model}`, choice, label: modelLabel(choice) }];
        });
      });

  const atLimit = current.order.length >= AGENT_BACKUP_MODEL_LIMIT;
  const selectedAdd = addableOptions.find((option) => option.key === addingModelKey) ?? addableOptions[0];

  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= current.order.length) return;
    const order = [...current.order];
    const moving = order[index];
    const swap = order[target];
    if (!moving || !swap) return;
    order[index] = swap;
    order[target] = moving;
    void save({ ...current, order });
  }

  function remove(choice: AgentModelChoice) {
    const order = current.order.filter((entry) => !sameAgentModelChoice(entry, choice));
    const next: AgentBackupModels | null = !current.automatic && order.length === 0 ? null : { ...current, order };
    void save(next);
  }

  function addSelected() {
    if (!selectedAdd || atLimit) return;
    void save({ ...current, order: [...current.order, selectedAdd.choice].slice(0, AGENT_BACKUP_MODEL_LIMIT) });
  }

  return (
    <>
      <SettingsRow
        supportingText={backupQuery.isPending ? t("common.loading") : summary}
        disabled={!available}
        onPress={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Typography.Paragraph>{t("agentSettings.backupModels.title")}</Typography.Paragraph>
      </SettingsRow>
      <Modal
        visible={open}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!saving) setOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
            <View className="flex-row items-center gap-2">
              <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
                {t("agentSettings.backupModels.title")}
              </Typography.Paragraph>
              {saving ? <Spinner size="sm" /> : null}
            </View>
            <Button
              isIconOnly
              variant="ghost"
              size="sm"
              isDisabled={saving}
              accessibilityLabel={t("common.close")}
              onPress={() => {
                if (!saving) setOpen(false);
              }}
            >
              <X size={18} color={foreground} />
            </Button>
          </View>
          <ScrollView
            contentContainerClassName="gap-5 px-5 py-5"
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
            keyboardShouldPersistTaps="handled"
          >
            <Typography.Paragraph type="body-sm" className="text-grouped-secondary">
              {t(current.automatic ? "agentSettings.backupModels.introAutomatic" : "agentSettings.backupModels.intro", {
                name: agent.name,
                model: agent.model ?? t("mobile.agent.runtime.unavailable"),
              })}
            </Typography.Paragraph>
            <SettingsSection>
              <SettingsRow>
                <SettingsSwitch
                  value={!current.automatic}
                  disabled={!available || saving}
                  label={t("agentSettings.backupModels.ask")}
                  dark={isDarkTheme(theme)}
                  onValueChange={(askFirst) => {
                    const automatic = !askFirst;
                    const next: AgentBackupModels | null =
                      !automatic && current.order.length === 0 ? null : { ...current, automatic };
                    void save(next);
                  }}
                />
              </SettingsRow>
            </SettingsSection>
            <SettingsSection
              title={t("agentSettings.backupModels.order")}
              footer={t("agentSettings.backupModels.note", {
                name: agent.name,
                model: agent.model ?? t("mobile.agent.runtime.unavailable"),
              })}
            >
              {current.order.length === 0 ? (
                <SettingsRow>
                  <Typography.Paragraph className="text-grouped-secondary" type="body-sm">
                    {t("agentSettings.backupModels.empty", { name: agent.name })}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : (
                current.order.map((choice, index) => {
                  const label = modelLabel(choice);
                  const usable = availabilityLoading ? true : isChoiceUsable(choice);
                  return (
                    <SettingsRow
                      key={`${choice.provider}:${choice.model}:${choice.providerAccountId ?? ""}`}
                      supportingText={usable ? undefined : t("agentSettings.backupModels.unavailable")}
                      trailing={
                        <View className="flex-row items-center gap-1">
                          <Button
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            isDisabled={saving || index === 0}
                            accessibilityLabel={t("agentSettings.backupModels.moveUp", { model: label })}
                            onPress={() => move(index, -1)}
                          >
                            <ArrowUp size={16} color={muted} />
                          </Button>
                          <Button
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            isDisabled={saving || index === current.order.length - 1}
                            accessibilityLabel={t("agentSettings.backupModels.moveDown", { model: label })}
                            onPress={() => move(index, 1)}
                          >
                            <ArrowDown size={16} color={muted} />
                          </Button>
                          <Button
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            isDisabled={saving}
                            accessibilityLabel={t("agentSettings.backupModels.remove", { model: label })}
                            onPress={() => remove(choice)}
                          >
                            <Trash2 size={16} color={muted} />
                          </Button>
                        </View>
                      }
                    >
                      <Typography.Paragraph numberOfLines={1}>{label}</Typography.Paragraph>
                    </SettingsRow>
                  );
                })
              )}
            </SettingsSection>
            {!atLimit && addableOptions.length > 0 ? (
              <SettingsSection title={t("agentSettings.backupModels.add")}>
                <SettingsRow
                  trailing={
                    <SettingsPicker<string>
                      value={selectedAdd?.key ?? ""}
                      options={addableOptions.map((option) => ({
                        value: option.key,
                        label: option.label,
                      }))}
                      enabled={available && !saving}
                      dark={isDarkTheme(theme)}
                      label={t("agentSettings.backupModels.add")}
                      onChange={setAddingModelKey}
                    />
                  }
                >
                  <Typography.Paragraph>{t("mobile.agent.runtime.model")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow
                  disclosure={false}
                  disabled={!available || saving || !selectedAdd || atLimit}
                  onPress={addSelected}
                >
                  <Typography.Paragraph className="text-accent">
                    {t("agentSettings.backupModels.add")}
                  </Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>
            ) : null}
            {error ? (
              <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
                {error}
              </Typography.Paragraph>
            ) : null}
            {savedNote && !error ? (
              <Typography.Paragraph
                accessibilityLiveRegion="polite"
                className="text-grouped-secondary"
                style={typeScale.caption}
              >
                {t("agentSettings.trust.saved")}
              </Typography.Paragraph>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

/** Space & Manager rows under "Where it works". */
function AgentWhereSection({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const { agents, spacesStore, updateAgent } = useMobileWorkspace();
  const spacesSnapshot = useServerSpaces(agent.serverId);
  const [movingSpace, setMovingSpace] = useState(false);
  const [savingManager, setSavingManager] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentSpaceId = agentSpaceFromSnapshot(spacesSnapshot, agent.id);
  const serverAgents = useMemo(
    () => agents.filter((candidate) => candidate.serverId === agent.serverId),
    [agents, agent.serverId],
  );
  const sameSpaceAgents = useMemo(
    () => serverAgents.filter((candidate) => agentSpaceFromSnapshot(spacesSnapshot, candidate.id) === currentSpaceId),
    [serverAgents, spacesSnapshot, currentSpaceId],
  );
  const currentManagerId = useMemo(
    () => agentManagers(sameSpaceAgents).get(agent.id) ?? null,
    [sameSpaceAgents, agent.id],
  );
  const managerOptions = useMemo(() => {
    const items: { value: string; label: string }[] = [{ value: "", label: t("workspace.org.topLevel") }];
    for (const candidate of sameSpaceAgents) {
      if (agentManagerRefusal(sameSpaceAgents, agent.id, candidate.id, () => true) === null) {
        items.push({ value: candidate.id, label: candidate.name });
      }
    }
    return items;
  }, [sameSpaceAgents, agent.id, t]);

  async function moveSpace(nextSpaceId: string) {
    if (nextSpaceId === currentSpaceId || !available || movingSpace) return;
    void haptics.selection();
    setMovingSpace(true);
    setError(null);
    try {
      await spacesStore.act(agent.serverId, { kind: "move", spaceId: nextSpaceId, agentIds: [agent.id] });
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.spaces.moveFailed")));
    } finally {
      setMovingSpace(false);
    }
  }

  async function saveManager(nextValue: string) {
    const nextManagerId = nextValue || null;
    if (nextManagerId === currentManagerId || !available || savingManager) return;
    void haptics.selection();
    setSavingManager(true);
    setError(null);
    try {
      await updateAgent({ agentId: agent.id, reportsToAgentId: nextManagerId }, agent.serverId);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.org.moveFailed")));
    } finally {
      setSavingManager(false);
    }
  }

  return (
    <SettingsSection title={t("agentSettings.group.where")} footer={t("agentSettings.group.whereDescription")}>
      {spacesSnapshot.available && spacesSnapshot.data.spaces.length > 0 ? (
        <SettingsRow
          disclosure={false}
          supportingText={t("agentSettings.spaceDescription")}
          trailing={
            <SettingsPicker<string>
              value={currentSpaceId}
              options={spacesSnapshot.data.spaces.map((space) => ({
                value: space.id,
                label: space.icon ? `${space.icon} ${space.name}` : space.name,
              }))}
              enabled={available && !movingSpace && spacesSnapshot.data.spaces.length > 1}
              dark={isDarkTheme(theme)}
              label={t("workspace.spaces.space")}
              onChange={(next) => void moveSpace(next)}
            />
          }
        >
          <Typography.Paragraph>{t("workspace.spaces.space")}</Typography.Paragraph>
        </SettingsRow>
      ) : null}
      <SettingsRow
        disclosure={false}
        supportingText={t("workspace.org.managerPickerHint", { name: agent.name })}
        trailing={
          <SettingsPicker<string>
            value={currentManagerId ?? ""}
            options={managerOptions}
            enabled={available && !savingManager}
            dark={isDarkTheme(theme)}
            label={t("workspace.org.panel.manager")}
            onChange={(next) => void saveManager(next)}
          />
        }
      >
        <Typography.Paragraph>{t("workspace.org.panel.manager")}</Typography.Paragraph>
      </SettingsRow>
      {error ? (
        <View className="px-4 pb-3">
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        </View>
      ) : null}
    </SettingsSection>
  );
}

/** Per-agent channel defaults (answer mode, focus, share main chat) stored in WorkspaceSettings. */
function AgentChannelDefaultsSection({
  agent,
  available,
  onFocusDirtyChange,
}: {
  agent: MobileAgent;
  available: boolean;
  onFocusDirtyChange?: (dirty: boolean) => void;
}) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const { teamApi, hasServerCapability } = useMobileWorkspace();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const supported = hasServerCapability(agent.serverId, WORKSPACE_CAPABILITY);
  const wsCalls = useMemo(() => hostWorkspaceSettingsCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);
  const queryKey = queryKeys.agentRecord(queryScope, agent.serverId, agent.id, "channel-defaults");

  const settingsQuery = useQuery({
    queryKey,
    queryFn: () => wsCalls.getWorkspaceSettings(),
    enabled: available && supported,
    retry: false,
    staleTime: 0,
  });

  const savedEntry = settingsQuery.data?.defaults.agents?.[agent.id];
  const workspaceMode: ChannelAnswerMode = settingsQuery.data?.defaults.agentAnswerMode ?? "mention";
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const focusValue = focusDraft ?? savedEntry?.focus ?? "";
  const focusDirty = supported && focusDraft !== null && focusDraft.trim() !== (savedEntry?.focus ?? "");
  const modeValue: ChannelModeChoice = savedEntry?.answerMode ?? WORKSPACE_DEFAULT_MODE;

  useEffect(() => {
    onFocusDirtyChange?.(focusDirty);
    return () => onFocusDirtyChange?.(false);
  }, [focusDirty, onFocusDirtyChange]);

  useEffect(() => {
    if (!savedNote) return;
    const timer = setTimeout(() => setSavedNote(false), 4_000);
    return () => clearTimeout(timer);
  }, [savedNote]);

  if (!supported || (!settingsQuery.data && !settingsQuery.isError)) return null;

  async function save(change: WorkspaceAgentChannelDefaults) {
    if (!available || saving) return;
    setSaving(true);
    setSavedNote(false);
    setError(null);
    try {
      const latest = await wsCalls.getWorkspaceSettings();
      const updated = await wsCalls.setWorkspaceSettings(withAgentChannelDefaults(latest, agent.id, change));
      queryClient.setQueryData(queryKey, updated);
      if (change.focus !== undefined) setFocusDraft(null);
      setSavedNote(true);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title={t("agentSettings.channels.title")} footer={t("agentSettings.channels.description")}>
      {settingsQuery.isError ? (
        <SettingsRow>
          <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
            {t("agentSettings.channels.readFailed")}
          </Typography.Paragraph>
        </SettingsRow>
      ) : (
        <>
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker<ChannelModeChoice>
                value={modeValue}
                options={[
                  {
                    value: WORKSPACE_DEFAULT_MODE,
                    label: t("agentSettings.channels.workspaceDefault", { mode: t(ANSWER_MODE_LABEL[workspaceMode]) }),
                  },
                  ...CHANNEL_ANSWER_MODES.map((mode) => ({
                    value: mode,
                    label: t(ANSWER_MODE_LABEL[mode]),
                  })),
                ]}
                enabled={available && !saving}
                dark={isDarkTheme(theme)}
                label={t("agentSettings.channels.answerMode")}
                onChange={(next) => {
                  if (next === modeValue) return;
                  void haptics.selection();
                  void save({ answerMode: next === WORKSPACE_DEFAULT_MODE ? undefined : next });
                }}
              />
            }
          >
            <Typography.Paragraph>{t("agentSettings.channels.answerMode")}</Typography.Paragraph>
          </SettingsRow>
          <View className="gap-2 px-4 py-3">
            <SheetFormField
              appearance="soft"
              label={t("agentSettings.channels.focus")}
              placeholder={t("agentSettings.channels.focusPlaceholder")}
              hint={t("agentSettings.channels.focusDescription")}
              maxLength={CHANNEL_FOCUS_LIMIT}
              value={focusValue}
              editable={available && !saving}
              returnKeyType="done"
              onChangeText={(value) => {
                setFocusDraft(value);
                setSavedNote(false);
              }}
              onSubmitEditing={() => {
                if (focusDirty && available && !saving) void save({ focus: focusValue.trim() });
              }}
            />
            {focusDirty ? (
              <Button
                variant="secondary"
                size="sm"
                className="self-start"
                isDisabled={!available || saving}
                onPress={() => void save({ focus: focusValue.trim() })}
              >
                <Button.Label>{t(saving ? "common.saving" : "common.save")}</Button.Label>
              </Button>
            ) : null}
          </View>
          <SettingsRow supportingText={t("agentSettings.channels.shareMainChatHint")}>
            <SettingsSwitch
              value={Boolean(savedEntry?.shareMainChat)}
              disabled={!available || saving}
              label={t("agentSettings.channels.shareMainChat")}
              dark={isDarkTheme(theme)}
              onValueChange={(shareMainChat) => void save({ shareMainChat })}
            />
          </SettingsRow>
        </>
      )}
      {savedNote && !error ? <SettingsNote>{t("agentSettings.trust.saved")}</SettingsNote> : null}
      {error ? (
        <View className="px-4 pb-3">
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        </View>
      ) : null}
    </SettingsSection>
  );
}

/** Memory tidy (dream) action row under Knows. */
function AgentMemoryTidyRow({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t, errorMessage } = useText();
  const { teamApi } = useMobileWorkspace();
  const [tidying, setTidying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const calls = useMemo(() => hostEfficiencyCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);

  async function tidyNow() {
    if (!available || tidying) return;
    void haptics.impact("light");
    setTidying(true);
    setNote(null);
    setError(null);
    try {
      const items = await calls.dream(agent.id);
      void haptics.notification("success");
      setNote(t("efficiency.learning.dreamDone", { count: items.length }));
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("efficiency.learning.dreamFailed")));
    } finally {
      setTidying(false);
    }
  }

  return (
    <>
      <SettingsRow
        disclosure={false}
        supportingText={note ?? t("agentSettings.memory.tidyDescription")}
        trailing={
          <Button variant="secondary" size="sm" isDisabled={!available || tidying} onPress={() => void tidyNow()}>
            <Button.Label>
              {t(tidying ? "efficiency.learning.dreamRunning" : "agentSettings.memory.tidyButton")}
            </Button.Label>
          </Button>
        }
      >
        <Typography.Paragraph>{t("agentSettings.memory.tidy")}</Typography.Paragraph>
      </SettingsRow>
      {error ? (
        <View className="px-4 pb-3">
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        </View>
      ) : null}
    </>
  );
}

/** Weekly performance review summary + "Review now" action section. */
function AgentPerformanceReviewSection({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t, format, errorMessage } = useText();
  const { teamApi } = useMobileWorkspace();
  const queryScope = useQueryScope();
  const calls = useMemo(() => hostEfficiencyCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);
  const [running, setRunning] = useState(false);
  const [latestOverride, setLatestOverride] = useState<PerformanceReview | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reviewsQuery = useQuery({
    queryKey: queryKeys.agentRecord(queryScope, agent.serverId, agent.id, "reviews"),
    queryFn: () => calls.reviews({ agentId: agent.id }),
    enabled: available,
    retry: false,
    staleTime: 0,
  });

  const latest = latestOverride ?? reviewsQuery.data?.reviews[0] ?? null;

  async function runNow() {
    if (!available || running) return;
    void haptics.impact("light");
    setRunning(true);
    setNote(null);
    setError(null);
    try {
      const review = await calls.runReview(agent.id);
      if (review) {
        setLatestOverride(review);
        void haptics.notification("success");
      } else {
        setNote(t("efficiency.review.nothing"));
      }
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("efficiency.review.failed")));
    } finally {
      setRunning(false);
    }
  }

  return (
    <SettingsSection
      title={t("agentSettings.group.performance")}
      footer={t("agentSettings.group.performanceDescription")}
    >
      <SettingsRow
        disclosure={false}
        supportingText={
          latest
            ? t("agentSettings.review.latest", {
                grade: t(GRADE_LABEL[latest.grade]),
                date: format.date(Date.parse(latest.createdAt), { dateStyle: "medium" }),
              })
            : t("efficiency.review.none")
        }
        trailing={
          <Button variant="secondary" size="sm" isDisabled={!available || running} onPress={() => void runNow()}>
            <Button.Label>{t(running ? "efficiency.review.running" : "efficiency.review.run")}</Button.Label>
          </Button>
        }
      >
        <Typography.Paragraph>{t("efficiency.review.title")}</Typography.Paragraph>
      </SettingsRow>
      {latest?.summary ? (
        <SettingsRow>
          <Typography.Paragraph type="body-sm" className="text-grouped-secondary">
            {latest.summary}
          </Typography.Paragraph>
        </SettingsRow>
      ) : null}
      {note ? <SettingsNote>{note}</SettingsNote> : null}
      {error ? (
        <View className="px-4 pb-3">
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        </View>
      ) : null}
    </SettingsSection>
  );
}

/** Asleep, Background teammate, Task limit, and Browser profile rows. */
function AgentStatusAndWorkSection({
  agent,
  host,
  available,
}: {
  agent: MobileAgent;
  host: MobileServer | undefined;
  available: boolean;
}) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const { teamApi, hasServerCapability, updateAgent, refreshServer } = useMobileWorkspace();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const isAdmin = Boolean(host && canAdministerServer(host.role));

  const [sleepPending, setSleepPending] = useState<boolean | null>(null);
  const [backgroundPending, setBackgroundPending] = useState<boolean | null>(null);
  const [taskLimitSaving, setTaskLimitSaving] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!savedNote) return;
    const timer = setTimeout(() => setSavedNote(false), 4_000);
    return () => clearTimeout(timer);
  }, [savedNote]);

  const efficiencyCalls = useMemo(() => hostEfficiencyCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);
  const adminCalls = useMemo(() => hostAgentAdminCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);
  const browserCalls = useMemo(() => hostBrowserProfileCalls(() => teamApi(agent.serverId)), [teamApi, agent.serverId]);

  const supportsTaskLimit = isAdmin && hasServerCapability(agent.serverId, AGENT_TASK_LIMIT_CAPABILITY);
  const supportsBrowserProfiles = isAdmin && hasServerCapability(agent.serverId, BROWSER_PROFILES_CAPABILITY);

  const taskLimitKey = queryKeys.agentRecord(queryScope, agent.serverId, agent.id, "task-limit");
  const taskLimitQuery = useQuery({
    queryKey: taskLimitKey,
    queryFn: () => adminCalls.getAgentTaskLimit(agent.id),
    enabled: available && supportsTaskLimit,
    retry: false,
    staleTime: 0,
  });

  const browserProfileKeyQuery = queryKeys.agentRecord(queryScope, agent.serverId, agent.id, "browser-profile");
  const browserProfilesQuery = useQuery<{ list: BrowserProfileList; current: AgentBrowserProfile }>({
    queryKey: browserProfileKeyQuery,
    queryFn: async () => {
      const [list, current] = await Promise.all([browserCalls.list(), browserCalls.readAgent(agent.id)]);
      return { list, current };
    },
    enabled: available && supportsBrowserProfiles,
    retry: false,
    staleTime: 0,
  });

  async function toggleSleep(sleeping: boolean) {
    if (!available || sleepPending !== null) return;
    setSleepPending(sleeping);
    setError(null);
    try {
      await efficiencyCalls.sleep({ kind: "agent", id: agent.id }, sleeping);
      void haptics.notification("success");
      await refreshServer(agent.serverId).catch(() => undefined);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("efficiency.sleep.failed")));
    } finally {
      setSleepPending(null);
    }
  }

  async function toggleBackground(background: boolean) {
    if (!available || backgroundPending !== null) return;
    setBackgroundPending(background);
    setError(null);
    try {
      await updateAgent({ agentId: agent.id, background }, agent.serverId);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.saveFailed.background")));
    } finally {
      setBackgroundPending(null);
    }
  }

  async function saveTaskLimit(nextValue: string) {
    if (!available || taskLimitSaving) return;
    const taskLimit = nextValue === "default" ? null : Number(nextValue);
    setTaskLimitSaving(true);
    setSavedNote(false);
    setError(null);
    const previous = taskLimitQuery.data;
    queryClient.setQueryData(taskLimitKey, { taskLimit });
    try {
      const saved = await adminCalls.updateAgentTaskLimit({ agentId: agent.id, taskLimit });
      queryClient.setQueryData(taskLimitKey, saved);
      setSavedNote(true);
      void haptics.notification("success");
    } catch (cause) {
      if (previous !== undefined) queryClient.setQueryData(taskLimitKey, previous);
      else queryClient.removeQueries({ queryKey: taskLimitKey, exact: true });
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.saveFailed")));
    } finally {
      setTaskLimitSaving(false);
    }
  }

  async function saveBrowserProfile(nextKey: string) {
    if (!available || profileSaving) return;
    const profile = parseBrowserProfileKey(nextKey);
    setProfileSaving(true);
    setSavedNote(false);
    setError(null);
    const previous = browserProfilesQuery.data;
    if (previous) {
      queryClient.setQueryData(browserProfileKeyQuery, { ...previous, current: profile });
    }
    try {
      const saved = await browserCalls.updateAgent({ agentId: agent.id, profile });
      if (previous) {
        queryClient.setQueryData(browserProfileKeyQuery, { ...previous, current: saved });
      }
      setSavedNote(true);
      void haptics.notification("success");
    } catch (cause) {
      if (previous !== undefined) queryClient.setQueryData(browserProfileKeyQuery, previous);
      else queryClient.removeQueries({ queryKey: browserProfileKeyQuery, exact: true });
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.saveFailed")));
    } finally {
      setProfileSaving(false);
    }
  }

  const taskLimitValue =
    taskLimitQuery.data?.taskLimit === null || taskLimitQuery.data?.taskLimit === undefined
      ? "default"
      : String(taskLimitQuery.data.taskLimit);
  const taskLimitOptions = [
    { value: "default", label: t("agentSettings.taskLimit.default", { count: AGENT_TASK_LIMIT_DEFAULT }) },
    ...Array.from({ length: AGENT_TASK_LIMIT_MAX }, (_, idx) => ({
      value: String(idx + 1),
      label: String(idx + 1),
    })),
  ];

  const profileData = browserProfilesQuery.data;
  const currentProfileKey = profileData ? browserProfileKey(profileData.current) : "shared";
  const profileOptions = useMemo(() => {
    const items: { value: string; label: string }[] = [
      { value: "shared", label: t("agentSettings.browserProfile.shared") },
      { value: "agent", label: t("agentSettings.browserProfile.agent") },
    ];
    const named = profileData?.list.profiles ?? [];
    for (const entry of named) {
      items.push({ value: `profile:${entry.id}`, label: entry.name });
    }
    const currentProfile = profileData?.current;
    if (currentProfile?.kind === "profile" && !named.some((entry) => entry.id === currentProfile.profileId)) {
      items.push({ value: currentProfileKey, label: t("agentSettings.browserProfile.missing") });
    }
    return items;
  }, [profileData, currentProfileKey, t]);

  return (
    <SettingsSection title={t("agentSettings.group.state")} footer={t("agentSettings.group.stateDescription")}>
      {isAdmin ? (
        <SettingsRow supportingText={t("efficiency.sleep.hint")}>
          <SettingsSwitch
            value={sleepPending ?? Boolean(agent.sleepingSince)}
            disabled={!available || sleepPending !== null}
            label={t("efficiency.sleep.label")}
            dark={isDarkTheme(theme)}
            onValueChange={(next) => void toggleSleep(next)}
          />
        </SettingsRow>
      ) : null}
      <SettingsRow supportingText={t("agentSettings.background.description")}>
        <SettingsSwitch
          value={backgroundPending ?? Boolean(agent.background)}
          disabled={!available || backgroundPending !== null}
          label={t("agentSettings.background.title")}
          dark={isDarkTheme(theme)}
          onValueChange={(next) => void toggleBackground(next)}
        />
      </SettingsRow>
      {supportsTaskLimit ? (
        <SettingsRow
          disclosure={false}
          supportingText={t("agentSettings.runtime.taskLimitDescription")}
          trailing={
            taskLimitQuery.isPending || taskLimitSaving ? (
              <Spinner size="sm" />
            ) : (
              <SettingsPicker<string>
                value={taskLimitValue}
                options={taskLimitOptions}
                enabled={available && !taskLimitSaving}
                dark={isDarkTheme(theme)}
                label={t("agentSettings.runtime.taskLimit")}
                onChange={(next) => void saveTaskLimit(next)}
              />
            )
          }
        >
          <Typography.Paragraph>{t("agentSettings.runtime.taskLimit")}</Typography.Paragraph>
        </SettingsRow>
      ) : null}
      {supportsBrowserProfiles ? (
        <SettingsRow
          disclosure={false}
          supportingText={t("agentSettings.browserProfile.manageDescription")}
          trailing={
            browserProfilesQuery.isPending || profileSaving ? (
              <Spinner size="sm" />
            ) : (
              <SettingsPicker<string>
                value={currentProfileKey}
                options={profileOptions}
                enabled={available && !profileSaving && Boolean(profileData)}
                dark={isDarkTheme(theme)}
                label={t("agentSettings.browserProfile.label")}
                onChange={(next) => void saveBrowserProfile(next)}
              />
            )
          }
        >
          <Typography.Paragraph>{t("agentSettings.browserProfile.label")}</Typography.Paragraph>
        </SettingsRow>
      ) : null}
      {savedNote && !error ? <SettingsNote>{t("agentSettings.trust.saved")}</SettingsNote> : null}
      {error ? (
        <View className="px-4 pb-3">
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        </View>
      ) : null}
    </SettingsSection>
  );
}
