import { GENERAL_SPACE_ID } from "@openbot/contracts/ipc";
import type { WorkspaceSpacesSnapshot } from "@openbot/team-client/workspace-spaces-state";

/** Resolves the effective space id for an agent from a `WorkspaceSpacesSnapshot`. */
export function agentSpaceFromSnapshot(spaces: WorkspaceSpacesSnapshot, agentId: string): string {
  if (!spaces.available) return GENERAL_SPACE_ID;
  const assigned = spaces.data.agents.find((entry) => entry.id === agentId)?.spaceId;
  return assigned && spaces.data.spaces.some((space) => space.id === assigned) ? assigned : GENERAL_SPACE_ID;
}

/** Resolves the effective space id for a channel from a `WorkspaceSpacesSnapshot`. */
export function channelSpaceFromSnapshot(spaces: WorkspaceSpacesSnapshot, channelId: string): string {
  if (!spaces.available) return GENERAL_SPACE_ID;
  const assigned = spaces.data.channels.find((entry) => entry.id === channelId)?.spaceId ?? spaces.placed[channelId];
  return assigned && spaces.data.spaces.some((space) => space.id === assigned) ? assigned : GENERAL_SPACE_ID;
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
  const validSpaces = new Set(spaces.data.spaces.map((space) => space.id));
  const agentMap = new Map(spaces.data.agents.map((entry) => [entry.id, entry.spaceId]));
  const channelMap = new Map(spaces.data.channels.map((entry) => [entry.id, entry.spaceId]));
  const resolve = (assigned: string | undefined) =>
    assigned !== undefined && validSpaces.has(assigned) ? assigned : GENERAL_SPACE_ID;

  return {
    agentInCurrent: (agentId) => resolve(agentMap.get(agentId)) === spaces.currentSpaceId,
    channelInCurrent: (channelId) =>
      resolve(channelMap.get(channelId) ?? spaces.placed[channelId]) === spaces.currentSpaceId,
  };
}
