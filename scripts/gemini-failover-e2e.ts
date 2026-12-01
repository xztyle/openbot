// Gemini (provider `antigravity`) in the guardrails' failover: a step and a target of the fallback
// chains, and a spent Google plan quota that ends the turn on the usage limit, as Claude's does.
// 1. `GuardrailsService` with its state file and a runtime double: an order with Gemini steps
//    survives a save and a restart; a Claude agent whose plan is out moves to Gemini; a Gemini agent
//    (Flash, medium tier) whose quota is out moves along its order, past a step that is out; a
//    Gemini pool that is out is passed over; the owner's Gemini off-switch passes it over too.
// 2. The real Gemini driver with a fake server that answers a prompt with Antigravity's "Usage Limit
//    Reached" text: the client reports the usage limit (`openbot/usageLimit`) before the turn's
//    error, so the agent service holds the agent and the failover may move it.
// `bun scripts/gemini-failover-e2e.ts`. Writes .openbot-build/gemini-failover-e2e/report.json.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_GUARDRAIL_POLICY,
  type GuardrailChainChoice,
  type GuardrailPolicy,
} from "@openbot/contracts/guardrails";
import type { AgentModelChoice } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { USAGE_LIMIT_METHOD } from "../src/backend/agent/usage-limit-gate";
import type { AgentClient } from "../src/backend/agent-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { GuardrailEventLog } from "../src/backend/guardrails/guardrail-event-log";
import {
  type GuardrailAgent,
  type GuardrailsRuntime,
  GuardrailsService,
} from "../src/backend/guardrails/guardrails-service";
import { type AppServerNotification, getRecord, getString } from "../src/backend/protocol";
import { BUILT_IN_PROVIDER_DRIVERS, NO_PROVIDER_CREDENTIALS } from "../src/backend/provider-drivers";

const OUT = resolve(import.meta.dirname, "../.openbot-build/gemini-failover-e2e");
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
function check(name: string, ok: boolean, detail?: unknown) {
  checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
}

const FAKE_AGY = `#!/usr/bin/env node
const NL = String.fromCharCode(10);
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
function handle(message) {
  if (message.id === undefined) return;
  switch (message.method) {
    case "initialize":
      return write({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    case "session/new":
      return write({ id: message.id, result: {
        sessionId: "s-" + message.id,
        models: { availableModels: [{ modelId: "gemini-3-flash", name: "Gemini 3 Flash" }], currentModelId: "gemini-3-flash" },
      } });
    case "session/prompt":
      write({ method: "session/update", params: { sessionId: message.params.sessionId, update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Usage Limit Reached" + NL + NL + "Your quota resets in 3 days." },
      } } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    default:
      return write({ id: message.id, result: {} });
  }
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf(NL)) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
`;

