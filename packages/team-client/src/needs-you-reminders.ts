/*
 * Reminders for Needs you items (chat cards and pinned cards that wait for the owner), shared by every
 * client that schedules them. The phone schedules local notifications from this plan, so a reminder
 * repeats until the item is answered, also while the phone has no connection.
 *
 * The plan is pure: it takes the items, the time and the owner's quiet hours, and answers when each
 * reminder fires. A reminder that falls in quiet hours (or in focus) moves to their end; reminders of
 * one item that land on the same time become one.
 */
import type { AgentAttentionItem } from "@openbot/contracts/ipc";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * When the reminders of an item fire, after the item was listed: soon at first, then less often.
 * After the first hour they are urgent (iOS time-sensitive).
 */
export const NEEDS_YOU_REMINDER_OFFSETS_MS: readonly number[] = [
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  1 * HOUR,
  2 * HOUR,
  4 * HOUR,
  6 * HOUR,
  8 * HOUR,
  10 * HOUR,
  12 * HOUR,
  14 * HOUR,
  16 * HOUR,
  18 * HOUR,
  20 * HOUR,
  22 * HOUR,
  24 * HOUR,
];
/** A reminder this long after the item was listed is urgent. */
export const NEEDS_YOU_URGENT_AFTER_MS = 1 * HOUR;
/** iOS keeps at most 64 scheduled local notifications per app; the rest of the app needs a few. */
export const NEEDS_YOU_REMINDER_LIMIT = 56;
/** The id of every reminder starts with this, so the app finds and removes its own. */
export const NEEDS_YOU_REMINDER_PREFIX = "needs-you:";

/** The owner's quiet hours, as owner-away-v1 sends them. */
export interface ReminderQuietHours {
  enabled: boolean;
  /** "HH:MM" */
  start: string;
  /** "HH:MM" */
  end: string;
  /** An IANA zone, or `null` for `localTimeZone` (owner-away-v1: the server's zone). */
  timeZone: string | null;
}

export interface NeedsYouReminderItem {
  serverId: string;
  item: AgentAttentionItem;
}

export interface NeedsYouReminder {
  /** Unique, starts with `NEEDS_YOU_REMINDER_PREFIX`. */
  id: string;
  /** `needsYouItemKey` of the item. */
  itemKey: string;
  serverId: string;
  item: AgentAttentionItem;
  /** When it fires, in epoch milliseconds. */
  at: number;
  /** How long the item will have waited when it fires. */
  waitedMs: number;
  urgent: boolean;
}

export interface NeedsYouReminderInput {
  items: readonly NeedsYouReminderItem[];
  now: number;
  quietHours?: ReminderQuietHours | null;
  /** The end of the owner's focus mode, in epoch milliseconds, or `null`. */
  focusUntil?: number | null;
  /** The zone of quiet hours without one: the server's (owner-away-v1 `systemTimezone`). */
  localTimeZone?: string;
  limit?: number;
}

/** One key per Needs you item, the same on every device: server, kind and request. */
export function needsYouItemKey(serverId: string, item: Pick<AgentAttentionItem, "kind" | "requestId">): string {
  return `${serverId}:${item.kind}:${String(item.requestId)}`;
}

/** The reminders to schedule now, the soonest first, at most `limit`. */
export function planNeedsYouReminders(input: NeedsYouReminderInput): NeedsYouReminder[] {
  const { now, quietHours, focusUntil } = input;
  const limit = input.limit ?? NEEDS_YOU_REMINDER_LIMIT;
  const plan: NeedsYouReminder[] = [];
  for (const { serverId, item } of input.items) {
    const listed = Date.parse(item.createdAt);
    if (Number.isNaN(listed)) continue;
    const itemKey = needsYouItemKey(serverId, item);
    const times = new Set<number>();
    NEEDS_YOU_REMINDER_OFFSETS_MS.forEach((offset, index) => {
      let at = listed + offset;
      if (at <= now) return;
      if (focusUntil && at < focusUntil) at = focusUntil;
      if (quietHours?.enabled) at = afterQuietHours(at, quietHours, input.localTimeZone);
      // A minute is enough to tell two reminders apart; closer ones are one.
      const minute = Math.ceil(at / MINUTE) * MINUTE;
      if (times.has(minute)) return;
      times.add(minute);
      plan.push({
        id: `${NEEDS_YOU_REMINDER_PREFIX}${itemKey}:${index}`,
        itemKey,
        serverId,
        item,
        at: minute,
        waitedMs: minute - listed,
        urgent: minute - listed >= NEEDS_YOU_URGENT_AFTER_MS,
      });
    });
  }
  return plan.sort((left, right) => left.at - right.at).slice(0, limit);
}

/** `at`, or the end of the quiet hours that hold it. */
export function afterQuietHours(at: number, quiet: ReminderQuietHours, localTimeZone?: string): number {
  const start = clockMinutes(quiet.start);
  const end = clockMinutes(quiet.end);
  if (start === null || end === null || start === end) return at;
  const minute = minuteOfDay(at, quiet.timeZone ?? localTimeZone);
  if (minute === null) return at;
  const inside = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  if (!inside) return at;
  const wait = (end - minute + 24 * 60) % (24 * 60);
  return at + wait * MINUTE;
}

function clockMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/u.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/** The minute of the day of `at` in `timeZone` (the runtime's zone when absent), or `null`. */
function minuteOfDay(at: number, timeZone: string | undefined): number | null {
  const date = new Date(at);
  for (const options of [
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(timeZone ? { timeZone } : {}) },
    { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) },
  ] as const) {
    try {
      const formatter = new Intl.DateTimeFormat("en-GB", options);
      if (typeof formatter.formatToParts === "function") {
        const parts = formatter.formatToParts(date);
        const hour = Number(parts.find((part) => part.type === "hour")?.value);
        const minute = Number(parts.find((part) => part.type === "minute")?.value);
        if (Number.isFinite(hour) && Number.isFinite(minute)) return (hour % 24) * 60 + minute;
      }
      const match = /(\d{1,2}):(\d{2})/.exec(formatter.format(date));
      if (match) {
        const hour = Number(match[1]);
        const minute = Number(match[2]);
        if (Number.isFinite(hour) && Number.isFinite(minute)) return (hour % 24) * 60 + minute;
      }
    } catch {
      // Try the next Intl option shape; some Hermes ICU builds reject `hourCycle`.
    }
  }
  return timeZone ? null : date.getHours() * 60 + date.getMinutes();
}
