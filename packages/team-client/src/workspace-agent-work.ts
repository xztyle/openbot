/*
 * Pure, framework-free channel agent work state, stoppable run resolution, and typing summaries.
 * Shared across desktop, web, and mobile without browser globals or UI framework dependencies.
 */

import type { ChannelMessage, ChannelTask, ChannelTypingEntry, WorkspaceSteps } from "@openbot/contracts/ipc";
import { thinkingAgents, workingAgents } from "./workspace-channel-model";

/** Per-agent or per-member live work state in a channel or thread. */
export type ChannelAgentWorkState = "typing" | "thinking" | "working" | "routing" | "waiting" | "idle";

/** Active work states excluding `idle`. */
export type ActiveChannelAgentWorkState = Exclude<ChannelAgentWorkState, "idle">;

/** Priority order when multiple sources report different states for the same agent. */
export const STATE_RANK: Readonly<Record<ChannelAgentWorkState, number>> = {
  idle: 0,
  thinking: 1,
  routing: 2,
  waiting: 3,
  typing: 4,
  working: 5,
};

const ACTIVE_TASK_STATES: ReadonlySet<string> = new Set(["queued", "running", "waiting"]);

export interface ChannelAgentWorkActivity {
  agentId: string;
  state?: ChannelAgentWorkState | undefined;
  label?: string | undefined;
  model?: string | undefined;
  modelReason?: string | undefined;
  steps?: WorkspaceSteps | null | undefined;
}

export interface ResolveChannelAgentStatesInput {
  /** Live `channel-typing` entries for this channel, or null/undefined before the host sends one. */
  typingEntries?: readonly ChannelTypingEntry[] | null | undefined;
  /** Active thread root id, or null for the channel transcript. */
  threadRootId?: string | null | undefined;
  /** Messages of the active place (channel page or thread page). */
  messages?: readonly ChannelMessage[] | undefined;
  /** Additional message lists used to resolve which thread each task request belongs to. */
  allMessages?: readonly (readonly ChannelMessage[] | undefined)[] | undefined;
  /** Tasks on the channel or thread page. */
  tasks?: readonly ChannelTask[] | undefined;
  /** Channel lead agent id, shown as `routing` when an unassigned task is queued. */
  leadAgentId?: string | null | undefined;
  /** Optional per-agent live steps, model notes, or fleet activities. */
  activities?: readonly ChannelAgentWorkActivity[] | undefined;
}

export interface ResolvedChannelAgentState {
  agentId: string;
  state: ActiveChannelAgentWorkState;
  stoppable: boolean;
  label?: string | undefined;
  model?: string | undefined;
  modelReason?: string | undefined;
  steps?: WorkspaceSteps | undefined;
}

export interface TypingSummaryFormatters {
  /** Formatted string for one speaker (for example, "{name} is typing…"). */
  one: (name: string) => string;
  /** Formatted string for two speakers. Falls back to `many` when omitted. */
  two?: ((first: string, second: string) => string) | undefined;
  /** Formatted string for multiple speakers given a pre-joined name list. */
  many?: ((formattedNames: string, names: readonly string[]) => string) | undefined;
  /** Formatted string when more than `maxListed` speakers are active. */
  several?: ((count: number, names: readonly string[]) => string) | undefined;
  /** Optional locale-aware list formatter used for `many`. */
  formatList?: ((names: readonly string[]) => string) | undefined;
  /** Maximum number of speaker names listed before using `several`. Defaults to 3. */
  maxListed?: number | undefined;
}

/**
 * Indexes each task's `requestMessageId` to its `threadRootId` (or null for top-level messages)
 * across one or more loaded message lists.
 */
export function buildTaskThreadIndex(
  tasks: readonly ChannelTask[],
  messageLists: readonly (readonly ChannelMessage[] | undefined)[],
): Map<string, string | null> {
  const known = new Map<string, string | null>();
  if (tasks.length === 0) return known;
  const wanted = new Set(tasks.map((task) => task.requestMessageId));
  const seenLists = new Set<readonly ChannelMessage[]>();
  for (const list of messageLists) {
    if (!list || seenLists.has(list)) continue;
    seenLists.add(list);
    for (const message of list) {
      if (wanted.has(message.id)) known.set(message.id, message.threadRootId ?? null);
    }
  }
  return known;
}

/** Returns true when `task` belongs to the active thread, or to the top-level channel when `threadRootId` is null. */
export function taskBelongsToPlace(
  task: ChannelTask,
  threadRootId: string | null,
  threadIndex: ReadonlyMap<string, string | null>,
): boolean {
  if (threadRootId) {
    return task.requestMessageId === threadRootId || threadIndex.get(task.requestMessageId) === threadRootId;
  }
  const thread = threadIndex.get(task.requestMessageId);
  return thread === undefined || thread === null;
}

/**
 * Returns the top-level active task ids to stop so that `agentId` halts work in the current place.
 * Child tasks whose ancestor is already selected are excluded. When no active task matches `inPlace`,
 * all active top-level tasks owned by `agentId` in `tasks` are returned.
 */
