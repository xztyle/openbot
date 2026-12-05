import { defineMessages } from "../../message";

export const messages = defineMessages("notification", {
  // Desktop notifications, raised by the main process while the window may be closed, and browser
  // notifications, raised by the web client while its tab is open.
  "notification.needsInput": "Needs your input.",
  "notification.needsApproval": "Needs your approval.",
  "notification.needsBrowserStep": "Needs you to finish a step in the browser.",
  "notification.needsPassword": "Needs your password for {site}.",
  "notification.needsCode": "Needs a sign-in code for {site}.",
  "notification.needsSignIn": "Needs you to sign in in the browser.",
  "notification.needsApprovalFor": "Needs your approval: {action}",
  "notification.finished": "Finished working.",
  // A workflow step that waits for a person to approve or reject it.
  "notification.workflowApproval": "A step waits for your approval.",
  // A workflow output step that tells the user its result.
  "notification.workflowOutput": "A workflow has a new result.",
  "notification.failed": "Stopped with an error.",
  "notification.unattendedRunFailed": "A scheduled run stopped with an error.",
  "notification.eventCheckFailing": "An event check keeps failing.",
  "notification.eventCheckTurnFailed": "An event check turn stopped with an error.",
  "notification.eventCheckDeliveryFailed": "An event check could not give an event to the agent.",
  // The title of a notification about an agent in a channel: the agent and the channel name.
  "notification.channelTitle": "{agent} in {channel}",
  // The title of a notification about a teammate's request, shown in the chat of the agent that
  // gave it the work: that agent, then the teammate.
  "notification.teammateTitle": "{agent}: {teammate} needs you",
  // The body of a channel reply notification when the preview of agent words is off.
  "notification.channelMessage": "Sent a message.",
  // Web push about a message of a channel, DM or group. The title names the author and the
  // conversation; the body says what the message is to the reader. No text of the message shows.
  "notification.conversationTitle": "{author} in {conversation}",
  "notification.mentionedYou": "Mentioned you.",
  "notification.directMessage": "Sent you a message.",
  "notification.threadReply": "Replied in a thread you follow.",
  // The owner's quiet hours: what waited, and the requests held for when they are back.
  "notification.away.digestTitle": "While you were away",
  "notification.away.digestBody": {
    one: "{count} notification waited for the end of your quiet time.",
    other: "{count} notifications waited for the end of your quiet time.",
  },
  "notification.away.heldBody": {
    one: "{count} request waits for you in When you're back.",
    other: "{count} requests wait for you in When you're back.",
  },
  "notification.away.bundleTitle": "When you're back",
  "notification.alert.money": "Money alert: {amount} at stake.",
  "notification.alert.moneyNoAmount": "Money alert.",
  "notification.alert.outage": "Outage: something live is down.",
  "notification.alert.security": "Security alert.",
  // One notice for several messages of one conversation that came within a short time.
  "notification.newMessages": { one: "{count} new message.", other: "{count} new messages." },
  "notification.usageLimit.title": "{provider} account reached its limit",
  "notification.usageLimit.body": {
    one: "{count} agent waits. Atelier will try again later.",
    other: "{count} agents wait. Atelier will try again later.",
  },
  "notification.usageLimit.bodyResets": {
    one: "{count} agent waits. Resets {reset}.",
    other: "{count} agents wait. Resets {reset}.",
  },
  "notification.test": "Notifications are working.",
  "notification.welcome": "Atelier will tell you here when an agent needs you.",
  // The toast region in each window.
  "notification.toast.region": "Notifications",
  "notification.toast.close": "Close notification",
  "notification.digest.title": { one: "{count} update from your agents", other: "{count} updates from your agents" },
  "notification.digest.fromOne": "From {agent}.",
  "notification.digest.fromMany": { one: "From {agent} and {count} more.", other: "From {agent} and {count} more." },
  // Home Assistant tells the owner's phone that cards wait. Google's Firebase carries this text without
  // end-to-end encryption, so it holds counts only: never an agent name or the text of a card.
  "notification.homeAssistant.title": "Atelier",
  "notification.homeAssistant.chatCards": {
    one: "An agent is waiting for your answer.",
    other: "{count} requests are waiting for your answer.",
  },
  "notification.homeAssistant.pinnedCards": {
    one: "A task is waiting for your review.",
    other: "{count} tasks are waiting for your review.",
  },
  "notification.homeAssistant.needsYou": { one: "{count} needs you", other: "{count} need you" },
  "notification.homeAssistant.working": { one: "{count} working", other: "{count} working" },
  "notification.homeAssistant.backupAlert": "Backup alert.",
  "notification.homeAssistant.opsAlert": "Server alert.",
  "notification.liveActivity.work.name": "Atelier · Working",
  "notification.liveActivity.work.inSpace": "in {space}",
  "notification.liveActivity.work.inSpaces": { one: "in {count} space", other: "in {count} spaces" },
  "notification.liveActivity.work.done": "All done",
  "notification.liveActivity.work.agents": "Agents",
  "notification.liveActivity.work.took": "Took",
  "notification.liveActivity.needs.name": "Atelier · Needs you",
  "notification.liveActivity.needs.pending": { one: "{count} pending", other: "{count} pending" },
  "notification.liveActivity.needs.item": "{name}: {title}",
  "notification.liveActivity.needs.more": { one: "and {count} more: {names}", other: "and {count} more: {names}" },
  "notification.liveActivity.needs.review": "Review",
  "notification.liveActivity.needs.done": "All handled",
  "notification.liveActivity.needs.doneBadge": "Done",
  "notification.liveActivity.minutes": { other: "{count} min" },
  "notification.liveActivity.hours": "{hours} h {minutes} min",
  "notification.machineAlert.disk": "{server}: disk {percent} full",
  "notification.machineAlert.memory": "{server}: memory {percent} used",
  "notification.machineAlert.cpu": "{server}: CPU {percent} busy",
  "notification.machineAlert.body": "It passed the alert level of {level}. See Server settings > Storage.",
});
