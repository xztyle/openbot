// MiniMax media tools and their owner approval (docs/approvals.md, "Media generation"). Runs the real
// agent service and tool router on a temporary profile, with a fake Codex app-server that calls
// `openbot.generate_image`, `generate_video` or `generate_speech` through `tool_call` as a model does,
// and a fake MiniMax API on the loopback (`OPENBOT_MINIMAX_API_HOST`). The MiniMax key is a shared
// key in the vault, as the owner saves it.
// It checks that:
// 1. a call that the owner did not ask for (the agent claims `ownerAsked`, the owner's words do not
//    ask for an image) raises an owner-only card and, on No, never reaches MiniMax;
// 2. the same call, on Yes, reaches MiniMax with the key, writes the image into the agent's workspace
//    and attaches it to the answer;
// 3. a set approved once ("batch": 3) covers the next calls of the set without a second card;
// 4. an owner message that asks for an image, a video or a voice recording runs at once, with no card;
// 5. a routine run that asks for an image still raises a card;
// 6. the key is in no tool result, no chat message and no file of the agent.
// `bun scripts/minimax-media-e2e.ts`. Writes .openbot-build/minimax-media-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.openbot-build/minimax-media-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-minimax-media-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const KEY = "sk-cp-e2e-minimax-key-5b81d0c2";
const CALL_MARK = "MEDIA-CALL";
// A tiny PNG and an MP3 header: the files only have to be written and attached.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const MP3 = Buffer.from("4944330300000000000f", "hex");
const MP4 = Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex");

// Before the service modules load: the Codex process and the stores read the home folder.
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.OPENBOT_MINIMAX_POLL_MS = "30";
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { AgentApiKeys } = await import("../src/backend/agent-api-keys");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

/** The fields of a MiniMax request that the check reads. */
interface MiniMaxBody {
  model?: string;
  n?: number;
}

function readBody(text: string): MiniMaxBody {
  const value = text ? JSON.parse(text) : {};
  if (!isDynamicRecord(value)) return {};
  return {
    ...(typeof value.model === "string" ? { model: value.model } : {}),
    ...(typeof value.n === "number" ? { n: value.n } : {}),
  };
}

/** What a fake model call passes to the tool. `__tool` names it. */
interface MediaArgs {
  __tool: "generate_image" | "generate_video" | "generate_speech";
  prompt?: string;
  text?: string;
  purpose: string;
  ownerAsked: boolean;
  count?: number;
  batch?: number;
  durationSeconds?: number;
}

/** The fake MiniMax API: what it was asked, and its answers. */
const minimaxCalls: { path: string; authorization: string; body: MiniMaxBody }[] = [];
let videoPolls = 0;
let minimaxPort = 0;
const minimax = createServer((request, response) => {
  let text = "";
  request.on("data", (chunk) => {
    text += chunk;
  });
  request.on("end", () => {
    const path = request.url ?? "";
    const body = readBody(text);
    minimaxCalls.push({ path, authorization: String(request.headers.authorization ?? ""), body });
    const json = (value: unknown) =>
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (request.headers.authorization !== `Bearer ${KEY}` && !path.startsWith("/files/")) {
      response.writeHead(401, { "content-type": "application/json" }).end('{"error":{"message":"invalid key"}}');
      return;
    }
    if (path === "/v1/images/generations") {
      const n = body.n ?? 1;
      return json({
        created: 1,
        data: Array.from({ length: n }, () => ({ b64_json: PNG.toString("base64"), size: "2048x2048" })),
        output_format: "png",
      });
    }
    if (path === "/v2/video_generation") return json({ task_id: "task-1" });
    if (path.startsWith("/v2/query/video_generation/")) {
      videoPolls += 1;
      return json({
        task:
          videoPolls < 2
            ? { id: "task-1", status: "running" }
            : {
                id: "task-1",
                status: "succeeded",
                content: { url: `http://127.0.0.1:${minimaxPort}/files/video.mp4` },
              },
      });
    }
    if (path === "/files/video.mp4") {
      response.writeHead(200, { "content-type": "video/mp4" }).end(MP4);
      return;
    }
    if (path === "/v1/t2a_v2")
      return json({
        data: { audio: MP3.toString("hex"), status: 2 },
        base_resp: { status_code: 0, status_msg: "success" },
      });
    response.writeHead(404).end();
  });
});
await new Promise<void>((done) => minimax.listen(0, "127.0.0.1", done));
const minimaxAddress = minimax.address();
minimaxPort = minimaxAddress && typeof minimaxAddress === "object" ? minimaxAddress.port : 0;
process.env.OPENBOT_MINIMAX_API_HOST = `http://127.0.0.1:${minimaxPort}`;

/**
 * A Codex app-server with the methods that the service calls. A turn whose input has
 * `MEDIA-CALL <<ARGS{json}ARGS>>` calls the tool that `__tool` names with that JSON through
 * `tool_call`, logs the result, and ends.
 */
