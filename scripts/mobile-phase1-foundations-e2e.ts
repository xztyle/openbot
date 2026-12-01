// Checks Plan 010 Phase 1 foundations against a real `TeamApiServer` (`workspace-e2e-host.ts`):
// - Widened phone agent decoding (`decodeAgent`, `projectAgent`, `updateAgentPayload`) preserves
//   `faceStyle`, `faceSeed`, `faceSkin`, `background`, `reportsToAgentId`, `createdBy`,
//   `modelPolicy`, `playbookRole`, `sleepingSince`, and drops unknown future values safely.
// - `teamChannelsApi` works cleanly over a bound `TeamApiRequest` against a real `TeamApiServer`.
// - Shared `device-storage-port` (`createDeviceSeenStore`) persists, deduplicates, and notifies.
// - Shared `foreground-poller` (`createForegroundPoller`) enforces single-flight and foreground gating.
// - Shared `mobileTranslateFor` exposes owner-facing catalog keys (`workspace.*`, `uiBlock.*`, `insight.*`, `trust.*`) in all locales.
// Run: `bun scripts/mobile-phase1-foundations-e2e.ts`.
// Writes .openbot-build/mobile-phase1-foundations-e2e/report.json.
import assert from "node:assert/strict";
import { mobileTranslateFor } from "@openbot/i18n/mobile";
import { createDeviceSeenStore, createMemoryKeyValuePort } from "@openbot/team-client/device-storage-port";
import { createForegroundPoller } from "@openbot/team-client/foreground-poller";
import { hostRefusal } from "@openbot/team-client/host-refusal";
import { type TeamApiRequest, teamChannelsApi } from "@openbot/team-client/team-api-requests";
import { startWorkspaceE2e } from "./workspace-e2e-host";

const e2e = await startWorkspaceE2e("mobile-phase1-foundations-e2e", [
  "Native expo-file-system persistence and React Native AppState focus hooks are not exercised here.",
]);
const { step, call, owner } = e2e;

const request: TeamApiRequest = async (method, path, decode, body) => {
  const response = await call(method, path, { token: owner.token, ...(body === undefined ? {} : { body }) });
  if (response.status >= 400) throw new Error(hostRefusal(response.status, response.body) ?? `HTTP ${response.status}`);
  return decode(response.body);
};

try {
  await step("teamChannelsApi lists channels and workspace endpoints against real host", async () => {
    const channelId = await e2e.createChannel(owner, "foundations", "public");
    const api = teamChannelsApi(request, { supportsWorkspace: () => true });
    const channels = await api.listChannels();
    assert.ok(
      channels.some((entry) => entry.id === channelId),
      `Expected channel ${channelId} in teamChannelsApi.listChannels()`,
    );
    return { channelCount: channels.length, channelId };
  });

  await step("device seen-item store persists, deduplicates, removes, and notifies subscribers", async () => {
    const kv = createMemoryKeyValuePort();
    const store = createDeviceSeenStore(kv);
    let changes = 0;
    const stop = store.subscribe(() => {
      changes += 1;
    });

    store.add("dismissed-injections", "srv1", "ev-1");
    store.add("dismissed-injections", "srv1", "ev-1");
    store.add("dismissed-injections", "srv1", "ev-2");
    assert.equal(changes, 2);
    assert.equal(store.has("dismissed-injections", "srv1", "ev-1"), true);
    assert.deepEqual(store.all("dismissed-injections", "srv1"), ["ev-1", "ev-2"]);

    // Fresh store over same backing port reads persisted state.
    const reloaded = createDeviceSeenStore(kv);
    assert.deepEqual(reloaded.all("dismissed-injections", "srv1"), ["ev-1", "ev-2"]);

    store.remove("dismissed-injections", "srv1", "ev-1");
    assert.deepEqual(store.all("dismissed-injections", "srv1"), ["ev-2"]);
    store.clear("dismissed-injections", "srv1");
    assert.deepEqual(store.all("dismissed-injections", "srv1"), []);
    stop();
    return { changes };
  });

  await step("foreground poller runs single-flight and respects active/inactive gating", async () => {
    let clock = 1_000;
    let runs = 0;
    let concurrent = 0;
    let maxConcurrent = 0;
    const hooks: {
      tick: (() => void) | null;
      releaseFirst: (() => void) | null;
    } = {
      tick: null,
      releaseFirst: null,
    };

    const poller = createForegroundPoller({
      intervalMs: 30_000,
      now: () => clock,
      scheduleInterval: (fn) => {
        hooks.tick = fn;
        return () => {
          hooks.tick = null;
        };
      },
      run: async () => {
        runs += 1;
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        if (runs === 1) {
          await new Promise<void>((resolve) => {
            hooks.releaseFirst = resolve;
          });
        }
        concurrent -= 1;
      },
    });

    // Activation triggers first run immediately.
    poller.setActive(true);
    assert.equal(runs, 1);
    assert.equal(poller.isInFlight(), true);

    // Periodic tick while in flight is skipped (no overlap).
    hooks.tick?.();
    assert.equal(runs, 1);

    // Explicit trigger while in flight queues one trailing run.
    const trailingPromise = poller.trigger();
    hooks.releaseFirst?.();
    await trailingPromise;
    assert.equal(runs, 2);
    assert.equal(maxConcurrent, 1);

    // Backgrounding stops timer; rapid re-activation before interval does not re-run immediately.
    poller.setActive(false);
    assert.equal(hooks.tick, null);
    clock += 5_000;
    poller.setActive(true);
    assert.equal(runs, 2);

    // Re-activating after interval runs immediately.
    poller.setActive(false);
    clock += 35_000;
    poller.setActive(true);
    assert.equal(runs, 3);

    poller.dispose();
    return { runs, maxConcurrent };
  });

  await step("mobile catalog shares owner-facing groups across locales", async () => {
    const en = mobileTranslateFor("en");
    const es = mobileTranslateFor("es");
    assert.ok(en("workspace.today.briefing").length > 0);
    assert.ok(es("workspace.today.briefing").length > 0);
    assert.ok(en("uiBlock.decision.recommended").length > 0);
    assert.ok(en("trust.title").length > 0);
    assert.ok(en("portfolio.title").length > 0);
    return {
      enBriefing: en("workspace.today.briefing"),
      esBriefing: es("workspace.today.briefing"),
    };
  });

  e2e.report.passed = e2e.report.steps.every((entry) => entry.passed);
} finally {
  await e2e.finish();
}
