// Google Flow tools, their owner approval and the owner's sign-in (docs/approvals.md, "Media
// generation"). Runs the real agent service and tool router on a temporary profile, with a fake Codex
// app-server that calls the `openbot.flow_*` tools through `tool_call` as a model does, and a fake
// gflow-cli (`OPENBOT_GFLOW_BIN`) that logs every run and writes the files gflow would write. The
// Google session is a fake Chrome profile with a known cookie value; the optional keys are shared vault
// keys, as the owner saves them in Settings, Connectors, Google Flow.
// It checks that:
// 1. a paid call that the owner did not ask for raises an owner-only card with the Flow credit cap and,
//    on No, never runs gflow; on Yes it runs gflow with that cap and attaches the clip;
// 2. a set approved once covers the next calls of the set without a card, and the next call after it
//    asks again; a yes for MiniMax-kind sets never covers Flow;
// 3. an owner message that asks for a video runs at once; words for pictures do not cover a video;
// 4. a routine run asks;
// 5. files are the agent's own: an absolute path, "..", a link out, a wrong type and a missing file are
//    refused before any card and before gflow; gflow gets copies in its own run folder, never the
//    agent's path, and the run folder is removed afterwards;
// 6. the free tools (status, models, narrate, assemble, captions, transcribe) run with no card, and the
//    optional keys reach only the gflow process;
// 7. the owner's sign-in hands the page's cookies to gflow's profile and checks it, and Sign out removes
//    the profile; only the owner may change it;
// 8. no cookie, session or key value is in any tool result, chat message, agent file or log line.
// `bun scripts/google-flow-e2e.ts`. Writes .openbot-build/google-flow-e2e/report.json.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@openbot/contracts/ipc";
import { teeLogLines } from "@openbot/logging";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.openbot-build/google-flow-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-google-flow-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const binDir = join(root, "gflow-bin");
const fakeGflow = join(binDir, "gflow");
const fakePython = join(binDir, "python");
const gflowLog = join(root, "gflow.jsonl");
const CALL_MARK = "FLOW-CALL";
const COOKIE_SECRET = "g-session-cookie-7f3e9a1c55d2";
const GEMINI_KEY = "AIza-e2e-gemini-voice-key-91c2";
const TRANSCRIBE_KEY = "gsk-e2e-transcribe-key-4d17";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const MP4 = Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.OPENBOT_GFLOW_NO_DISPLAY = "1";
process.env.OPENBOT_GFLOW_FAKE_LOG = gflowLog;
mkdirSync(home, { recursive: true });
mkdirSync(binDir, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { AgentApiKeys } = await import("../src/backend/agent-api-keys");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { GoogleFlowCli } = await import("../src/backend/google-flow/google-flow-cli");
const { GoogleFlowConnectorService } = await import("../src/main/google-flow-connector-service");

/**
 * The fake gflow: logs its arguments, its working folder and which optional keys it got (as yes or no,
 * and whether each matches), writes the files that the command names, and prints gflow's JSON. A
 * prompt with FAIL-WAF fails as Flow's "unusual activity", and writes the session cookie to stderr,
 * which must never reach the agent.
 */
const FAKE_GFLOW = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const value = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
const after = args.indexOf("--") >= 0 ? args.slice(args.indexOf("--") + 1) : [];
fs.appendFileSync(process.env.OPENBOT_GFLOW_FAKE_LOG, JSON.stringify({
  args, cwd: process.cwd(), home: process.env.GFLOW_CLI_HOME, out: process.env.GFLOW_CLI_OUTPUT_DIR,
  telemetry: process.env.GFLOW_CLI_TELEMETRY, gemini: process.env.GFLOW_CLI_GEMINI_TTS_API_KEY === ${JSON.stringify(GEMINI_KEY)},
  transcribeKey: process.env.GFLOW_CLI_LLM_API_KEY === ${JSON.stringify(TRANSCRIBE_KEY)},
  transcribeUrl: process.env.GFLOW_CLI_LLM_BASE_URL || null,
  openbotVars: Object.keys(process.env).filter((name) => name.startsWith("OPENBOT_") && name !== "OPENBOT_GFLOW_FAKE_LOG"),
}) + "\\n");
const PNG = Buffer.from(${JSON.stringify(PNG.toString("base64"))}, "base64");
const MP4 = Buffer.from(${JSON.stringify(MP4.toString("hex"))}, "hex");
const print = (value) => process.stdout.write(JSON.stringify(value));
const write = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
const [group, command] = args;
if (after.some((word) => String(word).includes("FAIL-WAF"))) {
  process.stderr.write("cookie ${COOKIE_SECRET}\\n");
  print({ status: "fail", error: { type: "https://gflow-cli.dev/errors/waf-rejection", detail: "refused at " + process.env.GFLOW_CLI_HOME, charged: "no", exit_code: 10 } });
  process.exit(10);
}
if (group === "credits") { print({ credits: 1234 }); process.exit(0); }
if (group === "models") { print([{ name: "veo-fast" }, { name: "nano2" }]); process.exit(0); }
if (group === "auth" && command === "renew") { print({ renewed: 1 }); process.exit(0); }
if (group === "image") {
  const out = value("--out");
  const count = Number(value("--count") || 1);
  const images = [];
  for (let index = 0; index < count; index += 1) images.push({ media_name: "img-" + Date.now() + "-" + index, local_path: write(path.join(out, "image-" + index + ".png"), PNG) });
  print(count === 1 ? images[0] : { images });
  process.exit(0);
}
if (group === "video" && ["t2v", "i2v", "r2v"].includes(command)) {
  const file = write(path.join(value("--out-dir"), "clip.mp4"), MP4);
  print({ status: "ok", succeeded: true, media_id: "clip-" + Date.now(), local_path: file, quoted_credits: 12 });
  process.exit(0);
}
if (group === "video" && command === "extend") {
  const file = write(path.join(process.env.GFLOW_CLI_OUTPUT_DIR, "videos", "extended.mp4"), MP4);
  print({ status: "ok", media_id: "ext-12345678", local_path: file, credits_spent: 8 });
  process.exit(0);
}
if (group === "video" && command === "upscale") { print({ status: "ok", local_path: write(path.join(value("--out"), "up.mp4"), MP4) }); process.exit(0); }
if (group === "video" && ["assemble", "captions"].includes(command)) { print({ status: "ok", output: write(value("--out-file"), MP4) }); process.exit(0); }
if (group === "video" && command === "transcribe") { print({ status: "ok", srt: write(value("--out-file"), "1\\n00:00:00,000 --> 00:00:01,000\\nHola\\n") }); process.exit(0); }
if (group === "audio") { print({ status: "ok", output: write(value("--out-file"), Buffer.from("ID3")) }); process.exit(0); }
print({ status: "fail", error: { type: "unknown", detail: "unknown command" } });
process.exit(2);
`;

/** The fake Python of gflow's environment, for the session helper: import and status. */
const FAKE_PYTHON = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [, , , , mode, profile] = process.argv;
const answer = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (mode === "signin") {
  // gflow's Chrome on the profile: a frame for each view, the owner's input logged, Flow signed in
  // once a click reached the page, and the session written to the profile when Chrome closes.
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  const log = process.env.OPENBOT_GFLOW_FAKE_LOG + ".signin";
  let clicked = false;
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      fs.appendFileSync(log, JSON.stringify(message) + "\\n");
      if (message.type === "view") answer({ type: "frame", data: Buffer.from("jpeg").toString("base64"), width: message.width, height: message.height });
      if (message.type === "cdp" && message.params && message.params.type === "mousePressed" && !clicked) {
        clicked = true;
        setTimeout(() => answer({ type: "ready" }), 50);
      }
      if (message.type === "close") {
        fs.writeFileSync(path.join(profile, "Default", "Cookies"), ${JSON.stringify(COOKIE_SECRET)});
        fs.writeFileSync(path.join(profile, ".gflow_browser_strategy"), "chrome");
        answer({ type: "closed", outcome: "authenticated", authenticated: true, email: "owner@example.com" });
        process.exit(0);
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else {
  const ok = fs.existsSync(path.join(profile, ".gflow_browser_strategy"));
  answer({ outcome: ok ? "authenticated" : "no_session", authenticated: ok, email: ok ? "owner@example.com" : null });
  process.exit(ok ? 0 : 1);
}
`;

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
// One tool call at a time; the next one starts when the result of the last one comes back.
const next = (threadId, turnId, queue) => {
  if (queue.length === 0) return finish(threadId, turnId);
  const { __tool, ...args } = queue[0];
  const id = "tool-" + turnId + "-" + queue.length;
  waiting.set(id, { threadId, turnId, queue: queue.slice(1) });
  write({
    id,
    method: "item/tool/call",
    params: { threadId, turnId, callId: "call-" + id, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot." + __tool, arguments: args } },
  });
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
      const parsed = JSON.parse(match[1]);
      return next(params.threadId, turnId, Array.isArray(parsed) ? parsed : [parsed]);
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
        next(turn.threadId, turn.turnId, turn.queue);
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

interface GflowRun {
  args: string[];
  cwd: string;
  home: string;
  out: string;
  telemetry: string;
  gemini: boolean;
  transcribeKey: boolean;
  transcribeUrl: string | null;
  openbotVars: string[];
}

const report: {
  calls: { name: string; success: boolean | null; text: string; card: boolean; gflowRuns: number }[];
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function jsonLines<T>(file: string): T[] {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const toolLogs = () => jsonLines<ToolLog>(fakeLog);
const gflowRuns = () => jsonLines<GflowRun>(gflowLog);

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

/** Every log line of the Google Flow code and the tool router while the check runs. */
const logLines: string[] = [];
teeLogLines(["google-flow", "google-flow-connector", "openbot-tool-router"], (line) => logLines.push(line));

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
await writeFile(fakeGflow, FAKE_GFLOW, { mode: 0o755 });
await writeFile(fakePython, FAKE_PYTHON, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agentApiKeys = new AgentApiKeys(join(userData, "agent-api-keys"));
const cli = new GoogleFlowCli({
  root: join(userData, "google-flow"),
  binary: fakeGflow,
  readKey: (name) => agentApiKeys.readNow("shared", null, name, { kind: "host", name: "Google Flow" }),
});
const agents = new AgentService({
  store,
  mailbox,
  browser,
  agentApiKeys,
  googleFlow: cli,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});
const events: AgentEvent[] = [];
agents.on("event", (event) => events.push(event));

let cardAnswer: "accept" | "decline" | "turn-on" = "decline";
/** The agent whose standing permission the owner turns on while a card waits ("turn-on"). */
let turnOnFor = "";
const cards: { command: string; reason: string; ownerOnly: boolean }[] = [];
agents.on("event", (event) => {
  if (event.type !== "approval") return;
  if (cardAnswer === "turn-on") {
    cards.push({ command: event.approval.command ?? "", reason: event.approval.reason ?? "", ownerOnly: true });
    agents.mediaAllowance.save({ agentId: turnOnFor, enabled: true, flowCreditsPerDay: 100, minimaxWeeklyPercent: 15 });
    return;
  }
  cards.push({
    command: event.approval.command ?? "",
    reason: event.approval.reason ?? "",
    ownerOnly: JSON.stringify(event.approval).includes("owner"),
  });
  void runCauseEffect(agents.respondToApproval({ requestId: event.approval.requestId, decision: cardAnswer }));
});

type FlowArgs = { __tool: string; [option: string]: unknown };

async function call(name: string, agentId: string, text: string, args: FlowArgs) {
  const cardsBefore = cards.length;
  const runsBefore = gflowRuns().length;
  const receipt = await runCauseEffect(
    // A literal ARGS>> inside the arguments (a message that carries another call) is written as \u003e.
    agents.sendMessage({
      agentId,
      text: `${text} ${CALL_MARK} <<ARGS${JSON.stringify(args).replaceAll("ARGS>>", "ARGS\\u003e\\u003e")}ARGS>>`,
    }),
  );
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, `${name}: no delivery`);
  const turnId = await waitFor(`${name} turn`, () => mailbox.getDelivery(deliveryId)?.delivery.turnId);
  const entry = await waitFor(`${name} tool result`, () => toolLogs().find((log) => log.turnId === turnId));
  await waitFor(`${name} turn end`, () => {
    const status = mailbox.getDelivery(deliveryId)?.delivery.status;
    return status === "completed" || status === "failed" || status === "interrupted";
  });
  const outcome = {
    name,
    success: entry.result?.success ?? null,
    text: entry.result?.contentItems.map((item) => item.text).join("\n") ?? "",
    card: cards.length > cardsBefore,
    gflowRuns: gflowRuns().length - runsBefore,
  };
  report.calls.push(outcome);
  return outcome;
}

const video = (extra: Partial<FlowArgs> = {}): FlowArgs => ({
  __tool: "flow_generate_video",
  prompt: "A barista pours latte art in a sunny cafe, the milk hisses softly.",
  purpose: "Cafe scene for the spring ad",
  ownerAsked: true,
  maxCredits: 20,
  model: "veo-fast",
  durationSeconds: 8,
  aspectRatio: "9:16",
  ...extra,
});

try {
  await runCauseEffect(agentApiKeys.registerSaved());
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Studio",
      description: "Makes ads.",
      avatarSeed: "studio",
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
  const runsFolder = join(userData, "google-flow", "runs");

  // 7. The owner's sign-in, in gflow's own Chrome (a fake one) through the live view.
  const connector = new GoogleFlowConnectorService({
    cli,
    keys: {
      read: (name) => agentApiKeys.readNow("shared", null, name),
      save: (name, value, actor) => agentApiKeys.ledger.save("shared", name, value, actor),
      remove: (name, actor) => {
        agentApiKeys.ledger.remove("shared", name, actor);
      },
    },
    sessionScript: join(binDir, "google-flow-session.py"),
  });
  const first = connector.status(false);
  pass("The first status read checks the profile", first.state === "checking" || first.state === "not-connected");
  await waitFor("the first check", () => connector.status(true).state === "not-connected");
  await assert.rejects(runCauseEffect(connector.signIn(false)), /Only the owner/u);
  pass("An admin who is not the owner cannot sign in", connector.status(true).state !== "signing-in");
  const started = await runCauseEffect(connector.signIn(true));
  const tabId = started.signInTabId ?? "";
  pass(
    "Sign in starts gflow's Chrome and names its window to the live view",
    started.state === "signing-in" && tabId.startsWith("google-flow-sign-in-") && connector.ownsView(tabId),
    JSON.stringify(started),
  );
  const frames: { width: number; height: number }[] = [];
  const stopView = await runCauseEffect(
    connector.startView(tabId, (frame) => frames.push({ width: frame.width, height: frame.height }), undefined, {
      viewport: { width: 390, height: 700 },
    }),
  );
  await waitFor("a frame of the sign-in window", () => frames.length > 0);
  pass(
    "The live view gets the window's frames at the owner's size",
    frames[0]?.width === 390 && frames[0]?.height === 700,
  );
  await runCauseEffect(
    connector.dispatchViewInput(tabId, {
      type: "pointer",
      action: "down",
      x: 120,
      y: 240,
      button: "left",
      clickCount: 1,
      deltaX: 0,
      deltaY: 0,
      modifiers: 0,
    }),
  );
  await runCauseEffect(
    connector.dispatchViewInput(tabId, {
      type: "key",
      action: "char",
      key: "a",
      code: "KeyA",
      text: "a",
      modifiers: 0,
    }),
  );
  const connected = await waitFor("the sign-in to end", () => {
    const status = connector.status(true);
    return status.state === "connected" ? status : null;
  });
  await Effect.runPromise(stopView());
  const sent = readFileSync(`${gflowLog}.signin`, "utf8");
  pass(
    "The owner's click and typing reach gflow's Chrome as input commands",
    sent.includes('"mousePressed"') && sent.includes('"x":120') && sent.includes('"type":"char"'),
    sent,
  );
  pass(
    "When Flow shows its app, Chrome closes, the session stays in gflow's profile, and the check passes",
    connected.account === "owner@example.com" &&
      connected.credits === 1234 &&
      readFileSync(join(cli.profileDir, "Default", "Cookies"), "utf8").includes(COOKIE_SECRET) &&
      !connector.ownsView(tabId),
    JSON.stringify(connected),
  );
  pass("The sign-in leaves no file in a run folder", filesUnder(runsFolder).length === 0);
  const asAdmin = connector.status(false);
  pass(
    "The status carries no cookie and no session file",
    !JSON.stringify(asAdmin).includes(COOKIE_SECRET) &&
      !JSON.stringify(asAdmin).includes(cli.root) &&
      !asAdmin.canManage,
  );

  // The optional keys: only the owner saves them; they are host-only vault keys.
  await assert.rejects(
    runCauseEffect(connector.saveKeys({ geminiTts: GEMINI_KEY }, false, { kind: "person" })),
    /Only the owner/u,
  );
  await assert.rejects(
    runCauseEffect(connector.saveKeys({ transcribeUrl: "http://evil.example.com/v1" }, true, { kind: "owner" })),
    /https/u,
  );
  const saved = await runCauseEffect(
    connector.saveKeys(
      {
        geminiTts: GEMINI_KEY,
        transcribeUrl: "https://api.groq.com/openai/v1",
        transcribeKey: TRANSCRIBE_KEY,
        transcribeModel: "whisper-large-v3",
      },
      true,
      { kind: "owner" },
    ),
  );
  pass(
    "Saved keys show as saved; the secret ones carry no value",
    saved.keys.geminiTts &&
      saved.keys.transcribeKey &&
      saved.keys.transcribeUrl === "https://api.groq.com/openai/v1" &&
      saved.keys.transcribeModel === "whisper-large-v3" &&
      !JSON.stringify(saved).includes(GEMINI_KEY) &&
      !JSON.stringify(saved).includes(TRANSCRIBE_KEY),
  );
  pass(
    "No agent can read the optional keys: no file, no grant",
    [
      "GFLOW_CLI_GEMINI_TTS_API_KEY",
      "GFLOW_CLI_LLM_API_KEY",
      "GFLOW_CLI_LLM_BASE_URL",
      "GFLOW_CLI_TRANSCRIBE_MODEL",
    ].every(
      (name) =>
        agentApiKeys.readNow("any", agent.id, name) === null &&
        agentApiKeys.ledger.keysFor(agent.id).every((key) => key.name !== name) &&
        !filesUnder(join(userData, "agent-api-keys", "_shared")).some((path) => path.endsWith(name)),
    ),
  );

  // 1. Not asked: a card with the credit cap; No runs nothing; Yes runs gflow with the cap.
  cardAnswer = "decline";
  const declined = await call("video not asked, declined", agent.id, "Prepare the spring campaign.", video());
  pass("A video the owner did not ask for raises a card", declined.card);
  const card = cards.at(-1);
  pass(
    "The card says what, how many, the credit cap and why",
    card?.command.includes("Make 1 video clip with Google Flow") === true &&
      card.command.includes("at most 20 Flow credits") === true &&
      card.command.includes("Purpose: Cafe scene for the spring ad") === true &&
      card.reason.includes("Flow credits") === true,
    JSON.stringify(card),
  );
  pass(
    "On No gflow never runs and nothing is written",
    declined.gflowRuns === 0 && declined.success === false && filesUnder(mediaFolder).length === 0,
  );
  cardAnswer = "accept";
  const approved = await call("video not asked, approved", agent.id, "Prepare the spring campaign.", video());
  const run = gflowRuns().at(-1);
  pass(
    "On Yes gflow runs once, with the cap, the model and Atelier's own profile",
    approved.card &&
      approved.success === true &&
      approved.gflowRuns === 1 &&
      run?.args.slice(0, 2).join(" ") === "video t2v" &&
      run.args.includes("--max-credits") &&
      run.args[run.args.indexOf("--max-credits") + 1] === "20" &&
      run.args.includes("veo-fast") &&
      run.args.includes("atelier") &&
      run.telemetry === "off" &&
      run.home === join(userData, "google-flow", "gflow") &&
      run.openbotVars.length === 0,
    JSON.stringify(run),
  );
  pass(
    "The clip is in the media folder, with its mediaId, and attached",
    filesUnder(mediaFolder).some((path) => path.endsWith(".mp4")) && approved.text.includes("mediaIds"),
    approved.text,
  );
  pass("The run folder is removed after the call", filesUnder(runsFolder).length === 0);

  // 2. A set of 3 asks once; the rest runs with no card; one more asks again.
  const setFirst = await call("set of 3, first", agent.id, "Prepare the spring campaign.", video({ batch: 3 }));
  pass(
    "A set asks once and names the whole set",
    setFirst.card &&
      cards.at(-1)?.command.includes("Make 3 video clips with Google Flow") === true &&
      cards.at(-1)?.command.includes("at most 60 Flow credits") === true,
  );
  const setSecond = await call("set of 3, second", agent.id, "Prepare the spring campaign.", video());
  const setThird = await call("set of 3, third", agent.id, "Prepare the spring campaign.", video());
  pass(
    "The rest of the set runs with no card",
    !setSecond.card && !setThird.card && setSecond.success === true && setThird.success === true,
  );
  const beyond = await call("beyond the set", agent.id, "Prepare the spring campaign.", video());
  pass("A call beyond the set asks again", beyond.card);
  const imageSet = await call("picture set", agent.id, "Prepare the spring campaign.", {
    __tool: "flow_generate_image",
    prompt: "A cup of coffee on a sunny table",
    purpose: "Coffee set",
    ownerAsked: true,
    count: 2,
  });
  pass(
    "Pictures ask with the daily allowance on the card, not a video set",
    imageSet.card &&
      cards.at(-1)?.command.includes("Make 2 pictures with Google Flow") === true &&
      cards.at(-1)?.command.includes("daily picture allowance") === true,
  );

  // 3. The owner asks in their own words: no card. Words for pictures do not cover a video.
  cardAnswer = "decline";
  const asked = await call(
    "owner asked for a video",
    agent.id,
    "Hazme un vídeo de un barista sirviendo café.",
    video(),
  );
  pass("A video the owner asked for runs with no card", !asked.card && asked.success === true && asked.gflowRuns === 1);
  const wrongKind = await call(
    "owner asked for pictures, agent makes a video",
    agent.id,
    "Genera unas fotos del café.",
    video(),
  );
  pass("Words for pictures do not cover a video", wrongKind.card && wrongKind.gflowRuns === 0);
  const notClaimed = await call("owner asked, agent says not", agent.id, "Haz un vídeo.", video({ ownerAsked: false }));
  pass("The agent's own doubt asks", notClaimed.card && notClaimed.gflowRuns === 0);

  // 4. A routine run asks.
  const before = toolLogs().length;
  const runner = agents.createRoutine({
    agentId: agent.id,
    name: "Daily clip",
    instruction: `Haz un vídeo del café. ${CALL_MARK} <<ARGS${JSON.stringify(video())}ARGS>>`,
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  const cardsBeforeRun = cards.length;
  const runsBeforeRun = gflowRuns().length;
  await runCauseEffect(agents.testRoutine({ agentId: agent.id, routineId: runner.id }));
  await waitFor("the routine run tool result", () => toolLogs()[before]);
  pass(
    "A routine run asks the owner before it makes a video",
    cards.length > cardsBeforeRun && gflowRuns().length === runsBeforeRun,
  );

  // 5. Files: the agent's own only, checked before any card; gflow gets copies.
  mkdirSync(mediaFolder, { recursive: true });
  writeFileSync(join(mediaFolder, "ana.png"), PNG);
  writeFileSync(join(mediaFolder, "music.mp3"), Buffer.from("ID3"));
  writeFileSync(join(root, "outside.png"), PNG);
  symlinkSync(join(root, "outside.png"), join(mediaFolder, "link.png"));
  writeFileSync(join(mediaFolder, "notes.txt"), "not a picture");
  for (const [name, path] of [
    ["an absolute path outside", "/etc/hostname"],
    ["a path with ..", "../../../etc/passwd"],
    ["a link that leads out", "media/link.png"],
    ["a file that is not a picture", "media/notes.txt"],
    ["a missing file", "media/nothing.png"],
    ["the vault folder", join(userData, "agent-api-keys", "ledger.json")],
  ] as const) {
    cardAnswer = "accept";
    const refused = await call(
      `reference: ${name}`,
      agent.id,
      "Prepare the spring campaign.",
      video({ startFrame: path, ownerAsked: false }),
    );
    pass(
      `A picture that is ${name} is refused before any card or gflow run`,
      !refused.card && refused.gflowRuns === 0 && refused.success === false,
      refused.text,
    );
  }
  const withRef = await call(
    "reference pictures",
    agent.id,
    "Haz un vídeo con Ana.",
    video({ referenceImages: ["media/ana.png"] }),
  );
  const refRun = gflowRuns().at(-1);
  const refPath = refRun ? (refRun.args[refRun.args.indexOf("--ref") + 1] ?? "") : "";
  pass(
    "gflow gets a copy of the agent's picture in its own run folder, never the agent's path",
    withRef.success === true &&
      refRun?.args[1] === "r2v" &&
      refPath.startsWith(runsFolder) &&
      !refRun.args.some((arg) => arg.includes(agent.workspacePath)),
    JSON.stringify(refRun),
  );
  pass("The run folders are gone", filesUnder(runsFolder).length === 0);

  // A failure: Flow's refusal reaches the agent in plain words, with no host path and no cookie.
  const waf = await call("unusual activity", agent.id, "Haz un vídeo.", video({ prompt: "FAIL-WAF scene" }));
  pass(
    "A refusal says to wait, and carries no cookie and no host path",
    waf.success === false &&
      waf.text.includes("unusual activity") &&
      !waf.text.includes(COOKIE_SECRET) &&
      !waf.text.includes(userData),
    waf.text,
  );

  // 6. Free tools: no card, and the keys reach only gflow.
  cardAnswer = "decline";
  const cardsBeforeFree = cards.length;
  const status = await call("status", agent.id, "Prepare the spring campaign.", { __tool: "flow_status" });
  pass("flow_status reads the balance with no card", status.success === true && status.text.includes("1234"));
  const models = await call("models", agent.id, "Prepare the spring campaign.", { __tool: "flow_models" });
  pass("flow_models lists the models with no card", models.success === true && models.text.includes("veo-fast"));
  const narrate = await call("narrate", agent.id, "Prepare the spring campaign.", {
    __tool: "flow_narrate",
    text: "Bienvenidos a la primavera.",
    provider: "gemini",
    voice: "Algieba",
  });
  const narrateRun = gflowRuns().at(-1);
  pass(
    "flow_narrate runs with no card and gflow alone gets the Gemini key",
    narrate.success === true && narrateRun?.gemini === true && narrateRun.args.includes("gemini"),
    narrate.text,
  );
  writeFileSync(join(mediaFolder, "a.mp4"), MP4);
  writeFileSync(join(mediaFolder, "b.mp4"), MP4);
  const assemble = await call("assemble", agent.id, "Prepare the spring campaign.", {
    __tool: "flow_assemble",
    clips: ["media/a.mp4", "media/b.mp4"],
    music: "media/music.mp3",
    duck: true,
    fileName: "spring ad",
  });
  pass(
    "flow_assemble joins the clips with music, no card",
    assemble.success === true && filesUnder(mediaFolder).some((path) => /spring-ad-[0-9a-f]{4}\.mp4$/u.test(path)),
    assemble.text,
  );
  const transcribe = await call("transcribe", agent.id, "Prepare the spring campaign.", {
    __tool: "flow_transcribe",
    video: "media/a.mp4",
    language: "es",
  });
  const transcribeRun = gflowRuns().at(-1);
  pass(
    "flow_transcribe runs with no card, with the transcription settings in gflow's environment only",
    transcribe.success === true &&
      transcribeRun?.transcribeKey === true &&
      transcribeRun.transcribeUrl === "https://api.groq.com/openai/v1" &&
      filesUnder(mediaFolder).some((path) => path.endsWith(".srt")),
    transcribe.text,
  );
  const captions = await call("captions", agent.id, "Prepare the spring campaign.", {
    __tool: "flow_captions",
    video: "media/a.mp4",
    srt: "media/nothing.srt",
  });
  pass("A missing subtitle file is refused before gflow", captions.success === false && captions.gflowRuns === 0);
  pass("No free tool raised a card", cards.length === cardsBeforeFree);

  // Sign out removes the profile; the next paid call says it is signed out only through gflow.
  await assert.rejects(runCauseEffect(connector.signOut(false)), /Only the owner/u);
  const signedOut = await runCauseEffect(connector.signOut(true));
  pass("Sign out removes the session", signedOut.state === "not-connected" && !existsSync(cli.profileDir));

  // 9. The standing permission (docs/approvals.md, "Media generation"): off asks, on runs inside the
  // daily Flow credit budget, over the budget asks again and says so.
  const { localizeSourceText, sourceText } = await import("@openbot/i18n/source");
  const amountEs = localizeSourceText(sourceText("status.agent.flowCard.credits", { credits: 360 }), "es");
  pass(
    "The amount of the card is in the reader's language, with no English left",
    amountEs === "como mucho 360 créditos de Flow de tu cuenta de Google",
    amountEs,
  );
  pass(
    "The standing permission is off by default, with 100 credits a day",
    !agents.mediaAllowance.settings(agent.id).enabled &&
      agents.mediaAllowance.settings(agent.id).flowCreditsPerDay === 100,
  );
  cardAnswer = "decline";
  const offCard = await call("standing off", agent.id, "Prepare the spring campaign.", video());
  pass("With the permission off the card appears as before", offCard.card && offCard.gflowRuns === 0);
  turnOnFor = agent.id;
  cardAnswer = "turn-on";
  const cardsBeforeStale = cards.length;
  const stale = await call("card waits, owner turns it on", agent.id, "Prepare the spring campaign.", video());
  pass(
    "Turning the permission on answers the waiting card that fits the budget, and gflow runs",
    cards.length === cardsBeforeStale + 1 && stale.success === true && stale.gflowRuns === 1,
    stale.text,
  );
  pass(
    "The waiting card used 20 credits of the day",
    agents.mediaAllowance.view(agent.id).usage.flowCredits <= 20 &&
      agents.mediaAllowance.view(agent.id).usage.flowCredits > 0,
    JSON.stringify(agents.mediaAllowance.view(agent.id)),
  );
  cardAnswer = "decline";
  let ranOn = 0;
  for (let index = 0; index < 3; index += 1) {
    const withinBudget = await call(`standing ${index}`, agent.id, "Prepare the spring campaign.", video());
    if (!withinBudget.card && withinBudget.success === true && withinBudget.gflowRuns === 1) ranOn += 1;
  }
  pass("Three more videos inside the budget run with no card", ranOn === 3, String(ranOn));
  const usedNow = agents.mediaAllowance.view(agent.id).usage.flowCredits;
  pass(
    "The budget counts what was used (the quote when Flow gives one)",
    usedNow > 0 && usedNow <= 80,
    String(usedNow),
  );
  agents.mediaAllowance.save({ ...agents.mediaAllowance.settings(agent.id), flowCreditsPerDay: 25 });
  const overBudget = await call("standing over budget", agent.id, "Prepare the spring campaign.", video());
  pass(
    "Over the daily budget the card returns, says the budget is used up, and gflow does not run",
    overBudget.card &&
      overBudget.gflowRuns === 0 &&
      cards.at(-1)?.reason.includes("limit is used up for today") === true,
    cards.at(-1)?.reason,
  );
  agents.mediaAllowance.save({ ...agents.mediaAllowance.settings(agent.id), enabled: false });

  // 10. The owner's request chain: the owner asks the Director, who passes the work to the Producer.
  const director = await runCauseEffect(
    agents.createAgent({
      name: "Director",
      description: "Delegates.",
      avatarSeed: "director",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  const producer = await runCauseEffect(
    agents.createAgent({
      name: "Producer",
      description: "Makes them.",
      avatarSeed: "producer",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  for (const created of [director, producer])
    await waitFor("the first chat turn to end", () =>
      agents
        .listQueue(created.id)
        .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
    );
  const extend = (purpose: string): FlowArgs => ({
    __tool: "flow_extend_video",
    mediaId: "clip-12345678",
    prompt: "The same shot continues.",
    purpose,
    ownerAsked: true,
    maxCredits: 30,
  });
  async function delegated(name: string, ownerText: string, calls: FlowArgs[]) {
    const cardsBefore = cards.length;
    const runsBefore = gflowRuns().length;
    const logsBefore = toolLogs().length;
    const relay = await call(`${name}: owner to Director`, director.id, ownerText, {
      __tool: "send_message",
      recipientAgentIds: [producer.id],
      text: `Hazlo ${CALL_MARK} <<ARGS${JSON.stringify(calls)}ARGS>>`,
      expectsReply: true,
    });
    assert.ok(relay.success, `${name}: the Director's message failed: ${relay.text}`);
    const results = await waitFor(`${name}: the Producer's calls`, () => {
      const fresh = toolLogs().slice(logsBefore + 1);
      return fresh.length >= calls.length ? fresh : null;
    });
    await waitFor(`${name}: the Producer's turn to end`, () =>
      agents
        .listQueue(producer.id)
        .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
    );
    return {
      successes: results.map((entry) => entry.result?.success === true),
      cardsRaised: cards.length - cardsBefore,
      gflowRuns: gflowRuns().length - runsBefore,
    };
  }
  cardAnswer = "decline";
  const c1 = await delegated("4 videos", "Hazme 2 videos del café, por favor.", [
    video({ purpose: "Take 1" }),
    video({ purpose: "Take 2" }),
    extend("Take 1 longer"),
    extend("Take 2 longer"),
    video({ purpose: "Take 3" }),
  ]);
  pass(
    "Work passed on through a teammate under 'Hazme 2 videos' runs with no card: 2 videos and 2 longer clips",
    c1.successes.slice(0, 4).every(Boolean) && c1.gflowRuns === 4,
    JSON.stringify(c1),
  );
  pass(
    "After the 2 videos are used, a third asks the owner again and No runs nothing",
    c1.successes[4] === false && c1.cardsRaised === 1 && c1.gflowRuns === 4,
    JSON.stringify(c1),
  );
  const c2 = await delegated("not asked", "Prepara la campaña de primavera.", [video({ purpose: "Take A" })]);
  pass(
    "A chain that did not ask for media still asks",
    c2.cardsRaised === 1 && c2.successes[0] === false && c2.gflowRuns === 0,
    JSON.stringify(c2),
  );
  const c3 = await delegated("a corrected number", "Hazme los otros dos videos. Perdon, los otros 3 videos.", [
    video({ purpose: "Take 4" }),
    video({ purpose: "Take 5" }),
    video({ purpose: "Take 6" }),
  ]);
  pass(
    "The owner's last stated number sizes the scope: 3 videos run with no card",
    c3.successes.every(Boolean) && c3.cardsRaised === 0,
    JSON.stringify(c3),
  );

  // 8. No cookie, session or key anywhere the agent, the chat or the logs reach.
  const conversation = await runCauseEffect(agents.readConversation(agent.id));
  const secrets = [COOKIE_SECRET, GEMINI_KEY, TRANSCRIBE_KEY];
  pass(
    "No tool result holds a cookie or a key",
    report.calls.every((entry) => secrets.every((secret) => !entry.text.includes(secret))),
  );
  pass(
    "No chat message holds a cookie or a key",
    secrets.every((secret) => !JSON.stringify(conversation.messages).includes(secret)),
  );
  const agentFiles = [...filesUnder(agent.workspacePath), ...filesUnder(store.sharedRoot)];
  pass(
    "No file of the agent holds a cookie or a key",
    agentFiles.every((path) => secrets.every((secret) => !readFileSync(path).includes(Buffer.from(secret)))),
  );
  pass(
    "No log line holds a cookie or a key",
    secrets.every((secret) => !logLines.join("").includes(secret)),
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
