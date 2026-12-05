import { isUpdateActivePhase } from "@openbot/contracts/ipc";
import { AGENT_TASKS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-tasks-v1";
import type { SidebarView } from "@openbot/ui/features/sidebar/sidebar-types";
import { PageRail, type PageRailPage } from "@openbot/ui/features/window/PageRail";
import { useText } from "@openbot/ui/text";
import { createMemo } from "solid-js";
import { appPort } from "../../app-port";
import { useLayout } from "../../layout";
import { usePlatform } from "../../platform";
import { useChannels } from "../channels/channels-context";
import { useCustomAgents } from "../custom-agents/custom-agents-context";
import { serverHasDashboard } from "../dashboard/dashboard-access";
import { createDashboardCardCount } from "../dashboard/dashboard-card-count";
import { dashboardPort } from "../dashboard/dashboard-port";
import { serverHasEmail } from "../email/email-access";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { useUpdates } from "../updates/updates-context";
import { useWhatsNew } from "../updates/whats-new-context";
import { usePlanLimitRows } from "../usage/plan-limit-rows";
import { useUsage } from "../usage/usage-context";
import { RailHelpMenu } from "./RailHelpMenu";
import { useWindowPage } from "./window-page-context";

/**
 * The page rail of the desktop window. Agents, Routines, Workflows, Schedule, Usage, Marketplace and
 * Settings change the page in the card.
 */
export function WorkspacePageRail(props: { hidden: boolean }) {
  const text = useText();
  const windowPage = useWindowPage();
  const { openAppSettings, setSkillsMarketplaceOpen } = useSettings();
  const updates = useUpdates();
  const layout = useLayout();
  const channels = useChannels();
  const whatsNew = useWhatsNew();
  const { activeServer } = useServers();
  const usage = useUsage();
  const platform = usePlatform();
  /** macOS draws the window buttons in the top row of the rail. Windows and Linux show the logo there. */
  const logo = () => {
    const info = platform.appInfo();
    return info && info.platform !== "darwin" ? { variant: info.variant } : undefined;
  };
  /** Agents and Routines show the same page; they set the list of the sidebar. */
  function showSidebarView(view: SidebarView) {
    windowPage.showAgents();
    // An open channel would stay in the middle with no row in the list.
    if (view === "routines") channels.close();
    layout.setSidebarView(view);
  }
  const usageRows = usePlanLimitRows();
  const { customAgentUsage } = useCustomAgents();
  /** The custom agents run on this computer, so a joined server does not show their usage. */
  const localAgentUsage = () => (activeServer()?.kind === "local" ? customAgentUsage() : []);
  /** The compact sidebar has no footer, so the update island does not show. The Settings button then marks the update. */
  const updateNotice = () => {
    const phase = updates.status().phase;
    if (!layout.leftPanelCompact() || !isUpdateActivePhase(phase)) return undefined;
    return text.t(phase === "ready" || phase === "installing" ? "account.update.ready" : "account.update.available");
  };
  // An older joined server has no task routes.
  const tasksAvailable = () => {
    const server = activeServer();
    return !server || server.kind === "local" || serverSupportsCapability(server, AGENT_TASKS_CAPABILITY);
  };
  function dashboardRailAction(): ((button: HTMLElement) => void) | undefined {
    return serverHasDashboard(activeServer()) ? windowPage.openDashboard : undefined;
  }
  function emailRailAction(): ((button: HTMLElement) => void) | undefined {
    return serverHasEmail(activeServer()) && usage.emailEnabled() === true ? windowPage.openEmail : undefined;
  }
  function dashboardWindowAction(): (() => void) | undefined {
    const server = activeServer();
    if (!server || !dashboardRailAction() || !platform.appInfo() || platform.secondaryWindow) return undefined;
    return () => void appPort().openDashboardWindow({ serverId: server.id });
  }
  const dashboardCards = createDashboardCardCount(() => {
    const server = activeServer();
    return serverHasDashboard(server) ? server.id : null;
  }, dashboardPort);
  const current = (): PageRailPage | null => {
    const page = windowPage.page();
    if (page === "agents") return layout.sidebarView();
    // The server's sections are part of the one Settings page.
    return page === "server-settings" ? "settings" : page;
  };
  const railPinned = createMemo(() =>
    layout.railPinnedWithContent(dashboardCards() > 0 || current() === "dashboard" ? ["dashboard"] : []),
  );
  return (
    <PageRail
      hidden={props.hidden}
      current={current()}
      pinned={railPinned()}
      onPinChange={layout.setRailPinned}
      usageRows={usageRows()}
      customAgentUsage={localAgentUsage()}
      onAgents={() => showSidebarView("agents")}
      onDashboard={dashboardRailAction()}
      onDashboardWindow={dashboardWindowAction()}
      onRoutines={() => showSidebarView("routines")}
      // A joined server without workflows shows its notice on the page.
      onWorkflows={() => windowPage.openWorkflows(null)}
      onSchedule={windowPage.openSchedule}
      onTasks={tasksAvailable() ? windowPage.openTasks : undefined}
      onUsage={windowPage.openUsage}
      onEmail={emailRailAction()}
      onMarketplace={() => setSkillsMarketplaceOpen(true)}
      onSettings={(button) => (updateNotice() ? openAppSettings(button, "updates") : windowPage.openSettings(button))}
      settingsNotice={updateNotice()}
      logo={logo()}
      help={
        <RailHelpMenu
          version={whatsNew.state.version}
          onOpenWhatsNew={whatsNew.reopen}
          onOpenLink={(destination) => void appPort().openExternal(destination)}
        />
      }
    />
  );
}
