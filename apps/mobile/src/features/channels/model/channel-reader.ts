import { type ChannelWorkspaceFields, channelKind } from "@openbot/contracts/ipc";
import { type ChannelDirectory, humanIds, readerJoined } from "@openbot/team-client/workspace-channel-model";

/**
 * Returns the desktop-host local-user alias (`local-user:<accountUserId>`) when signed in.
 * A host without a team membership for its own owner stamps `local-user:<accountUserId>` on
 * channels, creators, reactions, and messages.
 */
export function localUserReaderId(accountUserId: string | null | undefined): string | null {
  return accountUserId ? `local-user:${accountUserId}` : null;
}

/**
 * Resolves the primary reader id for a `ChannelDirectory`, preferring the host member id
 * (`GET /v1/me`, also kept in the local copy), then the server membership id, then
 * `local-user:<accountUserId>`.
 */
export function resolveChannelReaderId(
  serverMembershipId: string | null | undefined,
  accountUserId: string | null | undefined,
  hostMemberId?: string | null | undefined,
): string | null {
  return hostMemberId || serverMembershipId || localUserReaderId(accountUserId) || null;
}

/**
 * Builds a `ChannelDirectory.isReader` matcher recognizing `hostMemberId`, `serverMembershipId`,
 * and `local-user:<accountUserId>`.
 */
export function createChannelReaderMatcher(
  serverMembershipId: string | null | undefined,
  accountUserId: string | null | undefined,
  hostMemberId?: string | null | undefined,
): (id: string) => boolean {
  const memberId = hostMemberId || null;
  const membershipId = serverMembershipId || null;
  const localUserId = localUserReaderId(accountUserId);
  return (id) =>
    Boolean(
      id &&
        ((memberId !== null && id === memberId) ||
          (membershipId !== null && id === membershipId) ||
          (localUserId !== null && id === localUserId)),
    );
}

/**
 * Returns whether the signed-in reader belongs to `channel`, recognizing `hostMemberId`,
 * `serverMembershipId`, `local-user:<accountUserId>`, and `directory.isReader`.
 *
 * Workspace channels carry `createdBy` and maintain explicit `humanMemberIds` (so an empty list
 * after the last human leaves means unjoined). Legacy channels predating member lists have neither
 * and remain joined for the reader.
 */
export function isChannelReader(
  directory: ChannelDirectory | null | undefined,
  serverMembershipId: string | null | undefined,
  accountUserId: string | null | undefined,
  channel: ChannelWorkspaceFields | null | undefined,
  hostMemberId?: string | null | undefined,
): boolean {
  if (!channel) return false;
  const matchesId = createChannelReaderMatcher(serverMembershipId, accountUserId, hostMemberId);
  const isSelf = (id: string): boolean => matchesId(id) || Boolean(directory?.isReader(id));
  if (channel.humanMemberIds === undefined) {
    return directory ? readerJoined(directory, channel) : true;
  }
  const ids = humanIds(channel);
  if (ids.length === 0) {
    return !channel.createdBy;
  }
  return ids.some(isSelf);
}

/**
 * Returns whether the signed-in reader created `channel`, recognizing `serverMembershipId`,
 * `local-user:<accountUserId>`, and `directory.isReader`.
 */
export function isChannelCreator(
  directory: ChannelDirectory | null | undefined,
  serverMembershipId: string | null | undefined,
  accountUserId: string | null | undefined,
  channel: Pick<ChannelWorkspaceFields, "createdBy"> | null | undefined,
): boolean {
  const creator = channel?.createdBy;
  if (creator?.kind !== "member") return false;
  const matchesId = createChannelReaderMatcher(serverMembershipId, accountUserId);
  return matchesId(creator.id) || Boolean(directory?.isReader(creator.id));
}

/**
 * Returns true when `channel` is a DM/group with a single agent. On the host (`followedAgentId`),
 * these follow their agent's space and cannot be moved to another space independently.
 */
export function isSoleAgentDmChannel(
  channel: Pick<ChannelWorkspaceFields, "kind"> & { members: readonly { agentId: string }[] },
): boolean {
  return channelKind(channel) !== "channel" && channel.members.length === 1;
}
