/*
 * The workspace view as data: who the members are, which rows the sidebar shows, and how a channel
 * page becomes Slack-style message rows. Every function here is a function of the channel data and
 * the directory of people and agents, so the desktop and the browser client build the same view.
 */

import { addressesPerson, channelAgentNoteLine } from "@openbot/contracts/channel-agent-note";
import { chatTagReferences } from "@openbot/contracts/chat-tag-references";
import {
  CHANNEL_RESULT_MESSAGE_PREFIX,
  type ChannelMessage,
  type ChannelReaction,
  type ChannelSummary,
  type ChannelTask,
  type ChannelWorkspaceFields,
  channelKind,
  channelVisibility,
  isChannelThreadReply,
  isRestatedChannelResult,
  parseChannelRoutingConversationEventItemType,
  type WorkspaceActivityItem,
  type WorkspaceAgentExchangeMessage,
} from "@openbot/contracts/ipc";
import { markdownPlainText } from "@openbot/contracts/markdown-preview-text";
import type { AgentProfile } from "@openbot/ui/data";
import type { SidebarAgentState } from "@openbot/ui/features/sidebar/sidebar-types";
import type { SidebarChannel, SidebarDirectMessage } from "@openbot/ui/features/workspace/WorkspaceSidebar";
import type {
  AgentStepView,
  MessageSegment,
  ThreadSummary,
  WorkspaceArtifact,
  WorkspaceMember,
  WorkspaceReaction,
} from "@openbot/ui/features/workspace/workspace-types";

/** A human of the team, as the presence roster names them. */
export interface WorkspacePerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  role: "owner" | "admin" | "member";
  online: boolean;
}

/** Who and what the workspace knows: the people, the agents, and which ids are the reader. */
export interface WorkspaceDirectory {
  agents: readonly AgentProfile[];
  people: readonly WorkspacePerson[];
  /** Optional O(1) index of `agents` by id. Falls back to a cached map when omitted. */
  agentsById?: ReadonlyMap<string, AgentProfile> | undefined;
  /** Optional O(1) index of `people` by id. Falls back to a cached map when omitted. */
  peopleById?: ReadonlyMap<string, WorkspacePerson> | undefined;
  /** Whether an author or member id stands for the reader. */
  isReader: (id: string) => boolean;
  reader: { id: string | null; name: string; avatarUrl: string | null };
  agentStates: Readonly<Record<string, SidebarAgentState>>;
  /** Names that messages carry for people the roster does not list, such as people who left. */
  names?: Readonly<Record<string, string>> | undefined;
}

const agentIndexCache = new WeakMap<readonly AgentProfile[], ReadonlyMap<string, AgentProfile>>();
const personIndexCache = new WeakMap<readonly WorkspacePerson[], ReadonlyMap<string, WorkspacePerson>>();

/** Builds an O(1) lookup map from an agent roster, keeping the first entry per id. */
export function indexAgents(agents: readonly AgentProfile[]): ReadonlyMap<string, AgentProfile> {
  const byId = new Map<string, AgentProfile>();
  for (const agent of agents) {
    if (!byId.has(agent.id)) byId.set(agent.id, agent);
  }
  return byId;
}

/** Builds an O(1) lookup map from a people roster, keeping the first entry per id. */
export function indexPeople(people: readonly WorkspacePerson[]): ReadonlyMap<string, WorkspacePerson> {
  const byId = new Map<string, WorkspacePerson>();
  for (const person of people) {
    if (!byId.has(person.id)) byId.set(person.id, person);
  }
  return byId;
}

/** O(1) map of the directory's agents by id. */
export function agentsById(directory: WorkspaceDirectory): ReadonlyMap<string, AgentProfile> {
  if (directory.agentsById) return directory.agentsById;
  const cached = agentIndexCache.get(directory.agents);
  if (cached) return cached;
  const built = indexAgents(directory.agents);
  agentIndexCache.set(directory.agents, built);
  return built;
}

/** O(1) map of the directory's people by id. */
export function peopleById(directory: WorkspaceDirectory): ReadonlyMap<string, WorkspacePerson> {
  if (directory.peopleById) return directory.peopleById;
  const cached = personIndexCache.get(directory.people);
  if (cached) return cached;
  const built = indexPeople(directory.people);
  personIndexCache.set(directory.people, built);
  return built;
}

/** Field-by-field comparison for people rosters. */
export function samePeople(left: readonly WorkspacePerson[], right: readonly WorkspacePerson[]): boolean {
  if (left === right) return true;
  return (
    left.length === right.length &&
    left.every((person, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        person.id === other.id &&
        person.name === other.name &&
        person.avatarUrl === other.avatarUrl &&
        person.role === other.role &&
        person.online === other.online
      );
    })
  );
}

/** Field-by-field comparison for one agent's live sidebar state. */
export function sameAgentState(left: SidebarAgentState | undefined, right: SidebarAgentState | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;
  switch (left.kind) {
    case "working":
    case "responded":
      return true;
    case "unread":
      return right.kind === "unread" && left.count === right.count;
    case "waiting":
      return right.kind === "waiting" && left.reason === right.reason && left.detail === right.detail;
    case "routine":
      return right.kind === "routine" && left.phase === right.phase && left.count === right.count;
    case "limited":
      return right.kind === "limited" && left.resetsAt === right.resetsAt;
  }
}

/** Field-by-field comparison for a full map of live sidebar agent states. */
export function sameAgentStates(
  left: Readonly<Record<string, SidebarAgentState>>,
  right: Readonly<Record<string, SidebarAgentState>>,
): boolean {
  if (left === right) return true;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => sameAgentState(left[key], right[key]));
}

