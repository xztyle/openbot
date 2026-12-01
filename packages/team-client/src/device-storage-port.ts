/**
 * Framework-free per-device key-value and seen-item storage port.
 * Shared across web (`localStorage`) and phone (`expo-file-system`) without referencing browser globals.
 */
export interface DeviceKeyValuePort {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Well-known per-device "seen/kept" list buckets scoped by server. */
export type DeviceSeenBucket = "dismissed-injections" | "decided-by-agents-ok" | "learned-ok" | "starred-migrated";

const MAX_ITEMS_PER_BUCKET = 500;

export interface DeviceSeenStore {
  has(bucket: DeviceSeenBucket, serverId: string, itemId: string): boolean;
  all(bucket: DeviceSeenBucket, serverId: string): readonly string[];
  add(bucket: DeviceSeenBucket, serverId: string, itemId: string): void;
  remove(bucket: DeviceSeenBucket, serverId: string, itemId: string): void;
  clear(bucket: DeviceSeenBucket, serverId: string): void;
  /** Clears in-memory cache so the next read re-reads the backing port (e.g. after async hydration). */
  reload(): void;
  subscribe(listener: () => void): () => void;
}

function storageKey(bucket: DeviceSeenBucket, serverId: string): string {
  return `openbot.seen.v1.${bucket}.${serverId}`;
}

function decodeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

function readIds(port: DeviceKeyValuePort, key: string): string[] {
  try {
    const raw = port.getItem(key);
    if (!raw) return [];
    return decodeStringList(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function createDeviceSeenStore(port: DeviceKeyValuePort): DeviceSeenStore {
  const cache = new Map<string, string[]>();
  const listeners = new Set<() => void>();

  const load = (key: string): string[] => {
    const existing = cache.get(key);
    if (existing) return existing;
    const ids = readIds(port, key);
    cache.set(key, ids);
    return ids;
  };

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const persist = (key: string, ids: string[]) => {
    const bounded = ids.length > MAX_ITEMS_PER_BUCKET ? ids.slice(ids.length - MAX_ITEMS_PER_BUCKET) : ids;
    cache.set(key, bounded);
    try {
      if (bounded.length === 0) port.removeItem(key);
      else port.setItem(key, JSON.stringify(bounded));
    } catch {
      // Keep the in-memory copy when storage is temporarily full or locked.
    }
    notify();
  };

  return {
    has: (bucket, serverId, itemId) => load(storageKey(bucket, serverId)).includes(itemId),
    all: (bucket, serverId) => load(storageKey(bucket, serverId)),
    add: (bucket, serverId, itemId) => {
      if (!itemId) return;
      const key = storageKey(bucket, serverId);
      const current = load(key);
      if (current.includes(itemId)) return;
      persist(key, [...current, itemId]);
    },
    remove: (bucket, serverId, itemId) => {
      const key = storageKey(bucket, serverId);
      const current = load(key);
      if (!current.includes(itemId)) return;
      persist(
        key,
        current.filter((entry) => entry !== itemId),
      );
    },
    clear: (bucket, serverId) => {
      const key = storageKey(bucket, serverId);
      if (load(key).length === 0) return;
      persist(key, []);
    },
    reload: () => {
      cache.clear();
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

/** In-memory adapter for tests and non-persistent contexts. */
export function createMemoryKeyValuePort(initial: Record<string, string> = {}): DeviceKeyValuePort {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}
