import { isString } from "@openbot/contracts/runtime-values";
import { createFileRoute } from "@tanstack/solid-router";
import { Effect } from "effect";
import { sha256 } from "../../../../server/crypto";
import { runApiResponse } from "../../../../server/effect-runtime";
import { readJsonObject } from "../../../../server/json-body";
import { sessionClientInstance } from "../../../../server/remote-session-membership";
import {
  apiError,
  bearerToken,
  json,
  remoteControlPlaneErrorResponse,
  requestInteractiveUser,
  requestRemoteControlPlane,
  requestRemoteSignalUrl,
} from "../../../../server/request-auth";

export const Route = createFileRoute("/v2/remote/sessions/")({
  server: {
    handlers: {
      POST: ({ request }) =>
        runApiResponse(
          Effect.gen(function* () {
            const token = bearerToken(request);
            if (!token) return apiError(401, "unauthorized", "Sign in is required.");
            const user = yield* requestInteractiveUser(request);
            if (!user) return apiError(401, "unauthorized", "Sign in is required.");
            const body = yield* readJsonObject(request);
            if (!isString(body.hostId)) return apiError(400, "invalid_remote_request", "The host ID is invalid.");
            const clientInstance = sessionClientInstance(body);
            if (clientInstance === undefined)
              return apiError(400, "invalid_remote_request", "The client instance ID is invalid.");
            const tokenHash = yield* sha256(token);
            const remote = requestRemoteControlPlane();
            const session = yield* remote.startSession(user.id, body.hostId, tokenHash, clientInstance);
            // A client that sends its key gets the ticket in the same answer (see `browser-api.ts`).
            if (!isString(body.clientPublicKey)) return json(session, 201);
            const ticket = yield* remote.issueSessionTicket(user.id, session.sessionId, body.clientPublicKey);
            return json({ ...session, bootstrap: { ...ticket, signalUrl: requestRemoteSignalUrl() } }, 201);
          }),
          remoteControlPlaneErrorResponse,
        ),
    },
  },
});
