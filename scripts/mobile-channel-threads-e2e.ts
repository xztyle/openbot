// Checks the phone's channel store (`apps/mobile/.../channel-store.ts`) against a real `TeamApiServer`
// (`workspace-e2e-host.ts`). Its requests take the path the phone's take: the side-route codec that
// `remote-peer` uses for channel routes, with the workspace fields.
// - A message with thread replies has their count; the channel page leaves the replies out.
// - A thread that a screen shows is read with its channel: the root, then its replies.
// - A reply sent from the store goes to the workspace route, and the thread shows it.
// - Loaded older history stays when the latest page comes again, although thread replies leave gaps
//   in the sequence numbers of the channel page.
// - A channel whose history fails to load is marked alone; the other channels keep loading.
// Run: `bun scripts/mobile-channel-threads-e2e.ts`. Writes .openbot-build/mobile-channel-threads-e2e/report.json.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ChannelMessage } from "@openbot/contracts/ipc";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { TEAM_CURRENT_CAPABILITIES } from "@openbot/contracts/team-protocol/current";
import { teamSideRouteCodec } from "@openbot/contracts/team-protocol/side-routes";
import { hostRefusal } from "@openbot/team-client/host-refusal";
import {
  type ChannelRequest,
  MobileChannelStore,
  threadKey,
} from "../apps/mobile/src/features/channels/model/channel-store";
import { startWorkspaceE2e } from "./workspace-e2e-host";

const SERVER = "e2e-server";
const e2e = await startWorkspaceE2e("mobile-channel-threads-e2e", [
  "The thread screen itself is checked in the simulator, not here.",
]);
const { step, call, owner } = e2e;
/** Reads of this channel fail, as a lost connection would fail them. */
let failingChannel: string | null = null;

const request: ChannelRequest = async (method, path, decode, body) => {
  const side = teamSideRouteCodec(path);
  const isRead = path === CHANNEL_ROUTES.read;
  if (isRead && body && typeof body === "object" && "channelId" in body && body.channelId === failingChannel)
    throw new Error("The connection was lost.");
  const wire = body === undefined ? undefined : side ? side.request(path, body) : body;
  const response = await call(method, path, { token: owner.token, ...(wire === undefined ? {} : { body: wire }) });
  if (response.status >= 400) throw new Error(hostRefusal(response.status, response.body) ?? `HTTP ${response.status}`);
  const options = { historyExtent: true, channelAttention: true, workspace: true };
  return decode(side ? side.response(path, response.status, response.body, options) : response.body);
};

const store = new MobileChannelStore(request);
store.configure(SERVER, [...TEAM_CURRENT_CAPABILITIES]);

function send(channelId: string, text: string, threadRootId?: string) {
  return store.command(
    SERVER,
    {
      type: "send",
      operationId: randomUUID(),
      channelId,
      text,
      recipientAgentId: null,
      replyToMessageId: null,
      attachmentDraftIds: [],
      ...(threadRootId ? { threadRootId } : {}),
    },
    { waitForRefresh: true },
  );
}

const byText = (messages: readonly ChannelMessage[] | undefined, text: string) =>
  messages?.find((entry) => entry.message.text === text);

try {
  const channelId = await e2e.createChannel(owner, "threads", "public");
  const stopChannel = store.observe(SERVER, channelId);
  await store.refresh(SERVER);

  const root = await step(
    "a reply in a thread counts on its root and stays out of the channel",
    async () => {
      await send(channelId, "Root question");
      const rootMessage = byText(store.get(SERVER).pages.get(channelId)?.messages, "Root question");
      assert.ok(rootMessage, "The root message is not on the channel page.");
      await send(channelId, "First reply", rootMessage.id);
      await store.refresh(SERVER, channelId);
      const page = store.get(SERVER).pages.get(channelId);
      assert.equal(byText(page?.messages, "Root question")?.threadSummary?.replyCount, 1);
      assert.equal(byText(page?.messages, "First reply"), undefined, "The channel page shows a thread reply.");
      return rootMessage;
    },
    (message) => ({ rootId: message.id }),
  );

  await step("an open thread is read with its channel, and a reply from the store shows in it", async () => {
    const stopThread = store.observeThread(SERVER, channelId, root.id);
    await store.refresh(SERVER, channelId);
    const key = threadKey(channelId, root.id);
    const before = store
      .get(SERVER)
      .threads.get(key)
      ?.messages.map((entry) => entry.message.text);
    assert.deepEqual(before, ["Root question", "First reply"]);
    await send(channelId, "Second reply", root.id);
    const after = store
      .get(SERVER)
      .threads.get(key)
      ?.messages.map((entry) => entry.message.text);
    assert.deepEqual(after, ["Root question", "First reply", "Second reply"]);
    assert.equal(
      byText(store.get(SERVER).pages.get(channelId)?.messages, "Root question")?.threadSummary?.replyCount,
      2,
    );
    stopThread();
    assert.equal(store.get(SERVER).threads.has(key), false, "A closed thread kept its page.");
    return { thread: after };
  });

  await step("older history stays when the latest page comes again across thread gaps", async () => {
    // Every message gets a reply, so no two top-level messages have consecutive sequence numbers.
    for (let index = 0; index < 105; index++) {
      const sent = await e2e.send(owner, channelId, `Message ${index}`);
      assert.equal(typeof sent.id, "string");
      await e2e.send(owner, channelId, `Reply ${index}`, String(sent.id));
    }
    await store.refresh(SERVER, channelId);
    assert.notEqual(store.get(SERVER).pages.get(channelId)?.olderCursor, null, "The page has no older history.");
    await store.older(SERVER, channelId);
    const loaded = store.get(SERVER).pages.get(channelId)?.messages.length ?? 0;
    await send(channelId, "After the older page");
    const kept = store.get(SERVER).pages.get(channelId)?.messages.length ?? 0;
    assert.equal(kept, loaded + 1, `The store dropped loaded history: ${loaded} before, ${kept} after.`);
    return { loaded, kept };
  });

  await step("a channel whose history fails is marked alone", async () => {
    const other = await e2e.createChannel(owner, "other", "public");
    const stopOther = store.observe(SERVER, other);
    failingChannel = other;
    await store.refresh(SERVER);
    const state = store.get(SERVER);
    assert.equal(state.error, null, "One channel's failure marked the whole server.");
    assert.ok(state.pageErrors.has(other), "The failing channel is not marked.");
    assert.equal(state.pageErrors.has(channelId), false, "A channel that loaded is marked.");
    failingChannel = null;
    await store.refresh(SERVER, other);
    assert.equal(store.get(SERVER).pageErrors.has(other), false, "A read that worked kept the mark.");
    stopOther();
    return { marked: other };
  });

  stopChannel();
  e2e.report.passed = e2e.report.steps.every((entry) => entry.passed);
} finally {
  await e2e.finish();
}
