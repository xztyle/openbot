// Checks Plan 010 Phase 4 (Channels and the workspace conversation) end-to-end:
// - `applyChannelMessageEvent`, `removeChannelMessageEvent`, `toggleReactionOptimistic`, `messageAuthor`,
//   `foldProgressRows`, and `activityGroupKey` handle channel realtime & rendering parity.
// - `resolveChannelAgentStates` and `formatTypingSummary` merge typing/thinking/working/routing indicators.
// - `parseSearchQuery`, `withSearchModifier`, and `resolveSearchInput` parse `in:`, `from:`, dates, and `is:thread`.
// - `createWorkspaceFrecencyStore` and `jumpMatch` rank recent and fuzzy Jump-to targets without browser globals.
// - `parseWorkspaceDeepLink` and `createWorkspaceLinkUrl` round-trip `/app/...`, `openbot://workspace/...`, and `#ws=...`.
// - `createWorkspaceDraftsStore` persists and lists channel/thread/agent drafts via `DeviceKeyValuePort`.
// - `parseMentionDraft`, `activeMentionTrigger`, and `insertMentionTrigger` handle `@person`, `@channel`, `@here`, `#channel`.
// Run: `bun scripts/mobile-phase4-channels-e2e.ts`.
// Writes .openbot-build/mobile-phase4-channels-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ChannelMessage } from "@openbot/contracts/ipc";
import { createMemoryKeyValuePort } from "@openbot/team-client/device-storage-port";
import { formatTypingSummary, resolveChannelAgentStates } from "@openbot/team-client/workspace-agent-work";
import {
  activityGroupKey,
  applyChannelMessageEvent,
  foldProgressRows,
  messageAuthor,
  removeChannelMessageEvent,
  toggleReactionOptimistic,
} from "@openbot/team-client/workspace-channel-model";
import { createWorkspaceDraftsStore, draftKey } from "@openbot/team-client/workspace-drafts-store";
import { createWorkspaceFrecencyStore, jumpMatch } from "@openbot/team-client/workspace-frecency";
import { createWorkspaceLinkUrl, parseWorkspaceDeepLink } from "@openbot/team-client/workspace-location";
import {
  activeMentionTrigger,
  filterMentionCandidates,
  insertMentionTrigger,
  parseMentionDraft,
} from "@openbot/team-client/workspace-mention-draft";
import { parseSearchQuery, resolveSearchInput, withSearchModifier } from "@openbot/team-client/workspace-search-query";

const REPORT_DIR = resolve(".openbot-build/mobile-phase4-channels-e2e");
const steps: { name: string; passed: boolean; detail?: unknown }[] = [];

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  const detail = await run();
  steps.push({ name, passed: true, detail });
  return detail;
}

function makeMessage(overrides: Partial<ChannelMessage> & { id: string; sequence: number }): ChannelMessage {
  return {
    id: overrides.id,
    channelId: overrides.channelId ?? "ch-general",
    sequence: overrides.sequence,
    taskId: overrides.taskId ?? null,
    superseded: overrides.superseded ?? false,
    author: overrides.author ?? { kind: "member", id: "user-1", name: "Ada" },
    message: overrides.message ?? {
      id: overrides.id,
      author: "user",
      text: "Hello team",
      createdAt: "2026-12-01T18:00:00.000Z",
      status: "completed",
    },
    ...(overrides.externalAuthor ? { externalAuthor: overrides.externalAuthor } : {}),
    ...(overrides.reactions ? { reactions: overrides.reactions } : {}),
    ...(overrides.editedAt ? { editedAt: overrides.editedAt } : {}),
    ...(overrides.deletedAt ? { deletedAt: overrides.deletedAt } : {}),
    ...(overrides.threadRootId ? { threadRootId: overrides.threadRootId } : {}),
  };
}

