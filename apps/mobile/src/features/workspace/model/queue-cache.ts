import type { AgentEvent, QueueSnapshot } from "@openbot/contracts/ipc";
import { type QueryClient, replaceEqualDeep } from "@tanstack/react-query";
import { queryKeys } from "@/features/workspace/model/query-keys";

type QueueEvent = Extract<AgentEvent, { type: "queue-changed" | "queue-invalidated" }>;

const QUEUE_REFRESH_DEBOUNCE_MS = 200;

interface QueueSyncEntry {
  /** Monotonic version incremented whenever an authoritative QueueSnapshot is installed. */
  snapshotVersion: number;
  /** Single-flight network read currently active for this (serverId, agentId). */
  inFlight: {
    promise: Promise<QueueSnapshot>;
    startedSnapshotVersion: number;
  } | null;
  /** Set when an invalidation arrives while a read is in flight. */
  pendingRefresh: boolean;
  /** Trailing debounce timer for coalesced queue invalidations. */
  timer: ReturnType<typeof setTimeout> | null;
}

const syncEntriesByClient = new WeakMap<QueryClient, Map<string, QueueSyncEntry>>();

function syncMapFor(client: QueryClient): Map<string, QueueSyncEntry> {
  let map = syncEntriesByClient.get(client);
  if (!map) {
    map = new Map();
    syncEntriesByClient.set(client, map);
  }
  return map;
}

function entryKey(serverId: string, agentId: string): string {
  return `${serverId}\n${agentId}`;
}

function getEntry(client: QueryClient, serverId: string, agentId: string): QueueSyncEntry {
  const map = syncMapFor(client);
  const key = entryKey(serverId, agentId);
  let entry = map.get(key);
  if (!entry) {
    entry = { snapshotVersion: 0, inFlight: null, pendingRefresh: false, timer: null };
    map.set(key, entry);
  }
  return entry;
}

function clearTimer(entry: QueueSyncEntry): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function scheduleDebouncedInvalidate(
  client: QueryClient,
  serverId: string,
  agentId: string,
  entry: QueueSyncEntry,
): void {
  clearTimer(entry);
  const queryKey = queryKeys.chatQueue(serverId, agentId);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entry.inFlight) {
      entry.pendingRefresh = true;
      return;
    }
    void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
  }, QUEUE_REFRESH_DEBOUNCE_MS);
}

/**
 * Single-flight queue read for `(serverId, agentId)`. Overlapping callers share one wire RPC,
 * stale responses never overwrite a newer authoritative snapshot, and invalidations arriving
 * mid-flight coalesce into one short trailing debounce instead of cancelling and duplicating RPCs.
 */
export function fetchMobileQueue(
  client: QueryClient,
  serverId: string,
  agentId: string,
  load: () => Promise<QueueSnapshot>,
): Promise<QueueSnapshot> {
  const entry = getEntry(client, serverId, agentId);
  if (entry.inFlight) return entry.inFlight.promise;

  clearTimer(entry);
  const queryKey = queryKeys.chatQueue(serverId, agentId);
  const startedSnapshotVersion = entry.snapshotVersion;
  const current: NonNullable<QueueSyncEntry["inFlight"]> = {
    startedSnapshotVersion,
    promise: Promise.resolve()
      .then(() => load())
      .then((fetched) => {
        if (entry.snapshotVersion !== startedSnapshotVersion) {
          return client.getQueryData<QueueSnapshot>(queryKey) ?? fetched;
        }
        return fetched;
      })
      .finally(() => {
        if (entry.inFlight === current) entry.inFlight = null;
        if (entry.pendingRefresh) {
          entry.pendingRefresh = false;
          scheduleDebouncedInvalidate(client, serverId, agentId, entry);
        }
      }),
  };
  entry.inFlight = current;
  return current.promise;
}

/** Installs an authoritative queue snapshot (from a push event or `editQueue` response). */
export function applyMobileQueueSnapshot(client: QueryClient, serverId: string, snapshot: QueueSnapshot): void {
  const entry = getEntry(client, serverId, snapshot.agentId);
  entry.snapshotVersion += 1;
  entry.pendingRefresh = false;
  clearTimer(entry);
  const queryKey = queryKeys.chatQueue(serverId, snapshot.agentId);
  client.setQueryData<QueueSnapshot>(queryKey, (current) => replaceEqualDeep(current, snapshot));
}

/**
 * Requests a queue refresh for `(serverId, agentId)` without cancelling in-flight wire RPCs.
 * Coalesces concurrent/burst requests with a 200ms trailing debounce unless `immediate` is set.
 */
export function scheduleMobileQueueRefresh(
  client: QueryClient,
  serverId: string,
  agentId: string,
  options?: { immediate?: boolean },
): void {
  const entry = getEntry(client, serverId, agentId);
  if (entry.inFlight) {
    entry.pendingRefresh = true;
    return;
  }
  const queryKey = queryKeys.chatQueue(serverId, agentId);
  if (options?.immediate) {
    clearTimer(entry);
    void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
    return;
  }
  scheduleDebouncedInvalidate(client, serverId, agentId, entry);
}

export function applyMobileQueueEvent(client: QueryClient, serverId: string, event: QueueEvent): void {
  if (event.type === "queue-changed") {
    applyMobileQueueSnapshot(client, serverId, event.snapshot);
    return;
  }
  scheduleMobileQueueRefresh(client, serverId, event.agentId);
}

/** Clears pending debounce timers for a removed server. */
export function clearMobileQueueTimers(client: QueryClient, serverId: string): void {
  const map = syncEntriesByClient.get(client);
  if (!map) return;
  const prefix = `${serverId}\n`;
  for (const [key, entry] of map) {
    if (!key.startsWith(prefix)) continue;
    clearTimer(entry);
    entry.pendingRefresh = false;
    if (!entry.inFlight) map.delete(key);
  }
}
