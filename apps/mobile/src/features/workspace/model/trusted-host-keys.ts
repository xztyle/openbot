import { type RemoteHostKeyStore, remoteHostFingerprint } from "@openbot/team-client";
import * as LockedKeychain from "@/shared/lib/locked-keychain";

function trustedHostKeyName(apiUrl: string, userId: string, hostId: string): string {
  const scope = remoteHostFingerprint(JSON.stringify([new URL(apiUrl).origin, userId]));
  return `openbot.host-key.v1.${scope}.${remoteHostFingerprint(hostId)}`;
}

/**
 * Reads one pinned host key synchronously when the keychain is open. Returns `undefined` if the
 * keychain throws (such as before first unlock), so the caller falls back to the async check.
 */
export function getTrustedHostKeySync(apiUrl: string, userId: string, hostId: string): string | null | undefined {
  try {
    return LockedKeychain.getItem(trustedHostKeyName(apiUrl, userId, hostId));
  } catch {
    return undefined;
  }
}

/** The keys are in the keychain that a locked phone can read (`locked-keychain.ts`). */
export function trustedHostKeys(apiUrl: string, userId: string): RemoteHostKeyStore {
  return {
    get: (hostId) => LockedKeychain.getItemAsync(trustedHostKeyName(apiUrl, userId, hostId)),
    set: (hostId, publicKey) => LockedKeychain.setItemAsync(trustedHostKeyName(apiUrl, userId, hostId), publicKey),
  };
}
