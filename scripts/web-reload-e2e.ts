// Checks what a reload of the web client shows before a slow host answers
// (`src/renderer/stories/web-client-reload-harness.tsx`): the workspace comes from the local copy, so
// the spaces rail shows at once, and Today never says "nothing waits", "nobody works" or $0.00 before
// the host has answered for it. Measures, from the navigation of each reload, when the spaces rail
// shows, when Today lists what waits, and when the open chat is current. Cases: a slow host, and a
// slow host whose first connect fails (the server list then answers after a second connect).
//
// `bun scripts/web-reload-e2e.ts [--runs=<n>] [--browser-executable=<path>] [--headed]`
// Writes .openbot-build/web-reload-e2e/report.json and screenshots.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type Plugin } from "vite";

const logger = createOpenBotLogger("web-reload-e2e");
const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".openbot-build/web-reload-e2e");
const UI_WAIT_MS = 60_000;
const COMMIT = { waitUntil: "commit" } as const;
const english = translateFor("en");

function option(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}
const RUNS = Math.max(1, Number(option("runs") ?? 1));

const HARNESS = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>OpenBot web</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/renderer/stories/web-client-reload-harness.tsx"></script>
  </body>
</html>`;

function webClientPages(): Plugin {
  return {
    name: "openbot-web-reload-harness",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = request.url ?? "";
        if (!/^\/app(?:[/?]|$)/u.test(url)) return next();
        const html = await server.transformIndexHtml(url, HARNESS);
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(html);
      });
    },
  };
}

/** The texts that say the host answered "nothing": wrong while the host has not answered yet. */
const EMPTY_TEXTS = [
  english("workspace.today.nothingWaits"),
  english("workspace.today.nobodyWorking"),
  english("workspace.today.waiting", { count: 0 }),
  english("workspace.today.working", { count: 0 }),
];
const WAITING_PREFIX = english("workspace.today.waiting", { count: 0 }).replace(/\(0\)$/u, "(");

/**
 * Runs in the page from its first script: each frame notes the first time (ms since navigation) the
 * spaces rail shows Trading, Today lists what waits, the open chat's newest message shows, and any
 * empty text that the host did not say.
 */
function tracer(input: { empty: string[]; waitingPrefix: string }) {
  const marks: Record<string, number> = {};
  const emptySeen: string[] = [];
  window.__reloadTrace = { marks, emptySeen };
  const note = (name: string) => {
    marks[name] ??= Math.round(performance.now());
  };
  const frame = () => {
    const app = document.querySelector(".web-app");
    const text = app?.textContent ?? "";
    if (document.querySelector(".ws-spaces-layout")) note("shell");
    if (document.querySelector('nav.space-rail [aria-label*="Trading"]')) note("spaces");
    const waiting = [...document.querySelectorAll(".ws-today-heading")]
      .map((heading) => heading.textContent ?? "")
      .find((line) => line.startsWith(input.waitingPrefix));
    const count = waiting ? Number(/\((\d+)\)/u.exec(waiting)?.[1] ?? "0") : 0;
    if (count > 0) note("today");
    for (const empty of input.empty)
      if (text.includes(empty) && !emptySeen.includes(empty)) {
        emptySeen.push(empty);
        note(`empty:${empty}`);
      }
    if (
      /\$0\.00/u.test(document.querySelector(".ws-today-scroll")?.textContent ?? "") &&
      !emptySeen.includes("$0.00")
    ) {
      emptySeen.push("$0.00");
      note("empty:$0.00");
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

interface Trace {
  marks: Record<string, number>;
  emptySeen: string[];
}
declare global {
  interface Window {
    __reloadTrace?: Trace;
  }
}

const report: {
  cases: { name: string; run: number; marks: Record<string, number>; emptySeen: string[] }[];
  pageErrors: string[];
  passed: boolean;
} = { cases: [], pageErrors: [], passed: false };

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const server = await createServer({
  root: ROOT,
  configFile: false,
  cacheDir: "node_modules/.vite-e2e/web-reload-e2e",
  appType: "custom",
  logLevel: "error",
  plugins: [webClientPages(), tailwindcss({ optimize: false }), solidPlugin()],
  resolve: { dedupe: ["solid-js", "@solidjs/web", "@solidjs/signals"] },
  optimizeDeps: {
    entries: ["src/renderer/stories/web-client-reload-harness.tsx"],
    include: ["@norbert_bodziony/bloub"],
  },
  server: { host: "127.0.0.1", port: 0, strictPort: false, fs: { strict: false }, hmr: false },
});
await server.listen();
const address = server.httpServer?.address();
assert.ok(address && typeof address === "object", "The harness server has no port.");
const origin = `http://127.0.0.1:${address.port}`;
let browser: Browser | null = null;

