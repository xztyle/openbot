/*
 * Pure, framework-free workspace search query parser, modifier helpers, and host input resolver.
 * Supports `in:`, `from:`, `before:`, `after:`, `on:`, `during:`, `is:thread`, and quoted phrases.
 */

import {
  type ChannelWorkspaceFields,
  channelKind,
  WORKSPACE_SEARCH_AUTHOR_LIMIT,
  WORKSPACE_SEARCH_CHANNEL_LIMIT,
  WORKSPACE_SEARCH_DEFAULT_LIMIT,
  type WorkspaceSearchInput,
  type WorkspaceSearchSort,
} from "@openbot/contracts/ipc";
import { type ChannelDirectory, conversationName, otherMembers, readerJoined } from "./workspace-channel-model";

export const SEARCH_MODIFIERS = ["in", "from", "before", "after", "on", "during", "is"] as const;
export type SearchModifier = (typeof SEARCH_MODIFIERS)[number];

export interface ParsedWorkspaceSearchQuery {
  /** Free-text terms, quoted phrases, and `-exclusions` with all modifiers stripped. */
  text: string;
  /** Conversation targets from `in:` modifiers (including optional `#` or `@` prefix). */
  in: string[];
  /** Author names from `from:` modifiers without leading `@`. `me` targets the signed-in reader. */
  from: string[];
  before: string | null;
  after: string | null;
  on: string | null;
  during: string | null;
  /** True when `is:thread` or `is:threads` is set. */
  threads: boolean;
}

export interface SearchDateRange {
  /** Inclusive lower bound ISO timestamp. */
  after?: string;
  /** Exclusive upper bound ISO timestamp. */
  before?: string;
  /** Raw modifier values that could not be parsed as dates. */
  invalid: string[];
}

export interface SearchDirectoryChannel extends ChannelWorkspaceFields {
  id: string;
  name: string;
  members: readonly { agentId: string }[];
}

export interface ResolveSearchInputContext {
  directory: ChannelDirectory;
  channels: readonly SearchDirectoryChannel[];
  /** Current space id when scoping search to one space. */
  spaceId?: string | null | undefined;
  /** When true, searches across all spaces regardless of `spaceId`. */
  everywhere?: boolean | undefined;
  sort?: WorkspaceSearchSort | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
  now?: Date | undefined;
}

export interface ResolvedWorkspaceSearchInput {
  /** Host search request payload, or null when any name or date modifier failed to resolve. */
  input: WorkspaceSearchInput | null;
  /** Unresolved `in:` and `from:` targets. */
  unknown: string[];
  /** Invalid date modifier values. */
  invalid: string[];
  /** True when the query has neither search words nor a `from:` author filter. */
  noTerms: boolean;
}

/** Lower-case accent-folded text for matching names across diacritics. */
export function foldedSearchText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

const SEARCH_MODIFIER_PREFIX = /^(?:in|from|before|after|on|during|is):/iu;

