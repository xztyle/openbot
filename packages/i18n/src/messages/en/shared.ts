import { messages as common } from "./common";
import { messages as format } from "./format";
import { messages as language } from "./language";
import { messages as needsYouTicket } from "./workspace/needsYou/ticket";

/** Keys every surface uses. */
export const shared = {
  ...common,
  ...format,
  ...language,
  ...needsYouTicket,
} as const;
