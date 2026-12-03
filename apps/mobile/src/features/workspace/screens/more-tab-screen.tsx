import { canAdministerServer } from "@openbot/contracts/ipc";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Activity from "lucide-react-native/icons/activity";
import BookOpen from "lucide-react-native/icons/book-open";
import Briefcase from "lucide-react-native/icons/briefcase";
import Calendar from "lucide-react-native/icons/calendar";
import ChartColumn from "lucide-react-native/icons/chart-column";
import CircleDollarSign from "lucide-react-native/icons/circle-dollar-sign";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import FileStack from "lucide-react-native/icons/file-stack";
import FolderKanban from "lucide-react-native/icons/folder-kanban";
import GitBranch from "lucide-react-native/icons/git-branch";
import KeyRound from "lucide-react-native/icons/key-round";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import Network from "lucide-react-native/icons/network";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Settings from "lucide-react-native/icons/settings";
import Settings2 from "lucide-react-native/icons/settings-2";
import ShieldAlert from "lucide-react-native/icons/shield-alert";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import ShoppingBag from "lucide-react-native/icons/shopping-bag";
import SquareCheck from "lucide-react-native/icons/square-check";
import UsersRound from "lucide-react-native/icons/users-round";
import { useCallback, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppDrawer } from "@/features/servers/components/app-drawer-shell";
import { ServerAvatar } from "@/features/servers/components/server-avatar";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { selectLiveState } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import { useIsForkHost, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { serverStatusLabel, showsOnline } from "@/features/workspace/model/server-status";
import { openBusinessScreen, pushGuarded } from "@/shared/lib/app-navigation";
import { useText } from "@/shared/lib/text";

/**
 * More tab: native grouped list linking to Server Drawer/Switcher, Spaces, Business views
 * (Money, Loops, Fleet, Org chart, Reviews, Knowledge, Artifacts, Between agents, Portfolio,
 * Trust, Restricted access), Workspace tools, Server settings, and App Settings.
 */
export function MoreTabScreen() {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const { openDrawer } = useAppDrawer();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const canUseTasks = useMobileWorkspaceSelector((current) => current.canUseTasks);
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const spaces = useServerSpaces(activeServer.id);
  const muted = String(useThemeColor("muted"));

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = canAdministerServer(activeServer.role);
  const tasksSupported = canUseTasks(serverId);
  const statusText = serverStatusLabel(activeServer, t);
  const currentSpace = spaces.data.spaces.find((space) => space.id === spaces.currentSpaceId) ?? spaces.data.spaces[0];

  const selectWorkingCount = useCallback(() => {
    if (!online) return 0;
    const activities = liveState.get().activityByServer[serverId];
    if (!activities) return 0;
    let count = 0;
    for (const agent of activeAgents) {
      const phase = activities[agent.id]?.phase;
      if (phase === "working" || phase === "responding") count += 1;
    }
    return count;
  }, [activeAgents, liveState, online, serverId]);
  const workingCount = useSyncExternalStore(liveState.subscribe, selectWorkingCount);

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
            supportingText={`${statusText} · ${t("mobile.server.drawer.title")}`}
            accessibilityLabel={`${activeServer.name}, ${t("mobile.server.drawer.title")}`}
            onPress={openDrawer}
          >
            <Typography.Paragraph weight="semibold" numberOfLines={1}>
              {activeServer.name}
            </Typography.Paragraph>
          </SettingsRow>
          {forkHost ? (
            <SettingsRow
              leading={<FolderKanban size={19} color={muted} strokeWidth={1.8} />}
              supportingText={currentSpace?.name}
              onPress={() => pushGuarded("/space-switcher")}
            >
              <Typography.Paragraph>{t("workspace.spaces.label")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>

        {forkHost ? (
          <SettingsSection title={t("workspace.phone.agentViews")}>
            {isAdmin ? (
              <SettingsRow
                leading={<CircleDollarSign size={19} color={muted} strokeWidth={1.8} />}
                onPress={() => openBusinessScreen({ pathname: "/business/money", params: { serverId } })}
              >
                <Typography.Paragraph>{t("workspace.view.money")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow
              leading={<RefreshCw size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/loops", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workspace.view.loops")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              leading={<Activity size={19} color={muted} strokeWidth={1.8} />}
              supportingText={
                workingCount > 0 ? t("workspace.sidebar.workingCount", { count: workingCount }) : undefined
              }
              onPress={() => openBusinessScreen({ pathname: "/business/fleet", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workspace.view.fleet")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              leading={<Network size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/org", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workspace.view.org")}</Typography.Paragraph>
            </SettingsRow>
            {isAdmin ? (
              <>
                <SettingsRow
                  leading={<ClipboardCheck size={19} color={muted} strokeWidth={1.8} />}
                  onPress={() => openBusinessScreen({ pathname: "/business/reviews", params: { serverId } })}
                >
                  <Typography.Paragraph>{t("efficiency.view.weekly")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow
                  leading={<BookOpen size={19} color={muted} strokeWidth={1.8} />}
                  onPress={() => openBusinessScreen({ pathname: "/business/knowledge", params: { serverId } })}
                >
                  <Typography.Paragraph>{t("workspace.knowledge.title")}</Typography.Paragraph>
                </SettingsRow>
              </>
            ) : null}
            <SettingsRow
              leading={<FileStack size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/artifacts", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workspace.view.artifacts")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              leading={<MessagesSquare size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/between-agents", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workspace.view.agents")}</Typography.Paragraph>
            </SettingsRow>
            {isAdmin ? (
              <>
                <SettingsRow
                  leading={<Briefcase size={19} color={muted} strokeWidth={1.8} />}
                  onPress={() => openBusinessScreen({ pathname: "/business/portfolio", params: { serverId } })}
                >
                  <Typography.Paragraph>{t("portfolio.title")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow
                  leading={<ShieldCheck size={19} color={muted} strokeWidth={1.8} />}
                  onPress={() => openBusinessScreen({ pathname: "/business/trust", params: { serverId } })}
                >
                  <Typography.Paragraph>{t("trust.title")}</Typography.Paragraph>
                </SettingsRow>
              </>
            ) : null}
            <SettingsRow
              leading={<ShieldAlert size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/untrusted", params: { serverId } })}
            >
              <Typography.Paragraph>{t("agentSettings.trust.restricted")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              leading={<GitBranch size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/workflows", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workflow.canvas.switcher.label")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              leading={<KeyRound size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => openBusinessScreen({ pathname: "/business/secrets", params: { serverId } })}
            >
              <Typography.Paragraph>{t("workspace.view.secrets")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : null}

        <SettingsSection title={t("workspace.phone.views")}>
          {tasksSupported ? (
            <SettingsRow
              leading={<SquareCheck size={19} color={muted} strokeWidth={1.8} />}
              onPress={() => pushGuarded({ pathname: "/server-tasks", params: { serverId } })}
            >
              <Typography.Paragraph>{t("mobile.app.route.tasks")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}
          <SettingsRow
            leading={<Calendar size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => pushGuarded({ pathname: "/server-routines", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.routines")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<ChartColumn size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => pushGuarded({ pathname: "/server-usage", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.usage")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<ShoppingBag size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => pushGuarded({ pathname: "/server-marketplace", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.marketplace")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<UsersRound size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => pushGuarded({ pathname: "/server-settings/members", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.app.route.members")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection>
          <SettingsRow
            leading={<Settings2 size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => pushGuarded({ pathname: "/server-settings", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.server.drawer.serverSettings")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<Settings size={19} color={muted} strokeWidth={1.8} />}
            onPress={() => pushGuarded("/settings")}
          >
            <Typography.Paragraph>{t("mobile.app.route.settings")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      </ScrollView>
    </View>
  );
}
