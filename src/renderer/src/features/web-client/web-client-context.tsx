import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type {
  AgentApproval,
  AgentAttentionItem,
  AgentEvent,
  AgentInputEscalation,
  AgentRuntimeApproval,
  AgentStatus,
  AttachmentSummary,
  AvatarImageInput,
  BrowserControlState,
  BrowserTab,
  BrowserTakeoverRequest,
  ChannelSummary,
  ClientAgentModelOption,
  ClientAgentSummary,
  ConversationMessage,
  ConversationPage,
  HiddenAgent,
  HostedServerIssue,
  HostedServerSleep,
  HostedServerStart,
  QueueSnapshot,
  RespondToApprovalInput,
  RespondToPromptInput,
  SidebarLayoutAction,
  SidebarLayoutSnapshot,
  TeamPresenceSnapshot,
  TeamRealtimeEvent,
  UpdateAgentInput,
  WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import { canAdministerServer } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_QUEUES_CAPABILITY } from "@openbot/contracts/team-protocol/agent-queues-v1";
import { AGENT_HIDDEN_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { FOCUS_USE_CAPABILITY } from "@openbot/contracts/team-protocol/focus-use-v1";
import { cleanAgentMessageText } from "@openbot/team-client/agent-message-text";
import { createFocusUsePing } from "@openbot/team-client/focus-use";
import { WAKE_RECONNECT_DELAY_MS } from "@openbot/team-client/hosted-server-wake";
import type { RemoteTeamHost } from "@openbot/team-client/remote-directory";
import {
  createRemoteConnectionRecovery,
  isSafeConnectionError,
  type RemoteRecoveryStatus,
  WEB_RETRY_COOLDOWN_MS,
} from "@openbot/team-client/remote-recovery";
import { reconcilePendingRequests } from "@openbot/team-client/runtime-attention";
import { registerAgentFaces } from "@openbot/ui/features/agents/agent-face-directory";
import { duplicateSection as duplicateSectionWith } from "@openbot/ui/features/sidebar/duplicate-section";
import { currentText } from "@openbot/ui/text";
import { errorReference, type UserErrorDetails } from "@openbot/user-errors";
import { createEffect, createMemo, createSignal, createStore, onSettled } from "solid-js";
import { toAgentProfile } from "../../app-message-projection";
import {
  AGENT_SELECTION_STORAGE_KEY,
  initialAgentId,
  readAgentSelection,
  webAgentSelectionKey,
  writeAgentSelection,
} from "../agents/agent-selection";
import { mergeConversationPage, missingReplyOriginals } from "../conversation/conversation-merge";
import { isSteerTurnChanged } from "../conversation/steer-refusal";
import { appendTurnStepLine, type TurnStepLines } from "../conversation/turn-step-lines";
import { followsServerUpdate } from "../servers/server-update-flow";
import { createSidebarPreferences } from "../sidebar/sidebar-preferences";
import { defaultSidebarLayout } from "../sidebar/sidebar-sections";
import { createHostRestartToasts, type HostRestartView } from "../updates/host-restart-toast";
import { type WebHostNotice, WebHostRequestError } from "./web-host-connections";
import { createWebHostLifecycle } from "./web-host-lifecycle";
import type { WebHostState } from "./web-host-lock";
import { webNetworkFailureMessage } from "./web-network-error";
import {
  createWebWorkspaceRuntime,
  WebHostConnectionError,
  WebHostIncompatibleError,
  type WebRuntimeEvents,
  type WebWorkspaceRuntime,
} from "./web-runtime";
import { orderWebHosts, readWebServerOrder } from "./web-server-order";
import { readWebServerSelection, writeWebServerSelection } from "./web-server-selection";
import {
  clearWebWorkspaceCache,
  readWebWorkspaceCopy,
  type WebWorkspaceCopy,
  writeWebWorkspaceCopy,
} from "./web-workspace-cache";

interface WebConversation {
  page: ConversationPage | null;
  /** The originals that a host page says are deleted, by id. */
  missingReferences?: Record<string, true>;
  draft: string;
  attachments: AttachmentSummary[];
  loading: boolean;
  error?: string | null;
  /** The older pages were released; the next latest read takes the host's page and cursor. */
  trimmed?: boolean;
}

/** The messages that a conversation keeps when it is not open, as on the desktop. */
const LATEST_PAGE_SIZE = 50;

/**
 * Releases the older pages of a conversation that is not open. Only the open conversation gets new
 * messages, so the next latest read replaces the kept messages with the host page, and the older pages
 * load again from the host's cursor, with no gap.
 */
function trimToLatestPage(conversation: WebConversation): void {
  const page = conversation.page;
  if (!page) return;
  conversation.trimmed = true;
  if (page.messages.length <= LATEST_PAGE_SIZE) return;
  const kept = page.messages.slice(-LATEST_PAGE_SIZE);
  const removedById = new Map(page.messages.slice(0, -LATEST_PAGE_SIZE).map((message) => [message.id, message]));
  // A kept reply keeps the quote of an original that the trim removes, as a page from the host gives it.
  const references: Record<string, ConversationMessage> = {};
  for (const message of kept) {
    const originalId = message.replyToMessageId;
    const original = originalId ? (removedById.get(originalId) ?? page.references[originalId]) : undefined;
    if (originalId && original) references[originalId] = original;
  }
  page.messages = kept;
  page.references = references;
  page.pageInfo = { ...page.pageInfo, hasOlder: true };
}

interface WebWorkspaceState {
  hosts: RemoteTeamHost[];
  host: RemoteTeamHost | null;
  agents: ClientAgentSummary[];
  /** The host answered an agent list. Until then, an empty `agents` does not mean the host has none. */
  agentsLoaded: boolean;
  selectedId: string | null;
  conversations: Record<string, WebConversation>;
  /** The queues read from the host, by agent. Each agent's queue is read on connect and on each change. */
  queues: Record<string, QueueSnapshot>;
  approvals: Array<AgentApproval | AgentRuntimeApproval>;
  prompts: Array<Extract<AgentEvent, { type: "prompt" }>>;
  /** The requests of teammates that work for other agents, with the agents whose chats show them. */
  inputEscalations: AgentInputEscalation[];
  /** The host's whole list of requests that wait for the user, or null when the host sends none. */
  attentionItems: AgentAttentionItem[] | null;
  /** The latest progress detail of each agent's running turn. */
  progress: Record<string, { turnId: string; detail: string }>;
  /** The unread messages of each agent chat, from the host's read cursors. A missing agent has none. */
  unreadCounts: Record<string, number>;
  /** The agents that finished a reply while this page had no focus. A new turn or the user's look clears it. */
  recentReplies: Record<string, boolean>;
  /** The failed turn of each agent, from the host's runtime snapshot and the end of a turn. */
  failedTurns: Record<string, string>;
  takeovers: BrowserTakeoverRequest[];
  browserTabs: BrowserTab[];
  activeBrowserTabId: string | null;
  browserControlState: BrowserControlState;
  /** Who is on the connected host. Null until the host answers. */
  presence: TeamPresenceSnapshot | null;
  capabilities: string[];
  status: "connecting" | "online" | "offline";
  /**
   * The opened host is a hosted server that the account service stopped for no use (`sleeping`), or that
   * starts after the user's input (`waking`). Cleared when it is online again.
   */
  hostedSleep: HostedServerSleep | null;
  hostedIssue: HostedServerIssue | null;
  /** The step of a hosted start, while `hostedSleep` is `waking`. */
  hostedStart: HostedServerStart | null;
  /** The last connection failure, with its code. Shown while the workspace reconnects. */
  connectionError: UserErrorDetails | null;
  /** Signal holds the connection because the host is not online. */
  hostOffline: boolean;
  recovery: RemoteRecoveryStatus | null;
  workspaceLoaded: boolean;
  panelsFailed: boolean;
  panelsLoading: boolean;
  agentStatus: AgentStatus | null;
  models: ClientAgentModelOption[];
  /** The opened host said it restarts into an update (`host-update-v1`). Cleared when it is online again. */
  hostRestart: { state: "waiting" | "restarting"; version: string | null } | null;
  /** The state of each host that this tab has not opened, from its status connection. */
  hostStates: Record<string, WebHostState>;
  /** The last connection found that the host speaks no protocol this build speaks. */
  incompatibility: {
    hostId: string;
    code: WebHostIncompatibleError["code"];
    message: string;
    hostAppVersion: string;
    hostProtocol: { minimum: number; maximum: number };
  } | null;
  hostsLoaded: boolean;
  hostsLoading: boolean;
  hostsError: UserErrorDetails | null;
  revocationRevision: number;
  error: UserErrorDetails | null;
  busy: boolean;
  uploading: boolean;
  hiddenIds: string[];
  /** The team member this connection signs in as, once the host has answered. */
  memberId: string | null;
  duplicatingAgentIds: string[];
  sidebarLayout: SidebarLayoutSnapshot;
  /** The agents that a user hid on the host (`agent-hidden-v1`). Not the same as `hiddenIds`. */
  userHiddenAgents: HiddenAgent[];
  /**
   * The screen shows the local copy of the last session (`web-workspace-cache.ts`) while the
   * connection starts. Cleared when the host has answered.
   */
  cached: boolean;
}

/** The messages of the open chat that the copy keeps. */
const COPY_PAGE_MESSAGES = 30;

export type WebRuntimeFactory = (
  accountId: string,
  events: WebRuntimeEvents,
  accountFetch: typeof fetch,
) => WebWorkspaceRuntime;

/** The reader's text for a failure. A lost network or a request with no answer has words of its own. */
function webErrorDetails(error: unknown, fallback: string): UserErrorDetails {
  const network = webNetworkFailureMessage(error);
  return network ? { message: network, reference: null } : currentText().errorDetails(error, fallback);
}

/** Sets the unread count of one chat. A chat with nothing unread has no entry. */
function setUnread(draft: WebWorkspaceState, agentId: string, count: number): void {
  if (count > 0) draft.unreadCounts[agentId] = count;
  else delete draft.unreadCounts[agentId];
}

/** Events that change unread counts come in bursts. A read starts this long after the first. */
const READS_DELAY_MS = 1_000;
/** A page that was hidden for longer than this renews its connection path when it comes back. */
const BACKGROUND_REFRESH_MS = 10_000;
/**
 * A host that announced a restart into an update is away for about a minute. It gets one attempt in each
 * of these intervals (a flat wait, not the doubling wait of other outages) for as long as the restart
 * notice stays, which is `RESTART_NOTICE_MS` of the restart toast.
 */
const RESTART_RETRY_MIN_MS = 3_000;
const RESTART_RETRY_SPREAD_MS = 2_000;
const RESTART_RETRY_WINDOW_MS = 10 * 60_000;

export type WebWorkspace = ReturnType<typeof createWebWorkspace>;

export function createWebWorkspace(
  props: {
    accountId: string;
    accountFetch: typeof fetch;
    onSessionCheck: () => Promise<void>;
    /** Read when the workspace closes: true when its account session has ended. */
    accountSessionEnded?: () => boolean;
    createRuntime?: WebRuntimeFactory | undefined;
  },
  hooks: {
    /** A new agent status of the connected host, such as the end of a provider sign-in. */
    onStatus?: (status: AgentStatus) => void;
  } = {},
) {
  const [state, setState] = createStore<WebWorkspaceState>({
    hosts: [],
    host: null,
    agents: [],
    agentsLoaded: false,
    selectedId: null,
    conversations: {},
    queues: {},
    approvals: [],
    prompts: [],
    inputEscalations: [],
    attentionItems: null,
    progress: {},
    unreadCounts: {},
    recentReplies: {},
    failedTurns: {},
    takeovers: [],
    browserTabs: [],
    activeBrowserTabId: null,
    browserControlState: { sessions: [] },
    presence: null,
    capabilities: [],
    status: "offline",
    hostedSleep: null,
    hostedIssue: null,
    hostedStart: null,
    connectionError: null,
    hostOffline: false,
    recovery: null,
    workspaceLoaded: false,
    panelsFailed: false,
    panelsLoading: false,
    agentStatus: null,
    models: [],
    hostRestart: null,
    hostStates: {},
    incompatibility: null,
    hostsLoaded: false,
    hostsLoading: false,
    hostsError: null,
    revocationRevision: 0,
    error: null,
    busy: false,
    uploading: false,
    hiddenIds: [],
    memberId: null,
    duplicatingAgentIds: [],
    sidebarLayout: defaultSidebarLayout(),
    userHiddenAgents: [],
    cached: false,
  });
  // Every progress line of the newest turns, by turn, for the steps under the activity line.
  const [stepLines, setStepLines] = createSignal<TurnStepLines>({});
  let generation = 0;
  let selectedId: string | null = null;
  let hostId: string | null = null;
  /** Sends that wait for the opened host to be online again. Called when it is, when recovery suspends, or when the client closes. */
  let onlineWaiters: (() => void)[] = [];
  function wakeOnlineWaiters() {
    const waiters = onlineWaiters;
    onlineWaiters = [];
    for (const wake of waiters) wake();
  }
  function sendSuspended(): boolean {
    return recoveryBlocked || state.recovery?.phase === "suspended" || state.hostedIssue !== null;
  }
  /** Resolves when the opened host is online, recovery suspends, or the client closes. */
  function untilOnline(): Promise<void> {
    if (state.status === "online" || disposed || sendSuspended()) return Promise.resolve();
    return new Promise((resolve) => onlineWaiters.push(resolve));
  }
  let disposed = false;
  let running = false;
  let pendingReload = false;
  let reloadPromise: Promise<void> | null = null;
  let hostsRefreshPromise: Promise<void> | null = null;
  /**
   * The hosts this account left. The leave revokes this session and takes the host out of the list;
   * neither is an error. An id stays until a list without its host arrives.
   */
  const leftHostIds = new Set<string>();
  let acceptedInvite: { inviteUrl: string; host: RemoteTeamHost } | null = null;
  /** Set when a revoked session connects again by itself; cleared when the host is online. */
  let revokedReconnect = false;
  /** When the last full read of the open host ended. The events keep the state current after it. */
  let syncedAt = 0;
  /** The queue read in flight by agent. An event during a read asks for one more read. */
  const queueLoads = new Map<string, { generation: number; again: boolean }>();
  /** Counts queue snapshots from events by agent. A read that started before a newer snapshot is dropped. */
  const queueRevisions = new Map<string, number>();
  const readWrites = new Map<string, Promise<void>>();
  /** The unread read in flight, and the timer that waits to start the next one. */
  let readsLoad: { generation: number; again: boolean } | null = null;
  let readsTimer: ReturnType<typeof setTimeout> | undefined;
  /** The conversation reads in flight by agent, and the deltas that wait for them to finish. */
  const conversationReads = new Map<string, number>();
  const heldDeltas = new Map<string, Array<Extract<AgentEvent, { type: "conversation-delta" }>>>();
  /** The streamed deltas that wait for the next write, the timer of that write, and when the last one ran. */
  let pendingDeltas: Array<Extract<AgentEvent, { type: "conversation-delta" }>> = [];
  let deltaTimer: ReturnType<typeof setTimeout> | undefined;
  let deltaWrittenAt = 0;
  const hostEventListeners = new Set<(event: AgentEvent | TeamRealtimeEvent) => void>();
  let connectionPromise: { hostId: string; opened: boolean; generation: number; promise: Promise<void> } | null = null;
  let recoveryBlocked = false;
  /** When the opened host announced its restart, or null. Cleared with `state.hostRestart`. */
  let restartSince: number | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * True from the connection loss of the opened host until its workspace is loaded again. A store read
   * right after a write shows the old value, so the retry policy keeps its own copy.
   */
  let hostAway = false;
  /** The time the page was hidden, or null while it is visible. */
  let hiddenAt: number | null = null;
  /**
   * When the last event of the open chat arrived, and how many arrived. A silent running turn is
   * checked. Only the open chat counts: while other agents work, the host sends their events all the
   * time, and the events of this chat can still be missing.
   */
  let hostEventAt = Date.now();
  let hostEvents = 0;
  /**
   * The spaces of the open host: the local copy's until the host answers (`copySpaces`), then the
   * host's last answer (`hostSpaces`), which the next copy keeps.
   */
  const [copySpaces, setCopySpaces] = createSignal<WorkspaceSpaces | null>(null);
  let hostSpaces: WorkspaceSpaces | null = null;
  /** The same for the channel list of the sidebar. */
  const [copyChannels, setCopyChannels] = createSignal<ChannelSummary[] | null>(null);
  let hostChannels: ChannelSummary[] | null = null;
  function forgetSpaces(): void {
    hostSpaces = null;
    setCopySpaces(null);
    hostChannels = null;
    setCopyChannels(null);
  }
  /** How many runtime snapshots arrived. A requested snapshot that does not come shows a stalled event stream. */
  let runtimeSnapshots = 0;
  /** The silence after which the running turn is checked next. It grows while the host confirms the silence. */
  let turnSilenceMs = TURN_SILENCE_MS;
  /** The turn and revision that the last silent-turn checks replaced the connection for, and how often. */
  let stallReplaces = { key: "", count: 0 };
  let turnCheck: Promise<void> | null = null;
  /** The read of the host's state after a return from the background, or after a window focus. */
  let resyncPromise: Promise<void> | null = null;
  /** The agent ids that a host event named before the roster had them. See `readUnknownAgent`. */
  const unknownAgentReads = new Set<string>();
  /** The agents whose queue was not read at the last resync. Selecting one of them reads it. */
  const staleQueues = new Set<string>();
  let recovery = makeRecovery();
  function makeRecovery() {
    return createRemoteConnectionRecovery(
      async () => {
        const host = state.host;
        if (!host || document.hidden) return;
        await attemptConnection(host);
        if (state.status !== "online") throw new Error(currentText().t("webClient.notice.connecting"));
      },
      noteConnectionFailure,
      (status) => {
        if (!disposed) {
          setState((draft) => {
            draft.recovery = status;
          });
          if (status.phase === "suspended") wakeOnlineWaiters();
        }
      },
      // A hosted server that starts comes online soon, so the next attempt does not wait for the backoff.
      () => (state.hostedSleep === "waking" ? WAKE_RECONNECT_DELAY_MS : null),
      WEB_RETRY_COOLDOWN_MS,
    );
  }
  /**
   * Keeps a failed attempt that nothing else recorded. `connectWorkspace` and the connection updates
   * record their own failures; an error without a code adds nothing to them.
   */
  function noteConnectionFailure(error: unknown) {
    if (disposed || state.connectionError || !errorReference(error)) return;
    const text = currentText();
    setState((draft) => {
      draft.connectionError = text.errorDetails(
        error,
        text.t("server.connection.reconnecting", { name: draft.host?.name ?? "" }),
      );
    });
  }
  function recover() {
    if (disposed || !hostId || recoveryBlocked) return;
    // A host that restarts for an update comes back in a minute, so it is asked at a flat interval.
    if (hostAway && restartActive()) {
      scheduleRestartRetry(0);
      return;
    }
    recovery.offline();
    recovery.setActive(!document.hidden);
  }
  function restartActive(): boolean {
    return restartSince !== null && Date.now() - restartSince < RESTART_RETRY_WINDOW_MS;
  }
  function stopRestartRetry() {
    clearTimeout(restartTimer);
    restartTimer = undefined;
  }
  function scheduleRestartRetry(delay = RESTART_RETRY_MIN_MS + Math.random() * RESTART_RETRY_SPREAD_MS) {
    if (restartTimer !== undefined || disposed) return;
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      void retryRestartedHost();
    }, delay);
  }
  /** One attempt for a host that is restarting. A page in the background waits: `recover` runs on return. */
  async function retryRestartedHost() {
    const host = state.host;
    if (disposed || recoveryBlocked || !host || !hostAway || document.hidden) return;
    if (restartActive()) {
      try {
        await attemptConnection(host);
      } catch {
        // The next interval asks again.
      }
    }
    if (disposed || recoveryBlocked || !hostAway || hostId !== host.hostId) return;
    if (restartActive()) {
      scheduleRestartRetry();
      return;
    }
    // The host did not come back in time. It is offline as any other host, with the usual recovery.
    restartSince = null;
    setState((draft) => {
      draft.hostRestart = null;
    });
    recover();
  }
  const hostLifecycle = createWebHostLifecycle({
    accountFetch: props.accountFetch,
    hostId: () => hostId,
    disposed: () => disposed,
    status: () => state.status,
    hostedSleep: () => state.hostedSleep,
    setHostedSleep,
    setIssue: (issue) => {
      setState((draft) => {
        draft.hostedIssue = issue;
      });
      if (issue !== null) wakeOnlineWaiters();
    },
    setStart: (start) =>
      setState((draft) => {
        draft.hostedStart = start;
      }),
    suspend: () => {
      recoveryBlocked = true;
      recovery.suspend();
      wakeOnlineWaiters();
    },
    recover: () => {
      recoveryBlocked = false;
      recovery.refresh();
      recover();
    },
  });
  const hostNoticeListeners = new Set<(hostId: string, event: WebHostNotice, agents: ClientAgentSummary[]) => void>();
  const runtime = (props.createRuntime ?? createWebWorkspaceRuntime)(
    props.accountId,
    {
      accountChanged: props.onSessionCheck,
      accessDenied(id, error) {
        if (!disposed && id === hostId) blockAccess(error);
      },
      hostNotice(id, event, agents) {
        if (disposed) return;
        for (const listener of hostNoticeListeners) listener(id, event, agents);
      },
      hostState(id, hostState) {
        if (!disposed)
          setState((draft) => {
            draft.hostStates[id] = hostState;
          });
      },
      hostSessionRevoked: () => void retryHosts(),
      connection(update) {
        if (disposed || update.hostId !== hostId) return;
        if (recoveryBlocked && update.state === "offline" && !update.code) return;
        // A host that announced a restart comes back by itself; a wake is only for a stopped server.
        // Signal holds a `hostOffline` attempt, so it can wake a sleeping server but needs no retry.
        const unavailable =
          (update.state === "offline" || update.hostOffline === true) && !update.code && !restartActive();
        if (update.state !== "online") hostAway = true;
        setState((draft) => {
          if (update.state !== "online") draft.status = update.state;
          if (update.state !== "online") syncedAt = 0;
          // A `connecting` update without `hostOffline`, such as a `rate_limited` reply, does not end the hold.
          if (update.hostOffline) draft.hostOffline = true;
          else if (update.state !== "connecting") draft.hostOffline = false;
          const text = currentText();
          const reference = update.reference ?? null;
          // An update without a reason keeps the last failure on screen. A working connection clears it.
          if (update.state === "online") draft.connectionError = null;
          else if (update.message || reference) {
            const reconnecting = text.t("server.connection.reconnecting", { name: draft.host?.name ?? "" });
            draft.connectionError = {
              // Browser and peer text, such as a WebRTC exception, is not for the user.
              message:
                update.message && isSafeConnectionError(update.message)
                  ? text.errorMessage(update.message, reconnecting)
                  : reconnecting,
              reference,
            };
          }
          // The lifecycle shows the message of an unavailable host only when the host does not sleep or wake.
          // The text of a refusal or a broken frame is not for the user; its code says which it was.
          if (update.code)
            draft.connectionError = {
              message: text.t(
                update.code === "session_revoked"
                  ? "webClient.error.accessEnded"
                  : "server.compatibility.unsafeDataDescription",
              ),
              reference,
            };
          if (update.state !== "online") {
            // The approvals, prompts and browser takeovers stay: the host's snapshot replaces them when
            // it is back, so a short loss does not make a pending request disappear and come again.
            draft.progress = {};
            draft.browserControlState = { sessions: [] };
            draft.duplicatingAgentIds = [];
          }
        });
        if (update.state === "offline") generation += 1;
        // A connect attempt that lost its connection fails. Its reads must not wait for a reconnect that
        // only the next attempt can make.
        if (update.state === "offline" && connectionPromise) runtime.abandonReconnectWaits?.();
        if (update.code) {
          hostLifecycle.endSleep();
          recoveryBlocked = true;
          recovery.suspend();
          wakeOnlineWaiters();
        }
        if (update.code === "session_revoked") {
          clearRevokedWorkspace();
          const revokedHostId = hostId;
          const revokedGeneration = generation;
          const revokedConnection = connectionPromise?.promise;
          void props
            .onSessionCheck()
            .then(() => refreshHosts())
            .then(async () => {
              await revokedConnection?.catch(() => undefined);
              // A member or role change anywhere on the host revokes every session, this one
              // too. The directory still lists the host, so this account can connect again.
              // Try once: a second revocation before the host is online waits for Reconnect.
              // The directory copy has the new role; `state.host` keeps the role of the last connect.
              const host = state.hosts.find((listed) => listed.hostId === revokedHostId);
              if (disposed || revokedReconnect || hostId !== revokedHostId || generation !== revokedGeneration || !host)
                return;
              revokedReconnect = true;
              return connect({ ...host });
            })
            .catch(report);
          return;
        }
        const connectingThisHost = connectionPromise?.hostId === update.hostId;
        if (unavailable) {
          // The next attempt starts now. The account service's answer about a hosted server comes beside
          // it: it took a round trip to the account service, often more than a second from a phone, before
          // each reconnect. A sleeping or ended server suspends the recovery when the answer comes, and a
          // server that starts sets the shorter wait of the next attempts.
          if (update.state === "offline" && !update.hostOffline && !connectingThisHost) recover();
          void hostLifecycle.hostUnavailable(update.hostId, connectionPromise?.opened ?? false);
        } else if (restartSince !== null && update.state === "offline" && !connectingThisHost) recover();
        if (update.state === "online") hostEventAt = Date.now();
        if (update.state === "online" && update.resync && !connectionPromise) void readLostEvents();
      },
      event(id, event) {
        if (disposed || id !== hostId) return;
        const changed = changedConversation(event);
        // An agent that this tab has not read yet, such as a helper that another agent just made.
        const named = changed ?? ("agentId" in event && typeof event.agentId === "string" ? event.agentId : undefined);
        if (named !== undefined && event.type !== "agents-changed") readUnknownAgent(named);
        if (changed !== undefined && changed === selectedId) {
          hostEventAt = Date.now();
          hostEvents += 1;
          turnSilenceMs = TURN_SILENCE_MS;
        }
        for (const listener of hostEventListeners) listener(event);
        if (event.type === "team-presence")
          setState((draft) => {
            draft.presence = event.snapshot;
          });
        if (event.type === "host-restart") {
          restartSince = event.state === "none" ? null : (restartSince ?? Date.now());
          if (event.state === "none") stopRestartRetry();
          setState((draft) => {
            draft.hostRestart = event.state === "none" ? null : { state: event.state, version: event.version };
          });
        }
        if (event.type === "status") hooks.onStatus?.(event.status);
        if (event.type === "runtime-snapshot") {
          runtimeSnapshots += 1;
          const { attentionComplete } = event.snapshot;
          setState((draft) => {
            draft.approvals = reconcilePendingRequests(
              draft.approvals,
              event.snapshot.pendingApprovals,
              attentionComplete,
            );
            draft.prompts = reconcilePendingRequests(
              draft.prompts,
              event.snapshot.pendingPrompts.map((prompt) => ({ ...prompt, type: "prompt" as const })),
              attentionComplete,
            );
            draft.takeovers = reconcilePendingRequests(
              draft.takeovers,
              event.snapshot.pendingBrowserTakeovers,
              attentionComplete,
            );
            draft.failedTurns = Object.fromEntries(
              event.snapshot.failedTurns.map((turn) => [turn.agentId, turn.turnId]),
            );
          });
        } else if (event.type === "agent-input-escalations-changed") {
          setState((draft) => {
            draft.inputEscalations = event.escalations;
          });
        } else if (event.type === "agent-attention-changed") {
          setState((draft) => {
            draft.attentionItems = event.items;
          });
        } else if (event.type === "prompt") {
          setState((draft) => {
            draft.prompts = [
              ...draft.prompts.filter((item) => item.agentId !== event.agentId || item.requestId !== event.requestId),
              event,
            ];
          });
        } else if (event.type === "approval") {
          setState((draft) => {
            draft.approvals = [
              ...draft.approvals.filter(
                (item) => item.agentId !== event.approval.agentId || item.requestId !== event.approval.requestId,
              ),
              event.approval,
            ];
          });
        } else if (event.type === "agent-input-resolved") {
          // Two provider processes can use the same request id, so the agent names the request too.
          const other = (item: { requestId: string | number; agentId: string }) =>
            item.agentId !== event.agentId || String(item.requestId) !== String(event.requestId);
          setState((draft) => {
            draft.approvals = draft.approvals.filter(other);
            draft.prompts = draft.prompts.filter(other);
          });
        } else if (event.type === "turn-progress") {
          setState((draft) => {
            draft.progress[event.agentId] = { turnId: event.turnId, detail: cleanAgentMessageText(event.detail) };
          });
          setStepLines((current) => appendTurnStepLine(current, event.turnId, cleanAgentMessageText(event.detail)));
        } else if (event.type === "turn-started") {
          setState((draft) => {
            delete draft.progress[event.agentId];
            delete draft.recentReplies[event.agentId];
            delete draft.failedTurns[event.agentId];
          });
        } else if (event.type === "conversation-delta") {
          applyDelta(event);
        } else if (event.type === "turn-completed") {
          setState((draft) => {
            if (draft.progress[event.agentId]?.turnId === event.turnId) delete draft.progress[event.agentId];
            if (event.status === "failed") draft.failedTurns[event.agentId] = event.turnId;
            else delete draft.failedTurns[event.agentId];
            // As on desktop, a reply that ends while the page has focus is already seen, and the agent's
            // own activity is no reply to the owner.
            if (event.status === "completed" && !event.agentTalk && !document.hasFocus())
              draft.recentReplies[event.agentId] = true;
            draft.prompts = draft.prompts.filter(
              (item) =>
                item.agentId !== event.agentId || item.threadId !== event.threadId || item.turnId !== event.turnId,
            );
            draft.approvals = draft.approvals.filter(
              (item) =>
                item.agentId !== event.agentId || item.threadId !== event.threadId || item.turnId !== event.turnId,
            );
          });
        }
        // The open chat reads its own state with each page. Another chat only has the host's cursors.
        if (
          (event.type === "turn-completed" || event.type === "conversation-invalidated") &&
          event.agentId !== selectedId
        )
          scheduleReads();
        if (event.type === "conversation" && event.snapshot.agentId !== selectedId) scheduleReads();
        if (event.type === "conversation-page" && event.page.agentId !== selectedId) scheduleReads();
        if (event.type === "browser-takeover-requested")
          setState((draft) => {
            draft.takeovers = [
              ...draft.takeovers.filter(
                (item) => item.agentId !== event.request.agentId || item.requestId !== event.request.requestId,
              ),
              event.request,
            ];
          });
        if (event.type === "browser-takeover-resolved")
          setState((draft) => {
            draft.takeovers = draft.takeovers.filter(
              (item) => item.agentId !== event.agentId || String(item.requestId) !== String(event.requestId),
            );
          });
        // The frozen tab event has no field for a person's control or the history state;
        // `browser-user-control-changed` and `browser-page-state-changed` send them, and a tab keeps
        // its values until the next list.
        if (event.type === "browser-changed")
          setState((draft) => {
            const previous = new Map(draft.browserTabs.map((tab) => [tab.id, tab]));
            draft.browserTabs = event.tabs.map((tab) => {
              const kept = previous.get(tab.id);
              return {
                ...tab,
                ...(kept?.userControl ? { userControl: true as const } : {}),
                ...(kept?.canGoBack === undefined ? {} : { canGoBack: kept.canGoBack }),
                ...(kept?.canGoForward === undefined ? {} : { canGoForward: kept.canGoForward }),
              };
            });
            draft.activeBrowserTabId = event.activeTabId;
          });
        if (event.type === "browser-page-state-changed")
          setState((draft) => {
            const states = new Map(event.tabs.map(({ tabId, ...state }) => [tabId, state]));
            draft.browserTabs = draft.browserTabs.map(({ canGoBack: _back, canGoForward: _forward, ...tab }) => ({
              ...tab,
              ...states.get(tab.id),
            }));
          });
        if (event.type === "browser-user-control-changed")
          setState((draft) => {
            const held = new Set(event.tabIds);
            draft.browserTabs = draft.browserTabs.map(({ userControl: _, ...tab }) =>
              held.has(tab.id) ? { ...tab, userControl: true } : tab,
            );
          });
        if (event.type === "browser-control-changed")
          setState((draft) => {
            draft.browserControlState = event.state;
          });
        if (event.type === "agents-changed") {
          reconcileAgents(event.agents);
          loadQueues(event.agents.filter((agent) => !state.queues[agent.id]).map((agent) => agent.id));
        }
        if (event.type === "queue-changed") {
          const { snapshot } = event;
          queueRevisions.set(snapshot.agentId, (queueRevisions.get(snapshot.agentId) ?? 0) + 1);
          staleQueues.delete(snapshot.agentId);
          setState((draft) => {
            draft.queues[snapshot.agentId] = snapshot;
          });
        }
        if (event.type === "queue-invalidated" && state.agents.some((agent) => agent.id === event.agentId))
          void loadQueue(event.agentId);
        if (event.type === "sidebar-layout-changed")
          setState((draft) => {
            if (event.layout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = event.layout;
          });
        if (event.type === "hidden-agents-changed")
          setState((draft) => {
            draft.userHiddenAgents = event.agents;
          });
        // A read loads only the open conversation, so the events of other agents do not start one.
        if (changed !== undefined && changed === selectedId) refreshForEvent();
      },
    },
    props.accountFetch,
  );
  const preferences = createSidebarPreferences({
    scope: () => (state.host ? `${props.accountId}:${state.host.hostId}` : ""),
  });
  // The other tabs show the opened host with the state this tab has for it.
  createEffect(
    () => ({ id: state.host?.hostId, status: state.status }),
    ({ id, status }) => {
      if (id) runtime.hosts?.reportSelected(id, status);
    },
  );
  // A hosted server keeps running while this tab is visible and has focus (`focus-use-v1`).
  const [duplicatingSectionIds, setDuplicatingSectionIds] = createSignal<ReadonlySet<string>>(new Set());
  const [pageFocused, setPageFocused] = createSignal(!document.hidden && document.hasFocus());
  const focusUse = createFocusUsePing(() => void runtime.focusUse().catch(() => undefined));
  createEffect(
    () =>
      pageFocused() && state.status === "online" && state.capabilities.includes(FOCUS_USE_CAPABILITY)
        ? (state.host?.hostId ?? null)
        : null,
    (id) => focusUse.setTarget(id),
  );
  const serverOrder = readWebServerOrder(props.accountId);
  // Until the server list answers, the host that the local copy connects to is the list: the screen
  // and the capabilities of that host do not wait for the account service.
  const orderedHosts = createMemo(() => {
    const hosts = orderWebHosts(state.hosts, serverOrder);
    const open = state.host;
    return open && !state.hostsLoaded && !hosts.some((host) => host.hostId === open.hostId) ? [open, ...hosts] : hosts;
  });
  const profiles = createMemo(() => state.agents.map(toAgentProfile));
  // Every face of an agent, also one drawn from its seed alone, wears its name's hat and its own choice.
  createEffect(profiles, (list) => registerAgentFaces(list));
  const selected = createMemo(() => profiles().find((agent) => agent.id === state.selectedId));
  const conversation = createMemo(() => (state.selectedId ? state.conversations[state.selectedId] : undefined));

  function report(error: unknown) {
    if (!disposed)
      setState((draft) => {
        draft.error = webErrorDetails(error, currentText().t("webClient.error.requestFailed"));
      });
  }
  /**
   * `report` for a refresh that nobody asked for, such as on a window focus. A lost network, a late
   * answer or a dropped connection is not shown: the connection status and its recovery own those,
   * and the next focus reads again. Any other failure is shown.
   */
  function reportBackground(error: unknown) {
    if (!transientFailure(error)) report(error);
  }
  async function run(action: () => Promise<void>) {
    if (running) return;
    running = true;
    const current = generation;
    setState((draft) => {
      draft.busy = true;
      draft.error = null;
    });
    try {
      await action();
    } catch (error) {
      if (current === generation) report(error);
    } finally {
      running = false;
      if (!disposed)
        setState((draft) => {
          draft.busy = false;
        });
    }
  }
  async function readSidebarLayout(
    capabilities: readonly string[],
    agentIds: readonly string[] = [],
  ): Promise<SidebarLayoutSnapshot> {
    const read = runtime.getSidebarLayout;
    if (!capabilities.includes("sidebar-layout") || !read)
      return { ...defaultSidebarLayout(), agentOrder: [...agentIds] };
    return read();
  }
  /** A host without `agent-hidden-v1` has no hidden agents. */
  async function readUserHiddenAgents(capabilities: readonly string[]): Promise<HiddenAgent[]> {
    const read = runtime.listHiddenAgents;
    if (!capabilities.includes(AGENT_HIDDEN_CAPABILITY) || !read) return [];
    return (await read()).agents;
  }
  /**
   * Reads the roster again when a host event names an agent that the roster does not have, so the
   * agent shows with its name and face and not as "Agent". Each id is read for once: an agent that
   * stays unknown after the read is gone, and its late events start no second read.
   */
  function readUnknownAgent(agentId: string): void {
    if (!state.agentsLoaded || state.status !== "online" || unknownAgentReads.has(agentId)) return;
    if (state.agents.some((agent) => agent.id === agentId)) return;
    unknownAgentReads.add(agentId);
    void resync();
  }
  /**
   * Puts the agent that the host answered a change with in the roster at once, so every view shows
   * the change before the roster event comes. The event then brings the same agent.
   */
  function applySavedAgent(agent: ClientAgentSummary | null, current: number): void {
    if (!agent || disposed || current !== generation) return;
    setState((draft) => {
      const index = draft.agents.findIndex((item) => item.id === agent.id);
      if (index >= 0) draft.agents[index] = agent;
    });
  }
  function reconcileAgents(agents: ClientAgentSummary[]): void {
    const ids = new Set(agents.map((agent) => agent.id));
    const nextSelected = selectedId && ids.has(selectedId) ? selectedId : null;
    selectedId = nextSelected;
    setState((draft) => {
      const removed = draft.agents.filter((agent) => !ids.has(agent.id)).map((agent) => agent.id);
      draft.agents = agents;
      draft.agentsLoaded = true;
      draft.hiddenIds = draft.hiddenIds.filter((id) => ids.has(id));
      draft.duplicatingAgentIds = draft.duplicatingAgentIds.filter((id) => ids.has(id));
      for (const id of removed) {
        delete draft.conversations[id];
        delete draft.queues[id];
        delete draft.progress[id];
        delete draft.unreadCounts[id];
        delete draft.recentReplies[id];
        delete draft.failedTurns[id];
      }
      if (nextSelected === null) draft.selectedId = null;
      // The layout also orders channels, so only the agents that left may be dropped from it.
      const gone = new Set(removed);
      draft.sidebarLayout = {
        ...draft.sidebarLayout,
        agentOrder: draft.sidebarLayout.agentOrder.filter((id) => !gone.has(id)),
        agentAssignments: Object.fromEntries(
          Object.entries(draft.sidebarLayout.agentAssignments).filter(([id]) => !gone.has(id)),
        ),
      };
    });
  }
  function refreshHosts(): Promise<void> {
    if (hostsRefreshPromise) return hostsRefreshPromise;
    const refreshGeneration = generation;
    const refreshHostId = hostId;
    const promise = (async () => {
      if (disposed) return;
      setState((draft) => {
        draft.hostsLoading = true;
        draft.hostsError = null;
      });
      try {
        const hosts = await runtime.listHosts();
        if (disposed) return;
        const activeGeneration = refreshGeneration === generation && refreshHostId === hostId;
        if (!activeGeneration) {
          // A connect or a lost connection came while the list travelled. The list is still the
          // account's: keep it, so the screen does not wait for the next focus to know the server.
          // Whether the open server left is for the next read to say.
          if (hostId === null || hosts.some((host) => host.hostId === hostId)) {
            setState((draft) => {
              draft.hosts = hosts;
              draft.hostsLoaded = true;
              draft.hostsError = null;
            });
            runtime.hosts?.setHosts(hosts);
          }
          return;
        }
        if (refreshHostId && !hosts.some((host) => host.hostId === refreshHostId)) {
          clearWebWorkspaceCache(props.accountId);
          forgetSpaces();
          generation += 1;
          hostId = null;
          recovery.dispose();
          recovery = makeRecovery();
          hostLifecycle.endSleep();
          selectedId = null;
          restartSince = null;
          hostAway = false;
          stopRestartRetry();
          staleQueues.clear();
          setState((draft) => {
            draft.host = null;
            draft.workspaceLoaded = false;
            draft.cached = false;
            draft.memberId = null;
            draft.selectedId = null;
            draft.agents = [];
            draft.agentsLoaded = false;
            draft.conversations = {};
            draft.queues = {};
            draft.approvals = [];
            draft.prompts = [];
            draft.inputEscalations = [];
            draft.attentionItems = null;
            draft.progress = {};
            draft.unreadCounts = {};
            draft.recentReplies = {};
            draft.failedTurns = {};
            setStepLines({});
            draft.takeovers = [];
            draft.browserTabs = [];
            draft.activeBrowserTabId = null;
            draft.browserControlState = { sessions: [] };
            draft.sidebarLayout = defaultSidebarLayout();
            draft.userHiddenAgents = [];
            draft.duplicatingAgentIds = [];
            draft.capabilities = [];
            draft.hostRestart = null;
            draft.status = "offline";
            draft.error = leftHostIds.has(refreshHostId)
              ? null
              : { message: currentText().t("webClient.error.accessEnded"), reference: null };
          });
          // First, so the host that left does not get a status connection when it stops being open.
          runtime.hosts?.setHosts(hosts);
          await runtime.disconnect().catch(() => undefined);
        }
        const connected = hosts.find((host) => host.hostId === hostId);
        setState((draft) => {
          // The connected host is a copy from `connect`. An admin can rename it while connected.
          if (connected && draft.host?.hostId === connected.hostId) {
            draft.host.name = connected.name;
            draft.host.logoKey = connected.logoKey;
          }
          draft.hosts = hosts;
          draft.hostsLoaded = true;
          draft.hostsError = null;
        });
        for (const left of leftHostIds) if (!hosts.some((host) => host.hostId === left)) leftHostIds.delete(left);
        if (!hostId) {
          const savedHostId = readWebServerSelection(props.accountId);
          const visibleHosts = hosts.filter((host) => host.hidden !== true);
          const pool = visibleHosts.length > 0 ? visibleHosts : hosts;
          const initialHost = pool.find((host) => host.hostId === savedHostId) ?? orderWebHosts(pool, serverOrder)[0];
          if (initialHost) await connect(initialHost);
        }
        // After the opened host, so it takes its Signal connection before the status connections.
        if (!disposed) runtime.hosts?.setHosts(hosts);
      } catch (error) {
        if (!disposed) {
          const failure = webErrorDetails(error, currentText().t("webClient.error.hostsFailed"));
          setState((draft) => {
            draft.hostsError = failure;
          });
        }
        throw error;
      } finally {
        if (!disposed)
          setState((draft) => {
            draft.hostsLoading = false;
          });
      }
    })();
    hostsRefreshPromise = promise;
    void promise.then(
      () => {
        if (hostsRefreshPromise === promise) hostsRefreshPromise = null;
      },
      () => {
        if (hostsRefreshPromise === promise) hostsRefreshPromise = null;
      },
    );
    return promise;
  }
  /**
   * Leaves a joined host. The host leaves the list as it does when access ends, but without an error.
   * Resolves when the membership is gone. The list read follows it, so a failed read or the connect
   * to the next host is not a failed leave.
   */
  async function leaveHost(host: RemoteTeamHost): Promise<void> {
    await departHost(host, () => runtime.leaveHost(host.hostId, host.membershipId));
  }
  async function removeOwnedHost(host: RemoteTeamHost): Promise<void> {
    const remove = runtime.removeOwnedHost;
    if (!remove) throw new Error(currentText().t("server.settings.actionFailed"));
    await departHost(host, () => remove(host.hostId));
  }
  async function setHostHidden(host: RemoteTeamHost, hidden: boolean): Promise<void> {
    const change = runtime.setHostHidden;
    if (!change) throw new Error(currentText().t("server.settings.actionFailed"));
    await change(host.hostId, hidden);
    setState((draft) => {
      const listed = draft.hosts.find((candidate) => candidate.hostId === host.hostId);
      if (!listed) return;
      if (hidden) listed.hidden = true;
      else delete listed.hidden;
    });
    runtime.hosts?.setHosts(state.hosts);
    void (hostsRefreshPromise ?? Promise.resolve()).catch(() => undefined).then(retryHosts);
  }
  async function departHost(host: RemoteTeamHost, operation: () => Promise<void>): Promise<void> {
    // Before the request: the host revokes this session before the request answers.
    leftHostIds.add(host.hostId);
    try {
      await operation();
    } catch (error) {
      leftHostIds.delete(host.hostId);
      throw error;
    }
    // A read that started before the leave can still list the host, so this read starts after it.
    void (hostsRefreshPromise ?? Promise.resolve()).catch(() => undefined).then(retryHosts);
  }
  function retryHosts(): Promise<void> {
    return refreshHosts().catch(() => undefined);
  }
  function setHostedSleep(hostedSleep: HostedServerSleep | null): void {
    if (state.hostedSleep !== hostedSleep)
      setState((draft) => {
        draft.hostedSleep = hostedSleep;
      });
  }
  function clearRevokedWorkspace(): void {
    clearWebWorkspaceCache(props.accountId);
    forgetSpaces();
    // A revoked session must not leave private conversations visible while the directory
    // decides whether this membership still exists. Keep the host shell for a possible
    // authorized reconnect, but invalidate every private read and pending action now.
    generation += 1;
    selectedId = null;
    setState((draft) => {
      draft.revocationRevision += 1;
      draft.workspaceLoaded = false;
      draft.cached = false;
      draft.agents = [];
      draft.agentsLoaded = false;
      draft.conversations = {};
      draft.queues = {};
      draft.selectedId = null;
      draft.approvals = [];
      draft.prompts = [];
      draft.inputEscalations = [];
      draft.attentionItems = null;
      draft.progress = {};
      draft.unreadCounts = {};
      draft.recentReplies = {};
      draft.failedTurns = {};
      setStepLines({});
      draft.takeovers = [];
      draft.browserTabs = [];
      draft.activeBrowserTabId = null;
      draft.browserControlState = { sessions: [] };
      draft.sidebarLayout = defaultSidebarLayout();
      draft.userHiddenAgents = [];
      draft.capabilities = [];
      draft.presence = null;
      draft.duplicatingAgentIds = [];
    });
  }
  function blockAccess(error: unknown): boolean {
    if (
      !(error instanceof WebHostConnectionError) ||
      (error.code !== "authentication_required" && error.code !== "access_ended")
    )
      return false;
    clearRevokedWorkspace();
    hostLifecycle.endSleep();
    recoveryBlocked = true;
    recovery.suspend();
    wakeOnlineWaiters();
    const failure = { message: error.message, reference: errorReference(error) };
    setState((draft) => {
      draft.status = "offline";
      draft.connectionError = failure;
    });
    return true;
  }
  async function reconnect(): Promise<void> {
    const host = state.hosts.find((listed) => listed.hostId === hostId) ?? state.host;
    if (!host || connectionPromise) return;
    if (state.hostedSleep === "sleeping" || state.hostedIssue) await hostLifecycle.retry();
    else {
      await props.onSessionCheck();
      recoveryBlocked = false;
      await connect(host);
    }
  }
  async function joinInvite(inviteUrl: string): Promise<void> {
    const normalizedInviteUrl = inviteUrl.trim();
    if (!normalizedInviteUrl) throw new Error(currentText().t("webClient.error.enterInvitation"));
    const cached = acceptedInvite?.inviteUrl === normalizedInviteUrl ? acceptedInvite : null;
    const host = cached?.host ?? (await runtime.acceptInvite(normalizedInviteUrl));
    acceptedInvite = { inviteUrl: normalizedInviteUrl, host };
    const hadHostSelection = hostId !== null;
    await refreshHosts();
    if (state.host?.hostId !== host.hostId || (state.status !== "online" && hadHostSelection)) await connect(host);
    if (state.status !== "online" || state.host?.hostId !== host.hostId)
      throw new Error(currentText().t("webClient.error.invitationOffline"));
    acceptedInvite = null;
  }
  async function connect(host: RemoteTeamHost) {
    recoveryBlocked = false;
    recovery.dispose();
    recovery = makeRecovery();
    if (!connectionPromise || connectionPromise.hostId !== host.hostId) hostLifecycle.endSleep();
    try {
      await attemptConnection(host, true);
    } catch (error) {
      if (!disposed && hostId === host.hostId) noteConnectionFailure(error);
    }
    if (
      !disposed &&
      hostId === host.hostId &&
      state.status !== "online" &&
      !recoveryBlocked &&
      state.recovery?.phase !== "suspended"
    )
      recover();
  }
  function attemptConnection(host: RemoteTeamHost, opened = false): Promise<void> {
    if (connectionPromise?.hostId === host.hostId && connectionPromise.generation === generation)
      return connectionPromise.promise;
    const current = ++generation;
    const promise = connectWorkspace(host, opened, current).finally(() => {
      if (connectionPromise?.promise === promise) connectionPromise = null;
    });
    connectionPromise = { hostId: host.hostId, opened, generation: current, promise };
    return promise;
  }
  function abandonSupersededConnect(): void {
    if (disposed || connectionPromise || state.status === "online") return;
    void runtime.disconnect().catch(() => undefined);
    if (state.status === "connecting")
      setState((draft) => {
        if (draft.status === "connecting") draft.status = "offline";
      });
  }
  async function connectWorkspace(host: RemoteTeamHost, opened: boolean, current: number) {
    const sameHost = hostId === host.hostId;
    // A hosted server that sleeps or wakes keeps the workspace visible, so each retry keeps its agents and the selection.
    const keepWorkspace = sameHost && state.workspaceLoaded;
    const previousSelected = sameHost ? selectedId : null;
    hostId = host.hostId;
    // The copy is of one server: another server's copy goes, and this one's is written when it is loaded.
    if (!sameHost) {
      wakeOnlineWaiters();
      clearWebWorkspaceCache(props.accountId);
      forgetSpaces();
    }
    writeWebServerSelection(props.accountId, host.hostId);
    if (!keepWorkspace) selectedId = null;
    if (!sameHost) {
      hostLifecycle.endSleep();
      restartSince = null;
      stopRestartRetry();
      staleQueues.clear();
    }
    setState((draft) => {
      // The same host keeps its object and takes the fields of the directory copy. A new object for each
      // attempt would look like a host change to everything that reads `state.host`.
      if (sameHost && draft.host?.hostId === host.hostId) {
        draft.host.name = host.name;
        draft.host.logoKey = host.logoKey;
        draft.host.devicePublicKey = host.devicePublicKey;
        draft.host.membershipId = host.membershipId;
        draft.host.role = host.role;
        if (host.memberLimit === undefined) delete draft.host.memberLimit;
        else draft.host.memberLimit = host.memberLimit;
      } else draft.host = host;
      draft.recovery = null;
      // A retry keeps the last failure on screen until it ends.
      if (!sameHost) draft.connectionError = null;
      if (!sameHost) draft.hostOffline = false;
      if (!sameHost) {
        draft.workspaceLoaded = false;
        draft.cached = false;
        draft.agentStatus = null;
        draft.models = [];
        // A restart that the previous host announced says nothing about this one. For the same host the
        // notice stays until the host is online again.
        draft.hostRestart = null;
        draft.approvals = [];
        draft.prompts = [];
        draft.takeovers = [];
        draft.inputEscalations = [];
        draft.attentionItems = null;
      }
      draft.status = "connecting";
      draft.memberId = sameHost ? draft.memberId : null;
      if (!keepWorkspace) {
        draft.agents = [];
        draft.agentsLoaded = false;
        draft.selectedId = null;
      }
      if (!sameHost) {
        draft.conversations = {};
        draft.queues = {};
        draft.unreadCounts = {};
        draft.recentReplies = {};
        draft.failedTurns = {};
        draft.hiddenIds = [];
      }
      // The approvals, prompts and browser takeovers of the same host stay until its snapshot
      // replaces them.
      draft.browserControlState = { sessions: [] };
      if (!keepWorkspace) {
        draft.progress = {};
        draft.browserTabs = [];
        draft.activeBrowserTabId = null;
        draft.sidebarLayout = defaultSidebarLayout();
        draft.userHiddenAgents = [];
        draft.duplicatingAgentIds = [];
        draft.capabilities = [];
        draft.presence = null;
      }
      draft.error = null;
      draft.incompatibility = null;
    });
    try {
      const capabilities = await runtime.connect(host);
      if (disposed || current !== generation) {
        abandonSupersededConnect();
        return;
      }
      // The chat that opens is read first: its request leaves before the roster's, so its answer is
      // not behind the roster (about 300 KB) on the ordered request channel. The background reads
      // (panels, queues, unread counts, presence) wait until the chat has its page.
      const opening = previousSelected ?? savedAgentId();
      const early = opening ? startEarlyRead(opening) : null;
      // With no saved chat the first one in sidebar order opens, so the layout is read with the roster.
      // A saved chat needs no layout, which keeps the chat opening in the same turn as the roster.
      const layoutRead = !opening && capabilities.includes("sidebar-layout") ? runtime.getSidebarLayout : undefined;
      const [agents, agentStatus, models, openingLayout] = await Promise.all([
        runtime.listAgents(),
        runtime.status(),
        runtime.models(),
        layoutRead ? layoutRead().catch(() => null) : Promise.resolve(null),
      ]).catch((error: unknown) => {
        early?.drop();
        throw error;
      });
      if (disposed || current !== generation) {
        early?.drop();
        abandonSupersededConnect();
        return;
      }
      revokedReconnect = false;
      hostLifecycle.endSleep();
      // Signal can bring a held attempt online after the lifecycle suspended recovery for a sleeping
      // or ended server, for example when another device wakes it.
      const unblocked = recoveryBlocked;
      if (unblocked) {
        recoveryBlocked = false;
        recovery.dispose();
        recovery = makeRecovery();
      }
      setState((draft) => {
        if (unblocked) draft.recovery = null;
        draft.capabilities = capabilities;
        draft.agents = agents;
        draft.agentsLoaded = true;
        draft.workspaceLoaded = true;
        draft.agentStatus = agentStatus;
        draft.models = models;
        draft.connectionError = null;
        draft.status = "online";
        draft.cached = false;
        // The host is back, so a restart that it announced is over.
        draft.hostRestart = null;
      });
      wakeOnlineWaiters();
      restartSince = null;
      stopRestartRetry();
      hostAway = false;
      syncedAt = Date.now();
      const agentIds = agents.map((agent) => agent.id);
      preferences.reconcileActiveServerPins(agentIds);
      const saved = savedAgentId();
      let layout = openingLayout;
      // A saved chat that the host no longer has needs the layout, which is read only for this case.
      if (
        !layout &&
        saved &&
        !agentIds.includes(saved) &&
        !(previousSelected && agentIds.includes(previousSelected)) &&
        capabilities.includes("sidebar-layout")
      ) {
        early?.drop();
        layout = await readSidebarLayout(capabilities, agentIds).catch(() => null);
        if (disposed || current !== generation) return;
      }
      const first =
        previousSelected && agentIds.includes(previousSelected)
          ? previousSelected
          : initialAgentId(agentIds, layout ?? { agentOrder: [] }, saved);
      const opened = first ? select(first, early?.id === first ? early : undefined) : Promise.resolve();
      early?.drop();
      // The unread counts, the member and presence are small, and views such as Unreads list what
      // they hold when they open, so they go now, after the open chat's request.
      loadReads();
      loadMember(current);
      // The reads that only fill the rest of the screen go after the open chat's page, so they do not
      // hold its answer on the ordered request channel. A chat that takes long does not hold them
      // for more than `BACKGROUND_READS_WAIT_MS`.
      let background: ReturnType<typeof setTimeout> | undefined;
      const startBackground = () => {
        clearTimeout(background);
        if (disposed || current !== generation || backgroundStarted === current) return;
        backgroundStarted = current;
        loadBackground(capabilities, agentIds, openingLayout);
      };
      background = setTimeout(startBackground, BACKGROUND_READS_WAIT_MS);
      void opened.finally(startBackground);
      await opened;
      if (!disposed && current === generation) saveCopy();
    } catch (error) {
      if (disposed || current !== generation) return;
      hostAway = true;
      setState((draft) => {
        draft.status = "offline";
        // The workspace shows an incompatible host in full, so it is not also reported as an error.
        if (error instanceof WebHostIncompatibleError)
          draft.incompatibility = {
            hostId: host.hostId,
            code: error.code,
            message: error.message,
            hostAppVersion: error.hostAppVersion,
            hostProtocol: { ...error.hostProtocol },
          };
      });
      if (blockAccess(error)) throw error;
      if (error instanceof WebHostIncompatibleError || error instanceof WebHostConnectionError) {
        hostLifecycle.endSleep();
        recoveryBlocked = true;
        recovery.suspend();
        wakeOnlineWaiters();
        const failure = { message: error.message, reference: errorReference(error) };
        setState((draft) => {
          draft.connectionError = failure;
        });
      } else {
        const text = currentText();
        const failure = text.errorDetails(error, text.t("server.connection.reconnecting", { name: host.name }));
        setState((draft) => {
          draft.connectionError = failure;
        });
        // Clear the failing attempt before awaiting host availability so a retry never joins it.
        if (connectionPromise?.generation === current) connectionPromise = null;
        // A host that restarts for an update is not asleep, so the account service is not asked about it.
        if (!restartActive()) await hostLifecycle.hostUnavailable(host.hostId, opened);
      }
      throw error;
    }
  }
  /** The generation whose background reads started, so a connect starts them once. */
  let backgroundStarted = -1;
  /**
   * Reads a chat's latest page before the roster answers, for the chat that a connect opens. Its
   * deltas wait from now on, as during any read of the chat. `drop` ends the hold; a `select` that
   * takes the page holds the chat with its own read first.
   */
  function startEarlyRead(id: string): EarlyConversationRead {
    conversationReads.set(id, (conversationReads.get(id) ?? 0) + 1);
    // The deltas of this chat are kept from now on, so the page and the deltas after it meet.
    const tookSelection = selectedId === null;
    if (tookSelection) selectedId = id;
    const page = runtime.conversation(id);
    // A failed early read is the select's to report; one that nobody takes is not an error.
    page.catch(() => undefined);
    let held = true;
    return {
      id,
      page,
      drop() {
        if (!held) return;
        held = false;
        if (tookSelection && selectedId === id && state.selectedId !== id) selectedId = state.selectedId;
        endConversationRead(id);
      },
    };
  }
  /**
   * The large reads that fill the rest of the screen after a connect: the panels (browser tabs,
   * layout, hidden agents) and every queue. They wait for the open chat's page.
   */
  function loadBackground(
    capabilities: readonly string[],
    agentIds: readonly string[],
    layout: SidebarLayoutSnapshot | null,
  ): void {
    void loadPanels([...capabilities], [...agentIds], 0, layout);
    loadAllQueues(agentIds);
  }
  /** The small reads of a connect that views list when they open: the member and presence. */
  function loadMember(current: number): void {
    void runtime
      .currentMemberId?.()
      .then((memberId) => {
        if (!disposed && current === generation)
          setState((draft) => {
            draft.memberId = memberId;
          });
      })
      .catch(() => undefined);
    // Presence only names people. A host that does not answer leaves the list empty.
    void runtime.admin?.team.getPresence().then(
      (presence) => {
        if (!disposed && current === generation && !state.presence)
          setState((draft) => {
            draft.presence = presence;
          });
      },
      () => undefined,
    );
  }
  /** Ends one read of a chat. After the last one, the deltas that waited for the reads apply. */
  function endConversationRead(id: string): void {
    const reads = (conversationReads.get(id) ?? 1) - 1;
    if (reads > 0) {
      conversationReads.set(id, reads);
      return;
    }
    conversationReads.delete(id);
    const held = heldDeltas.get(id) ?? [];
    heldDeltas.delete(id);
    for (const event of held) applyDelta(event);
  }
  /**
   * A read that the connection lost goes again after `PANELS_RETRY_MS`, then twice and four times that.
   * The peer checks its path after a late read and replaces a dead one, so the next read goes over the
   * new connection. Those losses show no notice while a read is still to come: the panels are already
   * on the screen, and a notice that goes away by itself only alarms. `attempt` counts the reads.
   */
  async function loadPanels(
    capabilities = state.capabilities,
    agentIds = state.agents.map((agent) => agent.id),
    attempt = 0,
    /** A layout this connect already read, so it is not read twice. */
    knownLayout: SidebarLayoutSnapshot | null = null,
  ) {
    const current = generation;
    const isCurrent = () => !disposed && current === generation;
    setState((draft) => {
      draft.panelsFailed = false;
      draft.panelsLoading = true;
    });
    let lost = false;
    const retries = attempt < PANELS_RETRIES;
    const failed = (error: unknown) => {
      const transient = transientFailure(error);
      if (transient) lost = true;
      if (isCurrent() && !(transient && retries))
        setState((draft) => {
          draft.panelsFailed = true;
        });
    };
    await Promise.all([
      (capabilities.includes("browser-control") ? runtime.browserTabs() : Promise.resolve([]))
        .then((browserTabs) => {
          if (!isCurrent()) return;
          setState((draft) => {
            draft.browserTabs = browserTabs;
            draft.activeBrowserTabId = browserTabs.some((tab) => tab.id === draft.activeBrowserTabId)
              ? draft.activeBrowserTabId
              : (browserTabs[0]?.id ?? null);
          });
        })
        .catch(failed),
      (knownLayout ? Promise.resolve(knownLayout) : readSidebarLayout(capabilities, agentIds))
        .then((layout) => {
          if (isCurrent())
            setState((draft) => {
              if (layout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = layout;
            });
        })
        .catch(failed),
      readUserHiddenAgents(capabilities)
        .then((agents) => {
          if (isCurrent())
            setState((draft) => {
              draft.userHiddenAgents = agents;
            });
        })
        .catch(failed),
    ]);
    if (isCurrent())
      setState((draft) => {
        draft.panelsLoading = false;
      });
    if (lost && retries && isCurrent())
      setTimeout(
        () => {
          // A reconnect in between reads the panels itself.
          if (isCurrent() && state.status === "online") void loadPanels(undefined, undefined, attempt + 1);
        },
        PANELS_RETRY_MS * 2 ** attempt,
      );
  }

  async function load(id: string, older = false, prefetched?: Promise<ConversationPage>) {
    const current = generation;
    const previous = state.conversations[id];
    // The cursor of a trimmed conversation is after a gap until a latest read gives the host's cursor.
    // When that read failed, the next older load reads the latest page again.
    if (older && previous?.trimmed) {
      if (!conversationReads.has(id)) await load(id);
      return;
    }
    const before = older ? (previous?.page?.pageInfo.olderCursor ?? undefined) : undefined;
    if (older && !before) return;
    conversationReads.set(id, (conversationReads.get(id) ?? 0) + 1);
    try {
      const page = await (prefetched ?? runtime.conversation(id, before));
      if (disposed || current !== generation) return;
      if (page.agentId !== id) throw new Error(currentText().t("webClient.error.otherConversation"));
      setState((draft) => {
        const item = draft.conversations[id];
        if (!item) return;
        const old = item.page?.threadId === page.threadId ? item.page : null;
        if (old && page.revision < old.revision) return;
        // A trim or a latest read during this older read moved the cursor, so this page is not next.
        if (older && (item.trimmed || old?.pageInfo.olderCursor !== before)) return;
        // A trimmed conversation can be behind the host by more than one page, so its kept messages go.
        const merge = older ? "older" : old && !item.trimmed ? "latest" : "replace";
        const resolvedRequests = new Set(
          page.messages.flatMap((message) =>
            message.questionPrompt?.resolution ? [String(message.questionPrompt.requestId)] : [],
          ),
        );
        draft.prompts = draft.prompts.filter(
          (prompt) =>
            prompt.agentId !== id ||
            prompt.threadId !== page.threadId ||
            !resolvedRequests.has(String(prompt.requestId)),
        );
        item.page = {
          ...page,
          messages: mergeConversationPage(old?.messages ?? [], page.messages, merge),
          references: merge === "replace" ? page.references : { ...old?.references, ...page.references },
          pageInfo: merge === "latest" ? (old?.pageInfo ?? page.pageInfo) : page.pageInfo,
          // An older page has the thread's current revision but not its newest messages. The loaded
          // newest messages keep their revision, so a delta held during this read still applies.
          revision: older && old ? old.revision : page.revision,
        };
        item.missingReferences = {
          ...(merge === "replace" ? {} : item.missingReferences),
          ...missingReplyOriginals(page),
        };
        // A conversation that closed during this read stays trimmed: it gets no new messages until it opens.
        if (!older && draft.selectedId === id) item.trimmed = false;
        item.loading = false;
        item.error = null;
        // An older page has the read state of the whole chat too, but only the latest page follows new messages.
        if (!older && page.readState) setUnread(draft, id, page.readState.unreadCount);
      });
    } catch (error) {
      if (!disposed && current === generation && !blockAccess(error))
        setState((draft) => {
          const item = draft.conversations[id];
          if (item) {
            item.loading = false;
            // The notice with Retry covers the chat, so it is only for a chat that has nothing to show.
            // A chat that shows its messages keeps them; the caller says why the read failed.
            if (!item.page) item.error = currentText().t("webClient.error.requestFailed");
          }
        });
      throw error;
    } finally {
      endConversationRead(id);
      if (!disposed && !conversationReads.has(id))
        setState((draft) => {
          const item = draft.conversations[id];
          if (item?.loading) item.loading = false;
        });
    }
  }
  /**
   * Appends streamed text to the selected conversation without a read. A delta that arrives during
   * a read waits for it: the page read may already hold the text, and its revision tells which
   * deltas are newer. A delta for another thread asks for a read.
   *
   * The deltas of a burst are written together, at most every `DELTA_WRITE_SPACING_MS`: each write
   * runs the chat's derived rows again, and a provider can send dozens of deltas a second. The first
   * delta after a pause is written at once.
   */
  function applyDelta(event: Extract<AgentEvent, { type: "conversation-delta" }>) {
    if (disposed || event.agentId !== selectedId) return;
    pendingDeltas.push(event);
    if (deltaTimer !== undefined) return;
    deltaTimer = setTimeout(writeDeltas, Math.max(0, deltaWrittenAt + DELTA_WRITE_SPACING_MS - Date.now()));
  }
  function writeDeltas() {
    deltaTimer = undefined;
    deltaWrittenAt = Date.now();
    const events = pendingDeltas;
    pendingDeltas = [];
    if (disposed) return;
    const ready: Array<Extract<AgentEvent, { type: "conversation-delta" }>> = [];
    for (const event of events) {
      if (event.agentId !== selectedId) continue;
      if (conversationReads.has(event.agentId)) {
        const held = heldDeltas.get(event.agentId);
        if (held) held.push(event);
        else heldDeltas.set(event.agentId, [event]);
      } else ready.push(event);
    }
    if (ready.length === 0) return;
    let otherThread = false;
    // The checks read the draft: a page that a read just wrote is not visible outside it until a flush.
    setState((draft) => {
      for (const event of ready) {
        const value = draft.conversations[event.agentId]?.page;
        if (!value) continue;
        if (value.threadId !== event.threadId) {
          otherThread = true;
          continue;
        }
        if (event.revision <= value.revision) continue;
        // The streamed message is at the end of the page.
        const message = value.messages.findLast((item) => item.id === event.messageId);
        if (message) {
          message.text += event.delta;
          message.status = "streaming";
        } else
          value.messages.push({
            id: event.messageId,
            turnId: event.turnId,
            author: "assistant",
            source: "assistant",
            text: event.delta,
            createdAt: event.createdAt,
            status: "streaming",
          });
        value.revision = event.revision;
        value.activeTurnId = event.turnId;
      }
    });
    if (otherThread) void refresh();
  }
  // Coalesce event bursts per agent, as `refresh` does for the conversation.
  /** Resolves when this read ends. A read that joins one in progress resolves at once. */
  function loadQueue(id: string): Promise<void> {
    const running = queueLoads.get(id);
    if (running?.generation === generation) {
      running.again = true;
      return Promise.resolve();
    }
    const load = { generation, again: true };
    queueLoads.set(id, load);
    return (async () => {
      try {
        while (load.again && !disposed && load.generation === generation) {
          load.again = false;
          const revision = queueRevisions.get(id) ?? 0;
          const queue = await runtime.queue(id);
          if (disposed || load.generation !== generation || (queueRevisions.get(id) ?? 0) !== revision) continue;
          staleQueues.delete(id);
          setState((draft) => {
            draft.queues[id] = queue;
          });
        }
      } catch (error) {
        // Nobody asked for this read; a lost connection is the status's to show.
        if (load.generation === generation) reportBackground(error);
      } finally {
        if (queueLoads.get(id) === load) queueLoads.delete(id);
      }
    })();
  }
  /**
   * Reads the queues of many agents a few at a time. A host with 90 agents got 90 requests at once on
   * each connect, and the read of the open chat waited behind them.
   */
  /**
   * Reads every agent's queue in one request (`agent-queues-v1`), as a connect and a resync need them.
   * A host without the route, or a failed read, reads each queue as before. A queue that changed while
   * the answer travelled keeps the newer state.
   */
  function loadAllQueues(ids: readonly string[]): void {
    const read = runtime.queues;
    if (!read || !state.capabilities.includes(AGENT_QUEUES_CAPABILITY) || ids.length < 2) {
      loadQueues(ids);
      return;
    }
    const current = generation;
    const revisions = new Map(ids.map((id) => [id, queueRevisions.get(id) ?? 0]));
    read().then(
      (queues) => {
        if (disposed || current !== generation) return;
        const fresh = queues.filter(
          (queue) =>
            revisions.has(queue.agentId) && (queueRevisions.get(queue.agentId) ?? 0) === revisions.get(queue.agentId),
        );
        setState((draft) => {
          for (const queue of fresh) draft.queues[queue.agentId] = queue;
        });
        for (const queue of fresh) staleQueues.delete(queue.agentId);
        const missing = ids.filter((id) => !queues.some((queue) => queue.agentId === id));
        if (missing.length) loadQueues(missing);
      },
      () => {
        if (!disposed && current === generation) loadQueues(ids);
      },
    );
  }
  function loadQueues(ids: readonly string[]): void {
    const waiting = [...ids];
    const current = generation;
    const next = (): Promise<void> => {
      const id = current === generation && !disposed ? waiting.shift() : undefined;
      return id === undefined ? Promise.resolve() : loadQueue(id).then(next);
    };
    for (let index = 0; index < QUEUE_READS_AT_ONCE; index += 1) void next();
  }
  /**
   * Reads the unread count of every agent chat. Reads coalesce as queue reads do. A host that does not
   * answer, such as an older one, leaves the badges as they are: they only help the user and block nothing.
   */
  function loadReads(): void {
    if (readsLoad?.generation === generation) {
      readsLoad.again = true;
      return;
    }
    const load = { generation, again: true };
    readsLoad = load;
    void (async () => {
      try {
        while (load.again && !disposed && load.generation === generation) {
          load.again = false;
          const reads = await runtime.conversationReads();
          if (disposed || load.generation !== generation) continue;
          setState((draft) => {
            draft.unreadCounts = Object.fromEntries(
              Object.entries(reads)
                .filter(([id, read]) => read.unreadCount > 0 && draft.agents.some((agent) => agent.id === id))
                .map(([id, read]) => [id, read.unreadCount]),
            );
          });
        }
      } catch {
        // See above.
      } finally {
        if (readsLoad === load) readsLoad = null;
      }
    })();
  }
  /** An event burst, such as a streamed reply, costs one read. */
  function scheduleReads(): void {
    if (readsTimer !== undefined || disposed) return;
    readsTimer = setTimeout(() => {
      readsTimer = undefined;
      if (!disposed) loadReads();
    }, READS_DELAY_MS);
  }
  /** Sends one queue change for the selected agent. The host then sends the new queue as an event. */
  /** Resolves when the host has answered. A failure is reported and does not reject. */
  function changeQueue(change: (agentId: string) => Promise<void>): Promise<void> {
    const id = selectedId;
    const current = generation;
    if (!id || state.status !== "online") return Promise.resolve();
    return change(id).catch((error) => {
      if (current === generation) report(error);
    });
  }
  /** The chat that this browser last opened on this host, while the host still has it. */
  function savedAgentId(): string | null {
    return hostId
      ? (readAgentSelection(AGENT_SELECTION_STORAGE_KEY)[webAgentSelectionKey(props.accountId, hostId)] ?? null)
      : null;
  }
  /** `early` is a read of this chat that a connect started before the roster answered. */
  async function select(id: string, early?: EarlyConversationRead) {
    const current = generation;
    if (selectedId !== id) hostEventAt = Date.now();
    selectedId = id;
    if (hostId) writeAgentSelection(AGENT_SELECTION_STORAGE_KEY, webAgentSelectionKey(props.accountId, hostId), id);
    // A resync after the background read only the queue of the opened chat. This one is read now.
    if (staleQueues.delete(id)) void loadQueue(id);
    // The host is offline while showing a loaded or cached workspace: keep loading false until reconnect reads this chat.
    const deferOffline = state.status !== "online" && (state.cached || state.workspaceLoaded);
    setState((draft) => {
      const previous = draft.selectedId;
      if (previous && previous !== id) {
        const closed = draft.conversations[previous];
        if (closed) trimToLatestPage(closed);
      }
      draft.selectedId = id;
      draft.conversations[id] ??= {
        page: null,
        draft: "",
        attachments: [],
        loading: !deferOffline,
      };
      draft.conversations[id].loading = !deferOffline;
      draft.conversations[id].error = null;
      delete draft.recentReplies[id];
    });
    if (deferOffline) return;
    try {
      await load(id, false, early?.page);
    } catch (error) {
      if (disposed || current !== generation) return;
      report(error);
    }
  }
  /**
   * Reads what the page may have missed: the agents, the layout, the unread counts and the opened chat. The
   * queue of the opened chat is read here; the other queues come with their events, or when their chat opens.
   * A read that is already running is shared.
   */
  /**
   * The connection stayed online, but the host or the peer says that events were lost (an event reset)
   * or that reads failed while the path recovered. Everything those events carry is read again: the
   * runtime snapshot (approvals, prompts, takeovers), the roster, every queue, the unread counts and
   * the open chat. A reconnect did the same reads with a "connecting" state between them, and on a
   * healthy peer it did not even ask for the snapshot. Only a failed read falls back to the reconnect.
   */
  let lostEventsRead: { again: boolean } | null = null;
  async function readLostEvents(): Promise<void> {
    if (lostEventsRead) {
      lostEventsRead.again = true;
      return;
    }
    const read = { again: true };
    lostEventsRead = read;
    try {
      while (read.again && !disposed) {
        read.again = false;
        await readLostEventsOnce();
      }
    } finally {
      lostEventsRead = null;
    }
  }
  async function readLostEventsOnce(): Promise<void> {
    if (state.status !== "online") {
      recover();
      return;
    }
    const current = generation;
    runtime.requestRuntimeSnapshot?.();
    try {
      const [agents, agentStatus, models] = await Promise.all([
        runtime.listAgents(),
        runtime.status(),
        runtime.models(),
      ]);
      if (disposed || current !== generation) return;
      reconcileAgents(agents);
      setState((draft) => {
        draft.agentStatus = agentStatus;
        draft.models = models;
      });
      syncedAt = Date.now();
      const agentIds = agents.map((agent) => agent.id);
      void loadPanels(state.capabilities, agentIds);
      staleQueues.clear();
      loadAllQueues(agentIds);
      loadReads();
      await refresh();
    } catch {
      if (!disposed && current === generation) recover();
    }
  }
  function resync(): Promise<void> {
    if (resyncPromise) return resyncPromise;
    const promise = readAgentsAgain().finally(() => {
      if (resyncPromise === promise) resyncPromise = null;
    });
    resyncPromise = promise;
    return promise;
  }
  async function readAgentsAgain() {
    const current = generation;
    // The open chat is read first, so its answer is not behind the roster on the request channel.
    const chat = selectedId ? refresh() : Promise.resolve();
    try {
      // A hide on another device can land while this tab is offline, and the event is then lost.
      const [{ agents, sidebarLayout }, userHiddenAgents] = await Promise.all([
        // The layout read needs the agent ids.
        runtime.listAgents().then(async (agents) => ({
          agents,
          sidebarLayout: await readSidebarLayout(
            state.capabilities,
            agents.map((agent) => agent.id),
          ),
        })),
        readUserHiddenAgents(state.capabilities),
      ]);
      if (disposed || current !== generation) return;
      syncedAt = Date.now();
      reconcileAgents(agents);
      setState((draft) => {
        if (sidebarLayout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = sidebarLayout;
        draft.userHiddenAgents = userHiddenAgents;
      });
      staleQueues.clear();
      for (const agent of agents) if (agent.id !== selectedId) staleQueues.add(agent.id);
      if (selectedId) void loadQueue(selectedId);
      loadReads();
      if (!selectedId) {
        const first = initialAgentId(
          agents.map((agent) => agent.id),
          sidebarLayout,
          savedAgentId(),
        );
        if (first) await select(first);
      }
      await chat;
    } catch (error) {
      // Only a focus or a return to the page reads again, so a lost connection is the status's to show.
      if (current === generation) reportBackground(error);
    }
  }
  /**
   * The page comes back after a while in the background. The connection can look online and be dead: the
   * phone slept, or the network changed. One small request tells whether the host answers, and the peer
   * judges its path while it waits. A host that does not answer gets a renewed path and a new connection;
   * one that does is read again.
   */
  async function returnFromBackground() {
    const current = generation;
    try {
      // The compatibility read is the smallest one. A runtime without raw requests reads the status.
      // The peer judges its path while this probe waits, and replaces a dead one in a few seconds.
      // The path is not renewed first: a desktop browser keeps its connections in a hidden tab, and
      // each renewal restarts ICE, which the host allows only 10 times on one connection before it
      // drops the connection. A tab switch must not use them up.
      // The reads of the workspace, the open chat first, go with the probe: on a live path they answer
      // with it, and on a dead one the peer fails them all when it replaces the path.
      const probe = runtime.admin?.request;
      void resync();
      if (probe) await probe("GET", TEAM_API_ROUTES.compatibility, () => undefined);
      else await runtime.status();
    } catch {
      if (!disposed && current === generation && state.status === "online") {
        runtime.networkRestored?.();
        recover();
      }
      return;
    }
  }
  /**
   * A running turn of the open chat that sent no event for a while. The silence can be the provider's,
   * or events that the connection lost while reads still work: a path that stopped delivering events
   * only, or a host event stream that ended. One read of the chat tells which. When the host's chat is
   * newer than the one here (a new revision, or the turn ended) and still no event came, the events
   * were lost: the read shows the host's state, and the connection is replaced quietly, so that the
   * host starts a new event stream and the workspace is read again. A read that fails makes the peer
   * check its path. A wait for the user's answer is not checked: it is silent by design.
   */
  function checkSilentTurn(): void {
    const id = selectedId;
    const page = id ? state.conversations[id]?.page : undefined;
    if (!id || !page?.activeTurnId || turnCheck || connectionPromise || document.hidden) return;
    if (state.status !== "online" || Date.now() - hostEventAt < turnSilenceMs) return;
    const waitsForUser = (item: { agentId: string }) => item.agentId === id;
    if (state.approvals.some(waitsForUser) || state.prompts.some(waitsForUser) || state.takeovers.some(waitsForUser))
      return;
    const current = generation;
    const events = hostEvents;
    const snapshots = runtimeSnapshots;
    const requestedAt = Date.now();
    const before = { threadId: page.threadId, revision: page.revision, turnId: page.activeTurnId };
    turnSilenceMs = Math.min(TURN_SILENCE_MAX_MS, turnSilenceMs * 2);
    // The turn can be silent because it waits for the user on a card whose event was lost: a browser
    // takeover, an approval or a question. The chat read does not carry those; the runtime snapshot does.
    const snapshotRequested = runtime.requestRuntimeSnapshot !== undefined;
    runtime.requestRuntimeSnapshot?.();
    const replace = () => {
      // A new connection that brings no snapshot or event either does not heal by another one: the same
      // turn at the same revision is replaced at most `TURN_STALL_REPLACES` times, then left to its events.
      const key = `${id}\n${before.turnId}\n${state.conversations[id]?.page?.revision ?? before.revision}`;
      stallReplaces = stallReplaces.key === key ? { key, count: stallReplaces.count + 1 } : { key, count: 1 };
      if (stallReplaces.count > TURN_STALL_REPLACES) return;
      turnSilenceMs = TURN_SILENCE_MS;
      runtime.replaceConnection?.("event-stall");
    };
    turnCheck = load(id)
      .then(
        async () => {
          if (disposed || current !== generation || hostEvents !== events || selectedId !== id) return;
          const after = state.conversations[id]?.page;
          if (!after) return;
          if (
            after.threadId !== before.threadId ||
            after.revision > before.revision ||
            after.activeTurnId !== before.turnId
          ) {
            replace();
            return;
          }
          // The chat did not change: the turn can wait for a card. A working event stream answers the
          // snapshot request on the same path as that card's event, so a snapshot that does not come
          // while reads work means a stalled stream, which also lost the card. The connection is
          // replaced, and the new stream starts with the snapshot that holds the card.
          if (!snapshotRequested || runtimeSnapshots !== snapshots) return;
          const wait = RUNTIME_SNAPSHOT_REPLY_MS - (Date.now() - requestedAt);
          if (wait > 0) await new Promise((done) => setTimeout(done, wait));
          if (
            disposed ||
            current !== generation ||
            selectedId !== id ||
            state.status !== "online" ||
            connectionPromise ||
            runtimeSnapshots !== snapshots
          )
            return;
          replace();
        },
        // The peer checks its path after a late read, and the connection status shows a dead one.
        () => undefined,
      )
      .finally(() => {
        turnCheck = null;
      });
  }
  // Coalesce event bursts; an event during a read schedules one further authoritative read.
  let eventRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** The one later read after a background read of the open chat failed for a moment. */
  let refreshRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshRetried = false;
  let eventRefreshAt = 0;
  /**
   * Reads the open chat again for a host event. A busy turn sends a conversation event for each step,
   * prompt or subagent update, and each read costs the host a page query, a mailbox check and three
   * JSON passes on its main thread, so the reads start at most every `EVENT_REFRESH_SPACING_MS`. The
   * read after the last event of a burst still runs; streamed text arrives in its own events meanwhile.
   */
  function refreshForEvent(): void {
    if (eventRefreshTimer !== undefined || disposed) return;
    eventRefreshTimer = setTimeout(
      () => {
        eventRefreshTimer = undefined;
        eventRefreshAt = Date.now();
        void refresh();
      },
      Math.max(0, eventRefreshAt + EVENT_REFRESH_SPACING_MS - Date.now()),
    );
  }
  async function refresh() {
    pendingReload = true;
    if (reloadPromise) return reloadPromise;
    reloadPromise = (async () => {
      while (pendingReload && !disposed) {
        pendingReload = false;
        const id = selectedId;
        if (id) {
          const current = generation;
          try {
            await load(id);
            refreshRetried = false;
          } catch (error) {
            if (current !== generation) continue;
            // Nobody asked for this read. A late answer or a dropped connection shows no error: the
            // read goes once more a little later, and the next event or focus reads again after that.
            if (!transientFailure(error)) report(error);
            else if (!refreshRetried && refreshRetryTimer === undefined) {
              refreshRetried = true;
              refreshRetryTimer = setTimeout(() => {
                refreshRetryTimer = undefined;
                void refresh();
              }, REFRESH_RETRY_MS);
            }
          }
        }
      }
    })();
    try {
      await reloadPromise;
    } finally {
      reloadPromise = null;
    }
  }
  /**
   * Sends one message to an agent of the open host. The chat shows it as pending and the answer says
   * whether it arrived. Only a send that a lost connection cut goes again, once, with the same
   * `clientMessageId`, so the host drops the copy.
   */
  async function send(
    id: string,
    text: string,
    attachmentDraftIds: string[],
    replyToMessageId: string | null = null,
    clientMessageId?: string,
  ): Promise<{ messageId: string } | { error: string }> {
    const { t, errorMessage } = currentText();
    if (text.length > INPUT_LIMITS.messageText) return { error: t("webClient.error.messageTooLong") };
    // A phone between cells keeps the message as sending and sends it when the host is back. With a
    // `clientMessageId` the host drops a second copy, so a send that the lost connection cut goes
    // again once, as the same message.
    const sendingHost = hostId;
    let attempts = clientMessageId ? 2 : 1;
    let messageId: string | undefined;
    let current = generation;
    while (messageId === undefined) {
      await untilOnline();
      if (disposed || hostId !== sendingHost || state.status !== "online") return { error: t("chat.errorStatus.send") };
      current = generation;
      attempts -= 1;
      try {
        messageId = await runtime.send(id, text, attachmentDraftIds, replyToMessageId, clientMessageId);
      } catch (error) {
        if (attempts > 0 && state.status !== "online" && !disposed) continue;
        return { error: errorMessage(error, t("webClient.error.deliveryUnconfirmed")) };
      }
    }
    // The next pending send of the chat waits for this answer, so the history reload runs beside it.
    if (current === generation && !disposed)
      refresh().catch((error: unknown) => {
        if (current === generation) report(error);
      });
    return { messageId };
  }
  /** Marks the selected agent's messages read through the newest loaded one. Writes for one agent run in order. */
  function markRead() {
    const id = selectedId;
    if (!id || state.status !== "online") return Promise.resolve();
    const current = generation;
    const write = (readWrites.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const page = state.conversations[id]?.page;
        if (!page || disposed || current !== generation) return;
        const readState = await runtime.markRead(id, page.messages.at(-1)?.id ?? null);
        if (disposed || current !== generation) return;
        setState((draft) => {
          const value = draft.conversations[id]?.page;
          if (value?.threadId === page.threadId) value.readState = readState;
          setUnread(draft, id, readState.unreadCount);
        });
      });
    readWrites.set(id, write);
    return write;
  }
  /** Marks an agent's whole conversation unread, then updates the open page if it is that agent's. */
  async function markUnread(id: string) {
    if (state.status !== "online" || !state.capabilities.includes("conversation-unread")) {
      throw new Error(currentText().t("webClient.error.markUnreadUnsupported"));
    }
    const current = generation;
    const readState = await (readWrites.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => runtime.markUnread(id));
    if (disposed || current !== generation) return;
    setState((draft) => {
      const page = draft.conversations[id]?.page;
      if (page) page.readState = readState;
      setUnread(draft, id, readState.unreadCount);
    });
  }
  /**
   * Marks every agent with unread messages read through its newest one, loaded or not. `agentIds`
   * limits it to those agents, as the agents of one space.
   */
  async function markAllRead(agentIds?: readonly string[]) {
    if (state.status !== "online") return;
    const current = generation;
    const reads = await runtime.conversationReads();
    if (disposed || current !== generation) return;
    const only = agentIds ? new Set(agentIds) : null;
    const unread = Object.entries(reads)
      .filter(([id, read]) => read.unreadCount > 0 && (!only || only.has(id)))
      .map(([id]) => id);
    const writes = unread.map((id) => {
      const write = (readWrites.get(id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          if (disposed || current !== generation) return;
          const page = await runtime.conversation(id);
          const latestMessageId = page.messages.at(-1)?.id;
          if (!latestMessageId || disposed || current !== generation) return;
          const readState = await runtime.markRead(id, latestMessageId);
          if (disposed || current !== generation) return;
          setState((draft) => {
            const value = draft.conversations[id]?.page;
            if (value?.threadId === page.threadId) value.readState = readState;
            setUnread(draft, id, readState.unreadCount);
          });
        });
      readWrites.set(id, write);
      return write;
    });
    await Promise.all(writes);
    loadReads();
  }
  /** The connected host and its connection, as the restart notices and the update dialog read them. */
  const hostViews = (): HostRestartView[] =>
    state.host
      ? [
          {
            id: state.host.hostId,
            name: state.host.name,
            online: state.status === "online",
            restart: state.hostRestart?.state ?? null,
            version: state.hostRestart?.version ?? null,
          },
        ]
      : [];
  // The update dialog explains the restart of the update that it follows.
  createHostRestartToasts(() => hostViews().filter((host) => !followsServerUpdate(host.id)));
  /**
   * Draws the last screen of this account's saved server from the local copy, before any answer. The
   * host's key must be the one this browser pinned; the connection then checks it as always. Returns
   * the host to connect to at once, beside the server list.
   */
  function showCopy(): RemoteTeamHost | null {
    const savedHostId = readWebServerSelection(props.accountId);
    if (!savedHostId) return null;
    const copy = readWebWorkspaceCopy(props.accountId, savedHostId);
    const host = copy?.data.host;
    if (!copy || !host || host.hostId !== savedHostId) return null;
    let pinned: string | null = null;
    try {
      pinned = window.localStorage.getItem(`openbot.web.host-key:${props.accountId}:${host.hostId}`);
    } catch {
      pinned = null;
    }
    if (!pinned || pinned !== host.devicePublicKey) return null;
    const data = copy.data;
    const selected =
      data.selectedId && data.agents.some((agent) => agent.id === data.selectedId) ? data.selectedId : null;
    hostId = host.hostId;
    selectedId = selected;
    setCopySpaces(data.spaces ?? null);
    setCopyChannels(data.channels ?? null);
    setState((draft) => {
      draft.host = host;
      draft.capabilities = data.capabilities;
      draft.agents = data.agents;
      draft.agentsLoaded = true;
      draft.sidebarLayout = data.sidebarLayout;
      draft.selectedId = selected;
      draft.memberId = data.memberId ?? null;
      if (selected)
        draft.conversations[selected] = {
          page: data.page?.agentId === selected ? data.page : null,
          draft: "",
          attachments: [],
          loading: false,
          // The kept messages are replaced, not merged, by the host's page.
          trimmed: true,
        };
      draft.workspaceLoaded = true;
      draft.status = "connecting";
      draft.cached = true;
    });
    return host;
  }
  /** Keeps the screen of the open server for the next start. Only an online, loaded workspace is kept. */
  function saveCopy(): void {
    const host = state.host;
    if (disposed || !host || state.status !== "online" || !state.workspaceLoaded || state.cached) return;
    const id = state.selectedId;
    const page = id ? state.conversations[id]?.page : null;
    const copy: WebWorkspaceCopy = {
      host: { ...host },
      capabilities: [...state.capabilities],
      agents: state.agents,
      sidebarLayout: state.sidebarLayout,
      selectedId: id,
      // The newest messages only. The copy shows as trimmed, so the host's page replaces it whole.
      page: page ? { ...page, messages: page.messages.slice(-COPY_PAGE_MESSAGES) } : null,
      spaces: hostSpaces ?? copySpaces(),
      channels: hostChannels ?? copyChannels(),
      memberId: state.memberId,
    };
    writeWebWorkspaceCopy(props.accountId, host.hostId, copy);
  }
  onSettled(() => {
    // The saved copy shows once the workspace is set up. The saved server connects at once with its
    // pinned key; the server list loads beside it, and a list without the server ends the
    // connection as before.
    const copiedHost = showCopy();
    if (copiedHost) void connect(copiedHost);
    void refreshHosts().catch(reportBackground);
    const pageFocus = () => setPageFocused(!document.hidden && document.hasFocus());
    const focus = () => {
      pageFocus();
      // The user is back, so every reply that ended while the page had no focus is seen.
      if (Object.keys(state.recentReplies).length > 0)
        setState((draft) => {
          draft.recentReplies = {};
        });
      runtime.hosts?.refresh();
      // The host is read at once; the account checks run beside it. A session that ended still ends
      // the workspace, and a server list without this host still closes it, when their answers come.
      // While the host stays online, its events keep the workspace current. A focus soon after a full
      // read, such as a switch between windows, does not read the host again.
      if (state.status === "online") {
        if (Date.now() - syncedAt >= FOCUS_RESYNC_MS) void resync();
      } else if (state.recovery?.phase !== "suspended") recover();
      void props
        .onSessionCheck()
        .then(() => refreshHosts())
        .catch(reportBackground);
    };
    const visibility = () => {
      pageFocus();
      if (document.hidden) {
        saveCopy();
        hiddenAt ??= Date.now();
        hostLifecycle.cancelPending();
        if (hostId && state.status !== "online") {
          generation += 1;
          if (connectionPromise) {
            connectionPromise = null;
            runtime.abandonReconnectWaits?.();
            void runtime.disconnect().catch(() => undefined);
            if (state.status === "connecting")
              setState((draft) => {
                if (draft.status === "connecting") draft.status = "offline";
              });
          }
        }
        recovery.setActive(false);
      } else {
        const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
        hiddenAt = null;
        hostLifecycle.resume();
        // A page that the phone or computer froze for minutes has a dead connection: it fails now and
        // reports offline, which starts the reconnect, without a probe that waits out its window.
        if (state.status === "online" && runtime.pageResumed?.()) return;
        if (state.status !== "online" && state.recovery?.phase !== "suspended") {
          recover();
          // The user is back, so a wait that grew while the page was hidden is over. One attempt, not a loop.
          recovery.networkRestored();
        } else if (state.status === "online" && away > BACKGROUND_REFRESH_MS) {
          // The page was away long enough for the connection to die without a sign.
          void returnFromBackground();
        }
      }
    };
    const network = () => {
      if (document.hidden) return;
      // The peer renews its own path first: a connection that looks online can be dead after a dead zone.
      runtime.networkRestored?.();
      recovery.networkRestored();
    };
    const turnSilenceTimer = setInterval(checkSilentTurn, TURN_SILENCE_CHECK_MS);
    window.addEventListener("pagehide", saveCopy);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", network);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", pageFocus);
    return () => {
      disposed = true;
      wakeOnlineWaiters();
      generation += 1;
      clearTimeout(readsTimer);
      clearTimeout(eventRefreshTimer);
      clearTimeout(refreshRetryTimer);
      clearTimeout(deltaTimer);
      clearInterval(turnSilenceTimer);
      stopRestartRetry();
      recovery.dispose();
      hostLifecycle.dispose();
      focusUse.dispose();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", network);
      acceptedInvite = null;
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", pageFocus);
      window.removeEventListener("pagehide", saveCopy);
      void runtime.dispose({ sessionsEnded: props.accountSessionEnded?.() ?? false }).catch(() => undefined);
    };
  });
  return {
    state,
    stepLines,
    hostViews,
    profiles,
    retryPanels: loadPanels,
    selected,
    conversation,
    runtime,
    preferences,
    orderedHosts,
    duplicatingSectionIds,
    /** The spaces of the local copy, until the host's own answer replaces them. */
    copySpaces,
    /** Keeps the host's last answer about its spaces for the local copy. */
    noteSpaces(spaces: WorkspaceSpaces) {
      hostSpaces = { spaces: spaces.spaces, agents: spaces.agents, channels: spaces.channels };
    },
    /** The channel list of the local copy, until the host lists its channels. */
    copyChannels,
    /** Keeps the host's last channel list for the local copy. */
    noteChannels(channels: ChannelSummary[]) {
      hostChannels = channels;
    },
    /** Every event of the connected host. Returns the unsubscribe function. */
    onHostEvent(listener: (event: AgentEvent | TeamRealtimeEvent) => void) {
      hostEventListeners.add(listener);
      return () => {
        hostEventListeners.delete(listener);
      };
    },
    /** The events of the hosts this tab has not opened that a notification can show. Returns the unsubscribe function. */
    onHostNotice(listener: (hostId: string, event: WebHostNotice, agents: ClientAgentSummary[]) => void) {
      hostNoticeListeners.add(listener);
      return () => {
        hostNoticeListeners.delete(listener);
      };
    },
    run,
    refreshHosts,
    leaveHost,
    removeOwnedHost,
    setHostHidden,
    canHideHosts: runtime.setHostHidden !== undefined,
    retryHosts,
    reconnect,
    joinInvite,
    connect,
    select,
    refresh,
    send,
    cancelQueued: (deliveryId: string): Promise<void> =>
      changeQueue((agentId) => runtime.cancelQueued({ agentId, deliveryId })),
    steerQueued(deliveryId: string) {
      const expectedTurnId = conversation()?.page?.activeTurnId;
      if (!expectedTurnId) return;
      void changeQueue((agentId) =>
        runtime.steerQueued({ agentId, deliveryId, expectedTurnId }).catch((error: unknown) => {
          // After the turn ended, the message runs as the next turn. The refusal is old news, as on desktop (#3206).
          // The page can learn of the end of the turn after the refusal comes, so the refusal's own text counts too.
          if (
            isSteerTurnChanged(error) ||
            (selectedId === agentId && conversation()?.page?.activeTurnId !== expectedTurnId)
          )
            return;
          throw error;
        }),
      );
    },
    reorderQueue: (deliveryIds: string[]) => changeQueue((agentId) => runtime.reorderQueue({ agentId, deliveryIds })),
    async updateQueued(
      deliveryId: string,
      text: string,
      keepAttachmentIds: string[],
      attachmentDraftIds: string[],
      target?: { agentId: string; serverId: string },
    ): Promise<boolean> {
      const agentId = target?.agentId ?? selectedId;
      if (!agentId) return false;
      // The edit belongs to the host that queued the message. This client talks only to the connected one.
      if (target && target.serverId !== hostId) {
        report(new Error(currentText().t("webClient.error.hostChanged")));
        return false;
      }
      const current = generation;
      try {
        await runtime.updateQueued({ agentId, deliveryId, text, keepAttachmentIds, attachmentDraftIds });
        return true;
      } catch (error) {
        if (current === generation) report(error);
        return false;
      }
    },
    markRead,
    markUnread,
    markAllRead,
    async mutateSidebarLayout(action: SidebarLayoutAction) {
      if (state.status !== "online" || !state.capabilities.includes("sidebar-layout")) {
        throw new Error(currentText().t("webClient.error.sidebarLayout"));
      }
      const mutate = runtime.mutateSidebarLayout;
      if (!mutate) throw new Error(currentText().t("webClient.error.sidebarLayout"));
      const current = generation;
      const layout = await mutate(action);
      if (disposed || current !== generation) return;
      setState((draft) => {
        if (layout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = layout;
      });
    },
    async duplicateAgent(agentId: string): Promise<void> {
      if (state.status !== "online" || !state.capabilities.includes("agent-duplication")) return;
      if (!state.agents.some((agent) => agent.id === agentId)) return;
      if (state.duplicatingAgentIds.includes(agentId)) return;
      const current = generation;
      setState((draft) => {
        draft.duplicatingAgentIds = [...draft.duplicatingAgentIds, agentId];
        draft.error = null;
      });
      try {
        const result = await runtime.duplicateAgent(agentId);
        if (disposed || current !== generation) return;
        setState((draft) => {
          draft.agents = [result.agent, ...draft.agents.filter((agent) => agent.id !== result.agent.id)];
          if (result.layout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = result.layout;
        });
        await select(result.agent.id);
      } catch (error) {
        if (current === generation) report(error);
        throw error;
      } finally {
        if (current === generation && !disposed)
          setState((draft) => {
            draft.duplicatingAgentIds = draft.duplicatingAgentIds.filter((id) => id !== agentId);
          });
      }
    },
    /** Copies a custom section and each of its agents. The selection stays where it is. */
    async duplicateSection(sectionId: string): Promise<void> {
      if (
        state.status !== "online" ||
        !state.capabilities.includes("agent-duplication") ||
        !state.capabilities.includes("sidebar-layout")
      ) {
        return;
      }
      const mutate = runtime.mutateSidebarLayout;
      if (!mutate || duplicatingSectionIds().has(sectionId)) return;
      const current = generation;
      const isCurrent = () => !disposed && current === generation;
      const acceptLayout = (layout: SidebarLayoutSnapshot) =>
        setState((draft) => {
          if (layout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = layout;
        });
      setDuplicatingSectionIds((ids) => new Set(ids).add(sectionId));
      try {
        const hidden = new Set(state.userHiddenAgents.map((entry) => entry.agentId));
        await duplicateSectionWith(
          {
            layout: state.sidebarLayout,
            agentIds: state.agents.filter((agent) => !hidden.has(agent.id)).map((agent) => agent.id),
            // The agent's own Duplicate item waits too: the host refuses a second copy of one agent.
            duplicateAgent: async (agentId) => {
              if (!isCurrent()) return null;
              setState((draft) => {
                draft.duplicatingAgentIds = [...draft.duplicatingAgentIds, agentId];
              });
              try {
                const result = await runtime.duplicateAgent(agentId);
                if (!isCurrent()) return null;
                setState((draft) => {
                  draft.agents = [result.agent, ...draft.agents.filter((agent) => agent.id !== result.agent.id)];
                });
                acceptLayout(result.layout);
                return { agentId: result.agent.id, layout: result.layout };
              } finally {
                if (isCurrent())
                  setState((draft) => {
                    draft.duplicatingAgentIds = draft.duplicatingAgentIds.filter((id) => id !== agentId);
                  });
              }
            },
            mutateLayout: async (action) => {
              if (!isCurrent()) return null;
              const layout = await mutate(action);
              if (!isCurrent()) return null;
              acceptLayout(layout);
              return layout;
            },
          },
          sectionId,
        );
      } catch (error) {
        if (current === generation) report(error);
        throw error;
      } finally {
        setDuplicatingSectionIds((ids) => {
          const next = new Set(ids);
          next.delete(sectionId);
          return next;
        });
      }
    },
    /**
     * Hides or restores an agent. The sidebar moves the agent at once, and the host's answer then
     * replaces the hidden list. If the host refuses, only this agent goes back and the error is thrown.
     * Returns false when nothing was sent.
     */
    async setAgentHidden(agentId: string, hidden: boolean): Promise<boolean> {
      const write = runtime.setAgentHidden;
      if (state.status !== "online" || !state.capabilities.includes(AGENT_HIDDEN_CAPABILITY) || !write) return false;
      if (!state.agents.some((agent) => agent.id === agentId)) return false;
      if (state.userHiddenAgents.some((entry) => entry.agentId === agentId) === hidden) return false;
      const current = generation;
      const previous = state.userHiddenAgents.find((entry) => entry.agentId === agentId);
      const apply = (entry: HiddenAgent | undefined) =>
        setState((draft) => {
          const others = draft.userHiddenAgents.filter((candidate) => candidate.agentId !== agentId);
          draft.userHiddenAgents = entry ? [...others, entry] : others;
        });
      apply(hidden ? { agentId, hiddenAt: new Date().toISOString() } : undefined);
      try {
        const snapshot = await write({ agentId, hidden });
        if (disposed || current !== generation) return true;
        setState((draft) => {
          draft.userHiddenAgents = snapshot.agents;
        });
        return true;
      } catch (error) {
        if (!disposed && current === generation) apply(previous);
        throw error;
      }
    },
    /**
     * Sets the agent's manager in the org chart, or puts it at the top level with `null`. The host
     * checks the space and refuses a loop. The list is read again at once, so the chart does not
     * wait for the `agents-changed` event.
     */
    /** Saves a change of an agent's profile or runtime, and shows the saved agent at once. */
    async updateAgent(input: UpdateAgentInput): Promise<void> {
      const current = generation;
      applySavedAgent(await runtime.updateAgent(input), current);
    },
    /** Sets or removes an agent's picture, and shows the new face at once. */
    async setAvatar(agentId: string, image: AvatarImageInput | null): Promise<void> {
      const current = generation;
      applySavedAgent(await runtime.setAvatar(agentId, image), current);
    },
    async setAgentManager(agentId: string, managerId: string | null): Promise<void> {
      if (state.status !== "online") throw new Error(currentText().t("webClient.error.offline"));
      const current = generation;
      await runtime.updateAgent({ agentId, reportsToAgentId: managerId });
      const agents = await runtime.listAgents();
      if (!disposed && current === generation) reconcileAgents(agents);
    },
    async deleteAgent(agentId: string): Promise<void> {
      if (state.status !== "online") throw new Error(currentText().t("webClient.error.deleteOffline"));
      if (state.host && !canAdministerServer(state.host.role))
        throw new Error(currentText().t("error.team.membersCannotDeleteAgents"));
      if (!state.agents.some((agent) => agent.id === agentId)) return;
      const current = generation;
      const wasSelected = selectedId === agentId;
      try {
        await runtime.deleteAgent(agentId);
      } catch (error) {
        if (current === generation) report(error);
        throw error;
      }
      preferences.removePinnedSidebarItemEverywhere({ kind: "agent", id: agentId });
      if (disposed || current !== generation) return;
      try {
        const agents = await runtime.listAgents();
        const sidebarLayout = await readSidebarLayout(
          state.capabilities,
          agents.map((agent) => agent.id),
        );
        if (disposed || current !== generation) return;
        reconcileAgents(agents);
        setState((draft) => {
          if (sidebarLayout.revision >= draft.sidebarLayout.revision) draft.sidebarLayout = sidebarLayout;
        });
        if (wasSelected && selectedId === null) {
          const first = initialAgentId(
            agents.map((agent) => agent.id),
            sidebarLayout,
          );
          if (first) await select(first);
        }
      } catch (error) {
        // The agent is gone on the host. A failed read after it must not say that the delete failed:
        // the row goes now, and the next read or event brings the rest.
        if (current !== generation) return;
        reconcileAgents(state.agents.filter((agent) => agent.id !== agentId));
        reportBackground(error);
      }
    },
    async answer(input: RespondToPromptInput) {
      const current = generation;
      await runtime.answer(input);
      if (disposed || current !== generation) return;
      setState((draft) => {
        draft.prompts = draft.prompts.filter((item) => String(item.requestId) !== String(input.requestId));
      });
      await refresh();
    },
    async respondToBrowserTakeover(decision: "complete" | "cancel") {
      const current = generation;
      const threadId = state.agents.find((agent) => agent.id === selectedId)?.threadId;
      const request = state.takeovers.find((item) => item.agentId === selectedId && item.threadId === threadId);
      if (!request) return false;
      try {
        await runtime.respondToTakeover({ requestId: request.requestId, decision });
        if (disposed || current !== generation) return false;
        setState((draft) => {
          draft.takeovers = draft.takeovers.filter((item) => String(item.requestId) !== String(request.requestId));
        });
        return true;
      } catch (error) {
        if (current === generation) report(error);
        return false;
      }
    },
    activateBrowserTab(tabId: string) {
      if (state.browserTabs.some((tab) => tab.id === tabId))
        setState((draft) => {
          draft.activeBrowserTabId = tabId;
        });
    },
    /**
     * Loads older pages until the message is loaded. It does not go through `run`: another action
     * would make `run` skip the load, and a jump would then report a message that exists as missing.
     */
    async openSearchMessage(messageId: string) {
      const id = selectedId;
      const current = generation;
      if (!id) return;
      try {
        while (!state.conversations[id]?.page?.messages.some((message) => message.id === messageId)) {
          const page = state.conversations[id]?.page;
          if (!page?.pageInfo.hasOlder || !page.pageInfo.olderCursor) break;
          const cursor = page.pageInfo.olderCursor;
          await load(id, true);
          if (disposed || current !== generation || selectedId !== id) return;
          if (state.conversations[id]?.page?.pageInfo.olderCursor === cursor) break;
        }
      } catch (error) {
        if (current === generation) report(error);
      }
    },
    async approve(input: RespondToApprovalInput) {
      const current = generation;
      await runtime.approve(input);
      if (disposed || current !== generation) return;
      setState((draft) => {
        draft.approvals = draft.approvals.filter((item) => item.requestId !== input.requestId);
      });
      await refresh();
    },
    older: () => {
      const id = selectedId;
      return id ? run(() => load(id, true)) : Promise.resolve();
    },
    setDraft(text: string) {
      const id = selectedId;
      if (id)
        setState((draft) => {
          const conversation = draft.conversations[id];
          if (conversation) conversation.draft = text;
        });
    },
    async upload(file: File) {
      const id = selectedId;
      if (!id) return;
      if ((state.conversations[id]?.attachments.length ?? 0) >= INPUT_LIMITS.attachments) {
        report(new Error(currentText().t("webClient.error.attachmentLimit", { limit: INPUT_LIMITS.attachments })));
        return;
      }
      const current = generation;
      await run(async () => {
        setState((draft) => {
          draft.uploading = true;
        });
        try {
          const attachment = await runtime.upload(file);
          if (current !== generation || disposed) return;
          // The agent was removed during the upload, so the host must not keep the file.
          if (!state.conversations[id]) {
            await runtime.discard(attachment.id);
            return;
          }
          setState((draft) => {
            draft.conversations[id]?.attachments.push(attachment);
          });
        } finally {
          if (!disposed)
            setState((draft) => {
              draft.uploading = false;
            });
        }
      });
    },
    cancelUpload: () => runtime.cancelUpload().catch(report),
    toggleHidden(id: string) {
      setState((draft) => {
        draft.hiddenIds = draft.hiddenIds.includes(id)
          ? draft.hiddenIds.filter((value) => value !== id)
          : [...draft.hiddenIds, id];
      });
    },
    toggleNotifications: () =>
      run(async () => {
        const agent = state.agents.find((value) => value.id === selectedId);
        if (!agent) return;
        const current = generation;
        await runtime.updateAgent({ agentId: agent.id, notifications: !agent.notifications });
        const agents = await runtime.listAgents();
        if (!disposed && current === generation)
          setState((draft) => {
            draft.agents = agents;
          });
      }),
    async discard(attachmentId: string) {
      const id = selectedId;
      const current = generation;
      if (!id) return;
      await run(async () => {
        await runtime.discard(attachmentId);
        if (current === generation && !disposed)
          setState((draft) => {
            const conversation = draft.conversations[id];
            if (conversation)
              conversation.attachments = conversation.attachments.filter((item) => item.id !== attachmentId);
          });
      });
    },
  };
}

/** A chat's page read that a connect started before the roster answered. */
interface EarlyConversationRead {
  id: string;
  page: Promise<ConversationPage>;
  drop(): void;
}
/** The longest time the background reads of a connect wait for the open chat's page. */
const BACKGROUND_READS_WAIT_MS = 2_500;
/** A focus within this time after a full read of an online host does not read it again. */
const FOCUS_RESYNC_MS = 30_000;
/** The shortest time between two reads of the open chat that host events start. */
const EVENT_REFRESH_SPACING_MS = 500;
/** The least time between two writes of streamed text: about ten a second. */
const DELTA_WRITE_SPACING_MS = 100;
/** The wait before a background read of the open chat that failed for a moment goes once more. */
const REFRESH_RETRY_MS = 3_000;
/** The wait before the panel reads that the connection lost go once more. */
const PANELS_RETRY_MS = 10_000;
/** The reads of the panels after a lost one, before the notice shows. */
const PANELS_RETRIES = 3;
/**
 * A running turn of the open chat that sent no event for this long is checked with one read of the
 * chat, before the composer says that the provider sent nothing (after a minute). Each check that
 * finds the turn still silent on the host doubles the wait, up to `TURN_SILENCE_MAX_MS`.
 */
const TURN_SILENCE_MS = 30_000;
const TURN_SILENCE_MAX_MS = 5 * 60_000;
/** How many times a silent-turn check replaces the connection for one turn at one revision. */
const TURN_STALL_REPLACES = 2;
const TURN_SILENCE_CHECK_MS = 5_000;
/** How long a requested runtime snapshot may take before the event stream counts as stalled. */
const RUNTIME_SNAPSHOT_REPLY_MS = 10_000;

/**
 * A failure that the connection status and its recovery own: a lost network, a late answer or a
 * dropped connection. A read that nobody asked for does not show it.
 */
function transientFailure(error: unknown): boolean {
  if (webNetworkFailureMessage(error) !== null) return true;
  if (error instanceof Error && webNetworkFailureMessage(error.cause) !== null) return true;
  return error instanceof WebHostRequestError && error.transport;
}
/** Queue reads in flight at once when many agents need theirs. */
const QUEUE_READS_AT_ONCE = 4;

/** The agent whose conversation an event changes, for the events that can change it. */
function changedConversation(event: AgentEvent | TeamRealtimeEvent): string | undefined {
  switch (event.type) {
    case "conversation":
      return event.snapshot.agentId;
    case "conversation-page":
      return event.page.agentId;
    case "conversation-invalidated":
    case "turn-started":
    case "turn-completed":
    case "prompt":
    case "agent-input-resolved":
      return event.agentId;
    default:
      return undefined;
  }
}
