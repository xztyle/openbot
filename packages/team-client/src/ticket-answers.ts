/*
 * The owner's answer to a pinned card (a Motion ticket that waits on them), shared by the web client
 * and the phone: their own message to the agent, which wakes it like any message of theirs, then the
 * same text on the ticket as the owner's comment (the host posts it), which also takes the ticket off
 * Needs you. Both clients call these functions, so an answer is the same from any device.
 */
import {
  type AgentAttentionItem,
  TICKET_ANSWER_FIELD,
  TICKET_DECISION_FIELD,
  TICKET_VERDICT_FIELD,
  type TicketDecision,
  type TicketVerdict,
} from "@openbot/contracts/ipc";
import type { SharedTranslate } from "@openbot/i18n/mobile";

/**
 * The answers a pinned card offers, from why it waits (the host reads that from the ticket):
 * - a sign-in (the owner must sign in on a site): Sign in to <site>, which asks the agent to open the
 *   sign-in page in its browser and hand the tab over, so the owner signs in there;
 * - an approval: Approve, and Decline with an optional note;
 * - an escalated review: Accept as is, and Send back with a note it needs;
 * - anything else, or a ticket the host has not read yet: only a written answer.
 * Each answer is the text that goes to the agent and on the ticket. An escalated review's answers also
 * carry a verdict: the host closes or reopens the ticket in Motion itself, so no agent has to. Each
 * button also says what it decides, so the host answers the ticket's chat card the same way.
 */
export interface TicketAnswers {
  /** `signIn`: the sign-in button. A primary with no decision is no decision: a reply is an answer. */
  primary?: { label: string; answer: string; verdict?: TicketVerdict; decision?: TicketDecision; signIn?: true };
  secondary?: {
    label: string;
    answer: (note: string) => string;
    noteRequired: boolean;
    verdict?: TicketVerdict;
    decision: TicketDecision;
  };
}

/** What `answerTicket` needs of the client's connection to the host. */
export interface TicketAnswerPort {
  /**
   * A new id for the message, so a retry is one message. Each client gives its own: the phone's
   * JavaScript engine (Hermes) has no Web Crypto, so this package cannot call `crypto.randomUUID`.
   */
  messageId(): string;
  sendAgentMessage(input: { agentId: string; text: string; clientMessageId: string }): Promise<unknown>;
  agent: {
    respondToPrompt(input: { requestId: string | number; answers: Record<string, string[]> }): Promise<unknown>;
  };
}

/**
 * What a pinned card asks, as the owner reads it: its plain summary when the host has read it, else its
 * title without the key ("EVE-40 · Title" gives "Title"). The key stays in the technical details.
 */
export function ticketTitle(item: Pick<AgentAttentionItem, "plain" | "summary">): string {
  const plain = item.plain?.asks;
  if (plain) return plain;
  const summary = item.summary ?? "";
  const parts = summary.split(" · ");
  return parts.length > 1 ? parts.slice(1).join(" · ") : summary;
}

export function ticketAnswers(item: Pick<AgentAttentionItem, "asks" | "signIn">, t: SharedTranslate): TicketAnswers {
  if (item.signIn)
    return {
      primary: {
        label: t("workspace.needsYou.ticket.signIn", { site: item.signIn.site }),
        answer: t("workspace.needsYou.ticket.signInNow", {
          site: item.signIn.site,
          page: item.signIn.url ?? item.signIn.site,
        }),
        signIn: true,
      },
    };
  if (item.asks === "approval")
    return {
      primary: {
        label: t("workspace.needsYou.ticket.approve"),
        answer: t("workspace.needsYou.ticket.approved"),
        decision: "approve",
      },
      secondary: {
        label: t("workspace.needsYou.ticket.decline"),
        answer: (note) =>
          note.trim()
            ? t("workspace.needsYou.ticket.declinedNote", { note: note.trim() })
            : t("workspace.needsYou.ticket.declined"),
        noteRequired: false,
        decision: "decline",
      },
    };
  if (item.asks === "review-escalated")
    return {
      primary: {
        label: t("workspace.needsYou.ticket.acceptAsIs"),
        answer: t("workspace.needsYou.ticket.acceptedAsIs"),
        verdict: "accept",
        decision: "approve",
      },
      secondary: {
        label: t("workspace.needsYou.ticket.sendBack"),
        answer: (note) => t("workspace.needsYou.ticket.sentBack", { note: note.trim() }),
        noteRequired: true,
        verdict: "send-back",
        decision: "decline",
      },
    };
  return {};
}

/** The message that goes to the agent: "About <key · title>: <answer>". The agent needs the key. */
export function ticketMessage(item: Pick<AgentAttentionItem, "summary">, answer: string, t: SharedTranslate): string {
  return t("workspace.needsYou.ticket.message", { ticket: item.summary ?? "", answer });
}

/**
 * Sends the answer. A failed message throws: the agent did not hear it. A failed comment answers
 * `commented: false`: the agent has the answer, only the copy on the ticket is missing.
 */
export async function answerTicket(
  port: TicketAnswerPort,
  item: Pick<AgentAttentionItem, "agentId" | "requestId">,
  message: string,
  answer: string,
  verdict?: TicketVerdict,
  decision?: TicketDecision,
): Promise<{ commented: boolean }> {
  await port.sendAgentMessage({ agentId: item.agentId, text: message, clientMessageId: port.messageId() });
  const answers = {
    [TICKET_ANSWER_FIELD]: [answer],
    ...(verdict ? { [TICKET_VERDICT_FIELD]: [verdict] } : {}),
    ...(decision ? { [TICKET_DECISION_FIELD]: [decision] } : {}),
  };
  return port.agent.respondToPrompt({ requestId: item.requestId, answers }).then(
    () => ({ commented: true }),
    () => ({ commented: false }),
  );
}
