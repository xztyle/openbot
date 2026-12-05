import { GENERAL_SPACE_ID } from "@openbot/contracts/ipc";
import type { WorkspaceSpacesSnapshot } from "@openbot/team-client/workspace-spaces-state";

type WorkspaceSpacesData = WorkspaceSpacesSnapshot["data"];

interface SpaceLookupIndex {
  readonly validSpaces: ReadonlySet<string>;
  readonly agentMap: ReadonlyMap<string, string>;
  readonly channelMap: ReadonlyMap<string, string>;
}

const spaceIndexCache = new WeakMap<WorkspaceSpacesData, SpaceLookupIndex>();

function spaceIndex(data: WorkspaceSpacesData): SpaceLookupIndex {
  let index = spaceIndexCache.get(data);
  if (!index) {
    const validSpaces = new Set<string>();
    for (const space of data.spaces) validSpaces.add(space.id);
    const agentMap = new Map<string, string>();
    for (const entry of data.agents) agentMap.set(entry.id, entry.spaceId);
    const channelMap = new Map<string, string>();
    for (const entry of data.channels) channelMap.set(entry.id, entry.spaceId);
    index = { validSpaces, agentMap, channelMap };
    spaceIndexCache.set(data, index);
  }
  return index;
}

function resolveSpaceId(assigned: string | undefined, validSpaces: ReadonlySet<string>): string {
  return assigned && validSpaces.has(assigned) ? assigned : GENERAL_SPACE_ID;
}

/** Resolves the effective space id for an agent from a `WorkspaceSpacesSnapshot`. */
export function agentSpaceFromSnapshot(spaces: WorkspaceSpacesSnapshot, agentId: string): string {
  if (!spaces.available) return GENERAL_SPACE_ID;
  const { validSpaces, agentMap } = spaceIndex(spaces.data);
  return resolveSpaceId(agentMap.get(agentId), validSpaces);
}

/** Resolves the effective space id for a channel from a `WorkspaceSpacesSnapshot`. */
export function channelSpaceFromSnapshot(spaces: WorkspaceSpacesSnapshot, channelId: string): string {
  if (!spaces.available) return GENERAL_SPACE_ID;
  const { validSpaces, channelMap } = spaceIndex(spaces.data);
  return resolveSpaceId(channelMap.get(channelId) ?? spaces.placed[channelId], validSpaces);
}

/** Builds fast O(1) predicates for whether an agent or channel belongs to `spaces.currentSpaceId`. */
export function createSpaceMembership(spaces: WorkspaceSpacesSnapshot): {
  agentInCurrent: (agentId: string) => boolean;
  channelInCurrent: (channelId: string) => boolean;
} {
  if (!spaces.available) {
    return {
      agentInCurrent: () => true,
      channelInCurrent: () => true,
    };
  }
  const { validSpaces, agentMap, channelMap } = spaceIndex(spaces.data);

  return {
    agentInCurrent: (agentId) => resolveSpaceId(agentMap.get(agentId), validSpaces) === spaces.currentSpaceId,
    channelInCurrent: (channelId) =>
      resolveSpaceId(channelMap.get(channelId) ?? spaces.placed[channelId], validSpaces) === spaces.currentSpaceId,
  };
}
