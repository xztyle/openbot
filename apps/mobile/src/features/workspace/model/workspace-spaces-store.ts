import type { WorkspaceSpaceAction, WorkspaceSpaceActionResult, WorkspaceSpaces } from "@openbot/contracts/ipc";
import type { TeamChannelsApi } from "@openbot/team-client/team-api-requests";
import {
  createWorkspaceSpacesController,
  type FollowConversationTarget,
  type WorkspaceSpacesController,
  type WorkspaceSpacesSnapshot,
} from "@openbot/team-client/workspace-spaces-state";
import { currentText } from "@/shared/lib/text";

export type MobileSpacesChannelsApi = Pick<TeamChannelsApi, "workspaceSpaces" | "workspaceSpaceAction">;

export interface MobileSpacesStoreOptions {
  /** Bound `TeamChannelsApi` provider per server (reads live capabilities on each call). */
  channelsApi: (serverId: string) => MobileSpacesChannelsApi;
  /** Reads the saved space id for a server (typically from `MobileSidebarStore.get(serverId).prefs.space`). */
  getSavedSpaceId: (serverId: string) => string | undefined;
  /** Saves the selected space id for a server (typically via `MobileSidebarStore.setSpace(serverId, spaceId)`). */
  saveSpaceId: (serverId: string, spaceId: string) => void;
  /**
   * Optional subscription to external saved-space changes (e.g. `sidebarStore.subscribe(serverId, listener)`),
   * so `currentSpaceId` updates reactively when synced sidebar preferences arrive from the host.
   */
  subscribeSavedSpace?: (serverId: string, listener: () => void) => () => void;
  /** Optional readiness check per server; when it returns false, `load()` is a no-op. */
  isReady?: (serverId: string) => boolean;
  /** Optional localized label for the synthetic General space. */
  generalName?: () => string;
}

interface SpacesEntry {
  controller: WorkspaceSpacesController;
  unsubscribeController: () => void;
  unsubscribeSavedSpace: (() => void) | undefined;
}

/**
 * Manages one lazily created `WorkspaceSpacesController` per `serverId`,
 * exposing `useSyncExternalStore`-compatible snapshots and subscriptions.
 */
export class MobileSpacesStore {
  readonly #channelsApi: (serverId: string) => MobileSpacesChannelsApi;
  readonly #getSavedSpaceId: (serverId: string) => string | undefined;
  readonly #saveSpaceId: (serverId: string, spaceId: string) => void;
  readonly #subscribeSavedSpace: ((serverId: string, listener: () => void) => () => void) | undefined;
  readonly #isReady: ((serverId: string) => boolean) | undefined;
  readonly #generalName: () => string;
  readonly #entries = new Map<string, SpacesEntry>();
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #allListeners = new Set<() => void>();

  constructor(options: MobileSpacesStoreOptions) {
    this.#channelsApi = options.channelsApi;
    this.#getSavedSpaceId = options.getSavedSpaceId;
    this.#saveSpaceId = options.saveSpaceId;
    this.#subscribeSavedSpace = options.subscribeSavedSpace;
    this.#isReady = options.isReady;
    this.#generalName = options.generalName ?? (() => currentText().t("mobile.server.settings.general"));
  }

  #notify(serverId: string): void {
    const serverListeners = this.#listeners.get(serverId);
    if (serverListeners) {
      for (const listener of serverListeners) listener();
    }
    for (const listener of this.#allListeners) listener();
  }

  /** Lazily creates and returns the `WorkspaceSpacesController` for `serverId`. */
  controller(serverId: string): WorkspaceSpacesController {
    const existing = this.#entries.get(serverId);
    if (existing) return existing.controller;

    const controller = createWorkspaceSpacesController({
      read: () => this.#channelsApi(serverId).workspaceSpaces(),
      act: (action) => this.#channelsApi(serverId).workspaceSpaceAction(action),
      getSavedSpaceId: () => this.#getSavedSpaceId(serverId),
      saveSpaceId: (spaceId) => this.#saveSpaceId(serverId, spaceId),
      generalName: this.#generalName,
      ...(this.#isReady ? { isReady: () => this.#isReady?.(serverId) ?? true } : {}),
    });

    const unsubscribeController = controller.subscribe(() => {
      this.#notify(serverId);
    });
    const unsubscribeSavedSpace = this.#subscribeSavedSpace?.(serverId, () => {
      controller.syncSavedSpace();
    });

    this.#entries.set(serverId, { controller, unsubscribeController, unsubscribeSavedSpace });
    return controller;
  }

  /** Referentially stable snapshot for `useSyncExternalStore`. */
  get(serverId: string): WorkspaceSpacesSnapshot {
    return this.controller(serverId).snapshot();
  }

  /** Subscribes to spaces changes for one `serverId` (`useSyncExternalStore` compatible). */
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

  /** Subscribes to spaces changes across any server. */
  subscribeAll(listener: () => void): () => void {
    this.#allListeners.add(listener);
    return () => {
      this.#allListeners.delete(listener);
    };
  }

  load(serverId: string): Promise<void> {
    return this.controller(serverId).load();
  }

  /** Shows the spaces of the local copy until the host answers. */
  seed(serverId: string, data: WorkspaceSpaces): void {
    this.controller(serverId).seed(data);
  }

  applyHostEvent(serverId: string): Promise<void> {
    return this.controller(serverId).load();
  }

  selectSpace(serverId: string, spaceId: string): void {
    this.controller(serverId).selectSpace(spaceId);
  }

  followConversation(serverId: string, target: FollowConversationTarget): boolean {
    return this.controller(serverId).followConversation(target);
  }

  notePlacedChannel(serverId: string, channelId: string, spaceId: string): void {
    this.controller(serverId).notePlacedChannel(channelId, spaceId);
  }

  noteKnownIds(serverId: string, agentIds: readonly string[], channelIds: readonly string[]): void {
    this.controller(serverId).noteKnownIds(agentIds, channelIds);
  }

  act(serverId: string, action: WorkspaceSpaceAction): Promise<WorkspaceSpaceActionResult> {
    return this.controller(serverId).act(action);
  }

  reset(serverId: string): void {
    const entry = this.#entries.get(serverId);
    entry?.controller.reset();
  }

  remove(serverId: string): void {
    const entry = this.#entries.get(serverId);
    if (!entry) return;
    entry.unsubscribeController();
    entry.unsubscribeSavedSpace?.();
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
      entry.unsubscribeController();
      entry.unsubscribeSavedSpace?.();
    }
    this.#entries.clear();
    this.#listeners.clear();
    this.#allListeners.clear();
  }
}