/** The sidebar row id of an agent's DM that has no channel yet. */
export const AGENT_DM_PREFIX = "agent:";

/** The gap after which a message of the same author starts a new group, as in Slack. */
const GROUP_GAP_MS = 5 * 60_000;

export function agentWorking(directory: WorkspaceDirectory, agentId: string): boolean {
  return directory.agentStates[agentId]?.kind === "working";
}

export function agentMember(agent: AgentProfile, working = false): WorkspaceMember {
  return {
    id: agent.id,
    kind: "agent",
    name: agent.name,
    avatarUrl: agent.avatarUrl ?? null,
    avatarSeed: agent.avatarSeed,
    avatarHue: agent.avatarHue ?? null,
    working,
    // A sleeping agent's face sleeps, unless the turn it finishes still runs.
    ...(agent.sleepingSince !== undefined && !working ? { mood: "asleep" as const } : {}),
  };
}

export function personMember(person: WorkspacePerson): WorkspaceMember {
  return {
    id: person.id,
    kind: "human",
    name: person.name,
    avatarUrl: person.avatarUrl,
    presence: person.online ? "active" : "offline",
  };
}

/** The part of an email address before the `@`, or null for an empty one. */
function emailLocalPart(email: string | null | undefined): string | null {
  const local = email?.trim().split("@", 1)[0]?.trim();
  return local || null;
}

/**
 * The name the workspace shows for a person: their name, else the start of their email address, as
 * the account menu names the signed-in account. A username that is an email address is shortened too.
 */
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

/**
 * The member an id names: an agent, the reader, a person of the roster, or the name the record
 * carries. The reader comes before the roster: the roster can name them by their email address, and
 * the reader carries the account's name and photo.
 */
export function memberById(directory: WorkspaceDirectory, id: string, fallbackName?: string): WorkspaceMember {
  const agent = agentsById(directory).get(id);
  if (agent) return agentMember(agent, agentWorking(directory, id));
  const person = peopleById(directory).get(id);
  if (directory.isReader(id))
    return {
      id,
      kind: "human",
      name: directory.reader.name || person?.name || workspacePersonName({ name: fallbackName }) || id,
      avatarUrl: directory.reader.avatarUrl ?? person?.avatarUrl ?? null,
      presence: "active",
    };
  if (person) return personMember(person);
  const stored = directory.names?.[id] ?? fallbackName;
  return { id, kind: "human", name: (stored && workspacePersonName({ username: stored })) || id, presence: "offline" };
}

/** The author of a channel message, with the external mark for a person a bridge brought. */
export function messageAuthor(directory: WorkspaceDirectory, entry: ChannelMessage): WorkspaceMember {
  if (entry.externalAuthor)
    return {
      id: `${entry.externalAuthor.platform}:${entry.externalAuthor.id}`,
      kind: "human",
      name: entry.externalAuthor.name,
      avatarUrl: entry.externalAuthor.avatarUrl ?? null,
      external: true,
    };
  if (entry.author.kind === "member") return memberById(directory, entry.author.id, entry.author.name);
  const agent = agentsById(directory).get(entry.author.id);
  return agent
    ? agentMember(agent, agentWorking(directory, agent.id))
    : { id: entry.author.id, kind: "agent", name: entry.author.name, avatarSeed: entry.author.id };
}

/** The people ids of a channel. */
export function humanIds(channel: ChannelWorkspaceFields): readonly string[] {
  return channel.humanMemberIds ?? [];
}

/**
 * Whether the reader is in the channel. A channel from before the workspace lists no people: every
 * member of the server reads it, as before.
 */
export function readerJoined(directory: WorkspaceDirectory, channel: ChannelWorkspaceFields): boolean {
  const ids = humanIds(channel);
  return ids.length === 0 || ids.some((id) => directory.isReader(id));
}

/** The members of a channel: its people first, then its agents. */
export function channelMembers(
  directory: WorkspaceDirectory,
  channel: ChannelWorkspaceFields & { members: readonly { agentId: string }[] },
): WorkspaceMember[] {
  return [
    ...humanIds(channel).map((id) => memberById(directory, id)),
    ...channel.members.map((member) => memberById(directory, member.agentId)),
  ];
}

/** `@channel`, `@everyone` or `@here` in a draft: the broadcast it sends, or null. */
export function draftBroadcast(text: string): "channel" | "here" | null {
  const match = /(?:^|[^\w@])@(channel|everyone|here)\b/iu.exec(text);
  if (!match?.[1]) return null;
  return match[1].toLowerCase() === "here" ? "here" : "channel";
}

/**
 * How many people a broadcast in the channel notifies: its people but the reader. Agents do not
 * count. A channel from before the workspace lists no people, so every person of the server reads it.
 */
export function broadcastAudience(
  directory: WorkspaceDirectory,
  channel: ChannelWorkspaceFields,
  serverPeopleIds: readonly string[],
): number {
  const ids = humanIds(channel);
  return (ids.length ? ids : serverPeopleIds).filter((id) => !directory.isReader(id)).length;
}

/** The other members of a DM or a group: everyone but the reader. */
export function otherMembers(
  directory: WorkspaceDirectory,
  channel: ChannelWorkspaceFields & { members: readonly { agentId: string }[] },
): WorkspaceMember[] {
  return channelMembers(directory, channel).filter(
    (member) => !(member.kind === "human" && directory.isReader(member.id)),
  );
}

