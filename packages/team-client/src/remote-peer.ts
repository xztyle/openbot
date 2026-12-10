import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { decodeSignalServerMessage } from "@openbot/contracts/signal-protocol/decode";
import {
  SIGNAL_PROTOCOL_VERSION,
  SIGNAL_TURN_REFRESH_INTERVAL_MS,
  type SignalClientMessage,
  type SignalServerMessage,
} from "@openbot/contracts/signal-protocol/messages";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import {
  decodeTeamProtocolV2AuthFrame,
  decodeTeamProtocolV2EventFrame,
  decodeTeamProtocolV2Json,
  decodeTeamProtocolV2RpcFrame,
  decodeTeamProtocolV8CurrentEvent,
  decodeTeamProtocolV8WebRtcHttpResponse,
  encodeTeamProtocolV2Frame,
  encodeTeamProtocolV8WebRtcHttpRequest,
  TEAM_BOOTSTRAP_CAPABILITIES,
  TEAM_PROTOCOL_V2_CHANNELS,
  type TeamProtocolV2AuthFrame,
  type TeamProtocolV2Json,
  teamCapabilitiesForHost,
  teamProtocolV2AuthenticationTranscript,
} from "@openbot/contracts/team-protocol";
import { decodeTeamProtocolSupportWide } from "@openbot/contracts/team-protocol/capability-lists-v1";
import {
  CONNECTION_REPORT_OPERATION,
  type ConnectionReportReason,
  connectionReportReason,
} from "@openbot/contracts/team-protocol/connection-report-v1";
import {
  DIRECT_CLOSE,
  DIRECT_REAUTH_INTERVAL_MS,
  type DirectChannel,
  decodeDirectControl,
  directReauthTranscript,
} from "@openbot/contracts/team-protocol/direct-transport-v1";
import { FORK_HOST_CAPABILITY } from "@openbot/contracts/team-protocol/fork-host-v1";
import {
  optionalTeamEventToCurrent,
  readOptionalTeamEvent,
  teamEventTypeName,
} from "@openbot/contracts/team-protocol/optional-events";
import { teamSideRouteCodec } from "@openbot/contracts/team-protocol/side-routes";
import {
  type TeamProtocolV1CurrentEventControl,
  toWireTeamProtocolV1ClientEvent,
} from "@openbot/contracts/team-protocol/v1-adapter";
import { TEAM_PROTOCOL_V3 } from "@openbot/contracts/team-protocol/v3";
import { TEAM_PROTOCOL_V8 } from "@openbot/contracts/team-protocol/v8";
import { sourceText } from "@openbot/i18n/source";
import { errorReference, referenceFrom } from "@openbot/user-errors/reference";
import { Context, Deferred, Effect, Exit, Layer, ManagedRuntime, Result, Schema, Scope, Semaphore } from "effect";
import { base64UrlToBytes, bytesToBase64Url } from "./base64";
import { createEd25519Identity, type Ed25519Identity, signEd25519, verifyEd25519Pem } from "./ed25519";

/** `reference` is the code a user can copy, such as `signal/host_busy`. It never holds server text. */
class RemotePeerError extends Schema.TaggedError<RemotePeerError>()("RemotePeerError", {
  message: Schema.String,
  reference: Schema.optional(Schema.NullOr(Schema.String)),
}) {}
/** The reference of a failure. A peer error keeps its own; any other error gets one from its code or name. */
const failureReference = (error: unknown): string | null =>
  error instanceof RemotePeerError ? (error.reference ?? null) : errorReference(error);
const peerError = (error: unknown) =>
  error instanceof RemotePeerError
    ? error
    : new RemotePeerError({
        message: error instanceof Error ? error.message : sourceText("error.remote.operationFailed"),
        reference: failureReference(error),
      });
const referenced = (message: string, reference: string | null) => new RemotePeerError({ message, reference });

/** Signal error codes that have their own sentence. `session_revoked` and `rate_limited` have their own steps. */
const SIGNAL_ERROR_TEXT = new Map<string, string>([
  ["authentication_required", sourceText("error.remote.ticketInvalidOrExpired")],
  ["invalid_message", sourceText("error.remote.signalInvalidMessage")],
  ["host_unavailable", sourceText("error.remote.hostOffline")],
  ["host_busy", sourceText("error.remote.hostBusy")],
  ["permission_denied", sourceText("error.remote.signalPermissionDenied")],
  ["protocol_error", sourceText("error.remote.signalProtocolError")],
]);
/** How long the peer waits after Signal limits its rate. */
const SIGNAL_RATE_LIMIT_MS = 60_000;
const peerCall = <A>(operation: () => Promise<A> | A) =>
  Effect.tryPromise({ try: async () => operation(), catch: peerError });
const peerDecode = <A>(operation: () => A) => Effect.try({ try: operation, catch: peerError });

import {
  type DirectClose,
  type DirectLink,
  DirectLinkError,
  openDirectSocket,
  type PendingDirectSocket,
} from "./direct-link";
import { createRemoteFileReceiver } from "./file-download";
import { createRemoteFileSender, type RemoteFileUpload } from "./file-upload";

export type { RemoteFileUpload } from "./file-upload";
export { MOBILE_ATTACHMENT_BYTES } from "./file-upload";

import {
  judgePath,
  PATH_CHECK_INTERVAL_MS,
  type ProbeArm,
  type ProbeSample,
  unmeasuredProbeMs,
} from "./remote-path-check";
import { createTeamRequestId } from "./request-id";
import { encodeTeamWebRtcPayload, TeamWebRtcPayloadDecoder } from "./webrtc-framing";

export type RemoteTeamEvent = AgentEvent | TeamRealtimeEvent;

export type RemoteTeamCommand =
  | { id: string; type: "connect"; hostId: string; hostPublicKey: string }
  | { id: string; type: "disconnect" }
  | {
      id: string;
      type: "request";
      method: string;
      path: string;
      body: TeamProtocolV2Json;
      upload?: RemoteFileUpload | undefined;
      timeoutMs?: number | undefined;
    };

export interface RemoteTeamBootstrapPayload {
  sessionId: string;
  signalUrl: string;
  ticket: string;
  /** The host's direct endpoint. When present, the peer connects there first, and Signal is the fallback. */
  directUrl?: string;
  /** No fallback to Signal and WebRTC: the host takes direct connections only. */
  directOnly?: true;
}

export interface RemoteTeamCommandResult {
  commandId: string;
  ok: boolean;
  status?: number;
  body?: TeamProtocolV2Json;
  error?: string;
  /** The code a user can copy for `error`, such as `webrtc/ice/failed`. */
  reference?: string;
}

/**
 * Keeps every outstanding command of the native/DOM bridge, keyed by request ID. `deliver` sends one
 * new command to the page. A page that loads again does not have the commands of the page before it,
 * so the consumer sends it `outstanding()` once it is ready, and the page skips an ID that it has.
 */
export function createRemoteCommandMailbox(deliver: (command: RemoteTeamCommand) => void) {
  const pending = new Map<string, { command: RemoteTeamCommand; resolve: (result: RemoteTeamCommandResult) => void }>();
  let target: { hostId: string; hostPublicKey: string } | null = null;
  const cancel = () => {
    for (const [commandId, entry] of pending) {
      entry.resolve({ commandId, ok: false, error: sourceText("error.remote.serverConnectionReplaced") });
    }
    pending.clear();
  };
  return {
    send(command: RemoteTeamCommand): Promise<RemoteTeamCommandResult> {
      if (command.type === "disconnect") {
        cancel();
        target = null;
      } else if (command.type === "connect") {
        if (target?.hostId !== command.hostId || target.hostPublicKey !== command.hostPublicKey) cancel();
        // A foreground refresh may reuse a healthy peer. Do not reject its live RPCs;
        // the peer itself rejects them if this turns out to require a reconnect.
        target = { hostId: command.hostId, hostPublicKey: command.hostPublicKey };
      }
      return new Promise((resolve) => {
        pending.set(command.id, { command, resolve });
        deliver(command);
      });
    },
    receive(result: RemoteTeamCommandResult) {
      const entry = pending.get(result.commandId);
      if (!entry) return;
      pending.delete(result.commandId);
      entry.resolve(result);
    },
    /** The commands that have no result yet, in the order they were sent. */
    outstanding: (): RemoteTeamCommand[] => [...pending.values()].map((entry) => entry.command),
    dispose: cancel,
  };
}

function decodeRemoteFileUpload(value: unknown): RemoteFileUpload | null {
  if (!isDynamicRecord(value) || !isString(value.name) || !isString(value.mimeType) || !isString(value.base64))
    return null;
  const maxBytes = value.maxBytes;
  if (!(maxBytes === undefined || isNumber(maxBytes))) return null;
  return {
    name: value.name,
    mimeType: value.mimeType,
    base64: value.base64,
    ...(maxBytes === undefined ? {} : { maxBytes }),
  };
}

/**
 * Reads a command that crossed the native/DOM bridge as JSON. `command` is null when the value is not
 * a command; `commandId` is then its ID when it has one, so the page can still answer it.
 */
