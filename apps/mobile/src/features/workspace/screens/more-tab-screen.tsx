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
import GitBranch from "lucide-react-native/icons/git-branch";
import KeyRound from "lucide-react-native/icons/key-round";
import Mail from "lucide-react-native/icons/mail";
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
import Wallet from "lucide-react-native/icons/wallet";
import { useCallback, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { useSpaceMailboxes } from "@/features/spaces/model/use-space-mailboxes";
import { useSpaceWallets } from "@/features/spaces/model/use-space-wallets";
import { selectLiveState } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import { useIsForkHost, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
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
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const canUseTasks = useMobileWorkspaceSelector((current) => current.canUseTasks);
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const muted = String(useThemeColor("muted"));

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const forkHost = useIsForkHost(serverId);
  const isAdmin = canAdministerServer(activeServer.role);
  const tasksSupported = canUseTasks(serverId);
  // The Wallet row shows for the owner of a space that holds a wallet.
  const spaces = useServerSpaces(serverId);
  const mailboxes = useSpaceMailboxes(
    serverId,
    spaces.available ? spaces.currentSpaceId : null,
    forkHost && online && isAdmin,
  );
  const wallets = useSpaceWallets(
    serverId,
    spaces.available ? spaces.currentSpaceId : null,
    forkHost && online && activeServer.role === "owner",
  );

  const subscribeWorkingCount = useCallback(
    (listener: () => void) => liveState.subscribeServerKey("activityByServer", serverId, listener),
    [liveState, serverId],
  );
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
  const workingCount = useSyncExternalStore(subscribeWorkingCount, selectWorkingCount);

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar />
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-6 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
      >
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
            {mailboxes && mailboxes.length > 0 ? (
              <SettingsRow
                leading={<Mail size={19} color={muted} strokeWidth={1.8} />}
                onPress={() => openBusinessScreen({ pathname: "/business/mail", params: { serverId } })}
              >
                <Typography.Paragraph>{t("workspace.view.mail")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
            {wallets && wallets.length > 0 ? (
              <SettingsRow
                leading={<Wallet size={19} color={muted} strokeWidth={1.8} />}
                onPress={() => openBusinessScreen({ pathname: "/business/wallet", params: { serverId } })}
              >
                <Typography.Paragraph>{t("workspace.view.wallet")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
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
