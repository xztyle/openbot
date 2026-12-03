import { randomBytes, randomUUID, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import {
  DIRECT_CLOSE,
  DIRECT_HELLO_TIMEOUT_MS,
  DIRECT_MAX_MESSAGE_BYTES,
  DIRECT_REAUTH_DEADLINE_MS,
  DIRECT_TRANSPORT_PROTOCOL,
  type DirectChannel,
  type DirectRefusalCode,
  decodeDirectControl,
  decodeDirectHandshake,
  decodeDirectPlaintext,
  directFingerprint,
  directReauthTranscript,
  encodeDirectPlaintext,
} from "@openbot/contracts/team-protocol/direct-transport-v1";
import { createOpenBotLogger } from "@openbot/logging";
import {
  createDirectKeyPair,
  type DirectKeyPair,
  deriveDirectKeys,
  openDirect,
  sealDirect,
} from "@openbot/team-client/direct-crypto";
import { Effect, Exit } from "effect";
import type * as Ws from "ws";
import type { VerifiedRemoteSessionTicket } from "./central-auth-manager";
import { RemoteWorkflowError } from "./remote-service-effects";
import type { TeamWebRtcBridge, TeamWebRtcChannel, TeamWebRtcSendQueue } from "./team-webrtc-bridge";
import { TeamWebRtcHostPeer, type TeamWebRtcHostPeerOptions } from "./team-webrtc-host-peer";
import { rawDataBytes } from "./ws-raw-data";

/**
 * The host end of the direct transport (`docs/architecture/direct-transport.md`): a WebSocket
 * listener for devices that reach this host at a public address, in place of Signal and WebRTC.
 * Each socket gets the same `TeamWebRtcHostPeer` that a WebRTC device gets, through a bridge with
 * the same events, so the Team API, events, files and desktop streams run the same code. Only the
 * transport differs: an X25519 exchange, ChaCha20-Poly1305 on each message, and the ticket checked
 * here before the peer's own signed authentication.
 */

const requireModule = createRequire(import.meta.url);
const webSockets: typeof Ws = requireModule(join(dirname(requireModule.resolve("ws/package.json")), "index.js"));
const logger = createOpenBotLogger("team-direct-host");

/** Unsent bytes on one socket before a send waits, as for a data channel. */
const SEND_HIGH_BYTES = 4 * 1024 * 1024;
const SEND_LOW_BYTES = 1024 * 1024;
const SEND_WAIT_LIMIT_MS = 60_000;
/** A ping keeps a quiet socket open through proxies that close idle ones (Cloudflare: 100 s). */
const PING_INTERVAL_MS = 30_000;
const REAUTH_CHECK_MS = 15_000;

/** The WebRTC bridge's events. This bridge sends only `connected`, `data` and `disconnected`. */
type DirectHostBridgeEvents = TeamWebRtcBridge extends EventEmitter<infer Events> ? Events : never;

/** What `TeamWebRtcHostPeer` and its file transfer use of the WebRTC bridge, over direct sockets. */
class DirectHostBridge extends EventEmitter<DirectHostBridgeEvents> {
  readonly #host: TeamDirectHost;
  constructor(host: TeamDirectHost) {
    super();
    this.#host = host;
    // Each peer and its file transfer listen to every connection's events and keep their own.
    this.setMaxListeners(0);
  }

  readonly send = Effect.fn("DirectHostBridge.send")(function* (
    this: DirectHostBridge,
    peerId: string,
    channel: TeamWebRtcChannel,
    data: string | ArrayBuffer,
  ): Effect.fn.Return<TeamWebRtcSendQueue | null, RemoteWorkflowError> {
    return yield* this.#host.send(peerId, channel, data);
  }).bind(this);

  readonly disconnectPeer = Effect.fn("DirectHostBridge.disconnectPeer")(function* (
    this: DirectHostBridge,
    peerId: string,
  ) {
    yield* Effect.sync(() => this.#host.close(peerId, DIRECT_CLOSE.revoked));
  }).bind(this);
}

interface DirectConnection {
  peerId: string;
  socket: Ws.WebSocket;
  claims: VerifiedRemoteSessionTicket;
  hostFingerprint: string;
  clientFingerprint: string;
  sendKey: Uint8Array;
  receiveKey: Uint8Array;
  sendCounter: number;
  receiveCounter: number;
  peer: TeamWebRtcHostPeer;
  lastAuthAt: number;
  reauthRunning: boolean;
}

export interface TeamDirectHostOptions extends Omit<TeamWebRtcHostPeerOptions, "bridge" | "refuseWebRtc"> {
  verifyClientTicket: (ticket: string) => Effect.Effect<VerifiedRemoteSessionTicket, RemoteWorkflowError>;
  /** A connection that did not prove its session again within this time closes. */
  reauthDeadlineMs?: number;
}

export interface TeamDirectHostListen {
  host: string;
  port: number;
  /** The path of the endpoint, such as `/v1/direct`. */
  path: string;
}

export class TeamDirectHost {
  readonly #options: TeamDirectHostOptions;
  readonly bridge: DirectHostBridge;
  readonly #connections = new Map<string, DirectConnection>();
  #server: Server | null = null;
  #sockets: Ws.WebSocketServer | null = null;
  #hostId: string | null = null;
  #localApiPort: number | null = null;
  #path = "/v1/direct";
  #timers: ReturnType<typeof setInterval>[] = [];

  constructor(options: TeamDirectHostOptions) {
    this.#options = options;
    this.bridge = new DirectHostBridge(this);
  }

  /** The number of authenticated direct connections now, for status and the log. */
  connectionCount(): number {
    return this.#connections.size;
  }

  hasActiveTransfers(): boolean {
    return [...this.#connections.values()].some((connection) => connection.peer.hasActiveTransfers());
  }

  /** Starts listening, or moves an open listener to a new host and Team API port. */
  readonly start = Effect.fn("TeamDirectHost.start")(function* (
    this: TeamDirectHost,
    input: { hostId: string; localApiPort: number; listen: TeamDirectHostListen },
  ) {
    if (this.#hostId !== input.hostId || this.#localApiPort !== input.localApiPort) this.#closeAll(1012);
    this.#hostId = input.hostId;
    this.#localApiPort = input.localApiPort;
    this.#path = input.listen.path;
    if (this.#server) return;
    const sockets = new webSockets.WebSocketServer({
      noServer: true,
      maxPayload: DIRECT_MAX_MESSAGE_BYTES + 64,
      perMessageDeflate: false,
      handleProtocols: (protocols) => (protocols.has(DIRECT_TRANSPORT_PROTOCOL) ? DIRECT_TRANSPORT_PROTOCOL : false),
    });
    const server = createServer((_request, response) => {
      response.writeHead(404, { "Content-Type": "text/plain" }).end();
    });
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (request.url ?? "").split("?")[0];
      const protocols = String(request.headers["sec-websocket-protocol"] ?? "")
        .split(",")
        .map((value) => value.trim());
      if (path !== this.#path || !protocols.includes(DIRECT_TRANSPORT_PROTOCOL) || !this.#hostId) {
        socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        return;
      }
      sockets.handleUpgrade(request, socket, head, (webSocket) => this.#accept(webSocket));
    });
    yield* Effect.callback<void, RemoteWorkflowError>((resume) => {
      const failed = (cause: Error) => resume(Effect.fail(new RemoteWorkflowError({ cause })));
      server.once("error", failed);
      server.listen(input.listen.port, input.listen.host, () => {
        server.off("error", failed);
        resume(Effect.void);
      });
    });
    this.#server = server;
    this.#sockets = sockets;
    const ping = setInterval(() => {
      for (const connection of this.#connections.values()) {
        if (connection.socket.readyState === webSockets.WebSocket.OPEN) connection.socket.ping();
      }
    }, PING_INTERVAL_MS);
    const deadline = this.#options.reauthDeadlineMs ?? DIRECT_REAUTH_DEADLINE_MS;
    const reauth = setInterval(
      () => {
        const now = Date.now();
        for (const connection of this.#connections.values()) {
          if (!connection.reauthRunning && now - connection.lastAuthAt > deadline) {
            logger.info("A direct connection closed: its session was not proven again in time.");
            this.close(connection.peerId, DIRECT_CLOSE.authentication);
          }
        }
      },
      Math.min(REAUTH_CHECK_MS, Math.max(100, Math.floor(deadline / 4))),
    );
    ping.unref?.();
    reauth.unref?.();
    this.#timers = [ping, reauth];
    logger.info("The direct transport listens.", { address: `${input.listen.host}:${input.listen.port}` });
  }).bind(this);

  readonly stop = Effect.fn("TeamDirectHost.stop")(function* (this: TeamDirectHost) {
    this.#hostId = null;
    this.#localApiPort = null;
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
    const peers = [...this.#connections.values()].map((connection) => connection.peer);
    this.#closeAll(1001);
    yield* Effect.forEach(peers, (peer) => peer.dispose(), { concurrency: "unbounded", discard: true });
    const server = this.#server;
    this.#server = null;
    this.#sockets?.close();
    this.#sockets = null;
    if (server)
      yield* Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      });
  }).bind(this);

  /** Ends the direct connections of a revoked session at once. */
  readonly revokeSession = Effect.fn("TeamDirectHost.revokeSession")(function* (
    this: TeamDirectHost,
    sessionId: string,
  ) {
    for (const connection of [...this.#connections.values()]) {
      if (connection.claims.sessionId !== sessionId) continue;
      yield* connection.peer.revokeSession(sessionId);
      this.close(connection.peerId, DIRECT_CLOSE.revoked);
    }
  }).bind(this);

  close(peerId: string, code: number): void {
    const connection = this.#connections.get(peerId);
    if (!connection) return;
    try {
      connection.socket.close(code);
    } catch {
      connection.socket.terminate();
    }
  }

  readonly send = Effect.fn("TeamDirectHost.send")(function* (
    this: TeamDirectHost,
    peerId: string,
    channel: TeamWebRtcChannel,
    data: string | ArrayBuffer,
  ): Effect.fn.Return<TeamWebRtcSendQueue | null, RemoteWorkflowError> {
    const connection = this.#connections.get(peerId);
    if (!connection || connection.socket.readyState !== webSockets.WebSocket.OPEN)
      return yield* new RemoteWorkflowError({ cause: new Error("The direct connection is closed.") });
    const queued = connection.socket.bufferedAmount;
    if (queued > SEND_HIGH_BYTES) yield* waitForDrain(connection.socket);
    if (connection.socket.readyState !== webSockets.WebSocket.OPEN)
      return yield* new RemoteWorkflowError({ cause: new Error("The direct connection is closed.") });
    this.#seal(connection, channel, data);
    return { queuedBytes: queued, connectionQueuedBytes: queued };
  }).bind(this);

  #seal(connection: DirectConnection, channel: DirectChannel, data: string | ArrayBuffer): void {
    connection.socket.send(
      sealDirect(connection.sendKey, connection.sendCounter++, encodeDirectPlaintext(channel, data)),
    );
  }

  #closeAll(code: number): void {
    for (const peerId of [...this.#connections.keys()]) this.close(peerId, code);
  }

  #accept(socket: Ws.WebSocket): void {
    const hostId = this.#hostId;
    const localApiPort = this.#localApiPort;
    if (!hostId || localApiPort === null) {
      refuse(socket, "unavailable", DIRECT_CLOSE.unavailable);
      return;
    }
    const keys = createDirectKeyPair((size) => new Uint8Array(randomBytes(size)));
    const hostKey = keys.publicKey;
    socket.send(JSON.stringify({ v: 1, type: "key", key: hostKey }));
    const helloTimer = setTimeout(
      () => refuse(socket, "authentication_required", DIRECT_CLOSE.authentication),
      DIRECT_HELLO_TIMEOUT_MS,
    );
    /** The connection once its ticket is checked; `ready` once its peer is set up. */
    const slot: { connection: DirectConnection | null; ready: boolean; waiting: Buffer[] } = {
      connection: null,
      ready: false,
      waiting: [],
    };
    let helloSeen = false;
    socket.on("message", (raw, binary) => {
      if (!binary) {
        if (helloSeen) {
          socket.close(DIRECT_CLOSE.protocol);
          return;
        }
        helloSeen = true;
        clearTimeout(helloTimer);
        const hello = decodeDirectHandshake(raw.toString());
        if (hello?.type !== "hello") {
          refuse(socket, "protocol_error", DIRECT_CLOSE.protocol);
          return;
        }
        void this.#hello(socket, slot, hostId, localApiPort, keys, hostKey, hello.key, hello.ticket).then((opened) => {
          if (!opened) return;
          // The client sends its authentication right after the hello: it waited here, in order.
          slot.ready = true;
          for (const bytes of slot.waiting.splice(0)) this.#receive(opened, bytes);
        });
        return;
      }
      const bytes = Buffer.from(rawDataBytes(raw));
      // Binary data before the hello, or after a refused one, is not this protocol.
      if (!helloSeen) {
        socket.close(DIRECT_CLOSE.protocol);
        return;
      }
      if (slot.ready && slot.connection) this.#receive(slot.connection, bytes);
      else if (slot.waiting.length < 64) slot.waiting.push(bytes);
      else socket.close(DIRECT_CLOSE.protocol);
    });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(helloTimer);
      const opened = slot.connection;
      if (!opened || this.#connections.get(opened.peerId) !== opened) return;
      this.#connections.delete(opened.peerId);
      this.bridge.emit("disconnected", opened.peerId);
      void Effect.runPromiseExit(opened.peer.dispose());
      logger.info("A device's direct connection closed.", { connections: this.#connections.size });
    });
  }

  async #hello(
    socket: Ws.WebSocket,
    slot: { connection: DirectConnection | null },
    hostId: string,
    localApiPort: number,
    own: DirectKeyPair,
    hostKey: string,
    clientKey: string,
    ticket: string,
  ): Promise<DirectConnection | null> {
    const verified = await Effect.runPromiseExit(this.#options.verifyClientTicket(ticket));
    if (socket.readyState !== webSockets.WebSocket.OPEN) return null;
    if (Exit.isFailure(verified)) {
      logger.info("A direct connection was refused: its ticket is invalid or expired.");
      refuse(socket, "authentication_required", DIRECT_CLOSE.authentication);
      return null;
    }
    const claims = verified.value;
    if (claims.hostId !== hostId || this.#hostId !== hostId) {
      refuse(socket, "wrong_host", DIRECT_CLOSE.wrongHost);
      return null;
    }
    if (claims.sessionExpiresAt * 1_000 <= Date.now()) {
      refuse(socket, "authentication_required", DIRECT_CLOSE.authentication);
      return null;
    }
    let secrets: { sendKey: Uint8Array; receiveKey: Uint8Array };
    try {
      const keys = deriveDirectKeys("host", own, clientKey, hostKey);
      secrets = { sendKey: keys.send, receiveKey: keys.receive };
    } catch {
      refuse(socket, "protocol_error", DIRECT_CLOSE.protocol);
      return null;
    }
    const peerId = `direct:${randomUUID()}`;
    const peer = new TeamWebRtcHostPeer(
      {
        ...this.#options,
        bridge: this.bridge,
      },
      { peerId, hostId, localApiPort },
    );
    const connection: DirectConnection = {
      peerId,
      socket,
      claims,
      hostFingerprint: directFingerprint(hostKey),
      clientFingerprint: directFingerprint(clientKey),
      ...secrets,
      sendCounter: 0,
      receiveCounter: 0,
      peer,
      lastAuthAt: Date.now(),
      reauthRunning: false,
    };
    slot.connection = connection;
    this.#connections.set(peerId, connection);
    await Effect.runPromiseExit(
      peer.incoming({
        hostId,
        connectionId: peerId,
        sessionId: claims.sessionId,
        userId: claims.userId,
        membershipId: claims.membershipId,
        role: claims.role,
        sessionExpiresAt: claims.sessionExpiresAt,
      }),
    );
    if (this.#connections.get(peerId) !== connection) return null;
    this.bridge.emit("connected", peerId, {
      localFingerprint: connection.hostFingerprint,
      remoteFingerprint: connection.clientFingerprint,
    });
    logger.info("A device connected over the direct transport.", {
      role: claims.role,
      connections: this.#connections.size,
    });
    return connection;
  }

  #receive(connection: DirectConnection, bytes: Buffer): void {
    let plaintext: Uint8Array;
    try {
      plaintext = openDirect(connection.receiveKey, connection.receiveCounter++, bytes);
    } catch {
      this.close(connection.peerId, DIRECT_CLOSE.protocol);
      return;
    }
    const decoded = decodeDirectPlaintext(plaintext);
    if (!decoded) {
      this.close(connection.peerId, DIRECT_CLOSE.protocol);
      return;
    }
    if (decoded.channel === "control") {
      if (typeof decoded.data === "string") void this.#control(connection, decoded.data);
      return;
    }
    this.bridge.emit("data", connection.peerId, decoded.channel, decoded.data);
  }

  /** A `reauth`: a new ticket of the same session, key and member, signed over this connection's keys. */
  async #control(connection: DirectConnection, text: string): Promise<void> {
    const message = decodeDirectControl(text);
    if (message?.type !== "reauth") return;
    connection.reauthRunning = true;
    const verified = await Effect.runPromiseExit(this.#options.verifyClientTicket(message.ticket));
    connection.reauthRunning = false;
    if (this.#connections.get(connection.peerId) !== connection) return;
    const original = connection.claims;
    const claims = Exit.isSuccess(verified) ? verified.value : null;
    const valid =
      claims !== null &&
      claims.hostId === original.hostId &&
      claims.sessionId === original.sessionId &&
      claims.userId === original.userId &&
      claims.membershipId === original.membershipId &&
      claims.role === original.role &&
      claims.clientPublicKey === original.clientPublicKey &&
      claims.authEpoch >= original.authEpoch &&
      verifySignature(
        original.clientPublicKey,
        directReauthTranscript({
          hostId: original.hostId,
          sessionId: original.sessionId,
          ticket: message.ticket,
          clientFingerprint: connection.clientFingerprint,
          hostFingerprint: connection.hostFingerprint,
        }),
        message.signature,
      );
    if (!valid) {
      logger.info("A direct connection closed: its session could not be proven again.");
      this.#seal(connection, "control", JSON.stringify({ type: "reauth-refused" }));
      this.close(connection.peerId, DIRECT_CLOSE.authentication);
      return;
    }
    connection.lastAuthAt = Date.now();
    this.#seal(connection, "control", JSON.stringify({ type: "reauth-ok" }));
  }
}

function refuse(socket: Ws.WebSocket, code: DirectRefusalCode, closeCode: number): void {
  if (socket.readyState !== webSockets.WebSocket.OPEN) return;
  socket.send(JSON.stringify({ v: 1, type: "refused", code }));
  socket.close(closeCode);
}

function verifySignature(publicKeyPem: string, transcript: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(transcript), publicKeyPem, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

function waitForDrain(socket: Ws.WebSocket) {
  return Effect.callback<void, RemoteWorkflowError>((resume) => {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (socket.readyState !== webSockets.WebSocket.OPEN || socket.bufferedAmount <= SEND_LOW_BYTES)
        return resume(Effect.void);
      if (Date.now() - startedAt >= SEND_WAIT_LIMIT_MS)
        return resume(
          Effect.fail(new RemoteWorkflowError({ cause: new Error("The direct connection does not take data.") })),
        );
      timer = setTimeout(check, 25);
    };
    check();
    return Effect.sync(() => clearTimeout(timer));
  });
}