/** Splits a query string on whitespace while keeping double-quoted segments intact. */
export function searchTokens(query: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  let unclosedQuote = false;
  for (let index = 0; index < query.length; index += 1) {
    const char = query[index] ?? "";
    if (char === '"') {
      if (quoted) {
        quoted = false;
      } else if (!unclosedQuote) {
        if (query.indexOf('"', index + 1) !== -1) quoted = true;
        else unclosedQuote = true;
      }
      current += char;
      continue;
    }
    if (!quoted && /\s/u.test(char)) {
      if (unclosedQuote) {
        const remainder = query.slice(index + 1).trimStart();
        if (SEARCH_MODIFIER_PREFIX.test(remainder)) {
          unclosedQuote = false;
          if (current) tokens.push(current);
          current = "";
          continue;
        }
      } else {
        if (current) tokens.push(current);
        current = "";
        continue;
      }
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function unquoteModifierValue(raw: string): string {
  if (raw.startsWith('"')) {
    return (raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw.slice(1)).trim();
  }
  return raw.trim();
}

function classifyModifier(
  token: string,
): { kind: "value"; key: SearchModifier; value: string } | { kind: "empty"; key: SearchModifier } | null {
  const colon = token.indexOf(":");
  if (colon <= 0) return null;
  const key = SEARCH_MODIFIERS.find((name) => name === token.slice(0, colon).toLocaleLowerCase());
  if (!key) return null;
  const value = unquoteModifierValue(token.slice(colon + 1));
  if (!value) return { kind: "empty", key };
  if (key === "from" && !value.replace(/^@/u, "").trim()) return { kind: "empty", key };
  if (key === "in" && !value.replace(/^[#@]/u, "").trim()) return { kind: "empty", key };
  if (key === "is") {
    const lower = value.toLocaleLowerCase();
    if (lower !== "thread" && lower !== "threads") return null;
  }
  return { kind: "value", key, value };
}

/** Parses a workspace search bar string into clean query terms and structured modifiers. */
export function parseSearchQuery(query: string): ParsedWorkspaceSearchQuery {
  const parsed: ParsedWorkspaceSearchQuery = {
    text: "",
    in: [],
    from: [],
    before: null,
    after: null,
    on: null,
    during: null,
    threads: false,
  };
  const words: string[] = [];
  for (const token of searchTokens(query)) {
    const classified = classifyModifier(token);
    if (!classified) {
      words.push(token);
      continue;
    }
    if (classified.kind === "empty") continue;
    const { key, value } = classified;
    if (key === "in") parsed.in.push(value);
    else if (key === "from") parsed.from.push(value.replace(/^@/u, "").trim());
    else if (key === "is") parsed.threads = true;
    else parsed[key] = value;
  }
  parsed.text = words.join(" ");
  return parsed;
}

/** Returns true when the parsed query contains at least one non-empty search term. */
export function searchHasTerms(parsed: ParsedWorkspaceSearchQuery): boolean {
  return parsed.text.replace(/["-]/gu, "").trim().length > 0;
}

/** Replaces or removes all instances of one search modifier key in a query string. */
export function withSearchModifier(query: string, key: SearchModifier, value: string | null): string {
  const kept = searchTokens(query).filter((token) => classifyModifier(token)?.key !== key);
  if (value) kept.push(`${key}:${/\s/u.test(value) ? `"${value}"` : value}`);
  return kept.join(" ");
}

const DAY_MS = 86_400_000;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function period(value: string, now: Date): { start: Date; end: Date } | null {
  const text = value.trim().toLocaleLowerCase();
  const today = startOfDay(now);
  if (text === "today") return { start: today, end: new Date(today.getTime() + DAY_MS) };
  if (text === "yesterday") return { start: new Date(today.getTime() - DAY_MS), end: today };
  if (text === "week") {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
    return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7) };
  }
  if (text === "month") {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    return { start, end: new Date(today.getFullYear(), today.getMonth() + 1, 1) };
  }
  if (text === "year") {
    return { start: new Date(today.getFullYear(), 0, 1), end: new Date(today.getFullYear() + 1, 0, 1) };
  }
  const day = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(text);
  if (day) {
    const start = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    if (start.getMonth() !== Number(day[2]) - 1) return null;
    return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) };
  }
  const month = /^(\d{4})-(\d{1,2})$/u.exec(text);
  if (month && Number(month[2]) >= 1 && Number(month[2]) <= 12) {
    const start = new Date(Number(month[1]), Number(month[2]) - 1, 1);
    return { start, end: new Date(start.getFullYear(), start.getMonth() + 1, 1) };
  }
  const year = /^(\d{4})$/u.exec(text);
  if (year) return { start: new Date(Number(year[1]), 0, 1), end: new Date(Number(year[1]) + 1, 0, 1) };
  return null;
}

/** Converts `before:`, `after:`, `on:`, and `during:` modifiers into ISO timestamp bounds. */
export function searchDateRange(parsed: ParsedWorkspaceSearchQuery, now = new Date()): SearchDateRange {
  const invalid: string[] = [];
  const bounds: { after: Date | null; before: Date | null } = { after: null, before: null };
  const later = (date: Date) => {
    if (!bounds.after || date > bounds.after) bounds.after = date;
  };
  const earlier = (date: Date) => {
    if (!bounds.before || date < bounds.before) bounds.before = date;
  };
  const read = (value: string | null, apply: (range: { start: Date; end: Date }) => void) => {
    if (!value) return;
    const range = period(value, now);
    if (range) apply(range);
    else invalid.push(value);
  };
  read(parsed.before, (range) => earlier(range.start));
  read(parsed.after, (range) => later(range.end));
  read(parsed.on, (range) => {
    later(range.start);
    earlier(range.end);
  });
  read(parsed.during, (range) => {
    later(range.start);
    earlier(range.end);
  });
  const result: SearchDateRange = { invalid };
  if (bounds.after) result.after = bounds.after.toISOString();
  if (bounds.before) result.before = bounds.before.toISOString();
  return result;
}

function nameMatches(name: string, typed: string): boolean {
  const value = foldedSearchText(typed.trim());
  if (!value) return false;
  const full = foldedSearchText(name);
  return full === value || full.startsWith(value) || full.split(/[\s\-_.]+/u).some((word) => word.startsWith(value));
}

/** Formats the `in:` modifier value for a channel (`#name`) or DM/group (`@member`). */
export function searchInValue(directory: ChannelDirectory, channel: SearchDirectoryChannel): string {
  return channelKind(channel) === "channel"
    ? `#${channel.name}`
    : `@${otherMembers(directory, channel)[0]?.name ?? conversationName(directory, channel)}`;
}

function resolveAuthorIds(directory: ChannelDirectory, names: readonly string[]): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    if (name.toLocaleLowerCase() === "me" && directory.reader.id) {
      ids.push(directory.reader.id);
      continue;
    }
    const found = [
      ...directory.people.filter((person) => nameMatches(person.name, name)).map((person) => person.id),
      ...directory.agents.filter((agent) => nameMatches(agent.name, name)).map((agent) => agent.id),
    ];
    if (found.length > 0) ids.push(...found);
    else unknown.push(`@${name}`);
  }
  return { ids: [...new Set(ids)].slice(0, WORKSPACE_SEARCH_AUTHOR_LIMIT), unknown };
}

function resolveChannelIds(
  directory: ChannelDirectory,
  channels: readonly SearchDirectoryChannel[],
  names: readonly string[],
): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  const named = (name: string) => {
    const clean = foldedSearchText(name.replace(/^#/u, "").trim());
    if (!clean) return [];
    return channels.filter((channel) => channelKind(channel) === "channel" && foldedSearchText(channel.name) === clean);
  };
  const withMember = (name: string) => {
    const clean = name.replace(/^@/u, "").trim();
    return channels.filter(
      (channel) =>
        channelKind(channel) !== "channel" &&
        readerJoined(directory, channel) &&
        otherMembers(directory, channel).some((member) => nameMatches(member.name, clean)),
    );
  };
  for (const name of names) {
    const found = name.startsWith("@") ? withMember(name) : named(name);
    const resolved = found.length > 0 || name.startsWith("#") || name.startsWith("@") ? found : withMember(name);
    if (resolved.length > 0) ids.push(...resolved.map((channel) => channel.id));
    else unknown.push(name.startsWith("#") || name.startsWith("@") ? name : `#${name}`);
  }
  return { ids: [...new Set(ids)].slice(0, WORKSPACE_SEARCH_CHANNEL_LIMIT), unknown };
}

/**
 * Resolves a parsed or raw workspace search query into a host `WorkspaceSearchInput` payload,
 * reporting unknown `in:`/`from:` names, invalid dates, and empty-term queries.
 */
export function resolveSearchInput(
  queryOrParsed: string | ParsedWorkspaceSearchQuery,
  context: ResolveSearchInputContext,
): ResolvedWorkspaceSearchInput {
  const parsed = typeof queryOrParsed === "string" ? parseSearchQuery(queryOrParsed) : queryOrParsed;
  const noTerms = !searchHasTerms(parsed) && parsed.from.length === 0;
  const authors = resolveAuthorIds(context.directory, parsed.from);
  const conversations = resolveChannelIds(context.directory, context.channels, parsed.in);
  const dates = searchDateRange(parsed, context.now);
  const unknown = [...conversations.unknown, ...authors.unknown];
  if (unknown.length > 0 || dates.invalid.length > 0) {
    return { input: null, unknown, invalid: dates.invalid, noTerms };
  }
  const spaceId = context.spaceId ?? null;
  return {
    input: {
      query: parsed.text,
      ...(parsed.in.length > 0 ? { channelIds: conversations.ids } : {}),
      ...(parsed.from.length > 0 ? { authorIds: authors.ids } : {}),
      ...(dates.after ? { after: dates.after } : {}),
      ...(dates.before ? { before: dates.before } : {}),
      ...(parsed.threads ? { threadsOnly: true } : {}),
      ...(spaceId && !context.everywhere && parsed.in.length === 0 ? { spaceId } : {}),
      sort: context.sort ?? "relevance",
      limit: context.limit ?? WORKSPACE_SEARCH_DEFAULT_LIMIT,
      ...(context.cursor ? { cursor: context.cursor } : {}),
    },
    unknown: [],
    invalid: [],
    noTerms,
  };
}
