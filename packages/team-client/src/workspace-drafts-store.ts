/*
 * Pure, framework-free per-device workspace drafts store backed by `DeviceKeyValuePort`.
 * Tracks unsent channel, thread, and agent drafts across servers without browser globals.
 */

import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { DeviceKeyValuePort } from "./device-storage-port";

export const DEFAULT_DRAFTS_STORAGE_KEY = "openbot.workspace.drafts.v2";
export const DEFAULT_DRAFTS_LIMIT = 200;

export type WorkspaceDraftKind = "channel" | "thread" | "agent";

export interface WorkspaceDraftEntry {
  key: string;
  serverId: string;
  kind: WorkspaceDraftKind;
  /** Channel id for `channel` and `thread` drafts, or agent id for `agent` drafts. */
  targetId: string;
  /** Thread root message id when `kind === "thread"`. */
  threadRootId?: string | undefined;
  text: string;
  /** Epoch milliseconds when this draft was last changed. */
  updatedAt: number;
}

export interface DraftKeyTarget {
  serverId: string;
  kind: WorkspaceDraftKind;
  targetId: string;
  threadRootId?: string | null | undefined;
}

export interface WorkspaceDraftInput {
  key?: string | undefined;
  serverId: string;
  kind: WorkspaceDraftKind;
  targetId: string;
  threadRootId?: string | undefined;
  text: string;
  updatedAt?: number | undefined;
}

export interface WorkspaceDraftsStoreOptions {
  storageKey?: string | undefined;
  limit?: number | undefined;
}

