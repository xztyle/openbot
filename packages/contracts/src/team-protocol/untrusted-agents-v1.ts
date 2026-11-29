// Optional untrusted agents wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent. Both routes are for the owner
// and the admins (403 for any other member); only the owner saves:
//
// - `POST /v1/untrusted-agents/get` `{ agentId }` answers `{ settings, proposals, available }`: the
//   agent's trust mode, sheet and capabilities (`AgentTrustSettings` of `untrusted-agents.ts`; an
//   agent with no settings answers `mode: "trusted"`), its newest proposals (at most 50, newest first)
//   and whether the host can run untrusted agents. An unknown agent is a 404.
// - `POST /v1/untrusted-agents/save` `{ settings }` replaces the agent's settings and answers as `get`.
//   Any member other than the owner gets 403. Unknown values fall back to the safe defaults.
//
// A fork host built before these routes answers 404, so a client hides the section there. A present
// malformed value fails closed.

import { isIdentifier } from "../ipc-bounded-values";
import { isDynamicRecord } from "../runtime-values";
import {
  type AgentTrustSettings,
  decodeUntrustedAgentsView,
  normalizeAgentTrustSettings,
  type UntrustedAgentsView,
} from "../untrusted-agents";
import { adminRoute, type OptionalRouteCodec } from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";
import type { TeamProtocolV2Json } from "./v2";

export const UNTRUSTED_AGENTS_CAPABILITY = FORK_HOST_CAPABILITY;

export const UNTRUSTED_AGENTS_ROUTES = {
  get: "/v1/untrusted-agents/get",
  save: "/v1/untrusted-agents/save",
} as const;

/** Plain JSON of a value that is already JSON-shaped, with every other value refused. */
function protocolJson(value: unknown): TeamProtocolV2Json {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid untrusted agent value.");
    return value;
  }
  if (Array.isArray(value)) return value.map(protocolJson);
  if (isDynamicRecord(value)) {
    const record: { [key: string]: TeamProtocolV2Json } = {};
    for (const [key, entry] of Object.entries(value)) if (entry !== undefined) record[key] = protocolJson(entry);
    return record;
  }
  throw new Error("Invalid untrusted agent value.");
}

export function decodeUntrustedAgentsGet(value: unknown): { agentId: string } {
  if (!isDynamicRecord(value) || !isIdentifier(value.agentId)) throw new Error("Invalid untrusted agent request.");
  return { agentId: value.agentId };
}

export function decodeUntrustedAgentsSave(value: unknown): { settings: AgentTrustSettings } {
  const settings = isDynamicRecord(value) ? normalizeAgentTrustSettings(value.settings) : null;
  if (!settings) throw new Error("Invalid untrusted agent settings.");
  return { settings };
}

export function decodeUntrustedAgentsAnswer(value: unknown): UntrustedAgentsView {
  return decodeUntrustedAgentsView(value);
}

const answer = (value: unknown) => protocolJson(decodeUntrustedAgentsAnswer(value));

export const UNTRUSTED_AGENTS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [UNTRUSTED_AGENTS_ROUTES.get, adminRoute((value) => protocolJson(decodeUntrustedAgentsGet(value)), answer)],
  [UNTRUSTED_AGENTS_ROUTES.save, adminRoute((value) => protocolJson(decodeUntrustedAgentsSave(value)), answer)],
]);
