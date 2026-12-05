/** The pages of the window rail. Each one fills the card below the top row. */
export type WindowPage =
  | "agents"
  | "dashboard"
  | "tasks"
  | "schedule"
  | "workflows"
  | "usage"
  | "email"
  | "marketplace"
  | "settings"
  | "server-settings";

/**
 * How a page sits in the window. The tasks page shows in the middle pane, as the agents do. The agent
 * list beside it is hidden until the user shows it. A settings page starts below the top row. The title of a schedule, workflows, usage or
 * Marketplace page goes in the top row after the server menu.
 */
export type WindowPageKind = "agents" | "settings" | "titled";

export function windowPageKind(page: WindowPage): WindowPageKind {
  if (page === "settings" || page === "server-settings") return "settings";
  return page === "agents" || page === "tasks" ? "agents" : "titled";
}

/** The settings pages: the settings of the user, or the settings of one server. */
export type SettingsKind = "personal" | "server";
