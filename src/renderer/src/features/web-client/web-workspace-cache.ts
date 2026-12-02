import type { ClientAgentSummary, ConversationPage, SidebarLayoutSnapshot } from "@openbot/contracts/ipc";
import { isClientAgentSummary, isSidebarLayoutSnapshot } from "@openbot/contracts/ipc";
import { guardedListDecoder } from "@openbot/contracts/ipc-decoding";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import type { RemoteTeamHost } from "@openbot/team-client/remote-directory";
import { readWorkspaceCache, writeWorkspaceCache } from "@openbot/team-client/workspace-cache";
import { decodeWebConversationPage } from "./web-runtime";
import { webWorkspaceCacheStorage as storage } from "./web-workspace-cache-storage";

export { clearWebWorkspaceCache } from "./web-workspace-cache-storage";

/** What the local copy of the workspace keeps: enough to draw the last screen while the host connects. */
export interface WebWorkspaceCopy {
  host: RemoteTeamHost;
  capabilities: string[];
  agents: ClientAgentSummary[];
  sidebarLayout: SidebarLayoutSnapshot;
  selectedId: string | null;
  page: ConversationPage | null;
}

const decodeAgents = guardedListDecoder(isClientAgentSummary, "agents");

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
    (value.hosted !== undefined && !isBoolean(value.hosted))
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
  };
}

/** The copy as stored, checked as the host's answers are: a copy that does not read is not shown. */
function decodeCopy(data: DynamicRecord): WebWorkspaceCopy {
  const capabilities = data.capabilities;
  if (!Array.isArray(capabilities) || !capabilities.every(isString)) throw new Error("The saved copy is invalid.");
  if (!isSidebarLayoutSnapshot(data.sidebarLayout)) throw new Error("The saved layout is invalid.");
  if (data.selectedId !== null && !isString(data.selectedId)) throw new Error("The saved chat is invalid.");
  return {
    host: decodeHost(data.host),
    capabilities,
    agents: decodeAgents(data.agents),
    sidebarLayout: data.sidebarLayout,
    selectedId: data.selectedId,
    page: data.page === null ? null : decodeWebConversationPage(data.page),
  };
}

export const readWebWorkspaceCopy = (accountId: string, hostId: string) =>
  readWorkspaceCache(storage, accountId, hostId, decodeCopy);

/** Keeps the copy; one too large for the storage keeps the roster and the layout without the chat. */
export const writeWebWorkspaceCopy = (accountId: string, hostId: string, copy: WebWorkspaceCopy) =>
  writeWorkspaceCache(storage, accountId, hostId, copy, (large) => ({ ...large, page: null }));
