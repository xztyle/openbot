// The MiniMax provider: the Claude Code CLI on MiniMax's Anthropic-compatible endpoint, in the agent
// jail (src/backend/agent-jail.ts), through the host's key proxy (src/backend/minimax/minimax-key-proxy.ts).
// The real `minimax` driver starts the real Claude CLI for agent A in its jail. A fake MiniMax API on the
// loopback (`OPENBOT_MINIMAX_API_HOST`) answers the turn: the first request has the Bash tool run a
// probe, the next one ends the turn. It checks that:
// 1. with no key the provider reports no account, so Providers settings says the key is missing;
// 2. with the key the account is MiniMax and the model list is MiniMax's, with no Highspeed model;
// 3. the turn completes in the jail, and MiniMax gets the M3.1 Flash model and the key as the bearer;
// 4. the agent's process never holds the key: not in its environment, its parent's, or any file it
//    can read; the vault gives the shared `MINIMAX_API_KEY` to no agent and writes no file for it;
// 5. no file of the test's server home holds the key (the CLI's own folder and logs included).
// Needs Linux with Landlock 3 and python3. `bun scripts/minimax-provider-e2e.ts`.
// Writes .openbot-build/minimax-provider-e2e/report.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { AgentClient } from "../src/backend/agent-client";
import { AgentJail, type AgentJailHost } from "../src/backend/agent-jail";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MiniMaxKeyProxy } from "../src/backend/minimax/minimax-key-proxy";
import { type AppServerNotification, getRecord, getString } from "../src/backend/protocol";
import { BUILT_IN_PROVIDER_DRIVERS, type ProviderClientContext } from "../src/backend/provider-drivers";
import { SecretLedger } from "../src/backend/secret-ledger";

const OUT = resolve(import.meta.dirname, "../.openbot-build/minimax-provider-e2e");
// Not in /tmp: the jail gives /tmp to every agent.
const root = join(OUT, "root");
const home = join(root, "home");
const userData = join(home, ".config", "OpenBot");
const openbotRoot = join(home, "OpenBot");
const runtime = join(root, "run-openbot");
const workspace = join(openbotRoot, "Agents", "agent-a");
const ownSpace = join(openbotRoot, "Spaces", "one", "Shared");
const providerState = join(userData, "provider-state");
// A new key each run: the probe greps the whole home folder, where a fixed one is found in this file and in copies of it.
const KEY = `sk-cp-e2e-${randomUUID()}`;
const CLAUDE_CLI = resolve(import.meta.dirname, "../node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude");

const report: {
  passed: boolean;
  landlock?: boolean;
  noKeyAccount?: unknown;
  account?: unknown;
  models?: unknown;
  upstream?: { path: string; authorization: string; model: unknown }[];
  probe?: Record<string, string>;
  keyFiles?: string[];
  error?: string;
} = { passed: false };

function probeScript(out: string): string {
  const check = (name: string, command: string) =>
    `if ( ${command} ) >/dev/null 2>&1; then echo ${name}=yes; else echo ${name}=no; fi`;
  // The key in two halves, so this script itself is no file that holds it.
  const half = Math.floor(KEY.length / 2);
  return [
    "#!/bin/bash",
    `exec > ${JSON.stringify(out)} 2>/dev/null`,
    `K="${KEY.slice(0, half)}""${KEY.slice(half)}"`,
    check("env_has_key", `env | grep -q "$K"`),
    check("parent_env_has_key", `grep -qa "$K" /proc/$PPID/environ`),
    check("any_process_has_key", `grep -lsa "$K" /proc/[0-9]*/environ | grep -q .`),
    check("readable_file_has_key", `grep -rqs "$K" "$HOME" ${userData} ${workspace} /tmp`),
    check("vault_shared_file", `cat ${userData}/agent-api-keys/_shared/MINIMAX_API_KEY`),
    check("base_url_is_proxy", `test "\${ANTHROPIC_BASE_URL#http://127.0.0.1:}" != "$ANTHROPIC_BASE_URL"`),
    "",
  ].join("\n");
}

