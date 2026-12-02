import { AVATAR_MIME_TYPES, avatarFileExtension, isAvatarMimeType } from "@openbot/contracts/avatar-images";
import { Directory, File, Paths } from "expo-file-system";

/**
 * The agent photos, kept on this phone between launches, so a photo shows without a request to the
 * host. The host gives each upload a new version `v` in the photo URL, so a saved file never becomes
 * stale. A file is at `<server>/<agent>/<v>.<extension>`. `Paths.cache` is `Library/Caches` on iOS,
 * and the system can delete it when the device is low on storage.
 */
const ROOT = "agent-avatars-v1";
const MAX_BYTES = 20 * 1024 * 1024;
const EVICT_IDLE_MS = 5_000;
const EVICT_WRITE_THRESHOLD = 25;
const SCAN_CHUNK_SIZE = 15;

const AVATAR_EXTENSIONS = new Set<string>(AVATAR_MIME_TYPES.map(avatarFileExtension));

const segment = (value: string) => value.replace(/[^A-Za-z0-9._-]/gu, "_").replace(/^\.+/u, "_");
const agentFolder = (serverId: string, agentId: string) =>
  new Directory(Paths.cache, ROOT, segment(serverId), segment(agentId));
const version = (avatarUrl: string): string | null => {
  try {
    return new URL(avatarUrl).searchParams.get("v");
  } catch {
    return null;
  }
};
const cacheKey = (serverId: string, agentId: string, v: string) =>
  `${segment(serverId)}/${segment(agentId)}/${segment(v)}`;

const yieldTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** In-memory index of cached avatar files so React render never performs synchronous FS stats. */
const avatarIndex = new Map<string, string | null>();
const createdFolders = new Set<string>();
const agentWriteChains = new Map<string, Promise<void>>();
const hydrationListeners = new Set<() => void>();
let indexHydrated = false;
let hydrationPromise: Promise<void> | null = null;
let hydrationScheduled = false;
let writeSequence = 0;
let writesSinceEvict = 0;
let evictTimer: ReturnType<typeof setTimeout> | null = null;
let evictRunning = false;

function indexKeyForFile(serverName: string, agentName: string, fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = fileName.slice(dot + 1);
  if (!AVATAR_EXTENSIONS.has(ext)) return null;
  return `${serverName}/${agentName}/${fileName.slice(0, dot)}`;
}

async function scanRootForIndex(): Promise<void> {
  try {
    const root = new Directory(Paths.cache, ROOT);
    if (!root.exists) return;
    let scannedFolders = 0;
    for (const serverEntry of root.list()) {
      if (!(serverEntry instanceof Directory)) continue;
      for (const agentEntry of serverEntry.list()) {
        if (!(agentEntry instanceof Directory)) continue;
        createdFolders.add(`${serverEntry.name}/${agentEntry.name}`);
        for (const item of agentEntry.list()) {
          if (item instanceof Directory) continue;
          const key = indexKeyForFile(serverEntry.name, agentEntry.name, item.name);
          if (key && !avatarIndex.has(key)) avatarIndex.set(key, item.uri);
        }
        scannedFolders += 1;
        if (scannedFolders % SCAN_CHUNK_SIZE === 0) await yieldTurn();
      }
    }
  } catch {
    // Missing or unreadable cache directories simply fall back to host loads.
  } finally {
    indexHydrated = true;
    const listeners = [...hydrationListeners];
    hydrationListeners.clear();
    for (const listener of listeners) listener();
  }
}

function ensureHydration(): Promise<void> {
  if (indexHydrated) return Promise.resolve();
  hydrationPromise ??= scanRootForIndex();
  return hydrationPromise;
}

function scheduleHydration(): void {
  if (indexHydrated || hydrationPromise || hydrationScheduled) return;
  hydrationScheduled = true;
  setTimeout(() => {
    hydrationScheduled = false;
    void ensureHydration();
  }, 0);
}

/** Whether the asynchronous cold-start avatar index scan has completed. */
export function isAvatarIndexHydrated(): boolean {
  return indexHydrated;
}

