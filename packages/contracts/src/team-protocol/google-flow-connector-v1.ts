// Optional google-flow-connector-v1 wire contract.
//
// The host runs gflow-cli for Google Flow (Veo video, Nano Banana pictures) with the owner's Google
// account. An owner or admin reads the status; only the owner signs in, renews, signs out or changes the
// optional settings (the host checks the role on every route that changes something).
//
// `signIn` opens Flow's page in a private tab of the host's browser and answers at once; the client
// shows that tab with `browser-view` (`signInTabId`) and reads `status` until the state changes. The
// host keeps the session in gflow's Chrome profile, which no agent and no route reaches: no answer
// carries a cookie, a session file or a key value. `saveKeys` carries the optional Gemini voice key and
// transcription settings to the host once; an absent field keeps its value and an empty one removes it.
//
// `state` is text, so a later host state does not break an older client.
import { adminRoute, boolean, count, empty, fields, nullable, type OptionalRouteCodec, string } from "./admin-wire";

export const GOOGLE_FLOW_CONNECTOR_CAPABILITY = "google-flow-connector-v1";

export const GOOGLE_FLOW_CONNECTOR_ROUTES = {
  status: "/v1/admin/connectors/google-flow/status",
  refresh: "/v1/admin/connectors/google-flow/refresh",
  signIn: "/v1/admin/connectors/google-flow/sign-in",
  cancelSignIn: "/v1/admin/connectors/google-flow/cancel-sign-in",
  renew: "/v1/admin/connectors/google-flow/renew",
  signOut: "/v1/admin/connectors/google-flow/sign-out",
  saveKeys: "/v1/admin/connectors/google-flow/save-keys",
} as const;

const status = fields({
  state: string(64),
  account: nullable(string(320)),
  credits: nullable(count),
  signInTabId: nullable(string(128)),
  error: nullable(string(2_000)),
  keys: fields({
    geminiTts: boolean,
    transcribeUrl: nullable(string(2_048)),
    transcribeKey: boolean,
    transcribeModel: nullable(string(512)),
  }),
  canManage: boolean,
});

const keysInput = fields(
  {},
  {
    geminiTts: string(512),
    transcribeUrl: string(2_048),
    transcribeKey: string(512),
    transcribeModel: string(512),
  },
);

export const GOOGLE_FLOW_CONNECTOR_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [GOOGLE_FLOW_CONNECTOR_ROUTES.status, adminRoute(empty, status)],
  [GOOGLE_FLOW_CONNECTOR_ROUTES.refresh, adminRoute(empty, status)],
  [GOOGLE_FLOW_CONNECTOR_ROUTES.signIn, adminRoute(empty, status)],
  [GOOGLE_FLOW_CONNECTOR_ROUTES.cancelSignIn, adminRoute(empty, status)],
  [GOOGLE_FLOW_CONNECTOR_ROUTES.renew, adminRoute(empty, status)],
  [GOOGLE_FLOW_CONNECTOR_ROUTES.signOut, adminRoute(empty, status)],
  [GOOGLE_FLOW_CONNECTOR_ROUTES.saveKeys, adminRoute(keysInput, status)],
]);
