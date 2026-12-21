// Framework-free `TeamApiRequest` clients for host features shared across web, desktop, and mobile.

import {
  type AgentBackupModelSettings,
  type AgentHostSettings,
  type AgentTaskLimitSettings,
  type ClientAgentSummary,
  type CreateAgentInput,
  decodeAgentBackupModelSettings,
  decodeAgentHostSettings,
  decodeAgentTaskLimitSettings,
  decodeCreatedSpaceAgent,
  decodeFileReferenceTarget,
  decodeHostTurnLimits,
  decodeWorkspaceDirectory,
  decodeWorkspaceSettings,
  type FileReferenceTarget,
  type HostTurnLimits,
  type HostTurnLimitsInput,
  isClientAgentSummary,
  type OpenFileReferenceInput,
  type UpdateAgentBackupModelsInput,
  type UpdateAgentHostSettingsInput,
  type UpdateAgentTaskLimitInput,
  type WorkspaceDirectory,
  type WorkspaceSettings,
} from "@openbot/contracts/ipc";
import { guardedListDecoder, requiredString } from "@openbot/contracts/ipc-decoding";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_BACKUP_MODELS_ROUTES } from "@openbot/contracts/team-protocol/agent-backup-models-v1";
import { AGENT_HOST_SETTINGS_ROUTES } from "@openbot/contracts/team-protocol/agent-host-settings-v1";
import {
  AGENT_MAIL_READ_ROUTES,
  type AgentMailReadList,
  type AgentMailReadOpen,
  decodeAgentMailReadList,
  decodeAgentMailReadOpen,
} from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import {
  AGENT_MAILBOXES_ROUTES,
  type AgentMailboxesState,
  type AgentMailboxInput,
  decodeAgentMailboxesState,
  decodeAgentMailSecret,
} from "@openbot/contracts/team-protocol/agent-mailboxes-v1";
import { AGENT_TASK_LIMIT_ROUTES } from "@openbot/contracts/team-protocol/agent-task-limit-v1";
import {
  type AttachmentRenditionKind,
  attachmentRenditionRoute,
} from "@openbot/contracts/team-protocol/attachment-renditions-v1";
import {
  BROWSER_PAGE_STATE_ROUTES,
  type BrowserPageStateSnapshot,
  decodeBrowserPageStateSnapshot,
} from "@openbot/contracts/team-protocol/browser-page-state-v1";
import {
  BROWSER_USER_CONTROL_ROUTES,
  type BrowserUserControlSnapshot,
  decodeBrowserUserControlSnapshot,
} from "@openbot/contracts/team-protocol/browser-user-control-v1";
import {
  CONNECTOR_ACCESS_ROUTES,
  type ConnectorAccessState,
  type ConnectorInboxScheme,
  type CreatedConnectorToken,
  decodeConnectorAccessState,
  decodeCreatedConnectorToken,
} from "@openbot/contracts/team-protocol/connector-access-v1";
import { FILE_REFERENCES_ROUTES } from "@openbot/contracts/team-protocol/file-references-v1";
import {
  decodeHostBackupsOverview,
  decodeHostRestoreCheck,
  decodeHostRestoreStarted,
  HOST_BACKUPS_ROUTES,
  type HostBackupsOverview,
  type HostRestoreCheck,
} from "@openbot/contracts/team-protocol/host-backups-v1";
import {
  type CloudBrowseResult,
  type CloudConnectInput,
  type CloudConnectResult,
  type CloudFolderList,
  type CloudGroup,
  type CloudPlan,
  type CloudSnapshotsResult,
  decodeCloudApplyStarted,
  decodeCloudBrowseResult,
  decodeCloudConnectResult,
  decodeCloudFolderList,
  decodeCloudRestorePrepared,
  decodeCloudSnapshotsResult,
  decodeHostCloudBackupsOverview,
  HOST_CLOUD_BACKUPS_ROUTES,
  type HostCloudBackupsOverview,
} from "@openbot/contracts/team-protocol/host-cloud-backups-v1";
import { HOST_TURN_LIMITS_ROUTES } from "@openbot/contracts/team-protocol/host-turn-limits-v1";
import {
  decodeMcpChatSnapshot,
  MCP_CHAT_ROUTES,
  type McpChatGrant,
  type McpChatSnapshot,
  type McpChatTarget,
} from "@openbot/contracts/team-protocol/mcp-chat-v1";
import {
  decodeNotificationModesSettings,
  decodePushWardTestResult,
  NOTIFICATION_MODES_ROUTES,
  type NotificationModesSettings,
  type PushWardTestResult,
  type UpdateNotificationModesInput,
} from "@openbot/contracts/team-protocol/notification-modes-v1";
import {
  decodeOwnerAwayState,
  OWNER_AWAY_ROUTES,
  type OwnerAwaySettings,
  type OwnerAwayState,
  type OwnerHeldAnswer,
} from "@openbot/contracts/team-protocol/owner-away-v1";
import {
  decodeTeamProtocolV2Json,
  TEAM_PROTOCOL_V2_MAX_FILE_BYTES,
  type TeamProtocolV2Json,
} from "@openbot/contracts/team-protocol/v2";
import { WORKSPACE_DIRECTORY_ROUTES } from "@openbot/contracts/team-protocol/workspace-directory-v1";
import { WORKSPACE_SPACES_ROUTES } from "@openbot/contracts/team-protocol/workspace-spaces-v1";
import { WORKSPACE_ROUTES } from "@openbot/contracts/team-protocol/workspace-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiRequest } from "./team-api-requests";

