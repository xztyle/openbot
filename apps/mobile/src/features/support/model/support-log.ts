import { redactText } from "@openbot/logging";

export type SupportLogLevel = "info" | "warn" | "error";
export type SupportLogSource = "app" | "network" | "connection" | "console";

export interface SupportLogEntry {
  /** Unique in this launch, for list keys. A restored entry gets a new one. */
  id: number;
  time: number;
  level: SupportLogLevel;
  source: SupportLogSource;
  message: string;
}

/** Enough for several connection attempts and their requests, and still a small file. */
const MAX_ENTRIES = 1_000;
const MAX_MESSAGE_LENGTH = 600;
const MAX_SERIALIZED_LENGTH = MAX_MESSAGE_LENGTH * 4;
const MAX_SERIALIZED_DEPTH = 4;
const MAX_SERIALIZED_ITEMS = 40;
const CACHE_VERSION = 2;
const LEVELS: readonly SupportLogLevel[] = ["info", "warn", "error"];
const SOURCES: readonly SupportLogSource[] = ["app", "network", "connection", "console"];

/**
 * Every message goes through the shared log redaction before it is kept. The screen, the cache file
 * and the saved file then mask tokens, keys and email addresses as the desktop logs do.
 */
function supportLogMessage(text: string): string {
  // Redaction reads the whole text. Only the start of a large payload can reach the kept length.
  const line = redactText(text.slice(0, MAX_MESSAGE_LENGTH * 8))
    .replace(/[\r\n]+\s*/gu, " | ")
    .replace(/\p{Cc}/gu, " ");
  return line.length > MAX_MESSAGE_LENGTH ? `${line.slice(0, MAX_MESSAGE_LENGTH)}…` : line;
}

/** Keeps an already-redacted message from this app's cache within the stored length limit. */
function restoredSupportLogMessage(message: string): string {
  return message.length > MAX_MESSAGE_LENGTH + 1 ? `${message.slice(0, MAX_MESSAGE_LENGTH)}…` : message;
}

