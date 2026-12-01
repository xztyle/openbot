// Checks Plan 010 Phase 5 (Business views) end-to-end:
// - Verifies org chart cycle prevention (`agentManagers`, `agentManagerRefusal`) and team collection (`teamAgentIds`).
// - Verifies trust policy resolution (`resolveTrustRule`) and CSV export formatting (`trustAuditCsv`).
// - Verifies deep-link parsing for all Phase 5 business views (`/app/.../money`, `loops`, `fleet`, `org`,
//   `reviews`, `knowledge`, `artifacts`, `between-agents`, `portfolio`, `trust`).
// - Verifies all Phase 5 mobile route files exist on disk.
// Run: `bun scripts/mobile-phase5-business-e2e.ts`.
// Writes .openbot-build/mobile-phase5-business-e2e/report.json.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { teamAgentIds } from "@openbot/contracts/agent-efficiency";
import { agentManagerRefusal, agentManagers } from "@openbot/contracts/agent-org";
import { DEFAULT_TRUST_POLICY, resolveTrustRule, trustAuditCsv } from "@openbot/contracts/trust-control";
import { parseWorkspaceDeepLink } from "@openbot/team-client/workspace-location";

const REPORT_DIR = resolve(".openbot-build/mobile-phase5-business-e2e");
const steps: { name: string; passed: boolean; detail?: unknown }[] = [];

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  const detail = await run();
  steps.push({ name, passed: true, detail });
  return detail;
}

try {
  await step("org chart cycle checks and team sleep collection", () => {
    const agents = [
      { id: "ceo", reportsToAgentId: null },
      { id: "vp", reportsToAgentId: "ceo" },
      { id: "worker", reportsToAgentId: "vp" },
      { id: "peer", reportsToAgentId: "ceo" },
    ];
    const managers = agentManagers(agents);
    assert.equal(managers.get("worker"), "vp");
    assert.equal(
      agentManagerRefusal(agents, "ceo", "worker", () => true),
      "cycle",
    );
    assert.equal(
      agentManagerRefusal(agents, "ceo", "ceo", () => true),
      "self",
    );
    assert.equal(
      agentManagerRefusal(agents, "worker", "peer", () => true),
      null,
    );

    const team = teamAgentIds(
      "vp",
      agents.map((agent) => agent.id),
      (id) => managers.get(id) ?? null,
    );
    assert.deepEqual([...team].sort(), ["vp", "worker"]);
    return { teamCount: team.length };
  });

  await step("trust rule resolution and audit CSV export", () => {
    const resolved = resolveTrustRule(
      DEFAULT_TRUST_POLICY,
      { agentId: "worker", spaceId: "sp-1", managers: ["vp", "ceo"], role: "member" },
      "pay",
    );
    assert.equal(resolved.rule, "ask");

    const csv = trustAuditCsv([
      {
        id: "ev-1",
        at: "2026-12-01T18:00:00.000Z",
        actor: { kind: "agent", id: "worker", name: "Worker" },
        category: "spend",
        action: "pay",
        outcome: "allowed",
        amount: 25,
        currency: "USD",
        platform: "stripe",
        summary: "Ad budget",
      },
    ]);
    assert.ok(csv.includes("spend"));
    assert.ok(csv.includes("Worker"));
    return { rule: resolved.rule, csvBytes: csv.length };
  });

  await step("business view deep links parse cleanly", () => {
    const views = [
      ["money", "money"],
      ["loops", "loops"],
      ["fleet", "fleet"],
      ["org", "org"],
      ["reviews", "reviews"],
      ["knowledge", "knowledge"],
      ["artifacts", "artifacts"],
      ["between-agents", "agents"],
      ["portfolio", "portfolio"],
      ["trust", "trust"],
    ] as const;
    for (const [segment, expected] of views) {
      const target = parseWorkspaceDeepLink(`https://app.openbot.run/app/general/${segment}`);
      assert.ok(target !== null, `Expected deep link for ${segment}`);
      assert.equal(target.kind, "more");
      if (target.kind === "more") {
        assert.equal(target.view, expected);
      }
    }
    return { verifiedViews: views.length };
  });

  await step("all Phase 5 native route files exist", () => {
    const routes = [
      "apps/mobile/src/app/(app)/business/_layout.tsx",
      "apps/mobile/src/app/(app)/business/money.tsx",
      "apps/mobile/src/app/(app)/business/loops.tsx",
      "apps/mobile/src/app/(app)/business/fleet.tsx",
      "apps/mobile/src/app/(app)/business/org.tsx",
      "apps/mobile/src/app/(app)/business/reviews.tsx",
      "apps/mobile/src/app/(app)/business/knowledge.tsx",
      "apps/mobile/src/app/(app)/business/artifacts.tsx",
      "apps/mobile/src/app/(app)/business/between-agents.tsx",
      "apps/mobile/src/app/(app)/business/portfolio.tsx",
      "apps/mobile/src/app/(app)/business/trust.tsx",
      "apps/mobile/src/app/(app)/business/untrusted.tsx",
      "apps/mobile/src/app/(app)/agent-info/[agentId]/history.tsx",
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
  process.stdout.write("Phase 5 E2E passed.\n");
} catch (error) {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORT_DIR, "report.json"),
    JSON.stringify({ ok: false, error: String(error), steps }, null, 2),
  );
  throw error;
}
