import {
  type AgentEvent,
  CHANNEL_CHATS_CAPABILITY,
  type ChannelSummary,
  type ConversationPage,
  type CreateAgentInput,
  canAdministerServer,
  decodeChannelPage,
  type HostRemoteChatContent,
  isQueuedMessageReceipt,
  MCP_SERVERS_CAPABILITY,
  type RespondToApprovalInput,
  type SidebarLayoutSnapshot,
  type TeamRealtimeEvent,
  type UpdateAgentInput,
  type WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_ACCESS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-access-v1";
import { AGENT_ADMIN_CAPABILITY } from "@openbot/contracts/team-protocol/agent-admin-v1";
import { AGENT_HOST_SETTINGS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-host-settings-v1";
import { AGENT_INSTALL_CAPABILITY } from "@openbot/contracts/team-protocol/agent-install-v1";
import { AGENT_MEMORY_LIMIT_CAPABILITY } from "@openbot/contracts/team-protocol/agent-memory-limit-v1";
import { AGENT_PUBLISH_CAPABILITY } from "@openbot/contracts/team-protocol/agent-publish-v1";
import { AGENT_UPDATE_CAPABILITY } from "@openbot/contracts/team-protocol/agent-update-v1";
import { decodeTeamProtocolSupportWide } from "@openbot/contracts/team-protocol/capability-lists-v1";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { CONNECTORS_CAPABILITY } from "@openbot/contracts/team-protocol/connectors-v1";
import { TEAM_AGENT_CREATE_MODEL_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { EVENT_CHECK_API_CAPABILITY } from "@openbot/contracts/team-protocol/event-check-api-v1";
import { EVENT_CHECKS_CAPABILITY } from "@openbot/contracts/team-protocol/event-checks-v1";
import { EVENTS_CAPABILITY } from "@openbot/contracts/team-protocol/events-v1";
import { FOCUS_USE_CAPABILITY, FOCUS_USE_ROUTES } from "@openbot/contracts/team-protocol/focus-use-v1";
import { FORK_HOST_CAPABILITY } from "@openbot/contracts/team-protocol/fork-host-v1";
import { HOST_ADMIN_CAPABILITY } from "@openbot/contracts/team-protocol/host-admin-v1";
import { HOST_MEMBER_UPDATE_CAPABILITY } from "@openbot/contracts/team-protocol/host-member-update-v1";
import { HOST_RELEASE_CAPABILITY } from "@openbot/contracts/team-protocol/host-release-v1";
import { HOST_TIMEZONE_CAPABILITY } from "@openbot/contracts/team-protocol/host-timezone-v1";
import { HOST_UPDATE_CAPABILITY } from "@openbot/contracts/team-protocol/host-update-v1";
import { HOSTED_SITES_CAPABILITY } from "@openbot/contracts/team-protocol/hosted-sites-v1";
import { LIVE_ACTIVITY_PUSH_CAPABILITY } from "@openbot/contracts/team-protocol/live-activity-push-v1";
import { LIVE_VOICE_EVENT } from "@openbot/contracts/team-protocol/live-voice-v1";
import { MACHINE_RESOURCES_CAPABILITY } from "@openbot/contracts/team-protocol/machine-resources-v1";
import { ONEPASSWORD_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/onepassword-connector-v1";
import { PROVIDER_ACCOUNTS_CAPABILITY } from "@openbot/contracts/team-protocol/provider-accounts-v1";
import { PROVIDERS_ADMIN_CAPABILITY } from "@openbot/contracts/team-protocol/providers-v1";
import { ANDROID_PUSH_NOTIFICATIONS_CAPABILITY } from "@openbot/contracts/team-protocol/push-notifications-android-v1";
import { PUSH_NOTIFICATIONS_CAPABILITY } from "@openbot/contracts/team-protocol/push-notifications-v1";
import {
  REMOTE_CHAT_CONTENT_CAPABILITY,
  remoteChatContentEvent,
} from "@openbot/contracts/team-protocol/remote-chat-content-v1";
import { ROUTINE_RECOVERY_CAPABILITY } from "@openbot/contracts/team-protocol/routine-recovery-v1";
import { ROUTINE_RESULTS_CAPABILITY } from "@openbot/contracts/team-protocol/routine-results-v1";
import { SERVER_AUDIT_CAPABILITY } from "@openbot/contracts/team-protocol/server-audit-v1";
import { SHARED_TABLES_CAPABILITY } from "@openbot/contracts/team-protocol/shared-tables-v1";
import { SIGN_IN_RELAY_CAPABILITY } from "@openbot/contracts/team-protocol/sign-in-relay-v1";
import { SKILLS_ADMIN_CAPABILITY } from "@openbot/contracts/team-protocol/skills-admin-v1";
import { teamProtocolUpdateDirection } from "@openbot/contracts/team-protocol/v1";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { WORKSPACE_CAPABILITY } from "@openbot/contracts/team-protocol/workspace-v1";
import { sourceText } from "@openbot/i18n/source";
import {
  createRemoteAccountRefresh,
  createRemoteReadRefresh,
  createWorkspacePreferences,
  type RemoteConnectionFailure,
  type RemoteConnectionStage,
  type RemoteRecoveryStatus,
  RemoteTeamDirectoryClient,
  type RemoteTeamHost,
  type RemoteWorkspacePreferences,
  readAgentAnalytics,
  remoteRecoveryMessage,
  runTeamEffect,
} from "@openbot/team-client";
import { verifyEd25519Base64Url } from "@openbot/team-client/ed25519";
import { createFocusUsePing } from "@openbot/team-client/focus-use";
import { hostCreateAgentInSpace } from "@openbot/team-client/host-feature-clients";
import { createHostedServerWake, WAKE_RECONNECT_DELAY_MS } from "@openbot/team-client/hosted-server-wake";
import { REMOTE_PEER_PROTOCOLS, type RemoteFileUpload } from "@openbot/team-client/remote-peer";
import { updateHostIdentity } from "@openbot/team-client/team-admin-requests";
import {
  deleteAgent,
  discardAttachmentDraft,
  interruptAgentTurn,
  respondToApproval,
  respondToBrowserSecret,
  respondToBrowserTakeover,
  type TeamApiRequest,
  type TeamChannelsApi,
  teamChannelsApi,
  uploadAttachmentDraft,
} from "@openbot/team-client/team-api-requests";
import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import * as Crypto from "expo-crypto";
import { type PropsWithChildren, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import { trackWorkspaceActions } from "@/features/analytics/workspace-actions";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { decodeMobileBrowserTabs } from "@/features/browser/model/browser-tabs";
import { MobileChannelStore } from "@/features/channels/model/channel-store";
import { useLiveActivity } from "@/features/live-activity/use-live-activity";
import {
  removePushNotificationInboxForServer,
  retainPushNotificationInboxServers,
} from "@/features/push-notifications/push-notification-inbox";
import type { PushNotificationPreview } from "@/features/push-notifications/push-notification-inbox-model";
import { usePushNotifications } from "@/features/push-notifications/use-push-notifications";
import { QuickActionsSync } from "@/features/quick-actions/quick-actions-sync";
import { clearNotificationRules, setNotificationRules } from "@/features/settings/model/notification-rules";
import { useShortcutVoiceServerId } from "@/features/shortcuts/model/shortcut-voice-request";
import { ShortcutsSync } from "@/features/shortcuts/shortcuts-sync";
import { markConnectCycle, recordConnectTiming } from "@/features/support/model/connect-timing";
import { fetch } from "@/features/support/model/logged-fetch";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";
import { useVoiceCall, voiceCallRunsInBackground } from "@/features/voice/model/voice-call";
import type { RemoteTeamTransportRef } from "@/features/workspace/components/remote-team-transport";
import {
  ServerConnection,
  type ServerConnectionHandle,
  type ServerLoadContext,
} from "@/features/workspace/components/server-connection";
import { createBrowserActions } from "@/features/workspace/context/browser-actions";
import {
  createHostRequestActions,
  hostOwnsHide,
  readHostHiddenAgents,
  requestAgentAvatar,
  writeHostAgentHidden,
} from "@/features/workspace/context/host-request-actions";
import {
  createRecoveryCountdowns,
  RecoveryCountdownContext,
} from "@/features/workspace/context/server-recovery-countdown";
import { useConversationReads } from "@/features/workspace/context/use-conversation-reads";
import { useServerOrder } from "@/features/workspace/context/use-server-order";
import { useMobileWorkspaceSelector, WorkspaceContexts } from "@/features/workspace/context/workspace-store";
import { reduceAgentActivity } from "@/features/workspace/model/agent-activity";
import {
  agentAvatarDataUrl,
  deleteServerAvatars,
  saveAgentAvatar,
} from "@/features/workspace/model/agent-avatar-cache";
import {
  canToggleAgentPin,
  reconcileAgentPins,
  reconcileChannelPins,
  setChannelHidden,
} from "@/features/workspace/model/agent-pins";
import { ConnectionWaits } from "@/features/workspace/model/connection-waits";
import { conversationMessageId, decodeConversationPage } from "@/features/workspace/model/conversation";
import { MobileConversationStore } from "@/features/workspace/model/conversation-store";
import { publishLiveVoiceEvent } from "@/features/workspace/model/live-voice-events";
import {
  LiveWorkspaceStore,
  notifyWorkspaceServersRemoved,
  notifyWorkspaceSessionReset,
} from "@/features/workspace/model/live-workspace-store";
import { dropApproval, InactiveRequestError } from "@/features/workspace/model/pending-approvals";
import { type QueryScope, queryKeys } from "@/features/workspace/model/query-keys";
import { clearMobileQueueTimers } from "@/features/workspace/model/queue-cache";
import { BACKGROUND_READS_HOLD_MS } from "@/features/workspace/model/request-lanes";
import {
  hasCapability,
  requireCapability,
  SIDEBAR_LAYOUT_CAPABILITY,
  supportsBrowserView,
} from "@/features/workspace/model/server-capabilities";
import {
  decodeDefaultServer,
  decodeServerOrder,
  defaultServerKey,
  serverAccent,
  serverOrderKey,
} from "@/features/workspace/model/server-order";
import {
  applyServerRecovery,
  hostWithHidden,
  sameServerRecovery,
  serverFromHost,
  serverKind,
  serverWithHidden,
  showsOnline,
} from "@/features/workspace/model/server-status";
import { withoutTaskTurns } from "@/features/workspace/model/task-cache";
import { applyApprovalEvent, applyBrowserEvent, syncEventQueries } from "@/features/workspace/model/team-events";
import { runTeamRequest } from "@/features/workspace/model/team-request";
import { getTrustedHostKeySync, trustedHostKeys } from "@/features/workspace/model/trusted-host-keys";
import {
  COPY_CHAT_MESSAGES,
  COPY_CHATS,
  clearMobileWorkspaceCopy,
  readMobileWorkspaceCopyWithMeta,
  workspaceCopyAccount,
  writeMobileWorkspaceCopy,
} from "@/features/workspace/model/workspace-copy";
import {
  decodeAgent,
  decodeAgentSummaries,
  decodeConversationReads,
  decodeSidebarLayout,
  ignoreResponse,
  projectAgent,
  type RemoteAgent,
  remoteAgentOf,
  updateAgentPayload,
} from "@/features/workspace/model/workspace-records";
import { MobileSidebarStore } from "@/features/workspace/model/workspace-sidebar-store";
import { MobileSpacesStore } from "@/features/workspace/model/workspace-spaces-store";
import type {
  MobileAgent,
  MobileServer,
  MobileServerDirectoryState,
  MobileWorkspaceActions,
  MobileWorkspaceContextValue,
  MobileWorkspaceState,
} from "@/features/workspace/model/workspace-types";
import * as LockedKeychain from "@/shared/lib/locked-keychain";
import { isAndroid } from "@/shared/lib/platform";
import { currentLocale, currentText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

export {
  useMobileWorkspace,
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/workspace-store";
export type {
  MobileAgent,
  MobileServer,
  MobileServerDirectoryState,
  MobileWorkspaceActions,
  MobileWorkspaceContextValue,
  MobileWorkspaceState,
} from "@/features/workspace/model/workspace-types";

const NO_IDS: string[] = [];
const NO_AGENTS: MobileAgent[] = [];
const EMPTY_LIVE_SERVER_IDS: ReadonlySet<string> = new Set();
/** The longest that the servers which are not selected wait for the selected one on a return to the app. */
const OTHER_SERVERS_RETURN_DELAY_MS = 3_000;
/** The wait after a load of the selected server before its local copy is written. */
const COPY_SAVE_DELAY_MS = 5_000;
/** Maximum idle wait before flushing the local copy off-frame. */
const COPY_SAVE_IDLE_TIMEOUT_MS = 2_000;

function scheduleOffFrameWork(callback: () => void, timeoutMs: number): () => void {
  if (typeof globalThis.requestIdleCallback === "function") {
    const handle = globalThis.requestIdleCallback(callback, { timeout: timeoutMs });
    return () => {
      if (typeof globalThis.cancelIdleCallback === "function") globalThis.cancelIdleCallback(handle);
    };
  }
  const timer = setTimeout(callback, 0);
  return () => clearTimeout(timer);
}
const EMPTY_SERVER: MobileServer = {
  id: "unavailable",
  name: "Atelier",
  logoKey: null,
  kind: "local",
  state: "connecting",
  initialConnectionPending: true,
  connectionMessage: null,
  address: null,
  accent: serverAccent("unavailable"),
  publicKey: "",
  membershipId: "",
  role: "member",
};

/** Starts the roster read for a connection. Errors are caught if compatibility fails first. */
function startAgentRosterRead(client: RemoteTeamTransportRef) {
  const agents = client.request("GET", TEAM_API_ROUTES.agents.all, (value) =>
    decodeAgentSummaries(value, (count) =>
      supportLog.add("warn", "connection", `${count} agent(s) of the server could not be read and are not shown`),
    ),
  );
  agents.catch(() => undefined);
  return agents;
}

function decodeHostMemberId(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("id" in value)) return null;
  return typeof value.id === "string" && value.id.length > 0 ? value.id : null;
}

function sameCapabilities(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((capability) => b.includes(capability));
}

function agentProjectionContextKey(): string {
  return `${new Date().toDateString()}|${currentLocale()}`;
}

interface SavedCopySignature {
  serverId: string;
  name: string;
  logoKey: string | null;
  publicKey: string;
  membershipId: string;
  role: MobileServer["role"];
  memberLimit: number | undefined;
  hosted: boolean | undefined;
  capabilities: readonly string[] | undefined;
  agents: RemoteAgent[];
  hiddenAgentIds: string[] | null;
  sidebarLayout: SidebarLayoutSnapshot | null;
  channels: readonly ChannelSummary[] | null;
  spaces: WorkspaceSpaces | null;
  memberId: string | null;
  pagesSignature: string;
  channelPagesSignature: string;
}

function sameSavedCopySignature(left: SavedCopySignature | null, right: SavedCopySignature): boolean {
  return (
    left !== null &&
    left.serverId === right.serverId &&
    left.name === right.name &&
    left.logoKey === right.logoKey &&
    left.publicKey === right.publicKey &&
    left.membershipId === right.membershipId &&
    left.role === right.role &&
    left.memberLimit === right.memberLimit &&
    left.hosted === right.hosted &&
    left.capabilities === right.capabilities &&
    left.agents === right.agents &&
    left.hiddenAgentIds === right.hiddenAgentIds &&
    left.sidebarLayout === right.sidebarLayout &&
    left.channels === right.channels &&
    left.spaces === right.spaces &&
    left.memberId === right.memberId &&
    left.pagesSignature === right.pagesSignature &&
    left.channelPagesSignature === right.channelPagesSignature
  );
}

/** The record without `keys`, or the same record when it has none of them. */
function withoutKeys<T>(record: Record<string, T>, keys: ReadonlySet<string>): Record<string, T> {
  return Object.keys(record).some((key) => keys.has(key))
    ? Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key)))
    : record;
}

export function useIsForkHost(serverId?: string): boolean {
  return useMobileWorkspaceSelector((current) => {
    const targetId = serverId ?? current.activeServer.id;
    return (
      Boolean(current.capabilitiesByServer.get(targetId)?.includes(FORK_HOST_CAPABILITY)) ||
      current.isForkHost(targetId)
    );
  });
}

/**
 * True only when `serverId` (defaulting to the active server) has reached `online` during the
 * current foreground visit. Use this to gate foreground pollers so they wait for a verified live
 * peer instead of firing against a stale or replacing connection on `AppState: active`.
 */
export function useIsServerLive(serverId?: string): boolean {
  return useMobileWorkspaceSelector((current) => current.liveServerIds.has(serverId ?? current.activeServer.id));
}

export function MobileWorkspaceProvider({ children }: PropsWithChildren) {
  const { session, sessionScope } = useMobileSession();
  const queryClient = useQueryClient();
  useEffect(() => () => queryClient.removeQueries({ queryKey: queryKeys.chatQueue() }), [queryClient]);
  const presenceSignatures = useRef(new Map<string, string>());
  const [memberCountByServer, setMemberCountByServer] = useState<Readonly<Record<string, number>>>({});
  if (!session) throw new Error("MobileWorkspaceProvider requires a signed-in mobile session.");
  const queryScope = useMemo<QueryScope>(
    () => [session.apiUrl, session.user.id, sessionScope],
    [session.apiUrl, session.user.id, sessionScope],
  );

  const directory = useMemo(
    () =>
      new RemoteTeamDirectoryClient({
        apiUrl: session.apiUrl,
        token: session.sessionToken,
        fetch,
        hostKeys: trustedHostKeys(session.apiUrl, session.user.id),
        pairedHost: session.host,
        verifyHostKeySignature: verifyEd25519Base64Url,
      }),
    [session.apiUrl, session.sessionToken, session.user.id, session.host],
  );
  const preferenceStore = useMemo(
    () =>
      createWorkspacePreferences(session.apiUrl, session.user.id, {
        // The keychain that a locked phone can read (`locked-keychain.ts`), with the session.
        get: (key) => LockedKeychain.getItem(key),
        set: (key, value) => LockedKeychain.setItem(key, value),
      }),
    [session.apiUrl, session.user.id],
  );
  /** The account of the local copy (`workspace-copy.ts`). */
  const copyAccount = useMemo(
    () => workspaceCopyAccount(session.apiUrl, session.user.id),
    [session.apiUrl, session.user.id],
  );
  const pairedHostId = session.host?.hostId;
  /**
   * Reads the local copy synchronously before the first render so the initial frame paints the
   * cached server, agents, channels, spaces, and open chats without flashing a loading screen.
   * Also verifies the pinned host key synchronously when the keychain is open so the connection
   * starts on frame 0 in parallel with the account directory and session checks.
   */
  const [initialCopy] = useState(() => {
    let preferredHostId: string | null = null;
    try {
      const def = decodeDefaultServer(
        LockedKeychain.getItem(defaultServerKey(session.apiUrl, session.user.id)),
        pairedHostId,
      );
      const order = decodeServerOrder(LockedKeychain.getItem(serverOrderKey(session.apiUrl, session.user.id)));
      preferredHostId = def ?? order[0] ?? null;
    } catch {
      preferredHostId = pairedHostId ?? null;
    }
    const stored = readMobileWorkspaceCopyWithMeta(copyAccount, preferredHostId);
    if (!stored) return null;
    const { copy, savedAt } = stored;
    const host = copy.host;
    const serverId = host.hostId;
    const pinned = getTrustedHostKeySync(session.apiUrl, session.user.id, serverId);
    if (pinned !== undefined && pinned !== host.devicePublicKey) {
      supportLog.add("warn", "app", "The saved server key does not match the copy; the copy is removed");
      clearMobileWorkspaceCopy(copyAccount);
      return null;
    }
    let initialPrefs: RemoteWorkspacePreferences | null = null;
    try {
      initialPrefs = reconcileAgentPins(preferenceStore, serverId, copy.agents);
    } catch (error) {
      supportLog.add("warn", "app", `Saved preferences read failed: ${supportLogValue(error)}`);
      try {
        initialPrefs = preferenceStore.read(serverId);
      } catch {
        initialPrefs = null;
      }
    }
    const copyServer = serverFromHost(host, serverKind(serverId, pairedHostId));
    const copyMemberId = copy.memberId ?? (host.membershipId || null);
    return {
      copy,
      savedAt,
      serverId,
      server: { ...copyServer, memberId: copyMemberId },
      projectedAgents: copy.agents.map((agent) => projectAgent(serverId, agent)),
      initialPrefs,
      needsKeyCheck: pinned === undefined,
    };
  });
  const [capabilitiesByServer, setCapabilitiesByServer] = useState<ReadonlyMap<string, readonly string[]>>(() =>
    initialCopy ? new Map([[initialCopy.serverId, initialCopy.copy.capabilities]]) : new Map(),
  );
  /** The server that shows the local copy until its first load. */
  const [copyServerId, setCopyServerId] = useState<string | null>(() => initialCopy?.serverId ?? null);
  const copyServerIdRef = useRef(copyServerId);
  copyServerIdRef.current = copyServerId;
  const [copySavedAt, setCopySavedAt] = useState<number | null>(() => initialCopy?.savedAt ?? null);
  /** The server of the copy until the keychain confirms its key. It does not connect before. */
  const [uncheckedCopyId, setUncheckedCopyId] = useState<string | null>(() =>
    initialCopy?.needsKeyCheck ? initialCopy.serverId : null,
  );
  /** The server list of the account service has come at least once. */
  const directoryAnswered = useRef(false);
  /** The agents of each server as the host sent them, for the local copy. */
  const serverSummaries = useRef(
    new Map<string, RemoteAgent[]>(initialCopy ? [[initialCopy.serverId, initialCopy.copy.agents]] : []),
  );
  /** Date+locale key when each server's `MobileAgent` labels were last projected. */
  const serverProjectionContexts = useRef(
    new Map<string, string>(initialCopy ? [[initialCopy.serverId, agentProjectionContextKey()]] : []),
  );
  const copySaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copySaveIdleCancel = useRef<(() => void) | null>(null);
  const lastSavedCopyRef = useRef<SavedCopySignature | null>(null);
  const cancelScheduledCopySave = useCallback(() => {
    clearTimeout(copySaveTimer.current);
    copySaveTimer.current = undefined;
    copySaveIdleCancel.current?.();
    copySaveIdleCancel.current = null;
  }, []);
  useEffect(() => cancelScheduledCopySave, [cancelScheduledCopySave]);
  /** The reader's member id on each host (`GET /v1/me`), kept in the local copy for channel rows. */
  const serverMemberIds = useRef(
    new Map<string, string>(initialCopy?.server.memberId ? [[initialCopy.serverId, initialCopy.server.memberId]] : []),
  );
  const connections = useRef(new Map<string, ServerConnectionHandle>());
  const [connectionWaits] = useState(() => new ConnectionWaits());
  const resumingUntilSettled = useRef(new Set<string>());
  const loadGeneration = useRef(0);
  const directoryGeneration = useRef(0);
  const unmountedRef = useRef(false);
  const foreground = useAppForeground();
  const voiceCallServerId = useVoiceCall((state) =>
    voiceCallRunsInBackground && state.request && !state.live?.exit ? state.request.target.serverId : null,
  );
  const shortcutVoiceServerId = useShortcutVoiceServerId();
  const [liveServerIds, setLiveServerIds] = useState<ReadonlySet<string>>(EMPTY_LIVE_SERVER_IDS);
  const [servers, setServers] = useState<MobileServer[]>(() => (initialCopy ? [initialCopy.server] : []));
  const [serverDirectoryState, setServerDirectoryState] = useState<MobileServerDirectoryState>("loading");
  const [serverDirectoryError, setServerDirectoryError] = useState<string | null>(null);
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const [sidebarByServer, setSidebarByServer] = useState<
    Record<string, { layout: SidebarLayoutSnapshot | null; error: string | null }>
  >(() =>
    initialCopy?.copy.sidebarLayout
      ? { [initialCopy.serverId]: { layout: initialCopy.copy.sidebarLayout, error: null } }
      : {},
  );
  const sidebarByServerRef = useRef(sidebarByServer);
  sidebarByServerRef.current = sidebarByServer;
  const applySidebarLayout = useCallback((serverId: string, layout: SidebarLayoutSnapshot) => {
    if (removedServers.current.has(serverId)) return;
    setSidebarByServer((current) => {
      const entry = current[serverId];
      const previous = entry?.layout;
      if (previous && previous.revision > layout.revision) return current;
      const nextLayout = replaceEqualDeep(previous, layout);
      if (nextLayout === previous && entry?.error === null) return current;
      return { ...current, [serverId]: { layout: nextLayout, error: null } };
    });
  }, []);
  const [agentsByServer, setAgentsByServer] = useState<Readonly<Record<string, MobileAgent[]>>>(() =>
    initialCopy ? { [initialCopy.serverId]: initialCopy.projectedAgents } : {},
  );
  const agents = useMemo(() => {
    const lists = Object.values(agentsByServer);
    if (lists.length === 0) return NO_AGENTS;
    if (lists.length === 1) return lists[0] ?? NO_AGENTS;
    return lists.flat();
  }, [agentsByServer]);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  // Keep former agent IDs too, so leaving also removes cached chats of deleted agents.
  const serverAgentIds = useRef(
    new Map<string, Set<string>>(
      initialCopy ? [[initialCopy.serverId, new Set(initialCopy.copy.agents.map((agent) => agent.id))]] : [],
    ),
  );
  const removedServers = useRef(new Set<string>());
  const pendingHidden = useRef(new Map<string, boolean>());
  const readRefresh = useMemo(() => createRemoteReadRefresh(), []);
  const serverCapabilities = useRef(
    new Map<string, readonly string[]>(initialCopy ? [[initialCopy.serverId, initialCopy.copy.capabilities]] : []),
  );
  const { serverOrder, defaultServerId, orderedServers, sortByPreference, reorderServers } = useServerOrder(
    session.apiUrl,
    session.user.id,
    session.host?.hostId,
    servers,
  );
  // The app opens on the first server of the list. The directory corrects a saved server that is gone.
  const [activeServerId, setActiveServerId] = useState<string | null>(
    () => initialCopy?.serverId ?? defaultServerId ?? serverOrder[0] ?? null,
  );
  const activeServerIdRef = useRef(activeServerId);
  activeServerIdRef.current = activeServerId;
  const conversationStore = useMemo(
    () =>
      new MobileConversationStore((flush) => {
        const frame = requestAnimationFrame(flush);
        return () => cancelAnimationFrame(frame);
      }),
    [],
  );
  useEffect(() => () => conversationStore.dispose(), [conversationStore]);
  const [liveState] = useState(() => new LiveWorkspaceStore());
  useEffect(() => () => liveState.dispose(), [liveState]);
  const [preferences, setPreferences] = useState<Record<string, RemoteWorkspacePreferences>>(() =>
    initialCopy?.initialPrefs ? { [initialCopy.serverId]: initialCopy.initialPrefs } : {},
  );
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  /**
   * The hidden agents of each server that serves `agent-hidden-v1`. The host owns this list, and each
   * device of the server shows it. A server without the capability has no entry.
   */
  const [hostHidden, setHostHidden] = useState<Record<string, string[]>>(() =>
    initialCopy?.copy.hiddenAgentIds ? { [initialCopy.serverId]: initialCopy.copy.hiddenAgentIds } : {},
  );
  const hostHiddenRef = useRef(hostHidden);
  hostHiddenRef.current = hostHidden;
  // The local list stays: it is the only list of an older host, and an agent hidden on this phone
  // before the host had the capability stays hidden. The phone does not send it to the host.
  const localHiddenIds = (activeServerId ? preferences[activeServerId]?.hidden : null) ?? NO_IDS;
  const hostHiddenIds = (activeServerId ? hostHidden[activeServerId] : null) ?? NO_IDS;
  const hiddenAgentIds = useMemo(
    () =>
      hostHiddenIds.length === 0
        ? localHiddenIds
        : localHiddenIds.length === 0
          ? hostHiddenIds
          : [...new Set([...localHiddenIds, ...hostHiddenIds])],
    [localHiddenIds, hostHiddenIds],
  );
  /** The saved preferences with the host hidden lists added, for the views that leave out hidden chats. */
  const visiblePreferences = useMemo(() => {
    let next = preferences;
    for (const [serverId, ids] of Object.entries(hostHidden)) {
      const current = preferences[serverId];
      if (!current || ids.length === 0) continue;
      if (next === preferences) next = { ...preferences };
      next[serverId] = { ...current, hidden: [...new Set([...current.hidden, ...ids])] };
    }
    return next;
  }, [preferences, hostHidden]);
  /** Puts the whole hidden list of a host in place; null drops the list of a host without the capability. */
  const applyHostHidden = useCallback((serverId: string, hidden: readonly { agentId: string }[] | null) => {
    if (removedServers.current.has(serverId)) return;
    setHostHidden((current) => {
      if (hidden === null) {
        if (!(serverId in current)) return current;
        const next = { ...current };
        delete next[serverId];
        return next;
      }
      const ids = replaceEqualDeep(
        current[serverId],
        hidden.map((agent) => agent.agentId),
      );
      return ids === current[serverId] ? current : { ...current, [serverId]: ids };
    });
  }, []);
  const pinnedAgentIds = (activeServerId ? preferences[activeServerId]?.pinned : null) ?? NO_IDS;
  const hiddenChannelIds = (activeServerId ? preferences[activeServerId]?.hiddenChannels : null) ?? NO_IDS;
  const pinnedChannelIds = (activeServerId ? preferences[activeServerId]?.pinnedChannels : null) ?? NO_IDS;

  /**
   * Drops the local state of servers that this account no longer has: their waiting requests, cached
   * reads, agents, chats and live state. Their saved preferences stay; `forgetServer` clears them.
   */
  const dropServerState = useCallback(
    (serverIds: ReadonlySet<string>) => {
      if (!serverIds.size) return;
      // The copy is of one server. Without a check of which, it goes with any server that goes.
      cancelScheduledCopySave();
      lastSavedCopyRef.current = null;
      clearMobileWorkspaceCopy(copyAccount);
      const copied = copyServerIdRef.current;
      if (copied !== null && serverIds.has(copied)) {
        setCopyServerId(null);
        setCopySavedAt(null);
        setUncheckedCopyId(null);
      }
      const removedAgentIds = new Set<string>();
      for (const serverId of serverIds) {
        resumingUntilSettled.current.delete(serverId);
        serverSummaries.current.delete(serverId);
        serverProjectionContexts.current.delete(serverId);
        serverMemberIds.current.delete(serverId);
        removedServers.current.add(serverId);
        pendingHidden.current.delete(serverId);
        deleteServerAvatars(serverId);
        removePushNotificationInboxForServer(serverId);
        connectionWaits.drop(serverId, new Error(currentText().t("mobile.workspace.error.transportNotReady")));
        readRefresh.invalidate(serverId);
        clearMobileQueueTimers(queryClient, serverId);
        serverCapabilities.current.delete(serverId);
        for (const id of serverAgentIds.current.get(serverId) ?? []) removedAgentIds.add(id);
        serverAgentIds.current.delete(serverId);
        presenceSignatures.current.delete(serverId);
        for (const queryKey of [
          queryKeys.chatQueue(serverId),
          queryKeys.serverMembers(queryScope, serverId),
          queryKeys.serverInvites(queryScope, serverId),
          queryKeys.agentAvatar(queryScope, serverId),
          queryKeys.serverLogo(queryScope, serverId),
        ])
          queryClient.removeQueries({ queryKey });
      }
      notifyWorkspaceServersRemoved(serverIds);
      setCapabilitiesByServer((current) => {
        let changed = false;
        for (const serverId of serverIds) {
          if (current.has(serverId)) {
            changed = true;
            break;
          }
        }
        if (!changed) return current;
        const next = new Map(current);
        for (const serverId of serverIds) next.delete(serverId);
        return next;
      });
      setLiveServerIds((current) => {
        let changed = false;
        for (const serverId of serverIds) {
          if (current.has(serverId)) {
            changed = true;
            break;
          }
        }
        if (!changed) return current;
        const next = new Set(current);
        for (const serverId of serverIds) next.delete(serverId);
        return next.size === 0 ? EMPTY_LIVE_SERVER_IDS : next;
      });
      setMemberCountByServer((current) => withoutKeys(current, serverIds));
      setSidebarByServer((current) => withoutKeys(current, serverIds));
      setHostHidden((current) => withoutKeys(current, serverIds));
      setAgentsByServer((current) => withoutKeys(current, serverIds));
      for (const id of removedAgentIds) conversationStore.remove(id);
      liveState.update("unreadAgentIds", (current) =>
        current.some((id) => removedAgentIds.has(id)) ? current.filter((id) => !removedAgentIds.has(id)) : current,
      );
      liveState.update("unreadCounts", (current) => withoutKeys(current, removedAgentIds));
      liveState.update("activityByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("failedTurnsByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("approvalRequests", (current) => withoutKeys(current, serverIds));
      liveState.update("attentionItems", (current) => withoutKeys(current, serverIds));
      liveState.update("inputEscalationsByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("hostRestartByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("providerStatusByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("conversationErrorsByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("serverErrorsByServer", (current) => withoutKeys(current, serverIds));
      liveState.update("browserRequests", (current) => withoutKeys(current, serverIds));
      liveState.update("browserTabs", (current) => withoutKeys(current, serverIds));
      for (const serverId of serverIds) liveState.clearServerTyping(serverId);
      liveState.update("workspaceReadRevision", (current) => withoutKeys(current, serverIds));
      liveState.update("workspaceSavedRevision", (current) => withoutKeys(current, serverIds));
    },
    [
      cancelScheduledCopySave,
      connectionWaits,
      readRefresh,
      queryClient,
      queryScope,
      conversationStore,
      liveState,
      copyAccount,
    ],
  );

  const installHosts = useCallback(
    (listed: readonly RemoteTeamHost[]) => {
      const hosts = listed.map((host) => {
        const hidden = pendingHidden.current.get(host.hostId);
        return hidden === undefined ? host : hostWithHidden(host, hidden);
      });
      const available = new Set(hosts.map((host) => host.hostId));
      const removedIds = serversRef.current.filter((server) => !available.has(server.id)).map(({ id }) => id);
      if (removedIds.length > 0) dropServerState(new Set(removedIds));
      retainPushNotificationInboxServers([...available]);
      for (const host of hosts) removedServers.current.delete(host.hostId);
      directoryAnswered.current = true;
      // The account service has confirmed the server of the copy and names its key.
      const copied = copyServerIdRef.current;
      if (copied !== null && hosts.some((host) => host.hostId === copied)) setUncheckedCopyId(null);
      setServers((current) => {
        const previousServers = new Map(current.map((server) => [server.id, server]));
        const next = hosts.map((host) => {
          const kept = previousServers.get(host.hostId);
          // A server of the local copy takes the key of the account service.
          const previous =
            kept && host.hostId === copied && kept.publicKey !== host.devicePublicKey
              ? { ...kept, publicKey: host.devicePublicKey }
              : kept;
          return replaceEqualDeep(
            previous,
            serverFromHost(host, serverKind(host.hostId, session.host?.hostId), previous),
          );
        });
        return next.length === current.length && next.every((server, index) => server === current[index])
          ? current
          : next;
      });
      const shown = hosts.filter((host) => !host.hidden);
      setActiveServerId((current) =>
        shown.some((host) => host.hostId === current)
          ? current
          : (sortByPreference(shown.map((host) => ({ id: host.hostId })))[0]?.id ?? null),
      );
    },
    [dropServerState, session.host?.hostId, sortByPreference],
  );

  const directoryRefresh = useMemo(
    () =>
      createRemoteAccountRefresh(() =>
        Effect.gen(function* () {
          const generation = ++directoryGeneration.current;
          // Keep `ready` during background refreshes once the directory answered so features and
          // quick actions are never gated off while the list re-reads.
          if (!directoryAnswered.current) setServerDirectoryState("loading");
          setServerDirectoryError(null);
          const hosts = yield* directory.listHosts().pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (unmountedRef.current || generation !== directoryGeneration.current) return;
                if (!directoryAnswered.current) setServerDirectoryState("error");
                const text = currentText();
                setServerDirectoryError(
                  text.errorMessage(error, text.t("mobile.workspace.error.directoryUnavailable")),
                );
              }),
            ),
          );
          if (unmountedRef.current) return;
          if (generation !== directoryGeneration.current) {
            // A failed connect or concurrent refresh arrived while the list travelled. Keep the
            // answer when it still covers the open server instead of throwing it away.
            const openId = activeServerIdRef.current;
            if (openId === null || hosts.some((host) => host.hostId === openId)) {
              recordConnectTiming("hosts_ready", `${hosts.length} host(s)`, true);
              installHosts(hosts);
              setServerDirectoryState("ready");
            }
            return;
          }
          recordConnectTiming("hosts_ready", `${hosts.length} host(s)`, true);
          installHosts(hosts);
          setServerDirectoryState("ready");
        }),
      ),
    [directory, installHosts],
  );
  const refreshHosts = useCallback(() => runTeamEffect(directoryRefresh.refresh(true)), [directoryRefresh]);
  const refreshMemberships = useCallback(() => {
    // Do not discard an in-flight server-list answer when a failed connect triggers a refresh:
    // invalidate marks the refresh stale so a fresh read follows if one is already running.
    directoryRefresh.invalidate();
    return runTeamEffect(directoryRefresh.refresh(true));
  }, [directoryRefresh]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      directoryGeneration.current += 1;
      directoryRefresh.setActive(false);
    };
  }, [directoryRefresh]);

  const attachmentDownloads = useRef<Promise<void>>(Promise.resolve());
  const request = useCallback(
    async <T,>(
      method: string,
      path: string,
      decode: (value: unknown) => T,
      body?: TeamProtocolV2Json,
      serverId = activeServerIdRef.current,
      upload?: RemoteFileUpload,
      onUploadProgress?: (fraction: number) => void,
    ): Promise<T> => {
      if (serverId) await connectionWaits.whenConnected(serverId);
      const client = serverId ? connections.current.get(serverId)?.client : null;
      if (!client) throw new Error(currentText().t("mobile.workspace.error.transportNotReady"));
      return client.request(method, path, decode, body, upload, onUploadProgress);
    },
    [connectionWaits],
  );
  // The query of `AgentPhoto`, so the Live Activity and the photo share one transfer and one copy.
  // The Live Activity takes a data URL.
  const loadAgentAvatar = useCallback(
    (agentId: string, avatarUrl: string, serverId: string) =>
      queryClient
        .fetchQuery({
          queryKey: queryKeys.agentAvatar(queryScope, serverId, agentId, avatarUrl),
          queryFn: () => requestAgentAvatar(request, agentId, avatarUrl, serverId),
          staleTime: Infinity,
        })
        .then(agentAvatarDataUrl),
    [request, queryClient, queryScope],
  );
  const postLiveActivityAction = useCallback(
    (serverId: string, path: string, body: TeamProtocolV2Json) => request("POST", path, ignoreResponse, body, serverId),
    [request],
  );
  const supportsLiveActivityPush = useCallback(
    (serverId: string) => hasCapability(serverCapabilities.current, serverId, LIVE_ACTIVITY_PUSH_CAPABILITY),
    [],
  );
  const applyLiveActivityEvent = useLiveActivity({
    servers,
    activeServerId,
    agents,
    liveState,
    foreground,
    post: postLiveActivityAction,
    loadAgentAvatar,
    supportsPush: supportsLiveActivityPush,
  });
  // An iPhone and an Android phone register through capabilities of their own.
  const supportsPushNotifications = useCallback(
    (serverId: string) =>
      hasCapability(
        serverCapabilities.current,
        serverId,
        isAndroid ? ANDROID_PUSH_NOTIFICATIONS_CAPABILITY : PUSH_NOTIFICATIONS_CAPABILITY,
      ),
    [],
  );
  const applyPushPreviews = useCallback(
    (previews: readonly PushNotificationPreview[]) => {
      for (const preview of previews) {
        if (removedServers.current.has(preview.serverId)) continue;
        conversationStore.applyPushPreview(preview);
      }
    },
    [conversationStore],
  );
  usePushNotifications({
    servers,
    foreground,
    post: postLiveActivityAction,
    supportsPush: supportsPushNotifications,
    onPushPreviews: applyPushPreviews,
  });
  /** The shared Team API requests, sent to one server. */
  const teamApi = useCallback(
    (serverId?: string, onUploadProgress?: (fraction: number) => void): TeamApiRequest =>
      (method, path, decode, body, upload) =>
        request(method, path, decode, body, serverId, upload, onUploadProgress),
    [request],
  );
  /** Memoized `TeamChannelsApi` adapter per server, reading live server capabilities on each call. */
  const channelsApiCache = useRef<{ source: typeof teamApi; map: Map<string, TeamChannelsApi> }>({
    source: teamApi,
    map: new Map(),
  });
  const channelsApi = useCallback(
    (serverId?: string): TeamChannelsApi => {
      if (channelsApiCache.current.source !== teamApi) {
        channelsApiCache.current = { source: teamApi, map: new Map() };
      }
      const targetId = serverId ?? activeServerIdRef.current ?? "";
      const existing = channelsApiCache.current.map.get(targetId);
      if (existing) return existing;
      const created = teamChannelsApi(teamApi(targetId), {
        supportsWorkspace: () => hasCapability(serverCapabilities.current, targetId, WORKSPACE_CAPABILITY),
      });
      channelsApiCache.current.map.set(targetId, created);
      return created;
    },
    [teamApi],
  );
  const sidebarStore = useMemo(
    () =>
      new MobileSidebarStore({
        channelsApi,
        accountScope: `${session.apiUrl}|${session.user.id}`,
        isReady: (id) => hasCapability(serverCapabilities.current, id, FORK_HOST_CAPABILITY),
      }),
    [channelsApi, session.apiUrl, session.user.id],
  );
  const spacesStore = useMemo(
    () =>
      new MobileSpacesStore({
        channelsApi,
        getSavedSpaceId: (id) => sidebarStore.get(id).prefs.space,
        saveSpaceId: (id, spaceId) => sidebarStore.setSpace(id, spaceId),
        subscribeSavedSpace: (id, listener) => sidebarStore.subscribe(id, listener),
        isReady: (id) => hasCapability(serverCapabilities.current, id, FORK_HOST_CAPABILITY),
      }),
    [channelsApi, sidebarStore],
  );
  useEffect(() => {
    const ids = servers.map((server) => server.id);
    spacesStore.retainServers(ids);
    sidebarStore.retainServers(ids);
  }, [servers, spacesStore, sidebarStore]);
  useEffect(() => {
    return () => {
      spacesStore.dispose();
      sidebarStore.dispose();
    };
  }, [spacesStore, sidebarStore]);

  /** The open channels of each server that the routine calendar last read its owners from. */
  const calendarChannels = useRef(new Map<string, string>());
  const channelStore = useMemo(
    () =>
      new MobileChannelStore(request, (serverId, channels) => {
        // The calendar leaves out archived channels. Message streaming also sends `channels-changed`,
        // so the calendar reloads only when the set of open channels changes: an archive, a restore,
        // a new channel or a deleted one.
        const open = channels
          .filter((channel) => !channel.archived)
          .map((channel) => channel.id)
          .sort()
          .join("\n");
        const previous = calendarChannels.current.get(serverId);
        calendarChannels.current.set(serverId, open);
        if (previous !== undefined && previous !== open)
          void queryClient.invalidateQueries({ queryKey: queryKeys.serverRoutines(queryScope, serverId) });
        const pinned = preferencesRef.current[serverId]?.pinnedChannels;
        if (!pinned?.length) return;
        const available = new Set(channels.map((channel) => channel.id));
        if (pinned.every((id) => available.has(id))) return;
        try {
          const saved = reconcileChannelPins(preferenceStore, serverId, channels);
          setPreferences((current) => ({ ...current, [serverId]: saved }));
        } catch (error) {
          showFailureAlert(
            error,
            "settings",
            currentText().t("mobile.workspace.alert.preferencesTitle"),
            currentText().t("mobile.workspace.alert.preferencesBody"),
          );
        }
      }),
    [request, preferenceStore, queryClient, queryScope],
  );
  useEffect(() => () => channelStore.dispose(), [channelStore]);
  useEffect(() => () => notifyWorkspaceSessionReset(), []);
  useEffect(() => channelStore.setActive(foreground), [channelStore, foreground]);
  useEffect(() => {
    channelStore.retainServers(servers.map((server) => server.id));
  }, [servers, channelStore]);
  // Seed the external stores synchronously from the initial local copy before children mount so the
  // very first frame renders cached channels, channel pages, spaces, and open agent chats.
  const seededInitialStores = useRef(false);
  if (!seededInitialStores.current && initialCopy) {
    seededInitialStores.current = true;
    const { serverId, copy } = initialCopy;
    channelStore.configure(serverId, copy.capabilities);
    channelStore.seed(serverId, copy.channels);
    if (copy.channelPages?.length) channelStore.seedPages(serverId, copy.channelPages);
    if (copy.spaces) spacesStore.seed(serverId, copy.spaces);
    for (const page of copy.pages) conversationStore.seed(page);
  }

  const replaceServerAgents = useCallback(
    (serverId: string, summaries: RemoteAgent[]) => {
      const previousSummaries = serverSummaries.current.get(serverId);
      const currentPrefs = preferencesRef.current[serverId];
      const summaryIdSet = new Set(summaries.map((agent) => agent.id));
      const needsPinReconcile = !currentPrefs || currentPrefs.pinned.some((pinnedId) => !summaryIdSet.has(pinnedId));
      if (needsPinReconcile) {
        try {
          const saved = reconcileAgentPins(preferenceStore, serverId, summaries);
          // agents-changed arrives for each delivered message. Keep unchanged preferences and agents,
          // so the workspace context does not notify every consumer for each message.
          setPreferences((current) => {
            const next = replaceEqualDeep(current[serverId], saved);
            return next === current[serverId] ? current : { ...current, [serverId]: next };
          });
        } catch (error) {
          showFailureAlert(
            error,
            "settings",
            currentText().t("mobile.workspace.alert.preferencesTitle"),
            currentText().t("mobile.workspace.alert.preferencesBody"),
          );
        }
      }
      const knownIds = serverAgentIds.current.get(serverId) ?? new Set<string>();
      for (const agent of summaries) knownIds.add(agent.id);
      serverAgentIds.current.set(serverId, knownIds);
      const previousRawById = previousSummaries
        ? new Map(previousSummaries.map((agent) => [agent.id, agent]))
        : undefined;
      const projectionContext = agentProjectionContextKey();
      const sameProjectionContext = serverProjectionContexts.current.get(serverId) === projectionContext;
      serverProjectionContexts.current.set(serverId, projectionContext);
      const stableSummaries = previousRawById
        ? summaries.map((agent) => {
            const previousRaw = previousRawById.get(agent.id);
            return previousRaw ? replaceEqualDeep(previousRaw, agent) : agent;
          })
        : summaries;
      const nextSummaries =
        previousSummaries &&
        stableSummaries.length === previousSummaries.length &&
        stableSummaries.every((agent, index) => agent === previousSummaries[index])
          ? previousSummaries
          : stableSummaries;
      serverSummaries.current.set(serverId, nextSummaries);
      setAgentsByServer((current) => {
        const previousList = current[serverId] ?? NO_AGENTS;
        if (
          sameProjectionContext &&
          nextSummaries === previousSummaries &&
          previousList.length === nextSummaries.length
        ) {
          return current;
        }
        const previous = new Map(previousList.map((agent) => [agent.id, agent]));
        const nextServerAgents = nextSummaries.map((agent) => {
          const previousProjected = previous.get(agent.id);
          if (sameProjectionContext && previousProjected && previousRawById?.get(agent.id) === agent) {
            return previousProjected;
          }
          return replaceEqualDeep(previousProjected, projectAgent(serverId, agent));
        });
        if (
          nextServerAgents.length === previousList.length &&
          nextServerAgents.every((agent, index) => agent === previousList[index])
        ) {
          return current;
        }
        return { ...current, [serverId]: nextServerAgents };
      });
    },
    [preferenceStore],
  );

  const loadConversation = useCallback(
    async (agentId: string, serverId = activeServerIdRef.current, refresh = false, attach = false) => {
      const generation = loadGeneration.current;
      return conversationStore.loadLatest(
        agentId,
        () =>
          request(
            "GET",
            `${TEAM_API_ROUTES.agent.conversationPage(agentId)}?limit=50`,
            decodeConversationPage,
            undefined,
            serverId,
          ),
        () => generation === loadGeneration.current && Boolean(serverId) && !removedServers.current.has(serverId ?? ""),
        refresh,
        attach,
      );
    },
    [request, conversationStore],
  );
  // A stable function: an open chat reloads its history when this changes.
  const loadLatestMessages = useCallback(
    async (agentId: string, serverId?: string) => {
      await loadConversation(agentId, serverId, true, true);
    },
    [loadConversation],
  );
  const loadConversationAround = useCallback(
    async (agentId: string, messageId: string, serverId = activeServerIdRef.current) => {
      const generation = loadGeneration.current;
      // A query parameter never reaches the JSON adapters. A host that does not know `around` sends the
      // latest page, which does not hold an older message, so the chat then opens at the latest message.
      const page = await request(
        "GET",
        `${TEAM_API_ROUTES.agent.conversationPage(agentId)}?limit=50&around=${encodeURIComponent(messageId)}`,
        decodeConversationPage,
        undefined,
        serverId,
      );
      if (page.agentId !== agentId) throw new Error("The server returned a page for another conversation.");
      const current =
        generation === loadGeneration.current && Boolean(serverId) && !removedServers.current.has(serverId ?? "");
      if (!current || !page.messages.some((message) => message.id === messageId)) return false;
      conversationStore.applyAround(page);
      return true;
    },
    [request, conversationStore],
  );
  const loadOlderMessages = useCallback(
    async (agentId: string, serverId = activeServerIdRef.current) => {
      const generation = loadGeneration.current;
      await conversationStore.loadOlder(
        agentId,
        (cursor) =>
          request(
            "GET",
            `${TEAM_API_ROUTES.agent.conversationPage(agentId)}?limit=50&before=${encodeURIComponent(cursor ?? "")}`,
            decodeConversationPage,
            undefined,
            serverId,
          ),
        () => generation === loadGeneration.current && Boolean(serverId) && !removedServers.current.has(serverId ?? ""),
      );
    },
    [request, conversationStore],
  );

  const { applyConversationReads, refreshConversationReads, markAgentRead, markAllRead } = useConversationReads({
    liveState,
    readRefresh,
    request,
    loadConversation,
    conversationStore,
    loadGeneration,
    removedServers,
    capabilities: serverCapabilities.current,
    activeServerId: activeServerIdRef,
    agents: agentsRef,
  });

  /**
   * Keeps the selected server for the next start, as the local copy. Only the server that a start
   * opens is kept, only when it is online and loaded, and never while it shows the copy.
   */
  const saveCopy = useCallback(() => {
    const serverId = activeServerIdRef.current;
    const server = serversRef.current.find((candidate) => candidate.id === serverId);
    const summaries = server ? serverSummaries.current.get(server.id) : undefined;
    if (!server || !summaries || server.state !== "online" || copyServerIdRef.current === server.id) return;
    if (sortByPreference(serversRef.current.filter((candidate) => !candidate.hidden))[0]?.id !== server.id) return;
    const agentIds = new Set(summaries.map((agent) => agent.id));
    const keptConversations: { agentId: string; entry: NonNullable<ReturnType<typeof conversationStore.get>> }[] = [];
    const pageSignatureParts: string[] = [];
    for (const agentId of conversationStore.keptIds()) {
      if (keptConversations.length >= COPY_CHATS) break;
      const entry = conversationStore.cachedEntry(agentId);
      if (!entry || entry.detached || !agentIds.has(agentId)) continue;
      keptConversations.push({ agentId, entry });
      const lastMessage = entry.messages.at(-1);
      pageSignatureParts.push(
        `${agentId}:${entry.threadId ?? ""}:${entry.revision}:${entry.messages.length}:${lastMessage?.id ?? ""}:${lastMessage?.text.length ?? 0}`,
      );
    }
    const channels = channelStore.get(server.id);
    const channelPages = channelStore.keptPages(server.id, COPY_CHATS, COPY_CHAT_MESSAGES);
    const channelPagesSignature = channelPages
      .map((page) => {
        const lastMessage = page.messages.at(-1);
        return `${page.channel.id}:${page.channel.revision}:${page.throughSequence}:${page.messages.length}:${lastMessage?.id ?? ""}`;
      })
      .join("\n");
    const spaces = spacesStore.get(server.id);
    const capabilities = serverCapabilities.current.get(server.id);
    const hiddenAgentIds = hostHiddenRef.current[server.id] ?? null;
    const sidebarLayout = sidebarByServerRef.current[server.id]?.layout ?? null;
    const listedChannels = channels.listed ? channels.channels : null;
    const availableSpaces = spaces.available ? spaces.data : null;
    const memberId = serverMemberIds.current.get(server.id) ?? server.memberId ?? (server.membershipId || null);
    const signature: SavedCopySignature = {
      serverId: server.id,
      name: server.name,
      logoKey: server.logoKey,
      publicKey: server.publicKey,
      membershipId: server.membershipId,
      role: server.role,
      memberLimit: server.memberLimit,
      hosted: server.hosted,
      capabilities,
      agents: summaries,
      hiddenAgentIds,
      sidebarLayout,
      channels: listedChannels,
      spaces: availableSpaces,
      memberId,
      pagesSignature: pageSignatureParts.join("\n"),
      channelPagesSignature,
    };
    if (sameSavedCopySignature(lastSavedCopyRef.current, signature)) return;
    lastSavedCopyRef.current = signature;
    const pages: ConversationPage[] = keptConversations.map(({ agentId, entry }) => ({
      agentId,
      threadId: entry.threadId,
      activeTurnId: null,
      revision: entry.revision,
      messages: entry.messages.slice(-COPY_CHAT_MESSAGES),
      references: entry.references,
      pageInfo: { hasOlder: false, olderCursor: null },
    }));
    writeMobileWorkspaceCopy(copyAccount, {
      host: {
        hostId: server.id,
        name: server.name,
        logoKey: server.logoKey,
        devicePublicKey: server.publicKey,
        membershipId: server.membershipId,
        role: server.role,
        ...(server.memberLimit === undefined ? {} : { memberLimit: server.memberLimit }),
        ...(server.hosted === undefined ? {} : { hosted: server.hosted }),
      },
      capabilities: [...(capabilities ?? [])],
      agents: summaries,
      hiddenAgentIds,
      sidebarLayout,
      channels: listedChannels ? [...listedChannels] : [],
      spaces: availableSpaces,
      memberId,
      pages,
      channelPages,
    });
  }, [copyAccount, sortByPreference, conversationStore, channelStore, spacesStore]);

  const loadServer = useCallback(
    async (serverId: string, publicKey: string, client: RemoteTeamTransportRef, context: ServerLoadContext) => {
      // Runtime events and snapshots own activity; workspace reads must preserve it.
      context.stage = "preferences";
      const saved = preferenceStore.read(serverId);
      setPreferences((current) => {
        const next = replaceEqualDeep(current[serverId], saved);
        return next === current[serverId] ? current : { ...current, [serverId]: next };
      });
      context.stage = "connection";
      // Events sent while the connection was down are lost, so open chats read their page again.
      conversationStore.markStale();
      if (serverId === activeServerIdRef.current) recordConnectTiming("connect_started", undefined, true);
      await client.connect(serverId, publicKey);
      if (!context.isCurrent()) return;
      // Open-chat-first (`web-client-context.tsx` `startEarlyRead` / `loadBackground` pattern):
      // 1. Open chats (DM / channel) leave first so their answers are not behind the roster.
      // 2. Small reads (unread counts, channel list, spaces) go right after the open chat's request.
      // 3. Large panel reads (sidebar layout, hidden agents, workspace sidebar, browser tabs) and
      //    background queues wait until the open chat answers, at most `BACKGROUND_READS_HOLD_MS`.
      const known = serverCapabilities.current.get(serverId);
      const openDmReads = conversationStore
        .observedIds()
        .filter((agentId) => {
          const existing = agentsRef.current.find((agent) => agent.id === agentId);
          if (existing) return existing.serverId === serverId;
          return serverId === activeServerIdRef.current && serversRef.current.length <= 1;
        })
        .map((agentId) =>
          conversationStore
            .loadLatest(
              agentId,
              () =>
                client.request(
                  "GET",
                  `${TEAM_API_ROUTES.agent.conversationPage(agentId)}?limit=50`,
                  decodeConversationPage,
                ),
              context.isCurrent,
              false,
            )
            .catch((error: unknown) => {
              supportLog.add("warn", "connection", `Open chat read failed for ${agentId}: ${supportLogValue(error)}`);
            }),
        );
      const openChannelReads =
        known === undefined || known.includes(CHANNEL_CHATS_CAPABILITY)
          ? channelStore.observedChannelIds(serverId).map((channelId) =>
              channelStore
                .loadOpenChannel(
                  serverId,
                  channelId,
                  () => client.request("POST", CHANNEL_ROUTES.read, decodeChannelPage, { channelId }),
                  context.isCurrent,
                )
                .catch((error: unknown) => {
                  supportLog.add(
                    "warn",
                    "connection",
                    `Open channel read failed for ${channelId}: ${supportLogValue(error)}`,
                  );
                }),
            )
          : [];
      const openReads = [...openDmReads, ...openChannelReads];
      const openChatsRead = Promise.all(openReads).then(() => {
        if (openReads.length > 0 && serverId === activeServerIdRef.current) {
          recordConnectTiming("open_chat_ready", `${openReads.length} chat(s)`, true);
        }
      });
      client.holdBackgroundReads(openChatsRead);
      const afterOpenChats =
        openReads.length === 0
          ? Promise.resolve()
          : Promise.race([
              openChatsRead,
              new Promise<void>((resolve) => setTimeout(resolve, BACKGROUND_READS_HOLD_MS)),
            ]);
      /** Starts `loadBackground` panels once open chats answer, or after `BACKGROUND_READS_HOLD_MS`. */
      const scheduleBackground = (read: () => void) =>
        void afterOpenChats.then(() => {
          if (context.isCurrent()) read();
        });
      context.stage = "compatibility";
      const compatibilityRead = client.request("GET", TEAM_API_ROUTES.compatibility, decodeTeamProtocolSupportWide);
      // Small reads (unread counts) go right after the open chat's request, matching web's
      // `loadReads()` / `loadMember()` timing so Unreads and Chat lists are immediately current.
      const loadReads = () =>
        refreshConversationReads(serverId, {
          read: () => client.request("GET", TEAM_API_ROUTES.agents.conversationReads, decodeConversationReads),
          isCurrent: context.isCurrent,
          immediate: true,
        });
      const earlyAgents = known ? startAgentRosterRead(client) : null;
      const earlyReads = known ? loadReads() : null;
      earlyReads?.catch(() => undefined);
      const compatibility = await compatibilityRead;
      if (!context.isCurrent()) return;
      supportLog.add(
        "info",
        "connection",
        `${serverId} host OpenBot ${compatibility.appVersion}, protocol ${compatibility.protocol.minimum}-${compatibility.protocol.maximum}, capabilities: ${compatibility.capabilities.join(" ")}`,
      );
      if (teamProtocolUpdateDirection(REMOTE_PEER_PROTOCOLS, compatibility.protocol)) {
        throw new Error(sourceText("error.remote.mobileUpdateRequired"));
      }
      serverCapabilities.current.set(serverId, compatibility.capabilities);
      setCapabilitiesByServer((current) => {
        const previous = current.get(serverId);
        if (previous && sameCapabilities(previous, compatibility.capabilities)) return current;
        const next = new Map(current);
        next.set(serverId, compatibility.capabilities);
        return next;
      });
      channelStore.configure(serverId, compatibility.capabilities);
      // Small reads (reader member id, channel list + unread counts, workspace spaces) go right after compatibility.
      void client
        .request("GET", TEAM_API_ROUTES.me, decodeHostMemberId)
        .then((memberId) => {
          if (!memberId || !context.isCurrent()) return;
          serverMemberIds.current.set(serverId, memberId);
          setServers((current) =>
            current.map((candidate) =>
              candidate.id === serverId && candidate.memberId !== memberId ? { ...candidate, memberId } : candidate,
            ),
          );
        })
        .catch(() => undefined);
      void channelStore.refresh(serverId);
      if (hasCapability(serverCapabilities.current, serverId, FORK_HOST_CAPABILITY)) {
        void spacesStore.load(serverId);
      }
      // Large panel reads (`loadBackground`): sidebar layout, hidden agents, workspace sidebar,
      // and browser tabs wait behind the open chat's page (at most `BACKGROUND_READS_HOLD_MS`).
      const loadBackground = () => {
        if (compatibility.capabilities.includes(SIDEBAR_LAYOUT_CAPABILITY)) {
          void client.request("GET", TEAM_API_ROUTES.sidebarLayout.state, decodeSidebarLayout).then(
            (layout) => {
              if (context.isCurrent()) applySidebarLayout(serverId, layout);
            },
            (error: unknown) => {
              if (!context.isCurrent()) return;
              const text = currentText();
              const message = text.errorMessage(error, text.t("mobile.workspace.error.sectionsLoadFailed"));
              setSidebarByServer((current) => ({
                ...current,
                [serverId]: {
                  layout: current[serverId]?.layout ?? null,
                  error: message,
                },
              }));
            },
          );
        } else {
          setSidebarByServer((current) => {
            const entry = current[serverId];
            if (entry && entry.layout === null && entry.error === null) return current;
            return { ...current, [serverId]: { layout: null, error: null } };
          });
        }
        void readHostHiddenAgents(
          (method, path, decode, body) => client.request(method, path, decode, body),
          compatibility.capabilities,
        )
          .then((hiddenAgents) => {
            if (context.isCurrent()) applyHostHidden(serverId, hiddenAgents);
          })
          .catch((error: unknown) => {
            supportLog.add("warn", "connection", `Hidden agents read failed: ${supportLogValue(error)}`);
          });
        if (hasCapability(serverCapabilities.current, serverId, FORK_HOST_CAPABILITY)) {
          void sidebarStore.readFromHost(serverId).then(() => {
            if (!context.isCurrent()) return;
            const localPrefs = preferencesRef.current[serverId];
            if (localPrefs) {
              sidebarStore.migrateLocalPinsOnce(serverId, localPrefs.pinned, localPrefs.pinnedChannels ?? []);
            }
          });
        }
        if (supportsBrowserView(compatibility.capabilities)) {
          // The tabs only add the browser button. A host that cannot list them still loads.
          void client
            .request("GET", TEAM_API_ROUTES.browser.tabs, decodeMobileBrowserTabs)
            .then((tabs) => {
              if (!context.isCurrent()) return;
              liveState.update("browserTabs", (current) => {
                const previous = current[serverId];
                const nextTabs = replaceEqualDeep(previous?.tabs, tabs);
                const activeTabId = previous?.activeTabId ?? null;
                if (previous && nextTabs === previous.tabs && previous.activeTabId === activeTabId) return current;
                return { ...current, [serverId]: { tabs: nextTabs, activeTabId } };
              });
            })
            .catch((error: unknown) => {
              supportLog.add(
                "warn",
                "connection",
                `Browser tabs read failed for ${serverId}: ${supportLogValue(error)}`,
              );
            });
        }
      };
      scheduleBackground(loadBackground);
      const agentsRead = earlyAgents ?? startAgentRosterRead(client);
      const conversationReads = earlyReads ?? loadReads();
      // The roster and unread counts load together without waiting on large background panels.
      let failed = false;
      const step = <T,>(stage: RemoteConnectionStage, read: Promise<T>) =>
        read.catch((error: unknown) => {
          if (!failed) context.stage = stage;
          failed = true;
          throw error;
        });
      const [summaries] = await Promise.all([
        step(
          "agents",
          agentsRead.then((summaries) => {
            if (context.isCurrent()) replaceServerAgents(serverId, summaries);
            return summaries;
          }),
        ),
        step("reads", conversationReads),
      ]);
      if (!context.isCurrent()) return;
      if (serverId === activeServerIdRef.current) {
        recordConnectTiming("workspace_ready", `${summaries.length} agent(s)`, true);
      }
      // The server is usable now, so the reconnect status does not wait for every cached chat. They
      // load again after it, the open chat first. Skip chats already up to date on this connection
      // and join any load already started by an open chat (`refresh = false`) to avoid duplicate RPCs.
      const ordered = [...summaries].sort(
        (a, b) => Number(conversationStore.isObserved(b.id)) - Number(conversationStore.isObserved(a.id)),
      );
      void (async () => {
        for (const agent of ordered) {
          if (!context.isCurrent()) return;
          if (!conversationStore.get(agent.id) || conversationStore.isUpToDate(agent.id)) continue;
          await conversationStore
            .loadLatest(
              agent.id,
              () =>
                client.request(
                  "GET",
                  `${TEAM_API_ROUTES.agent.conversationPage(agent.id)}?limit=50`,
                  decodeConversationPage,
                ),
              context.isCurrent,
              false,
            )
            .catch((error: unknown) => {
              supportLog.add(
                "warn",
                "connection",
                `Reconnect conversation reload failed for ${agent.id}: ${supportLogValue(error)}`,
              );
            });
        }
      })();
      context.stage = "connection";
      // The copy of the server that a start opens is kept a short time after its load, so a stop of
      // the app before the next background entry keeps it too.
      if (serverId === activeServerIdRef.current) {
        cancelScheduledCopySave();
        copySaveTimer.current = setTimeout(() => {
          copySaveTimer.current = undefined;
          copySaveIdleCancel.current = scheduleOffFrameWork(() => {
            copySaveIdleCancel.current = null;
            saveCopy();
          }, COPY_SAVE_IDLE_TIMEOUT_MS);
        }, COPY_SAVE_DELAY_MS);
      }
    },
    [
      cancelScheduledCopySave,
      saveCopy,
      replaceServerAgents,
      applyHostHidden,
      preferenceStore,
      refreshConversationReads,
      conversationStore,
      channelStore,
      sidebarStore,
      spacesStore,
      applySidebarLayout,
      liveState,
    ],
  );

  /**
   * Fallback key check when the keychain was locked during synchronous initial hydration.
   * Confirms the copy's pinned key before allowing its connection to start.
   */
  const hostKeys = useMemo(() => trustedHostKeys(session.apiUrl, session.user.id), [session.apiUrl, session.user.id]);
  useEffect(() => {
    if (!initialCopy?.needsKeyCheck) return;
    const { serverId, copy } = initialCopy;
    const host = copy.host;
    // A keychain that cannot be read now, such as on a phone not unlocked since its start, keeps the
    // copy without a connection until the server list confirms the server.
    void hostKeys.get(serverId).then(
      (pinned) => {
        if (pinned === host.devicePublicKey) {
          setUncheckedCopyId((current) => (current === serverId ? null : current));
          return;
        }
        supportLog.add("warn", "app", "The saved server key does not match the copy; the copy is removed");
        cancelScheduledCopySave();
        lastSavedCopyRef.current = null;
        clearMobileWorkspaceCopy(copyAccount);
        // The server list has the server with the key of the account service; only the copy goes.
        if (directoryAnswered.current) return;
        dropServerState(new Set([serverId]));
        setServers((current) => current.filter((server) => server.id !== serverId));
        setActiveServerId((current) => (current === serverId ? null : current));
      },
      () => undefined,
    );
  }, [cancelScheduledCopySave, copyAccount, dropServerState, hostKeys, initialCopy]);

  const registerConnection = useCallback((hostId: string, handle: ServerConnectionHandle | null) => {
    if (handle) connections.current.set(hostId, handle);
    else connections.current.delete(hostId);
  }, []);
  const wakeHostedServer = useMemo(
    () =>
      createHostedServerWake((hostId) =>
        Effect.tryPromise((signal) =>
          fetch(new URL(`/v2/hosting/servers/${encodeURIComponent(hostId)}/wake`, session.apiUrl).toString(), {
            method: "POST",
            headers: { Authorization: `Bearer ${session.sessionToken}` },
            signal,
          }),
        ),
      ),
    [session.apiUrl, session.sessionToken],
  );
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;
  /** Sends an answer to a request that the host waits on. */
  const sendApproval = useCallback(
    async (serverId: string, input: RespondToApprovalInput) => {
      try {
        await runTeamRequest(respondToApproval(teamApi(serverId), input));
      } catch (error) {
        // Another device answered first, or the turn ended. The request is gone on the host too.
        if (error instanceof InactiveRequestError)
          liveState.update("approvalRequests", (current) => dropApproval(current, serverId, input.requestId));
        throw error;
      }
      // The host answered the agent. Its resolved event can arrive after this, or not at all on a
      // connection that drops now, so the card goes at once.
      liveState.update("approvalRequests", (current) => dropApproval(current, serverId, input.requestId));
    },
    [teamApi, liveState],
  );
  /**
   * Set on background entry with the selected server. Until it clears, the other servers stay
   * inactive. A new selection ends it, so the server that the user leaves keeps its attempt.
   */
  const [hold, setHold] = useState<{ serverId: string | null } | null>(null);
  const othersHeld = hold !== null && hold.serverId === activeServerId;
  const wakeReconnect = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(wakeReconnect.current), []);
  /** The account server says that the hosted server starts, so the app connects to it again soon. */
  const hostedServerStarting = useCallback((hostId: string) => {
    clearTimeout(wakeReconnect.current);
    wakeReconnect.current = setTimeout(() => connections.current.get(hostId)?.refresh(), WAKE_RECONNECT_DELAY_MS);
  }, []);
  // A hosted server that stopped for no use starts again only for use: the selected server, with the
  // app in the foreground. It connects again when the account server says that it starts.
  const wakeSelectedServer = useCallback(
    (hostId: string) => {
      if (!foregroundRef.current || hostId !== activeServerIdRef.current) return;
      void runTeamEffect(wakeHostedServer(hostId)).then((waking) => {
        if (!waking || hostId !== activeServerIdRef.current) return;
        hostedServerStarting(hostId);
      });
    },
    [wakeHostedServer, hostedServerStarting],
  );
  /** The last failed attempt of each server that asked for a wake. */
  const wakeAttempts = useRef(new Map<string, number>());
  const [recoveryCountdowns] = useState(createRecoveryCountdowns);
  const handleConnectionStatus = useCallback(
    (hostId: string, status: RemoteRecoveryStatus, failure: RemoteConnectionFailure | null, resuming: boolean) => {
      recoveryCountdowns.publish(hostId, { status, message: remoteRecoveryMessage(status, failure?.message ?? null) });
      setServers((current) => {
        const index = current.findIndex((server) => server.id === hostId);
        const server = current[index];
        if (!server) return current;
        const next = applyServerRecovery(server, status, failure?.message ?? null, failure, resuming);
        return sameServerRecovery(server, next) ? current : current.map((item, at) => (at === index ? next : item));
      });
      if (resuming && status.phase !== "online") resumingUntilSettled.current.add(hostId);
      else if (status.phase !== "connecting") resumingUntilSettled.current.delete(hostId);
      const keepWaiting =
        status.phase !== "online" &&
        (resuming || (resumingUntilSettled.current.has(hostId) && status.phase === "connecting"));
      connectionWaits.setResuming(hostId, keepWaiting);
      // A waiting request goes when the server is online, and fails with the attempt. An attempt that
      // still runs after the quiet time keeps it waiting until it settles.
      if (status.phase === "online") connectionWaits.settle(hostId, null);
      else if (!keepWaiting && status.phase !== "connecting")
        connectionWaits.settle(hostId, new Error(sourceText("error.remote.selectedServerOffline")));
      if (status.phase === "online" && hostId === activeServerIdRef.current) setHold(null);
      // The status repeats each second while it waits, so each failed attempt asks once.
      if (status.phase === "online") {
        if (foregroundRef.current) {
          setLiveServerIds((current) => {
            if (current.has(hostId)) return current;
            const next = new Set(current);
            next.add(hostId);
            return next;
          });
        }
        // The host has answered: its lists and chats replace the local copy.
        if (copyServerIdRef.current === hostId) {
          setCopyServerId(null);
          setCopySavedAt(null);
        }
        wakeAttempts.current.delete(hostId);
        liveState.update("hostRestartByServer", (current) =>
          current[hostId]?.state === "restarting" ? { ...current, [hostId]: null } : current,
        );
        liveState.update("serverErrorsByServer", (current) =>
          current[hostId] ? { ...current, [hostId]: null } : current,
        );
        liveState.update("conversationErrorsByServer", (current) => {
          const existing = current[hostId];
          if (!existing || Object.keys(existing).length === 0) return current;
          const { [hostId]: _cleared, ...rest } = current;
          return rest;
        });
      } else {
        setLiveServerIds((current) => {
          if (!current.has(hostId)) return current;
          const next = new Set(current);
          next.delete(hostId);
          return next.size === 0 ? EMPTY_LIVE_SERVER_IDS : next;
        });
        if (status.phase !== "connecting") {
          liveState.clearServerTyping(hostId);
        }
      }
      if (status.phase !== "waiting" && status.phase !== "cooldown") return;
      if (wakeAttempts.current.get(hostId) === status.attempt) return;
      wakeAttempts.current.set(hostId, status.attempt);
      wakeSelectedServer(hostId);
    },
    [recoveryCountdowns, wakeSelectedServer, connectionWaits, liveState],
  );
  // The next retry of an offline server can be two minutes away, so a server starts when it is selected.
  useEffect(() => {
    if (!foreground || !activeServerId) return;
    if (serversRef.current.find((server) => server.id === activeServerId)?.state === "offline") {
      wakeSelectedServer(activeServerId);
    }
  }, [foreground, activeServerId, wakeSelectedServer]);
  // A hosted server keeps running while this app is in the foreground (`focus-use-v1`).
  const focusUse = useMemo(
    () =>
      createFocusUsePing(
        (serverId) => void request("POST", FOCUS_USE_ROUTES.ping, ignoreResponse, {}, serverId).catch(() => undefined),
      ),
    [request],
  );
  const activeServerOnline = servers.some((server) => server.id === activeServerId && server.state === "online");
  useEffect(() => {
    const supported = hasCapability(serverCapabilities.current, activeServerId, FOCUS_USE_CAPABILITY);
    focusUse.setTarget(foreground && activeServerOnline && supported ? activeServerId : null);
  }, [focusUse, foreground, activeServerOnline, activeServerId]);
  useEffect(() => () => focusUse.dispose(), [focusUse]);

  const wasBackgrounded = useRef(false);
  useEffect(() => {
    if (!foreground) {
      wasBackgrounded.current = true;
      setLiveServerIds((current) => (current.size === 0 ? current : EMPTY_LIVE_SERVER_IDS));
      conversationStore.flush();
      cancelScheduledCopySave();
      saveCopy();
      loadGeneration.current += 1;
      conversationStore.cancelRequests();
      // The peer refuses requests in the background too. The next return starts a new quiet time.
      resumingUntilSettled.current.clear();
      connectionWaits.dropAll(new Error(sourceText("error.remote.appInBackground")));
    } else if (wasBackgrounded.current) {
      wasBackgrounded.current = false;
      markConnectCycle("foreground");
    }
    directoryRefresh.setActive(foreground);
  }, [foreground, directoryRefresh, conversationStore, connectionWaits, cancelScheduledCopySave, saveCopy]);

  // On a return to the app the selected server connects first; the others follow when it is online,
  // or after a short wait. The phone then sets up the connection the user waits for alone, and the
  // tickets of the other servers reach the account service later.
  useEffect(() => {
    if (!foreground) {
      setHold({ serverId: activeServerIdRef.current });
      return;
    }
    if (!activeServerIdRef.current) {
      setHold(null);
      return;
    }
    const timer = setTimeout(() => setHold(null), OTHER_SERVERS_RETURN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [foreground]);
  // A selection made during the hold ends it, also when the user then selects the first server again.
  useEffect(() => {
    if (hold && hold.serverId !== activeServerId) setHold(null);
  }, [hold, activeServerId]);

  const handleTeamEvent = useCallback(
    (serverId: string, event: AgentEvent | TeamRealtimeEvent) => {
      if (removedServers.current.has(serverId)) return;
      // The Live Activity reads the Needs you count, so the list changes before it publishes.
      if (event.type === "agent-attention-changed") {
        liveState.update("attentionItems", (current) => {
          const next = replaceEqualDeep(current[serverId], event.items);
          return next === current[serverId] ? current : { ...current, [serverId]: next };
        });
      }
      applyLiveActivityEvent(serverId, event);
      applyApprovalEvent(liveState, serverId, event);
      applyBrowserEvent(liveState, serverId, event);
      if (event.type === LIVE_VOICE_EVENT) {
        publishLiveVoiceEvent(serverId, event);
        return;
      }
      if (event.type === "workspace-spaces-changed") {
        void spacesStore.applyHostEvent(serverId);
        return;
      }
      if (event.type === "workspace-sidebar-changed") {
        const server = serversRef.current.find((entry) => entry.id === serverId);
        const readerIds = [server?.memberId, server?.membershipId, `local-user:${session.user.id}`].filter(
          (id): id is string => Boolean(id),
        );
        void sidebarStore.applyHostEvent(serverId, event.memberId, readerIds);
        return;
      }
      if (event.type === "agent-attention-changed") return;
      if (event.type === "host-restart") {
        liveState.update("hostRestartByServer", (current) => {
          const nextValue = event.state === "none" ? null : { state: event.state, version: event.version };
          const previous = current[serverId] ?? null;
          if (previous === nextValue) return current;
          if (previous && nextValue && previous.state === nextValue.state && previous.version === nextValue.version) {
            return current;
          }
          return { ...current, [serverId]: nextValue };
        });
        return;
      }
      if (event.type === "status") {
        liveState.update("providerStatusByServer", (current) => {
          const next = replaceEqualDeep(current[serverId], event.status);
          return next === current[serverId] ? current : { ...current, [serverId]: next };
        });
        return;
      }
      if (event.type === "agent-input-escalations-changed") {
        liveState.update("inputEscalationsByServer", (current) => {
          const next = replaceEqualDeep(current[serverId], event.escalations);
          return next === current[serverId] ? current : { ...current, [serverId]: next };
        });
        return;
      }
      if (event.type === "error") {
        supportLog.add(
          "warn",
          "connection",
          `Host error on ${serverId}${event.agentId ? ` (${event.agentId})` : ""}: ${event.message}`,
        );
        if (event.agentId) {
          const agentId = event.agentId;
          const nextError = {
            message: event.message,
            ...(event.provider ? { provider: event.provider } : {}),
            ...(event.model ? { model: event.model } : {}),
          };
          liveState.update("conversationErrorsByServer", (current) => {
            const existing = current[serverId]?.[agentId];
            if (
              existing &&
              existing.message === nextError.message &&
              existing.provider === nextError.provider &&
              existing.model === nextError.model
            ) {
              return current;
            }
            return {
              ...current,
              [serverId]: {
                ...current[serverId],
                [agentId]: nextError,
              },
            };
          });
        } else {
          liveState.update("serverErrorsByServer", (current) => {
            if (current[serverId]?.message === event.message) return current;
            return {
              ...current,
              [serverId]: { message: event.message },
            };
          });
        }
        return;
      }
      if (event.type === "runtime-snapshot") {
        const failed = Object.fromEntries(event.snapshot.failedTurns.map((turn) => [turn.agentId, turn.turnId]));
        liveState.update("failedTurnsByServer", (current) => {
          const next = replaceEqualDeep(current[serverId], failed);
          return next === current[serverId] ? current : { ...current, [serverId]: next };
        });
      } else if (event.type === "turn-started") {
        liveState.update("failedTurnsByServer", (current) => {
          const serverFailed = current[serverId];
          if (!serverFailed || !(event.agentId in serverFailed)) return current;
          const { [event.agentId]: _cleared, ...rest } = serverFailed;
          return { ...current, [serverId]: rest };
        });
        liveState.update("conversationErrorsByServer", (current) => {
          const serverErrors = current[serverId];
          if (!serverErrors || !(event.agentId in serverErrors)) return current;
          const { [event.agentId]: _cleared, ...rest } = serverErrors;
          return { ...current, [serverId]: rest };
        });
      } else if (event.type === "turn-completed") {
        liveState.update("failedTurnsByServer", (current) => {
          const serverFailed = current[serverId] ?? {};
          if (event.status === "failed") {
            if (serverFailed[event.agentId] === event.turnId) return current;
            return { ...current, [serverId]: { ...serverFailed, [event.agentId]: event.turnId } };
          }
          if (!(event.agentId in serverFailed)) return current;
          const { [event.agentId]: _cleared, ...rest } = serverFailed;
          return { ...current, [serverId]: rest };
        });
      }
      if (event.type === "sidebar-layout-changed") {
        applySidebarLayout(serverId, event.layout);
        return;
      }
      if (event.type === "hidden-agents-changed") {
        applyHostHidden(serverId, event.agents);
        return;
      }
      const chatContent = remoteChatContentEvent(event);
      if (chatContent) {
        queryClient.setQueryData<HostRemoteChatContent>(queryKeys.remoteChatContent(queryScope, serverId), {
          enabled: chatContent.enabled,
        });
        return;
      }
      if (event.type === "notification-rules-changed") {
        setNotificationRules(serverId, event.rules);
        return;
      }
      syncEventQueries(queryClient, queryScope, serverId, event);
      if (event.type === "channel-message") {
        channelStore.applyMessageEvent(serverId, event.channelId, event.message, event.revision);
        return;
      }
      if (event.type === "channel-message-removed") {
        channelStore.removeMessageEvent(serverId, event.channelId, event.messageId, event.revision);
        return;
      }
      if (event.type === "channel-typing") {
        liveState.setChannelTyping(serverId, event.channelId, event.typing);
        return;
      }
      if (event.type === "workspace-read-state-changed") {
        liveState.update("workspaceReadRevision", (current) => ({
          ...current,
          [serverId]: (current[serverId] ?? 0) + 1,
        }));
        return;
      }
      if (event.type === "workspace-saved-changed") {
        liveState.update("workspaceSavedRevision", (current) => ({
          ...current,
          [serverId]: (current[serverId] ?? 0) + 1,
        }));
        return;
      }
      if (event.type === "channels-changed")
        channelStore.handleChannelsChanged(serverId, event.channelId, event.revision);
      if (
        event.type === "channels-changed" ||
        event.type === "channel-memories-changed" ||
        event.type === "channel-routines-changed"
      )
        return;
      if (event.type === "team-presence") {
        const signature = JSON.stringify(
          event.snapshot.members.map((member) => [member.id, member.role, member.disabled, member.online]),
        );
        if (presenceSignatures.current.get(serverId) !== signature) {
          presenceSignatures.current.set(serverId, signature);
          const members = event.snapshot.members.filter((member) => !member.disabled).length;
          setMemberCountByServer((current) =>
            current[serverId] === members ? current : { ...current, [serverId]: members },
          );
          void queryClient.invalidateQueries({ queryKey: queryKeys.serverMembers(queryScope, serverId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.serverInvites(queryScope, serverId) });
        }
        return;
      }
      // The task events above already wrote the task lists, so a task turn stays out of the chat's activity.
      const chatEvent = withoutTaskTurns(queryClient, queryScope, serverId, event);
      if (
        chatEvent &&
        (chatEvent.type !== "conversation" ||
          chatEvent.snapshot.revision >= (conversationStore.get(chatEvent.snapshot.agentId)?.revision ?? 0))
      ) {
        liveState.update("activityByServer", (current) => {
          const previous = current[serverId] ?? {};
          const next = reduceAgentActivity(previous, chatEvent);
          return next === previous ? current : { ...current, [serverId]: next };
        });
      }
      if (
        event.type === "conversation" ||
        event.type === "conversation-invalidated" ||
        event.type === "turn-completed"
      ) {
        void refreshConversationReads(serverId).catch((error: unknown) => {
          supportLog.add("warn", "connection", `Read state refresh failed for ${serverId}: ${supportLogValue(error)}`);
        });
      }
      if (event.type === "agents-changed") {
        replaceServerAgents(serverId, event.agents.map(remoteAgentOf));
        const validIds = new Set(event.agents.map((agent) => agent.id));
        liveState.update("failedTurnsByServer", (current) => {
          const serverFailed = current[serverId];
          if (!serverFailed || Object.keys(serverFailed).every((id) => validIds.has(id))) return current;
          return {
            ...current,
            [serverId]: Object.fromEntries(Object.entries(serverFailed).filter(([id]) => validIds.has(id))),
          };
        });
      } else if (event.type === "conversation") {
        const knownIds = serverAgentIds.current.get(serverId) ?? new Set<string>();
        knownIds.add(event.snapshot.agentId);
        serverAgentIds.current.set(serverId, knownIds);
        const { agentId, revision, threadId } = event.snapshot;
        if (
          conversationStore.get(agentId) &&
          !conversationStore.holdsRevision(agentId, revision, threadId) &&
          conversationStore.invalidate(agentId)
        )
          void loadConversation(agentId, serverId, true).catch((error: unknown) => {
            supportLog.add(
              "warn",
              "connection",
              `Conversation reload failed for ${agentId}: ${supportLogValue(error)}`,
            );
          });
      } else if (event.type === "conversation-delta") {
        conversationStore.enqueue(event);
      } else if (event.type === "conversation-page") {
        const readState = event.page.readState;
        if (readState) {
          readRefresh.invalidate(serverId);
          applyConversationReads({ [event.page.agentId]: readState });
        } else
          void refreshConversationReads(serverId).catch((error: unknown) => {
            supportLog.add(
              "warn",
              "connection",
              `Read state refresh failed for ${serverId}: ${supportLogValue(error)}`,
            );
          });
        if (conversationStore.get(event.page.agentId)) conversationStore.applyPage(event.page);
      } else if (event.type === "conversation-invalidated") {
        // A read cursor change sends the revision that the phone already has.
        if (
          conversationStore.get(event.agentId) &&
          !conversationStore.holdsRevision(event.agentId, event.revision) &&
          conversationStore.invalidate(event.agentId)
        )
          void loadConversation(event.agentId, serverId, true).catch((error: unknown) => {
            supportLog.add(
              "warn",
              "connection",
              `Invalidated conversation reload failed for ${event.agentId}: ${supportLogValue(error)}`,
            );
          });
      } else if (event.type === "turn-completed") {
        conversationStore.flush(event.agentId);
        const current = conversationStore.get(event.agentId);
        const alreadySettled =
          current !== undefined &&
          current.activeTurnId !== event.turnId &&
          (event.quiet === true ||
            current.messages.some((message) => message.turnId === event.turnId && message.status !== "streaming"));
        if (current && !alreadySettled && conversationStore.invalidate(event.agentId))
          void loadConversation(event.agentId, serverId, true).catch((error: unknown) => {
            supportLog.add(
              "warn",
              "connection",
              `Turn-completed conversation reload failed for ${event.agentId}: ${supportLogValue(error)}`,
            );
          });
      } else if (event.type === "team-identity") {
        // The host uploads its logo to the account service under its own version, so that version
        // is also the directory key that loads the image.
        setServers((current) => {
          const index = current.findIndex((server) => server.id === serverId);
          const server = current[index];
          if (!server || (server.name === event.serverName && server.logoKey === event.logoVersion)) return current;
          return current.map((item, at) =>
            at === index ? { ...item, name: event.serverName, logoKey: event.logoVersion } : item,
          );
        });
      }
    },
    [
      liveState,
      applyLiveActivityEvent,
      channelStore,
      sidebarStore,
      spacesStore,
      applySidebarLayout,
      applyHostHidden,
      loadConversation,
      replaceServerAgents,
      conversationStore,
      refreshConversationReads,
      readRefresh,
      queryClient,
      queryScope,
      applyConversationReads,
      session.user.id,
    ],
  );

  const updatePreferences = useCallback(
    (serverId: string, change: (current: RemoteWorkspacePreferences) => RemoteWorkspacePreferences) => {
      try {
        const next = change(preferenceStore.read(serverId));
        preferenceStore.write(serverId, next);
        setPreferences((current) => ({ ...current, [serverId]: next }));
        return next;
      } catch (error) {
        showFailureAlert(
          error,
          "settings",
          currentText().t("mobile.workspace.alert.preferencesTitle"),
          currentText().t("mobile.workspace.alert.preferencesBody"),
        );
        return null;
      }
    },
    [preferenceStore],
  );
  /**
   * Hides or restores an agent on a host that serves `agent-hidden-v1`. The list changes at once; the
   * answer of the host replaces it, and a failure puts the agent back and shows an alert.
   */
  const changeHostHidden = useCallback(
    (serverId: string, agentId: string, hidden: boolean) => {
      const change = (current: Record<string, string[]>, hide: boolean) => {
        const ids = current[serverId] ?? NO_IDS;
        if (ids.includes(agentId) === hide) return current;
        return { ...current, [serverId]: hide ? [...ids, agentId] : ids.filter((id) => id !== agentId) };
      };
      setHostHidden((current) => change(current, hidden));
      const action = hidden ? "hide" : "unhide";
      void writeHostAgentHidden(teamApi(serverId), { agentId, hidden }).then(
        (agents) => {
          applyHostHidden(serverId, agents);
          mobileAnalytics.track("conversation_action", { action, result: "succeeded" });
        },
        (error: unknown) => {
          if (!removedServers.current.has(serverId)) setHostHidden((current) => change(current, !hidden));
          mobileAnalytics.track("conversation_action", { action, result: "failed" });
          const text = currentText();
          showFailureAlert(
            error,
            "agent",
            text.t(hidden ? "mobile.agent.menu.hideFailed" : "mobile.agent.hidden.showFailed"),
            text.errorMessage(error, text.t("mobile.agent.menu.actionFailed")),
          );
        },
      );
    },
    [teamApi, applyHostHidden],
  );

  /** Drops a server that this account left or removed, and its local state. */
  const forgetServer = useCallback(
    (serverId: string) => {
      dropServerState(new Set([serverId]));
      directoryGeneration.current += 1;
      directoryRefresh.invalidate();
      setServerDirectoryState("ready");
      setServerDirectoryError(null);
      if (activeServerIdRef.current === serverId) {
        loadGeneration.current += 1;
        const remaining = serversRef.current.filter((candidate) => candidate.id !== serverId && !candidate.hidden);
        setActiveServerId(sortByPreference(remaining)[0]?.id ?? null);
      }
      setServers((current) => current.filter((candidate) => candidate.id !== serverId));
      updatePreferences(serverId, () => ({ hidden: [], pinned: [] }));
    },
    [dropServerState, directoryRefresh, sortByPreference, updatePreferences],
  );

  const hostRequests = useMemo(
    () =>
      createHostRequestActions({
        request,
        teamApi,
        queryClient,
        queryScope,
        capabilities: serverCapabilities.current,
        attachmentDownloads,
      }),
    [request, teamApi, queryClient, queryScope],
  );
  const browser = useMemo(
    () =>
      createBrowserActions({
        request,
        liveState,
        client: (serverId) => connections.current.get(serverId)?.client,
        capabilities: serverCapabilities.current,
      }),
    [request, liveState],
  );
  useEffect(() => clearNotificationRules, []);

  // One object for the session. A command reads the latest workspace from the refs when it runs.
  const actions = useMemo<MobileWorkspaceActions>(() => {
    const currentActiveServer = () =>
      serversRef.current.find((server) => server.id === activeServerIdRef.current) ?? EMPTY_SERVER;
    const currentPinnedAgentIds = () =>
      (activeServerIdRef.current ? preferencesRef.current[activeServerIdRef.current]?.pinned : null) ?? NO_IDS;
    const workspace: MobileWorkspaceActions = {
      openBrowserView: browser.openBrowserView,
      controlBrowserTab: browser.controlBrowserTab,
      mutateSidebarLayout: async (serverId, action) => {
        requireCapability(
          serverCapabilities.current,
          serverId,
          SIDEBAR_LAYOUT_CAPABILITY,
          "mobile.workspace.error.sectionsUnsupported",
        );
        const layout = await request(
          "POST",
          TEAM_API_ROUTES.sidebarLayout.actions,
          decodeSidebarLayout,
          action,
          serverId,
        );
        applySidebarLayout(serverId, layout);
      },
      reorderServers,
      channelStore,
      teamDirectory: directory,
      conversationStore,
      liveState,
      respondToApproval: async (serverId, input) => {
        const pending = liveState
          .get()
          .approvalRequests[serverId]?.some((item) => String(item.requestId) === String(input.requestId));
        if (!pending) throw new InactiveRequestError(currentText().t("mobile.workspace.error.approvalInactive"));
        if (!showsOnline(serversRef.current.find((server) => server.id === serverId)))
          throw new Error(currentText().t("mobile.workspace.error.approvalOffline"));
        await sendApproval(serverId, input);
      },
      respondToBrowserTakeover: (serverId, input) => runTeamRequest(respondToBrowserTakeover(teamApi(serverId), input)),
      respondToBrowserSecret: (serverId, input) => runTeamRequest(respondToBrowserSecret(teamApi(serverId), input)),
      selectServer: (id) => {
        loadGeneration.current += 1;
        conversationStore.cancelRequests();
        // The copy is of the server that a start opens. A switch removes it; the next load keeps it again.
        if (id !== activeServerIdRef.current) {
          cancelScheduledCopySave();
          lastSavedCopyRef.current = null;
          clearMobileWorkspaceCopy(copyAccount);
          setCopyServerId(null);
          setCopySavedAt(null);
        }
        setActiveServerId(id);
      },
      leaveServer: async (serverId) => {
        const server = serversRef.current.find((candidate) => candidate.id === serverId);
        if (!server || server.role === "owner")
          throw new Error(currentText().t("mobile.workspace.error.leaveOwnServer"));
        await runTeamEffect(directory.leaveHost(server.id, server.membershipId));
        forgetServer(serverId);
      },
      removeServer: async (serverId) => {
        const server = serversRef.current.find((candidate) => candidate.id === serverId);
        if (server?.role !== "owner") throw new Error(currentText().t("mobile.workspace.error.removeOwnedServerOnly"));
        await runTeamEffect(directory.removeOwnedHost(server.id));
        forgetServer(serverId);
      },
      setServerHidden: async (serverId, hidden) => {
        const server = serversRef.current.find((candidate) => candidate.id === serverId);
        if (!server || (server.hidden === true) === hidden) return;
        const others = sortByPreference(
          serversRef.current.filter((candidate) => candidate.id !== serverId && !candidate.hidden),
        );
        if (hidden && others.length === 0) return;
        const apply = (value: boolean) =>
          setServers((current) =>
            current.map((candidate) => (candidate.id === serverId ? serverWithHidden(candidate, value) : candidate)),
          );
        pendingHidden.current.set(serverId, hidden);
        apply(hidden);
        const previousActive = activeServerIdRef.current;
        const activeShown = others.some((candidate) => candidate.id === previousActive);
        const nextActive = hidden ? (others[0]?.id ?? null) : serverId;
        const switches = hidden ? previousActive === serverId : !activeShown;
        const select = (id: string | null) => {
          loadGeneration.current += 1;
          conversationStore.cancelRequests();
          if (id !== activeServerIdRef.current) {
            cancelScheduledCopySave();
            lastSavedCopyRef.current = null;
            clearMobileWorkspaceCopy(copyAccount);
            setCopyServerId(null);
            setCopySavedAt(null);
          }
          setActiveServerId(id);
        };
        if (switches) select(nextActive);
        try {
          await runTeamEffect(directory.setHostHidden(serverId, hidden));
        } catch (error) {
          pendingHidden.current.delete(serverId);
          apply(!hidden);
          if (switches && activeServerIdRef.current === nextActive) select(previousActive);
          throw error;
        }
        await refreshMemberships().catch(() => undefined);
        pendingHidden.current.delete(serverId);
      },
      refreshServer: async (serverId) => {
        connections.current.get(serverId)?.refresh();
        await refreshHosts();
      },
      hostedServerStarting,
      updateServerIdentity: async (serverId, input) => {
        const server = serversRef.current.find((candidate) => candidate.id === serverId);
        if (!server || !canAdministerServer(server.role))
          throw new Error(currentText().t("mobile.server.settings.identityNotAllowed"));
        requireCapability(
          serverCapabilities.current,
          serverId,
          HOST_ADMIN_CAPABILITY,
          "mobile.server.settings.identityUnsupported",
        );
        await runTeamRequest(updateHostIdentity(teamApi(serverId), input));
        if (input.serverName !== undefined) {
          const serverName = input.serverName;
          setServers((current) =>
            current.map((candidate) => (candidate.id === serverId ? { ...candidate, name: serverName } : candidate)),
          );
        }
        // The host has written the name and logo to the account service; read the new logo key.
        // A new generation drops a directory read that started before the save, and the refresh
        // reads again after it. The change is saved, so a failed read must not report a failure.
        await refreshMemberships().catch(() => undefined);
      },
      refreshServers: async () => {
        for (const connection of connections.current.values()) connection.refresh();
        await refreshHosts();
      },
      addRemoteServer: async ({ inviteUrl }) => {
        const host = await runTeamEffect(directory.acceptInvite(inviteUrl));
        directoryGeneration.current += 1;
        directoryRefresh.invalidate();
        removedServers.current.delete(host.hostId);
        setServers((current) => [
          ...current.filter((server) => server.id !== host.hostId),
          serverFromHost(host, "remote"),
        ]);
        setActiveServerId(host.hostId);
        // Membership is already committed. Directory failure must not reuse the consumed invite.
        void refreshHosts().catch(() => undefined);
        return host.hostId;
      },
      ...hostRequests.actions,
      loadAgentAnalytics: async (input, serverId) => {
        if (!agentsRef.current.some((agent) => agent.id === input.agentId && agent.serverId === serverId))
          throw new Error(currentText().t("mobile.workspace.error.agentNotOnHost"));
        return runTeamRequest(
          readAgentAnalytics(
            (method, path, decode) => request(method, path, decode, undefined, serverId),
            serverCapabilities.current.get(serverId) ?? [],
            input,
          ),
        );
      },
      createAgent: async (input: CreateAgentInput) => {
        const targetServerId = currentActiveServer().id;
        const spacesSnapshot = spacesStore.get(targetServerId);
        const createBody: CreateAgentInput = {
          name: input.name,
          description: input.description,
          avatarSeed: input.avatarSeed,
          avatarHue: input.avatarHue,
          initialMessage: input.initialMessage,
          // The host applies the pair before it queues the initial message. A host without the
          // capability starts its own default.
          ...(input.provider &&
          input.model &&
          hasCapability(serverCapabilities.current, targetServerId, TEAM_AGENT_CREATE_MODEL_CAPABILITY)
            ? {
                provider: input.provider,
                model: input.model,
                ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
              }
            : {}),
        };
        const created =
          spacesSnapshot.available && hasCapability(serverCapabilities.current, targetServerId, FORK_HOST_CAPABILITY)
            ? remoteAgentOf(
                await hostCreateAgentInSpace(teamApi(targetServerId), createBody, spacesSnapshot.currentSpaceId),
              )
            : await request(
                "POST",
                TEAM_API_ROUTES.agents.all,
                decodeAgent,
                {
                  name: createBody.name,
                  description: createBody.description,
                  avatarSeed: createBody.avatarSeed,
                  avatarHue: createBody.avatarHue,
                  initialMessage: createBody.initialMessage,
                  ...(createBody.provider && createBody.model
                    ? {
                        provider: createBody.provider,
                        model: createBody.model,
                        ...(createBody.reasoningEffort ? { reasoningEffort: createBody.reasoningEffort } : {}),
                      }
                    : {}),
                },
                targetServerId,
              );
        setAgentsByServer((current) => {
          const list = current[targetServerId] ?? NO_AGENTS;
          return {
            ...current,
            [targetServerId]: [
              ...list.filter((agent) => agent.id !== created.id),
              projectAgent(targetServerId, created),
            ],
          };
        });
        if (spacesSnapshot.available) void spacesStore.load(targetServerId);
        return created.id;
      },
      updateAgent: async (input: UpdateAgentInput, serverId = activeServerIdRef.current ?? undefined) => {
        if (!serverId || !agentsRef.current.some((agent) => agent.id === input.agentId && agent.serverId === serverId))
          throw new Error(currentText().t("mobile.workspace.error.agentUnavailableOnHost"));
        const updated = await request(
          "PATCH",
          TEAM_API_ROUTES.agent.one(input.agentId),
          decodeAgent,
          updateAgentPayload(input),
          serverId,
        );
        setAgentsByServer((current) => {
          const list = current[serverId];
          if (!list) return current;
          return {
            ...current,
            [serverId]: list.map((agent) => (agent.id === updated.id ? projectAgent(serverId, updated) : agent)),
          };
        });
      },
      setAgentAvatar: async (agentId, image, serverId) => {
        if (!agentsRef.current.some((agent) => agent.id === agentId && agent.serverId === serverId))
          throw new Error(currentText().t("mobile.workspace.error.agentUnavailableOnHost"));
        const updated = await request(
          image ? "PUT" : "DELETE",
          TEAM_API_ROUTES.agent.avatar(agentId),
          decodeAgent,
          undefined,
          serverId,
          image ?? undefined,
        );
        if (image && updated.avatarUrl) {
          queryClient.setQueryData(
            queryKeys.agentAvatar(queryScope, serverId, agentId, updated.avatarUrl),
            saveAgentAvatar(serverId, agentId, updated.avatarUrl, `data:${image.mimeType};base64,${image.base64}`),
          );
        }
        setAgentsByServer((current) => {
          const list = current[serverId];
          if (!list) return current;
          return {
            ...current,
            [serverId]: list.map((agent) => (agent.id === updated.id ? projectAgent(serverId, updated) : agent)),
          };
        });
      },
      deleteAgent: (agentId) => runTeamRequest(deleteAgent(teamApi(), agentId)),
      interruptTurn: (agentId, turnId, serverId) =>
        runTeamRequest(interruptAgentTurn(teamApi(serverId), agentId, turnId)),
      loadConversation,
      loadConversationAround,
      loadLatestMessages,
      loadOlderMessages,
      uploadAttachment: async (agentId, input, targetServerId, onProgress) => {
        const serverId = targetServerId ?? agentsRef.current.find((candidate) => candidate.id === agentId)?.serverId;
        if (!serverId) throw new Error(currentText().t("mobile.workspace.error.agentUnavailable"));
        return runTeamRequest(uploadAttachmentDraft(teamApi(serverId, onProgress), input));
      },
      discardAttachment: async (agentId, attachmentId, targetServerId) => {
        const serverId = targetServerId ?? agentsRef.current.find((candidate) => candidate.id === agentId)?.serverId;
        if (!serverId) throw new Error(currentText().t("mobile.workspace.error.agentUnavailable"));
        await runTeamRequest(discardAttachmentDraft(teamApi(serverId), attachmentId));
      },
      sendMessage: async (
        agentId,
        text,
        attachmentDraftIds = [],
        replyToMessageId = null,
        targetServerId,
        clientMessageId,
      ) => {
        const serverId = targetServerId ?? agentsRef.current.find((candidate) => candidate.id === agentId)?.serverId;
        if (!serverId) throw new Error(currentText().t("mobile.workspace.error.agentUnavailable"));
        const receipt = await request(
          "POST",
          TEAM_API_ROUTES.agent.messages(agentId),
          (value) => {
            if (!isQueuedMessageReceipt(value)) throw new Error("The host returned an invalid message receipt.");
            return value;
          },
          {
            text,
            attachmentDraftIds,
            replyToMessageId,
            // The host uses this phone's zone for a routine the agent creates from the message.
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...(clientMessageId ? { clientMessageId } : {}),
          },
          serverId,
        );
        return conversationMessageId(receipt, agentId);
      },
      respondToPrompt: async (agentId, input) => {
        const activeServer = currentActiveServer();
        const agent = agentsRef.current.find((candidate) => candidate.id === agentId);
        const snapshot = conversationStore.get(agentId);
        const message = snapshot?.messages.find(
          (item) =>
            item.turnId === snapshot.activeTurnId &&
            item.questionPrompt?.requestId === input.requestId &&
            item.questionPrompt.resolution === null,
        );
        if (
          agent?.serverId !== activeServer.id ||
          !showsOnline(activeServer) ||
          !message?.questionPrompt ||
          message.questionPrompt.resolution ||
          !snapshot?.activeTurnId ||
          message.turnId !== snapshot.activeTurnId
        ) {
          throw new Error(currentText().t("mobile.workspace.error.formUnavailable"));
        }
        await request("POST", TEAM_API_ROUTES.respond.prompt, ignoreResponse, {
          requestId: input.requestId,
          answers: input.answers,
        });
        // The answer is committed even if a subsequent refresh loses connection.
        void loadConversation(agentId).catch(() => undefined);
      },
      hideAgent: (agentId) => {
        const server = currentActiveServer();
        const serverId = server.id;
        if (hostOwnsHide(serverCapabilities.current.get(serverId), server.role)) {
          // The host owns the hide. The pin stays a preference of this phone.
          if (preferencesRef.current[serverId]?.pinned.includes(agentId))
            updatePreferences(serverId, (current) => ({
              ...current,
              pinned: current.pinned.filter((id) => id !== agentId),
            }));
          if (!hostHiddenRef.current[serverId]?.includes(agentId)) changeHostHidden(serverId, agentId, true);
          return;
        }
        const saved = updatePreferences(serverId, (current) => ({
          ...current,
          hidden: [...new Set([...current.hidden, agentId])],
          pinned: current.pinned.filter((id) => id !== agentId),
        }));
        mobileAnalytics.track("conversation_action", { action: "hide", result: saved ? "succeeded" : "failed" });
      },
      unhideAgent: (agentId) => {
        const serverId = currentActiveServer().id;
        // Restore removes the local hide too, so the agent shows again on this phone.
        const saved = updatePreferences(serverId, (current) => ({
          ...current,
          hidden: current.hidden.filter((id) => id !== agentId),
        }));
        if (
          hostOwnsHide(serverCapabilities.current.get(serverId), currentActiveServer().role) &&
          hostHiddenRef.current[serverId]?.includes(agentId)
        ) {
          changeHostHidden(serverId, agentId, false);
          return;
        }
        mobileAnalytics.track("conversation_action", { action: "unhide", result: saved ? "succeeded" : "failed" });
      },
      markAgentRead,
      markAllRead: async () => {
        const serverId = activeServerIdRef.current;
        // The agents and the channels mark read together; the first failure is the one that shows.
        const results = await Promise.allSettled([
          markAllRead(),
          serverId ? channelStore.markAllRead(serverId, Crypto.randomUUID) : undefined,
        ]);
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      },
      markAgentUnread: (agentId) => {
        markAgentRead(agentId, null);
      },
      hideChannel: (id, serverId) =>
        Boolean(updatePreferences(serverId, (current) => setChannelHidden(current, id, true))),
      unhideChannel: (id, serverId) =>
        Boolean(updatePreferences(serverId, (current) => setChannelHidden(current, id, false))),
      toggleChannelPin: (channelId, serverId) => {
        let result: "pinned" | "unpinned" = "pinned";
        const saved = updatePreferences(serverId, (current) => {
          const pinned = current.pinnedChannels ?? [];
          if (!canToggleAgentPin([...current.pinned, ...pinned], channelId)) return current;
          result = pinned.includes(channelId) ? "unpinned" : "pinned";
          return {
            ...current,
            pinnedChannels: result === "unpinned" ? pinned.filter((id) => id !== channelId) : [...pinned, channelId],
          };
        });
        if (!saved || (result === "pinned" && !saved.pinnedChannels?.includes(channelId))) return "error";
        return result;
      },
      toggleAgentPin: (agentId) => {
        const pinned = currentPinnedAgentIds();
        const serverId = currentActiveServer().id;
        const pinnedChannels = preferencesRef.current[serverId]?.pinnedChannels ?? NO_IDS;
        if (!canToggleAgentPin([...pinned, ...pinnedChannels], agentId)) return "error";
        if (pinned.includes(agentId)) {
          return updatePreferences(serverId, (current) => ({
            ...current,
            pinned: current.pinned.filter((id) => id !== agentId),
          }))
            ? "unpinned"
            : "error";
        }
        return updatePreferences(serverId, (current) => ({
          ...current,
          pinned: [...new Set([...current.pinned, agentId])],
        }))
          ? "pinned"
          : "error";
      },
      teamApi: (serverId) => teamApi(serverId ?? currentActiveServer().id),
      channelsApi: (serverId) => channelsApi(serverId ?? currentActiveServer().id),
      spacesStore,
      sidebarStore,
      hasServerCapability: (serverId, capability) => hasCapability(serverCapabilities.current, serverId, capability),
      isForkHost: (serverId) =>
        hasCapability(serverCapabilities.current, serverId ?? currentActiveServer().id, FORK_HOST_CAPABILITY),
      acknowledgeAgentFailure: async (agentId, turnId, serverId) => {
        const targetServerId = serverId ?? currentActiveServer().id;
        liveState.update("failedTurnsByServer", (current) => {
          const serverFailed = current[targetServerId];
          if (!serverFailed || serverFailed[agentId] !== turnId) return current;
          const { [agentId]: _cleared, ...rest } = serverFailed;
          return { ...current, [targetServerId]: rest };
        });
        await request(
          "POST",
          TEAM_API_ROUTES.agent.failuresAcknowledge(agentId),
          ignoreResponse,
          { turnId },
          targetServerId,
        ).catch((error: unknown) => {
          supportLog.add(
            "warn",
            "connection",
            `Failed turn acknowledge failed for ${agentId}: ${supportLogValue(error)}`,
          );
        });
      },
      dismissConversationError: (serverId, agentId) => {
        liveState.update("conversationErrorsByServer", (current) => {
          const serverErrors = current[serverId];
          if (!serverErrors || !(agentId in serverErrors)) return current;
          const { [agentId]: _cleared, ...rest } = serverErrors;
          return { ...current, [serverId]: rest };
        });
      },
      dismissServerError: (serverId) => {
        liveState.update("serverErrorsByServer", (current) =>
          current[serverId] ? { ...current, [serverId]: null } : current,
        );
      },
    };
    return trackWorkspaceActions(workspace, () => ({
      agents: agentsRef.current,
      pinnedAgentIds: currentPinnedAgentIds(),
    }));
  }, [
    cancelScheduledCopySave,
    copyAccount,
    browser,
    hostRequests,
    request,
    teamApi,
    channelsApi,
    spacesStore,
    sidebarStore,
    queryClient,
    queryScope,
    directory,
    directoryRefresh,
    refreshHosts,
    refreshMemberships,
    reorderServers,
    sortByPreference,
    applySidebarLayout,
    channelStore,
    conversationStore,
    liveState,
    sendApproval,
    hostedServerStarting,
    forgetServer,
    loadConversation,
    loadConversationAround,
    loadLatestMessages,
    loadOlderMessages,
    markAgentRead,
    markAllRead,
    updatePreferences,
    changeHostHidden,
  ]);

  const activeServer = useMemo(() => {
    const matched = servers.find((server) => server.id === activeServerId);
    if (matched) return matched;
    if (serverDirectoryState === "error") {
      return {
        ...EMPTY_SERVER,
        state: "offline" as const,
        initialConnectionPending: false,
        connectionMessage: serverDirectoryError,
      };
    }
    return EMPTY_SERVER;
  }, [servers, activeServerId, serverDirectoryState, serverDirectoryError]);
  const showingCopy = copyServerId !== null && activeServer.id === copyServerId;
  const activeServerHasPreferences = Boolean(preferences[activeServer.id]);
  const activeServerAgents = agentsByServer[activeServer.id] ?? NO_AGENTS;
  const hiddenAgentIdSet = useMemo(() => new Set(hiddenAgentIds), [hiddenAgentIds]);
  const hostHiddenIdSet = useMemo(() => new Set(hostHiddenIds), [hostHiddenIds]);
  const { activeAgents, hiddenAgents } = useMemo(() => {
    const nextActive: MobileAgent[] = [];
    const nextHidden: MobileAgent[] = [];
    for (const agent of activeServerAgents) {
      if (hiddenAgentIdSet.has(agent.id)) nextHidden.push(agent);
      else if (activeServerHasPreferences) nextActive.push(agent);
    }
    return {
      activeAgents: nextActive.length === 0 ? NO_AGENTS : nextActive,
      hiddenAgents: nextHidden.length === 0 ? NO_AGENTS : nextHidden,
    };
  }, [activeServerHasPreferences, activeServerAgents, hiddenAgentIdSet]);
  const state = useMemo<MobileWorkspaceState>(() => {
    const serverById = new Map(servers.map((server) => [server.id, server]));
    /** An owner or admin of an online host that serves `capability`. The host checks the role again. */
    const administers = (serverId: string, capability: string) => {
      const server = serverById.get(serverId);
      return Boolean(
        server &&
          showsOnline(server) &&
          canAdministerServer(server.role) &&
          hasCapability(serverCapabilities.current, serverId, capability),
      );
    };
    return {
      ...hostRequests.checks,
      browserViewSupport: browser.browserViewSupport,
      sidebarByServer,
      servers: orderedServers,
      memberCountByServer,
      serverDirectoryState,
      serverDirectoryError,
      showingCopy,
      copySavedAt: showingCopy ? copySavedAt : null,
      agents,
      activeServer,
      activeAgents,
      hiddenAgents,
      pinnedAgentIds,
      pinnedChannelIds,
      hiddenChannelIds,
      hidesAgentsOnServer: (serverId) =>
        hostOwnsHide(serverCapabilities.current.get(serverId), serverById.get(serverId)?.role),
      canUnhideAgent: (agentId) =>
        !hostHiddenIdSet.has(agentId) ||
        hostOwnsHide(serverCapabilities.current.get(activeServer.id), activeServer.role),
      canEditServerIdentity: (serverId) => administers(serverId, HOST_ADMIN_CAPABILITY),
      canManageServerTimezone: (serverId) => administers(serverId, HOST_TIMEZONE_CAPABILITY),
      canManageAgentMemoryLimit: (serverId) => administers(serverId, AGENT_MEMORY_LIMIT_CAPABILITY),
      canManageRemoteChatContent: (serverId) => administers(serverId, REMOTE_CHAT_CONTENT_CAPABILITY),
      canReadRemoteChatContent: (serverId) => {
        const server = serverById.get(serverId);
        return Boolean(
          server &&
            showsOnline(server) &&
            hasCapability(serverCapabilities.current, serverId, REMOTE_CHAT_CONTENT_CAPABILITY),
        );
      },
      predatesRemoteChatContent: (serverId) => {
        const server = serverById.get(serverId);
        return Boolean(
          server &&
            showsOnline(server) &&
            serverCapabilities.current.has(serverId) &&
            !hasCapability(serverCapabilities.current, serverId, REMOTE_CHAT_CONTENT_CAPABILITY),
        );
      },
      canManageServerRoles: (serverId) => administers(serverId, AGENT_ACCESS_CAPABILITY),
      canReadServerAudit: (serverId) => administers(serverId, SERVER_AUDIT_CAPABILITY),
      canReadMachineMetrics: (serverId) => administers(serverId, MACHINE_RESOURCES_CAPABILITY),
      hasAgentAccessLimits: (serverId) => {
        const server = serverById.get(serverId);
        return Boolean(
          server &&
            showsOnline(server) &&
            !canAdministerServer(server.role) &&
            hasCapability(serverCapabilities.current, serverId, AGENT_ACCESS_CAPABILITY),
        );
      },
      canManageConnectors: (serverId) => administers(serverId, CONNECTORS_CAPABILITY),
      canManageOnePasswordConnector: (serverId) => administers(serverId, ONEPASSWORD_CONNECTOR_CAPABILITY),
      // The same rule as the Updates section of the desktop Server Settings.
      serverUpdateAccess: (serverId) => {
        if (administers(serverId, HOST_UPDATE_CAPABILITY)) return "admin";
        const server = serverById.get(serverId);
        return server &&
          showsOnline(server) &&
          !canAdministerServer(server.role) &&
          hasCapability(serverCapabilities.current, serverId, HOST_MEMBER_UPDATE_CAPABILITY)
          ? "member"
          : null;
      },
      canReadServerRelease: (serverId) => hasCapability(serverCapabilities.current, serverId, HOST_RELEASE_CAPABILITY),
      canViewHostedSites: (serverId) => {
        const server = serverById.get(serverId);
        return (
          Boolean(server && showsOnline(server)) &&
          hasCapability(serverCapabilities.current, serverId, HOSTED_SITES_CAPABILITY)
        );
      },
      canDeleteHostedSites: (serverId) => administers(serverId, HOSTED_SITES_CAPABILITY),
      canManageProviders: (serverId) => administers(serverId, PROVIDERS_ADMIN_CAPABILITY),
      canManageMcpServers: (serverId) => administers(serverId, MCP_SERVERS_CAPABILITY),
      canRelayMcpSignIn: (serverId) =>
        administers(serverId, MCP_SERVERS_CAPABILITY) && administers(serverId, SIGN_IN_RELAY_CAPABILITY),
      canAddMarketplaceAgents: (serverId) => administers(serverId, AGENT_INSTALL_CAPABILITY),
      canUpdateMarketplaceAgents: (serverId) => administers(serverId, AGENT_UPDATE_CAPABILITY),
      canSendNotifications: (serverId) => {
        const server = serverById.get(serverId);
        return Boolean(server && showsOnline(server)) && supportsPushNotifications(serverId);
      },
      canManageEvents: (serverId) => administers(serverId, EVENTS_CAPABILITY),
      canManageEventChecks: (serverId) =>
        administers(serverId, EVENT_CHECK_API_CAPABILITY) || administers(serverId, EVENT_CHECKS_CAPABILITY),
      canManageMissedRuns: (serverId) =>
        administers(serverId, EVENTS_CAPABILITY) && administers(serverId, ROUTINE_RECOVERY_CAPABILITY),
      canManageRoutineResults: (serverId) => administers(serverId, ROUTINE_RESULTS_CAPABILITY),
      canManageAgentSkills: (serverId) => administers(serverId, SKILLS_ADMIN_CAPABILITY),
      canManageSharedTables: (serverId) => administers(serverId, SHARED_TABLES_CAPABILITY),
      canManageAgentAccess: (serverId) => administers(serverId, AGENT_ADMIN_CAPABILITY),
      canManageAgentHostSettings: (serverId) => administers(serverId, AGENT_HOST_SETTINGS_CAPABILITY),
      canPublishAgent: (serverId) => administers(serverId, AGENT_PUBLISH_CAPABILITY),
      canManageProviderAccounts: (serverId) => administers(serverId, PROVIDER_ACCOUNTS_CAPABILITY),
      capabilitiesByServer,
      liveServerIds,
    };
  }, [
    hostRequests,
    browser,
    sidebarByServer,
    orderedServers,
    memberCountByServer,
    serverDirectoryState,
    serverDirectoryError,
    showingCopy,
    copySavedAt,
    agents,
    servers,
    activeServer,
    activeAgents,
    hiddenAgents,
    pinnedAgentIds,
    pinnedChannelIds,
    hiddenChannelIds,
    hostHiddenIdSet,
    supportsPushNotifications,
    capabilitiesByServer,
    liveServerIds,
  ]);
  const value = useMemo<MobileWorkspaceContextValue>(() => ({ ...actions, ...state }), [state, actions]);

  return (
    <WorkspaceContexts value={value} actions={actions}>
      <RecoveryCountdownContext.Provider value={recoveryCountdowns}>
        <View className="flex-1">
          {children}
          <QuickActionsSync
            apiUrl={session.apiUrl}
            userId={session.user.id}
            servers={servers}
            serversReady={serverDirectoryState === "ready"}
            activeServerId={activeServerId}
            agents={agents}
            preferences={visiblePreferences}
          />
          <ShortcutsSync
            apiUrl={session.apiUrl}
            userId={session.user.id}
            servers={servers}
            serversReady={serverDirectoryState === "ready"}
            agents={agents}
            preferences={visiblePreferences}
          />
          {servers.map((server) =>
            server.id === uncheckedCopyId ? null : (
              <ServerConnection
                key={server.id}
                hostId={server.id}
                publicKey={server.publicKey}
                active={
                  (foreground && (!othersHeld || server.id === activeServerId)) ||
                  server.id === voiceCallServerId ||
                  server.id === shortcutVoiceServerId
                }
                directory={directory}
                register={registerConnection}
                load={loadServer}
                onStatus={handleConnectionStatus}
                onMembershipChanged={refreshMemberships}
                onTeamEvent={handleTeamEvent}
              />
            ),
          )}
        </View>
      </RecoveryCountdownContext.Provider>
    </WorkspaceContexts>
  );
}
