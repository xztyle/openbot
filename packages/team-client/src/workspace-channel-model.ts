/*
 * Pure, framework-free channel and message view helpers shared across desktop, web, and mobile.
 * Contains no browser globals, UI framework dependencies, or wire protocol mutations.
 */

import { addressesPerson, channelAgentNoteLine } from "@openbot/contracts/channel-agent-note";
import { chatTagReferences } from "@openbot/contracts/chat-tag-references";
import {
  type AvatarHue,
  CHANNEL_RESULT_MESSAGE_PREFIX,
  type ChannelExternalPlatform,
  type ChannelMessage,
  type ChannelReaction,
  type ChannelTask,
  type ChannelWorkspaceFields,
  channelKind,
  isChannelThreadReply,
  isRestatedChannelResult,
  parseChannelRoutingConversationEventItemType,
  type WorkspaceActivityItem,
} from "@openbot/contracts/ipc";
import { markdownPlainText } from "@openbot/contracts/markdown-preview-text";

/** The sidebar row id prefix for a direct message with an agent that has no channel yet. */
export const AGENT_DM_PREFIX = "agent:";

/** The shortest run of progress lines that folds into one expandable group. */
export const PROGRESS_FOLD_MIN = 4;

/** The maximum length of one plain-text progress line eligible for folding. */
export const PROGRESS_LINE_MAX = 200;

/** Content markers that disqualify a line from progress folding: links, mentions, tags, and chat cards. */
const PROGRESS_LINE_RICH = /https?:\/\/|[@#]\[|\[card:/u;

const LEADING_AGENT_MENTIONS = /^(?:\s*@\[[^\]\r\n]+\]\(agent:[^)\r\n]+\))+\s*/u;

export interface ChannelDirectoryAgent {
  id: string;
  name: string;
  avatarUrl?: string | null | undefined;
  avatarSeed?: string | undefined;
  avatarHue?: AvatarHue | null | undefined;
  sleepingSince?: number | string | null | undefined;
}

export interface ChannelDirectoryPerson {
  id: string;
  name: string;
  avatarUrl?: string | null | undefined;
  role?: "owner" | "admin" | "member" | undefined;
  online?: boolean | undefined;
}

export interface ChannelDirectoryReader {
  id: string | null;
  name: string;
  avatarUrl?: string | null | undefined;
}

/** Directory context needed to resolve message authors, mentions, and reactions. */
export interface ChannelDirectory {
  agents: readonly ChannelDirectoryAgent[];
  people: readonly ChannelDirectoryPerson[];
  isReader: (id: string) => boolean;
  reader: ChannelDirectoryReader;
  workingAgentIds?: ReadonlySet<string> | undefined;
  agentStates?: Readonly<Record<string, { kind: string }>> | undefined;
  /** Fallback names for people not in the active roster (such as former members). */
  names?: Readonly<Record<string, string>> | undefined;
}

/** Resolved display view of a channel message author or member. */
export interface ChannelMessageAuthorView {
  id: string;
  kind: "human" | "agent" | "system";
  name: string;
  avatarUrl?: string | null | undefined;
  avatarSeed?: string | undefined;
  avatarHue?: AvatarHue | null | undefined;
  presence?: "active" | "away" | "offline" | undefined;
  working?: boolean | undefined;
  mood?: "asleep" | undefined;
  external?: boolean | undefined;
  externalPlatform?: ChannelExternalPlatform | undefined;
}

/** Display view of one emoji reaction on a channel message. */
export interface ChannelReactionView {
  emoji: string;
  count: number;
  reacted: boolean;
  actors: readonly string[];
}

/** Display view of a message that one agent wrote for other agents. */
export interface ChannelAgentNoteView {
  to: readonly string[];
  summary: string;
  expandable: boolean;
}

