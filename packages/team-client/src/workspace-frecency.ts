/*
 * Pure, framework-free Jump-to fuzzy matching and frecency visit store backed by `DeviceKeyValuePort`.
 * Shared across web and mobile without referencing `localStorage` or browser globals.
 */

import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { DeviceKeyValuePort } from "./device-storage-port";

export const DEFAULT_FRECENCY_STORAGE_KEY = "openbot.workspace.visits.v1";

/** Maximum recent visit timestamps retained per target, newest first. */
const VISITS_PER_TARGET = 10;

/** Maximum distinct targets retained per storage key; least recent targets are evicted first. */
const TARGET_LIMIT = 300;

/** Repeat visits within this window count as one visit. */
const SAME_VISIT_MS = 60_000;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const RECENCY_BUCKETS: readonly (readonly [number, number])[] = [
  [4 * HOUR_MS, 100],
  [DAY_MS, 80],
  [3 * DAY_MS, 60],
  [7 * DAY_MS, 40],
  [30 * DAY_MS, 20],
  [90 * DAY_MS, 10],
];

const SEPARATORS = /[\s\-_.,#@]+/u;
const SEPARATORS_GLOBAL = /[\s\-_.,#@]+/gu;

export interface FrecencyEntry {
  id: string;
  /** Visit timestamps in epoch milliseconds, newest first. */
  timestamps: readonly number[];
}

export interface WorkspaceFrecencyStore {
  /** Reads persisted visit history from the storage port into memory. */
  load(): Readonly<Record<string, FrecencyEntry>>;
  /** Records a visit for `id` (deduplicated within 60 seconds) and persists the store. */
  record(id: string, nowMs?: number): void;
  /** Alias for `record(id, nowMs)`. */
  note(id: string, nowMs?: number): void;
  /** Returns the stored entry for `id`, or undefined when never visited. */
  get(id: string): FrecencyEntry | undefined;
  /** Computes the frecency score for `id` at `nowMs`. Returns 0 when never visited. */
  score(id: string, nowMs?: number): number;
  /** Returns visited target ids ordered newest visit first. */
  recent(): string[];
  /** Removes a target from the store. */
  remove(id: string): void;
  /** Clears all recorded visits for this storage key. */
  clear(): void;
  /** Subscribes to store changes and returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

function recencyBucketPoints(ageMs: number): number {
  const age = Math.max(0, ageMs);
  for (const [limit, points] of RECENCY_BUCKETS) {
    if (age <= limit) return points;
  }
  return 0;
}

/** Computes a target's frecency score from its visit timestamps at `nowMs`. */
export function frecencyScore(entry: FrecencyEntry | readonly number[] | undefined, nowMs = Date.now()): number {
  if (!entry) return 0;
  const timestamps: readonly number[] = "timestamps" in entry ? entry.timestamps : entry;
  let total = 0;
  for (const timestamp of timestamps) total += recencyBucketPoints(nowMs - timestamp);
  return total;
}

function foldMatchText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

/** Fuzzy match score levels returned by `jumpMatch`. `0` means no match; higher is stronger. */
export type JumpMatchScore = 0 | 100 | 200 | 300 | 350 | 500 | 550 | 600 | 800 | 1_000;

/**
 * Computes a fuzzy match score for `query` against `candidate`.
 * Returns `0` when there is no match (or `query` is empty); higher positive values mean a stronger match.
 */
export function jumpMatch(query: string, candidate: string): JumpMatchScore {
  const text = foldMatchText(query).replace(/^[#@]/u, "").trim();
  if (!text) return 0;
  const full = foldMatchText(candidate);
  if (!full) return 0;
  if (full === text) return 1_000;
  if (full.startsWith(text)) return 800;
  const words = full.split(SEPARATORS).filter(Boolean);
  const compactText = text.replace(SEPARATORS_GLOBAL, "");
  if (words.some((word) => word.startsWith(text))) return 600;
  const initials = words.map((word) => word[0] ?? "").join("");
  if (compactText.length > 1 && initials.startsWith(compactText)) return 550;
  const compact = words.join("");
  if (compactText.length > 0 && compact.startsWith(compactText)) return 500;
  if (full.includes(text)) return 350;
  if (compactText.length > 0 && compact.includes(compactText)) return 300;
  // Ordered word-prefix subsequence: "devweb" matches "devel-webapp".
  if (compactText.length > 0) {
    let index = 0;
    for (const word of words) {
      let at = 0;
      while (index < compactText.length && at < word.length && word[at] === compactText[index]) {
        index += 1;
        at += 1;
      }
      if (index === compactText.length) return 200;
    }
  }
  // Ordered subsequence anywhere: "gnrl" matches "general".
  if (compactText.length > 2) {
    let at = 0;
    for (const char of compact) {
      if (char === compactText[at]) at += 1;
    }
    if (at === compactText.length) return 100;
  }
  return 0;
}

function readVisits(port: DeviceKeyValuePort, storageKey: string): Map<string, number[]> {
  const map = new Map<string, number[]>();
  try {
    const raw = port.getItem(storageKey);
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    if (!isDynamicRecord(parsed)) return map;
    for (const [id, times] of Object.entries(parsed)) {
      if (!id || !Array.isArray(times)) continue;
      const valid = times
        .filter((time): time is number => typeof time === "number" && Number.isFinite(time))
        .slice(0, VISITS_PER_TARGET);
      if (valid.length > 0) map.set(id, valid);
    }
  } catch {
    // Corrupted or unavailable storage falls back to an empty history.
  }
  return map;
}

function writeVisits(
  port: DeviceKeyValuePort,
  storageKey: string,
  visits: ReadonlyMap<string, readonly number[]>,
): void {
  try {
    if (visits.size === 0) {
      port.removeItem(storageKey);
      return;
    }
    const serialized: Record<string, readonly number[]> = {};
    for (const [id, times] of visits) serialized[id] = times;
    port.setItem(storageKey, JSON.stringify(serialized));
  } catch {
    // Keep the in-memory copy when storage is temporarily full or locked.
  }
}

/** Creates a per-device frecency visit store persisted through `DeviceKeyValuePort`. */
export function createWorkspaceFrecencyStore(
  port: DeviceKeyValuePort,
  storageKey = DEFAULT_FRECENCY_STORAGE_KEY,
): WorkspaceFrecencyStore {
  let visits = new Map<string, number[]>();
  let loaded = false;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const ensureLoaded = () => {
    if (loaded) return;
    loaded = true;
    visits = readVisits(port, storageKey);
  };

  const snapshotRecord = (): Readonly<Record<string, FrecencyEntry>> => {
    const record: Record<string, FrecencyEntry> = {};
    for (const [id, timestamps] of visits) record[id] = { id, timestamps: [...timestamps] };
    return record;
  };

  const record = (id: string, nowMs = Date.now()): void => {
    if (!id) return;
    ensureLoaded();
    const current = visits.get(id) ?? [];
    if (current[0] !== undefined && nowMs - current[0] < SAME_VISIT_MS) return;
    const nextTimes = [nowMs, ...current].slice(0, VISITS_PER_TARGET);
    visits.set(id, nextTimes);
    if (visits.size > TARGET_LIMIT) {
      const oldest = [...visits.entries()]
        .sort((left, right) => (left[1][0] ?? 0) - (right[1][0] ?? 0))
        .slice(0, visits.size - TARGET_LIMIT);
      for (const [oldId] of oldest) visits.delete(oldId);
    }
    writeVisits(port, storageKey, visits);
    notify();
  };

  return {
    load: () => {
      loaded = true;
      visits = readVisits(port, storageKey);
      return snapshotRecord();
    },
    record,
    note: record,
    get: (id) => {
      ensureLoaded();
      const timestamps = visits.get(id);
      return timestamps ? { id, timestamps: [...timestamps] } : undefined;
    },
    score: (id, nowMs = Date.now()) => {
      ensureLoaded();
      return frecencyScore(visits.get(id), nowMs);
    },
    recent: () => {
      ensureLoaded();
      return [...visits.entries()].sort((left, right) => (right[1][0] ?? 0) - (left[1][0] ?? 0)).map(([id]) => id);
    },
    remove: (id) => {
      ensureLoaded();
      if (!visits.delete(id)) return;
      writeVisits(port, storageKey, visits);
      notify();
    },
    clear: () => {
      loaded = true;
      if (visits.size === 0) {
        try {
          port.removeItem(storageKey);
        } catch {
          // Ignore storage removal failures when already empty.
        }
        return;
      }
      visits.clear();
      writeVisits(port, storageKey, visits);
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
