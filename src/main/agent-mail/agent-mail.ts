import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AGENT_MAIL_LIMITS,
  AGENT_MAIL_SEND_PATH,
  AGENT_MAIL_VERSION,
  cleanMessageId,
  decodeInboundMail,
  type InboundMail,
  normalizeMailAddress,
  type OutboundMail,
  signAgentMail,
  verifyAgentMail,
} from "@openbot/contracts/agent-mail";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { WEBHOOK_DELIVERY_ID_HEADER } from "@openbot/contracts/signal-protocol/webhook-route";
import type {
  AgentMailReadList,
  AgentMailReadMailbox,
  AgentMailReadMessage,
  AgentMailReadOpen,
  AgentMailReadThread,
} from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import {
  AGENT_MAILBOX_LIMIT,
  AGENT_MAILBOX_NAME_LIMIT,
  type AgentMailboxesState,
  type AgentMailboxInput,
  type AgentMailboxMode,
} from "@openbot/contracts/team-protocol/agent-mailboxes-v1";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, redactSecrets, registerSecretValue, toLogValue } from "@openbot/logging";
import { Effect } from "effect";
import type {
  AgentMailPort,
  EmailListCall,
  EmailReadCall,
  MailCallPlan,
  MailReadResult,
  MailToolCall,
} from "../../backend/agent/mail-tools";
import { parseStoredJson, writeJsonFileAtomically } from "../../backend/atomic-json-file";
import { isMissingFileError } from "../../backend/file-errors";
import { readBodyWithin } from "../http-body";
import type { SecretCipher } from "../provider-credential-store";
import { mailIsMarkdown, renderMarkdownMail } from "./agent-mail-html";
import {
  asksToOptOut,
  fencedInboundText,
  inboundMailNote,
  looksLikeAccountMail,
  optOutFooter,
  replySubject,
  senderUnconfirmed,
  UNTRUSTED_MAIL_NOTICE,
} from "./agent-mail-text";

const logger = createOpenBotLogger("agent-mail");

/** Outbound mail of one agent: a new sending domain earns its reputation slowly. */
export const AGENT_MAIL_RATE = { perHour: 20, perDay: 100 } as const;
/**
 * First contacts per mailbox in a rolling 24 hours, by the age of the sending domain's first-contact
 * sending: 10 in days 1-7, 20 in days 8-14, 50 after. Bounces and spam reports hold the step.
 */
export const FIRST_CONTACT_STEPS = [10, 20, 50] as const;
const WARMUP_WINDOW_MS = 7 * 24 * 3_600_000;
const BOUNCE_MAX_SHARE = 0.05;
const BOUNCE_MAX_COUNT = 3;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SEND_TIMEOUT_MS = 20_000;
const THREADS_LIMIT = 2_000;
const CONTACTS_LIMIT = 5_000;
const SEEN_LIMIT = 1_000;
const THREAD_IDS_LIMIT = 40;
/** What a thread keeps of its mail, for `email_list` and `email_read`. */
const MESSAGES_PER_THREAD = 30;
const MESSAGE_TEXT_LIMIT = 20_000;
/** The text a mailbox keeps in all; the oldest messages go first. */
const MAILBOX_TEXT_LIMIT = 2_000_000;
const THREAD_MAX_AGE_MS = 180 * DAY_MS;
/** A mail with no matching Message-ID joins the same sender's thread of the same subject this long. */
const SUBJECT_THREAD_MS = 30 * DAY_MS;

interface StoredMailbox {
  id: string;
  address: string;
  displayName: string;
  agentId: string;
  mode: AgentMailboxMode;
  /** Every mail from the address, a reply too, waits for the owner's own OK. */
  ownerApprovesEverySend: boolean;
  createdAt: number;
  lastMailAt: number | null;
  received: number;
}

interface StoredMessage {
  direction: "in" | "out";
  from: string;
  to: string;
  subject: string;
  at: number;
  text: string;
  /** The text was cut at the limit, or the mail itself was cut. */
  truncated: boolean;
  auth: { spf: string; dkim: string; dmarc: string } | null;
  attachments: { name: string; size: number }[];
}

interface StoredThread {
  id: string;
  mailboxId: string;
  peer: string;
  subject: string;
  /** Every Message-ID seen in the thread, both ways, newest last. */
  messageIds: string[];
  /** The customer's last Message-ID, which a reply names in `In-Reply-To`. */
  lastInboundId: string | null;
  references: string[];
  updatedAt: number;
  /** Kept messages, oldest first. A thread from before bodies were kept starts empty. */
  messages: StoredMessage[];
  /** Older messages exist that are not kept: the thread is older than this feature, or the cap cut them. */
  olderDropped: boolean;
  /** When the agent last read the thread: later received messages are unread. */
  readAt: number;
}

interface StoredContact {
  mailboxId: string;
  address: string;
  approvedAt: number | null;
  optedOutAt: number | null;
}

interface StoredSend {
  key: string;
  agentId: string;
  mailboxId: string;
  at: number;
  firstContact: boolean;
  result: Record<string, string>;
}

/** A sending domain's warm-up: when its first-contact sending began and the highest step it reached. */
interface StoredWarmup {
  domain: string;
  startedAt: number;
  limit: number;
}

/** A bounce or spam report on a domain's mail. */
interface StoredBounce {
  domain: string;
  at: number;
}

interface StoredFile {
  version: 1;
  routeId: string;
  secretCiphertext: string | null;
  workerUrl: string | null;
  lastMailAt: number | null;
  lastStatus: number | null;
  mailboxes: StoredMailbox[];
  threads: StoredThread[];
  contacts: StoredContact[];
  sends: StoredSend[];
  seen: string[];
  warmups: StoredWarmup[];
  bounces: StoredBounce[];
}

export interface AgentMailHooks {
  /** The agent with its space, or null when it is gone or hidden. */
  agent(agentId: string): { id: string; name: string; spaceId: string } | null;
  /** Puts the note in the agent's chat as an `inbound-email` notice; the key makes a retry send once. */
  deliver(input: { agentId: string; text: string; clientMessageId: string }): Promise<void>;
  /** Files the mail in the space's customer-inbox loop, when there is one. */
  loopCard(input: { agentId: string; threadId: string; title: string; from: string; question: string }): void;
}

export class AgentMailboxRejected extends Error {}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isString) : []);
const numberOrNull = (value: unknown): number | null => (isNumber(value) ? value : null);

