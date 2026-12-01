// Checks Plan 010 Phase 7 (Look and feel: Atelier themes + Atelier faces) end-to-end:
// - Verifies `packages/brand/src/atelier-themes-native.css` defines all 6 Atelier native themes without `color-mix(`.
// - Verifies `apps/mobile/src/uniwind-types.d.ts` and `apps/mobile/metro.config.js` register all 6 themes.
// - Verifies `@openbot/brand/faces` renders every `FACE_STYLES` x `FACE_STATES` combination cleanly and
//   strips `<filter>` / `<animate*>` elements when sanitized for `react-native-svg`.
// Run: `bun scripts/mobile-phase7-look-and-feel-e2e.ts`.
// Writes .openbot-build/mobile-phase7-look-and-feel-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { agentFaceSVG, FACE_STYLES, type FaceState, rerollSeed, resolveStyle, SKIN_TONES } from "@openbot/brand/faces";

const REPORT_DIR = resolve(".openbot-build/mobile-phase7-look-and-feel-e2e");
const steps: { name: string; passed: boolean; detail?: unknown }[] = [];

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  const detail = await run();
  steps.push({ name, passed: true, detail });
  return detail;
}

const EXPECTED_THEMES = [
  "craft-light",
  "craft-dark",
  "modern-light",
  "modern-dark",
  "riso-light",
  "riso-dark",
] as const;
const FACE_STATES: readonly FaceState[] = ["idle", "working", "talking", "waiting", "success", "failed", "sleeping"];

function sanitizeFaceSvg(svg: string): string {
  return svg
    .replace(/<filter[\s\S]*?<\/filter>/giu, "")
    .replace(/\sfilter="url\([^"]*\)"/giu, "")
    .replace(/<animate(?:Transform|Motion|Color)?\b[\s\S]*?(?:\/>|<\/animate(?:Transform|Motion|Color)?>)/giu, "")
    .replace(/<set\b[\s\S]*?(?:\/>|<\/set>)/giu, "");
}

try {
  await step("atelier-themes-native.css defines all 6 themes without color-mix()", () => {
    const css = readFileSync(resolve("packages/brand/src/atelier-themes-native.css"), "utf8");
    assert.equal(css.includes("color-mix("), false, "Native CSS must not contain color-mix()");
    for (const theme of EXPECTED_THEMES) {
      assert.ok(css.includes(`@variant ${theme}`), `Missing @variant ${theme}`);
    }
    return { themes: EXPECTED_THEMES.length };
  });

  await step("metro.config.js and uniwind-types.d.ts register all 6 Atelier themes", () => {
    const metro = readFileSync(resolve("apps/mobile/metro.config.js"), "utf8");
    const dts = readFileSync(resolve("apps/mobile/src/uniwind-types.d.ts"), "utf8");
    for (const theme of EXPECTED_THEMES) {
      assert.ok(metro.includes(`"${theme}"`), `metro.config.js missing ${theme}`);
      assert.ok(dts.includes(`'${theme}'`), `uniwind-types.d.ts missing ${theme}`);
    }
    return { registeredThemes: EXPECTED_THEMES.length };
  });

  await step("all Atelier face styles x states render and sanitize cleanly for react-native-svg", () => {
    let checked = 0;
    for (const style of FACE_STYLES) {
      for (const state of FACE_STATES) {
        const raw = agentFaceSVG({
          id: `agent-${style}`,
          name: "Advisor",
          style,
          seed: "seed-1",
          skin: 2,
          state,
          brand: "craft",
          theme: "light",
          animate: false,
        });
        const clean = sanitizeFaceSvg(raw);
        assert.ok(clean.startsWith("<svg"), `Expected SVG output for ${style}/${state}`);
        assert.equal(/<filter\b/iu.test(clean), false, `Found <filter> in ${style}/${state}`);
        assert.equal(/<animate/iu.test(clean), false, `Found <animate> in ${style}/${state}`);
        checked += 1;
      }
    }
    const resolved = resolveStyle("agent-1", undefined);
    assert.ok(FACE_STYLES.includes(resolved));
    const rerolled = rerollSeed("seed-1", 2);
    assert.equal(rerolled, "seed-1#2");
    return { combinationsChecked: checked, skinTones: SKIN_TONES.length };
  });

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: true, finishedAt: new Date().toISOString(), steps }, null, 2),
  );
  process.stdout.write("Phase 7 E2E passed.\n");
} catch (error) {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: false, error: String(error), steps }, null, 2),
  );
  throw error;
}
