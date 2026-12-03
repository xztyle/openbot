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
  /** When the request was made (epoch ms), or null when unknown. */
  createdAt: number | null;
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
  /** When the oldest waiting request was made (epoch ms), or null when none is waiting or unknown. */
  oldestWaitingAt: number | null;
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
        createdAt: validTimestamp(item.createdAt),
      };
    });
  let oldestWaitingAt: number | null = null;
  for (const agent of waitingAgents) {
    if (agent.createdAt !== null && (oldestWaitingAt === null || agent.createdAt < oldestWaitingAt)) {
      oldestWaitingAt = agent.createdAt;
    }
  }

  return {
    latestSpaceId,
    latestSpaceName,
    spaceRunningCount: spaceRunningAgents.length,
    spaceRunningAgents,
    totalRunningCount: allRunningAgents.length,
    allRunningAgents,
    waitingCount: waitingAgents.length,
    waitingAgents,
    oldestWaitingAt,
  };
}

function validTimestamp(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export type LiveActivityUrgency = "info" | "warning" | "critical";

/** A request that has waited this long turns the Needs-you Live Activity amber. */
export const LIVE_ACTIVITY_WARNING_AFTER_MS = 15 * 60_000;
/** A request that has waited this long turns the Needs-you Live Activity red. */
export const LIVE_ACTIVITY_CRITICAL_AFTER_MS = 60 * 60_000;

/**
 * How urgent the waiting requests are, rising with the oldest wait: red at once for money,
 * credentials or other owner-only requests, amber after 15 minutes, red after an hour.
 */
export function liveActivityWaitingUrgency(summary: LiveActivitySpaceSummary, now: number): LiveActivityUrgency {
  if (summary.waitingCount === 0) return "info";
  if (summary.waitingAgents.some((agent) => agent.ownerOnly)) return "critical";
  const waited = summary.oldestWaitingAt === null ? 0 : now - summary.oldestWaitingAt;
  if (waited >= LIVE_ACTIVITY_CRITICAL_AFTER_MS) return "critical";
  if (waited >= LIVE_ACTIVITY_WARNING_AFTER_MS) return "warning";
  return "info";
}

/** When the urgency next rises (epoch ms), or null when it cannot rise any more. */
export function liveActivityNextUrgencyAt(summary: LiveActivitySpaceSummary, now: number): number | null {
  if (summary.oldestWaitingAt === null || liveActivityWaitingUrgency(summary, now) === "critical") return null;
  const warningAt = summary.oldestWaitingAt + LIVE_ACTIVITY_WARNING_AFTER_MS;
  return warningAt > now ? warningAt : summary.oldestWaitingAt + LIVE_ACTIVITY_CRITICAL_AFTER_MS;
}

/** The agent's avatar hue as a Live Activity color (`#RRGGBB`); a warm neutral when it has none. */
export function liveActivityHueColor(hue: AvatarHue | null): string {
  if (hue === null) return "#A2845E";
  return hslToHex(hue, 0.62, 0.6);
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue / 60;
  const second = chroma * (1 - Math.abs((section % 2) - 1));
  const [red, green, blue] =
    section < 1
      ? [chroma, second, 0]
      : section < 2
        ? [second, chroma, 0]
        : section < 3
          ? [0, chroma, second]
          : section < 4
            ? [0, second, chroma]
            : section < 5
              ? [second, 0, chroma]
              : [chroma, 0, second];
  const offset = lightness - chroma / 2;
  return `#${[red, green, blue]
    .map((channel) =>
      Math.round((channel + offset) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;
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
