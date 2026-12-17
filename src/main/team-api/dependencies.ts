import type { Effect } from "effect";
import type { ChannelService } from "../../backend/channel-service";
import type { EventCheckScheduler } from "../../backend/event-check-scheduler";
import type { GuardrailsService } from "../../backend/guardrails/guardrails-service";
import type { OwnerAwayService } from "../../backend/owner-away";
import type { SecurityAuditLog } from "../../backend/security-audit-log";
import type { SpaceService } from "../../backend/spaces/space-service";
import type { TrustService } from "../../backend/trust/trust-service";
import type { UntrustedAgents } from "../../backend/untrusted/untrusted-agents";
import type { AcpRegistry } from "../acp-registry";
import type { AgentAccessStore } from "../agent-access-store";
import type { AgentAdminSettingsService } from "../agent-admin-settings";
import type { AgentHostSettingsService } from "../agent-host-settings";
import type { AgentMail } from "../agent-mail/agent-mail";
import type { AgentMarketplaceService } from "../agent-marketplace-service";
import type { AgentMemoryLimitSetting } from "../agent-memory-limit-preference-store";
import type { AgentTemplateService } from "../agent-template-service";
import type { BrowserProfileService } from "../browser-profile-service";
import type { ChatMcpService } from "../chat-mcp-service";
import type { ClaudeContextPreferenceStore } from "../claude-context-preference-store";
import type { ClientBrowserHub } from "../client-browser-hub";
import type { CloudBackups } from "../cloud-backups";
import type { ConnectorAccess } from "../connector-access";
import type { PeerCustomProviderChanges } from "../custom-provider-changes";
import type { DashboardService } from "../dashboard-service";
import type { EmailOperations } from "../email/email-operations";
import type { HostBackups } from "../host-backups";
import type { HostEventsApi } from "../host-events-api";
import type { HostEventsService } from "../host-events-service";
import type { HostReleaseService } from "../host-release-service";
import type { HostService } from "../host-service";
import type { HostTurnLimitsPreferenceStore } from "../host-turn-limits-preference-store";
import type { MachineAlertMonitor } from "../machine-alerts";
import type { PromptCacheTtlPreferenceStore } from "../prompt-cache-ttl-preference-store";
import type { ProviderCredentialStore } from "../provider-credential-store";
import type { ProviderEnvironmentControl } from "../provider-environment-store";
import type { ProviderRuntimeManager } from "../provider-runtime-manager";
import type { RemoteChatContentPreferenceStore } from "../remote-chat-content-preference-store";
import type { RemoteMcpSignIn } from "../remote-mcp-sign-in";
import type { RemoteWorkflowError } from "../remote-service-effects";
import type { RequestedUpdate } from "../requested-update";
import type { ServerAuditStore } from "../server-audit-store";
import type { ServerTimezonePreferenceStore } from "../server-timezone-preference-store";
import type { SkillMarketplaceService } from "../skill-marketplace-service";
import type { StorageHygieneSettingsStore } from "../storage-hygiene-settings-store";
import type { WorkspaceSettingsStore } from "../workspace-settings-store";
// What `TeamApiServer` needs from the rest of the main process, and nothing else.
//
// Every service arrives as a `Pick<>` of the real class. The point is not brevity: the Team API is
// reachable from outside the machine, so the narrow type is the written-down list of what a remote
// caller can eventually reach, and widening one to the whole store is how something that was never
// meant to be remote becomes remote. The route modules under this directory each declare their own
// still-narrower `*RouteDependencies` over these.

