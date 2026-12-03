/*
 * Pure, framework-free owner decision queue and "Needs you" item derivation.
 * Shared across desktop, web, and mobile without browser globals or SolidJS.
 */

import { parseTrustApprovalCard, plainTrustAction } from "@openbot/contracts/agent-approvals";
import type { DecisionQueueEntry, DecisionQueueSource } from "@openbot/contracts/agent-learning";
import type { GuardrailEvent, GuardrailPause, GuardrailsView } from "@openbot/contracts/guardrails";
import {
  type AgentApproval,
  type AgentAttentionItem,
  type AgentAttentionKind,
  agentAttentionKey,
  type BrowserTakeoverRequest,
  type InsightAlert,
  isTicketAttention,
  type LoopDecision,
} from "@openbot/contracts/ipc";
import { UI_CONFIRM_ACTION_QUESTION_ID } from "@openbot/contracts/ui-blocks";
import type { AppMessages, Translate } from "@openbot/i18n";
import type { AppMobileMessages } from "@openbot/i18n/mobile";
import type { DeviceSeenStore } from "./device-storage-port";
import { type TicketAnswers, ticketAnswers, ticketTitle } from "./ticket-answers";

export const LOOP_DECISION_KEY_PREFIX = "loop-decision\n";
export const INSIGHT_ALERT_KEY_PREFIX = "insight:";
export const LEARNING_PROPOSAL_KEY_PREFIX = "learning:";
export const GUARDRAIL_PAUSE_KEY_PREFIX = "pause:";
export const INJECTION_BLOCKED_KEY_PREFIX = "injection:";

const INJECTION_WINDOW_MS = 24 * 3_600_000;
const HOST_LIST_GRACE_MS = 60_000;
const FIRST_SEEN_LIMIT = 500;

/** The six sources that feed the owner's decision queue. */
export type DecisionSourceKind =
  | "attention"
  | "loop-decision"
  | "insight-alert"
  | "learning-proposal"
  | "guardrail-pause"
  | "injection-blocked";

/** What a decision item asks of the owner, matching desktop and mobile display kinds. */
export type DecisionKind = AgentAttentionKind | "decision" | "ticket" | "alert" | "proposal" | "pause" | "injection";

/** One-tap choice button on a decision card. */
export interface DecisionOption {
  label: string;
  recommended: boolean;
  decline: boolean;
  /** Question id submitted when answering the decision card via `respondToPrompt`. */
  questionId: string;
}

/** The agent or system source that originated a decision item. */
export interface DecisionActor {
  id: string;
  kind: "agent" | "system";
  name: string;
  avatarSeed: string;
}

/** Discriminated payload pointing back to the underlying host record for action wiring. */
export type DecisionSource =
  | {
      kind: "attention";
      item: AgentAttentionItem;
      approval?: AgentApproval | undefined;
      isTicket: boolean;
      isBrowser: boolean;
      isDecisionCard: boolean;
      isTrustApproval: boolean;
      ticketAnswers?: TicketAnswers | undefined;
    }
  | { kind: "loop-decision"; decision: LoopDecision }
  | { kind: "insight-alert"; alert: InsightAlert }
  | { kind: "learning-proposal"; entry: DecisionQueueEntry }
  | { kind: "guardrail-pause"; pause: GuardrailPause }
  | { kind: "injection-blocked"; event: GuardrailEvent; canAllowOnce: boolean };

/** One waiting item in the owner's unified decision queue. */
export interface DecisionItem {
  key: string;
  sourceKind: DecisionSourceKind;
  source: DecisionSource;
  kind: DecisionKind;
  actor: DecisionActor;
  agentId?: string | undefined;
  channelId?: string | undefined;
  /** What the owner does, in a few words. */
  action: string;
  summary?: string | undefined;
  detail?: string | undefined;
  technical?: string | undefined;
  where?: string | undefined;
  spaceId?: string | undefined;
  amountUsd?: number | undefined;
  blocking: boolean;
  at: number;
  options?: readonly DecisionOption[] | undefined;
  canApprove: boolean;
  approveLabel?: string | undefined;
  canReject: boolean;
  rejectLabel?: string | undefined;
  rejectTakesNote: boolean;
  rejectNoteRequired: boolean;
  canDismiss: boolean;
  canAnswer: boolean;
  openLabel: string;
}

