/**
 * The answers of a pinned card (a Motion ticket that waits on the owner). Shared keys: the web client
 * and the phone build the same answers with `@openbot/team-client/ticket-answers`.
 */
export const messages = {
  "workspace.needsYou.ticket.approve": "Approve",
  "workspace.needsYou.ticket.decline": "Decline",
  "workspace.needsYou.ticket.approved": "Approved.",
  "workspace.needsYou.ticket.declined": "Declined.",
  "workspace.needsYou.ticket.reply": "Reply",
  "workspace.needsYou.ticket.send": "Send",
  "workspace.needsYou.ticket.asked": "You asked something · waiting for the answer",
  "workspace.needsYou.ticket.askedNote":
    "A question doesn't decide: this stays here until you approve, decline or dismiss it.",
  "workspace.needsYou.ticket.askPlaceholder": "Your question: it goes to the agent; the decision stays pending",
  "workspace.needsYou.ticket.replyPlaceholder": "Your answer: it goes to the agent and on the ticket",
  "workspace.needsYou.ticket.message": "About {ticket}: {answer}",
  "workspace.needsYou.ticket.acceptAsIs": "Accept as is",
  "workspace.needsYou.ticket.acceptedAsIs": "I accept it as it is, with no more review rounds: close it.",
  "workspace.needsYou.ticket.sendBack": "Send back with a note",
  "workspace.needsYou.ticket.sentBack": "Sent back. Fix this: {note}",
  "workspace.needsYou.ticket.declinedNote": "Declined: {note}",
  "workspace.needsYou.ticket.signIn": "Sign in to {site}",
  "workspace.needsYou.ticket.signInNow":
    "I want to sign in to {site} now. Open the sign-in page ({page}) in your browser and ask me to take over the tab.",
} as const;