import type {
  AgentEvent,
  CentralAuthUser,
  Channel,
  DirectMessageRealtimeEvent,
  DirectTypingRealtimeEvent,
  NotificationDefaults,
  NotificationException,
  NotificationModesSettings,
  NotificationRules,
  PushWardTestResult,
  RemoteControlAccess,
  RemoveNotificationExceptionInput,
  RoutineResultConnectionOption,
  RoutineResultDestination,
  RoutineResultRoutineInput,
  SetRoutineResultDestinationInput,
  SidebarLayoutSnapshot,
  TeamPresenceSnapshot,
  UpdateHostIdentityInput,
  UpdateNotificationModesInput,
  VoiceLiveEvent,
} from "@openbot/contracts/ipc";
import type { Logger } from "@openbot/logging";
import type { AgentService } from "../../backend/agent-service";
import type { BrowserHost } from "../../backend/browser-host";
import type { InsightService } from "../../backend/insight/insight-service";
import type { LoopService } from "../../backend/loops/loop-service";
import type { MailboxStore } from "../../backend/mailbox-store";
import type { MessagingService } from "../../backend/messaging/messaging-service";
import type { RoutineFlowsHandle } from "../../backend/routine-flows/routine-flows";
import type { SidebarLayoutStore } from "../../backend/sidebar-layout-store";
import type { StorageHygieneService } from "../../backend/storage-hygiene";
import type { StorageUsageService } from "../../backend/storage-usage";
import type { TeamChatStore } from "../../backend/team-chat-store";
import type { WorkflowsHandle } from "../../backend/workflows/workflows";
import type { WorkspaceInsights } from "../../backend/workspace-insights";
import type { WorkspaceSecretsService } from "../../backend/workspace-secrets";
import type { AgentImportService } from "../agent-import-service";
import type { AttachmentPreviews } from "../attachment-previews";
import type { BitwardenConnectorService } from "../bitwarden-connector-service";
import type { BrowserViewGateway } from "../browser-view-gateway";
import type { DownloadTickets } from "../download-tickets";
import type { FileRenditions } from "../file-renditions";
import type { GitHubConnectorService } from "../github-connector-service";
import type { GoogleFlowConnectorService } from "../google-flow-connector-service";
import type { HostedSiteDesktopService } from "../hosted-site-service";
import type { InstanceTransferService } from "../instance-transfer-service";
import type { McpToolRuntimePreparation } from "../ipc/mcp-server-handlers";
import type { LiveActivityPushService } from "../live-activity-push";
import type { McpHostSignIns } from "../mcp-host-sign-ins";
import type { OnePasswordConnectorService } from "../onepassword-connector-service";
import type { PreferenceFileFailure } from "../preference-file";
import type { ProviderAccountsHost } from "../provider-accounts-host";
import type { ProviderHostSignIns } from "../provider-host-sign-ins";
import type { PushNotificationService } from "../push-notifications";
import type { RemoteScreenGateway } from "../remote-screen-gateway";
import type { SignInRelayHost } from "../sign-in-relay-host";
import type { TeamStore } from "../team-store";
import type { WebPushService } from "../web-push";
import type { WorkspaceSidebarStore } from "../workspace-sidebar-store";

type TeamApiAgentMethods = Pick<
  AgentService,
  | "preferredProvider"
  | "newAgentProvider"
  | "getStatus"
  | "getRuntimeSnapshot"
  | "attentionOverflowEvents"
  | "attentionItems"
  | "getUsage"
  | "getAnalytics"
  | "getHostAnalytics"
  | "listModels"
  | "listAgents"
  | "sidebarChatIds"
  | "listConversationReads"
  | "listConversationReadsOffMain"
  | "generateProfile"
  | "askSideQuestion"
  | "saveProfile"
  | "createAgent"
  | "committedAgentDuplication"
  | "duplicateAgent"
  | "commitAgentDuplication"
  | "updateAgent"
  | "deleteAgent"
  | "getMemorySelection"
  | "setMemoryInclusion"
  | "listMemories"
  | "createMemory"
  | "updateMemory"
  | "deleteMemory"
  | "clearMemories"
  | "listRoutines"
  | "createRoutine"
  | "updateRoutine"
  | "deleteRoutine"
  | "testRoutine"
  | "listRoutineRuns"
  | "listChannelMemories"
  | "createChannelMemory"
  | "updateChannelMemory"
  | "deleteChannelMemory"
  | "clearChannelMemories"
  | "listChannelRoutines"
  | "createChannelRoutine"
  | "updateChannelRoutine"
  | "deleteChannelRoutine"
  | "testChannelRoutine"
  | "listChannelRoutineRuns"
  | "setAvatar"
  | "resolveAvatar"
  | "readConversation"
  | "readConversationFor"
  | "readConversationPageFor"
  | "readConversationPageResponseFor"
  | "searchConversationMessages"
  | "searchConversationMessagesOffMain"
  | "searchConversationFiles"
  | "searchConversationFilesOffMain"
  | "markConversationRead"
  | "markConversationUnread"
  | "prepareImportedAttachments"
  | "discardDraftAttachment"
  | "resolveSharedFile"
  | "resolveWorkspaceFile"
  | "listWorkspaceDirectory"
  | "openFileReference"
  | "sendMessage"
  | "listQueue"
  | "acknowledgeFailedTurn"
  | "setMessageReaction"
  | "cancelQueuedMessage"
  | "cancelOwnQueuedMessage"
  | "steerQueuedMessage"
  | "updateQueuedMessage"
  | "editQueuedMessage"
  | "reorderQueue"
  | "interrupt"
  | "clearAgentContext"
  | "agentIdForRequest"
  | "respondToPrompt"
  | "respondToApproval"
  | "respondToBrowserSecret"
  | "respondToBrowserTakeover"
