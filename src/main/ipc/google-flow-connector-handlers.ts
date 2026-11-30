// Google Flow of this computer or of a joined server (`google-flow-connector-v1`). On this computer the
// user is its owner. A joined server checks the role itself: only its owner changes the connection.

import {
  decodeGoogleFlowConnectorStatus,
  GOOGLE_FLOW_CONNECTOR_KEY_LIMIT,
  GOOGLE_FLOW_CONNECTOR_URL_LIMIT,
  type GoogleFlowConnectorKeysInput,
} from "@openbot/contracts/ipc";
import type { TeamCurrentCapability } from "@openbot/contracts/team-protocol/current";
import {
  GOOGLE_FLOW_CONNECTOR_CAPABILITY,
  GOOGLE_FLOW_CONNECTOR_ROUTES,
} from "@openbot/contracts/team-protocol/google-flow-connector-v1";
import { sourceText } from "@openbot/i18n/source";
import { registerSecretValue } from "@openbot/logging";
import type { Effect } from "effect";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { GoogleFlowConnectorService } from "../google-flow-connector-service";
import type { ResponseDecoder } from "../remote-host-decoding";
import type { RemoteRequestInit } from "../remote-server-client";
import type { RemoteWorkflowError } from "../remote-service-effects";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { isObject } from "./validation";

export interface GoogleFlowConnectorIpcDependencies {
  googleFlowConnector: Pick<
    GoogleFlowConnectorService,
    "status" | "refresh" | "signIn" | "cancelSignIn" | "renew" | "signOut" | "saveKeys"
  >;
  remoteServers: {
    supportsCapability(serverId: string, capability: TeamCurrentCapability): boolean;
    request<T>(
      serverId: string,
      path: string,
      decoder: ResponseDecoder<T>,
      init?: RemoteRequestInit,
    ): Effect.Effect<T, RemoteWorkflowError>;
  };
}

/** The optional settings: an absent field keeps its value, an empty text removes it. */
export function decodeGoogleFlowKeysInput(value: unknown): GoogleFlowConnectorKeysInput {
  if (!isObject(value)) throw new Error("Invalid Google Flow settings.");
  const input: GoogleFlowConnectorKeysInput = {};
  const field = (name: keyof GoogleFlowConnectorKeysInput, limit: number) => {
    const raw = value[name];
    if (raw === undefined) return;
    if (typeof raw !== "string" || raw.length > limit) throw new Error("Invalid Google Flow settings.");
    input[name] = raw;
  };
  field("geminiTts", GOOGLE_FLOW_CONNECTOR_KEY_LIMIT);
  field("transcribeUrl", GOOGLE_FLOW_CONNECTOR_URL_LIMIT);
  field("transcribeKey", GOOGLE_FLOW_CONNECTOR_KEY_LIMIT);
  field("transcribeModel", GOOGLE_FLOW_CONNECTOR_KEY_LIMIT);
  if (input.geminiTts?.trim()) registerSecretValue(input.geminiTts.trim());
  if (input.transcribeKey?.trim()) registerSecretValue(input.transcribeKey.trim());
  return input;
}

const OWNER = { kind: "owner" as const };

export function googleFlowConnectorIpcHandlers({
  googleFlowConnector,
  remoteServers,
}: GoogleFlowConnectorIpcDependencies): Pick<IpcGroupHandlers, "googleFlowConnector"> {
  function post(serverId: string, path: string, body: GoogleFlowConnectorKeysInput = {}) {
    if (!remoteServers.supportsCapability(serverId, GOOGLE_FLOW_CONNECTOR_CAPABILITY))
      throw new Error(sourceText("error.team.connectorsUnsupported"));
    return runCauseEffect(
      remoteServers.request(serverId, path, decodeGoogleFlowConnectorStatus, { method: "POST", body: { ...body } }),
    );
  }
  return {
    googleFlowConnector: {
      status: scopedQueryHandler({
        local: () => googleFlowConnector.status(true),
        remote: (serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.status),
      }),
      refresh: scopedQueryHandler({
        local: () => runCauseEffect(googleFlowConnector.refresh(true)),
        remote: (serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.refresh),
      }),
      signIn: scopedQueryHandler({
        local: () => runCauseEffect(googleFlowConnector.signIn(true)),
        remote: (serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.signIn),
      }),
      cancelSignIn: scopedQueryHandler({
        local: () => runCauseEffect(googleFlowConnector.cancelSignIn(true)),
        remote: (serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.cancelSignIn),
      }),
      renew: scopedQueryHandler({
        local: () => runCauseEffect(googleFlowConnector.renew(true)),
        remote: (serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.renew),
      }),
      signOut: scopedQueryHandler({
        local: () => runCauseEffect(googleFlowConnector.signOut(true)),
        remote: (serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.signOut),
      }),
      saveKeys: scopedHandler(decodeGoogleFlowKeysInput, {
        local: (input) => runCauseEffect(googleFlowConnector.saveKeys(input, true, OWNER)),
        remote: (input, serverId) => post(serverId, GOOGLE_FLOW_CONNECTOR_ROUTES.saveKeys, input),
      }),
    },
  };
}
