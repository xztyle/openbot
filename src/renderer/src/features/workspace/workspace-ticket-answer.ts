/*
 * The answers of a pinned card (a Motion ticket that waits on the owner) live in
 * `@openbot/team-client/ticket-answers`, so the web client and the phone answer the same way.
 */
import type { TicketAnswerPort } from "@openbot/team-client/ticket-answers";

/** The channels port as a ticket answer port, with the browser's message ids. */
export function ticketAnswerPort(port: Omit<TicketAnswerPort, "messageId">): TicketAnswerPort {
  return { ...port, messageId: () => crypto.randomUUID() };
}

export {
  answerTicket,
  type TicketAnswers,
  ticketAnswers,
  ticketMessage,
  ticketTitle,
} from "@openbot/team-client/ticket-answers";
