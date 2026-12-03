import { agentHue, agentTraits } from "@openbot/brand/faces";
import { AVATAR_HUES, type AvatarHue } from "@openbot/contracts/ipc";

/**
 * Returns an Atelier palette color for an agent seed and optional hue override.
 * Kept under the legacy export name so search, task, and server avatar callers resolve
 * Atelier hues without referencing the legacy OpenBot Bloub palette.
 */
export function getBloubAvatarColor(seed: string, hue: AvatarHue | null): string {
  const hueIndex = hue !== null ? AVATAR_HUES.indexOf(hue) : -1;
  const traits = agentTraits(seed, "", undefined, hueIndex >= 0 ? hueIndex : undefined);
  return agentHue("craft", traits.hue, "light").fg;
}