/** The name of a conversation: the channel name, or the names of the others in a DM. */
export function conversationName(
  directory: WorkspaceDirectory,
  channel: ChannelWorkspaceFields & { name: string; members: readonly { agentId: string }[] },
): string {
  if (channelKind(channel) === "channel") return channel.name;
  const names = otherMembers(directory, channel).map((member) => member.name);
  return names.length ? names.join(", ") : channel.name;
}

/** The agent of a DM with one agent and no other person, or null. */
export function soleAgentOf(
  directory: WorkspaceDirectory,
  channel: ChannelWorkspaceFields & { members: readonly { agentId: string }[] },
): string | null {
  if (channelKind(channel) === "channel") return null;
  const people = humanIds(channel).filter((id) => !directory.isReader(id));
  return people.length === 0 && channel.members.length === 1 ? (channel.members[0]?.agentId ?? null) : null;
}

/** The channels of the sidebar: named channels the reader is in, by name. */
export function sidebarChannels(
  directory: WorkspaceDirectory,
  summaries: readonly ChannelSummary[],
  mentions: Readonly<Record<string, number>>,
): SidebarChannel[] {
  return summaries
    .filter((channel) => !channel.archived && channelKind(channel) === "channel" && readerJoined(directory, channel))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      visibility: channelVisibility(channel),
      unread: channel.unreadCount > 0,
      mentionCount: mentions[channel.id] ?? 0,
      activityAt: channel.lastMessage ? Date.parse(channel.lastMessage.at) : Date.parse(channel.createdAt),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export interface DirectMessagesInput {
  directory: WorkspaceDirectory;
  summaries: readonly ChannelSummary[];
  /** Whether the reader's DM with an agent is its main chat: the owner's always, another person's when shared. */
  agentDmIsMainChat: (agentId: string) => boolean;
  hiddenAgentIds: ReadonlySet<string>;
  /** The agents the reader may open a DM with, when the host says. Null: every agent it shows. */
  dmAgentIds?: ReadonlySet<string> | null | undefined;
  /** The DMs the reader closed. A DM channel with a new message shows again. */
  closed?: ReadonlySet<string> | undefined;
  /** Whether the row of an agent with no DM channel shows. Absent: every agent's row shows. */
  showAgentRow?: ((agentId: string) => boolean) | undefined;
}

/**
 * The DMs of the sidebar: the DM and group channels, newest first, then one row for each agent the
 * reader has no DM channel with. For the owner an agent's row opens its main chat, so the owner's DM
 * channels with one agent stay out unless they hold messages.
 */
export function sidebarDirectMessages(input: DirectMessagesInput): SidebarDirectMessage[] {
  const { directory } = input;
  const rows: { row: SidebarDirectMessage; at: number }[] = [];
  const agentsWithChannel = new Set<string>();
  for (const channel of input.summaries) {
    const kind = channelKind(channel);
    if (channel.archived || kind === "channel" || !readerJoined(directory, channel)) continue;
    if (input.closed?.has(channel.id) && channel.unreadCount === 0) continue;
    const soleAgent = soleAgentOf(directory, channel);
    if (soleAgent && input.agentDmIsMainChat(soleAgent) && !channel.lastMessage) continue;
    if (soleAgent && !input.agentDmIsMainChat(soleAgent)) agentsWithChannel.add(soleAgent);
    const members = otherMembers(directory, channel);
    const at = channel.lastMessage ? Date.parse(channel.lastMessage.at) : Date.parse(channel.createdAt);
    rows.push({
      row: {
        id: channel.id,
        kind: kind === "group" ? "group" : "dm",
        members: members.length ? members : [memberById(directory, directory.reader.id ?? "", directory.reader.name)],
        unread: channel.unreadCount > 0,
        mentionCount: channel.unreadCount,
        activityAt: at,
      },
      at,
    });
  }
  rows.sort((left, right) => right.at - left.at);
  const agentRows = directory.agents
    .filter(
      (agent) =>
        !input.hiddenAgentIds.has(agent.id) &&
        !agentsWithChannel.has(agent.id) &&
        (input.dmAgentIds?.has(agent.id) ?? true) &&
        (input.showAgentRow?.(agent.id) ?? true),
    )
    .map((agent): SidebarDirectMessage => {
      const state = directory.agentStates[agent.id];
      const unread = state?.kind === "unread" ? state.count : state?.kind === "waiting" ? 1 : 0;
      return {
        id: `${AGENT_DM_PREFIX}${agent.id}`,
        kind: "dm",
        members: [agentMember(agent, state?.kind === "working")],
        unread: unread > 0 || state?.kind === "responded",
        mentionCount: input.agentDmIsMainChat(agent.id) ? unread : 0,
        ...(state?.kind === "waiting" ? { needsYou: true } : {}),
      };
    });
  return [...rows.map((entry) => entry.row), ...agentRows];
}

/** A thinking or narration part of an agent's turn: it folds into the steps above the answer. */
export function isStepEntry(entry: ChannelMessage): boolean {
  return entry.message.author === "assistant" && entry.message.itemType === "commentary";
}

/** A message the transcript draws: text, files, a question, or a deleted message that keeps replies. */
export function visibleEntry(entry: ChannelMessage): boolean {
  if (isStepEntry(entry)) return false;
  // A lead's routing receipt ("Assigned to …") is internal bookkeeping: the answer itself says who
  // replied, so the transcript does not show which member the lead picked.
  if (parseChannelRoutingConversationEventItemType(entry.message.itemType)) return false;
  if (entry.deletedAt) return (entry.threadSummary?.replyCount ?? 0) > 0;
  return Boolean(
    entry.message.text.trim() ||
      entry.message.attachments?.length ||
      entry.message.questionPrompt ||
      (entry.threadSummary?.replyCount ?? 0) > 0,
  );
}

/**
 * The message that shows for a linked one, such as a search result. A step of an agent's turn has no
 * row outside debug mode: it shows as the answer of its turn, else as the next message drawn after it.
 */
export function shownMessageId(entries: readonly ChannelMessage[], id: string): string {
  const index = entries.findIndex((entry) => entry.id === id);
  const linked = entries[index];
  if (!linked || !isStepEntry(linked)) return id;
  const turnId = linked.message.turnId;
  const answer = turnId
    ? entries.find(
        (entry) =>
          entry.author.id === linked.author.id &&
          entry.message.turnId === turnId &&
          !isStepEntry(entry) &&
          visibleEntry(entry),
      )
    : undefined;
  return (answer ?? entries.slice(index + 1).find(visibleEntry))?.id ?? id;
}

/** In debug mode, a routing receipt of a lead shows too. */
function debugVisibleEntry(entry: ChannelMessage): boolean {
  return Boolean(parseChannelRoutingConversationEventItemType(entry.message.itemType) && entry.message.text.trim());
}

export interface WorkspaceStepTrailView {
  steps: AgentStepView[];
  durationMs?: number | undefined;
  streaming: boolean;
}

/** One row of the message list. Dividers ride on the row they stand above, so a row is a message. */
export interface WorkspaceMessageRowModel {
  key: string;
  /** The message, or the last step of a turn that has no answer yet. */
  entry: ChannelMessage;
  /** A turn that works and has not answered: the row shows its steps only. */
  pending: boolean;
  grouped: boolean;
  /** The start of a day: a divider stands above the row. */
  dayStart: number | null;
  /** The first unread message: the "new" divider stands above the row. */
  firstUnread: boolean;
  steps: WorkspaceStepTrailView | null;
  /**
   * A thread reply also sent to the channel, as Slack's "replied to a thread": the root it answers,
   * with the start of its text when the root is loaded. Null for every other row.
   */
  broadcast?: { rootId: string; rootText: string | null } | null;
  /** A message between agents: the row is one line, the summary, and opens the full text. */
  note?: WorkspaceAgentNoteView | null;
  /**
   * A run of short progress lines of one agent ("Checked the plan table of rival 4."): the row shows
   * the first, folds the ones after it into "N more updates", and the newest shows as its own row.
   */
  progress?: readonly ChannelMessage[] | null;
}

/** A message that an agent wrote for other agents, as the people see it: who it is for, and one line. */
export interface WorkspaceAgentNoteView {
  to: readonly string[];
  summary: string;
  /** The text says more than the line, so the row opens to show it. */
  expandable: boolean;
}

const LEADING_AGENT_MENTIONS = /^(?:\s*@\[[^\]\r\n]+\]\(agent:[^)\r\n]+\))+\s*/u;

