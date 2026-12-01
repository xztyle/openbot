/*
 * Pure, framework-free `@` and `#` mention trigger parser, wire formatter, and candidate ranker.
 * Supports `@` triggers (`agent`, `member`, `channel`, `here`, `skill`, `mcp`) and `#` channel links.
 */

import { type MentionableAgent, rankAgentMentions } from "@openbot/contracts/agent-mention-rank";
import {
  type ChatTagReference,
  chatTagReferences,
  serializeChatTagReference,
} from "@openbot/contracts/chat-tag-references";

/** Supported composer mention/link trigger characters. */
export type WorkspaceMentionTrigger = "@" | "#";

/** Entity kinds offered under `@` triggers. */
export type WorkspaceAtTriggerKind = "agent" | "member" | "channel" | "here" | "skill" | "mcp";

/** One serialized chat tag mapped onto its range in the composer's display text. */
export interface WorkspaceMentionToken {
  start: number;
  end: number;
  reference: ChatTagReference;
  wire: string;
}

/** Display projection of a wire draft string with tracked mention/channel-link spans. */
export interface WorkspaceMentionDraft {
  text: string;
  mentions: readonly WorkspaceMentionToken[];
}

/** Active `@` or `#` trigger query immediately before the caret in display coordinates. */
export interface WorkspaceTriggerQuery {
  trigger: WorkspaceMentionTrigger;
  /** Start offset in display text (position of `@` or `#`). */
  start: number;
  /** End offset in display text (caret position). */
  end: number;
  /** Lower-case query text after the trigger character. */
  query: string;
  /** Raw query text after the trigger character with original casing preserved. */
  rawQuery: string;
}

/** Selection payload inserted by `insertMentionTrigger` and `formatMentionInsert`. */
export type WorkspaceMentionInsert =
  | { kind: "agent" | "member" | "skill" | "mcp"; id: string; name: string }
  | { kind: "channel-link"; id: string; name: string }
  | { kind: "channel"; id: string; name: string }
  | { kind: "channel"; id?: undefined; name?: undefined }
  | { kind: "here" };

export interface WorkspaceMentionAgentCandidate extends MentionableAgent {
  id: string;
  background?: boolean | undefined;
}

export interface WorkspaceMentionMemberCandidate {
  id: string;
  name: string;
}

export interface WorkspaceMentionChannelCandidate {
  id: string;
  name: string;
  private?: boolean | undefined;
}

export interface WorkspaceMentionSkillCandidate {
  skillId: string;
  name: string;
  slug: string;
  description?: string | undefined;
  state?: string | undefined;
  enabled?: boolean | undefined;
}

export interface WorkspaceMentionMcpCandidate {
  id: string;
  name: string;
  enabled?: boolean | undefined;
}

export type WorkspaceMentionCandidate =
  | { kind: "agent"; item: WorkspaceMentionAgentCandidate }
  | { kind: "member"; item: WorkspaceMentionMemberCandidate }
  | { kind: "channel"; broadcast: "channel" }
  | { kind: "here"; broadcast: "here" }
  | { kind: "skill"; item: WorkspaceMentionSkillCandidate; showSlug: boolean }
  | { kind: "mcp"; item: WorkspaceMentionMcpCandidate }
  | { kind: "channel-link"; item: WorkspaceMentionChannelCandidate };

export interface WorkspaceMentionCandidateSources {
  agents?: readonly WorkspaceMentionAgentCandidate[] | undefined;
  members?: readonly WorkspaceMentionMemberCandidate[] | undefined;
  channels?: readonly WorkspaceMentionChannelCandidate[] | undefined;
  skills?: readonly WorkspaceMentionSkillCandidate[] | undefined;
  mcpServers?: readonly WorkspaceMentionMcpCandidate[] | undefined;
  /** Include `@channel` and `@here` broadcast options under `@`. Defaults to true. */
  broadcasts?: boolean | undefined;
  /** Optional active agent id to exclude from self-mention suggestions. */
  excludeAgentId?: string | undefined;
}