>;

export type TeamApiAgents = TeamApiAgentMethods & {
  /** workspace-fleet-v1 (`fork-host-v1`): the fleet, step trail and artifact views. */
  workspace: Pick<
    WorkspaceInsights,
    | "fleet"
    | "steps"
    | "artifacts"
    | "artifactThumbnail"
    | "agentPairs"
    | "agentExchange"
    | "recentDmAgentIds"
    | "decisions"
  >;
  /** workspace-fleet-v1 (`fork-host-v1`): the agent key store, for the owner and the admins. */
  secrets: Pick<WorkspaceSecretsService, "list" | "read" | "save" | "remove" | "vault">;
  /** untrusted-agents-v1 (`fork-host-v1`): the trust settings of an agent and its drafts. */
  untrusted: Pick<UntrustedAgents, "view">;
  saveUntrusted: AgentService["saveUntrusted"];
  /** media-allowance-v1 (`fork-host-v1`): the owner's standing permission for paid media, per agent. */
  mediaAllowance: Pick<AgentService["mediaAllowance"], "view" | "save">;
  /** workspace-loops-v1 (`fork-host-v1`): the loops of each space. */
  loops?: Pick<LoopService, "board" | "apply">;
  /** workspace-insight-v1 (`fork-host-v1`): goals, money, costs, the briefing and the timeline of a request. */
  readonly insight?: InsightService | null;
  on: (event: "event", listener: (event: AgentEvent) => void) => void;
  off: (event: "event", listener: (event: AgentEvent) => void) => void;
} & Partial<
    Pick<
      AgentService,
      | "setAgentsSleeping"
      | "modelSavings"
      | "playbooks"
      | "reviews"
      | "learning"
      | "lessonWithManager"
      | "settingsHistory"
      | "rollbackSettings"
      | "forgetConversation"
      | "portfolio"
      | "handsFreeOwner"
      | "spaces"
      | "wallets"
    >
  >;

/**
 * The MCP half of `AgentService`, kept as its own option rather than folded into `TeamApiAgents`:
 * its presence is what `#protocolSupport` advertises the capability on, exactly as `channels` is.
 */
export type TeamApiMcpServers = Pick<
  AgentService,
  "listMcpServers" | "saveMcpServer" | "removeMcpServer" | "setMcpServerEnabled" | "testMcpServer"
>;

/** Its presence, beside `mcpServers`, is what `#protocolSupport` advertises `mcp-sign-in-v1` on. */
export type TeamApiMcpSignIns = Pick<
  McpHostSignIns,
  "start" | "status" | "cancel" | "signOut" | "list" | "app" | "saveApp" | "removeApp"
>;

/** `connectors-v1`: the GitHub connection and the messaging connections of this host. */
export interface TeamApiConnectors {
  github: Pick<GitHubConnectorService, "status" | "pages" | "connect" | "cancel" | "disconnect" | "repositories">;
  messaging: Pick<
    MessagingService,
    | "slackOverview"
    | "discordOverview"
    | "telegramOverview"
    | "connectSlackWorkspace"
    | "connectDiscordGuild"
    | "connectTelegramChat"
    | "completeSlackWorkspace"
    | "completeDiscordGuild"
    | "disconnectSlackWorkspace"
    | "disconnectDiscordGuild"
    | "disconnectTelegramChat"
    | "reconnect"
    | "setEnabled"
    | "addOrchestrator"
    | "addTelegramOrchestrator"
    | "discordAccess"
    | "listDiscordRoles"
    | "setDiscordAccess"
    | "discordChannelConfig"
    | "listDiscordChannels"
    | "setDiscordChannelConfig"
  >;
}

/**
 * Its presence, beside `mcpServers`, is what `#protocolSupport` advertises `sign-in-relay-v1` on, and
 * beside `providerAccounts` too, `provider-account-relay-v1`.
 */
export type TeamApiSignInRelay = Pick<
  SignInRelayHost,
  "startMcp" | "startProvider" | "startProviderAccount" | "startLink" | "status" | "complete" | "cancel"
>;

/**
 * Its presence is what `#protocolSupport` advertises `provider-host-sign-in-v1` on. Only a Linux host
 * passes it: there the Gemini CLI prints its sign-in page instead of opening a browser.
 */
