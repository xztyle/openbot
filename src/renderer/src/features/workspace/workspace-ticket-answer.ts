/*
 * The answers of a pinned card (a Motion ticket that waits on the owner) live in
 * `@openbot/team-client/ticket-answers`, so the web client and the phone answer the same way.
 */
export {
  answerTicket,
  type TicketAnswers,
  ticketAnswers,
  ticketMessage,
  ticketTitle,
} from "@openbot/team-client/ticket-answers";
