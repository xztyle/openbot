/*
 * Pure, framework-free helpers for Today, agent-decided inbox items, and Motion event settings.
 * Shared across desktop, web, and mobile without browser globals, SolidJS, or UI imports.
 */

import type { AgentApproval as ManagerAgentApproval } from "@openbot/contracts/agent-approvals";
import type { InsightGoal, WorkspaceMotionEventsSettings } from "@openbot/contracts/ipc";
import type { DeviceSeenStore } from "./device-storage-port";

export type TodayGreetingKey =
  | "workspace.today.greeting.night"
  | "workspace.today.greeting.morning"
  | "workspace.today.greeting.afternoon"
  | "workspace.today.greeting.evening";

export interface GoalGap {
  needed: number;
  days: number | null;
}

/** The key of the greeting for an hour of the day (0-23). */
export function greetingKey(hour: number): TodayGreetingKey {
  if (hour < 5) return "workspace.today.greeting.night";
  if (hour < 12) return "workspace.today.greeting.morning";
  if (hour < 18) return "workspace.today.greeting.afternoon";
  return "workspace.today.greeting.evening";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatIsoDay(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

/**
 * The civil calendar day (`YYYY-MM-DD`) of `at` in `timeZone` (the runtime's local zone when omitted).
 * Uses the Hermes-safe `Intl.DateTimeFormat` fallback (`hourCycle: "h23"` -> `hour12: false`, normalizing `hour % 24`).
 */
export function zoneDay(at: number, timeZone?: string): string {
  const date = new Date(at);
  for (const options of [
    {
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    },
    {
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    },
  ] as const) {
    try {
      const formatter = new Intl.DateTimeFormat("en-US", options);
      if (typeof formatter.formatToParts !== "function") continue;
      const parts = formatter.formatToParts(date);
      const year = Number(parts.find((entry) => entry.type === "year")?.value);
      const month = Number(parts.find((entry) => entry.type === "month")?.value);
      const day = Number(parts.find((entry) => entry.type === "day")?.value);
      const rawHour = Number(parts.find((entry) => entry.type === "hour")?.value);
      if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
        // Normalize midnight hour 24 on ICU builds where `hour12: false` emits 24.
        const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
        return new Date(Date.UTC(year, month - 1, day, hour)).toISOString().slice(0, 10);
      }
    } catch {
      // Try the next Intl option shape; some Hermes ICU builds reject `hourCycle`.
    }
  }
  return timeZone
    ? date.toISOString().slice(0, 10)
    : formatIsoDay(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/**
 * "21 more in 12 days": what a goal still needs, so "Behind" says why. Null when there is no gap to
 * show. The deadline is a calendar day: the days count from the reader's own day (or `timeZone`'s),
 * not from the UTC hour, which is tomorrow already in an evening in the Americas.
 */
export function goalGap(
  goal: Pick<InsightGoal, "target" | "current" | "deadline">,
  now: number,
  timeZone?: string,
): GoalGap | null {
  const needed = goal.target - goal.current;
  if (needed <= 0) return null;
  const days = goal.deadline
    ? Math.round(
        (Date.parse(`${goal.deadline}T00:00:00Z`) - Date.parse(`${zoneDay(now, timeZone)}T00:00:00Z`)) / 86_400_000,
      )
    : null;
  return { needed, days: days !== null && Number.isFinite(days) ? Math.max(0, days) : null };
}

/** Stable per-decision key for "Decided by agents" inbox rows. */
export function agentDecisionRowKey(item: Pick<ManagerAgentApproval, "id" | "decidedAt">): string {
  return `${item.id}\n${item.decidedAt ?? ""}`;
}

/**
 * Filters manager-decided approvals for the "Decided by agents" inbox section:
 * drops escalations, drops items already marked OK in `seenStore` (`decided-by-agents-ok`),
 * and restricts to `spaceId` when both `spaceId` and `spaceForAgent` are supplied.
 */
export function filterAgentDecisions<T extends Pick<ManagerAgentApproval, "id" | "decidedAt" | "verdict" | "askerId">>(
  items: readonly T[],
  spaceId: string | null | undefined,
  seenStore: Pick<DeviceSeenStore, "has"> | null | undefined,
  serverId: string,
  spaceForAgent?: ((agentId: string) => string | undefined) | undefined,
): T[] {
  return items.filter(
    (item) =>
      item.verdict !== "escalate" &&
      !seenStore?.has("decided-by-agents-ok", serverId, agentDecisionRowKey(item)) &&
      (!spaceId || !spaceForAgent || spaceForAgent(item.askerId) === spaceId),
  );
}

/** Structural equality for Workspace Motion events settings. */
export function sameMotionEvents(left: WorkspaceMotionEventsSettings, right: WorkspaceMotionEventsSettings): boolean {
  return (
    left.enabled === right.enabled &&
    left.warnHours.join(",") === right.warnHours.join(",") &&
    left.overdueToManager === right.overdueToManager &&
    left.waitingToNeedsYou === right.waitingToNeedsYou &&
    left.quietHours.enabled === right.quietHours.enabled &&
    left.quietHours.start === right.quietHours.start &&
    left.quietHours.end === right.quietHours.end &&
    left.burstMinutes === right.burstMinutes
  );
}
