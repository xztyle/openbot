// The Chrome sign-in window of the host (`google-flow-session.py`, used by the Gemini sign-in and
// Google Flow's) must stay usable when a page asks for a passkey. Chrome's own passkey dialog is
// browser UI: the live view's frames never show it, and it is modal, so the owner's clicks went
// nowhere while Google's page said "Complete sign-in using your passkey". This drives gflow's real
// Chrome on a private display with a page of this computer that calls `navigator.credentials.get` at
// once, and checks that:
// 1. the passkey request fails at once (NotAllowedError), with no dialog;
// 2. the live view sends frames, and a click from the view reaches the page.
// deploy-tests: in the host image
// Needs gflow (`/opt/gflow`), its Chrome, Xvfb and xauth. `bun scripts/sign-in-window-passkey-e2e.ts`.
// Writes .openbot-build/sign-in-window-passkey-e2e/report.json.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GoogleFlowCli } from "../src/backend/google-flow/google-flow-cli";
import { GoogleFlowSignInWindow } from "../src/main/google-flow-sign-in-window";

const OUT = resolve(import.meta.dirname, "../.openbot-build/sign-in-window-passkey-e2e");
const SCRIPT = resolve(import.meta.dirname, "../resources/google-flow/google-flow-session.py");
const WAIT_MS = 60_000;

const PAGE = `<!doctype html><html><body style="margin:0">
<button id="b" style="width:400px;height:200px" onclick="fetch('/report?event=clicked')">Next</button>
<script>
fetch('/report?event=loaded');
navigator.credentials.get({ publicKey: {
  challenge: new Uint8Array(32), rpId: 'localhost', timeout: 120000, userVerification: 'preferred',
  allowCredentials: [{ type: 'public-key', id: new Uint8Array(16) }],
} }).then(() => fetch('/report?event=passkey-given'), (error) => fetch('/report?event=passkey-' + error.name));
</script></body></html>`;

const report: {
  passed: boolean;
  events: string[];
  frames: number;
  passkeyFailedMs?: number;
  error?: string;
} = { passed: false, events: [], frames: 0 };

async function waitFor(what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`No ${what} in ${WAIT_MS} ms (events: ${report.events.join(", ")}).`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const root = await mkdtemp(join(tmpdir(), "sign-in-window-passkey-e2e-"));
let window: GoogleFlowSignInWindow | null = null;
const startedAt = Date.now();
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/report") {
    const event = url.searchParams.get("event") ?? "";
    report.events.push(event);
    if (event.startsWith("passkey-")) report.passkeyFailedMs = Date.now() - startedAt;
    response.end("ok");
    return;
  }
  response.setHeader("content-type", "text/html");
  response.end(PAGE);
});
const cli = new GoogleFlowCli({ root: join(root, "google-flow"), readKey: () => null });
try {
  assert.ok(cli.available() && existsSync("/usr/bin/Xvfb"), "This host has gflow, its Chrome and Xvfb.");
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const child = await cli.spawnPython(SCRIPT, ["page", join(root, "profile")]);
  window = new GoogleFlowSignInWindow(child, () => undefined, "google-page");
  window.open(`http://localhost:${address.port}/`);
  window.startView(
    () => {
      report.frames += 1;
    },
    undefined,
    { width: 500, height: 400 },
  );
  await waitFor("page load", () => report.events.includes("loaded"));
  // 1. The request fails by itself: no dialog waits for a security key.
  await waitFor("passkey answer", () => report.events.some((event) => event.startsWith("passkey-")));
  assert.ok(report.events.includes("passkey-NotAllowedError"), "The passkey request fails at once.");
  // 2. The view shows the page and takes a click.
  await waitFor("frames", () => report.frames > 0);
  for (const action of ["down", "up"] as const)
    window.input({
      type: "pointer",
      action,
      x: 100,
      y: 100,
      button: "left",
      clickCount: 1,
      deltaX: 0,
      deltaY: 0,
      modifiers: 0,
    });
  await waitFor("click", () => report.events.includes("clicked"));
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await window?.cancel().catch(() => undefined);
  await cli.close();
  server.close();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
process.exit(report.passed ? 0 : 1);
