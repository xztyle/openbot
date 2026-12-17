import type { HandsFreeCardInput, HandsFreeSettings, HandsFreeView } from "@openbot/contracts/hands-free";
import { decodeHandsFreeView } from "@openbot/contracts/hands-free";
import { HANDS_FREE_ROUTES } from "@openbot/contracts/team-protocol/hands-free-v1";
import type { TeamApiRequest } from "./team-api-requests";

/**
 * The privacy calls of a space (`hands-free-v1`, under `fork-host-v1`). The web client, mobile and
 * desktop build them over the same request. Owners and admins read; only the owner changes anything.
 * A host built before the routes answers 404, and the screens hide the section there.
 */
export interface HandsFreeCalls {
  get(spaceId: string): Promise<HandsFreeView>;
  save(settings: HandsFreeSettings): Promise<HandsFreeView>;
  /** The card number and the security code go to the host's Vault only. */
  addCard(card: HandsFreeCardInput): Promise<HandsFreeView>;
  removeItem(spaceId: string, itemId: string): Promise<HandsFreeView>;
}

export function hostHandsFreeCalls(request: () => TeamApiRequest): HandsFreeCalls {
  return {
    get: (spaceId) => request()("POST", HANDS_FREE_ROUTES.get, decodeHandsFreeView, { spaceId }),
    save: (settings) =>
      request()("POST", HANDS_FREE_ROUTES.save, decodeHandsFreeView, {
        settings: JSON.parse(JSON.stringify(settings)),
      }),
    addCard: (card) =>
      request()("POST", HANDS_FREE_ROUTES.addCard, decodeHandsFreeView, { card: JSON.parse(JSON.stringify(card)) }),
    removeItem: (spaceId, itemId) =>
      request()("POST", HANDS_FREE_ROUTES.removeItem, decodeHandsFreeView, { spaceId, itemId }),
  };
}
