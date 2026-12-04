import { INPUT_LIMITS } from "./input-limits";
import { isIdentifier } from "./ipc-bounded-values";
import type { ConversationMessage } from "./ipc-conversation-messages";

export const SKILL_EVENT_ITEM_TYPE_PREFIX = "skill-event:";
export interface SkillConversationEvent {
  action: "created" | "revised" | "installed";
  skillId: string;
  revision: number;
  skillName: string;
  /** The agent an install went to. Absent on events stored before it was recorded. */
  agentId?: string;
}

export function skillConversationEventItemType(event: Omit<SkillConversationEvent, "skillName">): string {
  if (!isIdentifier(event.skillId) || !Number.isSafeInteger(event.revision) || event.revision < 1) {
    throw new Error("A valid skill id and revision are required.");
  }
  const base = `${SKILL_EVENT_ITEM_TYPE_PREFIX}${event.action}:${event.skillId}:${event.revision}`;
  if (base.length > INPUT_LIMITS.identifier) throw new Error("The skill event item type is too long.");
  // The agent is optional and rides last; when it does not fit, the event is stored without it.
  if (event.agentId && isIdentifier(event.agentId)) {
    const withAgent = `${base}:${event.agentId}`;
    if (withAgent.length <= INPUT_LIMITS.identifier) return withAgent;
  }
  return base;
}

export function skillConversationEvent(message: ConversationMessage): SkillConversationEvent | null {
  if (message.author !== "system" || message.source !== "system" || message.status !== "completed") return null;
  if (!message.itemType?.startsWith(SKILL_EVENT_ITEM_TYPE_PREFIX)) return null;
  const [action, skillId, version, agentId, ...extra] = message.itemType
    .slice(SKILL_EVENT_ITEM_TYPE_PREFIX.length)
    .split(":");
  const revision = Number(version);
  const skillName = message.text.trim();
  if (
    extra.length ||
    (action !== "created" && action !== "revised" && action !== "installed") ||
    !isIdentifier(skillId) ||
    (agentId !== undefined && !isIdentifier(agentId)) ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    String(revision) !== version ||
    !skillName ||
    skillName.length > 1000
  )
    return null;
  return agentId ? { action, skillId, revision, skillName, agentId } : { action, skillId, revision, skillName };
}
