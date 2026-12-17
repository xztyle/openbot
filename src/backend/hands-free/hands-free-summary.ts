import { join } from "node:path";
import type { OwnerSummary } from "@openbot/contracts/agent-approvals";
import { OWNER_SUMMARY_LIMIT } from "@openbot/contracts/agent-approvals";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { TrustAuditEntry } from "@openbot/contracts/trust-control";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { JsonStore } from "../agent-efficiency/json-store";
import type { TrustAuditLog } from "../trust/trust-audit-log";
import type { HandsFreeSpaces } from "./hands-free-spaces";

export const HANDS_FREE_SUMMARY_FILE = "hands-free-summary-v1.json";

/** The local hour from which the day's summary is written. */
const SUMMARY_HOUR = 8;
const CHECK_MS = 10 * 60_000;
const LOOKBACK_MS = 48 * 3_600_000;
const QUERY_LIMIT = 2_000;
const ITEMS_SHOWN = 4;

interface State {
  version: 1;
  /** When each space's last summary was made (ISO). */
  last: Record<string, string>;
}

function decode(value: unknown): State | null {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.last)) return null;
  const last: Record<string, string> = {};
  for (const [id, at] of Object.entries(value.last)) if (typeof at === "string") last[id] = at;
  return { version: 1, last };
}

const cut = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);

/** The owner's day in one line: `a, b and c` shortened to the first few, and the rest counted. */
function list(items: readonly string[]): string {
  const shown = items.slice(0, ITEMS_SHOWN).join("; ");
  return items.length > ITEMS_SHOWN ? `${shown}; +${items.length - ITEMS_SHOWN}` : shown;
}

function money(entry: TrustAuditEntry): { currency: string; amount: number; label: string } | null {
  if (entry.category !== "spend" || entry.amount === undefined) return null;
  if (entry.outcome !== "approved" && entry.outcome !== "allowed") return null;
  const site = /^Card payment on ([^:]+)/u.exec(entry.summary)?.[1];
  const label = site ?? entry.platform ?? entry.agentId ?? "";
  return { currency: entry.currency ?? "USD", amount: entry.amount, label: label.slice(0, 60) };
}

/**
 * The plain summary of one Hands-free space for a window of the trust log: what the top agent decided
 * on the owner's behalf, the money spent (card payments with their site), the accounts created and
 * the deletions. Four lines of at most `OWNER_SUMMARY_LIMIT` characters, in the owner's language. Null
 * when nothing happened.
 */
export function summarizeHandsFreeDay(entries: readonly TrustAuditEntry[]): OwnerSummary | null {
  const decisions = entries.filter(
    (entry) =>
      (entry.category === "approval" || entry.category === "decision") &&
      entry.answeredByKind === "agent" &&
      entry.action !== "space.privacy",
  );
  const spends = entries.flatMap((entry) => {
    const found = money(entry);
    return found ? [found] : [];
  });
  const accounts = entries.filter((entry) => entry.action === "vault.generated-login");
  const deletions = entries.filter(
    (entry) => entry.category === "delete" && (entry.outcome === "approved" || entry.outcome === "allowed"),
  );
  if (decisions.length + spends.length + accounts.length + deletions.length === 0) return null;

  const approved = decisions.filter((entry) => entry.outcome === "approved" || entry.outcome === "answered").length;
  const examples = decisions.slice(0, 2).map((entry) => cut(entry.summary.split(" → ")[0] ?? entry.summary, 50));
  const decisionLine =
    decisions.length === 0
      ? sourceText("status.handsFree.decisionsNone")
      : sourceText("status.handsFree.decisions", {
          count: String(decisions.length),
          approved: String(approved),
          declined: String(decisions.length - approved),
          examples: examples.length ? sourceText("status.handsFree.examples", { list: examples.join("; ") }) : "",
        });

  const totals = new Map<string, number>();
  for (const spend of spends) totals.set(spend.currency, (totals.get(spend.currency) ?? 0) + spend.amount);
  const moneyLine =
    spends.length === 0
      ? sourceText("status.handsFree.moneyNone")
      : sourceText("status.handsFree.money", {
          total: [...totals].map(([currency, amount]) => `${Math.round(amount * 100) / 100} ${currency}`).join(" + "),
          list: ` ${list(spends.map((spend) => `${spend.label} ${spend.amount} ${spend.currency}`.trim()))}.`,
        });

  const accountsLine =
    accounts.length === 0
      ? sourceText("status.handsFree.accountsNone")
      : sourceText("status.handsFree.accounts", {
          list: list(accounts.map((entry) => cut(entry.summary.replace(/^Created an account on /u, ""), 60))),
        });
  const deletionsLine =
    deletions.length === 0
      ? sourceText("status.handsFree.deletionsNone")
      : sourceText("status.handsFree.deletions", { list: list(deletions.map((entry) => cut(entry.summary, 60))) });

  const bound = (text: string) => cut(text, OWNER_SUMMARY_LIMIT);
  return {
    asks: bound(decisionLine),
    why: bound(moneyLine),
    ifYes: bound(accountsLine),
    ifNo: bound(deletionsLine),
  };
}

