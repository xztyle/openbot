import { isBoolean, isDynamicRecord, isNumber, isString } from "./runtime-values";

/**
 * Google Flow (Veo video, Nano Banana pictures) on a server, through gflow-cli and the owner's Google
 * account (`google-flow-connector-v1`). Only the status crosses to a client: never a cookie, a session
 * file or a key value. The owner signs in on a private page of the host's browser, which the client
 * shows through its live view (`signInTabId`).
 */
export interface GoogleFlowConnectorStatus {
  /**
   * `unavailable` (gflow is not installed on the host), `not-connected`, `checking`, `signing-in`,
   * `saving` (the sign-in is being handed to gflow), `connected`, `expired`, or `error`. A client shows
   * a state that it does not know as not connected.
   */
  state: string;
  /** The Google account, once Flow confirmed the session. */
  account: string | null;
  /** The Flow credit balance, when it was read. */
  credits: number | null;
  /** The host's private tab with the sign-in page while the owner signs in. */
  signInTabId: string | null;
  /** The last failure, as a plain sentence. */
  error: string | null;
  /** Which optional settings are saved. Key values never leave the host. */
  keys: GoogleFlowConnectorKeys;
  /** Whether this account may change the connection: only the owner. */
  canManage: boolean;
}

export interface GoogleFlowConnectorKeys {
  /** Whether the Gemini voice key (`GFLOW_CLI_GEMINI_TTS_API_KEY`) is saved. */
  geminiTts: boolean;
  /** The transcription service address (`GFLOW_CLI_LLM_BASE_URL`), which is not a secret. */
  transcribeUrl: string | null;
  /** Whether the transcription key (`GFLOW_CLI_LLM_API_KEY`) is saved. */
  transcribeKey: boolean;
  /** The transcription model (`GFLOW_CLI_TRANSCRIBE_MODEL`), which is not a secret. */
  transcribeModel: string | null;
}

/**
 * A change of the optional settings. A field that is absent keeps its value; an empty text removes it.
 * The values go to the host once and are kept in its vault as shared keys that only the host reads.
 */
export interface GoogleFlowConnectorKeysInput {
  geminiTts?: string;
  transcribeUrl?: string;
  transcribeKey?: string;
  transcribeModel?: string;
}

export const GOOGLE_FLOW_CONNECTOR_KEY_LIMIT = 512;
export const GOOGLE_FLOW_CONNECTOR_URL_LIMIT = 2_048;

export const UNAVAILABLE_GOOGLE_FLOW_CONNECTOR: GoogleFlowConnectorStatus = {
  state: "unavailable",
  account: null,
  credits: null,
  signInTabId: null,
  error: null,
  keys: { geminiTts: false, transcribeUrl: null, transcribeKey: false, transcribeModel: null },
  canManage: false,
};

const nullableString = (value: unknown): value is string | null => value === null || isString(value);

/** A status that a host sent. Throws for a value that is not one. */
export function decodeGoogleFlowConnectorStatus(value: unknown): GoogleFlowConnectorStatus {
  if (
    !isDynamicRecord(value) ||
    !isString(value.state) ||
    !nullableString(value.account) ||
    !(value.credits === null || isNumber(value.credits)) ||
    !nullableString(value.signInTabId) ||
    !nullableString(value.error) ||
    !isBoolean(value.canManage) ||
    !isDynamicRecord(value.keys) ||
    !isBoolean(value.keys.geminiTts) ||
    !nullableString(value.keys.transcribeUrl) ||
    !isBoolean(value.keys.transcribeKey) ||
    !nullableString(value.keys.transcribeModel)
  )
    throw new Error("Invalid Google Flow connector response.");
  return {
    state: value.state,
    account: value.account,
    credits: value.credits,
    signInTabId: value.signInTabId,
    error: value.error,
    keys: {
      geminiTts: value.keys.geminiTts,
      transcribeUrl: value.keys.transcribeUrl,
      transcribeKey: value.keys.transcribeKey,
      transcribeModel: value.keys.transcribeModel,
    },
    canManage: value.canManage,
  };
}
