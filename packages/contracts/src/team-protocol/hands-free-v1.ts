// Optional Hands-free wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent. The routes are for the owner
// and the admins (403 for any other member); only the owner changes anything:
//
// - `POST /v1/hands-free/get` `{ spaceId }` answers a `HandsFreeView` (`hands-free.ts`): the space's
//   privacy settings, its top agent's name, the connections and shared keys the owner could list, and
//   what the Vault holds for the space. A space with no settings answers neither mode on. Unknown space: 404.
// - `POST /v1/hands-free/save` `{ settings }` replaces the space's settings and answers as `get`.
// - `POST /v1/hands-free/add-card` `{ card }` keeps a payment card for the space (the number and the
//   security code go to the Vault of the host, never to an agent) and answers as `get`.
// - `POST /v1/hands-free/remove-item` `{ spaceId, itemId }` removes one item of the space's Vault
//   and answers as `get`.
//
// A fork host built before these routes answers 404, so a client hides the section there.

import {
  decodeHandsFreeView,
  type HandsFreeCardInput,
  type HandsFreeSettings,
  normalizeHandsFreeCard,
  normalizeHandsFreeSettings,
} from "../hands-free";
import { isIdentifier } from "../ipc-bounded-values";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, type OptionalRouteCodec } from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";
import { decodeTeamProtocolV2Json, type TeamProtocolV2Json } from "./v2";

export const HANDS_FREE_CAPABILITY = FORK_HOST_CAPABILITY;

export const HANDS_FREE_ROUTES = {
  get: "/v1/hands-free/get",
  save: "/v1/hands-free/save",
  addCard: "/v1/hands-free/add-card",
  removeItem: "/v1/hands-free/remove-item",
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

export function decodeHandsFreeAddCard(value: unknown): { card: HandsFreeCardInput } {
  const card = isDynamicRecord(value) ? normalizeHandsFreeCard(value.card) : null;
  if (!card) throw new Error("Invalid card.");
  return { card };
}

export function decodeHandsFreeRemoveItem(value: unknown): { spaceId: string; itemId: string } {
  if (!isDynamicRecord(value) || !isIdentifier(value.spaceId) || !isIdentifier(value.itemId))
    throw new Error("Invalid Hands-free request.");
  return { spaceId: value.spaceId, itemId: value.itemId };
}

/** Plain JSON of a value that is already JSON-shaped. */
function json(value: unknown): TeamProtocolV2Json {
  return decodeTeamProtocolV2Json(JSON.parse(JSON.stringify(value)));
}
const answer = (value: unknown): TeamProtocolV2Json => json(decodeHandsFreeView(value));

export const HANDS_FREE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [HANDS_FREE_ROUTES.get, adminRoute((value) => json(decodeHandsFreeGet(value)), answer)],
  [HANDS_FREE_ROUTES.save, adminRoute((value) => json(decodeHandsFreeSave(value)), answer)],
  [HANDS_FREE_ROUTES.addCard, adminRoute((value) => json(decodeHandsFreeAddCard(value)), answer)],
  [HANDS_FREE_ROUTES.removeItem, adminRoute((value) => json(decodeHandsFreeRemoveItem(value)), answer)],
]);
