import { isMobileConnectDevelopmentHost } from "@openbot/contracts/mobile-connect";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { directTransportUrl } from "@openbot/contracts/team-protocol/direct-transport-v1";
import { createFileRoute } from "@tanstack/solid-router";
import { Effect } from "effect";
import { runApiResponse } from "../../../../../server/effect-runtime";
import { readJsonObject } from "../../../../../server/json-body";
import {
  apiError,
  json,
  remoteControlPlaneErrorResponse,
  requestRemoteControlPlane,
  requestRemoteSignalUrl,
} from "../../../../../server/request-auth";

export const Route = createFileRoute("/v2/remote/hosts/$hostId/ticket")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        runApiResponse(
          Effect.gen(function* () {
            const body = yield* readJsonObject(request);
            if (!isString(body.machineToken))
              return apiError(400, "invalid_remote_request", "The host credential is invalid.");
            const direct = decodeHostDirectTransport(body.direct);
            if (direct === "invalid")
              return apiError(400, "invalid_remote_request", "The direct transport address is invalid.");
            return json({
              ...(yield* requestRemoteControlPlane().issueHostTicket(params.hostId, body.machineToken, direct)),
              signalUrl: requestRemoteSignalUrl(),
            });
          }),
          remoteControlPlaneErrorResponse,
        ),
    },
  },
});

/** `undefined`: the host did not say (an older host). `null`: it has no direct transport now. */
function decodeHostDirectTransport(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isDynamicRecord(value) || typeof value.directOnly !== "boolean") return "invalid" as const;
  const url = directTransportUrl(value.url, isMobileConnectDevelopmentHost);
  return url ? { url, directOnly: value.directOnly } : ("invalid" as const);
}
