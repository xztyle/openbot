import {
  type ChannelPage,
  type ChannelSummary,
  type ConversationPage,
  decodeChannelPage,
  decodeChannelSummaries,
  decodeWorkspaceSpaces,
  type SidebarLayoutSnapshot,
  type WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { remoteHostFingerprint } from "@openbot/team-client";
import type { RemoteTeamHost } from "@openbot/team-client/remote-directory";
import {
  clearWorkspaceCache,
  readWorkspaceCache,
  type WorkspaceCacheStorage,
  writeWorkspaceCache,
} from "@openbot/team-client/workspace-cache";
import { Directory, File, Paths } from "expo-file-system";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";
import { decodeConversationPage } from "@/features/workspace/model/conversation";
import {
  decodeAgentSummaries,
  decodeSidebarLayout,
  type RemoteAgent,
} from "@/features/workspace/model/workspace-records";

/**
 * The local copy of the server that the app opens at a start: its agents, its chat list and the
 * newest messages of the last chats. The phone shows it while it connects and replaces it with the
 * host's answers (`workspace-cache.ts` in `@openbot/team-client`). It is never a source of truth,
 * and nothing is sent from it.
 */
export interface MobileWorkspaceCopy {
  host: RemoteTeamHost;
  capabilities: string[];
  agents: RemoteAgent[];
  /** The agents that the host hides (`agent-hidden-v1`), or null on a host without the list. */
  hiddenAgentIds: string[] | null;
  sidebarLayout: SidebarLayoutSnapshot | null;
  channels: ChannelSummary[];
  spaces: WorkspaceSpaces | null;
  /** The reader's member id on the host (`GET /v1/me`), which says which channels the reader joined. */
  memberId?: string | null;
  /** The newest messages of the last agent chats, the open chat first. */
  pages: ConversationPage[];
  /** The newest messages of the last channels, the open channel first. */
  channelPages?: ChannelPage[];
}

export interface StoredMobileWorkspaceCopy {
  copy: MobileWorkspaceCopy;
  savedAt: number;
}

/** The chats that the copy keeps, and the messages of each. */
export const COPY_CHATS = 3;
export const COPY_CHAT_MESSAGES = 30;

/**
 * The cache folder of the app: the system does not back it up and can empty it when space is low.
 * Each copy is one file, named by its key.
 */
const FOLDER = "openbot-workspace-copy";

function folder(): Directory {
  return new Directory(Paths.cache, FOLDER);
}

function fileOf(key: string): File {
  return new File(folder(), encodeURIComponent(key));
}

/** Writes that have not reached the disk yet: a value, or null for a removal. Reads see them first. */
const pending = new Map<string, string | null>();
let writes: Promise<void> = Promise.resolve();

function persist(key: string): void {
  writes = writes.then(async () => {
    if (!pending.has(key)) return;
    const value = pending.get(key) ?? null;
    try {
      const target = fileOf(key);
      if (value === null) {
        if (target.exists) target.delete();
      } else {
        const directory = folder();
        if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
        // A full write first, then a move: a stop of the app keeps the old copy or the new one.
        const temporary = new File(directory, `${encodeURIComponent(key)}.tmp`);
        await temporary.write(value);
        await temporary.move(target, { overwrite: true });
      }
    } catch (error) {
      supportLog.add("warn", "app", `Workspace copy write failed: ${supportLogValue(error)}`);
    }
    if (pending.get(key) === value) pending.delete(key);
  });
}

/**
 * The storage of `workspace-cache.ts` on the phone. A read at the start of the app is synchronous,
 * so the first screen shows the copy. A write goes to the disk after the call returns.
 */
const storage: WorkspaceCacheStorage = {
  getItem: (key) => {
    if (pending.has(key)) return pending.get(key) ?? null;
    const file = fileOf(key);
    return file.exists ? file.textSync() : null;
  },
  setItem: (key, value) => {
    pending.set(key, value);
    persist(key);
  },
  removeItem: (key) => {
    pending.set(key, null);
    // Delete from disk synchronously so a sign-out or server switch leaves nothing behind even if
    // the OS terminates the app immediately after.
    try {
      const target = fileOf(key);
      if (target.exists) target.delete();
    } catch {
      // The queued persist call retries removal if the synchronous delete failed.
    }
    persist(key);
  },
  keys: () => {
    const directory = folder();
    const stored = directory.exists
      ? directory
          .list()
          .filter((item) => item instanceof File && !item.name.endsWith(".tmp"))
          .map((item) => decodeURIComponent(item.name))
      : [];
    return [...new Set([...stored, ...pending.keys()])];
  },
};

/** The account of a copy: the account server and the user, so a sign-in elsewhere has its own copy. */
export function workspaceCopyAccount(apiUrl: string, userId: string): string {
  return remoteHostFingerprint(JSON.stringify([new URL(apiUrl).origin, userId]));
}

function decodeHost(value: unknown): RemoteTeamHost {
  if (
    !isDynamicRecord(value) ||
    !isString(value.hostId) ||
    !isString(value.name) ||
    (value.logoKey !== null && !isString(value.logoKey)) ||
    !isString(value.devicePublicKey) ||
    !isString(value.membershipId) ||
    (value.role !== "owner" && value.role !== "admin" && value.role !== "member") ||
    (value.memberLimit !== undefined && !isNumber(value.memberLimit)) ||
    (value.hosted !== undefined && !isBoolean(value.hosted)) ||
    (value.hidden !== undefined && !isBoolean(value.hidden))
  )
    throw new Error("The saved server is invalid.");
  return {
    hostId: value.hostId,
    name: value.name,
    logoKey: value.logoKey,
    devicePublicKey: value.devicePublicKey,
    membershipId: value.membershipId,
    role: value.role,
    ...(value.memberLimit === undefined ? {} : { memberLimit: value.memberLimit }),
    ...(value.hosted === undefined ? {} : { hosted: value.hosted }),
    ...(value.hidden === true ? { hidden: true as const } : {}),
  };
}

function decodeIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(isString)) throw new Error("The saved list is invalid.");
  return value;
}