const dir = await mkdtemp(join(tmpdir(), "gemini-failover-e2e-"));
let client: AgentClient | null = null;
try {
  // 1. The guardrails.
  const claudeAgent: GuardrailAgent = {
    id: "ana-1",
    name: "Ana",
    provider: "claude",
    model: "claude-sonnet-5-5",
    threadId: "public-ana",
  };
  const geminiAgent: GuardrailAgent = {
    id: "gus-1",
    name: "Gus",
    provider: "antigravity",
    model: "gemini-3-flash",
    threadId: "public-gus",
  };
  const now = () => Math.round(Date.now() / 1000);
  const pools: Record<string, number> = { claude: 100, codex: 10, antigravity: 20 };
  const runtime: GuardrailsRuntime = {
    agents: () => [claudeAgent, geminiAgent],
    spaceOf: () => "space-1",
    dailyTotals: () => [],
    turnTotals: () => ({ tokens: 0, costUsd: 0 }),
    costsSince: () => new Map(),
    meterAccounts: () =>
      Object.entries(pools).map(([provider, usedPercent]) => ({
        provider,
        accountId: "default",
        pooled: false,
        inUse: true,
        windows: [{ usedPercent, windowDurationMins: 300, resetsAt: now() + 3_600 }],
        agents: 1,
      })),
    agentAccount: (agentId) =>
      agentId === "gus-1"
        ? { provider: "antigravity", accountId: "default" }
        : { provider: "claude", accountId: "default" },
    turnTask: () => [],
    steer: () => Effect.succeed(true),
    interrupt: () => Effect.void,
    scheduleDrain: () => undefined,
    generateCheap: () => Effect.succeed("{}"),
    notifyOwner: () => undefined,
    alertOwner: () => undefined,
    noteAgent: () => undefined,
    recordTrust: () => undefined,
    // As `guardrailsRuntime` does with an order: its steps, apart from the agent's own model.
    failoverTargets: (agent, _allowApiKey, chain) =>
      (chain ?? [])
        .filter((step) => !(step.provider === agent.provider && step.model === agent.model))
        .map((step): AgentModelChoice => ({ provider: step.provider, model: step.model })),
    changed: () => undefined,
  };
  const geminiPro: GuardrailChainChoice = { provider: "antigravity", model: "gemini-3.1-pro" };
  const sonnet: GuardrailChainChoice = { provider: "claude", model: "claude-sonnet-5-5" };
  const codex: GuardrailChainChoice = { provider: "codex", model: "gpt-6.2-sol" };
  const policy: GuardrailPolicy = {
    ...DEFAULT_GUARDRAIL_POLICY,
    failover: {
      ...DEFAULT_GUARDRAIL_POLICY.failover,
      enabled: true,
      tiers: ["small", "medium", "large"],
      chains: { default: [geminiPro, codex], byModel: { "gemini-3-flash": [sonnet, codex] } },
    },
  };
  const file = join(dir, "guardrails-v1.json");
  const guardrails = new GuardrailsService({ file, events: new GuardrailEventLog(join(dir, "guardrails")) });
  guardrails.connect(runtime);
  await Effect.runPromise(guardrails.savePolicy(policy));
  const reread = new GuardrailsService({ file, events: new GuardrailEventLog(join(dir, "guardrails")) });
  check(
    "an order with a Gemini step survives a restart",
    JSON.stringify(reread.policy().failover.chains?.default) === JSON.stringify([geminiPro, codex]),
    reread.policy().failover.chains,
  );
  const claudeMove = guardrails.failoverChoice(claudeAgent);
  check("a Claude agent whose plan is out moves to Gemini", claudeMove?.provider === "antigravity", claudeMove);
  check("a Gemini agent with room stays", guardrails.failoverChoice(geminiAgent) === null);
  const geminiMove = guardrails.failoverChoice(geminiAgent, { limited: true });
  // Its order is Sonnet, then Codex; Claude's plan is out too, so it goes on to Codex.
  check(
    "a Gemini agent whose quota is out moves along its order, past a step that is out",
    geminiMove?.provider === "codex" && geminiMove.model === "gpt-6.2-sol",
    geminiMove,
  );
  pools.claude = 10;
  await Effect.runPromise(guardrails.savePolicy(policy));
  const toSonnet = guardrails.failoverChoice(geminiAgent, { limited: true });
  check(
    "with room on Claude it moves to Sonnet, its order's first step",
    toSonnet?.provider === "claude" && toSonnet.model === "claude-sonnet-5-5",
    toSonnet,
  );
  pools.claude = 100;
  pools.antigravity = 100;
  await Effect.runPromise(guardrails.savePolicy(policy));
  const pastGemini = guardrails.failoverChoice(claudeAgent);
  check("a Gemini pool that is out is passed over", pastGemini?.provider === "codex", pastGemini);
  pools.antigravity = 20;
  await Effect.runPromise(guardrails.savePolicy({ ...policy, disabledProviders: [{ provider: "antigravity" }] }));
  const switchedOff = guardrails.failoverChoice(claudeAgent);
  check("the owner's Gemini off-switch passes it over", switchedOff?.provider === "codex", switchedOff);
  check(
    "the off-switch keeps Gemini on the wire",
    reread.policy() !== null &&
      new GuardrailsService({ file, events: new GuardrailEventLog(join(dir, "guardrails")) })
        .policy()
        .disabledProviders?.some((entry) => entry.provider === "antigravity") === true,
  );

  // 2. A spent quota ends the turn on the usage limit.
  const agy = join(dir, "agy", "bin", "agy_acp_server");
  await mkdir(join(dir, "agy", "bin"), { recursive: true });
  await writeFile(agy, FAKE_AGY);
  await chmod(agy, 0o755);
  const driver = BUILT_IN_PROVIDER_DRIVERS.find((candidate) => candidate.id === "antigravity");
  if (!driver) throw new Error("The Gemini driver is registered.");
  const started = driver.createClient(
    { executable: agy, version: "1.5.2", source: "managed" },
    15_000,
    NO_PROVIDER_CREDENTIALS,
  );
  client = started;
  const order: string[] = [];
  let completed: () => void = () => undefined;
  const done = new Promise<void>((resolveDone) => {
    completed = resolveDone;
  });
  let status: string | null = null;
  started.on("notification", (notification: AppServerNotification) => {
    if (notification.method === USAGE_LIMIT_METHOD || notification.method === "error") order.push(notification.method);
    if (notification.method === "turn/completed") {
      status = getString(getRecord(notification.params, "turn"), "status");
      completed();
    }
  });
  started.start();
  const threadId = await runCauseEffect(
    started.request("thread/start", { cwd: dir, model: "gemini-3-flash", persistSession: false }, (value) => {
      const id = getString(getRecord(value, "thread"), "id");
      if (!id) throw new Error("thread/start returned no thread id.");
      return id;
    }),
  );
  await runCauseEffect(
    started.request("turn/start", { threadId, input: [{ type: "text", text: "Work." }] }, (value) => value),
  );
  await Promise.race([done, new Promise((_, fail) => setTimeout(() => fail(new Error("No turn end.")), 30_000))]);
  check(
    "a spent Gemini quota reports the usage limit before the error",
    JSON.stringify(order) === JSON.stringify([USAGE_LIMIT_METHOD, "error"]),
    order,
  );
  check("the turn fails", status === "failed", status);
} catch (error) {
  check("no exception", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  if (client) await runCauseEffect(client.stop()).catch(() => undefined);
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

const passed = checks.length > 0 && checks.every((entry) => entry.ok);
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, "report.json"), `${JSON.stringify({ passed, checks }, null, 2)}\n`);
for (const entry of checks) process.stdout.write(`${entry.ok ? "ok  " : "FAIL"} ${entry.name}\n`);
process.stdout.write(`${passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
process.exit(passed ? 0 : 1);
