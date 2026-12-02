import type { WorkspaceAgentNoise, WorkspaceNotifyLevel, WorkspaceSidebarPrefs } from "@openbot/contracts/ipc";
import type { DeviceKeyValuePort, DeviceSeenStore } from "@openbot/team-client/device-storage-port";
import { remoteHostFingerprint } from "@openbot/team-client/host-key-handover";
import type { TeamChannelsApi } from "@openbot/team-client/team-api-requests";
import {
  createWorkspaceSidebarController,
  type WorkspaceSidebarController,
  type WorkspaceSidebarSnapshot,
} from "@openbot/team-client/workspace-sidebar-state";
import { File, Paths } from "expo-file-system";
import { AppState } from "react-native";
import { supportLog } from "@/features/support/model/support-log";
import { mobileDeviceSeenStore } from "@/shared/lib/device-seen-storage";
import * as LockedKeychain from "@/shared/lib/locked-keychain";

const SIDEBAR_STORAGE_FILE = "openbot-workspace-sidebar-v1.json";
const WRITE_DEBOUNCE_MS = 400;

function decodeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") record[key] = entry;
  }
  return record;
}

const sidebarMemory: Record<string, string> = {};
const sidebarRemovedKeys = new Set<string>();
const legacyCheckedKeys = new Set<string>();
const pendingLegacyCleanup = new Set<string>();
const keyHydrationPromises = new Map<string, Promise<void>>();
let fileHydrationPromise: Promise<void> | null = null;
let fileHydrationDone = false;
let sidebarDirty = false;
let sidebarWriteTimer: ReturnType<typeof setTimeout> | null = null;
let sidebarWriteLoopActive = false;
let sidebarWritePromise: Promise<void> = Promise.resolve();

