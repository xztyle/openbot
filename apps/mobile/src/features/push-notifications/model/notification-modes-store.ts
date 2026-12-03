import {
  decodeNotificationModesSettings,
  type NotificationModesSettings,
} from "@openbot/contracts/team-protocol/notification-modes-v1";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { File, Paths } from "expo-file-system";
import { useCallback, useSyncExternalStore } from "react";
import { readHostNotificationModes } from "@/features/workspace/context/host-request-actions";

const STORAGE_FILE = "atelier-notification-modes-v1.json";
const PASSIVE_REFRESH_MS = 15 * 60_000;

const cachedModesByServer = new Map<string, NotificationModesSettings | null>();
let cachedModesSnapshot: ReadonlyMap<string, NotificationModesSettings | null> = new Map();
const fetchedAtByServer = new Map<string, number>();
const inFlightByServer = new Map<string, Promise<NotificationModesSettings | null>>();
const listeners = new Set<() => void>();
let hydrated = false;

function sameModes(
  left: NotificationModesSettings | null | undefined,
  right: NotificationModesSettings | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.mobileMode === right.mobileMode &&
    left.webMode === right.webMode &&
    left.pushward.configured === right.pushward.configured &&
    left.pushward.keyHint === right.pushward.keyHint &&
    left.pushward.pushNotifications === right.pushward.pushNotifications &&
    left.pushward.liveActivities === right.pushward.liveActivities &&
    left.pushward.reminders === right.pushward.reminders
  );
}

function decodePersistedModes(raw: unknown): Map<string, NotificationModesSettings> {
  const result = new Map<string, NotificationModesSettings>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  for (const [serverId, entry] of Object.entries(raw)) {
    if (!serverId) continue;
    try {
      result.set(serverId, decodeNotificationModesSettings(entry));
    } catch {
      // Ignore corrupt entries and fall back to the next live host read.
    }
  }
  return result;
}

function hydrateOnce(): void {
  if (hydrated) return;
  hydrated = true;
  try {
    const file = new File(Paths.document, STORAGE_FILE);
    if (!file.exists) return;
    let changed = false;
    for (const [serverId, modes] of decodePersistedModes(JSON.parse(file.textSync()))) {
      if (cachedModesByServer.has(serverId)) continue;
      cachedModesByServer.set(serverId, modes);
      changed = true;
    }
    if (changed) cachedModesSnapshot = new Map(cachedModesByServer);
  } catch {
    // Non-fatal: in-memory cache still hydrates when servers connect.
  }
}

function persistCache(): void {
  try {
    const payload: Record<string, NotificationModesSettings> = {};
    for (const [serverId, modes] of cachedModesByServer) {
      if (modes !== null) payload[serverId] = modes;
    }
    new File(Paths.document, STORAGE_FILE).writeSync(JSON.stringify(payload));
  } catch {
    // Non-fatal: in-memory cache still applies for the current session.
  }
}

function emit(): void {
  cachedModesSnapshot = new Map(cachedModesByServer);
  for (const listener of listeners) listener();
}

/** Subscribes to any change in cached per-server notification delivery modes. */
export function subscribeNotificationModes(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reads the cached notification delivery modes for `serverId`, or `null` when unknown/unsupported. */
export function getServerNotificationModes(serverId: string): NotificationModesSettings | null {
  hydrateOnce();
  return cachedModesByServer.get(serverId) ?? null;
}

/** Updates the cached and persisted notification delivery modes for `serverId`. */
export function setServerNotificationModes(serverId: string, modes: NotificationModesSettings | null): void {
  hydrateOnce();
  const previous = cachedModesByServer.get(serverId);
  if (cachedModesByServer.has(serverId) && sameModes(previous, modes)) return;
  cachedModesByServer.set(serverId, modes);
  persistCache();
  emit();
}

/** Removes cached notification modes for servers no longer in the account. */
export function retainNotificationModeServers(serverIds: readonly string[]): void {
  hydrateOnce();
  const keep = new Set(serverIds);
  let changed = false;
  for (const serverId of [...cachedModesByServer.keys()]) {
    if (keep.has(serverId)) continue;
    cachedModesByServer.delete(serverId);
    fetchedAtByServer.delete(serverId);
    changed = true;
  }
  if (changed) {
    persistCache();
    emit();
  }
}

/** True when a server is configured to route mobile delivery through PushWard. */
export function isPushwardDeliveryActive(modes: NotificationModesSettings | null | undefined): boolean {
  return Boolean(modes && modes.mobileMode === "pushward" && modes.pushward.configured);
}

/** True when a server has `mobileMode === "pushward"` selected (whether or not a key is saved yet). */
export function isPushwardModeSelected(modes: NotificationModesSettings | null | undefined): boolean {
  return modes?.mobileMode === "pushward";
}

/** True when PushWard replaces native mobile push registration for `serverId`. */
export function isServerPushwardActive(serverId: string): boolean {
  return isPushwardDeliveryActive(getServerNotificationModes(serverId));
}

/** Subscribes to cached notification delivery modes for one server. */
export function useServerNotificationModes(serverId: string | undefined): NotificationModesSettings | null {
  const select = useCallback(() => (serverId ? getServerNotificationModes(serverId) : null), [serverId]);
  return useSyncExternalStore(subscribeNotificationModes, select);
}

/** Subscribes to the full cached map of per-server notification delivery modes. */
export function useAllServerNotificationModes(): ReadonlyMap<string, NotificationModesSettings | null> {
  return useSyncExternalStore(subscribeNotificationModes, () => {
    hydrateOnce();
    return cachedModesSnapshot;
  });
}

/**
 * Passively reads and caches a fork host's notification modes. Deduplicates concurrent reads and
 * skips repeat reads within `PASSIVE_REFRESH_MS` unless `force` is true.
 */
export function syncServerNotificationModes(
  serverId: string,
  teamApi: (serverId: string) => TeamApiRequest,
  options?: { force?: boolean },
): Promise<NotificationModesSettings | null> {
  const existing = inFlightByServer.get(serverId);
  if (existing) return existing;
  const lastFetched = fetchedAtByServer.get(serverId);
  if (!options?.force && lastFetched !== undefined && Date.now() - lastFetched < PASSIVE_REFRESH_MS) {
    return Promise.resolve(getServerNotificationModes(serverId));
  }
  const task = readHostNotificationModes(teamApi(serverId))
    .then((modes) => {
      fetchedAtByServer.set(serverId, Date.now());
      setServerNotificationModes(serverId, modes);
      return modes;
    })
    .catch(() => getServerNotificationModes(serverId))
    .finally(() => {
      if (inFlightByServer.get(serverId) === task) inFlightByServer.delete(serverId);
    });
  inFlightByServer.set(serverId, task);
  return task;
}
