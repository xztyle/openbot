import { canAdministerServer, GENERAL_SPACE_ID, type WorkspaceSpace } from "@openbot/contracts/ipc";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { Stack } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Plus from "lucide-react-native/icons/plus";
import { useCallback, useMemo, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useChannels } from "@/features/channels/components/use-channels";
import { isSoleAgentDmChannel } from "@/features/channels/model/channel-reader";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { SpaceBadge } from "@/features/spaces/components/space-badge";
import { agentSpaceFromSnapshot, channelSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces, useSpaceUnreadSummary } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { AndroidHeaderButton } from "@/shared/components/android-header-button";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { backGuarded, pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";

export function SpaceSwitcherScreen() {
  const { t } = useText();
  const { theme } = useUniwind();
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const spaces = useServerSpaces(activeServer.id);
  const unreadSummary = useSpaceUnreadSummary(activeServer.id);
  const channelsState = useChannels(activeServer.id);
  const accent = String(useCSSVariable("--openbot-accent"));
  const muted = String(useThemeColor("muted"));
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = canAdministerServer(activeServer.role) && forkHost && online;

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const openChannels = useMemo(
    () => channelsState.channels.filter((channel) => !channel.archived && !isSoleAgentDmChannel(channel)),
    [channelsState.channels],
  );

  const spaceStats = useMemo(() => {
    const map = new Map<string, { agents: number; sleeping: number; channels: number }>();
    for (const space of spaces.data.spaces) {
      map.set(space.id, { agents: 0, sleeping: 0, channels: 0 });
    }
    const snapshot = {
      available: spaces.available,
      data: spaces.data,
      placed: spaces.placed,
      currentSpaceId: GENERAL_SPACE_ID,
      settled: true,
    };
    for (const agent of serverAgents) {
      const spaceId = agentSpaceFromSnapshot(snapshot, agent.id);
      const entry = map.get(spaceId);
      if (entry) {
        entry.agents += 1;
        if (agent.sleepingSince) entry.sleeping += 1;
      }
    }
    for (const channel of openChannels) {
      const spaceId = channelSpaceFromSnapshot(snapshot, channel.id);
      const entry = map.get(spaceId);
      if (entry) entry.channels += 1;
    }
    return map;
  }, [openChannels, serverAgents, spaces.available, spaces.data, spaces.placed]);

  const handleSelectSpace = useCallback(
    (spaceId: string) => {
      workspace().spacesStore.selectSpace(serverId, spaceId);
      backGuarded();
    },
    [serverId, workspace],
  );

  const runAction = useCallback(
    async (
      task: () => Promise<unknown>,
      errorKey: "workspace.spaces.saveFailed" | "workspace.spaces.deleteFailed" | "efficiency.sleep.failed",
    ) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      try {
        await task();
        void haptics.notification("success");
      } catch (cause) {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(cause, "settings", text.t(errorKey), text.errorMessage(cause, text.t(errorKey)));
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [],
  );

  const handleReorder = useCallback(
    (spaceId: string, delta: -1 | 1) => {
      const ids = spaces.data.spaces.map((space) => space.id);
      const index = ids.indexOf(spaceId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= ids.length) return;
      const next = [...ids];
      const [moved] = next.splice(index, 1);
      if (!moved) return;
      next.splice(target, 0, moved);
      void runAction(
        () => workspace().spacesStore.act(serverId, { kind: "reorder", spaceIds: next }),
        "workspace.spaces.saveFailed",
      );
    },
    [runAction, serverId, spaces.data.spaces, workspace],
  );

  const handleToggleSleep = useCallback(
    (spaceId: string, sleepNow: boolean) => {
      void runAction(async () => {
        const calls = hostEfficiencyCalls(() => workspace().teamApi(serverId));
        await calls.sleep({ kind: "space", id: spaceId }, sleepNow);
        await workspace().refreshServer(serverId);
      }, "efficiency.sleep.failed");
    },
    [runAction, serverId, workspace],
  );

  const handleDelete = useCallback(
    (space: WorkspaceSpace) => {
      const stats = spaceStats.get(space.id) ?? { agents: 0, sleeping: 0, channels: 0 };
      if (stats.agents > 0 || stats.channels > 0) {
        pushGuarded({ pathname: "/space-switcher/delete", params: { serverId, spaceId: space.id } });
        return;
      }
      Alert.alert(t("workspace.spaces.deleteTitle", { name: space.name }), t("workspace.spaces.deleteEmpty"), [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("workspace.spaces.deleteButton"),
          style: "destructive",
          onPress: () =>
            void runAction(
              () => workspace().spacesStore.act(serverId, { kind: "delete", spaceId: space.id }),
              "workspace.spaces.deleteFailed",
            ),
        },
      ]);
    },
    [runAction, serverId, spaceStats, t, workspace],
  );

  const menuActionsBySpaceId = useMemo(() => {
    const byId = new Map<string, MenuAction[]>();
    if (!isAdmin) return byId;
    const total = spaces.data.spaces.length;
    for (const [index, space] of spaces.data.spaces.entries()) {
      const stats = spaceStats.get(space.id) ?? { agents: 0, sleeping: 0, channels: 0 };
      const allAsleep = stats.agents > 0 && stats.sleeping === stats.agents;
      const isGeneral = space.id === GENERAL_SPACE_ID;
      const actions: MenuAction[] = [
        { id: "edit", title: t("workspace.spaces.edit"), image: "pencil", attributes: { disabled: busy } },
        {
          id: "move",
          title: t("workspace.spaces.moveToSpace"),
          image: "folder",
          attributes: { disabled: busy },
        },
      ];
      if (stats.agents > 0) {
        actions.push({
          id: allAsleep ? "wake" : "sleep",
          title: t(allAsleep ? "efficiency.sleep.spaceWake" : "efficiency.sleep.space"),
          image: allAsleep ? "sun.max" : "moon",
          attributes: { disabled: busy },
        });
      }
      if (total > 1) {
        actions.push({
          id: "order",
          title: "",
          displayInline: true,
          subactions: [
            {
              id: "up",
              title: t("workspace.sidebar.moveUp"),
              image: "arrow.up",
              attributes: { disabled: busy || index <= 0 },
            },
            {
              id: "down",
              title: t("workspace.sidebar.moveDown"),
              image: "arrow.down",
              attributes: { disabled: busy || index >= total - 1 },
            },
          ],
        });
      }
      if (!isGeneral) {
        actions.push({
          id: "danger",
          title: "",
          displayInline: true,
          subactions: [
            {
              id: "delete",
              title: t("workspace.spaces.delete"),
              image: "trash",
              attributes: { destructive: true, disabled: busy },
            },
          ],
        });
      }
      byId.set(space.id, actions);
    }
    return byId;
  }, [busy, isAdmin, spaceStats, spaces.data.spaces, t]);

  const openCreateSpace = () => {
    void haptics.impact("soft");
    pushGuarded({ pathname: "/space-switcher/edit", params: { serverId } });
  };

  return (
    <SettingsContent>
      {isAdmin && isAndroid ? (
        <AndroidHeaderButton
          placement="right"
          icon={Plus}
          accessibilityLabel={t("workspace.spaces.create")}
          disabled={busy}
          onPress={openCreateSpace}
        />
      ) : isAdmin ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={isIOS ? "plus" : undefined}
            accessibilityLabel={t("workspace.spaces.create")}
            disabled={busy}
            onPress={openCreateSpace}
          >
            {t("workspace.spaces.create")}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}

      <SettingsSection title={activeServer.name}>
        {spaces.data.spaces.map((space) => {
          const selected = space.id === spaces.currentSpaceId;
          const summary = unreadSummary.bySpace[space.id];
          const stats = spaceStats.get(space.id) ?? { agents: 0, sleeping: 0, channels: 0 };
          const allAsleep = stats.agents > 0 && stats.sleeping === stats.agents;
          const supportingParts = [
            t("workspace.spaces.agentCount", { count: stats.agents }),
            ...(allAsleep ? [t("efficiency.sleep.label")] : []),
          ];

          return (
            <SettingsRow
              key={space.id}
              checked={selected}
              disclosure={false}
              disabled={busy}
              onPress={() => handleSelectSpace(space.id)}
              leading={<SpaceBadge name={space.name} icon={space.icon} hue={space.hue} size={32} />}
              supportingText={supportingParts.join(" · ")}
              trailing={
                <View className="flex-row items-center gap-2">
                  {summary && summary.mentions > 0 ? (
                    <View className="min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5">
                      <Typography.Paragraph
                        weight="semibold"
                        className="text-accent-foreground"
                        style={{ fontSize: 11, lineHeight: 13 }}
                      >
                        {summary.mentions > 99 ? "99+" : String(summary.mentions)}
                      </Typography.Paragraph>
                    </View>
                  ) : summary?.unread ? (
                    <View className="size-2 rounded-full bg-accent" />
                  ) : null}
                  {selected ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
                  {isAdmin ? (
                    <MenuView
                      colorScheme={isDarkTheme(theme) ? "dark" : "light"}
                      actions={menuActionsBySpaceId.get(space.id) ?? []}
                      onPressAction={({ nativeEvent }) => {
                        const action = nativeEvent.event;
                        if (action === "edit")
                          pushGuarded({ pathname: "/space-switcher/edit", params: { serverId, spaceId: space.id } });
                        else if (action === "move")
                          pushGuarded({ pathname: "/space-switcher/move", params: { serverId, spaceId: space.id } });
                        else if (action === "up") handleReorder(space.id, -1);
                        else if (action === "down") handleReorder(space.id, 1);
                        else if (action === "sleep") handleToggleSleep(space.id, true);
                        else if (action === "wake") handleToggleSleep(space.id, false);
                        else if (action === "delete") handleDelete(space);
                      }}
                    >
                      <View
                        accessible
                        accessibilityRole="button"
                        accessibilityLabel={t("workspace.spaces.menu", { name: space.name })}
                        className="size-8 items-center justify-center rounded-full"
                        hitSlop={6}
                      >
                        <Ellipsis size={18} color={muted} />
                      </View>
                    </MenuView>
                  ) : null}
                </View>
              }
            >
              <Typography.Paragraph weight={selected ? "semibold" : "normal"} numberOfLines={1}>
                {space.name}
              </Typography.Paragraph>
            </SettingsRow>
          );
        })}
      </SettingsSection>

      {isAdmin ? (
        <SettingsSection footer={t("workspace.spaces.dialogDescription")}>
          <SettingsRow
            disabled={busy}
            disclosure={false}
            leading={<Plus size={18} color={accent} strokeWidth={2.2} />}
            onPress={openCreateSpace}
          >
            <Typography.Paragraph className="text-accent-text" weight="medium">
              {t("workspace.spaces.create")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}
