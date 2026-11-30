// Google Flow of the joined server in the browser client (`google-flow-connector-v1`). The optional
// keys go to the host once, in the save request; no answer carries them.

import { runTeamEffect } from "@openbot/team-client";
import { googleFlowConnectorRequest } from "@openbot/team-client/team-admin-requests";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { Effect } from "effect";
import type { GoogleFlowConnectorPort } from "../connectors/google-flow-connector-port";

/** `request` throws when no server is connected. */
export function webGoogleFlowConnectorPort(request: () => TeamApiRequest): GoogleFlowConnectorPort {
  const run = (
    route: Parameters<typeof googleFlowConnectorRequest>[1],
    body?: Parameters<typeof googleFlowConnectorRequest>[2],
  ) =>
    runTeamEffect(
      Effect.suspend(() => googleFlowConnectorRequest(request(), route, body)).pipe(
        Effect.mapError((error) => error.cause),
      ),
    );
  return {
    status: () => run("status"),
    refresh: () => run("refresh"),
    signIn: () => run("signIn"),
    cancelSignIn: () => run("cancelSignIn"),
    renew: () => run("renew"),
    signOut: () => run("signOut"),
    saveKeys: (input) => run("saveKeys", input),
  };
}