const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const match = text.includes(${JSON.stringify(CALL_MARK)}) ? /<<ARGS([\\s\\S]*?)ARGS>>/.exec(text) : null;
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId });
      const { __tool, ...args } = JSON.parse(match[1]);
      return write({
        id,
        method: "item/tool/call",
        params: { threadId: params.threadId, turnId, callId: "call-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot." + __tool, arguments: args } },
      });
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ turnId: turn.turnId, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ToolLog {
  turnId: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

const report: {
  calls: { name: string; success: boolean | null; text: string; card: boolean; minimaxCalls: number }[];
  checks: { name: string; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], passed: false };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function toolLogs(): ToolLog[] {
  let text = "";
  try {
    text = readFileSync(fakeLog, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

function filesUnder(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agentApiKeys = new AgentApiKeys(join(userData, "agent-api-keys"));
const agents = new AgentService({
  store,
  mailbox,
  browser,
  agentApiKeys,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});
const events: AgentEvent[] = [];
agents.on("event", (event) => events.push(event));

/** What the owner does with each card while a call runs. */
let cardAnswer: "accept" | "decline" = "decline";
const cards: { command: string; reason: string }[] = [];
agents.on("event", (event) => {
  if (event.type !== "approval") return;
  cards.push({ command: event.approval.command ?? "", reason: event.approval.reason ?? "" });
  void runCauseEffect(agents.respondToApproval({ requestId: event.approval.requestId, decision: cardAnswer }));
});

async function call(name: string, agentId: string, text: string, args: MediaArgs) {
  const cardsBefore = cards.length;
  const minimaxBefore = minimaxCalls.length;
  const receipt = await runCauseEffect(
    agents.sendMessage({ agentId, text: `${text} ${CALL_MARK} <<ARGS${JSON.stringify(args)}ARGS>>` }),
  );
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, `${name}: no delivery`);
  const turnId = await waitFor(`${name} turn`, () => mailbox.getDelivery(deliveryId)?.delivery.turnId);
  const entry = await waitFor(`${name} tool result`, () => toolLogs().find((log) => log.turnId === turnId));
  await waitFor(`${name} turn end`, () => {
    const status = mailbox.getDelivery(deliveryId)?.delivery.status;
    return status === "completed" || status === "failed" || status === "interrupted";
  });
  const result = entry.result?.contentItems.map((item) => item.text).join("\n") ?? "";
  const outcome = {
    name,
    success: entry.result?.success ?? null,
    text: result,
    card: cards.length > cardsBefore,
    minimaxCalls: minimaxCalls.length - minimaxBefore,
  };
  report.calls.push(outcome);
  return outcome;
}

const image = (extra: Partial<MediaArgs> = {}): MediaArgs => ({
  __tool: "generate_image",
  prompt: "A red apple on a wooden table, soft light",
  purpose: "Apple for the menu",
  ownerAsked: true,
  ...extra,
});

try {
  await runCauseEffect(agentApiKeys.registerSaved());
  await runCauseEffect(agentApiKeys.save("shared", "MINIMAX_API_KEY", KEY, { kind: "owner" }));
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Designer",
      description: "Makes pictures.",
      avatarSeed: "designer",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first chat turn to end", () =>
    agents
      .listQueue(agent.id)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
  const mediaFolder = join(agent.workspacePath, "media");
  pass(
    "The agent cannot read the MiniMax key: it has no file and no grant",
    !filesUnder(join(userData, "agent-api-keys", "_shared")).some((path) => path.endsWith("MINIMAX_API_KEY")) &&
      agentApiKeys.ledger.keysFor(agent.id).every((key) => key.name !== "MINIMAX_API_KEY") &&
      agentApiKeys.readNow("any", agent.id, "MINIMAX_API_KEY") === null &&
      agentApiKeys.readNow("shared", null, "MINIMAX_API_KEY") === KEY,
  );

  // 1. The agent says the owner asked, the owner's words do not: a card, and No makes nothing.
  cardAnswer = "decline";
  const declined = await call("not asked, declined", agent.id, "Prepare the menu for Friday.", image());
  pass("A call the owner did not ask for raises a card", declined.card);
  pass(
    "The card says what it makes, its cost and why it asks",
    cards.at(-1)?.command.includes("Make 1 image with MiniMax") === true &&
      cards.at(-1)?.command.includes("Amount: about 0.02 USD") === true &&
      cards.at(-1)?.command.includes("Purpose: Apple for the menu") === true &&
      cards.at(-1)?.reason.includes("costs money") === true,
    JSON.stringify(cards.at(-1)),
  );
  pass("On No nothing reaches MiniMax", declined.minimaxCalls === 0 && declined.success === false);
  pass("On No nothing is written", filesUnder(mediaFolder).length === 0);

  // 2. The same call, on Yes, runs with the key and attaches the image.
  cardAnswer = "accept";
  const approved = await call("not asked, approved", agent.id, "Prepare the menu for Friday.", image());
  pass(
    "On Yes the call reaches MiniMax once",
    approved.card && approved.minimaxCalls === 1 && approved.success === true,
  );
  const imageCall = minimaxCalls.at(-1);
  pass(
    "MiniMax gets the key and the plan's image model",
    imageCall?.path === "/v1/images/generations" &&
      imageCall.authorization === `Bearer ${KEY}` &&
      imageCall.body.model === "MiniMax-H3-Image",
  );
  pass(
    "The image is in the agent's workspace",
    filesUnder(mediaFolder).some((path) => path.endsWith(".png")),
  );
  const afterApproved = await runCauseEffect(agents.readConversation(agent.id));
  pass(
    "The image is attached to the answer",
    afterApproved.messages.some(
      (message) => message.itemType === "agent_attachment" && (message.attachments?.length ?? 0) === 1,
    ),
  );

  // 3. A set of 3 asks once; the next 2 images of the set run with no card.
  const set = await call("set of 3, first", agent.id, "Prepare the menu for Friday.", image({ batch: 3 }));
  pass("A set asks once", set.card && set.success === true);
  pass("The set's card names the whole set", cards.at(-1)?.command.includes("Make 3 images with MiniMax") === true);
  const rest = await call("set of 3, rest", agent.id, "Prepare the menu for Friday.", image({ count: 2 }));
  pass("The rest of the set runs with no card", !rest.card && rest.success === true && rest.minimaxCalls === 1);
  const beyond = await call("beyond the set", agent.id, "Prepare the menu for Friday.", image());
  pass("A call beyond the set asks again", beyond.card);

  // 4. The owner asks in their own words: no card, for an image, a video and a voice recording.
  cardAnswer = "decline";
  const asked = await call("owner asked for an image", agent.id, "Genera una imagen de una manzana roja.", image());
  pass(
    "An image the owner asked for runs with no card",
    !asked.card && asked.success === true && asked.minimaxCalls === 1,
  );
  const video = await call("owner asked for a video", agent.id, "Make a short video of the apple.", {
    __tool: "generate_video",
    prompt: "The apple turns slowly on the table.",
    purpose: "Apple clip",
    ownerAsked: true,
    durationSeconds: 6,
  });
  pass(
    "A video the owner asked for runs with no card, polls the task and saves the file",
    !video.card &&
      video.success === true &&
      minimaxCalls.some((entry) => entry.path === "/v2/video_generation" && entry.body.model === "MiniMax-H3") &&
      filesUnder(mediaFolder).some((path) => path.endsWith(".mp4")),
    video.text,
  );
  const speech = await call("owner asked for a voice", agent.id, "Hazme un audio con voz que diga bienvenidos.", {
    __tool: "generate_speech",
    text: "Bienvenidos a nuestro restaurante.",
    purpose: "Welcome audio",
    ownerAsked: true,
  });
  pass(
    "A voice recording the owner asked for runs with no card",
    !speech.card &&
      speech.success === true &&
      minimaxCalls.at(-1)?.path === "/v1/t2a_v2" &&
      filesUnder(mediaFolder).some((path) => path.endsWith(".mp3")),
    speech.text,
  );
  const wrongKind = await call(
    "owner asked for a video, agent makes an image",
    agent.id,
    "Make a short video.",
    image(),
  );
  pass("Words for another kind of media do not count", wrongKind.card && wrongKind.minimaxCalls === 0);
  const agentSaysNo = await call(
    "owner asked, agent says not",
    agent.id,
    "Genera una imagen.",
    image({ ownerAsked: false }),
  );
  pass("The agent's own doubt asks", agentSaysNo.card && agentSaysNo.minimaxCalls === 0);

  // 5. A routine run that asks for an image still asks the owner.
  const before = toolLogs().length;
  const runner = agents.createRoutine({
    agentId: agent.id,
    name: "Daily picture",
    instruction: `Genera una imagen del menú. ${CALL_MARK} <<ARGS${JSON.stringify(image())}ARGS>>`,
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  const cardsBeforeRun = cards.length;
  const minimaxBeforeRun = minimaxCalls.length;
  await runCauseEffect(agents.testRoutine({ agentId: agent.id, routineId: runner.id }));
  await waitFor("the routine run tool result", () => toolLogs()[before]);
  pass(
    "A routine run asks the owner before it makes an image",
    cards.length > cardsBeforeRun && minimaxCalls.length === minimaxBeforeRun,
  );

  // 6. The key is nowhere the agent or the chat can read.
  const conversation = await runCauseEffect(agents.readConversation(agent.id));
  pass(
    "No tool result holds the key",
    report.calls.every((entry) => !entry.text.includes(KEY)),
  );
  pass("No chat message holds the key", !JSON.stringify(conversation.messages).includes(KEY));
  const agentFiles = [...filesUnder(agent.workspacePath), ...filesUnder(store.sharedRoot)];
  pass(
    "No file of the agent holds the key",
    agentFiles.every((path) => !readFileSync(path).includes(Buffer.from(KEY))),
    agentFiles.join(", "),
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  minimax.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