export function decodeRemoteTeamCommand(value: unknown): {
  command: RemoteTeamCommand | null;
  commandId: string | null;
} {
  if (!isDynamicRecord(value) || !isString(value.id)) return { command: null, commandId: null };
  const id = value.id;
  const invalid = { command: null, commandId: id };
  if (value.type === "disconnect") return { command: { id, type: "disconnect" }, commandId: id };
  if (value.type === "connect")
    return isString(value.hostId) && isString(value.hostPublicKey)
      ? { command: { id, type: "connect", hostId: value.hostId, hostPublicKey: value.hostPublicKey }, commandId: id }
      : invalid;
  if (value.type !== "request" || !isString(value.method) || !isString(value.path)) return invalid;
  const timeoutMs = value.timeoutMs;
  if (!(timeoutMs === undefined || isNumber(timeoutMs))) return invalid;
  const upload = value.upload === undefined ? undefined : decodeRemoteFileUpload(value.upload);
  if (upload === null) return invalid;
  let body: TeamProtocolV2Json;
  try {
    body = decodeTeamProtocolV2Json(value.body);
  } catch {
    return invalid;
  }
  return {
    command: {
      id,
      type: "request",
      method: value.method,
      path: value.path,
      body,
      ...(upload ? { upload } : {}),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
    commandId: id,
  };
}

export interface RemoteTeamConnectionUpdate {
  hostId: string;
  state: "connecting" | "online" | "offline";
  message: string | null;
  /**
   * Set when no reconnect can fix this failure, because the two ends disagree about the wire rather
   * than about whether there is one. A consumer that retries every offline update has to be told
   * the difference, or it retries into the same frame forever.
   */
  code?: "protocol_error" | "session_revoked";
  /** The code a user can copy for `message`, such as `signal/host_busy`. */
  reference?: string;
  resync?: boolean;
  /**
   * With `state: "connecting"`: the host is not connected to Signal. Signal holds this attempt and
   * continues it when the host connects, so the consumer must not start another attempt.
   */
  hostOffline?: true;
}

/**
 * One step of a connection, for the support log on the device. It names no ticket, token, address,
 * candidate or content: `detail` is a fixed state, a number, or the English error the peer reports.
 */
export interface RemoteTeamDiagnostic {
  hostId: string;
  step:
    | "signal-open"
    | "signal-closed"
    | "signal-ready"
    | "signal-retry"
    | "host-waiting"
    | "path-check"
    | "event-reset"
    | "event-gap"
    | "event-skipped"
    | "peer-state"
    | "route"
    | "ice-recovery"
    | "channels-open"
    | "authenticated"
    | "direct"
    | "request-timeout"
    | "probe"
    | "replace"
    | "failed";
  detail?: string;
}

/** How much of one upload command's file has been sent. */
export interface RemoteUploadProgress {
  commandId: string;
  sent: number;
  total: number;
}

export interface RemoteTeamPeerActions {
  onHostStreamData?: (data: string | ArrayBuffer) => void;
  /** Hears upload progress, at most once per whole percent. Optional, and never affects the upload. */
  onUploadProgress?: (progress: RemoteUploadProgress) => Promise<void>;
  onAccountProfileChanged?: () => Promise<void>;
  /** The account's server list changed on another device of this account. */
  onAccountServersChanged?: () => Promise<void>;
  /** `existingSessionId` is a session kept from a failed attempt on the same host; reuse it when it is still active. */
  getBootstrap: (
    hostId: string,
    clientPublicKey: string,
    existingSessionId: string | null,
  ) => Promise<RemoteTeamBootstrapPayload>;
  endSession: (sessionId: string) => Promise<void>;
  onConnectionUpdate: (update: RemoteTeamConnectionUpdate) => Promise<void>;
  /** Hears connection steps. Optional, and never affects the connection. */
  onDiagnostic?: (diagnostic: RemoteTeamDiagnostic) => Promise<void>;
  /** The platform reported that the network came back. A consumer that waits to retry can retry now. */
  onNetworkRestored?: () => Promise<void>;
  onTeamEvent: (hostId: string, event: RemoteTeamEvent) => Promise<void>;
}
interface ActionsRef {
  current: RemoteTeamPeerActions;
}
type ChannelKind = "rpc" | "events" | "files" | "desktop";

interface PendingRequest {
  method: string;
  path: string;
  resolve: (value: { status: number; body: TeamProtocolV2Json }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The answer arrived; only its file can still be on the way. No deadline of this request runs. */
  answered?: true;
}

interface PeerState {
  generation: number;
  hostId: string;
  hostPublicKey: string;
  sessionId: string;
  ticket: string;
  resumeToken: string | null;
  signalUrl: string;
  socket: WebSocket | null;
  markSignalReplaced: (() => void) | null;
  signalLock: Semaphore.Semaphore;
  connectionId: string | null;
  connection: RTCPeerConnection | null;
  channels: Partial<Record<ChannelKind, RTCDataChannel>>;
  decoders: Partial<Record<ChannelKind, TeamWebRtcPayloadDecoder>>;
  identity: Ed25519Identity;
  clientPublicKey: string;
  clientNonce: string;
  hostNonce: string | null;
  binding: { clientFingerprint: string; hostFingerprint: string } | null;
  authenticated: boolean;
  closed: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  turnRefreshTimer: ReturnType<typeof setTimeout> | null;
  /** When the TURN credentials must be renewed. Background time does not move it. */
  turnRefreshDueAt: number;
  iceServers: RTCIceServer[];
  /** Set by `renewSignal`: the path can be dead while the connection still reports `connected`. */
  restartIceOnReady: boolean;
  lastEventSequence: number;
  needsResync: boolean;
  connected: Deferred.Deferred<void, RemotePeerError> | null;
  readonly abort: AbortController;
  connectedTimer: ReturnType<typeof setTimeout> | null;
  disconnectedTimer: ReturnType<typeof setTimeout> | null;
  iceRecoveryTimer: ReturnType<typeof setTimeout> | null;
  /** Signal holds this socket until the host connects. The connect deadline starts at `ready`. */
  waitingForHost: boolean;
  hostWaitTimer: ReturnType<typeof setTimeout> | null;
  /**
   * Signal sent `ready` on the current socket. Signal gives each `hello` a new connection ID, so a
   * frame sent before `ready` carries the old ID, and Signal rejects it.
   */
  signalReady: boolean;
  /** The host answered a request on this peer, so its channels worked after authentication. */
  answeredRequest: boolean;
  /** The ICE restarts that this peer offered on its connection. The host drops it after 10. */
  iceRestarts: number;
  /** A quiet replacement of this peer is waiting or running. */
  replacing: boolean;
  /** The close code of the last Signal socket, so a connection timeout can name it. */
  lastSignalClose: number | null;
  /** When the last frame arrived on the rpc channel, and the frames that arrived and wait to be read. */
  rpcFrameAt: number;
  rpcFramesWaiting: number;
  /** When the last frame arrived on any channel. The heartbeat probes a peer that heard nothing for a while. */
  inboundAt: number;
  heartbeatTimer: ReturnType<typeof setTimeout> | null;
  /** The host offered a relay or server-reflexive candidate: a path this device can reach. */
  remoteRoutable: boolean;
  /** When the running heartbeat check was armed. A check far past its time shows a page that did not run. */
  heartbeatArmedAt: number;
  /** The check whose probe runs now, or null. One probe runs at a time. */
  probing: "heartbeat" | "read-timeout" | null;
  /** Why this peer failed, when a check of this client found it. A failure reference names the rest. */
  failureReason: ConnectionReportReason | null;
  /** The candidate types of the selected pair, for the connection report. */
  route: string | null;
  hostProtocol?: number;
  /** The host's direct endpoint from the ticket answer, or null. */
  directUrl: string | null;
  directOnly: boolean;
  /** Direct attempts made again on this session while the host takes direct connections only. */
  directRetries: number;
  /** The direct socket while its handshake runs, and the link once the keys are set. */
  directPending: PendingDirectSocket | null;
  direct: DirectLink | null;
  directTimers: ReturnType<typeof setTimeout>[];
  reauthTimer: ReturnType<typeof setTimeout> | null;
  /** When the next `reauth` is due. Background time does not move it. */
  reauthDueAt: number;
  /** One `reauthenticate` call runs at a time per peer. */
  reauthenticating: boolean;
  /** The frames of each channel run one at a time, in the order they arrive. */
  handled: Partial<Record<ChannelKind, Promise<void>>>;
}

const CHANNELS: ChannelKind[] = ["rpc", "events", "files", "desktop"];
/** How long a peer with a lost ICE path can recover before it is replaced with a new session. */
const DISCONNECT_GRACE_MS = 15_000;
/** ICE often recovers a short loss by itself. After this wait, the peer restarts ICE. */
const ICE_RESTART_DELAY_MS = 2_000;
/** A Signal socket from before a network change can read as open and deliver nothing. */
const SIGNAL_RENEW_DELAY_MS = 8_000;
/** A socket that waits for the host is renewed with its resume token, so a dead socket does not wait forever. */
const HOST_WAIT_RENEW_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10 * 60_000 + 30_000;
/**
 * A request whose deadline passes while answers still arrive waits on: frames on the rpc channel, or
 * data on the path, show that the host answers and that this answer can be behind others. Each check
 * after the deadline needs new progress. A request never waits longer than this after its send.
 */
const ANSWER_PROGRESS_LIMIT_MS = 60_000;
const ANSWER_PROGRESS_RECHECK_MS = 1_000;
/** An rpc frame this recent is progress. A TURN path can hold a frame for seconds while SCTP sends it again. */
const RPC_PROGRESS_MS = 5_000;
/** Path data in one check that is more than ICE consent checks and SCTP heartbeats. */
const PATH_PROGRESS_BYTES = 2_048;
/**
 * The host drops a connection at its 11th ICE restart (`maximumIceRestarts` in the host's WebRTC page),
 * because Chromium keeps the sockets of every ICE generation. A healthy path that would restart more
 * often than this is replaced quietly instead: a relayed path restarts at each TURN refresh, so a
 * connection reached the limit after about 7.5 hours and then dropped. Two restarts stay for a lost path.
 */
const ICE_RESTART_BUDGET = 8;
/** A quiet replacement waits this long at most for the writes in flight. */
const REPLACE_WAIT_FOR_WRITES_MS = 10 * 60_000;
const REPLACE_RECHECK_MS = 5_000;
/**
 * The host gets no answer to its ICE consent checks while the phone is suspended, and stops using a
 * path that did not answer for 30 s (RFC 7675). A longer absence needs an ICE restart.
 */
const ICE_CONSENT_TIMEOUT_MS = 30_000;
/** After a return from that long, frames within this time show a path that still works. */
const RETURN_DELIVERY_CHECK_MS = 1_500;
/**
 * Signal closes a socket that sent nothing for 120 s, and tells the host to drop its connection 30 s
 * later. After this long away from the app the host has dropped it, so the peer is replaced, not
 * resumed. The margin covers the seconds before iOS suspends the app.
 */
export const REMOTE_PEER_LOST_AFTER_MS = 160_000;

/**
 * The Team API protocols that a client of this peer reads: the WebRTC peer of protocol 3 and the
 * request and event codecs up to protocol 8. A host whose range misses all of them needs an update
 * of one side (`teamProtocolUpdateDirection`).
 */
export const REMOTE_PEER_PROTOCOLS = { minimum: TEAM_PROTOCOL_V3, maximum: TEAM_PROTOCOL_V8 } as const;
/**
 * A connected peer that received nothing on any channel for this long sends the compatibility probe.
 * A path can stop delivering while both ends still read it as connected: the host then only queues
 * its events, and without this check the page waits for them until a read fails or the tab returns.
 * During a turn the events keep the peer busy, so an idle peer sends about one small read in this time.
 */
const HEARTBEAT_IDLE_MS = 30_000;
/** The heartbeat looks at the silence this often, so a dead path is found within the idle time and this. */
const HEARTBEAT_CHECK_MS = 5_000;
/**
 * The limit of a probe of the heartbeat or of a late read. `judgePath` fails it in seconds on a path
 * that brings nothing from the host, and waits up to this long only while the host still sends data,
 * so a host whose main process is busy does not lose its connections.
 */
const PROBE_TIMEOUT_MS = 60_000;
/** A host candidate line of a type that a device can reach through the internet. */
const ROUTABLE_CANDIDATE = /\btyp (?:relay|srflx|prflx)\b/u;
/** See `armRouteCheck`. ICE on a relay pair takes about 0.5 s; a failure on private addresses about 16 s. */
const ROUTE_CHECK_MS = 6_000;
/** A Signal socket opened for a ticket that does not come closes after this. */
const PREPARED_SIGNAL_LIFETIME_MS = 20_000;
/**
 * A direct socket must bring the host's key within this time, and finish the authentication within
 * `DIRECT_AUTH_MS`. On a path that answers in 160 ms both take well under a second; a host that does
 * not answer in time gets the WebRTC attempt at once, unless it takes direct connections only.
 */
const DIRECT_OPEN_MS = 2_500;
const DIRECT_AUTH_MS = 6_000;
/** After a failed direct attempt, the connects to that host use WebRTC first for this long. */
const DIRECT_RETRY_AFTER_MS = 5 * 60_000;
/** The pauses between direct attempts on a host that takes direct connections only: 0.5 s doubling to 4 s. */
const DIRECT_RETRY_FIRST_MS = 500;
const DIRECT_RETRY_MAX_MS = 4_000;
/** A `reauth` whose ticket call failed is tried again after this. The host waits 5 minutes in all. */
const DIRECT_REAUTH_RETRY_MS = 30_000;
/** The direct socket holds this much unsent data at most before a send waits. */
const DIRECT_BUFFER_HIGH_BYTES = 4 * 1024 * 1024;
const DIRECT_BUFFER_LOW_BYTES = 1024 * 1024;
/** Bulk file uploads pause earlier on a shared direct socket so RPC and event acks stay unblocked. */
const DIRECT_BULK_BUFFER_HIGH_BYTES = 2 * 1024 * 1024;
const DIRECT_BULK_BUFFER_LOW_BYTES = 512 * 1024;

class RemotePeerIO extends Context.Service<
  RemotePeerIO,
  {
    bootstrap(
      hostId: string,
      publicKey: string,
      sessionId: string | null,
    ): Effect.Effect<RemoteTeamBootstrapPayload, RemotePeerError>;
    connectionUpdate(update: RemoteTeamConnectionUpdate): Effect.Effect<void, RemotePeerError>;
    teamEvent(hostId: string, event: RemoteTeamEvent): Effect.Effect<void, RemotePeerError>;
  }
>()("@openbot/team-client/RemotePeerIO") {
  static layer(actions: ActionsRef) {
    return Layer.succeed(
      RemotePeerIO,
      RemotePeerIO.of({
        bootstrap: Effect.fn("RemotePeerIO.bootstrap")((hostId: string, publicKey: string, sessionId: string | null) =>
          peerCall(() => actions.current.getBootstrap(hostId, publicKey, sessionId)),
        ),
        connectionUpdate: Effect.fn("RemotePeerIO.connectionUpdate")((update: RemoteTeamConnectionUpdate) =>
          peerCall(() => actions.current.onConnectionUpdate(update)),
        ),
        teamEvent: Effect.fn("RemotePeerIO.teamEvent")((hostId: string, event: RemoteTeamEvent) =>
          peerCall(() => actions.current.onTeamEvent(hostId, event)),
        ),
      }),
    );
  }
}

/**
 * `downloadLimitBytes` is the largest file this peer accepts from the host. A phone keeps the 10 MB
 * default, because it holds the whole file in memory.
 * `waitForHost` asks Signal to hold an attempt while the host is offline, rather than fail it. The
 * consumer must handle the `hostOffline` update.
 */
export function createRemoteTeamPeer(
  actions: ActionsRef,
  options: {
    downloadLimitBytes?: number;
    waitForHost?: boolean;
    heartbeatIdleMs?: number;
    /**
     * Keeps the Signal address of the last ticket across starts of the app, so the first connect
     * opens its socket while the ticket is made. Without it, only later connects of this peer do.
     */
    signalUrlStore?: { read(): string | null; write(url: string): void };
    /**
     * Keeps each host's direct address across starts of the app, so the first connect opens the
     * direct socket while the ticket is made. Without it, only later connects of this peer do.
     */
    directUrlStore?: { read(hostId: string): string | null; write(hostId: string, url: string | null): void };
    /** How often a direct connection proves its session again. Tests shorten it. */
    directReauthIntervalMs?: number;
  } = {},
) {
  const heartbeatIdleMs = options.heartbeatIdleMs ?? HEARTBEAT_IDLE_MS;
  const heartbeatCheckMs = Math.min(HEARTBEAT_CHECK_MS, Math.max(100, Math.floor(heartbeatIdleMs / 3)));
  const runtime = ManagedRuntime.make(RemotePeerIO.layer(actions));
  const workScope = Scope.makeUnsafe();
  const running = new Set<Promise<unknown>>();

  function runPeerEffect<A, E>(operation: Effect.Effect<A, E, RemotePeerIO>): Promise<A> {
    const pending = runtime.runPromise(Effect.result(operation)).then((result) => {
      if (Result.isFailure(result)) throw result.failure;
      return result.success;
    });
    running.add(pending);
    return pending.finally(() => running.delete(pending));
  }

  let active = true;
  /** When the consumer last made this peer inactive, such as when the app went to the background. */
  let inactiveSince: number | null = null;
  let peer: PeerState | null = null;
  // Keep the rate-limit wait when recovery replaces a peer or the app returns to the foreground.
  let signalRetryAt = 0;
  let generation = 0;
  const pendingRequests = new Map<string, PendingRequest>();
  /** Requests other than reads that have not ended, uploads included. A quiet replacement waits for them. */
  let writesInFlight = 0;
  /** Rejects the request that waits on an uploaded body, by the body's transfer. */
  const uploadRequests = new Map<string, (error: Error) => void>();
  const files = createRemoteFileSender(
    (data) =>
      Effect.suspend(() => {
        const state = peer;
        if (!state || !isPeerOnline(state))
          return Effect.fail(new RemotePeerError({ message: sourceText("error.remote.selectedServerOffline") }));
        return sendPayload(state, "files", data);
      }),
    () => createTeamRequestId((size) => crypto.getRandomValues(new Uint8Array(size))),
    // The host refused the body after it was all sent: end the request now, not after its wait.
    (transferId) => uploadRequests.get(transferId)?.(new Error(sourceText("error.remote.attachmentRejected"))),
  );
  const downloads = createRemoteFileReceiver(
    (data) =>
      Effect.suspend(() => {
        const state = peer;
        if (!state || !isPeerOnline(state))
          return Effect.fail(new RemotePeerError({ message: sourceText("error.remote.selectedServerOffline") }));
        return sendPayload(state, "files", data);
      }),
    options.downloadLimitBytes === undefined ? {} : { maxBytes: options.downloadLimitBytes },
  );
  const closingSessions = new Map<string, Deferred.Deferred<void>>();
  // A failed attempt keeps its session for the next attempt on the same host. Ending it each time
  // made every recovery attempt a create, a ticket and an end on the account Worker.
  let retainedSession: { hostId: string; sessionId: string } | null = null;
  /** The capabilities of the host that answered the last compatibility read. */
  let hostSupport: { hostId: string; capabilities: readonly string[] } | null = null;
  /** The recoveries of this peer by reason, and the last one, which the next connection reports to its host. */
  const recoveries = new Map<string, number>();
  let recoveryTotal = 0;
  let pendingReport: { hostId: string; reason: string; failedAt: number; route: string | null } | null = null;
  /** The Signal address of the last ticket. */
  let lastSignalUrl: string | null = null;
  /**
   * A Signal socket opened while the ticket is made, at the address of the last ticket. The attempt
   * takes it when its ticket names the same address, and sends `hello` on it; it closes otherwise.
   */
  let preparedSignal: { url: string; socket: WebSocket; timer: ReturnType<typeof setTimeout> } | null = null;
  function prepareSignal(url: string): void {
    dropPreparedSignal();
    if (Date.now() < signalRetryAt) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      return;
    }
    const prepared = {
      url,
      socket,
      timer: setTimeout(() => {
        if (preparedSignal === prepared) dropPreparedSignal();
      }, PREPARED_SIGNAL_LIFETIME_MS),
    };
    const lost = () => {
      if (preparedSignal === prepared) {
        clearTimeout(prepared.timer);
        preparedSignal = null;
      }
    };
    socket.onclose = lost;
    socket.onerror = lost;
    preparedSignal = prepared;
  }
  function dropPreparedSignal(): void {
    const prepared = preparedSignal;
    preparedSignal = null;
    if (!prepared) return;
    clearTimeout(prepared.timer);
    prepared.socket.onclose = null;
    prepared.socket.onerror = null;
    try {
      prepared.socket.close();
    } catch {
      // A socket that cannot close is already gone.
    }
  }
  /** The prepared socket for `url`, when it is still opening or open. */
  function takePreparedSignal(url: string): WebSocket | null {
    const prepared = preparedSignal;
    if (!prepared || prepared.url !== url) {
      dropPreparedSignal();
      return null;
    }
    preparedSignal = null;
    clearTimeout(prepared.timer);
    prepared.socket.onclose = null;
    prepared.socket.onerror = null;
    const state = prepared.socket.readyState;
    if (state === WebSocket.CONNECTING || state === WebSocket.OPEN) return prepared.socket;
    return null;
  }

  /** The direct address of each host from its last ticket answer; null when it had none. */
  const lastDirectUrl = new Map<string, string | null>();
  /** When a direct attempt to each host last failed. Those connects use WebRTC first for a while. */
  const directFailedAt = new Map<string, number>();
  /** A direct socket opened while the ticket is made, at the host's last direct address. */
  let preparedDirect: { hostId: string; socket: PendingDirectSocket; timer: ReturnType<typeof setTimeout> } | null =
    null;
  const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
  function directHint(hostId: string): string | null {
    if (lastDirectUrl.has(hostId)) return lastDirectUrl.get(hostId) ?? null;
    try {
      return options.directUrlStore?.read(hostId) ?? null;
    } catch {
      return null;
    }
  }
  function rememberDirectUrl(hostId: string, url: string | null): void {
    if (lastDirectUrl.get(hostId) === url) return;
    lastDirectUrl.set(hostId, url);
    try {
      options.directUrlStore?.write(hostId, url);
    } catch {
      // The address helps only the next start.
    }
  }
  function directPreferred(hostId: string): boolean {
    const failedAt = directFailedAt.get(hostId);
    return failedAt === undefined || Date.now() - failedAt >= DIRECT_RETRY_AFTER_MS;
  }
  function prepareDirect(hostId: string, url: string): void {
    dropPreparedDirect();
    let socket: PendingDirectSocket;
    try {
      socket = openDirectSocket(url, randomBytes);
    } catch {
      return;
    }
    const prepared = {
      hostId,
      socket,
      timer: setTimeout(() => {
        if (preparedDirect === prepared) dropPreparedDirect();
      }, PREPARED_SIGNAL_LIFETIME_MS),
    };
    preparedDirect = prepared;
  }
  function dropPreparedDirect(): void {
    const prepared = preparedDirect;
    preparedDirect = null;
    if (!prepared) return;
    clearTimeout(prepared.timer);
    prepared.socket.close();
  }
  function takePreparedDirect(hostId: string, url: string): PendingDirectSocket | null {
    const prepared = preparedDirect;
    if (!prepared || prepared.hostId !== hostId || prepared.socket.url !== url) {
      dropPreparedDirect();
      return null;
    }
    preparedDirect = null;
    clearTimeout(prepared.timer);
    return prepared.socket;
  }

  return {
    async sendHostStreamData(data: string | ArrayBuffer) {
      const state = peer;
      if (!state || !isPeerOnline(state)) throw new Error(sourceText("error.remote.hostConnectionOffline"));
      await runPeerEffect(sendPayload(state, "desktop", data));
    },
    cancelUpload: () => runPeerEffect(files.cancelUpload()),
    /** Tells the host which agent this member is writing to. The host clears it after a few seconds. */
    setTyping(agentId: string | null, typing: boolean) {
      const state = peer;
      if (!state || !isPeerOnline(state)) return;
      void runPeerEffect(sendEventControl(state, { type: "team-typing", agentId, typing })).catch(() => undefined);
    },
    /**
     * Asks the host for its runtime snapshot (pending approvals, prompts and takeovers) on the event
     * channel. For a client that lost events: the snapshot replaces what those events carried.
     */
    requestRuntimeSnapshot() {
      const state = peer;
      if (!state || !isPeerOnline(state)) return;
      void runPeerEffect(sendEventControl(state, { type: "runtime-snapshot-request" })).catch(() => undefined);
    },
    /**
     * The consumer found that events stopped while the host still worked, such as a turn that the host
     * finished with no event here. The rpc channel can still work, so no probe finds it. The peer is
     * replaced quietly, as before the ICE restart limit: the host starts a new event stream, and the
     * consumer gets an `online` update with `resync` at the end.
     */
    replace(reason: Extract<ConnectionReportReason, "event-stall">) {
      const state = peer;
      if (!active || !state || state.replacing || !isPeerOnline(state)) return;
      noteRecovery(state, reason);
      replaceQuietly(state, actions, reason);
    },
    execute: (command: RemoteTeamCommand) => runPeerEffect(executeCommand(command, actions)),
    dispose: async () => {
      active = false;
      dropPreparedSignal();
      dropPreparedDirect();
      await runPeerEffect(closePeer(actions.current.endSession));
      await runPeerEffect(releaseRetainedSession(actions.current.endSession));
      // SDK calls may not support cancellation. Drain them so a late bootstrap
      // can end its session, and pending mutations keep their existing result.
      await Promise.allSettled([...running]);
      await runPeerEffect(Scope.close(workScope, Exit.void));
      await runtime.dispose();
    },
    setActive(value: boolean) {
      const now = Date.now();
      const away = value && !active && inactiveSince !== null ? now - inactiveSince : 0;
      if (!value && active) inactiveSince = now;
      if (value) inactiveSince = null;
      active = value;
      const state = peer;
      if (!state) return;
      if (!active) {
        if (state.reconnectTimer !== null) clearTimeout(state.reconnectTimer);
        if (state.turnRefreshTimer !== null) clearTimeout(state.turnRefreshTimer);
        if (state.disconnectedTimer !== null) clearTimeout(state.disconnectedTimer);
        if (state.iceRecoveryTimer !== null) clearTimeout(state.iceRecoveryTimer);
        if (state.hostWaitTimer !== null) clearTimeout(state.hostWaitTimer);
        if (state.reauthTimer !== null) clearTimeout(state.reauthTimer);
        state.reauthTimer = null;
        state.hostWaitTimer = null;
        state.disconnectedTimer = null;
        state.iceRecoveryTimer = null;
        state.reconnectTimer = null;
        state.turnRefreshTimer = null;
        stopHeartbeat(state);
        // The host can commit a sent write while the app is inactive. Keep its
        // response registered so the caller does not offer to send it again.
        state.needsResync ||= [...pendingRequests.values()].some(
          (request) => request.method === "GET" || request.method === "HEAD",
        );
        rejectRequests(new Error(sourceText("error.remote.appInBackground")), true);
        if (!state.authenticated) failPeer(state, new Error(sourceText("error.remote.appInBackground")), actions);
        else rejectConnection(state, new Error(sourceText("error.remote.appInBackground")));
      } else {
        if (away >= REMOTE_PEER_LOST_AFTER_MS && state.authenticated) {
          // The host has dropped this connection. Close it without an offline update: the consumer
          // connects on each return, and that connect starts the new peer on the same session. A
          // resume hello would only renew an expired token through the account service, and a read
          // would wait for its timeout on the dead path.
          void runPeerEffect(closePeer(actions.current.endSession, true));
        } else if (canRecoverPeer(state)) {
          recoverIce(state, actions, 0);
        } else if (!isPeerOnline(state)) {
          failPeer(state, new Error(sourceText("error.remote.desktopRestoreNeeded")), actions);
        } else if (state.direct) {
          // A direct socket has no Signal or TURN state. After a long absence its TCP path can be
          // dead while it reads as open, so the probe tells: it fails a dead socket in seconds.
          state.needsResync = false;
          state.inboundAt = now;
          armHeartbeat(state);
          resumeReauth(state);
          if (away >= ICE_CONSENT_TIMEOUT_MS) probe(state, "heartbeat");
        } else {
          resumeTurnRefresh(state);
          // The host may have stopped using the path. A renewed socket restarts ICE on its `ready`: the
          // path comes back, or the answer of a host that dropped the connection fails the peer at once.
          // A path that still delivers frames, such as the answer of a large read in flight, keeps its
          // ICE: a restart then stalls SCTP for seconds (react-native-webrtc). The check waits a moment
          // for those frames first.
          if (away >= ICE_CONSENT_TIMEOUT_MS) {
            const returnedAt = now;
            if (!state.socket) openSignal(state, actions);
            setTimeout(() => {
              if (!active || state.closed || peer !== state || !isPeerOnline(state)) return;
              if (state.inboundAt > returnedAt) return;
              renewSignal(state, actions);
            }, RETURN_DELIVERY_CHECK_MS);
          } else if (!state.socket) openSignal(state, actions);
          // The recovery owner reloads workspace reads on every foreground return.
          // Do not request a second reload for reads canceled on background entry.
          state.needsResync = false;
          // The time away is not silence of the path.
          state.inboundAt = now;
          armHeartbeat(state);
        }
      }
    },
    /**
     * The page shows again. A page that the platform froze (a locked phone, a computer that slept) can
     * run its visibility handler before its late timers. When the heartbeat check is far past its
     * time, the peer fails now, so the consumer reconnects at once instead of probing a dead path.
     * True when the peer failed. A page that only ran its timers slowly keeps its peer.
     */
    pageResumed(): boolean {
      const state = peer;
      if (!active || !state || state.heartbeatTimer === null) return false;
      return failIfSuspended(state);
    },
    /**
     * The platform saw the network come back, such as after a dead zone on mobile data. The path
     * and the Signal socket from before can both be dead, so renew the socket: its `ready` restarts
     * ICE on the authenticated peer. An attempt that is still connecting keeps its own deadline.
     */
    networkRestored() {
      const state = peer;
      // A direct socket from before the change can read as open and deliver nothing: the probe tells.
      if (active && state && !state.closed && state.direct) {
        if (isPeerOnline(state)) probe(state, "heartbeat");
      } else if (active && state && !state.closed && (state.authenticated || state.waitingForHost))
        renewSignal(state, actions);
      void runPeerEffect(peerCall(() => actions.current.onNetworkRestored?.())).catch(() => undefined);
    },
  };
  function diagnosticCall(state: PeerState, step: RemoteTeamDiagnostic["step"], detail?: string) {
    const diagnostic: RemoteTeamDiagnostic = { hostId: state.hostId, step, ...(detail ? { detail } : {}) };
    return peerCall(() => actions.current.onDiagnostic?.(diagnostic));
  }

  /** For native callbacks. Effect code yields `notify(diagnosticCall(...))` instead. */
  function diagnose(state: PeerState, step: RemoteTeamDiagnostic["step"], detail?: string): void {
    void runPeerEffect(diagnosticCall(state, step, detail)).catch(() => undefined);
  }

  /** Starts a consumer callback in the peer's work scope without waiting for it; a failure is ignored. */
  function notify<A, E>(operation: Effect.Effect<A, E, RemotePeerIO>) {
    return Effect.forkIn(operation.pipe(Effect.ignore), workScope, { startImmediately: true });
  }

  /** The candidate types of the selected pair, such as `relay/udp -> host/udp`. Never the addresses. */
  function reportRoute(state: PeerState, connection: RTCPeerConnection) {
    return Effect.fn("RemotePeer.reportRoute")(function* () {
      const pair = selectedCandidates(yield* peerCall(() => connection.getStats()));
      if (!pair) return;
      state.route = `${candidateRoute(pair.local)} -> ${candidateRoute(pair.remote)}`;
      yield* notify(diagnosticCall(state, "route", state.route));
    })();
  }

  function candidateRoute(candidate: { candidateType?: string; protocol?: string } | undefined): string {
    return `${candidate?.candidateType ?? "unknown"}/${candidate?.protocol ?? "unknown"}`;
  }

  /** The candidate pair that carries the data, or undefined before ICE selects one. */
  function selectedPair(stats: RTCStatsReport) {
    const reports = [...stats.values()];
    const transport = reports.find((report) => report.type === "transport" && report.selectedCandidatePairId);
    return (
      (transport ? stats.get(transport.selectedCandidatePairId) : undefined) ??
      reports.find((report) => report.type === "candidate-pair" && report.state === "succeeded" && report.nominated)
    );
  }

  /** The two candidates of the pair that carries the data, or null before ICE selects one. */
  function selectedCandidates(stats: RTCStatsReport) {
    const pair = selectedPair(stats);
    return pair ? { local: stats.get(pair.localCandidateId), remote: stats.get(pair.remoteCandidateId) } : null;
  }

  /** The data bytes of the selected pair and its round-trip time. Null when there is no pair or no stats. */
  function sentOnPath(connection: RTCPeerConnection) {
    return peerCall(() => connection.getStats()).pipe(
      Effect.map((stats) => {
        const pair = selectedPair(stats);
        if (!pair) return null;
        const rtt = Number(pair.currentRoundTripTime);
        return {
          bytesSent: Number(pair.bytesSent) || 0,
          bytesReceived: Number(pair.bytesReceived) || 0,
          rttMs: Number.isFinite(rtt) ? rtt * 1000 : null,
        };
      }),
      Effect.catch(() => Effect.succeed(null)),
    );
  }

  /** Whether the path goes through a TURN server, whose allocation keeps the credentials it was made with. */
  function usesRelay(connection: RTCPeerConnection) {
    return peerCall(() => connection.getStats()).pipe(
      Effect.map((stats) => {
        const pair = selectedCandidates(stats);
        // With no pair to read, restart: a relayed path stops when its credentials expire.
        return !pair || pair.local?.candidateType === "relay" || pair.remote?.candidateType === "relay";
      }),
      Effect.catch(() => Effect.succeed(true)),
    );
  }

  function isPeerOnline(state: PeerState): boolean {
    if (state.direct) return state.authenticated && state.direct.open;
    return (
      state.authenticated &&
      state.connection?.connectionState === "connected" &&
      CHANNELS.every((kind) => state.channels[kind]?.readyState === "open")
    );
  }
  function canRecoverPeer(state: PeerState): boolean {
    const connectionState = state.connection?.connectionState;
    // An authenticated peer is `connecting` only during an ICE restart. A direct socket has no ICE to restart.
    return (
      !state.direct &&
      state.authenticated &&
      (connectionState === "disconnected" || connectionState === "failed" || connectionState === "connecting") &&
      CHANNELS.every((kind) => state.channels[kind]?.readyState === "open")
    );
  }

  /**
   * A lost ICE path, such as a phone that moved from Wi-Fi to mobile data, keeps the authenticated
   * session. Restart ICE on the current Signal socket first. If the path is still lost, open a new
   * socket, because the old one can be half-open after a network change; its `ready` restarts ICE
   * again. Only the grace deadline replaces the peer.
   */
  function recoverIce(state: PeerState, actions: ActionsRef, delay: number): void {
    scheduleDisconnectedCheck(state, actions);
    if (!active || state.iceRecoveryTimer !== null) return;
    diagnose(state, "ice-recovery", `in ${delay} ms`);
    // A restart moves the state to `connecting`, so wait for `online`, not for `disconnected`.
    const canContinue = () => active && !state.closed && peer === state && state.authenticated && !isPeerOnline(state);
    state.iceRecoveryTimer = setTimeout(() => {
      state.iceRecoveryTimer = null;
      if (!canContinue()) return;
      // A socket that did not get `ready` yet restarts ICE when `ready` arrives.
      if (canSignal(state)) void runPeerEffect(restartIce(state)).catch(() => undefined);
      else if (!state.socket) renewSignal(state, actions);
      state.iceRecoveryTimer = setTimeout(() => {
        state.iceRecoveryTimer = null;
        if (canContinue()) renewSignal(state, actions);
      }, SIGNAL_RENEW_DELAY_MS);
    }, delay);
  }

  function renewSignal(state: PeerState, actions: ActionsRef): void {
    if (state.reconnectTimer !== null) clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    const socket = state.socket;
    state.restartIceOnReady = true;
    // Mark replaced and clear first, so queued frames from this socket are ignored and the
    // close handler does not schedule a second reconnect.
    state.markSignalReplaced?.();
    state.markSignalReplaced = null;
    state.socket = null;
    socket?.close();
    openSignal(state, actions);
  }

  function scheduleDisconnectedCheck(state: PeerState, actions: ActionsRef): void {
    if (!active || state.disconnectedTimer !== null) return;
    state.disconnectedTimer = setTimeout(() => {
      state.disconnectedTimer = null;
      if (!isPeerOnline(state)) failPeer(state, iceFailure(state.connection?.connectionState), actions);
    }, DISCONNECT_GRACE_MS);
  }

  function resyncIfNeeded(state: PeerState, actions: ActionsRef): void {
    if (!active || !isPeerOnline(state) || !state.needsResync) return;
    state.needsResync = false;
    void runPeerEffect(
      peerCall(() =>
        actions.current.onConnectionUpdate({ hostId: state.hostId, state: "online", message: null, resync: true }),
      ),
    );
  }

  function executeCommand(
    command: RemoteTeamCommand,
    actions: ActionsRef,
  ): Effect.Effect<RemoteTeamCommandResult, RemotePeerError, RemotePeerIO> {
    return Effect.fn("RemotePeer.executeCommand")(function* () {
      let commandGeneration = generation;
      const result = yield* Effect.gen(function* () {
        if (command.type === "connect") {
          if (!active) return yield* new RemotePeerError({ message: sourceText("error.remote.appInBackground") });
          if (peer && peer.hostId === command.hostId && peer.hostPublicKey === command.hostPublicKey) {
            if (canRecoverPeer(peer)) {
              const recovering = peer;
              recoverIce(recovering, actions, 0);
              recovering.connected ??= Deferred.makeUnsafe<void, RemotePeerError>();
            }
            if (peer.connected) {
              const connected = peer.connected;
              yield* Deferred.await(connected);
              return { commandId: command.id, ok: true };
            }
          }
          if (
            peer &&
            isPeerOnline(peer) &&
            peer.hostId === command.hostId &&
            peer.hostPublicKey === command.hostPublicKey
          ) {
            return { commandId: command.id, ok: true };
          }
          // Tear down locally now; connectPeer only waits for this host's cleanup.
          yield* Effect.forkIn(closePeer(actions.current.endSession), workScope, {
            startImmediately: true,
            uninterruptible: true,
          });
          commandGeneration = generation + 1;
          yield* connectPeerEffect(command.hostId, command.hostPublicKey, actions);
          return { commandId: command.id, ok: true };
        }
        if (command.type === "disconnect") {
          yield* closePeer(actions.current.endSession);
          yield* releaseRetainedSession(actions.current.endSession);
          return { commandId: command.id, ok: true };
        }
        let reported = -1;
        const response = yield* requestEffect(
          command.method,
          command.path,
          command.body,
          command.upload,
          (sent, total) => {
            const percent = total > 0 ? Math.floor((sent / total) * 100) : 100;
            if (percent === reported) return;
            reported = percent;
            void runPeerEffect(
              peerCall(() => actions.current.onUploadProgress?.({ commandId: command.id, sent, total })),
            ).catch(() => undefined);
          },
          command.timeoutMs,
        );
        return { commandId: command.id, ok: true, status: response.status, body: response.body };
      }).pipe(Effect.result);
      if (Result.isSuccess(result)) return result.success;
      const error = result.failure;
      {
        const message = error.message;
        const reference = failureReference(error);
        const referenceField = reference ? { reference } : {};
        if (command.type === "connect" && commandGeneration === generation) {
          yield* RemotePeerIO.use((io) =>
            io.connectionUpdate({ hostId: command.hostId, state: "offline", message, ...referenceField }),
          );
        }
        return {
          commandId: command.id,
          ok: false,
          error: message,
          ...referenceField,
        };
      }
    })();
  }

  /** `quiet` replaces a working connection: the consumer gets no `connecting` update for it. */
  function connectPeerEffect(hostId: string, hostPublicKey: string, actions: ActionsRef, quiet = false) {
    return Effect.fn("RemotePeer.connectPeer")(function* () {
      if (!active) return yield* new RemotePeerError({ message: sourceText("error.remote.appInBackground") });
      const currentGeneration = ++generation;
      if (!quiet) yield* RemotePeerIO.use((io) => io.connectionUpdate({ hostId, state: "connecting", message: null }));
      const identity = yield* createEd25519Identity((size) => crypto.getRandomValues(new Uint8Array(size)));
      // The account API reuses an active logical session. A same-host bootstrap
      // must not race its revocation, even when failPeer already cleared `peer`.
      // Cleanup for a different host must never block switching servers.
      while (closingSessions.has(hostId)) {
        const closing = closingSessions.get(hostId);
        if (closing) yield* Deferred.await(closing);
      }
      if (currentGeneration !== generation || !active)
        return yield* new RemotePeerError({ message: sourceText("error.remote.connectionReplaced") });
      const clientPublicKey = identity.publicKeyPem;
      // The Signal socket opens while the account service makes the ticket: about one round trip and
      // the TLS set-up less before the `hello`.
      // The host's direct socket, or else the Signal socket, opens while the account service makes
      // the ticket. A host with a direct address uses it first; Signal is then only the fallback.
      const directAddress = directHint(hostId);
      if (directAddress && directPreferred(hostId)) prepareDirect(hostId, directAddress);
      else {
        const signalHint = lastSignalUrl ?? options.signalUrlStore?.read() ?? null;
        if (signalHint) prepareSignal(signalHint);
      }
      const existingSessionId = retainedSession?.hostId === hostId ? retainedSession.sessionId : null;
      // Cleanup for a different host must never block switching servers.
      yield* Effect.forkIn(releaseRetainedSession(actions.current.endSession, hostId), workScope, {
        startImmediately: true,
        uninterruptible: true,
      });
      // A failed bootstrap keeps the session for the next attempt.
      const bootstrap = yield* RemotePeerIO.use((io) => io.bootstrap(hostId, clientPublicKey, existingSessionId)).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            dropPreparedSignal();
            dropPreparedDirect();
          }),
        ),
      );
      // A ticket answer without the direct address (the account service had not heard it again after a
      // host restart) keeps the last one: the attempt costs a few seconds if the host stopped listening,
      // and WebRTC follows. Forgetting it sent devices to WebRTC on a host that takes direct only.
      if (bootstrap.directUrl) rememberDirectUrl(hostId, bootstrap.directUrl);
      const directUrl = bootstrap.directUrl ?? directHint(hostId);
      if (retainedSession?.sessionId === existingSessionId) retainedSession = null;
      if (bootstrap.signalUrl !== lastSignalUrl) {
        lastSignalUrl = bootstrap.signalUrl;
        try {
          options.signalUrlStore?.write(bootstrap.signalUrl);
        } catch {
          // The address helps only the next start.
        }
      }
      if (currentGeneration !== generation || !active) {
        dropPreparedSignal();
        dropPreparedDirect();
        yield* peerCall(() => actions.current.endSession(bootstrap.sessionId)).pipe(Effect.catch(() => Effect.void));
        return yield* new RemotePeerError({ message: sourceText("error.remote.connectionReplaced") });
      }
      const state: PeerState = {
        generation: currentGeneration,
        hostId,
        hostPublicKey,
        sessionId: bootstrap.sessionId,
        ticket: bootstrap.ticket,
        resumeToken: null,
        signalUrl: bootstrap.signalUrl,
        socket: null,
        markSignalReplaced: null,
        signalLock: Semaphore.makeUnsafe(1),
        connectionId: null,
        connection: null,
        channels: {},
        decoders: {},
        identity,
        clientPublicKey,
        clientNonce: randomBase64Url(32),
        hostNonce: null,
        binding: null,
        authenticated: false,
        closed: false,
        reconnectAttempt: 0,
        reconnectTimer: null,
        turnRefreshTimer: null,
        turnRefreshDueAt: 0,
        iceServers: [],
        restartIceOnReady: false,
        lastEventSequence: 0,
        needsResync: false,
        connected: null,
        abort: new AbortController(),
        connectedTimer: null,
        disconnectedTimer: null,
        iceRecoveryTimer: null,
        waitingForHost: false,
        hostWaitTimer: null,
        signalReady: false,
        answeredRequest: false,
        iceRestarts: 0,
        replacing: false,
        lastSignalClose: null,
        rpcFrameAt: 0,
        rpcFramesWaiting: 0,
        inboundAt: 0,
        heartbeatTimer: null,
        heartbeatArmedAt: 0,
        remoteRoutable: false,
        probing: null,
        failureReason: null,
        route: null,
        directUrl,
        directOnly: bootstrap.directUrl !== undefined && bootstrap.directOnly === true,
        directRetries: 0,
        directPending: null,
        direct: null,
        directTimers: [],
        reauthTimer: null,
        reauthDueAt: 0,
        reauthenticating: false,
        handled: {},
      };
      peer = state;
      const connected = Deferred.makeUnsafe<void, RemotePeerError>();
      state.connected = connected;
      try {
        startTransport(state, actions);
      } catch (error) {
        yield* failPeerEffect(state, error, actions);
      }
      yield* Deferred.await(connected);
    })();
  }

  /** Direct first when the host has a direct address; Signal and WebRTC when it has none, or as the fallback. */
  function startTransport(state: PeerState, actions: ActionsRef): void {
    if (state.directUrl && (state.directOnly || directPreferred(state.hostId))) {
      dropPreparedSignal();
      openDirect(state, state.directUrl, actions);
      return;
    }
    dropPreparedDirect();
    openSignal(state, actions);
  }

  /**
   * Opens the direct socket (or takes the one opened while the ticket was made), sends the ticket and
   * the client key, and runs the Team authentication on it. A failure before the authentication ends
   * falls back to WebRTC on the same session with no update to the consumer, unless the host takes
   * direct connections only.
   */
  function openDirect(state: PeerState, url: string, actions: ActionsRef): void {
    if (!active || state.closed || peer !== state) return;
    armConnectedTimer(state, actions);
    let pending: PendingDirectSocket;
    try {
      pending = takePreparedDirect(state.hostId, url) ?? openDirectSocket(url, randomBytes);
    } catch {
      directFailed(state, null, "open", null, actions);
      return;
    }
    state.directPending = pending;
    diagnose(state, "direct", "open");
    const failed = (reason: string, close: DirectClose | null) => directFailed(state, pending, reason, close, actions);
    state.directTimers.push(
      setTimeout(() => {
        if (!state.direct) failed("open-timeout", null);
      }, DIRECT_OPEN_MS),
      setTimeout(() => {
        if (!state.authenticated) failed("auth-timeout", null);
      }, DIRECT_AUTH_MS),
    );
    pending
      .hello(state.ticket, {
        onData: (channel, data) => receiveDirect(state, pending, channel, data, actions),
        onClose: (close) => {
          if (state.directPending !== pending || state.closed || peer !== state) return;
          if (!state.authenticated) {
            failed(`closed ${close.code}`, close);
            return;
          }
          failPeer(
            state,
            referenced(sourceText("error.remote.connectionDropped"), referenceFrom("direct", "close", close.code)),
            actions,
            directCloseFailureCode(close),
          );
        },
      })
      .then(
        (link) => {
          if (state.closed || peer !== state || state.directPending !== pending) {
            link.close();
            return;
          }
          state.direct = link;
          diagnose(state, "channels-open", "direct");
          void runPeerEffect(beginAuthentication(state)).catch(() => failed("auth", null));
        },
        (error) => failed("closed", error instanceof DirectLinkError ? error.close : null),
      );
  }

  /** Ends the direct socket of a peer and its timers. */
  function clearDirect(state: PeerState): void {
    for (const timer of state.directTimers) clearTimeout(timer);
    state.directTimers = [];
    if (state.reauthTimer !== null) clearTimeout(state.reauthTimer);
    state.reauthTimer = null;
    const pending = state.directPending;
    const link = state.direct;
    state.directPending = null;
    state.direct = null;
    link?.close();
    pending?.close();
  }

  function directCloseFailureCode(close: DirectClose | null): RemoteTeamConnectionUpdate["code"] | undefined {
    if (!close) return undefined;
    if (close.code === DIRECT_CLOSE.revoked) return "session_revoked";
    if (close.refusal === "protocol_error" || close.code === DIRECT_CLOSE.protocol) return "protocol_error";
    return undefined;
  }

  function directFailed(
    state: PeerState,
    pending: PendingDirectSocket | null,
    reason: string,
    close: DirectClose | null,
    actions: ActionsRef,
  ): void {
    if (state.closed || peer !== state || state.authenticated) return;
    if (pending !== null && state.directPending !== pending) return;
    clearDirect(state);
    if (!state.directOnly) directFailedAt.set(state.hostId, Date.now());
    diagnose(state, "direct", `failed: ${reason}`);
    const authRefused = close?.refusal === "authentication_required" || close?.code === DIRECT_CLOSE.authentication;
    const wrongHost = close?.refusal === "wrong_host" || close?.code === DIRECT_CLOSE.wrongHost;
    const failureCode = directCloseFailureCode(close);
    const permanentRefusal = authRefused || wrongHost || failureCode !== undefined;
    if (state.directOnly && !permanentRefusal && state.connectedTimer !== null) {
      // A host that takes direct connections only is tried again over direct, quietly and with a
      // growing pause, until the connect deadline; never over WebRTC, which that host refuses.
      const url = state.directUrl;
      const delay = Math.min(DIRECT_RETRY_MAX_MS, DIRECT_RETRY_FIRST_MS * 2 ** state.directRetries);
      state.directRetries += 1;
      state.binding = null;
      state.hostNonce = null;
      state.clientNonce = randomBase64Url(32);
      state.handled = {};
      state.directTimers.push(
        setTimeout(() => {
          if (url && !state.closed && peer === state && !state.authenticated) openDirect(state, url, actions);
        }, delay),
      );
      return;
    }
    if (state.directOnly) {
      const error = authRefused
        ? referenced(sourceText("error.remote.ticketInvalidOrExpired"), "direct/authentication_required")
        : wrongHost
          ? referenced(sourceText("error.remote.desktopDidNotConnect"), "direct/wrong_host")
          : failureCode === "session_revoked"
            ? referenced(sourceText("error.remote.connectionDropped"), referenceFrom("direct", "close", close?.code))
            : failureCode === "protocol_error"
              ? referenced(sourceText("error.remote.signalProtocolError"), "direct/protocol_error")
              : referenced(
                  sourceText("error.remote.desktopDidNotConnect"),
                  referenceFrom("direct", close ? "close" : reason, close?.code),
                );
      failPeer(state, error, actions, failureCode);
      return;
    }
    // The fallback is quiet: the same session, a new authentication, a new connect deadline.
    state.binding = null;
    state.hostNonce = null;
    state.clientNonce = randomBase64Url(32);
    state.handled = {};
    if (state.connectedTimer !== null) clearTimeout(state.connectedTimer);
    state.connectedTimer = null;
    openSignal(state, actions);
  }

  function receiveDirect(
    state: PeerState,
    pending: PendingDirectSocket,
    channel: DirectChannel,
    data: string | ArrayBuffer,
    actions: ActionsRef,
  ): void {
    if (state.directPending !== pending || state.closed || peer !== state) return;
    if (channel !== "control") {
      receive(state, channel, data, actions, false, pending);
      return;
    }
    state.inboundAt = Date.now();
    const message = isString(data) ? decodeDirectControl(data) : null;
    if (message?.type === "reauth-ok") scheduleReauth(state);
    else if (message?.type === "reauth-refused")
      failPeer(state, referenced(sourceText("error.remote.connectionDropped"), "direct/reauth"), actions);
  }

  /**
   * A ticket lives 3 minutes, so the host asks for a new one every few minutes: the account service
   * gives none to a session, membership or account that was revoked, and the host then closes the
   * socket. This is what Signal does at once for a WebRTC peer when it hears of the revocation.
   */
  function scheduleReauth(state: PeerState, delay = options.directReauthIntervalMs ?? DIRECT_REAUTH_INTERVAL_MS): void {
    if (state.closed || peer !== state || !state.direct) return;
    state.reauthDueAt = Date.now() + delay;
    armReauth(state, delay);
  }

  function resumeReauth(state: PeerState): void {
    if (state.direct && state.authenticated && !state.reauthenticating)
      armReauth(state, Math.max(0, state.reauthDueAt - Date.now()));
  }

  function armReauth(state: PeerState, delay: number): void {
    if (!active || state.closed || peer !== state || !state.direct) return;
    state.reauthDueAt = Date.now() + delay;
    if (state.reauthTimer !== null) clearTimeout(state.reauthTimer);
    state.reauthTimer = setTimeout(() => {
      state.reauthTimer = null;
      void runPeerEffect(reauthenticate(state)).catch(() =>
        armReauth(state, Math.min(DIRECT_REAUTH_RETRY_MS, options.directReauthIntervalMs ?? DIRECT_REAUTH_RETRY_MS)),
      );
    }, delay);
  }

  function reauthenticate(state: PeerState) {
    return Effect.fn("RemotePeer.reauthenticate")(function* () {
      const link = state.direct;
      if (!active || state.closed || peer !== state || !link || !state.authenticated || state.reauthenticating) return;
      state.reauthenticating = true;
      yield* Effect.gen(function* () {
        const bootstrap = yield* RemotePeerIO.use((io) =>
          io.bootstrap(state.hostId, state.clientPublicKey, state.sessionId),
        );
        if (!active || state.closed || peer !== state || state.direct !== link) {
          if (bootstrap.sessionId !== state.sessionId) {
            yield* peerCall(() => actions.current.endSession(bootstrap.sessionId)).pipe(
              Effect.catch(() => Effect.void),
            );
          }
          return;
        }
        if (bootstrap.sessionId !== state.sessionId) {
          // The account service ended this session and opened another one: this connection ends, and
          // the next connect makes its own session.
          yield* peerCall(() => actions.current.endSession(bootstrap.sessionId)).pipe(Effect.catch(() => Effect.void));
          failPeer(state, referenced(sourceText("error.remote.connectionDropped"), "direct/reauth/session"), actions);
          return;
        }
        const transcript = directReauthTranscript({
          hostId: state.hostId,
          sessionId: state.sessionId,
          ticket: bootstrap.ticket,
          clientFingerprint: link.clientFingerprint,
          hostFingerprint: link.hostFingerprint,
        });
        const signature = yield* signEd25519(new TextEncoder().encode(transcript), state.identity.secretKey);
        if (!active || state.closed || peer !== state || state.direct !== link) return;
        yield* peerDecode(() =>
          link.sendControl({ type: "reauth", ticket: bootstrap.ticket, signature: bytesToBase64Url(signature) }),
        );
        // `reauth-ok` sets the next one. Without an answer, the next try is soon.
        armReauth(state, Math.min(DIRECT_REAUTH_RETRY_MS, options.directReauthIntervalMs ?? DIRECT_REAUTH_RETRY_MS));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            state.reauthenticating = false;
          }),
        ),
      );
    })();
  }

  /** Bytes queued and not sent yet, on the channel's transport. */
  function bufferedOn(state: PeerState, kind: ChannelKind): number {
    return state.direct ? state.direct.bufferedAmount : (state.channels[kind]?.bufferedAmount ?? 0);
  }

  /** The bytes of the path, for the probe's path check: the selected ICE pair, or the direct socket. */
  function pathSample(state: PeerState) {
    const link = state.direct;
    if (link) return Effect.succeed({ bytesSent: link.bytesSent, bytesReceived: link.bytesReceived, rttMs: null });
    const connection = state.connection;
    return connection ? sentOnPath(connection) : Effect.succeed(null);
  }

  function openSignal(state: PeerState, actions: ActionsRef): void {
    if (!active || state.closed || peer !== state || state.socket) return;
    if (Date.now() < signalRetryAt) {
      scheduleReconnect(state, actions);
      return;
    }
    if (!state.waitingForHost) armConnectedTimer(state, actions);
    const prepared = takePreparedSignal(state.signalUrl);
    const socket = prepared ?? new WebSocket(state.signalUrl);
    let replaced = false;
    state.socket = socket;
    state.markSignalReplaced = () => {
      replaced = true;
    };
    state.signalReady = false;
    // Signal closes with 1008 after several refusals, and an expired session is not a rate limit (#1867).
    // The error frame arrives before the close, but its locked handler can run after it.
    let refusal: string | null = null;
    const sendHello = () => {
      if (state.closed || peer !== state || state.socket !== socket) return;
      diagnose(state, "signal-open");
      const hello: SignalClientMessage = {
        type: "hello",
        version: SIGNAL_PROTOCOL_VERSION,
        peer: "client",
        token: state.resumeToken ?? state.ticket,
        ...(options.waitForHost ? { waitForHost: true } : {}),
      };
      socket.send(JSON.stringify(hello));
    };
    socket.onopen = sendHello;
    socket.onmessage = (event) => {
      if (!isString(event.data)) return;
      const data = event.data;
      refusal = signalErrorCode(data) ?? refusal;
      void runPeerEffect(
        state.signalLock.withPermit(
          Effect.gen(function* () {
            // A frame still queued from a socket that `renewSignal` replaced belongs to a removed connection.
            // A socket that closed on its own still processes its final error/revocation frame.
            if (state.closed || peer !== state || replaced) return;
            let message: SignalServerMessage | null;
            try {
              message = decodeSignalServerMessage(JSON.parse(data));
            } catch (error) {
              // Where the two ends stop agreeing about the wire, and the service would send the same
              // bytes to the reconnect this would otherwise ask for. `protocol_error` is what lets a
              // consumer stop instead: every other failure here is a connection that a retry can fix,
              // and a caller cannot tell them apart from an `offline` update alone.
              return yield* failPeerEffect(state, error, actions, "protocol_error");
            }
            // A frame type this build does not know is a newer Signal service, not a broken connection.
            if (message) yield* handleSignal(state, message, actions);
          }),
        ),
      )
        // Only what handling a frame this peer did read can throw -- an ICE or SDP operation the
        // browser refused, or a host that said it went away. Those are connections failing.
        .catch((error) => {
          if (!replaced) failPeer(state, error, actions);
        });
    };
    socket.onerror = () => socket.close();
    // A prepared socket that is already open sends its `hello` now.
    if (prepared && socket.readyState === WebSocket.OPEN) sendHello();
    // The event is optional: a diagnostic that throws here would stop the reconnect.
    socket.onclose = (event?: CloseEvent) => {
      if (state.socket !== socket) return;
      state.socket = null;
      state.markSignalReplaced = null;
      state.signalReady = false;
      if (state.hostWaitTimer !== null) clearTimeout(state.hostWaitTimer);
      state.hostWaitTimer = null;
      if (state.closed || peer !== state) return;
      if (event) state.lastSignalClose = event.code;
      if (event?.code === 1008 && (refusal === null || refusal === "rate_limited"))
        signalRetryAt = Date.now() + SIGNAL_RATE_LIMIT_MS;
      diagnose(state, "signal-closed", `code ${event?.code ?? "unknown"}`);
      // An attempt that is not authenticated has nothing to keep, and a new socket would wait 60 s. Its
      // refusal, such as `host_unavailable`, is handled after the close and is lost. Fail the attempt now
      // with that refusal, so the recovery owner retries it, and not the connect deadline 30 s later.
      // A rate limit and a revoked session have no text here: they keep their own steps.
      const refused = refusal === null ? sourceText("error.remote.signalClosed") : SIGNAL_ERROR_TEXT.get(refusal);
      if (
        refused !== undefined &&
        !state.authenticated &&
        state.connected &&
        !state.waitingForHost &&
        Date.now() >= signalRetryAt
      ) {
        const reference =
          refusal === null ? referenceFrom("signal", "close", event?.code) : referenceFrom("signal", refusal);
        failPeer(state, referenced(refused, reference), actions);
        return;
      }
      scheduleReconnect(state, actions);
    };
  }

  function handleSignal(state: PeerState, message: SignalServerMessage, actions: ActionsRef) {
    return Effect.fn("RemotePeer.handleSignal")(function* () {
      if (state.closed || peer !== state) return;
      // Webhook frames are for the desktop host's ingress socket, never for a team client.
      if (message.type === "webhook-ready" || message.type === "webhook-delivery") return;
      if (message.type === "account-profile-changed") {
        // Profile refresh failure must never break the RTC connection.
        yield* notify(peerCall(() => actions.current.onAccountProfileChanged?.()));
        return;
      }
      if (message.type === "account-servers-changed") {
        // A server list this phone cannot re-read must not break the connection the notice arrived
        // on either: that connection is to a server this phone already has.
        yield* notify(peerCall(() => actions.current.onAccountServersChanged?.()));
        return;
      }
      if (message.type === "error") {
        // `code` is a fixed identifier, so it can name the failure. The Signal text never goes into a reference.
        const reference = referenceFrom("signal", message.code);
        if (message.code === "rate_limited") {
          signalRetryAt = Date.now() + SIGNAL_RATE_LIMIT_MS;
          state.socket?.close();
          // A user who waits for a first connection sees why it takes longer. A connected peer keeps its state.
          if (!state.authenticated) {
            yield* notify(
              peerCall(() =>
                actions.current.onConnectionUpdate({
                  hostId: state.hostId,
                  state: "connecting",
                  message: sourceText("error.remote.signalRateLimited", { seconds: SIGNAL_RATE_LIMIT_MS / 1000 }),
                  ...(reference ? { reference } : {}),
                }),
              ),
            );
          }
          return;
        }
        if (message.code === "session_revoked")
          return yield* failPeerEffect(state, referenced(message.message, reference), actions, "session_revoked");
        const text = SIGNAL_ERROR_TEXT.get(message.code) ?? sourceText("error.remote.signalRefused");
        return yield* referenced(text, reference);
      }
      if (message.type === "host-waiting") {
        state.reconnectAttempt = 0;
        state.resumeToken = message.resumeToken;
        if (state.hostWaitTimer !== null) clearTimeout(state.hostWaitTimer);
        state.hostWaitTimer = setTimeout(() => {
          state.hostWaitTimer = null;
          if (active && !state.closed && peer === state) renewSignal(state, actions);
        }, HOST_WAIT_RENEW_MS);
        // An authenticated peer keeps its path; only a new attempt waits without a deadline.
        if (state.waitingForHost || !state.connected) return;
        state.waitingForHost = true;
        if (state.connectedTimer !== null) clearTimeout(state.connectedTimer);
        state.connectedTimer = null;
        yield* notify(diagnosticCall(state, "host-waiting"));
        yield* notify(
          peerCall(() =>
            actions.current.onConnectionUpdate({
              hostId: state.hostId,
              state: "connecting",
              message: sourceText("error.remote.desktopOffline"),
              hostOffline: true,
            }),
          ),
        );
        return;
      }
      if (message.type === "ready") {
        state.reconnectAttempt = 0;
        if (state.hostWaitTimer !== null) clearTimeout(state.hostWaitTimer);
        state.hostWaitTimer = null;
        if (state.waitingForHost) {
          state.waitingForHost = false;
          armConnectedTimer(state, actions);
        }
        // Null only on the `ready` that answers this peer's `turn-refresh`.
        const turnRefresh = message.connectionId === null;
        const online = isPeerOnline(state);
        // The host replaces a connection after 10 ICE restarts, so a socket that comes back while the
        // path is still online, such as on a return to the foreground, keeps the path. After a TURN
        // refresh only a relayed path restarts ICE to use the new credentials; any other path takes
        // them at its next gathering.
        const relayed = turnRefresh && online && state.connection ? yield* usesRelay(state.connection) : false;
        // A restart of a working path past the budget would make the host drop the connection soon:
        // the path stays as it is, and a new connection replaces it.
        const replaces =
          (state.restartIceOnReady || relayed) &&
          online &&
          (state.replacing || state.iceRestarts >= ICE_RESTART_BUDGET);
        const restartsIce = !replaces && (state.restartIceOnReady || !online || relayed);
        state.restartIceOnReady = false;
        if (replaces) replaceQuietly(state, actions);
        state.resumeToken = message.resumeToken;
        // Null on the `ready` that answers a TURN refresh: the credentials are new, the connection is
        // the one already open.
        state.connectionId = message.connectionId ?? state.connectionId;
        state.iceServers = message.iceServers;
        if (!state.connectionId)
          return yield* new RemotePeerError({ message: "Signal returned an incomplete connection." });
        if (state.iceServers.length === 0)
          return yield* referenced(sourceText("error.remote.relayUnavailable"), "signal/no_ice_servers");
        const connectionId = state.connectionId;
        state.signalReady = true;
        yield* notify(diagnosticCall(state, "signal-ready", `${state.iceServers.length} ICE servers`));
        // A kept path still uses the credentials of its last ICE restart, so keep their deadline. The
        // answer to a refresh starts a new one, or the next refresh would be due at once.
        if (state.connection && !restartsIce && !turnRefresh) resumeTurnRefresh(state);
        else scheduleTurnRefresh(state);
        if (state.connection) {
          const connection = state.connection;
          yield* peerDecode(() =>
            connection.setConfiguration({ iceServers: state.iceServers, bundlePolicy: "max-bundle" }),
          );
          if (restartsIce) yield* restartIce(state);
        }
        if (!state.connection) {
          const connection = yield* peerDecode(() => createPeerConnection(state, state.iceServers, actions));
          for (const kind of CHANNELS)
            bindChannel(state, kind, connection.createDataChannel(channelLabel(kind), { ordered: true }), actions);
          const offer = yield* peerCall(() => connection.createOffer());
          yield* peerCall(() => connection.setLocalDescription(offer));
          yield* peerDecode(() =>
            sendSignal(state, {
              type: "offer",
              version: SIGNAL_PROTOCOL_VERSION,
              connectionId,
              channel: "team",
              sdp: requiredSdp(offer),
            }),
          );
        }
        return;
      }
      if (message.type === "disconnect" && message.connectionId === state.connectionId) {
        failPeer(state, referenced(sourceText("error.remote.desktopOffline"), "signal/disconnect"), actions);
        return;
      }
      // `peer-ready`, `turn-refresh` and a `disconnect` for someone else carry nothing this peer acts
      // on; only the relayed negotiation does, and only on the team channel.
      if (message.type !== "answer" && message.type !== "ice-candidate" && message.type !== "ice-restart") return;
      if (message.channel !== "team" || message.connectionId !== state.connectionId) return;
      if (message.type === "answer") {
        const previousFingerprint = state.binding?.hostFingerprint;
        const nextFingerprint = message.sdp
          .match(/^a=fingerprint:sha-256\s+([^\r\n]+)$/imu)?.[1]
          ?.trim()
          .toUpperCase();
        // A new fingerprint is a new connection on the host: the host restarted, or it dropped this
        // connection after Signal lost the socket, such as while iOS suspended the app.
        if (previousFingerprint && nextFingerprint !== previousFingerprint) {
          return yield* new RemotePeerError({ message: sourceText("error.remote.connectionDropped") });
        }
        yield* peerCall(() => state.connection?.setRemoteDescription({ type: "answer", sdp: message.sdp }));
        if (!state.authenticated && !previousFingerprint) armRouteCheck(state, message.sdp, actions);
      } else if (message.type === "ice-candidate") {
        if (ROUTABLE_CANDIDATE.test(message.candidate)) state.remoteRoutable = true;
        yield* peerCall(() =>
          state.connection?.addIceCandidate({
            candidate: message.candidate,
            sdpMid: message.sdpMid,
            sdpMLineIndex: message.sdpMLineIndex,
          }),
        );
      } else {
        yield* restartIce(state);
      }
    })();
  }

  function createPeerConnection(state: PeerState, iceServers: RTCIceServer[], actions: ActionsRef): RTCPeerConnection {
    const connection = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    state.connection = connection;
    connection.onicecandidate = (event) => {
      // An empty candidate marks the end of gathering. Signal v1 accepts only candidates.
      if (!event.candidate?.candidate || !state.connectionId || !canSignal(state)) return;
      sendSignal(state, {
        type: "ice-candidate",
        version: SIGNAL_PROTOCOL_VERSION,
        connectionId: state.connectionId,
        channel: "team",
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
      });
    };
    connection.ondatachannel = (event) => {
      const kind = channelKind(event.channel.label);
      if (kind) bindChannel(state, kind, event.channel, actions);
    };
    connection.onconnectionstatechange = () => {
      if (state.connection !== connection || state.closed || peer !== state) return;
      const connectionState = connection.connectionState;
      diagnose(state, "peer-state", connectionState);
      if (connectionState === "connected") void runPeerEffect(reportRoute(state, connection)).catch(() => undefined);
      // ICE can recover a network change without replacing the authenticated session. A failed
      // path waits for nothing: only an ICE restart can recover it.
      if (canRecoverPeer(state)) {
        recoverIce(state, actions, connectionState === "failed" ? 0 : ICE_RESTART_DELAY_MS);
        return;
      }
      if (connectionState === "disconnected") {
        scheduleDisconnectedCheck(state, actions);
        return;
      }
      if (connectionState === "connected") {
        if (state.disconnectedTimer !== null) clearTimeout(state.disconnectedTimer);
        if (state.iceRecoveryTimer !== null) clearTimeout(state.iceRecoveryTimer);
        state.disconnectedTimer = null;
        state.iceRecoveryTimer = null;
      }
      if (isPeerOnline(state)) {
        if (active && state.turnRefreshTimer === null) resumeTurnRefresh(state);
        settleConnected(state);
        resyncIfNeeded(state, actions);
        armHeartbeat(state);
      }
      if (connectionState === "failed" || connectionState === "closed") {
        failPeer(state, iceFailure(connectionState), actions);
      }
    };
    return connection;
  }

  function bindChannel(state: PeerState, kind: ChannelKind, channel: RTCDataChannel, actions: ActionsRef): void {
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = 1024 * 1024;
    state.channels[kind] = channel;
    state.decoders[kind] = new TeamWebRtcPayloadDecoder();
    channel.onopen = () => {
      if (CHANNELS.every((name) => state.channels[name]?.readyState === "open") && !state.binding) {
        diagnose(state, "channels-open");
        void runPeerEffect(beginAuthentication(state)).catch((error) => failPeer(state, error, actions));
      }
    };
    channel.onmessage = (event) => receive(state, kind, event.data, actions, true);
    channel.onerror = () =>
      failPeer(
        state,
        referenced(sourceText("error.remote.dataChannelFailed", { kind }), referenceFrom("webrtc", "channel", kind)),
        actions,
      );
    channel.onclose = () => {
      if (state.authenticated)
        failPeer(state, referenced(sourceText("error.remote.desktopOffline"), "webrtc/channel/closed"), actions);
    };
  }

  /**
   * One frame from the host. `framed`: a WebRTC message, which the channel's decoder joins into a
   * payload; a direct message is a whole payload. Frames run one at a time, in the order they arrive.
   * A semaphore does not keep that order: a frame that arrives while the permit is free between two
   * holders runs first, and the event stream then has a gap that disconnects the peer.
   */
  function receive(
    state: PeerState,
    kind: ChannelKind,
    data: unknown,
    actions: ActionsRef,
    framed: boolean,
    directPending: PendingDirectSocket | null = null,
  ): void {
    state.inboundAt = Date.now();
    // A read whose deadline passes while frames arrive or wait here is not lost: it waits on.
    if (kind === "rpc") {
      state.rpcFrameAt = Date.now();
      state.rpcFramesWaiting += 1;
    }
    state.handled[kind] = (state.handled[kind] ?? Promise.resolve())
      .then(() =>
        runPeerEffect(
          Effect.gen(function* () {
            if (directPending !== null && state.directPending !== directPending) return;
            const decoded = yield* Effect.try({
              try: () => {
                if (!isString(data) && !(data instanceof ArrayBuffer)) {
                  throw new Error("The host sent unsupported binary data.");
                }
                return framed ? state.decoders[kind]?.push(data) : data;
              },
              catch: peerError,
            });
            if (decoded !== undefined) yield* handleChannelData(state, kind, decoded, actions, directPending);
          }),
        ),
      )
      .catch((error) => {
        if (directPending !== null && state.directPending !== directPending) return;
        failPeer(state, error, actions);
      })
      .finally(() => {
        if (kind === "rpc") state.rpcFramesWaiting -= 1;
      });
  }

  function beginAuthentication(state: PeerState) {
    return Effect.fn("RemotePeer.beginAuthentication")(function* () {
      // The fingerprints bind the authentication to the transport: the DTLS certificates of the
      // WebRTC connection, or the X25519 keys of the direct socket.
      const link = state.direct;
      const binding = link
        ? { clientFingerprint: link.clientFingerprint, hostFingerprint: link.hostFingerprint }
        : {
            clientFingerprint: yield* peerDecode(() =>
              descriptionFingerprint(state.connection?.localDescription ?? null),
            ),
            hostFingerprint: yield* peerDecode(() =>
              descriptionFingerprint(state.connection?.remoteDescription ?? null),
            ),
          };
      state.binding = binding;
      const transcript = yield* peerDecode(() =>
        teamProtocolV2AuthenticationTranscript({
          hostId: state.hostId,
          sessionId: state.sessionId,
          ticket: state.ticket,
          clientPublicKey: state.clientPublicKey,
          clientNonce: state.clientNonce,
          clientFingerprint: binding.clientFingerprint,
          hostFingerprint: binding.hostFingerprint,
        }),
      );
      const signature = yield* signEd25519(new TextEncoder().encode(transcript), state.identity.secretKey);
      if (state.closed || peer !== state || (link !== null && state.direct !== link)) return;
      yield* sendPayload(
        state,
        "rpc",
        yield* peerDecode(() =>
          encodeTeamProtocolV2Frame({
            version: 2,
            type: "auth-init",
            ticket: state.ticket,
            clientPublicKey: state.clientPublicKey,
            clientNonce: state.clientNonce,
            signature: bytesToBase64Url(signature),
          }),
        ),
      );
    })();
  }

  function handleChannelData(
    state: PeerState,
    kind: ChannelKind,
    data: string | ArrayBuffer,
    actions: ActionsRef,
    directPending: PendingDirectSocket | null = null,
  ) {
    return Effect.fn("RemotePeer.handleChannelData")(function* () {
      if (state.closed || peer !== state || (directPending !== null && state.directPending !== directPending)) return;
      if (kind === "desktop") {
        if (!state.authenticated)
          return yield* new RemotePeerError({ message: "The host sent stream data before authentication." });
        actions.current.onHostStreamData?.(data);
        return;
      }
      if (kind === "files") {
        if (!state.authenticated)
          return yield* new RemotePeerError({ message: sourceText("error.remote.dataBeforeAuth") });
        if (!(yield* downloads.receive(data)) && isString(data)) yield* peerDecode(() => files.receive(data));
        return;
      }
      if (!isString(data)) {
        if (!state.authenticated)
          return yield* new RemotePeerError({ message: sourceText("error.remote.dataBeforeAuth") });
        return yield* new RemotePeerError({
          message: "The host sent unexpected binary data.",
          reference: referenceFrom("protocol", "binary", kind),
        });
      }
      if (kind === "rpc" && !state.authenticated) {
        yield* handleAuthenticationFrameEffect(
          state,
          yield* peerDecode(() => decodeTeamProtocolV2AuthFrame(data)),
          directPending,
        );
        return;
      }
      if (!state.authenticated)
        return yield* new RemotePeerError({ message: sourceText("error.remote.dataBeforeAuth") });
      if (kind === "rpc") {
        const frame = yield* peerDecode(() => decodeTeamProtocolV2RpcFrame(data));
        if (frame.type !== "response")
          return yield* new RemotePeerError({ message: "The host returned an invalid RPC frame." });
        state.answeredRequest = true;
        const pending = pendingRequests.get(frame.requestId);
        if (!pending || pending.answered) return;
        // The host's code names its operation. Its text stays the message, as before.
        if ("error" in frame)
          pending.reject(referenced(frame.error.message, referenceFrom("host", frame.error.status, frame.error.code)));
        else if (!isDynamicRecord(frame.result) || !isNumber(frame.result.status) || !("body" in frame.result)) {
          pending.reject(new Error("The host returned an invalid response."));
        } else if (isDynamicRecord(frame.result.file) && isString(frame.result.file.transferId)) {
          // The RPC response arrived; the file receiver now owns the inactivity
          // deadline. A download failure rejects this request, not the peer.
          // Fork into `workScope` so waiting for chunks on `files` does not block
          // later RPC responses queued behind this frame on `state.handled["rpc"]`.
          pending.answered = true;
          clearTimeout(pending.timer);
          const requestId = frame.requestId;
          const status = frame.result.status;
          const transferId = frame.result.file.transferId;
          yield* Effect.forkIn(
            downloads.take(transferId).pipe(
              Effect.result,
              Effect.andThen((file) =>
                Effect.sync(() => {
                  clearTimeout(pending.timer);
                  if (pendingRequests.get(requestId) === pending) pendingRequests.delete(requestId);
                  if (Result.isSuccess(file)) pending.resolve({ status, body: { ...file.success } });
                  else pending.reject(file.failure);
                }),
              ),
            ),
            workScope,
            { startImmediately: true },
          );
          return;
        } else {
          const sideRoute = teamSideRouteCodec(pending.path);
          const status = frame.result.status;
          const body = frame.result.body;
          if (pending.method === "GET" && pending.path === TEAM_API_ROUTES.compatibility && status === 200) {
            const support = yield* peerDecode(() => decodeTeamProtocolSupportWide(body));
            state.hostProtocol = support.protocol.maximum;
            hostSupport = { hostId: state.hostId, capabilities: support.capabilities };
            yield* sendConnectionReport(state);
          }
          pending.resolve({
            status: frame.result.status,
            body: sideRoute
              ? yield* peerDecode(() =>
                  sideRoute.response(pending.path, status, body, {
                    historyExtent: true,
                    channelAttention: true,
                    workspace: true,
                  }),
                )
              : yield* peerDecode(() =>
                  decodeTeamProtocolV8WebRtcHttpResponse(pending.method, pending.path, status, body),
                ),
          });
        }
        // Keep the request registered until decoding succeeds, so failPeer can
        // reject the caller if a malformed response tears down the connection.
        clearTimeout(pending.timer);
        pendingRequests.delete(frame.requestId);
        return;
      }
      if (kind !== "events") return;
      const frame = yield* peerDecode(() => decodeTeamProtocolV2EventFrame(data));
      if (frame.type === "event-reset") {
        diagnose(state, "event-reset", `after ${state.lastEventSequence}, next ${frame.nextSequence}`);
        state.lastEventSequence = frame.nextSequence - 1;
        yield* RemotePeerIO.use((io) =>
          io.connectionUpdate({
            hostId: state.hostId,
            state: "online",
            message: null,
            resync: true,
          }),
        );
        yield* sendEventAckEffect(state);
        return;
      }
      if (frame.type !== "event")
        return yield* new RemotePeerError({ message: "The host returned an invalid event frame." });
      if (frame.sequence <= state.lastEventSequence) {
        yield* sendEventAckEffect(state);
        return;
      }
      if (frame.sequence !== state.lastEventSequence + 1) {
        diagnose(state, "event-gap", `expected ${state.lastEventSequence + 1}, got ${frame.sequence}`);
        return yield* new RemotePeerError({ message: sourceText("error.remote.eventStreamGap") });
      }
      const channel = readOptionalTeamEvent(frame.payload);
      if (channel === "malformed") {
        // The next event or read of the same feature brings its state.
        diagnose(state, "event-skipped", teamEventTypeName(frame.payload));
        state.lastEventSequence = frame.sequence;
        yield* sendEventAckEffect(state);
        return;
      }
      const decoded = channel
        ? { status: "known" as const, event: optionalTeamEventToCurrent(channel) }
        : yield* peerDecode(() => decodeTeamProtocolV8CurrentEvent(frame));
      if (decoded.status === "invalid")
        return yield* new RemotePeerError({ message: sourceText("error.remote.malformedEvent") });
      state.lastEventSequence = frame.sequence;
      if (decoded.status === "known") yield* RemotePeerIO.use((io) => io.teamEvent(state.hostId, decoded.event));
      yield* sendEventAckEffect(state);
    })();
  }

  function handleAuthenticationFrameEffect(
    state: PeerState,
    frame: TeamProtocolV2AuthFrame,
    directPending: PendingDirectSocket | null = null,
  ) {
    return Effect.fn("RemotePeer.handleAuthenticationFrame")(function* () {
      if (frame.type === "auth-ready") {
        if (!state.binding || frame.clientNonce !== state.clientNonce)
          return yield* new RemotePeerError({ message: "Host authentication did not match." });
        const binding = state.binding;
        const transcript = yield* peerDecode(() =>
          teamProtocolV2AuthenticationTranscript({
            hostId: state.hostId,
            sessionId: state.sessionId,
            ticket: state.ticket,
            clientPublicKey: state.clientPublicKey,
            clientNonce: state.clientNonce,
            hostNonce: frame.hostNonce,
            clientFingerprint: binding.clientFingerprint,
            hostFingerprint: binding.hostFingerprint,
          }),
        );
        const valid = yield* verifyEd25519Pem(
          yield* peerDecode(() => base64UrlToBytes(frame.signature)),
          new TextEncoder().encode(transcript),
          state.hostPublicKey,
        );
        if (state.closed || peer !== state || (directPending !== null && state.directPending !== directPending)) return;
        if (!valid)
          return yield* new RemotePeerError({ message: sourceText("error.remote.desktopIdentityNotVerified") });
        state.hostNonce = frame.hostNonce;
        yield* sendPayload(
          state,
          "rpc",
          yield* peerDecode(() =>
            encodeTeamProtocolV2Frame({
              version: 2,
              type: "auth-complete",
              clientNonce: state.clientNonce,
              hostNonce: frame.hostNonce,
            }),
          ),
        );
        return;
      }
      if (
        frame.type !== "auth-confirmed" ||
        frame.clientNonce !== state.clientNonce ||
        frame.hostNonce !== state.hostNonce
      ) {
        return yield* new RemotePeerError({ message: "The desktop returned an invalid authentication confirmation." });
      }
      state.authenticated = true;
      state.inboundAt = Date.now();
      if (state.direct) {
        for (const timer of state.directTimers) clearTimeout(timer);
        state.directTimers = [];
        directFailedAt.delete(state.hostId);
        state.route = "direct";
        scheduleReauth(state);
      }
      yield* notify(diagnosticCall(state, "authenticated", state.direct ? "direct" : undefined));
      settleConnected(state);
      armHeartbeat(state);
      yield* sendEventAckEffect(state);
      // A host that answered a compatibility read before gets the report of the last recovery now: a
      // quiet replacement reads no compatibility again.
      yield* sendConnectionReport(state);
      yield* RemotePeerIO.use((io) => io.connectionUpdate({ hostId: state.hostId, state: "online", message: null }));
    })();
  }

  function requestEffect(
    method: string,
    path: string,
    body: TeamProtocolV2Json,
    upload?: RemoteFileUpload,
    onUploadProgress?: (sent: number, total: number) => void,
    requestedTimeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    return Effect.fn("RemotePeer.request")(function* () {
      // An upload waits for its answer by its size, 2 minutes and 10 ms per KB: a stuck one ends with an error, not a spinner.
      const timeoutMs =
        upload && requestedTimeoutMs === REQUEST_TIMEOUT_MS
          ? Math.min(REQUEST_TIMEOUT_MS, 120_000 + Math.ceil((upload.base64.length * 0.75) / 102.4))
          : requestedTimeoutMs;
      const state = peer;
      if (!state || !isPeerOnline(state)) {
        if (state && (method === "GET" || method === "HEAD")) state.needsResync = true;
        return yield* new RemotePeerError({ message: sourceText("error.remote.selectedServerOffline") });
      }
      const write = method !== "GET" && method !== "HEAD";
      if (write) writesInFlight += 1;
      const delivery = upload && onUploadProgress ? trackUploadDelivery(state, onUploadProgress) : null;
      return yield* Effect.gen(function* () {
        const bodyTransferId = upload ? yield* files.upload(upload, delivery?.queued) : null;
        if (peer !== state || !isPeerOnline(state))
          return yield* new RemotePeerError({ message: sourceText("error.remote.attachmentConnectionChanged") });
        // Validate before registering a pending promise. A rejected local payload must not leave
        // an unobserved promise to reject again on timeout or disconnection.
        const sideRoute = teamSideRouteCodec(path);
        const payloadBody = upload
          ? null
          : sideRoute
            ? yield* peerDecode(() => sideRoute.request(path, body))
            : // A caller names a provider and model on agent creation only when the host advertises
              // `agent-create-model`, so the pair is kept whenever it is present.
              yield* peerDecode(() =>
                encodeTeamProtocolV8WebRtcHttpRequest(method, path, body, {
                  preserveSemanticTags: true,
                  agentCreateModel: true,
                }),
              );
        const requestId = createTeamRequestId((size) => crypto.getRandomValues(new Uint8Array(size)));
        const checksConnection = method === "GET" && path === TEAM_API_ROUTES.compatibility;
        const payload = yield* peerDecode(() =>
          encodeTeamProtocolV2Frame({
            version: 2,
            type: "request",
            requestId,
            operation: "http.request",
            payload: {
              method,
              path,
              body: payloadBody,
              ...(bodyTransferId && upload ? { bodyTransferId, contentType: upload.mimeType } : {}),
              capabilities: [
                ...(checksConnection
                  ? TEAM_BOOTSTRAP_CAPABILITIES
                  : teamCapabilitiesForHost(
                      state.hostProtocol,
                      hostSupport?.hostId === state.hostId ? hostSupport.capabilities : null,
                    )),
              ],
            },
          }),
        );
        // Read before the send, so the bytes of this probe and of the frames ahead of it count as its progress.
        const sent = checksConnection ? yield* pathSample(state) : null;
        const arm: ProbeArm | null = sent && {
          at: Date.now(),
          rttMs: sent.rttMs,
          bytesSent: sent.bytesSent,
          bytesReceived: sent.bytesReceived,
          rpcBuffered: bufferedOn(state, "rpc"),
          probeBytes: new TextEncoder().encode(payload).byteLength,
          fresh: !state.answeredRequest,
          limitMs: timeoutMs,
        };
        const answer = Deferred.makeUnsafe<{ status: number; body: TeamProtocolV2Json }, RemotePeerError>();
        /** Starts the wait for the answer. The compatibility probe keeps its own path checks. */
        let answerDeadline = () => {};
        let isWaiting = () => true;
        let noteFrameSent = () => {};
        const response = yield* Effect.acquireUseRelease(
          // Registered before the send, so a fast response finds its request.
          Effect.sync(() => {
            const reject = (error: Error) => Deferred.doneUnsafe(answer, Effect.fail(peerError(error)));
            let sentAt: number | null = null;
            const expire = () => {
              if (pendingRequests.get(requestId) !== pending || pending.answered) return;
              pendingRequests.delete(requestId);
              const error = new Error(sourceText("error.remote.desktopRequestTimeout"));
              reject(error);
              if (checksConnection) {
                // The heartbeat or a late read asked for this probe; any other probe is the consumer's.
                if (state.authenticated) state.failureReason ??= probeFailure(state.probing);
                failPeer(state, error, actions);
                return;
              }
              diagnose(
                state,
                "request-timeout",
                sentAt === null
                  ? `${method} not sent after ${timeoutMs} ms`
                  : `${method} after ${Date.now() - sentAt} ms, rpc frames ${state.rpcFramesWaiting} waiting, last ${state.rpcFrameAt > sentAt ? `${Date.now() - state.rpcFrameAt} ms ago` : "before the send"}`,
              );
              // A late answer can be a busy host or a dead path. The probe tells which, and replaces a
              // dead peer at once: before, only a return to the tab or a lost path found it.
              probe(state, "read-timeout");
            };
            const samples: ProbeSample[] = [];
            const checkPath = () => {
              if (!arm) return expire();
              void runPeerEffect(pathSample(state)).then((now) => {
                if (pendingRequests.get(requestId) !== pending) return;
                if (!now) return expire();
                const sample = { at: Date.now(), bytesSent: now.bytesSent, bytesReceived: now.bytesReceived };
                const verdict = judgePath(arm, samples, sample);
                samples.push(sample);
                if (verdict.kind === "pending") {
                  pending.timer = setTimeout(checkPath, verdict.recheckAt - sample.at);
                  return;
                }
                diagnose(state, "path-check", verdict.reason);
                expire();
              }, expire);
            };
            // The data that the path received at the last check, so each check needs new data.
            let pathReceived: number | null = null;
            const samplePath = () =>
              state.direct || state.connection
                ? runPeerEffect(pathSample(state)).then((now) => now?.bytesReceived ?? null)
                : null;
            /**
             * The deadline passed. An answer that is still on its way, or behind other answers, is not
             * lost: frames that arrive on the rpc channel, or data that the path receives, extend the wait
             * one check at a time, until `ANSWER_PROGRESS_LIMIT_MS` after the send.
             */
            const waiting = () => pendingRequests.get(requestId) === pending && !pending.answered;
            const checkAnswer = () => {
              if (!waiting() || sentAt === null) return;
              const now = Date.now();
              if (now - sentAt >= Math.max(timeoutMs, ANSWER_PROGRESS_LIMIT_MS)) return expire();
              const recheck = () => {
                if (waiting()) pending.timer = setTimeout(checkAnswer, ANSWER_PROGRESS_RECHECK_MS);
              };
              if (state.rpcFramesWaiting > 0 || (state.rpcFrameAt > sentAt && now - state.rpcFrameAt < RPC_PROGRESS_MS))
                return recheck();
              const before = pathReceived;
              const sampled = samplePath();
              if (!sampled) return expire();
              void sampled.then((received) => {
                if (!waiting()) return;
                pathReceived = received;
                if (received !== null && before !== null && received - before >= PATH_PROGRESS_BYTES) recheck();
                else expire();
              }, expire);
            };
            // Until the frame leaves, a channel that sends what is queued ahead of it is progress too.
            const registeredAt = Date.now();
            let framesSent = 0;
            let lastFramesSent = 0;
            let channelBuffered = bufferedOn(state, "rpc");
            isWaiting = waiting;
            noteFrameSent = () => {
              framesSent += 1;
              channelBuffered = Math.max(channelBuffered, bufferedOn(state, "rpc"));
            };
            const checkSend = () => {
              if (!waiting() || sentAt !== null) return;
              const buffered = bufferedOn(state, "rpc");
              const progressed = framesSent > lastFramesSent || buffered < channelBuffered;
              lastFramesSent = framesSent;
              channelBuffered = buffered;
              if (progressed && Date.now() - registeredAt < Math.max(timeoutMs, ANSWER_PROGRESS_LIMIT_MS))
                pending.timer = setTimeout(checkSend, ANSWER_PROGRESS_RECHECK_MS);
              else expire();
            };
            answerDeadline = () => {
              if (!waiting()) return;
              sentAt = Date.now();
              clearTimeout(pending.timer);
              pending.timer = setTimeout(checkAnswer, timeoutMs);
              void samplePath()?.then(
                (received) => {
                  pathReceived ??= received;
                },
                () => undefined,
              );
            };
            const resolve = (value: { status: number; body: TeamProtocolV2Json }) =>
              Deferred.doneUnsafe(answer, Effect.succeed(value));
            const pending: PendingRequest = {
              method,
              path,
              resolve,
              reject,
              // The wait for the answer starts at the send, so time behind other frames in this
              // channel does not count against it. Until then the deadline bounds the wait for the channel.
              timer: setTimeout(
                checksConnection ? checkPath : checkSend,
                checksConnection
                  ? Math.min(arm ? PATH_CHECK_INTERVAL_MS : unmeasuredProbeMs(!state.answeredRequest), timeoutMs)
                  : timeoutMs,
              ),
            };
            pendingRequests.set(requestId, pending);
            if (bodyTransferId) uploadRequests.set(bodyTransferId, reject);
            return pending;
          }),
          () =>
            // The frame is sent in the work scope: a request that stops waiting does not cut a frame.
            Effect.forkIn(
              sendPayload(state, "rpc", payload, {
                shouldSend: () => isWaiting(),
                onFrameSent: () => noteFrameSent(),
              }).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    if (!checksConnection) answerDeadline();
                  }),
                ),
                Effect.catch((error) =>
                  Effect.sync(() => {
                    const pending = pendingRequests.get(requestId);
                    if (pending) pending.reject(peerError(error));
                  }),
                ),
              ),
              workScope,
              { startImmediately: true },
            ).pipe(Effect.andThen(Deferred.await(answer))),
          (pending) =>
            Effect.sync(() => {
              clearTimeout(pending.timer);
              pendingRequests.delete(requestId);
              if (bodyTransferId) uploadRequests.delete(bodyTransferId);
            }),
        );
        // A response confirms that the host has every uploaded byte.
        delivery?.complete();
        return response;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            delivery?.stop();
            if (write) writesInFlight -= 1;
          }),
        ),
      );
    })();
  }

  /**
   * Upload progress as bytes that have left the phone. A chunk counts once the data channel has
   * sent it, not when it enters the channel's buffer: that buffer takes 4 MB before it pushes
   * back, so a photo would read as done the moment it was queued, and then wait at 100 %.
   */
  function trackUploadDelivery(state: PeerState, onProgress: (sent: number, total: number) => void) {
    let queued = 0;
    let total = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const report = () => {
      const buffered = bufferedOn(state, "files");
      // The buffer also holds frame headers, so this can read a little low, never high.
      onProgress(Math.max(0, Math.min(total, queued - buffered)), total);
      if (buffered === 0 && queued >= total) stop();
    };
    return {
      queued(sent: number, size: number) {
        queued = sent;
        total = size;
        report();
        // Chunks stop arriving while the buffer drains, so read it until it is empty.
        timer ??= setInterval(report, 100);
      },
      complete() {
        stop();
        if (total > 0) onProgress(total, total);
      },
      stop,
    };
  }

  function sendEventAckEffect(state: PeerState) {
    return Effect.fn("RemotePeer.sendEventAck")(function* () {
      yield* sendPayload(
        state,
        "events",
        yield* peerDecode(() =>
          encodeTeamProtocolV2Frame({ version: 2, type: "event-ack", throughSequence: state.lastEventSequence }),
        ),
      );
    })();
  }

  function sendEventControl(state: PeerState, control: TeamProtocolV1CurrentEventControl) {
    return Effect.fn("RemotePeer.sendEventControl")(function* () {
      yield* sendPayload(
        state,
        "events",
        yield* peerDecode(() =>
          encodeTeamProtocolV2Frame({
            version: 2,
            type: "event-control",
            control: toWireTeamProtocolV1ClientEvent(control),
          }),
        ),
      );
    })();
  }

  function sendPayload(
    state: PeerState,
    kind: ChannelKind,
    data: string | ArrayBuffer,
    sendOptions?: {
      /** Checked before the first frame leaves, so expired requests do not transmit after backpressure clears. */
      shouldSend?: () => boolean;
      onFrameSent?: () => void;
    },
  ) {
    return Effect.fn("RemotePeer.sendPayload")(function* () {
      const link = state.direct;
      if (link) {
        if (sendOptions?.shouldSend && !sendOptions.shouldSend()) return;
        // One whole payload per message: the socket has no message size limit to split for.
        const bulk = kind === "files" && !isString(data);
        yield* waitForDirectWritable(state, link, bulk);
        if (sendOptions?.shouldSend && !sendOptions.shouldSend()) return;
        if (!link.open) return yield* new RemotePeerError({ message: sourceText("error.remote.channelNotOpen") });
        yield* Effect.try({
          try: () => link.send(kind, data),
          catch: (error) =>
            new RemotePeerError({
              message: error instanceof Error ? error.message : sourceText("error.remote.requestNotSent"),
            }),
        });
        sendOptions?.onFrameSent?.();
        return;
      }
      const channel = state.channels[kind];
      if (channel?.readyState !== "open")
        return yield* new RemotePeerError({ message: sourceText("error.remote.channelNotOpen") });
      const maximumMessageSize = state.connection?.sctp?.maxMessageSize ?? Number.POSITIVE_INFINITY;
      const frames = yield* peerDecode(() => encodeTeamWebRtcPayload(data, maximumMessageSize));
      for (let index = 0; index < frames.length; index += 1) {
        const frame = frames[index];
        if (frame === undefined) continue;
        if (index === 0 && sendOptions?.shouldSend && !sendOptions.shouldSend()) return;
        yield* waitForWritable(state, channel);
        if (index === 0 && sendOptions?.shouldSend && !sendOptions.shouldSend()) return;
        yield* Effect.try({
          try: () => {
            if (frame instanceof ArrayBuffer) channel.send(frame);
            else channel.send(frame);
          },
          catch: (error) =>
            new RemotePeerError({
              message: error instanceof Error ? error.message : sourceText("error.remote.requestNotSent"),
            }),
        });
        sendOptions?.onFrameSent?.();
      }
    })();
  }

  /** A WebSocket has no `bufferedamountlow` event, so the wait reads the buffer until it drains. */
  function waitForDirectWritable(state: PeerState, link: DirectLink, bulk = false) {
    return Effect.fn("RemotePeer.waitForDirectWritable")(function* () {
      if (state.closed) return yield* new RemotePeerError({ message: sourceText("error.remote.serverDisconnected") });
      const highBytes = bulk ? DIRECT_BULK_BUFFER_HIGH_BYTES : DIRECT_BUFFER_HIGH_BYTES;
      const lowBytes = bulk ? DIRECT_BULK_BUFFER_LOW_BYTES : DIRECT_BUFFER_LOW_BYTES;
      if (link.bufferedAmount <= highBytes) return;
      return yield* Effect.callback<void, RemotePeerError>((resume) => {
        const startedAt = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () =>
          resume(Effect.fail(new RemotePeerError({ message: sourceText("error.remote.serverDisconnected") })));
        const check = () => {
          if (link.bufferedAmount <= lowBytes || !link.open) return resume(Effect.void);
          if (Date.now() - startedAt >= 60_000)
            return resume(
              Effect.fail(new RemotePeerError({ message: sourceText("error.remote.channelBackpressure") })),
            );
          timer = setTimeout(check, 25);
        };
        state.abort.signal.addEventListener("abort", onAbort, { once: true });
        check();
        return Effect.sync(() => {
          clearTimeout(timer);
          state.abort.signal.removeEventListener("abort", onAbort);
        });
      });
    })();
  }

  function waitForWritable(state: PeerState, channel: RTCDataChannel) {
    return Effect.fn("RemotePeer.waitForWritable")(function* () {
      if (state.closed) return yield* new RemotePeerError({ message: sourceText("error.remote.serverDisconnected") });
      if (channel.bufferedAmount <= 4 * 1024 * 1024) return;
      return yield* Effect.callback<void, RemotePeerError>((resume) => {
        const onLow = () => resume(Effect.void);
        const onAbort = () =>
          resume(Effect.fail(new RemotePeerError({ message: sourceText("error.remote.serverDisconnected") })));
        state.abort.signal.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(
          () =>
            resume(
              Effect.fail(
                new RemotePeerError({
                  message: sourceText("error.remote.channelBackpressure"),
                }),
              ),
            ),
          60_000,
        );
        channel.addEventListener("bufferedamountlow", onLow);
        if (channel.bufferedAmount <= channel.bufferedAmountLowThreshold) onLow();
        return Effect.sync(() => {
          clearTimeout(timer);
          channel.removeEventListener("bufferedamountlow", onLow);
          state.abort.signal.removeEventListener("abort", onAbort);
        });
      });
    })();
  }

  function restartIce(state: PeerState) {
    return Effect.fn("RemotePeer.restartIce")(function* () {
      const connection = state.connection;
      if (!connection || !state.connectionId) return;
      const connectionId = state.connectionId;
      yield* peerDecode(() => connection.restartIce());
      state.iceRestarts += 1;
      const offer = yield* peerCall(() => connection.createOffer({ iceRestart: true }));
      yield* peerCall(() => connection.setLocalDescription(offer));
      yield* peerDecode(() =>
        sendSignal(state, {
          type: "offer",
          version: SIGNAL_PROTOCOL_VERSION,
          connectionId,
          channel: "team",
          sdp: requiredSdp(offer),
        }),
      );
    })();
  }

  /**
   * Replaces a working peer with a new connection on the same session, before the host drops it for
   * too many ICE restarts. It waits for the writes in flight, so their result is not lost; a read in
   * flight fails and the consumer sends it again. The consumer gets no `connecting` update, and an
   * `online` update with `resync` at the end, because events between the two connections are lost.
   * A replacement that fails ends as any failed connection does: with an `offline` update.
   */
  function replaceQuietly(state: PeerState, actions: ActionsRef, reason?: "event-stall"): void {
    if (state.replacing) return;
    state.replacing = true;
    const deadline = Date.now() + REPLACE_WAIT_FOR_WRITES_MS;
    const attempt = () => {
      if (state.closed || peer !== state) return;
      // The next `ready` after the return to the foreground asks again.
      if (!active) {
        state.replacing = false;
        return;
      }
      if (writesInFlight > 0 && Date.now() < deadline) {
        setTimeout(attempt, REPLACE_RECHECK_MS);
        return;
      }
      if (reason) diagnose(state, "replace", reason);
      else diagnose(state, "ice-recovery", `replace after ${state.iceRestarts} ICE restarts`);
      void runPeerEffect(
        Effect.gen(function* () {
          yield* closePeer(actions.current.endSession, true);
          yield* connectPeerEffect(state.hostId, state.hostPublicKey, actions, true);
          yield* RemotePeerIO.use((io) =>
            io.connectionUpdate({ hostId: state.hostId, state: "online", message: null, resync: true }),
          );
        }),
      ).catch((error) => {
        // A peer that another connect made has its own updates. Only a replacement that left none fails here.
        // A disconnect or a connect that took over during the replacement is not its failure.
        if (peer !== null) return;
        const message = failureMessage(error);
        if (
          message === sourceText("error.remote.connectionReplaced") ||
          message === sourceText("error.remote.appInBackground")
        )
          return;
        const failure = referenced(message, failureReference(error));
        void runPeerEffect(connectionOffline(state, failure, actions)).catch(() => undefined);
      });
    };
    // The `ready` that asked for this finishes first, on the connection it has.
    setTimeout(attempt, 0);
  }

  function canSignal(state: PeerState): boolean {
    return state.signalReady && state.socket?.readyState === WebSocket.OPEN;
  }

  function sendSignal(state: PeerState, message: SignalClientMessage): void {
    const socket = state.socket;
    if (!socket || !canSignal(state)) throw new Error(sourceText("error.remote.signalOffline"));
    socket.send(JSON.stringify(message));
  }

  function scheduleReconnect(state: PeerState, actions: ActionsRef): void {
    if (!active || state.reconnectTimer !== null) return;
    // The connection deadline measures an active attempt, not the service's rate-limit wait.
    if (Date.now() < signalRetryAt && state.connectedTimer !== null) {
      clearTimeout(state.connectedTimer);
      state.connectedTimer = null;
    }
    // A signaling-only interruption can resume inside Signal's grace window while
    // the data channels stay online. A peer that recovers its ICE path needs Signal
    // for the restart. The recovery owner replaces dead peers.
    const delay = Math.max(
      signalRetryAt - Date.now(),
      isPeerOnline(state) || canRecoverPeer(state) || state.waitingForHost
        ? // The jitter spreads the clients that a Signal restart disconnects at the same time.
          Math.min(30_000, 500 * 2 ** state.reconnectAttempt++) * (0.5 + Math.random() / 2)
        : 60_000,
    );
    diagnose(state, "signal-retry", `in ${delay} ms`);
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      openSignal(state, actions);
    }, delay);
  }

  /** Keeps the deadline from before background entry. A new 45-minute wait could pass the credentials' expiry. */
  function resumeTurnRefresh(state: PeerState): void {
    scheduleTurnRefresh(state, Math.max(0, state.turnRefreshDueAt - Date.now()));
  }

  function scheduleTurnRefresh(state: PeerState, delay = SIGNAL_TURN_REFRESH_INTERVAL_MS): void {
    if (!active || state.closed || peer !== state) return;
    state.turnRefreshDueAt = Date.now() + delay;
    armTurnRefresh(state, delay);
  }

  /** Keeps `turnRefreshDueAt`: until a `ready` answers, the path still uses the old credentials. */
  function armTurnRefresh(state: PeerState, delay: number): void {
    if (!active || state.closed || peer !== state) return;
    if (state.turnRefreshTimer !== null) clearTimeout(state.turnRefreshTimer);
    state.turnRefreshTimer = setTimeout(() => {
      state.turnRefreshTimer = null;
      if (canSignal(state)) {
        try {
          // Null asks for the credentials of this socket, and Signal answers with a null `connectionId`.
          // With this connection's ID the answer read as the `ready` of a new socket.
          sendSignal(state, { type: "turn-refresh", version: SIGNAL_PROTOCOL_VERSION, connectionId: null });
        } catch {
          // The reconnect path will request fresh TURN credentials.
        }
      }
      armTurnRefresh(state, SIGNAL_TURN_REFRESH_INTERVAL_MS);
    }, delay);
  }

  /**
   * Checks the silence of a connected peer. A peer that heard nothing for `heartbeatIdleMs` sends the
   * compatibility probe; a probe that gets no answer fails the peer, and the consumer connects again.
   */
  function armHeartbeat(state: PeerState): void {
    if (heartbeatIdleMs <= 0 || !active || state.closed || peer !== state || state.heartbeatTimer !== null) return;
    state.heartbeatArmedAt = Date.now();
    state.heartbeatTimer = setTimeout(() => {
      state.heartbeatTimer = null;
      if (!active || state.closed || peer !== state) return;
      // A check this late means the page did not run, as on a locked phone or a computer that slept. After
      // this long the host has dropped the connection, so the peer fails now. A probe would only wait out
      // its answer window, 1.5 to 4 s, on a path that cannot answer.
      if (failIfSuspended(state)) return;
      // A path that ICE recovers, or a replacement that waits, has its own deadline.
      if (isPeerOnline(state) && !state.replacing && Date.now() - state.inboundAt >= heartbeatIdleMs)
        probe(state, "heartbeat");
      armHeartbeat(state);
    }, heartbeatCheckMs);
  }

  /**
   * Fails a peer whose heartbeat check is `REMOTE_PEER_LOST_AFTER_MS` past its time: the page did not
   * run for that long, and the host has dropped the connection. True when it failed the peer.
   */
  function failIfSuspended(state: PeerState): boolean {
    if (!state.authenticated || state.replacing || state.closed || peer !== state) return false;
    if (Date.now() - state.heartbeatArmedAt < REMOTE_PEER_LOST_AFTER_MS) return false;
    stopHeartbeat(state);
    failPeer(state, referenced(sourceText("error.remote.connectionDropped"), "webrtc/suspended"), actions);
    return true;
  }

  function stopHeartbeat(state: PeerState): void {
    if (state.heartbeatTimer !== null) clearTimeout(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }

  /** Sends the compatibility probe of a check. Its path judgment fails a dead peer in seconds. */
  function probe(state: PeerState, reason: NonNullable<PeerState["probing"]>): void {
    if (state.probing !== null || !active || state.closed || peer !== state || !isPeerOnline(state)) return;
    state.probing = reason;
    diagnose(state, "probe", reason);
    void runPeerEffect(requestEffect("GET", TEAM_API_ROUTES.compatibility, {}, undefined, undefined, PROBE_TIMEOUT_MS))
      .catch(() => undefined)
      .finally(() => {
        if (state.probing === reason) state.probing = null;
      });
  }

  function probeFailure(probing: PeerState["probing"]): ConnectionReportReason {
    if (probing === "heartbeat") return "heartbeat-timeout";
    if (probing === "read-timeout") return "read-timeout";
    return "probe-timeout";
  }

  /** Counts the end of an authenticated peer, so the next connection to its host can report it. */
  function noteFailure(state: PeerState, failure: RemotePeerError): void {
    if (!state.authenticated) return;
    noteRecovery(state, state.failureReason ?? connectionReportReason(failure.reference));
  }

  function noteRecovery(state: PeerState, reason: string): void {
    const count = (recoveries.get(reason) ?? 0) + 1;
    recoveries.set(reason, count);
    recoveryTotal += 1;
    pendingReport = { hostId: state.hostId, reason, failedAt: Date.now(), route: state.route };
  }

  /**
   * Tells the host why the last connection to it ended, so its log shows a recovery that only this
   * client saw. Only a fork host reads it; an older one answers with an error, which nothing waits for.
   */
  function sendConnectionReport(state: PeerState) {
    return Effect.suspend(() => {
      const report = pendingReport;
      if (
        !report ||
        report.hostId !== state.hostId ||
        !state.authenticated ||
        hostSupport?.hostId !== state.hostId ||
        !hostSupport.capabilities.includes(FORK_HOST_CAPABILITY)
      )
        return Effect.void;
      pendingReport = null;
      const payload = {
        reason: report.reason,
        count: recoveries.get(report.reason) ?? 1,
        total: recoveryTotal,
        offlineMs: Math.max(0, Date.now() - report.failedAt),
        route: report.route,
      };
      return notify(
        Effect.gen(function* () {
          const frame = yield* peerDecode(() =>
            encodeTeamProtocolV2Frame({
              version: 2,
              type: "request",
              requestId: createTeamRequestId((size) => crypto.getRandomValues(new Uint8Array(size))),
              operation: CONNECTION_REPORT_OPERATION,
              payload,
            }),
          );
          yield* sendPayload(state, "rpc", frame);
        }),
      );
    });
  }

  function failPeer(
    state: PeerState,
    error: unknown,
    actions: ActionsRef,
    code?: RemoteTeamConnectionUpdate["code"],
  ): void {
    if (state.closed || peer !== state) return;
    const failure = referenced(failureMessage(error), failureReference(error));
    const message = failure.message;
    noteFailure(state, failure);
    diagnose(state, "failed", code ? `${code}: ${message}` : message);
    rejectConnection(state, failure);
    void runPeerEffect(connectionOffline(state, failure, actions, code));
    // A revoked session or a host that broke the protocol starts again from a new session.
    void runPeerEffect(closePeer(actions.current.endSession, code === undefined));
  }

  /** `failPeer` for Effect code: the same steps in the same order, its notices forked into the work scope. */
  function failPeerEffect(
    state: PeerState,
    error: unknown,
    actions: ActionsRef,
    code?: RemoteTeamConnectionUpdate["code"],
  ) {
    return Effect.gen(function* () {
      if (state.closed || peer !== state) return;
      const failure = referenced(failureMessage(error), failureReference(error));
      const message = failure.message;
      noteFailure(state, failure);
      yield* notify(diagnosticCall(state, "failed", code ? `${code}: ${message}` : message));
      rejectConnection(state, failure);
      yield* notify(connectionOffline(state, failure, actions, code));
      // A revoked session or a host that broke the protocol starts again from a new session.
      // Uninterruptible as the other close: `dispose` must not stop the session end it started.
      yield* Effect.forkIn(closePeer(actions.current.endSession, code === undefined).pipe(Effect.ignore), workScope, {
        startImmediately: true,
        uninterruptible: true,
      });
    });
  }

  function failureMessage(error: unknown): string {
    return error instanceof Error ? error.message : sourceText("error.remote.webRtcConnectionFailed");
  }

  /** The end of an ICE path that did not come back. Only Signal can say that the host itself is offline. */
  function iceFailure(connectionState: RTCPeerConnectionState | undefined): RemotePeerError {
    if (connectionState === "failed") return referenced(sourceText("error.remote.iceFailed"), "webrtc/ice/failed");
    if (connectionState === "closed")
      return referenced(sourceText("error.remote.iceDisconnected"), "webrtc/ice/closed");
    return referenced(sourceText("error.remote.iceDisconnected"), "webrtc/ice/disconnected");
  }

  /** The connection deadline, with the step that did not finish: Signal, ICE, the channels, or authentication. */
  function connectTimeout(state: PeerState): RemotePeerError {
    const connection = state.connection;
    if (state.direct || state.directPending || state.directOnly)
      return referenced(sourceText("error.remote.desktopDidNotConnect"), referenceFrom("timeout", "connect", "direct"));
    if (!connection && state.lastSignalClose !== null)
      return referenced(
        sourceText("error.remote.signalClosed"),
        referenceFrom("signal", "close", state.lastSignalClose),
      );
    const stage = !connection
      ? "signal"
      : connection.connectionState !== "connected"
        ? "ice"
        : !CHANNELS.every((kind) => state.channels[kind]?.readyState === "open")
          ? "channels"
          : "auth";
    return referenced(sourceText("error.remote.desktopDidNotConnect"), referenceFrom("timeout", "connect", stage));
  }

  function connectionOffline(
    state: PeerState,
    failure: RemotePeerError,
    actions: ActionsRef,
    code?: RemoteTeamConnectionUpdate["code"],
  ) {
    const reference = failure.reference;
    return peerCall(() =>
      actions.current.onConnectionUpdate({
        hostId: state.hostId,
        state: "offline",
        message: failure.message,
        ...(code ? { code } : {}),
        ...(reference ? { reference } : {}),
      }),
    );
  }

  function rejectRequests(error: Error, readsOnly = false): void {
    for (const [id, pending] of pendingRequests) {
      if (readsOnly && pending.method !== "GET" && pending.method !== "HEAD") continue;
      pendingRequests.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  function releaseRetainedSession(endSession: (sessionId: string) => Promise<void>, keepHostId?: string) {
    return Effect.fn("RemotePeer.releaseRetainedSession")(function* () {
      const retained = retainedSession;
      if (!retained || retained.hostId === keepHostId) return;
      retainedSession = null;
      yield* peerCall(() => endSession(retained.sessionId)).pipe(Effect.catch(() => Effect.void));
    })();
  }

  function closePeer(endSession: (sessionId: string) => Promise<void>, retainSession = false) {
    return Effect.fn("RemotePeer.closePeer")(function* () {
      files.cancel();
      downloads.clear();
      const state = peer;
      peer = null;
      generation += 1;
      if (!state) return;
      state.closed = true;
      state.abort.abort();
      if (state.reconnectTimer !== null) clearTimeout(state.reconnectTimer);
      if (state.turnRefreshTimer !== null) clearTimeout(state.turnRefreshTimer);
      if (state.connectedTimer !== null) clearTimeout(state.connectedTimer);
      if (state.disconnectedTimer !== null) clearTimeout(state.disconnectedTimer);
      if (state.iceRecoveryTimer !== null) clearTimeout(state.iceRecoveryTimer);
      if (state.hostWaitTimer !== null) clearTimeout(state.hostWaitTimer);
      stopHeartbeat(state);
      clearDirect(state);
      state.socket?.close();
      state.connection?.close();
      for (const decoder of Object.values(state.decoders)) decoder?.reset();
      rejectRequests(new Error(sourceText("error.remote.serverDisconnected")));
      rejectConnection(state, new Error(sourceText("error.remote.serverDisconnected")));
      if (retainSession) {
        retainedSession = { hostId: state.hostId, sessionId: state.sessionId };
        return;
      }
      const previous = closingSessions.get(state.hostId);
      const cleanup = Deferred.makeUnsafe<void>();
      closingSessions.set(state.hostId, cleanup);
      yield* Effect.gen(function* () {
        if (previous) yield* Deferred.await(previous);
        yield* peerCall(() => endSession(state.sessionId)).pipe(Effect.catch(() => Effect.void));
      }).pipe(
        Effect.onExit((exit) =>
          Deferred.done(cleanup, exit).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (closingSessions.get(state.hostId) === cleanup) closingSessions.delete(state.hostId);
              }),
            ),
          ),
        ),
      );
    })();
  }

  /** The deadline of a connect attempt. It does not run while Signal holds the attempt for the host. */
  function armConnectedTimer(state: PeerState, actions: ActionsRef): void {
    if (!state.connected || state.connectedTimer !== null) return;
    state.connectedTimer = setTimeout(() => failPeer(state, connectTimeout(state), actions), 30_000);
  }

  /**
   * A host whose TURN allocations were all refused offers only its private addresses, and ICE takes
   * about 16 s to fail on them. When the host offered no relay or server-reflexive candidate and the
   * path is not up after `ROUTE_CHECK_MS`, the attempt fails now, and the next one (whose allocation
   * usually works) starts. A host on the same network connects on its private address before then.
   */
  function armRouteCheck(state: PeerState, sdp: string, actions: ActionsRef): void {
    if (ROUTABLE_CANDIDATE.test(sdp)) state.remoteRoutable = true;
    const connection = state.connection;
    setTimeout(() => {
      if (state.closed || peer !== state || state.authenticated || state.remoteRoutable) return;
      if (!connection || state.connection !== connection || connection.connectionState === "connected") return;
      failPeer(
        state,
        referenced(sourceText("error.remote.desktopDidNotConnect"), referenceFrom("timeout", "connect", "no-route")),
        actions,
      );
    }, ROUTE_CHECK_MS);
  }

  function settleConnected(state: PeerState): void {
    if (state.connectedTimer !== null) clearTimeout(state.connectedTimer);
    state.connectedTimer = null;
    if (state.connected) Deferred.doneUnsafe(state.connected, Effect.void);
    state.connected = null;
  }

  function rejectConnection(state: PeerState, error: Error): void {
    if (state.connectedTimer !== null) clearTimeout(state.connectedTimer);
    state.connectedTimer = null;
    if (state.connected) Deferred.doneUnsafe(state.connected, Effect.fail(peerError(error)));
    state.connected = null;
  }

  function channelLabel(kind: ChannelKind): string {
    if (kind === "desktop") return "openbot.remote-desktop.signal.v1";
    return TEAM_PROTOCOL_V2_CHANNELS[kind];
  }

  function channelKind(label: string): ChannelKind | null {
    if (label === TEAM_PROTOCOL_V2_CHANNELS.rpc) return "rpc";
    if (label === TEAM_PROTOCOL_V2_CHANNELS.events) return "events";
    if (label === TEAM_PROTOCOL_V2_CHANNELS.files) return "files";
    if (label === "openbot.remote-desktop.signal.v1") return "desktop";
    return null;
  }

  function descriptionFingerprint(description: RTCSessionDescription | null): string {
    const fingerprint = description?.sdp.match(/^a=fingerprint:sha-256\s+([^\r\n]+)$/imu)?.[1]?.trim();
    if (!fingerprint) throw new Error("The WebRTC channel binding is unavailable.");
    return fingerprint.toUpperCase();
  }

  function requiredSdp(description: RTCSessionDescriptionInit): string {
    if (!description.sdp) throw new Error("WebRTC did not create a session description.");
    return description.sdp;
  }

  function randomBase64Url(size: number): string {
    return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(size)));
  }
}

function signalErrorCode(data: string): string | null {
  try {
    const message = decodeSignalServerMessage(JSON.parse(data));
    return message?.type === "error" ? message.code : null;
  } catch {
    return null;
  }
}