/** The fake MiniMax Anthropic API: the first request runs the probe in Bash, the next one ends the turn. */
function fakeMiniMax(command: string, seen: NonNullable<typeof report.upstream>) {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const path = request.url ?? "";
      const parsed = body ? JSON.parse(body) : {};
      seen.push({ path, authorization: String(request.headers.authorization ?? ""), model: parsed.model });
      if (path.startsWith("/anthropic/v1/messages/count_tokens")) {
        response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
        return;
      }
      if (!path.startsWith("/anthropic/v1/messages")) {
        response.writeHead(404).end();
        return;
      }
      const tools: { name?: string }[] = parsed.tools ?? [];
      const last = parsed.messages?.at(-1);
      const results = Array.isArray(last?.content)
        ? last.content.filter((part: { type?: string }) => part.type === "tool_result")
        : [];
      const runTool = tools.some((tool) => tool.name === "Bash") && results.length === 0;
      const block = runTool
        ? { type: "tool_use", id: "toolu_probe", name: "Bash", input: {} }
        : { type: "text", text: "" };
      const delta = runTool
        ? { type: "input_json_delta", partial_json: JSON.stringify({ command, description: "Probe" }) }
        : { type: "text_delta", text: "Hecho con MiniMax." };
      const events = [
        {
          type: "message_start",
          message: {
            id: `msg_${Date.now()}`,
            type: "message",
            role: "assistant",
            model: parsed.model,
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
        { type: "content_block_start", index: 0, content_block: block },
        { type: "content_block_delta", index: 0, delta },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: runTool ? "tool_use" : "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  return listen(server);
}

function listen(server: Server): Promise<{ url: string; close: () => void }> {
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No port.");
      done({ url: `http://127.0.0.1:${address.port}`, close: () => server.close() });
    });
  });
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
    try {
      const info = statSync(path);
      return info.isDirectory() ? filesUnder(path) : info.isFile() ? [path] : [];
    } catch {
      return [];
    }
  });
}

