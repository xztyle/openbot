import { createHash } from "node:crypto";
import { isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import type { PushWardTestResult } from "@openbot/contracts/team-protocol/notification-modes-v1";
import { Effect, Schema } from "effect";

const DEFAULT_PUSHWARD_API_URL = "https://api.pushward.app";
const REQUEST_TIMEOUT_MS = 10_000;
const MIN_RATE_LIMIT_MS = 1_000;
const MAX_RATE_LIMIT_MS = 15 * 60 * 1_000;
const DEFAULT_RATE_LIMIT_MS = 30_000;
const MAX_DETAIL_LENGTH = 240;
// Cloudflare in front of PushWard rejects some default user agents, so always send an explicit one.
const USER_AGENT = `Atelier/${process.env.npm_package_version ?? "0.51.1"}`;

export type PushWardNotificationLevel = "passive" | "active" | "time-sensitive" | "critical";

export interface PushWardNotificationAction {
  id: string;
  title: string;
  url?: string;
}

export interface PushWardNotificationPayload {
  title: string;
  body: string;
  subtitle?: string;
  level?: PushWardNotificationLevel;
  thread_id?: string;
  /** Required: where a tap opens (the Atelier app deep link). */
  url: string;
  /** Open `url` straight on tap instead of opening the notification first. */
  open_url_on_tap?: boolean;
  actions?: PushWardNotificationAction[];
}

export interface PushWardActivitySpec {
  slug: string;
  name: string;
  priority: number;
  stale_ttl: number;
  ended_ttl: number;
  dismissal_ttl: number;
}

export interface PushWardTapAction {
  url: string;
}

/** A button on the card: a title, an optional SF Symbol and the deep link it opens. */
export interface PushWardButtonAction {
  url: string;
  title?: string;
  icon?: string;
}

export interface PushWardBoardTile {
  /** Caption, at most 32 characters. */
  label: string;
  /** Primary value, at most 16 characters. */
  value: string;
  /** At most 8 characters. */
  unit?: string;
  icon?: string;
  color?: string;
  trend?: "up" | "down" | "flat";
  /** Where a tap on this tile opens. */
  url_action?: PushWardTapAction;
}

/**
 * Fields every template takes. Updates are JSON merge patches, so an optional field the card no
 * longer shows is sent as `null` to clear the stored value.
 */
interface PushWardContentBase {
  accent_color: string;
  icon: string;
  tap_action: PushWardTapAction;
  /** Short status beside the activity name. */
  state?: string | null;
  subtitle?: string | null;
  /** Up to 4 characters in the Dynamic Island compact leading ear, in place of the icon. */
  compact_label?: string | null;
  /** Up to 4 characters in the Dynamic Island compact trailing ear. */
  compact_trailing_label?: string | null;
  /** SF Symbol in the Dynamic Island compact trailing ear. */
  compact_trailing_icon?: string | null;
  url_action?: PushWardButtonAction | null;
}

export interface PushWardBoardContent extends PushWardContentBase {
  template: "board";
  /** 1-4 tiles, replaced wholesale on every update. */
  tiles: PushWardBoardTile[];
}

export interface PushWardAlertContent extends PushWardContentBase {
  template: "alert";
  severity: "info" | "warning" | "critical";
  /** Shown in place of the Info/Warning/Critical badge, at most 40 characters. */
  severity_label?: string | null;
  /** 0 while firing, 1 once resolved. */
  progress: number;
  /** Unix timestamp in seconds; the card counts the time since it. */
  fired_at: number;
}

export type PushWardActivityContent = PushWardBoardContent | PushWardAlertContent;

export interface PushWardActivityPatch {
  state: "ongoing" | "ended";
  sound?: string;
  content?: PushWardActivityContent;
  /** Seconds the ended card stays on the Lock Screen (0-14400). */
  dismissal_ttl?: number;
}

/** One activity as `GET /activities` lists it. */
export interface PushWardActivityState {
  slug: string;
  state: "ongoing" | "ended" | "preempted";
}

/** The account's monthly Live Activity update allowance (`GET /auth/me`). */
export interface PushWardQuota {
  used: number;
  limit: number;
  /** Epoch milliseconds when the allowance resets. */
  resetsAt: number;
}

export class PushWardClientError extends Schema.TaggedError<PushWardClientError>()("PushWardClientError", {
  status: Schema.NullOr(Schema.Number),
  /** PushWard's own error `detail` / field errors, already cleaned of the key. Null when none. */
  detail: Schema.NullOr(Schema.String),
  retryAfterMs: Schema.NullOr(Schema.Number),
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface PushWardClientOptions {
  baseUrl?: string;
  fetcher?: typeof fetch;
  now?: () => number;
}

/**
 * Effect-based HTTP client for PushWard (`https://api.pushward.app`).
 * Never logs or echoes the Integration Key or Authorization header, caches ensured Live Activity
 * slugs per key fingerprint, retries once on 404 after creating the activity, and enforces a clean
 * backoff gate on HTTP 429 responses.
 */
export class PushWardClient {
  readonly #baseUrl: string;
  readonly #fetcher: typeof fetch;
  readonly #now: () => number;
  /** Keyed by SHA-256 fingerprint of the API key -> set of ensured activity slugs. */
  readonly #ensuredActivities = new Map<string, Set<string>>();
  /** Epoch milliseconds until which outbound PushWard calls are paused due to HTTP 429. */
  #backoffUntil = 0;

  constructor(options: PushWardClientOptions = {}) {
    const configured = (options.baseUrl ?? process.env.ATELIER_PUSHWARD_API_URL ?? DEFAULT_PUSHWARD_API_URL).trim();
    this.#baseUrl = (configured || DEFAULT_PUSHWARD_API_URL).replace(/\/+$/u, "");
    this.#fetcher = options.fetcher ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  /** Remaining backoff time in milliseconds, or 0 when requests may proceed. */
  backoffRemainingMs(): number {
    return Math.max(0, this.#backoffUntil - this.#now());
  }

  /** Sends one push notification via `POST /notifications`. */
  readonly sendNotification = Effect.fn("PushWardClient.sendNotification")(function* (
    this: PushWardClient,
    apiKey: string,
    payload: PushWardNotificationPayload,
  ): Effect.fn.Return<void, PushWardClientError> {
    // Every notification must open Atelier on tap; PushWard otherwise just opens its own inbox.
    if (!payload.url.trim()) {
      return yield* new PushWardClientError({
        status: null,
        detail: null,
        retryAfterMs: null,
        message: "PushWard notification skipped: missing url.",
        cause: new Error("PushWard notification without url"),
      });
    }
    yield* this.#request(apiKey, "POST", "/notifications", "application/json", { ...payload, open_url_on_tap: true });
  }).bind(this);

  /** Ensures a PushWard Live Activity exists (`POST /activities`), treating 200/201/409 as ready. */
  readonly ensureActivity = Effect.fn("PushWardClient.ensureActivity")(function* (
    this: PushWardClient,
    apiKey: string,
    spec: PushWardActivitySpec,
  ): Effect.fn.Return<void, PushWardClientError> {
    const fingerprint = keyFingerprint(apiKey);
    const cached = this.#ensuredActivities.get(fingerprint);
    if (cached?.has(spec.slug)) return;
    yield* this.#request(apiKey, "POST", "/activities", "application/json", spec, { acceptConflict: true });
    let slugs = this.#ensuredActivities.get(fingerprint);
    if (!slugs) {
      slugs = new Set<string>();
      this.#ensuredActivities.set(fingerprint, slugs);
    }
    slugs.add(spec.slug);
  }).bind(this);

  /**
   * Patches a PushWard Live Activity (`PATCH /activities/:slug`). When `ensureSpec` is provided and
   * PushWard answers 404, creates the activity once and retries the patch once.
   */
  readonly patchActivity = Effect.fn("PushWardClient.patchActivity")(function* (
    this: PushWardClient,
    apiKey: string,
    slug: string,
    patch: PushWardActivityPatch,
    ensureSpec?: PushWardActivitySpec,
  ): Effect.fn.Return<void, PushWardClientError> {
    const path = `/activities/${encodeURIComponent(slug)}`;
    const attempt = this.#request(apiKey, "PATCH", path, "application/merge-patch+json", patch);
    if (!ensureSpec) {
      yield* attempt;
      return;
    }
    yield* attempt.pipe(
      Effect.catch((error) => {
        if (error.status !== 404) return Effect.fail(error);
        const fingerprint = keyFingerprint(apiKey);
        this.#ensuredActivities.get(fingerprint)?.delete(slug);
        return Effect.gen({ self: this }, function* () {
          yield* this.ensureActivity(apiKey, ensureSpec);
          yield* this.#request(apiKey, "PATCH", path, "application/merge-patch+json", patch);
        });
      }),
    );
  }).bind(this);

  /** Lists the account's ongoing Live Activities (`GET /activities?state=ongoing`). Reads cost no updates. */
  readonly listOngoingActivities = Effect.fn("PushWardClient.listOngoingActivities")(function* (
    this: PushWardClient,
    apiKey: string,
  ): Effect.fn.Return<PushWardActivityState[], PushWardClientError> {
    const body = yield* this.#request(apiKey, "GET", "/activities?state=ongoing&limit=100", "application/json", null);
    if (!isDynamicRecord(body) || !Array.isArray(body.items)) return [];
    const activities: PushWardActivityState[] = [];
    for (const item of body.items) {
      if (!isDynamicRecord(item) || typeof item.slug !== "string") continue;
      const state = item.state === "ongoing" || item.state === "preempted" ? item.state : "ended";
      activities.push({ slug: item.slug, state });
    }
    return activities;
  }).bind(this);

  /** Reads the monthly Live Activity update allowance (`GET /auth/me`). Null when PushWard does not say. */
  readonly readQuota = Effect.fn("PushWardClient.readQuota")(function* (
    this: PushWardClient,
    apiKey: string,
  ): Effect.fn.Return<PushWardQuota | null, PushWardClientError> {
    const body = yield* this.#request(apiKey, "GET", "/auth/me", "application/json", null);
    if (!isDynamicRecord(body)) return null;
    const used = body.live_activity_updates_used;
    const limit = body.live_activity_updates_limit;
    const resetsAt = typeof body.quota_resets_at === "string" ? Date.parse(body.quota_resets_at) : Number.NaN;
    if (!isNumber(used) || !isNumber(limit) || limit <= 0 || !Number.isFinite(resetsAt)) return null;
    return { used, limit, resetsAt };
  }).bind(this);

  /** Sends a test alert to verify the PushWard Integration Key and returns a safe user-facing result. */
  readonly testConnection = Effect.fn("PushWardClient.testConnection")(function* (
    this: PushWardClient,
    apiKey: string,
    serverName: string,
    url: string,
  ): Effect.fn.Return<PushWardTestResult> {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      return { ok: false, detail: "Add your PushWard integration key first." };
    }
    const subtitle = serverName.trim();
    const payload: PushWardNotificationPayload = {
      title: "Atelier",
      ...(subtitle ? { subtitle } : {}),
      body: "PushWard notifications are connected.",
      level: "active",
      url,
      open_url_on_tap: true,
    };
    return yield* this.#request(trimmedKey, "POST", "/notifications", "application/json", payload, {
      bypassBackoff: true,
    }).pipe(
      Effect.as<PushWardTestResult>({ ok: true }),
      Effect.catch((error) => Effect.succeed<PushWardTestResult>({ ok: false, detail: safeTestDetail(error) })),
    );
  }).bind(this);

  readonly #request = Effect.fn("PushWardClient.request")(function* (
    this: PushWardClient,
    apiKey: string,
    method: "GET" | "POST" | "PATCH",
    path: string,
    contentType: "application/json" | "application/merge-patch+json",
    body: unknown,
    options: { acceptConflict?: boolean; bypassBackoff?: boolean } = {},
  ): Effect.fn.Return<unknown, PushWardClientError> {
    const now = this.#now();
    if (!options.bypassBackoff && now < this.#backoffUntil) {
      const retryAfterMs = this.#backoffUntil - now;
      return yield* new PushWardClientError({
        status: 429,
        detail: null,
        retryAfterMs,
        message: "PushWard rate limit backoff is active.",
        cause: new Error("PushWard rate limit backoff"),
      });
    }
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        this.#fetcher(`${this.#baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": contentType,
            Accept: "application/json, application/problem+json",
            "User-Agent": USER_AGENT,
          },
          ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        }),
      catch: (cause) =>
        new PushWardClientError({
          status: null,
          detail: null,
          retryAfterMs: null,
          message: "Could not reach PushWard.",
          cause,
        }),
    });
    if (response.ok && method === "GET") {
      return yield* Effect.tryPromise({
        try: async (): Promise<unknown> => JSON.parse((await response.text()).slice(0, 262_144)),
        catch: () => null,
      }).pipe(Effect.catch(() => Effect.succeed(null)));
    }
    if (response.ok || (options.acceptConflict && response.status === 409)) {
      yield* Effect.tryPromise({
        try: () => response.body?.cancel() ?? Promise.resolve(),
        catch: () => undefined,
      }).pipe(Effect.ignore);
      return;
    }
    if (response.status === 429) {
      const retryAfterMs = yield* readRetryAfterMs(response, this.#now());
      this.#backoffUntil = Math.max(this.#backoffUntil, this.#now() + retryAfterMs);
      return yield* new PushWardClientError({
        status: 429,
        detail: null,
        retryAfterMs,
        message: "PushWard rate limit reached.",
        cause: new Error("PushWard answered 429"),
      });
    }
    const detail = yield* readProblemDetail(response, apiKey);
    return yield* new PushWardClientError({
      status: response.status,
      detail,
      retryAfterMs: null,
      message: detail ? `PushWard answered ${response.status}: ${detail}` : `PushWard answered ${response.status}.`,
      cause: new Error(`PushWard answered ${response.status}`),
    });
  });
}

