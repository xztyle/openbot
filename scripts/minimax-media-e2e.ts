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
// 6. the key is in no tool result, no chat message and no file of the agent;
// 7. reference pictures reach MiniMax as data addresses: image edits, a video's first and last frame,
//    subject references; a path outside the agent's workspace (absolute, "..", or a link out) is refused
//    before any card and before MiniMax;
// 8. the new options reach MiniMax: image shape, size, count and prompt optimizer; video resolution,
//    length, sound and camera; voice, speed, pitch, volume, emotion, language, file type and model; a
//    long text is read in parts and joined;
// 9. `list_voices` and `minimax_quota` read from MiniMax with no card, and the card of a paid call shows
//    its share of the weekly plan;
// 10. the approval rule does not change with pictures or options.
// `bun scripts/minimax-media-e2e.ts`. Writes .openbot-build/minimax-media-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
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
  /** The whole JSON body, for the checks of options. */
  raw: DynamicRecord;
}

function readBody(text: string): MiniMaxBody {
  const value = text ? JSON.parse(text) : {};
  if (!isDynamicRecord(value)) return { raw: {} };
  return {
    raw: value,
    ...(typeof value.model === "string" ? { model: value.model } : {}),
    ...(typeof value.n === "number" ? { n: value.n } : {}),
  };
}