/** Translator subset shared by both desktop (`AppTranslate`) and mobile (`MobileTranslate`) catalogs. */
export type DecisionQueueTranslate = Translate<
  Pick<
    AppMessages & AppMobileMessages,
    | "insight.needsYou.alert"
    | "insight.title"
    | "status.agent.approvalCard.summary"
    | "trust.guardrails.resume"
    | "trust.title"
    | "uiBlock.decision.amount"
    | "workspace.activity.directMessage"
    | "workspace.activity.in"
    | "workspace.loops.needsYou.answer"
    | "workspace.loops.needsYou.approve"
    | "workspace.needsYou.action.apiKey"
    | "workspace.needsYou.action.approval"
    | "workspace.needsYou.action.decision"
    | "workspace.needsYou.action.form"
    | "workspace.needsYou.action.question"
    | "workspace.needsYou.action.secret"
    | "workspace.needsYou.action.secretAt"
    | "workspace.needsYou.action.signIn"
    | "workspace.needsYou.action.signInAt"
    | "workspace.needsYou.action.takeover"
    | "workspace.needsYou.action.takeoverAt"
    | "workspace.needsYou.action.ticket"
    | "workspace.needsYou.escalatedBy"
    | "workspace.needsYou.open"
    | "workspace.needsYou.plain.ifNo"
    | "workspace.needsYou.plain.ifYes"
    | "workspace.needsYou.ticket.acceptAsIs"
    | "workspace.needsYou.ticket.acceptedAsIs"
    | "workspace.needsYou.ticket.approve"
    | "workspace.needsYou.ticket.approved"
    | "workspace.needsYou.ticket.decline"
    | "workspace.needsYou.ticket.declined"
    | "workspace.needsYou.ticket.declinedNote"
    | "workspace.needsYou.ticket.message"
    | "workspace.needsYou.ticket.sendBack"
    | "workspace.needsYou.ticket.sentBack"
    | "workspace.needsYou.ticket.signIn"
    | "workspace.needsYou.ticket.signInNow"
    | "workspace.routines.agent"
    | "workspace.today.answer"
    | "workspace.today.apply"
    | "workspace.today.dismiss"
    | "workspace.today.injection"
    | "workspace.today.injectionAllow"
    | "workspace.today.injectionDetail"
    | "workspace.today.injectionSummary"
    | "workspace.today.learning"
    | "workspace.today.pausedAgent"
    | "workspace.today.pausedSpace"
    | "workspace.today.proposal.learning"
    | "workspace.today.proposal.playbook"
    | "workspace.today.proposal.review"
    | "workspace.today.source.browser"
    | "workspace.today.source.email"
    | "workspace.today.source.eventCheck"
    | "workspace.today.source.web"
    | "workspace.today.source.webhook"
    | "workspace.today.takeOver"
    | "workspace.view.loops"
  >
>;

export interface DecisionQueueInput {
  attentionItems?: readonly AgentAttentionItem[] | undefined;
  /** Held pending approvals, matched against attention items to parse trust cards and USD amounts. */
  approvals?: readonly AgentApproval[] | undefined;
  loopDecisions?: readonly LoopDecision[] | undefined;
  insightAlerts?: readonly InsightAlert[] | undefined;
  learningProposals?: readonly DecisionQueueEntry[] | undefined;
  guardrails?: Pick<GuardrailsView, "pauses" | "events"> | null | undefined;
  /** Whether the connected host supports allowing a blocked injection once. */
  canAllowBlockedInjection?: boolean | undefined;
  /** Per-device seen store for checking dismissed blocked injections (`dismissed-injections`). */
  seenStore?: Pick<DeviceSeenStore, "has"> | undefined;
  /** Server scope id for `seenStore`. */
  serverId?: string | undefined;
  /** Optional explicit set of dismissed injection event ids (merged with `seenStore`). */
  seenInjectionIds?: ReadonlySet<string> | undefined;
  /** Optimistically hidden decision keys filtered out of the queue. */
  hiddenKeys?: ReadonlySet<string> | undefined;
  /** Current clock in epoch ms. Defaults to `Date.now()`. */
  now?: number | undefined;
  t: DecisionQueueTranslate;
  /** Translates host-emitted English source strings into the reader's locale. Defaults to identity. */
  localizeSourceText?: ((text: string) => string) | undefined;
  /** Formats a US dollar amount for loop decision labels (e.g. `format.currencyUsd`). */
  formatUsd?: ((amount: number) => string) | undefined;
  /** Optional platform-specific label for Atelier-generated trust summaries (e.g. "Atelier's summary"). */
  atelierSummaryLabel?: string | undefined;
  /** Optional override for the "Amount" label on trust cards. Defaults to `uiBlock.decision.amount`. */
  amountLabel?: string | undefined;
  /** Resolves an agent's display name by id. */
  agentName?: ((agentId: string | undefined) => string) | undefined;
  /** Optional agent list used when `agentName` is not supplied. */
  agents?: readonly { id: string; name: string }[] | undefined;
  /** Resolves the channel a waiting attention item belongs to, if any. */
  channelForItem?: ((item: AgentAttentionItem) => { id: string; name: string } | undefined) | undefined;
  /** Fallback channel lookup by `item.channelId` when `channelForItem` is not supplied. */
  channelById?: ((channelId: string) => { id: string; name: string } | undefined) | undefined;
  /** Whether the host has multiple spaces enabled. */
  spacesAvailable?: boolean | undefined;
  spaceForAgent?: ((agentId: string) => string | undefined) | undefined;
  spaceForChannel?: ((channelId: string) => string | undefined) | undefined;
  spaceName?: ((spaceId: string) => string | undefined) | undefined;
}

