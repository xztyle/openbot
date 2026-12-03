import type { AvatarHue } from "@openbot/contracts/ipc";

export const DEFAULT_SPACE_ID = "general";
export const DEFAULT_SPACE_NAME = "General";

export interface LiveActivitySpaceRef {
  id: string;
  name: string;
  agentIds?: readonly string[];
  channelIds?: readonly string[];
}

export interface LiveActivitySpaceActivitySource {
  id: string;
  spaceId?: string | null;
  lastMessageAt?: number | null;
}

export interface LiveActivityRunningAgentInput {
  agentId: string;
  name: string;
  task: string;
  spaceId?: string | null;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatar?: string;
}

export type LiveActivityWaitingKind = "approval" | "question" | "takeover" | "decision";

export interface LiveActivityWaitingAgentInput {
  agentId: string;
  name: string;
  kind: LiveActivityWaitingKind;
  title: string;
  detail?: string | null;
  spaceId?: string | null;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatar?: string;
  ownerOnly?: boolean;
  createdAt?: number;
}

export interface LiveActivityRunningAgent {
  agentId: string;
  name: string;
  task: string;
  spaceId: string;
  spaceName: string;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatar: string;
  url: string;
}

export interface LiveActivityWaitingAgent {
  agentId: string;
  name: string;
  kind: LiveActivityWaitingKind;
  title: string;
  detail: string;
  spaceId: string;
  spaceName: string;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatar: string;
  url: string;
  ownerOnly: boolean;
}

/**
 * Shared Live Activity summary of the workspace: the latest messaged space, uncapped running
 * agents in that space (and across the whole server), and uncapped agents waiting on permissions,
 * questions, browser takeovers, or decisions. Used by both Native iOS Live Activities and PushWard
 * Live Activities so both channels stay aligned.
 */
export interface LiveActivitySpaceSummary {
  latestSpaceId: string;
  latestSpaceName: string;
  spaceRunningCount: number;
  spaceRunningAgents: LiveActivityRunningAgent[];
  totalRunningCount: number;
  allRunningAgents: LiveActivityRunningAgent[];
  waitingCount: number;
  waitingAgents: LiveActivityWaitingAgent[];
}

export interface BuildLiveActivitySpaceSummaryInput {
  serverId: string;
  spaces: readonly LiveActivitySpaceRef[];
  /** Agents with optional last-messaged timestamps for latest-space resolution. */
  agents: readonly LiveActivitySpaceActivitySource[];
  /** Channels with optional last-messaged timestamps for latest-space resolution. */
  channels?: readonly LiveActivitySpaceActivitySource[];
  /** Preferred or currently selected space when no message timestamp is available. */
  preferredSpaceId?: string | null;
  /** All currently running agents on the server (uncapped). */
  running: readonly LiveActivityRunningAgentInput[];
  /** All currently waiting agents/requests on the server (uncapped). */
  waiting: readonly LiveActivityWaitingAgentInput[];
  /** Deep-link URL builder for an agent chat. */
  agentUrl?: (serverId: string, agentId: string) => string;
}

const LIVE_ACTIVITY_SCHEME_URL = "atelier://live-activity";

/** Deep link to an agent chat that works from both Native Live Activities and PushWard. */
export function liveActivityAgentUrl(serverId: string, agentId: string): string {
  return `${LIVE_ACTIVITY_SCHEME_URL}?${new URLSearchParams({ server: serverId, agent: agentId })}`;
}

/** Deep link to a channel that works from both Native Live Activities and PushWard. */
export function liveActivityChannelUrl(serverId: string, channelId: string): string {
  return `${LIVE_ACTIVITY_SCHEME_URL}?${new URLSearchParams({ server: serverId, channel: channelId })}`;
}

/** Deep link directly to the Needs-you / approvals inbox on mobile. */
export function liveActivityNeedsYouUrl(serverId?: string): string {
  const params = new URLSearchParams({ needsYou: "1" });
  if (serverId) params.set("server", serverId);
  return `${LIVE_ACTIVITY_SCHEME_URL}?${params}`;
}

/** Builds a lookup map from agent/channel id to its space id, plus space id -> display name. */
function indexSpaces(spaces: readonly LiveActivitySpaceRef[]): {
  names: Map<string, string>;
  agentSpace: Map<string, string>;
  channelSpace: Map<string, string>;
} {
  const names = new Map<string, string>([[DEFAULT_SPACE_ID, DEFAULT_SPACE_NAME]]);
  const agentSpace = new Map<string, string>();
  const channelSpace = new Map<string, string>();
  for (const space of spaces) {
    const id = space.id.trim() || DEFAULT_SPACE_ID;
    const name = space.name.trim() || (id === DEFAULT_SPACE_ID ? DEFAULT_SPACE_NAME : id);
    names.set(id, name);
    for (const agentId of space.agentIds ?? []) agentSpace.set(agentId, id);
    for (const channelId of space.channelIds ?? []) channelSpace.set(channelId, id);
  }
  return { names, agentSpace, channelSpace };
}

/**
 * Resolves the latest messaged space across agents and channels. Falls back to `preferredSpaceId`,
 * then to the first running agent's space, then to `"general"`.
 */
