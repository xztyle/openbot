// The Gemini sign-in of a server from the web or the phone (`provider-host-sign-in-v1`), end to end on
// the real driver, `ProviderRuntime`, `ProviderHostSignIns` and `GoogleSignInWindows`.
//
// Google refuses its sign-in in Atelier's own (embedded) browser, so the host opens Google's page in
// gflow's real Chrome on its private display, and the owner signs in through the live view. Here a
// fake Antigravity server does what the real one does: `authenticate` with `oauth-personal` listens on
// a loopback port, prints Google's page with that port as `redirect_uri`, and keeps the token in
// `$GEMINI_HOME/antigravity-acp/acp_token.json` once Google sends the browser back. A fake gflow
// Python stands in for Chrome (`google-flow-session.py page`): it takes the page on stdin, sends a
// frame when the live view starts, and "signs in" when the owner types into the view, by sending
// the browser back to the loopback address, as Google does. It checks:
// 1. the state machine: no Google sign-in yet -> Connect -> the page opens in a Chrome window (never this
//    host's browser) -> the live view shows it and takes typing -> Google sends the grant back -> the
//    sign-in ends with no error -> Gemini is available; the window closes and its profile is removed;
// 2. the page reaches Chrome on stdin, never on its command line, and Chrome runs the session
//    script's page mode, whose pages get no native passkey dialog (see `no_passkey_prompt`);
// 3. a refused sign-in (the owner says no on Google's page) ends with an error and Gemini stays signed
//    out; a cancel stops the CLI and closes the window;
// 4. a page that is not Google's still opens in this host's browser;
// 5. the token is only in the server's Gemini folder: no agent folder and no log of the test has it.
// `bun scripts/gemini-host-sign-in-e2e.ts`. Writes .openbot-build/gemini-host-sign-in-e2e/report.json.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { ProviderRuntime } from "../src/backend/agent/provider-runtime";
import { AgentLifecycleFailed } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import type { BrowserViewportInput } from "../src/backend/browser-cdp";
import { ANTIGRAVITY_MANIFEST } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { geminiApiKey, geminiGoogleTokenPath } from "../src/backend/gemini-vault-key";
import { GoogleFlowCli } from "../src/backend/google-flow/google-flow-cli";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { BUILT_IN_PROVIDER_DRIVERS, NO_PROVIDER_CREDENTIALS } from "../src/backend/provider-drivers";
import { GoogleSignInWindows, googlePagesInChrome } from "../src/main/google-sign-in-windows";
import type { SignInPageBrowser } from "../src/main/host-sign-in-pages";
import { ProviderHostSignIns } from "../src/main/provider-host-sign-ins";

const OUT = resolve(import.meta.dirname, "../.openbot-build/gemini-host-sign-in-e2e");
const SCRIPT = resolve(import.meta.dirname, "../resources/google-flow/google-flow-session.py");
const TOKEN_TEXT = "refresh-token-gemini-e2e-3f81c2";
const WAIT_MS = 20_000;

