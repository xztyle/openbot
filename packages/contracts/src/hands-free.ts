/**
 * The two privacy modes of a space, both owner-only (approvals tier 2: security).
 *
 * - **Separate** (`isolated`): the agents of the space see only what the owner set up for it: Vault
 *   items, keys, connections and cards scoped to the space, and the shared keys and connections the
 *   owner listed. Nothing of the owner's general Vault or of another space reaches them.
 * - **Hands-free** (`handsFree`, which always includes `isolated`): the space also runs without the
 *   owner. Approvals that would go to the owner go to the space's top agent, with no spending limit.
 *   See `docs/approvals.md`.
 *
 * A space with no settings is neither. The settings live in a small file next to the database.
 */
import { isBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export const HANDS_FREE_LIMITS = { names: 200, nameLength: 128 } as const;

export interface HandsFreeSettings {
  spaceId: string;
  isolated: boolean;
  handsFree: boolean;
  /** When Hands-free was switched on (ISO time). Absent while it is off. */
  handsFreeSince?: string;
  /** The shared keys (by name) that the agents of the space may use. */
  allowedKeys: string[];
  /** The connections (the ids that the view lists) that the agents of the space may use. */
  allowedConnectors: string[];
}

export interface HandsFreeConnector {
  id: string;
  name: string;
}

/** An item of the Vault that belongs to the space. Never a secret: a card shows its last digits. */
export interface HandsFreeVaultItem {
  id: string;
  kind: "login" | "card" | "contact" | "key";
  name: string;
  detail: string;
}

export interface HandsFreeView {
  settings: HandsFreeSettings;
  /** The top agent of the space, who decides for the owner in Hands-free; null when it has no agent. */
  topAgentName: string | null;
  /** Every connection that the owner could list. */
  connectors: HandsFreeConnector[];
  /** The names of the shared keys that the owner could list. */
  sharedKeys: string[];
  /** What the Vault holds for this space. */
  items: HandsFreeVaultItem[];
  /** False when this host cannot keep cards and logins (no secure storage). */
  vaultReady: boolean;
}

/** A card that the owner adds for one space. The number and the security code go to the host only. */
export interface HandsFreeCardInput {
  spaceId: string;
  label: string;
  nameOnCard: string;
  number: string;
  securityCode: string;
  expMonth: number;
  expYear: number;
}

export function defaultHandsFreeSettings(spaceId: string): HandsFreeSettings {
  return { spaceId, isolated: false, handsFree: false, allowedKeys: [], allowedConnectors: [] };
}

function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept = value.filter((item): item is string => isBoundedString(item, HANDS_FREE_LIMITS.nameLength));
  return [...new Set(kept)].slice(0, HANDS_FREE_LIMITS.names).sort();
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
    allowedKeys: names(value.allowedKeys),
    allowedConnectors: names(value.allowedConnectors),
  };
}

function isItem(value: unknown): value is HandsFreeVaultItem {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, 200) &&
    (value.kind === "login" || value.kind === "card" || value.kind === "contact" || value.kind === "key") &&
    typeof value.name === "string" &&
    typeof value.detail === "string"
  );
}

function isConnector(value: unknown): value is HandsFreeConnector {
  return isDynamicRecord(value) && isBoundedString(value.id, 200) && typeof value.name === "string";
}

export function decodeHandsFreeView(value: unknown): HandsFreeView {
  if (!isDynamicRecord(value)) throw new Error("Invalid Hands-free view.");
  const settings = normalizeHandsFreeSettings(value.settings);
  if (
    !settings ||
    !(value.topAgentName === null || typeof value.topAgentName === "string") ||
    !Array.isArray(value.connectors) ||
    !value.connectors.every(isConnector) ||
    !Array.isArray(value.sharedKeys) ||
    !value.sharedKeys.every((key) => typeof key === "string") ||
    !Array.isArray(value.items) ||
    !value.items.every(isItem) ||
    typeof value.vaultReady !== "boolean"
  )
    throw new Error("Invalid Hands-free view.");
  return {
    settings,
    topAgentName: value.topAgentName,
    connectors: value.connectors,
    sharedKeys: value.sharedKeys,
    items: value.items,
    vaultReady: value.vaultReady,
  };
}

/** A card from untrusted input, or null. The host checks the digits again before it keeps them. */
export function normalizeHandsFreeCard(value: unknown): HandsFreeCardInput | null {
  if (!isDynamicRecord(value) || !isBoundedString(value.spaceId, 200)) return null;
  const { label, nameOnCard, number, securityCode, expMonth, expYear } = value;
  if (
    typeof label !== "string" ||
    label.length > 120 ||
    typeof nameOnCard !== "string" ||
    nameOnCard.length > 120 ||
    typeof number !== "string" ||
    !/^\d{12,19}$/u.test(number.replace(/[\s-]/gu, "")) ||
    typeof securityCode !== "string" ||
    !/^\d{0,4}$/u.test(securityCode) ||
    typeof expMonth !== "number" ||
    !Number.isInteger(expMonth) ||
    expMonth < 1 ||
    expMonth > 12 ||
    typeof expYear !== "number" ||
    !Number.isInteger(expYear) ||
    expYear < 2000 ||
    expYear > 2200
  )
    return null;
  return {
    spaceId: value.spaceId,
    label: label.trim(),
    nameOnCard: nameOnCard.trim(),
    number: number.replace(/[\s-]/gu, ""),
    securityCode,
    expMonth,
    expYear,
  };
}