/** The names of the people of the workspace, the reader's too: a message that opens with one speaks to people. */
export function peopleNames(directory: WorkspaceDirectory): string[] {
  return [
    directory.reader.name,
    ...directory.people.map((person) => person.name),
    ...Object.values(directory.names ?? {}),
  ].filter(Boolean);
}

interface AgentNoteLookup {
  sorted?: readonly { id: string; name: string }[];
  names?: readonly string[];
}

/** `agentNoteOf` for the messages of one page: the agents and the tasks it reads stay the same. */
export function agentNotes(
  agents: readonly { id: string; name: string }[],
  tasks: readonly ChannelTask[],
  people: readonly string[] = [],
): (entry: ChannelMessage) => WorkspaceAgentNoteView | null {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const lookup: AgentNoteLookup = {};
  return (entry) => resolveAgentNote(entry, agents, byId, people, lookup);
}

/**
 * Whether a channel message is one agent talking to others, and how its row reads. The host marks
 * such a message (`agentNote`): a handoff, a brief that assigns work, a relayed message, a subtask
 * result. A message stored before that mark is read from its shape: a handoff note ("Designer: …")
 * of an agent, or the answer of a subtask, whose task an agent assigned, unless it opens with the
 * name of a person (`people`). A question for the people, a message that the host marks as for the
 * people (`audience`) and a deleted message are never notes.
 */
export function agentNoteOf(
  entry: ChannelMessage,
  agents: readonly { id: string; name: string }[],
  tasks: ReadonlyMap<string, ChannelTask>,
  people: readonly string[] = [],
): WorkspaceAgentNoteView | null {
  return resolveAgentNote(entry, agents, tasks, people, {});
}

