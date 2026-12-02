import { supportLog } from "./support-log";

/**
 * Lightweight startup and reconnect milestone timer. Logs only milestone names and millisecond
 * offsets (never tokens, tickets, cookies, addresses, or message content) so Release simulator runs
 * and `__DEV__` sessions produce repeatable before/after connection tables.
 */
const launchAt = Date.now();
let cycleStartAt = launchAt;
let cycleKind: "cold" | "foreground" = "cold";
const loggedInCycle = new Set<string>();

export function markConnectCycle(kind: "cold" | "foreground"): void {
  cycleKind = kind;
  cycleStartAt = Date.now();
  loggedInCycle.clear();
  recordConnectTiming(kind === "cold" ? "app_start" : "foreground_start");
}

export function recordConnectTiming(milestone: string, detail?: string, oncePerCycle = false): void {
  if (oncePerCycle && loggedInCycle.has(milestone)) return;
  if (oncePerCycle) loggedInCycle.add(milestone);
  const now = Date.now();
  const sinceCycle = now - cycleStartAt;
  const sinceLaunch = now - launchAt;
  const suffix = detail ? ` (${detail})` : "";
  const line = `[timing:${cycleKind}] ${milestone} +${sinceCycle}ms (launch +${sinceLaunch}ms)${suffix}`;
  supportLog.add("info", "app", line);
  if (__DEV__) {
    console.debug(line);
  }
}
