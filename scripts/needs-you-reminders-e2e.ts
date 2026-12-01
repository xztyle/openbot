// Checks the Needs you reminder plan that the phone schedules as local notifications
// (`@openbot/team-client/needs-you-reminders`): a chat card or pinned card that waits for the owner is
// reminded at 5, 15, 30 min, 1 h, then every 2 h for a day; reminders that are past are left out; the
// soonest stay within the iOS limit; quiet hours (also across midnight, in the server's zone) and focus
// move a reminder to their end, and reminders that land together become one.
//
// `bun scripts/needs-you-reminders-e2e.ts`
// Writes .openbot-build/needs-you-reminders-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import {
  afterQuietHours,
  NEEDS_YOU_REMINDER_OFFSETS_MS,
  needsYouItemKey,
  planNeedsYouReminders,
} from "@openbot/team-client/needs-you-reminders";

const OUT = resolve(import.meta.dirname, "../.openbot-build/needs-you-reminders-e2e");
const MINUTE = 60_000;
const listed = Date.parse("2026-12-01T10:00:00Z");
const checks: string[] = [];

function item(requestId: string): AgentAttentionItem {
  return {
    kind: "question",
    requestId,
    agentId: "agent-1",
    threadId: "thread-1",
    turnId: "motion",
    createdAt: new Date(listed).toISOString(),
  };
}

function check(name: string, run: () => void) {
  run();
  checks.push(name);
}

check("repeats at growing intervals for a day", () => {
  const plan = planNeedsYouReminders({ items: [{ serverId: "s", item: item("r1") }], now: listed, limit: 100 });
  assert.deepEqual(
    plan.map((reminder) => reminder.at - listed),
    NEEDS_YOU_REMINDER_OFFSETS_MS,
  );
  assert.equal(plan[0]?.urgent, false);
  assert.equal(plan.at(-1)?.urgent, true);
  assert.equal(plan[0]?.id, `needs-you:${needsYouItemKey("s", item("r1"))}:0`);
});

check("leaves out past reminders", () => {
  const plan = planNeedsYouReminders({ items: [{ serverId: "s", item: item("r1") }], now: listed + 20 * MINUTE });
  assert.equal(plan[0]?.at, listed + 30 * MINUTE);
});

check("keeps the soonest within the limit", () => {
  const items = ["a", "b", "c", "d", "e"].map((id) => ({ serverId: "s", item: item(id) }));
  const plan = planNeedsYouReminders({ items, now: listed, limit: 10 });
  assert.equal(plan.length, 10);
  for (const [index, reminder] of plan.entries()) assert.ok(index === 0 || reminder.at >= (plan[index - 1]?.at ?? 0));
});

check("moves out of quiet hours and merges", () => {
  const quietHours = { enabled: true, start: "10:00", end: "12:00", timeZone: "UTC" };
  const plan = planNeedsYouReminders({
    items: [{ serverId: "s", item: item("r1") }],
    now: listed,
    quietHours,
    limit: 100,
  });
  assert.equal(plan[0]?.at, Date.parse("2026-12-01T12:00:00Z"));
  assert.equal(plan[1]?.at, Date.parse("2026-12-01T14:00:00Z"));
});

check("quiet hours without a zone use the server's zone", () => {
  const quietHours = { enabled: true, start: "10:00", end: "12:00", timeZone: null };
  const plan = planNeedsYouReminders({
    items: [{ serverId: "s", item: item("r1") }],
    now: listed,
    quietHours,
    localTimeZone: "Europe/Madrid",
    limit: 100,
  });
  // 10:00 UTC is 11:00 in Madrid: inside, so the first reminder waits until 12:00 Madrid (11:00 UTC).
  assert.equal(plan[0]?.at, Date.parse("2026-12-01T11:00:00Z"));
});

check("waits for the end of focus", () => {
  const focusUntil = listed + 45 * MINUTE;
  const plan = planNeedsYouReminders({ items: [{ serverId: "s", item: item("r1") }], now: listed, focusUntil });
  assert.equal(plan[0]?.at, focusUntil);
  assert.equal(plan[1]?.at, listed + 60 * MINUTE);
});

check("quiet hours across midnight", () => {
  const quiet = { enabled: true, start: "22:00", end: "07:00", timeZone: "UTC" };
  assert.equal(afterQuietHours(Date.parse("2026-12-01T23:30:00Z"), quiet), Date.parse("2026-12-02T07:00:00Z"));
  assert.equal(afterQuietHours(Date.parse("2026-12-01T21:00:00Z"), quiet), Date.parse("2026-12-01T21:00:00Z"));
});

mkdirSync(OUT, { recursive: true });
writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify({ passed: checks }, null, 2)}\n`);
process.stdout.write(`needs-you-reminders-e2e: ${checks.length} checks passed\n`);