function resolveAgentNote(
  entry: ChannelMessage,
  agents: readonly { id: string; name: string }[],
  tasks: ReadonlyMap<string, ChannelTask>,
  people: readonly string[],
  lookup: AgentNoteLookup,
): WorkspaceAgentNoteView | null {
  if (entry.author.kind !== "agent" || entry.deletedAt || entry.message.questionPrompt) return null;
  if (entry.audience === "people") return null;
  const text = entry.message.text;
  const view = (to: readonly string[], summary: string, body: string): WorkspaceAgentNoteView | null => {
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
  // A handoff written before the mark: "<recipient>: <task>", a system note of the assigning agent.
  if (entry.message.author === "system" && entry.taskId) {
    lookup.sorted ??= [...agents].sort((first, second) => second.name.length - first.name.length);
    const recipient = lookup.sorted.find(
      (agent) => agent.id !== entry.author.id && agent.name && text.startsWith(`${agent.name}: `),
    );
    if (recipient) {
      const task = text.slice(recipient.name.length + 2);
      return view([recipient.id], channelAgentNoteLine(task, [recipient.name]), task);
    }
  }
  // The answer of a subtask goes to the agent that assigned it, which answers the people.
  const task = entry.taskId ? tasks.get(entry.taskId) : undefined;
  const parent = task?.parentTaskId ? tasks.get(task.parentTaskId) : undefined;
  const assigner = parent?.ownerAgentId;
  if (entry.message.author !== "assistant" || !assigner || assigner === entry.author.id) return null;
  // A result that opens with a person's name, "Alejandro, rehice el copy…", answers the people.
  const briefs = [task?.instruction ?? "", parent.instruction];
  lookup.names ??= agents.map((agent) => agent.name);
  if (addressesPerson(text, { people, agents: lookup.names, briefs })) return null;
  return view([assigner], channelAgentNoteLine(text), text);
}

function stepLabel(entry: ChannelMessage): string {
  const line =
    markdownPlainText(entry.message.text)
      .split("\n")
      .find((text) => text.trim()) ?? "";
  return line.trim().slice(0, 160);
}

function stepsOf(turn: readonly ChannelMessage[], answer: ChannelMessage | null): WorkspaceStepTrailView {
  const streaming = turn.some((entry) => entry.message.status === "streaming") || answer === null;
  const first = turn[0];
  const end = answer ?? turn.at(-1);
  const durationMs =
    first && end ? Math.max(0, Date.parse(end.message.createdAt) - Date.parse(first.message.createdAt)) : undefined;
  return {
    steps: turn.map((entry, index) => ({
      id: entry.id,
      kind: "think",
      label: stepLabel(entry),
      status:
        entry.message.status === "failed" ? "failed" : streaming && index === turn.length - 1 ? "running" : "done",
    })),
    durationMs: durationMs || undefined,
    streaming,
  };
}

/** The time and the local day of each send time that the lists parsed: a long channel has thousands. */
const sendTimes = new Map<string, { at: number; day: number }>();
const SEND_TIME_CACHE_LIMIT = 20_000;

function sendTime(createdAt: string): { at: number; day: number } {
  const known = sendTimes.get(createdAt);
  if (known) return known;
  const at = Date.parse(createdAt);
  const date = new Date(at);
  const value = { at, day: date.getFullYear() * 10_000 + date.getMonth() * 100 + date.getDate() };
  if (sendTimes.size >= SEND_TIME_CACHE_LIMIT) sendTimes.clear();
  sendTimes.set(createdAt, value);
  return value;
}

function sameSteps(left: WorkspaceStepTrailView | null, right: WorkspaceStepTrailView | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.streaming === right.streaming &&
    left.durationMs === right.durationMs &&
    left.steps.length === right.steps.length &&
    left.steps.every((step, index) => {
      const other = right.steps[index];
      return other !== undefined && step.id === other.id && step.label === other.label && step.status === other.status;
    })
  );
}

function sameRow(left: WorkspaceMessageRowModel, right: WorkspaceMessageRowModel): boolean {
  return (
    left.entry === right.entry &&
    left.pending === right.pending &&
    left.grouped === right.grouped &&
    left.dayStart === right.dayStart &&
    left.firstUnread === right.firstUnread &&
    left.broadcast?.rootId === right.broadcast?.rootId &&
    left.broadcast?.rootText === right.broadcast?.rootText &&
    left.note?.summary === right.note?.summary &&
    left.note?.expandable === right.note?.expandable &&
    left.note?.to.join(" ") === right.note?.to.join(" ") &&
    (left.progress?.length ?? 0) === (right.progress?.length ?? 0) &&
    left.progress?.at(-1) === right.progress?.at(-1) &&
    sameSteps(left.steps, right.steps)
  );
}

/**
 * Keeps the row objects of `previous` that did not change. A live message or an older page builds
 * the rows again; the rows on screen then keep their objects and do not draw again.
 */
export function keepUnchangedRows(
  rows: readonly WorkspaceMessageRowModel[],
  previous: readonly WorkspaceMessageRowModel[] | undefined,
): readonly WorkspaceMessageRowModel[] {
  if (!previous?.length) return rows;
  const byKey = new Map(previous.map((row) => [row.key, row]));
  let same = rows.length === previous.length;
  const kept = rows.map((row, index) => {
    const old = byKey.get(row.key);
    const next = old && sameRow(old, row) ? old : row;
    if (next !== previous[index]) same = false;
    return next;
  });
  return same ? previous : kept;
}