/** An automated delivery failure: from mailer-daemon or postmaster, or titled as one. */
function isBounceMail(mail: Pick<InboundMail, "from" | "subject">): boolean {
  return (
    /^(mailer-daemon|postmaster)@/iu.test(mail.from.address) ||
    /delivery status notification|undeliverable|delivery (has )?failed|mail delivery failed|returned mail/iu.test(
      mail.subject,
    )
  );
}

function decodeMessages(value: unknown): StoredMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDynamicRecord).flatMap((item) => {
    if (!isString(item.text) || !isNumber(item.at)) return [];
    const auth = isDynamicRecord(item.auth)
      ? {
          spf: isString(item.auth.spf) ? item.auth.spf : "none",
          dkim: isString(item.auth.dkim) ? item.auth.dkim : "none",
          dmarc: isString(item.auth.dmarc) ? item.auth.dmarc : "none",
        }
      : null;
    return [
      {
        direction: item.direction === "out" ? "out" : "in",
        from: isString(item.from) ? item.from : "",
        to: isString(item.to) ? item.to : "",
        subject: isString(item.subject) ? item.subject : "",
        at: item.at,
        text: item.text,
        truncated: item.truncated === true,
        auth,
        attachments: (Array.isArray(item.attachments) ? item.attachments.filter(isDynamicRecord) : []).flatMap(
          (file) => (isString(file.name) ? [{ name: file.name, size: numberOrNull(file.size) ?? 0 }] : []),
        ),
      } satisfies StoredMessage,
    ];
  });
}

/** Keeps the newest messages within the caps; threads past the age limit go. */
function pruneThreads(threads: StoredThread[], now: number): StoredThread[] {
  const fresh = threads
    .filter((thread) => now - thread.updatedAt < THREAD_MAX_AGE_MS)
    .map((thread) =>
      thread.messages.length > MESSAGES_PER_THREAD
        ? { ...thread, messages: thread.messages.slice(-MESSAGES_PER_THREAD), olderDropped: true }
        : thread,
    );
  const byMailbox = new Map<string, number>();
  for (const thread of fresh)
    byMailbox.set(thread.mailboxId, (byMailbox.get(thread.mailboxId) ?? 0) + threadTextSize(thread));
  const over = [...byMailbox].filter(([, size]) => size > MAILBOX_TEXT_LIMIT).map(([id]) => id);
  if (over.length === 0) return fresh;
  let result = fresh;
  for (const mailboxId of over) {
    let size = byMailbox.get(mailboxId) ?? 0;
    // Drop the oldest message of the mailbox, one at a time, until it fits.
    while (size > MAILBOX_TEXT_LIMIT) {
      let oldest: { thread: StoredThread; at: number } | null = null;
      for (const thread of result) {
        const first = thread.messages[0];
        if (thread.mailboxId === mailboxId && first && (!oldest || first.at < oldest.at))
          oldest = { thread, at: first.at };
      }
      if (!oldest) break;
      const dropped = oldest.thread.messages[0];
      size -= (dropped?.text.length ?? 0) + 200;
      const target = oldest.thread;
      result = result.map((thread) =>
        thread === target ? { ...thread, messages: thread.messages.slice(1), olderDropped: true } : thread,
      );
    }
  }
  return result;
}

function threadTextSize(thread: StoredThread): number {
  return thread.messages.reduce((sum, message) => sum + message.text.length + 200, 0);
}

function keptText(text: string): { text: string; truncated: boolean } {
  const clean = redactSecrets(text);
  return clean.length > MESSAGE_TEXT_LIMIT
    ? { text: clean.slice(0, MESSAGE_TEXT_LIMIT), truncated: true }
    : { text: clean, truncated: false };
}

function decodeFile(value: unknown): StoredFile | null {
  if (!isDynamicRecord(value) || !isString(value.routeId)) return null;
  const records = (list: unknown) => (Array.isArray(list) ? list.filter(isDynamicRecord) : []);
  return {
    version: 1,
    routeId: value.routeId,
    secretCiphertext: isString(value.secretCiphertext) ? value.secretCiphertext : null,
    workerUrl: isString(value.workerUrl) ? value.workerUrl : null,
    lastMailAt: numberOrNull(value.lastMailAt),
    lastStatus: numberOrNull(value.lastStatus),
    mailboxes: records(value.mailboxes).flatMap((item) =>
      isString(item.id) && isString(item.address) && isString(item.agentId)
        ? [
            {
              id: item.id,
              address: item.address,
              displayName: isString(item.displayName) ? item.displayName : "",
              agentId: item.agentId,
              mode: item.mode === "write-first" ? "write-first" : "reply",
              ownerApprovesEverySend: item.ownerApprovesEverySend === true,
              createdAt: numberOrNull(item.createdAt) ?? 0,
              lastMailAt: numberOrNull(item.lastMailAt),
              received: numberOrNull(item.received) ?? 0,
            } satisfies StoredMailbox,
          ]
        : [],
    ),
    threads: records(value.threads).flatMap((item) =>
      isString(item.id) && isString(item.mailboxId) && isString(item.peer)
        ? [
            {
              id: item.id,
              mailboxId: item.mailboxId,
              peer: item.peer,
              subject: isString(item.subject) ? item.subject : "",
              messageIds: strings(item.messageIds),
              lastInboundId: isString(item.lastInboundId) ? item.lastInboundId : null,
              references: strings(item.references),
              updatedAt: numberOrNull(item.updatedAt) ?? 0,
              messages: decodeMessages(item.messages),
              // A thread saved before bodies were kept has no `messages` at all.
              olderDropped: Array.isArray(item.messages) ? item.olderDropped === true : true,
              readAt: numberOrNull(item.readAt) ?? numberOrNull(item.updatedAt) ?? 0,
            } satisfies StoredThread,
          ]
        : [],
    ),
    contacts: records(value.contacts).flatMap((item) =>
      isString(item.mailboxId) && isString(item.address)
        ? [
            {
              mailboxId: item.mailboxId,
              address: item.address,
              approvedAt: numberOrNull(item.approvedAt),
              optedOutAt: numberOrNull(item.optedOutAt),
            },
          ]
        : [],
    ),
    sends: records(value.sends).flatMap((item) =>
      isString(item.key) && isString(item.agentId) && isString(item.mailboxId) && isNumber(item.at)
        ? [
            {
              key: item.key,
              agentId: item.agentId,
              mailboxId: item.mailboxId,
              at: item.at,
              firstContact: item.firstContact === true,
              result: isDynamicRecord(item.result)
                ? Object.fromEntries(
                    Object.entries(item.result).filter((entry): entry is [string, string] => isString(entry[1])),
                  )
                : {},
            },
          ]
        : [],
    ),
    seen: strings(value.seen),
    warmups: records(value.warmups).flatMap((item) =>
      isString(item.domain) && isNumber(item.startedAt)
        ? [
            {
              domain: item.domain,
              startedAt: item.startedAt,
              limit: numberOrNull(item.limit) ?? FIRST_CONTACT_STEPS[0],
            },
          ]
        : [],
    ),
    bounces: records(value.bounces).flatMap((item) =>
      isString(item.domain) && isNumber(item.at) ? [{ domain: item.domain, at: item.at }] : [],
    ),
  };
}