/** A plain JSON copy of a request body so absent optional fields drop out. */
function plain(value: unknown): TeamProtocolV2Json {
  return decodeTeamProtocolV2Json(JSON.parse(JSON.stringify(value)));
}

/** The `agent-mailboxes-v1` calls of one host. */
export interface HostMailboxesCalls {
  state(): Promise<AgentMailboxesState>;
  save(input: AgentMailboxInput): Promise<AgentMailboxesState>;
  remove(id: string): Promise<AgentMailboxesState>;
  setWorker(workerUrl: string): Promise<AgentMailboxesState>;
  newSecret(): Promise<{ state: AgentMailboxesState; secret: string }>;
}

export function hostMailboxesCalls(request: () => TeamApiRequest): HostMailboxesCalls {
  return {
    state: () => request()("POST", AGENT_MAILBOXES_ROUTES.state, decodeAgentMailboxesState, {}),
    save: ({ id, address, agentId, mode, displayName, ownerApprovesEverySend }) =>
      request()("POST", AGENT_MAILBOXES_ROUTES.save, decodeAgentMailboxesState, {
        address,
        agentId,
        mode,
        ...(id ? { id } : {}),
        ...(displayName ? { displayName } : {}),
        ...(ownerApprovesEverySend === undefined ? {} : { ownerApprovesEverySend }),
      }),
    remove: (id) => request()("POST", AGENT_MAILBOXES_ROUTES.remove, decodeAgentMailboxesState, { id }),
    setWorker: (workerUrl) =>
      request()("POST", AGENT_MAILBOXES_ROUTES.worker, decodeAgentMailboxesState, { workerUrl }),
    newSecret: () => request()("POST", AGENT_MAILBOXES_ROUTES.secret, decodeAgentMailSecret, {}),
  };
}

/** The `agent-mail-read-v1` calls of one host: a read-only look at the agents' mail threads. */
export interface HostMailReadCalls {
  list(input: { mailboxId: string; query?: string; limit?: number }): Promise<AgentMailReadList>;
  read(threadId: string): Promise<AgentMailReadOpen>;
}

export function hostMailReadCalls(request: () => TeamApiRequest): HostMailReadCalls {
  return {
    list: ({ mailboxId, query, limit }) =>
      request()("POST", AGENT_MAIL_READ_ROUTES.list, decodeAgentMailReadList, {
        mailboxId,
        ...(query ? { query } : {}),
        ...(limit ? { limit } : {}),
      }),
    read: (threadId) => request()("POST", AGENT_MAIL_READ_ROUTES.read, decodeAgentMailReadOpen, { threadId }),
  };
}