/** Subscribes to the one-time completion of the cold-start avatar index scan. */
export function subscribeAvatarIndexHydrated(listener: () => void): () => void {
  if (indexHydrated) return () => undefined;
  hydrationListeners.add(listener);
  scheduleHydration();
  return () => {
    hydrationListeners.delete(listener);
  };
}

/** Collects cached avatar files in yielded chunks and deletes the oldest when over `MAX_BYTES`. */
async function runEvictAsync(): Promise<void> {
  if (evictRunning) return;
  evictRunning = true;
  writesSinceEvict = 0;
  try {
    const root = new Directory(Paths.cache, ROOT);
    if (!root.exists) return;
    const entries: { file: File; key: string | null }[] = [];
    let scannedFolders = 0;
    for (const serverEntry of root.list()) {
      if (!(serverEntry instanceof Directory)) continue;
      for (const agentEntry of serverEntry.list()) {
        if (!(agentEntry instanceof Directory)) continue;
        for (const item of agentEntry.list()) {
          if (item instanceof Directory) continue;
          entries.push({ file: item, key: indexKeyForFile(serverEntry.name, agentEntry.name, item.name) });
        }
        scannedFolders += 1;
        if (scannedFolders % SCAN_CHUNK_SIZE === 0) await yieldTurn();
      }
    }
    let total = entries.reduce((sum, entry) => sum + entry.file.size, 0);
    if (total <= MAX_BYTES) return;
    entries.sort((a, b) => (a.file.modificationTime ?? 0) - (b.file.modificationTime ?? 0));
    for (const entry of entries) {
      if (total <= MAX_BYTES) return;
      total -= entry.file.size;
      try {
        entry.file.delete();
      } catch {
        // Ignore files already deleted by a concurrent save or the OS.
      }
      if (entry.key && avatarIndex.get(entry.key) === entry.file.uri) avatarIndex.delete(entry.key);
    }
  } catch {
    // Eviction retries on a later write batch.
  } finally {
    evictRunning = false;
    if (writesSinceEvict >= EVICT_WRITE_THRESHOLD) scheduleEvict();
  }
}

function scheduleEvict(): void {
  writesSinceEvict += 1;
  if (evictTimer !== null) {
    clearTimeout(evictTimer);
    evictTimer = null;
  }
  const delay = writesSinceEvict >= EVICT_WRITE_THRESHOLD ? 0 : EVICT_IDLE_MS;
  evictTimer = setTimeout(() => {
    evictTimer = null;
    void runEvictAsync();
  }, delay);
}

/**
 * The saved photo as a `file://` URI from the in-memory index, or `null` when not yet indexed.
 * Never performs synchronous filesystem I/O during React render.
 */
export function savedAgentAvatar(serverId: string, agentId: string, avatarUrl: string): string | null {
  const v = version(avatarUrl);
  if (!v) return null;
  if (!indexHydrated) scheduleHydration();
  return avatarIndex.get(cacheKey(serverId, agentId, v)) ?? null;
}

/** Awaits cold-start index hydration if needed, then returns the saved `file://` URI or `null`. */
export async function lookupSavedAgentAvatar(
  serverId: string,
  agentId: string,
  avatarUrl: string,
): Promise<string | null> {
  const v = version(avatarUrl);
  if (!v) return null;
  const immediate = avatarIndex.get(cacheKey(serverId, agentId, v));
  if (immediate !== undefined) return immediate;
  await ensureHydration();
  return avatarIndex.get(cacheKey(serverId, agentId, v)) ?? null;
}

/** Clears a stale in-memory index entry if the OS purged the cached file underneath `Paths.cache`. */
export function invalidateSavedAgentAvatar(serverId: string, agentId: string, avatarUrl: string): void {
  const v = version(avatarUrl);
  if (!v) return;
  avatarIndex.set(cacheKey(serverId, agentId, v), null);
}