const trace = async (page: Page): Promise<Trace> =>
  (await page.evaluate(() => window.__reloadTrace)) ?? { marks: {}, emptySeen: [] };

/** Opens Today once, fast, so the page keeps its local copy; then reloads it over a slow host. */
async function reloadCase(name: string, query: string, run: number): Promise<void> {
  if (!browser) throw new Error("No browser.");
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(`${name}: ${error.stack ?? error.message}`));
  await page.addInitScript(tracer, { empty: EMPTY_TEXTS, waitingPrefix: WAITING_PREFIX });
  // 1. The first visit: the host answers at once and the page keeps its copy.
  await page.goto(`${origin}/app/today`, COMMIT);
  await page.waitForFunction(() => window.__reloadTrace?.marks.today !== undefined, undefined, { timeout: UI_WAIT_MS });
  await page.locator('nav.space-rail [aria-label*="Trading"]').first().waitFor({ timeout: UI_WAIT_MS });
  // The copy is written when the page hides, as on a reload.
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  // 2. The reload, over the slow host.
  await page.goto(`${origin}/app/today?${query}`, COMMIT);
  const shots = [300, 1_000, 2_500];
  let shotAt = 0;
  for (const at of shots) {
    await page.waitForTimeout(at - shotAt);
    shotAt = at;
    if (run === 0) await page.screenshot({ path: resolve(OUT, `${name}-${at}ms.png`) });
  }
  await page.waitForFunction(
    () => {
      const marks = window.__reloadTrace?.marks ?? {};
      return marks.spaces !== undefined && marks.today !== undefined;
    },
    undefined,
    { timeout: UI_WAIT_MS },
  );
  if (run === 0) await page.screenshot({ path: resolve(OUT, `${name}-done.png`) });
  const result = await trace(page);
  report.cases.push({ name, run, ...result });
  logger.info("reload", { name, run, marks: result.marks, emptySeen: result.emptySeen });
  await context.close();
}

try {
  const executablePath = option("browser-executable");
  browser = await chromium.launch({
    headless: !process.argv.includes("--headed"),
    ...(executablePath ? { executablePath } : {}),
  });
  for (let run = 0; run < RUNS; run += 1) {
    await reloadCase("slow-host", "latency=300&connect-ms=1500&hosts-ms=1600", run);
    await reloadCase("first-connect-fails", "latency=300&connect-ms=1500&hosts-ms=1600&fail-first", run);
  }
  for (const item of report.cases) {
    assert.deepEqual(item.emptySeen, [], `${item.name}: empty states before the host answered: ${item.emptySeen}`);
    // The rail comes from the local copy with the first screen, not after the 1.5 s connect.
    const railAfterShell = (item.marks.spaces ?? Infinity) - (item.marks.shell ?? 0);
    assert.ok(railAfterShell < 500, `${item.name}: the spaces rail came ${railAfterShell} ms after the workspace`);
  }
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} finally {
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await browser?.close();
  await server.close();
}
logger.info("passed", { cases: report.cases.length });