// The Antigravity server's sign-in, as runtime 1.5 does it: a loopback listener, Google's page on
// stderr, the token file once Google sends the browser back with the code and the same state.
const FAKE_AGY = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const NL = String.fromCharCode(10);
const home = process.env.GEMINI_HOME || path.join(require("node:os").homedir(), ".gemini");
const token = path.join(home, "antigravity-acp", "acp_token.json");
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
function authenticate(message) {
  const state = "state-" + process.pid;
  const server = http.createServer((request, response) => {
    const query = new URL(request.url, "http://127.0.0.1").searchParams;
    response.end("done");
    server.close();
    if (query.get("state") !== state || !query.get("code"))
      return write({ id: message.id, error: { code: -32603, message: "Internal error", data: { details: "The authentication flow did not complete successfully." } } });
    fs.mkdirSync(path.dirname(token), { recursive: true });
    fs.writeFileSync(token, JSON.stringify({ refresh_token: process.env.FAKE_AGY_TOKEN }));
    write({ id: message.id, result: {} });
  });
  server.listen(0, "127.0.0.1", () => {
    const redirect = "http://127.0.0.1:" + server.address().port + "/";
    const page = "https://accounts.google.com/o/oauth2/v2/auth?client_id=fake&redirect_uri=" + encodeURIComponent(redirect) + "&state=" + state;
    process.stderr.write("Open the following link to authenticate the ACP server: " + page + NL);
  });
}
function handle(message) {
  if (message.id === undefined) return;
  switch (message.method) {
    case "initialize":
      return write({ id: message.id, result: {
        protocolVersion: 1,
        agentCapabilities: { auth: { logout: {} } },
        authMethods: [{ id: "oauth-personal", name: "Google" }, { id: "gemini-api-key", name: "Key" }],
      } });
    case "authenticate":
      return authenticate(message);
    case "session/new":
      if (!fs.existsSync(token)) return write({ id: message.id, error: { code: -32000, message: "Authentication required" } });
      return write({ id: message.id, result: {
        sessionId: "s-" + message.id,
        models: { availableModels: [{ modelId: "gemini-3-flash", name: "Gemini 3 Flash" }], currentModelId: "gemini-3-flash" },
      } });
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

// gflow's Python running `google-flow-session.py page PROFILE`: the Chrome window. Typing "approve" in
// the live view signs in, "deny" refuses on Google's page. It logs its arguments and what it got.
const FAKE_PYTHON = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const NL = String.fromCharCode(10);
const log = (entry) => fs.appendFileSync(process.env.OPENBOT_GFLOW_FAKE_LOG, JSON.stringify(entry) + NL);
const profile = process.argv[process.argv.length - 1];
fs.mkdirSync(profile, { recursive: true });
log({ event: "start", argv: process.argv.slice(2), display: process.env.DISPLAY ?? null });
let page = null;
const emit = (message) => process.stdout.write(JSON.stringify(message) + NL);
function back(query) {
  const target = new URL(page);
  const redirect = new URL(target.searchParams.get("redirect_uri"));
  for (const [name, value] of Object.entries(query)) redirect.searchParams.set(name, value);
  redirect.searchParams.set("state", target.searchParams.get("state"));
  http.get(redirect, (response) => { response.resume(); response.on("end", () => emit({ type: "ready" })); });
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf(NL)) >= 0) {
    const message = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (message.type === "open") { page = message.url; log({ event: "open", host: new URL(page).hostname }); }
    if (message.type === "view") emit({ type: "frame", data: Buffer.from("frame").toString("base64"), width: message.width, height: message.height });
    if (message.type === "cdp") {
      log({ event: "input", method: message.method });
      const text = message.params && message.params.text;
      if (text === "approve") back({ code: "fake-code" });
      if (text === "deny") back({ error: "access_denied" });
    }
  }
});
process.stdin.on("end", () => { log({ event: "end" }); process.exit(0); });
`;

/** What the owner types into the live view, as a paste. */
function typed(text: string): BrowserViewportInput {
  return { type: "paste", text };
}

interface ChromeLog {
  event: string;
  argv?: string[];
  host?: string;
  method?: string;
}

const report: {
  passed: boolean;
  signIn?: {
    before: string | undefined;
    window: string | null;
    frame: { width: number; height: number } | null;
    result: unknown;
    after: string | undefined;
    profileRemoved: boolean;
    pageOnCommandLine: boolean;
  };
  refused?: { result: unknown; tokenLeft: boolean };
  cancelled?: { result: unknown; windowClosed: boolean };
  otherPage?: { openedIn: string };
  vaultKey?: { withoutGoogle: string | null; withGoogle: string | null; providerKeyFirst: string | null };
  tokenFiles?: string[];
  error?: string;
} = { passed: false };

const root = await mkdtemp(join(tmpdir(), "openbot-gemini-host-sign-in-e2e-"));
const geminiHome = join(root, "server-home", ".gemini");
const chromeLog = join(root, "chrome.jsonl");
process.env.GEMINI_HOME = geminiHome;
process.env.FAKE_AGY_TOKEN = TOKEN_TEXT;
process.env.OPENBOT_GFLOW_FAKE_LOG = chromeLog;

async function chromeEntries(): Promise<ChromeLog[]> {
  const text = await readFile(chromeLog, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitFor<T>(what: string, read: () => T | null | undefined | Promise<T | null | undefined>): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`No ${what} in ${WAIT_MS} ms.`);
    await new Promise((done) => setTimeout(done, 25));
  }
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

let runtime: ProviderRuntime | undefined;
let signIns: ProviderHostSignIns | undefined;
let windows: GoogleSignInWindows | undefined;
try {
  // The server: a Gemini runtime, and gflow's environment with its Python.
  const agy = join(root, "runtimes", "antigravity", "1.5.2", "bin", "agy_acp_server");
  await mkdir(join(root, "runtimes", "antigravity", "1.5.2", "bin"), { recursive: true });
  await writeFile(join(root, "runtimes", "antigravity", "1.5.2", ANTIGRAVITY_MANIFEST), '{"version":"1.5.2"}');
  await writeFile(agy, FAKE_AGY);
  await chmod(agy, 0o755);
  const gflowBin = join(root, "gflow", "bin");
  await mkdir(gflowBin, { recursive: true });
  await writeFile(join(gflowBin, "gflow"), "#!/bin/sh\nexit 0\n");
  await writeFile(join(gflowBin, "python"), FAKE_PYTHON);
  await chmod(join(gflowBin, "gflow"), 0o755);
  await chmod(join(gflowBin, "python"), 0o755);

  const database = new OpenBotDatabase(join(root, "profile"));
  const agents = new AgentStore(join(root, "profile"), join(root, "agents-home"), database);
  const providerRuntime = new ProviderRuntime({
    offProviders: BUILT_IN_PROVIDER_DRIVERS.map((driver) => driver.id).filter((id) => id !== "antigravity"),
    conversation: new ConversationRuntime(
      agents,
      () => undefined,
      () => agents.list(),
    ),
    hooks: {
      bindClient: () => undefined,
      onProvidersReady: () => Effect.void,
      onProviderLost: () => undefined,
      onClientStopped: () => Effect.void,
      isStopping: () => false,
      isProviderBusy: () => false,
      isAgentBusy: () => false,
      isProviderAssigned: () => true,
      onAgentClientLost: () => Effect.void,
      sharedRoot: () => join(root, "shared"),
      onProviderResumed: () => undefined,
      onProviderActivated: () => Effect.void,
      captureConfigRevision: () => 0,
    },
    emit: () => undefined,
    emitError: () => undefined,
    requestTimeoutMs: 5_000,
    preferredProvider: "antigravity",
    clientFactory: null,
    bundledExecutables: { antigravity: agy },
    credentials: NO_PROVIDER_CREDENTIALS,
    redactMcp: (text) => text,
  });
  runtime = providerRuntime;
  const state = () => providerRuntime.status().providers?.find((row) => row.id === "antigravity")?.state;

  // This host's own browser: it must only ever get a page that is not Google's.
  const hostBrowserPages: string[] = [];
  const hostBrowser: SignInPageBrowser = {
    openPrivate: (url) =>
      Effect.sync(() => {
        hostBrowserPages.push(new URL(url).hostname);
        return { id: `host-tab-${hostBrowserPages.length}` };
      }),
    privateTab: (tabId) => tabId,
    close: () => Effect.void,
  };
  const cli = new GoogleFlowCli({
    root: join(root, "google-flow"),
    readKey: () => null,
    binary: join(gflowBin, "gflow"),
    environment: { ...process.env, OPENBOT_GFLOW_NO_DISPLAY: "1" },
  });
  const chromeWindows = new GoogleSignInWindows({ cli, sessionScript: SCRIPT });
  windows = chromeWindows;
  const browser = googlePagesInChrome(hostBrowser, chromeWindows);
  const lifecycle = (operation: string) => (failure: { cause: unknown }) =>
    new AgentLifecycleFailed({ operation, cause: failure.cause });
  const hostSignIns = new ProviderHostSignIns({
    service: {
      signInProviderOnHost: (provider, openPage) =>
        providerRuntime.signInProviderOnHost(provider, openPage).pipe(Effect.mapError(lifecycle("signIn"))),
      cancelProviderSignIn: (provider) =>
        providerRuntime.cancelProviderSignIn(provider).pipe(Effect.mapError(lifecycle("cancel"))),
    },
    browser,
  });
  signIns = hostSignIns;

  // Not signed in: the check ends with Google's sign-in as the reason.
  await runCauseEffect(providerRuntime.ensureProvider("antigravity")).catch(() => undefined);
  const before = state();
  assert.equal(before, "sign-in-required", "Gemini starts signed out.");

  // 1. Connect from the web: the page opens in a Chrome window, which the live view shows.
  await runCauseEffect(hostSignIns.start("antigravity"));
  const window = await waitFor("Chrome window", () => hostSignIns.status("antigravity").tabId);
  assert.ok(window.startsWith("google-page-sign-in-"), `The page opened in Chrome, not this host's browser: ${window}`);
  assert.ok(chromeWindows.ownsView(window), "The live view reaches the window.");
  let frame: { width: number; height: number } | null = null;
  const stopView = await runCauseEffect(
    chromeWindows.startView(
      window,
      (shown) => {
        frame = { width: shown.width, height: shown.height };
      },
      undefined,
      { viewport: { width: 390, height: 700 } },
    ),
  );
  await waitFor("frame", () => frame);
  await runCauseEffect(chromeWindows.dispatchViewInput(window, typed("approve")));
  const result = await waitFor("sign-in result", () => hostSignIns.status("antigravity").result);
  await runCauseEffect(stopView());
  assert.deepEqual(result, { error: null }, "The sign-in ends with no error.");
  await runCauseEffect(providerRuntime.ensureProvider("antigravity"));
  const after = await waitFor("Gemini available", () => (state() === "available" ? state() : null));
  const entries = await chromeEntries();
  const start = entries.find((entry) => entry.event === "start");
  const pageOnCommandLine = (start?.argv ?? []).some((arg) => arg.includes("accounts.google.com"));
  const profile = start?.argv?.at(-1) ?? "";
  await waitFor("window closed", () => (entries.length && !chromeWindows.has(window) ? true : null));
  const profileRemoved = await waitFor("profile removed", () => (existsSync(profile) ? null : true));
  report.signIn = {
    before,
    window,
    frame,
    result,
    after,
    profileRemoved,
    pageOnCommandLine,
  };
  assert.equal(start?.argv?.[0], "-I");
  assert.equal(start?.argv?.[2], "page", "Chrome runs the session script's page mode.");
  assert.equal(pageOnCommandLine, false, "The page never goes on the command line.");
  assert.ok(
    entries.some((entry) => entry.event === "open" && entry.host === "accounts.google.com"),
    "Chrome got Google's page on stdin.",
  );
  assert.ok(entries.some((entry) => entry.event === "input" && entry.method === "Input.insertText"));
  assert.equal(readFileSync(geminiGoogleTokenPath(process.env), "utf8").includes(TOKEN_TEXT), true);
  assert.deepEqual(hostBrowserPages, [], "Google's page never opened in this host's browser.");

  // 5. The token is only in the server's Gemini folder: not in Chrome's profile, gflow's folder, an
  // agent's folder or the database.
  report.tokenFiles = filesUnder(root)
    .filter((path) => readFileSync(path).includes(Buffer.from(TOKEN_TEXT)))
    .map((path) => path.slice(root.length));
  assert.deepEqual(
    report.tokenFiles,
    ["/server-home/.gemini/antigravity-acp/acp_token.json"],
    "The token is only in the server's Gemini folder.",
  );

  // 3a. The owner says no on Google's page: an error, and Gemini signs out again for the next try.
  // A Reconnect signs out first (ACP `logout`), so the refused sign-in leaves no token behind.
  await rm(join(geminiHome, "antigravity-acp"), { recursive: true, force: true });
  await runCauseEffect(hostSignIns.start("antigravity"));
  const refusedWindow = await waitFor("second window", () => hostSignIns.status("antigravity").tabId);
  await runCauseEffect(chromeWindows.dispatchViewInput(refusedWindow, typed("deny")));
  const refused = await waitFor("refused result", () => hostSignIns.status("antigravity").result);
  const tokenLeft = existsSync(geminiGoogleTokenPath(process.env));
  report.refused = { result: refused, tokenLeft };
  assert.ok(typeof refused.error === "string", `A refused sign-in ends with an error: ${JSON.stringify(refused)}`);
  assert.equal(tokenLeft, false, "A refused sign-in keeps no Google token.");

  // 3b. Cancel: the CLI stops and the window closes.
  await runCauseEffect(hostSignIns.start("antigravity"));
  const cancelledWindow = await waitFor("third window", () => hostSignIns.status("antigravity").tabId);
  await runCauseEffect(hostSignIns.cancel("antigravity"));
  const cancelled = await waitFor("cancel result", () => hostSignIns.status("antigravity").result);
  const windowClosed = await waitFor("cancelled window closed", () =>
    chromeWindows.has(cancelledWindow) ? null : true,
  );
  report.cancelled = { result: cancelled, windowClosed };
  assert.ok(typeof cancelled.error === "string", "A cancelled sign-in ends with an error.");

  // 4. A page that is not Google's stays in this host's browser.
  const other = await runCauseEffect(browser.openPrivate("https://example.com/sign-in"));
  report.otherPage = { openedIn: other.id };
  assert.ok(other.id.startsWith("host-tab-"), "Another provider's page opens in this host's browser.");
  const refusedNonGoogle = await Effect.runPromiseExit(chromeWindows.openPrivate("https://example.com/"));
  assert.equal(refusedNonGoogle._tag, "Failure", "Chrome refuses a page that is not Google's.");

  // The vault key: only while no Google account is signed in, and the provider's own key first.
  report.vaultKey = {
    withoutGoogle: geminiApiKey(
      null,
      () => "vault-key",
      () => false,
    ),
    withGoogle: geminiApiKey(
      null,
      () => "vault-key",
      () => true,
    ),
    providerKeyFirst: geminiApiKey(
      "provider-key",
      () => "vault-key",
      () => false,
    ),
  };
  assert.deepEqual(report.vaultKey, { withoutGoogle: "vault-key", withGoogle: null, providerKeyFirst: "provider-key" });

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  if (signIns) await runCauseEffect(signIns.close()).catch(() => undefined);
  await windows?.closeAll().catch(() => undefined);
  if (runtime) for (const client of await runCauseEffect(runtime.dispose())) await runCauseEffect(client.stop());
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
process.exit(report.passed ? 0 : 1);
