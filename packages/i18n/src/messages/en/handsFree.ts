import { defineMessages } from "../../message";

/** The privacy settings of a space: Separate, and Hands-free (docs/approvals.md). */
export const messages = defineMessages("handsFree", {
  "handsFree.section.title": "Privacy",
  "handsFree.section.description": "Keep this space apart from the rest, and decide whether it can run without you.",
  "handsFree.open": "Privacy",
  "handsFree.separate.title": "Keep this space separate",
  "handsFree.separate.description":
    "Agents here use only what belongs to this space in the Vault. Nothing from your other spaces or your general Vault reaches them.",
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
  "handsFree.vault.link": "Choose what this space can use in the Vault",
  "handsFree.saveFailed": "Atelier could not save this. Try again.",
  "handsFree.ownerOnly": "Only the owner can change this.",
  "handsFree.unsupported": "This server is too old for these settings.",
});
