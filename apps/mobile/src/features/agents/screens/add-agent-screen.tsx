import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentImportPreview,
  type AvatarHue,
  type CreateAgentInput,
  canAdministerServer,
} from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_IMPORT_CAPABILITY, AGENT_IMPORT_UPLOAD_BYTES } from "@openbot/contracts/team-protocol/agent-import-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { applyAgentImport, discardAgentImport, stageAgentImport } from "@openbot/team-client/team-api-requests";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { router, Stack } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import Upload from "lucide-react-native/icons/upload";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { AgentAppearancePicker, type AgentFaceChange } from "@/features/agents/components/agent-appearance-picker";
import { AgentRuntimeFields } from "@/features/agents/components/agent-runtime-fields";
import { InstructionsLimit, instructionsTooLong } from "@/features/agents/components/instructions-limit";
import { agentInitialMessage } from "@/features/agents/model/agent-initial-message";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useMobileWorkspace, useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { runTeamRequest } from "@/features/workspace/model/team-request";
import { ignoreResponse, updateAgentPayload } from "@/features/workspace/model/workspace-records";
import { AndroidHeaderButton } from "@/shared/components/android-header-button";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { readFileBase64 } from "@/shared/lib/read-file-base64";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type AgentRuntimeChoice = Pick<CreateAgentInput, "provider" | "model" | "reasoningEffort">;

interface BuiltInSuggestion {
  id: string;
  nameKey: MobileTextKey;
  bodyKey: MobileTextKey;
  hue: AvatarHue;
}

const CREATE_SUGGESTIONS: readonly BuiltInSuggestion[] = [
  { id: "builder", nameKey: "mobile.onboarding.role.builder", bodyKey: "mobile.onboarding.role.builderBody", hue: 215 },
  {
    id: "researcher",
    nameKey: "mobile.onboarding.role.researcher",
    bodyKey: "mobile.onboarding.role.researcherBody",
    hue: 150,
  },
  { id: "planner", nameKey: "mobile.onboarding.role.planner", bodyKey: "mobile.onboarding.role.plannerBody", hue: 55 },
  { id: "writer", nameKey: "mobile.onboarding.role.writer", bodyKey: "mobile.onboarding.role.writerBody", hue: 30 },
  { id: "helper", nameKey: "mobile.onboarding.role.helper", bodyKey: "mobile.onboarding.role.helperBody", hue: 320 },
];

