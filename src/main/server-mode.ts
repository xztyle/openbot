/**
 * A self-hosted server: the packaged Linux build that `install-server.sh` installs on a computer
 * with no screen. systemd starts it with `OPENBOT_SERVER=1` under a virtual display, and it is a
 * normal Remote host after its owner signs in.
 *
 * Nobody can use the window, so the `openbot` terminal command (`scripts/hosting/openbot`) talks to
 * this process over a Unix socket in the runtime directory that systemd makes for the service user
 * (mode 0700). Only that user and root can connect. Agents run as the same user, so the file mode does
 * not keep them out: each connection is checked with the kernel's peer credentials
 * (`control-socket-peer.ts`), and only `status` and `health` answer a process that descends from main.
 * Everything else answers only an operator: `docker exec`, or a shell on the server that is not part
 * of the service. The socket answers a closed list
 * of requests: status, health, the email-code sign-in, the sign-in with an operator's one-time claim,
 * the server name, sign-out, a Mobile Connect code, an operator-started database snapshot, the
 * sanitized diagnostics report, the analytics switch, the security audit rows, and a CPU profile or
 * stall stacks of the main process (`server-debug-profiler.ts`). It never sends the
 * session token, the sign-in code or the claim back. The Mobile Connect code signs one phone in to
 * the account of the server; the account service lets it work for one sign-in, for two minutes.
 *
 * The protocol is HTTP with form bodies and `key=value` text lines, so the command needs only
 * `curl --unix-socket`.
 */

import { chmod, lstat, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { parseHostedServerName } from "@openbot/contracts/hosted-servers";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { CentralAuthState } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Deferred, Effect } from "effect";
import QRCode from "qrcode";
import type { DatabaseSnapshot, DatabaseSnapshotError } from "../backend/database-snapshot";
import { runCauseEffect } from "../backend/effect-boundary";
import type { SecurityAuditLog } from "../backend/security-audit-log";
import type { CentralAuthManager } from "./central-auth-manager";
import { type ControlCaller, ControlSocketPeers } from "./control-socket-peer";
import type { HostService } from "./host-service";
import { readBodyWithin } from "./http-body";
import { createHostedMobileConnect } from "./mobile-connect-host";
import { RemoteWorkflowError, remoteCall, toRemoteWorkflowError } from "./remote-service-effects";
import type { ServerHealth } from "./server-health";
import type { ServerMemory } from "./server-memory";
import {
  applyControlSpaces,
  type ControlSpacesOptions,
  listControlSpaces,
  MAX_SPACES_BODY_BYTES,
} from "./server-mode-spaces";

const CONTROL_SOCKET_FILE = "control.sock";
/** Large enough for an operator message of the longest text that the app accepts. */
const MAX_BODY_BYTES = 256 * 1024;
const MAX_EMAIL_LENGTH = 254;
/** The name of a server whose owner signed in without one. The same default as a mobile connect. */
const DEFAULT_SERVER_NAME = "OpenBot";
const DEFAULT_AUDIT_ROWS = 50;
/**
 * The routes that any process of the service user may call: the Docker health check and the state.
 * Every other route changes the account, the host or an agent, or reads what an agent must not see,
 * so it answers only an operator (`control-socket-peer.ts`).
 */
const OPEN_ROUTES: ReadonlySet<string> = new Set(["GET /v1/health", "GET /v1/status"]);
const MAX_AUDIT_ROWS = 200;

export interface ServerModeEnvironment {
  controlSocketPath: string;
}

/** Returns null unless this process is a self-hosted server that systemd started. */
export function takeServerModeEnvironment(
  environment: NodeJS.ProcessEnv,
  isPackaged: boolean,
  platform: NodeJS.Platform,
): ServerModeEnvironment | null {
  if (!isPackaged || platform !== "linux" || environment.OPENBOT_SERVER !== "1") return null;
  // A hosted server signs in with its claim, not from a terminal.
  if (environment.OPENBOT_HOSTED_SERVER === "1") return null;
  const runtimeDirectory = environment.XDG_RUNTIME_DIR?.trim() ?? "";
  if (!isAbsolute(runtimeDirectory)) return null;
  return { controlSocketPath: join(runtimeDirectory, CONTROL_SOCKET_FILE) };
}

