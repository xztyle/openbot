import type { ChatWindowTarget, DashboardWindowTarget } from "@openbot/contracts/ipc";

/**
 * The chat that this window shows alone (#2964), or null in the main window. Main opens a chat
 * window at the app URL with `?window=chat&server=<id>&agent=<id>`.
 */
export function readChatWindowTarget(search: string): ChatWindowTarget | null {
  const query = new URLSearchParams(search);
  const serverId = query.get("server");
  const agentId = query.get("agent");
  if (query.get("window") !== "chat" || !serverId || !agentId) return null;
  return { serverId, agentId };
}

/**
 * The dashboard that this window shows alone, or null in the main window. Main opens a dashboard
 * window at the app URL with `?window=dashboard&server=<id>`.
 */
export function readDashboardWindowTarget(search: string): DashboardWindowTarget | null {
  const query = new URLSearchParams(search);
  const serverId = query.get("server");
  if (query.get("window") !== "dashboard" || !serverId) return null;
  return { serverId };
}
