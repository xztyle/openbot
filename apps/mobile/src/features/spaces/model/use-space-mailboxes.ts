import type { AgentMailbox } from "@openbot/contracts/team-protocol/agent-mailboxes-v1";
import { hostMailboxesCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";

/**
 * The mailboxes of the agents of one space, for the owner and the admins. Null until the host
 * answers; an empty list when it has none, does not answer, or `enabled` is false. The Mail row of
 * More appears only for a list that is not empty. It shares its read with the mailbox settings.
 */
export function useSpaceMailboxes(
  serverId: string,
  spaceId: string | null,
  enabled: boolean,
): readonly AgentMailbox[] | null {
  const actions = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const calls = useMemo(() => hostMailboxesCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const query = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "mailboxes"),
    enabled,
    retry: false,
    queryFn: () => calls.state(),
  });
  if (!enabled) return [];
  if (query.isError) return [];
  if (!query.data) return null;
  return query.data.mailboxes.filter((mailbox) => spaceId === null || mailbox.spaceId === spaceId);
}