/** The analytics switch of this server. The environment can force it off for the whole run. */
export interface ServerModeAnalytics {
  /** True when the environment turns analytics off. A request cannot turn it on then. */
  lockedOff: boolean;
  set: (enabled: boolean) => Effect.Effect<void, { readonly cause: unknown }>;
}

export interface ServerModeOptions {
  environment: ServerModeEnvironment;
  version: string;
  centralAuth: Pick<
    CentralAuthManager,
    | "getState"
    | "requestEmailCode"
    | "verifyEmailCode"
    | "canPersistSession"
    | "redeemServerClaim"
    | "logout"
    | "createMobileConnect"
  >;
  host: Pick<HostService, "getStatus" | "configure" | "start" | "updateIdentity" | "getMobileConnectHost">;
  /** The memory guard, so that `status` shows the memory ceiling and the turn limit. */
  memory: (Pick<ServerMemory, "level" | "sample"> & { turnLimit(): number | "unlimited" }) | null;
  /** The security audit file, newest rows first. Absent where nothing records one. */
  audit?: Pick<SecurityAuditLog, "read">;
  onError: (message: string, error: unknown) => void;
  /** Operator actions are logged, so `docker logs` shows that a snapshot or a switch happened. */
  log?: (message: string) => void;
  /** Reads the state of the server for `status` and `health`. Without it, `status` shows only the account and the host. */
  health?: () => ServerHealth;
  /** Writes a verified copy of the database. Only a request from the operator calls it. */
  snapshot?: (destination: string) => Effect.Effect<DatabaseSnapshot, DatabaseSnapshotError>;
  /** The sanitized diagnostics report, as JSON text. */
  diagnostics?: () => Effect.Effect<string, { readonly cause: unknown }>;
  analytics?: ServerModeAnalytics;
  /** The routes that reach agents (`server-agent-operations.ts`). They read the raw body. */
  agentOperations?: {
    route(method: string | undefined, path: string, rawBody: string): Promise<Answer | null>;
  };
  /**
   * The direct transport (`docs/architecture/direct-transport.md`): `GET /v1/direct-transport` reads
   * its state, and `POST /v1/direct-transport` with `directOnly=0` or `directOnly=1` turns the WebRTC
   * fallback back on or off while the host runs.
   */
  directTransport?: {
    status(): {
      configured: boolean;
      url: string | null;
      directOnly: boolean;
      listening: boolean;
      connections: number;
    };
    setDirectOnly(value: boolean): Effect.Effect<void, { readonly cause: unknown }>;
  };
  /** The spaces routes; see `server-mode-spaces.ts`. */
  spaces?: ControlSpacesOptions;
  /** The CPU profile and stall routes (`server-debug-profiler.ts`). They read the raw body. */
  debug?: {
    route(method: string | undefined, path: string, rawBody: string): Promise<Answer | null>;
  };
  /** Tests only. */
  uid?: number;
  /** Tests only: who is on the other end of a connection. */
  caller?: (socket: Socket) => Promise<ControlCaller>;
}

export interface Answer {
  status: number;
  lines: Record<string, string | number | null>;
  /** A whole body instead of lines, for the report. */
  body?: string;
}

/** The HTTP status of each way a snapshot can fail. The CLI turns the code into a sentence. */
const SNAPSHOT_FAILURE_STATUS: Record<DatabaseSnapshotError["code"], number> = {
  invalid_path: 400,
  no_directory: 400,
  exists: 409,
  no_space: 507,
  backup_failed: 500,
  verify_failed: 500,
  write_failed: 500,
};