export function AddAgentScreen() {
  const { t, sourceText, errorMessage } = useText();
  // Read on submit, so a server status or an agent update does not render the form again.
  const workspace = useMobileWorkspaceReader();
  // The agent is created on the server that was active when the form opened.
  const [serverId] = useState(() => workspace().activeServer.id);
  const [forkHost] = useState(() => workspace().isForkHost(serverId));
  const [name, setName] = useState("");
  const [previewName, setPreviewName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedSuggestionId, setSelectedSuggestionId] = useState<string | null>(null);
  const [playbookRoles, setPlaybookRoles] = useState<string[]>([]);
  const [runtime, setRuntime] = useState<AgentRuntimeChoice>({});
  const [avatarSeed, setAvatarSeed] = useState(() => `mobile:${Crypto.randomUUID().replaceAll("-", "")}`);
  const [avatarHue, setAvatarHue] = useState<AvatarHue | null>(null);
  const [faceStyle, setFaceStyle] = useState<AgentFaceStyle | null>(() => (forkHost ? "portrait" : null));
  const [faceSeed, setFaceSeed] = useState<string | null>(null);
  const [faceSkin, setFaceSkin] = useState<AgentFaceSkin | null>(null);
  const [initialAvatarSeed] = useState(avatarSeed);
  const [initialFaceStyle] = useState(faceStyle);
  const pending = useRef(false);
  const createdAgentIdRef = useRef<string | null>(null);
  const [finished, setFinished] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Staged zip import state.
  const [stagingImport, setStagingImport] = useState(false);
  const [stagedImport, setStagedImport] = useState<AgentImportPreview | null>(null);
  const stagedTokenRef = useRef<string | null>(null);
  const [selectedImportAgents, setSelectedImportAgents] = useState<ReadonlySet<string>>(new Set());
  const [selectedImportChannels, setSelectedImportChannels] = useState<ReadonlySet<string>>(new Set());
  const [applyingImport, setApplyingImport] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const valid = name.trim().length > 0 && !instructionsTooLong(description);

  const dirty = Boolean(
    name.trim() ||
      description.trim() ||
      avatarSeed !== initialAvatarSeed ||
      avatarHue !== null ||
      faceStyle !== initialFaceStyle ||
      faceSeed !== null ||
      faceSkin !== null ||
      runtime.provider !== undefined,
  );

  const handleFaceChange = useCallback((change: AgentFaceChange) => {
    if (change.faceStyle !== undefined) setFaceStyle(change.faceStyle);
    if (change.faceSeed !== undefined) setFaceSeed(change.faceSeed);
    if (change.faceSkin !== undefined) setFaceSkin(change.faceSkin);
  }, []);
  // Discard turns prevention off before it repeats the action, so the hook does not warn.
  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && !finished && (dirty || saving), ({ repeat }) => {
    if (pending.current) return;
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
  useEffect(() => {
    if (finished) router.back();
  }, [finished]);

  // Debounce the name passed to AgentAppearancePicker so typing does not rasterize thumbnails on every keystroke.
  useEffect(() => {
    if (!name.trim()) {
      setPreviewName("");
      return;
    }
    const timer = setTimeout(() => {
      setPreviewName(name);
    }, 250);
    return () => clearTimeout(timer);
  }, [name]);

  // Load host playbook roles as extra suggestions on fork hosts when available.
  useEffect(() => {
    const current = workspace();
    const host = current.servers.find((candidate) => candidate.id === serverId);
    if (!current.isForkHost(serverId) || !host || !canAdministerServer(host.role) || !showsOnline(host)) return;
    let active = true;
    void hostEfficiencyCalls(() => current.teamApi(serverId))
      .playbooks()
      .then((snapshot) => {
        if (!active) return;
        const uniqueRoles = Array.from(
          new Set(
            snapshot.playbooks
              .flatMap((playbook) => playbook.roles)
              .map((role) => role.trim())
              .filter(Boolean),
          ),
        );
        setPlaybookRoles(uniqueRoles);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [serverId, workspace]);

  // Release any staged zip import token if the screen unmounts without applying.
  useEffect(() => {
    stagedTokenRef.current = stagedImport?.token ?? null;
  }, [stagedImport]);
  useEffect(
    () => () => {
      const token = stagedTokenRef.current;
      if (token) {
        void runTeamRequest(discardAgentImport(workspace().teamApi(serverId), token)).catch(() => undefined);
      }
    },
    [serverId, workspace],
  );

  async function submit(): Promise<void> {
    if (!valid || pending.current || finished) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      let createdId = createdAgentIdRef.current;
      if (!createdId) {
        createdId = await workspace().createAgent({
          name: name.trim(),
          description: description.trim(),
          initialMessage: agentInitialMessage(description),
          avatarSeed,
          avatarHue,
          ...(workspace().activeServer.id === serverId ? runtime : {}),
        });
        createdAgentIdRef.current = createdId;
      }
      if (forkHost && (faceStyle !== null || faceSeed !== null || faceSkin !== null)) {
        const facePayload = updateAgentPayload({
          agentId: createdId,
          ...(faceStyle === null ? {} : { faceStyle }),
          ...(faceSeed === null ? {} : { faceSeed }),
          ...(faceSkin === null ? {} : { faceSkin }),
        });
        try {
          await workspace().teamApi(serverId)(
            "PATCH",
            TEAM_API_ROUTES.agent.one(createdId),
            ignoreResponse,
            facePayload,
          );
        } catch (faceCause) {
          void workspace().refreshServer(serverId);
          void haptics.notification("error");
          const message = errorMessage(faceCause, t("mobile.agent.edit.failed"));
          setError(message);
          pending.current = false;
          setSaving(false);
          Alert.alert(t("mobile.agent.edit.failed"), message, [
            {
              text: t("common.close"),
              style: "cancel",
              onPress: () => setFinished(true),
            },
            {
              text: t("common.retry"),
              onPress: () => {
                void submit();
              },
            },
          ]);
          return;
        }
        void workspace().refreshServer(serverId);
      }
      void haptics.notification("success");
      setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("mobile.agent.add.failed")));
      pending.current = false;
      setSaving(false);
    }
  }

  async function pickAndStageZip(): Promise<void> {
    if (stagingImport || saving || applyingImport) return;
    setImportError(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["application/zip", "application/x-zip-compressed", "*/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      const asset = picked.assets[0];
      if (asset.size !== undefined && asset.size === 0) {
        setImportError(t("error.import.chooseZip"));
        return;
      }
      if (asset.size !== undefined && asset.size > AGENT_IMPORT_UPLOAD_BYTES) {
        setImportError(t("error.import.remoteZipTooLarge"));
        return;
      }
      setStagingImport(true);
      const file = new File(asset.uri);
      const base64 = await readFileBase64(file);
      if (!base64) {
        setImportError(t("error.import.chooseZip"));
        return;
      }
      const preview = await runTeamRequest(
        stageAgentImport(workspace().teamApi(serverId), {
          name: asset.name || "agent-export.zip",
          mimeType: "application/zip",
          base64,
        }),
      );
      setStagedImport(preview);
      setSelectedImportAgents(new Set(preview.agents.map((agent) => agent.key)));
      setSelectedImportChannels(new Set(preview.channels.map((channel) => channel.key)));
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setImportError(errorMessage(cause, t("mobile.link.template.install.failed")));
    } finally {
      setStagingImport(false);
    }
  }

  async function cancelStagedImport(): Promise<void> {
    if (!stagedImport || applyingImport) return;
    const token = stagedImport.token;
    stagedTokenRef.current = null;
    setStagedImport(null);
    setImportError(null);
    await runTeamRequest(discardAgentImport(workspace().teamApi(serverId), token)).catch(() => undefined);
  }

  async function confirmStagedImport(): Promise<void> {
    if (!stagedImport || applyingImport || selectedImportAgents.size === 0) return;
    setApplyingImport(true);
    setImportError(null);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await runTeamRequest(
        applyAgentImport(
          workspace().teamApi(serverId),
          {
            token: stagedImport.token,
            keys: [...selectedImportAgents],
            channelKeys: [...selectedImportChannels],
          },
          timezone,
        ),
      );
      stagedTokenRef.current = null;
      setStagedImport(null);
      void workspace().refreshServer(serverId);
      void haptics.notification("success");
      setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setImportError(errorMessage(cause, t("mobile.link.template.install.failed")));
    } finally {
      setApplyingImport(false);
    }
  }

  return (
    <SheetScrollView
      clearHeader
      className="bg-sheet"
      contentContainerClassName="gap-5 px-5 pb-safe-offset-5 pt-5"
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {isAndroid ? (
        <AndroidHeaderButton
          placement="left"
          icon={X}
          accessibilityLabel={t("common.close")}
          disabled={saving}
          onPress={() => {
            void haptics.impact("soft");
            router.back();
          }}
        />
      ) : (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon={isIOS ? "xmark" : undefined}
            accessibilityLabel={t("common.close")}
            disabled={saving}
            onPress={() => {
              void haptics.impact("soft");
              router.back();
            }}
          >
            {isIOS ? t("common.close") : "×"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      )}
      <SheetSaveAction
        dirty={dirty}
        canSave={valid && !finished}
        pending={saving}
        label={t("mobile.agent.add.create")}
        pendingLabel={t("mobile.agent.add.creating")}
        onSave={() => void submit()}
      />
      <AgentAppearancePicker
        serverId={serverId}
        seed={avatarSeed}
        hue={avatarHue}
        name={previewName}
        colorGlow
        faceStyle={forkHost ? faceStyle : undefined}
        faceSeed={forkHost ? faceSeed : undefined}
        faceSkin={forkHost ? faceSkin : undefined}
        onFaceChange={forkHost ? handleFaceChange : undefined}
        nameField={
          <SheetFormField
            editable={!saving}
            autoCapitalize="words"
            label={t("mobile.agent.form.name")}
            appearance="soft"
            maxLength={INPUT_LIMITS.agentName}
            placeholder={t("mobile.agent.add.namePlaceholder")}
            value={name}
            onChangeText={(next) => {
              setSelectedSuggestionId(null);
              setName(next);
            }}
          />
        }
        disabled={saving}
        onSeedChange={setAvatarSeed}
        onHueChange={setAvatarHue}
      />

      <CreateSuggestionsStrip
        selectedId={selectedSuggestionId}
        playbookRoles={playbookRoles}
        disabled={saving}
        onSelect={(suggestion) => {
          void haptics.selection();
          setSelectedSuggestionId(suggestion.id);
          setName(suggestion.name);
          setDescription(suggestion.description);
          if (suggestion.hue !== undefined) setAvatarHue(suggestion.hue);
        }}
      />

      <SheetFormField
        editable={!saving}
        label={t("mobile.agent.add.descriptionLabel")}
        appearance="soft"
        multiline
        placeholder={t("mobile.agent.add.descriptionPlaceholder")}
        value={description}
        onChangeText={(next) => {
          setSelectedSuggestionId(null);
          setDescription(next);
        }}
      />
      <InstructionsLimit text={description} />

      <NewAgentRuntimeFields
        serverId={serverId}
        saving={saving}
        value={runtime}
        onChange={(value) => setRuntime((current) => ({ ...current, ...value }))}
      />

      <ImportZipSection
        serverId={serverId}
        staging={stagingImport}
        disabled={saving || applyingImport}
        error={importError}
        onPickZip={() => void pickAndStageZip()}
      />

      {dirty && !name.trim() ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
          {t("mobile.agent.add.nameRequired")}
        </Typography.Paragraph>
      ) : null}
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" align="center" className="text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      <StagedImportModal
        preview={stagedImport}
        selectedAgents={selectedImportAgents}
        selectedChannels={selectedImportChannels}
        applying={applyingImport}
        error={importError}
        sourceText={sourceText}
        onToggleAgent={(key) => {
          void haptics.selection();
          setSelectedImportAgents((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
        }}
        onToggleChannel={(key) => {
          void haptics.selection();
          setSelectedImportChannels((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
        }}
        onCancel={() => void cancelStagedImport()}
        onApply={() => void confirmStagedImport()}
      />
    </SheetScrollView>
  );
}

/** Horizontal strip of recommended roles & host playbook roles that prefill the form on tap. */
function CreateSuggestionsStrip({
  selectedId,
  playbookRoles,
  disabled,
  onSelect,
}: {
  selectedId: string | null;
  playbookRoles: readonly string[];
  disabled: boolean;
  onSelect: (suggestion: { id: string; name: string; description: string; hue?: AvatarHue }) => void;
}) {
  const { t } = useText();
  const builtIn = CREATE_SUGGESTIONS.map((item) => ({
    id: item.id,
    name: t(item.nameKey),
    description: t(item.bodyKey),
    hue: item.hue,
  }));
  const seenNames = new Set(builtIn.map((item) => item.name.toLocaleLowerCase()));
  const fromPlaybooks = playbookRoles
    .filter((role) => !seenNames.has(role.toLocaleLowerCase()))
    .map((role) => ({
      id: `playbook:${role}`,
      name: role,
      description: role,
      hue: undefined,
    }));
  const items = [...builtIn, ...fromPlaybooks];

  return (
    <View className="gap-2">
      <Typography type="body-xs" className="px-1 text-grouped-secondary">
        {t("mobile.onboarding.agent.pickerLabel")}
      </Typography>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2.5 pr-2">
        {items.map((item) => {
          const selected = selectedId === item.id;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.onboarding.agent.choose", { role: item.name })}
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              onPress={() => onSelect(item)}
              className={`w-40 gap-1 rounded-2xl border px-3.5 py-3 ${
                selected ? "border-accent bg-accent/10" : "border-grouped-border bg-grouped"
              }`}
              style={({ pressed }) => ({ opacity: disabled ? 0.5 : pressed ? 0.72 : 1 })}
            >
              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                {item.name}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-grouped-secondary" numberOfLines={2} style={typeScale.caption}>
                {item.description}
              </Typography.Paragraph>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Import agent (.zip) row when the host advertises `agent-import-v1`. */
function ImportZipSection({
  serverId,
  staging,
  disabled,
  error,
  onPickZip,
}: {
  serverId: string;
  staging: boolean;
  disabled: boolean;
  error: string | null;
  onPickZip: () => void;
}) {
  const { t } = useText();
  const { servers, hasServerCapability } = useMobileWorkspace();
  const accent = String(useCSSVariable("--openbot-accent"));
  const server = servers.find((candidate) => candidate.id === serverId);
  if (!hasServerCapability(serverId, AGENT_IMPORT_CAPABILITY)) return null;
  const available = showsOnline(server);

  return (
    <View className="gap-2">
      <SettingsSection>
        <SettingsRow
          disclosure={false}
          disabled={!available || disabled || staging}
          leading={staging ? <Spinner size="sm" /> : <Upload size={18} color={accent} />}
          supportingText={t("error.import.chooseZip")}
          onPress={onPickZip}
        >
          <Typography.Paragraph className="text-accent">
            {t(staging ? "common.loading" : "mobile.link.template.install.action")}
          </Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text" style={typeScale.caption}>
          {error}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

/** Preview & confirm modal for a staged agent `.zip` export. */
function StagedImportModal({
  preview,
  selectedAgents,
  selectedChannels,
  applying,
  error,
  sourceText,
  onToggleAgent,
  onToggleChannel,
  onCancel,
  onApply,
}: {
  preview: AgentImportPreview | null;
  selectedAgents: ReadonlySet<string>;
  selectedChannels: ReadonlySet<string>;
  applying: boolean;
  error: string | null;
  sourceText: (text: string) => string;
  onToggleAgent: (key: string) => void;
  onToggleChannel: (key: string) => void;
  onCancel: () => void;
  onApply: () => void;
}) {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const foreground = String(useThemeColor("foreground"));
  const accent = String(useCSSVariable("--openbot-accent"));
  if (!preview) return null;

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
      onRequestClose={onCancel}
    >
      <KeyboardAvoidingView
        behavior={isIOS ? "padding" : "height"}
        className="flex-1 bg-sheet"
        style={{ paddingTop: isIOS ? 0 : insets.top }}
      >
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
          <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
            {t("mobile.link.template.install.action")}
          </Typography.Paragraph>
          <Button
            isIconOnly
            variant="ghost"
            size="sm"
            isDisabled={applying}
            accessibilityLabel={t("common.close")}
            onPress={onCancel}
          >
            <X size={18} color={foreground} />
          </Button>
        </View>
        <ScrollView
          contentContainerClassName="gap-5 px-5 py-5"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          keyboardShouldPersistTaps="handled"
        >
          <SettingsSection title={t("workspace.picker.agents")}>
            {preview.agents.map((agent) => {
              const checked = selectedAgents.has(agent.key);
              const metaParts = [
                t("agentSettings.links.skillsCount", { count: agent.skillCount }),
                t("agentSettings.links.routinesCount", { count: agent.routineCount }),
                t("agentSettings.links.memoriesCount", { count: agent.memoryCount }),
                t("mobile.agent.files.fileCount", { count: agent.fileCount }),
              ];
              if (agent.nameExists) metaParts.push(t("mobile.marketplace.installed"));
              return (
                <SettingsRow
                  key={agent.key}
                  disclosure={false}
                  checked={checked}
                  disabled={applying}
                  supportingText={[agent.title, metaParts.join(" · ")].filter(Boolean).join("\n")}
                  trailing={checked ? <Check size={18} color={accent} strokeWidth={2} /> : null}
                  onPress={() => onToggleAgent(agent.key)}
                >
                  <Typography.Paragraph weight="semibold">{agent.name}</Typography.Paragraph>
                </SettingsRow>
              );
            })}
          </SettingsSection>

          {preview.channels.length > 0 ? (
            <SettingsSection title={t("workspace.sidebar.channels")}>
              {preview.channels.map((channel) => {
                const checked = selectedChannels.has(channel.key);
                return (
                  <SettingsRow
                    key={channel.key}
                    disclosure={false}
                    checked={checked}
                    disabled={applying}
                    supportingText={t("workspace.details.agents", { count: channel.memberKeys.length })}
                    trailing={checked ? <Check size={18} color={accent} strokeWidth={2} /> : null}
                    onPress={() => onToggleChannel(channel.key)}
                  >
                    <Typography.Paragraph weight="semibold">{`#${channel.name}`}</Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          ) : null}

          {preview.warnings.length > 0 ? (
            <SettingsSection>
              {Array.from(new Set(preview.warnings)).map((warning) => (
                <SettingsRow key={warning}>
                  <Typography.Paragraph className="text-warning-text" style={typeScale.caption}>
                    {sourceText(warning)}
                  </Typography.Paragraph>
                </SettingsRow>
              ))}
            </SettingsSection>
          ) : null}

          {error ? (
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
              {error}
            </Typography.Paragraph>
          ) : null}

          <View className="flex-row gap-3">
            <Button variant="secondary" className="flex-1" isDisabled={applying} onPress={onCancel}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
            <Button
              variant="primary"
              className="flex-1"
              isDisabled={applying || selectedAgents.size === 0}
              onPress={onApply}
            >
              <Button.Label>
                {t(applying ? "mobile.link.template.install.pending" : "mobile.link.template.install.action")}
              </Button.Label>
            </Button>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * The provider and model of the new agent, for a host that reads them on creation. It reads the
 * workspace itself, so a server status change renders only these rows, not the whole form.
 */
function NewAgentRuntimeFields({
  serverId,
  saving,
  value,
  onChange,
}: {
  serverId: string;
  saving: boolean;
  value: AgentRuntimeChoice;
  onChange: (value: AgentRuntimeChoice) => void;
}) {
  const { t } = useText();
  const { servers, canChooseNewAgentModel } = useMobileWorkspace();
  const server = servers.find((candidate) => candidate.id === serverId);
  if (!canChooseNewAgentModel(serverId)) return null;
  return (
    <AgentRuntimeFields
      serverId={serverId}
      available={showsOnline(server)}
      saving={saving}
      hostDefault
      title={t("mobile.agent.groups.brain")}
      provider={value.provider}
      model={value.model}
      reasoningEffort={value.reasoningEffort}
      onChange={onChange}
    />
  );
}
