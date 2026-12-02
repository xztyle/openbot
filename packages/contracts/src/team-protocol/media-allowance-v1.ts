// Optional media allowance wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent. Both routes are for the owner
// and the admins (403 for any other member); only the owner saves:
//
// - `POST /v1/media-allowance/get` `{ agentId }` answers `{ settings, usage }`: the agent's standing
//   permission to make paid media with no card (`MediaAllowanceSettings` of `media-allowance.ts`; an
//   agent with none answers `enabled: false`) and what it used inside the windows now.
// - `POST /v1/media-allowance/save` `{ settings }` replaces the agent's settings and answers as `get`.
//   Any member other than the owner gets 403. Unknown values fall back to the defaults.
//
// A fork host built before these routes answers 404, so a client hides the section there.

import { isIdentifier } from "../ipc-bounded-values";
import { decodeMediaAllowanceView, type MediaAllowanceSettings, normalizeMediaAllowance } from "../media-allowance";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, type OptionalRouteCodec } from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";
import type { TeamProtocolV2Json } from "./v2";

export const MEDIA_ALLOWANCE_CAPABILITY = FORK_HOST_CAPABILITY;

export const MEDIA_ALLOWANCE_ROUTES = {
  get: "/v1/media-allowance/get",
  save: "/v1/media-allowance/save",
} as const;

export function decodeMediaAllowanceGet(value: unknown): { agentId: string } {
  if (!isDynamicRecord(value) || !isIdentifier(value.agentId)) throw new Error("Invalid media allowance request.");
  return { agentId: value.agentId };
}

export function decodeMediaAllowanceSave(value: unknown): { settings: MediaAllowanceSettings } {
  const settings = isDynamicRecord(value) ? normalizeMediaAllowance(value.settings) : null;
  if (!settings) throw new Error("Invalid media allowance settings.");
  return { settings };
}

const settingsJson = (settings: MediaAllowanceSettings): TeamProtocolV2Json => ({
  agentId: settings.agentId,
  enabled: settings.enabled,
  flowCreditsPerDay: settings.flowCreditsPerDay,
  minimaxWeeklyPercent: settings.minimaxWeeklyPercent,
});
const getRequest = (value: unknown): TeamProtocolV2Json => ({ agentId: decodeMediaAllowanceGet(value).agentId });
const saveRequest = (value: unknown): TeamProtocolV2Json => ({
  settings: settingsJson(decodeMediaAllowanceSave(value).settings),
});
const answer = (value: unknown): TeamProtocolV2Json => {
  const view = decodeMediaAllowanceView(value);
  return {
    settings: settingsJson(view.settings),
    usage: { flowCredits: view.usage.flowCredits, minimaxPercent: view.usage.minimaxPercent },
  };
};

export const MEDIA_ALLOWANCE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [MEDIA_ALLOWANCE_ROUTES.get, adminRoute(getRequest, answer)],
  [MEDIA_ALLOWANCE_ROUTES.save, adminRoute(saveRequest, answer)],
]);
