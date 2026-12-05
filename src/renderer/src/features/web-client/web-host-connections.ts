import {
  type AgentEvent,
  type ChannelSummary,
  type ClientAgentSummary,
  isClientAgentSummary,
  type NotificationRules,
  type RemoveNotificationExceptionInput,
  type SetNotificationDefaultsInput,
  type SetNotificationExceptionInput,
  type TeamRealtimeEvent,
} from "@openbot/contracts/ipc";
import { guardedListDecoder } from "@openbot/contracts/ipc-decoding";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { decodeTeamProtocolSupportWide } from "@openbot/contracts/team-protocol/capability-lists-v1";
import { NOTIFICATION_RULES_CAPABILITY } from "@openbot/contracts/team-protocol/notification-rules-v1";
import { teamProtocolUpdateDirection } from "@openbot/contracts/team-protocol/v1";
import { runTeamEffect } from "@openbot/team-client";
import { agentEventCanNotify } from "@openbot/team-client/agent-notifications";
import type { RemoteTeamHost } from "@openbot/team-client/remote-directory";
import {
  type createRemoteTeamPeer,
  REMOTE_PEER_PROTOCOLS,
  type RemoteTeamPeerActions,
} from "@openbot/team-client/remote-peer";
import { createRemoteConnectionRecovery, type RemoteRecoveryStatus } from "@openbot/team-client/remote-recovery";
import {
  readNotificationRules,
  removeNotificationException,
  setNotificationDefaults,
  setNotificationException,
} from "@openbot/team-client/team-admin-requests";
import { type TeamApiRequest, teamChannelsApi } from "@openbot/team-client/team-api-requests";
import { currentText } from "@openbot/ui/text";
import { referenceFrom } from "@openbot/user-errors";
import { Effect } from "effect";
import {
  type acquireWebHostLock,
  decodeWebHostTabMessage,
  type WebHostState,
  type WebHostTabMessage,
} from "./web-host-lock";

type Peer = ReturnType<typeof createRemoteTeamPeer>;

/** Minimum interval between focus-triggered background host refreshes. */
const FOCUS_REFRESH_MS = 30_000;

/**
 * A host request that failed. `reference` names the status or the transport failure. `resend` is true
 * when the connection lost the request and sending it again after a reconnect is safe. `transport`
 * is true when the connection, not the host, failed: it was lost, or no answer came in time.
 */
export class WebHostRequestError extends Error {
  constructor(
    message: string,
    readonly reference: string | null,
    readonly resend = false,
    readonly transport = false,
    /** The host answered and refused the request, so it made no change. */
    readonly refused = false,
    /** A read that got no answer in time. The host can send it twice, so it goes once more. */
    readonly timedOutRead = false,
  ) {
    super(message);
  }
}

interface HostEntry {
  host: RemoteTeamHost;
  stop: AbortController;
  acquiring: Promise<void>;
  releaseLock: (() => void) | null;
  peer: Peer | null;
  recovery: ReturnType<typeof createRemoteConnectionRecovery> | null;
  /** The connect command in progress. Its bootstrap can still end the session after `dispose`. */
  connecting: Promise<unknown> | null;
  /** Session ends in progress. The peer starts some without waiting, for example after a protocol error. */
  endingSessions: Set<Promise<void>>;
  phase: RemoteRecoveryStatus["phase"];
  capabilities: string[] | null;
  incompatible: boolean;
  sessionRevokedCount: number;
  /** The host's agents, for the name and the notification switch of an event's agent. */
  agents: ClientAgentSummary[];
  /** Counts `agents-changed` events, so a list read that started before one is dropped. */
  agentsRevision: number;
}

/** The events of a host that this tab has not opened that a notification can show or withdraw. */
export type WebHostNotice = Extract<
  AgentEvent,
  {
    type:
      | "prompt"
      | "approval"
      | "browser-takeover-requested"
      | "turn-completed"
      | "error"
      | "agent-input-resolved"
      | "browser-takeover-resolved";
  }
>;