/** What a fake model call passes to the tool. `__tool` names it. */
interface MediaArgs {
  __tool: "generate_image" | "generate_video" | "generate_speech" | "list_voices" | "minimax_quota";
  prompt?: string;
  text?: string;
  purpose?: string;
  ownerAsked?: boolean;
  count?: number;
  batch?: number;
  durationSeconds?: number;
  [option: string]: unknown;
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
    if (path === "/v1/token_plan/remains")
      return json({
        model_remains: [
          {
            model_name: "MiniMax-H3",
            current_interval_total_count: 0,
            current_weekly_total_count: 1000,
            current_weekly_remaining_percent: 93,
            weekly_end_time: 1_788_000_000_000,
          },
          {
            model_name: "MiniMax-M3.1-Flash",
            current_interval_total_count: 500,
            current_interval_remaining_percent: 80,
            current_weekly_total_count: 5000,
            current_weekly_remaining_percent: 97,
          },
          { model_name: "music-3", current_interval_total_count: 0, current_weekly_total_count: 0 },
        ],
        base_resp: { status_code: 0, status_msg: "success" },
      });
    if (path === "/v1/get_voice")
      return json({
        system_voice: [
          {
            voice_id: "English_expressive_narrator",
            voice_name: "Expressive Narrator",
            description: ["English", "male"],
          },
          { voice_id: "Spanish_Kind-heartedGirl", voice_name: "Kind-hearted Girl", description: ["Spanish", "female"] },
        ],
        base_resp: { status_code: 0, status_msg: "success" },
      });
    if (path === "/v1/images/generations" || path === "/v1/images/edits") {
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

  // 7. Reference pictures: read by the host, sent as data addresses; paths outside the workspace refused.
  mkdirSync(mediaFolder, { recursive: true });
  writeFileSync(join(mediaFolder, "ref.png"), PNG);
  writeFileSync(join(mediaFolder, "first.jpg"), PNG);
  writeFileSync(join(mediaFolder, "last.webp"), PNG);
  writeFileSync(join(root, "outside.png"), PNG);
  symlinkSync(join(root, "outside.png"), join(mediaFolder, "link.png"));
  writeFileSync(join(mediaFolder, "notes.txt"), "not a picture");
  const dataUrl = (value: unknown) => (typeof value === "string" ? value : "");
  const pngDataUrl = `data:image/png;base64,${PNG.toString("base64")}`;
  const lastBody = () => minimaxCalls.at(-1)?.body.raw ?? {};
  cardAnswer = "decline";
  const edit = await call("image edit with a reference", agent.id, "Genera una imagen con este producto.", {
    __tool: "generate_image",
    prompt: "The product of image 1 on a beach",
    purpose: "Product on the beach",
    ownerAsked: true,
    referenceImages: ["media/ref.png"],
    count: 2,
    aspectRatio: "3:2",
    size: "1K",
    promptOptimizer: false,
  });
  const editBody = lastBody();
  pass(
    "An image reference goes to the edit endpoint as a data address of the file, with the new options",
    !edit.card &&
      edit.success === true &&
      minimaxCalls.at(-1)?.path === "/v1/images/edits" &&
      Array.isArray(editBody.images) &&
      editBody.images.length === 1 &&
      isDynamicRecord(editBody.images[0]) &&
      dataUrl(editBody.images[0].image_url) === pngDataUrl &&
      editBody.n === 2 &&
      editBody.aspect_ratio === "3:2" &&
      editBody.area === "1K" &&
      editBody.disable_prompt_enhanced === true,
    JSON.stringify({ ...editBody, images: "…" }),
  );
  const plain = await call("image without a reference", agent.id, "Genera una imagen.", image());
  pass(
    "An image without a reference keeps the text endpoint and the optimizer on",
    plain.success === true &&
      minimaxCalls.at(-1)?.path === "/v1/images/generations" &&
      lastBody().images === undefined &&
      lastBody().disable_prompt_enhanced === undefined,
  );

  for (const [name, path] of [
    ["an absolute path outside", "/etc/hostname"],
    ["a path with ..", "../../../etc/passwd"],
    ["a link that leads out", "media/link.png"],
    ["a file that is not a picture", "media/notes.txt"],
    ["a missing file", "media/nothing.png"],
  ] as const) {
    cardAnswer = "accept";
    const refused = await call(`reference: ${name}`, agent.id, "Prepare the menu for Friday.", {
      __tool: "generate_video",
      prompt: "A slow pan over the menu card.",
      purpose: "Menu card shot",
      ownerAsked: false,
      firstFrameImage: path,
    });
    pass(
      `A reference picture that is ${name} is refused before any card or any call to MiniMax`,
      !refused.card && refused.minimaxCalls === 0 && refused.success === false,
      refused.text,
    );
    if (name === "an absolute path outside" || name === "a link that leads out")
      pass(
        `The refusal for ${name} says it is outside the workspace`,
        refused.text.includes("outside your own workspace"),
        refused.text,
      );
  }

  cardAnswer = "decline";
  const frames = await call("video first and last frame", agent.id, "Make a video of the apple.", {
    __tool: "generate_video",
    prompt: "The apple rolls across the table.",
    purpose: "Apple transition",
    ownerAsked: true,
    firstFrameImage: "media/first.jpg",
    lastFrameImage: "media/last.webp",
    durationSeconds: 8,
    resolution: "2K",
    withAudio: false,
    camera: "[zoom] slow push in, then [static]",
  });
  const videoCreate = minimaxCalls.find(
    (entry, index) => index >= minimaxCalls.length - 6 && entry.path === "/v2/video_generation",
  );
  const frameBody = videoCreate?.body.raw ?? {};
  const content = Array.isArray(frameBody.content) ? frameBody.content.filter(isDynamicRecord) : [];
  pass(
    "A video's first and last frame go as pictures with their roles, and the options pass through",
    frames.success === true &&
      !frames.card &&
      content.length === 3 &&
      content[0]?.type === "text" &&
      String(content[0]?.text).includes("[zoom] slow push in") &&
      content[1]?.role === "first_frame" &&
      isDynamicRecord(content[1]?.image_url) &&
      dataUrl(content[1].image_url.url) === `data:image/jpeg;base64,${PNG.toString("base64")}` &&
      content[2]?.role === "last_frame" &&
      isDynamicRecord(content[2]?.image_url) &&
      dataUrl(content[2].image_url.url) === `data:image/webp;base64,${PNG.toString("base64")}` &&
      frameBody.resolution === "2K" &&
      frameBody.duration === 8 &&
      frameBody.generate_audio === false &&
      frameBody.ratio === "adaptive" &&
      frameBody.model === "MiniMax-H3",
    JSON.stringify({ ...frameBody, content: "…" }),
  );
  const subject = await call("video with subject references", agent.id, "Make a video of the apple.", {
    __tool: "generate_video",
    prompt: "The apple of image 1 and the apple of image 2 dance.",
    purpose: "Dancing apples",
    ownerAsked: true,
    referenceImages: ["media/ref.png", "media/first.jpg"],
    aspectRatio: "9:16",
  });
  const refVideoCall = [...minimaxCalls].reverse().find((entry) => entry.path === "/v2/video_generation");
  const refContent = Array.isArray(refVideoCall?.body.raw.content)
    ? refVideoCall.body.raw.content.filter(isDynamicRecord)
    : [];
  pass(
    "Subject reference pictures go as reference_image items with the chosen shape",
    subject.success === true &&
      refContent.filter((item) => item.role === "reference_image").length === 2 &&
      refVideoCall?.body.raw.ratio === "9:16",
  );
  const mixed = await call("video: frames and references together", agent.id, "Make a video.", {
    __tool: "generate_video",
    prompt: "Mixed.",
    purpose: "Mixed",
    ownerAsked: true,
    firstFrameImage: "media/first.jpg",
    referenceImages: ["media/ref.png"],
  });
  pass("Frames and references together are refused with no call", mixed.success === false && mixed.minimaxCalls === 0);
  const textOnly = await call("video text only", agent.id, "Make a video.", {
    __tool: "generate_video",
    prompt: "A plain clip.",
    purpose: "Plain",
    ownerAsked: true,
  });
  const textBody = [...minimaxCalls].reverse().find((entry) => entry.path === "/v2/video_generation")?.body.raw ?? {};
  pass(
    "A text-only video keeps the defaults: 16:9, 768P, 6 seconds, sound on",
    textOnly.success === true &&
      textBody.ratio === "16:9" &&
      textBody.resolution === "768P" &&
      textBody.duration === 6 &&
      textBody.generate_audio === undefined,
  );

  // 8. Speech options, and a long text read in parts.
  const voice = await call("speech with options", agent.id, "Hazme un audio con voz.", {
    __tool: "generate_speech",
    text: "Bienvenidos.",
    purpose: "Welcome",
    ownerAsked: true,
    voiceId: "Spanish_Kind-heartedGirl",
    model: "speech-2.8-turbo",
    speed: 1.2,
    pitch: -2,
    volume: 3,
    emotion: "calm",
    languageBoost: "Spanish",
    format: "wav",
  });
  const speechBody = lastBody();
  const voiceSetting = isDynamicRecord(speechBody.voice_setting) ? speechBody.voice_setting : {};
  const audioSetting = isDynamicRecord(speechBody.audio_setting) ? speechBody.audio_setting : {};
  pass(
    "Speech options pass through to MiniMax",
    voice.success === true &&
      speechBody.model === "speech-2.8-turbo" &&
      speechBody.language_boost === "Spanish" &&
      voiceSetting.voice_id === "Spanish_Kind-heartedGirl" &&
      voiceSetting.speed === 1.2 &&
      voiceSetting.pitch === -2 &&
      voiceSetting.vol === 3 &&
      voiceSetting.emotion === "calm" &&
      audioSetting.format === "wav" &&
      audioSetting.bitrate === undefined &&
      filesUnder(mediaFolder).some((path) => path.endsWith(".wav")),
    JSON.stringify(speechBody),
  );
  const longText = `${"Una frase de prueba que se repite. ".repeat(160)}\n`.repeat(3);
  const speechCallsBefore = minimaxCalls.filter((entry) => entry.path === "/v1/t2a_v2").length;
  const filesBefore = filesUnder(mediaFolder).filter((path) => path.endsWith(".mp3")).length;
  const long = await call("long speech", agent.id, "Hazme un audio con voz.", {
    __tool: "generate_speech",
    text: longText,
    purpose: "Long narration",
    ownerAsked: true,
  });
  const parts = minimaxCalls.filter((entry) => entry.path === "/v1/t2a_v2").length - speechCallsBefore;
  const longFile = filesUnder(mediaFolder)
    .filter((path) => path.endsWith(".mp3"))
    .map((path) => ({ path, size: statSync(path).size }))
    .find((file) => file.size === MP3.length * parts);
  pass(
    "A text over 9,000 characters is read in parts and joined in one file",
    long.success === true &&
      parts >= 2 &&
      longText.length > 9_000 &&
      filesUnder(mediaFolder).filter((path) => path.endsWith(".mp3")).length === filesBefore + 1 &&
      longFile !== undefined,
    `${parts} parts`,
  );
  const longWav = await call("long speech as wav", agent.id, "Hazme un audio con voz.", {
    __tool: "generate_speech",
    text: longText,
    purpose: "Long narration",
    ownerAsked: true,
    format: "wav",
  });
  pass(
    "A long text in a format that cannot be joined is refused with no call",
    longWav.success === false && longWav.minimaxCalls === 0,
  );

  // 9. The read-only tools ask nobody, and the card of a paid call shows its share of the plan.
  cardAnswer = "decline";
  const voices = await call("list voices", agent.id, "Prepare the menu for Friday.", {
    __tool: "list_voices",
    search: "spanish female",
  });
  pass(
    "list_voices answers with no card, finds voices by words and spends nothing",
    !voices.card &&
      voices.success === true &&
      voices.text.includes("Spanish_Kind-heartedGirl") &&
      !voices.text.includes("English_expressive_narrator") &&
      minimaxCalls.at(-1)?.path === "/v1/get_voice",
    voices.text,
  );
  const quota = await call("quota", agent.id, "Prepare the menu for Friday.", { __tool: "minimax_quota" });
  pass(
    "minimax_quota answers with no card, with what is left per model in the plan",
    !quota.card &&
      quota.success === true &&
      minimaxCalls.at(-1)?.path === "/v1/token_plan/remains" &&
      minimaxCalls.at(-1)?.authorization === `Bearer ${KEY}` &&
      quota.text.includes('"weeklyLeftPercent":93') &&
      quota.text.includes("MiniMax-H3") &&
      !quota.text.includes("music-3"),
    quota.text,
  );
  const costly = await call("costly video not asked", agent.id, "Prepare the menu for Friday.", {
    __tool: "generate_video",
    prompt: "A long sequence of the menu.",
    purpose: "Long menu sequence",
    ownerAsked: true,
    durationSeconds: 15,
    firstFrameImage: "media/first.jpg",
  });
  pass(
    "A paid call with a picture that the owner did not ask for raises the card, with its share of the week",
    costly.card &&
      costly.minimaxCalls === 0 &&
      costly.success === false &&
      cards.at(-1)?.command.includes("Amount: about 1.20 USD, roughly 7% of this week's MiniMax allowance") === true,
    cards.at(-1)?.command,
  );
  cardAnswer = "accept";
  const approvedFrames = await call("costly video approved", agent.id, "Prepare the menu for Friday.", {
    __tool: "generate_video",
    prompt: "A long sequence of the menu.",
    purpose: "Long menu sequence",
    ownerAsked: true,
    durationSeconds: 15,
    firstFrameImage: "media/first.jpg",
    batch: 2,
  });
  pass("On Yes the call with a picture reaches MiniMax", approvedFrames.card && approvedFrames.success === true);
  const secondOfSet = await call("costly video, rest of the set", agent.id, "Prepare the menu for Friday.", {
    __tool: "generate_video",
    prompt: "Another sequence of the menu.",
    purpose: "Long menu sequence",
    ownerAsked: true,
    referenceImages: ["media/ref.png"],
  });
  pass(
    "The rest of an approved set runs with no card, pictures or not",
    !secondOfSet.card && secondOfSet.success === true,
  );
  const routineRefs = cards.length;
  const speechNotAsked = await call("speech with options not asked", agent.id, "Prepare the menu for Friday.", {
    __tool: "generate_speech",
    text: "Hola.",
    purpose: "Hello",
    ownerAsked: true,
    emotion: "happy",
    pitch: 3,
  });
  pass(
    "Options do not change the rule: a voice the owner did not ask for raises a card",
    speechNotAsked.card && cards.length === routineRefs + 1,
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
