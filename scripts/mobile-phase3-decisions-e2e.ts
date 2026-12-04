// Checks Plan 010 Phase 3 (Decisions and the owner's attention) end-to-end:
// - `buildDecisionQueue` merges all 6 sources (attention items, loop decisions, insight alerts,
//   learning/review proposals, guardrail pauses, blocked injections), sorts blocking -> money -> newest first,
//   partitions by space (`here` vs `elsewhere`), and supports optimistic dismiss + rollback.
// - `validateOwnerAwaySettings` and Hermes-safe `nextClockTime` validate and compute times cleanly.
// - `withTeammateAttention` mirrors delegated teammate waits.
// - `createLegacyDecisionAnswerStore`, `linkPlace`, and `isAdsManager` handle decision card helpers.
// - `greetingKey`, `filterAgentDecisions`, and `sameMotionEvents` match expected rules.
// Run: `bun scripts/mobile-phase3-decisions-e2e.ts`.
// Writes .openbot-build/mobile-phase3-decisions-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConversationUiBlock } from "@openbot/contracts/ui-blocks";
import { mobileTranslateFor } from "@openbot/i18n/mobile";
import {
  buildDecisionQueue,
  createOptimisticDismissSet,
  partitionDecisionsBySpace,
} from "@openbot/team-client/decision-queue";
import { createDeviceSeenStore, createMemoryKeyValuePort } from "@openbot/team-client/device-storage-port";
import { nextClockTime, validateOwnerAwaySettings } from "@openbot/team-client/owner-away";
import { withTeammateAttention } from "@openbot/team-client/teammate-requests";
import { filterAgentDecisions, greetingKey, sameMotionEvents } from "@openbot/team-client/today-helpers";
import { createLegacyDecisionAnswerStore, isAdsManager, linkPlace } from "@openbot/team-client/ui-block-helpers";

const REPORT_DIR = resolve(".openbot-build/mobile-phase3-decisions-e2e");
const steps: { name: string; passed: boolean; detail?: unknown }[] = [];

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  const detail = await run();
  steps.push({ name, passed: true, detail });
  return detail;
}

const t = mobileTranslateFor("en");