export type TeamApiProviderHostSignIns = Pick<ProviderHostSignIns, "start" | "status" | "cancel">;

/** Its presence is what `#protocolSupport` advertises `provider-accounts-v1` on. The routes are admin-only. */
export type TeamApiProviderAccounts = Pick<
  ProviderAccountsHost,
  | "list"
  | "pools"
  | "setPool"
  | "usage"
  | "startSignIn"
  | "signInStatus"
  | "cancelSignIn"
  | "rename"
  | "remove"
  | "setAgentAccount"
  | "liveVoiceAccount"
  | "setLiveVoiceAccount"
>;

/** Its presence is what `#protocolSupport` advertises `provider-usage-reset-v1` on. The routes are admin-only. */
export type TeamApiProviderUsageResets = Pick<AgentService, "providerUsageResets" | "resetProviderUsage">;

/** Its presence is what `#protocolSupport` advertises `storage-v1` and `storage-disk-v1` on. */
export type TeamApiStorage = Pick<StorageUsageService, "usage" | "deleteFile" | "clear" | "disk">;

/** storage-hygiene-v1 (`fork-host-v1`): the scan, the cleanup and the automatic rules. Admin only. */
export interface TeamApiStorageHygiene {
  service: Pick<StorageHygieneService, "state" | "apply">;
  settings: StorageHygieneSettingsStore;
}
/** `hosted-sites-v1`: the openbot.site sites of this server. Members list; only admins delete. */
export type TeamApiHostedSites = Pick<HostedSiteDesktopService, "listServerSites" | "deleteServerSite">;

/** Its presence is what `#protocolSupport` advertises `agent-hidden-v1` on. Any member can use it. */
export type TeamApiHiddenAgents = Pick<AgentService, "listHiddenAgents" | "setAgentHidden">;

/**
 * Its presence is what `#protocolSupport` advertises `agent-tasks-v1` on. A member who can send a
 * message to the agent can use it. Moving a queued message into a task stays local.
 */
export type TeamApiAgentTasks = Pick<
  AgentService,
  "listAgents" | "listTasks" | "readTask" | "startTask" | "sendMessage" | "stopTask" | "closeTask" | "reopenTask"
>;

/**
 * Its presence is what `#protocolSupport` advertises `browser-profiles-v1` on. Only admins change
 * profiles; any member reads the profile labels of the tabs they can see.
 */
export type TeamApiBrowserProfiles = BrowserProfileService;

/** Its presence is what `#protocolSupport` advertises `agent-import-v1` on. Any member can use it. */
export type TeamApiAgentImport = Pick<AgentImportService, "stageUpload" | "apply" | "discard">;

/** Its presence is what `#protocolSupport` advertises `instance-transfer-v1` on. Only admins use it. */
export type TeamApiInstanceTransfer = Pick<
  InstanceTransferService,
  "summary" | "exportForMember" | "stageUpload" | "apply" | "discard"
>;

/**
 * Its presence is what `#protocolSupport` advertises `routine-flows-v1` on. Any member who can see
 * every agent a flow touches can use it.
 */
export type TeamApiRoutineFlows = Pick<
  RoutineFlowsHandle,
  "canvas" | "savePosition" | "removePosition" | "connect" | "disconnect" | "updateLink" | "agentsOf"
>;

/**
 * Its presence is what `#protocolSupport` advertises `workflows-v1` on. Any member who can see every
 * agent of a workflow can use it; see `workflows-v1.ts` for the grant.
 */
export type TeamApiWorkflows = Pick<
  WorkflowsHandle,
  | "list"
  | "listWithGraphs"
  | "get"
  | "create"
  | "rename"
  | "remove"
  | "saveGraph"
  | "versions"
  | "restoreVersion"
  | "versionGraph"
  | "startRun"
  | "runStep"
  | "stopStep"
  | "stopRun"
  | "retryStep"
  | "decide"
  | "runs"
  | "run"
  | "workflowOf"
> &
  Pick<HostEventsService, "rotateWorkflowSecret">;

/**
 * The admin routes, one member per optional capability. A member's presence is what
 * `#protocolSupport` advertises its capability on; every route behind it requires an owner or admin.
 */
