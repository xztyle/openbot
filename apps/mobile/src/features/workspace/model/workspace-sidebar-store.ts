import type { WorkspaceAgentNoise, WorkspaceNotifyLevel, WorkspaceSidebarPrefs } from "@openbot/contracts/ipc";
import type { DeviceKeyValuePort, DeviceSeenStore } from "@openbot/team-client/device-storage-port";
import { remoteHostFingerprint } from "@openbot/team-client/host-key-handover";
import type { TeamChannelsApi } from "@openbot/team-client/team-api-requests";
import {
  createWorkspaceSidebarController,
  type WorkspaceSidebarController,
  type WorkspaceSidebarSnapshot,
} from "@openbot/team-client/workspace-sidebar-state";
import { supportLog } from "@/features/support/model/support-log";
import { mobileDeviceSeenStore } from "@/shared/lib/device-seen-storage";
import * as LockedKeychain from "@/shared/lib/locked-keychain";

/**
 * Synchronous `DeviceKeyValuePort` backed by `LockedKeychain` with an in-memory read cache.
 * Initial render reads cached sidebar prefs synchronously without repeating Keychain calls.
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
  /** Optional local key-value storage port; defaults to a cached `LockedKeychain` port. */
  storage?: DeviceKeyValuePort;
  /** Optional per-device seen-item store for one-time pin migration; defaults to `mobileDeviceSeenStore`. */
  seenStore?: DeviceSeenStore;
}

interface SidebarEntry {
  controller: WorkspaceSidebarController;
  unsubscribe: () => void;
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
  readonly #seenStore: DeviceSeenStore;
  readonly #entries = new Map<string, SidebarEntry>();
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #allListeners = new Set<() => void>();

  constructor(options: MobileSidebarStoreOptions) {
    this.#channelsApi = options.channelsApi;
    this.#isReady = options.isReady;
    this.#scope = remoteHostFingerprint(options.accountScope);
    this.#storage = options.storage ?? createLockedKeychainPort();
    this.#seenStore = options.seenStore ?? mobileDeviceSeenStore;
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

  /** Lazily creates and returns the `WorkspaceSidebarController` for `serverId`. */
  controller(serverId: string): WorkspaceSidebarController {
    const existing = this.#entries.get(serverId);
    if (existing) return existing.controller;

    const controller = createWorkspaceSidebarController({
      storage: this.#storage,
      storageKey: this.#storageKey(serverId),
      read: () => this.#channelsApi(serverId).workspaceSidebar(),
      write: (prefs) => this.#channelsApi(serverId).setWorkspaceSidebar(prefs),
      ...(this.#isReady ? { isReady: () => this.#isReady?.(serverId) ?? true } : {}),
    });
    const unsubscribe = controller.subscribe(() => {
      this.#notify(serverId);
    });
    this.#entries.set(serverId, { controller, unsubscribe });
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

  readFromHost(serverId: string): Promise<void> {
    return this.controller(serverId).readFromHost();
  }

  applyHostEvent(
    serverId: string,
    memberId: string | undefined,
    readerIds: ReadonlySet<string> | readonly string[],
  ): Promise<void> | void {
    return this.controller(serverId).applyHostEvent(memberId, readerIds);
  }

  save(serverId: string, updater: (prefs: WorkspaceSidebarPrefs) => WorkspaceSidebarPrefs): void {
    this.controller(serverId).save(updater);
  }

  toggleCollapsed(serverId: string, sectionId: string, collapsed?: boolean): void {
    this.controller(serverId).toggleCollapsed(sectionId, collapsed);
  }

  toggleStarred(serverId: string, conversationId: string, starred?: boolean): void {
    this.controller(serverId).toggleStarred(conversationId, starred);
  }

  toggleMuted(serverId: string, conversationId: string, muted?: boolean): void {
    this.controller(serverId).toggleMuted(conversationId, muted);
  }

  setNotifyLevel(serverId: string, conversationId: string, level: WorkspaceNotifyLevel | null): void {
    this.controller(serverId).setNotifyLevel(conversationId, level);
  }

  setAgentNoise(serverId: string, agentId: string, noise: WorkspaceAgentNoise): void {
    this.controller(serverId).setAgentNoise(agentId, noise);
  }

  closeDm(serverId: string, conversationId: string): void {
    this.controller(serverId).closeDm(conversationId);
  }

  reopenDm(serverId: string, conversationId: string): void {
    this.controller(serverId).reopenDm(conversationId);
  }

  setSpace(serverId: string, spaceId: string): void {
    this.controller(serverId).setSpace(spaceId);
  }

  /** One-time migration of legacy local agent and channel pins into synced `starred`. */
  migrateLocalPinsOnce(
    serverId: string,
    pinnedAgentIds: readonly string[],
    pinnedChannelIds: readonly string[],
  ): boolean {
    return this.controller(serverId).migrateLocalPinsOnce(this.#seenStore, serverId, pinnedAgentIds, pinnedChannelIds);
  }

  reset(serverId: string): void {
    const entry = this.#entries.get(serverId);
    entry?.controller.reset();
  }

  remove(serverId: string): void {
    const entry = this.#entries.get(serverId);
    if (!entry) return;
    entry.unsubscribe();
    this.#entries.delete(serverId);
    this.#notify(serverId);
  }

  retainServers(ids: readonly string[]): void {
    const available = new Set(ids);
    for (const serverId of [...this.#entries.keys()]) {
      if (!available.has(serverId)) this.remove(serverId);
    }
  }

  dispose(): void {
    for (const entry of this.#entries.values()) {
      entry.unsubscribe();
    }
    this.#entries.clear();
    this.#listeners.clear();
    this.#allListeners.clear();
  }
}
