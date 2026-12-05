import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToBase64Url } from "@openbot/team-client/base64";

export function accountScope(apiUrl: string, userId: string): string {
  const payload = JSON.stringify([new URL(apiUrl).origin, userId]);
  return bytesToBase64Url(sha256(new TextEncoder().encode(payload)));
}
