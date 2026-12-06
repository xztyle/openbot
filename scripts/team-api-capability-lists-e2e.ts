// Checks `capability-lists-v1` over HTTP on a real `TeamApiServer` (`workspace-e2e-host.ts`): a
// released client keeps the capability list it can read, and a current client may send and read more
// than 128 capabilities. The WebRTC side is in `team-api-legacy-clients-e2e.ts`.
// Run: `bun scripts/team-api-capability-lists-e2e.ts`.
// Writes .openbot-build/team-api-capability-lists-e2e/report.json.
import assert from "node:assert/strict";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import {
  CAPABILITY_LISTS_CAPABILITY,
  CLASSIC_CAPABILITIES,
  CLASSIC_CAPABILITY_HEADER_LIMIT,
  CLASSIC_CAPABILITY_LIMIT,
  decodeTeamProtocolSupportWide,
} from "@openbot/contracts/team-protocol/capability-lists-v1";
import {
  TEAM_BOOTSTRAP_CAPABILITIES,
  TEAM_CURRENT_CAPABILITIES,
  teamCapabilitiesForHost,
} from "@openbot/contracts/team-protocol/current";
import { decodeTeamProtocolSupportV7Base } from "@openbot/contracts/team-protocol/v7-base";
import { WORKSPACE_FLEET_ROUTES } from "@openbot/contracts/team-protocol/workspace-fleet-v1";
import { startWorkspaceE2e } from "./workspace-e2e-host";

const e2e = await startWorkspaceE2e("team-api-capability-lists-e2e", [
  "No capability outside the classic list exists yet, so a released client gets the same list as a current one. The cut is checked by the rule, not by a missing entry.",
]);
const { step, call, owner } = e2e;

/** A current client's list padded past both classic bounds yet inside the wide ones (256 entries, 8,192 characters), with unknown names that a host skips. */
const padding = Array.from({ length: 60 }, (_, index) => `e2e-capability-list-padding-${index}`);
const wide = [...TEAM_CURRENT_CAPABILITIES, ...padding];
const classic = wide.filter((capability) => capability !== CAPABILITY_LISTS_CAPABILITY);

try {
  await step("a released client reads the host's list with its frozen decoder", async () => {
    const released = TEAM_BOOTSTRAP_CAPABILITIES.filter((capability) => capability !== CAPABILITY_LISTS_CAPABILITY);
    const response = await call("GET", TEAM_API_ROUTES.compatibility, { capabilities: released });
    assert.equal(response.status, 200);
    const host = decodeTeamProtocolSupportV7Base(response.body);
    assert.ok(host.capabilities.length <= CLASSIC_CAPABILITY_LIMIT);
    const outside = host.capabilities.filter((capability) => !CLASSIC_CAPABILITIES.has(capability));
    assert.deepEqual(outside, [], "The host sent a released client a capability it cannot know.");
    return { count: host.capabilities.length };
  });

  const host = await step(
    "a current client gets the whole list and the capability",
    async () => {
      const response = await call("GET", TEAM_API_ROUTES.compatibility, { capabilities: TEAM_BOOTSTRAP_CAPABILITIES });
      assert.equal(response.status, 200);
      const support = decodeTeamProtocolSupportWide(response.body);
      assert.ok(support.capabilities.includes(CAPABILITY_LISTS_CAPABILITY), "The host did not list the capability.");
      return support;
    },
    (support) => ({ count: support.capabilities.length }),
  );

  await step("the client sends a host its whole list only when the host lists the capability", async () => {
    const toCurrent = teamCapabilitiesForHost(8, host.capabilities);
    const toReleased = teamCapabilitiesForHost(
      8,
      host.capabilities.filter((c) => c !== CAPABILITY_LISTS_CAPABILITY),
    );
    assert.deepEqual(toCurrent, TEAM_CURRENT_CAPABILITIES);
    assert.ok(toReleased.every((capability) => CLASSIC_CAPABILITIES.has(capability)));
    assert.deepEqual(teamCapabilitiesForHost(8, null), toReleased, "An unknown host must get the classic list.");
    return { toCurrent: toCurrent.length, toReleased: toReleased.length };
  });

  await step("the host honours a long list with the capability and ignores it without", async () => {
    const header = wide.join(",").length;
    assert.ok(wide.length > CLASSIC_CAPABILITY_LIMIT && header > CLASSIC_CAPABILITY_HEADER_LIMIT);
    // The fleet answers only a client that lists `workspace-fleet-v1`; an ignored list lists nothing.
    const fleet = (capabilities: readonly string[]) =>
      call("POST", WORKSPACE_FLEET_ROUTES.fleet, { token: owner.token, body: {}, capabilities });
    const honoured = await fleet(wide);
    const ignored = await fleet(classic);
    assert.equal(honoured.status, 200, `The long list was not honoured: ${JSON.stringify(honoured.body)}.`);
    assert.equal(ignored.status, 400, "A long list without the capability was honoured.");
    return { entries: wide.length, headerCharacters: header, honoured: honoured.status, ignored: ignored.status };
  });

  e2e.report.passed = e2e.report.steps.every((entry) => entry.passed);
} finally {
  await e2e.finish();
}