const TRIGGER_PATTERN = /(?:^|\s)([@#])([^@#\n\uFFFC]{0,60})$/u;

/** Projects wire text with chat tag markers into display text (`@Name`, `#channel`, `“quote”`) plus spans. */
export function parseMentionDraft(source: string): WorkspaceMentionDraft {
  let cursor = 0;
  let text = "";
  const mentions: WorkspaceMentionToken[] = [];
  for (const reference of chatTagReferences(source)) {
    text += source.slice(cursor, reference.start);
    const start = text.length;
    if (reference.kind === "quote") {
      text += `“${reference.name}”`;
    } else if (reference.kind === "channel") {
      text += `#${reference.name}`;
    } else {
      text += `@${reference.name}`;
    }
    mentions.push({
      start,
      end: text.length,
      reference,
      wire: source.slice(reference.start, reference.end),
    });
    cursor = reference.end;
  }
  return { text: text + source.slice(cursor), mentions };
}

/**
 * Reconciles a display-text edit back into wire text, preserving intact tag markers outside the edited range.
 * Editing inside a tag turns that tag into plain text.
 */
export function editMentionDraft(source: string, nextDisplayText: string): string {
  const previous = parseMentionDraft(source);
  let start = 0;
  while (
    start < previous.text.length &&
    start < nextDisplayText.length &&
    previous.text[start] === nextDisplayText[start]
  ) {
    start += 1;
  }
  let end = previous.text.length;
  let nextEnd = nextDisplayText.length;
  while (end > start && nextEnd > start && previous.text[end - 1] === nextDisplayText[nextEnd - 1]) {
    end -= 1;
    nextEnd -= 1;
  }
  let result = nextDisplayText;
  for (const mention of [...previous.mentions].reverse()) {
    if (mention.end <= start || mention.start >= end) {
      const shift = mention.start >= end ? nextEnd - end : 0;
      result = result.slice(0, mention.start + shift) + mention.wire + result.slice(mention.end + shift);
    }
  }
  return result;
}

/** Detects an active `@` or `#` trigger query immediately before `displayCursor`, or returns null. */
export function activeMentionTrigger(source: string, displayCursor: number): WorkspaceTriggerQuery | null {
  if (displayCursor < 0) return null;
  const draft = parseMentionDraft(source);
  const clamped = Math.min(displayCursor, draft.text.length);
  const match = TRIGGER_PATTERN.exec(draft.text.slice(0, clamped));
  const rawTrigger = match?.[1];
  const rawQuery = match?.[2];
  if ((rawTrigger !== "@" && rawTrigger !== "#") || rawQuery === undefined) return null;
  const start = clamped - rawQuery.length - 1;
  if (draft.mentions.some((mention) => start >= mention.start && start < mention.end)) return null;
  return {
    trigger: rawTrigger,
    start,
    end: clamped,
    query: rawQuery.toLocaleLowerCase(),
    rawQuery,
  };
}

/** Formats a channel name as a `#channel-name` display token. */
export function formatChannelLinkDisplay(name: string): string {
  return `#${name.replace(/^#/u, "")}`;
}

/** Formats a mention, broadcast, skill/MCP tag, or channel link into its wire representation. */
export function formatMentionInsert(selection: WorkspaceMentionInsert): string {
  if (selection.kind === "here") return "@here";
  if (selection.kind === "channel-link") {
    return serializeChatTagReference("channel", selection.name, selection.id);
  }
  if (selection.kind === "channel") {
    if (selection.id !== undefined && selection.name !== undefined) {
      return serializeChatTagReference("channel", selection.name, selection.id);
    }
    return "@channel";
  }
  return serializeChatTagReference(selection.kind, selection.name, selection.id);
}

function formatMentionDisplayLength(selection: WorkspaceMentionInsert): number {
  if (selection.kind === "here") return "@here".length;
  if (selection.kind === "channel-link") return `#${selection.name}`.length;
  if (selection.kind === "channel") {
    return selection.id !== undefined && selection.name !== undefined ? `#${selection.name}`.length : "@channel".length;
  }
  return `@${selection.name}`.length;
}

/**
 * Replaces a display-coordinate trigger range in `source` with the formatted mention or channel link,
 * returning the updated wire text and next display caret offset.
 */
export function insertMentionTrigger(
  source: string,
  range: { start: number; end: number },
  selection: WorkspaceMentionInsert,
): { value: string; displayCursor: number } {
  const draft = parseMentionDraft(source);
  const wireOffset = (displayPosition: number): number => {
    let offset = displayPosition;
    for (const mention of draft.mentions) {
      if (mention.end <= displayPosition) {
        offset += mention.wire.length - (mention.end - mention.start);
      }
    }
    return offset;
  };
  const before = source.slice(0, wireOffset(range.start));
  const after = source.slice(wireOffset(range.end));
  const inserted = formatMentionInsert(selection);
  const trailingSpace = after.startsWith(" ") ? "" : " ";
  return {
    value: `${before}${inserted}${trailingSpace}${after}`,
    displayCursor: range.start + formatMentionDisplayLength(selection) + 1,
  };
}

function foldCandidateText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

function skillMatchRank(skill: WorkspaceMentionSkillCandidate, query: string): number | null {
  if (!query) return 0;
  const name = foldCandidateText(skill.name);
  const slug = foldCandidateText(skill.slug);
  if (name === query || slug === query) return 0;
  if (name.startsWith(query) || slug.startsWith(query)) return 1;
  if (name.split(/[\s\-_]+/u).some((word) => word.startsWith(query))) return 2;
  if (name.includes(query) || slug.includes(query)) return 3;
  return skill.description && foldCandidateText(skill.description).includes(query) ? 4 : null;
}

/** Filters and orders mention or channel-link candidates for an active `@` or `#` trigger. */
export function filterMentionCandidates(
  trigger: WorkspaceMentionTrigger,
  query: string,
  sources: WorkspaceMentionCandidateSources,
): WorkspaceMentionCandidate[] {
  const clean = foldCandidateText(query.trim());
  if (trigger === "#") {
    return (sources.channels ?? [])
      .filter((channel) => !clean || foldCandidateText(channel.name).includes(clean))
      .map((item): WorkspaceMentionCandidate => ({ kind: "channel-link", item }));
  }

  const results: WorkspaceMentionCandidate[] = [];

  const eligibleAgents = (sources.agents ?? []).filter(
    (agent) => agent.id !== sources.excludeAgentId && (clean !== "" || agent.background !== true),
  );
  for (const item of rankAgentMentions(eligibleAgents, query)) {
    results.push({ kind: "agent", item });
  }

  for (const item of sources.members ?? []) {
    if (!clean || foldCandidateText(item.name).includes(clean)) {
      results.push({ kind: "member", item });
    }
  }

  if (sources.broadcasts !== false) {
    if (!clean || "channel".startsWith(clean) || "everyone".startsWith(clean)) {
      results.push({ kind: "channel", broadcast: "channel" });
    }
    if (!clean || "here".startsWith(clean)) {
      results.push({ kind: "here", broadcast: "here" });
    }
  }

  const usableSkills = (sources.skills ?? []).filter(
    (skill) => skill.state !== "needs-repair" && skill.enabled !== false,
  );
  const rankedSkills = usableSkills
    .flatMap((skill) => {
      const rank = skillMatchRank(skill, clean);
      return rank === null ? [] : [{ skill, rank }];
    })
    .sort((left, right) => left.rank - right.rank);
  const skillNameCounts = new Map<string, number>();
  for (const { skill } of rankedSkills) {
    const key = skill.name.toLocaleLowerCase();
    skillNameCounts.set(key, (skillNameCounts.get(key) ?? 0) + 1);
  }
  for (const { skill } of rankedSkills) {
    results.push({
      kind: "skill",
      item: skill,
      showSlug: (skillNameCounts.get(skill.name.toLocaleLowerCase()) ?? 0) > 1,
    });
  }

  for (const item of sources.mcpServers ?? []) {
    if (item.enabled !== false && (!clean || foldCandidateText(item.name).includes(clean))) {
      results.push({ kind: "mcp", item });
    }
  }

  return results;
}

interface PlainMentionMatcher {
  expression: RegExp;
  indexByName: ReadonlyMap<string, number>;
}

const plainMatchers = new WeakMap<readonly { name: string }[], PlainMentionMatcher | null>();

function plainMatcherFor(items: readonly { name: string }[]): PlainMentionMatcher | null {
  const cached = plainMatchers.get(items);
  if (cached !== undefined) return cached;
  const ordered = items
    .map((item, index) => ({ name: item.name, index }))
    .filter((item) => item.name.length > 0)
    .sort((left, right) => right.name.length - left.name.length);
  let matcher: PlainMentionMatcher | null = null;
  if (ordered.length > 0) {
    const indexByName = new Map(ordered.map((item) => [item.name.toLocaleLowerCase(), item.index]));
    const names = ordered.map((item) => item.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|");
    matcher = { expression: new RegExp(`@(${names})(?=$|[\\s.,!?;:()\\[\\]{}])`, "giu"), indexByName };
  }
  plainMatchers.set(items, matcher);
  return matcher;
}

/** Display-only plain `@Name` matcher for legacy messages without wire tag markers. */
export function plainMentionParts<T extends { id: string; name: string }>(
  body: string,
  items: readonly T[],
): Array<{ text: string; item: T | undefined }> {
  const matcher = plainMatcherFor(items);
  if (!matcher) return [{ text: body, item: undefined }];
  const parts: Array<{ text: string; item: T | undefined }> = [];
  let cursor = 0;
  for (const match of body.matchAll(matcher.expression)) {
    const index = match.index ?? 0;
    if (index > 0 && /[\p{L}\p{N}_@]/u.test(body.charAt(index - 1))) continue;
    if (index > cursor) parts.push({ text: body.slice(cursor, index), item: undefined });
    const itemIndex = matcher.indexByName.get((match[1] ?? "").toLocaleLowerCase());
    parts.push({ text: match[0], item: itemIndex === undefined ? undefined : items[itemIndex] });
    cursor = index + match[0].length;
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor), item: undefined });
  return parts;
}