async function runSidebarWriteLoop(): Promise<void> {
  try {
    while (sidebarDirty) {
      sidebarDirty = false;
      const snapshot = JSON.stringify(sidebarMemory);
      const tmp = new File(Paths.document, `${SIDEBAR_STORAGE_FILE}.tmp`);
      const target = new File(Paths.document, SIDEBAR_STORAGE_FILE);
      await tmp.write(snapshot);
      await tmp.move(target, { overwrite: true });
      if (pendingLegacyCleanup.size > 0) {
        const toDelete = [...pendingLegacyCleanup];
        pendingLegacyCleanup.clear();
        for (const legacyKey of toDelete) {
          void LockedKeychain.deleteItemAsync(legacyKey).catch(() => undefined);
        }
      }
    }
  } catch (error: unknown) {
    supportLog.add(
      "warn",
      "app",
      `sidebar file write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    sidebarWriteLoopActive = false;
    if (sidebarDirty && fileHydrationDone) scheduleSidebarWrite();
  }
}

function scheduleSidebarWrite(): void {
  sidebarDirty = true;
  if (!fileHydrationDone) {
    void hydrateSidebarFileOnce();
    return;
  }
  if (sidebarWriteTimer !== null) clearTimeout(sidebarWriteTimer);
  sidebarWriteTimer = setTimeout(() => {
    sidebarWriteTimer = null;
    void flushSidebarStorage();
  }, WRITE_DEBOUNCE_MS);
}

/** Flushes any coalesced sidebar preference writes to `Paths.document` immediately. */
export async function flushSidebarStorage(): Promise<void> {
  if (sidebarWriteTimer !== null) {
    clearTimeout(sidebarWriteTimer);
    sidebarWriteTimer = null;
  }
  if (!fileHydrationDone) await hydrateSidebarFileOnce();
  if (!sidebarDirty) return sidebarWritePromise;
  if (!sidebarWriteLoopActive) {
    sidebarWriteLoopActive = true;
    sidebarWritePromise = runSidebarWriteLoop();
  }
  return sidebarWritePromise;
}

if (typeof AppState?.addEventListener === "function") {
  AppState.addEventListener("change", (nextState) => {
    if (nextState === "background" || nextState === "inactive") {
      void flushSidebarStorage();
    }
  });
}

/**
 * Reads the persisted sidebar file synchronously once at startup so the first cached frame renders
 * with the saved space, starred items, and section collapse state instead of jumping after load.
 */
function hydrateSidebarFileSync(): void {
  if (fileHydrationDone) return;
  try {
    const file = new File(Paths.document, SIDEBAR_STORAGE_FILE);
    if (file.exists) {
      const loaded = decodeStringRecord(JSON.parse(file.textSync()));
      for (const [key, value] of Object.entries(loaded)) {
        if (sidebarRemovedKeys.has(key) || key in sidebarMemory) continue;
        sidebarMemory[key] = value;
      }
    }
    fileHydrationDone = true;
    fileHydrationPromise = Promise.resolve();
  } catch {
    // Fall back to async hydration if synchronous disk access is unavailable.
  }
}

async function doHydrateSidebarFile(): Promise<void> {
  try {
    const file = new File(Paths.document, SIDEBAR_STORAGE_FILE);
    if (!file.exists) return;
    const loaded = decodeStringRecord(JSON.parse(await file.text()));
    for (const [key, value] of Object.entries(loaded)) {
      if (sidebarRemovedKeys.has(key) || key in sidebarMemory) continue;
      sidebarMemory[key] = value;
    }
  } catch (error: unknown) {
    supportLog.add(
      "warn",
      "app",
      `sidebar file read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    fileHydrationDone = true;
    if (sidebarDirty) scheduleSidebarWrite();
  }
}

function hydrateSidebarFileOnce(): Promise<void> {
  fileHydrationPromise ??= doHydrateSidebarFile();
  return fileHydrationPromise;
}

/**
 * Hydrates `Paths.document` sidebar storage and performs a one-time async fallback read from
 * legacy Keychain storage for `key` so existing user preferences migrate with zero data loss.
 */
function hydrateSidebarKey(key: string): Promise<void> {
  const existing = keyHydrationPromises.get(key);
  if (existing) return existing;
  const promise = (async () => {
    await hydrateSidebarFileOnce();
    if (key in sidebarMemory || sidebarRemovedKeys.has(key) || legacyCheckedKeys.has(key)) return;
    legacyCheckedKeys.add(key);
    try {
      const legacy = await LockedKeychain.getItemAsync(key);
      if (legacy !== null && !(key in sidebarMemory) && !sidebarRemovedKeys.has(key)) {
        sidebarMemory[key] = legacy;
        pendingLegacyCleanup.add(key);
        scheduleSidebarWrite();
      }
    } catch (error: unknown) {
      supportLog.add(
        "warn",
        "app",
        `sidebar legacy keychain migration read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })().finally(() => {
    if (keyHydrationPromises.get(key) === promise) keyHydrationPromises.delete(key);
  });
  keyHydrationPromises.set(key, promise);
  return promise;
}

const sidebarFilePort: DeviceKeyValuePort = {
  getItem(key) {
    return sidebarMemory[key] ?? null;
  },
  setItem(key, value) {
    if (sidebarMemory[key] === value) return;
    sidebarRemovedKeys.delete(key);
    sidebarMemory[key] = value;
    scheduleSidebarWrite();
  },
  removeItem(key) {
    const hadKey = key in sidebarMemory;
    sidebarRemovedKeys.add(key);
    pendingLegacyCleanup.delete(key);
    if (!hadKey) return;
    delete sidebarMemory[key];
    scheduleSidebarWrite();
  },
};

/**
 * Synchronous `DeviceKeyValuePort` backed by `LockedKeychain` with an in-memory read cache.
 * Retained for small legacy Keychain stores such as `LegacyDecisionAnswerStore`.
 */
export function createLockedKeychainPort(): DeviceKeyValuePort {
  const cache = new Map<string, string | null>();
  return {
    getItem(key) {
      if (cache.has(key)) return cache.get(key) ?? null;
      try {
        const value = LockedKeychain.getItem(key);
        cache.set(key, value);
        return value;
      } catch (error: unknown) {
        supportLog.add(
          "warn",
          "app",
          `sidebar keychain read failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
    },
    setItem(key, value) {
      cache.set(key, value);
      try {
        LockedKeychain.setItem(key, value);
      } catch (error: unknown) {
        supportLog.add(
          "warn",
          "app",
          `sidebar keychain write failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    removeItem(key) {
      cache.set(key, null);
      void LockedKeychain.deleteItemAsync(key).catch((error: unknown) => {
        supportLog.add(
          "warn",
          "app",
          `sidebar keychain delete failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
  };
}

export type MobileSidebarChannelsApi = Pick<TeamChannelsApi, "workspaceSidebar" | "setWorkspaceSidebar">;

export interface MobileSidebarStoreOptions {
  /** Bound `TeamChannelsApi` provider per server (reads live capabilities on each call). */
  channelsApi: (serverId: string) => MobileSidebarChannelsApi;
  /** Account scope used to namespace per-server cached sidebar preferences (e.g. `${apiUrl}|${userId}`). */
  accountScope: string;
  /** Optional readiness check per server; when it returns false, `readFromHost()` is a no-op. */
  isReady?: (serverId: string) => boolean;
  /** Optional local key-value storage port; defaults to async `Paths.document` file storage with legacy Keychain fallback. */
  storage?: DeviceKeyValuePort;
  /** Optional per-device seen-item store for one-time pin migration; defaults to `mobileDeviceSeenStore`. */
  seenStore?: DeviceSeenStore;
}

interface SidebarEntry {
  controller: WorkspaceSidebarController;
  unsubscribe: () => void;
  hadInitialLocalValue: boolean;
}

/**
 * Manages one lazily created `WorkspaceSidebarController` per `serverId`,
 * exposing `useSyncExternalStore`-compatible snapshots and subscriptions.
 */
export class MobileSidebarStore {
  readonly #channelsApi: (serverId: string) => MobileSidebarChannelsApi;
  readonly #isReady: ((serverId: string) => boolean) | undefined;
  readonly #scope: string;
  readonly #storage: DeviceKeyValuePort;
  readonly #usesFileStorage: boolean;
  readonly #seenStore: DeviceSeenStore;
  readonly #entries = new Map<string, SidebarEntry>();
  readonly #hydrations = new Map<string, Promise<void>>();
  readonly #locallyEdited = new Set<string>();
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #allListeners = new Set<() => void>();
  #disposed = false;

  constructor(options: MobileSidebarStoreOptions) {
    this.#channelsApi = options.channelsApi;
    this.#isReady = options.isReady;
    this.#scope = remoteHostFingerprint(options.accountScope);
    this.#usesFileStorage = options.storage === undefined;
    this.#storage = options.storage ?? sidebarFilePort;
    this.#seenStore = options.seenStore ?? mobileDeviceSeenStore;
    if (this.#usesFileStorage) {
      hydrateSidebarFileSync();
      if (!fileHydrationDone) void hydrateSidebarFileOnce();
    }
  }

  #storageKey(serverId: string): string {
    return `openbot.sidebar.v1.${this.#scope}.${remoteHostFingerprint(serverId)}`;
  }

  #notify(serverId: string): void {
    const serverListeners = this.#listeners.get(serverId);
    if (serverListeners) {
      for (const listener of serverListeners) listener();
    }
    for (const listener of this.#allListeners) listener();
  }

  #hydrateServer(serverId: string, entry: SidebarEntry): Promise<void> {
    if (!this.#usesFileStorage) return Promise.resolve();
    const existing = this.#hydrations.get(serverId);
    if (existing) return existing;
    const key = this.#storageKey(serverId);
    const promise = hydrateSidebarKey(key)
      .then(() => {
        if (this.#disposed || this.#entries.get(serverId) !== entry) return;
        if (
          !entry.hadInitialLocalValue &&
          this.#storage.getItem(key) !== null &&
          !this.#locallyEdited.has(serverId) &&
          entry.controller.home() === "pending"
        ) {
          entry.hadInitialLocalValue = true;
          entry.controller.reset();
        }
      })
      .finally(() => {
        if (this.#hydrations.get(serverId) === promise) this.#hydrations.delete(serverId);
      });
    this.#hydrations.set(serverId, promise);
    return promise;
  }

  /** Lazily creates and returns the `WorkspaceSidebarController` for `serverId`. */
  controller(serverId: string): WorkspaceSidebarController {
    const existing = this.#entries.get(serverId);
    if (existing) return existing.controller;

    const storageKey = this.#storageKey(serverId);
    const hadInitialLocalValue = this.#storage.getItem(storageKey) !== null;
    const controller = createWorkspaceSidebarController({
      storage: this.#storage,
      storageKey,
      read: () => this.#channelsApi(serverId).workspaceSidebar(),
      write: (prefs) => this.#channelsApi(serverId).setWorkspaceSidebar(prefs),
      ...(this.#isReady ? { isReady: () => this.#isReady?.(serverId) ?? true } : {}),
    });
    const unsubscribe = controller.subscribe(() => {
      this.#notify(serverId);
    });
    const entry: SidebarEntry = { controller, unsubscribe, hadInitialLocalValue };
    this.#entries.set(serverId, entry);
    if (this.#usesFileStorage && !hadInitialLocalValue) {
      void this.#hydrateServer(serverId, entry);
    }
    return controller;
  }

  /** Referentially stable snapshot for `useSyncExternalStore`. */
  get(serverId: string): WorkspaceSidebarSnapshot {
    return this.controller(serverId).snapshot();
  }

  /** Subscribes to sidebar changes for one `serverId` (`useSyncExternalStore` compatible). */
  subscribe(serverId: string, listener: () => void): () => void {
    this.controller(serverId);
    let set = this.#listeners.get(serverId);
    if (!set) {
      set = new Set();
      this.#listeners.set(serverId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.#listeners.delete(serverId);
    };
  }

  /** Subscribes to sidebar changes across any server. */
  subscribeAll(listener: () => void): () => void {
    this.#allListeners.add(listener);
    return () => {
      this.#allListeners.delete(listener);
    };
  }

  async readFromHost(serverId: string): Promise<void> {
    const controller = this.controller(serverId);
    const entry = this.#entries.get(serverId);
    if (entry && this.#usesFileStorage) {
      await this.#hydrateServer(serverId, entry);
    }
    if (this.#disposed || this.#entries.get(serverId)?.controller !== controller) return;
    return controller.readFromHost();
  }

  applyHostEvent(
    serverId: string,
    memberId: string | undefined,
    readerIds: ReadonlySet<string> | readonly string[],
  ): Promise<void> | void {
    return this.controller(serverId).applyHostEvent(memberId, readerIds);
  }

  save(serverId: string, updater: (prefs: WorkspaceSidebarPrefs) => WorkspaceSidebarPrefs): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).save(updater);
  }

  toggleCollapsed(serverId: string, sectionId: string, collapsed?: boolean): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).toggleCollapsed(sectionId, collapsed);
  }

  toggleStarred(serverId: string, conversationId: string, starred?: boolean): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).toggleStarred(conversationId, starred);
  }

  toggleMuted(serverId: string, conversationId: string, muted?: boolean): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).toggleMuted(conversationId, muted);
  }

  setNotifyLevel(serverId: string, conversationId: string, level: WorkspaceNotifyLevel | null): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).setNotifyLevel(conversationId, level);
  }

  setAgentNoise(serverId: string, agentId: string, noise: WorkspaceAgentNoise): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).setAgentNoise(agentId, noise);
  }

  closeDm(serverId: string, conversationId: string): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).closeDm(conversationId);
  }

  reopenDm(serverId: string, conversationId: string): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).reopenDm(conversationId);
  }

  setSpace(serverId: string, spaceId: string): void {
    this.#locallyEdited.add(serverId);
    this.controller(serverId).setSpace(spaceId);
  }

  /** One-time migration of legacy local agent and channel pins into synced `starred`. */
  migrateLocalPinsOnce(
    serverId: string,
    pinnedAgentIds: readonly string[],
    pinnedChannelIds: readonly string[],
  ): boolean {
    const migrated = this.controller(serverId).migrateLocalPinsOnce(
      this.#seenStore,
      serverId,
      pinnedAgentIds,
      pinnedChannelIds,
    );
    if (migrated) this.#locallyEdited.add(serverId);
    return migrated;
  }

  reset(serverId: string): void {
    this.#locallyEdited.delete(serverId);
    const entry = this.#entries.get(serverId);
    entry?.controller.reset();
  }

  remove(serverId: string): void {
    const entry = this.#entries.get(serverId);
    if (!entry) return;
    entry.unsubscribe();
    this.#entries.delete(serverId);
    this.#hydrations.delete(serverId);
    this.#locallyEdited.delete(serverId);
    this.#notify(serverId);
  }

  retainServers(ids: readonly string[]): void {
    const available = new Set(ids);
    for (const serverId of [...this.#entries.keys()]) {
      if (!available.has(serverId)) this.remove(serverId);
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const entry of this.#entries.values()) {
      entry.unsubscribe();
    }
    this.#entries.clear();
    this.#hydrations.clear();
    this.#locallyEdited.clear();
    this.#listeners.clear();
    this.#allListeners.clear();
  }
}