try {
  await step("in-place channel message apply, remove, reactions, authors, and progress folds", () => {
    const m1 = makeMessage({ id: "m-1", sequence: 1 });
    const m2 = makeMessage({
      id: "m-2",
      sequence: 2,
      author: { kind: "member", id: "bridge", name: "Bridge" },
      externalAuthor: { kind: "external", platform: "discord", id: "disc-1", name: "DiscordUser" },
    });

    let list = applyChannelMessageEvent([], m1);
    list = applyChannelMessageEvent(list, m2);
    assert.equal(list.length, 2);

    // Edit in place updates existing entry without growing the array.
    const edited = applyChannelMessageEvent(list, {
      ...m1,
      editedAt: "2026-12-01T18:01:00.000Z",
      message: { ...m1.message, text: "Hello updated" },
    });
    assert.equal(edited.length, 2);
    assert.equal(edited[0]?.message.text, "Hello updated");
    assert.equal(edited[0]?.editedAt, "2026-12-01T18:01:00.000Z");

    // Optimistic reaction add and toggle off.
    const target = edited[0];
    assert.ok(target !== undefined);
    const added = toggleReactionOptimistic(target, "👍", "user-1");
    assert.equal(added.action, "add");
    assert.equal(added.message.reactions?.length, 1);
    const removedReaction = toggleReactionOptimistic(added.message, "👍", "user-1");
    assert.equal(removedReaction.action, "remove");
    assert.equal(removedReaction.message.reactions?.length ?? 0, 0);

    // Author resolution prefers externalAuthor for bridged speakers.
    const author = messageAuthor(
      {
        agents: [],
        people: [],
        reader: { id: "user-1", name: "Ada" },
        isReader: (id) => id === "user-1",
      },
      m2,
    );
    assert.equal(author.name, "DiscordUser");
    assert.equal(author.external, true);

    // Remove in place removes the entry cleanly.
    const removed = removeChannelMessageEvent(edited, "m-2");
    assert.equal(removed.length, 1);

    // Activity group key groups same channel + thread + kind.
    const keyA = activityGroupKey({
      id: "act-1",
      kind: "reply",
      channelId: "ch-general",
      threadRootId: "m-1",
      actor: { kind: "agent", id: "a1", name: "Ops" },
    });
    const keyB = activityGroupKey({
      id: "act-2",
      kind: "reply",
      channelId: "ch-general",
      threadRootId: "m-1",
      actor: { kind: "agent", id: "a1", name: "Ops" },
    });
    assert.equal(keyA, keyB);

    // Consecutive short progress agent messages fold cleanly.
    const progress = [
      makeMessage({
        id: "p-1",
        sequence: 10,
        author: { kind: "agent", id: "a1", name: "Ops" },
        message: {
          id: "p-1",
          author: "assistant",
          text: "Checking inventory...",
          createdAt: "2026-12-01T18:05:00.000Z",
          status: "completed",
        },
      }),
      makeMessage({
        id: "p-2",
        sequence: 11,
        author: { kind: "agent", id: "a1", name: "Ops" },
        message: {
          id: "p-2",
          author: "assistant",
          text: "Updating sheet...",
          createdAt: "2026-12-01T18:05:10.000Z",
          status: "completed",
        },
      }),
      makeMessage({
        id: "p-3",
        sequence: 12,
        author: { kind: "agent", id: "a1", name: "Ops" },
        message: {
          id: "p-3",
          author: "assistant",
          text: "Verifying totals...",
          createdAt: "2026-12-01T18:05:20.000Z",
          status: "completed",
        },
      }),
    ];
    const folded = foldProgressRows(
      progress.map((entry, index) => ({
        key: entry.id,
        entry,
        grouped: index > 0,
      })),
    );
    assert.ok(folded.length >= 1);
    return { editedCount: edited.length, foldedRows: folded.length };
  });

  await step("typing and agent work state resolution", () => {
    const states = resolveChannelAgentStates({
      threadRootId: null,
      messages: [],
      tasks: [],
      leadAgentId: "a1",
      activities: [{ agentId: "a1", state: "working", label: "Reading invoices" }],
    });
    assert.equal(states.length, 1);
    assert.equal(states[0]?.state, "working");

    const summary = formatTypingSummary(["Ada", "Lin"], {
      one: (name) => `${name} is typing`,
      two: (first, second) => `${first} and ${second} are typing`,
      many: (formatted) => `${formatted} are typing`,
    });
    assert.equal(summary, "Ada and Lin are typing");
    return { statesCount: states.length, summary };
  });

  await step("workspace search query parsing, modifiers, and resolution", () => {
    const withIn = withSearchModifier("invoice", "in", "#general");
    const withThread = withSearchModifier(withIn, "is", "thread");
    const parsed = parseSearchQuery(`${withThread} from:Ada after:2026-11-01`);
    assert.equal(parsed.text, "invoice");
    assert.deepEqual(parsed.in, ["#general"]);
    assert.deepEqual(parsed.from, ["Ada"]);
    assert.equal(parsed.after, "2026-11-01");
    assert.equal(parsed.threads, true);

    const resolved = resolveSearchInput(parsed, {
      directory: {
        agents: [{ id: "a1", name: "CFO" }],
        people: [{ id: "user-1", name: "Ada" }],
        reader: { id: "user-1", name: "Ada" },
        isReader: (id) => id === "user-1",
      },
      channels: [{ id: "ch-general", name: "general", members: [{ agentId: "a1" }] }],
      spaceId: "sp-1",
    });
    assert.ok(resolved.input !== null);
    assert.deepEqual(resolved.input.channelIds, ["ch-general"]);
    assert.deepEqual(resolved.input.authorIds, ["user-1"]);
    assert.equal(resolved.input.threadsOnly, true);
    return { channelIds: resolved.input.channelIds, authorIds: resolved.input.authorIds };
  });

  await step("frecency store and fuzzy Jump-to ranking", () => {
    const kv = createMemoryKeyValuePort();
    const store = createWorkspaceFrecencyStore(kv);
    const t0 = Date.parse("2026-12-01T18:00:00.000Z");
    store.record("channel:ch-ops", t0 - 600_000);
    store.record("channel:ch-general", t0);
    assert.ok(store.score("channel:ch-general", t0) >= store.score("channel:ch-ops", t0));
    assert.equal(store.recent()[0], "channel:ch-general");

    const exact = jumpMatch("general", "general");
    const fuzzy = jumpMatch("gnl", "general");
    const miss = jumpMatch("zzz", "general");
    assert.ok(exact > fuzzy);
    assert.ok(fuzzy > 0);
    assert.equal(miss, 0);
    return { exact, fuzzy, recentFirst: store.recent()[0] };
  });

  await step("deep link parsing and workspace link formatting", () => {
    const webTarget = parseWorkspaceDeepLink("https://app.openbot.run/app/marketing/c/ch-1/t/root-9/m/msg-5");
    assert.ok(webTarget !== null);
    assert.equal(webTarget.kind, "thread");
    if (webTarget.kind === "thread") {
      assert.equal(webTarget.channelId, "ch-1");
      assert.equal(webTarget.threadRootId, "root-9");
      assert.equal(webTarget.messageId, "msg-5");
      assert.equal(webTarget.space, "marketing");
    }

    const nativeChannelUrl = createWorkspaceLinkUrl("openbot://workspace", {
      kind: "channel",
      hostId: "srv-1",
      channelId: "ch-1",
    });
    assert.ok(nativeChannelUrl.startsWith("openbot://workspace/"));
    const nativeChannelParsed = parseWorkspaceDeepLink(nativeChannelUrl);
    assert.ok(nativeChannelParsed !== null);
    assert.equal(nativeChannelParsed.kind, "channel");

    const nativeUrl = createWorkspaceLinkUrl("openbot://workspace", {
      kind: "channel",
      hostId: "srv-1",
      channelId: "ch-1",
      messageId: "msg-5",
    });
    assert.ok(nativeUrl.startsWith("openbot://workspace/"));
    const nativeParsed = parseWorkspaceDeepLink(nativeUrl);
    assert.ok(nativeParsed !== null);
    assert.ok(nativeParsed.kind === "channel" || nativeParsed.kind === "thread");
    assert.equal(nativeParsed.messageId, "msg-5");

    const hashParsed = parseWorkspaceDeepLink("https://app.openbot.run/#ws=m/ch-2/msg-9");
    assert.ok(hashParsed !== null);
    assert.ok(hashParsed.kind === "channel" || hashParsed.kind === "thread");
    assert.equal(hashParsed.messageId, "msg-9");
    return { nativeUrl, webKind: webTarget.kind, hashKind: hashParsed.kind };
  });

  await step("persisted drafts store and extended @/# mention draft", () => {
    const kv = createMemoryKeyValuePort();
    const drafts = createWorkspaceDraftsStore(kv);
    const key = draftKey("srv-1", "thread", "ch-general", "root-1");
    drafts.set({
      serverId: "srv-1",
      kind: "thread",
      targetId: "ch-general",
      threadRootId: "root-1",
      text: "Checking...",
    });
    assert.equal(drafts.get(key)?.text, "Checking...");
    assert.equal(drafts.listByServer("srv-1").length, 1);

    const blankRemoved = drafts.set({
      serverId: "srv-1",
      kind: "thread",
      targetId: "ch-general",
      threadRootId: "root-1",
      text: "   ",
    });
    assert.equal(blankRemoved, null);
    assert.equal(drafts.listByServer("srv-1").length, 0);

    // Trigger detection for `@` (person, channel, here) and `#` (channel).
    const atSource = "Hey @ad";
    const atDraft = parseMentionDraft(atSource);
    const atTrigger = activeMentionTrigger(atSource, atDraft.text.length);
    assert.ok(atTrigger !== null);
    assert.equal(atTrigger.trigger, "@");
    const atCandidates = filterMentionCandidates(atTrigger.trigger, atTrigger.query, {
      members: [{ id: "user-1", name: "Ada" }],
      agents: [{ id: "a1", name: "Advisor", title: "Lead", description: "" }],
    });
    assert.ok(atCandidates.some((c) => c.kind === "member" && c.item.id === "user-1"));

    const hashSource = "See #gen";
    const hashDraft = parseMentionDraft(hashSource);
    const hashTrigger = activeMentionTrigger(hashSource, hashDraft.text.length);
    assert.ok(hashTrigger !== null);
    assert.equal(hashTrigger.trigger, "#");
    const inserted = insertMentionTrigger(hashSource, hashTrigger, {
      kind: "channel-link",
      id: "ch-general",
      name: "general",
    });
    assert.ok(inserted.value.includes("ch-general"));
    return { insertedWire: inserted.value, atCandidateCount: atCandidates.length };
  });

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: true, finishedAt: new Date().toISOString(), steps }, null, 2),
  );
  process.stdout.write("Phase 4 E2E passed.\n");
} catch (error) {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: false, error: String(error), steps }, null, 2),
  );
  throw error;
}
