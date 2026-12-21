import { isKnownAgentProvider } from "@openbot/contracts/agent-providers";
import type { AppAppearance } from "@openbot/contracts/app-appearance";
import type { AppLanguage } from "@openbot/contracts/app-language";
import { HOSTED_SERVER_CONTACT_URL } from "@openbot/contracts/hosted-servers";
import {
  type AddedAgent,
  type AgentProviderId,
  type AgentStatus,
  type AppInfo,
  CHANNEL_CHATS_CAPABILITY,
  type ChannelSummary,
  type ClientAgentModelOption,
  canAdministerServer,
  channelKind,
  type DashboardCard,
  decodeAgentBackupModelSettings,
  decodeAgentHostSettings,
  decodeAgentTaskLimitSettings,
  decodeHostTurnLimits,
  GENERAL_SPACE_ID,
  isBackgroundAgent,
  type ServerConnectionState,
  type ServerSummary,
  type WorkspaceNotifyLevel,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { AGENT_BACKUP_MODELS_ROUTES } from "@openbot/contracts/team-protocol/agent-backup-models-v1";
import { AGENT_HOST_SETTINGS_ROUTES } from "@openbot/contracts/team-protocol/agent-host-settings-v1";
import { AGENT_IMPORT_CAPABILITY } from "@openbot/contracts/team-protocol/agent-import-v1";
import { AGENT_TASK_LIMIT_ROUTES } from "@openbot/contracts/team-protocol/agent-task-limit-v1";
import { AGENT_TASKS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-tasks-v1";
import { BROWSER_PROFILES_CAPABILITY } from "@openbot/contracts/team-protocol/browser-profiles-v1";
import { CONNECTORS_CAPABILITY } from "@openbot/contracts/team-protocol/connectors-v1";
import { CONTEXT_RESET_CAPABILITY } from "@openbot/contracts/team-protocol/context-reset-v1";
import { AGENT_HIDDEN_CAPABILITY, TEAM_AGENT_CREATE_MODEL_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { DISCORD_ACCESS_CAPABILITY } from "@openbot/contracts/team-protocol/discord-access-v1";
import { EMAIL_DRAFTS_CAPABILITY } from "@openbot/contracts/team-protocol/email-drafts-v1";
import {
  EMAIL_CAPABILITY,
  EMAIL_DOMAIN_RULES_CAPABILITY,
  EMAIL_FILES_CAPABILITY,
  EMAIL_ORDER_CAPABILITY,
  EMAIL_SIGNATURE_CARDS_CAPABILITY,
  EMAIL_SUGGEST_CAPABILITY,
  EMAIL_TEMPLATES_CAPABILITY,
} from "@openbot/contracts/team-protocol/email-v1";
import {
  EVENT_CHECK_API_CAPABILITY,
  EVENT_CHECK_DELIVERY_CAPABILITY,
} from "@openbot/contracts/team-protocol/event-check-api-v1";
import { EVENT_CHECKS_CAPABILITY } from "@openbot/contracts/team-protocol/event-checks-v1";
import { EVENTS_CAPABILITY } from "@openbot/contracts/team-protocol/events-v1";
import { FORK_HOST_CAPABILITY } from "@openbot/contracts/team-protocol/fork-host-v1";
import {
  decodeHostBackupsOverview,
  decodeHostRestoreCheck,
  decodeHostRestoreStarted,
  HOST_BACKUPS_ROUTES,
} from "@openbot/contracts/team-protocol/host-backups-v1";
import {
  decodeCloudApplyStarted,
  decodeCloudBrowseResult,
  decodeCloudConnectResult,
  decodeCloudFolderList,
  decodeCloudRestorePrepared,
  decodeCloudSnapshotsResult,
  decodeHostCloudBackupsOverview,
  HOST_CLOUD_BACKUPS_ROUTES,
} from "@openbot/contracts/team-protocol/host-cloud-backups-v1";
import { HOST_RELEASE_CAPABILITY } from "@openbot/contracts/team-protocol/host-release-v1";
import { HOST_TURN_LIMITS_ROUTES } from "@openbot/contracts/team-protocol/host-turn-limits-v1";
import { HOSTED_SITES_CAPABILITY } from "@openbot/contracts/team-protocol/hosted-sites-v1";
import { MCP_CHAT_CAPABILITY } from "@openbot/contracts/team-protocol/mcp-chat-v1";
import { MCP_SIGN_IN_CAPABILITY } from "@openbot/contracts/team-protocol/mcp-sign-in-v1";
import { REMOTE_CHAT_CONTENT_CAPABILITY } from "@openbot/contracts/team-protocol/remote-chat-content-v1";
import { ROUTINE_FLOWS_CAPABILITY } from "@openbot/contracts/team-protocol/routine-flows-v1";
import { ROUTINE_RECOVERY_CAPABILITY } from "@openbot/contracts/team-protocol/routine-recovery-v1";
import { SIDE_QUESTION_CAPABILITY } from "@openbot/contracts/team-protocol/side-question-v1";
import { SIGN_IN_RELAY_CAPABILITY } from "@openbot/contracts/team-protocol/sign-in-relay-v1";
import { TRUST_CONTROL_CAPABILITY } from "@openbot/contracts/team-protocol/trust-control-v1";
import { WEBHOOK_TESTS_CAPABILITY } from "@openbot/contracts/team-protocol/webhook-tests-v1";
import { WORKSPACE_CAPABILITY } from "@openbot/contracts/team-protocol/workspace-v1";
import { resolveLocale } from "@openbot/i18n";
import { runTeamEffect } from "@openbot/team-client";
import { channelForThread } from "@openbot/team-client/channel-notifications";
import { hostHandsFreeCalls } from "@openbot/team-client/hands-free-port";
import { hostMailReadCalls, hostNotificationModesCalls } from "@openbot/team-client/host-feature-clients";
import {
  cancelHostUpdate,
  checkHostForUpdate,
  checkHostRelease,
  clearStorage,
  deleteHostedSite,
  deleteStoredFile,
  getAgentAdminSettings,
  getHostAgentAccess,
  getHostAgentMemoryLimit,
  getHostAuditLog,
  getHostClaudeContext,
  getHostPromptCacheTtl,
  getHostProviderEnvironment,
  getHostReleaseStatus,
  getHostRemoteChatContent,
  getHostTimezone,
  getHostUpdateStatus,
  getStorageUsage,
  listHostedSites,
  setHostAgentAccess,
  setHostAgentMemoryLimit,
  setHostClaudeContext,
  setHostPromptCacheTtl,
  setHostProviderEnvironment,
  setHostRemoteChatContent,
  setHostTimezone,
  setHostUpdateSettings,
  startHostUpdate,
  updateAgentAdminSettings,
} from "@openbot/team-client/team-admin-requests";
import { clearAgentContext, type TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { hostWalletCalls } from "@openbot/team-client/wallets-port";
import { classifyFailure } from "@openbot/telemetry";
import {
  Blocks,
  BookOpen,
  Bot,
  Bug,
  Button,
  CalendarClock,
  ChartArea,
  CheckCheck,
  closeTopModal,
  hasVisibleToasts,
  IconButton,
  ListChecks,
  MessageCircle,
  MessageCircleQuestionMark,
  openModalCount,
  PlainErrorText,
  Search,
  Settings,
  Sparkles,
  Store,
  toast,
} from "@openbot/ui";
import { modelNameOf } from "@openbot/ui/components/model-name";
import { accountUsageProviderRows } from "@openbot/ui/features/account/account-usage-view";
import { computeAgentAvatarMoods } from "@openbot/ui/features/agents/agent-avatar-mood";
import { createFirstAgentDraft, type FirstAgentDraft } from "@openbot/ui/features/agents/FirstAgentSetup";
import { createBillingStore } from "@openbot/ui/features/billing/billing-store";
import { createLicenseStore } from "@openbot/ui/features/billing/license-store";
import { unloadedHistory } from "@openbot/ui/features/conversation/ChatScrollRail";
import type { DiagramModelChoice } from "@openbot/ui/features/diagrams/DiagramNewAgentCard";
import { LeaveServerDialog } from "@openbot/ui/features/servers/LeaveServerDialog";
import { RestartServerDialog } from "@openbot/ui/features/servers/RestartServerDialog";
import type { ServerActionCallbacks } from "@openbot/ui/features/servers/ServerActionItems";
import {
  ConversationLoadNotice,
  ServerConnectionNotice,
  ServerPanelLoadNotice,
  serverWorkspacePhase,
} from "@openbot/ui/features/servers/ServerConnectionNotice";
import type { HiddenServer } from "@openbot/ui/features/servers/ServerMenu";
import { ChatAppsDialog } from "@openbot/ui/features/settings/ChatAppsDialog";
import type { SettingsPagePlacement } from "@openbot/ui/features/settings/SettingsDialogShell";
import { createSettingsHostedServersStore } from "@openbot/ui/features/settings/stores/hosted-servers-store";
import { Sidebar } from "@openbot/ui/features/sidebar/Sidebar";
import { SidebarCommunityCard } from "@openbot/ui/features/sidebar/SidebarCommunityCard";
import {
  computeSidebarAgentStates,
  sidebarAgentWaits,
  sidebarChannelWaits,
} from "@openbot/ui/features/sidebar/sidebar-agent-states";
import type { SidebarView } from "@openbot/ui/features/sidebar/sidebar-types";
import { PageRail, type PageRailPage } from "@openbot/ui/features/window/PageRail";
import type { PhoneMoreRow, PhoneMoreSection } from "@openbot/ui/features/workspace/PhoneScreens";
import { useText } from "@openbot/ui/text";
import { PHONE_LAYOUT_QUERY } from "@openbot/ui/utils";
import { Effect } from "effect";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Loading,
  lazy,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { actionToast } from "../../action-toast";
import { desktopAnalytics } from "../../analytics";
import { toAgentMessage } from "../../app-message-projection";
import { ProviderSignInDialogs } from "../../components/ProviderSignInDialogs";
import { globalSearchShortcutLabel, isGlobalSearchShortcut, keyboardShortcuts } from "../../global-search-shortcut";
import { ImageAnnotatorHost } from "../../image-annotator";
import { LayoutProvider, useLayout } from "../../layout";
import { AgentUsagePanel, RoutineFlowsCanvas, ScheduleView, ServerOnboarding, TasksView } from "../../lazy-views";
import { PlatformProvider } from "../../platform";
import { currentDevicePlatform, deviceSendShortcut } from "../../send-shortcut-preference";
import { WorkspaceFrame } from "../../WorkspaceFrame";
import { createUsageRefreshPoll } from "../account/usage-refresh-poll";
import { type NewAgentDraft, newAgentInput } from "../agents/agent-create-input";
import { type CreationPreference, resolveCreationModel } from "../agents/agent-creation-model";
import {
  claimErrorToast,
  plainAgentError,
  providerSignedOutError,
  readableAgentError,
} from "../agents/agent-error-text";
import { AGENT_SELECTION_STORAGE_KEY, webAgentSelectionKey, writeAgentSelection } from "../agents/agent-selection";
import { withHostAccountUsage, withHostProfileAccount } from "../agents/host-provider-accounts";
import { needsYouItems, withAttentionItems } from "../agents/needs-you";
import { createRemoteAgentAdmin, updateRemoteAgent } from "../agents/remote-agent-admin";
import type { ServerBrowserProfilesOptions } from "../browser/ServerBrowserProfilesPanel";
import { createBrowserProfilesStore } from "../browser/stores/browser-profiles-store";
import { ChannelErrorNotice } from "../channels/ChannelConversationParts";
import { createChannelConversation } from "../channels/channel-conversation";
import { readChannelSelection, writeChannelSelection } from "../channels/channel-selection";
import { ChannelsControllerProvider } from "../channels/channels-context";
import { createChannelsController } from "../channels/channels-controller";
import { globalSearchChannels } from "../channels/global-search-channels";
import { createConnectorRegistry, createConnectorSet } from "../connectors/connector-registry";
import { hostMessagingApi } from "../connectors/host-messaging-port";
import { Conversation } from "../conversation/Conversation";
import { clearStoredQueueEdit } from "../conversation/composer-draft";
import {
  accountComposerDraftsKey,
  readStoredComposerDrafts,
  writeComposerDraftsOnChange,
} from "../conversation/composer-draft-storage";
import { createServerConversationState, createStableConversationState } from "../conversation/conversation-controller";
import { ConversationControllerProvider } from "../conversation/conversation-controller-context";
import { composerDraftKey } from "../conversation/conversation-keys";
import type { AgentSettingsRequest } from "../conversation/conversation-types";
import { createMarketplaceAppAccess } from "../conversation/marketplace-app-access";
import { webEventRoutinesApi } from "../conversation/routine-webhooks-api";
import {
  teammateRequestsFor,
  teammateRequestViews,
  toastTeammateAnswerError,
  withTeammateAttention,
} from "../conversation/teammate-requests";
import { serverHasDashboard } from "../dashboard/dashboard-access";
import { createDashboardCardCount } from "../dashboard/dashboard-card-count";
import type { DashboardPort } from "../dashboard/dashboard-port";
import { dashboardUpdatePrompt } from "../dashboard/dashboard-prompt";
import { hostEfficiencyCalls } from "../efficiency/efficiency-port";
import { createEmailEnabled } from "../email/email-enabled";
import type { FilesPort } from "../files/files-port";
import { hostSetupProviderProps } from "../onboarding/host-setup-provider-props";
import { hostPortfolioCalls } from "../portfolio/portfolio-port";
import { createRoutineTimezonePrompt } from "../schedule/routine-timezone-prompt";
import type { ScheduleRoutine } from "../schedule/SchedulePanel";
import type { AddServerResume } from "../servers/AddServerOverlay";
import {
  createHostedUpsellOffline,
  HostedServerUpsell,
  hostedUpsellRoutineCreated,
  routineMadeThisSession,
} from "../servers/hosted-server-upsell-controller";
import { createRemoteChatContent, RemoteChatContentProvider } from "../servers/remote-chat-content";
import type { HostServerAuditCalls } from "../servers/ServerAuditSection";
import type { HostBackupsCalls } from "../servers/ServerBackupsPanel";
import type { HostCloudBackupsCalls } from "../servers/ServerCloudBackupsPanel";
import type { HostMemoryLimitCalls } from "../servers/ServerMemoryLimitSetting";
import type { HostNotificationModesAdminCalls } from "../servers/ServerNotificationModesSetting";
import type { HostAgentAccessCalls } from "../servers/ServerRolesSection";
import type { ServerHostedSitesOptions } from "../servers/ServerSettingsModal";
import type { HostTimezoneCalls } from "../servers/ServerTimezoneSetting";
import type { HostTurnLimitsCalls } from "../servers/ServerTurnLimitsSetting";
import type { HostUpdateCalls } from "../servers/ServerUpdatePanel";
import {
  remoteAdminServer,
  remoteUpdateServer,
  serverCanAdminister,
  serverRoleCanAdminister,
  serverSupportsCapability,
} from "../servers/server-capabilities";
import { createServerConnectionToast } from "../servers/server-connection-toast";
import {
  isServerSettingsSection,
  SERVER_SETTINGS_GROUPS,
  type ServerSettingsSection,
  type ServerSettingsTarget,
  serverSettingsTargetOf,
} from "../servers/server-settings-target";
import {
  offerServerUpdate,
  ServerUpdateDialogHost,
  serverUpdateBadge,
  showServerUpdate,
} from "../servers/server-update-flow";
import { licenseContactUs, trackLicenseEvent } from "../settings/license-analytics";
import type { HostProviderEnvironmentCalls } from "../settings/provider-environment";
import type { HostPromptCacheTtlCalls } from "../settings/provider-prompt-cache";
import { SettingsNav } from "../settings/SettingsNav";
import { settingsNavItems } from "../settings/settings-nav";
import { createCommunityCardVisibility } from "../sidebar/community-card";
import { createSidebarAlertCards, SidebarAlertCards } from "../sidebar/SidebarAlertCards";
import { hostStorageHygieneCalls, serverHasStorageHygiene } from "../storage-hygiene/storage-hygiene-port";
import { isReaderAuthor } from "../team/reader-identity";
import { hostTrustCalls } from "../trust/trust-port";
import { RailHelpMenu } from "../window/RailHelpMenu";
import { SettingsPageFrame } from "../window/SettingsPageFrame";
import { requestSettingsLeave } from "../window/settings-leave-guard";
import type { SettingsKind, WindowPage } from "../window/window-page";
import { createAgentMailboxesStore } from "../workspace/agent-mailboxes-store";
import { createConnectorAccessStore } from "../workspace/connector-access-store";
import { createOwnerAwayStore, ownerAwayQuietNow, ownerAwayWelcomeParts } from "../workspace/owner-away-store";
import { WorkspaceSidebarPane } from "../workspace/WorkspaceSidebarPane";
import { WorkspaceAgentFrame, WorkspaceChrome, WorkspaceMain } from "../workspace/WorkspaceView";
import { workspaceAttention } from "../workspace/workspace-attention";
import { WorkspaceProvider } from "../workspace/workspace-context";
import { createWorkspaceController, type WorkspaceController } from "../workspace/workspace-controller";
import { debugMode, toggleDebugMode } from "../workspace/workspace-debug";
import {
  AGENT_DM_PREFIX,
  conversationName,
  memberById,
  sameAgentStates,
  workspacePersonName,
} from "../workspace/workspace-model";
import { createWorkspaceSupport } from "../workspace/workspace-support";
import { workspaceViewLabel } from "../workspace/workspace-view-labels";
import { WebConnectComputer } from "./WebConnectComputer";
import { WebMobileNavigation, type WebMobilePane } from "./WebMobileNavigation";
import {
  PHONE_TAB_KEY,
  phoneTabOfState,
  phoneTabOfView,
  viewOfPhoneTab,
  WebPhoneShell,
  type WebPhoneTab,
} from "./WebPhoneShell";
import { createWebAccountCalls } from "./web-account";
import {
  WEB_ACCOUNT_SETTINGS_TABS,
  type WebAccountSettingsShortcut,
  type WebAccountSettingsTab,
  webAccountSettingsTabOf,
} from "./web-account-settings-tabs";
import { createWebAccountUsage } from "./web-account-usage";
import { createWebAgentImportCalls } from "./web-agent-import";
import { createWebArtifactThumbnails } from "./web-artifact-thumbnails";
import { clearWebAttachmentCache } from "./web-attachment-media";
import { openWebLink } from "./web-attachments";
import { createWebBillingCalls, createWebLicenseCalls } from "./web-billing";
import { webBitwardenConnectorPort } from "./web-bitwarden-connector";
import { createWebChannelsPort } from "./web-channels-runtime";
import { createWebChatApps } from "./web-chat-apps";
import { createWebWorkspace, type WebRuntimeFactory } from "./web-client-context";
import { createWebConversationRuntime } from "./web-conversation-runtime";
import { createWebConversationView } from "./web-conversation-view";
import { webEmailHost } from "./web-email";
import { createWebFileSaver } from "./web-file-download";
import { webGitHubConnectorPort } from "./web-github-connector";
import { webGoogleFlowConnectorPort } from "./web-google-flow-connector";
import { createWebHostedServers } from "./web-hosted-server-state";
import {
  formatWebLocation,
  parseLegacyWebMessageHash,
  parseWebLocation,
  sameTarget,
  type WebLocation,
  type WebLocationPage,
  type WebLocationTarget,
} from "./web-location";
import { createWebLocationHistory } from "./web-location-history";
import { webMachineCalls } from "./web-machine-calls";
import { createWebAgentTemplateCalls, createWebMarketplaceCalls } from "./web-marketplace";
import { webHostMessaging } from "./web-messaging-connector";
import { createWebServerNotifications } from "./web-notification-preferences";
import { createWebNotificationRouting } from "./web-notification-routing";
import { createWebNotificationSettings } from "./web-notification-settings";
import { requestWebNotificationPermission } from "./web-notifications";
import { webOnePasswordConnectorPort } from "./web-onepassword-connector";
import { createWebPaneHistory, paneOf, type WebPhoneLevel } from "./web-pane-history";
import { createWebProviderSettings, openWebDestination } from "./web-provider-admin";
import { createWebPush, webPushPreferences } from "./web-push";
import { webRoutineFlowsHost } from "./web-routine-flows";
import { webScheduleSource } from "./web-schedule";
import { readWebServerSelection, writeWebServerSelection } from "./web-server-selection";
import { createWebServerSettings } from "./web-server-settings";
import { createWebSwipeBack } from "./web-swipe-back";
import { webTasksSource } from "./web-tasks";
import { createWebTitleBadge } from "./web-title-badge";
import { createWebUsagePort } from "./web-usage-port";

const CONNECTING_STATUS: AgentStatus = {
  phase: "starting",
  cliVersion: null,
  auth: { kind: "unknown" },
  capabilities: { chat: "unavailable", browser: "unavailable", computerUse: "unavailable" },
  message: null,
  fullAccess: true,
};
/**
 * What the web client reports as its build. The browser has no main process to ask, and the web frame
 * uses the macOS geometry.
 */
const WEB_APP_INFO: AppInfo = { name: "OpenBot", version: "web", platform: "darwin", variant: "production" };
/** The account whose queue edit the browser may hold under `QUEUE_EDIT_STORAGE_KEY`. */
const QUEUE_EDIT_ACCOUNT_KEY = "openbot.web.queue-edit-account";

function newAgentAvatar(): Pick<FirstAgentDraft, "avatarSeed" | "avatarHue"> {
  const { avatarSeed, avatarHue } = createFirstAgentDraft();
  return { avatarSeed, avatarHue };
}

/** The pages of the connected host that cover the conversation. */
type HostPageView = "usage" | "schedule" | "tasks" | "dashboard" | "email";

type WebWorkspaceProps = {
  accountId: string;
  accountEmail?: string;
  accountName?: string | null;
  accountAvatarUrl?: string | null;
  accountFetch: typeof fetch;
  onSessionCheck: () => Promise<void>;
  /** True when the account session has ended, so closing sends no remote session end. */
  accountSessionEnded?: () => boolean;
  onLogout: () => Promise<void>;
  createRuntime?: WebRuntimeFactory | undefined;
  /** A shared agent that a `/app?agent=<id>` link named. The dialog installs it only on a press. */
  agentTemplateId?: string | null;
  onAgentTemplateClose?: () => void;
  /** An invitation that a `/app` link named. The join dialog opens on it and still asks before it joins. */
  inviteUrl?: string | null;
  onInviteClose?: () => void;
  /** A plugin listing that a `/app?plugin=<slug>` link named. The marketplace opens on it. */
  pluginSlug?: string | null;
  onPluginSlugConsumed?: () => void;
  /** True on a return from the Stripe Customer Portal. The Billing dialog opens on it. */
  billingReturn?: boolean;
  onBillingReturnConsumed?: () => void;
  /** The server of a return from Stripe Checkout. The add server dialog opens on its progress. */
  hostingReturn?: AddServerResume | null;
  onHostingReturnConsumed?: () => void;
  /** The chat that a notification link named, `/app?host=<id>&chat=<id>`. It opens once the host is connected. */
  chatLink?: { hostId: string; agentId: string; threadId?: string | null } | null;
  onChatLinkConsumed?: () => void;
  /** The interface language this browser keeps. Account settings change it. */
  language: AppLanguage;
  onChangeLanguage: (language: AppLanguage) => void;
  /** The theme this browser keeps. Account settings change it. */
  appearance: AppAppearance;
  onChangeAppearance: (appearance: AppAppearance) => void;
};

const WebAccountSettings = lazy(() => import("./WebAccountSettings"));
const WebAgentSettings = lazy(() =>
  import("./WebAgentSettings").then((module) => ({ default: module.WebAgentSettings })),
);
const BillingDialog = lazy(() =>
  import("@openbot/ui/features/billing/BillingDialog").then((module) => ({ default: module.BillingDialog })),
);
const LicenseSection = lazy(() =>
  import("@openbot/ui/features/billing/LicenseSection").then((module) => ({ default: module.LicenseSection })),
);
const AddServerOverlay = lazy(() =>
  import("../servers/AddServerOverlay").then((module) => ({ default: module.AddServerOverlay })),
);
const QuietHoursSettingsDialog = lazy(() =>
  import("../workspace/WorkspaceOwnerAway").then((module) => ({ default: module.QuietHoursSettingsDialog })),
);
const ChannelCreateOverlay = lazy(() =>
  import("../../WorkspaceOverlayViews").then((module) => ({ default: module.ChannelCreateOverlay })),
);
const GlobalSearchOverlay = lazy(() =>
  import("../../WorkspaceOverlayViews").then((module) => ({ default: module.GlobalSearchOverlay })),
);
const JoinServerOverlay = lazy(() =>
  import("../../WorkspaceOverlayViews").then((module) => ({ default: module.JoinServerOverlay })),
);
const MarketplaceOverlay = lazy(() =>
  import("../../WorkspaceOverlayViews").then((module) => ({ default: module.MarketplaceOverlay })),
);
const ServerSettingsOverlay = lazy(() =>
  import("../../WorkspaceOverlayViews").then((module) => ({ default: module.ServerSettingsOverlay })),
);
const DashboardScreen = lazy(() =>
  import("../dashboard/DashboardScreen").then((module) => ({ default: module.DashboardScreen })),
);
const EmailScreen = lazy(() => import("../email/EmailScreen").then((module) => ({ default: module.EmailScreen })));
const SharedAgentInstallOverlay = lazy(() =>
  import("../../WorkspaceOverlayViews").then((module) => ({ default: module.SharedAgentInstallOverlay })),
);

/** The page is the web client's own, `/app`: not a story or the site's preview. */
function ownsAddress(): boolean {
  return parseWebLocation(window.location.pathname) !== null;
}

/**
 * Makes a server open on the conversation of an address, not on the one it saved: the channel list
 * and the agent chat restore the saved selection when the server connects.
 */
function preselectLocation(accountId: string, hostId: string, location: WebLocation): void {
  const target = location.target;
  if (!target) return;
  writeChannelSelection(accountId, hostId, target.kind === "channel" ? target.channelId : null);
  if (target.kind === "agent")
    writeAgentSelection(AGENT_SELECTION_STORAGE_KEY, webAgentSelectionKey(accountId, hostId), target.agentId);
}

/**
 * The place that the address of the page names: a reload, a new tab, a shared link, or a message
 * link of an older web client (`#ws=`). The server and the conversation are saved first, so the
 * client connects to them and does not show the saved ones before.
 */
function takeStartLocation(accountId: string): WebLocation | null {
  if (!ownsAddress()) return null;
  const legacy = parseLegacyWebMessageHash(window.location.hash);
  if (legacy)
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  const location = legacy ?? parseWebLocation(window.location.pathname, window.location.search);
  if (!location || (!location.hostId && !location.space && !location.page)) return null;
  if (location.hostId) writeWebServerSelection(accountId, location.hostId);
  const hostId = location.hostId ?? readWebServerSelection(accountId);
  if (hostId) preselectLocation(accountId, hostId, location);
  return location;
}

export function WebWorkspace(props: WebWorkspaceProps) {
  return (
    <PlatformProvider appInfo={WEB_APP_INFO}>
      <LayoutProvider>
        <WebWorkspaceFrame {...props} />
      </LayoutProvider>
    </PlatformProvider>
  );
}

function WebWorkspaceFrame(props: WebWorkspaceProps) {
  const text = useText();
  const { t, sourceText } = text;
  const layout = useLayout();
  const [status, setStatus] = createSignal<AgentStatus>(CONNECTING_STATUS);
  const [models, setModels] = createSignal<ClientAgentModelOption[]>([]);
  /**
   * Each model read takes the next number. A list is shown only when no later read has been shown,
   * so a slow first read cannot replace the list that a ready status read again. A host change marks
   * every number up to now as shown, so a list read for the previous host is dropped.
   */
  let modelsRequest = 0;
  let modelsShown = 0;
  function showModels(request: number, list: ClientAgentModelOption[]): void {
    if (request <= modelsShown) return;
    modelsShown = request;
    setModels(list);
  }
  const startLocation = takeStartLocation(props.accountId);
  const workspace = createWebWorkspace(props, {
    onStatus: (next) => {
      setStatus(next);
      // As in the desktop app: a ready status can follow a provider sign-in or a new endpoint, so
      // the models are read again.
      if (next.phase !== "ready") return;
      const request = ++modelsRequest;
      workspace.runtime.models().then(
        (list) => showModels(request, list),
        () => undefined,
      );
    },
  });
  const notifications = createWebServerNotifications(props.accountId);
  // A stored queue edit holds message text of the account that opened it. Another account must not restore it.
  try {
    if (window.localStorage.getItem(QUEUE_EDIT_ACCOUNT_KEY) !== props.accountId) clearStoredQueueEdit();
    window.localStorage.setItem(QUEUE_EDIT_ACCOUNT_KEY, props.accountId);
  } catch {
    clearStoredQueueEdit();
  }
  /** As on desktop: the host shows the other members which agent this account is writing to. */
  function setTyping(agentId: string, typing: boolean): void {
    workspace.runtime.setTyping(typing ? agentId : null, typing);
  }
  // The same controller as `createConversationController`, but its drafts are stored under this account's
  // key, so a reload, an evicted tab or an expired session does not lose unsent text.
  const controller = {
    ...createStableConversationState({ onTypingChange: setTyping }),
    ...createServerConversationState(),
  };
  // A change of host keeps the files of a send that failed there, so Retry on the return still has them.
  workspace.runtime.holdDrafts?.(controller.pendingSends.heldAttachmentIds);
  const draftsKey = accountComposerDraftsKey(props.accountId);
  const storedDrafts = readStoredComposerDrafts(draftsKey);
  // After the first render: a signal that a component body writes would run the body again.
  onSettled(() => {
    // A restored queue edit keeps its own draft for the chat that it holds.
    controller.setDrafts((current) => ({ ...storedDrafts.agents, ...current }));
    controller.setChannelDrafts(storedDrafts.channels);
    // Copying a selection with a formula in it gives its LaTeX source, as on desktop; defer out of initial chunk.
    void import("katex/contrib/copy-tex").catch(() => undefined);
  });
  const draftStorage = writeComposerDraftsOnChange(
    {
      drafts: controller.drafts,
      channelDrafts: controller.channelDrafts,
      editingAgentId: controller.editingAgentId,
      editingServerId: controller.editingServerId,
      editingDraftBackup: controller.editingDraftBackup,
      unsentTexts: controller.pendingSends.unsentTexts,
    },
    draftsKey,
  );
  /**
   * Releases an open queue edit on the connected host first, so its message can run after sign-out.
   * When the host does not confirm, the stored edit stays for this account, which can release it after sign-in.
   */
  async function signOut() {
    const agentId = controller.editingAgentId();
    const deliveryId = controller.editingDeliveryId();
    const editId = controller.editingEditId();
    if (
      agentId &&
      deliveryId &&
      editId &&
      workspace.state.status === "online" &&
      controller.editingServerId() === workspace.state.host?.hostId
    ) {
      try {
        await workspace.runtime.editQueue({ agentId, action: "cancel", deliveryId, editId });
        // The controller stores an open edit when it closes. Clear it first, so sign-out leaves no text.
        controller.setEditingEditId(null);
        clearStoredQueueEdit();
      } catch {
        // Sign-out continues with the edit stored.
      }
    }
    await props.onLogout();
    // After the sign-out: a sign-out that fails keeps the account, so it keeps its drafts too.
    draftStorage.discard();
    // The images of the host's chats that this browser kept, so the next person here cannot read them.
    await clearWebAttachmentCache();
  }
  /** The host list was read and holds no computer to connect to. */
  const noHost = () => !workspace.state.host && (workspace.state.hostsLoaded || Boolean(workspace.state.hostsError));
  const hostOffline = () => !noHost() && !workspace.state.workspaceLoaded;
  // A host that restarts into an update drops the connection on purpose. That error is not news.
  const hostUpdating = () => workspace.state.hostRestart?.state === "restarting";
  createServerConnectionToast(() => {
    const host = workspace.state.host;
    return host
      ? {
          id: host.hostId,
          name: host.name,
          ready: workspace.state.status === "online",
          quiet: Boolean(
            !workspace.state.workspaceLoaded ||
              workspace.state.hostedSleep ||
              workspace.state.hostRestart?.state === "restarting" ||
              workspace.state.incompatibility,
          ),
        }
      : null;
  });
  // A solid effect runs its body for each new compute result, and the compute result is a new object each
  // time. The body compares with the last values itself: a retry that replaces the host object, or a
  // window focus that reads the host list again, must not clear what the user typed.
  let resetRevocation = untrack(() => workspace.state.revocationRevision);
  /** Undefined until the effect ran once; null while no host is open. */
  let resetHostId: string | null | undefined;
  createEffect(
    () => ({ host: workspace.state.host?.hostId ?? null, revocation: workspace.state.revocationRevision }),
    ({ host, revocation }) => {
      const revoked = revocation !== resetRevocation;
      // The first host of the page is no change: drafts that the browser restored belong to it.
      const hostChanged = resetHostId !== undefined && resetHostId !== null && host !== resetHostId;
      resetRevocation = revocation;
      resetHostId = host;
      // A reconnect to the same host keeps the errors: they say what still failed there.
      if (!revoked && !hostChanged) return;
      controller.setComposerErrors({});
      controller.setConversationErrors({});
      controller.setChannelDrafts({});
      if (!revoked) {
        // Drafts are kept per host, so the text waits for the person's return. The files do not:
        // the runtime discards the uploads of the host it leaves. A queue edit holds its message on
        // its host until Save or Cancel, so its draft stays whole, to release the hold on that host.
        const editAgentId = untrack(controller.editingAgentId);
        const editServerId = untrack(controller.editingServerId);
        const editKey =
          editAgentId && editServerId ? composerDraftKey({ agentId: editAgentId, serverId: editServerId }) : null;
        controller.setDrafts((drafts) =>
          Object.fromEntries(
            Object.entries(drafts).flatMap(([key, draft]) => {
              if (key === editKey) return [[key, draft]];
              return draft.text.trim() ? [[key, { ...draft, attachments: [] }]] : [];
            }),
          ),
        );
        if (editKey) return;
      }
      clearStoredQueueEdit();
      if (revoked) controller.setDrafts({});
      controller.setEditingDraftBackup(null);
      controller.setEditingOriginalAttachmentIds([]);
      controller.setEditingPendingSave(null);
      controller.setEditingAgentId(null);
      controller.setEditingServerId(null);
      controller.setEditingEditId(null);
      controller.setEditingDeliveryId(null);
    },
  );
  const [joinOpen, setJoinOpen] = createSignal(false);
  const hostedServers = createWebHostedServers({
    accountFetch: props.accountFetch,
    hosts: () => workspace.state.hosts,
    hostsLoaded: () => workspace.state.hostsLoaded,
    hostingReturn: () => props.hostingReturn,
    onHostingReturnConsumed: () => props.onHostingReturnConsumed?.(),
    onJoin: () => setJoinOpen(true),
  });
  const [creating, setCreating] = createSignal(false);
  /**
   * The open form is the server's first agent: a page, as part of setting the server up. A later
   * agent opens the New agent dialog over the pane, as on the desktop. Kept from the open on, so the
   * roster that the new agent fills does not switch the form while it saves.
   */
  const [creatingFirst, setCreatingFirst] = createSignal(true);
  /** The new agent form's avatar. The first-agent row in an empty sidebar shows it. */
  const [agentAvatar, setAgentAvatar] = createSignal(untrack(newAgentAvatar));
  const [mobilePane, setMobilePane] = createSignal<WebMobilePane>("conversation");
  /**
   * The tab of the phone's bottom bar. The history entry holds it, so a reload shows the tab that the
   * user had, also Chat and More, which no address names. The first place of the address takes it.
   */
  let restoredPhoneTab = ownsAddress() ? phoneTabOfState(window.history.state) : null;
  /** The list (a tab or More) that a reload showed: the place of the address stays under it. */
  let restoredOnList = ownsAddress() && ["workspace", "more"].includes(paneOf(window.history.state) ?? "");
  const [phoneTab, setPhoneTab] = createSignal<WebPhoneTab>(restoredPhoneTab ?? "today");
  const [settingsRequest, setSettingsRequest] = createSignal<AgentSettingsRequest | null>(null);
  const account = createMemo(() => ({
    id: props.accountId,
    email: props.accountEmail ?? "",
    name: props.accountName ?? null,
    avatarUrl: props.accountAvatarUrl ?? null,
  }));
  const accountCalls = createWebAccountCalls(props.accountFetch, props.onSessionCheck);
  const [accountSettingsOpen, setAccountSettingsOpen] = createSignal(false);
  /** The settings pages stay mounted after their first open, so a closed page gives the focus back, as on desktop. */
  const [accountSettingsLoaded, setAccountSettingsLoaded] = createSignal(false);
  const [serverSettingsLoaded, setServerSettingsLoaded] = createSignal(false);
  const usageReading = createWebAccountUsage({
    workspace,
    status,
    t,
  });
  /** The opened host has its own connection. Another host shows its status connection, as on mobile. */
  function hostState(hostId: string): ServerConnectionState {
    if (hostId === workspace.state.host?.hostId) return workspace.state.status;
    const state = workspace.state.hostStates[hostId];
    // Without status connections (no BroadcastChannel), nothing will report this host.
    if (!workspace.runtime.hosts) return "offline";
    return !state || state === "unknown" ? "connecting" : state;
  }
  const servers = createMemo<ServerSummary[]>(() =>
    workspace.orderedHosts().map((host) => {
      const active = host.hostId === workspace.state.host?.hostId;
      const incompatibility =
        active && workspace.state.incompatibility?.hostId === host.hostId ? workspace.state.incompatibility : null;
      const notice = notifications.state(host.hostId);
      return {
        id: host.hostId,
        name: host.name,
        kind: "remote",
        role: host.role,
        apiUrl: null,
        logoUrl: host.logoKey
          ? `/api/browser/v2/remote/hosts/${encodeURIComponent(host.hostId)}/logo?v=${encodeURIComponent(host.logoKey)}`
          : null,
        active,
        state: incompatibility ? "incompatible" : hostState(host.hostId),
        // Only the opened host has a known sleep state.
        hostedSleep: active ? workspace.state.hostedSleep : null,
        hostedIssue: active ? workspace.state.hostedIssue : null,
        hostedStart: active ? workspace.state.hostedStart : null,
        notificationsMuted: notice.muted,
        notificationsMutedUntil: notice.mutedUntil,
        notificationLevel: notice.level,
        remoteDesktopAvailable: false,
        ...(host.memberLimit === undefined ? {} : { memberLimit: host.memberLimit }),
        ...(host.hosted === undefined ? {} : { hosted: host.hosted }),
        ...(host.hidden === true ? { hidden: true } : {}),
        compatibility: {
          localAppVersion: "web",
          hostAppVersion: incompatibility?.hostAppVersion ?? null,
          localProtocol: { minimum: 3, maximum: 3 },
          hostProtocol: incompatibility?.hostProtocol ?? null,
          negotiatedProtocol: incompatibility ? null : 3,
          capabilities: workspace.state.capabilities,
        },
        issue: incompatibility
          ? { code: incompatibility.code, message: incompatibility.message, retryable: true }
          : null,
      };
    }),
  );
  const server = createMemo(() => servers().find((item) => item.active));
  const shownServers = createMemo(() => servers().filter((item) => item.active || item.hidden !== true));
  const hiddenServers = createMemo<HiddenServer[]>(() =>
    servers()
      .filter((item) => item.hidden === true)
      .map((item) => ({
        id: item.id,
        name: item.name,
        logoUrl: item.logoUrl,
        show: () => void changeServerHidden(item.id, false),
      })),
  );
  function canHideServer(serverId: string): boolean {
    if (!workspace.canHideHosts) return false;
    const target = servers().find((item) => item.id === serverId);
    if (!target || target.hidden === true) return false;
    return servers().some((item) => item.id !== serverId && item.hidden !== true);
  }
  async function changeServerHidden(serverId: string, hidden: boolean): Promise<void> {
    const host = workspace.state.hosts.find((item) => item.hostId === serverId);
    if (!host) return;
    try {
      await workspace.setHostHidden(host, hidden);
    } catch (error) {
      actionToast.error(t(hidden ? "server.rail.hideFailed" : "server.rail.showFailed", { name: host.name }), {
        error,
        report: { operation: "team", source: "action", cause_code: classifyFailure(error) },
      });
    }
  }
  async function hideServer(serverId: string): Promise<void> {
    if (!canHideServer(serverId)) return;
    if (workspace.state.host?.hostId === serverId) {
      const others = shownServers().filter((item) => item.id !== serverId);
      const other = others.find((item) => item.state === "online") ?? others[0];
      if (!other) return;
      chatHistory.userOpensServer(other.id);
      await connectServer(other.id);
      if (workspace.state.host?.hostId === serverId) return;
    }
    await changeServerHidden(serverId, true);
  }
  const blockedServer = createMemo(() => {
    const current = server();
    return current?.state === "incompatible" ? current : null;
  });
  /**
   * A web build that is older than its host, or a connection that no retry can fix, ends only with a new
   * page. The cached page can be that old build, so the notice offers a reload.
   */
  const reloadSuggested = () => {
    if (noHost() || workspace.state.status === "online") return false;
    if (blockedServer()) return workspace.state.incompatibility?.code === "client_update_required";
    // The full-screen notice of a workspace that never loaded has its own actions.
    return (
      workspace.state.workspaceLoaded &&
      workspace.state.recovery?.phase === "suspended" &&
      !workspace.state.hostedSleep &&
      !workspace.state.hostedIssue
    );
  };
  // A host that needs a newer client than this page reloads the page once, quietly: the cached page is
  // usually an old build, and the new one is already on the server. Once per ten minutes, so a host
  // that is really ahead of the web client shows the notice instead of reloading without end.
  createEffect(
    () => Boolean(blockedServer()) && workspace.state.incompatibility?.code === "client_update_required",
    (outdated) => {
      if (!outdated) return;
      const key = "openbot.web.update-reload-at";
      try {
        const last = Number(window.sessionStorage.getItem(key) ?? 0);
        if (Date.now() - last < 10 * 60_000) return;
        window.sessionStorage.setItem(key, String(Date.now()));
      } catch {
        return;
      }
      window.location.reload();
    },
  );
  // A phone shows the sidebar as a full pane, so it is never compact there.
  const phoneQuery = window.matchMedia?.(PHONE_LAYOUT_QUERY);
  const [phone, setPhone] = createSignal(phoneQuery?.matches ?? false);
  onSettled(() => {
    const update = (event: MediaQueryListEvent) => setPhone(event.matches);
    phoneQuery?.addEventListener("change", update);
    return () => phoneQuery?.removeEventListener("change", update);
  });
  const compact = () => !phone() && layout.leftPanelCompact();
  // On a phone the back button goes from a thread to its conversation and from a conversation to the
  // list, as in a native app. It also closes a dialog, the settings or a host page that covers the pane,
  // before it leaves the pane. It starts once the workspace controller exists (`phoneLevel`).
  const paneHistory = createWebPaneHistory({
    pane: () => phoneLevel(),
    setPane: (level) => setPhoneLevel(level),
    closeOverlay: closeOverlays,
    covered: () => untrack(overlayOpen),
  });
  onCleanup(paneHistory.stop);
  /** The Usage, Schedule or Tasks page of the connected host. As on desktop, it follows a host switch. */
  const [hostPage, setHostPage] = createSignal<{ view: HostPageView; trigger: HTMLElement | null } | null>(null);
  /** Only the connected host answers, so another host is connected first, as for its settings. */
  async function openHostPage(serverId: string, view: HostPageView, trigger: HTMLElement | null) {
    if (server()?.id !== serverId) {
      const host = workspace.state.hosts.find((item) => item.hostId === serverId);
      if (!host) return;
      chatHistory.userOpensServer(serverId);
      await workspace.connect(host);
      if (server()?.id !== serverId) return;
    }
    setMobilePane("conversation");
    setAccountSettingsOpen(false);
    serverSettings.setOpen(false);
    setHostPage({ view, trigger });
  }
  function closeHostPage() {
    const trigger = hostPage()?.trigger;
    setHostPage(null);
    queueMicrotask(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
  }
  const usageCalls = createWebUsagePort(workspace, hostRequest, servers);
  /**
   * Opens the agent of a notification. A notification about the agent's thread in a channel, such as a
   * question there, opens that channel, as the in-page notification does.
   */
  async function openNotified(hostId: string, agentId: string, threadId: string | null = null) {
    setMobilePane("conversation");
    if (hostId !== workspace.state.host?.hostId) {
      const host = workspace.state.hosts.find((item) => item.hostId === hostId);
      if (!host) return;
      // The first chat of the server does not take the entry of the chat on screen.
      chatHistory.userOpens({ hostId, kind: "agent", id: agentId });
      await workspace.connect(host);
    }
    if (workspace.state.host?.hostId !== hostId) return;
    const channel = threadId
      ? channelForThread(
          untrack(() => channels.state.channels),
          threadId,
        )
      : null;
    if (channel) {
      await openNotifiedChannel(hostId, channel.id);
      return;
    }
    if (workspace.state.agents.some((agent) => agent.id === agentId)) await select(agentId);
  }
  /** Opens the place that a notification names by its address, such as a message in a thread. */
  function openNotifiedAddress(path: string): boolean {
    const address = new URL(path, window.location.origin);
    const target = parseWebLocation(address.pathname, address.search);
    if (!target || (!target.hostId && !target.space)) return false;
    setMobilePane("conversation");
    locationHistory.go(target);
    return true;
  }
  // The host sends push notifications to this browser when the user turned them on for that host.
  const push = createWebPush({
    accountId: props.accountId,
    hostId: () => workspace.state.host?.hostId ?? null,
    online: () => workspace.state.status === "online",
    capabilities: () => workspace.state.capabilities,
    request: () => workspace.runtime.admin?.request,
    notificationState: notifications.state,
    locale: () => resolveLocale(props.language, navigator.language),
    onOpenChat: (hostId, agentId, link) => {
      if (link.path && openNotifiedAddress(link.path)) return;
      void openNotified(hostId, agentId, link.threadId);
    },
  });
  onSettled(() => push.listen());
  // The host knows only what this browser told it, so a new level, a mute or a language goes to it.
  createEffect(
    () => {
      const hostId = workspace.state.host?.hostId;
      return {
        online: workspace.state.status === "online",
        choices: hostId
          ? JSON.stringify(
              webPushPreferences(notifications.state(hostId), resolveLocale(props.language, navigator.language)),
            )
          : "",
      };
    },
    ({ online }) => {
      if (online) void push.sync();
    },
  );
  // A notification that opened the app names a chat. It opens once that host is connected.
  createEffect(
    () => ({
      link: props.chatLink,
      hostsLoaded: workspace.state.hostsLoaded,
      hostId: workspace.state.host?.hostId,
      loaded: workspace.state.workspaceLoaded,
    }),
    ({ link, hostsLoaded, hostId, loaded }) => {
      if (!link || !hostsLoaded) return;
      if (hostId === link.hostId && loaded) {
        props.onChatLinkConsumed?.();
        void openNotified(link.hostId, link.agentId, link.threadId ?? null);
      } else if (hostId !== link.hostId) {
        if (workspace.state.hosts.some((host) => host.hostId === link.hostId)) selectServer(link.hostId);
        else props.onChatLinkConsumed?.();
      }
    },
  );
  async function openNotifiedChannel(hostId: string, channelId: string) {
    setMobilePane("conversation");
    chatHistory.userOpens({ hostId, kind: "channel", id: channelId });
    if (hostId !== workspace.state.host?.hostId) {
      const host = workspace.state.hosts.find((item) => item.hostId === hostId);
      if (!host) return;
      await workspace.connect(host);
    }
    if (workspace.state.host?.hostId === hostId) await channels.open(channelId);
  }
  const noAgentIds: ReadonlySet<string> = new Set();
  const hiddenAgentIds = createMemo(() => new Set(workspace.state.userHiddenAgents.map((entry) => entry.agentId)));
  const {
    setMuted,
    setNotificationLevel,
    notifyChannelReplies,
    applyRules: applyNotificationRules,
    refreshRules,
  } = createWebNotificationRouting({
    workspace,
    notifications,
    t,
    onOpen: (hostId, agentId) => void openNotified(hostId, agentId),
    pushes: push.pushes,
    onOpenChannel: (hostId, channelId) => void openNotifiedChannel(hostId, channelId),
    readRules: workspace.runtime.notificationRules,
    hiddenAgentIds: (hostId) => (hostId === workspace.state.host?.hostId ? hiddenAgentIds() : noAgentIds),
    // The bell's levels and the mutes are the open host's; another host's are not loaded.
    conversationQuiet: (hostId, conversationId) =>
      workspaceOn() &&
      hostId === workspace.state.host?.hostId &&
      workspaceController.notifyLevel(conversationId) !== null,
    // The owner's quiet hours and focus, known for the open host only. The host applies them to the
    // owner alone, so an admin's page still tells.
    ownerQuiet: (hostId) => {
      if (hostId !== workspace.state.host?.hostId || workspace.state.host?.role !== "owner") return false;
      return ownerAwayQuietNow(ownerAway.state());
    },
    // Only the open host has a channel list. A prompt of another host names the agent only.
    channelForThread: (hostId, threadId) =>
      hostId === workspace.state.host?.hostId
        ? channelForThread(
            untrack(() => channels.state.channels),
            threadId,
          )
        : null,
  });
  const onlineHostIds = createMemo(() =>
    servers()
      .filter((item) => item.state === "online")
      .map((item) => item.id)
      .join("\n"),
  );
  createEffect(onlineHostIds, (ids, previous) => {
    const before = new Set(previous ? previous.split("\n") : []);
    for (const hostId of ids ? ids.split("\n") : []) if (!before.has(hostId)) refreshRules(hostId);
  });
  const notificationSettings = createWebNotificationSettings({
    visible: accountSettingsOpen,
    servers,
    runtime: workspace.runtime,
    onRulesWritten: applyNotificationRules,
  });
  onCleanup(
    workspace.onHostEvent((event) => {
      const hostId = server()?.id;
      if (!hostId) return;
      if (event.type === "notification-rules-changed") {
        applyNotificationRules(hostId, event.rules);
        notificationSettings.rules.applyRules(hostId, event.rules);
      } else if (event.type === "agents-changed" || event.type === "channels-changed") {
        notificationSettings.rules.reloadQuietly(hostId);
      }
    }),
  );
  const [searchOpen, setSearchOpen] = createSignal(false);
  const communityCard = createCommunityCardVisibility();
  const [messageFocusRequest, setMessageFocusRequest] = createSignal<{
    agentId: string;
    messageId: string;
    nonce: number;
  } | null>(null);
  onSettled(() => {
    const toggleSearch = (event: KeyboardEvent) => {
      if (event.isComposing || !isGlobalSearchShortcut(event)) return;
      // In workspace mode, WorkspaceKeyboard's switcher owns Cmd/Ctrl+K unless global search is already open.
      if (!untrack(searchOpen) && (untrack(workspaceOn) || untrack(overlayOpen))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setSearchOpen((open) => !open);
    };
    window.addEventListener("keydown", toggleSearch, { capture: true });
    return () => window.removeEventListener("keydown", toggleSearch, { capture: true });
  });
  async function searchAllMessages(query: string, cursor?: string) {
    if (workspace.state.status !== "online") return { results: [], nextCursor: null };
    const page = await workspace.runtime.search(undefined, query, cursor);
    return {
      results: page.results.map((result) => ({
        agentId: result.agentId,
        message: toAgentMessage(result.message, result.agentId),
      })),
      total: page.total,
      nextCursor: page.nextCursor,
    };
  }
  /** Opens an agent at one message, for a global search result and a stored file's message. */
  async function openMessage(agentId: string, messageId: string) {
    setMobilePane("conversation");
    await workspace.run(async () => {
      await select(agentId);
      if (workspace.state.selectedId !== agentId) return;
      await workspace.openSearchMessage(messageId);
      setMessageFocusRequest({ agentId, messageId, nonce: Date.now() });
    });
  }
  /**
   * The admin requests of the connected host. A call for another server is refused, not redirected.
   * A refusal is a rejected request, never a throw: callers start these from effects, where a throw
   * halts the whole page instead of failing one call.
   */
  function hostRequest(serverId?: string): TeamApiRequest {
    const admin = workspace.runtime.admin;
    const current = untrack(server);
    const refused = () => Promise.reject(new Error(t("webClient.error.connectServerFirst")));
    if (!admin || !current || (serverId !== undefined && serverId !== current.id)) return refused;
    const pinnedId = current.id;
    return (method, path, decode, body) => {
      if (untrack(server)?.id !== pinnedId) return refused();
      return admin.request(method, path, decode, body);
    };
  }
  // The events routes answer only an owner or admin. A member keeps the released routine routes.
  const eventsEnabled = () =>
    workspace.state.capabilities.includes(EVENTS_CAPABILITY) && canAdministerServer(workspace.state.host?.role);
  // The same owner or admin reads and saves `missedPolicy` and the missed-run history on such a host.
  const routineRecoveryEnabled = () =>
    eventsEnabled() && workspace.state.capabilities.includes(ROUTINE_RECOVERY_CAPABILITY);
  // The same owner or admin asks such a host to send a test event to a webhook routine.
  const webhookTestsEnabled = () => eventsEnabled() && workspace.state.capabilities.includes(WEBHOOK_TESTS_CAPABILITY);
  const providerAdmin = createWebProviderSettings({
    server: () => (workspace.runtime.admin ? server() : undefined),
    request: hostRequest,
    status,
    setStatus,
    readStatus: () => workspace.runtime.status(),
    browser: workspace.runtime.browser,
    agents: () => workspace.profiles(),
  });
  onCleanup(
    workspace.onHostEvent((event) => {
      if (event.type === "provider-accounts-changed") providerAdmin.hostAccounts.changed(event.parts);
    }),
  );
  const providerSettings = providerAdmin.settings;
  /** The usage of the providers' own sign-ins, with that of the host's other accounts. */
  const accountUsage = () => withHostAccountUsage(usageReading.accountUsage(), providerAdmin.hostAccounts.limits());
  /** The plan limits of each provider account, for the rings of the rail. */
  const usageRows = createMemo(() => accountUsageProviderRows(accountUsage(), providerAdmin.status().providers, text));
  // As on desktop. The first reading for a target comes from `createWebAccountUsage`.
  createUsageRefreshPoll({
    target: () => (usageReading.usageReady() ? usageReading.usageTargetKey() : null),
    refreshAtStart: false,
    refresh: () => {
      void providerAdmin.hostAccounts.refreshUsage().catch(() => undefined);
      void usageReading.refreshUsage().catch(() => undefined);
    },
  });
  const connectFromComposer = (provider: AgentProviderId) =>
    providerSettings()?.connection?.connect(provider, "composer");
  /** Whether the composer's sign-in notice can connect the agent's provider from this tab. */
  const composerSignIn = () => {
    const provider = conversationAgent()?.provider;
    return (
      provider !== undefined &&
      isKnownAgentProvider(provider) &&
      (providerSettings()?.connection?.connectKind(provider) ?? null) !== null
    );
  };
  const runtime = createWebConversationRuntime(
    workspace.runtime,
    () => workspace.state.host?.hostId ?? "",
    workspace.runtime.admin ? () => hostRequest() : undefined,
    workspace.onHostEvent,
    eventsEnabled,
    () =>
      workspace.state.capabilities.includes("agent-session-settings-v1") &&
      canAdministerServer(workspace.state.host?.role),
    () =>
      workspace.state.capabilities.includes(SIGN_IN_RELAY_CAPABILITY) &&
      canAdministerServer(workspace.state.host?.role),
    routineRecoveryEnabled,
    () => workspace.state.capabilities.includes(SIDE_QUESTION_CAPABILITY),
    webhookTestsEnabled,
    () => workspace.state.capabilities.includes(BROWSER_PROFILES_CAPABILITY),
    () => eventsEnabled() && workspace.state.capabilities.includes(EVENT_CHECKS_CAPABILITY),
    () => workspace.state.capabilities.includes(EVENT_CHECK_API_CAPABILITY),
    () => workspace.state.capabilities.includes(EVENT_CHECK_DELIVERY_CAPABILITY),
    () => workspace.state.status === "online",
  );
  const remoteAgentAdmin = createRemoteAgentAdmin(
    () => {
      const current = server();
      const agent = workspace.selected();
      return current && agent ? { server: current, agentId: agent.id, updatedAt: agent.updatedAt ?? null } : null;
    },
    () => ({
      getAgentHostSettings: (agentId, serverId) =>
        hostRequest(serverId)("POST", AGENT_HOST_SETTINGS_ROUTES.settings, decodeAgentHostSettings, { agentId }),
      updateAgentHostSettings: (input, serverId) =>
        hostRequest(serverId)("POST", AGENT_HOST_SETTINGS_ROUTES.update, decodeAgentHostSettings, { ...input }),
      getAgentBackupModels: (agentId, serverId) =>
        hostRequest(serverId)("POST", AGENT_BACKUP_MODELS_ROUTES.settings, decodeAgentBackupModelSettings, {
          agentId,
        }),
      updateAgentBackupModels: ({ agentId, backupModels }, serverId) =>
        hostRequest(serverId)("POST", AGENT_BACKUP_MODELS_ROUTES.update, decodeAgentBackupModelSettings, {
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
      getAgentTaskLimit: (agentId, serverId) =>
        hostRequest(serverId)("POST", AGENT_TASK_LIMIT_ROUTES.settings, decodeAgentTaskLimitSettings, { agentId }),
      updateAgentTaskLimit: ({ agentId, taskLimit }, serverId) =>
        hostRequest(serverId)("POST", AGENT_TASK_LIMIT_ROUTES.update, decodeAgentTaskLimitSettings, {
          agentId,
          taskLimit,
        }),
      getAgentAdminSettings: (agentId, serverId) =>
        runTeamEffect(
          getAgentAdminSettings(hostRequest(serverId), agentId).pipe(Effect.mapError((error) => error.cause)),
        ),
      updateAgentAdminSettings: (input, serverId) =>
        runTeamEffect(
          updateAgentAdminSettings(hostRequest(serverId), input).pipe(Effect.mapError((error) => error.cause)),
        ),
    }),
  );
  /** The Team API agent summary has no access, so the agent shows the host's answer. */
  const conversationAgent = createMemo(() => {
    const selected = workspace.selected();
    const host = providerAdmin.hostAccounts.host();
    const agent = selected && host ? withHostProfileAccount(selected, host) : selected;
    const settings = remoteAgentAdmin.settings();
    const automation = remoteAgentAdmin.automation();
    const backupModels = remoteAgentAdmin.backupModels();
    const usageLimitReturn = remoteAgentAdmin.usageLimitReturn();
    const taskLimit = remoteAgentAdmin.taskLimit();
    return agent
      ? {
          ...agent,
          ...(settings ? { access: settings.access } : {}),
          ...(automation === undefined ? {} : { allowAutomation: automation }),
          ...(backupModels ? { backupModels } : {}),
          ...(usageLimitReturn ? { usageLimitReturn } : {}),
          ...(typeof taskLimit === "number" ? { taskLimit } : {}),
        }
      : agent;
  });
  const serverSettings = createWebServerSettings({
    server,
    admin: () => workspace.runtime.admin,
    presence: () => workspace.state.presence,
    refreshHosts: () => workspace.refreshHosts(),
    relaySupported: () => workspace.state.capabilities.includes(SIGN_IN_RELAY_CAPABILITY),
  });
  const tasksSupported = () => workspace.state.capabilities.includes(AGENT_TASKS_CAPABILITY);
  const dashboardAllowed = () => serverHasDashboard(server());
  const emailAllowed = () => workspace.state.capabilities.includes(EMAIL_CAPABILITY);
  const emailHost = webEmailHost({
    request: () => hostRequest(),
    download: () => hostRequest(),
    importFiles: (data) => runtime.agent.importAttachmentData(data, server()?.id ?? ""),
    discardFile: (id) => runtime.agent.discardDraftAttachment(id, server()?.id ?? ""),
    onHostEvent: workspace.onHostEvent,
  });
  const emailServerId = createMemo(() => (emailAllowed() ? server()?.id : undefined));
  const emailSwitch = createEmailEnabled(
    createMemo(() => (emailServerId() === undefined ? undefined : { ...emailHost })),
  );
  const emailSupported = () => emailAllowed() && emailSwitch.enabled() === true;
  /** The page in the card, as on desktop. The compatibility screen wins over the host pages, so its Retry stays in reach. */
  const page = createMemo<WindowPage>(() => {
    if (serverSettings.state.open && server()) return "server-settings";
    if (accountSettingsOpen()) return "settings";
    const host = hostPage();
    if (!host || !server() || blockedServer()) return "agents";
    if (host.view === "tasks" && !tasksSupported()) return "agents";
    if (host.view === "dashboard" && !dashboardAllowed()) return "agents";
    if (host.view === "email" && !emailSupported()) return "agents";
    return host.view;
  });
  createEffect(
    () => ({
      view: hostPage()?.view ?? null,
      loaded: workspace.state.workspaceLoaded,
      tasks: tasksSupported(),
      dashboard: dashboardAllowed(),
      emailUnsupported:
        hostPage()?.view === "email" &&
        workspace.state.status === "online" &&
        (!emailAllowed() || emailSwitch.enabled() === false),
    }),
    ({ view, loaded, tasks, dashboard, emailUnsupported }) => {
      if ((loaded && ((view === "tasks" && !tasks) || (view === "dashboard" && !dashboard))) || emailUnsupported)
        setHostPage(null);
    },
  );
  /** Whether a page other than the agents covers the conversation. A message there is not seen. */
  const pageCovered = () => page() !== "agents";
  /**
   * As on desktop: the Tasks page shows in the middle pane, and wins over the other panes. The agent list
   * is hidden each time the page opens, until the user shows it. A row of the list closes the page, as
   * each row calls `showAgents`.
   */
  const tasksOpen = () => page() === "tasks";
  const [tasksAgentsOpen, setTasksAgentsOpen] = createSignal(false);
  createEffect(page, (next) => {
    if (next !== "tasks") setTasksAgentsOpen(false);
  });
  /** The list stays while a connection screen covers the page: the screen does not span the sidebar. */
  const tasksAgentsHidden = () =>
    tasksOpen() &&
    !tasksAgentsOpen() &&
    workspace.state.status === "online" &&
    !workspace.state.panelsFailed &&
    !hostOffline() &&
    !blockedServer();
  /** Shows the agents and closes the other pages. */
  function showAgents() {
    setAccountSettingsOpen(false);
    serverSettings.setOpen(false);
    setHostPage(null);
  }
  /** The tab of the account settings that shows, as the address named it or the user picked it. */
  const [accountSettingsSection, setAccountSettingsSection] = createSignal<WebAccountSettingsTab | null>(null);
  const [accountSettingsRestoreTarget, setAccountSettingsRestoreTarget] = createSignal<HTMLElement | null>(null);
  let accountSettingsRestoreFrame: number | undefined;
  onCleanup(() => {
    if (accountSettingsRestoreFrame !== undefined) window.cancelAnimationFrame(accountSettingsRestoreFrame);
  });
  createEffect(accountSettingsOpen, (open, previous) => {
    if (!previous || open) return;
    const target = untrack(accountSettingsRestoreTarget);
    setAccountSettingsRestoreTarget(null);
    if (!target?.isConnected || untrack(page) !== "agents") return;
    if (accountSettingsRestoreFrame !== undefined) window.cancelAnimationFrame(accountSettingsRestoreFrame);
    accountSettingsRestoreFrame = window.requestAnimationFrame(() => {
      accountSettingsRestoreFrame = window.requestAnimationFrame(() => {
        accountSettingsRestoreFrame = undefined;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        if (target.isConnected) target.focus({ preventScroll: true });
      });
    });
  });
  function openAccountSettings(section: WebAccountSettingsTab | null = null, trigger: HTMLElement | null = null) {
    if (trigger || !untrack(accountSettingsOpen)) {
      const opener =
        trigger ??
        (untrack(() => serverSettings.state.open)
          ? untrack(serverSettings.restoreTarget)
          : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null);
      setAccountSettingsRestoreTarget(opener);
    }
    setAccountSettingsSection(section);
    // On a phone the page shows in the conversation pane.
    setMobilePane("conversation");
    setHostPage(null);
    serverSettings.setOpen(false);
    setAccountSettingsLoaded(true);
    // The server's settings mount too, so the one section list knows which sections the host has.
    if (server()) setServerSettingsLoaded(true);
    setAccountSettingsOpen(true);
  }
  /** The elements of the settings page that the settings panel shows in. The page sets them. */
  const [settingsMounts, setSettingsMounts] = createSignal<SettingsPagePlacement | undefined>();
  /**
   * Where the panel of a settings page shows, or nothing while that page is not on screen. The page
   * draws the one section list itself, so a panel gets only the content column.
   */
  function settingsPlacement(kind: SettingsKind): SettingsPagePlacement | undefined {
    const mounts = settingsMounts();
    if (!mounts || page() !== (kind === "personal" ? "settings" : "server-settings")) return undefined;
    return { content: mounts.content };
  }
  /** The sections of the open server, as its settings report them for the one section list. */
  const [serverSections, setServerSections] = createSignal<ServerSettingsSection[]>([]);
  /** The server section on screen: the one asked for, or the first section of the group asked for. */
  const shownServerSection = (): ServerSettingsSection => {
    const target = serverSettingsSection();
    if (target && isServerSettingsSection(target)) return target;
    const group = SERVER_SETTINGS_GROUPS.find((item) => item.id === target);
    return group?.sections.find((section) => serverSections().includes(section)) ?? "general";
  };
  const scheduleSource = webScheduleSource(workspace, hostRequest);
  const tasksSource = webTasksSource(workspace, hostRequest);
  const marketplaceCalls = createWebMarketplaceCalls(
    props.accountFetch,
    hostRequest,
    () => workspace.state.capabilities,
  );
  // The host's connectors, for an owner or admin. The web client has no computer of its own.
  const connectorTarget = createMemo(() => remoteAdminServer(server(), CONNECTORS_CAPABILITY));
  const githubPort = webGitHubConnectorPort(() => hostRequest());
  const onePasswordPort = webOnePasswordConnectorPort(() => hostRequest());
  const bitwardenPort = webBitwardenConnectorPort(() => hostRequest());
  const googleFlowPort = webGoogleFlowConnectorPort(() => hostRequest());
  const webMessaging = webHostMessaging(hostRequest, () =>
    workspace.state.capabilities.includes(DISCORD_ACCESS_CAPABILITY),
  );
  onCleanup(webMessaging.dispose);
  const connectors = createConnectorRegistry(server, {
    computer: {},
    server: createConnectorSet(
      {
        github: () => githubPort,
        onePassword: () => onePasswordPort,
        bitwarden: () => bitwardenPort,
        googleFlow: {
          port: () => googleFlowPort,
          liveView: () => ({
            runtime: workspace.runtime.browser,
            clipboard: workspace.state.capabilities.includes("browser-view-clipboard"),
          }),
        },
        messaging: hostMessagingApi(
          () => connectorTarget()?.id,
          () => webMessaging.api,
        ),
      },
      { agents: workspace.profiles, hostName: () => server()?.name },
    ),
  });
  /** The app that a suggestion card opens in Marketplace. A plugin link from the address comes in props. */
  const [suggestedApp, setSuggestedApp] = createSignal<{ appId: string; connect: boolean } | null>(null);
  const agentTemplateCalls = createWebAgentTemplateCalls(props.accountFetch, hostRequest);
  const [marketplaceOpen, setMarketplaceOpen] = createSignal(false);
  // A sign-in can change in another tab, so each window reads the connectors again when it opens.
  createEffect(
    () => marketplaceOpen() || serverSettings.state.open,
    (open) => {
      if (open) connectors.reload();
    },
  );
  // Which app accounts each chat may use, for an owner or admin of a host with chat permissions.
  const chatApps = createWebChatApps(hostRequest);
  const chatAppsSupported = () =>
    workspace.runtime.admin !== undefined && workspace.state.capabilities.includes(MCP_CHAT_CAPABILITY);
  /* What the host holds of a suggested app, so its card tells whether this chat can use it. */
  const appAccess = createMarketplaceAppAccess({
    calls: () => marketplaceCalls,
    serverId: () => (workspace.runtime.admin ? server()?.id : undefined),
    agentId: () => workspace.state.selectedId ?? undefined,
  });
  /* Connecting an app, allowing it or turning it off happens in these two windows. */
  createEffect(
    () => marketplaceOpen() || chatApps.state.open,
    (open, previous) => {
      if (previous && !open) appAccess.refresh();
    },
  );
  // A link opens its overlay once it has arrived, which can be after sign-in.
  createEffect(
    () => props.inviteUrl,
    (inviteUrl) => {
      if (inviteUrl) setJoinOpen(true);
    },
  );
  createEffect(
    () => props.pluginSlug,
    (slug) => {
      if (slug) setMarketplaceOpen(true);
    },
  );
  const [billingOpen, setBillingOpen] = createSignal(false);
  const [billingLoaded, setBillingLoaded] = createSignal(false);
  createEffect(billingOpen, (open) => {
    if (open) setBillingLoaded(true);
  });
  const [addServerLoaded, setAddServerLoaded] = createSignal(false);
  createEffect(
    () => hostedServers.addServer() !== null,
    (open) => {
      if (open) setAddServerLoaded(true);
    },
  );
  const billingCalls = createWebBillingCalls(props.accountFetch);
  const billing = createBillingStore(() => billingCalls, billingOpen);
  const licenseCalls = createWebLicenseCalls(props.accountFetch);
  const license = createLicenseStore(() => licenseCalls, billingOpen, trackLicenseEvent);
  // The web client has no Hosted servers settings, so a server whose plan ended is renewed or deleted in Billing.
  const billingHostedServers = createSettingsHostedServersStore(
    {
      get open() {
        return billingOpen();
      },
      hostedServersApi: hostedServers.calls,
    },
    billingOpen,
  );
  /** Billing holds the hosted servers on the web, so the server menu deletes a server there. */
  function deleteHostedServer(serverId: string): void {
    setBillingOpen(true);
    billingHostedServers.requestDeleteById(serverId);
  }
  /** The joined server that the leave confirmation asks about, and the element that asked. */
  const [leaveRequest, setLeaveRequest] = createSignal<{
    hostId: string;
    trigger: HTMLElement | null;
    removeOwned?: boolean;
  } | null>(null);
  const leaveServer = createMemo(() => servers().find((item) => item.id === leaveRequest()?.hostId) ?? null);
  // A server that leaves the list in another way ends the request, so it does not open again on a rejoin.
  createEffect(
    () => leaveRequest() !== null && leaveServer() === null,
    (gone) => {
      if (gone) setLeaveRequest(null);
    },
  );
  async function leaveHost(): Promise<void> {
    const host = workspace.state.hosts.find((item) => item.hostId === leaveRequest()?.hostId);
    if (!host) return;
    if (leaveRequest()?.removeOwned) await workspace.removeOwnedHost(host);
    else await workspace.leaveHost(host);
  }
  /** The hosted server that the restart confirmation asks about, and the element that asked. */
  const [restartRequest, setRestartRequest] = createSignal<{ hostId: string; trigger: HTMLElement | null } | null>(
    null,
  );
  const restartServer = createMemo(() => servers().find((item) => item.id === restartRequest()?.hostId) ?? null);
  createEffect(
    () => restartRequest() !== null && restartServer() === null,
    (gone) => {
      if (gone) setRestartRequest(null);
    },
  );
  async function restartHost(): Promise<void> {
    const hostId = restartRequest()?.hostId;
    if (hostId) await hostedServers.calls.restart(hostId);
  }
  createEffect(
    () => props.billingReturn,
    (billingReturn) => {
      if (!billingReturn) return;
      setBillingOpen(true);
      props.onBillingReturnConsumed?.();
    },
  );
  const saveFile = createWebFileSaver();
  const machineCalls = webMachineCalls(hostRequest, (capability) => workspace.state.capabilities.includes(capability));
  const dashboardCalls = (): DashboardPort => ({
    storage: machineCalls.storage,
    onDashboardChanged: (_serverId, listener) =>
      workspace.onHostEvent((event) => {
        if (event.type === "dashboard-changed") listener(event.cards);
      }),
  });
  const dashboardCards = createDashboardCardCount(() => {
    const id = server()?.id;
    return id !== undefined && dashboardAllowed() ? id : null;
  }, dashboardCalls);
  const dashboardAgentName = (agentId: string) => workspace.profiles().find((profile) => profile.id === agentId)?.name;
  function askDashboardUpdate(serverId: string, card: DashboardCard): void {
    const prompt = dashboardUpdatePrompt(card);
    void select(card.agentId).then(() => controller.appendPluginPrompt({ serverId, agentId: card.agentId }, prompt));
  }
  function dashboardRailAction(): ((button: HTMLElement) => void) | undefined {
    if (!dashboardAllowed()) return undefined;
    return (button) => {
      const id = server()?.id;
      if (id) void openHostPage(id, "dashboard", button);
    };
  }
  function emailRailAction(): ((button: HTMLElement) => void) | undefined {
    if (!emailSupported()) return undefined;
    return (button) => {
      const id = server()?.id;
      if (id) void openHostPage(id, "email", button);
    };
  }
  const storageHygieneCalls = hostStorageHygieneCalls(() => hostRequest());
  const efficiencyCalls = hostEfficiencyCalls(() => hostRequest());
  const portfolioCalls = hostPortfolioCalls(() => hostRequest());
  const trustCalls = hostTrustCalls(() => hostRequest());
  const handsFreeCalls = hostHandsFreeCalls(() => hostRequest());
  const walletCalls = hostWalletCalls(() => hostRequest());
  const mailReadCalls = hostMailReadCalls(() => hostRequest());
  const storageCalls: FilesPort = {
    agent: { listAgents: () => workspace.runtime.listAgents() },
    hostAdmin: machineCalls.hostAdmin,
    storage: {
      getDisk: machineCalls.storage.getDisk,
      getMachineMetrics: machineCalls.storage.getMachineMetrics,
      // The host names previews with the desktop `openbot-attachment:` scheme, as it does in chat.
      getUsage: async (input, serverId) => {
        const usage = await runTeamEffect(
          getStorageUsage(hostRequest(serverId), input).pipe(Effect.mapError((error) => error.cause)),
        );
        return { ...usage, files: usage.files.map((file) => ({ ...file, previewUrl: null })) };
      },
      deleteFile: (input, serverId) =>
        runTeamEffect(deleteStoredFile(hostRequest(serverId), input).pipe(Effect.mapError((error) => error.cause))),
      clear: (input, serverId) =>
        runTeamEffect(clearStorage(hostRequest(serverId), input).pipe(Effect.mapError((error) => error.cause))),
      // A stored file is an attachment. The browser has no app to open it in, so it downloads.
      openFile: async (input, serverId) => {
        const current = untrack(server);
        if (!workspace.runtime.admin || !current || (serverId !== undefined && serverId !== current.id))
          throw new Error(t("webClient.error.connectServerFirst"));
        saveFile(await workspace.runtime.download(input.fileId));
      },
    },
  };
  const alertCards = createSidebarAlertCards(server, () => machineCalls);
  createEffect(
    () => serverSettings.state.open,
    (open, wasOpen) => {
      if (!open && wasOpen) alertCards.refresh();
    },
  );
  const remoteChatContent = createRemoteChatContent({
    getRemoteChatContent: async (serverId) => {
      if (workspace.state.capabilities.length === 0) throw new Error("The host is not connected yet.");
      if (!workspace.state.capabilities.includes(REMOTE_CHAT_CONTENT_CAPABILITY)) return { enabled: true };
      return runTeamEffect(
        getHostRemoteChatContent(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause)),
      );
    },
    setRemoteChatContent: async (enabled, serverId) =>
      runTeamEffect(
        setHostRemoteChatContent(hostRequest(serverId), enabled).pipe(Effect.mapError((error) => error.cause)),
      ),
    onRemoteChatContent: (listener) =>
      workspace.onHostEvent((event) => {
        if (event.type === "remote-chat-content") listener({ serverId: event.serverId, enabled: event.enabled });
      }),
  });
  onCleanup(remoteChatContent.dispose);
  createEffect(
    () => (workspace.state.capabilities.length > 0 ? server()?.id : undefined),
    (serverId) => {
      if (serverId) void remoteChatContent.load(serverId);
    },
  );
  const hostServerAuditCalls: HostServerAuditCalls = {
    getAuditLog: async (serverId) =>
      runTeamEffect(getHostAuditLog(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
  };
  const hostedSiteCalls: ServerHostedSitesOptions["api"] = {
    list: async (serverId) =>
      runTeamEffect(listHostedSites(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    delete: async ({ siteId }, serverId) =>
      runTeamEffect(deleteHostedSite(hostRequest(serverId), siteId).pipe(Effect.mapError((error) => error.cause))),
  };
  const agentImportCalls = createWebAgentImportCalls({
    request: hostRequest,
    listAgents: () => workspace.runtime.listAgents(),
    saveFile,
  });
  const memberUpdateAccess = () => !serverRoleCanAdminister(server());
  const hostUpdateCalls: HostUpdateCalls = {
    getReleaseStatus: async (serverId) =>
      workspace.state.capabilities.includes(HOST_RELEASE_CAPABILITY)
        ? runTeamEffect(getHostReleaseStatus(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause)))
        : null,
    checkRelease: async (serverId) =>
      runTeamEffect(checkHostRelease(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    getUpdateStatus: async (serverId) =>
      runTeamEffect(
        getHostUpdateStatus(hostRequest(serverId), memberUpdateAccess()).pipe(Effect.mapError((error) => error.cause)),
      ),
    checkForUpdate: async (serverId) =>
      runTeamEffect(
        checkHostForUpdate(hostRequest(serverId), memberUpdateAccess()).pipe(Effect.mapError((error) => error.cause)),
      ),
    startUpdate: async (restart, serverId) =>
      runTeamEffect(
        startHostUpdate(hostRequest(serverId), restart, memberUpdateAccess()).pipe(
          Effect.mapError((error) => error.cause),
        ),
      ),
    cancelUpdate: async (serverId) =>
      runTeamEffect(cancelHostUpdate(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    setUpdateSettings: async (settings, serverId) =>
      runTeamEffect(
        setHostUpdateSettings(hostRequest(serverId), settings).pipe(Effect.mapError((error) => error.cause)),
      ),
  };
  const hostTimezoneCalls: HostTimezoneCalls = {
    getTimezone: async (serverId) =>
      runTeamEffect(getHostTimezone(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    setTimezone: async (timezone, serverId) =>
      runTeamEffect(setHostTimezone(hostRequest(serverId), timezone).pipe(Effect.mapError((error) => error.cause))),
  };
  // Server settings > Backups (`host-backups-v1`, `fork-host-v1`): the host's backup broker.
  // Server settings > Backups > Copy in the cloud (`host-cloud-backups-v1`, `fork-host-v1`).
  const hostCloudBackupsCalls: HostCloudBackupsCalls = {
    overview: (serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.overview, decodeHostCloudBackupsOverview, {}),
    connect: (input, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.connect, decodeCloudConnectResult, { ...input }),
    disconnect: (id, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.disconnect, decodeHostCloudBackupsOverview, { id }),
    savePlan: (plan, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.plan, decodeHostCloudBackupsOverview, {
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
    passwordSaved: (serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.passwordSaved, decodeHostCloudBackupsOverview, {}),
    run: (kind, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.run, decodeHostCloudBackupsOverview, { kind }),
    snapshots: (serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.snapshots, decodeCloudSnapshotsResult, {}),
    restore: (snapshot, pick, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.restore, decodeHostCloudBackupsOverview, {
        snapshot,
        confirm: snapshot,
        ...(pick.groups?.length ? { groups: [...pick.groups] } : {}),
        ...(pick.paths?.length ? { paths: [...pick.paths] } : {}),
      }),
    folders: (path, create, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.folders, decodeCloudFolderList, { path, create }),
    changeFolder: (folder, mode, repositoryPassword, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.changeFolder, decodeCloudConnectResult, {
        folder,
        mode,
        ...(repositoryPassword ? { repositoryPassword } : {}),
      }),
    browse: (snapshot, path, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.browse, decodeCloudBrowseResult, { snapshot, path }),
    apply: (restore, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.apply, decodeCloudApplyStarted, {
        restore,
        confirm: restore,
      }),
    prepareRestore: (restore, serverId) =>
      hostRequest(serverId)("POST", HOST_CLOUD_BACKUPS_ROUTES.restorePrepare, decodeCloudRestorePrepared, { restore }),
  };
  const hostBackupsCalls: HostBackupsCalls = {
    overview: async (serverId) =>
      hostRequest(serverId)("POST", HOST_BACKUPS_ROUTES.overview, decodeHostBackupsOverview, {}),
    create: async (serverId) =>
      hostRequest(serverId)("POST", HOST_BACKUPS_ROUTES.create, decodeHostBackupsOverview, {}),
    check: async (id, spaces, serverId) =>
      hostRequest(serverId)("POST", HOST_BACKUPS_ROUTES.check, decodeHostRestoreCheck, { id, spaces }),
    restore: async (id, confirm, spaces, serverId) =>
      hostRequest(serverId)("POST", HOST_BACKUPS_ROUTES.restore, decodeHostRestoreStarted, { id, confirm, spaces }),
  };
  const hostTurnLimitsCalls: HostTurnLimitsCalls = {
    getTurnLimits: async (serverId) =>
      hostRequest(serverId)("POST", HOST_TURN_LIMITS_ROUTES.settings, decodeHostTurnLimits, {}),
    setTurnLimits: async ({ turnLimit, agentTaskLimit }, serverId) =>
      hostRequest(serverId)("POST", HOST_TURN_LIMITS_ROUTES.update, decodeHostTurnLimits, {
        turnLimit,
        agentTaskLimit,
      }),
  };
  const hostNotificationModesAdminCalls: HostNotificationModesAdminCalls = {
    getNotificationModes: (serverId) => hostNotificationModesCalls(() => hostRequest(serverId)).getNotificationModes(),
    setNotificationModes: (input, serverId) =>
      hostNotificationModesCalls(() => hostRequest(serverId)).setNotificationModes(input),
    testPushward: (serverId) => hostNotificationModesCalls(() => hostRequest(serverId)).testPushward(),
  };
  const hostMemoryLimitCalls: HostMemoryLimitCalls = {
    getAgentMemoryLimit: async (serverId) =>
      runTeamEffect(getHostAgentMemoryLimit(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    setAgentMemoryLimit: async (limit, serverId) =>
      runTeamEffect(
        setHostAgentMemoryLimit(hostRequest(serverId), limit).pipe(Effect.mapError((error) => error.cause)),
      ),
  };
  const hostPromptCacheTtlCalls: HostPromptCacheTtlCalls = {
    getPromptCacheTtl: async (serverId) =>
      runTeamEffect(getHostPromptCacheTtl(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    setPromptCacheTtl: async (ttl, serverId) =>
      runTeamEffect(setHostPromptCacheTtl(hostRequest(serverId), ttl).pipe(Effect.mapError((error) => error.cause))),
    getClaudeContext: async (serverId) =>
      runTeamEffect(getHostClaudeContext(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    setClaudeContext: async (setting, serverId) =>
      runTeamEffect(setHostClaudeContext(hostRequest(serverId), setting).pipe(Effect.mapError((error) => error.cause))),
  };
  const hostProviderEnvironmentCalls: HostProviderEnvironmentCalls = {
    getProviderEnvironment: async (provider, serverId) =>
      runTeamEffect(
        getHostProviderEnvironment(hostRequest(serverId), provider).pipe(Effect.mapError((error) => error.cause)),
      ),
    setProviderEnvironment: async (update, serverId) =>
      runTeamEffect(
        setHostProviderEnvironment(hostRequest(serverId), update).pipe(Effect.mapError((error) => error.cause)),
      ),
  };
  const hostAgentAccessCalls: HostAgentAccessCalls = {
    getAgentAccess: async (serverId) =>
      runTeamEffect(getHostAgentAccess(hostRequest(serverId)).pipe(Effect.mapError((error) => error.cause))),
    setAgentAccess: async (change, serverId) =>
      runTeamEffect(setHostAgentAccess(hostRequest(serverId), change).pipe(Effect.mapError((error) => error.cause))),
  };
  /** The section of Server settings that shows, as the opener asked for it or the user picked it. */
  const [serverSettingsSection, setServerSettingsSection] = createSignal<ServerSettingsTarget | null>(null);
  async function openServerSettings(
    serverId: string,
    trigger: HTMLElement | null,
    section: ServerSettingsTarget | null = null,
  ): Promise<void> {
    if (server()?.id !== serverId || workspace.state.status !== "online") {
      const host = workspace.state.hosts.find((item) => item.hostId === serverId);
      if (!host) return;
      if (server()?.id !== serverId) chatHistory.userOpensServer(serverId);
      await workspace.connect(host);
      if (server()?.id !== serverId || workspace.state.status !== "online") return;
    }
    const restoreTrigger = trigger ?? (untrack(accountSettingsOpen) ? untrack(accountSettingsRestoreTarget) : null);
    setServerSettingsSection(section);
    setMobilePane("conversation");
    setHostPage(null);
    setAccountSettingsOpen(false);
    setServerSettingsLoaded(true);
    serverSettings.open(restoreTrigger);
  }
  /** The server items of the server menu. */
  const serverActionCallbacks = {
    onOpenSettings: (serverId, trigger) => void openServerSettings(serverId, trigger),
    onSetMuted: setMuted,
    onSetNotificationLevel: setNotificationLevel,
    onLeave: (hostId, trigger) => setLeaveRequest({ hostId, trigger }),
    onRemove: (hostId, trigger) => setLeaveRequest({ hostId, trigger, removeOwned: true }),
    canRemove: (serverId) =>
      Boolean(workspace.runtime.removeOwnedHost) && hostedServers.loaded() && !hostedServers.isHosted(serverId),
    onDelete: deleteHostedServer,
    canDelete: hostedServers.isHosted,
    onRestart: (hostId, trigger) => setRestartRequest({ hostId, trigger }),
    canRestart: hostedServers.isHosted,
    onHide: (serverId) => void hideServer(serverId),
    canHide: canHideServer,
  } satisfies ServerActionCallbacks;
  // Each time the user enters a host that has a new version, the update dialog opens. A reconnect does not offer again.
  let entry: { id: string; offered: boolean } | null = null;
  createEffect(
    () => {
      const current = server();
      return current ? { id: current.id, online: current.state === "online" } : null;
    },
    (current) => {
      if (current?.id !== entry?.id) {
        entry = current ? { id: current.id, offered: false } : null;
        void offerServerUpdate(null);
      }
      if (!current?.online || !entry || entry.offered) return;
      entry.offered = true;
      const active = untrack(server);
      void offerServerUpdate(
        active && remoteUpdateServer(active)
          ? {
              serverId: active.id,
              name: active.name,
              canManage: serverRoleCanAdminister(active),
              calls: hostUpdateCalls,
            }
          : null,
      );
    },
  );
  const channelsPort = createWebChannelsPort(
    workspace.runtime,
    workspace.onHostEvent,
    () => workspace.state.host?.hostId ?? "",
    eventsEnabled,
    routineRecoveryEnabled,
    webhookTestsEnabled,
    () => workspace.state.status === "online",
    () => workspace.state.capabilities,
  );
  const channelsSupported = () =>
    workspace.state.status === "online" &&
    workspace.state.capabilities.includes(CHANNEL_CHATS_CAPABILITY) &&
    Boolean(workspace.runtime.channels);
  /** As on desktop: the Routines view shows the open agent's canvas, on a host that serves it. */
  const routinesSupported = () => workspace.state.capabilities.includes(ROUTINE_FLOWS_CAPABILITY);
  const routinesView = () => routinesSupported() && layout.sidebarView() === "routines";
  /** The Routines view lists only agents: a channel has no routine canvas. */
  const channelsListed = () => channelsSupported() && !routinesView();
  const savedChannelId = () => {
    const hostId = workspace.state.host?.hostId;
    return hostId ? (readChannelSelection()[props.accountId]?.[hostId] ?? null) : null;
  };
  // On a small screen the sidebar pane covers the chat, and so does the usage report. A covered
  // message was not seen.
  // A view of the workspace, such as Threads or Activity, covers the agent's chat: the chat is not read.
  const conversationSeen = () =>
    document.hasFocus() && mobilePane() === "conversation" && !pageCovered() && !routinesView();
  const canMarkRead = () => conversationSeen() && (!workspaceOn() || workspaceController.route().kind === "agent");
  /** The open channel or DM is read where the workspace shows it, not only where an agent's chat shows. */
  const canMarkChannelRead = () =>
    conversationSeen() && (!workspaceOn() || workspaceController.route().kind === "channel");
  /** The channel list before the newest one, for the reader it was read for. A reply notifies once. */
  let channelBaseline: { scope: string; channels: ChannelSummary[] } | null = null;
  /** The level the reader set on a conversation's bell; the workspace sets it once it exists. */
  let conversationLevel: ((channelId: string) => WorkspaceNotifyLevel | null) | undefined;
  const channels = createChannelsController({
    port: () => channelsPort,
    agents: workspace.profiles,
    // A host switch and a revoked session start the list again. A dropped connection does not: the
    // open channel and its draft stay, and the controller reads the list again when the host is back.
    scopeKey: () => `${workspace.state.host?.hostId ?? ""}:${workspace.state.revocationRevision}`,
    readSelection: savedChannelId,
    writeSelection: (channelId) => {
      const hostId = workspace.state.host?.hostId;
      if (hostId) writeChannelSelection(props.accountId, hostId, channelId);
    },
    supported: channelsSupported,
    deletionSupported: () => canAdministerServer(workspace.state.host?.role),
    beforeOpen: () => {
      setCreating(false);
      // Not `showAgents`: the list restores the saved channel after a host connects, and that must
      // not close the settings of the host that the user opened.
      setHostPage(null);
      setMessageFocusRequest(null);
    },
    canMarkRead: canMarkChannelRead,
    // The local copy's list while a reload connects; the host's list replaces it.
    cached: (scope) =>
      scope === `${workspace.state.host?.hostId ?? ""}:${workspace.state.revocationRevision}` && workspace.state.cached
        ? workspace.copyChannels()
        : null,
    onList: (list, scope) => {
      workspace.noteChannels(list);
      const hostId = workspace.state.host?.hostId;
      const previous = channelBaseline?.scope === scope ? channelBaseline.channels : null;
      channelBaseline = { scope, channels: list };
      if (hostId) notifyChannelReplies(hostId, previous, list, conversationLevel);
    },
  });
  onCleanup(
    workspace.onHostEvent((event) => {
      // The live message events keep the open page; a change they carried reads the list only.
      if (event.type === "channels-changed") void channels.changed(event.channelId, event.revision);
      else if (event.type === "runtime-snapshot") void channels.refresh();
    }),
  );
  // As on desktop: an agent's error is the banner above its composer, and the newest one replaces
  // the last. An error with no agent is a toast, once per text in 30 seconds. The host redacts the
  // message before it sends it.
  onCleanup(
    workspace.onHostEvent((event) => {
      if (event.type !== "error") return;
      const serverId = server()?.id;
      if (event.agentId && serverId) {
        const key = composerDraftKey({ agentId: event.agentId, serverId });
        // A provider whose sign-in ended says so, and the composer offers its sign-in with it. An
        // error that names no provider takes the agent's own.
        const agentId = event.agentId;
        const provider =
          ("provider" in event ? event.provider : undefined) ??
          workspace.profiles().find((profile) => profile.id === agentId)?.provider;
        const message = providerSignedOutError(event.message, provider) ?? readableAgentError(event.message);
        controller.setConversationErrors((current) => ({ ...current, [key]: message }));
        return;
      }
      // A provider's own words stay behind the collapsed technical details (plain language rule).
      const plain = plainAgentError(event.message);
      if (claimErrorToast(plain.technical ?? plain.text))
        toast.error(t("webClient.error.hostReported"), {
          description: () => <PlainErrorText text={plain.text} technical={plain.technical} />,
          report: { operation: "other", source: "system", cause_code: "unknown" },
        });
    }),
  );
  const channelOpen = () => channels.state.selectedId !== null;
  const createSupported = () => workspace.state.status === "online" && workspace.state.host !== null;
  /** A host with no agents. The first-agent form opens there by itself, as in the desktop app. */
  const firstAgent = () => workspace.state.agentsLoaded && workspace.profiles().length === 0 && createSupported();
  /** An open channel still takes the pane, as a channel closes the desktop form. */
  const agentFormOpen = () => (creating() && creatingFirst()) || (firstAgent() && !channelOpen());
  /** The New agent dialog, over whatever the pane shows. */
  const agentDialogOpen = () => creating() && !creatingFirst();
  const agentChatActive = () =>
    !tasksOpen() && !agentFormOpen() && !channelOpen() && !noHost() && !hostOffline() && !routinesView();
  const agentChatOpen = () =>
    agentChatActive() &&
    // In the workspace, the agent chat is the owner's DM with that agent.
    (!workspaceOn() || ws.route().kind === "agent");
  const workspaceMainActive = () => workspaceOn() && !tasksOpen() && !agentFormOpen() && !noHost();
  const workspaceMainVisible = () => workspaceMainActive() && ws.route().kind !== "agent";
  /**
   * The provider that a server's provider step chose, by server. In memory only, as on desktop: the
   * saved setup choice is of the desktop computer, not of the server.
   */
  const [serverSetupChoices, setServerSetupChoices] = createSignal<Record<string, CreationPreference>>({});
  const serverSetupChoice = () => {
    const id = server()?.id;
    return id ? (serverSetupChoices()[id] ?? null) : null;
  };
  /**
   * A server with no agents shows the provider step before the first-agent form, for an account that
   * can sign its host in. OpenBot includes no AI subscription, so an agent made first could not
   * answer. A member and an older host open the form as before.
   */
  const serverOnboarding = () =>
    agentFormOpen() && firstAgent() && serverSetupChoice() === null ? providerSettings() : undefined;
  // The host reports the new agent before the create call returns. Hold the form open until the
  // save is done, so the new-agent avatar still changes after it.
  createEffect(firstAgent, (first) => {
    if (first && !untrack(channelOpen)) {
      setCreatingFirst(true);
      setCreating(true);
    }
  });
  /** Gives the chat that the user opens on the connected server its own history entry. */
  function userOpensChat(kind: "agent" | "channel", id: string): void {
    const hostId = workspace.state.host?.hostId;
    if (hostId) chatHistory.userOpens({ hostId, kind, id });
  }
  const webhookRoutines = webEventRoutinesApi(
    (...args) => hostRequest()(...args),
    routineRecoveryEnabled,
    webhookTestsEnabled,
  );
  // Asks to move the connected host's routines after this device's time zone changed.
  createRoutineTimezonePrompt(() => {
    const current = server();
    if (current?.state !== "online" || !workspace.runtime.admin || !eventsEnabled()) return [];
    return [
      {
        id: current.id,
        name: current.name,
        calendar: (input) => scheduleSource.calendar(input, current.id),
        events: webhookRoutines,
        timezone: serverCanAdminister(current, "host-timezone-v1") ? hostTimezoneCalls : undefined,
      },
    ];
  });
  const routineFlowsHost = webRoutineFlowsHost(workspace.runtime, workspace.onHostEvent, () =>
    eventsEnabled() ? webhookRoutines : undefined,
  );
  /** The host's Providers settings, which an owner or admin of the host can open. */
  const openProviderSettings = (trigger: HTMLElement) => {
    const current = server();
    if (current) void openServerSettings(current.id, trigger, "providers");
  };
  // The Browser profiles section, for an owner or admin of a host with `browser-profiles-v1`. One
  // store per host, so the list of the last host never shows for the next.
  // The store follows the host id, so a new summary of the same host keeps the loaded list.
  const browserProfileHostId = createMemo(() => {
    const current = server();
    return serverCanAdminister(current, BROWSER_PROFILES_CAPABILITY) ? current?.id : undefined;
  });
  const browserProfiles = createMemo(() => {
    const calls = runtime.browserProfiles;
    return calls && browserProfileHostId() !== undefined ? createBrowserProfilesStore(() => calls) : undefined;
  });
  const browserProfileSettings = createMemo((): ServerBrowserProfilesOptions | undefined => {
    const store = browserProfiles();
    return store ? { store, listAgents: async () => workspace.profiles() } : undefined;
  });
  const openBrowserProfileSettings = (trigger: HTMLElement) => {
    const current = server();
    if (current) void openServerSettings(current.id, trigger, "browser-profiles");
  };
  /** A new agent on the canvas starts on the model the agent form would pick. */
  const newAgentModels = createMemo((): DiagramModelChoice | undefined => {
    if (!workspace.state.capabilities.includes(TEAM_AGENT_CREATE_MODEL_CAPABILITY)) return undefined;
    const initial = resolveCreationModel(serverSetupChoice(), models(), status());
    return initial
      ? { options: models(), status: status(), initial, customProviders: providerSettings()?.customProviders }
      : undefined;
  });
  async function createCanvasAgent(draft: NewAgentDraft): Promise<{ id: string }> {
    const created = await workspace.runtime.createAgent(
      newAgentInput(draft, workspace.state.capabilities.includes(TEAM_AGENT_CREATE_MODEL_CAPABILITY)),
    );
    await workspace.refresh();
    return created;
  }
  /* A channel can open while the Routines view is on: from search or a restored selection. Its row
   * must be in the list, so the list goes back to the agents view. */
  createEffect(
    () => routinesView() && channelOpen(),
    (channelOpenInRoutines) => {
      if (channelOpenInRoutines) layout.setSidebarView("agents");
    },
  );
  const readState = () => workspace.conversation()?.page?.readState;
  // Keyed on the newest loaded message, not on the read state: the host can count a message that
  // this page has not loaded yet, and marking the same message again would not clear it. Focus
  // coming back reads the page again.
  createEffect(
    () =>
      (readState()?.unreadCount ?? 0) > 0 && !agentFormOpen() && !channelOpen() && canMarkRead()
        ? (workspace.conversation()?.page?.messages.at(-1)?.id ?? null)
        : null,
    (unread) => {
      if (unread)
        void workspace.markRead().catch(() =>
          toast.error(t("chat.unread.markReadFailed"), {
            report: { operation: "other", source: "system", cause_code: "unknown" },
          }),
        );
    },
  );
  const teammateRequestInput = createMemo(() => ({
    escalations: workspace.state.inputEscalations,
    agents: workspace.profiles(),
    prompts: workspace.state.prompts,
    approvals: workspace.state.approvals,
    takeovers: workspace.state.takeovers,
  }));
  /** The requests of the teammates that work for the open agent. Its chat answers them as theirs do. */
  const teammateRequests = createMemo(() =>
    workspace.state.status !== "online"
      ? []
      : teammateRequestViews(teammateRequestsFor(workspace.state.selectedId ?? undefined, teammateRequestInput()), {
          name: (agent) => agent?.name ?? t("chat.message.agentFallback"),
          answer: async (_agentId, requestId, answers) => {
            try {
              await workspace.answer({ requestId, answers });
              return true;
            } catch (error) {
              toastTeammateAnswerError(error);
              return false;
            }
          },
          // The card shows a failed answer itself.
          respondToApproval: async (_agentId, requestId, decision) => {
            await workspace.approve({ requestId, decision });
            return true;
          },
          open: (agentId) => {
            setMobilePane("conversation");
            void select(agentId);
          },
        }),
  );
  /**
   * Every request that waits for the user on the host: its list, and the requests this tab holds. While
   * the connection comes back (a phone that wakes, a host that restarts) the last list of the same host
   * stays: a request still waits, and "nothing waits" would be wrong. Another host clears the lists.
   */
  const needsYouList = createMemo(() =>
    needsYouItems({
      items: workspace.state.attentionItems,
      prompts: workspace.state.prompts,
      approvals: workspace.state.approvals,
      takeovers: workspace.state.takeovers,
    }),
  );
  const sameStringList = (left: readonly string[], right: readonly string[]) =>
    left === right || (left.length === right.length && left.every((value, index) => value === right[index]));
  const sameShallowRecord = <T,>(left: Readonly<Record<string, T>>, right: Readonly<Record<string, T>>) => {
    if (left === right) return true;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    for (const key of keys) if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) return false;
    return true;
  };
  const sidebarAgentIds = createMemo(() => workspace.state.agents.map((agent) => agent.id), { equals: sameStringList });
  const sidebarActiveTurns = createMemo(
    () => {
      const online = workspace.state.status === "online";
      const turns: Record<string, string | null> = {};
      for (const [id, conversation] of Object.entries(workspace.state.conversations)) {
        turns[id] = online ? (conversation.page?.activeTurnId ?? null) : null;
      }
      return turns;
    },
    { equals: sameShallowRecord },
  );
  // A reply that streams in: the agent's face talks. Narrowly tracked with equality checks so
  // token deltas within an ongoing stream do not invalidate moods or sidebar state maps.
  const sidebarStreaming = createMemo(
    () => {
      const streaming: Record<string, boolean> = {};
      for (const [id, conversation] of Object.entries(workspace.state.conversations)) {
        const messages = conversation.page?.messages;
        const last = messages && messages.length > 0 ? messages[messages.length - 1] : undefined;
        if (last?.status === "streaming") streaming[id] = true;
      }
      return streaming;
    },
    { equals: sameShallowRecord },
  );
  // Keep attention derivation separate from conversations/queues/unreads so streaming token deltas
  // never rescan all agents' prompts, approvals, and teammate waits.
  const sidebarAttention = createMemo(() => {
    // The agent conversation shows only the waits of the agent's own thread. A wait in a channel
    // thread stays out of "Needs you", because selecting the row cannot answer it.
    const agentThreads = new Map(workspace.state.agents.map((agent) => [agent.id, agent.threadId]));
    const inAgentThread = (item: { agentId: string; threadId?: string }) =>
      item.threadId !== undefined && agentThreads.get(item.agentId) === item.threadId;
    // A teammate's request waits in the chat of the agent that gave it the work too, so that agent
    // goes to "Needs you": the user seldom opens the teammate's chat. A request that only the host's
    // list names (the snapshot holds four) marks its agent too.
    return withTeammateAttention(
      withAttentionItems(
        {
          // One wait per agent: a question replaces a browser takeover for the same agent.
          pendingPrompts: Object.fromEntries([
            ...workspace.state.takeovers
              .filter(inAgentThread)
              .map((request) => [request.agentId, { type: "browser-takeover-requested", request } as const] as const),
            ...workspace.state.prompts.filter(inAgentThread).map((prompt) => [prompt.agentId, prompt] as const),
          ]),
          pendingApprovals: Object.fromEntries(
            workspace.state.approvals.filter(inAgentThread).map((approval) => [approval.agentId, approval]),
          ),
        },
        needsYouList(),
        workspace.state.agents,
        t,
      ),
      teammateRequestInput(),
    );
  });
  const sidebarAgentStates = createMemo(
    () =>
      computeSidebarAgentStates({
        agentIds: sidebarAgentIds(),
        activeTurns: sidebarActiveTurns(),
        queues: workspace.state.queues,
        unreadReplies: workspace.state.unreadCounts,
        recentReplies: workspace.state.recentReplies,
        failedTurns: workspace.state.failedTurns,
        ...sidebarAttention(),
      }),
    { equals: sameAgentStates },
  );
  // A wait in a channel thread goes to the channel instead. Selecting the channel opens the view that answers it.
  const sidebarChannelWaitStates = createMemo(() =>
    sidebarChannelWaits({
      channels: channelsListed() ? channels.state.channels : [],
      prompts: workspace.state.prompts,
      takeovers: workspace.state.takeovers,
      approvals: workspace.state.approvals,
    }),
  );
  const agentWaits = createMemo(
    () =>
      sidebarAgentWaits({
        agentIds: sidebarAgentIds(),
        ...sidebarAttention(),
      }),
    { equals: sameAgentStates },
  );
  /**
   * The agents that wait for the user or have a new reply. The tab title and the Agents tab show it.
   * A new reply of a background teammate does not count: the user does not talk to it.
   */
  const attentionCount = createMemo(() => {
    const background = new Set(
      workspace
        .profiles()
        .filter(isBackgroundAgent)
        .map((agent) => agent.id),
    );
    return Object.entries(sidebarAgentStates()).filter(
      ([agentId, state]) => state.kind === "waiting" || (state.kind === "unread" && !background.has(agentId)),
    ).length;
  });
  const sidebarAgentMoods = createMemo(
    () =>
      computeAgentAvatarMoods({
        agentIds: sidebarAgentIds(),
        activeTurns: sidebarActiveTurns(),
        queues: workspace.state.queues,
        failedTurns: workspace.state.failedTurns,
        recentReplies: workspace.state.recentReplies,
        streaming: sidebarStreaming(),
        ...sidebarAttention(),
      }),
    { equals: sameShallowRecord },
  );
  const browserEnabled = createMemo(
    () =>
      workspace.state.status === "online" &&
      workspace.state.capabilities.includes("browser-control") &&
      workspace.state.capabilities.includes("browser-view"),
  );
  /** The host opens an MCP sign-in page in its own browser, and the live view shows it here. */
  const mcpSignInSupported = () =>
    workspace.state.capabilities.includes(SIGN_IN_RELAY_CAPABILITY) ||
    (workspace.state.capabilities.includes(MCP_SIGN_IN_CAPABILITY) &&
      workspace.state.capabilities.includes("browser-view"));
  const browserTakeover = createMemo(() => {
    const agent = workspace.selected();
    if (!agent) return undefined;
    return workspace.state.takeovers.find(
      (request) => request.agentId === agent.id && request.threadId === agent.threadId,
    );
  });
  const clearSelectedAgentContext = createMemo(() => {
    const agent = workspace.selected();
    if (!agent || !workspace.runtime.admin || !workspace.state.capabilities.includes(CONTEXT_RESET_CAPABILITY))
      return undefined;
    return () =>
      Effect.runPromise(clearAgentContext(hostRequest(), agent.id).pipe(Effect.mapError((error) => error.cause)));
  });
  const offlineUpsell = createHostedUpsellOffline(() => workspace.state.hostOffline);
  const view = createWebConversationView({
    workspace,
    remoteAgentAdmin,
    hidden: () => (creating() && creatingFirst()) || channelOpen(),
  });
  // A routine that an agent makes leaves a marker in its turn. The offer of a hosted server waits until that turn ends.
  // The marker does not tell whether the routine is paused; an agent makes an active routine unless told otherwise.
  createEffect(
    () => {
      const agentId = workspace.conversation()?.page?.agentId;
      if (!agentId) return [];
      return view.messages.flatMap((message) => {
        const marker = message.actionMarker;
        return message.turnId && marker?.kind === "routine-lifecycle" && marker.action === "created"
          ? [{ id: marker.routineId, name: marker.routineName, createdAt: marker.timestamp, agentId }]
          : [];
      });
    },
    (created) => {
      for (const routine of created) {
        if (routineMadeThisSession(routine.createdAt)) {
          hostedUpsellRoutineCreated({ id: routine.id, name: routine.name, agentId: routine.agentId });
        }
      }
    },
  );
  createEffect(
    () => workspace.state.error,
    (error) => {
      if (error)
        toast.error(sourceText(error.message), {
          // One toast for the latest failure: a read that fails on every window focus does not stack.
          id: "web-workspace-error",
          // The toast shows the code of the failure that `report` kept.
          error,
          report: { operation: "other", source: "system", cause_code: classifyFailure(error.message) },
        });
    },
  );
  const [quietHoursOpen, setQuietHoursOpen] = createSignal(false);
  createEffect(
    () => workspace.state.host?.hostId,
    () => {
      usageReading.reset();
      view.reset();
      setCreating(false);
      serverSettings.setOpen(false);
      chatApps.close();
      setQuietHoursOpen(false);
      setSettingsRequest(null);
      setMessageFocusRequest(null);
      modelsShown = ++modelsRequest;
      setModels([]);
      setStatus(CONNECTING_STATUS);
    },
  );
  createEffect(
    () => ({ status: workspace.state.agentStatus, models: workspace.state.models }),
    (value) => {
      if (value.status) setStatus(value.status);
      showModels(++modelsRequest, value.models);
    },
  );
  /** Opens the agent chat that the user picked. Browser Back goes to the chat before it. */
  function select(id: string) {
    userOpensChat("agent", id);
    return openAgentChat(id);
  }
  async function openAgentChat(id: string) {
    setCreating(false);
    showAgents();
    // A remounted conversation must not scroll again to a message that was picked before.
    setMessageFocusRequest(null);
    channels.close();
    await workspace.select(id);
  }
  /**
   * A channel that the user opens closes the pages. On a phone the sidebar shows while a page stays open
   * in the conversation pane. The automatic open after a host connects goes through `beforeOpen` only.
   */
  function openChannel(id: string, edit = false) {
    userOpensChat("channel", id);
    setMobilePane("conversation");
    showAgents();
    void (edit ? channels.editChannel(id) : channels.open(id));
  }
  async function openAddedAgent(agent: AddedAgent) {
    setMobilePane("conversation");
    await workspace.run(async () => {
      await workspace.refresh();
      await select(agent.id);
    });
  }
  /** Connects to a host of the account, such as the host that a link or a new hosted server names. */
  function selectServer(id: string) {
    if (workspace.state.host?.hostId !== id) chatHistory.userOpensServer(id);
    void connectServer(id);
  }
  async function connectServer(id: string): Promise<void> {
    const host = workspace.state.hosts.find((item) => item.hostId === id);
    if (!host) return;
    await workspace.connect(host);
  }
  /** As on desktop: Agents and Routines show the same page; they set the list of the sidebar. */
  function showSidebarView(view: SidebarView) {
    showAgents();
    setMobilePane("workspace");
    // An open channel would stay in the middle with no row in the list.
    if (view === "routines") channels.close();
    layout.setSidebarView(view);
  }
  /**
   * Hides or restores an agent on the host. After a hide, a toast offers Undo. The open chat stays
   * open, as on the desktop.
   */
  function setAgentHidden(agentId: string, hidden: boolean): void {
    const agent = workspace.state.agents.find((candidate) => candidate.id === agentId);
    if (!agent) return;
    const toastId = `agent-hide-${workspace.state.host?.hostId ?? ""}-${agentId}`;
    void workspace.setAgentHidden(agentId, hidden).then(
      (sent) => {
        if (!sent) return;
        if (!hidden) {
          toast.dismiss(toastId);
          return;
        }
        toast(t("agent.hideUndo.title", { name: agent.name }), {
          id: toastId,
          action: { label: t("common.undo"), onClick: () => setAgentHidden(agentId, false) },
        });
      },
      (error: unknown) => {
        actionToast.error(t(hidden ? "agent.error.hideFailed" : "agent.error.restoreFailed"), {
          description: text.errorMessage(error, t("agent.error.hiddenFailed")),
          report: { operation: "agent", source: "action", cause_code: classifyFailure(error) },
        });
      },
    );
  }
  // The host refuses a member: a hidden agent stops for every member, as a deleted one does.
  const hideSupported = () =>
    workspace.state.status === "online" &&
    workspace.state.capabilities.includes(AGENT_HIDDEN_CAPABILITY) &&
    canAdministerServer(workspace.state.host?.role);
  function startCreate() {
    const first = firstAgent();
    setCreatingFirst(first);
    // The dialog opens over the pane; the first agent's page replaces the pane.
    if (first) {
      setMobilePane("conversation");
      channels.close();
      showAgents();
    }
    setCreating(true);
  }
  /**
   * The Slack-style workspace: the main view on a host with channels and the workspace routes,
   * unless the reader chose the classic sidebar or opened the Routines view.
   */
  const workspaceSupported = createWorkspaceSupport({
    live: () => channelsSupported() && workspace.state.capabilities.includes(WORKSPACE_CAPABILITY),
    serverId: () => server()?.id,
    reconnecting: () => workspace.state.status !== "online",
  });
  // The workspace is the only layout. While a host connects, it shows before the host says what it
  // serves; only a host without the workspace (an older version) keeps the agent sidebar.
  const workspaceOn = () => !noHost() && (workspaceSupported() || workspace.state.status !== "online");
  const workspaceMessaging = hostMessagingApi(
    () => connectorTarget()?.id,
    () => webMessaging.api,
  );
  const artifactThumbnails = createWebArtifactThumbnails(workspace.runtime, () => workspace.state.host?.hostId ?? "");
  onCleanup(() => artifactThumbnails.dispose());
  // The owner's quiet hours, focus and held requests; the bundle shows once when the owner comes back.
  const ownerAway = createOwnerAwayStore({
    request: () => workspace.runtime.admin?.request,
    enabled: () =>
      workspace.state.status === "online" &&
      workspace.state.capabilities.includes(FORK_HOST_CAPABILITY) &&
      canAdministerServer(workspace.state.host?.role),
    hostId: () => workspace.state.host?.hostId ?? "",
    onWelcome: (welcome) =>
      toast(t("workspace.away.welcome", { what: ownerAwayWelcomeParts(welcome, t) }), {
        action: { label: t("workspace.away.welcomeShow"), onClick: () => ws.openView("activity") },
      }),
  });
  const connectorAccess = createConnectorAccessStore({
    request: () => workspace.runtime.admin?.request,
    enabled: () =>
      workspace.state.status === "online" &&
      workspace.state.capabilities.includes(FORK_HOST_CAPABILITY) &&
      canAdministerServer(workspace.state.host?.role),
    hostId: () => workspace.state.host?.hostId ?? "",
  });
  const agentMailboxes = createAgentMailboxesStore({
    request: () => workspace.runtime.admin?.request,
    enabled: () =>
      workspace.state.status === "online" &&
      workspace.state.capabilities.includes(FORK_HOST_CAPABILITY) &&
      canAdministerServer(workspace.state.host?.role),
    hostId: () => workspace.state.host?.hostId ?? "",
  });
  const workspaceController = createWorkspaceController({
    modelName: (provider, model) => modelNameOf(models(), provider, model),
    channels,
    artifactThumbnailUrl: artifactThumbnails.url,
    agents: workspace.profiles,
    hiddenAgentIds: () => new Set(workspace.state.userHiddenAgents.map((agent) => agent.agentId)),
    get hideAgent() {
      return hideSupported() ? (agentId: string) => setAgentHidden(agentId, true) : undefined;
    },
    get restoreAgent() {
      return hideSupported() ? (agentId: string) => setAgentHidden(agentId, false) : undefined;
    },
    agentStates: sidebarAgentStates,
    people: () =>
      (workspace.state.presence?.members ?? [])
        .filter((member) => !member.disabled)
        .map((member) => ({
          id: member.id,
          name: workspacePersonName(member),
          avatarUrl: member.avatarUrl ?? null,
          role: member.role,
          online: member.online,
        })),
    reader: () => {
      const member = workspace.state.presence?.members.find((entry) => entry.id === workspace.state.memberId);
      return {
        id: workspace.state.memberId,
        // The member's name, else the account's; the start of the email address last.
        name: workspacePersonName({
          name: member?.name?.trim() || props.accountName,
          email: props.accountEmail ?? member?.email,
          username: member?.username,
        }),
        avatarUrl: props.accountAvatarUrl ?? member?.avatarUrl ?? null,
        role: workspace.state.host?.role ?? "member",
      };
    },
    isReader: (id) =>
      isReaderAuthor(id, { memberId: workspace.state.memberId, accountUserId: props.accountId, onOwnComputer: false }),
    agentDmIsMainChat: () => workspace.state.host?.role === "owner",
    activeAgentId: () => workspace.state.selectedId,
    openAgentChat: (agentId) => {
      setMobilePane("conversation");
      void select(agentId);
    },
    openAgentSettings: (agentId) => {
      setMobilePane("conversation");
      void select(agentId);
      setSettingsRequest({ agentId, nonce: Date.now() });
    },
    createAgent: () => startCreate(),
    deleteAgent: (agentId) => workspace.deleteAgent(agentId),
    agentRuntime: () => ({ queues: workspace.state.queues, failedTurns: workspace.state.failedTurns }),
    setAgentManager: (agentId, managerId) => workspace.setAgentManager(agentId, managerId),
    // Getters: the host and its role arrive after the frame mounts, so a value read here once would
    // keep the actions off for the owner.
    get inviteTeammates() {
      return canAdministerServer(workspace.state.host?.role)
        ? () => {
            const id = server()?.id;
            if (id) void openServerSettings(id, null, "members");
          }
        : undefined;
    },
    routines: {
      available: routinesSupported,
      agentId: () => workspace.state.selectedId ?? null,
      selectAgent: (agentId) => void select(agentId),
      // A host switch starts the canvas again, with that host's webhook relay status.
      pane: (actions) => (
        <Show when={routineFlowsHost ? workspace.state.host?.hostId : undefined} keyed>
          {(_hostId) => (
            <Show when={routineFlowsHost}>
              {(host) => (
                <Loading>
                  <RoutineFlowsCanvas
                    host={host()}
                    agent={conversationAgent()}
                    agents={workspace.profiles()}
                    newAgentModels={newAgentModels()}
                    createAgent={createCanvasAgent}
                    onCreateRoutine={(agentId) => {
                      actions.openAgent(agentId);
                      createRoutine(agentId);
                    }}
                  />
                </Loading>
              )}
            </Show>
          )}
        </Show>
      ),
    },
    get openApps() {
      return canAdministerServer(workspace.state.host?.role)
        ? () => {
            const id = server()?.id;
            if (id) void openServerSettings(id, null, "connectors");
          }
        : undefined;
    },
    serverName: () => workspace.state.host?.name ?? "Atelier",
    connectionReady: () => workspace.state.status === "online",
    cachedSpaces: workspace.copySpaces,
    onSpaces: workspace.noteSpaces,
    menu: () => {
      const id = server()?.id;
      return [
        {
          id: "search",
          label: t("workspace.app.menu.search"),
          icon: <Search aria-hidden="true" />,
          onSelect: () => setSearchOpen(true),
        },
        ...(createSupported()
          ? [
              {
                id: "new-agent",
                label: t("workspace.app.menu.newAgent"),
                icon: <Bot aria-hidden="true" />,
                onSelect: startCreate,
              },
            ]
          : []),
        {
          id: "marketplace",
          label: t("workspace.app.menu.marketplace"),
          icon: <Store aria-hidden="true" />,
          onSelect: () => setMarketplaceOpen(true),
        },
        {
          id: "mark-read",
          label: t("workspace.app.menu.markAllRead"),
          icon: <CheckCheck aria-hidden="true" />,
          // The space that shows, as Slack's menu marks its workspace.
          onSelect: () =>
            void workspaceController.markSpaceRead().catch(() =>
              actionToast.error(t("chat.unread.markReadFailed"), {
                report: { operation: "other", source: "action", cause_code: "unknown" },
              }),
            ),
        },
        ...(id
          ? [
              {
                id: "server-settings",
                label: t("workspace.app.menu.serverSettings"),
                icon: <Settings aria-hidden="true" />,
                onSelect: () => void openServerSettings(id, null),
              },
            ]
          : []),
      ];
    },
    onHostEvent: workspace.onHostEvent,
    approvals: () => workspace.state.approvals,
    takeovers: () => workspace.state.takeovers,
    needsYou: needsYouList,
    ownerAway,
    connectorAccess,
    agentMailboxes,
    secrets: () => canAdministerServer(workspace.state.host?.role),
    secretsOwner: () => workspace.state.host?.role === "owner",
    efficiency: () =>
      canAdministerServer(workspace.state.host?.role) && serverSupportsCapability(server(), FORK_HOST_CAPABILITY)
        ? efficiencyCalls
        : undefined,
    portfolio: () =>
      canAdministerServer(workspace.state.host?.role) && serverSupportsCapability(server(), FORK_HOST_CAPABILITY)
        ? portfolioCalls
        : undefined,
    trust: () =>
      workspace.state.capabilities.includes(TRUST_CONTROL_CAPABILITY) && canAdministerServer(workspace.state.host?.role)
        ? trustCalls
        : undefined,
    handsFree: () =>
      canAdministerServer(workspace.state.host?.role) && serverSupportsCapability(server(), FORK_HOST_CAPABILITY)
        ? handsFreeCalls
        : undefined,
    mailRead: () =>
      canAdministerServer(workspace.state.host?.role) && serverSupportsCapability(server(), FORK_HOST_CAPABILITY)
        ? mailReadCalls
        : undefined,
    wallets: () =>
      workspace.state.host?.role === "owner" && serverSupportsCapability(server(), FORK_HOST_CAPABILITY)
        ? walletCalls
        : undefined,
    openBrowserTab: (tabId, agentId) => {
      workspace.activateBrowserTab(tabId);
      setSettingsRequest({ agentId, nonce: Date.now(), browser: true });
    },
    hostId: () => workspace.state.host?.hostId ?? null,
    messaging: () => (connectorTarget() ? workspaceMessaging : undefined),
    workspaceSettings: () => serverSettings.workspaceSettings.getWorkspaceSettings(server()?.id ?? ""),
    saveWorkspaceSettings: (settings) =>
      serverSettings.workspaceSettings.setWorkspaceSettings(settings, server()?.id ?? ""),
    storageHygiene: () => (serverHasStorageHygiene(server()) ? storageHygieneCalls : undefined),
    openStorageRules: () => {
      const id = server()?.id;
      if (id) void openServerSettings(id, null, "storage");
    },
    openUsage: () => {
      const id = server()?.id;
      if (id) void openHostPage(id, "usage", null);
    },
    sendToAgent: async (agentId, text) => {
      const result = await workspace.send(agentId, text, [], null, crypto.randomUUID());
      if ("error" in result) throw new Error(result.error);
    },
    markAgentsRead: (agentIds) => workspace.markAllRead(agentIds),
    messageLink: (channelId, messageId, threadRootId) =>
      placeLink({ kind: "channel", channelId, threadRootId }, messageId, ws.rowSpace(channelId)),
    channelLink: (channelId) =>
      placeLink({ kind: "channel", channelId, threadRootId: null }, null, ws.rowSpace(channelId)),
    agentMessageLink: (agentId, messageId) =>
      placeLink({ kind: "agent", agentId }, messageId, ws.spaces.agentSpace(agentId)),
    openAddress: (url) => {
      let address: URL;
      try {
        address = new URL(url, window.location.href);
      } catch {
        return false;
      }
      if (address.origin !== window.location.origin) return false;
      const target = parseWebLocation(address.pathname, address.search);
      if (!target || (!target.hostId && !target.space)) return false;
      locationHistory.go(target);
      return true;
    },
    storageKey: () => `${props.accountId}:${workspace.state.host?.hostId ?? ""}`,
    phone,
    onPhonePaneChange: (pane) => setMobilePane(pane === "sidebar" ? "workspace" : "conversation"),
  });
  conversationLevel = workspaceController.notifyLevel;
  /** Whether the open server has the Trust view, where the budgets and spending rules are. */
  const trustSupported = () =>
    workspace.state.capabilities.includes(TRUST_CONTROL_CAPABILITY) && canAdministerServer(workspace.state.host?.role);
  /**
   * The workspace actions that the reader takes. Each gives the place it opens its own history
   * entry, so Back goes to the place before it. An action that waits for the host waits for its place.
   */
  const ws: WorkspaceController = {
    ...workspaceController,
    openChannel: (channelId) => {
      showAgents();
      locationHistory.userMoves();
      workspaceController.openChannel(channelId);
    },
    openAgent: (agentId) => {
      showAgents();
      userOpensAgent(agentId);
      workspaceController.openAgent(agentId);
    },
    openConversation: (id) => {
      showAgents();
      if (id.startsWith(AGENT_DM_PREFIX)) userOpensAgent(id.slice(AGENT_DM_PREFIX.length));
      else locationHistory.userMoves();
      workspaceController.openConversation(id);
    },
    openView: (view, pane) => {
      showAgents();
      // A phone has Today, Inbox (Activity) and Agents (Fleet) as tabs of its bottom bar: Jump to
      // opens the tab, not a second screen of the same view over the tab that shows.
      const tab = phoneShell() ? phoneTabOfView(view) : undefined;
      if (tab) {
        if (view === "activity") void workspaceController.refreshActivity();
        setPhoneTab(tab);
        setMobilePane("workspace");
        return;
      }
      locationHistory.userMoves();
      workspaceController.openView(view, pane);
    },
    openAgentTalk: (agentId) => {
      showAgents();
      locationHistory.userMoves();
      workspaceController.openAgentTalk(agentId);
    },
    // Open on a card of Today: the place of the request is a step that Back undoes, as a link is.
    openNeedsYou: (item) => {
      showAgents();
      const place = workspaceController.needsYouPlace(item);
      if ("agentId" in place) userOpensAgent(place.agentId);
      else locationHistory.userMoves();
      workspaceController.openNeedsYou(item);
    },
    openThread: (channelId, rootId) => {
      showAgents();
      locationHistory.userMoves();
      workspaceController.openThread(channelId, rootId);
    },
    openSearch: (query) => {
      showAgents();
      locationHistory.userMoves();
      workspaceController.openSearch(query);
    },
    closePanel: () => {
      locationHistory.userMoves();
      workspaceController.closePanel();
    },
    selectSpace: (spaceId) => {
      showAgents();
      locationHistory.userMoves();
      workspaceController.selectSpace(spaceId);
    },
    moveConversation: (delta) => {
      showAgents();
      locationHistory.userMoves(true);
      workspaceController.moveConversation(delta);
    },
    openLink: (url) => {
      showAgents();
      locationHistory.userMoves();
      return workspaceController.openLink(url);
    },
    messageMember: (memberId) => {
      showAgents();
      locationHistory.userMoves(true);
      workspaceController.messageMember(memberId);
    },
    startDm: (memberIds) => {
      showAgents();
      locationHistory.userMoves(true);
      return workspaceController.startDm(memberIds);
    },
    createChannel: (input) => {
      showAgents();
      locationHistory.userMoves(true);
      return workspaceController.createChannel(input);
    },
  };
  const [workspaceMainMounted, setWorkspaceMainMounted] = createSignal(false);
  createEffect(workspaceMainVisible, (visible) => {
    if (visible) setWorkspaceMainMounted(true);
  });
  const [agentChatMounted, setAgentChatMounted] = createSignal(false);
  createEffect(agentChatOpen, (open) => {
    if (open) setAgentChatMounted(true);
  });
  /** The rail button of the page. The server settings open from the server menu, so no button is current. */
  const railPage = (): PageRailPage | null => {
    const current = page();
    if (current === "agents") {
      if (workspaceOn()) {
        const route = ws.route();
        return route.kind === "view" && route.view === "routines" ? "routines" : "agents";
      }
      return layout.sidebarView();
    }
    return current === "server-settings" ? "settings" : current;
  };
  /** Closes the settings pages and shows a view of the workspace, such as Trust from Settings. */
  function openWorkspaceView(view: "trust" | "secrets") {
    showAgents();
    ws.openView(view);
  }
  /** A task that the account settings list under "This workspace". */
  function openSettingsShortcut(shortcut: WebAccountSettingsShortcut) {
    const id = server()?.id;
    if (!id) return;
    if (shortcut === "money" && trustSupported()) openWorkspaceView("trust");
    else void openServerSettings(id, null, shortcut === "money" ? "agents" : shortcut);
  }
  /**
   * The tab title and icon count what the sidebar badges count: mentions, DM messages and waiting
   * agents of every space. A host without the workspace counts its agents that wait or have a reply.
   */
  createWebTitleBadge({
    t,
    badge: () => {
      if (!workspaceOn()) return { count: attentionCount(), unread: false };
      return workspaceAttention(ws);
    },
    // Slack's tab title names the place: "#general - Market - OpenBot", "Ana - …", "Activity - …".
    place: () => {
      if (!workspaceOn() || !workspace.state.workspaceLoaded) return null;
      const workspaceName = ws.spaces.available()
        ? (ws.spaces.space(ws.spaces.current())?.name ?? ws.env.serverName())
        : ws.env.serverName();
      const route = ws.route();
      let place: string | undefined;
      if (route.kind === "channel") {
        const channel = ws.summary(route.channelId);
        if (channel)
          place = channelKind(channel) === "channel" ? `#${channel.name}` : conversationName(ws.directory(), channel);
      } else if (route.kind === "agent") place = memberById(ws.directory(), route.agentId, "").name || undefined;
      else place = workspaceViewLabel(route.view, t);
      return place ? { place, workspace: workspaceName } : null;
    },
  });
  // The browser's Back and the page rail move between the list and the conversation on a phone.
  createEffect(mobilePane, (pane) => {
    if (pane === "workspace") ws.setPhonePane("sidebar");
    else if (untrack(() => ws.state.phonePane) === "sidebar") ws.setPhonePane("main");
  });
  /** The screen that a phone shows: the list (a tab), the conversation, or the thread or details over it. */
  function phoneLevel(): WebPhoneLevel {
    // More opens from Today's header, as a screen over it: Back goes to Today, not out of the app.
    if (mobilePane() === "workspace") return workspaceOn() && phoneTab() === "more" ? "more" : "workspace";
    return workspaceOn() && ws.state.phonePane === "panel" ? "panel" : "conversation";
  }
  /** Shows the screen of a history entry. A thread that the history leaves closes; one it returns to stays closed. */
  function setPhoneLevel(level: WebPhoneLevel): void {
    if (level === "workspace" || level === "more") {
      setMobilePane("workspace");
      if (level === "more") setPhoneTab("more");
      else if (untrack(phoneTab) === "more") setPhoneTab("today");
      return;
    }
    setMobilePane("conversation");
    if (level === "conversation" && workspaceOn() && untrack(() => ws.state.phonePane) === "panel")
      workspaceController.closePanel();
  }
  createEffect(phone, (onPhone) => {
    if (onPhone) paneHistory.start();
    else paneHistory.stop();
  });
  createEffect(phoneLevel, (level) => paneHistory.sync(level));
  /** The history entry holds the phone's tab, for a reload. */
  function stampPhoneTab(): void {
    if (!ownsAddress() || !untrack(phone)) return;
    const tab = untrack(phoneTab);
    const state = isDynamicRecord(window.history.state) ? window.history.state : {};
    if (state[PHONE_TAB_KEY] !== tab) window.history.replaceState({ ...state, [PHONE_TAB_KEY]: tab }, "");
  }
  createEffect(phoneTab, () => stampPhoneTab());
  onSettled(() => {
    // An entry that Back or Forward shows can hold the tab of an older moment.
    const stamp = () => setTimeout(stampPhoneTab, 0);
    window.addEventListener("popstate", stamp);
    return () => window.removeEventListener("popstate", stamp);
  });
  // A swipe from the left edge goes back one screen on a phone, in Safari and on the Home Screen.
  // A sheet, a dialog or a page over the conversation takes no swipe: the screen under it would slide.
  createWebSwipeBack({
    enabled: () => phone() && mobilePane() === "conversation" && !overlayOpen(),
    // A thread slides off its conversation, which `web-client.css` shows under it; a conversation slides off the list.
    surface: () =>
      (untrack(phoneLevel) === "panel"
        ? document.querySelector<HTMLElement>('.web-app-frame .ws-layout[data-phone-pane="panel"] > .ws-layout-panel')
        : null) ?? document.querySelector<HTMLElement>(".web-app-frame > .app-frame-panes"),
    onBack: () => window.history.back(),
  });
  /** The workspace on a phone: Slack's tabs over the list, and one screen at a time. */
  const phoneShell = () => phone() && workspaceOn() && !noHost();
  /**
   * The notices about the server: its connection, a reload, and panels that did not load. On a phone
   * they show over the conversation and, as a bar, at the top of the tabs: there the first load too,
   * so More, with the other servers and the account, stays in reach.
   */
  const serverNotices = (bar?: boolean) => (
    <>
      {/* Once the workspace has loaded, a dropped connection reconnects silently, as in Slack: no
          notice, only a problem the owner must act on (a plan issue, a suspended server). */}
      <Show
        when={
          !noHost() &&
          workspace.state.status !== "online" &&
          !blockedServer() &&
          (!workspace.state.workspaceLoaded ||
            // The saved copy shows, and the host has not answered: say why it is not current.
            (workspace.state.cached && Boolean(workspace.state.connectionError)) ||
            Boolean(workspace.state.hostedIssue) ||
            workspace.state.recovery?.phase === "suspended")
        }
      >
        <ServerConnectionNotice
          name={workspace.state.host?.name ?? t("webClient.notice.findingHosts")}
          initial={!workspace.state.workspaceLoaded}
          bar={bar}
          issue={workspace.state.hostedIssue}
          start={workspace.state.hostedStart}
          updateVersion={workspace.state.hostRestart?.version ?? null}
          detail={
            workspace.state.hostedSleep !== "sleeping" && !workspace.state.hostedIssue && !hostUpdating()
              ? (workspace.state.connectionError?.message ?? null)
              : null
          }
          reference={
            workspace.state.hostedSleep !== "sleeping" && !workspace.state.hostedIssue && !hostUpdating()
              ? (workspace.state.connectionError?.reference ?? null)
              : null
          }
          phase={serverWorkspacePhase({
            hostedSleep: workspace.state.hostedSleep,
            updating: hostUpdating(),
            blocked: workspace.state.recovery?.phase === "suspended",
            loading: workspace.state.status === "connecting",
            hasContent: workspace.state.workspaceLoaded,
          })}
          remainingSeconds={
            // A restarting host is asked at a short, flat interval, so no countdown is shown.
            !workspace.state.hostRestart &&
            (workspace.state.recovery?.phase === "waiting" || workspace.state.recovery?.phase === "cooldown")
              ? workspace.state.recovery.remainingSeconds
              : 0
          }
          // Retry stays available while the hosts load, so a wait without end has a way out.
          busy={Boolean(workspace.state.host) && workspace.state.status === "connecting"}
          onRetry={() => void workspace.run(workspace.state.host ? workspace.reconnect : workspace.refreshHosts)}
          onManage={() => setBillingOpen(true)}
          upsell={offlineUpsell()}
        />
      </Show>
      <Show when={reloadSuggested()}>
        <section class="server-connection-notice" role="status">
          <p class="server-connection-detail">{t("webClient.notice.reloadHint")}</p>
          <div class="server-connection-actions">
            <Button variant="outline" onClick={() => window.location.reload()}>
              {t("webClient.notice.reload")}
            </Button>
          </div>
        </section>
      </Show>
      <Show when={workspace.state.status === "online" && workspace.state.panelsFailed}>
        <ServerPanelLoadNotice busy={workspace.state.panelsLoading} onRetry={() => void workspace.retryPanels()} />
      </Show>
    </>
  );
  /**
   * A tab of the bottom bar. Today, Inbox and Agents show a view, so the address names it, and a
   * reload or a shared link opens the same tab.
   */
  function selectPhoneTab(tab: WebPhoneTab): void {
    setPhoneTab(tab);
    const view = viewOfPhoneTab(tab);
    const route = untrack(ws.route);
    if (view && (route.kind !== "view" || route.view !== view)) workspaceController.openView(view, "sidebar");
  }
  /**
   * A page that the More tab opened (settings, usage, schedule) shows over the conversation pane. When
   * it closes with nothing else opened, the phone goes back to the More tab, as Slack's back button does.
   */
  let pageFromPhoneList: string | null = null;
  const phonePlaceKey = () => JSON.stringify([ws.route(), workspace.state.selectedId ?? null]);
  function openFromPhoneList(open: () => void): void {
    pageFromPhoneList = untrack(phonePlaceKey);
    open();
  }
  /** The More tab's rows after the workspace views: the server's pages, then help, as the page rail has them. */
  const phoneMoreSections = createMemo((): PhoneMoreSection[] => {
    const current = server();
    const id = current?.id;
    const online = workspace.state.status === "online";
    const serverRows: PhoneMoreRow[] = id
      ? [
          ...(tasksSupported()
            ? [
                {
                  id: "tasks",
                  label: t("app.rail.tasks"),
                  icon: <ListChecks />,
                  onSelect: () => openFromPhoneList(() => void openHostPage(id, "tasks", null)),
                },
              ]
            : []),
          {
            id: "schedule",
            label: t("app.rail.schedule"),
            icon: <CalendarClock />,
            onSelect: () => openFromPhoneList(() => void openHostPage(id, "schedule", null)),
          },
          {
            id: "usage",
            label: t("app.rail.usage"),
            icon: <ChartArea />,
            onSelect: () => openFromPhoneList(() => void openHostPage(id, "usage", null)),
          },
          ...(online
            ? [
                {
                  id: "marketplace",
                  label: t("app.rail.marketplace"),
                  icon: <Store />,
                  onSelect: () => setMarketplaceOpen(true),
                },
              ]
            : []),
          {
            id: "server-settings",
            label: t("workspace.app.menu.serverSettings"),
            icon: <Settings />,
            onSelect: () => openFromPhoneList(() => void openServerSettings(id, null)),
          },
        ]
      : [];
    return [
      { id: "server", title: current?.name ?? t("workspace.phone.server"), rows: serverRows },
      {
        id: "help",
        title: t("workspace.phone.help"),
        rows: [
          {
            id: "whats-new",
            label: t("app.help.whatsNew"),
            icon: <Sparkles />,
            onSelect: () => void openWebDestination("changelog"),
          },
          {
            id: "guides",
            label: t("app.help.guides"),
            icon: <BookOpen />,
            onSelect: () => void openWebDestination("guides"),
          },
          {
            id: "discord",
            label: t("app.help.discord"),
            icon: <MessageCircle />,
            onSelect: () => void openWebDestination("discord"),
          },
          {
            id: "feedback",
            label: t("account.menu.sendFeedback"),
            icon: <MessageCircleQuestionMark />,
            onSelect: () => void openWebDestination("feedback"),
          },
          {
            // Shows the steps, the messages between agents and long messages whole on this device.
            id: "debug",
            label: t("settings.debugMode.title"),
            icon: <Bug />,
            detail: t(debugMode() ? "workspace.debug.on" : "workspace.debug.off"),
            onSelect: () => toggleDebugMode(),
          },
        ],
      },
    ];
  });
  createEffect(page, (current) => {
    if (current !== "agents" || pageFromPhoneList === null) return;
    const before = pageFromPhoneList;
    pageFromPhoneList = null;
    if (phoneShell() && untrack(phonePlaceKey) === before) setMobilePane("workspace");
  });
  /**
   * The chat with an agent that the user opens: the owner's is the agent chat; a member's is a DM
   * channel, which the host can make first.
   */
  function userOpensAgent(agentId: string): void {
    const before = untrack(currentLocation)?.target ?? null;
    locationHistory.userOpens(
      (location) =>
        (location.target?.kind === "agent" && location.target.agentId === agentId) ||
        (location.target?.kind === "channel" && !sameTarget(location.target, before)),
      true,
    );
  }
  /** The address part of a space: its slug, or its id when it has none. */
  function spaceSlug(spaceId: string): string {
    return ws.spaces.space(spaceId)?.slug || spaceId;
  }
  /** A link to a place of the open server. It names the server, so it opens for a member of several. */
  function placeLink(target: WebLocationTarget, messageId: string | null, spaceId: string): string | null {
    const hostId = workspace.state.host?.hostId;
    if (!hostId) return null;
    const location = { hostId, space: spaceSlug(spaceId), target, messageId, page: null };
    return `${window.location.origin}${formatWebLocation(location, { includeHost: true })}`;
  }
  /** Whether a place can show: the host answers, and the lists that name the parts of a place are in. */
  const locationReady = () =>
    workspace.state.status === "online" &&
    workspace.state.workspaceLoaded &&
    workspace.state.agentsLoaded &&
    (!channelsSupported() || (channels.state.listed && ws.spaces.settled()));
  /** The message that the address of a place named. It stays in the address while that place shows. */
  const [messageAnchor, setMessageAnchor] = createSignal<{ target: WebLocationTarget; messageId: string } | null>(null);
  const currentPage = (): WebLocationPage | null => {
    const current = page();
    return current === "settings" ||
      current === "server-settings" ||
      current === "usage" ||
      current === "schedule" ||
      current === "tasks" ||
      current === "dashboard" ||
      current === "email"
      ? {
          // One Settings page: the server's sections share its address with the account's tabs.
          kind: current === "server-settings" ? "settings" : current,
          // The section stays in the address, so a reload or a shared link opens the same section.
          section:
            current === "settings"
              ? accountSettingsSection()
              : current === "server-settings"
                ? serverSettingsSection()
                : null,
        }
      : null;
  };
  /** The place on screen, for the address bar. Null until the server and its lists are in. */
  const currentLocation = createMemo((): WebLocation | null => {
    const hostId = workspace.state.host?.hostId;
    if (!hostId || !locationReady() || agentFormOpen()) return null;
    let target: WebLocationTarget | null = null;
    let space: string = GENERAL_SPACE_ID;
    if (workspaceOn()) {
      space = spaceSlug(ws.spaces.current());
      const route = ws.route();
      const panel = ws.state.panel;
      if (route.kind === "channel")
        target = {
          kind: "channel",
          channelId: route.channelId,
          threadRootId: panel?.kind === "thread" && panel.channelId === route.channelId ? panel.rootId : null,
        };
      else if (route.kind === "agent") target = { kind: "agent", agentId: route.agentId };
      else
        target = {
          kind: "view",
          view: route.view,
          agentId: route.view === "agents" ? ws.state.agentTalkAgentId : null,
        };
    } else {
      const channelId = channels.state.selectedId;
      const agentId = workspace.state.selectedId;
      if (channelId) target = { kind: "channel", channelId, threadRootId: null };
      else if (agentId) target = { kind: "agent", agentId };
    }
    const anchor = messageAnchor();
    return {
      hostId,
      space,
      target,
      messageId: anchor && sameTarget(anchor.target, target) ? anchor.messageId : null,
      page: currentPage(),
    };
  });
  function showLocationNotice(): void {
    toast(t("webClient.location.unavailable"));
  }
  /** Opens the page of an address over the place, or closes the page that shows. */
  function openLocationPage(target: WebLocationPage | null): void {
    const id = server()?.id;
    if (!target) {
      if (page() !== "agents") showAgents();
      return;
    }
    if (!id) return;
    if (target.kind === "settings" || target.kind === "server-settings") {
      // One address for every setting: a section the account has opens there; one of the server's
      // opens the server's; an old `server-settings` address opens the server's General.
      const account = webAccountSettingsTabOf(target.section);
      const serverTarget = serverSettingsTargetOf(target.section);
      if (account && target.kind === "settings") openAccountSettings(account);
      else if (serverTarget || target.kind === "server-settings") void openServerSettings(id, null, serverTarget);
      else openAccountSettings(null);
    } else if (
      (target.kind !== "tasks" || tasksSupported()) &&
      (target.kind !== "dashboard" || dashboardAllowed()) &&
      (target.kind !== "email" || emailSupported())
    )
      void openHostPage(id, target.kind, null);
  }
  /**
   * Shows a place of the open server. A conversation, a thread, a view or a space that is gone, or
   * that this reader may not see, shows the activity of the space instead, with a notice.
   */
  function showLocation(location: WebLocation): boolean {
    const controller = workspaceController;
    // A reload shows the tab of its entry; a later place shows the tab of its view.
    const restoredTab = restoredPhoneTab;
    const onList = restoredOnList && restoredTab !== null;
    restoredPhoneTab = null;
    restoredOnList = false;
    const target = location.target;
    let shown = true;
    const channelListed = (channelId: string) => channels.state.channels.some((channel) => channel.id === channelId);
    const agentListed = (agentId: string) => workspace.state.agents.some((agent) => agent.id === agentId);
    if (workspaceOn()) {
      // A conversation shows in its own space, whatever space the address names.
      const ownSpace =
        target?.kind === "channel" && controller.spaces.knowsChannel(target.channelId)
          ? controller.spaces.channelSpace(target.channelId)
          : target?.kind === "agent" && controller.spaces.knowsAgent(target.agentId)
            ? controller.spaces.agentSpace(target.agentId)
            : undefined;
      const space = ownSpace
        ? controller.spaces.space(ownSpace)
        : location.space
          ? controller.spaces.find(location.space)
          : undefined;
      if (location.space && !space) shown = false;
      if (space && space.id !== controller.spaces.current()) controller.selectSpace(space.id);
      if (target?.kind === "channel") {
        if (channelListed(target.channelId)) {
          setMobilePane("conversation");
          controller.openChannel(target.channelId);
          if (target.threadRootId) controller.openThread(target.channelId, target.threadRootId);
          else if (controller.state.panel?.kind === "thread") controller.closePanel();
          controller.focusMessage(target.channelId, location.messageId);
        } else shown = false;
      } else if (target?.kind === "agent") {
        if (agentListed(target.agentId) && controller.canMessageAgent(target.agentId)) {
          setMobilePane("conversation");
          controller.openAgent(target.agentId);
          if (location.messageId) void openMessage(target.agentId, location.messageId);
        } else shown = false;
      } else if (target?.kind === "view") {
        if (!controller.viewAvailable(target.view)) shown = false;
        else if (target.view === "agents") controller.openAgentTalk(target.agentId);
        else {
          controller.openView(target.view);
          // A phone shows DMs and Activity as tabs of its bottom bar: the address opens the tab, not a
          // screen over another tab. The address keeps naming the view.
          const tab = phoneShell() ? phoneTabOfView(target.view) : undefined;
          if (tab) {
            setPhoneTab(restoredTab ?? tab);
            setMobilePane("workspace");
          } else if (phone()) {
            // The view pushes over the list. A space that the address chose showed its list first, and
            // the pane that the view asks for can come in the same update, before the list's.
            setMobilePane("conversation");
          }
        }
      } else if (!target) {
        // An address with no place is the space's home: Today, not the last agent's chat. A page of
        // the address, such as the settings, opens over it.
        controller.openView("today");
        if (phoneShell() && !location.page) {
          setPhoneTab(restoredTab ?? "today");
          setMobilePane("workspace");
        }
      }
    } else if (target?.kind === "channel" && channelsSupported() && channelListed(target.channelId)) {
      setMobilePane("conversation");
      showAgents();
      void channels.open(target.channelId);
    } else if (target?.kind === "agent" && agentListed(target.agentId)) {
      setMobilePane("conversation");
      if (location.messageId) void openMessage(target.agentId, location.messageId);
      else void openAgentChat(target.agentId);
    } else if (target) shown = false;
    // A reload on the list keeps the list: the conversation of the address is the one under it.
    if (onList && phoneShell() && !location.page) setMobilePane("workspace");
    setMessageAnchor(shown && target && location.messageId ? { target, messageId: location.messageId } : null);
    if (!shown) {
      showLocationNotice();
      if (workspaceOn()) controller.openView("today");
    }
    openLocationPage(location.page);
    return shown;
  }
  /** Opens a place of the address bar. A place of another server connects to it first. */
  function openLocation(location: WebLocation): boolean {
    const hostId = location.hostId;
    if (hostId && hostId !== workspace.state.host?.hostId) {
      if (!workspace.state.hosts.some((host) => host.hostId === hostId)) {
        showLocationNotice();
        return false;
      }
      preselectLocation(props.accountId, hostId, location);
      setMobilePane("conversation");
      showAgents();
      void connectServer(hostId);
      return true;
    }
    return showLocation(location);
  }
  const locationHistory = createWebLocationHistory({
    current: currentLocation,
    href: (location) => formatWebLocation(location, { includeHost: workspace.state.hosts.length > 1 }),
    open: openLocation,
    unavailable: showLocationNotice,
    // On a phone the back button moves between the panes (`paneHistory`), so a place gets no entry of
    // its own there.
    ownEntries: () => !phone(),
    initial: startLocation,
    enabled: ownsAddress(),
  });
  // A thread that a reload restored shows once the place of the address opened, or never.
  createEffect(locationReady, (ready) => {
    if (!ready) return;
    const timer = setTimeout(() => paneHistory.settle(), 0);
    return () => clearTimeout(timer);
  });
  const chatHistory = {
    /** Gives the chat that the user opens now its own history entry. */
    userOpens(entry: { hostId: string; kind: "agent" | "channel"; id: string }): void {
      locationHistory.userOpens(
        (location) =>
          location.hostId === entry.hostId &&
          (entry.kind === "agent"
            ? location.target?.kind === "agent" && location.target.agentId === entry.id
            : location.target?.kind === "channel" && location.target.channelId === entry.id),
        entry.hostId !== workspace.state.host?.hostId,
      );
    },
    /** Gives the first place of the server that the user opens now its own history entry. */
    userOpensServer(hostId: string): void {
      locationHistory.userOpens((location) => location.hostId === hostId, true);
    },
  };
  // A phone opens the workspace on its list, as Slack does; an address of a conversation opens it.
  let phoneListShown = false;
  createEffect(
    () => phone() && workspaceOn(),
    (start) => {
      if (!start || phoneListShown) return;
      phoneListShown = true;
      if (!startLocation?.target && !startLocation?.page && !props.chatLink) setMobilePane("workspace");
    },
  );
  /** The settings page on screen, if any. */
  const settingsKind = (): SettingsKind | null =>
    page() === "settings" ? "personal" : page() === "server-settings" ? "server" : null;
  /** As on desktop: a routine of the schedule opens in the settings of its agent or channel. */
  function openRoutine(routine: ScheduleRoutine): void {
    setMobilePane("conversation");
    if (routine.owner.kind === "channel") {
      // An open channel does not open again, so its settings would stay under the page.
      showAgents();
      // The channel settings hold its routines one step down.
      userOpensChat("channel", routine.owner.channelId);
      void channels.editChannel(routine.owner.channelId);
      return;
    }
    const agentId = routine.owner.agentId;
    void select(agentId);
    setSettingsRequest({ agentId, nonce: Date.now(), routine: { routineId: routine.id, name: routine.name } });
  }
  function createRoutine(agentId: string): void {
    setMobilePane("conversation");
    void select(agentId);
    setSettingsRequest({ agentId, nonce: Date.now(), routine: "new" });
  }
  /** As on desktop: the empty canvas opens the agent's chat with a new routine in its settings. */
  /** Whether something covers the pane, so the history holds an entry for it. */
  const overlayOpen = () =>
    openModalCount() > 0 ||
    hostPage() !== null ||
    accountSettingsOpen() ||
    joinOpen() ||
    hostedServers.addServer() !== null ||
    billingOpen() ||
    marketplaceOpen() ||
    searchOpen() ||
    leaveRequest() !== null ||
    restartRequest() !== null ||
    serverSettings.state.open ||
    chatApps.state.open ||
    Boolean(props.agentTemplateId);
  /**
   * Closes the top of what covers the pane: a dialog or a sheet first, as Escape does, and the next
   * step back closes the page under it.
   */
  function closeOverlays(): void {
    if (closeTopModal()) return;
    if (searchOpen()) {
      setSearchOpen(false);
      return;
    }
    if (chatApps.state.open) {
      chatApps.close();
      return;
    }
    if (restartRequest() !== null) {
      setRestartRequest(null);
      return;
    }
    if (leaveRequest() !== null) {
      setLeaveRequest(null);
      return;
    }
    if (billingOpen()) {
      setBillingOpen(false);
      return;
    }
    if (hostedServers.addServer() !== null) {
      hostedServers.closeAddServer();
      return;
    }
    if (joinOpen()) {
      setJoinOpen(false);
      props.onInviteClose?.();
      return;
    }
    if (marketplaceOpen()) {
      setMarketplaceOpen(false);
      return;
    }
    if (props.agentTemplateId) {
      props.onAgentTemplateClose?.();
      return;
    }
    if (serverSettings.state.open) {
      requestSettingsLeave(() => serverSettings.setOpen(false));
      return;
    }
    if (accountSettingsOpen()) {
      setAccountSettingsOpen(false);
      return;
    }
    if (hostPage() !== null) closeHostPage();
  }
  createEffect(overlayOpen, (open) => paneHistory.syncOverlay(open));
  const unavailable = async (): Promise<never> => {
    throw new Error(t("webClient.error.desktopOnly"));
  };
  /** The agent chat, framed as a DM in the workspace. */
  // A named function, not a ternary in the prop: the compiler wraps a ternary prop in a memo, and a
  // control that reads the status in an effect callback (the formatting toolbar's buttons) would make
  // that memo there and halt the chat.
  const conversationAgentStatus = () =>
    workspace.state.status === "online" && workspace.conversation()?.page ? providerAdmin.status() : CONNECTING_STATUS;
  const webConversation = () => (
    <Conversation
      headerActions={
        <Show when={chatAppsSupported()}>
          {/* An icon, as the header's other controls: the name is its tooltip, and a narrow header keeps the agent's name. */}
          <IconButton
            variant="ghost"
            class="header-panel-toggle"
            label={t("mcp.chat.title")}
            onClick={() => {
              const id = workspace.state.selectedId;
              if (id) void chatApps.open({ kind: "agent", id });
            }}
          >
            <Blocks />
          </IconButton>
        </Show>
      }
      headerMenuActions={
        chatAppsSupported()
          ? [
              {
                id: "chat-apps",
                label: t("mcp.chat.title"),
                icon: <Blocks aria-hidden="true" />,
                onSelect: () => {
                  const id = workspace.state.selectedId;
                  if (id) void chatApps.open({ kind: "agent", id });
                },
              },
            ]
          : undefined
      }
      runtime={runtime}
      onOpenMarketplace={() => setMarketplaceOpen(true)}
      connectors={connectors}
      onOpenMarketplaceApp={(request) => {
        setSuggestedApp(request);
        setMarketplaceOpen(true);
      }}
      marketplaceAppAccess={appAccess}
      agentStatus={conversationAgentStatus()}
      accountUsage={accountUsage()}
      // As in the desktop app on a joined host: an owner or admin downloads the host's
      // providers, and Connect runs the provider's route for this tab.
      providerRuntimeStatuses={providerSettings()?.providerRuntimeStatuses}
      customProviders={providerSettings()?.customProviders}
      onDownloadProvider={providerSettings()?.onDownloadProvider}
      onCancelProviderDownload={providerSettings()?.onCancelProviderDownload}
      onConnectProvider={providerSettings() ? connectFromComposer : undefined}
      canConnectProvider={(provider) => (providerSettings()?.connection?.connectKind(provider) ?? null) !== null}
      onSignInProvider={composerSignIn() ? connectFromComposer : undefined}
      onManageProviders={providerSettings() ? openProviderSettings : undefined}
      onManageBrowserProfiles={browserProfiles() ? openBrowserProfileSettings : undefined}
      agent={conversationAgent()}
      agents={workspace.profiles()}
      modelOptions={models()}
      messages={view.messages}
      messageReferences={view.messageReferences()}
      missingMessageReferences={view.missingMessageReferences()}
      unreadCount={readState()?.unreadCount ?? 0}
      firstUnreadMessageId={readState()?.firstUnreadMessageId ?? null}
      loaded={Boolean(workspace.conversation()?.page)}
      hasOlder={workspace.conversation()?.page?.pageInfo.hasOlder}
      unloadedHistory={unloadedHistory(workspace.conversation()?.page?.pageInfo)}
      loadingOlder={workspace.conversation()?.loading}
      activeTurnId={workspace.conversation()?.page?.activeTurnId}
      activityDetail={
        workspace.state.selectedId ? workspace.state.progress[workspace.state.selectedId]?.detail : undefined
      }
      turnStepLines={workspace.stepLines()}
      skillsMarketplaceOpen={marketplaceOpen()}
      mcpSettingsOpen={serverSettings.state.open || marketplaceOpen()}
      globalOverlayOpen={
        joinOpen() || serverSettings.state.open || searchOpen() || marketplaceOpen() || hasVisibleToasts()
      }
      settingsRequest={settingsRequest()}
      messageFocusRequest={messageFocusRequest()}
      queue={workspace.state.selectedId ? workspace.state.queues[workspace.state.selectedId] : undefined}
      browserRuntime={workspace.runtime.browser}
      browserTabs={workspace.state.browserTabs}
      activeBrowserTabId={workspace.state.activeBrowserTabId}
      browserVisibilitySuspended={workspace.state.status !== "online" || pageCovered() || !agentChatOpen()}
      workspaceCovered={pageCovered() || hostOffline() || !agentChatOpen()}
      browserControlState={workspace.state.browserControlState}
      server={server()}
      presence={workspace.state.presence ?? { serverId: server()?.id ?? null, members: [], updatedAt: "" }}
      currentUserEmail={props.accountEmail ?? ""}
      isOwnSender={(senderId) =>
        isReaderAuthor(senderId, {
          memberId: workspace.state.memberId,
          accountUserId: props.accountId,
          onOwnComputer: false,
        })
      }
      browserEnabled={browserEnabled()}
      remoteDesktopEnabled={false}
      remoteDesktopSessionActive={false}
      remoteDesktopVisible={false}
      prompt={view.prompt()}
      promptUiBlock={view.promptUiBlock()}
      // The card stays in the state while the host is away, and shows again with the host's snapshot.
      approval={workspace.state.status === "online" ? view.approval() : undefined}
      browserTakeover={browserTakeover()}
      teammateRequests={teammateRequests()}
      onSelectAgent={(id) => {
        setMobilePane("conversation");
        void select(id);
      }}
      agentWaits={agentWaits()}
      onUpdateAgent={async (agentId, updates) => {
        await updateRemoteAgent(remoteAgentAdmin, { agentId, ...updates }, workspace.updateAgent);
        await workspace.refresh();
      }}
      onSetAgentAvatar={async (agentId, image) => {
        await workspace.setAvatar(agentId, image);
        await workspace.refresh();
      }}
      onSendMessage={async (text, attachments, replyTo, target, clientMessageId) => {
        // A sent prompt is what a notification later reports, so the browser asks here, from the user's action.
        requestWebNotificationPermission();
        const id = target?.agentId ?? workspace.state.selectedId;
        // A send for a host the user has left would reach the one they opened instead.
        if (!id || (target && target.serverId !== server()?.id))
          return { error: t("webClient.error.checkConversation") };
        return workspace.send(id, text, attachments, replyTo, clientMessageId);
      }}
      onMarkRead={workspace.markRead}
      onLoadOlder={() => void workspace.older()}
      onLoadLatest={workspace.refresh}
      onSearchMessages={async (query) => {
        const id = workspace.state.selectedId;
        if (!id) return { messageIds: [], total: 0 };
        const result = await workspace.runtime.search(id, query);
        return { messageIds: result.results.map((item) => item.message.id), total: result.total };
      }}
      onOpenSearchMessage={workspace.openSearchMessage}
      onTypingChange={setTyping}
      onAnswerPrompt={view.answerPrompt}
      onAnswerPastPrompt={view.answerPastPrompt}
      onPromptResolutionPresented={(_agentId, turnId, requestId) => view.presentPromptResolution(turnId, requestId)}
      onRespondToApproval={view.respondToApproval}
      onAlwaysAllowApproval={view.alwaysAllowApproval()}
      agentAutoApproves={remoteAgentAdmin.autoApproves()}
      remoteBackupModelsLoaded={remoteAgentAdmin.backupModels() !== undefined}
      remoteTaskLimitLoaded={remoteAgentAdmin.taskLimit() !== undefined}
      onUpdateAgentPermissions={remoteAgentAdmin.settings() ? remoteAgentAdmin.update : undefined}
      onClearAgentContext={clearSelectedAgentContext()}
      onRespondToBrowserTakeover={(decision) => workspace.respondToBrowserTakeover(decision)}
      onCancelQueuedMessage={workspace.cancelQueued}
      onSteerQueuedMessage={workspace.steerQueued}
      onUpdateQueuedMessage={workspace.updateQueued}
      onReorderQueue={workspace.reorderQueue}
      onActivateBrowserTab={workspace.activateBrowserTab}
      onCloseBrowserTab={(tabId) => workspace.runtime.closeBrowserTab(tabId)}
      onOpenRemoteDesktop={unavailable}
      onStop={() => {
        const page = workspace.conversation()?.page;
        if (page?.activeTurnId) void workspace.run(() => workspace.runtime.stop(page.agentId, page.activeTurnId ?? ""));
      }}
    />
  );
  return (
    <RemoteChatContentProvider value={remoteChatContent}>
      <ConversationControllerProvider controller={controller}>
        <ChatAppsDialog
          {...chatApps.state}
          onMode={chatApps.onMode}
          onSave={() => void chatApps.save()}
          onClose={chatApps.close}
        />
        {/* Once per app: the notices render twice on a phone. */}
        <ImageAnnotatorHost />
        <ChannelsControllerProvider controller={channels}>
          {/* As on desktop: the page rail sits at the left of the frame. */}
          <div class="app-window web-app-window">
            <PageRail
              hidden={false}
              logo={{ variant: "production", href: "/" }}
              current={railPage()}
              pinned={layout.railPinnedWithContent(dashboardCards() > 0 ? ["dashboard"] : [])}
              onPinChange={layout.setRailPinned}
              usageRows={usageRows()}
              onAgents={() => {
                showSidebarView("agents");
                if (workspaceOn()) ws.openView("agents");
              }}
              onRoutines={
                routinesSupported()
                  ? () => {
                      if (workspaceOn()) {
                        showSidebarView("agents");
                        ws.openView("routines");
                      } else {
                        showSidebarView("routines");
                      }
                    }
                  : undefined
              }
              onTasks={
                tasksSupported()
                  ? (button) => {
                      const id = server()?.id;
                      if (id) void openHostPage(id, "tasks", button);
                    }
                  : undefined
              }
              onSchedule={(button) => {
                const id = server()?.id;
                if (id) void openHostPage(id, "schedule", button);
              }}
              onDashboard={dashboardRailAction()}
              onUsage={(button) => {
                const id = server()?.id;
                if (id) void openHostPage(id, "usage", button);
              }}
              onEmail={emailRailAction()}
              onMarketplace={workspace.state.status === "online" ? () => setMarketplaceOpen(true) : undefined}
              onSettings={() => openAccountSettings()}
              help={
                <RailHelpMenu
                  version={null}
                  onOpenWhatsNew={() => void openWebDestination("changelog")}
                  onOpenLink={(destination) => void openWebDestination(destination)}
                />
              }
            />
            <WorkspaceFrame
              class="web-app-frame"
              data-web-mobile-pane={mobilePane()}
              data-web-phone-shell={phoneShell() ? "" : undefined}
              // The saved copy shows while the host answers: the messages are a little dim until then.
              data-web-stale={workspace.state.cached ? "" : undefined}
              aria-busy={workspace.state.cached ? "true" : undefined}
              compact={compact()}
              blockedServer={blockedServer()}
              initialLoading={hostOffline()}
              connection={
                <>
                  {serverNotices()}
                  <Show
                    when={
                      agentChatOpen() &&
                      (workspace.state.status === "online" ||
                        (workspace.state.workspaceLoaded &&
                          Boolean(workspace.selected()) &&
                          !workspace.conversation()?.page))
                    }
                  >
                    <ConversationLoadNotice
                      name={workspace.selected()?.name ?? ""}
                      loading={
                        workspace.state.status === "online" &&
                        !workspace.conversation()?.page &&
                        workspace.conversation()?.loading === true
                      }
                      error={
                        workspace.state.status === "online"
                          ? (workspace.conversation()?.error ?? null)
                          : t("webClient.error.hostNotConnected")
                      }
                      onRetry={() => {
                        if (workspace.state.status !== "online") {
                          void workspace.run(workspace.state.host ? workspace.reconnect : workspace.refreshHosts);
                          return;
                        }
                        const id = workspace.state.selectedId;
                        if (id) void workspace.select(id);
                      }}
                    />
                  </Show>
                </>
              }
              onRetryServer={(serverId) =>
                workspace.run(async () => {
                  const host = workspace.state.hosts.find((item) => item.hostId === serverId);
                  if (host) await workspace.connect(host);
                })
              }
              windowPage={page()}
              sidebarHidden={tasksAgentsHidden()}
              page={
                <Show
                  when={
                    page() === "usage" || page() === "schedule" || page() === "dashboard" || page() === "email"
                      ? server()
                      : undefined
                  }
                  fallback={
                    <Show when={settingsKind()}>
                      <SettingsPageFrame
                        heading={
                          <h1 class="settings-page-title" tabindex={-1}>
                            {t("app.settingsPage.title")}
                          </h1>
                        }
                        nav={
                          <SettingsNav
                            items={settingsNavItems({
                              personal: WEB_ACCOUNT_SETTINGS_TABS,
                              server: server() ? serverSections() : [],
                              actions: [
                                ...(server() && ws.viewAvailable("secrets") ? (["secrets"] as const) : []),
                                ...(server() && trustSupported() ? (["money"] as const) : []),
                                "billing",
                              ],
                            })}
                            active={
                              settingsKind() === "personal"
                                ? { kind: "personal", id: accountSettingsSection() ?? "profile" }
                                : { kind: "server", id: shownServerSection() }
                            }
                            serverName={server()?.name}
                            onSelect={(item) => {
                              const id = server()?.id;
                              if (item.kind === "personal") {
                                const tab = WEB_ACCOUNT_SETTINGS_TABS.find((candidate) => candidate === item.id);
                                openAccountSettings(tab ?? null);
                              } else if (item.kind === "server") {
                                if (id) void openServerSettings(id, null, item.id);
                              } else if (item.id === "money") openWorkspaceView("trust");
                              else if (item.id === "secrets") openWorkspaceView("secrets");
                              else {
                                showAgents();
                                setBillingOpen(true);
                              }
                            }}
                          />
                        }
                        onMounts={setSettingsMounts}
                        onEscape={showAgents}
                        section={settingsKind() === "personal" ? accountSettingsSection() : serverSettingsSection()}
                      />
                    </Show>
                  }
                >
                  {(target) => (
                    <Switch
                      fallback={
                        <Loading>
                          <AgentUsagePanel
                            port={usageCalls}
                            serverId={target().id}
                            hostName={target().name}
                            onBack={closeHostPage}
                          />
                        </Loading>
                      }
                    >
                      <Match when={page() === "schedule"}>
                        <Loading>
                          <ScheduleView
                            serverId={target().id}
                            hostName={target().name}
                            onBack={closeHostPage}
                            source={scheduleSource}
                            agents={workspace.profiles()}
                            channels={channels.state.channels}
                            channelsSupported={channels.supported()}
                            onOpenAgent={(agentId) => {
                              setMobilePane("conversation");
                              void select(agentId);
                            }}
                            onOpenRoutine={openRoutine}
                            onCreateRoutine={createRoutine}
                          />
                        </Loading>
                      </Match>
                      <Match when={page() === "dashboard"}>
                        <For each={[target().id]}>
                          {(serverId) => (
                            <Loading>
                              <DashboardScreen
                                serverId={serverId}
                                port={dashboardCalls}
                                agentName={dashboardAgentName}
                                onAskUpdate={(card) => askDashboardUpdate(serverId, card)}
                              />
                            </Loading>
                          )}
                        </For>
                      </Match>
                      <Match when={page() === "email"}>
                        <For each={[target().id]}>
                          {(serverId) => (
                            <Loading>
                              <EmailScreen
                                host={emailHost}
                                canManage={() => canAdministerServer(workspace.state.host?.role)}
                                canReorder={() => workspace.state.capabilities.includes(EMAIL_ORDER_CAPABILITY)}
                                features={() => ({
                                  suggest: workspace.state.capabilities.includes(EMAIL_SUGGEST_CAPABILITY),
                                  files: workspace.state.capabilities.includes(EMAIL_FILES_CAPABILITY),
                                  signatureCards: workspace.state.capabilities.includes(
                                    EMAIL_SIGNATURE_CARDS_CAPABILITY,
                                  ),
                                  domainRules: workspace.state.capabilities.includes(EMAIL_DOMAIN_RULES_CAPABILITY),
                                })}
                                drafts={() => workspace.state.capabilities.includes(EMAIL_DRAFTS_CAPABILITY)}
                                templates={() => workspace.state.capabilities.includes(EMAIL_TEMPLATES_CAPABILITY)}
                                serverId={serverId}
                                dictation={null}
                                models={models}
                                sendShortcut={deviceSendShortcut()}
                                people={() => workspace.state.presence?.members ?? []}
                              />
                            </Loading>
                          )}
                        </For>
                      </Match>
                    </Switch>
                  )}
                </Show>
              }
              left={
                <>
                  <Show
                    when={workspaceOn()}
                    fallback={
                      <Sidebar
                        agentsConnecting={!noHost() && !workspace.state.agentsLoaded}
                        channels={
                          channelsListed() ? channels.state.channels.filter((channel) => !channel.archived) : []
                        }
                        deletedChannels={
                          channelsListed() ? channels.state.channels.filter((channel) => channel.archived) : []
                        }
                        activeChannelId={tasksOpen() ? null : channels.state.selectedId}
                        onSelectChannel={openChannel}
                        onEditChannel={(id) => openChannel(id, true)}
                        onDeleteChannel={channels.deletionSupported() ? channels.remove : undefined}
                        onRestoreChannel={channels.deletionSupported() ? channels.restore : undefined}
                        showingArchivedChannels={channelsListed() && channels.state.archived}
                        onToggleArchivedChannels={channelsListed() ? channels.toggleArchived : undefined}
                        onCreateChannel={channelsListed() ? channels.create : undefined}
                        onMarkAllRead={
                          workspace.state.status === "online"
                            ? () => {
                                void (async () => {
                                  const [agentsOk, channelsOk] = await Promise.all([
                                    workspace.markAllRead().then(
                                      () => true,
                                      () => false,
                                    ),
                                    channelsSupported()
                                      ? channels.markAllRead().catch(() => false)
                                      : Promise.resolve(true),
                                  ]);
                                  if (!agentsOk || !channelsOk) {
                                    actionToast.error(t("chat.unread.markReadFailed"), {
                                      report: { operation: "other", source: "action", cause_code: "unknown" },
                                    });
                                  }
                                })();
                              }
                            : undefined
                        }
                        hasUnread={
                          workspace.profiles().some((agent) => (workspace.state.unreadCounts[agent.id] ?? 0) > 0) ||
                          channels.hasUnread()
                        }
                        view={layout.sidebarView()}
                        serverName={workspace.state.host?.name ?? "Atelier"}
                        serverUpdate={(() => {
                          const id = server()?.id;
                          const badge = id ? serverUpdateBadge(id) : null;
                          return id && badge ? { ...badge, onOpen: () => void showServerUpdate(id) } : undefined;
                        })()}
                        serverMenu={{
                          servers: shownServers(),
                          hiddenServers: hiddenServers(),
                          ...serverActionCallbacks,
                        }}
                        agents={workspace.profiles()}
                        activeAgentId={tasksOpen() || channelOpen() ? "" : (workspace.state.selectedId ?? "")}
                        people={[]}
                        directThreads={[]}
                        activeDirectMemberId={null}
                        agentStates={sidebarAgentStates()}
                        channelWaits={sidebarChannelWaitStates()}
                        agentMoods={sidebarAgentMoods()}
                        layout={workspace.state.sidebarLayout}
                        layoutMutable={
                          workspace.state.status === "online" && workspace.state.capabilities.includes("sidebar-layout")
                        }
                        collapsedSectionIds={workspace.preferences.collapsedSidebarSectionIds()}
                        onMutateLayout={workspace.mutateSidebarLayout}
                        sectionDuplicateSupported={
                          workspace.state.status === "online" &&
                          workspace.state.capabilities.includes("agent-duplication") &&
                          workspace.state.capabilities.includes("sidebar-layout")
                        }
                        duplicatingSectionIds={workspace.duplicatingSectionIds()}
                        onDuplicateSection={workspace.duplicateSection}
                        onToggleSection={workspace.preferences.toggleSidebarSection}
                        pinnedItems={workspace.preferences.pinnedSidebarItems()}
                        peopleOrder={[]}
                        onPin={workspace.preferences.pinSidebarItem}
                        onUnpin={workspace.preferences.unpinSidebarItem}
                        onReorderPinned={workspace.preferences.reorderPinnedSidebarItems}
                        onReorderPeople={() => {}}
                        onSelectAgent={(id) => {
                          setMobilePane("conversation");
                          void select(id);
                        }}
                        onSelectPerson={() => {}}
                        onCreateAgent={startCreate}
                        createSupported={createSupported()}
                        onEditAgent={(id) => {
                          setMobilePane("conversation");
                          void select(id);
                          setSettingsRequest({ agentId: id, nonce: Date.now() });
                        }}
                        duplicateSupported={
                          workspace.state.status === "online" &&
                          workspace.state.capabilities.includes("agent-duplication")
                        }
                        duplicatingAgentIds={new Set(workspace.state.duplicatingAgentIds)}
                        onMarkAgentUnread={
                          workspace.state.capabilities.includes("conversation-unread")
                            ? (agentId) => {
                                void workspace.markUnread(agentId).then(
                                  () => toast.success(t("sidebar.agentMenu.markedUnread")),
                                  () =>
                                    actionToast.error(t("sidebar.agentMenu.markUnreadFailed"), {
                                      report: { operation: "other", source: "action", cause_code: "unknown" },
                                    }),
                                );
                              }
                            : undefined
                        }
                        onDuplicateAgent={workspace.duplicateAgent}
                        deleteSupported={
                          workspace.state.status === "online" && canAdministerServer(workspace.state.host?.role)
                        }
                        marketplaceSupported={workspace.state.status === "online"}
                        onDeleteAgent={workspace.deleteAgent}
                        userHiddenAgents={workspace.state.userHiddenAgents}
                        onHideAgent={hideSupported() ? (agentId) => setAgentHidden(agentId, true) : undefined}
                        onRestoreAgent={hideSupported() ? (agentId) => setAgentHidden(agentId, false) : undefined}
                        compact={compact()}
                        onExpand={layout.expandSidebar}
                        onOpenSearch={() => setSearchOpen(true)}
                        searchShortcut={globalSearchShortcutLabel(currentDevicePlatform())}
                        onOpenMarketplace={() => setMarketplaceOpen(true)}
                        footer={
                          <>
                            <SidebarAlertCards
                              cards={alertCards}
                              serverName={server()?.name ?? ""}
                              members={workspace.state.presence?.members ?? []}
                              onOpenStorage={(serverId) => void openServerSettings(serverId, null, "storage")}
                            />
                            <Show when={!alertCards.shown() && !communityCard.dismissed()}>
                              <SidebarCommunityCard
                                onJoinDiscord={() => void openWebDestination("discord")}
                                onFollowX={() => void openWebDestination("x")}
                                onDismiss={communityCard.dismiss}
                              />
                            </Show>
                          </>
                        }
                        emptyAction={
                          firstAgent()
                            ? {
                                label: t("sidebar.empty.firstAgent"),
                                avatarSeed: agentAvatar().avatarSeed,
                                avatarHue: agentAvatar().avatarHue,
                                onSelect: startCreate,
                              }
                            : undefined
                        }
                      />
                    }
                  >
                    <WorkspaceProvider controller={ws}>
                      <Show
                        when={phoneShell()}
                        fallback={
                          <div id="agent-sidebar" class="sidebar ws-frame-sidebar">
                            <WorkspaceSidebarPane searchShortcut={globalSearchShortcutLabel(currentDevicePlatform())} />
                          </div>
                        }
                      >
                        <div id="agent-sidebar" class="sidebar ws-frame-sidebar ws-phone-shell">
                          <WebPhoneShell
                            tab={phoneTab()}
                            onTab={selectPhoneTab}
                            searchShortcut={globalSearchShortcutLabel(currentDevicePlatform())}
                            account={{
                              name: workspacePersonName({
                                name: props.accountName,
                                email: props.accountEmail,
                              }),
                              email: props.accountEmail ?? "",
                              avatarUrl: props.accountAvatarUrl ?? null,
                            }}
                            onOpenAccount={() => openFromPhoneList(() => openAccountSettings())}
                            moreSections={phoneMoreSections()}
                            banner={serverNotices(true)}
                          />
                        </div>
                      </Show>
                    </WorkspaceProvider>
                  </Show>
                  <WebMobileNavigation
                    hidden={workspaceOn()}
                    activePane={mobilePane()}
                    routines={routinesView()}
                    onChange={setMobilePane}
                    attentionCount={attentionCount()}
                  />
                </>
              }
              after={
                <>
                  <Show when={workspaceOn()}>
                    <WorkspaceProvider controller={ws}>
                      <WorkspaceChrome />
                    </WorkspaceProvider>
                  </Show>
                  <ServerUpdateDialogHost hosts={workspace.hostViews()} />
                  <HostedServerUpsell
                    accountId={props.accountId}
                    canOffer={
                      hostedServers.available() &&
                      hostedServers.loaded() &&
                      !hostedServers.ownsHostedServer() &&
                      server()?.role === "owner" &&
                      server()?.hosted !== true
                    }
                    serverId={server()?.id ?? ""}
                    host={{ name: server()?.name ?? "" }}
                    busy={(agentId) => Boolean(workspace.state.conversations[agentId]?.page?.activeTurnId)}
                    openPlans={() => hostedServers.openAddServer("upsell")}
                    track={(action, entryPoint) =>
                      desktopAnalytics.track("hosted_server_upsell", { action, entry_point: entryPoint })
                    }
                  />
                  <Show when={addServerLoaded()}>
                    <Loading>
                      <AddServerOverlay
                        open={hostedServers.addServer() !== null}
                        entryPoint={hostedServers.addServer()?.entryPoint}
                        calls={hostedServers.calls}
                        servers={servers()}
                        onRefreshServers={workspace.retryHosts}
                        resume={hostedServers.addServer()?.resume}
                        onClose={hostedServers.closeAddServer}
                        onOpenServer={(serverId) => {
                          hostedServers.closeAddServer();
                          selectServer(serverId);
                        }}
                        onContactUs={() => window.location.assign(HOSTED_SERVER_CONTACT_URL)}
                        onJoinWithInvite={() => {
                          hostedServers.closeAddServer();
                          setJoinOpen(true);
                        }}
                        onManageServers={() => setBillingOpen(true)}
                      />
                    </Loading>
                  </Show>
                  <Show when={joinOpen()}>
                    <Loading>
                      <JoinServerOverlay
                        open={joinOpen()}
                        inviteUrl={props.inviteUrl ?? ""}
                        accountEmail={props.accountEmail ?? ""}
                        onClose={() => {
                          setJoinOpen(false);
                          props.onInviteClose?.();
                        }}
                        onPreview={({ inviteUrl }) => workspace.runtime.previewInvite(inviteUrl)}
                        onJoin={({ inviteUrl }) => workspace.joinInvite(inviteUrl)}
                      />
                    </Loading>
                  </Show>
                  <Show when={marketplaceOpen()}>
                    <Loading>
                      <MarketplaceOverlay
                        open={marketplaceOpen()}
                        onOpenChange={setMarketplaceOpen}
                        calls={marketplaceCalls}
                        connectors={connectors}
                        server={server()}
                        agents={workspace.state.agents}
                        activeAgentId={workspace.state.selectedId ?? ""}
                        composerAvailable={status().phase === "ready" && !agentFormOpen()}
                        onOpenAgent={(agentId) => {
                          setMobilePane("conversation");
                          if (agentId !== workspace.state.selectedId) void select(agentId);
                          else {
                            // The agent is already loaded; only what covers its conversation closes.
                            userOpensChat("agent", agentId);
                            setCreating(false);
                            showAgents();
                            channels.close();
                          }
                        }}
                        onAgentInstalled={async (agent) => {
                          setMarketplaceOpen(false);
                          await openAddedAgent(agent);
                        }}
                        pluginSlug={suggestedApp()?.appId ?? props.pluginSlug}
                        pluginConnect={suggestedApp()?.connect ?? false}
                        onPluginSlugConsumed={() => {
                          if (suggestedApp()) setSuggestedApp(null);
                          else props.onPluginSlugConsumed?.();
                        }}
                      />
                    </Loading>
                  </Show>
                  <Show when={accountSettingsLoaded()}>
                    <Loading>
                      <WebAccountSettings
                        open={accountSettingsOpen() && settingsPlacement("personal") !== undefined}
                        page={settingsPlacement("personal")}
                        onOpenChange={setAccountSettingsOpen}
                        account={account()}
                        calls={accountCalls}
                        language={props.language}
                        onChangeLanguage={props.onChangeLanguage}
                        appearance={props.appearance}
                        onChangeAppearance={props.onChangeAppearance}
                        onOpenBilling={() => setBillingOpen(true)}
                        onSignOut={signOut}
                        section={accountSettingsSection()}
                        onSectionChange={setAccountSettingsSection}
                        onOpenShortcut={server() ? openSettingsShortcut : undefined}
                        onOpenQuietHours={ownerAway.supported() ? () => setQuietHoursOpen(true) : undefined}
                        notifications={notificationSettings}
                        agentNoise={
                          workspaceOn() && workspaceController.agentNoiseSupported()
                            ? {
                                agents: workspace.state.agents
                                  .filter(
                                    (agent) =>
                                      !workspace.state.userHiddenAgents.some((hidden) => hidden.agentId === agent.id),
                                  )
                                  .map((agent) => ({ id: agent.id, name: agent.name })),
                                level: workspaceController.agentNoise,
                                onChange: workspaceController.setAgentNoise,
                              }
                            : undefined
                        }
                        push={{
                          availability: push.availability(),
                          hostName: workspace.state.host?.name ?? "",
                          enabled: push.enabled(),
                          busy: push.busy(),
                          failure: push.failure(),
                          onChange: (enabled) => void (enabled ? push.enable() : push.disable()),
                        }}
                      />
                    </Loading>
                  </Show>
                  <Show when={quietHoursOpen()}>
                    <Loading>
                      <QuietHoursSettingsDialog away={ownerAway} onClose={() => setQuietHoursOpen(false)} />
                    </Loading>
                  </Show>
                  <Show when={props.agentTemplateId}>
                    <Loading>
                      <SharedAgentInstallOverlay
                        templateId={props.agentTemplateId}
                        server={server()}
                        calls={agentTemplateCalls}
                        onOpenLink={(url) => void openWebLink(url)}
                        onClose={() => props.onAgentTemplateClose?.()}
                        onInstalled={openAddedAgent}
                      />
                    </Loading>
                  </Show>
                  <Show when={serverSettingsLoaded() && server()}>
                    {(target) => (
                      <Loading>
                        <ServerSettingsOverlay
                          open={serverSettings.state.open && settingsPlacement("server") !== undefined}
                          page={settingsPlacement("server")}
                          restoreFocusTarget={serverSettings.restoreTarget()}
                          initialSection={serverSettingsSection()}
                          onSectionChange={setServerSettingsSection}
                          onAvailableSectionsChange={setServerSections}
                          shortcuts={{
                            ...(trustSupported() ? { money: () => openWorkspaceView("trust") } : {}),
                            notifications: () => openAccountSettings("notifications"),
                            appearance: () => openAccountSettings("appearance"),
                          }}
                          platform="darwin"
                          remoteDesktopSupported={false}
                          server={target()}
                          email={emailHost}
                          hostStatus={null}
                          connectors={connectors}
                          members={serverSettings.state.members}
                          invites={serverSettings.state.invites}
                          loading={serverSettings.state.loading}
                          loadError={serverSettings.state.error}
                          onRetry={serverSettings.refresh}
                          onSaveIdentity={serverSettings.saveIdentity}
                          onSetMuted={async (muted) => setMuted(target().id, muted)}
                          onSetNotificationLevel={async (level) => setNotificationLevel(target().id, level)}
                          // Publication and screen recording belong to the computer that runs the server.
                          onSetPublished={unavailable}
                          onCreateInvite={serverSettings.createInvite}
                          license={licenseCalls}
                          onContactUs={() => window.location.assign(HOSTED_SERVER_CONTACT_URL)}
                          onUpdateMember={serverSettings.updateMember}
                          onRemoveMember={serverSettings.removeMember}
                          onRevokeInvite={serverSettings.revokeInvite}
                          onOpenScreenRecordingSettings={unavailable}
                          onRecheckScreenRecording={unavailable}
                          mcpServers={serverSettings.state.mcp}
                          mcpLoadError={serverSettings.state.mcpError}
                          onMcpSectionShown={() => {
                            void serverSettings.refreshMcp();
                            if (mcpSignInSupported()) void serverSettings.refreshMcpSignIns().catch(() => undefined);
                          }}
                          onRetryMcpServers={() => void serverSettings.refreshMcp()}
                          onSaveMcpServer={async (config) => {
                            await serverSettings.saveMcpServer(config);
                            // A saved row can name an address the host is already signed in to.
                            if (mcpSignInSupported()) void serverSettings.refreshMcpSignIns().catch(() => undefined);
                          }}
                          onRemoveMcpServer={serverSettings.removeMcpServer}
                          onSetMcpServerEnabled={serverSettings.setMcpServerEnabled}
                          onTestMcpServer={serverSettings.testMcpServer}
                          // A host with `sign-in-relay-v1` signs in through this browser and a pasted address.
                          // An older host opens the page in its own browser, and the live view shows it here.
                          mcpSignIn={
                            mcpSignInSupported()
                              ? {
                                  states: serverSettings.state.mcpSignIns,
                                  remote: {
                                    hostName: target().name,
                                    runtime: workspace.runtime.browser,
                                    clipboard: workspace.state.capabilities.includes("browser-view-clipboard"),
                                    pages: serverSettings.state.mcpSignInPages,
                                    relay: workspace.state.capabilities.includes(SIGN_IN_RELAY_CAPABILITY)
                                      ? {
                                          pages: serverSettings.state.mcpSignInRelays,
                                          paste: serverSettings.pasteMcpSignInRelay,
                                          open: serverSettings.openMcpSignInRelay,
                                        }
                                      : undefined,
                                  },
                                  start: serverSettings.signInMcpServer,
                                  cancel: serverSettings.cancelMcpSignIn,
                                  signOut: serverSettings.signOutMcpServer,
                                  app: workspace.state.capabilities.includes("mcp-sign-in-app-v1")
                                    ? {
                                        load: serverSettings.mcpSignInApp,
                                        save: serverSettings.saveMcpSignInApp,
                                        remove: serverSettings.removeMcpSignInApp,
                                      }
                                    : undefined,
                                }
                              : undefined
                          }
                          storage={{
                            hostName: target().name,
                            calls: storageCalls,
                            hygiene: serverHasStorageHygiene(target()) ? storageHygieneCalls : undefined,
                            onOpenAgent: (agentId) => {
                              serverSettings.setOpen(false);
                              setMobilePane("conversation");
                              void select(agentId);
                            },
                            onShowMessage: (agentId, messageId) => {
                              serverSettings.setOpen(false);
                              void openMessage(agentId, messageId);
                            },
                          }}
                          // Every member lists; the host deletes only for an owner or admin.
                          hostedSites={
                            workspace.state.capabilities.includes(HOSTED_SITES_CAPABILITY)
                              ? { api: hostedSiteCalls, onOpenSite: (url) => void openWebLink(url) }
                              : undefined
                          }
                          providers={providerSettings()}
                          hostUpdate={{ calls: hostUpdateCalls }}
                          hostBackups={
                            canAdministerServer(workspace.state.host?.role) &&
                            workspace.state.capabilities.includes(FORK_HOST_CAPABILITY)
                              ? {
                                  calls: hostBackupsCalls,
                                  cloud: hostCloudBackupsCalls,
                                  canRestore: workspace.state.host?.role === "owner",
                                }
                              : undefined
                          }
                          hostTimezone={{ calls: hostTimezoneCalls }}
                          hostMemoryLimit={{ calls: hostMemoryLimitCalls }}
                          hostTurnLimits={{ calls: hostTurnLimitsCalls }}
                          hostNotificationModes={{ calls: hostNotificationModesAdminCalls }}
                          hostPromptCacheTtl={{ calls: hostPromptCacheTtlCalls }}
                          providerEnvironment={{ calls: hostProviderEnvironmentCalls }}
                          agentAccess={{
                            calls: hostAgentAccessCalls,
                            listAgents: () => workspace.runtime.listAgents(),
                          }}
                          serverAudit={{
                            calls: hostServerAuditCalls,
                            listAgents: () => workspace.runtime.listAgents(),
                          }}
                          workspaceSettings={{
                            calls: serverSettings.workspaceSettings,
                            catalog: () => ({ modelOptions: models(), agentStatus: status() }),
                          }}
                          browserProfiles={browserProfileSettings()}
                          // Any member imports into a host with `agent-import-v1`.
                          agentImport={
                            workspace.state.capabilities.includes(AGENT_IMPORT_CAPABILITY)
                              ? {
                                  calls: agentImportCalls,
                                  onOpenAgent: (agentId) => {
                                    serverSettings.setOpen(false);
                                    setMobilePane("conversation");
                                    void select(agentId);
                                  },
                                  onClose: () => serverSettings.setOpen(false),
                                }
                              : undefined
                          }
                        />
                      </Loading>
                    )}
                  </Show>
                  <LeaveServerDialog
                    server={leaveServer()}
                    removeOwned={leaveRequest()?.removeOwned ?? false}
                    onClose={() => setLeaveRequest(null)}
                    onLeave={leaveHost}
                    restoreFocusTarget={leaveRequest()?.trigger}
                  />
                  <RestartServerDialog
                    server={restartServer()}
                    servers={servers()}
                    onClose={() => setRestartRequest(null)}
                    onRestart={restartHost}
                    restoreFocusTarget={restartRequest()?.trigger}
                  />
                  <Show when={billingLoaded()}>
                    <Loading>
                      <BillingDialog
                        open={billingOpen()}
                        onOpenChange={setBillingOpen}
                        store={billing}
                        hostedServers={billingHostedServers}
                        license={
                          <LicenseSection
                            store={license}
                            onManagePayment={() => void billing.openPortal({ flow: "manage" })}
                            onContactUs={licenseContactUs(() => window.location.assign(HOSTED_SERVER_CONTACT_URL))}
                          />
                        }
                      />
                    </Loading>
                  </Show>
                  <Show when={channels.state.editing === "create"}>
                    <Loading>
                      <ChannelCreateOverlay />
                    </Loading>
                  </Show>
                  <Show when={searchOpen()}>
                    <Loading>
                      <GlobalSearchOverlay
                        open={searchOpen()}
                        agents={workspace.profiles()}
                        channels={channels.supported() ? globalSearchChannels(channels.state.channels) : undefined}
                        shortcuts={keyboardShortcuts(t, currentDevicePlatform(), "web")}
                        onSearchMessages={searchAllMessages}
                        onOpenChange={setSearchOpen}
                        onSelectAgent={(id) => {
                          setMobilePane("conversation");
                          void select(id);
                        }}
                        onSelectChannel={openChannel}
                        onSelectMessage={(agentId, messageId) => void openMessage(agentId, messageId)}
                      />
                    </Loading>
                  </Show>
                </>
              }
            >
              <Show when={tasksOpen() ? server() : undefined}>
                {(target) => (
                  <Loading>
                    <TasksView
                      serverId={target().id}
                      hostName={target().name}
                      onBack={closeHostPage}
                      agentsOpen={!tasksAgentsHidden()}
                      onToggleAgents={() => setTasksAgentsOpen(tasksAgentsHidden())}
                      source={tasksSource}
                      agents={workspace.profiles()}
                      onOpenLink={(url) => void openWebLink(url)}
                      onAttachmentAction={(attachment) =>
                        void runtime.agent
                          .openAttachment({ attachmentId: attachment.id, action: "download" })
                          .catch((error: unknown) =>
                            actionToast.error(text.errorMessage(error, t("attachment.error.open"))),
                          )
                      }
                      approvals={workspace.state.approvals}
                      onRespondApproval={async (approval, decision) => {
                        await workspace.approve({ requestId: approval.requestId, decision });
                        return true;
                      }}
                    />
                  </Loading>
                )}
              </Show>
              <Show when={tasksOpen() ? undefined : serverOnboarding()}>
                {(settings) => (
                  <Loading>
                    <ServerOnboarding
                      serverName={server()?.name ?? ""}
                      setup={hostSetupProviderProps(settings())}
                      onContinue={(provider, model) => {
                        const id = server()?.id;
                        if (id)
                          setServerSetupChoices((current) => ({
                            ...current,
                            [id]: { preferredProvider: provider, preferredModel: model },
                          }));
                      }}
                    />
                  </Loading>
                )}
              </Show>
              <Show
                when={
                  agentDialogOpen() ? "dialog" : !tasksOpen() && agentFormOpen() && !serverOnboarding() ? "page" : null
                }
                keyed
              >
                {(form) => (
                  <Loading>
                    <WebAgentSettings
                      runtime={workspace.runtime}
                      capabilities={workspace.state.capabilities}
                      dialog={form === "dialog"}
                      first={firstAgent()}
                      preference={serverSetupChoice()}
                      customProviders={providerSettings()?.customProviders}
                      onManageProviders={providerSettings() ? openProviderSettings : undefined}
                      liveModels={models()}
                      liveStatus={status()}
                      // A new form starts empty, with the avatar that the first-agent row showed.
                      initialDraft={{ ...createFirstAgentDraft(), ...untrack(agentAvatar) }}
                      onDraftChange={({ avatarSeed, avatarHue }) => setAgentAvatar({ avatarSeed, avatarHue })}
                      onClose={() => setCreating(false)}
                      onSaved={async (agentId) => {
                        await workspace.refresh();
                        setAgentAvatar(newAgentAvatar());
                        setCreating(false);
                        // As every create flow: the new thing opens.
                        if (workspaceOn()) ws.openAgent(agentId);
                        else void select(agentId);
                      }}
                    />
                  </Loading>
                )}
              </Show>
              <Show when={workspaceMainActive() && workspaceMainMounted()}>
                <div
                  class="web-pane-slot"
                  hidden={!workspaceMainVisible()}
                  inert={!workspaceMainVisible()}
                  aria-hidden={!workspaceMainVisible() ? "true" : undefined}
                >
                  <WorkspaceProvider controller={ws}>
                    <WorkspaceMain />
                  </WorkspaceProvider>
                </div>
              </Show>
              <Show when={!workspaceOn() && !tasksOpen() && !agentFormOpen() && channelOpen()}>
                {/* Keyed by the channel: the view reads its channel once, so another channel opens a new view. */}
                <Show when={channels.state.selectedId} keyed>
                  {(channelId) => {
                    const isOwnSender = (senderId: string) =>
                      isReaderAuthor(senderId, {
                        memberId: workspace.state.memberId,
                        accountUserId: props.accountId,
                        onOwnComputer: false,
                      });
                    const channelView = createChannelConversation({
                      channelId,
                      isOwnSender,
                      connectionReady: () => workspace.state.status === "online",
                      // The routines of a joined host go through its event API, which the channels port gives.
                      routines: {
                        localHost: () => false,
                        eventsServerId: () => undefined,
                        routineRecovery: () => false,
                        webhookTests: () => false,
                      },
                      approvals: () => workspace.state.approvals,
                      takeovers: () => workspace.state.takeovers,
                      attentionItems: () => workspace.state.attentionItems,
                    });
                    return (
                      <Conversation
                        headerActions={
                          <Show when={chatAppsSupported()}>
                            <IconButton
                              variant="ghost"
                              class="header-panel-toggle"
                              label={t("mcp.chat.title")}
                              onClick={() => {
                                const id = channels.state.selectedId;
                                if (id) void chatApps.open({ kind: "channel", id });
                              }}
                            >
                              <Blocks />
                            </IconButton>
                          </Show>
                        }
                        runtime={runtime}
                        channel={channelView.source}
                        notice={<ChannelErrorNotice />}
                        connectors={connectors}
                        agentStatus={workspace.state.status === "online" ? providerAdmin.status() : CONNECTING_STATUS}
                        agent={undefined}
                        agents={workspace.profiles()}
                        mentionAgents={channelView.mentionAgents()}
                        modelOptions={[]}
                        messages={channelView.messages()}
                        unreadCount={channelView.unreadCount()}
                        firstUnreadMessageId={channelView.firstUnreadMessageId()}
                        loaded={channelView.loaded()}
                        hasOlder={channelView.hasOlder()}
                        unloadedHistory={channelView.unloadedHistory()}
                        activeTurnId={channelView.activeTurnId()}
                        skillsMarketplaceOpen={marketplaceOpen()}
                        mcpSettingsOpen={serverSettings.state.open || marketplaceOpen()}
                        globalOverlayOpen={
                          joinOpen() ||
                          serverSettings.state.open ||
                          searchOpen() ||
                          marketplaceOpen() ||
                          hasVisibleToasts()
                        }
                        settingsRequest={channelView.settingsRequest()}
                        messageFocusRequest={messageFocusRequest()}
                        queue={undefined}
                        browserRuntime={workspace.runtime.browser}
                        browserTabs={workspace.state.browserTabs}
                        activeBrowserTabId={workspace.state.activeBrowserTabId}
                        browserVisibilitySuspended={workspace.state.status !== "online" || pageCovered()}
                        workspaceCovered={pageCovered() || hostOffline()}
                        browserControlState={workspace.state.browserControlState}
                        server={server()}
                        presence={
                          workspace.state.presence ?? { serverId: server()?.id ?? null, members: [], updatedAt: "" }
                        }
                        currentUserEmail={props.accountEmail ?? ""}
                        isOwnSender={isOwnSender}
                        browserEnabled={browserEnabled()}
                        remoteDesktopEnabled={false}
                        remoteDesktopSessionActive={false}
                        remoteDesktopVisible={false}
                        prompt={channelView.prompt()}
                        promptUiBlock={channelView.promptUiBlock()}
                        approval={channelView.approval()}
                        browserTakeover={channelView.browserTakeover()}
                        onSelectAgent={(id) => {
                          setMobilePane("conversation");
                          void select(id);
                        }}
                        onUpdateAgent={async (agentId, updates) => {
                          await updateRemoteAgent(remoteAgentAdmin, { agentId, ...updates }, workspace.updateAgent);
                          await workspace.refresh();
                        }}
                        onSetAgentAvatar={async (agentId, image) => {
                          await workspace.setAvatar(agentId, image);
                          await workspace.refresh();
                        }}
                        onSendMessage={(text, attachments, replyTo, target, clientMessageId) => {
                          // A sent request is what a notification later reports, so the browser asks here, from the user's action.
                          requestWebNotificationPermission();
                          return channelView.onSendMessage(text, attachments, replyTo, target, clientMessageId);
                        }}
                        onMarkRead={channelView.onMarkRead}
                        onLoadOlder={channelView.onLoadOlder}
                        onTypingChange={() => {}}
                        onAnswerPrompt={channelView.onAnswerPrompt}
                        onAnswerPastPrompt={channelView.onAnswerPastPrompt}
                        onRespondToApproval={channelView.onRespondToApproval}
                        onRespondToBrowserTakeover={channelView.onRespondToBrowserTakeover}
                        onCancelQueuedMessage={() => {}}
                        onSteerQueuedMessage={() => {}}
                        onUpdateQueuedMessage={() => Promise.resolve(false)}
                        onReorderQueue={() => {}}
                        onActivateBrowserTab={workspace.activateBrowserTab}
                        onCloseBrowserTab={(tabId) => workspace.runtime.closeBrowserTab(tabId)}
                        onOpenRemoteDesktop={unavailable}
                        onStop={channelView.onStop}
                      />
                    );
                  }}
                </Show>
              </Show>
              <Show when={!agentFormOpen() && !channelOpen() && noHost()}>
                <WebConnectComputer
                  loading={workspace.state.hostsLoading}
                  failed={Boolean(workspace.state.hostsError)}
                  reference={workspace.state.hostsError?.reference ?? null}
                  onJoin={() => setJoinOpen(true)}
                  onCreateServer={
                    // An account with a hosted server that is not a host yet, such as one that waits for payment,
                    // must not buy a second one from here.
                    hostedServers.available() && !hostedServers.ownsHostedServer()
                      ? () => hostedServers.openAddServer("empty_state")
                      : undefined
                  }
                  onRefresh={() => void workspace.run(workspace.refreshHosts)}
                />
              </Show>
              <Show when={agentChatActive() && agentChatMounted()}>
                <div
                  class="web-pane-slot"
                  hidden={!agentChatOpen()}
                  inert={!agentChatOpen()}
                  aria-hidden={!agentChatOpen() ? "true" : undefined}
                >
                  <Show when={workspaceOn() ? workspace.state.selectedId : null} fallback={webConversation()}>
                    {(agentId) => (
                      <WorkspaceProvider controller={ws}>
                        <WorkspaceAgentFrame agentId={agentId()}>{webConversation()}</WorkspaceAgentFrame>
                      </WorkspaceProvider>
                    )}
                  </Show>
                </div>
                <Show when={agentChatOpen()}>
                  <ProviderSignInDialogs api={providerSettings()?.connection} opener="composer" />
                </Show>
              </Show>
            </WorkspaceFrame>
          </div>
        </ChannelsControllerProvider>
      </ConversationControllerProvider>
    </RemoteChatContentProvider>
  );
}
