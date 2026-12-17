import { defineMessages } from "../../../message";

/** The daily summary of a Hands-free space, in plain words for the owner. Four short lines. */
export const messages = defineMessages("status.handsFree", {
  "status.handsFree.decisions": "Decisions made for you: {count} ({approved} yes, {declined} no).{examples}",
  "status.handsFree.decisionsNone": "No decisions were needed.",
  "status.handsFree.examples": " For example: {list}.",
  "status.handsFree.money": "Money spent: {total}.{list}",
  "status.handsFree.moneyNone": "No money was spent.",
  "status.handsFree.accounts": "New accounts created: {list}.",
  "status.handsFree.accountsNone": "No new accounts were created.",
  "status.handsFree.deletions": "Deleted: {list}.",
  "status.handsFree.deletionsNone": "Nothing was deleted.",
});