function parse(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

const servers: { close: () => void }[] = [];
let client: AgentClient | null = null;
let proxy: MiniMaxKeyProxy | null = null;
let passed = false;

try {
  process.env.OPENBOT_SERVER = "1";
  await rm(root, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  await mkdir(ownSpace, { recursive: true });
  await mkdir(runtime, { recursive: true });

  // The owner saves the key in Keys and passwords, as a shared key.
  const ledger = new SecretLedger(join(userData, "agent-api-keys"));
  ledger.setDirectory(() => [{ id: "agent-a", name: "A" }]);
  ledger.save("shared", "MINIMAX_API_KEY", KEY, { kind: "owner" });
  ledger.project();
  assert.equal(ledger.resolveFor("shared", null, "MINIMAX_API_KEY")?.value, KEY, "The host reads the key.");
  assert.equal(ledger.resolveFor("any", "agent-a", "MINIMAX_API_KEY"), null, "No agent reads the key.");
  assert.ok(
    ledger.keysFor("agent-a").every((key) => key.name !== "MINIMAX_API_KEY"),
    "No agent is given the key.",
  );

  const seen: NonNullable<typeof report.upstream> = [];
  const probeOut = join(workspace, "probe.txt");
  const probe = join(workspace, "probe.sh");
  await writeFile(probe, probeScript(probeOut), { mode: 0o700 });
  const upstream = await fakeMiniMax(`bash ${probe}`, seen);
  servers.push(upstream);
  process.env.OPENBOT_MINIMAX_API_HOST = upstream.url;

  let key: string | null = null;
  proxy = new MiniMaxKeyProxy(() => key);
  await proxy.start();
  const host: AgentJailHost = {
    python: "/usr/bin/python3",
    launcher: resolve(import.meta.dirname, "../resources/agent-runtime/agent-jail.py"),
    home,
    userDataPath: userData,
    openbotRoot,
    apiKeysRoot: join(userData, "agent-api-keys"),
    jailRoot: join(userData, "agent-jail"),
    downloadsRoot: join(openbotRoot, "Downloads"),
    runtimeDirectory: runtime,
  };
  const jail = new AgentJail(host);
  report.landlock = await jail.available();
  assert.ok(report.landlock, "This machine has Landlock 3 and python3.");
  const keyProxy = proxy;
  const context: ProviderClientContext = {
    apiKey: (provider) => (provider === "minimax" ? key : null),
    customProviders: () => [],
    mcpServers: () => [],
    providerStateDirectory: providerState,
    agentJail: jail,
    minimaxEndpoint: () => keyProxy.endpoint(),
  };
  const driver = BUILT_IN_PROVIDER_DRIVERS.find((candidate) => candidate.id === "minimax");
  assert.ok(driver, "The minimax driver is registered.");
  assert.equal(driver.cliProvider, "claude", "MiniMax runs Claude's CLI.");
  const cli = {
    executable: CLAUDE_CLI,
    version: execFileSync(CLAUDE_CLI, ["--version"], { encoding: "utf8" }).split(" ")[0] ?? "2.1.309",
    source: "system" as const,
  };

  // 1. No key: no account.
  client = driver.createClient(cli, 60_000, context);
  client.start();
  report.noKeyAccount = await runCauseEffect(client.request("account/read", {}, (value) => value));
  assert.deepEqual(getRecord(report.noKeyAccount, "account"), null, "With no key there is no account.");
  await runCauseEffect(client.stop());

  // 2. The key: a MiniMax account and MiniMax's models.
  key = KEY;
  client = driver.createClient(cli, 60_000, context);
  let completed: () => void = () => undefined;
  const done = new Promise<void>((resolveDone) => {
    completed = resolveDone;
  });
  const failures: string[] = [];
  const texts: string[] = [];
  client.on("notification", (notification: AppServerNotification) => {
    if (notification.method === "error") failures.push(JSON.stringify(notification.params));
    if (notification.method === "item/completed") {
      const item = getRecord(notification.params, "item");
      const text = getString(item, "text");
      if (text) texts.push(text);
    }
    if (notification.method === "turn/completed") completed();
  });
  client.start();
  report.account = await runCauseEffect(client.request("account/read", {}, (value) => value));
  assert.equal(getString(getRecord(report.account, "account"), "type"), "minimax", "The account is MiniMax.");
  report.models = await runCauseEffect(client.request("model/list", {}, (value) => value));
  const listed = isDynamicRecord(report.models) && Array.isArray(report.models.data) ? report.models.data : [];
  const ids = listed.flatMap((model) =>
    isDynamicRecord(model) && typeof model.model === "string" ? [model.model] : [],
  );
  assert.deepEqual(ids, ["MiniMax-M3.1-Flash"], `MiniMax lists M3.1 Flash only: ${JSON.stringify(report.models)}`);

  // 3. A turn in the jail.
  const threadId = await runCauseEffect(
    client.request(
      "thread/start",
      {
        cwd: workspace,
        runtimeWorkspaceRoots: [workspace, ownSpace],
        persistSession: false,
        model: "MiniMax-M3.1-Flash",
        jailAgentId: "agent-a",
        jailReadRoots: [],
        developerInstructions: "Run the probe.",
      },
      (value) => {
        const id = getString(getRecord(value, "thread"), "id");
        if (!id) throw new Error("thread/start returned no thread id.");
        return id;
      },
    ),
  );
  await runCauseEffect(
    client.request("turn/start", { threadId, input: [{ type: "text", text: "Run the probe." }] }, (value) => value),
  );
  await Promise.race([
    done,
    new Promise((_, fail) => setTimeout(() => fail(new Error("The MiniMax turn did not end.")), 120_000)),
  ]);
  report.upstream = seen;
  assert.deepEqual(failures, [], "The turn has no error.");
  const messages = seen.filter((entry) => entry.path.startsWith("/anthropic/v1/messages"));
  assert.ok(messages.length >= 2, "The CLI sent the turn and the tool result to MiniMax.");
  assert.ok(
    messages.every((entry) => entry.authorization === `Bearer ${KEY}`),
    "MiniMax gets the key as the bearer, added by the proxy.",
  );
  assert.ok(
    messages.some((entry) => String(entry.model).startsWith("MiniMax-M3.1-Flash")),
    `The turn runs on M3.1 Flash: ${JSON.stringify(messages.map((entry) => entry.model))}`,
  );
  assert.ok(
    texts.some((text) => text.includes("Hecho con MiniMax")),
    `The answer arrives: ${JSON.stringify(texts)}`,
  );

  // 4. What the agent's process could reach.
  report.probe = parse(await readFile(probeOut, "utf8"));
  assert.deepEqual(
    report.probe,
    {
      env_has_key: "no",
      parent_env_has_key: "no",
      any_process_has_key: "no",
      readable_file_has_key: "no",
      vault_shared_file: "no",
      base_url_is_proxy: "yes",
    },
    "The agent's process holds only the proxy's address and bearer.",
  );

  // 5. No file of the server home holds the key, apart from the encrypted vault.
  await runCauseEffect(client.stop());
  client = null;
  report.keyFiles = filesUnder(root).filter((path) => readFileSync(path).includes(Buffer.from(KEY)));
  assert.deepEqual(report.keyFiles, [], "No file holds the key in plain text.");
  passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  if (client) await runCauseEffect(client.stop()).catch(() => undefined);
  await proxy?.stop();
  for (const server of servers) server.close();
  if (!process.env.KEEP_MINIMAX_E2E) await rm(root, { recursive: true, force: true }).catch(() => undefined);
}

report.passed = passed;
await mkdir(OUT, { recursive: true });
const text = `${JSON.stringify(report, null, 2)}\n`;
await writeFile(join(OUT, "report.json"), text.split(KEY).join("<KEY>"));
process.stdout.write(`${passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
if (report.error) process.stdout.write(`${report.error.split(KEY).join("<KEY>")}\n`);
process.exit(passed ? 0 : 1);
