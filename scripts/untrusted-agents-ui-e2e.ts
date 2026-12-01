// The Trust and access section of an agent's settings in the web client, on a computer (1440 px)
// and on an iPhone (390 px): the owner turns restricted access on with one switch (it saves at once),
// writes the fact sheet, adds the task "read Facebook comments" with its ads, sets a reply task to
// draft only, and saves through the one save bar. (Only the owner saves: the host's route checks it.)
// It serves `src/renderer/stories/web-settings-harness.tsx`, whose mock host answers the untrusted
// agents routes; no account service, host or provider is needed.
//
// `bun scripts/untrusted-agents-ui-e2e.ts [--browser-executable=<path>] [--headed]`
// Saves screenshots under .openbot-build/untrusted-agents-ui-e2e/ and writes report.json there.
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
    /** The admin routes the harness answered, in order (`src/renderer/stories/web-settings-harness.tsx`). */
    settingsHarnessCalls?: string[];
    /** The trust settings the client saved (`web-settings-harness.tsx`). */
    untrustedHarnessSaves?: unknown[];
  }
}

const logger = createOpenBotLogger("untrusted-agents-ui-e2e");
const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".openbot-build/untrusted-agents-ui-e2e");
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
    name: "openbot-untrusted-agents-ui-harness",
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

type Device = "desktop" | "phone";

interface Step {
  name: string;
  device: Device;
  passed: boolean;
  detail?: string;
}

const report: { steps: Step[]; pageErrors: string[]; screenshots: string[]; passed: boolean } = {
  steps: [],
  pageErrors: [],
  screenshots: [],
  passed: false,
};