/** The entries without the `channel_result` notes that restate an answer of the same turn. */
function withoutRestatedResults(entries: readonly ChannelMessage[]): readonly ChannelMessage[] {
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

/** The shortest run of progress lines that folds: fewer read fine as they are. */
const PROGRESS_FOLD_MIN = 4;
/** A progress line is short: one line of plain text. */
const PROGRESS_LINE_MAX = 200;

/** What a folded line could not show: a link (its card), a mention or a tag, a chat card. */
const PROGRESS_LINE_RICH = /https?:\/\/|[@#]\[|\[card:/u;

/**
 * A short line of an agent, alone in its message: a step it reports, not an answer. A question, a
 * line that names someone, a pinned or condensed line, one with a card or a link, or one that still
 * streams is never a step: the fold would hide what it asks for or shows.
 */
function isProgressLine(row: WorkspaceMessageRowModel): boolean {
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
 * Folds each run of short progress lines of one agent: the first row stays with the lines after it
 * folded in (`progress`), and the newest line shows as its own row, so a long run of "Checked rival
 * 1 … 37" reads as one row that opens, not a wall. The "new" divider and a day start end a run.
 */
export function foldProgressRows(
  rows: readonly WorkspaceMessageRowModel[],
  options: {
    /** A message that a link named, or the lit one: it stays a row of its own, so the list can show it. */
    keepId?: string | undefined;
  } = {},
): WorkspaceMessageRowModel[] {
  const progressLine = (row: WorkspaceMessageRowModel) => row.entry.id !== options.keepId && isProgressLine(row);
  const out: WorkspaceMessageRowModel[] = [];
  let index = 0;
  while (index < rows.length) {
    const head = rows[index];
    if (!head) break;
    let end = index + 1;
    if (progressLine(head))
      while (end < rows.length) {
        const next = rows[end];
        if (!next?.grouped || next.entry.author.id !== head.entry.author.id || !progressLine(next)) break;
        end += 1;
      }
    const run = end - index;
    if (run >= PROGRESS_FOLD_MIN) {
      const folded = rows.slice(index + 1, end - 1).map((row) => row.entry);
      const last = rows[end - 1];
      out.push({ ...head, key: `progress:${head.key}`, progress: folded });
      if (last) out.push(last);
    } else out.push(...rows.slice(index, end));
    index = end;
  }
  return out;
}

/** The messages a row stands for: itself, and the progress lines folded into it. */
export function rowMessages(row: WorkspaceMessageRowModel): readonly ChannelMessage[] {
  return row.progress?.length ? [row.entry, ...row.progress] : [row.entry];
}

/**
 * The rows of a channel transcript or a thread. The steps of each agent turn go on its answer; a
 * turn that has not answered yet is a row of its own. Messages of one author within five minutes
 * group, and a day divider and the "new" divider stand above the row they belong to.
 */
export function messageRows(
  entries: readonly ChannelMessage[],
  options: {
    firstUnreadId?: string | null;
    thread?: boolean;
    /** Agents whose work runs here: their newest turn without an answer shows as working. */
    working?: ReadonlySet<string>;
    /** The members answer for themselves, so a result note that restates an answer is left out. */
    membersAnswer?: boolean;
    /** Which messages are agents talking to each other (`agentNoteOf`): those rows fold to one line. */
    note?: (entry: ChannelMessage) => WorkspaceAgentNoteView | null;
    /** The steps of the agents' turns: on an answer, and a turn that works as a row of its own. */
    steps?: boolean;
    /** Debug mode: the notes that the transcript hides show too, such as routing receipts. */
    everything?: boolean;
  } = {},
): WorkspaceMessageRowModel[] {
  const listed = options.thread ? entries : entries.filter((entry) => !isChannelThreadReply(entry));
  const shown = options.membersAnswer && !options.everything ? withoutRestatedResults(listed) : listed;
  const withSteps = options.steps !== false;
  const turns = new Map<string, ChannelMessage[]>();
  for (const entry of shown) {
    if (!isStepEntry(entry)) continue;
    const key = `${entry.author.id}:${entry.message.turnId ?? entry.taskId ?? entry.id}`;
    const turn = turns.get(key);
    if (turn) turn.push(entry);
    else turns.set(key, [entry]);
  }
  const answered = new Set<string>();
  const rows: WorkspaceMessageRowModel[] = [];
  let previous: { authorKey: string; at: number; day: number } | null = null;
  const byId = options.thread ? null : new Map(entries.map((entry) => [entry.id, entry]));
  const push = (entry: ChannelMessage, pending: boolean, steps: WorkspaceStepTrailView | null) => {
    const { at, day } = sendTime(entry.message.createdAt);
    const note = pending ? null : (options.note?.(entry) ?? null);
    // A folded line stands alone: it joins no group, and the next message shows its author again.
    const authorKey = note ? `note:${entry.id}` : `${entry.author.kind}:${entry.externalAuthor?.id ?? entry.author.id}`;
    const firstUnread = !pending && options.firstUnreadId === entry.id;
    const dayStart = previous?.day === day ? null : at;
    // A thread reply in the channel says which thread it answers, and starts a group of its own.
    const rootId = !options.thread && entry.threadRootId && entry.alsoInChannel ? entry.threadRootId : null;
    const root = rootId ? byId?.get(rootId) : undefined;
    const broadcast = rootId
      ? { rootId, rootText: root && !root.deletedAt ? previewText(root.message.text, 120) || null : null }
      : null;
    const grouped =
      previous !== null &&
      dayStart === null &&
      !firstUnread &&
      broadcast === null &&
      previous.authorKey === authorKey &&
      at - previous.at < GROUP_GAP_MS;
    rows.push({
      key: pending ? `pending:${entry.id}` : entry.id,
      entry,
      pending,
      grouped,
      dayStart,
      firstUnread,
      steps,
      broadcast,
      ...(note ? { note } : {}),
    });
    previous = { authorKey, at, day };
  };
  for (const entry of shown) {
    if (isStepEntry(entry)) continue;
    if (!visibleEntry(entry) && !(options.everything && debugVisibleEntry(entry))) continue;
    let steps: WorkspaceStepTrailView | null = null;
    if (withSteps && entry.author.kind === "agent") {
      const key = `${entry.author.id}:${entry.message.turnId ?? entry.taskId ?? entry.id}`;
      const turn = turns.get(key);
      if (turn && !answered.has(key)) {
        const before = turn.filter((step) => step.sequence < entry.sequence);
        if (before.length) {
          steps = stepsOf(before, entry);
          answered.add(key);
        }
      }
    }
    push(entry, false, steps);
  }
  // A turn that has thought but not answered yet shows at the end, with its steps streaming.
  if (!withSteps) return rows;
  const newestTurn = new Map<string, string>();
  for (const [key, turn] of turns) {
    const last = turn.at(-1);
    if (last) newestTurn.set(last.author.id, key);
  }
  for (const [key, turn] of turns) {
    if (answered.has(key)) continue;
    const last = turn.at(-1);
    if (!last) continue;
    const running =
      last.message.status === "streaming" ||
      (options.working?.has(last.author.id) === true && newestTurn.get(last.author.id) === key);
    if (running) push(last, true, stepsOf(turn, null));
  }
  return rows;
}

/** The reactions of a message as the reaction bar shows them. */
export function reactionViews(
  directory: WorkspaceDirectory,
  reactions: readonly ChannelReaction[] | undefined,
): WorkspaceReaction[] {
  return (reactions ?? []).map((reaction) => ({
    emoji: reaction.emoji,
    count: reaction.actors.length,
    reacted: reaction.actors.some((actor) => actor.kind === "member" && directory.isReader(actor.id)),
    actors: reaction.actors.map((actor) => memberById(directory, actor.id).name),
  }));
}

/** Whether the reader reacted with `emoji`. */
export function readerReacted(
  directory: WorkspaceDirectory,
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

export function threadSummaryView(directory: WorkspaceDirectory, entry: ChannelMessage): ThreadSummary | undefined {
  const summary = entry.threadSummary;
  if (!summary || summary.replyCount <= 0) return undefined;
  return {
    replyCount: summary.replyCount,
    lastReplyAt: Date.parse(summary.lastReplyAt),
    participants: summary.participantIds.map((id) => memberById(directory, id)),
  };
}

/** Whether a message mentions the reader, by name or by `@channel` / `@here`. */
export function mentionsReader(directory: WorkspaceDirectory, entry: ChannelMessage): boolean {
  if (entry.author.kind === "member" && directory.isReader(entry.author.id)) return false;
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

/** The plain one-line text of a message, for a preview. */
export function previewText(text: string, limit = 160): string {
  const plain = markdownPlainText(
    text.replace(/([@#])\[([^\]\r\n]+)\]\((?:agent|skill|mcp|quote|member|channel)(?:\+uri)?:[^)\r\n]+\)/gu, "$1$2"),
  )
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length > limit ? `${plain.slice(0, limit - 1)}…` : plain;
}

const LINK = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()\]]+)/giu;
const DOC_EXTENSIONS = /\.(?:pdf|docx?|odt|rtf|md|txt)$/iu;
const DECK_EXTENSIONS = /\.(?:pptx?|key|odp)$/iu;
const SHEET_EXTENSIONS = /\.(?:xlsx?|csv|ods)$/iu;
const PAGE_EXTENSIONS = /\.html?$/iu;
/** The host of the apps that agents deploy, and of the download gateway. */
const APPS_DOMAIN = "delynith.com";
const DOWNLOAD_HOST = "dl.delynith.com";

function artifactKindOf(url: URL): WorkspaceArtifact["kind"] | null {
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (host === DOWNLOAD_HOST) return DECK_EXTENSIONS.test(path) ? "deck" : DOC_EXTENSIONS.test(path) ? "doc" : "file";
  if (host === APPS_DOMAIN || host.endsWith(`.${APPS_DOMAIN}`))
    return host.startsWith("dashboard") || path.includes("dashboard") ? "dashboard" : "app";
  if (PAGE_EXTENSIONS.test(path)) return "website";
  if (DECK_EXTENSIONS.test(path)) return "deck";
  if (SHEET_EXTENSIONS.test(path)) return "dashboard";
  if (DOC_EXTENSIONS.test(path)) return "doc";
  if (host === "openbot.site" || host.endsWith(".openbot.site")) return "website";
  if (host.endsWith(".pages.dev") || host.endsWith(".netlify.app") || host.endsWith(".vercel.app")) return "website";
  // The owner's deliverables: the course landings and the sites on Render.
  if (host === "aprendivo.com" || host.endsWith(".aprendivo.com") || host.endsWith(".onrender.com")) return "website";
  return null;
}

function artifactTitle(url: URL, label: string | undefined): string {
  if (label && label !== url.href) return label;
  const file = decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) ?? "");
  if (file && /\.[a-z0-9]{2,5}$/iu.test(file)) return file;
  return url.hostname.split(".")[0] === "www" ? url.hostname.slice(4) : url.hostname;
}

/**
 * The deliverables an agent message names: hosted apps and sites, pages, documents, decks and
 * sheets that its links point to, and the files it attached.
 */
export function messageArtifacts(
  directory: WorkspaceDirectory,
  entry: ChannelMessage,
  channelName?: string,
): WorkspaceArtifact[] {
  if (entry.author.kind !== "agent" || entry.deletedAt) return [];
  const agent = messageAuthor(directory, entry);
  const createdAt = Date.parse(entry.message.createdAt);
  const found = new Map<string, WorkspaceArtifact>();
  for (const match of entry.message.text.matchAll(LINK)) {
    const raw = (match[2] ?? match[3] ?? "").replace(/[.,!?;:]+$/u, "");
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    const kind = artifactKindOf(url);
    if (!kind || found.has(url.href)) continue;
    found.set(url.href, {
      id: `${entry.id}:${url.href}`,
      kind,
      title: artifactTitle(url, match[1]),
      description: artifactTitle(url, match[1]) === url.hostname ? undefined : url.hostname,
      url: url.href,
      agent,
      channelId: entry.channelId,
      channelName,
      createdAt,
    });
  }
  for (const attachment of entry.message.attachments ?? []) {
    const kind: WorkspaceArtifact["kind"] = DECK_EXTENSIONS.test(attachment.name)
      ? "deck"
      : DOC_EXTENSIONS.test(attachment.name)
        ? "doc"
        : PAGE_EXTENSIONS.test(attachment.name)
          ? "website"
          : "file";
    if (attachment.kind === "image") continue;
    found.set(`attachment:${attachment.id}`, {
      id: `${entry.id}:attachment:${attachment.id}`,
      kind,
      title: attachment.name,
      agent,
      channelId: entry.channelId,
      channelName,
      createdAt,
    });
  }
  return [...found.values()];
}

/** The agents that the gate still considers for the newest messages of people: they are "thinking". */
export function thinkingAgents(entries: readonly ChannelMessage[]): string[] {
  const ids = new Set<string>();
  for (const entry of entries.slice(-20)) for (const id of entry.gatePending ?? []) ids.add(id);
  return [...ids];
}

/** The agents whose work in this channel runs now, or whose answer still streams: they are "working". */
export function workingAgents(
  entries: readonly ChannelMessage[],
  tasks: readonly { state: string; ownerAgentId: string | null }[],
): string[] {
  const ids = new Set<string>();
  for (const task of tasks) if (task.state === "running" && task.ownerAgentId) ids.add(task.ownerAgentId);
  for (const entry of entries.slice(-30))
    if (entry.author.kind === "agent" && entry.message.status === "streaming") ids.add(entry.author.id);
  return [...ids];
}

/** Markdown that the light row cannot show: emphasis, code, quotes, headings, lists, tables, links. */
const MARKDOWN = /[*_`~|\\]|^\s{0,3}(?:#|>|[-+]\s|\d+[.)]\s)|\]\(|<\w|\n\s*\n/mu;
const PLAIN_TOKEN =
  /([@#])\[([^\]\r\n]+)\]\((agent|member|channel)(\+uri)?:([^)\r\n]+)\)|(^|[^\w@])(@(?:channel|everyone|here))\b|https?:\/\/[^\s<>()]+/gu;

/**
 * The runs of a short plain message: text, mentions, channel links, broadcasts and bare links. A
 * message with Markdown, files, a question or a streaming body returns null and gets the full
 * renderer. Most chat lines are plain, and the light row keeps a long channel fast to scroll.
 */
export function plainMessageSegments(directory: WorkspaceDirectory, entry: ChannelMessage): MessageSegment[] | null {
  const message = entry.message;
  if (
    message.status === "streaming" ||
    message.attachments?.length ||
    message.questionPrompt ||
    message.uiBlock ||
    message.text.length > 2_000 ||
    MARKDOWN.test(message.text)
  )
    return null;
  const text = message.text;
  const segments: MessageSegment[] = [];
  let cursor = 0;
  const push = (value: string) => {
    if (value) segments.push({ kind: "text", text: value });
  };
  for (const match of text.matchAll(PLAIN_TOKEN)) {
    const index = match.index ?? 0;
    if (match[3] !== undefined) {
      if (match[4]) return null;
      const kind = match[3];
      if ((match[1] === "#") !== (kind === "channel")) continue;
      push(text.slice(cursor, index));
      const id = match[5] ?? "";
      const name = match[2] ?? "";
      if (kind === "channel") segments.push({ kind: "channel", name, channelId: id });
      else
        segments.push({
          kind: "mention",
          label: kind === "agent" ? (agentsById(directory).get(id)?.name ?? name) : name,
          memberId: id,
          self: kind === "member" && directory.isReader(id),
        });
      cursor = index + match[0].length;
      continue;
    }
    if (match[7] !== undefined) {
      const start = index + (match[6]?.length ?? 0);
      push(text.slice(cursor, start));
      segments.push({ kind: "broadcast", label: match[7].slice(1).toLowerCase() === "here" ? "here" : "channel" });
      cursor = start + match[7].length;
      continue;
    }
    const href = match[0].replace(/[.,!?;:]+$/u, "");
    push(text.slice(cursor, index));
    segments.push({ kind: "link", text: href, href });
    cursor = index + href.length;
  }
  push(text.slice(cursor));
  return segments;
}

/**
 * The latest page of a pair joined to the messages that show. The page replaces the messages from its
 * first one on; older messages that the reader loaded stay before it.
 */
export function mergeLatestExchange(
  loaded: readonly WorkspaceAgentExchangeMessage[],
  page: readonly WorkspaceAgentExchangeMessage[],
): WorkspaceAgentExchangeMessage[] {
  const first = page[0];
  if (!first) return [...loaded];
  const pageIds = new Set(page.map((message) => message.id));
  const older = loaded.filter((message) => !pageIds.has(message.id) && message.createdAt < first.createdAt);
  return [...older, ...page];
}

/**
 * The group of an Activity item: the replies of one agent or person in one thread are one group
 * ("Research: 30 updates in a thread"), every other item is its own. Activity shows a group as one
 * row and its badge counts groups, so a run of progress replies is one thing to read, not thirty.
 */
export function activityGroupKey(
  item: Pick<WorkspaceActivityItem, "id" | "kind" | "channelId" | "threadRootId" | "actor">,
): string {
  return item.kind === "reply" ? `reply\n${item.channelId}\n${item.threadRootId ?? ""}\n${item.actor.id}` : item.id;
}