export interface WorkspaceDraftsStore {
  /** Loads persisted drafts from `DeviceKeyValuePort` into memory and returns them newest first. */
  load(): WorkspaceDraftEntry[];
  /** Returns the draft stored at `key`, or undefined. */
  get(key: string): WorkspaceDraftEntry | undefined;
  /**
   * Saves a draft entry. Blank text removes any existing draft at the entry's key and returns null.
   */
  set(entry: WorkspaceDraftInput): WorkspaceDraftEntry | null;
  /** Removes the draft stored at `key`. */
  remove(key: string): void;
  /** Lists non-empty drafts for `serverId`, ordered newest `updatedAt` first. */
  listByServer(serverId: string): WorkspaceDraftEntry[];
  /** Lists all non-empty drafts across servers, ordered newest `updatedAt` first. */
  listAll(): WorkspaceDraftEntry[];
  /** Removes all drafts belonging to `serverId`. */
  clearServer(serverId: string): void;
  /** Computes the canonical draft key for a channel, thread, or agent target. */
  draftKey: typeof draftKey;
  /** Subscribes to store mutations and returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** Computes the canonical draft storage key for a channel, thread, or agent composer. */
export function draftKey(target: DraftKeyTarget): string;
export function draftKey(
  serverId: string,
  kind: WorkspaceDraftKind,
  targetId: string,
  threadRootId?: string | null,
): string;
export function draftKey(
  serverOrTarget: string | DraftKeyTarget,
  kindArg?: WorkspaceDraftKind,
  targetIdArg?: string,
  threadRootIdArg?: string | null,
): string {
  const serverId = typeof serverOrTarget === "string" ? serverOrTarget : serverOrTarget.serverId;
  const kind = typeof serverOrTarget === "string" ? (kindArg ?? "channel") : serverOrTarget.kind;
  const targetId = typeof serverOrTarget === "string" ? (targetIdArg ?? "") : serverOrTarget.targetId;
  const threadRootId = typeof serverOrTarget === "string" ? threadRootIdArg : serverOrTarget.threadRootId;
  if (kind === "thread" || threadRootId) {
    return `${serverId}:thread:${targetId}/${threadRootId ?? ""}`;
  }
  return `${serverId}:${kind}:${targetId}`;
}

function isDraftKind(value: unknown): value is WorkspaceDraftKind {
  return value === "channel" || value === "thread" || value === "agent";
}

function decodeDraftEntry(value: unknown): WorkspaceDraftEntry | null {
  if (!isDynamicRecord(value)) return null;
  if (
    typeof value.key !== "string" ||
    !value.key ||
    typeof value.serverId !== "string" ||
    !value.serverId ||
    !isDraftKind(value.kind) ||
    typeof value.targetId !== "string" ||
    !value.targetId ||
    typeof value.text !== "string" ||
    !value.text.trim() ||
    typeof value.updatedAt !== "number" ||
    !Number.isFinite(value.updatedAt)
  ) {
    return null;
  }
  const threadRootId =
    typeof value.threadRootId === "string" && value.threadRootId.length > 0 ? value.threadRootId : undefined;
  return {
    key: value.key,
    serverId: value.serverId,
    kind: value.kind,
    targetId: value.targetId,
    ...(threadRootId ? { threadRootId } : {}),
    text: value.text,
    updatedAt: value.updatedAt,
  };
}

function readDrafts(port: DeviceKeyValuePort, storageKey: string, limit: number): Map<string, WorkspaceDraftEntry> {
  const map = new Map<string, WorkspaceDraftEntry>();
  try {
    const raw = port.getItem(storageKey);
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    const items: unknown[] = Array.isArray(parsed) ? parsed : isDynamicRecord(parsed) ? Object.values(parsed) : [];
    const valid: WorkspaceDraftEntry[] = [];
    for (const item of items) {
      const entry = decodeDraftEntry(item);
      if (entry) valid.push(entry);
    }
    valid.sort((left, right) => right.updatedAt - left.updatedAt);
    for (const entry of valid.slice(0, limit)) map.set(entry.key, entry);
  } catch {
    // Unavailable or corrupted storage starts with an empty draft map.
  }
  return map;
}

function writeDrafts(
  port: DeviceKeyValuePort,
  storageKey: string,
  ordered: readonly WorkspaceDraftEntry[],
  lastSerialized: string | null,
): string | null {
  try {
    if (ordered.length === 0) {
      if (lastSerialized !== null) port.removeItem(storageKey);
      return null;
    }
    const serialized = JSON.stringify(ordered);
    if (serialized === lastSerialized) return lastSerialized;
    port.setItem(storageKey, serialized);
    return serialized;
  } catch {
    // Keep the in-memory copy when storage is temporarily full or locked.
    return lastSerialized;
  }
}

/** Creates a per-device workspace drafts store backed by `DeviceKeyValuePort`. */
export function createWorkspaceDraftsStore(
  port: DeviceKeyValuePort,
  options: WorkspaceDraftsStoreOptions = {},
): WorkspaceDraftsStore {
  const storageKey = options.storageKey ?? DEFAULT_DRAFTS_STORAGE_KEY;
  const limit = Math.max(1, options.limit ?? DEFAULT_DRAFTS_LIMIT);
  let drafts = new Map<string, WorkspaceDraftEntry>();
  let orderedCache: WorkspaceDraftEntry[] | null = null;
  let lastSerialized: string | null = null;
  let loaded = false;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const ensureLoaded = () => {
    if (loaded) return;
    loaded = true;
    drafts = readDrafts(port, storageKey, limit);
    orderedCache = null;
    lastSerialized = null;
  };

  const sortedAll = (): WorkspaceDraftEntry[] => {
    if (orderedCache === null) {
      orderedCache = [...drafts.values()].sort((left, right) => right.updatedAt - left.updatedAt);
    }
    return [...orderedCache];
  };

  const persistAndNotify = (preordered?: WorkspaceDraftEntry[]) => {
    const ordered = preordered ?? [...drafts.values()].sort((left, right) => right.updatedAt - left.updatedAt);
    const bounded = ordered.length > limit ? ordered.slice(0, limit) : ordered;
    if (ordered.length > limit) {
      drafts = new Map(bounded.map((entry) => [entry.key, entry]));
    }
    orderedCache = bounded;
    lastSerialized = writeDrafts(port, storageKey, bounded, lastSerialized);
    notify();
  };

  return {
    load: () => {
      loaded = true;
      drafts = readDrafts(port, storageKey, limit);
      orderedCache = [...drafts.values()].sort((left, right) => right.updatedAt - left.updatedAt);
      lastSerialized = null;
      return [...orderedCache];
    },
    get: (key) => {
      ensureLoaded();
      return drafts.get(key);
    },
    set: (input) => {
      ensureLoaded();
      const key =
        input.key && input.key.length > 0
          ? input.key
          : draftKey({
              serverId: input.serverId,
              kind: input.kind,
              targetId: input.targetId,
              threadRootId: input.threadRootId,
            });
      if (!input.text.trim()) {
        if (drafts.delete(key)) {
          const nextOrdered = orderedCache ? orderedCache.filter((entry) => entry.key !== key) : undefined;
          persistAndNotify(nextOrdered);
        }
        return null;
      }
      const existing = drafts.get(key);
      if (
        existing &&
        existing.text === input.text &&
        (input.updatedAt === undefined || existing.updatedAt === input.updatedAt)
      ) {
        return existing;
      }
      const entry: WorkspaceDraftEntry = {
        key,
        serverId: input.serverId,
        kind: input.kind,
        targetId: input.targetId,
        ...(input.threadRootId ? { threadRootId: input.threadRootId } : {}),
        text: input.text,
        updatedAt: input.updatedAt ?? Date.now(),
      };
      drafts.set(key, entry);
      let nextOrdered: WorkspaceDraftEntry[] | undefined;
      if (
        orderedCache !== null &&
        (orderedCache.length === 0 || entry.updatedAt >= (orderedCache[0]?.updatedAt ?? 0))
      ) {
        nextOrdered = [entry, ...orderedCache.filter((item) => item.key !== key)];
      }
      persistAndNotify(nextOrdered);
      return entry;
    },
    remove: (key) => {
      ensureLoaded();
      if (!drafts.delete(key)) return;
      const nextOrdered = orderedCache ? orderedCache.filter((entry) => entry.key !== key) : undefined;
      persistAndNotify(nextOrdered);
    },
    listByServer: (serverId) => {
      ensureLoaded();
      return sortedAll().filter((entry) => entry.serverId === serverId);
    },
    listAll: () => {
      ensureLoaded();
      return sortedAll();
    },
    clearServer: (serverId) => {
      ensureLoaded();
      let removed = false;
      for (const [key, entry] of drafts) {
        if (entry.serverId === serverId) {
          drafts.delete(key);
          removed = true;
        }
      }
      if (removed) {
        const nextOrdered = orderedCache ? orderedCache.filter((entry) => entry.serverId !== serverId) : undefined;
        persistAndNotify(nextOrdered);
      }
    },
    draftKey,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
