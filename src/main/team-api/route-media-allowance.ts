import {
  decodeMediaAllowanceGet,
  decodeMediaAllowanceSave,
  MEDIA_ALLOWANCE_CAPABILITY,
  MEDIA_ALLOWANCE_ROUTES,
} from "@openbot/contracts/team-protocol/media-allowance-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(MEDIA_ALLOWANCE_ROUTES));

/**
 * The media allowance routes of this fork (`media-allowance-v1.ts`, under `fork-host-v1`): the owner
 * and the admins read an agent's standing permission for paid media; only the owner changes it
 * (approvals tier 2: money).
 */
export async function routeMediaAllowance(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "mediaAllowance" | "listAgents">,
): Promise<RouteOutcome> {
  const { url } = context;
  if (context.method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  requireAdmin(context.member);
  if (!context.capabilities.has(MEDIA_ALLOWANCE_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.workspaceUnsupported"));
  const body = await readJson(context.request);
  const known = (agentId: string) => agents.listAgents().some((agent) => agent.id === agentId);
  if (url.pathname === MEDIA_ALLOWANCE_ROUTES.get) {
    let agentId: string;
    try {
      agentId = decodeMediaAllowanceGet(body).agentId;
    } catch {
      throw new HttpError(400, "Invalid media allowance request.");
    }
    if (!known(agentId)) throw new HttpError(404, sourceText("error.team.routeNotFound"));
    return context.json(200, agents.mediaAllowance.view(agentId));
  }
  if (context.member.role !== "owner") throw new HttpError(403, sourceText("error.agent.mediaAllowanceOwnerOnly"));
  let settings: ReturnType<typeof decodeMediaAllowanceSave>["settings"];
  try {
    settings = decodeMediaAllowanceSave(body).settings;
  } catch {
    throw new HttpError(400, "Invalid media allowance settings.");
  }
  if (!known(settings.agentId)) throw new HttpError(404, sourceText("error.team.routeNotFound"));
  return context.json(200, agents.mediaAllowance.save(settings));
}