/** Structural row contract accepted by `foldProgressRows`. */
export interface ChannelFoldableRow {
  key: string;
  entry: ChannelMessage;
  pending?: boolean | undefined;
  grouped: boolean;
  note?: ChannelAgentNoteView | null | undefined;
  broadcast?: { rootId: string; rootText: string | null } | null | undefined;
  steps?: { steps: readonly unknown[] } | null | undefined;
  progress?: readonly ChannelMessage[] | null | undefined;
}

export interface ApplyChannelMessageOptions {
  /** Skip thread-only replies (messages with `threadRootId` and `alsoInChannel !== true`). */
  skipThreadReplies?: boolean | undefined;
  /** Ignore messages older than the loaded window when earlier history has not been loaded. */
  hasOlder?: boolean | undefined;
  /** Keep index 0 pinned as the thread root when inserting replies into a thread page. */
  keepRootFirst?: boolean | undefined;
}

export interface RemoveChannelMessageOptions {
  /** When set, mark `deletedAt` in place instead of removing the message from the list. */
  deletedAt?: string | undefined;
}

function emailLocalPart(email: string | null | undefined): string | null {
  const local = email?.trim().split("@", 1)[0]?.trim();
  return local || null;
}

/** Returns the display name for a person: explicit name, email local part, or username. */
export function workspacePersonName(person: {
  name?: string | null | undefined;
  email?: string | null | undefined;
  username?: string | null | undefined;
}): string {
  const username = person.username?.trim() ?? "";
  return (
    person.name?.trim() ||
    emailLocalPart(person.email) ||
    (username.includes("@") ? emailLocalPart(username) : null) ||
    username
  );
}

function isDirectoryAgentWorking(directory: ChannelDirectory, agentId: string): boolean {
  if (directory.workingAgentIds?.has(agentId)) return true;
  return directory.agentStates?.[agentId]?.kind === "working";
}

function agentAuthorView(agent: ChannelDirectoryAgent, working: boolean): ChannelMessageAuthorView {
  return {
    id: agent.id,
    kind: "agent",
    name: agent.name,
    avatarUrl: agent.avatarUrl ?? null,
    ...(agent.avatarSeed !== undefined ? { avatarSeed: agent.avatarSeed } : {}),
    avatarHue: agent.avatarHue ?? null,
    working,
    ...(agent.sleepingSince !== undefined && agent.sleepingSince !== null && !working
      ? { mood: "asleep" as const }
      : {}),
  };
}

function personAuthorView(person: ChannelDirectoryPerson): ChannelMessageAuthorView {
  return {
    id: person.id,
    kind: "human",
    name: person.name,
    avatarUrl: person.avatarUrl ?? null,
    presence: person.online ? "active" : "offline",
  };
}

const agentMapCache = new WeakMap<
  readonly ChannelDirectoryAgent[],
  { length: number; byId: Map<string, ChannelDirectoryAgent> }
>();
const personMapCache = new WeakMap<
  readonly ChannelDirectoryPerson[],
  { length: number; byId: Map<string, ChannelDirectoryPerson> }
>();
const agentNoteListCache = new WeakMap<
  readonly { id: string; name: string }[],
  { length: number; sorted: readonly { id: string; name: string }[]; names: readonly string[] }
>();

function agentById(agents: readonly ChannelDirectoryAgent[], id: string): ChannelDirectoryAgent | undefined {
  let cached = agentMapCache.get(agents);
  if (!cached || cached.length !== agents.length) {
    const byId = new Map<string, ChannelDirectoryAgent>();
    for (const agent of agents) {
      if (!byId.has(agent.id)) byId.set(agent.id, agent);
    }
    cached = { length: agents.length, byId };
    agentMapCache.set(agents, cached);
  }
  return cached.byId.get(id);
}

