import {
  decodeStorageHygieneSettings,
  decodeStorageHygieneState,
  type StorageHygieneApplyInput,
  type StorageHygieneSettings,
  type StorageHygieneState,
  type StorageHygieneStateInput,
} from "@openbot/contracts/ipc";
import { STORAGE_HYGIENE_ROUTES } from "@openbot/contracts/team-protocol/storage-hygiene-v1";
import type { TeamApiRequest } from "./team-api-requests";

/**
 * The storage hygiene calls of one server: the scan state, the cleanup and the automatic rules.
 * The desktop reaches them through main; web and mobile clients send the storage-hygiene-v1 routes.
 */
export interface StorageHygieneCalls {
  /** Null: the host has no storage hygiene routes. */
  getState(input: StorageHygieneStateInput): Promise<StorageHygieneState | null>;
  apply(input: StorageHygieneApplyInput): Promise<StorageHygieneState>;
  getSettings(): Promise<StorageHygieneSettings>;
  setSettings(settings: StorageHygieneSettings): Promise<StorageHygieneSettings>;
}

/** The routes of the connected host, for web and mobile clients. A host that is not connected rejects. */
export function hostStorageHygieneCalls(request: () => TeamApiRequest): StorageHygieneCalls {
  return {
    getState: async (input) => request()("POST", STORAGE_HYGIENE_ROUTES.state, decodeStorageHygieneState, { ...input }),
    apply: async (input) =>
      request()("POST", STORAGE_HYGIENE_ROUTES.apply, decodeStorageHygieneState, { itemIds: [...input.itemIds] }),
    getSettings: async () => request()("POST", STORAGE_HYGIENE_ROUTES.settings, decodeStorageHygieneSettings, {}),
    setSettings: async (settings) =>
      request()("POST", STORAGE_HYGIENE_ROUTES.settingsUpdate, decodeStorageHygieneSettings, { ...settings }),
  };
}