export interface ConnectorInboxSenderInput {
  routeId: string;
  scheme: ConnectorInboxScheme;
  secret?: string;
}

/** The `connector-access-v1` calls of one host. */
export interface HostConnectorAccessCalls {
  state(): Promise<ConnectorAccessState>;
  createToken(label: string): Promise<CreatedConnectorToken>;
  revokeToken(id: string): Promise<ConnectorAccessState>;
  setSender(input: ConnectorInboxSenderInput): Promise<ConnectorAccessState>;
}

export function hostConnectorAccessCalls(request: () => TeamApiRequest): HostConnectorAccessCalls {
  return {
    state: () => request()("POST", CONNECTOR_ACCESS_ROUTES.state, decodeConnectorAccessState, {}),
    createToken: (label) =>
      request()("POST", CONNECTOR_ACCESS_ROUTES.createToken, decodeCreatedConnectorToken, { label }),
    revokeToken: (id) => request()("POST", CONNECTOR_ACCESS_ROUTES.revokeToken, decodeConnectorAccessState, { id }),
    setSender: ({ routeId, scheme, secret }) =>
      request()("POST", CONNECTOR_ACCESS_ROUTES.inbox, decodeConnectorAccessState, {
        routeId,
        scheme,
        ...(secret ? { secret } : {}),
      }),
  };
}

/** The `notification-modes` calls of one host (`fork-host-v1`). */
export interface HostNotificationModesCalls {
  getNotificationModes(): Promise<NotificationModesSettings>;
  setNotificationModes(input: UpdateNotificationModesInput): Promise<NotificationModesSettings>;
  testPushward(): Promise<PushWardTestResult>;
}

export function hostNotificationModesCalls(request: () => TeamApiRequest): HostNotificationModesCalls {
  return {
    getNotificationModes: () => request()("POST", NOTIFICATION_MODES_ROUTES.get, decodeNotificationModesSettings, {}),
    setNotificationModes: (input) =>
      request()("POST", NOTIFICATION_MODES_ROUTES.update, decodeNotificationModesSettings, plain(input)),
    testPushward: () => request()("POST", NOTIFICATION_MODES_ROUTES.testPushward, decodePushWardTestResult, {}),
  };
}

/** The `owner-away-v1` calls of one host. */
export interface HostOwnerAwayCalls {
  state(): Promise<OwnerAwayState>;
  active(): Promise<OwnerAwayState>;
  setFocus(until: number | null): Promise<OwnerAwayState>;
  saveSettings(settings: OwnerAwaySettings): Promise<OwnerAwayState>;
  answer(answer: OwnerHeldAnswer): Promise<OwnerAwayState>;
}

export function hostOwnerAwayCalls(request: () => TeamApiRequest): HostOwnerAwayCalls {
  return {
    state: () => request()("POST", OWNER_AWAY_ROUTES.state, decodeOwnerAwayState, {}),
    active: () => request()("POST", OWNER_AWAY_ROUTES.active, decodeOwnerAwayState, {}),
    setFocus: (until) => request()("POST", OWNER_AWAY_ROUTES.focus, decodeOwnerAwayState, { until }),
    saveSettings: (settings) =>
      request()("POST", OWNER_AWAY_ROUTES.settings, decodeOwnerAwayState, {
        settings: {
          quietHours: { ...settings.quietHours },
          urgentMoneyUsd: settings.urgentMoneyUsd,
          heldDeliverAt: settings.heldDeliverAt,
        },
      }),
    answer: (answer) =>
      request()("POST", OWNER_AWAY_ROUTES.answer, decodeOwnerAwayState, {
        id: answer.id,
        ...(answer.choice === undefined ? {} : { choice: answer.choice }),
        ...(answer.text === undefined ? {} : { text: answer.text }),
        ...(answer.decision === undefined ? {} : { decision: answer.decision }),
      }),
  };
}

