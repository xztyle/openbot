import {
  type AgentAttentionItem,
  type AgentEvent,
  type AgentRuntimeSnapshot,
  agentAttentionKey,
  isTicketAttention,
} from "@openbot/contracts/ipc";
import { type AppTranslate, resolveLocale, translateFor } from "@openbot/i18n";
import { registerSecretValue, toLogValue } from "@openbot/logging";
import { Effect } from "effect";
import { type HomeAssistantSend, homeAssistantSender } from "./home-assistant-client";
import { type HomeAssistantConfig, homeAssistantSettings, ringMinutes } from "./home-assistant-config";
import {
  type AlertCategory,
  type AwaySummaryCounts,
  alertNotification,
  awaySummaryNotification,
  type CardKind,
  CHAT_CARDS_TAG,
  cardNotification,
  clearMessage,
  type HomeAssistantMessage,
  PINNED_CARDS_TAG,
  STATUS_TAG,
  type StatusCounts,
  statusActivity,
} from "./home-assistant-content";

/**
 * Tells the owner's phones through Home Assistant that cards wait for them, again and again until they
 * answer, and keeps a Live Activity with how many cards wait and how many agents work. It sends counts
 * only (`home-assistant-content.ts`). It is the free stand-in for Apple push, which an app signed
 * without a paid Apple membership cannot get.
 */

const TICK_MS = 15_000;
const EVENT_DELAY_MS = 1_000;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A change of the cards that wait shows soon; a change of the agents that work, at most once a minute. */
const NEEDS_CHANGE_GAP_MS = 15_000;
const WORKING_CHANGE_GAP_MS = 60_000;
/** Home Assistant takes 500 pushes a day per phone. The Live Activity keeps room for the cards. */
const STATUS_DAILY_LIMIT = 300;
const KINDS: readonly CardKind[] = ["chat", "pinned"];

export interface HomeAssistantRelayAgents {
  on(event: "event", listener: (event: AgentEvent) => void): unknown;
  off(event: "event", listener: (event: AgentEvent) => void): unknown;
  attentionItems(): AgentAttentionItem[];
  /** Only the number of agents and which of them work are read. */
  getRuntimeSnapshot(): {
    readonly agents: readonly unknown[];
    readonly activeTurns: readonly Pick<AgentRuntimeSnapshot["activeTurns"][number], "agentId">[];
  };
}

/** The owner's quiet hours, focus and presence (`OwnerAwayService`). */
export interface HomeAssistantRelayAway {
  allowPush(key: string, urgent: boolean): boolean;
  activeNow(): boolean;
  quietNow(): unknown;
}

export interface HomeAssistantRelayOptions {
  config: HomeAssistantConfig;
  agents: HomeAssistantRelayAgents;
  away: HomeAssistantRelayAway;
  send: HomeAssistantSend;
  translate: AppTranslate;
  logger: { warn(message: string, ...values: unknown[]): void };
  now?: () => number;
}

interface WaitingCard {
  kind: CardKind;
  since: number;
  /** How many rings of its schedule went out. */
  rung: number;
}

export class HomeAssistantRelay {
  readonly #options: HomeAssistantRelayOptions;
  readonly #now: () => number;
  readonly #rings: Record<CardKind, number[]>;
  readonly #waiting = new Map<string, WaitingCard>();
  /** The kinds whose notification is on the phone, so it is removed when their last card goes. */
  readonly #shown = new Set<CardKind>();
  #status: { key: string | null; needs: number; at: number } = { key: null, needs: 0, at: Number.NEGATIVE_INFINITY };
  #statusDay = { day: -1, sent: 0 };
  #tick: ReturnType<typeof setInterval> | null = null;
  #soon: ReturnType<typeof setTimeout> | null = null;
  readonly #listener = (event: AgentEvent) => this.#onEvent(event);

  constructor(options: HomeAssistantRelayOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#rings = { chat: ringMinutes(options.config.chatCards), pinned: ringMinutes(options.config.pinnedCards) };
  }

