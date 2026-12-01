// Drives the Home Assistant relay (`src/main/home-assistant-relay.ts`) against a fake Home Assistant
// over HTTP: chat cards and pinned cards ring on their own schedules until they are answered, the owner
// at Atelier or in quiet hours holds a ring, the Live Activity shows cards and working agents with a
// throttle, and no request carries an agent name, a card's text or an id.
//
// `bun scripts/home-assistant-relay-e2e.ts`
// Writes .openbot-build/home-assistant-relay-e2e/report.json.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentAttentionItem, AgentEvent } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { translateFor } from "@openbot/i18n";
import { homeAssistantSender } from "../src/main/home-assistant-client";
import { homeAssistantSettings, ringMinutes } from "../src/main/home-assistant-config";
import { HomeAssistantRelay } from "../src/main/home-assistant-relay";

const OUT = resolve(import.meta.dirname, "../.openbot-build/home-assistant-relay-e2e");
const TOKEN = "e2e-home-assistant-token";
const TARGET = "mobile_app_e2e_phone";
const MINUTE = 60_000;
/** Text that must never reach the phone. */
const PRIVATE = ["Contadora Ana", "Pagar factura SECRETA", "agent-ana", "req-1", "req-2", "TICKET-42", TOKEN];

interface Received {
  path: string;
  authorization: string | null;
  raw: string;
  /** `<data.tag>:<message>`. */
  line: string;
  progress: unknown;
  progressMax: unknown;
  silent: unknown;
}

const received: Received[] = [];
const waiters = new Set<() => void>();
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const raw = await request.text();
    received.push(receivedRequest(new URL(request.url).pathname, request.headers.get("authorization"), raw));
    for (const wake of waiters) wake();
    return Response.json([]);
  },
});

function receivedRequest(path: string, authorization: string | null, raw: string): Received {
  const body = JSON.parse(raw);
  assert.ok(isDynamicRecord(body) && typeof body.message === "string" && isDynamicRecord(body.data));
  const { message, data } = body;
  return {
    path,
    authorization,
    raw,
    line: `${String(data.tag)}:${message}`,
    progress: data.progress,
    progressMax: data.progress_max,
    silent: data.silent,
  };
}

/** Waits until the fake Home Assistant has `count` requests. */
async function receivedCount(count: number): Promise<void> {
  if (received.length >= count) return;
  await new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`Expected ${count} requests, got ${received.length}.`)), 5_000);
    const wake = () => {
      if (received.length < count) return;
      clearTimeout(timer);
      waiters.delete(wake);
      done();
    };
    waiters.add(wake);
  });
}

let clock = Date.parse("2026-12-01T15:00:00Z");
let items: AgentAttentionItem[] = [];
let activeTurns: Array<{ agentId: string }> = [];
const owner = { active: false, quiet: false };
const emitter = new EventEmitter();
const agents = {
  on: (event: "event", listener: (event: AgentEvent) => void) => emitter.on(event, listener),
  off: (event: "event", listener: (event: AgentEvent) => void) => emitter.off(event, listener),
  attentionItems: () => items,
  getRuntimeSnapshot: () => ({ agents: ["agent-ana", "agent-b", "agent-c"], activeTurns }),
};

const { config } = homeAssistantSettings(
  { OPENBOT_HOME_ASSISTANT_URL: `http://127.0.0.1:${server.port}/`, OPENBOT_HOME_ASSISTANT_NOTIFY: `notify.${TARGET}` },
  TOKEN,
);
assert.ok(config);
const relay = new HomeAssistantRelay({
  config,
  agents,
  away: {
    allowPush: () => !owner.quiet,
    activeNow: () => owner.active,
    quietNow: () => (owner.quiet ? { kind: "quiet-hours" } : null),
  },
  send: homeAssistantSender(config.url, TOKEN),
  translate: translateFor("es"),
  logger: { warn: (message) => process.stderr.write(`${message}\n`) },
  now: () => clock,
});

function card(requestId: string, pinned = false): AgentAttentionItem {
  return {
    kind: pinned ? "form" : "question",
    requestId,
    agentId: "agent-ana",
    threadId: "thread-1",
    turnId: pinned ? "motion" : "turn-1",
    createdAt: new Date(clock).toISOString(),
    summary: pinned ? "TICKET-42 Pagar factura SECRETA" : "Contadora Ana: Pagar factura SECRETA",
    ...(pinned ? { url: "https://motion.example/TICKET-42" } : {}),
  };
}

function setCards(next: AgentAttentionItem[]): void {
  items = next;
  emitter.emit("event", { type: "agent-attention-changed", items } satisfies AgentEvent);
}

