import { MCP_SERVERS_CAPABILITY, type ServerSummary } from "@openbot/contracts/ipc";
import { AGENT_ACCESS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-access-v1";
import { BROWSER_PROFILES_CAPABILITY } from "@openbot/contracts/team-protocol/browser-profiles-v1";
import { EMAIL_CAPABILITY } from "@openbot/contracts/team-protocol/email-v1";
import { FORK_HOST_CAPABILITY } from "@openbot/contracts/team-protocol/fork-host-v1";
import { SERVER_AUDIT_CAPABILITY } from "@openbot/contracts/team-protocol/server-audit-v1";
import { serverHasStorage } from "../files/storage-usage";
import type { ServerSettingsSection } from "./ServerSettingsModal";
import { remoteUpdateServer, serverCanAdminister, serverSupportsCapability } from "./server-capabilities";

/** Every section of the server settings dialog, in the order of its navigation. */
export const SERVER_SETTINGS_SECTIONS: readonly ServerSettingsSection[] = [
  "general",
  "vault",
  "members",
  "roles",
  "audit",
  "workspace",
  "desktop",
  "mcp",
  "storage",
  "sites",
  "providers",
  "updates",
  "backups",
  "import",
  "transfer",
  "routines",
  "browser-profiles",
  "connectors",
  "experimental",
];

/**
 * The sections that the desktop dialog shows for the selected server `server`. It mirrors what
 * `WorkspaceOverlays` and `ServerSettingsOverlay` pass to the dialog, which shows a section only when
 * its caller supplies that section's options, so a search result never opens General instead.
 *
 * `providers` is whether the provider state of this window belongs to `server`: this computer, or the
 * joined host that the account administers over `providers-v1`.
 */
export function availableServerSettingsSections(
  server: ServerSummary,
  options: { platform: "darwin" | "win32" | "linux" | undefined; providers: boolean },
): ServerSettingsSection[] {
  return SERVER_SETTINGS_SECTIONS.filter((section) => hasSection(server, section, options));
}

function hasSection(
  server: ServerSummary,
  section: ServerSettingsSection,
  options: { platform: "darwin" | "win32" | "linux" | undefined; providers: boolean },
): boolean {
  switch (section) {
    case "general":
    case "members":
      return true;
    // The vault of this computer.
    case "vault":
      return server.kind === "local";
    // The dialog also needs the roles to be set up; when they are not, the result opens General.
    case "roles":
      return serverCanAdminister(server, AGENT_ACCESS_CAPABILITY);
    case "audit":
      return serverCanAdminister(server, SERVER_AUDIT_CAPABILITY);
    // The dialog also needs the host to be reachable; when it is not, the result opens General.
    case "workspace":
      return serverCanAdminister(server, FORK_HOST_CAPABILITY);
    case "transfer":
      return server.kind === "local" || serverCanAdminister(server, "instance-transfer-v1");
    case "browser-profiles":
      return serverCanAdminister(server, BROWSER_PROFILES_CAPABILITY);
    case "desktop":
      return options.platform === "darwin";
    case "mcp":
      return serverCanAdminister(server, MCP_SERVERS_CAPABILITY);
    case "storage":
      return serverHasStorage(server);
    case "sites":
      return serverSupportsCapability(server, "hosted-sites-v1");
    case "providers":
      return options.providers;
    case "updates":
      return remoteUpdateServer(server) !== undefined;
    // Only the browser client passes the Backups calls today.
    case "backups":
      return false;
    case "import":
      return serverSupportsCapability(server, "agent-import-v1");
    // The feed and the connectors belong to this computer.
    case "routines":
    case "connectors":
      return server.kind === "local";
    case "experimental":
      return serverCanAdminister(server, EMAIL_CAPABILITY);
  }
}
