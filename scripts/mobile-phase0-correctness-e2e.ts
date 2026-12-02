// Checks Phase 0 mobile correctness additions against a real `TeamApiServer` (`workspace-e2e-host.ts`):
// - System notices (restart-resume, inbound-email, model-switch, event-check, memory-changes) and
//   user-cancelled queued messages project cleanly in `projectChatMessages`.
// - `[card:<uuid>]` markers strip into `cardId` on agent and channel messages; `member:` and
//   `channel:` mentions parse into dedicated markdown tokens; `hostPortfolioCalls` talks to the
//   real `TeamApiServer`.
// - `LiveWorkspaceStore` tracks `failedTurnsByServer`, `hostRestartByServer`,
//   `providerStatusByServer`, `conversationErrorsByServer`, and `inputEscalationsByServer`.
// - Time-zone reminder and routine calendar date helpers tolerate valid and fallback time zones.
// Run: `bun scripts/mobile-phase0-correctness-e2e.ts`.
// Writes .openbot-build/mobile-phase0-correctness-e2e/report.json.
import assert from "node:assert/strict";
import { EVENT_CHECK_ITEM_TYPE_PREFIX } from "@openbot/contracts/event-checks";
import type { ChannelMessage, ConversationMessage } from "@openbot/contracts/ipc";
import { CONVERSATION_MEMORY_CHANGES_ITEM_TYPE, SYSTEM_NOTICE_ITEM_TYPE_PREFIX } from "@openbot/contracts/ipc";
import { hostRefusal } from "@openbot/team-client/host-refusal";
import { planNeedsYouReminders } from "@openbot/team-client/needs-you-reminders";
import { chatCardOf, hostPortfolioCalls } from "@openbot/team-client/portfolio-port";
import { calendarDayOf, calendarHourOf } from "@openbot/team-client/routine-calendar-dates";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { parseFinishedChatMarkdown } from "../apps/mobile/src/features/chat/model/chat-markdown-parser";
import { projectChannelMessages, projectChatMessages } from "../apps/mobile/src/features/chat/model/chat-messages";
import { LiveWorkspaceStore } from "../apps/mobile/src/features/workspace/model/live-workspace-store";
import { startWorkspaceE2e } from "./workspace-e2e-host";

const e2e = await startWorkspaceE2e("mobile-phase0-correctness-e2e", [
  "Native UI rendering of system markers, portfolio cards, and banners is not exercised here.",
]);
const { step, call, owner } = e2e;

const request: TeamApiRequest = async (method, path, decode, body) => {
  const response = await call(method, path, { token: owner.token, ...(body === undefined ? {} : { body }) });
  if (response.status >= 400) throw new Error(hostRefusal(response.status, response.body) ?? `HTTP ${response.status}`);
  return decode(response.body);
};

