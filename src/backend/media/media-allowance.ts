import { join } from "node:path";
import {
  defaultMediaAllowance,
  type MediaAllowanceSettings,
  type MediaAllowanceView,
  normalizeMediaAllowance,
} from "@openbot/contracts/media-allowance";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { JsonStore } from "../agent-efficiency/json-store";
import {
  type ChainScope,
  giveBackToScope,
  type MediaSpend,
  type MediaUnit,
  takeFromScope,
} from "./paid-media-approval";

export const MEDIA_ALLOWANCE_FILE = "media-allowance-v1.json";

const DAY_MS = 24 * 3_600_000;
const WEEK_MS = 7 * DAY_MS;

interface LedgerEntry {
  agentId: string;
  at: number;
  flowCredits: number;
  minimaxPercent: number;
}

interface State {
  version: 1;
  agents: Record<string, MediaAllowanceSettings>;
  /** What each agent used under its standing permission, for the last 7 days. */
  ledger: LedgerEntry[];
  /** What is left of each owner request, by the id of the owner's first message. */
  chains: Record<string, ChainScope>;
  /** The Motion tickets that the owner made or assigned, by ticket key: the owner's request in the ticket. */
  tickets: Record<string, OwnerTicket>;
}

/** A Motion ticket that the owner made or assigned, as the request it carries (`docs/approvals.md`). */
export interface OwnerTicket {
  title: string;
  /** What the owner wrote on it: the description and their comments, newest last. */
  text: string;
  /** When the owner first made or assigned it, in epoch milliseconds. */
  at: number;
}

const TICKET_KEPT_MS = 30 * DAY_MS;
const TICKET_LIMIT = 300;
const TICKET_TEXT_LIMIT = 2_000;

const EMPTY: State = { version: 1, agents: {}, ledger: [], chains: {}, tickets: {} };

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function decodeState(value: unknown): State | null {
  if (!isDynamicRecord(value) || value.version !== 1) return null;
  const agents: State["agents"] = {};
  if (isDynamicRecord(value.agents))
    for (const entry of Object.values(value.agents)) {
      const settings = normalizeMediaAllowance(entry);
      if (settings) agents[settings.agentId] = settings;
    }
  const ledger = Array.isArray(value.ledger)
    ? value.ledger.flatMap((entry): LedgerEntry[] =>
        isDynamicRecord(entry) &&
        typeof entry.agentId === "string" &&
        finite(entry.at) &&
        finite(entry.flowCredits) &&
        finite(entry.minimaxPercent)
          ? [
              {
                agentId: entry.agentId,
                at: entry.at,
                flowCredits: entry.flowCredits,
                minimaxPercent: entry.minimaxPercent,
              },
            ]
          : [],
      )
    : [];
  const chains: State["chains"] = {};
  if (isDynamicRecord(value.chains))
    for (const [id, scope] of Object.entries(value.chains)) {
      if (!isDynamicRecord(scope)) continue;
      const { until, video, image, speech, extra, flowCredits, minimaxPercent } = scope;
      if (
        finite(until) &&
        finite(video) &&
        finite(image) &&
        finite(speech) &&
        finite(extra) &&
        finite(flowCredits) &&
        finite(minimaxPercent)
      )
        chains[id] = { until, video, image, speech, extra, flowCredits, minimaxPercent };
    }
  const tickets: State["tickets"] = {};
  if (isDynamicRecord(value.tickets))
    for (const [key, ticket] of Object.entries(value.tickets))
      if (
        isDynamicRecord(ticket) &&
        typeof ticket.title === "string" &&
        typeof ticket.text === "string" &&
        finite(ticket.at)
      )
        tickets[key] = { title: ticket.title, text: ticket.text, at: ticket.at };
  return { version: 1, agents, ledger, chains, tickets };
}

/** What a reservation holds, to settle with what the call really cost or to give back. */
export interface MediaReservation {
  /** The call ran: keep the reservation, with the real Flow credits when they are known. */
  settle(actualFlowCredits?: number | null): void;
  /** The call did not run or failed: give it back. */
  refund(): void;
}

/**
 * The owner's standing permissions for paid media (`docs/approvals.md`, "Media generation"):
 *
 * - a per-agent permission with a budget (Flow credits for each 24 hours, a share of the MiniMax plan
 *   for each 7 days), which only the owner changes;
 * - what is left of each owner request that agents work on together (the owner's request chain).
 *
 * Both are kept in one small file, so a restart does not give a budget back.
 */
export class MediaAllowance {
  readonly #store: JsonStore<State>;
  #state: State = { ...EMPTY, agents: {}, ledger: [], chains: {}, tickets: {} };
  readonly #now: () => number;
  readonly #listeners = new Set<(agentId: string) => void>();

  constructor(options: { userDataPath: string; now?: () => number }) {
    this.#store = new JsonStore(join(options.userDataPath, MEDIA_ALLOWANCE_FILE), EMPTY, decodeState);
    this.#now = options.now ?? Date.now;
  }

  async load(): Promise<void> {
    this.#state = structuredClone(await Effect.runPromise(this.#store.load()));
  }

