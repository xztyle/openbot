import {
  type AvatarHue,
  BROWSER_PROFILE_HUES,
  BROWSER_PROFILE_NAME_MAX,
  type BrowserProfileList,
  type BrowserProfileSummary,
  browserProfileName,
  canAdministerServer,
} from "@openbot/contracts/ipc";
import { BROWSER_PROFILES_CAPABILITY } from "@openbot/contracts/team-protocol/browser-profiles-v1";
import { hostBrowserProfileCalls } from "@openbot/team-client/browser-profiles-port";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import Globe from "lucide-react-native/icons/globe";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

function profileHueColor(hue: AvatarHue): string {
  return `hsl(${hue}, 68%, 50%)`;
}

/**
 * Server settings > Browser profiles:
 * Admin screen using `hostBrowserProfileCalls` to list profiles, create/rename/recolor/delete
 * profiles, clear cookies/site data, and inspect or update assigned agents.
 */
export function BrowserProfilesScreen() {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const isAdmin = canAdministerServer(server.role);
  const supported = read().hasServerCapability(serverId, BROWSER_PROFILES_CAPABILITY);
  const available = online && isAdmin && supported;

  const calls = useMemo(() => hostBrowserProfileCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [muted, foreground, accent, accentForeground, dangerForeground] = useThemeColor([
    "muted",
    "foreground",
    "accent",
    "accent-foreground",
    "danger-foreground",
  ]);
  const mutedColor = String(muted);
  const fgColor = String(foreground);
  const accentColor = String(accent);
  const accentFgColor = String(accentForeground);
  const dangerFgColor = String(dangerForeground);

  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);

  const [list, setList] = useState<BrowserProfileList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  // Detail / Edit modal state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editHue, setEditHue] = useState<AvatarHue>(BROWSER_PROFILE_HUES[0]);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [assigningAgentId, setAssigningAgentId] = useState<string | null>(null);

  const selectedProfile: BrowserProfileSummary | null = useMemo(
    () => (selectedId && list ? (list.profiles.find((item) => item.id === selectedId) ?? null) : null),
    [list, selectedId],
  );

  const loadProfiles = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await calls.list();
      setList(next);
    } catch (caught: unknown) {
      setError(errorMessage(caught, t("mobile.server.roles.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [available, calls, errorMessage, t]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const openProfile = useCallback((profile: BrowserProfileSummary) => {
    void haptics.selection();
    setSelectedId(profile.id);
    setEditName(profile.name);
    setEditHue(profile.hue);
  }, []);

  const createProfile = useCallback(async () => {
    const trimmed = browserProfileName(newName);
    if (!trimmed || creating || !available) return;
    void haptics.impact("medium");
    setCreating(true);
    try {
      await calls.create(trimmed);
      void haptics.notification("success");
      setNewName("");
      setCreateOpen(false);
      await loadProfiles();
    } catch (caught: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        caught,
        "maintenance",
        text.t("agentSettings.browserProfile.new"),
        text.errorMessage(caught, text.t("mobile.server.settings.updateFailed")),
      );
    } finally {
      setCreating(false);
    }
  }, [available, calls, creating, loadProfiles, newName]);

  const saveProfile = useCallback(async () => {
    if (!selectedProfile || saving || !available) return;
    const trimmed = browserProfileName(editName);
    if (!trimmed) return;
    const nameChanged = trimmed !== selectedProfile.name;
    const hueChanged = editHue !== selectedProfile.hue;
    if (!nameChanged && !hueChanged) return;
    void haptics.impact("medium");
    setSaving(true);
    try {
      await calls.update(
        nameChanged && hueChanged
          ? { profileId: selectedProfile.id, name: trimmed, hue: editHue }
          : nameChanged
            ? { profileId: selectedProfile.id, name: trimmed }
            : { profileId: selectedProfile.id, hue: editHue },
      );
      void haptics.notification("success");
      await loadProfiles();
    } catch (caught: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        caught,
        "maintenance",
        text.t("common.rename"),
        text.errorMessage(caught, text.t("mobile.server.settings.updateFailed")),
      );
    } finally {
      setSaving(false);
    }
  }, [available, calls, editHue, editName, loadProfiles, saving, selectedProfile]);

  const confirmClearProfile = useCallback(
    (profile: BrowserProfileSummary) => {
      Alert.alert(
        t("mobile.server.storage.clearCategory", { category: profile.name }),
        t("agentSettings.browserProfile.manageDescription"),
        [
          { text: t("common.cancel"), style: "cancel" },
          {
            text: t("mobile.server.storage.clear"),
            style: "destructive",
            onPress: () => {
              setClearing(true);
              calls
                .clear({ profileId: profile.id })
                .then(() => {
                  void haptics.notification("success");
                  return loadProfiles();
                })
                .catch((caught: unknown) => {
                  void haptics.notification("error");
                  const text = currentText();
                  showFailureAlert(
                    caught,
                    "maintenance",
                    text.t("mobile.server.storage.clearFailed"),
                    text.errorMessage(caught, text.t("mobile.server.storage.clearFailedBody")),
                  );
                })
                .finally(() => setClearing(false));
            },
          },
        ],
      );
    },
    [calls, loadProfiles, t],
  );

  const confirmDeleteProfile = useCallback(
    (profile: BrowserProfileSummary) => {
      Alert.alert(
        t("mobile.server.roles.deleteTitle", { name: profile.name }),
        t("agentSettings.browserProfile.manageDescription"),
        [
          { text: t("common.cancel"), style: "cancel" },
          {
            text: t("common.delete"),
            style: "destructive",
            onPress: () => {
              setDeleting(true);
              calls
                .remove(profile.id)
                .then(() => {
                  void haptics.notification("success");
                  setSelectedId(null);
                  return loadProfiles();
                })
                .catch((caught: unknown) => {
                  void haptics.notification("error");
                  const text = currentText();
                  showFailureAlert(
                    caught,
                    "maintenance",
                    text.t("common.delete"),
                    text.errorMessage(caught, text.t("mobile.server.settings.updateFailed")),
                  );
                })
                .finally(() => setDeleting(false));
            },
          },
        ],
      );
    },
    [calls, loadProfiles, t],
  );

  const toggleAgentAssignment = useCallback(
    async (agentId: string, assigned: boolean) => {
      if (!selectedProfile || assigningAgentId || !available) return;
      void haptics.selection();
      setAssigningAgentId(agentId);
      try {
        await calls.updateAgent({
          agentId,
          profile: assigned ? { kind: "shared" } : { kind: "profile", profileId: selectedProfile.id },
        });
        void haptics.notification("success");
        await loadProfiles();
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(
          caught,
          "maintenance",
          text.t("agentSettings.browserProfile.label"),
          text.errorMessage(caught, text.t("mobile.server.settings.updateFailed")),
        );
      } finally {
        setAssigningAgentId(null);
      }
    },
    [assigningAgentId, available, calls, loadProfiles, selectedProfile],
  );

  const agentSummaryText = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) return t("mobile.server.roles.agentCount", { count: 0 });
      const names = ids.map((id) => agentsById.get(id)?.name).filter((name): name is string => Boolean(name));
      if (names.length === 0) return t("mobile.server.roles.agentCount", { count: ids.length });
      const shown = names.slice(0, 3).join(", ");
      return names.length > 3 ? `${shown} +${names.length - 3}` : shown;
    },
    [agentsById, t],
  );

  if (!available) {
    return (
      <SettingsContent>
        <SettingsNote>
          {t(supported ? "mobile.server.roles.unavailable" : "mobile.browser.status.unsupported")}
        </SettingsNote>
      </SettingsContent>
    );
  }

  if (loading && !list) {
    return (
      <SettingsContent>
        <View className="items-center py-8">
          <ActivityIndicator />
        </View>
      </SettingsContent>
    );
  }

  const trimmedEditName = browserProfileName(editName);
  const editDirty =
    selectedProfile !== null &&
    trimmedEditName !== null &&
    (trimmedEditName !== selectedProfile.name || editHue !== selectedProfile.hue);

  return (
    <SettingsContent>
      <SettingsNote>{t("agentSettings.browserProfile.manageDescription")}</SettingsNote>

      {error ? (
        <SettingsSection footer={error}>
          <SettingsRow disclosure={false} onPress={() => void loadProfiles()}>
            <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      {list ? (
        <>
          <SettingsSection title={t("agentSettings.browserProfile.shared")}>
            <SettingsRow
              leading={<Globe size={18} color={mutedColor} />}
              supportingText={agentSummaryText(list.sharedAgentIds)}
              trailing={
                <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                  {t("mobile.server.roles.agentCount", { count: list.sharedAgentIds.length })}
                </Typography.Paragraph>
              }
            >
              <Typography.Paragraph>{t("agentSettings.browserProfile.shared")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title={t("agentSettings.browserProfile.manageTitle")}>
            {list.profiles.map((profile) => (
              <SettingsRow
                key={profile.id}
                leading={
                  <View className="size-3.5 rounded-full" style={{ backgroundColor: profileHueColor(profile.hue) }} />
                }
                supportingText={`${agentSummaryText(profile.agentIds)} · ${t("mobile.browser.tabs.button", { count: profile.tabCount })}`}
                onPress={() => openProfile(profile)}
              >
                <Typography.Paragraph numberOfLines={1}>{profile.name}</Typography.Paragraph>
              </SettingsRow>
            ))}

            <SettingsRow
              disclosure={false}
              leading={<Plus size={18} color={accentColor} />}
              onPress={() => {
                void haptics.selection();
                setNewName("");
                setCreateOpen(true);
              }}
            >
              <Typography.Paragraph className="text-accent" weight="medium">
                {t("agentSettings.browserProfile.new")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </>
      ) : null}

      {/* Create profile modal */}
      <Modal
        visible={createOpen}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!creating) setCreateOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-background"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <Typography.Paragraph weight="semibold" style={typeScale.body}>
              {t("agentSettings.browserProfile.new")}
            </Typography.Paragraph>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              disabled={creating}
              hitSlop={10}
              onPress={() => setCreateOpen(false)}
            >
              <X size={22} color={mutedColor} />
            </Pressable>
          </View>

          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-4 py-5"
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
            keyboardShouldPersistTaps="handled"
          >
            <TextInput
              value={newName}
              onChangeText={setNewName}
              placeholder={t("agentSettings.browserProfile.label")}
              placeholderTextColor={mutedColor}
              maxLength={BROWSER_PROFILE_NAME_MAX}
              autoFocus
              editable={!creating}
              {...selectionColorProps(fgColor)}
              className="rounded-xl border border-grouped-border bg-grouped px-3.5 py-3"
              style={{ color: fgColor }}
              onSubmitEditing={() => void createProfile()}
            />
            <Button
              variant="primary"
              isDisabled={!browserProfileName(newName) || creating}
              onPress={() => void createProfile()}
            >
              <Button.Label>{t(creating ? "common.saving" : "common.add")}</Button.Label>
            </Button>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* Profile detail / edit modal */}
      <Modal
        visible={selectedProfile !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (saving || clearing || deleting) return;
          setSelectedId(null);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-background"
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <View className="min-w-0 flex-1 flex-row items-center gap-2 pr-3">
              {selectedProfile ? (
                <View
                  className="size-3 rounded-full"
                  style={{ backgroundColor: profileHueColor(selectedProfile.hue) }}
                />
              ) : null}
              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                {selectedProfile?.name ?? ""}
              </Typography.Paragraph>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              disabled={saving || clearing || deleting}
              hitSlop={10}
              onPress={() => setSelectedId(null)}
            >
              <X size={22} color={mutedColor} />
            </Pressable>
          </View>

          {selectedProfile ? (
            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-5 px-4 py-4"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardShouldPersistTaps="handled"
            >
              {/* Rename + color */}
              <View className="gap-3 rounded-grouped bg-grouped px-4 py-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                  {t("common.rename")}
                </Typography.Paragraph>
                <TextInput
                  value={editName}
                  onChangeText={setEditName}
                  maxLength={BROWSER_PROFILE_NAME_MAX}
                  editable={!saving}
                  {...selectionColorProps(fgColor)}
                  className="rounded-xl border border-grouped-border bg-background px-3 py-2.5"
                  style={{ color: fgColor }}
                />
                <View className="flex-row flex-wrap items-center gap-2.5 pt-1">
                  {BROWSER_PROFILE_HUES.map((hue) => {
                    const selected = editHue === hue;
                    return (
                      <Pressable
                        key={hue}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        onPress={() => {
                          void haptics.selection();
                          setEditHue(hue);
                        }}
                        className="size-8 items-center justify-center rounded-full"
                        style={{ backgroundColor: profileHueColor(hue) }}
                      >
                        {selected ? <Check size={16} color={accentFgColor} strokeWidth={2.5} /> : null}
                      </Pressable>
                    );
                  })}
                </View>
                {editDirty ? (
                  <Button size="sm" variant="primary" isDisabled={saving} onPress={() => void saveProfile()}>
                    <Button.Label>{t(saving ? "common.saving" : "common.save")}</Button.Label>
                  </Button>
                ) : null}
              </View>

              {/* Status & cookies/site data */}
              <View className="gap-3 rounded-grouped bg-grouped px-4 py-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="medium">
                  {t("mobile.browser.tabs.button", { count: selectedProfile.tabCount })}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                  {t("agentSettings.browserProfile.manageDescription")}
                </Typography.Paragraph>
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={clearing || deleting}
                  onPress={() => confirmClearProfile(selectedProfile)}
                >
                  <Button.Label>
                    {t(clearing ? "mobile.server.storage.clearing" : "mobile.server.storage.clear")}
                  </Button.Label>
                </Button>
              </View>

              {/* Assigned agents */}
              <View className="gap-2">
                <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
                  {t("mobile.server.roles.agents")}
                </Typography.Paragraph>
                <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
                  {serverAgents.length === 0 ? (
                    <View className="px-4 py-3.5">
                      <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                        {t("mobile.server.roles.noAgents")}
                      </Typography.Paragraph>
                    </View>
                  ) : (
                    serverAgents.map((agent, index) => {
                      const assigned = selectedProfile.agentIds.includes(agent.id);
                      const busy = assigningAgentId === agent.id;
                      return (
                        <View key={agent.id}>
                          {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
                          <Pressable
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: assigned, disabled: assigningAgentId !== null }}
                            disabled={assigningAgentId !== null}
                            onPress={() => void toggleAgentAssignment(agent.id, assigned)}
                            className="flex-row items-center gap-3 px-4 py-3"
                            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                          >
                            <BloubAvatar
                              agentId={agent.id}
                              serverId={serverId}
                              hue={agent.avatarHue}
                              seed={agent.avatarSeed}
                              size={30}
                              animateIdle={false}
                            />
                            <Typography.Paragraph className="min-w-0 flex-1" numberOfLines={1}>
                              {agent.name}
                            </Typography.Paragraph>
                            {busy ? (
                              <ActivityIndicator size="small" />
                            ) : assigned ? (
                              <Check size={18} color={accentColor} strokeWidth={2.2} />
                            ) : null}
                          </Pressable>
                        </View>
                      );
                    })
                  )}
                </View>
              </View>

              {/* Delete profile */}
              <Button
                variant="danger"
                isDisabled={deleting || clearing}
                onPress={() => confirmDeleteProfile(selectedProfile)}
              >
                <Trash2 size={16} color={dangerFgColor} />
                <Button.Label>{t(deleting ? "common.deleting" : "common.delete")}</Button.Label>
              </Button>
            </ScrollView>
          ) : null}
        </KeyboardAvoidingView>
      </Modal>
    </SettingsContent>
  );
}
