import type { DeviceKeyValuePort } from "@openbot/team-client/device-storage-port";
import {
  createWorkspaceDraftsStore,
  type WorkspaceDraftEntry,
  type WorkspaceDraftsStore,
} from "@openbot/team-client/workspace-drafts-store";
import { createWorkspaceFrecencyStore, type WorkspaceFrecencyStore } from "@openbot/team-client/workspace-frecency";
import { File, Paths } from "expo-file-system";
import { useEffect, useState } from "react";
import { supportLog } from "@/features/support/model/support-log";

const STORAGE_FILE = "openbot-workspace-local-v1.json";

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
        `workspace-local-stores write failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

const mobileWorkspaceFilePort: DeviceKeyValuePort = {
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

export const mobileWorkspaceDraftsStore: WorkspaceDraftsStore = createWorkspaceDraftsStore(mobileWorkspaceFilePort);
export const mobileWorkspaceFrecencyStore: WorkspaceFrecencyStore =
  createWorkspaceFrecencyStore(mobileWorkspaceFilePort);

export async function hydrateWorkspaceLocalStores(): Promise<void> {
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
  }
}

export function useWorkspaceDrafts(serverId: string): WorkspaceDraftEntry[] {
  const [drafts, setDrafts] = useState<WorkspaceDraftEntry[]>(() => mobileWorkspaceDraftsStore.listByServer(serverId));

  useEffect(() => {
    void hydrateWorkspaceLocalStores().then(() => {
      setDrafts(mobileWorkspaceDraftsStore.listByServer(serverId));
    });
    setDrafts(mobileWorkspaceDraftsStore.listByServer(serverId));
    return mobileWorkspaceDraftsStore.subscribe(() => {
      setDrafts(mobileWorkspaceDraftsStore.listByServer(serverId));
    });
  }, [serverId]);

  return drafts;
}