/** Whether a host event can show a notification, or resolves the request of one. */
export function isWebHostNotice(event: AgentEvent | TeamRealtimeEvent): event is WebHostNotice {
  return (
    agentEventCanNotify(event) || event.type === "agent-input-resolved" || event.type === "browser-takeover-resolved"
  );
}

export interface WebHostConnections {
  /** The hosts of the account. Every host that this tab has not opened gets a status connection. */
  setHosts(hosts: readonly RemoteTeamHost[]): void;
  /** The host this tab opens, or null. Resolves when its status connection has ended. */
  select(hostId: string | null): Promise<void>;
  /** Whether this tab holds the lock of the opened host. Only then does it speak for that host to other tabs. */
  holdSelected(hostId: string, held: boolean): void;
  /** The state of the opened host, for the other tabs. */
  reportSelected(hostId: string, state: WebHostState): void;
  refresh(): void;
  /** The browser saw the network come back. Each connection that waits to retry tries again now. */
  networkRestored(): void;
  notificationRules(hostId: string): Promise<NotificationRules | null>;
  notificationRulesSettings(hostId: string): Promise<WebHostNotificationRules>;
  setNotificationDefaults(hostId: string, input: SetNotificationDefaultsInput): Promise<NotificationRules>;
  setNotificationException(hostId: string, input: SetNotificationExceptionInput): Promise<NotificationRules>;
  removeNotificationException(hostId: string, input: RemoveNotificationExceptionInput): Promise<NotificationRules>;
  dispose(): Promise<void>;
}

export interface WebHostNotificationRules {
  agents: ClientAgentSummary[];
  channels: ChannelSummary[];
  rules: NotificationRules | null;
}

/**
 * One status connection for each host that this tab has not opened, as the mobile app keeps one for
 * each server. A connection holds the host's tab lock, so the tabs keep one status connection for
 * each host between them; the other tabs learn its state from the channel. A tab that opens the host
 * connects with its own session whether or not it gets the lock.
 */