function personById(people: readonly ChannelDirectoryPerson[], id: string): ChannelDirectoryPerson | undefined {
  let cached = personMapCache.get(people);
  if (!cached || cached.length !== people.length) {
    const byId = new Map<string, ChannelDirectoryPerson>();
    for (const person of people) {
      if (!byId.has(person.id)) byId.set(person.id, person);
    }
    cached = { length: people.length, byId };
    personMapCache.set(people, cached);
  }
  return cached.byId.get(id);
}

function indexedAgentNoteList(agents: readonly { id: string; name: string }[]) {
  let cached = agentNoteListCache.get(agents);
  if (!cached || cached.length !== agents.length) {
    cached = {
      length: agents.length,
      sorted: [...agents].sort((first, second) => second.name.length - first.name.length),
      names: agents.map((agent) => agent.name),
    };
    agentNoteListCache.set(agents, cached);
  }
  return cached;
}

/** Resolves a member id to an agent, the signed-in reader, a roster person, or a fallback name. */
export function memberById(directory: ChannelDirectory, id: string, fallbackName?: string): ChannelMessageAuthorView {
  const agent = agentById(directory.agents, id);
  if (agent) return agentAuthorView(agent, isDirectoryAgentWorking(directory, id));
  const person = personById(directory.people, id);
  if (directory.isReader(id)) {
    return {
      id,
      kind: "human",
      name: directory.reader.name || person?.name || workspacePersonName({ name: fallbackName }) || id,
      avatarUrl: directory.reader.avatarUrl ?? person?.avatarUrl ?? null,
      presence: "active",
    };
  }
  if (person) return personAuthorView(person);
  const stored = directory.names?.[id] ?? fallbackName;
  return {
    id,
    kind: "human",
    name: (stored && workspacePersonName({ username: stored })) || id,
    presence: "offline",
  };
}

/** Resolves the author of a channel message, handling external bridges, humans, agents, and system notices. */
export function messageAuthor(directory: ChannelDirectory, entry: ChannelMessage): ChannelMessageAuthorView {
  if (entry.externalAuthor) {
    return {
      id: `${entry.externalAuthor.platform}:${entry.externalAuthor.id}`,
      kind: "human",
      name: entry.externalAuthor.name,
      avatarUrl: entry.externalAuthor.avatarUrl ?? null,
      external: true,
      externalPlatform: entry.externalAuthor.platform,
    };
  }
  if (entry.author.kind === "member") {
    return memberById(directory, entry.author.id, entry.author.name);
  }
  const agent = agentById(directory.agents, entry.author.id);
  if (agent) return agentAuthorView(agent, isDirectoryAgentWorking(directory, agent.id));
  if (entry.author.kind === "coordinator" || entry.author.id === "system") {
    return { id: entry.author.id, kind: "system", name: entry.author.name };
  }
  return {
    id: entry.author.id,
    kind: "agent",
    name: entry.author.name,
    avatarSeed: entry.author.id,
  };
}

/** Returns the human member ids listed on a channel. */
export function humanIds(channel: ChannelWorkspaceFields): readonly string[] {
  return channel.humanMemberIds ?? [];
}

/** Returns true when the reader belongs to the channel, or when the channel predates member lists. */
export function readerJoined(directory: ChannelDirectory, channel: ChannelWorkspaceFields): boolean {
  const ids = humanIds(channel);
  return ids.length === 0 || ids.some((id) => directory.isReader(id));
}

/** Returns the members of a channel: people first, then agents. */
export function channelMembers(
  directory: ChannelDirectory,
  channel: ChannelWorkspaceFields & { members: readonly { agentId: string }[] },
): ChannelMessageAuthorView[] {
  return [
    ...humanIds(channel).map((id) => memberById(directory, id)),
    ...channel.members.map((member) => memberById(directory, member.agentId)),
  ];
}

/** Returns all members of a DM or group other than the reader. */
export function otherMembers(
  directory: ChannelDirectory,
  channel: ChannelWorkspaceFields & { members: readonly { agentId: string }[] },
): ChannelMessageAuthorView[] {
  return channelMembers(directory, channel).filter(
    (member) => !(member.kind === "human" && directory.isReader(member.id)),
  );
}

