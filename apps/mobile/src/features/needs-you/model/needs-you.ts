/*
 * Needs you items on the phone: the chat cards and pinned cards that wait for the owner, as the host
 * lists them (`agent-attention-changed`). A pinned card is a Motion ticket pinned above an agent's chat;
 * a chat card is a question, a decision, an approval or a browser step that shows as a message in the
 * chat. The answers of a pinned card come from `@openbot/team-client/ticket-answers`, the same module
 * the web client uses.
 */
import { type AgentAttentionItem, isTicketAttention } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";

/** Whether the item is a pinned card: a Motion ticket that waits on the owner. */
export function isPinnedCard(item: AgentAttentionItem): boolean {
  return isTicketAttention(item);
}

/** What a chat card asks for, in a few words, for its row in Needs you and its reminder. */
export const CHAT_CARD_KIND: Record<AgentAttentionItem["kind"], MobileTextKey> = {
  question: "mobile.workspace.needsYou.kind.question",
  form: "mobile.workspace.needsYou.kind.form",
  "api-key": "mobile.workspace.needsYou.kind.apiKey",
  approval: "mobile.workspace.needsYou.kind.approval",
  "browser-takeover": "mobile.workspace.needsYou.kind.browser",
  "sign-in": "mobile.workspace.needsYou.kind.signIn",
  secret: "mobile.workspace.needsYou.kind.secret",
};

function parseTimestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The items, the newest first, so the latest request is on top. */
export function sortNeedsYou(items: readonly AgentAttentionItem[]): AgentAttentionItem[] {
  return [...items].sort((left, right) => {
    const diff = parseTimestamp(right.createdAt) - parseTimestamp(left.createdAt);
    if (diff !== 0) return diff;
    return String(left.requestId).localeCompare(String(right.requestId));
  });
}