  start(): void {
    if (this.#tick) return;
    this.#options.agents.on("event", this.#listener);
    this.#track(this.#options.agents.attentionItems());
    this.#tick = setInterval(() => this.check(), TICK_MS);
    this.#tick.unref?.();
    this.check();
  }

  dispose(): void {
    this.#options.agents.off("event", this.#listener);
    if (this.#tick) clearInterval(this.#tick);
    if (this.#soon) clearTimeout(this.#soon);
    this.#tick = null;
    this.#soon = null;
  }

  /** Rings the cards that are due, and brings the Live Activity up to date. */
  check(): void {
    for (const kind of KINDS) this.#ring(kind);
    this.#updateStatus();
  }

  /** Sends one privacy-safe alert category through Home Assistant. Respects quiet hours unless urgent. */
  notifyAlert(category: AlertCategory, urgent: boolean): void {
    if (!this.#options.away.allowPush(`home-assistant:alert:${category}`, urgent)) return;
    this.#sendAll(alertNotification(category, urgent, this.#options.translate));
  }

  /** Sends one privacy-safe summary of what waited while the owner was away. Counts only. */
  notifyAway(summary: AwaySummaryCounts): void {
    this.#sendAll(awaySummaryNotification(summary, this.#options.translate));
  }

  #onEvent(event: AgentEvent): void {
    if (event.type === "agent-attention-changed") this.#track(event.items);
    if (this.#soon) return;
    this.#soon = setTimeout(() => {
      this.#soon = null;
      this.check();
    }, EVENT_DELAY_MS);
    this.#soon.unref?.();
  }

  /** Keeps the cards of the list; a card keeps the time it started to wait and the rings it had. */
  #track(items: readonly AgentAttentionItem[]): void {
    const now = this.#now();
    const listed = new Set<string>();
    for (const item of items) {
      const key = agentAttentionKey(item);
      listed.add(key);
      if (this.#waiting.has(key)) continue;
      const since = Date.parse(item.createdAt);
      const kind: CardKind = isTicketAttention(item) ? "pinned" : "chat";
      this.#waiting.set(key, { kind, since: Number.isFinite(since) ? Math.min(since, now) : now, rung: 0 });
    }
    for (const key of [...this.#waiting.keys()]) if (!listed.has(key)) this.#waiting.delete(key);
  }

  #ring(kind: CardKind): void {
    const cards = [...this.#waiting.values()].filter((card) => card.kind === kind);
    if (cards.length === 0) {
      if (this.#shown.delete(kind)) this.#sendAll(clearMessage(kind === "chat" ? CHAT_CARDS_TAG : PINNED_CARDS_TAG));
      return;
    }
    const now = this.#now();
    if (!cards.some((card) => this.#due(card, now) > card.rung)) return;
    // The owner is at Atelier now, or in quiet hours or focus: the ring waits for the next check.
    if (this.#options.away.activeNow() || !this.#options.away.allowPush(`home-assistant:${kind}`, false)) return;
    for (const card of cards) card.rung = this.#due(card, now);
    this.#shown.add(kind);
    this.#sendAll(cardNotification(kind, cards.length, this.#options.translate));
  }

  /** How many rings of the card's schedule are due at `now`. */
  #due(card: WaitingCard, now: number): number {
    const minutes = (now - card.since) / MINUTE_MS;
    return this.#rings[card.kind].filter((ring) => ring <= minutes).length;
  }

  #updateStatus(): void {
    const counts = this.#counts();
    const activity = statusActivity(counts, this.#options.translate);
    const key = activity ? JSON.stringify(activity) : null;
    if (key === this.#status.key) return;
    const now = this.#now();
    if (activity && !this.#statusAllowed(counts.needs, now)) return;
    this.#status = { key, needs: counts.needs, at: now };
    if (!activity) {
      this.#sendAll(clearMessage(STATUS_TAG));
      return;
    }
    // In quiet hours and focus the Live Activity changes without a sound.
    const quiet = this.#options.away.quietNow() !== null;
    this.#sendAll(quiet ? { ...activity, data: { ...activity.data, silent: true } } : activity);
  }

  #statusAllowed(needs: number, now: number): boolean {
    const gap = needs === this.#status.needs ? WORKING_CHANGE_GAP_MS : NEEDS_CHANGE_GAP_MS;
    if (now - this.#status.at < gap) return false;
    const day = Math.floor(now / DAY_MS);
    if (this.#statusDay.day !== day) this.#statusDay = { day, sent: 0 };
    if (this.#statusDay.sent >= STATUS_DAILY_LIMIT) return false;
    this.#statusDay.sent += 1;
    return true;
  }

  #counts(): StatusCounts {
    const snapshot = this.#options.agents.getRuntimeSnapshot();
    const working = new Set(snapshot.activeTurns.map((turn) => turn.agentId)).size;
    return { needs: this.#waiting.size, working, agents: snapshot.agents.length };
  }

  #sendAll(message: HomeAssistantMessage): void {
    for (const target of this.#options.config.targets) {
      Effect.runFork(
        this.#options
          .send(target, message)
          .pipe(
            Effect.catch((failure) =>
              Effect.sync(() =>
                this.#options.logger.warn("Home Assistant did not take a notification:", toLogValue(failure.cause)),
              ),
            ),
          ),
      );
    }
  }
}

export interface HomeAssistantRelayStart {
  environment: NodeJS.ProcessEnv;
  token: string | null;
  systemLocale: string;
  agents: HomeAssistantRelayAgents;
  away: HomeAssistantRelayAway;
  logger: { warn(message: string, ...values: unknown[]): void };
}

/** Starts the relay when the host's environment sets it up; null when it is off. */
export function startHomeAssistantRelay(input: HomeAssistantRelayStart): HomeAssistantRelay | null {
  const { config, problems } = homeAssistantSettings(input.environment, input.token);
  for (const problem of problems) input.logger.warn(problem);
  if (!config || !input.token) return null;
  registerSecretValue(input.token);
  const relay = new HomeAssistantRelay({
    config,
    agents: input.agents,
    away: input.away,
    logger: input.logger,
    send: homeAssistantSender(config.url, input.token),
    translate: translateFor(resolveLocale("system", config.locale ?? input.systemLocale)),
  });
  relay.start();
  return relay;
}
