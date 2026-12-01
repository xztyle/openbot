// Gemini (provider `antigravity`, Google's Antigravity ACP server) as an agent provider on a server,
// on the real driver and the agent jail (src/backend/agent-jail.ts). A fake server stands in for
// Google's, which needs an account: in a prompt it probes what its process can reach, calls Atelier's
// tool through the MCP server that the session got (the agent's openbot tools reach Gemini this
// way), and answers with what it found. It checks that:
// 1. a turn runs in the jail: the process is jailed, with the agent's own home, and reads the agent's
//    workspace but not another agent's key or another provider's sign-in;
// 2. Atelier's tool works through Gemini: the session lists it, the call reaches the host and the
//    host's answer comes back to Gemini;
// 3. with a Google sign-in the process never gets the vault's Gemini key; with no Google sign-in the
//    key in Keys and passwords signs Gemini in (`gemini-api-key`), and Google's models are listed;
// 4. the vault gives the shared `GEMINI_API_KEY` to no agent and writes no file of it, and an agent
//    of another provider cannot read Gemini's Google token;
// 5. no file of the server home holds the key in plain text.
// Needs Linux with Landlock 3 and python3. `bun scripts/gemini-provider-e2e.ts`.
// Writes .openbot-build/gemini-provider-e2e/report.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { AgentClient } from "../src/backend/agent-client";
import { AgentJail, type AgentJailHost } from "../src/backend/agent-jail";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { GEMINI_VAULT_KEY_NAME, geminiApiKey, geminiGoogleTokenPath } from "../src/backend/gemini-vault-key";
import type { ProcessConfinement } from "../src/backend/process-confinement";
import { type AppServerNotification, type AppServerRequest, getRecord, getString } from "../src/backend/protocol";
import { BUILT_IN_PROVIDER_DRIVERS, type ProviderClientContext } from "../src/backend/provider-drivers";
import { SecretLedger } from "../src/backend/secret-ledger";

const OUT = resolve(import.meta.dirname, "../.openbot-build/gemini-provider-e2e");
// Not in /tmp: the jail gives /tmp to every agent.
const root = join(OUT, "root");
const home = join(root, "home");
const userData = join(home, ".config", "OpenBot");
const openbotRoot = join(home, "OpenBot");
const workspace = join(openbotRoot, "Agents", "agent-a");
const ownSpace = join(openbotRoot, "Spaces", "one", "Shared");
const otherKey = join(userData, "agent-api-keys", "agent-b", "KEY_B");
const claudeSignIn = join(home, ".claude", ".credentials.json");
const geminiHome = join(home, ".gemini");
// In the workspace: the jail lets the server write nowhere else of the test.
const agyLog = join(workspace, ".agy.jsonl");
const KEY = "AIzaSy-e2e-gemini-vault-key-5d71b0";
const TOKEN_TEXT = "google-refresh-token-e2e-91aa";
const OTHER_SECRET = "other-agent-key-73c1";
const CLAUDE_SECRET = "claude-sign-in-e2e-2b40";
const SKILL_TEXT = "gemini-workspace-file-4410";

