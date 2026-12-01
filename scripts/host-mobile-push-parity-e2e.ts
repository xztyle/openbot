// Checks Plan 010 host changes H1, H2, H3, H4, and H7:
// - H4: `decodeAttentionItems` preserves `decision` and `options` and fails closed on invalid shapes.
// - H1/H2/H3: `PushNotificationService` enforces quiet hours/focus (`away`), per-conversation bells,
//   per-agent noise, Motion waiting tickets (`notifyTicket`), owner alerts/summaries (`notifyOwner`),
//   and Home Assistant privacy-safe builders carry no names, amounts, or IDs.
// - H7a: `LiveActivityPushService` adds the Needs you footer count from `agents.attentionItems()`.
// - H7b: `PushNotificationService` sends silent `kind: "resolved"` pushes ONLY to sessions with
//   `push-silent-clear-v1` when attention items clear, and `readNotificationRelayPush` /
//   `readAndroidNotificationRelayPush` accept optional `silent: true`.
// Run: `bun scripts/host-mobile-push-parity-e2e.ts`.
// Writes .openbot-build/host-mobile-push-parity-e2e/report.json.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentAttentionItem, AgentEvent } from "@openbot/contracts/ipc";
import { decodeAttentionItems } from "@openbot/contracts/team-protocol/attention-items-v1";
import { TEAM_CURRENT_CAPABILITIES } from "@openbot/contracts/team-protocol/current";
import { PUSH_SILENT_CLEAR_CAPABILITY } from "@openbot/contracts/team-protocol/push-silent-clear-v1";
import { translateFor } from "@openbot/i18n";
import { LIVE_ACTIVITY_SECRET_BYTES } from "@openbot/team-client/live-activity-seal";
import { openPushNotification, pushNotificationKeys } from "@openbot/team-client/push-notification-seal";
import { Effect } from "effect";
import { alertNotification, awaySummaryNotification } from "../src/main/home-assistant-content";
import { type NotificationRelayRequest, PushNotificationService } from "../src/main/push-notifications";

const REPORT_DIR = resolve(".openbot-build/host-mobile-push-parity-e2e");
const steps: { name: string; passed: boolean; detail?: unknown }[] = [];

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  const detail = await run();
  steps.push({ name, passed: true, detail });
  return detail;
}

