import { defineMessages } from "../../message";

/** The Mail view: a read-only look at the inboxes of the agents' mailboxes. */
export const messages = defineMessages("agentMail", {
  "agentMail.title": "Mail",
  "agentMail.mailbox": "Mailbox",
  "agentMail.search": "Search mail",
  "agentMail.refresh": "Refresh",
  "agentMail.threads": "Conversations",
  "agentMail.empty": "No mail yet",
  "agentMail.emptyHint": "Mail sent to this address shows up here.",
  "agentMail.noMatch": "No mail matches",
  "agentMail.noMatchHint": "Try other words, or clear the search.",
  "agentMail.loadFailed": "The mail could not be loaded. Try again in a moment.",
  "agentMail.threadFailed": "This conversation could not be opened.",
  "agentMail.pick": "Pick a conversation to read it",
  "agentMail.pickHint": "You are only looking: nothing here changes the mail or marks it as read for the agent.",
  "agentMail.back": "Back to the list",
  "agentMail.noSubject": "(no subject)",
  "agentMail.noText": "(no text)",
  "agentMail.count": {
    one: "{count} message",
    other: "{count} messages",
  },
  "agentMail.total": {
    one: "{count} conversation",
    other: "{count} conversations",
  },
  "agentMail.received": "Received",
  "agentMail.sent": "Sent",
  "agentMail.outside": "From outside",
  "agentMail.from": "From",
  "agentMail.to": "To",
  "agentMail.unconfirmed": "Sender not confirmed: this mail may not come from who it says.",
  "agentMail.truncated": "The rest of this message was cut.",
  "agentMail.attachments": "Attachments, not kept",
  "agentMail.olderDropped": "Older messages in this conversation were not kept.",
  "agentMail.olderDroppedEmpty":
    "This conversation is older than the saved mail history, so its messages were not kept.",
  "agentMail.agent": "Answered by {agent}",
  "agentMail.openAgent": "Open {agent}",
  "agentMail.links": "Links in mail are shown as text and never opened for you. Pictures are not loaded.",
});