/** The request body of `WORKSPACE_ROUTES.settingsUpdate`: only known wire fields. */
export function workspaceSettingsBody(settings: WorkspaceSettings): TeamProtocolV2Json {
  return {
    gate: {
      provider: settings.gate.provider,
      model: settings.gate.model,
      ...(settings.gate.effort === undefined ? {} : { effort: settings.gate.effort }),
      timeoutMs: settings.gate.timeoutMs,
    },
    defaults: {
      agentAnswerMode: settings.defaults.agentAnswerMode,
      ...(settings.defaults.agents === undefined
        ? {}
        : {
            agents: Object.fromEntries(
              Object.entries(settings.defaults.agents).map(([agentId, entry]) => [
                agentId,
                {
                  ...(entry.answerMode === undefined ? {} : { answerMode: entry.answerMode }),
                  ...(entry.focus === undefined ? {} : { focus: entry.focus }),
                  ...(entry.shareMainChat === undefined ? {} : { shareMainChat: entry.shareMainChat }),
                },
              ]),
            ),
          }),
    },
    ...(settings.handsOffChannelIds === undefined ? {} : { handsOffChannelIds: [...settings.handsOffChannelIds] }),
    ...(settings.learning === undefined ? {} : { learning: { ...settings.learning } }),
    ...(settings.appearance === undefined ? {} : { appearance: { ...settings.appearance } }),
    ...(settings.condense === undefined ? {} : { condense: { ...settings.condense } }),
    ...(settings.motionEvents === undefined
      ? {}
      : {
          motionEvents: {
            enabled: settings.motionEvents.enabled,
            warnHours: [...settings.motionEvents.warnHours],
            overdueToManager: settings.motionEvents.overdueToManager,
            waitingToNeedsYou: settings.motionEvents.waitingToNeedsYou,
            quietHours: { ...settings.motionEvents.quietHours },
            burstMinutes: settings.motionEvents.burstMinutes,
          },
        }),
  };
}

/** The workspace settings calls of one host (`WORKSPACE_ROUTES.settings` / `settingsUpdate`). */
export interface HostWorkspaceSettingsCalls {
  getWorkspaceSettings(): Promise<WorkspaceSettings>;
  setWorkspaceSettings(settings: WorkspaceSettings): Promise<WorkspaceSettings>;
}

export function hostWorkspaceSettingsCalls(request: () => TeamApiRequest): HostWorkspaceSettingsCalls {
  return {
    getWorkspaceSettings: () => request()("POST", WORKSPACE_ROUTES.settings, decodeWorkspaceSettings, {}),
    setWorkspaceSettings: (settings) =>
      request()("POST", WORKSPACE_ROUTES.settingsUpdate, decodeWorkspaceSettings, workspaceSettingsBody(settings)),
  };
}

/** The `mcp-chat-v1` calls of one host. */
export interface HostMcpChatCalls {
  get(target: McpChatTarget): Promise<McpChatSnapshot>;
  save(target: McpChatTarget, grants: readonly McpChatGrant[]): Promise<McpChatSnapshot>;
}

export function hostMcpChatCalls(request: () => TeamApiRequest): HostMcpChatCalls {
  return {
    get: (target) => request()("POST", MCP_CHAT_ROUTES.get, decodeMcpChatSnapshot, { target: { ...target } }),
    save: (target, grants) =>
      request()("POST", MCP_CHAT_ROUTES.save, decodeMcpChatSnapshot, {
        target: { ...target },
        grants: grants.map((grant) => ({ ...grant })),
      }),
  };
}

/** The `host-backups-v1` calls of one host. */
export interface HostBackupsCalls {
  overview(): Promise<HostBackupsOverview>;
  create(): Promise<HostBackupsOverview>;
  check(id: string, spaces: boolean): Promise<HostRestoreCheck>;
  restore(id: string, confirm: string, spaces: boolean): Promise<{ started: boolean }>;
}

