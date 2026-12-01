import {
  createDeviceSeenStore,
  type DeviceKeyValuePort,
  type DeviceSeenBucket,
  type DeviceSeenStore,
} from "@openbot/team-client/device-storage-port";
import { File, Paths } from "expo-file-system";
import { useCallback, useSyncExternalStore } from "react";
import { supportLog } from "@/features/support/model/support-log";

const STORAGE_FILE = "openbot-device-seen-v1.json";

function decodeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") record[key] = entry;
  }
  return record;
}

const memoryRecord: Record<string, string> = {};
let writeChain: Promise<void> = Promise.resolve();
let hydrated = false;

function persistRecord(): void {
  const snapshot = JSON.stringify(memoryRecord);
  writeChain = writeChain
    .then(async () => {
      const tmp = new File(Paths.document, `${STORAGE_FILE}.tmp`);
      const target = new File(Paths.document, STORAGE_FILE);
      await tmp.write(snapshot);
      await tmp.move(target, { overwrite: true });
    })
    .catch((error: unknown) => {
      supportLog.add(
        "warn",
        "app",
        `device-seen-storage write failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

async function hydrateOnce(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  try {
    const file = new File(Paths.document, STORAGE_FILE);
    if (!file.exists) return;
    const loaded = decodeStringRecord(JSON.parse(await file.text()));
    let changed = false;
    for (const [key, value] of Object.entries(loaded)) {
      if (!(key in memoryRecord)) {
        memoryRecord[key] = value;
        changed = true;
      }
    }
    if (changed) baseStore.reload();
  } catch (error) {
    supportLog.add(
      "warn",
      "app",
      `device-seen-storage read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const mobileFilePort: DeviceKeyValuePort = {
  getItem: (key) => memoryRecord[key] ?? null,
  setItem: (key, value) => {
    memoryRecord[key] = value;
    persistRecord();
  },
  removeItem: (key) => {
    if (!(key in memoryRecord)) return;
    delete memoryRecord[key];
    persistRecord();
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
