// Checks Settings > Connectors > Google Flow in the web client, on a computer (1440) and on a phone
// (390): the owner sees "not connected" and signs in (the host's page, then the account and the Flow
// credits), saves the optional keys (they go to the host once and come back only as "saved"), and
// signs out with a confirmation; an admin who is not the owner sees the status with no button that
// changes it. It serves `src/renderer/stories/web-settings-harness.tsx?flow=1` on a mock host.
//
// `bun scripts/web-google-flow-e2e.ts [--browser-executable=<path>] [--headed]`
// Writes .openbot-build/web-google-flow-e2e/report.json and screenshots at 1440 and 390 beside it.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { type Browser, type BrowserContext, chromium, devices, type Page } from "playwright-core";
import { createServer, type Plugin } from "vite";

declare global {
  interface Window {
    /** The Google Flow settings the harness was sent, in order. */
    googleFlowHarnessSaves?: unknown[];
  }
}

const logger = createOpenBotLogger("web-google-flow-e2e");
const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".openbot-build/web-google-flow-e2e");
const UI_WAIT_MS = 60_000;
const ENTRY = "/src/renderer/stories/web-settings-harness.tsx";
const t = translateFor("es");
const COMMIT = { waitUntil: "commit" } as const;

function option(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

const HARNESS = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>Atelier web</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${ENTRY}"></script>
  </body>
</html>`;

function webClientPages(): Plugin {
  return {
    name: "openbot-web-google-flow-harness",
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

interface Step {
  name: string;
  passed: boolean;
  detail?: string;
}

const report: { steps: Step[]; pageErrors: string[]; consoleErrors: string[]; screenshots: string[]; passed: boolean } =
  {
    steps: [],
    pageErrors: [],
    consoleErrors: [],
    screenshots: [],
    passed: false,
  };

async function step(page: Page, name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    report.steps.push({ name, passed: true });
    logger.info(`ok: ${name}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    report.steps.push({ name, passed: false, detail });
    logger.error(`failed: ${name}: ${detail}`);
    const file = resolve(OUT, `failed-${report.steps.length}.png`);
    await page.screenshot({ path: file, fullPage: false }).catch(() => undefined);
    report.screenshots.push(file);
  }
}

/**
 * Loads an address and waits until the page shows. A page of the dev server can stay blank with its
 * modules pending after many loads in one tab; a fresh load of the same address then shows.
 */
async function show(page: Page, url: string, ready: (page: Page) => Promise<void>): Promise<void> {
  // A page left while its modules load aborts them, and the next page can then stay blank.
  if (page.url() !== "about:blank")
    await page.waitForLoadState("networkidle", { timeout: UI_WAIT_MS }).catch(() => undefined);
  for (let attempt = 1; ; attempt += 1) {
    await page.goto(url, COMMIT);
    try {
      await ready(page);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await page.goto("about:blank");
    }
  }
}

async function screenshot(page: Page, dir: string, name: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const file = resolve(dir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false, animations: "disabled" });
  report.screenshots.push(file);
}

const FLOW = "?page=settings&section=connectors&flow=1";

/** Opens Connectors and then the Google Flow page. */
async function openFlow(page: Page, origin: string, extra = ""): Promise<void> {
  await show(page, `${origin}/app/general${FLOW}${extra}`, (target) =>
    target.getByText(t("connector.googleFlow.title"), { exact: true }).first().waitFor({ timeout: 20_000 }),
  );
  await page
    .getByRole("button", { name: t("connector.hub.open", { name: t("connector.googleFlow.title") }), exact: true })
    .click();
  await page
    .getByText(t("connector.googleFlow.accountTitle"), { exact: true })
    .first()
    .waitFor({ timeout: UI_WAIT_MS });
}

/** The page fits the screen: nothing runs past its right edge. */
async function fitsWidth(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `The page is ${overflow} px wider than the screen.`);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const server = await createServer({
  root: ROOT,
  configFile: false,
  cacheDir: "node_modules/.vite-e2e/web-google-flow-e2e",
  appType: "custom",
  logLevel: "error",
  plugins: [webClientPages(), tailwindcss({ optimize: false }), solidPlugin()],
  resolve: { dedupe: ["solid-js", "@solidjs/web", "@solidjs/signals"] },
  optimizeDeps: { entries: [`src/renderer/stories${ENTRY.slice("/src/renderer/stories".length)}`] },
  server: { host: "127.0.0.1", port: 0, strictPort: false, fs: { strict: false }, hmr: false },
});
await server.listen();
const listening = server.httpServer?.address();
assert.ok(listening && typeof listening === "object", "The harness server has no port.");
const origin = `http://127.0.0.1:${listening.port}`;
let browser: Browser | null = null;

