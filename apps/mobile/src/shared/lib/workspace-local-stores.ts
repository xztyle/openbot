import type { DeviceKeyValuePort } from "@openbot/team-client/device-storage-port";
import {
  createWorkspaceDraftsStore,
  DEFAULT_DRAFTS_STORAGE_KEY,
  type WorkspaceDraftEntry,
  type WorkspaceDraftsStore,
} from "@openbot/team-client/workspace-drafts-store";
import {
  createWorkspaceFrecencyStore,
  DEFAULT_FRECENCY_STORAGE_KEY,
  type WorkspaceFrecencyStore,
} from "@openbot/team-client/workspace-frecency";
import { File, Paths } from "expo-file-system";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { supportLog } from "@/features/support/model/support-log";

const STORAGE_FILE = "openbot-workspace-local-v1.json";
const WRITE_DEBOUNCE_MS = 400;

function decodeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") record[key] = entry;
  }
  return record;
}

/** Merges a disk value with an early pre-hydration memory write so cold-start writes do not drop saved data. */
function mergeHydratedValue(key: string, diskRaw: string, memoryRaw: string): string {
  try {
    if (key === DEFAULT_DRAFTS_STORAGE_KEY) {
      const diskItems = JSON.parse(diskRaw);
      const memoryItems = JSON.parse(memoryRaw);
      if (Array.isArray(diskItems) && Array.isArray(memoryItems)) {
        const byKey = new Map<string, unknown>();
        for (const item of diskItems) {
          if (item && typeof item === "object" && "key" in item && typeof item.key === "string") {
            byKey.set(item.key, item);
          }
        }
        for (const item of memoryItems) {
          if (item && typeof item === "object" && "key" in item && typeof item.key === "string") {
            byKey.set(item.key, item);
          }
        }
        return JSON.stringify([...byKey.values()]);
      }
    }
    if (key === DEFAULT_FRECENCY_STORAGE_KEY) {
      const diskRecord = JSON.parse(diskRaw);
      const memoryRecord = JSON.parse(memoryRaw);
      if (
        diskRecord &&
        typeof diskRecord === "object" &&
        !Array.isArray(diskRecord) &&
        memoryRecord &&
        typeof memoryRecord === "object" &&
        !Array.isArray(memoryRecord)
      ) {
        return JSON.stringify({ ...diskRecord, ...memoryRecord });
      }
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
      `workspace-local-stores write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    writeLoopActive = false;
    if (dirty && hydrationDone) scheduleWrite();
  }
}

function scheduleWrite(): void {
  dirty = true;
  if (!hydrationDone) {
    void hydrateWorkspaceLocalStores();
    return;
  }
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void flushWorkspaceLocalStores();
  }, WRITE_DEBOUNCE_MS);
}

/** Flushes any coalesced draft or frecency writes to disk immediately. */
export async function flushWorkspaceLocalStores(): Promise<void> {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!hydrationDone) {
    await hydrateWorkspaceLocalStores();
  }
  if (!dirty) return writePromise;
  if (!writeLoopActive) {
    writeLoopActive = true;
    writePromise = runWriteLoop();
  }
  return writePromise;
}

export const flush = flushWorkspaceLocalStores;

if (typeof AppState?.addEventListener === "function") {
  AppState.addEventListener("change", (nextState) => {
    if (nextState === "background" || nextState === "inactive") {
      void flushWorkspaceLocalStores();
    }
  });
}

const mobileWorkspaceFilePort: DeviceKeyValuePort = {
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

export const mobileWorkspaceDraftsStore: WorkspaceDraftsStore = createWorkspaceDraftsStore(mobileWorkspaceFilePort);
export const mobileWorkspaceFrecencyStore: WorkspaceFrecencyStore =
  createWorkspaceFrecencyStore(mobileWorkspaceFilePort);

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
        const merged = mergeHydratedValue(key, value, existing);
        if (merged !== existing) {
          memoryRecord[key] = merged;
          changed = true;
        }
      }
    }
    if (changed) {
      mobileWorkspaceDraftsStore.load();
      mobileWorkspaceFrecencyStore.load();
    }
  } catch (error) {
    supportLog.add(
      "warn",
      "app",
      `workspace-local-stores read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    hydrationDone = true;
    if (dirty) scheduleWrite();
  }
}

export function hydrateWorkspaceLocalStores(): Promise<void> {
  hydrationPromise ??= doHydrate();
  return hydrationPromise;
}

function sameDraftList(left: readonly WorkspaceDraftEntry[], right: readonly WorkspaceDraftEntry[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!a || !b || a.key !== b.key || a.text !== b.text || a.updatedAt !== b.updatedAt) return false;
  }
  return true;
}

export function useWorkspaceDrafts(serverId: string): WorkspaceDraftEntry[] {
  const [drafts, setDrafts] = useState<WorkspaceDraftEntry[]>(() => mobileWorkspaceDraftsStore.listByServer(serverId));

  useEffect(() => {
    const update = () => {
      const next = mobileWorkspaceDraftsStore.listByServer(serverId);
      setDrafts((current) => (sameDraftList(current, next) ? current : next));
    };
    void hydrateWorkspaceLocalStores().then(update);
    update();
    return mobileWorkspaceDraftsStore.subscribe(update);
  }, [serverId]);

  return drafts;
}
