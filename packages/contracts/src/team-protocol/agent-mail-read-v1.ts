// Optional agent-mail-read wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent: a read-only look at the mail
// threads of the agents' mailboxes (`agent-mailboxes-v1`) for the owner and the admins, so the app can
// show the inbox. The agent's own tools (`email_list`, `email_read`) are separate and unchanged.
//
// - `POST /v1/owner/mail-read/list` `{ mailboxId (128), query? (200), limit? (1..100) }` answers
//   `{ mailbox: { id, address (254), agentId, agentName (200), spaceId }, total (count), threads }`.
//   `threads` holds at most 100 items, newest first, `{ id (128), peer (254), subject (300), snippet
//   (200), lastAt (epoch ms), lastDirection: "in" | "out" | "none", messages (count),
//   olderDropped (boolean) }`. `query` keeps the threads whose peer, subject or kept text holds every
//   word of it.
// - `/v1/owner/mail-read/read` `{ threadId (128) }` answers `{ mailbox, thread }`: the thread as above
//   plus `messageList`: at most 30 items oldest first `{ direction: "in" | "out", from (320), to (320),
//   subject (300), at (epoch ms), text (20000), truncated (boolean), senderUnconfirmed (boolean),
//   attachments: { name (255), size (count) }[] (at most 50) }`. The text is plain text, never HTML.
//
// Reading does not mark a thread read: `readAt` stays the agent's own. Only the owner and the admins
// may use the routes, and only for mailboxes of agents the caller can see; any other mailbox answers
// 404. A fork host built before these routes answers 404, so a client fails closed there. Widening any
// of it needs a new route.
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "../runtime-values";
import {
  adminRoute,
  boolean,
  count,
  fields,
  identifier,
  list,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";

export const AGENT_MAIL_READ_CAPABILITY = FORK_HOST_CAPABILITY;

export const AGENT_MAIL_READ_ROUTES = {
  list: "/v1/owner/mail-read/list",
  read: "/v1/owner/mail-read/read",
} as const;

export const AGENT_MAIL_READ_THREAD_LIMIT = 100;
export const AGENT_MAIL_READ_MESSAGE_LIMIT = 30;
export const AGENT_MAIL_READ_ATTACHMENT_LIMIT = 50;
export const AGENT_MAIL_READ_TEXT_LIMIT = 20_000;
export const AGENT_MAIL_READ_QUERY_LIMIT = 200;

export interface AgentMailReadMailbox {
  id: string;
  address: string;
  agentId: string;
  agentName: string;
  spaceId: string;
}

export interface AgentMailReadThread {
  id: string;
  peer: string;
  subject: string;
  snippet: string;
  lastAt: number;
  lastDirection: "in" | "out" | "none";
  messages: number;
  /** Older messages exist that were not kept. */
  olderDropped: boolean;
}

export interface AgentMailReadMessage {
  direction: "in" | "out";
  from: string;
  to: string;
  subject: string;
  at: number;
  text: string;
  truncated: boolean;
  /** Cloudflare could not confirm the sender of a received mail: it may be forged. */
  senderUnconfirmed: boolean;
  attachments: { name: string; size: number }[];
}

export interface AgentMailReadList {
  mailbox: AgentMailReadMailbox;
  total: number;
  threads: AgentMailReadThread[];
}

export interface AgentMailReadOpen {
  mailbox: AgentMailReadMailbox;
  thread: AgentMailReadThread;
  messageList: AgentMailReadMessage[];
}

const mailbox = fields({
  id: identifier,
  address: string(254),
  agentId: identifier,
  agentName: string(200),
  spaceId: string(128),
});
const thread = fields({
  id: identifier,
  peer: string(254),
  subject: string(300),
  snippet: string(200),
  lastAt: count,
  lastDirection: oneOf("in", "out", "none"),
  messages: count,
  olderDropped: boolean,
});
const message = fields({
  direction: oneOf("in", "out"),
  from: string(320),
  to: string(320),
  subject: string(300),
  at: count,
  text: string(AGENT_MAIL_READ_TEXT_LIMIT),
  truncated: boolean,
  senderUnconfirmed: boolean,
  attachments: list(fields({ name: string(255), size: count }), AGENT_MAIL_READ_ATTACHMENT_LIMIT),
});
const listAnswer = fields({
  mailbox,
  total: count,
  threads: list(thread, AGENT_MAIL_READ_THREAD_LIMIT),
});
const openAnswer = fields({
  mailbox,
  thread,
  messageList: list(message, AGENT_MAIL_READ_MESSAGE_LIMIT),
});

export const AGENT_MAIL_READ_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [
    AGENT_MAIL_READ_ROUTES.list,
    adminRoute(
      fields({ mailboxId: identifier }, { query: string(AGENT_MAIL_READ_QUERY_LIMIT), limit: count }),
      listAnswer,
    ),
  ],
  [AGENT_MAIL_READ_ROUTES.read, adminRoute(fields({ threadId: identifier }), openAnswer)],
]);

const text = (value: unknown): string => (isString(value) ? value : "");
const whole = (value: unknown): number => (isNumber(value) && Number.isFinite(value) ? value : 0);
const records = (value: unknown): DynamicRecord[] =>
  Array.isArray(value) ? value.flatMap((item: unknown) => (isDynamicRecord(item) ? [item] : [])) : [];

function readMailbox(value: unknown): AgentMailReadMailbox {
  const item = isDynamicRecord(value) ? value : {};
  return {
    id: text(item.id),
    address: text(item.address),
    agentId: text(item.agentId),
    agentName: text(item.agentName),
    spaceId: text(item.spaceId),
  };
}

function readThread(value: unknown): AgentMailReadThread {
  const item = isDynamicRecord(value) ? value : {};
  return {
    id: text(item.id),
    peer: text(item.peer),
    subject: text(item.subject),
    snippet: text(item.snippet),
    lastAt: whole(item.lastAt),
    lastDirection: item.lastDirection === "in" || item.lastDirection === "out" ? item.lastDirection : "none",
    messages: whole(item.messages),
    olderDropped: item.olderDropped === true,
  };
}

function readMessage(item: DynamicRecord): AgentMailReadMessage {
  return {
    direction: item.direction === "out" ? "out" : "in",
    from: text(item.from),
    to: text(item.to),
    subject: text(item.subject),
    at: whole(item.at),
    text: text(item.text),
    truncated: item.truncated === true,
    senderUnconfirmed: item.senderUnconfirmed === true,
    attachments: records(item.attachments).map((file) => ({ name: text(file.name), size: whole(file.size) })),
  };
}

/** The answer of the list route, as a client reads it. Throws on a malformed one. */
export function decodeAgentMailReadList(value: unknown): AgentMailReadList {
  const decoded = listAnswer(value);
  if (!isDynamicRecord(decoded)) throw new Error("Invalid mail list.");
  return {
    mailbox: readMailbox(decoded.mailbox),
    total: whole(decoded.total),
    threads: records(decoded.threads).map(readThread),
  };
}

/** The answer of the read route, as a client reads it. Throws on a malformed one. */
export function decodeAgentMailReadOpen(value: unknown): AgentMailReadOpen {
  const decoded = openAnswer(value);
  if (!isDynamicRecord(decoded)) throw new Error("Invalid mail thread.");
  return {
    mailbox: readMailbox(decoded.mailbox),
    thread: readThread(decoded.thread),
    messageList: records(decoded.messageList).map(readMessage),
  };
}
