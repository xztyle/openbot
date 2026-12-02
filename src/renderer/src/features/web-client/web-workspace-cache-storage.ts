import { clearWorkspaceCache, type WorkspaceCacheStorage } from "@openbot/team-client/workspace-cache";

/**
 * The browser's `localStorage` as the storage of the workspace copy (`web-workspace-cache.ts`). Apart
 * from it, so the sign-in code can remove the copies without the workspace code.
 */
export const webWorkspaceCacheStorage: WorkspaceCacheStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
  keys: () => Object.keys(window.localStorage),
};

/** Removes the copy of one account, or of every account at a sign-out. */
export const clearWebWorkspaceCache = (accountId: string | null) =>
  clearWorkspaceCache(webWorkspaceCacheStorage, accountId);
