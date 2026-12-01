/*
 * Pure, framework-free owner-away controller and time/settings helpers (`owner-away-v1`).
 * Shared across desktop, web, and mobile without browser globals or SolidJS.
 */

import {
  isClockTime,
  OWNER_AWAY_MONEY_LIMIT,
  type OwnerAwaySettings,
  type OwnerAwayState,
  type OwnerHeldAnswer,
} from "@openbot/contracts/team-protocol/owner-away-v1";
import type { AppMessages, Translate } from "@openbot/i18n";
import type { AppMobileMessages } from "@openbot/i18n/mobile";
import { sourceText } from "@openbot/i18n/source";
import type { HostOwnerAwayCalls } from "./host-feature-clients";

/** Recommended background poll cadence while visible. */
export const OWNER_AWAY_READ_INTERVAL_MS = 60_000;
/** Minimum interval between `active` pings when the app returns to the foreground. */
export const OWNER_AWAY_ACTIVE_INTERVAL_MS = 4 * 60_000;

export type OwnerAwayTranslate = Translate<
  Pick<AppMessages & AppMobileMessages, "workspace.away.welcomeHeld" | "workspace.away.welcomeSuppressed">
>;

export interface OwnerAwaySettingsDraft {
  enabled: boolean;
  start: string;
  end: string;
  timeZone: string | null;
  /** Whole US dollars (string from an input field or finite integer). */
  urgentMoneyUsd: string | number;
  /** "HH:MM", empty string, or null. */
  heldDeliverAt: string | null;
}

export interface OwnerAwaySettingsValidation {
  valid: boolean;
  startValid: boolean;
  endValid: boolean;
  moneyValid: boolean;
  deliverAtValid: boolean;
  timeZoneValid: boolean;
  /** Normalized settings ready for `saveSettings`, or null when invalid. */
  settings: OwnerAwaySettings | null;
}

export type OwnerAwayHeldAnswerInput = Omit<OwnerHeldAnswer, "id">;

export interface OwnerAwayControllerOptions {
  /** Host calls for `owner-away-v1`, or a getter returning them when online/enabled. */
  calls: HostOwnerAwayCalls | (() => HostOwnerAwayCalls | undefined);
  /** Clock in epoch ms. Defaults to `Date.now`. */
  now?: () => number;
  /** Minimum interval between `pingActive()` calls in ms. Defaults to 4 minutes. */
  activeIntervalMs?: number;
  /** Called once after the owner returned while something waited. */
  onWelcome?: (welcome: NonNullable<OwnerAwayState["welcome"]>) => void;
  /** Optional error message thrown when a mutation runs while calls are unavailable or unsupported. */
  unavailableMessage?: () => string;
}

export interface OwnerAwaySnapshot {
  readonly state: OwnerAwayState | null;
  readonly unsupported: boolean;
  readonly supported: boolean;
}