  /** Calls `listener` when the owner turns an agent's permission on. */
  onEnabled(listener: (agentId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  settings(agentId: string): MediaAllowanceSettings {
    return this.#state.agents[agentId] ?? defaultMediaAllowance(agentId);
  }

  #used(agentId: string): { flowCredits: number; minimaxPercent: number } {
    const now = this.#now();
    let flowCredits = 0;
    let minimaxPercent = 0;
    for (const entry of this.#state.ledger) {
      if (entry.agentId !== agentId) continue;
      if (entry.at > now - DAY_MS) flowCredits += entry.flowCredits;
      if (entry.at > now - WEEK_MS) minimaxPercent += entry.minimaxPercent;
    }
    return { flowCredits, minimaxPercent: Math.round(minimaxPercent * 10) / 10 };
  }

  view(agentId: string): MediaAllowanceView {
    return { settings: this.settings(agentId), usage: this.#used(agentId) };
  }

  #persist(): void {
    const now = this.#now();
    this.#state.ledger = this.#state.ledger.filter((entry) => entry.at > now - WEEK_MS);
    for (const [id, scope] of Object.entries(this.#state.chains)) if (scope.until < now) delete this.#state.chains[id];
    for (const [key, ticket] of Object.entries(this.#state.tickets))
      if (ticket.at < now - TICKET_KEPT_MS) delete this.#state.tickets[key];
    const snapshot = structuredClone(this.#state);
    Effect.runFork(this.#store.update(() => snapshot));
  }

  /**
   * A Motion ticket that the owner made or assigned, or that the owner's request made (an order card):
   * it is the owner's request, like a chat message. A later note of the owner on it adds to its text.
   */
  noteOwnerTicket(key: string, title: string, text: string): void {
    const clean = key.trim().toUpperCase();
    if (!clean) return;
    const now = this.#now();
    const known = this.#state.tickets[clean];
    const words = text.replace(/\s+/gu, " ").trim();
    const merged = known && words && !known.text.includes(words) ? `${known.text}\n${words}` : (known?.text ?? words);
    this.#state.tickets[clean] = {
      title: (title || known?.title || "").slice(0, 240),
      text: merged.slice(-TICKET_TEXT_LIMIT),
      at: known?.at ?? now,
    };
    const keys = Object.keys(this.#state.tickets);
    if (keys.length > TICKET_LIMIT)
      for (const old of keys
        .sort((a, b) => (this.#state.tickets[a]?.at ?? 0) - (this.#state.tickets[b]?.at ?? 0))
        .slice(0, keys.length - TICKET_LIMIT))
        delete this.#state.tickets[old];
    this.#persist();
  }

  /** The owner's request that a Motion ticket carries, or null when the owner did not make or assign it. */
  ownerTicket(key: string): OwnerTicket | null {
    const ticket = this.#state.tickets[key.trim().toUpperCase()];
    return ticket && ticket.at >= this.#now() - TICKET_KEPT_MS ? { ...ticket } : null;
  }

  /** The owner's change. The caller checks that the person is the owner. */
  save(settings: MediaAllowanceSettings): MediaAllowanceView {
    const was = this.settings(settings.agentId).enabled;
    this.#state.agents[settings.agentId] = settings;
    this.#persist();
    if (settings.enabled && !was) for (const listener of this.#listeners) listener(settings.agentId);
    return this.view(settings.agentId);
  }

  /**
   * Reserves a call inside the agent's standing budget. `"off"`: no permission. `"over"`: the budget
   * of the day or the week would be passed, so the owner is asked.
   */
  reserveStanding(agentId: string, spend: MediaSpend): MediaReservation | "off" | "over" {
    const settings = this.settings(agentId);
    if (!settings.enabled) return "off";
    const used = this.#used(agentId);
    if (used.flowCredits + spend.flowCredits > settings.flowCreditsPerDay) return "over";
    if (used.minimaxPercent + spend.minimaxPercent > settings.minimaxWeeklyPercent) return "over";
    const entry: LedgerEntry = { agentId, at: this.#now(), ...spend };
    this.#state.ledger.push(entry);
    this.#persist();
    return {
      settle: (actual) => {
        if (actual !== null && actual !== undefined && spend.flowCredits > 0) {
          entry.flowCredits = Math.min(actual, spend.flowCredits);
          this.#persist();
        }
      },
      refund: () => {
        this.#state.ledger = this.#state.ledger.filter((candidate) => candidate !== entry);
        this.#persist();
      },
    };
  }

  /** Whether the standing budget could pay this call now, with nothing reserved. */
  couldReserveStanding(agentId: string, spend: MediaSpend): boolean {
    const settings = this.settings(agentId);
    if (!settings.enabled) return false;
    const used = this.#used(agentId);
    return (
      used.flowCredits + spend.flowCredits <= settings.flowCreditsPerDay &&
      used.minimaxPercent + spend.minimaxPercent <= settings.minimaxWeeklyPercent
    );
  }

  /** The scope of an owner request, kept from its first use. `make` sizes it from the owner's words. */
  chain(rootId: string, make: () => ChainScope | null): ChainScope | null {
    const existing = this.#state.chains[rootId];
    if (existing) return existing;
    const scope = make();
    if (!scope) return null;
    this.#state.chains[rootId] = scope;
    this.#persist();
    return scope;
  }

  /** Takes one call from an owner request's scope. Null when the scope no longer covers it. */
  reserveChain(rootId: string, unit: MediaUnit, count: number, spend: MediaSpend): MediaReservation | null {
    const scope = this.#state.chains[rootId];
    if (!scope || !takeFromScope(scope, unit, count, spend, this.#now())) return null;
    this.#persist();
    return {
      settle: () => undefined,
      refund: () => {
        giveBackToScope(scope, unit, count, spend);
        this.#persist();
      },
    };
  }

  /** What is left of an owner request, for the trust log and the tests. */
  chainLeft(rootId: string): ChainScope | null {
    return this.#state.chains[rootId] ? { ...this.#state.chains[rootId] } : null;
  }
}
