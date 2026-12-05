import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { useEffect } from "react";
import { useMobileWorkspaceReader } from "@/features/workspace/context/workspace-store";
import type { MobileWorkspaceContextValue } from "@/features/workspace/model/workspace-types";
import { handleShortcutSends, type ShortcutSendAnswer, type ShortcutSendRequest } from "./shortcuts-native";

const CONNECTION_UNAVAILABLE_MESSAGES = new Set([
  sourceText("error.remote.selectedServerOffline"),
  sourceText("error.remote.serverDisconnected"),
  sourceText("error.remote.appInBackground"),
]);

function connectionUnavailable(error: unknown): boolean {
  return error instanceof Error && CONNECTION_UNAVAILABLE_MESSAGES.has(error.message);
}

function refusedByHost(error: unknown): boolean {
  return isDynamicRecord(error) && isString(error.reference) && error.reference.startsWith("http/");
}

async function sendShortcutMessage(
  workspace: MobileWorkspaceContextValue,
  { serverId, agentId, text, clientMessageId }: ShortcutSendRequest,
): Promise<ShortcutSendAnswer> {
  if (!workspace.agents.some((agent) => agent.serverId === serverId && agent.id === agentId)) return "declined";
  try {
    await workspace.sendMessage(
      agentId,
      text,
      [],
      null,
      serverId,
      workspace.canRetryMessage(serverId) ? clientMessageId : undefined,
    );
    return "sent";
  } catch (error) {
    return connectionUnavailable(error) || refusedByHost(error) ? "failed" : "unconfirmed";
  }
}

export function ShortcutSendHandler(): null {
  const readWorkspace = useMobileWorkspaceReader();
  useEffect(() => handleShortcutSends((request) => sendShortcutMessage(readWorkspace(), request)), [readWorkspace]);
  return null;
}