export function hostBackupsCalls(request: () => TeamApiRequest): HostBackupsCalls {
  return {
    overview: () => request()("POST", HOST_BACKUPS_ROUTES.overview, decodeHostBackupsOverview, {}),
    create: () => request()("POST", HOST_BACKUPS_ROUTES.create, decodeHostBackupsOverview, {}),
    check: (id, spaces) => request()("POST", HOST_BACKUPS_ROUTES.check, decodeHostRestoreCheck, { id, spaces }),
    restore: (id, confirm, spaces) =>
      request()("POST", HOST_BACKUPS_ROUTES.restore, decodeHostRestoreStarted, { id, confirm, spaces }),
  };
}

/** The `host-cloud-backups-v1` calls of one host. */
export interface HostCloudBackupsCalls {
  overview(): Promise<HostCloudBackupsOverview>;
  connect(input: CloudConnectInput): Promise<CloudConnectResult>;
  disconnect(id: string): Promise<HostCloudBackupsOverview>;
  savePlan(plan: CloudPlan): Promise<HostCloudBackupsOverview>;
  passwordSaved(): Promise<HostCloudBackupsOverview>;
  run(kind: "backup" | "test"): Promise<HostCloudBackupsOverview>;
  snapshots(): Promise<CloudSnapshotsResult>;
  restore(
    snapshot: string,
    pick?: { groups?: readonly CloudGroup[]; paths?: readonly string[] },
  ): Promise<HostCloudBackupsOverview>;
  prepareRestore(restore: string): Promise<{ backupId: string }>;
  folders(path: string, create?: boolean): Promise<CloudFolderList>;
  changeFolder(folder: string, mode: "move" | "use", repositoryPassword?: string): Promise<CloudConnectResult>;
  browse(snapshot: string, path: string): Promise<CloudBrowseResult>;
  apply(restore: string): Promise<{ started: boolean; backupId: string }>;
}

export function hostCloudBackupsCalls(request: () => TeamApiRequest): HostCloudBackupsCalls {
  return {
    overview: () => request()("POST", HOST_CLOUD_BACKUPS_ROUTES.overview, decodeHostCloudBackupsOverview, {}),
    connect: (input) => request()("POST", HOST_CLOUD_BACKUPS_ROUTES.connect, decodeCloudConnectResult, plain(input)),
    disconnect: (id) => request()("POST", HOST_CLOUD_BACKUPS_ROUTES.disconnect, decodeHostCloudBackupsOverview, { id }),
    savePlan: (plan) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.plan, decodeHostCloudBackupsOverview, {
        plan: {
          enabled: plan.enabled,
          interval: plan.interval,
          dailyTime: plan.dailyTime,
          timezone: plan.timezone,
          groups: { ...plan.groups },
          retention: { ...plan.retention },
          largeFileMb: plan.largeFileMb,
        },
      }),
    passwordSaved: () => request()("POST", HOST_CLOUD_BACKUPS_ROUTES.passwordSaved, decodeHostCloudBackupsOverview, {}),
    run: (kind) => request()("POST", HOST_CLOUD_BACKUPS_ROUTES.run, decodeHostCloudBackupsOverview, { kind }),
    snapshots: () => request()("POST", HOST_CLOUD_BACKUPS_ROUTES.snapshots, decodeCloudSnapshotsResult, {}),
    restore: (snapshot, pick) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.restore, decodeHostCloudBackupsOverview, {
        snapshot,
        confirm: snapshot,
        ...(pick?.groups?.length ? { groups: [...pick.groups] } : {}),
        ...(pick?.paths?.length ? { paths: [...pick.paths] } : {}),
      }),
    prepareRestore: (restore) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.restorePrepare, decodeCloudRestorePrepared, { restore }),
    folders: (path, create) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.folders, decodeCloudFolderList, {
        path,
        ...(create === undefined ? {} : { create }),
      }),
    changeFolder: (folder, mode, repositoryPassword) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.changeFolder, decodeCloudConnectResult, {
        folder,
        mode,
        ...(repositoryPassword ? { repositoryPassword } : {}),
      }),
    browse: (snapshot, path) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.browse, decodeCloudBrowseResult, { snapshot, path }),
    apply: (restore) =>
      request()("POST", HOST_CLOUD_BACKUPS_ROUTES.apply, decodeCloudApplyStarted, { restore, confirm: restore }),
  };
}