export class ServerMode {
  readonly #options: ServerModeOptions;
  readonly #sockets = new Set<Socket>();
  #server: Server | null = null;
  #pendingName: string | null = null;
  /** Why the last publish failed. Nobody reads the journal, so `status` shows it. */
  #publishError: string | null = null;
  #publishing: Deferred.Deferred<void> | null = null;
  /** One snapshot at a time: two copies would compete for the disk and the main thread. */
  #snapshotRunning = false;
  readonly #peers: ControlSocketPeers;

  constructor(options: ServerModeOptions) {
    this.#options = options;
    this.#peers = new ControlSocketPeers({ onError: options.onError });
  }

  /** Binds the control socket. It refuses a runtime directory that another user could enter. */
  readonly listen = Effect.fn("ServerMode.listen")(function* (this: ServerMode) {
    const path = this.#options.environment.controlSocketPath;
    const directory = yield* remoteCall(() => lstat(dirname(path)));
    const uid = this.#options.uid ?? process.getuid?.();
    if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0) {
      return yield* new RemoteWorkflowError({
        cause: new Error("The server runtime directory must be a private directory of the service user."),
      });
    }
    // A socket from the last run stays after a crash. Anything else at that path is not ours.
    const existing = yield* remoteCall(() =>
      lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      }),
    );
    if (existing && !existing.isSocket()) {
      return yield* new RemoteWorkflowError({ cause: new Error("The control socket path holds another file.") });
    }
    if (existing) yield* remoteCall(() => unlink(path));

    const server = createServer((request, response) => void this.#handle(request, response));
    server.on("connection", (socket) => {
      this.#sockets.add(socket);
      socket.on("close", () => this.#sockets.delete(socket));
    });
    yield* remoteCall(
      () =>
        new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(path, () => {
            server.removeListener("error", reject);
            resolve();
          });
        }),
    );
    this.#server = server;
    yield* remoteCall(() => chmod(path, 0o600));
  }).bind(this);

  readonly close = Effect.fn("ServerMode.close")(function* (this: ServerMode) {
    const server = this.#server;
    this.#server = null;
    if (!server) return;
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    yield* Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    });
  }).bind(this);

  /**
   * Names and starts the host of the signed-in account. The entry point calls this after each
   * sign-in and at the start, and the start retry calls it after a failure. Calls run one at a time,
   * so two callers never name two hosts.
   */
  readonly publish = Effect.fn("ServerMode.publish")(function* (this: ServerMode) {
    const previous = this.#publishing;
    const completed = Deferred.makeUnsafe<void>();
    this.#publishing = completed;
    return yield* Effect.gen({ self: this }, function* () {
      if (previous) yield* Deferred.await(previous);
      this.#publishError = null;
      if (this.#options.centralAuth.getState().status !== "signed_in") return;
      const { host } = this.#options;
      const serverName = this.#pendingName;
      // Only the owner supplies a name; it also renames the account's existing host.
      if (!host.getStatus().configured) yield* host.configure({ serverName: serverName ?? DEFAULT_SERVER_NAME });
      else if (serverName && host.getStatus().serverName !== serverName) yield* host.updateIdentity({ serverName });
      this.#pendingName = null;
      yield* host.start();
    }).pipe(
      Effect.tapError(({ cause }) =>
        Effect.sync(() => {
          this.#publishError = cause instanceof Error ? cause.message : sourceText("error.host.publishFailed");
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (this.#publishing === completed) this.#publishing = null;
          Deferred.doneUnsafe(completed, Effect.void);
        }),
      ),
    );
  }, Effect.uninterruptible).bind(this);

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let answer: Answer;
    try {
      const route = `${request.method ?? ""} ${request.url?.split("?")[0] ?? ""}`;
      if (!OPEN_ROUTES.has(route)) {
        const caller = await (this.#options.caller ?? ((socket) => this.#peers.caller(socket)))(request.socket);
        if (caller !== "operator") {
          this.#options.log?.(`The control socket refused ${route} to a process of an agent.`);
          answer = failure(403, "operator_only");
          this.#answer(response, answer);
          return;
        }
      }
      // The spaces routes read a larger JSON body of their own.
      const spaces = await this.#spacesRoute(request);
      const raw = spaces ? null : await readBody(request);
      const path = request.url?.split("?")[0] ?? "";
      answer =
        spaces ??
        (raw === null
          ? failure(413, "too_large")
          : ((await this.#options.agentOperations?.route(request.method, path, raw)) ??
            (await this.#options.debug?.route(request.method, path, raw)) ??
            (await this.#route(request.method, request.url, new URLSearchParams(raw)))));
    } catch (error) {
      this.#options.onError("A server control request failed.", error);
      // The messages of the account and host services are the ones the app shows. They name no secret.
      answer = failure(400, "failed", error instanceof Error ? error.message : null);
    }
    this.#answer(response, answer);
  }

  #answer(response: ServerResponse, answer: Answer): void {
    response
      .writeHead(answer.status, {
        "content-type": answer.body === undefined ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
        "cache-control": "no-store",
      })
      .end(answer.body ?? formatLines(answer.lines));
  }

  /** The spaces routes, which take and answer JSON; null for any other route. */
  async #spacesRoute(request: IncomingMessage): Promise<Answer | null> {
    const route = `${request.method ?? ""} ${request.url?.split("?")[0] ?? ""}`;
    if (route !== "GET /v1/spaces" && route !== "POST /v1/spaces/apply") return null;
    const spaces = this.#options.spaces;
    if (!spaces) return failure(404, "not_found");
    if (route === "GET /v1/spaces") return { status: 200, lines: {}, body: listControlSpaces(spaces).body };
    const body = await readBodyWithin(request, MAX_SPACES_BODY_BYTES);
    if (body === null) return failure(413, "too_large");
    const answer = await runCauseEffect(applyControlSpaces(spaces, body.toString("utf8")));
    this.#options.log?.("Spaces were applied from the control socket.");
    return { status: answer.status, lines: {}, body: answer.body };
  }

  async #route(method: string | undefined, url: string | undefined, body: URLSearchParams): Promise<Answer> {
    const path = url?.split("?")[0] ?? "";
    const route = `${method ?? ""} ${path}`;
    switch (route) {
      case "GET /v1/status":
        return this.#status();
      case "GET /v1/audit":
        return this.#audit(url);
      case "POST /v1/login/start":
        return runCauseEffect(this.#startLogin(body.get("email") ?? "", body.get("name")));
      case "POST /v1/login/verify":
        return runCauseEffect(this.#verifyLogin(body.get("challenge") ?? "", body.get("code") ?? "", body.get("name")));
      case "POST /v1/login/claim":
        return runCauseEffect(this.#claimLogin(body.get("claim") ?? "", body.get("name")));
      case "POST /v1/name":
        return runCauseEffect(this.#rename(body.get("name") ?? ""));
      case "GET /v1/health":
        return this.#health();
      case "GET /v1/diagnostics":
        return runCauseEffect(this.#diagnostics());
      case "POST /v1/backup":
        return runCauseEffect(this.#backup(body.get("path") ?? ""));
      case "POST /v1/analytics":
        return runCauseEffect(this.#setAnalytics(body.get("enabled") ?? ""));
      case "GET /v1/direct-transport":
        return this.#directTransport();
      case "POST /v1/direct-transport":
        return runCauseEffect(this.#setDirectOnly(body.get("directOnly")));
      case "POST /v1/mobile-connect":
        return runCauseEffect(this.#mobileConnect());
      case "POST /v1/logout":
        await runCauseEffect(
          this.#options.centralAuth.logout().pipe(Effect.mapError(({ cause }) => new RemoteWorkflowError({ cause }))),
        );
        return this.#status();
      default:
        return failure(404, "not_found");
    }
  }

  #directTransport(): Answer {
    const direct = this.#options.directTransport;
    if (!direct) return failure(404, "not_found");
    const state = direct.status();
    return {
      status: 200,
      lines: {
        configured: state.configured ? "yes" : "no",
        url: state.url,
        direct_only: state.directOnly ? "yes" : "no",
        listening: state.listening ? "yes" : "no",
        connections: state.connections,
      },
    };
  }

  #setDirectOnly(value: string | null) {
    return Effect.gen({ self: this }, function* () {
      const direct = this.#options.directTransport;
      if (!direct) return failure(404, "not_found");
      if (value !== "0" && value !== "1") return failure(400, "invalid_direct_only");
      yield* direct
        .setDirectOnly(value === "1")
        .pipe(Effect.mapError(({ cause }) => new RemoteWorkflowError({ cause })));
      this.#options.log?.(`The direct transport's directOnly is now ${value === "1" ? "on" : "off"}.`);
      return this.#directTransport();
    });
  }

  /** The newest audit rows as `row<N>=<JSON>` lines. The rows hold names and never values. */
  #audit(url: string | undefined): Answer {
    if (!this.#options.audit) return failure(404, "not_found");
    const asked = Number(new URL(url ?? "/", "http://control").searchParams.get("limit") ?? DEFAULT_AUDIT_ROWS);
    const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, MAX_AUDIT_ROWS) : DEFAULT_AUDIT_ROWS;
    const rows = this.#options.audit.read(limit);
    return {
      status: 200,
      lines: Object.fromEntries(rows.map((row, index) => [`row${index + 1}`, JSON.stringify(row)])),
    };
  }

  #status(): Answer {
    const account = this.#options.centralAuth.getState();
    const host = this.#options.host.getStatus();
    return {
      status: 200,
      lines: {
        version: this.#options.version,
        account: account.status,
        email: account.status === "signed_in" ? account.user.email : null,
        account_message: account.status === "error" ? account.issue.message : null,
        server: host.phase,
        server_name: host.serverName ?? this.#pendingName,
        server_message: this.#publishError ?? host.message,
        ...this.#options.health?.().lines,
        ...this.#memoryLines(),
      },
    };
  }

  /** 200 when the server can work, 503 when not. A Docker health check reads only the status code. */
  #health(): Answer {
    const health = this.#options.health?.();
    if (!health) return { status: 200, lines: { healthy: "yes" } };
    const { lines } = health;
    return {
      status: health.healthy ? 200 : 503,
      lines: {
        healthy: health.healthy ? "yes" : "no",
        health_problems: lines.health_problems ?? null,
        agent_init: lines.agent_init ?? null,
        agent_init_message: lines.agent_init_message ?? null,
        schema_version: lines.schema_version ?? null,
        uptime_s: lines.uptime_s ?? null,
      },
    };
  }

  readonly #diagnostics = Effect.fn("ServerMode.diagnostics")(function* (
    this: ServerMode,
  ): Effect.fn.Return<Answer, { readonly cause: unknown }> {
    const { diagnostics } = this.#options;
    if (!diagnostics) return failure(501, "unavailable");
    return { status: 200, lines: {}, body: yield* diagnostics() };
  });

  readonly #backup = Effect.fn("ServerMode.backup")(function* (
    this: ServerMode,
    path: string,
  ): Effect.fn.Return<Answer, never> {
    const { snapshot } = this.#options;
    if (!snapshot) return failure(501, "unavailable");
    if (!path.trim()) return failure(400, "invalid_path");
    if (this.#snapshotRunning) return failure(409, "backup_running");
    this.#snapshotRunning = true;
    return yield* snapshot(path).pipe(
      Effect.map((result): Answer => {
        this.#options.log?.(`A database snapshot was written (${result.bytes} bytes, schema ${result.schemaVersion}).`);
        return {
          status: 200,
          lines: { path: result.path, bytes: result.bytes, schema_version: result.schemaVersion, integrity: "ok" },
        };
      }),
      Effect.catch((error) => {
        this.#options.onError("A database snapshot failed.", error.cause ?? error.code);
        return Effect.succeed(failure(SNAPSHOT_FAILURE_STATUS[error.code], error.code));
      }),
      Effect.ensuring(
        Effect.sync(() => {
          this.#snapshotRunning = false;
        }),
      ),
    );
  });

  readonly #setAnalytics = Effect.fn("ServerMode.setAnalytics")(function* (
    this: ServerMode,
    value: string,
  ): Effect.fn.Return<Answer, { readonly cause: unknown }> {
    const { analytics } = this.#options;
    if (!analytics) return failure(501, "unavailable");
    const requested = ANALYTICS_SWITCH[value.trim().toLowerCase()];
    if (requested === undefined) return failure(400, "invalid_request");
    if (requested && analytics.lockedOff) return failure(409, "disabled_by_environment");
    yield* analytics.set(requested);
    this.#options.log?.(`Product analytics were turned ${requested ? "on" : "off"} by the operator.`);
    return this.#status();
  });

  #memoryLines(): Answer["lines"] {
    const memory = this.#options.memory;
    const sample = memory?.sample();
    if (!memory || !sample) return {};
    return {
      memory_level: memory.level(),
      memory_limit: sample.total,
      memory_available: sample.available,
      turn_limit: memory.turnLimit(),
    };
  }

  readonly #startLogin = Effect.fn("ServerMode.startLogin")(function* (
    this: ServerMode,
    email: string,
    name: string | null,
  ): Effect.fn.Return<Answer, RemoteWorkflowError> {
    const normalized = email.trim();
    if (!normalized.includes("@") || normalized.length > MAX_EMAIL_LENGTH) return failure(400, "invalid_email");
    // The name is stored only at the code check. A check here refuses it before an email is sent.
    if (name !== null && !parseHostedServerName(name)) return nameFailure(name);
    if (this.#options.centralAuth.getState().status === "signed_in") return failure(409, "signed_in");
    const state = yield* this.#options.centralAuth
      .requestEmailCode(normalized)
      .pipe(Effect.mapError(({ cause }) => new RemoteWorkflowError({ cause })));
    if (state.status === "code_sent" && !state.issue) {
      return { status: 200, lines: { challenge: state.challengeId, expires_at: state.expiresAt } };
    }
    return issueFailure(state);
  });

  readonly #verifyLogin = Effect.fn("ServerMode.verifyLogin")(function* (
    this: ServerMode,
    challenge: string,
    code: string,
    name: string | null,
  ): Effect.fn.Return<Answer, RemoteWorkflowError> {
    if (!challenge.trim() || !code.trim()) return failure(400, "invalid_request");
    if (name !== null) {
      // The host refuses such a name only when it publishes, after the sign-in.
      const serverName = parseHostedServerName(name);
      if (!serverName) return nameFailure(name);
      this.#pendingName = serverName;
    }
    const state = yield* this.#options.centralAuth
      .verifyEmailCode(challenge.trim(), code.trim())
      .pipe(Effect.mapError(({ cause }) => new RemoteWorkflowError({ cause })));
    // The entry point publishes the host when the account change is applied. `status` shows it.
    if (state.status === "signed_in") return this.#status();
    return issueFailure(state);
  });

  /** Signs in with a one-time claim that an operator made for the owner's email. */
  readonly #claimLogin = Effect.fn("ServerMode.claimLogin")(function* (
    this: ServerMode,
    claim: string,
    name: string | null,
  ): Effect.fn.Return<Answer, RemoteWorkflowError> {
    if (!claim.trim()) return failure(400, "invalid_request");
    let serverName: string | null = null;
    if (name !== null) {
      serverName = parseHostedServerName(name);
      if (!serverName) return nameFailure(name);
    }
    const { centralAuth } = this.#options;
    const status = centralAuth.getState().status;
    if (status === "signed_in") return failure(409, "signed_in");
    // Another state can hold a stored session, which a failed claim would remove.
    if (status !== "signed_out" && status !== "code_sent") return failure(409, `account_${status}`);
    // The claim works once. A session that is not stored would end at the next start.
    if (!centralAuth.canPersistSession()) return failure(409, "session_not_storable");
    const previousName = this.#pendingName;
    if (serverName) this.#pendingName = serverName;
    const issue = yield* centralAuth
      .redeemServerClaim(claim.trim())
      .pipe(Effect.mapError(({ cause }) => new RemoteWorkflowError({ cause })));
    if (issue) {
      this.#pendingName = previousName;
      return failure(issue.code === "server_claim_invalid" ? 400 : 502, issue.code, issue.message);
    }
    // The entry point publishes the host when the account change is applied. `status` shows it.
    return this.#status();
  });

  /**
   * A Mobile Connect code as a QR code for a terminal, in base64 because an answer line holds no line
   * break. The terminal has no other way to show the code to a phone.
   */
  readonly #mobileConnect = Effect.fn("ServerMode.mobileConnect")(function* (
    this: ServerMode,
  ): Effect.fn.Return<Answer, RemoteWorkflowError> {
    const account = this.#options.centralAuth.getState();
    if (account.status !== "signed_in") return issueFailure(account);
    // A publish that runs now can give the host its name. The code binds the host that it publishes.
    yield* this.publish();
    const ticket = yield* createHostedMobileConnect(this.#options).pipe(toRemoteWorkflowError);
    const qr = yield* remoteCall(() => QRCode.toString(ticket.qrData, { type: "terminal", small: true }));
    return { status: 200, lines: { qr: Buffer.from(qr).toString("base64"), expires_at: ticket.expiresAt } };
  });

  readonly #rename = Effect.fn("ServerMode.rename")(function* (
    this: ServerMode,
    name: string,
  ): Effect.fn.Return<Answer, RemoteWorkflowError> {
    const serverName = parseHostedServerName(name);
    if (!serverName) return nameFailure(name);
    const { host } = this.#options;
    if (host.getStatus().configured) {
      yield* host.updateIdentity({ serverName });
    } else {
      this.#pendingName = serverName;
      yield* this.publish();
    }
    return this.#status();
  });
}