/** Returns the display title of a conversation: channel name or the names of the other DM members. */
export function conversationName(
  directory: ChannelDirectory,
  channel: ChannelWorkspaceFields & { name: string; members: readonly { agentId: string }[] },
): string {
  if (channelKind(channel) === "channel") return channel.name;
  const names = otherMembers(directory, channel).map((member) => member.name);
  return names.length ? names.join(", ") : channel.name;
}

/** Returns the agent id of a one-on-one DM with an agent, or null for channels and groups. */
export function soleAgentOf(
  directory: ChannelDirectory,
  channel: ChannelWorkspaceFields & { members: readonly { agentId: string }[] },
): string | null {
  if (channelKind(channel) === "channel") return null;
  const people = humanIds(channel).filter((id) => !directory.isReader(id));
  return people.length === 0 && channel.members.length === 1 ? (channel.members[0]?.agentId ?? null) : null;
}

/** Converts wire reactions on a message into display views with resolved actor names. */
export function reactionViews(
  directory: ChannelDirectory,
  reactions: readonly ChannelReaction[] | undefined,
): ChannelReactionView[] {
  return (reactions ?? []).map((reaction) => ({
    emoji: reaction.emoji,
    count: reaction.actors.length,
    reacted: reaction.actors.some((actor) => actor.kind === "member" && directory.isReader(actor.id)),
    actors: reaction.actors.map((actor) => memberById(directory, actor.id).name),
  }));
}

/** Returns true when the reader has already reacted with `emoji`. */
export function readerReacted(
  directory: ChannelDirectory,
  reactions: readonly ChannelReaction[] | undefined,
  emoji: string,
): boolean {
  return (
    reactions?.some(
      (reaction) =>
        reaction.emoji === emoji &&
        reaction.actors.some((actor) => actor.kind === "member" && directory.isReader(actor.id)),
    ) ?? false
  );
}

/** Optimistically adds or removes the reader's reaction on a message without mutating the input. */
export function toggleReactionOptimistic(
  message: ChannelMessage,
  emoji: string,
  readerId: string,
  isReader: (id: string) => boolean = (id) => id === readerId,
): { message: ChannelMessage; action: "add" | "remove" } {
  const existing = message.reactions ?? [];
  const reacted = existing.some(
    (reaction) =>
      reaction.emoji === emoji && reaction.actors.some((actor) => actor.kind === "member" && isReader(actor.id)),
  );
  const reactions: ChannelReaction[] = [];
  for (const reaction of existing) {
    if (reaction.emoji !== emoji) {
      reactions.push(reaction);
      continue;
    }
    const actors = reacted
      ? reaction.actors.filter((actor) => !(actor.kind === "member" && isReader(actor.id)))
      : [...reaction.actors, { kind: "member" as const, id: readerId }];
    if (actors.length > 0) reactions.push({ ...reaction, actors });
  }
  if (!reacted && !reactions.some((reaction) => reaction.emoji === emoji)) {
    reactions.push({ emoji, actors: [{ kind: "member", id: readerId }] });
  }
  return {
    message: { ...message, reactions },
    action: reacted ? "remove" : "add",
  };
}

