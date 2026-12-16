import { defineMessages } from "../../../message";

export const messages = defineMessages("status.agent", {
  "status.agent.claudeWriteOutside":
    "Write {path}, outside the agent's workspace, the shared folder and the temporary folders.",
  "status.agent.contextCleared": "Context cleared. A new chat starts here.",
  "status.agent.modelSwitchedForLimit": "Usage limit reached. Switched to {model}.",
  "status.agent.modelReturnedAfterLimit": "Usage limit ended. Switched back to {model}.",
  "status.agent.modelSwitchedForError": "Provider error. Switched to {model}.",
  "status.agent.modelReturnedAfterError": "Switched back to {model} after the provider error.",
  "status.agent.staleNotesClosed":
    "Old updates closed: {count} information-only message(s) that arrived more than 3 days ago and were never read are now closed. Nothing was deleted.",
  "status.agent.staleNotesClosedReason": "Information-only message older than 3 days, closed without being read.",
  "status.agent.marketplaceSuggested": "Suggested a Marketplace app: {app}.",
  "status.agent.messageDuplicate":
    "An identical message to this agent is still queued or running. Atelier did not send it again.",
  "status.agent.messageHeld":
    "Sent as fyi: it does not wake the recipients, who read it in their next turn. When a recipient must act on it now, send it again without fyi.",
  "status.agent.toolFailed": "A tool step failed: {tool}. {reason}",
  "status.agent.toolFailedNoReason": "A tool step failed ({tool}). Deciding what to try next…",
  "status.agent.channelMemberAdded": "{agent} added {member} to the channel. {person} asked for it.",
  "status.agent.channelMemberRemoved": "{agent} removed {member} from the channel. {person} asked for it.",
  "status.agent.channelInstructionsChanged": "{agent} changed the channel instructions. {person} asked for it.",
  "status.agent.channelRoutineCreated": "{agent} created the routine {routine}. {person} asked for it.",
  "status.agent.channelRoutineUpdated": "{agent} changed the routine {routine}. {person} asked for it.",
  "status.agent.channelRoutineDeleted": "{agent} deleted the routine {routine}. {person} asked for it.",
  "status.agent.channelCreatedByAgent": "{agent} created this channel.",
  "status.agent.channelSettingsChangedByAgent": "{agent} changed the channel settings.",
  "status.agent.channelArchivedByAgent": "{agent} archived this channel.",
  "status.agent.channelRestoredByAgent": "{agent} restored this channel.",
  "status.agent.channelMembersAddedByAgent": "{agent} added {members} to the channel.",
  "status.agent.channelMembersRemovedByAgent": "{agent} removed {members} from the channel.",
  "status.agent.channelMembersChangedByAgent": "{agent} changed how {members} answer in the channel.",
  "status.agent.screenCaptureScreen": "Capture the main screen and send the image to the agent's model.",
  "status.agent.screenCaptureChannel":
    "The image shows in the channel {channel}, and each member of this server who reads the channel can see it.",
  "status.agent.screenCaptureDisplay": "Capture the display {name} and send the image to the agent's model.",
  "status.agent.screenCaptureWindow": "Capture the window {name} and send the image to the agent's model.",
  "status.agent.screenCaptureRegion":
    "Capture the screen area at {x}, {y}, {width} × {height} points and send the image to the agent's model.",
  "status.agent.vaultCardFill":
    "Fill the saved card {card} on {site}. After you approve, agents can fill this card on this site with no approval. Remove the site in Server settings > Vault.",
  "status.agent.vaultCardFillFrames": "The card fields are in frames from {origins}.",
  "status.agent.secretKeyFill":
    "Fill the saved key {name} into the password field on {site}. After you approve, agents can fill this key on this site with no approval. Remove the key in Secrets to remove the approval.",
  "status.agent.secretKeyCodeFill":
    "Fill a two-step code from the saved key {name} into the code field on {site}. After you approve, agents can fill codes from this key on this site with no approval. Remove the key in Secrets to remove the approval.",
  "status.agent.screenCaptureProgress": "Asking to capture the screen…",
  "status.agent.screenCaptureReviewing": "Reviewing the screen capture…",
  "status.agent.memoriesSearching": "Searching its memories…",
  "status.agent.memoriesSearched": {
    one: "Searched its memories: {count} found",
    other: "Searched its memories: {count} found",
  },
  "status.agent.memoriesUpdating": "Updating its memories…",
  "status.agent.skillUsing": "Using the skill {name}…",
  "status.agent.skillReading": "Reading a skill…",
  "status.agent.memoryChanges": "Memory: {saved} saved, {updated} updated, {forgotten} forgotten.",
  "status.agent.mcpServerAdd":
    "Add the MCP server {name}: {target}. Every agent on this server gets its tools. Atelier connects to it to test it.",
  "status.agent.mcpServerChange":
    "Change the MCP server {name} to {target}. Every agent on this server gets its tools. Atelier connects to it to test it.",
  "status.agent.mcpServerEnable": "Turn on the MCP server {name} for every agent on this server.",
  "status.agent.mcpServerDisable": "Turn off the MCP server {name} for every agent on this server.",
  "status.agent.mcpServerRemove": "Remove the MCP server {name} and its sign-in from every agent on this server.",
  "status.agent.mcpSignInRequested": "The MCP server {name} needs a sign-in. Sign in from Server settings, MCP.",
  "status.agent.vaultAdded": "Saved to Vault: {name}",
  "status.agent.vaultUpdated": "Changed in Vault: {name}",
  "status.agent.vaultDeleted": "Deleted from Vault: {name}",
  "status.agent.trustAsk.pay": "{agent} wants to make a payment. The trust policy asks you first.",
  "status.agent.trustAsk.launchAds": "{agent} wants to launch or fund ads. The trust policy asks you first.",
  "status.agent.trustAsk.publish": "{agent} wants to publish. The trust policy asks you first.",
  "status.agent.trustAsk.email": "{agent} wants to email people. The trust policy asks you first.",
  "status.agent.trustAsk.createAgent": "{agent} wants to create an agent. The trust policy asks you first.",
  "status.agent.trustAsk.delete": "{agent} wants to delete something. The trust policy asks you first.",
  "status.agent.trustAskSurface":
    "{agent} wants to act on {site}, where a click can spend money or publish. If you allow it, {agent} can act there for {minutes} minutes.",
  "status.agent.trustAskDaily":
    "{agent} wants to spend {amount} on {platform}. This goes over the daily budget: {spent} of {limit} spent today.",
  "status.agent.trustAskTotal":
    "{agent} wants to spend {amount} on {platform}. This goes over the total budget: {spent} of {limit} spent.",
  "status.agent.trustAskUnknown":
    "{agent} wants to spend on {platform}, and the amount is not known. A budget covers {platform}.",
  "status.agent.trustAskCheckout":
    "{agent} wants to act on a payment page ({site}): {what}. The trust policy asks you first.",
  "status.agent.trustAskCheckoutSurface":
    "{agent} wants to act on a payment page ({site}): {what}. If you allow it, {agent} can act there for {minutes} minutes.",
  "status.agent.moneyCard.checkout": "Acts on a payment page ({site}), amount unknown: {what}",
  "status.agent.moneyCard.checkoutAmount": "Pays {amount} on a payment page ({site}): {what}",
  "status.agent.moneyCard.payUnknown": "{platform} · pay an unknown amount",
  "status.agent.moneyCard.payByHand": "After you approve: pay {amount} by hand at {where}.",
  "status.agent.moneyCard.payByHandUnknown": "After you approve: pay by hand at {where}. The amount is unknown.",
  "status.agent.moneyApprovalExpires": "It expires in {hours} h if nobody answers, and the call does not run.",
  "status.agent.approvalCard.purpose": "Purpose: {purpose}",
  "status.agent.approvalCard.summary": "Atelier's summary: {purpose}",
  "status.agent.approvalCard.action": "Action: {action}",
  "status.agent.approvalCard.amount": "Amount: {amount}",
  "status.agent.approvalCard.details": "Technical details:",
  "status.agent.mediaCard.image": { one: "Make {count} image with MiniMax", other: "Make {count} images with MiniMax" },
  "status.agent.mediaCard.video": { one: "Make {count} video with MiniMax", other: "Make {count} videos with MiniMax" },
  "status.agent.mediaCard.speech": {
    one: "Make {count} voice recording with MiniMax",
    other: "Make {count} voice recordings with MiniMax",
  },
  "status.agent.mediaCard.cost": "about {usd} USD from your MiniMax plan, while it has room",
  "status.agent.mediaCard.costShare":
    "about {usd} USD, roughly {share}% of this week's MiniMax allowance, while it has room",
  "status.agent.mediaCard.reason":
    "Making images, videos or voice costs money from your MiniMax plan. You did not ask for this in your message, so the agent asks first. Yes: it makes them now. No: it makes nothing.",
  "status.agent.mediaCard.reasonOverBudget":
    "You let this agent make images, videos and voice without asking, up to a limit for MiniMax. That limit is used up for now, so it asks first. Yes: it makes them now. No: it makes nothing.",
  "status.agent.mediaCard.setRest": "Yes also covers the next {count} of this set for 3 hours, with no new card.",
  "status.agent.mediaCard.noteStanding": "Allowed by the owner's standing permission for this agent",
  "status.agent.mediaCard.noteChain": 'Covered by the owner\'s request "{request}", passed on through {agents}',
  "status.agent.flowCard.reasonOverBudget":
    "You let this agent make pictures and videos without asking, up to a daily limit of Flow credits. That limit is used up for today, so it asks first. Yes: it makes them now. No: it makes nothing.",
  "status.agent.flowCard.image": {
    one: "Make {count} picture with Google Flow",
    other: "Make {count} pictures with Google Flow",
  },
  "status.agent.flowCard.video": {
    one: "Make {count} video clip with Google Flow",
    other: "Make {count} video clips with Google Flow",
  },
  "status.agent.flowCard.extend": {
    one: "Make {count} video clip longer with Google Flow",
    other: "Make {count} video clips longer with Google Flow",
  },
  "status.agent.flowCard.upscale": {
    one: "Get {count} video clip in higher quality from Google Flow",
    other: "Get {count} video clips in higher quality from Google Flow",
  },
  "status.agent.flowCard.credits": "at most {credits} Flow credits from your Google account",
  "status.agent.flowCard.creditsAbout": "about {credits} Flow credits from your Google account",
  "status.agent.flowCard.allowance": "no Flow credits: it uses the daily picture allowance of your Google account",
  "status.agent.flowCard.free": "no Flow credits",
  "status.agent.flowCard.reason":
    "Pictures and videos from Google Flow use your Google account's Flow credits or its daily allowance. You did not ask for this in your message, so the agent asks first. Yes: it makes them now. No: it makes nothing.",
  "status.agent.trustAskAfterUntrusted":
    "{agent} read outside content (a web page, an email or a webhook) in this turn, and the security check could not clear this payment. You decide.",
  "status.agent.escalatedBy": "{by} sent this to you: {reason}",
  "status.agent.unansweredByManagers": "No agent above it answered in time, so it comes to you.",
  "status.agent.decisionCard.perDay": "{amount} a day",
  "status.agent.mailFirstRecipient":
    "First mail to {address}. Approve it to send it; later mails to this person need no OK.",
  "status.agent.mailOwnerApprovesEverySend":
    "{from} wants to send this mail to {address}. Every mail from this address waits for your OK: nothing leaves unless you approve it.",
  "status.agent.untrusted.card.titleReply": "Post this reply to a comment on Facebook?",
  "status.agent.untrusted.card.titleMessage": "Deliver this message to {agent}?",
  "status.agent.untrusted.card.commentFrom": "Comment from {name}:",
  "status.agent.untrusted.card.comment": "The customer's comment:",
  "status.agent.untrusted.card.proposedReply": "Proposed reply:",
  "status.agent.untrusted.card.proposedMessage": "Proposed message:",
  "status.agent.untrusted.card.reviewApproved": "{name} checked it and agrees: {note}",
  "status.agent.untrusted.card.reviewDeclined": "{name} checked it and advises against it: {note}",
  "status.agent.untrusted.card.reviewEscalated": "{name} could not decide: {note}",
  "status.agent.untrusted.card.reviewBlind":
    "The reviewer saw only the reply and the course facts, not the customer's comment.",
  "status.agent.untrusted.card.draftOnly": "Draft-only mode: nothing goes out without your OK.",
  "status.agent.untrusted.card.approveReply": "Post the reply",
  "status.agent.untrusted.card.approveReplyConsequence":
    "The reply appears under the comment, in the name of your page.",
  "status.agent.untrusted.card.approveMessage": "Deliver it",
  "status.agent.untrusted.card.approveMessageConsequence": "The other agent gets the message.",
  "status.agent.untrusted.card.titleRead": "Let it read this on the web?",
  "status.agent.untrusted.card.proposedRead": "What it wants to search or read:",
  "status.agent.untrusted.card.approveRead": "Let it read",
  "status.agent.untrusted.card.approveReadConsequence":
    "Atelier searches or reads it and gives the agent the result. Nothing of yours is sent.",
  "status.agent.untrusted.notice.restricted": "{by} made {agent} a restricted agent",
  "status.agent.untrusted.notice.capabilities": "{by} gave more to {agent}, a restricted agent",
  "status.agent.untrusted.notice.canNow":
    "It has no access to files, keys, your accounts or other agents. Now it can: {abilities}. Anything it sends waits for your OK.",
  "status.agent.untrusted.notice.nothingYet":
    "It has no access to files, keys, your accounts or other agents, and it cannot do anything yet.",
  "status.agent.untrusted.notice.webRead": "search the web and read public pages",
  "status.agent.untrusted.notice.message": "write to {agents}",
  "status.agent.untrusted.card.decline": "Do not send",
  "status.agent.untrusted.card.declineConsequence":
    "Nothing goes out. The agent gets your reason and can write a better one.",
  "status.agent.nextStepContinues": "The agent stopped before its next step. It continues ({current} of {limit}).",
  "status.agent.planContinues": "The plan has open steps. The agent continues ({current} of {limit}).",
  "status.agent.planStopped": "The agent stopped with open steps in its plan. Send a message to continue.",
  "status.agent.continuationLimitReached":
    "The agent stopped before the request was done. It cannot continue by itself again. Send a message to continue.",
  "status.agent.compactionContinues":
    "The connection stopped while the agent compacted its context. The agent continues.",
  "status.agent.providerExitContinues": "The agent stopped before it finished its answer. The agent continues.",
  "status.agent.dashboardUpdating": "Updating the Dashboard…",
});