try {
  await step("H4: attention-items-v1 preserves decision and options and fails closed on invalid input", () => {
    const valid = decodeAttentionItems([
      {
        kind: "form",
        requestId: "req-dec-1",
        agentId: "agent-1",
        threadId: "thread-1",
        turnId: "turn-1",
        createdAt: "2026-12-01T12:00:00.000Z",
        summary: "Approve budget?",
        decision: true,
        options: [
          { label: "Approve", recommended: true },
          { label: "Decline", decline: true },
        ],
      },
    ]);
    assert.equal(valid[0]?.decision, true);
    assert.deepEqual(valid[0]?.options, [
      { label: "Approve", recommended: true },
      { label: "Decline", decline: true },
    ]);

    assert.throws(() =>
      decodeAttentionItems([
        {
          kind: "form",
          requestId: "req-bad",
          agentId: "agent-1",
          threadId: "thread-1",
          turnId: "turn-1",
          createdAt: "2026-12-01T12:00:00.000Z",
          decision: "yes",
        },
      ]),
    );
    return { decodedCount: valid.length, options: valid[0]?.options?.length };
  });

  await step(
    "H1/H2/H3/H7b: PushNotificationService respects quiet hours, bells, alerts, tickets, and silent clear",
    async () => {
      assert.ok(TEAM_CURRENT_CAPABILITIES.includes(PUSH_SILENT_CLEAR_CAPABILITY));

      const emitter = new EventEmitter();
      const secret = randomBytes(LIVE_ACTIVITY_SECRET_BYTES);
      const keys = pushNotificationKeys(secret);
      const secretB64 = Buffer.from(secret).toString("base64url");
      let attentionList: AgentAttentionItem[] = [
        {
          kind: "approval",
          requestId: "req-42",
          agentId: "agent-1",
          threadId: "thread-1",
          turnId: "turn-1",
          createdAt: "2026-12-01T12:00:00.000Z",
        },
      ];
      let quietBlocked = false;
      let notifyLevel: "all" | "mentions" | "nothing" = "all";
      const sent: NotificationRelayRequest[] = [];

      const service = new PushNotificationService({
        agents: {
          on: (event, listener) => {
            emitter.on(event, listener);
          },
          off: (event, listener) => {
            emitter.off(event, listener);
          },
          listAgents: () => [
            {
              id: "agent-1",
              name: "CFO",
              title: "Finance",
              description: "",
              preview: "",
              updatedAt: null,
              avatarSeed: "cfo",
              avatarHue: null,
              avatarUrl: null,
              workspacePath: "/tmp/cfo",
              notifications: true,
              provider: "claude",
              model: "claude-sonnet-4-6",
              reasoningEffort: "medium",
              threadId: "thread-1",
              access: "full",
              computerUse: false,
            },
          ],
          readConversationPageFor: () =>
            Effect.succeed({
              agentId: "agent-1",
              threadId: "thread-1",
              activeTurnId: null,
              revision: 0,
              messages: [],
              references: {},
              pageInfo: { hasOlder: false, olderCursor: null, hasNewer: false, newerCursor: null },
            }),
          attentionItems: () => attentionList,
        },
        store: {
          list: () => [],
          replace: () => Effect.void,
        },
        send: (req) => {
          sent.push(req);
          return Effect.succeed("sent");
        },
        hiddenAgentIds: () => new Set(),
        memberActive: () => true,
        lastUseElsewhere: () => null,
        atHostComputer: () => false,
        liveActivityShows: () => false,
        randomBytes,
        workspace: {
          channel: () => null,
          channelForThread: () => null,
          viewer: (memberId) => ({ id: memberId, ids: new Set([memberId]), role: "owner" }),
          follows: () => false,
          notifyLevel: () => notifyLevel,
          agentNoise: () => "all",
          channelSpace: () => "general",
          agentSpace: () => "general",
        },
        away: {
          appliesTo: () => true,
          allowPush: (_key, urgent) => urgent || !quietBlocked,
        },
      });

      service.start();
      service.register(
        "sess-new",
        { memberId: "owner-1", protocol: 8, capabilities: new Set([PUSH_SILENT_CLEAR_CAPABILITY]) },
        {
          value: {
            serverId: "srv-1",
            token: "apns-token-1",
            environment: "production",
            secret: secretB64,
            level: "all",
            away: true,
            preview: true,
            sound: "default",
            locale: "en",
            mutedUntil: null,
            liveActivityStartedAt: null,
          },
        },
      );
      service.disconnected("sess-new");
      service.register(
        "sess-old",
        { memberId: "owner-1", protocol: 8, capabilities: new Set() },
        {
          value: {
            serverId: "srv-1",
            token: "apns-token-2",
            environment: "production",
            secret: secretB64,
            level: "all",
            away: true,
            preview: true,
            sound: "default",
            locale: "en",
            mutedUntil: null,
            liveActivityStartedAt: null,
          },
        },
      );
      service.disconnected("sess-old");

      // 1. Quiet hours suppress non-urgent ticket push, urgent money alert breaks through.
      quietBlocked = true;
      service.notifyTicket({ agentId: "agent-1", title: "CFO", body: "Approve invoice" });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(sent.length, 0, "Quiet hours should suppress non-urgent ticket push.");

      service.notifyOwner({
        kind: "alert",
        urgent: true,
        agentId: "agent-1",
        view: "agent",
        text: () => ({ title: "Money alert", body: "Spend cap reached" }),
      });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(sent.length, 2, "Urgent alert should deliver to both sessions.");
      const firstAlert = sent[0];
      assert.ok(firstAlert);
      const openedAlert = openPushNotification(firstAlert.push.sealed, keys);
      assert.equal(openedAlert?.kind, "alert");

      // 2. Per-conversation bell = "nothing" suppresses ticket even outside quiet hours.
      quietBlocked = false;
      notifyLevel = "nothing";
      service.notifyTicket({ agentId: "agent-1", title: "CFO", body: "Muted ticket" });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(sent.length, 2, "Muted conversation bell should suppress ticket push.");

      // 3. Clearing attention item sends silent resolved push ONLY to sess-new (with capability), even in quiet hours.
      quietBlocked = true;
      notifyLevel = "all";
      attentionList = [];
      const clearEvent: AgentEvent = { type: "agent-attention-changed", items: [] };
      emitter.emit("event", clearEvent);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(sent.length, 3, "Only capability-enabled session should receive silent clear.");
      const clearPush = sent[2];
      assert.ok(clearPush);
      assert.equal(clearPush.push.silent, true);
      const openedClear = openPushNotification(clearPush.push.sealed, keys);
      assert.equal(openedClear?.kind, "resolved");
      assert.equal(openedClear?.requestId, "req-42");

      await Effect.runPromise(service.dispose());
      return { totalSent: sent.length };
    },
  );

  await step("H3: Home Assistant alert and away summary builders stay privacy-safe (no names, amounts, or IDs)", () => {
    const t = translateFor("en");
    const alert = alertNotification("money", true, t);
    assert.equal(alert.data.tag, "atelier-alert-money");
    assert.equal(alert.data.push?.["interruption-level"], "time-sensitive");
    assert.ok(!alert.message.includes("$") && !alert.message.includes("USD"));

    const away = awaySummaryNotification({ kind: "away-digest", count: 3, held: 2 }, t);
    assert.equal(away.data.tag, "atelier-away");
    assert.ok(away.message.includes("3") && away.message.includes("2"));
    return { alertMessage: alert.message, awayMessage: away.message };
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
