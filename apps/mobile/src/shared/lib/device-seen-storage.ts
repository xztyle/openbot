import {
  createDeviceSeenStore,
  type DeviceKeyValuePort,
  type DeviceSeenBucket,
  type DeviceSeenStore,
} from "@openbot/team-client/device-storage-port";
import { File, Paths } from "expo-file-system";
import { useCallback, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { supportLog } from "@/features/support/model/support-log";

const STORAGE_FILE = "openbot-device-seen-v1.json";
const WRITE_DEBOUNCE_MS = 400;

function decodeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") record[key] = entry;
  }
  return record;
}

/** Merges a disk seen-id list with an early pre-hydration memory write so cold-start writes do not drop saved ids. */
function mergeSeenLists(diskRaw: string, memoryRaw: string): string {
  try {
    const diskList = JSON.parse(diskRaw);
    const memoryList = JSON.parse(memoryRaw);
    if (Array.isArray(diskList) && Array.isArray(memoryList)) {
      const merged = new Set<string>();
      for (const item of diskList) if (typeof item === "string" && item) merged.add(item);
      for (const item of memoryList) if (typeof item === "string" && item) merged.add(item);
      return JSON.stringify([...merged]);
    }
  } catch {
    // Keep the newer in-memory copy if either payload cannot be parsed.
  }
  return memoryRaw;
}

const memoryRecord: Record<string, string> = {};
const removedKeys = new Set<string>();
let hydrationPromise: Promise<void> | null = null;
let hydrationDone = false;
let dirty = false;
let writeTimer: ReturnType<typeof setTimeout> | null = null;
let writeLoopActive = false;
let writePromise: Promise<void> = Promise.resolve();

async function runWriteLoop(): Promise<void> {
  try {
    while (dirty) {
      dirty = false;
      const snapshot = JSON.stringify(memoryRecord);
      const tmp = new File(Paths.document, `${STORAGE_FILE}.tmp`);
      const target = new File(Paths.document, STORAGE_FILE);
      await tmp.write(snapshot);
      await tmp.move(target, { overwrite: true });
    }
  } catch (error: unknown) {
    supportLog.add(
      "warn",
      "app",
      `device-seen-storage write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    writeLoopActive = false;
    if (dirty && hydrationDone) scheduleWrite();
  }
}

function scheduleWrite(): void {
  dirty = true;
  if (!hydrationDone) {
    void hydrateOnce();
    return;
  }
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void flushDeviceSeenStorage();
  }, WRITE_DEBOUNCE_MS);
}

/** Flushes any coalesced device-seen writes to disk immediately. */
export async function flushDeviceSeenStorage(): Promise<void> {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!hydrationDone) {
    await hydrateOnce();
  }
  if (!dirty) return writePromise;
  if (!writeLoopActive) {
    writeLoopActive = true;
    writePromise = runWriteLoop();
  }
  return writePromise;
}

export const flush = flushDeviceSeenStorage;

if (typeof AppState?.addEventListener === "function") {
  AppState.addEventListener("change", (nextState) => {
    if (nextState === "background" || nextState === "inactive") {
      void flushDeviceSeenStorage();
    }
  });
}

async function doHydrate(): Promise<void> {
  try {
    const file = new File(Paths.document, STORAGE_FILE);
    if (!file.exists) return;
    const loaded = decodeStringRecord(JSON.parse(await file.text()));
    let changed = false;
    for (const [key, value] of Object.entries(loaded)) {
      if (removedKeys.has(key)) continue;
      const existing = memoryRecord[key];
      if (existing === undefined) {
        memoryRecord[key] = value;
        changed = true;
      } else {
        const merged = mergeSeenLists(value, existing);
        if (merged !== existing) {
          memoryRecord[key] = merged;
          changed = true;
        }
      }
    }
    if (changed) baseStore.reload();
  } catch (error) {
    supportLog.add(
      "warn",
      "app",
      `device-seen-storage read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    hydrationDone = true;
    if (dirty) scheduleWrite();
  }
}

function hydrateOnce(): Promise<void> {
  hydrationPromise ??= doHydrate();
  return hydrationPromise;
}

const mobileFilePort: DeviceKeyValuePort = {
  getItem: (key) => memoryRecord[key] ?? null,
  setItem: (key, value) => {
    if (memoryRecord[key] === value) return;
    removedKeys.delete(key);
    memoryRecord[key] = value;
    scheduleWrite();
  },
  removeItem: (key) => {
    const hadKey = key in memoryRecord;
    removedKeys.add(key);
    if (!hadKey) return;
    delete memoryRecord[key];
    scheduleWrite();
  },
};

const baseStore: DeviceSeenStore = createDeviceSeenStore(mobileFilePort);

export const mobileDeviceSeenStore: DeviceSeenStore = {
  ...baseStore,
  subscribe(listener) {
    void hydrateOnce();
    return baseStore.subscribe(listener);
  },
};

const EMPTY_IDS: readonly string[] = [];

/** Subscribe to one seen/kept bucket for a server on this device. */
export function useDeviceSeenIds(bucket: DeviceSeenBucket, serverId: string | undefined): readonly string[] {
  const select = useCallback(
    () => (serverId ? mobileDeviceSeenStore.all(bucket, serverId) : EMPTY_IDS),
    [bucket, serverId],
  );
  return useSyncExternalStore(mobileDeviceSeenStore.subscribe, select);
}