export interface DecisionSpacePartition<T extends Pick<DecisionItem, "spaceId"> = DecisionItem> {
  here: T[];
  elsewhere: T[];
  countsBySpace: Record<string, number>;
}

/** A question that a client holds: its own event, or a snapshot entry. */
export interface HeldPrompt {
  requestId: string | number;
  agentId: string;
  threadId: string;
  turnId: string;
  questions?: readonly { question: string; isSecret?: boolean | undefined }[];
}

export interface NeedsYouSources {
  /** The host's whole list, or null where the host does not send it. */
  items: readonly AgentAttentionItem[] | null;
  prompts: readonly HeldPrompt[];
  approvals: readonly AgentApproval[];
  takeovers: readonly BrowserTakeoverRequest[];
}

export interface AttentionAgentRef {
  id: string;
  threadId: string;
}

export type AttentionSidebarPrompt =
  | { type: "browser-takeover-requested"; request: { turnId: string }; detail?: string | undefined }
  | { type: "prompt"; turnId: string; questions: { question: string }[] };

export interface AttentionSidebarApproval {
  turnId: string;
}

export interface AttentionChannelRequests {
  prompts: { agentId: string; threadId: string; questions: { question: string }[] }[];
  takeovers: { agentId: string; threadId: string; detail: string }[];
  approvals: { agentId: string; threadId: string }[];
}

export interface OptimisticDismissSet {
  has(key: string): boolean;
  keys(): ReadonlySet<string>;
  hide(key: string): void;
  restore(key: string): void;
  /** Optimistically hides `key`, awaits `action()`, and restores `key` if `action()` rejects. */
  run(key: string, action: () => Promise<void>): Promise<void>;
  /** Drops hidden keys that have disappeared from the latest host queue so stale entries do not accumulate. */
  reconcile(presentKeys: Iterable<string>): void;
  clear(): void;
  subscribe(listener: () => void): () => void;
}

type SortableDecision = Pick<DecisionItem, "blocking" | "amountUsd" | "at" | "key">;

/**
 * The order of the queue: what stops an agent's work first, then what spends the most money, then
 * the newest. The key breaks a tie, so the order never jumps between reads.
 */
export function compareDecisions(left: SortableDecision, right: SortableDecision): number {
  if (left.blocking !== right.blocking) return left.blocking ? -1 : 1;
  const money = (right.amountUsd ?? 0) - (left.amountUsd ?? 0);
  if (money !== 0) return money;
  if (left.at !== right.at) return right.at - left.at;
  return left.key.localeCompare(right.key);
}

/**
 * The dollar amount of a money approval's effect line, for the money order of the queue and the card:
 * "Hotmart · pay 19.00 USD · product X", "Meta ads · daily budget 10 → 50 USD" (the new amount,
 * after the arrow) or "Pay (19 USD)". The host always writes the currency code. A bare "$" is not
 * dollars: in Colombia or Mexico it is the peso, and in a shell command "$1" is an argument. An
 * amount in another currency gives none.
 */
