/**
 * The two privacy modes of a space, both owner-only (approvals tier 2: security).
 *
 * - **Separate** (`isolated`): the agents of the space see only the Vault items that belong to it (a
 *   login, card, contact or key whose "Belongs to" is this space, or a shared key that lists the space).
 *   Nothing of the owner's general Vault or of another space reaches them, and the owner's connections
 *   do not either. The Vault is the one place that scopes items: this file holds only the two modes.
 * - **Hands-free** (`handsFree`, which always includes `isolated`): the space also runs without the
 *   owner. Approvals that would go to the owner go to the space's top agent, with no spending limit.
 *   See `docs/approvals.md`.
 *
 * A space with no settings is neither. The settings live in a small file next to the database.
 */
import { isBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export interface HandsFreeSettings {
  spaceId: string;
  isolated: boolean;
  handsFree: boolean;
  /** When Hands-free was switched on (ISO time). Absent while it is off. */
  handsFreeSince?: string;
  /**
   * "Check money moves based on outside research": a money or irreversible action of an agent whose
   * turn a restricted agent's report fed needs a second agent's approval first (`docs/untrusted-agents.md`).
   * On unless it is `false`. Both modes above leave it as it is.
   */
  checkOutsideResearch?: boolean;
}

export interface HandsFreeView {
  settings: HandsFreeSettings;
  /** The top agent of the space, who decides for the owner in Hands-free; null when it has no agent. */
  topAgentName: string | null;
}

export function defaultHandsFreeSettings(spaceId: string): HandsFreeSettings {
  return { spaceId, isolated: false, handsFree: false };
}

/** Settings from untrusted input: a wrong value falls back to the safe default, a wrong shape to null. */
export function normalizeHandsFreeSettings(value: unknown): HandsFreeSettings | null {
  if (!isDynamicRecord(value) || !isBoundedString(value.spaceId, 200)) return null;
  const handsFree = value.handsFree === true;
  const sinceText = typeof value.handsFreeSince === "string" ? value.handsFreeSince : null;
  const since = sinceText !== null && !Number.isNaN(Date.parse(sinceText));
  return {
    spaceId: value.spaceId,
    // Hands-free always keeps the space separate.
    isolated: handsFree || value.isolated === true,
    handsFree,
    ...(handsFree && since && sinceText ? { handsFreeSince: sinceText } : {}),
    // Only an explicit false turns the check off: an older client that sends no value keeps it on.
    ...(value.checkOutsideResearch === false ? { checkOutsideResearch: false } : {}),
  };
}

export function decodeHandsFreeView(value: unknown): HandsFreeView {
  if (!isDynamicRecord(value)) throw new Error("Invalid Hands-free view.");
  const settings = normalizeHandsFreeSettings(value.settings);
  if (!settings || !(value.topAgentName === null || typeof value.topAgentName === "string"))
    throw new Error("Invalid Hands-free view.");
  return { settings, topAgentName: value.topAgentName };
}
