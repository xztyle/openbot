import { AGENT_ACCESS_LEVELS, AGENT_ACCESS_ROLE_NAME_LIMIT, type AgentAccessLevel } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Alert, Pressable, TextInput, View } from "react-native";
import { useUniwind } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { everyoneLevel, roleLevel, useServerRoles } from "@/features/servers/model/use-server-roles";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { SheetFlatList } from "@/shared/components/sheet-flat-list";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

const LEVEL_KEYS = {
  none: "mobile.server.roles.level.none",
  view: "mobile.server.roles.level.view",
  chat: "mobile.server.roles.level.chat",
  manage: "mobile.server.roles.level.manage",
} as const satisfies Record<AgentAccessLevel, MobileTextKey>;

const SEARCH_THRESHOLD = 10;

interface RoleAgentRowProps {
  agent: MobileAgent;
  value: AgentAccessLevel;
  options: { value: AgentAccessLevel; label: string }[];
  enabled: boolean;
  dark: boolean;
  roleTitle: string;
  first: boolean;
  last: boolean;
  onChange: (agentId: string, next: AgentAccessLevel) => void;
}

const RoleAgentRow = memo(function RoleAgentRow({
  agent,
  value,
  options,
  enabled,
  dark,
  roleTitle,
  first,
  last,
  onChange,
}: RoleAgentRowProps) {
  const { t } = useText();
  const handleChange = useCallback(
    (next: AgentAccessLevel) => {
      onChange(agent.id, next);
    },
    [agent.id, onChange],
  );
  return (
    <View
      className={`overflow-hidden bg-grouped ${first ? "rounded-t-grouped" : ""} ${last ? "rounded-b-grouped" : ""}`}
      style={{ borderCurve: "continuous" }}
    >
      <SettingsRow
        disclosure={false}
        leading={
          <BloubAvatarThumbnail
            agentId={agent.id}
            serverId={agent.serverId}
            hue={agent.avatarHue}
            seed={agent.avatarSeed}
            name={agent.name}
            title={agent.title}
            size={36}
          />
        }
        trailing={
          <SettingsPicker
            value={value}
            options={options}
            enabled={enabled}
            dark={dark}
            label={t("mobile.server.roles.agentLevel", { role: roleTitle, agent: agent.name })}
            onChange={handleChange}
          />
        }
      >
        <Typography.Paragraph numberOfLines={1}>{agent.name}</Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

function RoleRowSeparator() {
  return (
    <View className="bg-grouped">
      <View className="ml-4 h-px bg-grouped-border" />
    </View>
  );
}

/**
 * Server sheet > Server settings > Roles > one role, or Everyone: the access that it gives to each agent.
 * Each level saves at once. A role also has its name, which saves with the header action, and Delete.
 */
export function ServerRoleScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const [foreground, muted, controlBackground] = useThemeColor(["foreground", "muted", "default"]);
  const {
    serverId,
    roleId,
    everyone: everyonePage,
  } = useLocalSearchParams<{
    serverId: string;
    roleId?: string;
    everyone?: string;
  }>();
  const { available, roles, action, everyone, list, agents, save } = useServerRoles(serverId);
  const role = roleId ? list?.find((candidate) => candidate.id === roleId) : undefined;
  const [draftName, setDraftName] = useState<string | undefined>();
  const [query, setQuery] = useState("");
  const name = draftName ?? role?.name ?? "";
  const trimmed = name.trim();
  const dirty = Boolean(role) && draftName !== undefined && trimmed !== role?.name;
  /** True after Delete: the page leaves without the question about the name. */
  const leaving = useRef(false);

  const levelOptions = useMemo(() => AGENT_ACCESS_LEVELS.map((value) => ({ value, label: t(LEVEL_KEYS[value]) })), [t]);
  const filteredAgents = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return agents;
    return agents.filter((agent) => `${agent.name} ${agent.title ?? ""}`.toLowerCase().includes(needle));
  }, [agents, query]);

  const setLevel = useCallback(
    (agentId: string, next: AgentAccessLevel) => {
      if (!everyone) return;
      const current = role ? roleLevel(role, agentId) : everyoneLevel(everyone, agentId);
      if (next === current) return;
      void haptics.selection();
      void save((change) => {
        if (!role) {
          change.everyone[agentId] = next;
          return;
        }
        const target = change.roles.find((candidate) => candidate.id === role.id);
        if (target) target.agents[agentId] = next;
      });
    },
    [everyone, role, save],
  );

  // Discard turns prevention off before it repeats the action, so the hook does not warn.
  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && dirty, ({ repeat }) => {
    if (leaving.current) {
      setDiscarding(true);
      repeat();
      return;
    }
    void haptics.notification("warning");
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

  const dark = isDarkTheme(theme);
  const title = role ? role.name : t("mobile.server.roles.everyone");
  const filteredCount = filteredAgents.length;
  const keyExtractor = useCallback((agent: MobileAgent) => agent.id, []);
  const renderAgentRow = useCallback(
    ({ item, index }: { item: MobileAgent; index: number }) => (
      <RoleAgentRow
        agent={item}
        value={role ? roleLevel(role, item.id) : everyone ? everyoneLevel(everyone, item.id) : "none"}
        options={levelOptions}
        enabled={!action.isPending}
        dark={dark}
        roleTitle={title}
        first={index === 0}
        last={index === filteredCount - 1}
        onChange={setLevel}
      />
    ),
    [action.isPending, dark, everyone, filteredCount, levelOptions, role, setLevel, title],
  );

  if (!available || !everyone || !list || !(role || everyonePage))
    return (
      <SettingsContent>
        <SettingsNote>
          {!available
            ? t("mobile.server.roles.unavailable")
            : roles.isError
              ? errorMessage(roles.error, t("mobile.server.roles.loadFailed"))
              : !everyone || !list
                ? t("mobile.server.roles.loading")
                : t("mobile.server.roles.gone")}
        </SettingsNote>
      </SettingsContent>
    );

  const footerText = action.error
    ? errorMessage(action.error, t("mobile.server.roles.saveFailed"))
    : t(role ? "mobile.server.roles.roleHint" : "mobile.server.roles.everyoneHint");

  return (
    <>
      {role ? (
        <SheetSaveAction
          dirty={dirty}
          canSave={trimmed.length > 0}
          pending={action.isPending}
          onSave={() =>
            void save((change) => {
              const target = change.roles.find((candidate) => candidate.id === role.id);
              if (target) target.name = trimmed;
            }).then((saved) => {
              if (saved) setDraftName(undefined);
            })
          }
        />
      ) : null}
      <SheetFlatList
        scrollEdgeEffect={false}
        data={filteredAgents}
        keyExtractor={keyExtractor}
        renderItem={renderAgentRow}
        ItemSeparatorComponent={RoleRowSeparator}
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        removeClippedSubviews={isAndroid}
        contentContainerClassName="px-4 pb-safe-offset-5 pt-5"
        ListHeaderComponent={
          <View className="gap-5 pb-2">
            {role ? (
              <SheetFormField
                label={t("mobile.server.roles.name")}
                autoCapitalize="words"
                maxLength={AGENT_ACCESS_ROLE_NAME_LIMIT}
                value={name}
                editable={!action.isPending}
                onChangeText={setDraftName}
              />
            ) : null}
            <View className="gap-2">
              <Typography type="body-xs" className="px-4 text-grouped-secondary">
                {t("mobile.server.roles.agents")}
              </Typography>
              {agents.length > SEARCH_THRESHOLD ? (
                <View
                  className="flex-row items-center gap-2 rounded-2xl px-3 py-2"
                  style={{ backgroundColor: String(controlBackground), borderCurve: "continuous" }}
                >
                  <Search size={17} color={String(muted)} strokeWidth={2} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder={t("workspace.fleet.search")}
                    placeholderTextColor={String(muted)}
                    accessibilityLabel={t("workspace.fleet.search")}
                    returnKeyType="search"
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={{ flex: 1, color: String(foreground), fontSize: 15, paddingVertical: 2 }}
                  />
                  {query.length > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("common.close")}
                      hitSlop={8}
                      onPress={() => setQuery("")}
                    >
                      <X size={16} color={String(muted)} strokeWidth={2} />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          </View>
        }
        ListEmptyComponent={
          <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
            <SettingsRow disclosure={false}>
              <Typography.Paragraph className="text-grouped-secondary">
                {t(agents.length === 0 ? "mobile.server.roles.noAgents" : "workspace.search.noResultsTitle")}
              </Typography.Paragraph>
            </SettingsRow>
          </View>
        }
        ListFooterComponent={
          <View className="gap-7 pt-2">
            <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
              {footerText}
            </Typography.Paragraph>
            {role ? (
              <SettingsSection>
                <SettingsRow
                  disclosure={false}
                  disabled={action.isPending}
                  onPress={() =>
                    Alert.alert(
                      t("mobile.server.roles.deleteTitle", { name: role.name }),
                      t("mobile.server.roles.deleteBody"),
                      [
                        { text: t("common.cancel"), style: "cancel" },
                        {
                          text: t("mobile.server.roles.delete"),
                          style: "destructive",
                          onPress: () =>
                            void save((change) => {
                              change.roles = change.roles.filter((candidate) => candidate.id !== role.id);
                            }).then((deleted) => {
                              if (!deleted) return;
                              leaving.current = true;
                              router.back();
                            }),
                        },
                      ],
                    )
                  }
                >
                  <Typography.Paragraph className="text-danger-text">
                    {t("mobile.server.roles.delete")}
                  </Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>
            ) : null}
          </View>
        }
      />
    </>
  );
}
