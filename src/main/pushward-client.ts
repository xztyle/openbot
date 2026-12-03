import { createHash } from "node:crypto";
import { isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import type { PushWardTestResult } from "@openbot/contracts/team-protocol/notification-modes-v1";
import { Effect, Schema } from "effect";

const DEFAULT_PUSHWARD_API_URL = "https://api.pushward.app";
const REQUEST_TIMEOUT_MS = 10_000;
const MIN_RATE_LIMIT_MS = 1_000;
const MAX_RATE_LIMIT_MS = 15 * 60 * 1_000;
const DEFAULT_RATE_LIMIT_MS = 30_000;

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
  sound?: string;
  thread_id?: string;
  url?: string;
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
  type: "open_url";
  url: string;
}

export interface PushWardBoardTile {
  label: string;
  value: string;
  unit?: string;
  icon?: string;
  color?: string;
}

export interface PushWardBoardContent {
  template: "board";
  accent_color: string;
  icon: string;
  tap_action: PushWardTapAction;
  tiles: PushWardBoardTile[];
}

export interface PushWardAlertContent {
  template: "alert";
  severity: "warning" | "critical";
  state: string;
  subtitle: string;
  icon: string;
  accent_color: string;
  fired_at: string;
  tap_action: PushWardTapAction;
}

export type PushWardActivityContent = PushWardBoardContent | PushWardAlertContent;

export interface PushWardActivityPatch {
  state: "ongoing" | "ended";
  sound?: string;
  content?: PushWardActivityContent;
}

export class PushWardClientError extends Schema.TaggedError<PushWardClientError>()("PushWardClientError", {
  status: Schema.NullOr(Schema.Number),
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
    yield* this.#request(apiKey, "POST", "/notifications", "application/json", payload);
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

  /** Sends a test alert to verify the PushWard Integration Key and returns a safe user-facing result. */
  readonly testConnection = Effect.fn("PushWardClient.testConnection")(function* (
    this: PushWardClient,
    apiKey: string,
    serverName: string,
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
      sound: "chime",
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
    method: "POST" | "PATCH",
    path: string,
    contentType: "application/json" | "application/merge-patch+json",
    body: unknown,
    options: { acceptConflict?: boolean; bypassBackoff?: boolean } = {},
  ): Effect.fn.Return<void, PushWardClientError> {
    const now = this.#now();
    if (!options.bypassBackoff && now < this.#backoffUntil) {
      const retryAfterMs = this.#backoffUntil - now;
      return yield* new PushWardClientError({
        status: 429,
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
          },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        }),
      catch: (cause) =>
        new PushWardClientError({
          status: null,
          retryAfterMs: null,
          message: "Could not reach PushWard.",
          cause,
        }),
    });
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
        retryAfterMs,
        message: "PushWard rate limit reached.",
        cause: new Error("PushWard answered 429"),
      });
    }
    yield* Effect.tryPromise({
      try: () => response.body?.cancel() ?? Promise.resolve(),
      catch: () => undefined,
    }).pipe(Effect.ignore);
    return yield* new PushWardClientError({
      status: response.status,
      retryAfterMs: null,
      message: `PushWard answered ${response.status}.`,
      cause: new Error(`PushWard answered ${response.status}`),
    });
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
  if (error.status === 401 || error.status === 403) {
    return "The PushWard key was rejected. Check your key in the PushWard app and try again.";
  }
  if (error.status === 429) {
    return "PushWard asked us to wait a moment before sending another alert. Try again soon.";
  }
  if (error.status !== null && error.status >= 500) {
    return "PushWard is temporarily unavailable. Try again in a moment.";
  }
  if (error.status !== null && error.status >= 400) {
    return "PushWard could not accept the test alert. Check your setup and try again.";
  }
  return "Could not reach PushWard. Check your internet connection and try again.";
}
