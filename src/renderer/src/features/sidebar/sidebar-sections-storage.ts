import { z } from "zod/mini";
export type SidebarCollapsedByServer = Record<string, string[]>;

const SIDEBAR_COLLAPSED_STORAGE_KEY = "openbot:sidebar-collapsed:v1";

type SidebarCollapsedStorage = Pick<Storage, "getItem" | "setItem">;

const nonEmptyKeySchema = z.string().check(z.trim(), z.minLength(1));
const rawCollapsedSchema = z.record(z.string(), z.catch(z.array(z.catch(z.nullable(nonEmptyKeySchema), null)), []));

export function readSidebarCollapsed(storage: SidebarCollapsedStorage = window.localStorage): SidebarCollapsedByServer {
  try {
    const parsed = rawCollapsedSchema.safeParse(JSON.parse(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) ?? "{}"));
    if (!parsed.success) return {};
    const result: SidebarCollapsedByServer = {};
    for (const [key, values] of Object.entries(parsed.data)) {
      const serverKey = nonEmptyKeySchema.safeParse(key);
      if (!serverKey.success) continue;
      const sectionIds = [...new Set(values.flatMap((item) => (item ? [item] : [])))];
      if (sectionIds.length > 0) result[serverKey.data] = sectionIds;
    }
    return result;
  } catch {
    return {};
  }
}

export function writeSidebarCollapsed(
  collapsedByServer: SidebarCollapsedByServer,
  storage: SidebarCollapsedStorage = window.localStorage,
): void {
  try {
    const cleaned = Object.fromEntries(
      Object.entries(collapsedByServer).filter(([serverId]) => serverId.trim().length > 0),
    );
    storage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // A private display preference must not block shared sidebar navigation.
  }
}