/** The origin and path of a request. A query, a fragment or user info can hold a credential. */
export function supportLogUrl(url: string): string {
  return url.replace(/[?#].*$/su, "").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/iu, "$1");
}

function serializeBounded(value: unknown, budget: { remaining: number }, depth: number, seen: WeakSet<object>): string {
  if (budget.remaining <= 0) return "…";
  if (value === null) return "null";
  if (value instanceof Error) {
    const text = `${value.name}: ${value.message}`;
    return text.length > budget.remaining ? `${text.slice(0, budget.remaining)}…` : text;
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value instanceof URL) return JSON.stringify(supportLogUrl(value.href));
  const kind = typeof value;
  if (kind === "string") {
    const raw = String(value);
    const slice = raw.length > budget.remaining ? `${raw.slice(0, budget.remaining)}…` : raw;
    return JSON.stringify(slice);
  }
  if (kind === "number" || kind === "boolean") return String(value);
  if (kind === "bigint") return `${String(value)}n`;
  if (kind === "undefined" || kind === "function" || kind === "symbol") return JSON.stringify(String(value));
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return '"[circular]"';
  if (depth >= MAX_SERIALIZED_DEPTH) return Array.isArray(value) ? '"[array]"' : '"[object]"';

  seen.add(value);
  try {
    const parts: string[] = [];
    const append = (chunk: string): boolean => {
      parts.push(chunk);
      budget.remaining -= chunk.length;
      return budget.remaining > 0;
    };

    if (Array.isArray(value)) {
      if (!append("[")) return "[…]";
      const limit = Math.min(value.length, MAX_SERIALIZED_ITEMS);
      for (let index = 0; index < limit; index += 1) {
        if (index > 0 && !append(",")) break;
        if (!append(serializeBounded(value[index], budget, depth + 1, seen))) break;
      }
      if (value.length > limit || budget.remaining <= 0) parts.push(",…");
      parts.push("]");
      return parts.join("");
    }

    if (!append("{")) return "{…}";
    const entries = Object.entries(value);
    const limit = Math.min(entries.length, MAX_SERIALIZED_ITEMS);
    for (let index = 0; index < limit; index += 1) {
      const entry = entries[index];
      if (!entry) continue;
      const [key, itemValue] = entry;
      if (index > 0 && !append(",")) break;
      if (!append(`${JSON.stringify(key)}:`)) break;
      if (!append(serializeBounded(itemValue, budget, depth + 1, seen))) break;
    }
    if (entries.length > limit || budget.remaining <= 0) parts.push(",…");
    parts.push("}");
    return parts.join("");
  } finally {
    seen.delete(value);
  }
}

/** Text from any thrown value or console argument, bounded so large objects do not stall the JS thread. */
export function supportLogValue(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") {
    return value.length > MAX_MESSAGE_LENGTH * 8 ? `${value.slice(0, MAX_MESSAGE_LENGTH * 8)}…` : value;
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    return String(value);
  }
  try {
    return serializeBounded(value, { remaining: MAX_SERIALIZED_LENGTH }, 0, new WeakSet());
  } catch {
    return "[unserializable]";
  }
}

export function formatSupportLogEntry(entry: SupportLogEntry): string {
  return `${new Date(entry.time).toISOString()} ${entry.level.toUpperCase().padEnd(5)} ${entry.source.padEnd(10)} ${entry.message}`;
}

/** Serializes already-redacted entries into a versioned cache payload so startup skips redundant redaction. */
export function serializeSupportLog(entries: readonly SupportLogEntry[]): string {
  return JSON.stringify({
    version: CACHE_VERSION,
    redacted: true,
    entries: entries.map(({ time, level, source, message }) => ({ time, level, source, message })),
  });
}

function decodeEntries(items: readonly unknown[], alreadyRedacted: boolean): Omit<SupportLogEntry, "id">[] {
  return items.flatMap((item: unknown): Omit<SupportLogEntry, "id">[] => {
    if (typeof item !== "object" || item === null) return [];
    const time = "time" in item ? item.time : undefined;
    const level = LEVELS.find((candidate) => "level" in item && item.level === candidate);
    const source = SOURCES.find((candidate) => "source" in item && item.source === candidate);
    const message = "message" in item ? item.message : undefined;
    if (typeof time !== "number" || !level || !source || typeof message !== "string") return [];
    return [
      {
        time,
        level,
        source,
        message: alreadyRedacted ? restoredSupportLogMessage(message) : supportLogMessage(message),
      },
    ];
  });
}

/** Entries read back from the cache file. A damaged file gives no entries, not an error. */
export function parseSupportLog(text: string): Omit<SupportLogEntry, "id">[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (Array.isArray(value)) return decodeEntries(value, false);
  if (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    value.version === CACHE_VERSION &&
    "redacted" in value &&
    value.redacted === true &&
    "entries" in value &&
    Array.isArray(value.entries)
  ) {
    return decodeEntries(value.entries, true);
  }
  return [];
}

/**
 * Listeners hear changes after the current task. A console error that React writes while it
 * renders must not update the Support screen during that render.
 */
export function createSupportLog(
  now: () => number = Date.now,
  defer: (run: () => void) => void = (run) => void setTimeout(run, 0),
) {
  // New entries go to the end of `kept`, which drops its oldest entries only after it passes the
  // limit by a quarter. So one request costs no copy of the whole log.
  let kept: SupportLogEntry[] = [];
  // Readers get the same array until the log changes, as `useSyncExternalStore` needs.
  let snapshot: readonly SupportLogEntry[] | null = [];
  const listeners = new Set<() => void>();
  const persistListeners = new Set<() => void>();
  let pending = false;
  let pendingPersist = false;
  let nextId = 0;
  const notify = (shouldPersist: boolean) => {
    snapshot = null;
    if (shouldPersist) pendingPersist = true;
    if (pending) return;
    pending = true;
    defer(() => {
      pending = false;
      const runPersist = pendingPersist;
      pendingPersist = false;
      for (const listener of listeners) listener();
      if (runPersist) {
        for (const listener of persistListeners) listener();
      }
    });
  };
  return {
    add(level: SupportLogLevel, source: SupportLogSource, text: string): void {
      kept.push({ id: nextId++, time: now(), level, source, message: supportLogMessage(text) });
      if (kept.length > MAX_ENTRIES + MAX_ENTRIES / 4) kept = kept.slice(-MAX_ENTRIES);
      notify(true);
    },
    /** Puts entries from an earlier launch before the ones this launch already added. */
    restore(previous: Omit<SupportLogEntry, "id">[]): void {
      const restored = previous.map((entry) => ({ ...entry, id: nextId++ }));
      kept = [...restored, ...kept].slice(-MAX_ENTRIES);
      notify(false);
    },
    clear(): void {
      kept = [];
      notify(true);
    },
    entries: (): readonly SupportLogEntry[] => {
      snapshot ??= kept.slice(-MAX_ENTRIES);
      return snapshot;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Subscribes only to mutations (`add` and `clear`), never to `restore`. */
    subscribePersist(listener: () => void): () => void {
      persistListeners.add(listener);
      return () => persistListeners.delete(listener);
    },
  };
}

/**
 * The support log of this phone. It stays in memory and in the app cache, which the system does not
 * back up. Only the user moves it off the phone, from Settings > Support.
 */
export const supportLog = createSupportLog();

type RequestInput = string | URL | { readonly url: string; readonly method: string };

/** Method, origin, path, status and time of each request. Never a query, a header or a body. */
export function withRequestLog<
  I extends RequestInput,
  N extends { method?: string },
  R extends { ok: boolean; status: number },
>(original: (input: I, init?: N) => Promise<R>): (input: I, init?: N) => Promise<R> {
  return async (input, init) => {
    // TypeScript does not narrow a generic parameter, so read the value as its constraint.
    const target: RequestInput = input;
    const request = typeof target === "object" && "method" in target ? target : null;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const url = supportLogUrl(typeof target === "string" ? target : "href" in target ? target.href : target.url);
    const started = Date.now();
    try {
      const response = await original(input, init);
      supportLog.add(
        response.ok ? "info" : "warn",
        "network",
        `${method} ${url} -> ${response.status} (${Date.now() - started} ms)`,
      );
      return response;
    } catch (error) {
      const canceled = error instanceof Error && error.name === "AbortError";
      supportLog.add(
        canceled ? "info" : "warn",
        "network",
        `${method} ${url} -> ${canceled ? "canceled" : `failed: ${supportLogValue(error)}`} (${Date.now() - started} ms)`,
      );
      throw error;
    }
  };
}