function normalizedSubject(subject: string): string {
  return subject
    .replace(/^((re|aw|fw|fwd|rv)\s*:\s*)+/iu, "")
    .trim()
    .toLowerCase();
}

/** A Worker address: https, or a loopback http address for a local test. */
export function workerOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return null;
  }
}

/** The Worker's answer to `/send`: the message id, or Cloudflare's error code. */
async function workerAnswer(response: Response): Promise<{ messageId: string | null; error: string }> {
  let value: unknown = null;
  try {
    value = await response.json();
  } catch {
    // Not JSON: a proxy's error page.
  }
  if (!isDynamicRecord(value)) return { messageId: null, error: "" };
  return {
    messageId: cleanMessageId(isString(value.messageId) ? value.messageId : null),
    error: isString(value.error) ? value.error.slice(0, 64) : "",
  };
}

function answer(response: ServerResponse, status: number): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify({ status }));
}

/**
 * Agent mailboxes: a business address, such as `ventas@aprendivo.com`, bound to one agent. The mail
 * Worker (`apps/email-app`) posts each inbound message to `/hooks/<route id>` on the connector
 * gateway, signed with the mail secret; the message becomes an `inbound-email` note in the agent's
 * chat, threaded by Message-ID and References, and a card in the space's customer-inbox loop.
 * `email_reply` and `email_send` go back through the Worker's `/send`, within per-agent limits and
 * after the owner's OK for a first contact. The state is one JSON file of the profile; the secret is
 * encrypted with the host's secret storage.
 */
export class AgentMail {
  readonly #file: string;
  readonly #cipher: SecretCipher;
  readonly #hooks: AgentMailHooks;
  readonly #gateway: { listening(): boolean; publicUrl(): string | null };
  readonly #now: () => number;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;
  #state: StoredFile;
  #operations: Promise<void> = Promise.resolve();
  #writing: Promise<void> = Promise.resolve();

  constructor(options: {
    file: string;
    cipher: SecretCipher;
    hooks: AgentMailHooks;
    gateway: { listening(): boolean; publicUrl(): string | null };
    now?: () => number;
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
  }) {
    this.#file = options.file;
    this.#cipher = options.cipher;
    this.#hooks = options.hooks;
    this.#gateway = options.gateway;
    this.#now = options.now ?? Date.now;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#state = this.#read();
  }

  // --- Settings ---