const ANALYTICS_SWITCH: Record<string, boolean | undefined> = {
  on: true,
  true: true,
  "1": true,
  off: false,
  false: false,
  "0": false,
};

/** The form body, or null when it is larger than a control request can be. */
async function readBody(request: IncomingMessage): Promise<string | null> {
  const body = await readBodyWithin(request, MAX_BODY_BYTES);
  return body === null ? null : body.toString("utf8");
}

function failure(status: number, error: string, message: string | null = null): Answer {
  return { status, lines: { error, message } };
}

/** The message of the team store for a name that it refuses. */
function nameFailure(name: string): Answer {
  const length = name.trim().length;
  const message =
    length < INPUT_LIMITS.serverNameMin || length > INPUT_LIMITS.serverName
      ? sourceText("error.team.serverNameLength", { min: INPUT_LIMITS.serverNameMin, max: INPUT_LIMITS.serverName })
      : sourceText("error.team.serverNameHostname");
  return failure(400, "invalid_name", message);
}

function issueFailure(state: CentralAuthState): Answer {
  if ((state.status === "code_sent" || state.status === "error") && state.issue) {
    return failure(state.status === "error" ? 502 : 400, state.issue.code, state.issue.message);
  }
  return failure(409, `account_${state.status}`);
}

/** One `key=value` line for each value. A value never breaks its line. */
function formatLines(lines: Answer["lines"]): string {
  return Object.entries(lines)
    .filter((entry): entry is [string, string | number] => entry[1] !== null && entry[1] !== "")
    .map(([key, value]) => `${key}=${String(value).replace(/[\r\n]+/gu, " ")}\n`)
    .join("");
}
