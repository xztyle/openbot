import type { ServerSummary } from "@openbot/contracts/ipc";
import { classifyFailure } from "@openbot/telemetry";
import type { ServerActionCallbacks } from "@openbot/ui/features/servers/ServerActionItems";
import type { HiddenServer } from "@openbot/ui/features/servers/ServerMenu";
import { useText } from "@openbot/ui/text";
import { actionToast } from "../../action-toast";
import { useSettings } from "../settings/settings-context";
import { useServerSelection } from "./server-selection";
import { useServerSettings } from "./server-settings";
import { useServers } from "./servers-context";

/** What the server menu on the sidebar title does with the server that this app runs on. */
export function useServerActions() {
  const { t } = useText();
  const {
    servers,
    localServerHidden,
    setLocalServerHidden,
    setServerHidden,
    setServerMuted,
    setServerNotificationLevel,
    hostedServerIds,
    hostedServersLoaded,
  } = useServers();
  const { selectServer } = useServerSelection();
  const { openServerSettings, requestLeaveServer, requestRestartServer } = useServerSettings();
  const { openHostedServerDelete } = useSettings();

  function isHidden(server: ServerSummary): boolean {
    if (server.hidden !== undefined) return server.hidden;
    return server.kind === "local" && localServerHidden();
  }

  function shownServers(): ServerSummary[] {
    return servers().filter((server) => server.active || !isHidden(server));
  }

  function hideFailed(server: ServerSummary, hidden: boolean, error: unknown): void {
    actionToast.error(t(hidden ? "server.rail.hideFailed" : "server.rail.showFailed", { name: server.name }), {
      error,
      report: { operation: "team", source: "action", cause_code: classifyFailure(error) },
    });
  }

  async function changeAccountHidden(server: ServerSummary, hidden: boolean): Promise<void> {
    try {
      await setServerHidden(server.id, hidden);
    } catch (error) {
      hideFailed(server, hidden, error);
    }
  }

  function canHide(serverId: string): boolean {
    const server = servers().find((candidate) => candidate.id === serverId);
    if (!server || isHidden(server) || (server.hidden === undefined && server.kind !== "local")) return false;
    return servers().some((candidate) => candidate.id !== serverId && !isHidden(candidate));
  }

  async function hide(serverId: string): Promise<void> {
    const server = servers().find((candidate) => candidate.id === serverId);
    if (!server || !canHide(serverId)) return;
    const others = shownServers().filter((candidate) => candidate.id !== serverId);
    const other = others.find((candidate) => candidate.state === "online") ?? others[0];
    if (!other) return;
    if (server.active) {
      try {
        if (!(await selectServer(other.id))) return;
      } catch (error) {
        actionToast.error(t("server.connection.failedTitle"), {
          error,
          fallback: t("server.connection.failedDescription"),
          report: { operation: "team", source: "action", cause_code: classifyFailure(error) },
        });
        return;
      }
    }
    if (server.hidden === undefined) setLocalServerHidden(true);
    else await changeAccountHidden(server, true);
  }

  function show(server: ServerSummary): void {
    if (server.kind === "local") setLocalServerHidden(false);
    if (server.hidden === true) void changeAccountHidden(server, false);
  }

  function hiddenServers(): HiddenServer[] {
    return servers()
      .filter(isHidden)
      .map((server) => ({
        id: server.id,
        name: server.name,
        logoUrl: server.logoUrl,
        show: () => show(server),
      }));
  }

  const callbacks = {
    onSetMuted: (serverId, muted, durationMs) => void setServerMuted(serverId, muted, durationMs),
    onSetNotificationLevel: (serverId, level) => void setServerNotificationLevel(serverId, level),
    onOpenSettings: openServerSettings,
    onLeave: requestLeaveServer,
    // The same confirmation: main removes an owned server from the account instead of leaving it.
    onRemove: requestLeaveServer,
    canRemove: (serverId) => hostedServersLoaded() && !hostedServerIds().has(serverId),
    onDelete: openHostedServerDelete,
    canDelete: (serverId) => hostedServerIds().has(serverId),
    onRestart: requestRestartServer,
    canRestart: (serverId) => hostedServerIds().has(serverId),
    onHide: (serverId) => void hide(serverId),
    canHide,
  } satisfies ServerActionCallbacks;

  return { shownServers, hiddenServers, callbacks };
}
