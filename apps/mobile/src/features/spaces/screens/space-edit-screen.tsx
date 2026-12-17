import { AVATAR_HUE_CHOICES, avatarHueSwatch } from "@openbot/brand/bloub-avatar";
import { type AvatarHue, SPACE_ICON_LIMIT, SPACE_NAME_LIMIT } from "@openbot/contracts/ipc";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Button, Typography } from "heroui-native";
import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { HUE_LABELS } from "@/features/agents/components/agent-appearance-picker";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SpaceBadge } from "@/features/spaces/components/space-badge";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const EMOJI_PRESETS = ["🚀", "💼", "🧪", "🎨", "📈", "🛠️", "📣", "🏠"] as const;

export function SpaceEditScreen() {
  const { t, errorMessage } = useText();
  const params = useLocalSearchParams<{ serverId?: string; spaceId?: string }>();
  const workspace = useMobileWorkspaceReader();
  const [serverId] = useState(() => params.serverId ?? workspace().activeServer.id);
  const spaceId = params.spaceId;
  const spaces = useServerSpaces(serverId);
  const isOwner = useMobileWorkspaceSelector(
    (current) => current.servers.find((item) => item.id === serverId)?.role === "owner",
  );
  const existing = spaceId ? spaces.data.spaces.find((space) => space.id === spaceId) : undefined;
  const online = useMobileWorkspaceSelector((current) =>
    current.servers.some((server) => server.id === serverId && showsOnline(server)),
  );

  const [initialName] = useState(existing?.name ?? "");
  const [initialIcon] = useState(existing?.icon ?? "");
  const [initialHue] = useState<AvatarHue | null>(existing?.hue ?? null);

  const [name, setName] = useState(initialName);
  const [icon, setIcon] = useState(initialIcon);
  const [hue, setHue] = useState<AvatarHue | null>(initialHue);
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const isCreate = !spaceId;
  const trimmedName = name.trim();
  const trimmedIcon = icon.trim();
  const normalizedIcon = trimmedIcon.length > 0 ? trimmedIcon : null;
  const dirty =
    trimmedName !== initialName.trim() || (normalizedIcon ?? "") !== initialIcon.trim() || hue !== initialHue;
  const valid =
    trimmedName.length > 0 && trimmedName.length <= SPACE_NAME_LIMIT && trimmedIcon.length <= SPACE_ICON_LIMIT;
  const available = online && (isCreate || Boolean(existing));

  usePreventRemove(!discarding && !finished && (dirty || saving), ({ repeat }) => {
    if (pending.current) return;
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

  async function save() {
    if (!available || !valid || !dirty || pending.current || finished) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await workspace().spacesStore.act(
        serverId,
        isCreate
          ? { kind: "create", name: trimmedName, icon: normalizedIcon, hue }
          : { kind: "update", spaceId, name: trimmedName, icon: normalizedIcon, hue },
      );
      if (isCreate && result.createdSpaceId) {
        workspace().spacesStore.selectSpace(serverId, result.createdSpaceId);
      }
      void haptics.notification("success");
      setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.spaces.saveFailed")));
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-5 px-5 pt-5 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: t(isCreate ? "workspace.spaces.createTitle" : "workspace.spaces.editTitle") }} />
      <SheetSaveAction
        dirty={dirty}
        canSave={available && valid && !finished}
        pending={saving}
        label={t(isCreate ? "workspace.spaces.createButton" : "common.save")}
        onSave={() => void save()}
      />

      <View className="items-center py-2">
        <SpaceBadge name={trimmedName || t("workspace.spaces.general")} icon={normalizedIcon} hue={hue} size={64} />
      </View>

      <SheetFormField
        label={t("workspace.spaces.name")}
        placeholder={t("workspace.spaces.namePlaceholder")}
        hint={t("workspace.spaces.nameHint")}
        appearance="soft"
        value={name}
        onChangeText={setName}
        editable={!saving}
        maxLength={SPACE_NAME_LIMIT}
        autoFocus={isCreate}
        returnKeyType="done"
        onSubmitEditing={() => void save()}
      />

      <View className="gap-2">
        <SheetFormField
          label={t("workspace.spaces.emoji")}
          placeholder={t("workspace.spaces.pickEmoji")}
          hint={t("workspace.spaces.emojiHint")}
          appearance="soft"
          value={icon}
          onChangeText={setIcon}
          editable={!saving}
          maxLength={SPACE_ICON_LIMIT}
          trailing={
            normalizedIcon ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("workspace.spaces.removeEmoji")}
                disabled={saving}
                onPress={() => {
                  void haptics.selection();
                  setIcon("");
                }}
                className="px-3 py-2"
              >
                <Typography.Paragraph type="body-xs" className="text-muted">
                  {t("common.remove")}
                </Typography.Paragraph>
              </Pressable>
            ) : null
          }
        />
        <View className="flex-row flex-wrap gap-2 px-1">
          {EMOJI_PRESETS.map((preset) => {
            const selected = trimmedIcon === preset;
            return (
              <Button
                key={preset}
                isIconOnly
                variant={selected ? "secondary" : "ghost"}
                isDisabled={saving}
                accessibilityRole="radio"
                accessibilityLabel={preset}
                accessibilityState={{ checked: selected, disabled: saving }}
                onPress={() => {
                  void haptics.selection();
                  setIcon(selected ? "" : preset);
                }}
              >
                <Typography.Paragraph style={{ fontSize: 18, lineHeight: 22 }}>{preset}</Typography.Paragraph>
              </Button>
            );
          })}
        </View>
      </View>

      <View className="gap-2">
        <Typography type="body-xs" className="px-4 text-grouped-secondary">
          {t("workspace.spaces.color")}
        </Typography>
        <View
          className="flex-row flex-wrap items-center gap-2 px-1"
          accessibilityRole="radiogroup"
          accessibilityLabel={t("workspace.spaces.color")}
        >
          <Button
            isIconOnly
            variant={hue === null ? "secondary" : "ghost"}
            accessibilityRole="radio"
            accessibilityLabel={t("workspace.spaces.noColor")}
            accessibilityState={{ checked: hue === null, disabled: saving }}
            isDisabled={saving}
            onPress={() => {
              void haptics.selection();
              setHue(null);
            }}
          >
            <View className="size-6 rounded-full border border-grouped-border bg-control" />
          </Button>
          {AVATAR_HUE_CHOICES.map((option) => {
            const checked = hue !== null && avatarHueSwatch(hue) === avatarHueSwatch(option.hue);
            return (
              <Button
                key={option.hue}
                isIconOnly
                variant={checked ? "secondary" : "ghost"}
                accessibilityRole="radio"
                accessibilityLabel={t(HUE_LABELS[option.hue])}
                accessibilityState={{ checked, disabled: saving }}
                isDisabled={saving}
                onPress={() => {
                  void haptics.selection();
                  setHue(option.hue);
                }}
              >
                <View className="size-6 rounded-full" style={{ backgroundColor: avatarHueSwatch(option.hue) }} />
              </Button>
            );
          })}
        </View>
        <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
          {t("workspace.spaces.colorHint")}
        </Typography.Paragraph>
      </View>

      {existing ? (
        <SettingsSection>
          <SettingsRow
            onPress={() =>
              pushGuarded({ pathname: "/space-switcher/privacy", params: { serverId, spaceId: existing.id } })
            }
          >
            <Typography.Paragraph>{t("handsFree.open")}</Typography.Paragraph>
          </SettingsRow>
          {isOwner ? (
            <SettingsRow
              onPress={() =>
                pushGuarded({ pathname: "/space-switcher/wallets", params: { serverId, spaceId: existing.id } })
              }
            >
              <Typography.Paragraph>{t("wallets.title")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </SheetScrollView>
  );
}