  state(): AgentMailboxesState {
    const base = this.#gateway.listening() ? this.#gateway.publicUrl() : null;
    const dayAgo = this.#now() - DAY_MS;
    return {
      gateway: { listening: this.#gateway.listening(), publicUrl: this.#gateway.publicUrl() },
      inboxUrl: base ? `${base}/hooks/${this.#state.routeId}` : null,
      workerUrl: this.#state.workerUrl,
      hasSecret: this.#state.secretCiphertext !== null,
      lastMailAt: this.#state.lastMailAt,
      lastStatus: this.#state.lastStatus,
      mailboxes: this.#state.mailboxes.map((mailbox) => {
        const agent = this.#hooks.agent(mailbox.agentId);
        return {
          id: mailbox.id,
          address: mailbox.address,
          displayName: mailbox.displayName,
          agentId: mailbox.agentId,
          agentName: (agent?.name ?? mailbox.agentId).slice(0, 200),
          spaceId: agent?.spaceId ?? "",
          mode: mailbox.mode,
          createdAt: mailbox.createdAt,
          lastMailAt: mailbox.lastMailAt,
          received: mailbox.received,
          sentToday: this.#state.sends.filter((send) => send.mailboxId === mailbox.id && send.at > dayAgo).length,
          ownerApprovesEverySend: mailbox.ownerApprovesEverySend,
        };
      }),
    };
  }

  // --- Read-only look for the owner and the admins (`agent-mail-read-v1`) ---

  #readMailbox(mailbox: StoredMailbox, visible: (agentId: string) => boolean): AgentMailReadMailbox | null {
    const agent = this.#hooks.agent(mailbox.agentId);
    if (!agent || !visible(mailbox.agentId)) return null;
    return {
      id: mailbox.id,
      address: mailbox.address,
      agentId: mailbox.agentId,
      agentName: agent.name.slice(0, 200),
      spaceId: agent.spaceId.slice(0, 128),
    };
  }

  #threadSummary(thread: StoredThread): AgentMailReadThread {
    const last = thread.messages.at(-1);
    const snippet = (last?.text ?? "").replace(/\s+/gu, " ").trim().slice(0, 200);
    return {
      id: thread.id,
      peer: thread.peer.slice(0, 254),
      subject: thread.subject.slice(0, 300),
      snippet,
      lastAt: last?.at ?? thread.updatedAt,
      lastDirection: last ? last.direction : "none",
      messages: thread.messages.length,
      olderDropped: thread.olderDropped,
    };
  }

  /**
   * The threads of one mailbox for the owner's view, newest first. `visible` says which agents the
   * caller may see: any other mailbox is as good as missing. It never marks a thread read: `readAt` is
   * the agent's own.
   */
  viewThreads(
    input: { mailboxId: string; query?: string | undefined; limit?: number | undefined },
    visible: (agentId: string) => boolean,
  ): AgentMailReadList | null {
    const stored = this.#state.mailboxes.find((item) => item.id === input.mailboxId);
    const mailbox = stored ? this.#readMailbox(stored, visible) : null;
    if (!mailbox) return null;
    const words = (input.query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
    const matching = this.#state.threads
      .filter((thread) => thread.mailboxId === mailbox.id)
      .filter((thread) => {
        if (words.length === 0) return true;
        const hay =
          `${thread.subject}\n${thread.peer}\n${thread.messages.map((message) => message.text).join("\n")}`.toLowerCase();
        return words.every((word) => hay.includes(word));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      mailbox,
      total: matching.length,
      threads: matching
        .slice(0, Math.min(Math.max(input.limit ?? 50, 1), 100))
        .map((thread) => this.#threadSummary(thread)),
    };
  }

  /** One thread with its kept messages, oldest first, for the owner's view. Plain text only. */
  viewThread(threadId: string, visible: (agentId: string) => boolean): AgentMailReadOpen | null {
    const thread = this.#state.threads.find((item) => item.id === threadId);
    const stored = thread ? this.#state.mailboxes.find((item) => item.id === thread.mailboxId) : undefined;
    const mailbox = stored ? this.#readMailbox(stored, visible) : null;
    if (!thread || !mailbox) return null;
    const messageList: AgentMailReadMessage[] = thread.messages.map((message) => ({
      direction: message.direction,
      from: message.from.slice(0, 320),
      to: message.to.slice(0, 320),
      subject: message.subject.slice(0, 300),
      at: message.at,
      text: message.text.slice(0, MESSAGE_TEXT_LIMIT),
      truncated: message.truncated,
      senderUnconfirmed: message.direction === "in" && message.auth !== null && senderUnconfirmed(message.auth),
      attachments: message.attachments.slice(0, 50).map((file) => ({ name: file.name.slice(0, 255), size: file.size })),
    }));
    return { mailbox, thread: this.#threadSummary(thread), messageList };
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#operations.then(work, work);
    this.#operations = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  saveMailbox(input: AgentMailboxInput): Promise<AgentMailboxesState> {
    return this.#serialize(async () => {
      const address = normalizeMailAddress(input.address);
      if (!address) throw new AgentMailboxRejected(sourceText("error.team.mailboxAddressInvalid"));
      if (!this.#hooks.agent(input.agentId))
        throw new AgentMailboxRejected(sourceText("error.team.mailboxAgentUnknown"));
      const taken = this.#state.mailboxes.find((mailbox) => mailbox.address === address && mailbox.id !== input.id);
      if (taken) throw new AgentMailboxRejected(sourceText("error.team.mailboxAddressTaken", { address }));
      const existing = input.id ? this.#state.mailboxes.find((mailbox) => mailbox.id === input.id) : undefined;
      if (input.id && !existing) throw new AgentMailboxRejected(sourceText("error.team.mailboxGone"));
      if (!existing && this.#state.mailboxes.length >= AGENT_MAILBOX_LIMIT)
        throw new AgentMailboxRejected(sourceText("error.team.mailboxLimit", { limit: String(AGENT_MAILBOX_LIMIT) }));
      const next: StoredMailbox = {
        id: existing?.id ?? `mbx_${randomUUID()}`,
        address,
        displayName: (input.displayName ?? "")
          .replace(/[\r\n<>"]+/gu, " ")
          .trim()
          .slice(0, AGENT_MAILBOX_NAME_LIMIT),
        agentId: input.agentId,
        mode: input.mode,
        // A save that does not name it (an older client) keeps it: only an explicit false turns it off.
        ownerApprovesEverySend: input.ownerApprovesEverySend ?? existing?.ownerApprovesEverySend ?? false,
        createdAt: existing?.createdAt ?? this.#now(),
        lastMailAt: existing?.lastMailAt ?? null,
        received: existing?.received ?? 0,
      };
      this.#state = {
        ...this.#state,
        mailboxes: existing
          ? this.#state.mailboxes.map((mailbox) => (mailbox.id === next.id ? next : mailbox))
          : [...this.#state.mailboxes, next],
      };
      await this.#save();
      return this.state();
    });
  }

  removeMailbox(id: string): Promise<AgentMailboxesState> {
    return this.#serialize(async () => {
      this.#state = {
        ...this.#state,
        mailboxes: this.#state.mailboxes.filter((mailbox) => mailbox.id !== id),
        threads: this.#state.threads.filter((thread) => thread.mailboxId !== id),
        contacts: this.#state.contacts.filter((contact) => contact.mailboxId !== id),
      };
      await this.#save();
      return this.state();
    });
  }

  setWorker(value: string): Promise<AgentMailboxesState> {
    return this.#serialize(async () => {
      const workerUrl = value.trim() ? workerOrigin(value) : null;
      if (value.trim() && !workerUrl) throw new AgentMailboxRejected(sourceText("error.team.mailboxWorkerUrlInvalid"));
      this.#state = { ...this.#state, workerUrl };
      await this.#save();
      return this.state();
    });
  }

  /** A new mail secret, shown once. The old one stops working at once. */
  newSecret(): Promise<{ state: AgentMailboxesState; secret: string }> {
    return this.#serialize(async () => {
      const secret = `ams_${randomBytes(32).toString("base64url")}`;
      registerSecretValue(secret);
      this.#state = { ...this.#state, secretCiphertext: this.#cipher.encrypt(secret).toString("base64") };
      await this.#save();
      return { state: this.state(), secret };
    });
  }

  #secret(): string | null {
    if (!this.#state.secretCiphertext) return null;
    const secret = this.#cipher.decrypt(Buffer.from(this.#state.secretCiphertext, "base64"));
    registerSecretValue(secret);
    return secret;
  }

  // --- Inbound ---

  /** The mail inbox is this path of the gateway's `/hooks/`. */
  owns(path: string): boolean {
    return path === `/hooks/${this.#state.routeId}` || path === `/hooks/${this.#state.routeId}/`;
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST") return answer(response, 405);
    const body = await readBodyWithin(request, AGENT_MAIL_LIMITS.body);
    if (body === null) return await this.#serialize(() => this.#answer(response, 413, false));
    await this.#serialize(async () => {
      const outcome = await this.#receive(request, body.toString("utf8")).catch((error: unknown) => {
        logger.warn("A mail did not reach its agent.", toLogValue(error));
        return { status: 503, saved: false };
      });
      await this.#answer(response, outcome.status, outcome.saved);
    });
  }

  /** Answers after the status is saved, so nothing writes the file once the request is done. */
  async #answer(response: ServerResponse, status: number, saved: boolean): Promise<void> {
    if (!saved && status !== 401 && status !== 200) {
      this.#state = { ...this.#state, lastMailAt: this.#now(), lastStatus: status };
      await this.#save();
    }
    answer(response, status);
  }

  async #receive(request: IncomingMessage, body: string): Promise<{ status: number; saved: boolean }> {
    const secret = this.#secret();
    if (!secret) return { status: 503, saved: false };
    const header = (name: string) => {
      const raw = request.headers[name];
      return (Array.isArray(raw) ? raw[0] : raw) ?? null;
    };
    if (!(await verifyAgentMail(secret, header, body, this.#now()))) return { status: 401, saved: false };
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return { status: 400, saved: false };
    }
    const mail = decodeInboundMail(value);
    if (!mail) return { status: 400, saved: false };
    const deliveryId = header(WEBHOOK_DELIVERY_ID_HEADER) ?? "";
    if (this.#state.seen.includes(deliveryId)) return { status: 200, saved: false };
    const mailbox = this.#state.mailboxes.find((item) => item.address === mail.to);
    if (!mailbox || !this.#hooks.agent(mailbox.agentId)) return { status: 404, saved: false };
    return this.#accept(mailbox, mail, deliveryId);
  }

  async #accept(
    mailbox: StoredMailbox,
    mail: InboundMail,
    deliveryId: string,
  ): Promise<{ status: number; saved: boolean }> {
    const now = this.#now();
    const known = this.#threadFor(mailbox, mail);
    const thread: StoredThread = known ?? {
      id: `mt_${randomBytes(9).toString("base64url")}`,
      mailboxId: mailbox.id,
      peer: mail.from.address,
      subject: mail.subject,
      messageIds: [],
      lastInboundId: null,
      references: [],
      updatedAt: now,
      messages: [],
      olderDropped: false,
      readAt: 0,
    };
    const optedOut = asksToOptOut(mail);
    // An out-of-office, a bounce or a newsletter is kept out of the agent's chat: answering it loops.
    // A sign-up or verification mail is automated too, but an agent waits for its code or link.
    const accountMail = mail.automated && looksLikeAccountMail(mail);
    if (!mail.automated || accountMail) {
      await this.#hooks.deliver({
        agentId: mailbox.agentId,
        text: inboundMailNote({ mail, threadId: thread.id, optedOut, followUp: known !== null, accountMail }),
        clientMessageId: deliveryId,
      });
    }
    if (!mail.automated) {
      try {
        const from = mail.from.name ? `${mail.from.name} <${mail.from.address}>` : mail.from.address;
        this.#hooks.loopCard({
          agentId: mailbox.agentId,
          threadId: thread.id,
          title: (mail.subject || from).slice(0, 200),
          from,
          question: mail.text.slice(0, 2_000),
        });
      } catch (error) {
        logger.warn("A mail was not filed in the customer inbox loop.", toLogValue(error));
      }
    }
    const kept = keptText(mail.text);
    const received: StoredMessage = {
      direction: "in",
      from: mail.from.name ? `${mail.from.name} <${mail.from.address}>` : mail.from.address,
      to: mail.to,
      subject: mail.subject,
      at: now,
      text: kept.text,
      truncated: kept.truncated || mail.textTruncated,
      auth: { spf: mail.auth.spf, dkim: mail.auth.dkim, dmarc: mail.auth.dmarc },
      attachments: mail.attachments.map((file) => ({ name: file.filename.slice(0, 200), size: file.size })),
    };
    const nextThread: StoredThread = {
      ...thread,
      messageIds: [...thread.messageIds.filter((id) => id !== mail.messageId), mail.messageId].slice(-THREAD_IDS_LIMIT),
      lastInboundId: mail.messageId,
      references: [...mail.references.filter((id) => id !== mail.messageId), mail.messageId].slice(
        -AGENT_MAIL_LIMITS.references,
      ),
      updatedAt: now,
      messages: [...thread.messages, received].slice(-MESSAGES_PER_THREAD),
      olderDropped: thread.olderDropped || thread.messages.length >= MESSAGES_PER_THREAD,
    };
    this.#state = {
      ...this.#state,
      lastMailAt: now,
      lastStatus: 202,
      mailboxes: this.#state.mailboxes.map((item) =>
        item.id === mailbox.id ? { ...item, lastMailAt: now, received: item.received + 1 } : item,
      ),
      threads: pruneThreads(
        [...this.#state.threads.filter((item) => item.id !== thread.id), nextThread]
          .sort((a, b) => a.updatedAt - b.updatedAt)
          .slice(-THREADS_LIMIT),
        now,
      ),
      bounces: this.#noteBounce(mailbox, mail, known, optedOut, now),
      contacts: optedOut ? this.#withContact(mailbox.id, mail.from.address, { optedOutAt: now }) : this.#state.contacts,
      seen: [...this.#state.seen, deliveryId].slice(-SEEN_LIMIT),
    };
    await this.#save();
    return { status: 202, saved: true };
  }

  #threadFor(mailbox: StoredMailbox, mail: InboundMail): StoredThread | null {
    const ids = new Set([...(mail.inReplyTo ? [mail.inReplyTo] : []), ...mail.references]);
    const threads = this.#state.threads.filter((thread) => thread.mailboxId === mailbox.id);
    const byId = threads.find((thread) => thread.messageIds.some((id) => ids.has(id)));
    if (byId) return byId;
    const subject = normalizedSubject(mail.subject);
    return (
      threads
        .filter(
          (thread) =>
            thread.peer === mail.from.address &&
            subject !== "" &&
            normalizedSubject(thread.subject) === subject &&
            this.#now() - thread.updatedAt < SUBJECT_THREAD_MS,
        )
        .at(-1) ?? null
    );
  }

  #contact(mailboxId: string, address: string): StoredContact | undefined {
    return this.#state.contacts.find((contact) => contact.mailboxId === mailboxId && contact.address === address);
  }

  #withContact(mailboxId: string, address: string, change: Partial<StoredContact>): StoredContact[] {
    const found = this.#contact(mailboxId, address);
    const existing = found ?? { mailboxId, address, approvedAt: null, optedOutAt: null };
    return [
      ...(found ? this.#state.contacts.filter((contact) => contact !== found) : this.#state.contacts),
      { ...existing, ...change },
    ].slice(-CONTACTS_LIMIT);
  }

  // --- Outbound (the tools) ---

  readonly port: AgentMailPort = {
    list: (agentId, call) => this.#list(agentId, call),
    read: (agentId, call) => this.#serialize(() => this.#readThread(agentId, call)),
    plan: (agentId, call) => {
      const resolved = this.#resolve(agentId, call);
      return "message" in resolved ? { ok: false, message: resolved.message } : { ok: true, plan: resolved.plan };
    },
    send: (agentId, call, options) => this.#serialize(() => this.#send(agentId, call, options)),
  };

  #ownMailboxes(agentId: string): StoredMailbox[] {
    // Only the owning agent, and only while it exists: a removed or hidden agent reads nothing.
    return this.#hooks.agent(agentId) ? this.#state.mailboxes.filter((mailbox) => mailbox.agentId === agentId) : [];
  }

  #list(agentId: string, call: EmailListCall): { ok: true; result: MailReadResult } | { ok: false; message: string } {
    const own = this.#ownMailboxes(agentId);
    if (own.length === 0)
      return { ok: false, message: "You have no mail address. The owner adds one in Secrets, under Agent mailboxes." };
    const wanted = call.mailbox ? normalizeMailAddress(call.mailbox) : null;
    if (call.mailbox && (!wanted || !own.some((mailbox) => mailbox.address === wanted)))
      return {
        ok: false,
        message: `${call.mailbox} is not your address. Your addresses: ${own.map((mailbox) => mailbox.address).join(", ")}.`,
      };
    const ids = new Map(own.filter((mailbox) => !wanted || mailbox.address === wanted).map((m) => [m.id, m.address]));
    const words = (call.query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
    const matching = this.#state.threads
      .filter((thread) => ids.has(thread.mailboxId))
      .filter((thread) => {
        if (words.length === 0) return true;
        const hay =
          `${thread.subject}\n${thread.peer}\n${thread.messages.map((message) => message.text).join("\n")}`.toLowerCase();
        return words.every((word) => hay.includes(word));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const threads = matching.slice(0, call.limit ?? 20).map((thread) => {
      const last = thread.messages.at(-1);
      return {
        threadId: thread.id,
        mailbox: ids.get(thread.mailboxId) ?? "",
        peer: thread.peer,
        subject: thread.subject,
        lastAt: new Date(last?.at ?? thread.updatedAt).toISOString(),
        lastDirection: last ? (last.direction === "in" ? "received" : "sent") : "unknown",
        messages: thread.messages.length,
        unread: thread.messages.filter((message) => message.direction === "in" && message.at > thread.readAt).length,
        ...(thread.olderDropped ? { olderMessagesNotKept: true } : {}),
      };
    });
    return { ok: true, result: { threads, total: matching.length } };
  }

  async #readThread(
    agentId: string,
    call: EmailReadCall,
  ): Promise<{ ok: true; result: MailReadResult } | { ok: false; message: string }> {
    const own = this.#ownMailboxes(agentId);
    const thread = this.#state.threads.find((item) => item.id === call.threadId);
    const mailbox = thread ? own.find((item) => item.id === thread.mailboxId) : undefined;
    if (!thread || !mailbox)
      return { ok: false, message: `No mail thread ${call.threadId} in your mailbox. List yours with email_list.` };
    const hasInbound = thread.messages.some((message) => message.direction === "in");
    const now = this.#now();
    if (hasInbound && thread.readAt < now) {
      this.#state = {
        ...this.#state,
        threads: this.#state.threads.map((item) => (item.id === thread.id ? { ...item, readAt: now } : item)),
      };
      await this.#save();
    }
    const messages = thread.messages.map((message) => ({
      direction: message.direction === "in" ? "received" : "sent",
      from: message.from,
      to: message.to,
      subject: message.subject,
      date: new Date(message.at).toISOString(),
      ...(message.auth
        ? { senderCheck: `SPF ${message.auth.spf}, DKIM ${message.auth.dkim}, DMARC ${message.auth.dmarc}` }
        : {}),
      ...(message.attachments.length
        ? { attachments: message.attachments.map((file) => `${file.name} (${file.size} bytes, not kept)`) }
        : {}),
      text: message.direction === "in" ? fencedInboundText(message.text, message.truncated) : message.text,
      ...(message.direction === "out" && message.truncated ? { textCut: true } : {}),
    }));
    return {
      ok: true,
      result: {
        threadId: thread.id,
        mailbox: mailbox.address,
        peer: thread.peer,
        subject: thread.subject,
        messages,
        ...(thread.olderDropped ? { olderMessagesNotKept: true } : {}),
        note: [
          thread.olderDropped
            ? thread.messages.length === 0
              ? "This thread is older than the mail history: its messages were not kept."
              : "Older messages of this thread were not kept; these are the ones that were."
            : "",
          UNTRUSTED_MAIL_NOTICE,
        ]
          .filter(Boolean)
          .join(" "),
      },
    };
  }

  #resolve(
    agentId: string,
    call: MailToolCall,
  ):
    | { message: string }
    | { plan: MailCallPlan; mailbox: StoredMailbox; thread: StoredThread | null; firstContact: boolean } {
    const own = this.#state.mailboxes.filter((mailbox) => mailbox.agentId === agentId);
    if (own.length === 0)
      return { message: "You have no mail address. The owner adds one in Secrets, under Agent mailboxes." };
    if (!this.#state.workerUrl || !this.#state.secretCiphertext)
      return { message: "Mail cannot leave yet: the owner has not linked the mail Worker in Secrets. Tell the owner." };
    let mailbox: StoredMailbox;
    let thread: StoredThread | null = null;
    let to: string;
    let subject: string;
    if (call.tool === "email_reply") {
      const found = this.#state.threads.find((item) => item.id === call.input.threadId);
      const owner = found ? own.find((item) => item.id === found.mailboxId) : undefined;
      if (!found || !owner)
        return {
          message: `No mail thread ${call.input.threadId} reached your address. Use the threadId from the mail note.`,
        };
      mailbox = owner;
      thread = found;
      to = found.peer;
      subject = replySubject(found.subject);
    } else {
      const writers = own.filter((item) => item.mode === "write-first");
      const from = call.input.from ? normalizeMailAddress(call.input.from) : null;
      const chosen = from ? writers.find((item) => item.address === from) : writers[0];
      if (!chosen)
        return {
          message: `None of your addresses (${own.map((item) => item.address).join(", ")}) may write first: the owner set them to reply only. Answer mail with email_reply instead.`,
        };
      const recipient = normalizeMailAddress(call.input.to);
      if (!recipient) return { message: `${call.input.to} is not a mail address.` };
      if (this.#state.mailboxes.some((item) => item.address === recipient))
        return { message: "That is an Atelier mailbox: message the agent with send_message instead." };
      if (this.#contact(chosen.id, recipient)?.optedOutAt)
        return { message: `${recipient} asked for no more mail. Do not write to them.` };
      mailbox = chosen;
      to = recipient;
      subject = call.input.subject.replace(/[\r\n]+/gu, " ").trim();
    }
    const now = this.#now();
    const mine = this.#state.sends.filter((send) => send.agentId === agentId);
    if (mine.filter((send) => send.at > now - HOUR_MS).length >= AGENT_MAIL_RATE.perHour)
      return { message: `You sent ${AGENT_MAIL_RATE.perHour} mails in the last hour, the limit. Send the rest later.` };
    if (mine.filter((send) => send.at > now - DAY_MS).length >= AGENT_MAIL_RATE.perDay)
      return { message: `You sent ${AGENT_MAIL_RATE.perDay} mails today, the limit. Send the rest tomorrow.` };
    const firstContact =
      call.tool === "email_send" &&
      !this.#state.threads.some((item) => item.mailboxId === mailbox.id && item.peer === to);
    if (firstContact) {
      const warm = this.#firstContactLimit(mailbox, now);
      const recent = this.#state.sends
        .filter((send) => send.firstContact && send.mailboxId === mailbox.id && send.at > now - DAY_MS)
        .sort((a, b) => a.at - b.at);
      if (recent.length >= warm.limit) {
        const frees = new Date((recent[recent.length - warm.limit]?.at ?? now) + DAY_MS).toISOString();
        return {
          message: `You wrote first to ${recent.length} new people in the last 24 hours, the limit for ${mailbox.address} right now (${warm.limit}${warm.held ? ", held because of bounces or spam reports" : ", it grows as the address builds a good sending record"}). The window rolls: it is not reset at midnight. The next slot frees at ${frees}. Write to the rest then.`,
        };
      }
    }
    // An address set to ask the owner for every mail asks for each one, a reply too, and only the
    // owner answers it. Otherwise only a first contact asks: a reply goes to someone who wrote first.
    const ownerOnly = mailbox.ownerApprovesEverySend;
    const needsApproval = ownerOnly || (firstContact && !this.#contact(mailbox.id, to)?.approvedAt);
    return {
      plan: { from: mailbox.address, to, subject, needsApproval, ownerOnly },
      mailbox,
      thread,
      firstContact,
    };
  }

  /** The first contacts one mailbox may write in a rolling 24 hours, by its domain's warm-up. */
  #firstContactLimit(mailbox: StoredMailbox, now: number): { limit: number; held: boolean; domain: string } {
    const domain = mailbox.address.split("@")[1] ?? "";
    const domainSends = this.#state.sends.filter(
      (send) => send.firstContact && this.#domainOf(send.mailboxId) === domain,
    );
    const warm = this.#state.warmups.find((item) => item.domain === domain);
    const started = warm?.startedAt ?? domainSends.reduce((first, send) => Math.min(first, send.at), now);
    const days = Math.floor((now - started) / DAY_MS);
    const steps = FIRST_CONTACT_STEPS;
    const byAge = days < 7 ? steps[0] : days < 14 ? steps[1] : steps[2];
    const weekAgo = now - WARMUP_WINDOW_MS;
    const bounces = this.#state.bounces.filter((item) => item.domain === domain && item.at > weekAgo).length;
    const contacts = domainSends.filter((send) => send.at > weekAgo).length;
    const slow = bounces > BOUNCE_MAX_COUNT || (contacts > 0 && bounces / contacts > BOUNCE_MAX_SHARE);
    // A slow-down holds the step already reached: it does not step up.
    const limit = slow ? Math.min(byAge, warm?.limit ?? byAge) : byAge;
    return { limit, held: slow && byAge > limit, domain };
  }

  #domainOf(mailboxId: string): string | undefined {
    return this.#state.mailboxes.find((item) => item.id === mailboxId)?.address.split("@")[1];
  }

  /** Records the start of a domain's first-contact sending and the step it has reached. */
  #withWarmup(mailbox: StoredMailbox, now: number): StoredWarmup[] {
    const { limit, domain } = this.#firstContactLimit(mailbox, now);
    const found = this.#state.warmups.find((item) => item.domain === domain);
    const earliest = this.#state.sends
      .filter((send) => send.firstContact && this.#domainOf(send.mailboxId) === domain)
      .reduce((first, send) => Math.min(first, send.at), now);
    const next: StoredWarmup = { domain, startedAt: found?.startedAt ?? earliest, limit };
    return [...this.#state.warmups.filter((item) => item.domain !== domain), next];
  }

  /** The bounces list after this mail: a delivery failure of a mail Atelier sent, or an opt-out reply to one. */
  #noteBounce(mailbox: StoredMailbox, mail: InboundMail, known: StoredThread | null, optedOut: boolean, now: number) {
    const domain = mailbox.address.split("@")[1] ?? "";
    const sentTo = (thread: StoredThread) =>
      thread.mailboxId === mailbox.id &&
      thread.messages.some((message) => message.direction === "out" && now - message.at < WARMUP_WINDOW_MS);
    let hit = false;
    if (optedOut && known && sentTo(known)) hit = true;
    else if (isBounceMail(mail)) {
      const text = `${mail.subject}\n${mail.text}`.toLowerCase();
      hit =
        (known !== null && sentTo(known)) ||
        this.#state.threads.some((thread) => sentTo(thread) && text.includes(thread.peer.toLowerCase()));
    }
    if (!hit) return this.#state.bounces;
    return [...this.#state.bounces.filter((item) => item.at > now - WARMUP_WINDOW_MS), { domain, at: now }];
  }

  async #send(
    agentId: string,
    call: MailToolCall,
    options: { approved: boolean; key: string },
  ): Promise<{ ok: true; result: Record<string, string> } | { ok: false; message: string }> {
    const done = this.#state.sends.find((send) => send.key === options.key && send.agentId === agentId);
    if (done) return { ok: true, result: done.result };
    const resolved = this.#resolve(agentId, call);
    if ("message" in resolved) return { ok: false, message: resolved.message };
    const { plan, mailbox, thread, firstContact } = resolved;
    if (plan.needsApproval && !options.approved)
      return {
        ok: false,
        message: plan.ownerOnly
          ? `Every mail from ${plan.from} needs the owner's OK.`
          : `The first mail to ${plan.to} needs the owner's OK.`,
      };
    const secret = this.#secret();
    const workerUrl = this.#state.workerUrl;
    if (!secret || !workerUrl) return { ok: false, message: "Mail cannot leave yet. Tell the owner." };
    const agentName = this.#hooks.agent(agentId)?.name ?? "";
    const senderName = (mailbox.displayName || agentName).slice(0, AGENT_MAIL_LIMITS.name) || null;
    const subject = plan.subject.slice(0, AGENT_MAIL_LIMITS.subject);
    const written = call.input.text.trim();
    // Markdown goes out as a Motion-style HTML part with a plain-text part beside it.
    const rendered = mailIsMarkdown(written, call.input.format)
      ? renderMarkdownMail({
          markdown: written,
          subject,
          senderName,
          footer: firstContact ? optOutFooter().replace(/^\s*--\s*\n/u, "") : null,
        })
      : null;
    const outbound: OutboundMail = {
      version: AGENT_MAIL_VERSION,
      from: { address: mailbox.address, name: senderName },
      to: plan.to,
      subject,
      text: (rendered ? rendered.text : `${written}${firstContact ? `\n${optOutFooter()}` : ""}`).slice(
        0,
        AGENT_MAIL_LIMITS.sendText,
      ),
      html: rendered && rendered.html.length <= AGENT_MAIL_LIMITS.sendHtml ? rendered.html : null,
      inReplyTo: thread?.lastInboundId ?? null,
      references: thread?.references ?? [],
      listUnsubscribe: firstContact ? `<mailto:${mailbox.address}?subject=unsubscribe>` : null,
    };
    let body = JSON.stringify(outbound);
    // A send over the Worker's body limit keeps its text and drops the HTML part.
    if (outbound.html && body.length > AGENT_MAIL_LIMITS.body) body = JSON.stringify({ ...outbound, html: null });
    let response: Response;
    try {
      response = await this.#fetch(`${workerUrl}${AGENT_MAIL_SEND_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(await signAgentMail(secret, `send_${randomUUID()}`, body)) },
        body,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (error) {
      logger.warn("The mail Worker did not answer.", toLogValue(error));
      return { ok: false, message: "The mail Worker did not answer. The mail was not sent; try again later." };
    }
    const { messageId, error: code } = await workerAnswer(response);
    if (!response.ok) {
      const domain = mailbox.address.split("@")[1] ?? "";
      const why =
        response.status === 401
          ? "the Worker refused the host's signature: the mail secret in the Worker and in Atelier differ"
          : response.status === 403
            ? `the Worker does not send for ${domain}: add it to SENDER_DOMAINS`
            : `Cloudflare refused it (${code || response.status}); Email Sending may not be set up for ${domain}`;
      return { ok: false, message: `The mail was not sent: ${why}. Tell the owner.` };
    }
    const now = this.#now();
    const sentText = keptText(outbound.text);
    const sentMessage: StoredMessage = {
      direction: "out",
      from: mailbox.address,
      to: plan.to,
      subject: plan.subject,
      at: now,
      text: sentText.text,
      truncated: sentText.truncated,
      auth: null,
      attachments: [],
    };
    const nextThread: StoredThread = thread
      ? {
          ...thread,
          messageIds: messageId ? [...thread.messageIds, messageId].slice(-THREAD_IDS_LIMIT) : thread.messageIds,
          updatedAt: now,
          messages: [...thread.messages, sentMessage].slice(-MESSAGES_PER_THREAD),
          olderDropped: thread.olderDropped || thread.messages.length >= MESSAGES_PER_THREAD,
        }
      : {
          id: `mt_${randomBytes(9).toString("base64url")}`,
          mailboxId: mailbox.id,
          peer: plan.to,
          subject: plan.subject,
          messageIds: messageId ? [messageId] : [],
          lastInboundId: null,
          references: [],
          updatedAt: now,
          messages: [sentMessage],
          olderDropped: false,
          readAt: now,
        };
    const result: Record<string, string> = {
      status: "sent",
      to: plan.to,
      subject: plan.subject,
      threadId: nextThread.id,
      ...(messageId ? { messageId } : {}),
    };
    this.#state = {
      ...this.#state,
      threads: pruneThreads(
        [...this.#state.threads.filter((item) => item.id !== nextThread.id), nextThread].slice(-THREADS_LIMIT),
        now,
      ),
      warmups: firstContact ? this.#withWarmup(mailbox, now) : this.#state.warmups,
      contacts: options.approved ? this.#withContact(mailbox.id, plan.to, { approvedAt: now }) : this.#state.contacts,
      sends: [
        ...this.#state.sends.filter((send) => send.at > now - WARMUP_WINDOW_MS),
        { key: options.key, agentId, mailboxId: mailbox.id, at: now, firstContact, result },
      ],
    };
    await this.#save();
    return { ok: true, result };
  }

  // --- File ---

  #save(): Promise<void> {
    const snapshot = this.#state;
    this.#writing = this.#writing
      .catch(() => undefined)
      .then(() => Effect.runPromise(writeJsonFileAtomically(this.#file, snapshot, { createDirectory: true })));
    return this.#writing.catch((error: unknown) => {
      logger.warn("The mailbox file was not saved.", toLogValue(error));
    });
  }

  #read(): StoredFile {
    const fresh = (): StoredFile => ({
      version: 1,
      routeId: `mail_${randomBytes(18).toString("base64url")}`,
      secretCiphertext: null,
      workerUrl: null,
      lastMailAt: null,
      lastStatus: null,
      mailboxes: [],
      threads: [],
      contacts: [],
      sends: [],
      seen: [],
      warmups: [],
      bounces: [],
    });
    try {
      return parseStoredJson(this.#file, readFileSync(this.#file, "utf8"), decodeFile) ?? fresh();
    } catch (error) {
      const state = fresh();
      if (!isMissingFileError(error)) {
        // An unreadable file is kept for the operator; nothing is written over it until a change.
        logger.warn("The mailbox file could not be read.", toLogValue(error));
        return state;
      }
      // The route id must stay the same across restarts, so a fresh one is saved at once.
      Effect.runFork(
        writeJsonFileAtomically(this.#file, state, { createDirectory: true }).pipe(Effect.catch(() => Effect.void)),
      );
      return state;
    }
  }
}