export interface TeamApiAdmin {
  acpRegistry?: {
    [Method in "search" | "listInstalled" | "status" | "install" | "cancel" | "uninstall"]: OmitThisParameter<
      AcpRegistry[Method]
    >;
  };
  /** Read-only release discovery, independent of permission to install. */
  release?: Pick<HostReleaseService, "snapshot" | "check">;
  /** `agent-admin-v1`: access and auto-approve of one agent. */
  agents?: AgentAdminSettingsService;
  /**
   * `agent-host-settings-v1`: Computer Use, local scripts and the busy-message mode of one agent.
   * `agent-backup-models-v1`: its backup models.
   * `agent-task-limit-v1`: how many of its tasks run at the same time.
   */
  agentHost?: AgentHostSettingsService;
  sessionSettings?: Pick<
    AgentService,
    "readAgentSessionSettings" | "setAgentSessionSetting" | "resetAgentSessionSetting"
  >;
  /** `skills-admin-v1`: list, install, remove and enable the skills of one agent. */
  skills?: Pick<SkillMarketplaceService, "listInstalled" | "install" | "uninstall" | "setEnabled">;
  /** `shared-tables-v1`: list and delete the tables the agents share. */
  sharedTables?: Pick<AgentService, "listTables" | "deleteTable">;
  /**
   * `agent-install-v1`: add an agent from a marketplace listing or a shared template. Both must be set.
   * `agent-update-v1`: update an agent from a listing; needs only `marketplaceAgents`.
   * `agent-publish-v1`: publish, update and unpublish an agent's share link; needs only `agentTemplates`.
   */
  marketplaceAgents?: Pick<AgentMarketplaceService, "install">;
  agentTemplates?: Pick<AgentTemplateService, "install" | "preview" | "publish" | "unpublish">;
  /** `providers-v1`: code sign-in, provider API keys, managed CLI runtimes and custom endpoints. */
  providers?: TeamApiProviders;
  /** `host-admin-v1`: the server name and logo. */
  identity?: TeamApiHostIdentity;
  /** `host-update-v1`: the app update of this computer. Advertised also when the host user turned it off. */
  update?: Pick<RequestedUpdate, "snapshot" | "check" | "start" | "requestWhenIdle" | "cancel" | "changeSettings">;
  /** `host-timezone-v1`: the server timezone. */
  timezone?: Pick<ServerTimezonePreferenceStore, "get" | "set">;
  /** `host-turn-limits-v1`: the total turn limit and the default task limit of each agent. */
  turnLimits?: Pick<HostTurnLimitsPreferenceStore, "get" | "set">;
  /** `agent-memory-limit-v1`: how many memories each agent of this computer can keep. */
  memoryLimit?: AgentMemoryLimitSetting;
  /** `remote-chat-content-v1`: whether chats on this host may load remote images/content. */
  remoteChatContent?: RemoteChatContentPreferenceStore;
  /** `prompt-cache-ttl-v1`: how long the provider keeps the prompt cache of this computer's agents. */
  promptCacheTtl?: Pick<PromptCacheTtlPreferenceStore, "get" | "set">;
  /** `claude-context-v1`: the user's Claude Code setup and the compaction size of this computer's Claude agents. */
  claudeContext?: Pick<ClaudeContextPreferenceStore, "get" | "set">;
  /** workspace-v1 (`fork-host-v1`): the workspace settings of this server. */
  workspaceSettings?: WorkspaceSettingsStore;
  /** `provider-environment-v1`: the variables that each process of a provider of this computer starts with. */
  providerEnvironment?: Pick<ProviderEnvironmentControl, "get" | "set">;
  /** `routine-results-v1`: the place where an agent routine sends its answers. */
  routineResults?: TeamApiRoutineResults;
}

/** A failure keeps its cause; a `RoutineResultError` cause is a refusal that the reader sees. */
interface TeamApiRoutineResults {
  options(): Effect.Effect<RoutineResultConnectionOption[]>;
  destination(
    input: RoutineResultRoutineInput,
  ): Effect.Effect<RoutineResultDestination | null, { readonly cause: unknown }>;
  setDestination(
    input: SetRoutineResultDestinationInput,
  ): Effect.Effect<RoutineResultDestination | null, { readonly cause: unknown }>;
}

interface TeamApiHostIdentity {
  updateIdentity(input: UpdateHostIdentityInput): Effect.Effect<void, RemoteWorkflowError>;
}

interface TeamApiProviders {
  service: Pick<
    AgentService,
    | "startProviderCodeLogin"
    | "submitProviderCodeLogin"
    | "cancelProviderCodeLogin"
    | "changeProviderCredential"
    | "clearProviderCredential"
  >;
  credentials: Pick<ProviderCredentialStore, "status" | "set" | "clear">;
  runtimes: Pick<ProviderRuntimeManager, "getStatus" | "download" | "cancel" | "checkForUpdates">;
  customProviders: PeerCustomProviderChanges;
  /**
   * Whether this host can run the Claude pasted-code sign-in. `providers-v3` promises it, so a host
   * that cannot does not advertise `providers-v3`, and its clients keep the Codex-only `providers-v1`.
   */
  pasteSignIn: boolean;
}

