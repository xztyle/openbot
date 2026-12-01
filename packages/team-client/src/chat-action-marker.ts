import { EVENT_CHECK_ITEM_TYPE_PREFIX } from "@openbot/contracts/event-checks";
import {
  CONVERSATION_MEMORY_CHANGES_ITEM_TYPE,
  type ConversationMemoryChange,
  type ConversationMessage,
  type HostedSiteConversationEvent,
  hostedSiteConversationEvent,
  isChannelChangeMarker,
  isContextResetMarker,
  isVaultChangeMarker,
  type ModelSwitchReason,
  marketplaceSuggestionEvent,
  mcpSignInEvent,
  modelSwitchReason,
  type SkillConversationEvent,
  type SystemNoticeKind,
  skillConversationEvent,
  systemNoticeKind,
} from "@openbot/contracts/ipc";

export type ClassifiedConversationMarker =
  | { kind: "event-check"; name: string; checkId: string; timestamp: string }
  | { kind: "context-reset"; timestamp: string }
  | { kind: "system-notice"; notice: SystemNoticeKind; timestamp: string }
  | { kind: "model-switch"; reason: ModelSwitchReason; text: string; timestamp: string }
  | { kind: "channel-change"; text: string; timestamp: string }
  | { kind: "vault-change"; text: string; timestamp: string }
  | (SkillConversationEvent & { kind: "skill-lifecycle"; timestamp: string })
  | { kind: "marketplace-suggestion"; appId: string; timestamp: string }
  | { kind: "mcp-sign-in"; mcpServerId: string; timestamp: string }
  | (HostedSiteConversationEvent & { kind: "hosted-site"; timestamp: string })
  | {
      kind: "memory-changes";
      text: string;
      changes: readonly ConversationMemoryChange[];
      timestamp: string;
    };

/**
 * Classifies system notices and lifecycle markers stored as messages in an agent conversation.
 * Shared by the desktop/web projection and the phone app so both recognize the same markers.
 */
export function classifyConversationMarker(message: ConversationMessage): ClassifiedConversationMarker | null {
  if (message.itemType?.startsWith(EVENT_CHECK_ITEM_TYPE_PREFIX)) {
    return {
      kind: "event-check",
      name: message.text,
      checkId: message.itemType.slice(EVENT_CHECK_ITEM_TYPE_PREFIX.length).split(":")[0] ?? "",
      timestamp: message.createdAt,
    };
  }
  if (isContextResetMarker(message)) return { kind: "context-reset", timestamp: message.createdAt };
  const notice = systemNoticeKind(message);
  if (notice) return { kind: "system-notice", notice, timestamp: message.createdAt };
  const switchReason = modelSwitchReason(message);
  if (switchReason) {
    return { kind: "model-switch", reason: switchReason, text: message.text, timestamp: message.createdAt };
  }
  if (isChannelChangeMarker(message)) {
    return { kind: "channel-change", text: message.text, timestamp: message.createdAt };
  }
  if (isVaultChangeMarker(message)) {
    return { kind: "vault-change", text: message.text, timestamp: message.createdAt };
  }
  const skillEvent = skillConversationEvent(message);
  if (skillEvent) return { ...skillEvent, kind: "skill-lifecycle", timestamp: message.createdAt };
  const suggestion = marketplaceSuggestionEvent(message);
  if (suggestion) return { kind: "marketplace-suggestion", appId: suggestion.appId, timestamp: message.createdAt };
  const signIn = mcpSignInEvent(message);
  if (signIn) return { kind: "mcp-sign-in", mcpServerId: signIn.mcpServerId, timestamp: message.createdAt };
  const hostedSite = hostedSiteConversationEvent(message);
  if (hostedSite) return { ...hostedSite, kind: "hosted-site", timestamp: message.createdAt };
  if (message.author === "system" && message.itemType === CONVERSATION_MEMORY_CHANGES_ITEM_TYPE) {
    return {
      kind: "memory-changes",
      text: message.text,
      changes: message.memoryChanges ?? [],
      timestamp: message.createdAt,
    };
  }
  return null;
}

/**
 * A message of the person that they cancelled in the queue. It stays in the chat marked Cancelled,
 * because the text was theirs and the agent never read it.
 */
export function isCancelledByUser(message: ConversationMessage): boolean {
  return message.delivery?.status === "cancelled" && message.author === "user" && !message.exchange && !message.routine;
}
