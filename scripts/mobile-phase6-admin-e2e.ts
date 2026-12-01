// Checks Plan 010 Phase 6 (Agents, automation, files, connectors, settings) end-to-end:
// - Verifies `createHostProviderAdmin` negotiates provider capabilities cleanly.
// - Verifies `storageHygieneSelectedBytes` sums recommended cleanup items without double-counting nested entries.
// - Verifies `parseWorkspaceDeepLink` resolves `/app/.../secrets` and `/app/.../storage`.
// - Verifies all Phase 6 native route files exist on disk.
// Run: `bun scripts/mobile-phase6-admin-e2e.ts`.
// Writes .openbot-build/mobile-phase6-admin-e2e/report.json.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type StorageHygieneItem, storageHygieneSelectedBytes } from "@openbot/contracts/ipc";
import { PROVIDER_ACCOUNT_POOL_CAPABILITY } from "@openbot/contracts/team-protocol/provider-account-pool-v1";
import { PROVIDER_ACCOUNTS_CAPABILITY } from "@openbot/contracts/team-protocol/provider-accounts-v1";
import { PROVIDER_USAGE_RESET_CAPABILITY } from "@openbot/contracts/team-protocol/provider-usage-reset-v1";
import { PROVIDERS_V8_CAPABILITY } from "@openbot/contracts/team-protocol/providers-v8";
import { createHostProviderAdmin } from "@openbot/team-client/provider-admin-client";
import { parseWorkspaceDeepLink } from "@openbot/team-client/workspace-location";

const REPORT_DIR = resolve(".openbot-build/mobile-phase6-admin-e2e");
const steps: { name: string; passed: boolean; detail?: unknown }[] = [];

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  const detail = await run();
  steps.push({ name, passed: true, detail });
  return detail;
}

try {
  await step("unified provider admin negotiates v8, accounts, pools, and usage reset capabilities", () => {
    const caps = new Set([
      PROVIDERS_V8_CAPABILITY,
      PROVIDER_ACCOUNTS_CAPABILITY,
      PROVIDER_ACCOUNT_POOL_CAPABILITY,
      PROVIDER_USAGE_RESET_CAPABILITY,
    ]);
    const admin = createHostProviderAdmin(
      () => {
        throw new Error("network not expected");
      },
      (cap) => caps.has(cap),
    );
    assert.equal(admin.capabilities.accounts(), true);
    assert.equal(admin.capabilities.accountPools(), true);
    assert.equal(admin.capabilities.usageReset(), true);
    return {
      accounts: admin.capabilities.accounts(),
      accountPools: admin.capabilities.accountPools(),
      usageReset: admin.capabilities.usageReset(),
    };
  });

  await step("storage hygiene computes selected bytes without double-counting nested items", () => {
    const items: StorageHygieneItem[] = [
      {
        id: "parent",
        areaId: "agent-1",
        rule: "build-output",
        path: ".cache",
        scope: "path",
        bytes: 2_000_000,
        files: 12,
        modifiedAt: Date.parse("2026-12-01T12:00:00.000Z"),
        recommended: true,
      },
      {
        id: "child",
        areaId: "agent-1",
        rule: "build-output",
        path: ".cache/sub",
        scope: "path",
        bytes: 500_000,
        files: 3,
        modifiedAt: Date.parse("2026-12-01T12:00:00.000Z"),
        recommended: true,
        nestedIn: "parent",
      },
    ];
    const result = storageHygieneSelectedBytes(items, new Set(["parent", "child"]));
    assert.equal(result.bytes, 2_000_000);
    assert.equal(result.count, 2);
    return result;
  });

  await step("deep links parse Phase 6 secrets and storage views", () => {
    const secretsTarget = parseWorkspaceDeepLink("https://app.openbot.run/app/general/secrets");
    assert.ok(secretsTarget !== null && secretsTarget.kind === "more" && secretsTarget.view === "secrets");
    const storageTarget = parseWorkspaceDeepLink("https://app.openbot.run/app/general/storage");
    assert.ok(storageTarget !== null && storageTarget.kind === "more" && storageTarget.view === "storage");
    return { secretsView: secretsTarget.view, storageView: storageTarget.view };
  });

  await step("all Phase 6 native route files exist", () => {
    const routes = [
      "apps/mobile/src/app/(app)/business/workflows.tsx",
      "apps/mobile/src/app/(app)/business/secrets.tsx",
      "apps/mobile/src/app/(app)/server-settings/backups.tsx",
      "apps/mobile/src/app/(app)/server-settings/browser-profiles.tsx",
      "apps/mobile/src/app/(app)/server-settings/connector-access.tsx",
      "apps/mobile/src/app/(app)/server-settings/mailboxes.tsx",
      "apps/mobile/src/app/(app)/server-settings/workspace-settings.tsx",
      "apps/mobile/src/app/(app)/server-settings/billing.tsx",
    ];
    for (const route of routes) {
      assert.ok(existsSync(resolve(route)), `Missing route file: ${route}`);
    }
    return { routeCount: routes.length };
  });

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: true, finishedAt: new Date().toISOString(), steps }, null, 2),
  );
  process.stdout.write("Phase 6 E2E passed.\n");
} catch (error) {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: false, error: String(error), steps }, null, 2),
  );
  throw error;
}
