/**
 * The settings of the Home Assistant relay, from the host's environment. The relay is off unless the
 * address, a notify target and the token are all set. The token is a host secret
 * (`OPENBOT_HOME_ASSISTANT_TOKEN`, see `host-secret-environment.ts`); the rest is plain settings.
 *
 * A card schedule is the minutes after a card starts to wait at which the phone rings, and the minutes
 * between the rings after the last one. Reminders stop after a day, and when the card is answered.
 */

export interface CardSchedule {
  readonly at: readonly number[];
  readonly repeatEvery: number | null;
}

export interface HomeAssistantConfig {
  /** The address of Home Assistant as the host reaches it, such as `http://172.29.30.21:8123`. */
  readonly url: string;
  /** The notify actions of the phones, such as `mobile_app_iphone`. */
  readonly targets: readonly string[];
  /** The language of the text on the phone; the server's language when absent. */
  readonly locale: string | undefined;
  /** Chat cards stop an agent until the owner answers, so they ring sooner and more often. */
  readonly chatCards: CardSchedule;
  /** Pinned cards (Motion tickets) wait for a review and do not stop an agent. */
  readonly pinnedCards: CardSchedule;
}

export const DEFAULT_CHAT_CARDS: CardSchedule = { at: [0, 5, 15, 30, 60], repeatEvery: 120 };
export const DEFAULT_PINNED_CARDS: CardSchedule = { at: [0, 30, 120], repeatEvery: 240 };
/** No card rings later than this after it started to wait. */
export const REMIND_FOR_MINUTES = 24 * 60;

const TARGET = /^[a-z0-9_]{1,100}$/u;

export interface HomeAssistantSettings {
  readonly config: HomeAssistantConfig | null;
  /** Settings that were wrong and replaced by their default, for one log line. */
  readonly problems: readonly string[];
}

export function homeAssistantSettings(environment: NodeJS.ProcessEnv, token: string | null): HomeAssistantSettings {
  const problems: string[] = [];
  const url = baseUrl(environment.OPENBOT_HOME_ASSISTANT_URL, problems);
  const targets = notifyTargets(environment.OPENBOT_HOME_ASSISTANT_NOTIFY, problems);
  const chatCards = schedule(environment, "CHAT_CARDS", DEFAULT_CHAT_CARDS, problems);
  const pinnedCards = schedule(environment, "PINNED_CARDS", DEFAULT_PINNED_CARDS, problems);
  if (!url || targets.length === 0 || !token) return { config: null, problems };
  const locale = environment.OPENBOT_HOME_ASSISTANT_LANGUAGE?.trim() || undefined;
  return { config: { url, targets, locale, chatCards, pinnedCards }, problems };
}

function baseUrl(value: string | undefined, problems: string[]): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
  } catch {
    // Reported below.
  }
  problems.push("OPENBOT_HOME_ASSISTANT_URL is not an http or https address.");
  return null;
}

function notifyTargets(value: string | undefined, problems: string[]): string[] {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim().replace(/^notify\./u, ""))
    .filter(Boolean);
  const valid = names.filter((name) => TARGET.test(name));
  if (valid.length < names.length)
    problems.push("OPENBOT_HOME_ASSISTANT_NOTIFY has a name that is not a notify action.");
  return [...new Set(valid)];
}

function schedule(
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: CardSchedule,
  problems: string[],
): CardSchedule {
  const atText = environment[`OPENBOT_HOME_ASSISTANT_${name}`]?.trim();
  const repeatText = environment[`OPENBOT_HOME_ASSISTANT_${name}_REPEAT`]?.trim();
  const at = atText ? minutesList(atText) : fallback.at;
  const repeat = repeatText ? minutes(repeatText) : fallback.repeatEvery;
  if (at === null || at.length === 0 || repeat === undefined) {
    problems.push(`OPENBOT_HOME_ASSISTANT_${name} or its _REPEAT is not a list of minutes; the default applies.`);
    return fallback;
  }
  return { at, repeatEvery: repeat === 0 ? null : repeat };
}

/** Whole minutes from 0 to a day, in order, without repeats; null when one is not. */
function minutesList(text: string): number[] | null {
  const parts = text.split(",");
  const values = parts.map((part) => minutes(part.trim())).filter((value) => value !== undefined);
  if (values.length < parts.length) return null;
  return [...new Set(values)].sort((left, right) => left - right);
}

function minutes(text: string): number | undefined {
  if (!/^\d{1,4}$/u.test(text)) return undefined;
  const value = Number(text);
  return value <= REMIND_FOR_MINUTES ? value : undefined;
}

/** The minutes after the start of the wait at which a card rings, within a day. */
export function ringMinutes(card: CardSchedule): number[] {
  const rings = card.at.filter((value) => value <= REMIND_FOR_MINUTES);
  const last = rings.at(-1);
  if (card.repeatEvery === null || last === undefined) return rings;
  for (let next = last + card.repeatEvery; next <= REMIND_FOR_MINUTES; next += card.repeatEvery) rings.push(next);
  return rings;
}