/**
 * Reads PushWard's RFC 9457 problem body (`detail` plus `errors[{message, location}]`) into one short
 * line. Never includes request payload values, and masks the Integration Key if it is echoed back.
 */
function readProblemDetail(response: Response, apiKey: string): Effect.Effect<string | null> {
  return Effect.gen(function* () {
    const parsed = yield* Effect.tryPromise({
      try: async (): Promise<unknown> => JSON.parse((await response.text()).slice(0, 16_384)),
      catch: () => null,
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!isDynamicRecord(parsed)) return null;
    const parts: string[] = [];
    if (typeof parsed.detail === "string" && parsed.detail.trim()) parts.push(parsed.detail.trim());
    if (Array.isArray(parsed.errors)) {
      for (const entry of parsed.errors.slice(0, 5)) {
        if (!isDynamicRecord(entry)) continue;
        const message = typeof entry.message === "string" ? entry.message : "";
        const location = typeof entry.location === "string" ? entry.location : "";
        if (message || location) parts.push([location, message].filter(Boolean).join(": "));
      }
    }
    if (parts.length === 0) return null;
    let text = parts.join("; ");
    if (apiKey) text = text.split(apiKey).join("[key]");
    text = text.replace(/\s+/gu, " ");
    return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH - 1)}…` : text;
  });
}

function keyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

function readRetryAfterMs(response: Response, now: number): Effect.Effect<number> {
  return Effect.gen(function* () {
    const header = response.headers.get("retry-after");
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("json")) {
      const parsed = yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => null,
      }).pipe(Effect.catch(() => Effect.succeed(null)));
      if (isDynamicRecord(parsed) && isNumber(parsed.retry_after_ms) && parsed.retry_after_ms > 0) {
        return clampRateLimitMs(parsed.retry_after_ms);
      }
    } else {
      yield* Effect.tryPromise({
        try: () => response.body?.cancel() ?? Promise.resolve(),
        catch: () => undefined,
      }).pipe(Effect.ignore);
    }
    if (header) {
      const seconds = Number(header.trim());
      if (Number.isFinite(seconds) && seconds > 0) return clampRateLimitMs(seconds * 1_000);
      const dateMs = Date.parse(header);
      if (Number.isFinite(dateMs) && dateMs > now) return clampRateLimitMs(dateMs - now);
    }
    return DEFAULT_RATE_LIMIT_MS;
  });
}

function clampRateLimitMs(ms: number): number {
  return Math.max(MIN_RATE_LIMIT_MS, Math.min(MAX_RATE_LIMIT_MS, Math.round(ms)));
}

function safeTestDetail(error: PushWardClientError) {
  const status = error.status;
  if (status === null) {
    return "Could not reach PushWard. Check your internet connection and try again.";
  }
  if (status === 401 || status === 403) {
    return "PushWard refused the key. Check your key in the PushWard app and try again.";
  }
  if (status === 429) {
    return "PushWard asked us to wait a moment before sending another alert. Try again soon.";
  }
  if (status >= 500) {
    return "PushWard is temporarily unavailable. Try again in a moment.";
  }
  return error.detail
    ? `PushWard rejected the test alert: ${error.detail}`
    : "PushWard rejected the test alert. Check your setup and try again.";
}