export function resolveLatestMessagedSpace(input: {
  spaces: readonly LiveActivitySpaceRef[];
  agents: readonly LiveActivitySpaceActivitySource[];
  channels?: readonly LiveActivitySpaceActivitySource[];
  preferredSpaceId?: string | null;
  running?: readonly LiveActivityRunningAgentInput[];
}): { spaceId: string; spaceName: string } {
  const { names, agentSpace, channelSpace } = indexSpaces(input.spaces);
  let bestSpaceId: string | null = null;
  let bestAt = 0;

  const consider = (spaceId: string | null | undefined, at: number | null | undefined) => {
    if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return;
    if (at <= bestAt) return;
    bestAt = at;
    bestSpaceId = spaceId?.trim() || DEFAULT_SPACE_ID;
  };

  for (const agent of input.agents) {
    consider(agent.spaceId ?? agentSpace.get(agent.id) ?? DEFAULT_SPACE_ID, agent.lastMessageAt);
  }
  for (const channel of input.channels ?? []) {
    consider(channel.spaceId ?? channelSpace.get(channel.id) ?? DEFAULT_SPACE_ID, channel.lastMessageAt);
  }

  if (!bestSpaceId && input.preferredSpaceId && input.preferredSpaceId !== "all") {
    bestSpaceId = input.preferredSpaceId.trim() || null;
  }
  if (!bestSpaceId && input.running && input.running.length > 0) {
    const first = input.running[0];
    if (first) bestSpaceId = first.spaceId?.trim() || agentSpace.get(first.agentId) || DEFAULT_SPACE_ID;
  }

  const spaceId = bestSpaceId ?? DEFAULT_SPACE_ID;
  const spaceName = names.get(spaceId) ?? (spaceId === DEFAULT_SPACE_ID ? DEFAULT_SPACE_NAME : spaceId);
  return { spaceId, spaceName };
}

const WAITING_PRIORITY: Readonly<Record<LiveActivityWaitingKind, number>> = {
  approval: 0,
  takeover: 1,
  question: 2,
  decision: 3,
};

/**
 * Computes the complete workspace Live Activity summary: latest messaged space, running agents in
 * that space, total running agents, and prioritized waiting-on-permissions/decisions agents.
 */
export function buildLiveActivitySpaceSummary(input: BuildLiveActivitySpaceSummaryInput): LiveActivitySpaceSummary {
  const { names, agentSpace } = indexSpaces(input.spaces);
  const { spaceId: latestSpaceId, spaceName: latestSpaceName } = resolveLatestMessagedSpace({
    spaces: input.spaces,
    agents: input.agents,
    channels: input.channels,
    preferredSpaceId: input.preferredSpaceId,
    running: input.running,
  });

  const buildUrl = input.agentUrl ?? liveActivityAgentUrl;

  const seenRunning = new Set<string>();
  const allRunningAgents: LiveActivityRunningAgent[] = [];
  for (const item of input.running) {
    if (seenRunning.has(item.agentId)) continue;
    seenRunning.add(item.agentId);
    const spaceId = item.spaceId?.trim() || agentSpace.get(item.agentId) || DEFAULT_SPACE_ID;
    const spaceName = names.get(spaceId) ?? (spaceId === DEFAULT_SPACE_ID ? DEFAULT_SPACE_NAME : spaceId);
    allRunningAgents.push({
      agentId: item.agentId,
      name: item.name.trim() || item.agentId,
      task: item.task.trim(),
      spaceId,
      spaceName,
      avatarSeed: item.avatarSeed,
      avatarHue: item.avatarHue,
      avatar: item.avatar ?? "",
      url: buildUrl(input.serverId, item.agentId),
    });
  }

  // Order latest-space running agents first while preserving original order within each group.
  allRunningAgents.sort((left, right) => {
    const leftInLatest = left.spaceId === latestSpaceId ? 0 : 1;
    const rightInLatest = right.spaceId === latestSpaceId ? 0 : 1;
    return leftInLatest - rightInLatest;
  });

  const spaceRunningAgents = allRunningAgents.filter((agent) => agent.spaceId === latestSpaceId);

  const waitingAgents: LiveActivityWaitingAgent[] = [...input.waiting]
    .sort((left, right) => {
      const ownerDiff = Number(right.ownerOnly === true) - Number(left.ownerOnly === true);
      if (ownerDiff !== 0) return ownerDiff;
      const kindDiff = WAITING_PRIORITY[left.kind] - WAITING_PRIORITY[right.kind];
      if (kindDiff !== 0) return kindDiff;
      return (right.createdAt ?? 0) - (left.createdAt ?? 0);
    })
    .map((item) => {
      const spaceId = item.spaceId?.trim() || agentSpace.get(item.agentId) || DEFAULT_SPACE_ID;
      const spaceName = names.get(spaceId) ?? (spaceId === DEFAULT_SPACE_ID ? DEFAULT_SPACE_NAME : spaceId);
      return {
        agentId: item.agentId,
        name: item.name.trim() || item.agentId,
        kind: item.kind,
        title: item.title.trim(),
        detail: (item.detail ?? "").trim(),
        spaceId,
        spaceName,
        avatarSeed: item.avatarSeed,
        avatarHue: item.avatarHue,
        avatar: item.avatar ?? "",
        url: buildUrl(input.serverId, item.agentId),
        ownerOnly: item.ownerOnly === true,
      };
    });

  return {
    latestSpaceId,
    latestSpaceName,
    spaceRunningCount: spaceRunningAgents.length,
    spaceRunningAgents,
    totalRunningCount: allRunningAgents.length,
    allRunningAgents,
    waitingCount: waitingAgents.length,
    waitingAgents,
  };
}

/** Formats a compact comma-separated list of unique agent names, e.g. `"Ada, Leo +2"`. */
export function formatCompactNameList(
  names: readonly string[],
  maxVisible = 3,
  formatOverflow: (extraCount: number) => string = (extraCount) => `+${extraCount}`,
): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  if (unique.length === 0) return "";
  if (unique.length <= maxVisible) return unique.join(", ");
  const shown = unique.slice(0, maxVisible).join(", ");
  return `${shown} ${formatOverflow(unique.length - maxVisible)}`;
}