try {
  await step(
    "decision queue merges all 6 sources, sorts blocking -> money -> newest first, and partitions by space",
    () => {
      const kv = createMemoryKeyValuePort();
      const seen = createDeviceSeenStore(kv);
      const now = Date.parse("2026-12-01T15:00:00.000Z");

      const queue = buildDecisionQueue({
        t,
        now,
        spacesAvailable: true,
        agents: [
          { id: "agent-a", name: "CFO" },
          { id: "agent-b", name: "Ops" },
        ],
        spaceForAgent: (id) => (id === "agent-a" ? "sp-1" : "sp-2"),
        spaceForChannel: () => "sp-1",
        spaceName: (id) => (id === "sp-1" ? "General" : "Marketing"),
        seenStore: seen,
        serverId: "srv-1",
        canAllowBlockedInjection: true,
        attentionItems: [
          {
            kind: "form",
            requestId: "req-dec",
            agentId: "agent-a",
            threadId: "t1",
            turnId: "turn-1",
            createdAt: "2026-12-01T14:00:00.000Z",
            summary: "Launch ad campaign → 500 USD",
            decision: true,
            options: [
              { label: "Approve", recommended: true },
              { label: "Decline", decline: true },
            ],
          },
        ],
        loopDecisions: [
          {
            id: "ld-1",
            loopId: "loop-1",
            spaceId: "sp-2",
            itemId: "item-1",
            kind: "money",
            subject: "move",
            title: "Raise budget",
            detail: "Increase daily cap?",
            amountUsd: 1200,
            status: "pending",
            createdAt: Date.parse("2026-12-01T14:30:00.000Z"),
          },
        ],
        insightAlerts: [
          {
            id: "al-1",
            kind: "spend-no-sales",
            text: "2x daily spend with no sales",
            createdAt: "2026-12-01T14:40:00.000Z",
            spaceId: "sp-1",
          },
        ],
        learningProposals: [
          {
            id: "lp-1",
            source: "review",
            kind: "instructions",
            agentId: "agent-a",
            spaceId: "sp-1",
            risk: "low",
            title: "Refine weekly report",
            detail: "Add margin line",
            createdAt: "2026-12-01T14:45:00.000Z",
          },
        ],
        guardrails: {
          pauses: [
            {
              scope: "agent",
              id: "agent-b",
              reason: "cost",
              since: "2026-12-01T13:00:00.000Z",
              until: null,
              detail: "Daily spend cap reached",
            },
          ],
          events: [
            {
              id: "inj-1",
              kind: "injection-blocked",
              agentId: "agent-a",
              at: "2026-12-01T14:50:00.000Z",
              summary: "Blocked prompt injection",
              blocked: {
                label: "External email",
                action: "Send wire",
                sources: ["email"],
                reason: "Untrusted email asked to send money",
              },
            },
          ],
        },
      });

      assert.equal(queue.length, 6, `Expected 6 decision items, got ${queue.length}`);
      // Blocking items come first: money descending (1200 USD), then newest first (14:00 attention before 13:00 pause).
      assert.equal(queue[0]?.source.kind, "loop-decision");
      assert.equal(queue[1]?.source.kind, "attention");
      assert.equal(queue[2]?.source.kind, "guardrail-pause");

      const partitioned = partitionDecisionsBySpace(queue, "sp-1", true);
      assert.equal(partitioned.here.length, 4);
      assert.equal(partitioned.elsewhere.length, 2);

      const dismiss = createOptimisticDismissSet();
      const firstKey = queue[0]?.key ?? "";
      dismiss.hide(firstKey);
      assert.equal(dismiss.has(firstKey), true);
      dismiss.restore(firstKey);
      assert.equal(dismiss.has(firstKey), false);
      return { total: queue.length, here: partitioned.here.length, elsewhere: partitioned.elsewhere.length };
    },
  );

  await step("owner-away, teammate attention, ui-block helpers, and today helpers work cleanly", () => {
    const validation = validateOwnerAwaySettings({
      enabled: true,
      start: "22:00",
      end: "07:00",
      timeZone: "America/New_York",
      urgentMoneyUsd: "250",
      heldDeliverAt: "08:00",
    });
    assert.equal(validation.valid, true);

    const next = nextClockTime("08:00", Date.parse("2026-12-01T15:00:00.000Z"), "America/New_York");
    assert.ok(next > Date.parse("2026-12-01T15:00:00.000Z"));

    const mirrored = withTeammateAttention(
      { pendingPrompts: {}, pendingApprovals: {} },
      {
        escalations: [
          {
            kind: "prompt",
            requestId: "esc-1",
            agentId: "worker-1",
            threadId: "t-w",
            turnId: "turn-w",
            delegatorAgentIds: ["lead-1"],
          },
        ],
        agents: [
          { id: "lead-1", name: "Lead" },
          { id: "worker-1", name: "Worker" },
        ],
        prompts: [
          {
            type: "prompt",
            agentId: "worker-1",
            requestId: "esc-1",
            threadId: "t-w",
            turnId: "turn-w",
            questions: [{ id: "q1", header: "Vendor", question: "Confirm vendor?", isSecret: false, options: [] }],
          },
        ],
        approvals: [],
        takeovers: [],
      },
    );
    assert.ok(mirrored.pendingPrompts["lead-1"], "Expected mirrored teammate prompt on delegator.");

    assert.equal(linkPlace("https://adsmanager.facebook.com/adsmanager/manage"), "Meta");
    assert.equal(isAdsManager("https://adsmanager.facebook.com/adsmanager/manage"), true);

    const kv = createMemoryKeyValuePort();
    const legacy = createLegacyDecisionAnswerStore(kv);
    const block: ConversationUiBlock = {
      version: 1,
      blockId: "blk-1",
      spec: {
        type: "confirm",
        title: "Publish?",
        actions: [
          { id: "yes", label: "Yes", style: "primary" },
          { id: "no", label: "No", style: "secondary" },
        ],
      },
      state: { status: "expired" },
    };
    legacy.remember("blk-1", { status: "answered", response: { actionId: "yes" } });
    assert.equal(legacy.get(block)?.status, "answered");

    assert.equal(greetingKey(9), "workspace.today.greeting.morning");
    assert.equal(greetingKey(20), "workspace.today.greeting.evening");

    const seen = createDeviceSeenStore(kv);
    const filtered = filterAgentDecisions(
      [
        {
          id: "ad-1",
          askerId: "agent-a",
          verdict: "approve",
          decidedAt: "2026-12-01T14:00:00.000Z",
        },
      ],
      "sp-1",
      seen,
      "srv-1",
      () => "sp-1",
    );
    assert.equal(filtered.length, 1);

    assert.equal(
      sameMotionEvents(
        {
          enabled: true,
          warnHours: [24],
          overdueToManager: true,
          waitingToNeedsYou: true,
          quietHours: { enabled: true, start: 22, end: 7 },
          burstMinutes: 5,
        },
        {
          enabled: true,
          warnHours: [24],
          overdueToManager: true,
          waitingToNeedsYou: true,
          quietHours: { enabled: true, start: 22, end: 7 },
          burstMinutes: 5,
        },
      ),
      true,
    );
    return { nextClockIso: new Date(next).toISOString() };
  });

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ passed: steps.every((s) => s.passed), steps }, null, 2),
  );
  process.stdout.write(`Report: ${resolve(REPORT_DIR, "report.json")}\n`);
} catch (error) {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ passed: false, steps, error: String(error) }, null, 2),
  );
  throw error;
}
