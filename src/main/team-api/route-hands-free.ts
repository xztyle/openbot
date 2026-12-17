import {
  decodeHandsFreeGet,
  decodeHandsFreeSave,
  HANDS_FREE_CAPABILITY,
  HANDS_FREE_ROUTES,
} from "@openbot/contracts/team-protocol/hands-free-v1";
import { sourceText } from "@openbot/i18n/source";
import type { HandsFreeOwner } from "../hands-free-owner";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(HANDS_FREE_ROUTES));

/**
 * The Hands-free routes of this fork (`hands-free-v1.ts`, under `fork-host-v1`): the owner and the admins
 * read a space's privacy modes; only the owner changes them (approvals tier 2: security).
 */
export async function routeHandsFree(
  context: TeamApiRequestContext,
  handsFree: HandsFreeOwner | undefined,
  spaceExists: (spaceId: string) => boolean,
): Promise<RouteOutcome> {
  const { url } = context;
  if (context.method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  requireAdmin(context.member);
  if (!handsFree || !context.capabilities.has(HANDS_FREE_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.workspaceUnsupported"));
  const body = await readJson(context.request);
  const bad = (): never => {
    throw new HttpError(400, "Invalid Hands-free request.");
  };
  const known = (spaceId: string) => {
    if (!spaceExists(spaceId)) throw new HttpError(404, sourceText("error.team.routeNotFound"));
  };
  if (url.pathname === HANDS_FREE_ROUTES.get) {
    let spaceId = "";
    try {
      spaceId = decodeHandsFreeGet(body).spaceId;
    } catch {
      bad();
    }
    known(spaceId);
    return context.json(200, handsFree.view(spaceId));
  }
  if (context.member.role !== "owner") throw new HttpError(403, sourceText("error.space.handsFreeOwnerOnly"));
  let decoded: ReturnType<typeof decodeHandsFreeSave> | null = null;
  try {
    decoded = decodeHandsFreeSave(body);
  } catch {
    bad();
  }
  if (!decoded) return bad();
  known(decoded.settings.spaceId);
  return context.json(200, handsFree.save(decoded.settings, context.member.name ?? context.member.username));
}
