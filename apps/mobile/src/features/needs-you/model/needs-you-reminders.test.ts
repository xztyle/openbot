import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import {
  afterQuietHours,
  NEEDS_YOU_REMINDER_OFFSETS_MS,
  needsYouItemKey,
  planNeedsYouReminders,
} from "@openbot/team-client/needs-you-reminders";
import { describe, expect, it } from "vitest";

const MINUTE = 60_000;
const listed = Date.parse("2026-12-01T10:00:00Z");

function item(requestId: string, createdAt = listed): AgentAttentionItem {
  return {
    kind: "question",
    requestId,
    agentId: "agent-1",
    threadId: "thread-1",
    turnId: "motion",
    createdAt: new Date(createdAt).toISOString(),
  };
}

describe("planNeedsYouReminders", () => {
  it("repeats an item's reminder at growing intervals until a day has passed", () => {
    const plan = planNeedsYouReminders({ items: [{ serverId: "s", item: item("r1") }], now: listed, limit: 100 });
    expect(plan.map((reminder) => reminder.at - listed)).toEqual(NEEDS_YOU_REMINDER_OFFSETS_MS);
    expect(plan[0]?.urgent).toBe(false);
    expect(plan.at(-1)?.urgent).toBe(true);
    expect(plan[0]?.id).toBe(`needs-you:${needsYouItemKey("s", item("r1"))}:0`);
  });

  it("leaves out the reminders that are already past", () => {
    const plan = planNeedsYouReminders({ items: [{ serverId: "s", item: item("r1") }], now: listed + 20 * MINUTE });
    expect(plan[0]?.at).toBe(listed + 30 * MINUTE);
  });

  it("keeps the soonest reminders within the limit", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => ({ serverId: "s", item: item(id) }));
    const plan = planNeedsYouReminders({ items, now: listed, limit: 10 });
    expect(plan).toHaveLength(10);
    expect(plan.every((reminder, index) => index === 0 || reminder.at >= (plan[index - 1]?.at ?? 0))).toBe(true);
  });

  it("moves reminders out of quiet hours and merges the ones that land together", () => {
    const quietHours = { enabled: true, start: "10:00", end: "12:00", timeZone: "UTC" };
    const plan = planNeedsYouReminders({
      items: [{ serverId: "s", item: item("r1") }],
      now: listed,
      quietHours,
      limit: 100,
    });
    expect(plan[0]?.at).toBe(Date.parse("2026-12-01T12:00:00Z"));
    // 5, 15, 30 min, 1 h and 2 h all fall at the end of the quiet hours: one reminder.
    expect(plan[1]?.at).toBe(Date.parse("2026-12-01T14:00:00Z"));
  });

  it("waits for the end of focus", () => {
    const focusUntil = listed + 45 * MINUTE;
    const plan = planNeedsYouReminders({ items: [{ serverId: "s", item: item("r1") }], now: listed, focusUntil });
    expect(plan[0]?.at).toBe(focusUntil);
    expect(plan[1]?.at).toBe(listed + 60 * MINUTE);
  });
});

describe("afterQuietHours", () => {
  it("handles quiet hours that cross midnight", () => {
    const quiet = { enabled: true, start: "22:00", end: "07:00", timeZone: "UTC" };
    expect(afterQuietHours(Date.parse("2026-12-01T23:30:00Z"), quiet)).toBe(Date.parse("2026-12-02T07:00:00Z"));
    expect(afterQuietHours(Date.parse("2026-12-01T21:00:00Z"), quiet)).toBe(Date.parse("2026-12-01T21:00:00Z"));
  });
});
