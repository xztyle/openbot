import { defineMessages } from "../../message";

/** The privacy settings of a space: Separate, and Hands-free (docs/approvals.md). */
export const messages = defineMessages("handsFree", {
  "handsFree.section.title": "Privacy",
  "handsFree.open": "Privacy",
  "handsFree.separate.title": "Keep this space separate",
  "handsFree.separate.description":
    "Agents here use only what belongs to this space in the Vault. Nothing from your other spaces or your general Vault reaches them.",
  "handsFree.mode.title": "Hands-free",
  "handsFree.mode.description": "Agents decide and spend without asking you. You get a short daily summary.",
  "handsFree.check.title": "Check money moves based on outside research",
  "handsFree.check.description":
    "When an agent is about to spend money or do something that cannot be undone right after reading a report from a helper that browsed the web, a second agent checks it first. This also applies when Hands-free is on.",
  "handsFree.mode.lead": "Lead agent: {name}.",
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