export function agentRunsToStop(
  tasks: readonly ChannelTask[],
  agentId: string,
  inPlace: (task: ChannelTask) => boolean = () => true,
): string[] {
  const own = tasks.filter((task) => task.ownerAgentId === agentId && ACTIVE_TASK_STATES.has(task.state));
  const here = own.filter(inPlace);
  const chosen = here.length > 0 ? here : own;
  const ids = new Set(chosen.map((task) => task.id));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const underChosen = (task: ChannelTask): boolean => {
    const seen = new Set<string>();
    for (let parent = task.parentTaskId; parent && !seen.has(parent); parent = byId.get(parent)?.parentTaskId ?? null) {
      if (ids.has(parent)) return true;
      seen.add(parent);
    }
    return false;
  };
  return chosen.filter((task) => !underChosen(task)).map((task) => task.id);
}

/** Returns human member ids currently typing in the specified channel or thread. */
export function resolveChannelTypingHumans(
  typingEntries: readonly ChannelTypingEntry[] | null | undefined,
  threadRootId: string | null = null,
  isReader: (id: string) => boolean = () => false,
): string[] {
  if (!typingEntries) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of typingEntries) {
    if ((entry.threadRootId ?? null) !== threadRootId) continue;
    if (entry.kind !== "member" || entry.state !== "typing") continue;
    if (isReader(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    ids.push(entry.id);
  }
  return ids;
}

/**
 * Resolves ordered per-agent work states for a channel or thread by combining host typing events,
 * channel tasks, streaming replies, and optional agent activity records.
 */
export function resolveChannelAgentStates(input: ResolveChannelAgentStatesInput): ResolvedChannelAgentState[] {
  const threadRootId = input.threadRootId ?? null;
  const messages = input.messages ?? [];
  const tasks = input.tasks ?? [];
  const threadIndex = buildTaskThreadIndex(tasks, [...(input.allMessages ?? []), messages]);
  const inPlace = (task: ChannelTask) => taskBelongsToPlace(task, threadRootId, threadIndex);
  const hereTasks = tasks.filter(inPlace);

  const states = new Map<string, ActiveChannelAgentWorkState>();
  const put = (agentId: string, state: ActiveChannelAgentWorkState) => {
    const existing = states.get(agentId);
    if (!existing || STATE_RANK[state] > STATE_RANK[existing]) states.set(agentId, state);
  };

  const hasHostTyping = input.typingEntries !== undefined && input.typingEntries !== null;
  if (hasHostTyping && input.typingEntries) {
    for (const entry of input.typingEntries) {
      if ((entry.threadRootId ?? null) !== threadRootId) continue;
      if (entry.kind !== "agent") continue;
      put(entry.id, entry.state);
    }
  } else {
    for (const id of thinkingAgents(messages)) put(id, "thinking");
    const lead = input.leadAgentId ?? null;
    for (const task of hereTasks) {
      if (task.state !== "queued") continue;
      if (task.ownerAgentId) put(task.ownerAgentId, "waiting");
      else if (lead) put(lead, "routing");
    }
  }

  const replies = threadRootId ? messages.filter((entry) => entry.id !== threadRootId) : messages;
  const working = hasHostTyping
    ? workingAgents(
        [],
        hereTasks.filter((task) => threadIndex.has(task.requestMessageId)),
      )
    : workingAgents(replies, hereTasks);
  for (const id of working) put(id, "working");

  const activityByAgent = new Map<string, ChannelAgentWorkActivity>();
  for (const activity of input.activities ?? []) {
    activityByAgent.set(activity.agentId, activity);
    if (activity.state && activity.state !== "idle") put(activity.agentId, activity.state);
  }

  return [...states.entries()]
    .sort(([leftId, leftState], [rightId, rightState]) => {
      const rankDiff = STATE_RANK[leftState] - STATE_RANK[rightState];
      return rankDiff !== 0 ? rankDiff : leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    })
    .map(([agentId, state]): ResolvedChannelAgentState => {
      const activity = activityByAgent.get(agentId);
      const steps = activity?.steps && activity.steps.total > 0 ? activity.steps : undefined;
      return {
        agentId,
        state,
        stoppable: state === "working" || state === "waiting",
        ...(activity?.label ? { label: activity.label } : {}),
        ...(activity?.model ? { model: activity.model } : {}),
        ...(activity?.modelReason ? { modelReason: activity.modelReason } : {}),
        ...(steps ? { steps } : {}),
      };
    });
}

function joinDefaultList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/** Formats a localized summary line for 0, 1, 2, or 3+ active speakers. */
export function formatTypingSummary(names: readonly string[], formatters: TypingSummaryFormatters): string {
  const cleaned = names.map((name) => name.trim()).filter((name) => name.length > 0);
  const first = cleaned[0];
  if (!first) return "";
  if (cleaned.length === 1) return formatters.one(first);
  const second = cleaned[1];
  if (cleaned.length === 2 && second) {
    if (formatters.two) return formatters.two(first, second);
    const joined = formatters.formatList ? formatters.formatList(cleaned) : joinDefaultList(cleaned);
    if (formatters.many) return formatters.many(joined, cleaned);
    if (formatters.several) return formatters.several(cleaned.length, cleaned);
    return formatters.one(joined);
  }
  const maxListed = formatters.maxListed ?? 3;
  const joined = formatters.formatList ? formatters.formatList(cleaned) : joinDefaultList(cleaned);
  if (cleaned.length <= maxListed && formatters.many) return formatters.many(joined, cleaned);
  if (formatters.several) return formatters.several(cleaned.length, cleaned);
  if (formatters.many) return formatters.many(joined, cleaned);
  return formatters.one(joined);
}