export function amountIn(text: string): number | undefined {
  const line = text.split("\n")[0] ?? "";
  const after = line.split("→").at(-1) ?? line;
  const match = /(?:^|[\s(])(\d[\d,]*(?:\.\d+)?)\s?USD\b/u.exec(after);
  const value = match?.[1] ? Number(match[1].replaceAll(",", "")) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/**
 * The plain lines of a waiting ticket under its summary: why it matters, what a yes and a no do, and
 * the manager that passed it up. Without a plain summary yet, nothing: the raw reason is technical.
 */
export function ticketDetail(
  item: Pick<AgentAttentionItem, "plain" | "escalatedBy">,
  t: Translate<
    Pick<
      AppMessages & AppMobileMessages,
      "workspace.needsYou.escalatedBy" | "workspace.needsYou.plain.ifYes" | "workspace.needsYou.plain.ifNo"
    >
  >,
): string | undefined {
  const lines = [
    item.escalatedBy ? t("workspace.needsYou.escalatedBy", { name: item.escalatedBy }) : "",
    item.plain?.why ?? "",
    item.plain?.ifYes ? t("workspace.needsYou.plain.ifYes", { text: item.plain.ifYes }) : "",
    item.plain?.ifNo ? t("workspace.needsYou.plain.ifNo", { text: item.plain.ifNo }) : "",
  ].filter(Boolean);
  return lines.length ? lines.join("\n") : undefined;
}

const defaultFirstSeen = new Map<string, string>();

function seenAt(firstSeen: Map<string, string>, key: string, now: number): string {
  let at = firstSeen.get(key);
  if (!at) {
    at = new Date(now).toISOString();
    firstSeen.set(key, at);
    if (firstSeen.size > FIRST_SEEN_LIMIT) {
      const oldest = firstSeen.keys().next().value;
      if (oldest !== undefined) firstSeen.delete(oldest);
    }
  }
  return at;
}

function hostOf(origin: string | undefined): string | undefined {
  if (!origin) return undefined;
  try {
    return new URL(origin).hostname || undefined;
  } catch {
    return undefined;
  }
}

export function takeoverKind(request: Pick<BrowserTakeoverRequest, "secret" | "reason">): AgentAttentionKind {
  return request.secret ? "secret" : request.reason === "sign-in-blocked" ? "sign-in" : "browser-takeover";
}

function isTakeoverKind(kind: AgentAttentionKind): boolean {
  return kind === "browser-takeover" || kind === "sign-in" || kind === "secret";
}

/**
 * Every request that waits for the user: the host's list, and each request that the client holds and
 * the list does not name (a host without `attention-items-v1`, or an event that came first). Oldest
 * first.
 */
export function needsYouItems(
  sources: NeedsYouSources,
  now = Date.now(),
  firstSeen: Map<string, string> = defaultFirstSeen,
): AgentAttentionItem[] {
  const items = new Map<string, AgentAttentionItem>();
  for (const item of sources.items ?? []) items.set(agentAttentionKey(item), item);
  const add = (item: Omit<AgentAttentionItem, "createdAt">) => {
    const key = agentAttentionKey(item);
    if (items.has(key)) return;
    const at = seenAt(firstSeen, key, now);
    // Where the host sends its list, a request that it still does not name after a while ended there:
    // its end event was lost. It does not wait for the user any more.
    if (sources.items && now - Date.parse(at) > HOST_LIST_GRACE_MS) return;
    items.set(key, { ...item, createdAt: at });
  };
  for (const prompt of sources.prompts) {
    const question = prompt.questions?.some((entry) => entry.isSecret) ? undefined : prompt.questions?.[0]?.question;
    add({
      kind: "question",
      requestId: prompt.requestId,
      agentId: prompt.agentId,
      threadId: prompt.threadId,
      turnId: prompt.turnId,
      ...(question ? { summary: question } : {}),
    });
  }
  for (const approval of sources.approvals) {
    add({
      kind: "approval",
      requestId: approval.requestId,
      agentId: approval.agentId,
      threadId: approval.threadId,
      turnId: approval.turnId,
    });
  }
  for (const request of sources.takeovers) {
    const origin = hostOf(request.secret?.origin);
    add({
      kind: takeoverKind(request),
      requestId: request.requestId,
      agentId: request.agentId,
      threadId: request.threadId,
      turnId: request.turnId,
      ...(origin ? { origin } : {}),
    });
  }
  return [...items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const ACTION_KEY = {
  question: "workspace.needsYou.action.question",
  form: "workspace.needsYou.action.form",
  "api-key": "workspace.needsYou.action.apiKey",
  approval: "workspace.needsYou.action.approval",
  "browser-takeover": "workspace.needsYou.action.takeover",
  "sign-in": "workspace.needsYou.action.signIn",
  secret: "workspace.needsYou.action.secret",
} as const satisfies Record<AgentAttentionKind, string>;

const ACTION_AT_KEY = {
  "browser-takeover": "workspace.needsYou.action.takeoverAt",
  "sign-in": "workspace.needsYou.action.signInAt",
  secret: "workspace.needsYou.action.secretAt",
} as const;

type NeedsYouActionTranslate = Translate<
  Pick<
    AppMessages & AppMobileMessages,
    | "workspace.needsYou.action.apiKey"
    | "workspace.needsYou.action.approval"
    | "workspace.needsYou.action.decision"
    | "workspace.needsYou.action.form"
    | "workspace.needsYou.action.question"
    | "workspace.needsYou.action.secret"
    | "workspace.needsYou.action.secretAt"
    | "workspace.needsYou.action.signIn"
    | "workspace.needsYou.action.signInAt"
    | "workspace.needsYou.action.takeover"
    | "workspace.needsYou.action.takeoverAt"
    | "workspace.needsYou.action.ticket"
  >
>;

/** What the user does for a request, in a few words: "Sign in on accounts.google.com", "Answer a question". */
export function needsYouAction(
  item: Pick<AgentAttentionItem, "kind" | "origin" | "turnId" | "url" | "decision">,
  t: NeedsYouActionTranslate,
): string {
  if (isTicketAttention(item)) return t("workspace.needsYou.action.ticket");
  if (item.decision) return t("workspace.needsYou.action.decision");
  if (item.origin && (item.kind === "browser-takeover" || item.kind === "sign-in" || item.kind === "secret"))
    return t(ACTION_AT_KEY[item.kind], { site: item.origin });
  return t(ACTION_KEY[item.kind]);
}

/** One line of a request: what the user does, then what the agent asks, when it is not the same. */
export function needsYouDetail(item: AgentAttentionItem, t: NeedsYouActionTranslate): string {
  const action = needsYouAction(item, t);
  return item.summary ? `${action}: ${item.summary}` : action;
}

function isTakeoverAttention(
  value: unknown,
): value is Extract<AttentionSidebarPrompt, { type: "browser-takeover-requested" }> {
  return typeof value === "object" && value !== null && "type" in value && value.type === "browser-takeover-requested";
}

/**
 * The sidebar attention with each agent that waits in its own chat marked as waiting, where the
 * client holds none of its requests: the request is in the host's list only. A takeover names what
 * the user does.
 */
export function withAttentionItems<P, A>(
  attention: {
    pendingPrompts: Record<string, P | AttentionSidebarPrompt | undefined>;
    pendingApprovals: Record<string, A | AttentionSidebarApproval | undefined>;
  },
  items: readonly AgentAttentionItem[],
  agents: readonly AttentionAgentRef[],
  t: NeedsYouActionTranslate,
): {
  pendingPrompts: Record<string, P | AttentionSidebarPrompt | undefined>;
  pendingApprovals: Record<string, A | AttentionSidebarApproval | undefined>;
} {
  if (items.length === 0) return attention;
  const threads = new Map(agents.map((agent) => [agent.id, agent.threadId]));
  const pendingPrompts = { ...attention.pendingPrompts };
  const pendingApprovals = { ...attention.pendingApprovals };
  for (const item of items) {
    if (threads.get(item.agentId) !== item.threadId) continue;
    if (pendingPrompts[item.agentId] || pendingApprovals[item.agentId]) {
      const held = pendingPrompts[item.agentId];
      if (isTakeoverAttention(held) && !held.detail && isTakeoverKind(item.kind))
        pendingPrompts[item.agentId] = { ...held, detail: needsYouAction(item, t) };
      continue;
    }
    if (item.kind === "approval") pendingApprovals[item.agentId] = { turnId: item.turnId };
    else if (isTakeoverKind(item.kind))
      pendingPrompts[item.agentId] = {
        type: "browser-takeover-requested",
        request: { turnId: item.turnId },
        detail: needsYouAction(item, t),
      };
    else
      pendingPrompts[item.agentId] = {
        type: "prompt",
        turnId: item.turnId,
        questions: [{ question: item.summary ?? needsYouAction(item, t) }],
      };
  }
  return { pendingPrompts, pendingApprovals };
}

/**
 * The requests that wait in a channel thread, as the channel waits read them: the ones the client
 * does not hold already.
 */
export function attentionChannelRequests(
  items: readonly AgentAttentionItem[],
  t: NeedsYouActionTranslate,
): AttentionChannelRequests {
  return {
    prompts: items
      .filter((item) => item.kind === "question" || item.kind === "form" || item.kind === "api-key")
      .map((item) => ({
        agentId: item.agentId,
        threadId: item.threadId,
        questions: [{ question: item.summary ?? needsYouAction(item, t) }],
      })),
    takeovers: items
      .filter((item) => isTakeoverKind(item.kind))
      .map((item) => ({ agentId: item.agentId, threadId: item.threadId, detail: needsYouAction(item, t) })),
    approvals: items
      .filter((item) => item.kind === "approval")
      .map((item) => ({ agentId: item.agentId, threadId: item.threadId })),
  };
}

function sourceName(source: string, t: DecisionQueueTranslate): string {
  switch (source) {
    case "web":
      return t("workspace.today.source.web");
    case "browser":
      return t("workspace.today.source.browser");
    case "email":
      return t("workspace.today.source.email");
    case "webhook":
      return t("workspace.today.source.webhook");
    case "event-check":
      return t("workspace.today.source.eventCheck");
    default:
      return source;
  }
}

const PROPOSAL_KEY = {
  learning: "workspace.today.proposal.learning",
  playbook: "workspace.today.proposal.playbook",
  review: "workspace.today.proposal.review",
} as const satisfies Record<DecisionQueueSource, string>;

function defaultFormatUsd(amount: number): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    return `$${amount}`;
  }
}

/**
 * Builds the owner's unified decision queue from all six sources:
 * 1. Attention items (tickets, decision cards, trust approvals, legacy approvals, prompts, takeovers)
 * 2. Pending loop decisions (gates, budgets, questions)
 * 3. Insight alerts
 * 4. Learning/review proposals (`source !== "learning"`)
 * 5. Guardrail pauses
 * 6. Blocked injections within 24 hours that have not been dismissed or allowed
 */
export function buildDecisionQueue(input: DecisionQueueInput): DecisionItem[] {
  const { t } = input;
  const localize = input.localizeSourceText ?? ((text: string) => text);
  const formatUsd = input.formatUsd ?? defaultFormatUsd;
  const now = input.now ?? Date.now();
  const spacesAvailable = input.spacesAvailable === true;
  const amountLabel = input.amountLabel ?? t("uiBlock.decision.amount");

  const agentNamesById = input.agents ? new Map(input.agents.map((agent) => [agent.id, agent.name])) : undefined;
  const resolveAgentName = (agentId: string | undefined): string => {
    if (input.agentName) return input.agentName(agentId);
    if (agentId) {
      const found = agentNamesById?.get(agentId);
      if (found) return found;
    }
    return t("workspace.routines.agent");
  };

  const where = (spaceId: string | undefined, place: string | undefined): string | undefined => {
    const space = spacesAvailable && spaceId ? input.spaceName?.(spaceId) : undefined;
    return [space, place].filter(Boolean).join(" · ") || undefined;
  };

  const localizedLines = (text: string | null | undefined): string[] =>
    (text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => localize(line));

  const items: DecisionItem[] = [];

  // 1. Attention items.
  const approvals = input.approvals ?? [];
  for (const item of input.attentionItems ?? []) {
    const channel = input.channelForItem
      ? input.channelForItem(item)
      : item.channelId
        ? input.channelById?.(item.channelId)
        : undefined;
    const spaceId = channel ? input.spaceForChannel?.(channel.id) : input.spaceForAgent?.(item.agentId);
    const ticket = isTicketAttention(item);
    const browser = isTakeoverKind(item.kind);
    const held =
      item.kind === "approval"
        ? approvals.find(
            (entry) => entry.agentId === item.agentId && String(entry.requestId) === String(item.requestId),
          )
        : undefined;
    const trust = held?.kind === "permissions" ? parseTrustApprovalCard(held.command) : null;
    const effect = trust ? undefined : held?.command?.trim() || undefined;
    const trustSummary = !trust?.purpose
      ? undefined
      : trust.purposeBy === "atelier"
        ? input.atelierSummaryLabel
          ? `${trust.purpose} (${input.atelierSummaryLabel})`
          : t("status.agent.approvalCard.summary", { purpose: trust.purpose })
        : trust.purpose;
    const trustDetail = trust
      ? [
          ...trust.action.map((line) => localize(plainTrustAction(line).shown)),
          trust.amount ? `${amountLabel}: ${trust.amount}` : "",
          ...localizedLines(held?.reason),
        ]
          .filter(Boolean)
          .join("\n")
      : undefined;
    const answers = ticket ? ticketAnswers(item, t) : undefined;
    const primary = answers?.primary;
    const secondary = answers?.secondary;
    const options: DecisionOption[] | undefined =
      item.decision && item.options?.length
        ? item.options.map((option) => ({
            label: option.label,
            recommended: option.recommended === true,
            decline: option.decline === true,
            questionId: UI_CONFIRM_ACTION_QUESTION_ID,
          }))
        : undefined;

    const summary = trust
      ? (trustSummary ?? trust.action.map((line) => localize(plainTrustAction(line).shown)).join("\n"))
      : effect
        ? effect
            .split("\n")
            .map((line) => localize(line))
            .join("\n")
        : ticket
          ? ticketTitle(item)
          : item.summary;

    const detail = trust
      ? trustDetail || undefined
      : effect
        ? localizedLines(held?.reason).join("\n") || undefined
        : ticket
          ? ticketDetail(item, t)
          : undefined;

    const technical = ticket
      ? [item.summary, item.reason, item.escalationReason].filter(Boolean).join("\n") || undefined
      : trust
        ? [...trust.action.map((line) => plainTrustAction(line).technical ?? ""), trust.details]
            .filter(Boolean)
            .join("\n") || undefined
        : undefined;

    const amountUsd = trust ? amountIn(trust.amount ?? trust.action.join(" ")) : effect ? amountIn(effect) : undefined;

    const place = channel
      ? t("workspace.activity.in", { channel: channel.name })
      : t("workspace.activity.directMessage");

    items.push({
      key: agentAttentionKey(item),
      sourceKind: "attention",
      source: {
        kind: "attention",
        item,
        ...(held ? { approval: held } : {}),
        isTicket: ticket,
        isBrowser: browser,
        isDecisionCard: item.decision === true,
        isTrustApproval: trust !== null,
        ...(answers ? { ticketAnswers: answers } : {}),
      },
      kind: ticket ? "ticket" : item.kind,
      actor: {
        id: item.agentId,
        kind: "agent",
        name: resolveAgentName(item.agentId),
        avatarSeed: item.agentId,
      },
      agentId: item.agentId,
      ...(channel ? { channelId: channel.id } : {}),
      action: needsYouAction(item, t),
      ...(summary ? { summary } : {}),
      ...(detail ? { detail } : {}),
      ...(technical ? { technical } : {}),
      ...(amountUsd !== undefined ? { amountUsd } : {}),
      where: where(spaceId, place),
      ...(spaceId ? { spaceId } : {}),
      blocking: !ticket,
      at: Date.parse(item.createdAt) || 0,
      ...(options?.length ? { options } : {}),
      canApprove: item.kind === "approval" || primary !== undefined,
      ...(primary ? { approveLabel: primary.label } : {}),
      canReject: item.kind === "approval" || ticket || secondary !== undefined,
      ...(secondary ? { rejectLabel: secondary.label } : ticket ? { rejectLabel: t("workspace.today.dismiss") } : {}),
      rejectTakesNote: secondary !== undefined,
      rejectNoteRequired: secondary?.noteRequired === true,
      canDismiss: ticket,
      canAnswer: ticket && !primary,
      openLabel: browser
        ? t("workspace.today.takeOver")
        : ticket || item.kind === "question" || item.kind === "form"
          ? t("workspace.today.answer")
          : t("workspace.needsYou.open"),
    });
  }

  // 2. Loop decisions (`status === "pending"`).
  for (const decision of input.loopDecisions ?? []) {
    if (decision.status !== "pending") continue;
    const question = decision.subject === "question";
    const amount = decision.amountUsd === undefined ? "" : ` ${formatUsd(decision.amountUsd)}`;
    const summary = [decision.title, decision.detail].filter(Boolean).join(" — ") || undefined;
    const requesterId = decision.requestedBy ?? "";
    items.push({
      key: `${LOOP_DECISION_KEY_PREFIX}${decision.id}`,
      sourceKind: "loop-decision",
      source: { kind: "loop-decision", decision },
      kind: "decision",
      actor: {
        id: requesterId || "loop",
        kind: requesterId ? "agent" : "system",
        name: resolveAgentName(decision.requestedBy),
        avatarSeed: requesterId || "loop",
      },
      ...(decision.requestedBy ? { agentId: decision.requestedBy } : {}),
      action: question ? t("workspace.loops.needsYou.answer") : t("workspace.loops.needsYou.approve", { amount }),
      ...(summary ? { summary } : {}),
      where: where(decision.spaceId, t("workspace.view.loops")),
      spaceId: decision.spaceId,
      ...(decision.amountUsd !== undefined ? { amountUsd: decision.amountUsd } : {}),
      blocking: true,
      at: decision.createdAt,
      canApprove: !question,
      canReject: !question,
      rejectTakesNote: false,
      rejectNoteRequired: false,
      canDismiss: false,
      canAnswer: question,
      openLabel: t("workspace.needsYou.open"),
    });
  }

  // 3. Insight alerts.
  for (const alert of input.insightAlerts ?? []) {
    items.push({
      key: `${INSIGHT_ALERT_KEY_PREFIX}${alert.id}`,
      sourceKind: "insight-alert",
      source: { kind: "insight-alert", alert },
      kind: "alert",
      actor: {
        id: "insight",
        kind: "system",
        name: t("insight.title"),
        avatarSeed: "insight",
      },
      action: alert.text,
      where: where(alert.spaceId, t("insight.needsYou.alert")),
      spaceId: alert.spaceId,
      blocking: false,
      at: Date.parse(alert.createdAt) || 0,
      canApprove: false,
      canReject: true,
      rejectLabel: t("workspace.today.dismiss"),
      rejectTakesNote: false,
      rejectNoteRequired: false,
      canDismiss: true,
      canAnswer: false,
      openLabel: t("workspace.needsYou.open"),
    });
  }

  // 4. Learning / review proposals (`source !== "learning"`).
  for (const entry of input.learningProposals ?? []) {
    if (entry.source === "learning") continue;
    const spaceId = entry.spaceId ?? undefined;
    items.push({
      key: `${LEARNING_PROPOSAL_KEY_PREFIX}${entry.id}`,
      sourceKind: "learning-proposal",
      source: { kind: "learning-proposal", entry },
      kind: "proposal",
      actor: entry.agentId
        ? {
            id: entry.agentId,
            kind: "agent",
            name: resolveAgentName(entry.agentId),
            avatarSeed: entry.agentId,
          }
        : {
            id: "learning",
            kind: "system",
            name: t("workspace.today.learning"),
            avatarSeed: "learning",
          },
      ...(entry.agentId ? { agentId: entry.agentId } : {}),
      action: t(PROPOSAL_KEY[entry.source]),
      summary: entry.title,
      detail: entry.detail,
      where: where(spaceId, undefined),
      ...(spaceId ? { spaceId } : {}),
      blocking: false,
      at: Date.parse(entry.createdAt) || 0,
      canApprove: true,
      approveLabel: t("workspace.today.apply"),
      canReject: true,
      rejectLabel: t("workspace.today.dismiss"),
      rejectTakesNote: false,
      rejectNoteRequired: false,
      canDismiss: true,
      canAnswer: false,
      openLabel: t("workspace.needsYou.open"),
    });
  }

  // 5. Guardrail pauses and 6. Blocked injections.
  const guardrails = input.guardrails;
  if (guardrails) {
    for (const pause of guardrails.pauses) {
      const isAgent = pause.scope === "agent";
      const spaceId = isAgent ? input.spaceForAgent?.(pause.id) : pause.id;
      items.push({
        key: `${GUARDRAIL_PAUSE_KEY_PREFIX}${pause.scope}:${pause.id}`,
        sourceKind: "guardrail-pause",
        source: { kind: "guardrail-pause", pause },
        kind: "pause",
        actor: isAgent
          ? {
              id: pause.id,
              kind: "agent",
              name: resolveAgentName(pause.id),
              avatarSeed: pause.id,
            }
          : {
              id: pause.id,
              kind: "system",
              name: input.spaceName?.(pause.id) ?? pause.id,
              avatarSeed: pause.id,
            },
        ...(isAgent ? { agentId: pause.id } : {}),
        action: t(isAgent ? "workspace.today.pausedAgent" : "workspace.today.pausedSpace"),
        summary: pause.detail,
        where: where(spaceId, undefined),
        ...(spaceId ? { spaceId } : {}),
        blocking: true,
        at: Date.parse(pause.since) || 0,
        canApprove: true,
        approveLabel: t("trust.guardrails.resume"),
        canReject: false,
        rejectTakesNote: false,
        rejectNoteRequired: false,
        canDismiss: false,
        canAnswer: false,
        openLabel: t("workspace.needsYou.open"),
      });
    }

    const cutoff = now - INJECTION_WINDOW_MS;
    for (const event of guardrails.events) {
      if (event.kind !== "injection-blocked") continue;
      const at = Date.parse(event.at);
      if (!Number.isFinite(at) || at < cutoff) continue;
      if (event.blocked?.allowedAt) continue;
      if (input.seenInjectionIds?.has(event.id)) continue;
      if (input.seenStore && input.serverId && input.seenStore.has("dismissed-injections", input.serverId, event.id))
        continue;

      const blocked = event.blocked;
      const canAllowOnce = Boolean(blocked && input.canAllowBlockedInjection);
      const spaceId = event.spaceId ?? (event.agentId ? input.spaceForAgent?.(event.agentId) : undefined);

      items.push({
        key: `${INJECTION_BLOCKED_KEY_PREFIX}${event.id}`,
        sourceKind: "injection-blocked",
        source: { kind: "injection-blocked", event, canAllowOnce },
        kind: "injection",
        actor: event.agentId
          ? {
              id: event.agentId,
              kind: "agent",
              name: resolveAgentName(event.agentId),
              avatarSeed: event.agentId,
            }
          : {
              id: "guardrails",
              kind: "system",
              name: t("trust.title"),
              avatarSeed: "guardrails",
            },
        ...(event.agentId ? { agentId: event.agentId } : {}),
        action: t("workspace.today.injection"),
        summary: blocked ? t("workspace.today.injectionSummary", { action: blocked.label }) : event.summary,
        ...(blocked
          ? {
              detail: t("workspace.today.injectionDetail", {
                action: blocked.action,
                sources: blocked.sources.map((source) => sourceName(source, t)).join(", "),
                reason: blocked.reason || "—",
              }),
            }
          : {}),
        where: where(spaceId, undefined),
        ...(spaceId ? { spaceId } : {}),
        blocking: false,
        at,
        canApprove: canAllowOnce,
        ...(canAllowOnce ? { approveLabel: t("workspace.today.injectionAllow") } : {}),
        canReject: true,
        rejectLabel: t("workspace.today.dismiss"),
        rejectTakesNote: false,
        rejectNoteRequired: false,
        canDismiss: true,
        canAnswer: false,
        openLabel: t("workspace.needsYou.open"),
      });
    }
  }

  const hidden = input.hiddenKeys;
  const visible = hidden && hidden.size > 0 ? items.filter((item) => !hidden.has(item.key)) : items;
  return visible.sort(compareDecisions);
}

/**
 * Splits decisions between the space on screen and the other spaces, and counts items per space.
 * When spaces are unavailable on the host, every decision stays in `here`.
 */
export function partitionDecisionsBySpace<T extends Pick<DecisionItem, "spaceId">>(
  items: readonly T[],
  currentSpaceId: string | undefined,
  spacesAvailable: boolean,
): DecisionSpacePartition<T> {
  const here: T[] = [];
  const elsewhere: T[] = [];
  const countsBySpace: Record<string, number> = {};

  for (const item of items) {
    if (item.spaceId) countsBySpace[item.spaceId] = (countsBySpace[item.spaceId] ?? 0) + 1;
    const inCurrentSpace = !spacesAvailable || !item.spaceId || item.spaceId === currentSpaceId;
    if (inCurrentSpace) here.push(item);
    else elsewhere.push(item);
  }

  return { here, elsewhere, countsBySpace };
}

/**
 * Tracks optimistically dismissed decision keys across renders so a dismissed row leaves at once,
 * rolls back if the host call fails, and prunes keys once a fresh host queue no longer includes them.
 */
export function createOptimisticDismissSet(): OptimisticDismissSet {
  let hidden = new Set<string>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const hide = (key: string) => {
    if (hidden.has(key)) return;
    hidden = new Set([...hidden, key]);
    notify();
  };

  const restore = (key: string) => {
    if (!hidden.has(key)) return;
    const next = new Set(hidden);
    next.delete(key);
    hidden = next;
    notify();
  };

  return {
    has: (key) => hidden.has(key),
    keys: () => hidden,
    hide,
    restore,
    run: async (key, action) => {
      hide(key);
      try {
        await action();
      } catch (error) {
        restore(key);
        throw error;
      }
    },
    reconcile: (presentKeys) => {
      if (hidden.size === 0) return;
      const present = new Set(presentKeys);
      let changed = false;
      const next = new Set<string>();
      for (const key of hidden) {
        if (present.has(key)) next.add(key);
        else changed = true;
      }
      if (!changed) return;
      hidden = next;
      notify();
    },
    clear: () => {
      if (hidden.size === 0) return;
      hidden = new Set();
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
