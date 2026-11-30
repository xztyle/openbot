import {
  GOOGLE_FLOW_CONNECTOR_CAPABILITY,
  GOOGLE_FLOW_CONNECTOR_ROUTES,
} from "@openbot/contracts/team-protocol/google-flow-connector-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import { decodeGoogleFlowKeysInput } from "../ipc/google-flow-connector-handlers";
import type { TeamApiGoogleFlowConnector } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(GOOGLE_FLOW_CONNECTOR_ROUTES));

/**
 * Google Flow on this host (`google-flow-connector-v1`). An owner or admin reads the status; only the
 * owner signs in, renews, signs out or changes the optional settings, because the connection spends
 * the owner's own Google account. No answer carries a cookie, a session file or a key value.
 */
export async function routeGoogleFlowConnector(
  context: TeamApiRequestContext,
  connector: TeamApiGoogleFlowConnector | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  if (!connector || !capabilities.has(GOOGLE_FLOW_CONNECTOR_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.connectorsUnsupported"));
  requireAdmin(member);
  const owner = member.role === "owner";
  // `readJson` has already run the body through the `google-flow-connector-v1` codec.
  const body = await readJson(request);
  const changes =
    url.pathname !== GOOGLE_FLOW_CONNECTOR_ROUTES.status && url.pathname !== GOOGLE_FLOW_CONNECTOR_ROUTES.refresh;
  if (changes && !owner) throw new HttpError(403, sourceText("error.connector.googleFlowOwnerOnly"));
  switch (url.pathname) {
    case GOOGLE_FLOW_CONNECTOR_ROUTES.refresh:
      return json(200, await runCauseEffect(connector.refresh(owner)));
    case GOOGLE_FLOW_CONNECTOR_ROUTES.signIn:
      return json(200, await runCauseEffect(connector.signIn(owner)));
    case GOOGLE_FLOW_CONNECTOR_ROUTES.cancelSignIn:
      return json(200, await runCauseEffect(connector.cancelSignIn(owner)));
    case GOOGLE_FLOW_CONNECTOR_ROUTES.renew:
      return json(200, await runCauseEffect(connector.renew(owner)));
    case GOOGLE_FLOW_CONNECTOR_ROUTES.signOut:
      return json(200, await runCauseEffect(connector.signOut(owner)));
    case GOOGLE_FLOW_CONNECTOR_ROUTES.saveKeys:
      return json(
        200,
        await runCauseEffect(
          connector.saveKeys(decodeGoogleFlowKeysInput(body), owner, {
            kind: "owner",
            id: member.id,
            ...(member.name ? { name: member.name } : {}),
          }),
        ),
      );
    default:
      return json(200, connector.status(owner));
  }
}
