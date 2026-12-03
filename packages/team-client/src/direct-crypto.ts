import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  DIRECT_HKDF_INFO_CLIENT_TO_HOST,
  DIRECT_HKDF_INFO_HOST_TO_CLIENT,
  directNonce,
  directSaltInput,
} from "@openbot/contracts/team-protocol/direct-transport-v1";
import { base64UrlToBytes, bytesToBase64Url } from "./base64";

/**
 * The cryptography of the direct transport, for both ends: X25519, HKDF-SHA256 and
 * ChaCha20-Poly1305 in pure JavaScript. Electron's and Bun's `node:crypto` (BoringSSL) have no
 * ChaCha20-Poly1305, and a phone's web view may have no WebCrypto, so the host and every client use
 * this one implementation.
 */

export interface DirectKeyPair {
  secretKey: Uint8Array;
  /** The public key, base64url, as the handshake sends it. */
  publicKey: string;
}

export function createDirectKeyPair(randomBytes: (size: number) => Uint8Array): DirectKeyPair {
  const secretKey = Uint8Array.from(randomBytes(32));
  if (secretKey.byteLength !== 32) throw new Error("The random source returned an invalid X25519 key.");
  return { secretKey, publicKey: bytesToBase64Url(x25519.getPublicKey(secretKey)) };
}

/** The keys of one end: `send` seals what it sends, `receive` opens what it gets. The secret key is erased. */
export function deriveDirectKeys(
  role: "client" | "host",
  own: DirectKeyPair,
  clientKey: string,
  hostKey: string,
): { send: Uint8Array; receive: Uint8Array } {
  const clientPublic = base64UrlToBytes(clientKey);
  const hostPublic = base64UrlToBytes(hostKey);
  if (clientPublic.byteLength !== 32 || hostPublic.byteLength !== 32) throw new Error("An X25519 key is invalid.");
  const shared = x25519.getSharedSecret(own.secretKey, role === "client" ? hostPublic : clientPublic);
  own.secretKey.fill(0);
  const salt = sha256(directSaltInput(clientPublic, hostPublic));
  const encoder = new TextEncoder();
  const clientToHost = hkdf(sha256, shared, salt, encoder.encode(DIRECT_HKDF_INFO_CLIENT_TO_HOST), 32);
  const hostToClient = hkdf(sha256, shared, salt, encoder.encode(DIRECT_HKDF_INFO_HOST_TO_CLIENT), 32);
  shared.fill(0);
  return role === "client"
    ? { send: clientToHost, receive: hostToClient }
    : { send: hostToClient, receive: clientToHost };
}

/** The sealed message: the ciphertext and its 16-byte tag, in a buffer a socket can send. */
export function sealDirect(key: Uint8Array, counter: number, plaintext: Uint8Array): Uint8Array<ArrayBuffer> {
  const output = new Uint8Array(plaintext.byteLength + 16);
  chacha20poly1305(key, directNonce(counter)).encrypt(plaintext, output);
  return output;
}

/** Throws when the message was changed, or sealed with another key or counter. */
export function openDirect(key: Uint8Array, counter: number, sealed: Uint8Array): Uint8Array {
  return chacha20poly1305(key, directNonce(counter)).decrypt(sealed);
}