export interface HandsFreeSummaryOptions {
  userDataPath: string;
  spaces: HandsFreeSpaces;
  audit: Pick<TrustAuditLog, "query">;
  spaceName(spaceId: string): string;
  /** Puts the summary in the owner's inbox, quietly: never in Needs you, with no sound. */
  post(input: {
    id: string;
    spaceId: string;
    title: string;
    agentId: string;
    byAgentId: string;
    plain: OwnerSummary;
  }): Promise<void>;
  now?: () => number;
}

/**
 * Once a day, from 08:00 local time, writes one quiet summary per Hands-free space into the owner's
 * inbox ("Decided by agents"). The source is the trust log. A day with nothing in it writes nothing.
 */
export class HandsFreeSummary {
  readonly #options: HandsFreeSummaryOptions;
  readonly #store: JsonStore<State>;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;

  constructor(options: HandsFreeSummaryOptions) {
    this.#options = options;
    this.#store = new JsonStore(join(options.userDataPath, HANDS_FREE_SUMMARY_FILE), { version: 1, last: {} }, decode);
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.runDue(), CHECK_MS);
    this.#timer.unref?.();
    void this.runDue();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Writes the summary of each space that is due now. Safe to call often. */
  async runDue(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const now = new Date(this.#now());
      if (now.getHours() < SUMMARY_HOUR) return;
      const today = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
      const state = await Effect.runPromise(this.#store.load());
      for (const spaceId of this.#options.spaces.handsFreeSpaces()) {
        const last = state.last[spaceId];
        if (last && dayKey(new Date(last)) === today) continue;
        await this.#summarize(spaceId, last ? Date.parse(last) : null, now);
      }
    } finally {
      this.#running = false;
    }
  }

  async #summarize(spaceId: string, last: number | null, now: Date): Promise<void> {
    const settings = this.#options.spaces.settings(spaceId);
    const since = Math.max(
      last ?? 0,
      settings.handsFreeSince ? Date.parse(settings.handsFreeSince) : 0,
      now.getTime() - LOOKBACK_MS,
    );
    const mark = () =>
      Effect.runPromise(
        this.#store.update((state) => ({ ...state, last: { ...state.last, [spaceId]: now.toISOString() } })),
      );
    const entries = this.#options.audit
      .query({ since: new Date(since).toISOString(), until: now.toISOString(), limit: QUERY_LIMIT })
      .filter((entry) => entry.spaceId === spaceId && entry.handsFree === true);
    const plain = summarizeHandsFreeDay(entries);
    const top = this.#options.spaces.topAgent(spaceId);
    if (!plain || !top) {
      await mark();
      return;
    }
    try {
      await this.#options.post({
        id: `hands-free-summary:${spaceId}:${dayKey(now)}`,
        spaceId,
        title: this.#options.spaceName(spaceId),
        agentId: top.id,
        byAgentId: top.id,
        plain,
      });
      await mark();
    } catch {
      // Tried again at the next check.
    }
  }
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}