export interface OwnerAwayController {
  readonly state: OwnerAwayState | null;
  readonly unsupported: boolean;
  readonly supported: boolean;
  /** Referentially stable snapshot for external-store subscribers. */
  snapshot(): OwnerAwaySnapshot;
  /** Reads the latest state from the host. Returns `null` when unavailable or unsupported. */
  refresh(): Promise<OwnerAwayState | null>;
  /**
   * Notifies the host that the owner is active unless notified within `activeIntervalMs`.
   * Resets throttle on failure so the next foreground event retries immediately.
   * Returns `null` when throttled, unavailable, or unsupported.
   */
  pingActive(): Promise<OwnerAwayState | null>;
  /** Sets or clears focus mode (`until` in epoch ms, or `null` to end focus). */
  setFocus(until: number | null): Promise<OwnerAwayState>;
  /** Saves quiet hours, urgent money threshold, and held-bundle delivery time. */
  saveSettings(settings: OwnerAwaySettings): Promise<OwnerAwayState>;
  /** Answers or dismisses one held item by id. */
  answer(itemId: string, answer: OwnerAwayHeldAnswerInput): Promise<OwnerAwayState>;
  /** Clears state, unsupported flag, and throttle (e.g. when switching hosts). */
  reset(): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Whether the owner's quiet hours or focus are on now, from the last read of the state.
 * Null state (no read yet, or no such host) is not quiet.
 */
export function ownerAwayQuietNow(state: OwnerAwayState | null, now = Date.now()): boolean {
  const quiet = state?.quiet;
  return quiet != null && quiet.until > now;
}

/** What waited, for the welcome: "1 held request, 3 notifications". A count of zero is left out. */
export function ownerAwayWelcomeParts(welcome: NonNullable<OwnerAwayState["welcome"]>, t: OwnerAwayTranslate): string {
  return [
    welcome.held > 0 ? t("workspace.away.welcomeHeld", { count: welcome.held }) : "",
    welcome.suppressed > 0 ? t("workspace.away.welcomeSuppressed", { count: welcome.suppressed }) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Hermes-safe formatter for civil date+time parts in `timeZone`.
 * Tries `hourCycle: "h23"` first and falls back to `hour12: false` for Hermes ICU builds that reject `hourCycle`.
 */
function createZoneDateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  }
}

/** The wall clock of `at` in `timeZone`, read as if it were UTC: the zone's offset is the difference. */
function wallClockUtc(at: number, formatter: Intl.DateTimeFormat): number {
  const parts = formatter.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const year = part("year");
  const month = part("month");
  const day = part("day");
  const rawHour = part("hour");
  const minute = part("minute");
  const second = part("second");
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(rawHour) ||
    !Number.isFinite(minute) ||
    !Number.isFinite(second)
  ) {
    throw new Error("Incomplete wall-clock parts.");
  }
  // `hour12: false` in some ICU builds formats midnight as 24.
  const hour = rawHour % 24;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/**
 * The time of the next `clock` ("HH:MM") after `now` in `timeZone`, the zone of the quiet hours (the
 * server's zone for quiet hours without one), or in the runtime's local zone without a zone. The host
 * ends quiet hours at that clock in that zone: 08:00 of a server in UTC is 03:00 in Bogotá.
 */
export function nextClockTime(clock: string, now = Date.now(), timeZone?: string): number {
  const [rawHours = 8, rawMinutes = 0] = clock.split(":").map(Number);
  const hours = Number.isFinite(rawHours) ? rawHours : 8;
  const minutes = Number.isFinite(rawMinutes) ? rawMinutes : 0;
  if (timeZone) {
    try {
      const formatter = createZoneDateTimeFormatter(timeZone);
      const today = wallClockUtc(now, formatter);
      for (const days of [0, 1, 2]) {
        const day = new Date(today + days * 86_400_000);
        const wanted = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hours, minutes);
        // Twice: the offset at the guess can differ from the offset at the answer across a DST change.
        let at = wanted - (wallClockUtc(wanted, formatter) - wanted);
        at = wanted - (wallClockUtc(at, formatter) - at);
        if (at > now) return at;
      }
    } catch {
      // A zone that Intl does not know: fall back to the runtime's local zone below.
    }
  }
  const next = new Date(now);
  next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next.getTime();
}

/** Validates an owner-away settings form draft and returns normalized `OwnerAwaySettings` when valid. */
export function validateOwnerAwaySettings(draft: OwnerAwaySettingsDraft): OwnerAwaySettingsValidation {
  const start = draft.start.trim();
  const end = draft.end.trim();
  const deliverAt = (draft.heldDeliverAt ?? "").trim();
  const timeZone = (draft.timeZone ?? "").trim();

  const startValid = isClockTime(start);
  const endValid = isClockTime(end);
  const deliverAtValid = deliverAt === "" || isClockTime(deliverAt);
  const timeZoneValid = timeZone.length <= 128;

  let moneyValue: number | null = null;
  if (typeof draft.urgentMoneyUsd === "string") {
    const trimmed = draft.urgentMoneyUsd.trim();
    if (/^\d{1,7}$/u.test(trimmed)) {
      const parsed = Number(trimmed);
      if (parsed >= 0 && parsed <= OWNER_AWAY_MONEY_LIMIT) moneyValue = parsed;
    }
  } else if (
    typeof draft.urgentMoneyUsd === "number" &&
    Number.isInteger(draft.urgentMoneyUsd) &&
    draft.urgentMoneyUsd >= 0 &&
    draft.urgentMoneyUsd <= OWNER_AWAY_MONEY_LIMIT
  ) {
    moneyValue = draft.urgentMoneyUsd;
  }
  const moneyValid = moneyValue !== null;
  const valid = startValid && endValid && moneyValid && deliverAtValid && timeZoneValid;

  return {
    valid,
    startValid,
    endValid,
    moneyValid,
    deliverAtValid,
    timeZoneValid,
    settings:
      valid && moneyValue !== null
        ? {
            quietHours: {
              enabled: draft.enabled,
              start,
              end,
              timeZone: timeZone || null,
            },
            urgentMoneyUsd: moneyValue,
            heldDeliverAt: deliverAt || null,
          }
        : null,
  };
}