export type TeamApiMailbox = Pick<MailboxStore, "resolveAttachment">;
/** `workspace-spaces-v1` (`fork-host-v1`): the spaces, and a channel by id for the reader's view. */
export interface TeamApiSpaces {
  service: Pick<SpaceService, "snapshot" | "apply">;
  channel: (channelId: string) => Channel | null;
}
/** `workspace-sidebar-v1` (`fork-host-v1`): the sidebar order and mutes of each member. */
export type TeamApiWorkspaceSidebar = Pick<WorkspaceSidebarStore, "get" | "set" | "revision">;
export type TeamApiSidebarLayout = Pick<
  SidebarLayoutStore,
  "getSnapshot" | "mutate" | "removeAgent" | "placeDuplicateAfter" | "withProfileAssignment"
> & {
  on: (event: "changed", listener: (layout: SidebarLayoutSnapshot) => void) => void;
  off: (event: "changed", listener: (layout: SidebarLayoutSnapshot) => void) => void;
};
export type TeamApiBrowser = Pick<
  BrowserHost,
  | "listTabs"
  | "getControlState"
  | "open"
  | "activate"
  | "navigate"
  | "reload"
  | "close"
  | "capturePreview"
  | "setVisible"
  | "getDisplayState"
  | "loadUrl"
  | "isPrivate"
  // A person's control of a tab, behind `browser-user-control`.
  | "takeUserControl"
  | "releaseUserControl"
  | "releaseUserControlHeldBy"
  | "releaseUserControlRefused"
  // Behind `browser-page-state`.
  | "stop"
  // Behind `browser-sign-in`.
  | "importSignIn"
  // The live view, behind `browser-view`. `browser-view-gateway.ts` is what reaches these; a route
  // cannot, because frames outlive the request that asked for them.
  | "startView"
  | "dispatchViewInput"
  | "copyViewSelection"
>;
export type TeamApiBrowserView = Pick<
  BrowserViewGateway,
  | "handlesUpgrade"
  | "handleUpgrade"
  | "stop"
  | "createSession"
  | "closeMemberSession"
  | "revokeTeamSession"
  | "closeRefusedSessions"
>;
export type TeamApiRemoteScreen = Pick<
  RemoteScreenGateway,
  | "handlesUpgrade"
  | "handleUpgrade"
  | "handlesHttp"
  | "handleHttp"
  | "stop"
  | "capabilities"
  | "createSession"
  | "selectDisplay"
  | "closeMemberSession"
  | "revokeTeamSession"
  | "revokeMember"
> &
  Partial<Pick<RemoteScreenGateway, "checkSetup" | "test">>;

/** `onepassword-connector-v1`: the 1Password connection of this host, by a service account token. */
export type TeamApiOnePasswordConnector = Pick<
  OnePasswordConnectorService,
  "status" | "refreshLogins" | "connectWithToken" | "disconnect"
>;

/** `bitwarden-connector-v1`: the Bitwarden connection of this host, by an API key and the master password. */
export type TeamApiBitwardenConnector = Pick<BitwardenConnectorService, "status" | "connectWithApiKey" | "disconnect">;

/** `google-flow-connector-v1`: Google Flow on this host; only the owner changes it. */
export type TeamApiGoogleFlowConnector = Pick<
  GoogleFlowConnectorService,
  | "status"
  | "refresh"
  | "signIn"
  | "cancelSignIn"
  | "renew"
  | "signOut"
  | "saveKeys"
  | "ownsView"
  | "startView"
  | "dispatchViewInput"
>;

export type TeamApiAgentAccess = Pick<AgentAccessStore, "copyAgent" | "get" | "levels" | "set" | "subscribe">;
export type TeamApiServerAudit = Pick<ServerAuditStore, "read">;
export type TeamApiDashboard = Pick<DashboardService, "snapshot" | "cardCount" | "change" | "removeAgent">;
export type TeamApiEmail = EmailOperations;
export type TeamApiMachine = Pick<
  MachineAlertMonitor,
  "metrics" | "alerts" | "setAlerts" | "canBeResponsible" | "pending" | "subscribe"
>;

