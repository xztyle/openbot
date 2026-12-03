// The direct transport, version 1: one WebSocket from a client to a host that has a public address,
// in place of Signal, ICE, DTLS and four SCTP data channels. It carries the same Team protocol v2
// frames on the same four logical channels (`rpc`, `events`, `files`, `desktop`), with the same
// meaning: this file adds a transport, not a new wire meaning for any frame.
//
// The TLS of the WebSocket ends at a proxy (Cloudflare, nginx), so the transport has its own
// end-to-end layer, as DTLS is for WebRTC:
//
// 1. Host -> client, text: `{"v":1,"type":"key","key":<X25519 public key, base64url>}`, on open.
// 2. Client -> host, text: `{"v":1,"type":"hello","key":<X25519 public key>,"ticket":<ticket>}`.
//    The host checks the ticket (the account service's keys, as for Signal). A refusal is the text
//    `{"v":1,"type":"refused","code":...}` and a close with a 44xx code.
// 3. Both ends derive one key for each direction from the X25519 secret with HKDF-SHA256, and every
//    later message is binary: ChaCha20-Poly1305 over `[channel][kind][payload]`, with a nonce that
//    counts the messages of its direction from 0. A message that does not decrypt closes the socket.
// 4. The Team protocol v2 authentication runs on the `rpc` channel as on WebRTC. The two
//    fingerprints of its transcript name the two X25519 keys (`directFingerprint`), so the
//    signatures bind the authentication to this end-to-end layer, as the DTLS fingerprints bind it
//    to the WebRTC connection. A proxy that put its own keys in the exchange gets a transcript that
//    neither signature matches.
// 5. A ticket lives 3 minutes, and Signal ends a revoked session at once. The client proves its
//    session again with a new ticket (`reauth`) every `DIRECT_REAUTH_INTERVAL_MS`; the host closes a
//    connection that did not within `DIRECT_REAUTH_DEADLINE_MS`. The account service gives no ticket
//    to a revoked session, membership or account session.
//
// Guards rather than a schema library: this is in the graph of a Worker, an Expo app and Electron.

import { isDynamicRecord, isString } from "../runtime-values";

/** The WebSocket subprotocol. A host refuses a socket that does not offer it. */
export const DIRECT_TRANSPORT_PROTOCOL = "openbot-direct.v1";
export const DIRECT_TRANSPORT_VERSION = 1;

/** The logical channels, with the number that names each one in a message. `control` is transport-only. */
export const DIRECT_CHANNELS = { rpc: 0, events: 1, files: 2, desktop: 3, control: 15 } as const;
export type DirectChannel = keyof typeof DIRECT_CHANNELS;
const DIRECT_CHANNEL_NAMES: readonly DirectChannel[] = ["rpc", "events", "files", "desktop", "control"];
export const DIRECT_PAYLOAD_TEXT = 0;
export const DIRECT_PAYLOAD_BINARY = 1;

/** The largest plaintext of one message: a JSON frame of 2 MB, its header and a margin. */
export const DIRECT_MAX_MESSAGE_BYTES = 3 * 1024 * 1024;
/** The time a host waits for the `hello` after its `key`. A client can open the socket before its ticket exists. */
export const DIRECT_HELLO_TIMEOUT_MS = 20_000;
export const DIRECT_REAUTH_INTERVAL_MS = 2 * 60_000;
export const DIRECT_REAUTH_DEADLINE_MS = 5 * 60_000;

/** Close codes. The client reads them to tell a refused ticket from a lost path. */
export const DIRECT_CLOSE = {
  /** The ticket is invalid or expired, or a later `reauth` failed or did not come. */
  authentication: 4401,
  /** The ticket names another host. */
  wrongHost: 4403,
  /** A message did not decrypt or decode. */
  protocol: 4400,
  /** The host does not take direct connections now. */
  unavailable: 4503,
  /** The session ended on the host, such as a revoked device. */
  revoked: 4410,
} as const;

export const DIRECT_HKDF_INFO_CLIENT_TO_HOST = "openbot-direct-v1 client->host";
export const DIRECT_HKDF_INFO_HOST_TO_CLIENT = "openbot-direct-v1 host->client";
export const DIRECT_HKDF_SALT_LABEL = "openbot-direct-v1";

export type DirectHandshakeMessage =
  | { v: 1; type: "key"; key: string }
  | { v: 1; type: "hello"; key: string; ticket: string }
  | { v: 1; type: "refused"; code: DirectRefusalCode };

export type DirectRefusalCode = "authentication_required" | "wrong_host" | "unavailable" | "protocol_error";

export type DirectControlMessage =
  | { type: "reauth"; ticket: string; signature: string }
  | { type: "reauth-ok" }
  | { type: "reauth-refused" };