async function step(page: Page, device: Device, name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    report.steps.push({ name, device, passed: true });
    logger.info(`ok: ${device}: ${name}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    report.steps.push({ name, device, passed: false, detail: detail.slice(0, 800) });
    logger.error(`failed: ${device}: ${name}: ${detail}`);
    const file = resolve(OUT, `failed-${report.steps.length}-${device}.png`);
    await page.screenshot({ path: file }).catch(() => undefined);
    report.screenshots.push(file);
  }
}

const panel = (page: Page) => page.locator("#settings-side-panel");
const nameField = (page: Page) => panel(page).getByRole("textbox", { name: t("agentSettings.nameLabel"), exact: true });
const tap = (device: Device, target: ReturnType<Page["locator"]>) =>
  device === "phone" ? target.tap() : target.click();

/**
 * Opens Chief's settings from the gear of its Fleet card. A page of the dev server can stay blank
 * with its modules pending; a fresh load of the same address then shows.
 */
async function openChiefSettings(page: Page, origin: string, device: Device, theme: "dark" | "light"): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      if (device === "desktop") {
        await page.goto(`${origin}/app/general/fleet?theme=${theme}`, COMMIT);
      } else {
        await page.goto(`${origin}/app/general?theme=${theme}`, COMMIT);
        const agents = page
          .getByRole("navigation", { name: t("workspace.phone.tabs") })
          .getByRole("button", { name: new RegExp(`^${t("workspace.phone.agents")}`, "u") });
        await agents.waitFor({ timeout: 30_000 });
        await agents.tap();
      }
      const gear = page.getByRole("button", { name: t("workspace.fleet.settings", { name: "Chief" }), exact: true });
      await gear.waitFor({ timeout: 30_000 });
      await tap(device, gear);
      await nameField(page).waitFor({ timeout: 30_000 });
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await page.goto("about:blank");
    }
  }
}

const trustSection = (page: Page) =>
  panel(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: t("agentSettings.trust.title"), exact: true }) });
const restrictedSwitch = (page: Page) =>
  panel(page).getByRole("switch", { name: t("agentSettings.trust.restricted"), exact: true });
const saves = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify(window.untrustedHarnessSaves ?? [])));

async function pick(page: Page, device: Device, trigger: string, option: string): Promise<void> {
  const select = trustSection(page)
    .getByRole("button", { name: new RegExp(`^${trigger}`, "u") })
    .last();
  await select.scrollIntoViewIfNeeded();
  await tap(device, select);
  const item = page.getByRole("option", { name: option, exact: true });
  await item.waitFor({ timeout: UI_WAIT_MS });
  await tap(device, item);
}

async function checks(page: Page, origin: string, device: Device): Promise<void> {
  await step(page, device, "the owner turns restricted access on with one switch", async () => {
    await openChiefSettings(page, origin, device, "dark");
    const toggle = restrictedSwitch(page);
    await toggle.waitFor({ state: "attached", timeout: UI_WAIT_MS });
    assert.equal(await toggle.isChecked(), false, "a new agent is trusted");
    // The switch's input is visually hidden; a finger presses the row's label, which names it.
    const rowLabel = panel(page).locator('label[for="agent-settings-restricted"]');
    await rowLabel.scrollIntoViewIfNeeded();
    await tap(device, rowLabel);
    await page.waitForFunction(() => (window.untrustedHarnessSaves?.length ?? 0) >= 1, null, { timeout: UI_WAIT_MS });
    const [first] = await saves(page);
    assert.equal(first.mode, "untrusted");
    assert.equal(first.agentId, "chief");
    await trustSection(page)
      .getByRole("textbox", { name: t("agentSettings.trust.sheet"), exact: true })
      .waitFor({ timeout: UI_WAIT_MS });
  });

  await step(page, device, "the sheet and the tasks save only through the save bar", async () => {
    const sheet = trustSection(page).getByRole("textbox", { name: t("agentSettings.trust.sheet"), exact: true });
    await sheet.scrollIntoViewIfNeeded();
    await sheet.fill("Precio: unos 60 USD\nCupón: cena50");
    await pick(page, device, t("agentSettings.trust.addTask"), t("agentSettings.trust.type.metaCommentsRead"));
    const targets = trustSection(page).getByRole("textbox", { name: t("agentSettings.trust.targets"), exact: true });
    await targets.waitFor({ timeout: UI_WAIT_MS });
    await targets.fill("120255022309280249\n120255022333270249");
    await pick(page, device, t("agentSettings.trust.addTask"), t("agentSettings.trust.type.metaCommentsReply"));
    await pick(page, device, t("agentSettings.trust.approval"), t("agentSettings.trust.mode.ownerFinal"));
    assert.equal((await saves(page)).length, 1, "nothing saved before the save bar");
    const bar = page.getByRole("region", { name: t("agentSettings.trust.saveLabel"), exact: true });
    await bar.waitFor({ timeout: UI_WAIT_MS });
    const save = bar.getByRole("button", { name: t("common.save"), exact: true });
    await save.scrollIntoViewIfNeeded();
    await tap(device, save);
    await page.waitForFunction(() => (window.untrustedHarnessSaves?.length ?? 0) >= 2, null, { timeout: UI_WAIT_MS });
    const saved = (await saves(page)).at(-1);
    assert.equal(saved.sheet, "Precio: unos 60 USD\nCupón: cena50");
    assert.deepEqual(
      saved.capabilities.map((capability: { type: string }) => capability.type),
      ["meta.comments.read", "meta.comments.reply"],
    );
    assert.deepEqual(saved.capabilities[0].config.targets, ["120255022309280249", "120255022333270249"]);
    assert.equal(saved.capabilities[1].policy.mode, "owner-final");
    assert.equal(saved.capabilities[1].policy.visibility, "blind", "approver agents see blind by default");
    await bar.waitFor({ state: "detached", timeout: UI_WAIT_MS });
    const dir = resolve(OUT, device === "desktop" ? "1440" : "390");
    mkdirSync(dir, { recursive: true });
    await trustSection(page).first().scrollIntoViewIfNeeded();
    const file = resolve(dir, "trust-section.png");
    await page.screenshot({ path: file, animations: "disabled" });
    report.screenshots.push(file);
    const section = resolve(dir, "trust-section-full.png");
    await trustSection(page).first().screenshot({ path: section, animations: "disabled" });
    report.screenshots.push(section);
  });

  await step(page, device, "web reading: the owner picks the websites and the rate; it needs no approval", async () => {
    await pick(page, device, t("agentSettings.trust.addTask"), t("agentSettings.trust.type.webRead"));
    const allow = trustSection(page).getByRole("textbox", { name: t("agentSettings.trust.allowDomains"), exact: true });
    await allow.waitFor({ timeout: UI_WAIT_MS });
    await allow.scrollIntoViewIfNeeded();
    // Typed key by key: a half-typed website must stay in the box.
    await allow.pressSequentially("infojobs.net\nhttps://www.LinkedIn.com/jobs");
    assert.equal(await allow.inputValue(), "infojobs.net\nhttps://www.LinkedIn.com/jobs");
    await pick(page, device, t("agentSettings.trust.perHour"), t("agentSettings.trust.perHourCount", { count: 30 }));
    const bar = page.getByRole("region", { name: t("agentSettings.trust.saveLabel"), exact: true });
    await bar.waitFor({ timeout: UI_WAIT_MS });
    const save = bar.getByRole("button", { name: t("common.save"), exact: true });
    await save.scrollIntoViewIfNeeded();
    const before = (await saves(page)).length;
    await tap(device, save);
    await page.waitForFunction((count) => (window.untrustedHarnessSaves?.length ?? 0) > count, before, {
      timeout: UI_WAIT_MS,
    });
    const saved = (await saves(page)).at(-1);
    const web = saved.capabilities.find((capability: { type: string }) => capability.type === "web.read");
    assert.ok(web, "the web reading task is saved");
    assert.deepEqual(web.config.allowDomains, ["infojobs.net", "www.linkedin.com"]);
    assert.equal(web.config.perHour, 30);
    assert.equal(web.policy.mode, "auto", "a read needs no approval by default");
    await bar.waitFor({ state: "detached", timeout: UI_WAIT_MS });
    const dir = resolve(OUT, device === "desktop" ? "1440" : "390");
    const file = resolve(dir, "trust-web-read.png");
    await allow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: file, animations: "disabled" });
    report.screenshots.push(file);
  });
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const server = await createServer({
  root: ROOT,
  configFile: false,
  // A cache of its own: the deploy suite runs several scripts at once.
  cacheDir: "node_modules/.vite-e2e/untrusted-agents-ui-e2e",
  appType: "custom",
  logLevel: "error",
  plugins: [webClientPages(), tailwindcss({ optimize: false }), solidPlugin()],
  resolve: { dedupe: ["solid-js", "@solidjs/web", "@solidjs/signals"] },
  optimizeDeps: {
    entries: [`src/renderer/stories${ENTRY.slice("/src/renderer/stories".length)}`],
    include: ["@norbert_bodziony/bloub"],
  },
  server: { host: "127.0.0.1", port: 0, strictPort: false, fs: { strict: false }, hmr: false },
});
await server.listen();
const listening = server.httpServer?.address();
assert.ok(listening && typeof listening === "object", "The harness server has no port.");
const origin = `http://127.0.0.1:${listening.port}`;
let browser: Browser | null = null;

async function newPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));
  return page;
}

try {
  const executablePath = option("browser-executable");
  browser = await chromium.launch({
    headless: !process.argv.includes("--headed"),
    ...(executablePath ? { executablePath } : {}),
  });
  const { defaultBrowserType: _browserType, ...iphone } = devices["iPhone 13"];
  const contexts = {
    desktop: await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "es" }),
    phone: await browser.newContext({
      ...iphone,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      locale: "es",
    }),
  } as const;

  for (const device of ["desktop", "phone"] as const) {
    const page = await newPage(contexts[device]);
    await checks(page, origin, device);
    await page.close();
  }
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