/** `notification-modes-v1` (`fork-host-v1`): per-surface notification delivery modes and PushWard testing. */
export interface TeamApiNotificationModes {
  getPublicSettings(includeHint: boolean): NotificationModesSettings;
  update(input: UpdateNotificationModesInput): NotificationModesSettings;
  testPushward(): Effect.Effect<PushWardTestResult>;
}

/** `notification-rules-v1`: unified per-member notification rules (kinds, exceptions, devices, mute, handoff). */
export interface TeamApiNotificationRules {
  rules(memberId: string): NotificationRules;
  setDefaults(
    memberId: string,
    defaults: NotificationDefaults,
  ): Effect.Effect<NotificationRules, PreferenceFileFailure>;
  setException(
    memberId: string,
    exception: NotificationException,
  ): Effect.Effect<NotificationRules, PreferenceFileFailure>;
  removeException(
    memberId: string,
    input: RemoveNotificationExceptionInput,
  ): Effect.Effect<NotificationRules, PreferenceFileFailure>;
  subscribe(listener: (memberId: string) => void): () => void;
}

/** `live-voice-v1`: WebRTC live voice calls relayed to Codex on the host. */
export type TeamApiLiveVoice = Pick<AgentService, "startLiveVoice" | "stopLiveVoice"> & {
  subscribe(listener: (event: VoiceLiveEvent, memberId: string | null) => void): () => void;
};

/** `client-browser-v1`: shared Chrome tabs of connected extension sessions. */
export type TeamApiClientBrowser = Pick<
  ClientBrowserHub,
  "setPresence" | "resolve" | "sessionEnded" | "subscribe" | "shares"
>;