function compareChannelMessages(left: ChannelMessage, right: ChannelMessage): number {
  if (left.sequence !== right.sequence) return left.sequence - right.sequence;
  if (left.message.createdAt !== right.message.createdAt) {
    return left.message.createdAt < right.message.createdAt ? -1 : 1;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * Upserts a live `channel-message` event into a message list in place.
 * Preserves existing sort order by sequence, timestamp, and id without requiring a full page reload.
 */
export function applyChannelMessageEvent(
  messages: readonly ChannelMessage[],
  message: ChannelMessage,
  options: ApplyChannelMessageOptions = {},
): ChannelMessage[] {
  if (options.skipThreadReplies && isChannelThreadReply(message)) return [...messages];
  const index = messages.findIndex((entry) => entry.id === message.id);
  if (index >= 0) {
    const next = [...messages];
    next[index] = message;
    return next;
  }
  const first = messages[0];
  if (options.hasOlder && first && message.sequence < first.sequence) return [...messages];
  const minIndex = options.keepRootFirst && messages.length > 0 ? 1 : 0;
  let at = messages.length;
  while (at > minIndex) {
    const previous = messages[at - 1];
    if (!previous || compareChannelMessages(previous, message) <= 0) break;
    at -= 1;
  }
  const next = [...messages];
  next.splice(at, 0, message);
  return next;
}

/**
 * Applies a `channel-message-removed` event in place by removing the message or marking `deletedAt`.
 */
export function removeChannelMessageEvent(
  messages: readonly ChannelMessage[],
  messageId: string,
  options: RemoveChannelMessageOptions = {},
): ChannelMessage[] {
  const index = messages.findIndex((entry) => entry.id === messageId);
  if (index < 0) return [...messages];
  const next = [...messages];
  if (options.deletedAt !== undefined) {
    const current = next[index];
    if (current) next[index] = { ...current, deletedAt: options.deletedAt };
    return next;
  }
  next.splice(index, 1);
  return next;
}

/** Returns true when a channel message is an assistant commentary step folded into a step trail. */
export function isStepEntry(entry: ChannelMessage): boolean {
  return entry.message.author === "assistant" && entry.message.itemType === "commentary";
}

/** Returns true when a channel message is rendered in the transcript. */
export function visibleEntry(entry: ChannelMessage): boolean {
  if (isStepEntry(entry)) return false;
  if (parseChannelRoutingConversationEventItemType(entry.message.itemType)) return false;
  if (entry.deletedAt) return (entry.threadSummary?.replyCount ?? 0) > 0;
  return Boolean(
    entry.message.text.trim() ||
      entry.message.attachments?.length ||
      entry.message.questionPrompt ||
      (entry.threadSummary?.replyCount ?? 0) > 0,
  );
}

/** Returns the original uncondensed agent text when a message was condensed by the host, else null. */
export function condensedOriginalText(entry: ChannelMessage): string | null {
  const original = entry.condensed?.original ?? entry.message.condensed?.original;
  return original && original.trim().length > 0 ? original : null;
}

/** Returns true when the host condensed an agent's long answer on this message. */
export function isCondensedMessage(entry: ChannelMessage): boolean {
  return condensedOriginalText(entry) !== null;
}

/** Returns plain one-line preview text for a channel message. */
export function previewText(text: string, limit = 160): string {
  const plain = markdownPlainText(
    text.replace(/([@#])\[([^\]\r\n]+)\]\((?:agent|skill|mcp|quote|member|channel)(?:\+uri)?:[^)\r\n]+\)/gu, "$1$2"),
  )
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length > limit ? `${plain.slice(0, limit - 1)}…` : plain;
}

/** Returns all people names in the directory, used to detect when an agent speaks directly to a person. */
export function peopleNames(directory: ChannelDirectory): string[] {
  return [
    directory.reader.name,
    ...directory.people.map((person) => person.name),
    ...Object.values(directory.names ?? {}),
  ].filter(Boolean);
}

/**
 * Resolves whether an agent message is an inter-agent note and returns its one-line summary view.
 * Handles explicit host `agentNote` metadata as well as legacy handoff and subtask notes.
 */
export function agentNoteOf(
  entry: ChannelMessage,
  agents: readonly { id: string; name: string }[],
  tasks: ReadonlyMap<string, ChannelTask>,
  people: readonly string[] = [],
): ChannelAgentNoteView | null {
  if (entry.author.kind !== "agent" || entry.deletedAt || entry.message.questionPrompt) return null;
  if (entry.audience === "people") return null;
  const text = entry.message.text;
  const view = (to: readonly string[], summary: string, body: string): ChannelAgentNoteView | null => {
    const line = summary.trim();
    if (!line || to.length === 0) return null;
    const plain = previewText(body.replace(LEADING_AGENT_MENTIONS, ""), 100_000);
    return {
      to,
      summary: line,
      expandable: Boolean(entry.message.attachments?.length) || (plain !== line && plain !== line.replace(/…$/u, "")),
    };
  };
  if (entry.agentNote) return view(entry.agentNote.to, entry.agentNote.summary, text);
  if (entry.message.status === "streaming" || entry.message.itemType) return null;
  const agentList = indexedAgentNoteList(agents);
  if (entry.message.author === "system" && entry.taskId) {
    const recipient = agentList.sorted.find(
      (agent) => agent.id !== entry.author.id && agent.name && text.startsWith(`${agent.name}: `),
    );
    if (recipient) {
      const task = text.slice(recipient.name.length + 2);
      return view([recipient.id], channelAgentNoteLine(task, [recipient.name]), task);
    }
  }
  const task = entry.taskId ? tasks.get(entry.taskId) : undefined;
  const parent = task?.parentTaskId ? tasks.get(task.parentTaskId) : undefined;
  const assigner = parent?.ownerAgentId;
  if (entry.message.author !== "assistant" || !assigner || assigner === entry.author.id) return null;
  const briefs = [task?.instruction ?? "", parent.instruction];
  if (addressesPerson(text, { people, agents: agentList.names, briefs })) return null;
  return view([assigner], channelAgentNoteLine(text), text);
}

/** Creates a page-scoped `agentNoteOf` resolver with a pre-indexed task map. */
export function agentNotes(
  agents: readonly { id: string; name: string }[],
  tasks: readonly ChannelTask[],
  people: readonly string[] = [],
): (entry: ChannelMessage) => ChannelAgentNoteView | null {
  indexedAgentNoteList(agents);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return (entry) => agentNoteOf(entry, agents, byId, people);
}

/** Filters out `channel_result` notes that restate an assistant answer already posted in the same turn. */
export function withoutRestatedResults(
  entries: readonly ChannelMessage[],
  membersAnswer = true,
): readonly ChannelMessage[] {
  if (!membersAnswer) return entries;
  if (!entries.some((entry) => entry.id.startsWith(CHANNEL_RESULT_MESSAGE_PREFIX))) return entries;
  const byTurn = new Map<string, ChannelMessage[]>();
  for (const entry of entries) {
    const turnId = entry.message.turnId;
    if (!turnId) continue;
    const turn = byTurn.get(turnId);
    if (turn) turn.push(entry);
    else byTurn.set(turnId, [entry]);
  }
  return entries.filter((entry) => !isRestatedChannelResult(entry, byTurn.get(entry.message.turnId ?? "") ?? [], true));
}

/** Returns true when a message row is a short standalone agent progress line eligible for folding. */
export function isProgressLine(row: ChannelFoldableRow): boolean {
  const entry = row.entry;
  const text = entry.message.text.trim();
  return (
    !row.pending &&
    !row.note &&
    !row.broadcast &&
    !row.steps &&
    entry.author.kind === "agent" &&
    !entry.deletedAt &&
    !entry.threadSummary &&
    !entry.pinned &&
    !entry.condensed &&
    !entry.message.condensed &&
    !entry.message.questionPrompt &&
    entry.message.status !== "streaming" &&
    entry.audience !== "people" &&
    !(entry.mentions?.length ?? 0) &&
    !(entry.message.attachments?.length ?? 0) &&
    !(entry.reactions?.length ?? 0) &&
    text.length > 0 &&
    text.length <= PROGRESS_LINE_MAX &&
    !text.includes("\n") &&
    !PROGRESS_LINE_RICH.test(text)
  );
}

/**
 * Folds consecutive runs of short agent progress lines (`PROGRESS_FOLD_MIN` or more):
 * the first row keeps intermediate entries in `progress`, and the newest row stays visible below it.
 */
export function foldProgressRows<T extends ChannelFoldableRow>(
  rows: readonly T[],
  options: { keepId?: string | undefined } = {},
): T[] {
  const progressLine = (row: T) => row.entry.id !== options.keepId && isProgressLine(row);
  const out: T[] = [];
  let index = 0;
  while (index < rows.length) {
    const head = rows[index];
    if (!head) break;
    let end = index + 1;
    if (progressLine(head)) {
      while (end < rows.length) {
        const next = rows[end];
        if (!next?.grouped || next.entry.author.id !== head.entry.author.id || !progressLine(next)) break;
        end += 1;
      }
    }
    const run = end - index;
    if (run >= PROGRESS_FOLD_MIN) {
      const folded = rows.slice(index + 1, end - 1).map((row) => row.entry);
      const last = rows[end - 1];
      out.push({ ...head, key: `progress:${head.key}`, progress: folded });
      if (last) out.push(last);
    } else {
      out.push(...rows.slice(index, end));
    }
    index = end;
  }
  return out;
}

/** Returns all channel messages represented by a row, including folded progress entries. */
export function rowMessages(row: Pick<ChannelFoldableRow, "entry" | "progress">): readonly ChannelMessage[] {
  return row.progress?.length ? [row.entry, ...row.progress] : [row.entry];
}

/** Returns the ids of agents currently under consideration by the answer gate on recent messages. */
export function thinkingAgents(entries: readonly ChannelMessage[]): string[] {
  const ids = new Set<string>();
  for (const entry of entries.slice(-20)) {
    for (const id of entry.gatePending ?? []) ids.add(id);
  }
  return [...ids];
}

/** Returns the ids of agents with a running channel task or an actively streaming reply. */
export function workingAgents(
  entries: readonly ChannelMessage[],
  tasks: readonly { state: string; ownerAgentId: string | null }[],
): string[] {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (task.state === "running" && task.ownerAgentId) ids.add(task.ownerAgentId);
  }
  for (const entry of entries.slice(-30)) {
    if (entry.author.kind === "agent" && entry.message.status === "streaming") ids.add(entry.author.id);
  }
  return [...ids];
}

/** Returns whether a channel message mentions the reader directly or via `@channel` / `@here`. */
export function mentionsReader(directory: ChannelDirectory, entry: ChannelMessage): boolean {
  if (entry.author.kind === "member" && directory.isReader(entry.author.id)) return false;
  if (entry.mentions === undefined && draftBroadcast(entry.message.text) !== null) return true;
  const mentions =
    entry.mentions ??
    chatTagReferences(entry.message.text)
      .filter((reference) => reference.kind === "member")
      .map((reference) => ({ kind: "member" as const, id: reference.id }));
  return mentions.some(
    (mention) =>
      mention.kind === "channel" ||
      mention.kind === "here" ||
      (mention.kind === "member" && directory.isReader(mention.id ?? "")),
  );
}

/** Detects `@channel`, `@everyone`, or `@here` broadcast keywords in draft text. */
export function draftBroadcast(text: string): "channel" | "here" | null {
  const match = /(?:^|[^\w@])@(channel|everyone|here)\b/iu.exec(text);
  if (!match?.[1]) return null;
  return match[1].toLowerCase() === "here" ? "here" : "channel";
}

/**
 * Returns the grouping key for an inbox activity item.
 * Replies from one actor in one channel thread share a group key; all other items stay individual.
 */
export function activityGroupKey(
  item: Pick<WorkspaceActivityItem, "id" | "kind" | "channelId" | "threadRootId" | "actor">,
): string {
  return item.kind === "reply" ? `reply\n${item.channelId}\n${item.threadRootId ?? ""}\n${item.actor.id}` : item.id;
}
