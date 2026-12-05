import type { HostProviderAccounts } from "../ipc-agent-status";
import { isDynamicRecord } from "../runtime-values";

export const PROVIDER_ACCOUNTS_EVENTS_CAPABILITY = "provider-accounts-events-v1";

export const PROVIDER_ACCOUNTS_PARTS = ["accounts", "pools", "liveVoice"] as const;

export type ProviderAccountsPart = (typeof PROVIDER_ACCOUNTS_PARTS)[number];

export type ProviderAccountsReload = "all" | readonly ProviderAccountsPart[];

export type ProviderAccountsEvent = { type: "provider-accounts-changed"; parts: ProviderAccountsReload };

export interface HostProviderAccountParts {
  accounts: HostProviderAccounts;
  pools: NonNullable<HostProviderAccounts["pools"]> | null;
  liveVoice: { accountId: string | null } | null;
}

const PART_NAMES: readonly string[] = PROVIDER_ACCOUNTS_PARTS;
const PARTS_LIMIT = 32;
const PART_NAME_LIMIT = 64;

function isProviderAccountsPart(value: string): value is ProviderAccountsPart {
  return PART_NAMES.includes(value);
}

export function providerAccountsReload(value: unknown): ProviderAccountsReload | null {
  if (value === "all") return "all";
  if (!Array.isArray(value) || value.length === 0 || value.length > PARTS_LIMIT) return null;
  const parts: ProviderAccountsPart[] = [];
  let unknownPart = false;
  for (const part of value) {
    if (typeof part !== "string" || part.length > PART_NAME_LIMIT || !isProviderAccountsPart(part)) unknownPart = true;
    else if (!parts.includes(part)) parts.push(part);
  }
  return unknownPart ? "all" : parts;
}

export function isProviderAccountsReload(value: unknown): value is ProviderAccountsReload {
  if (Array.isArray(value) && value.length === 0) return true;
  const reload = providerAccountsReload(value);
  return (
    reload !== null && (reload === "all" ? value === "all" : Array.isArray(value) && reload.length === value.length)
  );
}

export function providerAccountsEvent(value: unknown): ProviderAccountsEvent | null {
  if (!isDynamicRecord(value) || value.type !== "provider-accounts-changed") return null;
  const parts = providerAccountsReload(value.parts);
  return parts === null ? null : { type: "provider-accounts-changed", parts };
}

export function mergeHostProviderAccountParts(parts: HostProviderAccountParts): HostProviderAccounts {
  const withPools = parts.pools ? { ...parts.accounts, pools: parts.pools } : parts.accounts;
  return parts.liveVoice ? { ...withPools, liveVoiceAccount: parts.liveVoice.accountId } : withPools;
}