export interface TeamApiOptions {
  /** `events-v1`: admin-only event source and routine management. */
  events?: HostEventsApi | undefined;
  channels?: ChannelService | undefined;
  mcpServers?: TeamApiMcpServers | undefined;
  mcpSignIns?: TeamApiMcpSignIns | undefined;
  signInRelay?: TeamApiSignInRelay | undefined;
  connectors?: TeamApiConnectors | undefined;
  onePasswordConnector?: TeamApiOnePasswordConnector | undefined;
  bitwardenConnector?: TeamApiBitwardenConnector | undefined;
  googleFlowConnector?: TeamApiGoogleFlowConnector | undefined;
  providerHostSignIns?: TeamApiProviderHostSignIns | undefined;
  providerAccounts?: TeamApiProviderAccounts | undefined;
  providerUsageResets?: TeamApiProviderUsageResets | undefined;
  /** `mcp-oauth-v1`: an app account sign-in from the web client through the private OAuth callback. */
  mcpOAuth?: RemoteMcpSignIn | undefined;
  /** `mcp-chat-v1`: which app accounts each chat may use. */
  chatMcp?: ChatMcpService | undefined;
  eventChecks?: EventCheckScheduler | undefined;
  /** `security-audit-v1`: admin-only read of the security audit file. */
  securityAudit?: Pick<SecurityAuditLog, "read"> | undefined;
  /** `owner-away-v1` (`fork-host-v1`): the owner's quiet hours, focus and held requests. */
  ownerAway?: OwnerAwayService | undefined;
  /** `connector-access-v1` (`fork-host-v1`): the owner's MCP tokens and the webhook inbox senders. */
  connectorAccess?: ConnectorAccess | undefined;
  /** `agent-mailboxes-v1` (`fork-host-v1`): the agents' mail addresses and the mail Worker link. */
  agentMailboxes?: AgentMail | undefined;
  /** `host-backups-v1` (`fork-host-v1`): the host's backup broker, for Server settings > Backups. */
  hostBackups?: HostBackups | undefined;
  /** `host-cloud-backups-v1` (`fork-host-v1`): copies to the owner's cloud drive, through the broker. */
  cloudBackups?: CloudBackups | undefined;
  /** `trust-control-v1` (`fork-host-v1`): the trust policy and the audit trail, for an owner or admin. */
  trust?: TrustService | undefined;
  /** `guardrails-v1` (`fork-host-v1`): budgets, pauses, the subscription meter and events, for an owner or admin. */
  guardrails?: GuardrailsService | undefined;
  /** `web-push-v1`: a member's browser gives its push subscription, and the host sends it push messages. */
  webPush?: Pick<WebPushService, "publicKey" | "register" | "remove"> | undefined;
  /** `notification-modes-v1` (`fork-host-v1`): per-surface mobile/web notification delivery modes. */
  notificationModes?: TeamApiNotificationModes | undefined;
  /** `notification-rules-v1`: per-member notification rules. */
  notificationRules?: TeamApiNotificationRules | undefined;
  /** `file-tickets-v1`: signed links that a browser downloads from the host's own download address. */
  downloadTickets?: Pick<DownloadTickets, "mint"> | undefined;
  /** `attachment-previews-v1`: small copies of image attachments for a client that shows them inline. */
  attachmentPreviews?: Pick<AttachmentPreviews, "preview"> | undefined;
  /** `attachment-renditions-v1`: thumbnails, PDFs of Office files, waveforms and archive entries. */
  fileRenditions?: Pick<FileRenditions, "render"> | undefined;
  /** Starts and waits for the managed tool runtimes behind the MCP save, enable, and test routes. */
  mcpToolRuntimePreparation?: McpToolRuntimePreparation;
  storage?: TeamApiStorage;
  storageHygiene?: TeamApiStorageHygiene;
  dashboard?: TeamApiDashboard;
  machine?: TeamApiMachine;
  hostedSites?: TeamApiHostedSites;
  agentImport?: TeamApiAgentImport;
  instanceTransfer?: TeamApiInstanceTransfer;
  routineFlows?: TeamApiRoutineFlows;
  workflows?: TeamApiWorkflows;
  email?: TeamApiEmail;
  hiddenAgents?: TeamApiHiddenAgents;
  /** `agent-access-v1`: the roles that limit what a member can do with each agent. */
  agentAccess?: TeamApiAgentAccess;
  /** `server-audit-v1`: admin-only read of the server membership and role audit log. */
  serverAudit?: TeamApiServerAudit;
  agentTasks?: TeamApiAgentTasks;
  browserProfiles?: TeamApiBrowserProfiles;
  admin?: TeamApiAdmin;
  appVersion?: string;
  store: TeamStore;
  agents: TeamApiAgents;
  /**
   * Waits for the agent initialization in progress. A host that wakes publishes before its agents
   * load, and an empty roster then would tell a peer that the server has no agents.
   */
  agentsReady?: (() => Effect.Effect<void>) | undefined;
  skills?: Pick<SkillMarketplaceService, "listInstalledForChatTags"> | undefined;
  sidebarLayout?: TeamApiSidebarLayout | undefined;
  workspaceSidebar?: TeamApiWorkspaceSidebar | undefined;
  spaces?: TeamApiSpaces | undefined;
  mailbox: TeamApiMailbox;
  browser: TeamApiBrowser;
  browserView?: TeamApiBrowserView | undefined;
  remoteScreen?: TeamApiRemoteScreen | undefined;
  /** The roles that may control this computer through remote desktop. Every member when not set. */
  remoteControlAccess?: (() => RemoteControlAccess) | undefined;
  redeemCentralTicket?: (
    ticket: string,
    serverId: string,
  ) => Effect.Effect<CentralAuthUser | null, RemoteWorkflowError>;
  onPresence?: ((snapshot: TeamPresenceSnapshot) => void) | undefined;
  chat?: TeamChatStore | undefined;
  onDirectMessage?: ((event: DirectMessageRealtimeEvent) => void) | undefined;
  onDirectTyping?: ((event: DirectTypingRealtimeEvent) => void) | undefined;
  createInvite?: OmitThisParameter<HostService["createInvite"]> | undefined;
  /**
   * Changes and removes members as the desktop app does. With an OpenBot account, the account
   * directory holds the membership; a change only in the team file has no effect there.
   */
  updateMember?: OmitThisParameter<HostService["updateMember"]> | undefined;
  removeMember?: OmitThisParameter<HostService["removeMember"]> | undefined;
  onSessionRevoked?: ((sessionId: string) => Effect.Effect<void, RemoteWorkflowError>) | undefined;
  /** Sends Live Activity updates to members' phones. Absent when this host has no account credential. */
  liveActivityPush?: LiveActivityPushService | undefined;
  /** Sends notifications to members' phones. Absent when this host has no account credential. */
  pushNotifications?: PushNotificationService | undefined;
  /** `live-voice-v1`: host-relayed Codex live voice calls. */
  liveVoice?: TeamApiLiveVoice | undefined;
  /** `client-browser-v1`: shared Chrome tabs of connected extension sessions. */
  clientBrowser?: TeamApiClientBrowser | undefined;
  /** `focus-use-v1`: true on a hosted server, where a focused app keeps the server running. */
  focusUse?: boolean | undefined;
  rateLimitCapacity?: number | undefined;
  now?: (() => number) | undefined;
  logger?: Logger | undefined;
}