/** The `host-turn-limits-v1` calls of one host. */
export interface HostTurnLimitsCalls {
  getTurnLimits(): Promise<HostTurnLimits>;
  setTurnLimits(input: HostTurnLimitsInput): Promise<HostTurnLimits>;
}

export function hostTurnLimitsCalls(request: () => TeamApiRequest): HostTurnLimitsCalls {
  return {
    getTurnLimits: () => request()("POST", HOST_TURN_LIMITS_ROUTES.settings, decodeHostTurnLimits, {}),
    setTurnLimits: ({ turnLimit, agentTaskLimit }) =>
      request()("POST", HOST_TURN_LIMITS_ROUTES.update, decodeHostTurnLimits, { turnLimit, agentTaskLimit }),
  };
}

/** The per-agent backup model, task limit, and host settings calls of one host. */
export interface HostAgentAdminCalls {
  getAgentHostSettings(agentId: string): Promise<AgentHostSettings>;
  updateAgentHostSettings(input: UpdateAgentHostSettingsInput): Promise<AgentHostSettings>;
  getAgentBackupModels(agentId: string): Promise<AgentBackupModelSettings>;
  updateAgentBackupModels(input: UpdateAgentBackupModelsInput): Promise<AgentBackupModelSettings>;
  getAgentTaskLimit(agentId: string): Promise<AgentTaskLimitSettings>;
  updateAgentTaskLimit(input: UpdateAgentTaskLimitInput): Promise<AgentTaskLimitSettings>;
}

export function hostAgentAdminCalls(request: () => TeamApiRequest): HostAgentAdminCalls {
  return {
    getAgentHostSettings: (agentId) =>
      request()("POST", AGENT_HOST_SETTINGS_ROUTES.settings, decodeAgentHostSettings, { agentId }),
    updateAgentHostSettings: (input) =>
      request()("POST", AGENT_HOST_SETTINGS_ROUTES.update, decodeAgentHostSettings, plain(input)),
    getAgentBackupModels: (agentId) =>
      request()("POST", AGENT_BACKUP_MODELS_ROUTES.settings, decodeAgentBackupModelSettings, { agentId }),
    updateAgentBackupModels: ({ agentId, backupModels }) =>
      request()("POST", AGENT_BACKUP_MODELS_ROUTES.update, decodeAgentBackupModelSettings, {
        agentId,
        backupModels: backupModels && {
          automatic: backupModels.automatic,
          order: backupModels.order.map(({ provider, model, providerAccountId }) => {
            const choice: Record<string, string> = { provider, model };
            if (providerAccountId !== undefined) choice.providerAccountId = providerAccountId;
            return choice;
          }),
        },
      }),
    getAgentTaskLimit: (agentId) =>
      request()("POST", AGENT_TASK_LIMIT_ROUTES.settings, decodeAgentTaskLimitSettings, { agentId }),
    updateAgentTaskLimit: ({ agentId, taskLimit }) =>
      request()("POST", AGENT_TASK_LIMIT_ROUTES.update, decodeAgentTaskLimitSettings, { agentId, taskLimit }),
  };
}

/** The `browser-user-control-v1` and `browser-page-state-v1` calls of one host. */
export interface HostBrowserControlCalls {
  userControlState(): Promise<BrowserUserControlSnapshot>;
  takeControl(tabId: string): Promise<BrowserUserControlSnapshot>;
  releaseControl(tabId: string): Promise<BrowserUserControlSnapshot>;
  pageState(): Promise<BrowserPageStateSnapshot>;
  stopTab(tabId: string): Promise<BrowserPageStateSnapshot>;
}