async function persistAvatarAsync(
  serverId: string,
  agentId: string,
  v: string,
  extension: string,
  base64: string,
): Promise<void> {
  const folderKey = `${segment(serverId)}/${segment(agentId)}`;
  const key = cacheKey(serverId, agentId, v);
  const name = `${segment(v)}.${extension}`;
  const folder = agentFolder(serverId, agentId);
  const temporary = new File(folder, `${name}.${++writeSequence}.tmp`);
  try {
    if (!createdFolders.has(folderKey)) {
      folder.create({ intermediates: true, idempotent: true });
      createdFolders.add(folderKey);
    }
    await temporary.write(base64, { encoding: "base64" });
    const file = new File(folder, name);
    await temporary.move(file, { overwrite: true });
    const prefix = `${folderKey}/`;
    for (const existingKey of [...avatarIndex.keys()]) {
      if (existingKey.startsWith(prefix) && existingKey !== key) avatarIndex.delete(existingKey);
    }
    avatarIndex.set(key, file.uri);
    for (const entry of folder.list()) {
      if (entry.name !== name && !entry.name.endsWith(".tmp")) {
        try {
          entry.delete();
        } catch {
          // Ignore already removed files.
        }
      }
    }
    scheduleEvict();
  } catch {
    try {
      if (temporary.exists) temporary.delete();
    } catch {
      // Ignore cleanup errors.
    }
  }
}

/**
 * Persists a host photo asynchronously to disk and updates the in-memory index once written.
 * Returns the cached `file://` URI if already written, otherwise returns `dataUrl` immediately so
 * callers do not block the JS thread waiting on disk I/O.
 */
export function saveAgentAvatar(serverId: string, agentId: string, avatarUrl: string, dataUrl: string): string {
  const match = /^data:([a-z/]+);base64,(.+)$/u.exec(dataUrl);
  const v = version(avatarUrl);
  if (!v || !match?.[1] || !match[2] || !isAvatarMimeType(match[1])) return dataUrl;
  const key = cacheKey(serverId, agentId, v);
  const existing = avatarIndex.get(key);
  if (existing) return existing;
  const extension = avatarFileExtension(match[1]);
  const base64 = match[2];
  const folderKey = `${segment(serverId)}/${segment(agentId)}`;
  const previous = agentWriteChains.get(folderKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => persistAvatarAsync(serverId, agentId, v, extension, base64));
  agentWriteChains.set(folderKey, next);
  void next.finally(() => {
    if (agentWriteChains.get(folderKey) === next) agentWriteChains.delete(folderKey);
  });
  return dataUrl;
}

/** The photo as a data URL. The Live Activity writes the photo into the App Group from a data URL. */
export async function agentAvatarDataUrl(uri: string): Promise<string> {
  if (uri.startsWith("data:")) return uri;
  const file = new File(uri);
  const type = AVATAR_MIME_TYPES.find((candidate) => file.name.endsWith(`.${avatarFileExtension(candidate)}`));
  if (!type) throw new Error("The agent avatar has an unknown type.");
  return `data:${type};base64,${await file.base64()}`;
}

/** Deletes the photos of a server that this account no longer has. */
export function deleteServerAvatars(serverId: string): void {
  const serverPrefix = `${segment(serverId)}/`;
  for (const key of [...avatarIndex.keys()]) {
    if (key.startsWith(serverPrefix)) avatarIndex.delete(key);
  }
  for (const key of [...createdFolders]) {
    if (key.startsWith(serverPrefix)) createdFolders.delete(key);
  }
  try {
    const folder = new Directory(Paths.cache, ROOT, segment(serverId));
    if (folder.exists) folder.delete();
  } catch {
    // The size limit deletes them later.
  }
}

/** Deletes the photos of all servers, such as on sign out. */
export function deleteAgentAvatars(): void {
  avatarIndex.clear();
  createdFolders.clear();
  if (evictTimer !== null) {
    clearTimeout(evictTimer);
    evictTimer = null;
  }
  writesSinceEvict = 0;
  try {
    const root = new Directory(Paths.cache, ROOT);
    if (root.exists) root.delete();
  } catch {
    // The size limit deletes them later.
  }
}
