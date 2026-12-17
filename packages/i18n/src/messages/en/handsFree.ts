import { defineMessages } from "../../message";

/** The privacy and independence settings of a space: Separate, and Hands-free (docs/approvals.md). */
export const messages = defineMessages("handsFree", {
  "handsFree.section.title": "Privacy and independence",
  "handsFree.section.description": "Decide what this space may use, and whether it can run without you.",
  "handsFree.open": "Privacy and independence",
  "handsFree.separate.title": "Keep this space separate",
  "handsFree.separate.description":
    "Agents here see only what you set up for this space: its own passwords, keys, cards and connections. Nothing from your other spaces or your general Vault reaches them.",
  "handsFree.mode.title": "Hands-free",
  "handsFree.mode.description":
    "This space runs without you. Its agents decide for you, including spending money, with no limit. The lead agent answers every approval you would normally get, and you read one short summary a day in your inbox. The only thing that can still reach you is the password of an account you already have.",
  "handsFree.mode.lead": "Lead agent: {name}",
  "handsFree.mode.noLead": "This space has no agents yet. Add one first, so someone can decide.",
  "handsFree.mode.on": "Hands-free is on. Agents here do not ask you for approvals.",
  "handsFree.confirm.title": "Turn on Hands-free?",
  "handsFree.confirm.body":
    "Agents will spend money and make decisions without asking you. There is no spending limit. You will get one summary a day in your inbox, and you can turn this off at any time.",
  "handsFree.confirm.action": "Turn on",
  "handsFree.shared.title": "What this space may use",
  "handsFree.shared.description":
    "Nothing of yours is shared with this space until you tick it here. Agents here can use only what you tick.",
  "handsFree.shared.keys": "Shared keys",
  "handsFree.shared.connections": "Connections",
  "handsFree.shared.none": "You have nothing of this kind to share yet.",
  "handsFree.vault.title": "Vault of this space",
  "handsFree.vault.description":
    "Passwords, cards and keys kept only for this space. Only the agents here can use them.",
  "handsFree.vault.empty": "Nothing is saved for this space yet.",
  "handsFree.vault.unavailable": "This server cannot keep cards safely, so none can be added.",
  "handsFree.vault.kind.login": "Password",
  "handsFree.vault.kind.card": "Card",
  "handsFree.vault.kind.contact": "Contact",
  "handsFree.vault.kind.key": "Key",
  "handsFree.vault.remove": "Remove",
  "handsFree.vault.addCard": "Add a card",
  "handsFree.vault.cardNote":
    "The number and the code go straight to the Vault. Agents never see them, and they can only use this card in this space.",
  "handsFree.card.label": "Name for the card",
  "handsFree.card.nameOnCard": "Name on the card",
  "handsFree.card.number": "Card number",
  "handsFree.card.securityCode": "Security code",
  "handsFree.card.month": "Month",
  "handsFree.card.year": "Year",
  "handsFree.card.save": "Save card",
  "handsFree.card.invalid": "Check the card number, the month and the year.",
  "handsFree.saveFailed": "Atelier could not save this. Try again.",
  "handsFree.ownerOnly": "Only the owner can change this.",
  "handsFree.unsupported": "This server is too old for these settings.",
});