/** Moves the clock, runs one check, and returns the requests it made. */
async function at(minutes: number, expected: number): Promise<Received[]> {
  clock += minutes * MINUTE;
  const before = received.length;
  relay.check();
  await receivedCount(before + expected);
  // Sends that should not happen would arrive in this time.
  await Bun.sleep(50);
  assert.equal(received.length, before + expected, `requests after +${minutes} min`);
  return received.slice(before);
}

const lines = (requests: Received[]) => requests.map((request) => request.line).sort();
const checks: Array<{ name: string; sent: string[] }> = [];
async function step(name: string, minutes: number, expected: string[]): Promise<Received[]> {
  const requests = await at(minutes, expected.length);
  assert.deepEqual(lines(requests), [...expected].sort(), name);
  checks.push({ name, sent: lines(requests) });
  return requests;
}

const CHAT = "atelier-chat-cards:Un agente espera tu respuesta.";
const PINNED = "atelier-pinned-cards:Una tarea espera tu revisión.";

relay.start();
setCards([card("req-1")]);
await step("a chat card rings at once", 0, [CHAT, "atelier-status:1 te necesita"]);
await step("no ring before 5 min", 4, []);
await step("ring at 5 min", 1, [CHAT]);
await step("ring at 15 min", 10, [CHAT]);
owner.active = true;
await step("the owner at Atelier holds the 30 min ring", 15, []);
owner.active = false;
await step("the held ring goes when the owner leaves", 0, [CHAT]);

setCards([...items, card("req-2", true)]);
await step("a pinned card rings at once", 0, [PINNED, "atelier-status:2 te necesitan"]);
owner.quiet = true;
await step("quiet hours hold the rings", 30, []);
owner.quiet = false;
await step("the held rings go after quiet hours", 0, [CHAT, PINNED]);

activeTurns = [{ agentId: "agent-b" }];
await step("the Live Activity counts working agents", 1, ["atelier-status:2 te necesitan · 1 trabajando"]);
setCards(items.filter((item) => item.requestId !== "req-1"));
await step("an answered chat card leaves the phone at once", 0, ["atelier-chat-cards:clear_notification"]);
await step("the Live Activity waits 15 s after its last change", 0.5, ["atelier-status:1 te necesita · 1 trabajando"]);
setCards([]);
await step("an answered pinned card leaves the phone", 1, [
  "atelier-pinned-cards:clear_notification",
  "atelier-status:1 trabajando",
]);
activeTurns = [...activeTurns, { agentId: "agent-c" }];
await step("a working-only change waits a minute", 0.5, []);
const [working] = await step("then it shows, silent, with a bar", 0.5, ["atelier-status:2 trabajando"]);
assert.equal(working?.progress, 2);
assert.equal(working?.progressMax, 3);
assert.equal(working?.silent, true);
activeTurns = [];
await step("nothing to show ends the Live Activity", 1, ["atelier-status:clear_notification"]);

relay.dispose();
await server.stop();

for (const request of received) {
  assert.equal(request.path, `/api/services/notify/${TARGET}`);
  assert.equal(request.authorization, `Bearer ${TOKEN}`);
  for (const secret of PRIVATE) assert.ok(!request.raw.includes(secret), `a request carries ${secret}`);
}
checks.push({ name: "no request carries a name, a card's text, an id or the token", sent: [] });

const custom = homeAssistantSettings(
  {
    OPENBOT_HOME_ASSISTANT_URL: "http://ha.internal:8123",
    OPENBOT_HOME_ASSISTANT_NOTIFY: "a,b",
    OPENBOT_HOME_ASSISTANT_CHAT_CARDS: "0,10",
    OPENBOT_HOME_ASSISTANT_CHAT_CARDS_REPEAT: "0",
    OPENBOT_HOME_ASSISTANT_PINNED_CARDS: "later",
  },
  TOKEN,
);
assert.ok(custom.config);
assert.deepEqual(ringMinutes(custom.config.chatCards), [0, 10]);
assert.deepEqual(custom.config.pinnedCards, config.pinnedCards);
assert.equal(custom.problems.length, 1);
assert.equal(homeAssistantSettings({ OPENBOT_HOME_ASSISTANT_URL: "http://x" }, TOKEN).config, null);
checks.push({ name: "a custom schedule applies; a wrong one keeps the default", sent: custom.problems.slice() });

mkdirSync(OUT, { recursive: true });
writeFileSync(
  resolve(OUT, "report.json"),
  `${JSON.stringify({ requests: received.length, passed: checks }, null, 2)}\n`,
);
process.stdout.write(`home-assistant-relay-e2e: ${checks.length} checks passed, ${received.length} requests\n`);