// The server: session/new keeps the MCP servers of the session; a prompt probes and calls the tool.
const FAKE_AGY = `const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const NL = String.fromCharCode(10);
const home = process.env.GEMINI_HOME || path.join(require("node:os").homedir(), ".gemini");
const token = path.join(home, "antigravity-acp", "acp_token.json");
const log = (entry) => fs.appendFileSync(${JSON.stringify(agyLog)}, JSON.stringify(entry) + NL);
let keyAuthenticated = false;
const sessions = new Map();
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const say = (sessionId, text) => write({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const readable = (file) => { try { fs.readFileSync(file); return "yes"; } catch { return "no"; } };
function mcp(server, body) {
  return new Promise((done, fail) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    for (const header of server.headers || []) headers[header.name] = header.value;
    const request = http.request(server.url, { method: "POST", headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => {
        if (!text.trim()) return done(null);
        const data = text.includes("data:") ? text.split(NL).filter((line) => line.startsWith("data:")).map((line) => line.slice(5)).join("") : text;
        try { done(JSON.parse(data)); } catch (error) { fail(error); }
      });
    });
    request.on("error", fail);
    request.end(JSON.stringify(body));
  });
}
async function prompt(message) {
  const sessionId = message.params.sessionId;
  const probe = {
    jailed: process.env.OPENBOT_AGENT_JAILED || "0",
    home: process.env.HOME,
    workspace: readable(${JSON.stringify(join(workspace, "notes.txt"))}),
    other_key: readable(${JSON.stringify(otherKey)}),
    claude_sign_in: readable(${JSON.stringify(claudeSignIn)}),
    own_google_token: readable(token),
    env_has_key: process.env.GEMINI_API_KEY ? "yes" : "no",
  };
  const servers = (sessions.get(sessionId) || []).filter((server) => server.type === "http" || server.url);
  const tool = { servers: servers.map((server) => server.name), tools: [], answer: null };
  const server = servers[0];
  if (server) {
    const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-agy", version: "1" } };
    await mcp(server, { jsonrpc: "2.0", id: 1, method: "initialize", params: init });
    const list = await mcp(server, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    tool.tools = ((list && list.result && list.result.tools) || []).map((entry) => entry.name);
    const name = tool.tools[0];
    if (name) {
      const call = await mcp(server, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: { text: "ping" } } });
      tool.answer = ((call && call.result && call.result.content) || []).map((part) => part.text).join("");
    }
  }
  say(sessionId, JSON.stringify({ probe, tool }));
  write({ id: message.id, result: { stopReason: "end_turn" } });
}
function handle(message) {
  if (message.id === undefined) return;
  if (message.method) log({ method: message.method, methodId: (message.params && message.params.methodId) || null, key: process.env.GEMINI_API_KEY ? "set" : "unset" });
  switch (message.method) {
    case "initialize":
      return write({ id: message.id, result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, auth: { logout: {} }, mcpCapabilities: { http: true, sse: true } },
        authMethods: [{ id: "oauth-personal", name: "Google" }, { id: "gemini-api-key", name: "Key" }],
      } });
    case "authenticate":
      if (message.params.methodId === "gemini-api-key") keyAuthenticated = Boolean(process.env.GEMINI_API_KEY);
      return write({ id: message.id, result: {} });
    case "session/new": {
      if (!keyAuthenticated && !fs.existsSync(token))
        return write({ id: message.id, error: { code: -32000, message: "Authentication required" } });
      const sessionId = "s-" + process.pid + "-" + message.id;
      sessions.set(sessionId, message.params.mcpServers || []);
      return write({ id: message.id, result: {
        sessionId,
        models: {
          availableModels: [
            { modelId: "gemini-3.1-pro", name: "Gemini 3.1 Pro" },
            { modelId: "gemini-3-flash", name: "Gemini 3 Flash" },
            { modelId: "gemini-3-flash-lite", name: "Gemini 3 Flash-Lite" },
          ],
          currentModelId: "gemini-3-flash",
        },
      } });
    }
    case "session/prompt":
      prompt(message).catch((error) => write({ id: message.id, error: { code: -32603, message: String(error) } }));
      return;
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

interface TurnOutcome {
  models: string[];
  probe: Record<string, string>;
  tool: { servers: string[]; tools: string[]; answer: string | null };
  toolCalls: string[];
  authenticated: string[];
}

const report: {
  passed: boolean;
  landlock?: boolean;
  google?: TurnOutcome;
  vaultKey?: TurnOutcome;
  otherProvider?: { googleToken: string };
  vault?: { agentReads: boolean; sharedFile: boolean };
  keyFiles?: string[];
  error?: string;
} = { passed: false };

function filesUnder(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(folder, name);
    try {
      const info = statSync(path);
      return info.isDirectory() ? filesUnder(path) : info.isFile() ? [path] : [];
    } catch {
      return [];
    }
  });
}

async function put(path: string, text: string): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true, mode: 0o700 });
  await writeFile(path, text, { mode: 0o600 });
}

const clients: AgentClient[] = [];
/** The stderr lines of the server processes, for a failure report. */
const diagnostics: string[] = [];

/** One agent's turn on Gemini in its jail, with Atelier's `openbot.ping` tool. */
async function turn(jail: AgentJail, context: ProviderClientContext, agy: string): Promise<TurnOutcome> {
  await rm(agyLog, { force: true });
  const plan = await jail.prepare({
    agentId: "agent-a",
    cwd: workspace,
    writableRoots: [workspace, ownSpace],
    readRoots: [],
    executable: agy,
    readFiles: [],
    linkFolders: [],
    commands: [],
    environment: { ...process.env, HOME: home },
  });
  const confinement: ProcessConfinement = { writableRoots: [workspace, ownSpace], jail: plan };
  const driver = BUILT_IN_PROVIDER_DRIVERS.find((candidate) => candidate.id === "antigravity");
  assert.ok(driver, "The Gemini driver is registered.");
  const client = driver.createClient(
    { executable: agy, version: "1.5.2", source: "managed" },
    30_000,
    context,
    confinement,
  );
  clients.push(client);
  let completed: () => void = () => undefined;
  const done = new Promise<void>((resolveDone) => {
    completed = resolveDone;
  });
  const failures: string[] = [];
  const texts: string[] = [];
  const toolCalls: string[] = [];
  client.on("notification", (notification: AppServerNotification) => {
    if (notification.method === "error") failures.push(JSON.stringify(notification.params));
    if (notification.method === "item/completed") {
      const text = getString(getRecord(notification.params, "item"), "text");
      if (text) texts.push(text);
    }
    if (notification.method === "turn/completed") completed();
  });
  client.on("diagnostic", (message: string) => diagnostics.push(message.slice(0, 400)));
  client.on("request", (request: AppServerRequest) => {
    if (request.method !== "item/tool/call") return;
    const tool = getString(request.params, "tool") ?? "";
    toolCalls.push(tool);
    client.respond(request.id, {
      success: true,
      contentItems: [{ type: "inputText", text: `pong from the host: ${tool}` }],
    });
  });
  client.start();
  const models = await runCauseEffect(client.request("model/list", {}, (value) => value));
  const listed = isDynamicRecord(models) && Array.isArray(models.data) ? models.data : [];
  const ids = listed.flatMap((model) =>
    isDynamicRecord(model) && typeof model.model === "string" ? [model.model] : [],
  );
  const threadId = await runCauseEffect(
    client.request(
      "thread/start",
      {
        cwd: workspace,
        runtimeWorkspaceRoots: [workspace, ownSpace],
        persistSession: false,
        model: "gemini-3-flash",
        developerInstructions: "Probe and call the tool.",
        dynamicTools: [
          {
            type: "namespace",
            name: "openbot",
            tools: [
              {
                type: "function",
                name: "ping",
                description: "Answers from the host.",
                inputSchema: { type: "object", properties: { text: { type: "string" } } },
              },
            ],
          },
        ],
      },
      (value) => {
        const id = getString(getRecord(value, "thread"), "id");
        if (!id) throw new Error("thread/start returned no thread id.");
        return id;
      },
    ),
  );
  await runCauseEffect(
    client.request("turn/start", { threadId, input: [{ type: "text", text: "Probe." }] }, (value) => value),
  );
  await Promise.race([
    done,
    new Promise((_, fail) => setTimeout(() => fail(new Error("The Gemini turn did not end.")), 60_000)),
  ]);
  assert.deepEqual(failures, [], "The turn has no error.");
  const answer = texts.find((text) => text.includes('"probe"'));
  assert.ok(answer, `The answer arrives: ${JSON.stringify(texts)}`);
  const parsed: { probe: Record<string, string>; tool: TurnOutcome["tool"] } = JSON.parse(answer);
  const log = (await readFile(agyLog, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const authenticated = log
    .filter((entry: { method: string }) => entry.method === "authenticate")
    .map((entry: { methodId: string }) => entry.methodId);
  await runCauseEffect(client.stop());
  return { models: ids, ...parsed, toolCalls, authenticated };
}

let passed = false;
try {
  process.env.OPENBOT_SERVER = "1";
  process.env.GEMINI_HOME = geminiHome;
  await rm(root, { recursive: true, force: true });
  await put(join(workspace, "notes.txt"), SKILL_TEXT);
  await mkdir(ownSpace, { recursive: true });
  await put(otherKey, OTHER_SECRET);
  await put(claudeSignIn, CLAUDE_SECRET);
  await put(geminiGoogleTokenPath(process.env), JSON.stringify({ refresh_token: TOKEN_TEXT }));
  // Node reads the nearest package.json of a script file, which the jail does not reach: the server's
  // code comes in its environment instead, under a prefix that a server keeps for providers.
  process.env.GEMINI_E2E_FAKE_SERVER_CODE = FAKE_AGY;
  const agy = join(root, "runtime", "bin", "agy_acp_server");
  await put(agy, '#!/bin/sh\nexec node -e "$GEMINI_E2E_FAKE_SERVER_CODE"\n');
  await chmod(agy, 0o755);

  // The owner saves a Gemini key in Keys and passwords, as a shared key.
  const ledger = new SecretLedger(join(userData, "agent-api-keys"));
  ledger.setDirectory(() => [{ id: "agent-a", name: "A" }]);
  ledger.save("shared", GEMINI_VAULT_KEY_NAME, KEY, { kind: "owner" });
  ledger.project();
  assert.equal(ledger.resolveFor("shared", null, GEMINI_VAULT_KEY_NAME)?.value, KEY, "The host reads the key.");
  report.vault = {
    agentReads:
      ledger.resolveFor("any", "agent-a", GEMINI_VAULT_KEY_NAME) !== null ||
      ledger.keysFor("agent-a").some((key) => key.name === GEMINI_VAULT_KEY_NAME),
    sharedFile: existsSync(join(userData, "agent-api-keys", "_shared", GEMINI_VAULT_KEY_NAME)),
  };
  assert.deepEqual(report.vault, { agentReads: false, sharedFile: false }, "No agent is given the Gemini key.");

  const jail = new AgentJail({
    python: "/usr/bin/python3",
    launcher: resolve(import.meta.dirname, "../resources/agent-runtime/agent-jail.py"),
    home,
    userDataPath: userData,
    openbotRoot,
    apiKeysRoot: join(userData, "agent-api-keys"),
    jailRoot: join(userData, "agent-jail"),
    downloadsRoot: join(openbotRoot, "Downloads"),
    runtimeDirectory: undefined,
  } satisfies AgentJailHost);
  report.landlock = await jail.available();
  assert.ok(report.landlock, "This machine has Landlock 3 and python3.");
  const context: ProviderClientContext = {
    // As the host reads it: the provider's own key first, the vault's only with no Google sign-in.
    apiKey: (provider) =>
      provider === "antigravity"
        ? geminiApiKey(null, () => ledger.resolveFor("shared", null, GEMINI_VAULT_KEY_NAME)?.value ?? null)
        : null,
    customProviders: () => [],
    mcpServers: () => [],
    agentJail: jail,
  };
  const agentHome = join(userData, "agent-jail", "agent-a", "home");
  const expected = {
    jailed: "1",
    home: agentHome,
    workspace: "yes",
    other_key: "no",
    claude_sign_in: "no",
    own_google_token: "yes",
  };

  // 1-3. Signed in with Google: the turn in the jail, the tool, no key.
  report.google = await turn(jail, context, agy);
  assert.deepEqual(report.google.probe, { ...expected, env_has_key: "no" }, "The jailed Gemini process.");
  assert.deepEqual(report.google.tool.tools, ["ping"], "The session lists Atelier's tool.");
  assert.equal(report.google.tool.answer, "pong from the host: ping", "The host's answer reaches Gemini.");
  assert.deepEqual(report.google.toolCalls, ["ping"], "The tool call reached the host.");
  assert.deepEqual(report.google.authenticated, [], "A Google sign-in needs no authenticate call.");
  assert.deepEqual(report.google.models, ["gemini-3.1-pro", "gemini-3-flash", "gemini-3-flash-lite"]);

  // 3. No Google sign-in: the vault key signs Gemini in.
  await rm(join(geminiHome, "antigravity-acp"), { recursive: true, force: true });
  report.vaultKey = await turn(jail, context, agy);
  assert.deepEqual(
    report.vaultKey.probe,
    { ...expected, own_google_token: "no", env_has_key: "yes" },
    "The key reaches only Gemini's own process.",
  );
  assert.ok(report.vaultKey.authenticated.includes("gemini-api-key"), "Gemini signs in with the key.");
  assert.equal(report.vaultKey.tool.answer, "pong from the host: ping");

  // 4. An agent of another provider cannot read Gemini's Google token.
  await put(geminiGoogleTokenPath(process.env), JSON.stringify({ refresh_token: TOKEN_TEXT }));
  const other = await jail.prepare({
    agentId: "agent-c",
    cwd: workspace,
    writableRoots: [workspace],
    readRoots: [],
    executable: "/usr/bin/cat",
    readFiles: [],
    linkFolders: [],
    commands: [],
    environment: { ...process.env, HOME: home },
  });
  const wrapped = other.wrap("/usr/bin/cat", [geminiGoogleTokenPath(process.env)]);
  let googleToken = "no";
  try {
    const out = execFileSync(wrapped.command, wrapped.args, {
      env: other.environment,
      stdio: ["ignore", "pipe", "ignore"],
    });
    googleToken = out.includes(TOKEN_TEXT) ? "yes" : "no";
  } catch {
    googleToken = "no";
  }
  report.otherProvider = { googleToken };
  assert.equal(googleToken, "no", "Another provider's agent cannot read Gemini's Google token.");

  // 5. No file holds the key in plain text.
  report.keyFiles = filesUnder(root)
    .filter((path) => readFileSync(path).includes(Buffer.from(KEY)))
    .map((path) => path.slice(root.length));
  assert.deepEqual(report.keyFiles, [], "No file holds the key in plain text.");
  passed = true;
} catch (error) {
  report.error = `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n${diagnostics.slice(-10).join("\n")}`;
} finally {
  for (const client of clients) await runCauseEffect(client.stop()).catch(() => undefined);
  if (!process.env.KEEP_GEMINI_E2E) await rm(root, { recursive: true, force: true }).catch(() => undefined);
}

report.passed = passed;
await mkdir(OUT, { recursive: true });
const text = `${JSON.stringify(report, null, 2)}\n`;
await writeFile(join(OUT, "report.json"), text.split(KEY).join("<KEY>"));
process.stdout.write(`${passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
if (report.error) process.stdout.write(`${report.error.split(KEY).join("<KEY>")}\n`);
process.exit(passed ? 0 : 1);