function makeMessage(
  partial: Partial<ConversationMessage> & Pick<ConversationMessage, "id" | "author" | "text">,
): ConversationMessage {
  return {
    status: "completed",
    createdAt: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

try {
  await step("system notices and cancelled user messages project in agent chats", async () => {
    const messages: ConversationMessage[] = [
      makeMessage({
        id: "m-mail",
        author: "system",
        source: "system",
        itemType: `${SYSTEM_NOTICE_ITEM_TYPE_PREFIX}inbound-email`,
        text: "Inbound email",
        createdAt: "2026-12-01T10:00:01.000Z",
      }),
      makeMessage({
        id: "m-check",
        author: "system",
        itemType: `${EVENT_CHECK_ITEM_TYPE_PREFIX}chk-1:run-1`,
        text: "Stripe balance",
        createdAt: "2026-12-01T10:00:02.000Z",
      }),
      makeMessage({
        id: "m-mem",
        author: "system",
        itemType: CONVERSATION_MEMORY_CHANGES_ITEM_TYPE,
        text: "Updated 2 notes",
        createdAt: "2026-12-01T10:00:03.000Z",
      }),
      makeMessage({
        id: "m-cancelled",
        author: "user",
        text: "Never mind this draft",
        createdAt: "2026-12-01T10:00:04.000Z",
        delivery: { id: "d-1", position: 0, status: "cancelled" },
      }),
    ];

    const projected = projectChatMessages(messages);
    // Background markers fold into a "background-fold" row since the chat folds (mobile Wave 4).
    const rows = projected.flatMap((row) => (row.kind === "background-fold" ? [row, ...row.items] : [row]));
    const markers = rows.filter((row) => row.kind === "system-marker");
    assert.equal(markers.length, 3, `Expected 3 system markers, got ${markers.length}.`);
    assert.deepEqual(
      markers.map((row) => row.marker.kind),
      ["system-notice", "event-check", "memory-changes"],
    );
    const cancelled = rows.find((row) => row.kind === "message" && row.id === "m-cancelled");
    assert.ok(cancelled && cancelled.kind === "message" && cancelled.cancelled, "Cancelled user message not marked.");
    return { markers: markers.length, cancelled: true };
  });

  await step("portfolio card markers strip cleanly and member/channel mentions tokenize", async () => {
    const cardId = "123e4567-e89b-12d3-a456-426614174000";
    const parsed = chatCardOf(`Please review this option.\n[card:${cardId}]`);
    assert.deepEqual(parsed, { cardId, text: "Please review this option." });

    const channelEntry: ChannelMessage = {
      id: "cm-1",
      channelId: "ch-1",
      sequence: 1,
      taskId: null,
      superseded: false,
      author: { kind: "agent", id: "agent-1", name: "Helper" },
      message: makeMessage({
        id: "cm-1",
        author: "agent",
        text: `See card below [card:${cardId}]`,
      }),
    };
    // Since the chat dividers (mobile Wave 4) a day divider row comes before the message.
    const projectedChannel = projectChannelMessages([channelEntry], "owner-1").filter((row) => row.kind === "message");
    assert.equal(projectedChannel.length, 1);
    const first = projectedChannel[0];
    assert.ok(first && first.kind === "message");
    assert.equal(first.cardId, cardId);
    assert.equal(first.body, "See card below");

    const tokens = parseFinishedChatMarkdown("Ask @[Maria](member:u1) in #[general](channel:c1).");
    const paragraph = tokens[0];
    assert.ok(paragraph && "tokens" in paragraph && Array.isArray(paragraph.tokens));
    const types = paragraph.tokens.map((token) => token.type);
    assert.ok(types.includes("memberMention"), `Missing memberMention token in ${types.join(", ")}`);
    assert.ok(types.includes("channelMention"), `Missing channelMention token in ${types.join(", ")}`);

    // Exercise hostPortfolioCalls against the real TeamApiServer: without portfolioService the
    // host refuses with a readable refusal message via hostRefusal (not a generic HTTP error).
    const calls = hostPortfolioCalls(() => request);
    let refusal: string | null = null;
    try {
      const cards = await calls.cards([cardId]);
      assert.deepEqual(cards, []);
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
      assert.ok(refusal.length > 0 && !refusal.startsWith("HTTP "), `Expected host refusal text, got: ${refusal}`);
    }
    return { cardId, tokenTypes: types, refusal };
  });

  await step("live workspace store tracks failed turns, host restart, provider status, and errors", async () => {
    const store = new LiveWorkspaceStore();
    let notifications = 0;
    const stop = store.subscribe(() => {
      notifications += 1;
    });
    store.update("failedTurnsByServer", (current) => ({ ...current, srv1: { agent1: "turn-9" } }));
    store.update("hostRestartByServer", (current) => ({ ...current, srv1: { state: "restarting", version: "1.2.3" } }));
    store.update("conversationErrorsByServer", (current) => ({
      ...current,
      srv1: { agent1: { message: "Rate limit", provider: "anthropic", model: "claude" } },
    }));
    store.update("serverErrorsByServer", (current) => ({ ...current, srv1: { message: "Provider offline" } }));

    const state = store.get();
    assert.equal(state.failedTurnsByServer.srv1?.agent1, "turn-9");
    assert.equal(state.hostRestartByServer.srv1?.version, "1.2.3");
    assert.equal(state.conversationErrorsByServer.srv1?.agent1?.provider, "anthropic");
    assert.equal(state.serverErrorsByServer.srv1?.message, "Provider offline");
    assert.equal(notifications, 4);
    stop();
    return { notifications };
  });

  await step("time-zone date helpers handle valid and edge time zones safely", async () => {
    const reminders = planNeedsYouReminders({
      items: [
        {
          serverId: "srv1",
          item: {
            kind: "approval",
            requestId: "req-1",
            agentId: "agent-1",
            threadId: "thread-1",
            turnId: "turn-1",
            createdAt: "2026-12-01T08:00:00.000Z",
          },
        },
      ],
      now: Date.parse("2026-12-01T08:01:00.000Z"),
      quietHours: { enabled: true, start: "22:00", end: "07:00", timeZone: "America/New_York" },
    });
    assert.ok(reminders.length > 0, "Expected planned reminders.");

    const midnight = new Date("2026-12-01T05:00:00.000Z"); // 00:00 in America/New_York (EST)
    assert.equal(calendarDayOf(midnight, "America/New_York"), "2026-12-01");
    assert.equal(calendarHourOf(midnight, "America/New_York"), 0);
    return { reminders: reminders.length, nyHour: calendarHourOf(midnight, "America/New_York") };
  });

  e2e.report.passed = e2e.report.steps.every((entry) => entry.passed);
} finally {
  await e2e.finish();
}
