/**
 * A local copy of the last workspace a device showed: the server, its agents, the sidebar and the
 * open chat. Web and phone show it while they connect, so the screen is not empty for the seconds
 * of the connection, and replace it with the host's answers when the connection is online. It is
 * never a source of truth: the host's database is.
 *
 * One copy per account, for the server that was open: a switch to another server, a sign-out or an
 * ended access removes it. A copy that is too large is not kept. The storage is the platform's
 * (`localStorage` on the web), passed in, so this module needs no DOM.
 */

import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";

/** The storage the copy lives in. Every call may throw (storage blocked or full): the copy is optional. */
export interface WorkspaceCacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** The keys in the storage, to remove the copies of every account at a sign-out. */
  keys(): string[];
}

/** The version of the stored shape. A copy of another version is ignored and removed. */
const VERSION = 1;
const PREFIX = "openbot.workspace-cache:";
/** The largest stored copy, in UTF-16 characters. The rest of the origin's storage needs room too. */
export const WORKSPACE_CACHE_MAX_CHARS = 1_500_000;
/** A copy older than this is not shown: after two weeks the screen would mislead more than help. */
export const WORKSPACE_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

interface StoredCopy<T> {
  version: number;
  hostId: string;
  savedAt: number;
  data: T;
}

const key = (accountId: string) => `${PREFIX}${accountId}`;

/**
 * The copy of this account for `hostId`, or null. An old copy is removed. A null `hostId` takes the
 * copy of any server: the caller checks the server that the data names.
 */
export function readWorkspaceCache<T>(
  storage: WorkspaceCacheStorage,
  accountId: string,
  hostId: string | null,
  /** Checks the stored data and gives the copy; it throws when the data is not a `T`. */
  decode: (data: DynamicRecord) => T,
  now = Date.now(),
): { data: T; savedAt: number } | null {
  try {
    const raw = storage.getItem(key(accountId));
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (
      !isDynamicRecord(value) ||
      value.version !== VERSION ||
      !isNumber(value.savedAt) ||
      now - value.savedAt > WORKSPACE_CACHE_MAX_AGE_MS ||
      !isDynamicRecord(value.data)
    ) {
      storage.removeItem(key(accountId));
      return null;
    }
    if (!isString(value.hostId) || (hostId !== null && value.hostId !== hostId)) return null;
    // The copy is this module's own writing of a `T`, read back from the device's storage. The
    // caller checks the fields it draws before it shows them.
    return { data: decode(value.data), savedAt: value.savedAt };
  } catch {
    return null;
  }
}

/**
 * Keeps the copy of this account for `hostId`, in place of any copy before it. `shrink` gives a
 * smaller form of the data when the first is too large; null keeps nothing.
 */
export function writeWorkspaceCache<T>(
  storage: WorkspaceCacheStorage,
  accountId: string,
  hostId: string,
  data: T,
  shrink?: (data: T) => T | null,
  now = Date.now(),
): boolean {
  try {
    let text = JSON.stringify({ version: VERSION, hostId, savedAt: now, data } satisfies StoredCopy<T>);
    if (text.length > WORKSPACE_CACHE_MAX_CHARS) {
      const smaller = shrink?.(data) ?? null;
      text = smaller
        ? JSON.stringify({ version: VERSION, hostId, savedAt: now, data: smaller } satisfies StoredCopy<T>)
        : "";
    }
    if (!text || text.length > WORKSPACE_CACHE_MAX_CHARS) {
      storage.removeItem(key(accountId));
      return false;
    }
    storage.setItem(key(accountId), text);
    return true;
  } catch {
    // A full or blocked storage keeps no copy; the next connect reads the host as before.
    try {
      storage.removeItem(key(accountId));
    } catch {
      // Nothing more to do.
    }
    return false;
  }
}

/** Removes the copy of one account, or of every account when `accountId` is null (a sign-out). */
export function clearWorkspaceCache(storage: WorkspaceCacheStorage, accountId: string | null): void {
  try {
    if (accountId !== null) {
      storage.removeItem(key(accountId));
      return;
    }
    for (const item of storage.keys()) if (item.startsWith(PREFIX)) storage.removeItem(item);
  } catch {
    // Storage that cannot be read holds no copy that could show.
  }
}