/** The value of `decode`, or `fallback` when the value does not read. */
function optional<T>(decode: () => T, fallback: T): T {
  try {
    return decode();
  } catch {
    return fallback;
  }
}

/**
 * The copy as stored, checked as the host's answers are. A copy whose server or agents do not read
 * is not shown. A list or a chat that does not read is left out.
 */
function decodeCopy(data: DynamicRecord): MobileWorkspaceCopy {
  const host = decodeHost(data.host);
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const channelPages = Array.isArray(data.channelPages) ? data.channelPages : [];
  return {
    host,
    capabilities: decodeIds(data.capabilities),
    agents: decodeAgentSummaries(data.agents),
    hiddenAgentIds: data.hiddenAgentIds === null ? null : decodeIds(data.hiddenAgentIds),
    sidebarLayout: optional(() => (data.sidebarLayout === null ? null : decodeSidebarLayout(data.sidebarLayout)), null),
    channels: optional(() => decodeChannelSummaries(data.channels), []),
    spaces: optional(() => (data.spaces === null ? null : decodeWorkspaceSpaces(data.spaces)), null),
    memberId: isString(data.memberId) ? data.memberId : null,
    pages: pages.flatMap((page) => optional(() => [decodeConversationPage(page)], [])),
    channelPages: channelPages.flatMap((page) => optional(() => [decodeChannelPage(page)], [])),
  };
}

/** The agent in the shape of the host's list, so the copy reads with the decoder of that list. */
function storedAgent(agent: RemoteAgent) {
  const { foreignProvider, ...rest } = agent;
  return { ...rest, provider: agent.provider ?? foreignProvider };
}

/**
 * The saved copy of this account with its save timestamp. With a `hostId`, only the copy of that
 * server; with null, the copy of any server.
 */
export function readMobileWorkspaceCopyWithMeta(
  accountId: string,
  hostId: string | null,
): StoredMobileWorkspaceCopy | null {
  try {
    const copy = readWorkspaceCache(storage, accountId, hostId, decodeCopy);
    if (!copy || (hostId !== null && copy.data.host.hostId !== hostId)) return null;
    return { copy: copy.data, savedAt: copy.savedAt };
  } catch (error) {
    supportLog.add("warn", "app", `Workspace copy read failed: ${supportLogValue(error)}`);
    return null;
  }
}

/**
 * The saved copy of this account. With a `hostId`, only the copy of that server; with null, the
 * copy of any server.
 */
export function readMobileWorkspaceCopy(accountId: string, hostId: string | null): MobileWorkspaceCopy | null {
  return readMobileWorkspaceCopyWithMeta(accountId, hostId)?.copy ?? null;
}

/** Keeps the copy. A copy too large for the storage keeps the lists without the chats. */
export function writeMobileWorkspaceCopy(accountId: string, copy: MobileWorkspaceCopy): void {
  const stored = { ...copy, agents: copy.agents.map(storedAgent) };
  writeWorkspaceCache(storage, accountId, copy.host.hostId, stored, (large) => ({
    ...large,
    pages: [],
    channelPages: [],
  }));
}

/** Removes the copy of one account, or of every account (a sign-out) when `accountId` is null. */
export function clearMobileWorkspaceCopy(accountId: string | null): void {
  clearWorkspaceCache(storage, accountId);
}
