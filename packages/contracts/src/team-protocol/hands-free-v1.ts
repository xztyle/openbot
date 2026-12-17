// Optional Hands-free wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent. The routes are for the owner
// and the admins (403 for any other member); only the owner changes anything:
//
// - `POST /v1/hands-free/get` `{ spaceId }` answers a `HandsFreeView` (`hands-free.ts`): the space's
//   two modes and its top agent's name. A space with no settings answers neither mode on. Unknown space: 404.
// - `POST /v1/hands-free/save` `{ settings }` replaces the space's modes and answers as `get`.
//
// What a separate space may use is not decided here: the Vault is the one place that scopes items to
// spaces (`secret-vault` calls and `VaultSaveInput.spaceId`). Routes `add-card` and `remove-item` were
// dropped before any release: this contract is new and lives only on the owner's private host.
//
// A fork host built before these routes answers 404, so a client hides the section there.

import { decodeHandsFreeView, type HandsFreeSettings, normalizeHandsFreeSettings } from "../hands-free";
import { isIdentifier } from "../ipc-bounded-values";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, type OptionalRouteCodec } from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";
import { decodeTeamProtocolV2Json, type TeamProtocolV2Json } from "./v2";

export const HANDS_FREE_CAPABILITY = FORK_HOST_CAPABILITY;

export const HANDS_FREE_ROUTES = {
  get: "/v1/hands-free/get",
  save: "/v1/hands-free/save",
} as const;

export function decodeHandsFreeGet(value: unknown): { spaceId: string } {
  if (!isDynamicRecord(value) || !isIdentifier(value.spaceId)) throw new Error("Invalid Hands-free request.");
  return { spaceId: value.spaceId };
}

export function decodeHandsFreeSave(value: unknown): { settings: HandsFreeSettings } {
  const settings = isDynamicRecord(value) ? normalizeHandsFreeSettings(value.settings) : null;
  if (!settings) throw new Error("Invalid Hands-free settings.");
  return { settings };
}

/** Plain JSON of a value that is already JSON-shaped. */
function json(value: unknown): TeamProtocolV2Json {
  return decodeTeamProtocolV2Json(JSON.parse(JSON.stringify(value)));
}
const answer = (value: unknown): TeamProtocolV2Json => json(decodeHandsFreeView(value));

export const HANDS_FREE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [HANDS_FREE_ROUTES.get, adminRoute((value) => json(decodeHandsFreeGet(value)), answer)],
  [HANDS_FREE_ROUTES.save, adminRoute((value) => json(decodeHandsFreeSave(value)), answer)],
]);