const KEY = /^[A-Za-z0-9_-]{43}$/u;
const REFUSALS: readonly DirectRefusalCode[] = [
  "authentication_required",
  "wrong_host",
  "unavailable",
  "protocol_error",
];

/** Null for a message that is not a handshake message of this version. */
export function decodeDirectHandshake(text: string): DirectHandshakeMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isDynamicRecord(value) || value.v !== DIRECT_TRANSPORT_VERSION) return null;
  if (value.type === "key" && isString(value.key) && KEY.test(value.key)) return { v: 1, type: "key", key: value.key };
  if (
    value.type === "hello" &&
    isString(value.key) &&
    KEY.test(value.key) &&
    isString(value.ticket) &&
    value.ticket.length > 0 &&
    value.ticket.length <= 8_192
  )
    return { v: 1, type: "hello", key: value.key, ticket: value.ticket };
  const code = value.type === "refused" ? REFUSALS.find((refusal) => refusal === value.code) : undefined;
  return code ? { v: 1, type: "refused", code } : null;
}

export function decodeDirectControl(text: string): DirectControlMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isDynamicRecord(value)) return null;
  if (
    value.type === "reauth" &&
    isString(value.ticket) &&
    value.ticket.length <= 8_192 &&
    isString(value.signature) &&
    value.signature.length <= 256
  )
    return { type: "reauth", ticket: value.ticket, signature: value.signature };
  if (value.type === "reauth-ok") return { type: "reauth-ok" };
  if (value.type === "reauth-refused") return { type: "reauth-refused" };
  return null;
}

/** The fingerprint of one X25519 key in the Team protocol v2 authentication transcript. */
export function directFingerprint(key: string): string {
  return `X25519:${key}`;
}

/** What a `reauth` signature covers. */
export function directReauthTranscript(input: {
  hostId: string;
  sessionId: string;
  ticket: string;
  clientFingerprint: string;
  hostFingerprint: string;
}): string {
  return JSON.stringify([
    "openbot-direct-v1-reauth",
    input.hostId,
    input.sessionId,
    input.ticket,
    input.clientFingerprint,
    input.hostFingerprint,
  ]);
}

/** The 12-byte nonce of message `counter` of one direction. */
export function directNonce(counter: number): Uint8Array {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(counter));
  return nonce;
}

/** The HKDF salt: the label and both public keys, so the keys depend on the whole exchange. */
export function directSaltInput(clientKey: Uint8Array, hostKey: Uint8Array): Uint8Array {
  const label = new TextEncoder().encode(DIRECT_HKDF_SALT_LABEL);
  const input = new Uint8Array(label.byteLength + clientKey.byteLength + hostKey.byteLength);
  input.set(label, 0);
  input.set(clientKey, label.byteLength);
  input.set(hostKey, label.byteLength + clientKey.byteLength);
  return input;
}

/** `[channel][kind][payload]`. */
export function encodeDirectPlaintext(channel: DirectChannel, data: string | ArrayBuffer | Uint8Array): Uint8Array {
  const text = isString(data);
  const payload = text ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const output = new Uint8Array(2 + payload.byteLength);
  output[0] = DIRECT_CHANNELS[channel];
  output[1] = text ? DIRECT_PAYLOAD_TEXT : DIRECT_PAYLOAD_BINARY;
  output.set(payload, 2);
  return output;
}

export function decodeDirectPlaintext(
  plaintext: Uint8Array,
): { channel: DirectChannel; data: string | ArrayBuffer } | null {
  if (plaintext.byteLength < 2) return null;
  const channel = DIRECT_CHANNEL_NAMES.find((name) => DIRECT_CHANNELS[name] === plaintext[0]);
  if (!channel) return null;
  const payload = plaintext.subarray(2);
  if (plaintext[1] === DIRECT_PAYLOAD_TEXT) {
    try {
      return { channel, data: new TextDecoder("utf-8", { fatal: true }).decode(payload) };
    } catch {
      return null;
    }
  }
  if (plaintext[1] !== DIRECT_PAYLOAD_BINARY) return null;
  return { channel, data: payload.slice().buffer };
}

/**
 * The address of a host's direct endpoint, or null when it may not carry a ticket: only `wss:`, and
 * `ws:` only to a development host on this machine or a private network, as for Signal.
 */
export function directTransportUrl(value: unknown, isDevelopmentHost: (hostname: string) => boolean): string | null {
  if (!isString(value) || value.length === 0 || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return null;
    if (url.protocol !== "wss:" && !(url.protocol === "ws:" && isDevelopmentHost(url.hostname))) return null;
    return url.toString();
  } catch {
    return null;
  }
}