export function hostBrowserControlCalls(request: () => TeamApiRequest): HostBrowserControlCalls {
  return {
    userControlState: () => request()("POST", BROWSER_USER_CONTROL_ROUTES.state, decodeBrowserUserControlSnapshot, {}),
    takeControl: (tabId) =>
      request()("POST", BROWSER_USER_CONTROL_ROUTES.take, decodeBrowserUserControlSnapshot, { tabId }),
    releaseControl: (tabId) =>
      request()("POST", BROWSER_USER_CONTROL_ROUTES.release, decodeBrowserUserControlSnapshot, { tabId }),
    pageState: () => request()("POST", BROWSER_PAGE_STATE_ROUTES.state, decodeBrowserPageStateSnapshot, {}),
    stopTab: (tabId) => request()("POST", BROWSER_PAGE_STATE_ROUTES.stop, decodeBrowserPageStateSnapshot, { tabId }),
  };
}

/** A file payload downloaded over the Team API. */
export interface HostFileDownload {
  name: string;
  mimeType: string;
  base64: string;
}

/** Decodes a downloaded file response from the host, enforcing the v2 file size limit. */
export function decodeHostFileDownload(value: unknown): HostFileDownload {
  if (!isDynamicRecord(value)) throw new Error(sourceText("error.remote.invalidData"));
  const base64 = requiredString(value, "base64");
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  if ((base64.length / 4) * 3 - padding > TEAM_PROTOCOL_V2_MAX_FILE_BYTES)
    throw new Error(sourceText("error.remote.attachmentTooLarge"));
  return {
    name: requiredString(value, "name"),
    mimeType: requiredString(value, "mimeType"),
    base64,
  };
}

/** The `file-references-v1`, `workspace-directory-v1`, and `attachment-renditions-v1` calls of one host. */
export interface HostFileCalls {
  openFileReference(input: OpenFileReferenceInput): Promise<FileReferenceTarget>;
  workspaceDirectory(agentId: string, path: string): Promise<WorkspaceDirectory>;
  attachmentRendition(attachmentId: string, kind: AttachmentRenditionKind, path?: string): Promise<HostFileDownload>;
}

export function hostFileCalls(request: () => TeamApiRequest): HostFileCalls {
  return {
    openFileReference: (input) =>
      request()("POST", FILE_REFERENCES_ROUTES.open, decodeFileReferenceTarget, {
        agentId: input.agentId,
        path: input.path,
      }),
    workspaceDirectory: (agentId, path) =>
      request()("POST", WORKSPACE_DIRECTORY_ROUTES.list, decodeWorkspaceDirectory, { agentId, path }),
    attachmentRendition: (attachmentId, kind, path) =>
      request()("GET", attachmentRenditionRoute(attachmentId, kind, path), decodeHostFileDownload),
  };
}

const decodeClientAgentList = guardedListDecoder(isClientAgentSummary, "agents");

function decodeClientAgentSummary(value: unknown): ClientAgentSummary {
  if (!isClientAgentSummary(value)) throw new Error(sourceText("error.remote.invalidData"));
  return value;
}

/**
 * Creates an agent on the host, placing it in `spaceId` (or `input.spaceId`) before its first turn
 * when a space is provided, then fetching the full agent summary from `TEAM_API_ROUTES.agents.all`.
 * Without a space, posts directly to `TEAM_API_ROUTES.agents.all`.
 */
export async function hostCreateAgentInSpace(
  request: TeamApiRequest,
  input: CreateAgentInput,
  spaceId?: string,
): Promise<ClientAgentSummary> {
  const { spaceId: inputSpaceId, ...agent } = input;
  const targetSpaceId = spaceId ?? inputSpaceId;
  const agentBody = plain(agent);
  if (targetSpaceId !== undefined) {
    const { agentId } = await request("POST", WORKSPACE_SPACES_ROUTES.createAgent, decodeCreatedSpaceAgent, {
      spaceId: targetSpaceId,
      agent: agentBody,
    });
    const agents = await request("GET", TEAM_API_ROUTES.agents.all, decodeClientAgentList);
    const created = agents.find((candidate) => candidate.id === agentId);
    if (!created) throw new Error(sourceText("error.remote.invalidData"));
    return created;
  }
  return request("POST", TEAM_API_ROUTES.agents.all, decodeClientAgentSummary, agentBody);
}