function isUnsupported404(error: unknown): boolean {
  return error instanceof Error && "reference" in error && error.reference === "http/404";
}

/**
 * Pure, framework-free state machine for `owner-away-v1`.
 * Tracks the latest host state, latches `unsupported` on 404, guards against out-of-order responses
 * with a monotonic sequence, and throttles `pingActive` with failure rollback.
 */
export function createOwnerAwayController(options: OwnerAwayControllerOptions): OwnerAwayController {
  const now = options.now ?? (() => Date.now());
  const activeIntervalMs = options.activeIntervalMs ?? OWNER_AWAY_ACTIVE_INTERVAL_MS;
  const resolveCalls = (): HostOwnerAwayCalls | undefined =>
    typeof options.calls === "function" ? options.calls() : options.calls;

  let state: OwnerAwayState | null = null;
  let unsupported = false;
  let lastActive = 0;
  let seq = 0;
  let applied = 0;
  let generation = 0;

  const listeners = new Set<() => void>();
  let currentSnapshot: OwnerAwaySnapshot = { state: null, unsupported: false, supported: false };

  const computeSupported = (): boolean => !unsupported && state !== null && resolveCalls() !== undefined;

  const rebuildSnapshot = () => {
    currentSnapshot = {
      state,
      unsupported,
      supported: computeSupported(),
    };
  };

  const emit = () => {
    rebuildSnapshot();
    for (const listener of listeners) listener();
  };

  async function run(invoke: (calls: HostOwnerAwayCalls) => Promise<OwnerAwayState>): Promise<OwnerAwayState | null> {
    const calls = resolveCalls();
    if (!calls || unsupported) return null;
    const myGen = generation;
    const mine = ++seq;
    try {
      const next = await invoke(calls);
      if (myGen !== generation) return null;
      if (mine > applied) {
        applied = mine;
        state = next;
        emit();
      }
      if (next.welcome) options.onWelcome?.(next.welcome);
      return next;
    } catch (error) {
      if (myGen === generation && isUnsupported404(error) && !unsupported) {
        unsupported = true;
        emit();
      }
      throw error;
    }
  }

  async function mutate(invoke: (calls: HostOwnerAwayCalls) => Promise<OwnerAwayState>): Promise<OwnerAwayState> {
    const calls = resolveCalls();
    if (!calls || unsupported) {
      throw new Error(options.unavailableMessage?.() ?? sourceText("error.kind.network"));
    }
    const next = await run(invoke);
    if (!next) {
      throw new Error(options.unavailableMessage?.() ?? sourceText("error.kind.network"));
    }
    return next;
  }

  return {
    get state() {
      return state;
    },
    get unsupported() {
      return unsupported;
    },
    get supported() {
      return computeSupported();
    },
    snapshot: () => {
      const supported = computeSupported();
      if (currentSnapshot.supported !== supported) rebuildSnapshot();
      return currentSnapshot;
    },
    refresh: () => run((calls) => calls.state()),
    pingActive: async () => {
      if (!resolveCalls() || unsupported) return null;
      const ts = now();
      if (lastActive > 0 && ts - lastActive < activeIntervalMs) return null;
      lastActive = ts;
      try {
        return await run((calls) => calls.active());
      } catch (error) {
        if (lastActive === ts) lastActive = 0;
        throw error;
      }
    },
    setFocus: (until) => mutate((calls) => calls.setFocus(until)),
    saveSettings: (settings) => mutate((calls) => calls.saveSettings(settings)),
    answer: (itemId, answer) => mutate((calls) => calls.answer({ id: itemId, ...answer })),
    reset: () => {
      generation += 1;
      lastActive = 0;
      if (state !== null || unsupported) {
        state = null;
        unsupported = false;
        emit();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
