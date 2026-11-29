import {
  decodeUntrustedAgentsGet,
  decodeUntrustedAgentsSave,
  UNTRUSTED_AGENTS_CAPABILITY,
  UNTRUSTED_AGENTS_ROUTES,
} from "@openbot/contracts/team-protocol/untrusted-agents-v1";
import { sourceText } from "@openbot/i18n/source";
import { UntrustedRefused } from "../../backend/untrusted/untrusted-agents";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(UNTRUSTED_AGENTS_ROUTES));

/** A refusal of the engine as the error the owner reads. */
function refusal(error: unknown): never {
  if (error instanceof UntrustedRefused) {
    if (error.message === "unknown-agent") throw new HttpError(404, sourceText("error.team.routeNotFound"));
    if (error.message === "approver-in-use") throw new HttpError(400, sourceText("error.agent.untrustedApproverInUse"));
    throw new HttpError(400, sourceText("error.agent.untrustedApprover"));
  }
  throw error;
}

/**
 * The untrusted agents routes of this fork (`untrusted-agents-v1.ts`, under `fork-host-v1`): the owner
 * and the admins read an agent's trust settings; only the owner changes them (approvals tier 2:
 * security). The engine is `src/backend/untrusted/untrusted-agents.ts`.
 */
export async function routeUntrustedAgents(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "untrusted" | "saveUntrusted">,
): Promise<RouteOutcome> {
  const { url } = context;
  if (context.method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  requireAdmin(context.member);
  if (!context.capabilities.has(UNTRUSTED_AGENTS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.workspaceUnsupported"));
  const body = await readJson(context.request);
  if (url.pathname === UNTRUSTED_AGENTS_ROUTES.get) {
    let agentId: string;
    try {
      agentId = decodeUntrustedAgentsGet(body).agentId;
    } catch {
      throw new HttpError(400, "Invalid untrusted agent request.");
    }
    try {
      return context.json(200, agents.untrusted.view(agentId));
    } catch (error) {
      return refusal(error);
    }
  }
  if (context.member.role !== "owner") throw new HttpError(403, sourceText("error.agent.untrustedOwnerOnly"));
  let settings: ReturnType<typeof decodeUntrustedAgentsSave>["settings"];
  try {
    settings = decodeUntrustedAgentsSave(body).settings;
  } catch {
    throw new HttpError(400, "Invalid untrusted agent settings.");
  }
  try {
    return context.json(200, await agents.saveUntrusted(settings, context.member.name ?? context.member.username));
  } catch (error) {
    return refusal(error);
  }
}
