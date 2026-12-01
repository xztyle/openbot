import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { antigravityStatePaths } from "./process-confinement";

/**
 * The owner's Gemini API key in Keys and passwords: a shared vault key that only the host reads
 * (`HOST_ONLY_SECRET_NAMES`). It is the other way in for Gemini when the owner has no Google plan.
 */
export const GEMINI_VAULT_KEY_NAME = "GEMINI_API_KEY";

/** Where the Gemini server keeps the Google sign-in of the first account (`AGY_ACP_FORCE_FILE_STORAGE`). */
export function geminiGoogleTokenPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const folder = antigravityStatePaths(env, home).writable[0] ?? join(home, ".gemini", "antigravity-acp");
  return join(folder, "acp_token.json");
}

/**
 * The key that Gemini's first account uses: the key saved on the provider's own page first, as
 * before. With none, the vault key, but only while no Google account is signed in: the owner's plan
 * costs nothing per turn, so a key in the vault never takes its place. Signing out of Google lets the
 * key serve again.
 */
export function geminiApiKey(
  savedProviderKey: string | null,
  readVaultKey: () => string | null,
  googleSignedIn: () => boolean = () => existsSync(geminiGoogleTokenPath()),
): string | null {
  if (savedProviderKey) return savedProviderKey;
  if (googleSignedIn()) return null;
  return readVaultKey()?.trim() || null;
}
