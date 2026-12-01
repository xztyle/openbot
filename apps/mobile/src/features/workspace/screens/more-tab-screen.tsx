import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Calendar from "lucide-react-native/icons/calendar";
import ChartColumn from "lucide-react-native/icons/chart-column";
import FolderKanban from "lucide-react-native/icons/folder-kanban";
import Layers3 from "lucide-react-native/icons/layers";
import Settings from "lucide-react-native/icons/settings";
import Settings2 from "lucide-react-native/icons/settings-2";
import ShoppingBag from "lucide-react-native/icons/shopping-bag";
import SquareCheck from "lucide-react-native/icons/square-check";
import UsersRound from "lucide-react-native/icons/users-round";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppDrawer } from "@/features/servers/components/app-drawer-shell";
import { ServerAvatar } from "@/features/servers/components/server-avatar";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { serverStatusLabel } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";

/**
 * More tab: native grouped `ListGroup` linking to Server Drawer/Switcher, Spaces, Tasks,
 * Routines, Usage, Marketplace, Members, Server settings, and App Settings.
 */
export function MoreTabScreen() {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const { openDrawer } = useAppDrawer();
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const canUseTasks = useMobileWorkspaceSelector((current) => current.canUseTasks);
  const spaces = useServerSpaces(activeServer.id);
  const muted = String(useThemeColor("muted"));

  const serverId = activeServer.id;
  const tasksSupported = canUseTasks(serverId);
  const statusText = serverStatusLabel(activeServer, t);
  const currentSpace = spaces.data.spaces.find((space) => space.id === spaces.currentSpaceId) ?? spaces.data.spaces[0];

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar />
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-6 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
      >
        <SettingsSection title={t("workspace.phone.server")}>
          <SettingsRow
            leading={<ServerAvatar server={activeServer} size={36} />}
            supportingText={statusText}
            onPress={openDrawer}
          >
            <Typography.Paragraph weight="semibold" numberOfLines={1}>
              {activeServer.name}
            </Typography.Paragraph>
          </SettingsRow>
          <SettingsRow leading={<Layers3 size={19} color={muted} strokeWidth={1.8} />} onPress={openDrawer}>
            <Typography.Paragraph>{t("mobile.server.drawer.title")}</Typography.Paragraph>
          </SettingsRow>
          {workspace().isForkHost(serverId) ? (
            <SettingsRow
              leading={<FolderKanban size={19} color={muted} strokeWidth={1.8} />}
              supportingText={currentSpace?.name}
              onPress={() => router.push("/space-switcher")}
            >
              <Typography.Paragraph>{t("workspace.spaces.label")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>

        <SettingsSection title={t("workspace.phone.views")}>
          {tasksSupported ? (
            <SettingsRow
              leading={<SquareCheck size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => router.push({ pathname: "/server-tasks", params: { serverId } })}
            >
              <Typography.Paragraph>{t("mobile.app.route.tasks")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
          <SettingsRow
            leading={<Calendar size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => router.push({ pathname: "/server-routines", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.routines")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<ChartColumn size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => router.push({ pathname: "/server-usage", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.usage")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<ShoppingBag size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => router.push({ pathname: "/server-marketplace", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.marketplace")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<UsersRound size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => router.push({ pathname: "/server-settings/members", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.members")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection>
          <SettingsRow
            leading={<Settings2 size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => router.push({ pathname: "/server-settings", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.server.drawer.serverSettings")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<Settings size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => router.push("/settings")}
          >
            <Typography.Paragraph>{t("mobile.app.route.settings")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      </ScrollView>
    </View>
  );
}