export function createWebHostConnections(options: {
  accountId: string;
  channel: BroadcastChannel;
  actions: Pick<RemoteTeamPeerActions, "getBootstrap" | "endSession">;
  createPeer: typeof createRemoteTeamPeer;
  acquireHostLock: typeof acquireWebHostLock;
  /** Throws when the host identity differs from the pinned one. */
  pinHostKey(host: RemoteTeamHost): void;
  onState(hostId: string, state: WebHostState): void;
  /** The host revoked the session. The membership may have ended. */
  onSessionRevoked(): void;
  /** An event of a host this tab has not opened, with the host's agents, for a notification. */
  onNotice?(hostId: string, event: WebHostNotice, agents: ClientAgentSummary[]): void;
}): WebHostConnections {
  const { channel } = options;
  const entries = new Map<string, HostEntry>();
  const stopping = new Map<string, Promise<void>>();
  const states = new Map<string, WebHostState>();
  let hosts: readonly RemoteTeamHost[] = [];
  let selected: { hostId: string; state: WebHostState; held: boolean } | null = null;
  let lastRefreshAt = 0;
  let disposed = false;

  function post(message: WebHostTabMessage): void {
    try {
      channel.postMessage(message);
    } catch {
      // A closed channel only costs the other tabs a state.
    }
  }
  function setState(hostId: string, state: WebHostState, local = true): void {
    if (states.get(hostId) === state) return;
    states.set(hostId, state);
    options.onState(hostId, state);
    if (local) post({ type: "state", hostId, state });
  }
  function holds(hostId: string): boolean {
    return Boolean(entries.get(hostId)?.releaseLock) || (selected?.hostId === hostId && selected.held);
  }

  function start(host: RemoteTeamHost): void {
    const entry: HostEntry = {
      host,
      stop: new AbortController(),
      acquiring: Promise.resolve(),
      releaseLock: null,
      peer: null,
      recovery: null,
      connecting: null,
      endingSessions: new Set(),
      phase: "connecting",
      capabilities: null,
      incompatible: false,
      sessionRevokedCount: 0,
      agents: [],
      agentsRevision: 0,
    };
    entries.set(host.hostId, entry);
    entry.acquiring = options.acquireHostLock(options.accountId, host.hostId, { wait: entry.stop.signal }).then(
      (release) => {
        if (!release) return;
        if (entries.get(host.hostId) !== entry) {
          release();
          return;
        }
        entry.releaseLock = release;
        connect(entry);
      },
      () => undefined,
    );
  }

  function connect(entry: HostEntry): void {
    const { host } = entry;
    // The peer's code goes with its text, so the recovery keeps both.
    const failed = (message: string | null | undefined, reference: string | undefined) =>
      new WebHostRequestError(message ?? currentText().t("webClient.error.connectionUnavailable"), reference ?? null);
    const peer = options.createPeer({
      current: {
        getBootstrap: options.actions.getBootstrap,
        endSession(sessionId) {
          const ending = options.actions.endSession(sessionId);
          entry.endingSessions.add(ending);
          void ending.then(
            () => entry.endingSessions.delete(ending),
            () => entry.endingSessions.delete(ending),
          );
          return ending;
        },
        async onConnectionUpdate(update) {
          if (entries.get(host.hostId) !== entry || entry.incompatible) return;
          if (update.state === "online") entry.sessionRevokedCount = 0;
          // A resync can follow lost events, an `agents-changed` among them.
          if (update.state === "online" && update.resync && options.onNotice) void readAgents(entry);
          if (update.state !== "offline") return;
          if (update.code === "session_revoked") {
            options.onSessionRevoked();
            entry.sessionRevokedCount += 1;
            if (entry.sessionRevokedCount > 1) {
              entry.recovery?.suspend(failed(update.message, update.reference));
              return;
            }
          }
          if (update.code === "protocol_error") entry.recovery?.suspend(failed(update.message, update.reference));
          else entry.recovery?.offline(failed(update.message, update.reference));
        },
        // A status connection shows no workspace. It reads only the events that a notification needs.
        async onTeamEvent(_hostId, event) {
          if (entries.get(host.hostId) !== entry) return;
          if (event.type === "agents-changed") {
            entry.agents = event.agents;
            entry.agentsRevision += 1;
          } else if (isWebHostNotice(event)) options.onNotice?.(host.hostId, event, entry.agents);
        },
      },
    });
    entry.peer = peer;
    const recovery = createRemoteConnectionRecovery(
      async () => {
        entry.incompatible = false;
        try {
          options.pinHostKey(host);
        } catch (error) {
          recovery.suspend(error);
          return;
        }
        const connecting = peer.execute({
          id: crypto.randomUUID(),
          type: "connect",
          hostId: host.hostId,
          hostPublicKey: host.devicePublicKey,
        });
        entry.connecting = connecting;
        const connected = await connecting;
        if (!connected.ok) throw failed(connected.error, connected.reference);
        const response = await peer.execute({
          id: crypto.randomUUID(),
          type: "request",
          method: "GET",
          path: TEAM_API_ROUTES.compatibility,
          body: {},
        });
        if (!response.ok || (response.status ?? 500) >= 400)
          throw failed(
            response.error,
            response.status === undefined ? response.reference : (referenceFrom("http", response.status) ?? undefined),
          );
        const support = decodeTeamProtocolSupportWide(response.body);
        // The same rule as opening the host, so the rail and the open agree.
        if (teamProtocolUpdateDirection(REMOTE_PEER_PROTOCOLS, support.protocol)) {
          entry.capabilities = null;
          entry.incompatible = true;
          recovery.suspend();
          void peer.execute({ id: crypto.randomUUID(), type: "disconnect" }).catch(() => undefined);
        } else {
          entry.capabilities = support.capabilities;
          if (options.onNotice) void readAgents(entry);
        }
      },
      () => undefined,
      (status) => {
        if (entries.get(host.hostId) !== entry) return;
        entry.phase = status.phase;
        if (status.phase === "online") entry.sessionRevokedCount = 0;
        setState(
          host.hostId,
          status.phase === "online"
            ? "online"
            : status.phase === "connecting"
              ? "connecting"
              : status.phase === "suspended"
                ? entry.incompatible
                  ? "incompatible"
                  : "error"
                : "offline",
        );
      },
    );
    entry.recovery = recovery;
    // Unlike mobile, a hidden tab keeps retrying: it holds the lock, so no other tab can take its place.
    recovery.setActive(true);
  }

  function hostRequest(hostId: string): { entry: HostEntry; request: TeamApiRequest } {
    const entry = entries.get(hostId);
    const peer = entry?.peer;
    if (!entry?.capabilities || !peer)
      throw new WebHostRequestError(currentText().t("webClient.error.connectionUnavailable"), null);
    const request: TeamApiRequest = async (method, path, decode, body = {}) => {
      const response = await peer.execute({ id: crypto.randomUUID(), type: "request", method, path, body });
      if (!response.ok || (response.status ?? 500) >= 400)
        throw new WebHostRequestError(
          response.error ?? currentText().t("webClient.error.requestIncomplete"),
          response.status === undefined ? (response.reference ?? null) : referenceFrom("http", response.status),
        );
      return decode(response.body);
    };
    return { entry, request };
  }

  function rulesRequest(hostId: string): { entry: HostEntry; request: TeamApiRequest } {
    const found = hostRequest(hostId);
    if (!found.entry.capabilities?.includes(NOTIFICATION_RULES_CAPABILITY))
      throw new Error(currentText().t("error.team.notificationRulesUnsupported"));
    return found;
  }

  /** The status stays online without the list. Notifications then wait for the next `agents-changed`. */
  async function readAgents(entry: HostEntry): Promise<void> {
    const revision = entry.agentsRevision;
    try {
      const response = await entry.peer?.execute({
        id: crypto.randomUUID(),
        type: "request",
        method: "GET",
        path: TEAM_API_ROUTES.agents.all,
        body: {},
      });
      if (entries.get(entry.host.hostId) !== entry || !response?.ok || (response.status ?? 500) >= 400) return;
      // An `agents-changed` that arrived during the read is newer than the read.
      if (entry.agentsRevision !== revision) return;
      entry.agents = guardedListDecoder(isClientAgentSummary, "teammates")(response.body);
    } catch {
      // As above: the status does not depend on the list.
    }
  }

  async function stop(hostId: string): Promise<void> {
    const entry = entries.get(hostId);
    if (!entry) {
      await stopping.get(hostId);
      return;
    }
    entries.delete(hostId);
    entry.stop.abort();
    entry.recovery?.dispose();
    let cleanup: Promise<void> | undefined;
    cleanup = (async () => {
      try {
        await entry.acquiring;
        await entry.peer?.dispose();
        // A bootstrap that was still pending ends its session when it returns. This tab reuses that
        // session when it opens the host, so the open waits for it.
        await entry.connecting?.catch(() => undefined);
        await Promise.allSettled([...entry.endingSessions]);
      } finally {
        entry.releaseLock?.();
        entry.releaseLock = null;
        if (stopping.get(hostId) === cleanup) stopping.delete(hostId);
      }
    })();
    stopping.set(hostId, cleanup);
    await cleanup;
  }

  function hostChanged(host: RemoteTeamHost, entry: HostEntry): boolean {
    return (
      host.devicePublicKey !== entry.host.devicePublicKey ||
      host.membershipId !== entry.host.membershipId ||
      host.role !== entry.host.role
    );
  }

  function sync(): void {
    if (disposed) return;
    const listed = new Map(hosts.map((host) => [host.hostId, host]));
    for (const [hostId, entry] of entries) {
      const host = listed.get(hostId);
      if (!host || host.hidden === true || hostId === selected?.hostId || hostChanged(host, entry)) void stop(hostId);
    }
    for (const host of hosts) {
      if (host.hidden === true || host.hostId === selected?.hostId || entries.has(host.hostId)) continue;
      const pending = stopping.get(host.hostId);
      if (pending) {
        void pending.then(() => {
          if (disposed || entries.has(host.hostId) || stopping.has(host.hostId) || host.hostId === selected?.hostId)
            return;
          const current = hosts.find((candidate) => candidate.hostId === host.hostId);
          if (current && current.hidden !== true) start(current);
        });
        continue;
      }
      start(host);
    }
  }

  function listen(event: MessageEvent): void {
    const message = decodeWebHostTabMessage(event.data);
    if (!message || disposed) return;
    if (message.type === "query") {
      for (const [hostId, entry] of entries) {
        const state = states.get(hostId);
        if (entry.releaseLock && state) post({ type: "state", hostId, state });
      }
      if (selected?.held) post({ type: "state", hostId: selected.hostId, state: selected.state });
    } else if (message.type === "state") {
      // The opened host reports through this tab's own peer, even when another tab holds its lock.
      if (!holds(message.hostId) && message.hostId !== selected?.hostId) setState(message.hostId, message.state, false);
    }
  }
  channel.addEventListener("message", listen);
  post({ type: "query" });

  return {
    setHosts(next) {
      hosts = [...next];
      for (const hostId of states.keys()) {
        if (!hosts.some((host) => host.hostId === hostId)) states.delete(hostId);
      }
      sync();
    },
    async select(hostId) {
      const previous = selected?.hostId ?? null;
      selected = hostId === null ? null : { hostId, state: "connecting", held: false };
      if (hostId !== null) await stop(hostId);
      if (previous !== hostId) {
        // Its status connection reports again once it holds the lock.
        if (previous) {
          states.delete(previous);
          options.onState(previous, "unknown");
        }
        sync();
      }
    },
    holdSelected(hostId, held) {
      if (selected?.hostId !== hostId || selected.held === held) return;
      selected.held = held;
      if (held) post({ type: "state", hostId, state: selected.state });
    },
    reportSelected(hostId, state) {
      if (selected?.hostId !== hostId || selected.state === state) return;
      selected.state = state;
      // A tab whose open failed does not hold the host, so another tab speaks for it.
      if (selected.held) post({ type: "state", hostId, state });
    },
    refresh() {
      const now = Date.now();
      if (now - lastRefreshAt < FOCUS_REFRESH_MS) return;
      lastRefreshAt = now;
      for (const entry of entries.values()) {
        if (
          entry.incompatible ||
          entry.phase === "online" ||
          entry.phase === "connecting" ||
          entry.phase === "suspended"
        )
          continue;
        entry.recovery?.refresh();
      }
    },
    networkRestored() {
      for (const entry of entries.values()) {
        entry.peer?.networkRestored();
        entry.recovery?.networkRestored();
      }
    },
    async notificationRules(hostId) {
      const { entry, request } = hostRequest(hostId);
      if (!entry.capabilities?.includes(NOTIFICATION_RULES_CAPABILITY)) return null;
      return runTeamEffect(readNotificationRules(request).pipe(Effect.mapError((error) => error.cause)));
    },
    async notificationRulesSettings(hostId) {
      const { entry, request } = hostRequest(hostId);
      if (!entry.capabilities?.includes(NOTIFICATION_RULES_CAPABILITY))
        return { agents: [], channels: [], rules: null };
      if (entry.agents.length === 0) await readAgents(entry);
      const [rules, channels] = await Promise.all([
        runTeamEffect(readNotificationRules(request).pipe(Effect.mapError((error) => error.cause))),
        teamChannelsApi(request)
          .listChannels()
          .catch((): ChannelSummary[] => []),
      ]);
      return { agents: entry.agents, channels, rules };
    },
    async setNotificationDefaults(hostId, input) {
      const { request } = rulesRequest(hostId);
      return runTeamEffect(setNotificationDefaults(request, input).pipe(Effect.mapError((error) => error.cause)));
    },
    async setNotificationException(hostId, input) {
      const { request } = rulesRequest(hostId);
      return runTeamEffect(setNotificationException(request, input).pipe(Effect.mapError((error) => error.cause)));
    },
    async removeNotificationException(hostId, input) {
      const { request } = rulesRequest(hostId);
      return runTeamEffect(removeNotificationException(request, input).pipe(Effect.mapError((error) => error.cause)));
    },
    async dispose() {
      disposed = true;
      channel.removeEventListener("message", listen);
      const active = [...entries.keys()].map(stop);
      await Promise.all([...active, ...stopping.values()]);
    },
  };
}
