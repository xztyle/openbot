import { WORKSPACE_SIDEBAR_SECTION_NAME_LENGTH } from "@openbot/contracts/ipc";
import { newSectionId, withNewSection, withSectionName } from "@openbot/team-client/workspace-sidebar-state";
import * as Crypto from "expo-crypto";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import X from "lucide-react-native/icons/x";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useServerSidebar } from "@/features/workspace/components/use-workspace-spaces";
import { useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { AndroidHeaderButton } from "@/shared/components/android-header-button";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

export function SectionFormScreen() {
  const { t, errorMessage } = useText();
  const { serverId, sectionId, mode, conversationId } = useLocalSearchParams<{
    serverId: string;
    sectionId?: string;
    mode?: string;
    conversationId?: string;
  }>();
  const isWorkspaceMode = mode === "workspace";
  const { servers, sidebarByServer, mutateSidebarLayout, sidebarStore } = useMobileWorkspace();
  const workspaceSidebar = useServerSidebar(serverId);
  const layout = sidebarByServer[serverId]?.layout;
  const legacySection = layout?.sections.find((item) => item.id === sectionId);
  const workspaceSection = workspaceSidebar.prefs.sections?.find((item) => item.id === sectionId);
  const section = isWorkspaceMode ? workspaceSection : legacySection;
  const maxLength = isWorkspaceMode ? WORKSPACE_SIDEBAR_SECTION_NAME_LENGTH : 40;
  const [initialName] = useState(section?.name ?? "");
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const trimmed = name.trim();
  const dirty = trimmed !== initialName;
  const duplicateWorkspaceName =
    isWorkspaceMode &&
    (workspaceSidebar.prefs.sections ?? []).some(
      (item) => item.id !== sectionId && item.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
    );
  const available = isWorkspaceMode
    ? !sectionId || Boolean(workspaceSection)
    : Boolean(layout) &&
      servers.some((server) => server.id === serverId && showsOnline(server)) &&
      (!sectionId || Boolean(legacySection));
  const valid = trimmed.length > 0 && trimmed.length <= maxLength && !duplicateWorkspaceName;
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
  async function save() {
    if (!available || !valid || !dirty || pending.current || finished) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      if (isWorkspaceMode) {
        sidebarStore.save(serverId, (prefs) =>
          sectionId
            ? withSectionName(prefs, sectionId, trimmed)
            : withNewSection(prefs, newSectionId(Crypto.randomUUID), trimmed, conversationId),
        );
      } else {
        await mutateSidebarLayout(
          serverId,
          sectionId ? { type: "rename", sectionId, name: trimmed } : { type: "create", name: trimmed },
        );
      }
      void haptics.notification("success");
      setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("mobile.agent.sectionForm.saveFailed")));
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-5 px-5 pb-safe-offset-5 pt-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen
        options={{
          title: t(
            isWorkspaceMode
              ? sectionId
                ? "workspace.sidebar.section.renameTitle"
                : "workspace.sidebar.section.createTitle"
              : sectionId
                ? "mobile.agent.sectionForm.renameTitle"
                : "mobile.agent.sectionForm.newTitle",
          ),
        }}
      />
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
        canSave={available && valid && !finished}
        pending={saving}
        label={t(sectionId ? "mobile.agent.sectionForm.save" : "mobile.agent.sectionForm.create")}
        onSave={() => void save()}
      />
      <SheetFormField
        label={t(isWorkspaceMode ? "workspace.sidebar.section.name" : "mobile.agent.sectionForm.name")}
        placeholder={isWorkspaceMode ? t("workspace.sidebar.section.namePlaceholder") : undefined}
        hint={isWorkspaceMode ? t("workspace.sidebar.section.description") : undefined}
        value={name}
        onChangeText={setName}
        editable={!saving}
        maxLength={maxLength}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => void save()}
      />
      {duplicateWorkspaceName ? (
        <Typography.Paragraph className="text-danger-text">
          {t("workspace.sidebar.section.nameTaken", { name: trimmed })}
        </Typography.Paragraph>
      ) : null}
      {!available ? (
        <Typography.Paragraph className="text-muted">{t("mobile.agent.sectionForm.unavailable")}</Typography.Paragraph>
      ) : null}
      {error ? <Typography.Paragraph className="text-danger-text">{error}</Typography.Paragraph> : null}
    </SheetScrollView>
  );
}