try {
  const executablePath = option("browser-executable");
  browser = await chromium.launch({
    headless: !process.argv.includes("--headed"),
    ...(executablePath ? { executablePath } : {}),
  });
  const desktop: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "es" });
  const phone: BrowserContext = await browser.newContext({
    ...devices["iPhone 13"],
    viewport: { width: 390, height: 844 },
    locale: "es",
  });

  const page = await desktop.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));

  await step(page, "the owner sees Google Flow under Connectors, not connected, with Sign in", async () => {
    await openFlow(page, origin);
    await page
      .getByText(t("connector.googleFlow.disconnected"), { exact: true })
      .first()
      .waitFor({ timeout: UI_WAIT_MS });
    await page
      .getByRole("button", { name: t("connector.googleFlow.signIn"), exact: true })
      .waitFor({ timeout: UI_WAIT_MS });
    await fitsWidth(page);
    await screenshot(page, OUT, "1440-not-connected");
  });

  await step(page, "Sign in shows the host's page, then the account and the credits", async () => {
    await page.getByRole("button", { name: t("connector.googleFlow.signIn"), exact: true }).click();
    await page.getByText(t("connector.googleFlow.signInTitle"), { exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await page.getByText(t("connector.googleFlow.signInHelp"), { exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await screenshot(page, OUT, "1440-signing-in");
    await page.getByText("dueña@panaderia.es", { exact: true }).first().waitFor({ timeout: UI_WAIT_MS });
    await page
      .getByText(/1[.\s ]?250/u)
      .first()
      .waitFor({ timeout: UI_WAIT_MS });
    await page
      .getByRole("button", { name: t("connector.googleFlow.renew"), exact: true })
      .waitFor({ timeout: UI_WAIT_MS });
    await fitsWidth(page);
    await screenshot(page, OUT, "1440-connected");
  });

  await step(page, "the optional keys go to the host once and come back only as saved", async () => {
    await page.getByLabel(t("connector.googleFlow.geminiKey"), { exact: true }).fill("AIza-web-e2e-key");
    await page
      .getByLabel(t("connector.googleFlow.transcribeUrl"), { exact: true })
      .fill("https://api.groq.com/openai/v1");
    await page.getByRole("button", { name: t("connector.googleFlow.save"), exact: true }).click();
    await page.waitForFunction(() => (window.googleFlowHarnessSaves?.length ?? 0) === 1, undefined, {
      timeout: UI_WAIT_MS,
    });
    const saves = await page.evaluate(() => window.googleFlowHarnessSaves);
    assert.deepEqual(saves, [{ geminiTts: "AIza-web-e2e-key", transcribeUrl: "https://api.groq.com/openai/v1" }]);
    await page.getByText(t("connector.googleFlow.keySaved"), { exact: true }).first().waitFor({ timeout: UI_WAIT_MS });
    assert.equal(
      await page.getByLabel(t("connector.googleFlow.geminiKey"), { exact: true }).inputValue(),
      "",
      "The key stayed in its field.",
    );
    assert.equal(await page.getByText("AIza-web-e2e-key").count(), 0, "The key shows on the page.");
  });

  await step(page, "Sign out asks first and forgets the account", async () => {
    await page
      .getByRole("button", { name: t("connector.googleFlow.signOut"), exact: true })
      .first()
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("connector.googleFlow.signOut"), exact: true })
      .click();
    await page
      .getByRole("button", { name: t("connector.googleFlow.signIn"), exact: true })
      .waitFor({ timeout: UI_WAIT_MS });
    assert.equal(await page.getByText("dueña@panaderia.es", { exact: true }).count(), 0);
  });
  await page.close();

  const phonePage = await phone.newPage();
  phonePage.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));
  await step(phonePage, "the phone shows the page within the screen, and signs in", async () => {
    await openFlow(phonePage, origin);
    const signIn = phonePage.getByRole("button", { name: t("connector.googleFlow.signIn"), exact: true });
    await signIn.waitFor({ timeout: UI_WAIT_MS });
    const box = await signIn.boundingBox();
    assert.ok(
      box && box.x >= 0 && box.x + box.width <= 390,
      `Sign in sits outside the screen: ${JSON.stringify(box)}.`,
    );
    await fitsWidth(phonePage);
    await screenshot(phonePage, OUT, "390-not-connected");
    await signIn.tap();
    await phonePage.getByText("dueña@panaderia.es", { exact: true }).first().waitFor({ timeout: UI_WAIT_MS });
    await fitsWidth(phonePage);
    await screenshot(phonePage, OUT, "390-connected");
  });
  await phonePage.close();

  const adminPage = await phone.newPage();
  adminPage.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));
  await step(adminPage, "an admin who is not the owner sees the status but cannot change it", async () => {
    await openFlow(adminPage, origin, "&role=admin");
    await adminPage.getByText(t("connector.googleFlow.ownerOnly"), { exact: true }).waitFor({ timeout: UI_WAIT_MS });
    assert.equal(
      await adminPage.getByRole("button", { name: t("connector.googleFlow.signIn"), exact: true }).count(),
      0,
    );
    assert.equal(await adminPage.getByRole("button", { name: t("connector.googleFlow.save"), exact: true }).count(), 0);
    assert.ok(await adminPage.getByLabel(t("connector.googleFlow.geminiKey"), { exact: true }).isDisabled());
    await fitsWidth(adminPage);
    await screenshot(adminPage, OUT, "390-admin");
  });
  await adminPage.close();

  report.passed = report.steps.every((item) => item.passed) && report.pageErrors.length === 0;
} finally {
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await browser?.close();
  await server.close();
}
logger.info(
  `${report.passed ? "Passed" : "Failed"}: ${report.steps.filter((item) => item.passed).length} of ${report.steps.length} steps. Report: ${resolve(OUT, "report.json")}`,
);
process.exit(report.passed ? 0 : 1);
