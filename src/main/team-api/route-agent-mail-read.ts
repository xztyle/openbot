import { isNumber, isString } from "@openbot/contracts/runtime-values";
import {
  AGENT_MAIL_READ_CAPABILITY,
  AGENT_MAIL_READ_ROUTES,
} from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import { sourceText } from "@openbot/i18n/source";
import type { AgentMail } from "../agent-mail/agent-mail";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(AGENT_MAIL_READ_ROUTES));

/**
 * The read-only look at the agents' mail (`agent-mail-read-v1.ts`, under `fork-host-v1`). Only the owner
 * and the admins, and only for mailboxes of agents the caller can see: any other answers as a missing
 * mailbox. Nothing here marks a thread read, and no body or answer is logged.
 */
export async function routeAgentMailRead(
  context: TeamApiRequestContext,
  mail: AgentMail | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json, member, agentLevel } = context;
  if (method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  if (!mail || !capabilities.has(AGENT_MAIL_READ_CAPABILITY))
    throw new HttpError(404, sourceText("error.team.routeNotFound"));
  requireAdmin(member);
  // `readJson` has already run the body through the agent-mail-read wire codec.
  const body = await readJson(request);
  const visible = (agentId: string): boolean => agentLevel(agentId) !== "none";
  const missing = () => new HttpError(404, sourceText("error.team.routeNotFound"));
  if (url.pathname === AGENT_MAIL_READ_ROUTES.list) {
    if (!isString(body.mailboxId)) throw new HttpError(400, sourceText("error.team.requestFailed"));
    const answer = mail.viewThreads(
      {
        mailboxId: body.mailboxId,
        ...(isString(body.query) ? { query: body.query } : {}),
        ...(isNumber(body.limit) ? { limit: body.limit } : {}),
      },
      visible,
    );
    if (!answer) throw missing();
    return json(200, answer);
  }
  if (!isString(body.threadId)) throw new HttpError(400, sourceText("error.team.requestFailed"));
  const answer = mail.viewThread(body.threadId, visible);
  if (!answer) throw missing();
  return json(200, answer);
}
