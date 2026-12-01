import type { TicketAnswerPort } from "@openbot/team-client/ticket-answers";
import * as Crypto from "expo-crypto";
import { useMemo } from "react";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";

/** The phone's connection to one server, as the shared ticket answers need it. */
export function useTicketAnswerPort(serverId: string): TicketAnswerPort {
  const actions = useMobileWorkspaceActions();
  return useMemo(
    () => ({
      messageId: () => Crypto.randomUUID(),
      sendAgentMessage: ({ agentId, text, clientMessageId }) =>
        actions.sendMessage(agentId, text, [], null, serverId, clientMessageId),
      agent: { respondToPrompt: (input) => actions.respondToTaskPrompt(input, serverId) },
    }),
    [actions, serverId],
  );
}
