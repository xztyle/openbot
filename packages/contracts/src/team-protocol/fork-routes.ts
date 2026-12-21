import { isDynamicRecord } from "../runtime-values";
import { AGENT_EFFICIENCY_ROUTES } from "./agent-efficiency-v1";
import { AGENT_LEARNING_ROUTES } from "./agent-learning-v1";
import { AGENT_MAIL_READ_ROUTES } from "./agent-mail-read-v1";
import { AGENT_MAILBOXES_ROUTES } from "./agent-mailboxes-v1";
import { CONNECTOR_ACCESS_ROUTES } from "./connector-access-v1";
import { GUARDRAILS_ROUTES } from "./guardrails-v1";
import { HANDS_FREE_ROUTES } from "./hands-free-v1";
import { MEDIA_ALLOWANCE_ROUTES } from "./media-allowance-v1";
import { NOTIFICATION_MODES_ROUTES } from "./notification-modes-v1";
import { OWNER_AWAY_ROUTES } from "./owner-away-v1";
import { PORTFOLIO_ROUTES } from "./portfolio-v1";
import { TRUST_CONTROL_ROUTES } from "./trust-control-v1";
import { UNTRUSTED_AGENTS_ROUTES } from "./untrusted-agents-v1";
import { decodeTeamProtocolV2Json, type TeamProtocolV2Json } from "./v2";
import { WALLETS_ROUTES } from "./wallets-v1";

/**
 * The owner routes of a fork host that the desktop sends through main to a joined server: sleep,
 * reviews and playbooks, learning, the decision queue and knowledge, the portfolio, trust, the
 * guardrails, the owner's quiet hours and focus, the MCP access links and webhook senders, and the
 * agents' mailboxes. The browser client sends them itself. Each is a POST, and the host checks the role.
 */
export const FORK_OWNER_ROUTES: ReadonlySet<string> = new Set<string>([
  ...Object.values(AGENT_EFFICIENCY_ROUTES),
  ...Object.values(AGENT_LEARNING_ROUTES),
  ...Object.values(PORTFOLIO_ROUTES),
  ...Object.values(TRUST_CONTROL_ROUTES),
  ...Object.values(GUARDRAILS_ROUTES),
  ...Object.values(OWNER_AWAY_ROUTES),
  ...Object.values(CONNECTOR_ACCESS_ROUTES),
  ...Object.values(AGENT_MAILBOXES_ROUTES),
  ...Object.values(AGENT_MAIL_READ_ROUTES),
  ...Object.values(UNTRUSTED_AGENTS_ROUTES),
  ...Object.values(MEDIA_ALLOWANCE_ROUTES),
  ...Object.values(HANDS_FREE_ROUTES),
  ...Object.values(NOTIFICATION_MODES_ROUTES),
  ...Object.values(WALLETS_ROUTES),
]);

/**
 * The routes that run a model before they answer (a review, a dream, a test suite, a draft, a reality
 * check): they get the browser client's long request limit, where the others get the usual one.
 */
export const FORK_LONG_ROUTES: ReadonlySet<string> = new Set<string>([
  AGENT_EFFICIENCY_ROUTES.runReview,
  AGENT_LEARNING_ROUTES.dream,
  PORTFOLIO_ROUTES.runSuite,
  PORTFOLIO_ROUTES.draftSuite,
  PORTFOLIO_ROUTES.runReality,
]);

/** The limit of a long route, as the browser client's peer has it for every request. */
export const FORK_LONG_ROUTE_TIMEOUT_MS = 10 * 60_000 + 30_000;

export interface ForkRouteRequest {
  path: string;
  body: TeamProtocolV2Json;
}

/** A request of the window for one of the routes above; any other path is refused. */
export function parseForkRouteRequest(value: unknown): ForkRouteRequest {
  if (!isDynamicRecord(value) || typeof value.path !== "string" || !FORK_OWNER_ROUTES.has(value.path))
    throw new Error("Invalid host route.");
  return { path: value.path, body: decodeTeamProtocolV2Json(value.body ?? {}) };
}
