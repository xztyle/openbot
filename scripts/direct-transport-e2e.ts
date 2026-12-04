// Checks the direct transport (docs/architecture/direct-transport.md) end to end: the real client
// peer (`createRemoteTeamPeer`) against a real host direct listener (`TeamDirectHost`), with the real
// `TeamWebRtcHostPeer` behind it and a real `TeamApiServer` on a temporary profile. Tickets are real
// ES256 tokens, checked by the host as the account service's keys are. A stand-in Signal service
// only records the `hello` of a client that falls back to WebRTC: no WebRTC runs in this process.
// - happy path: a host with a direct address is reached over it; Signal hears nothing.
// - Team API over direct: compatibility, reads, an upload on the files channel, a download back,
//   and a host event on the events channel.
// - reauth: the client proves its session again with new tickets and stays online; a revoked
//   session (the account service opens another) ends the connection; a client that does not prove
//   it is closed by the host; a session revoked on the host ends the connection at once.
// - auth refusal: a garbage ticket and an expired ticket are refused; with `directOnly` the client
//   reports the ticket error and does not use Signal.
// - fallback: an address with no listener, and a host that refuses the ticket's host, fall back to
//   Signal with no `offline` update; with `directOnly` the client reports offline instead.
// - no direct address: a local install uses Signal and WebRTC only, and the listener sees nothing.
// - directOnly on the host: a WebRTC peer gets a compatibility answer that asks for a newer app,
//   and a refusal with the plain message for every other request.
// Run: `bun scripts/direct-transport-e2e.ts`. Writes .openbot-build/direct-transport-e2e/report.json.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { REMOTE_TICKET_AUDIENCE } from "@openbot/contracts/signal-protocol/ticket";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_BOOTSTRAP_CAPABILITIES } from "@openbot/contracts/team-protocol";
import {
  decodeTeamProtocolV2AuthFrame,
  decodeTeamProtocolV2RpcFrame,
  encodeTeamProtocolV2Frame,
  teamProtocolV2AuthenticationTranscript,
} from "@openbot/contracts/team-protocol/v2";
import {
  createRemoteTeamPeer,
  type RemoteTeamBootstrapPayload,
  type RemoteTeamConnectionUpdate,
  type RemoteTeamDiagnostic,
} from "@openbot/team-client/remote-peer";
import { plugin } from "bun";
import { Effect } from "effect";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from "jose";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";
import type { TeamWebRtcBridge } from "../src/main/team-webrtc-bridge";

type BridgeEvents = TeamWebRtcBridge extends EventEmitter<infer Events> ? Events : never;

const NAME = "direct-transport-e2e";
const OUT = resolve(import.meta.dirname, `../.openbot-build/${NAME}`);
const HOST_VERSION = "0.0.0-e2e";
const STEP_DEADLINE_MS = 30_000;

// The main process imports Electron for its windows and IPC. No check here opens a window.
plugin({
  name: "direct-transport-electron-boundary",
  setup(build) {
    class Inert {}
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getPath: () => tmpdir(), getVersion: () => HOST_VERSION, isPackaged: false, on: () => undefined },
        BrowserWindow: Object.assign(class extends Inert {}, { getAllWindows: () => [] }),
        MessageChannelMain: class extends Inert {},
        Notification: Object.assign(class extends Inert {}, { isSupported: () => false }),
        clipboard: {},
        dialog: {},
        ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
        nativeImage: {},
        net: {},
        powerMonitor: { on: () => undefined },
        safeStorage: { isEncryptionAvailable: () => false },
        screen: {},
        session: {},
        shell: { openExternal: async () => undefined },
        systemPreferences: {},
        webContents: { getAllWebContents: () => [] },
      },
    }));
  },
});

/** A WebRTC bridge stand-in: the frames of one old app go to the host peer with no Signal. */
class LoopbackBridge extends EventEmitter<BridgeEvents> {
  readonly sent: string[] = [];
  readonly #wake = new EventEmitter();
  readonly send = (_peerId: string, _channel: string, data: string | ArrayBuffer) =>
    Effect.sync(() => {
      if (typeof data === "string") this.sent.push(data);
      this.#wake.emit("wake");
      return { queuedBytes: 0, connectionQueuedBytes: 0 };
    });
  readonly disconnectPeer = (peerId: string) =>
    Effect.sync(() => {
      queueMicrotask(() => this.emit("disconnected", peerId));
    });
  next<T>(pick: (data: string) => T | null): Promise<T> {
    let index = 0;
    return waitFor(this.#wake, () => {
      for (; index < this.sent.length; index += 1) {
        const value = pick(this.sent[index] ?? "");
        if (value !== null) return value;
      }
      return null;
    });
  }
}

const { TeamApiServer } = await import("../src/main/team-api-server");
const { TeamStore } = await import("../src/main/team-store");
const { TeamWebRtcHostPeer } = await import("../src/main/team-webrtc-host-peer");
const { TeamDirectHost } = await import("../src/main/team-direct-host");
const { RemoteWorkflowError } = await import("../src/main/remote-service-effects");

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}
const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };

async function step<T>(
  name: string,
  run: () => Promise<T>,
  summarize: (value: T) => unknown = (value) => value,
  deadlineMs = STEP_DEADLINE_MS,
) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error(`No result within ${deadlineMs} ms.`)), deadlineMs);
      }),
    ]);
    report.steps.push({ name, passed: true, detail: summarize(value) });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    return null;
  } finally {
    clearTimeout(deadline);
  }
}

/** Resolves when `check` returns a value; checks again on each `wake`. */
function waitFor<T>(wakeup: EventEmitter, check: () => T | null | undefined): Promise<T> {
  return new Promise((resolveValue) => {
    const run = () => {
      const value = check();
      if (value === null || value === undefined) return;
      wakeup.off("wake", run);
      resolveValue(value);
    };
    wakeup.on("wake", run);
    run();
  });
}

const unused = () => Effect.die(new Error("Not used by this check."));
const agentBrowser: AgentBrowserHost = {
  listTabs: () => [],
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
};
const teamBrowser = {
  listTabs: () => [],
  getControlState: () => ({ sessions: [] }),
  open: unused,
  activate: unused,
  navigate: unused,
  reload: unused,
  stop: unused,
  takeUserControl: unused,
  releaseUserControl: () => {},
  releaseUserControlRefused: () => {},
  releaseUserControlHeldBy: () => {},
  close: unused,
  capturePreview: unused,
  setVisible: unused,
  getDisplayState: () => ({ tabs: [], activeTabId: null }),
  loadUrl: unused,
  isPrivate: () => false,
  startView: unused,
  dispatchViewInput: unused,
  copyViewSelection: unused,
  importSignIn: unused,
} satisfies TeamApiBrowser;

const root = await mkdtemp(join(tmpdir(), "openbot-direct-e2e-"));
const userData = join(root, "user-data");
const database = new OpenBotDatabase(userData);
const agentStore = new AgentStore(userData, join(root, "home"), database);
const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
let api: InstanceType<typeof TeamApiServer> | null = null;
let direct: InstanceType<typeof TeamDirectHost> | null = null;
let signal: ReturnType<typeof Bun.serve> | null = null;
const cleanups: (() => Promise<void>)[] = [];

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(agentStore.initialize());
  await runCauseEffect(mailbox.initialize());
  await runCauseEffect(team.initialize());
  const agents = new AgentService({ store: agentStore, mailbox, browser: agentBrowser, sidebarLayout: sidebar });
  const identity = await runCauseEffect(team.configure("Direct E2E Host", "owner-user", "owner-password-123"));
  api = new TeamApiServer({
    store: team,
    agents,
    mailbox,
    browser: teamBrowser,
    sidebarLayout: sidebar,
    appVersion: HOST_VERSION,
  });
  const apiPort = await Effect.runPromise(api.start());

  // The account service's ticket keys. The host checks a ticket as `CentralAuthManager` does.
  const ticketKeys = await generateKeyPair("ES256");
  await exportJWK(ticketKeys.publicKey);
  const verifyClientTicket = (ticket: string) =>
    Effect.tryPromise({
      try: async () => {
        const { payload } = await jwtVerify(ticket, ticketKeys.publicKey, {
          audience: REMOTE_TICKET_AUDIENCE,
          algorithms: ["ES256"],
        });
        return {
          sessionId: String(payload.sessionId),
          hostId: String(payload.hostId),
          userId: String(payload.userId),
          membershipId: String(payload.membershipId),
          role: "owner" as const,
          authEpoch: Number(payload.authEpoch),
          sessionExpiresAt: Number(payload.sessionExpiresAt),
          clientPublicKey: String(payload.clientPublicKey),
        };
      },
      catch: (cause) => new RemoteWorkflowError({ cause }),
    });
  async function issueTicket(input: {
    sessionId: string;
    clientPublicKey: string;
    hostId?: string;
    expired?: boolean;
  }) {
    const now = Math.floor(Date.now() / 1_000);
    return new SignJWT({
      sessionId: input.sessionId,
      hostId: input.hostId ?? identity.serverId,
      userId: "account-owner",
      membershipId: "membership-owner",
      role: "owner",
      authEpoch: 1,
      sessionExpiresAt: now + 3_600,
      clientPublicKey: input.clientPublicKey,
    })
      .setProtectedHeader({ alg: "ES256" })
      .setAudience(REMOTE_TICKET_AUDIENCE)
      .setIssuedAt(input.expired ? now - 600 : now)
      .setExpirationTime(input.expired ? now - 300 : now + 180)
      .sign(ticketKeys.privateKey);
  }

  // The host's direct listener, with a short reauth deadline so the check sees it.
  direct = new TeamDirectHost({
    store: team,
    appVersion: HOST_VERSION,
    transferDirectory: join(root, "transfers"),
    verifyClientTicket,
    reauthDeadlineMs: 2_500,
  });
  const directPort = 30_000 + Math.floor(Math.random() * 20_000);
  await Effect.runPromise(
    direct.start({
      hostId: identity.serverId,
      localApiPort: apiPort,
      listen: { host: "127.0.0.1", port: directPort, path: "/v1/direct" },
    }),
  );
  const directUrl = `ws://127.0.0.1:${directPort}/v1/direct`;
  let directSockets = 0;
  const directProbe = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 404 }) });
  const closedUrl = `ws://127.0.0.1:${directProbe.port}/v1/direct`;
  directProbe.stop(true);

  // A stand-in Signal: it records each `hello` and answers nothing.
  const signalHellos: { token: string }[] = [];
  const wake = new EventEmitter();
  wake.setMaxListeners(0);
  signal = Bun.serve({
    port: 0,
    fetch(request, server) {
      return server.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      message(_socket, message) {
        try {
          const value = JSON.parse(String(message));
          if (isDynamicRecord(value) && value.type === "hello" && isString(value.token)) {
            signalHellos.push({ token: value.token });
            wake.emit("wake");
          }
        } catch {
          // Not a frame this stand-in reads.
        }
      },
    },
  });
  const signalUrl = `ws://127.0.0.1:${signal.port}/v1/signal`;

  /** One client with its own bootstrap answers, updates and diagnostics. */
  function client(scenario: {
    directUrl?: string;
    directOnly?: boolean;
    ticket?: "valid" | "garbage" | "expired" | "wrong-host";
    reauthIntervalMs?: number;
  }) {
    const updates: RemoteTeamConnectionUpdate[] = [];
    const diagnostics: RemoteTeamDiagnostic[] = [];
    const events: (AgentEvent | TeamRealtimeEvent)[] = [];
    const bootstraps: { existingSessionId: string | null }[] = [];
    const state = { sessionId: `session-${randomUUID()}`, ticket: scenario.ticket ?? "valid" };
    const peer = createRemoteTeamPeer(
      {
        current: {
          getBootstrap: async (_hostId, clientPublicKey, existingSessionId): Promise<RemoteTeamBootstrapPayload> => {
            bootstraps.push({ existingSessionId });
            wake.emit("wake");
            const ticket =
              state.ticket === "garbage"
                ? "not-a-ticket"
                : await issueTicket({
                    sessionId: state.sessionId,
                    clientPublicKey,
                    ...(state.ticket === "expired" ? { expired: true } : {}),
                    ...(state.ticket === "wrong-host" ? { hostId: "another-host" } : {}),
                  });
            return {
              sessionId: state.sessionId,
              signalUrl,
              ticket,
              ...(scenario.directUrl ? { directUrl: scenario.directUrl } : {}),
              ...(scenario.directUrl && scenario.directOnly ? { directOnly: true as const } : {}),
            };
          },
          endSession: async () => undefined,
          onConnectionUpdate: async (update) => {
            updates.push(update);
            wake.emit("wake");
          },
          onDiagnostic: async (diagnostic) => {
            diagnostics.push(diagnostic);
            wake.emit("wake");
          },
          onTeamEvent: async (_hostId, event) => {
            events.push(event);
            wake.emit("wake");
          },
        },
      },
      {
        heartbeatIdleMs: 0,
        ...(scenario.reauthIntervalMs ? { directReauthIntervalMs: scenario.reauthIntervalMs } : {}),
      },
    );
    cleanups.push(() => peer.dispose());
    const connect = () =>
      peer.execute({ id: randomUUID(), type: "connect", hostId: identity.serverId, hostPublicKey: identity.publicKey });
    const request = async (method: string, path: string, body: Record<string, never> | null = null, upload?: never) => {
      const result = await peer.execute({
        id: randomUUID(),
        type: "request",
        method,
        path,
        body,
        ...(upload ? { upload } : {}),
      });
      return result;
    };
    return { peer, updates, diagnostics, events, bootstraps, state, connect, request };
  }

  const online = (updates: RemoteTeamConnectionUpdate[]) => updates.some((update) => update.state === "online");
  const offline = (updates: RemoteTeamConnectionUpdate[]) => updates.find((update) => update.state === "offline");

  const happy = await step(
    "happy path: a host with a direct address is reached over it",
    async () => {
      const hellosBefore = signalHellos.length;
      const started = performance.now();
      const c = client({ directUrl });
      const result = await c.connect();
      const connectMs = Math.round(performance.now() - started);
      assert.equal(result.ok, true, result.error);
      assert.ok(online(c.updates), "No online update.");
      assert.ok(
        c.diagnostics.some((d) => d.step === "authenticated" && d.detail === "direct"),
        "The peer did not authenticate over direct.",
      );
      assert.equal(signalHellos.length, hellosBefore, "The client used Signal.");
      assert.equal(direct?.connectionCount(), 1);
      directSockets += 1;
      return { client: c, connectMs };
    },
    ({ connectMs }) => ({ connectMs }),
  );

  if (happy) {
    const c = happy.client;
    await step("Team API over direct: reads, an upload, a download and a host event", async () => {
      const compatibility = await c.request("GET", TEAM_API_ROUTES.compatibility);
      assert.equal(compatibility.ok, true, `compatibility: ${compatibility.error} ${compatibility.reference ?? ""}`);
      assert.equal(compatibility.status, 200);
      const agentsBefore = await c.request("GET", TEAM_API_ROUTES.agents.all);
      assert.equal(agentsBefore.status, 200, `agents: ${agentsBefore.error} ${agentsBefore.reference ?? ""}`);
      const status = await c.request("GET", TEAM_API_ROUTES.agents.status);
      assert.equal(status.status, 200, `status: ${status.error} ${status.reference ?? ""}`);
      const identityRead = await c.request("GET", TEAM_API_ROUTES.identity);
      assert.equal(identityRead.status, 200, `identity: ${identityRead.error} ${identityRead.reference ?? ""}`);
      // A file of 300 KB crosses the files channel in many chunks.
      const bytes = Buffer.from(randomBytes(225 * 1024).toString("base64"));
      const uploaded = await c.peer.execute({
        id: randomUUID(),
        type: "request",
        method: "POST",
        path: `${TEAM_API_ROUTES.attachments}?name=direct-e2e.txt&mime=text%2Fplain`,
        body: null,
        upload: { name: "direct-e2e.txt", mimeType: "text/plain", base64: bytes.toString("base64") },
      });
      assert.equal(uploaded.status, 201, `upload: ${uploaded.error} ${uploaded.reference ?? ""}`);
      const attachmentId = isDynamicRecord(uploaded.body) && isString(uploaded.body.id) ? uploaded.body.id : null;
      assert.ok(attachmentId, "The upload answer has no attachment ID.");
      const downloaded = await c.request("GET", TEAM_API_ROUTES.attachment(attachmentId));
      const downloadStatus = downloaded.status ?? null;
      let downloadedBytes: number | null = null;
      if (downloaded.ok && isDynamicRecord(downloaded.body) && isString(downloaded.body.base64)) {
        const back = Buffer.from(downloaded.body.base64, "base64");
        assert.ok(back.equals(bytes), "The downloaded bytes differ from the uploaded ones.");
        downloadedBytes = back.byteLength;
      }
      // An event of the host reaches the client on the events channel.
      const eventsBefore = c.events.length;
      await runCauseEffect(
        agents.createAgentProfile({ name: "Direct", description: "E2E.", avatarSeed: "direct", avatarHue: null }),
      );
      const event = await waitFor(wake, () =>
        c.events.slice(eventsBefore).find((candidate) => candidate.type === "agents-changed"),
      );
      const agentsAfter = await c.request("GET", TEAM_API_ROUTES.agents.all);
      assert.ok(Array.isArray(agentsAfter.body) && Array.isArray(agentsBefore.body));
      assert.equal(agentsAfter.body.length, agentsBefore.body.length + 1);
      return {
        compatibility: compatibility.status,
        reads: [agentsBefore.status, status.status, identityRead.status],
        upload: { status: uploaded.status, bytes: bytes.byteLength },
        download: { status: downloadStatus, bytes: downloadedBytes, error: downloaded.ok ? null : downloaded.error },
        event: event.type,
      };
    });

    await step("revocation on the host ends a direct connection at once", async () => {
      const before = c.updates.length;
      await Effect.runPromise(direct?.revokeSession(c.state.sessionId) ?? Effect.void);
      const update = await waitFor(wake, () => offline(c.updates.slice(before)));
      return { reference: update.reference ?? null, connections: direct?.connectionCount() };
    });
  }

  await step("reauth: new tickets keep a direct connection open past the host's deadline", async () => {
    const c = client({ directUrl, reauthIntervalMs: 600 });
    const result = await c.connect();
    assert.equal(result.ok, true, result.error);
    // The host's deadline is 2.5 s: wait for at least 6 reauth ticket calls, about 3.6 s.
    await waitFor(wake, () => (c.bootstraps.length >= 7 ? true : null));
    assert.equal(offline(c.updates), undefined, "The connection ended although it proved its session.");
    const read = await c.request("GET", TEAM_API_ROUTES.compatibility);
    assert.equal(read.status, 200);
    // The account service ends the session and opens another: the connection ends.
    const before = c.updates.length;
    c.state.sessionId = `session-${randomUUID()}`;
    const update = await waitFor(wake, () => offline(c.updates.slice(before)));
    return { reauthTicketCalls: c.bootstraps.length - 1, endedWith: update.reference ?? null };
  });

  await step("reauth deadline: the host closes a connection that does not prove its session", async () => {
    const c = client({ directUrl, reauthIntervalMs: 600_000 });
    const result = await c.connect();
    assert.equal(result.ok, true, result.error);
    const update = await waitFor(wake, () => offline(c.updates));
    assert.equal(update.reference, "direct/close/4401");
    return { reference: update.reference };
  });

  for (const ticket of ["garbage", "expired"] as const) {
    await step(`auth refusal (${ticket} ticket, directOnly): the ticket error, and no Signal`, async () => {
      const hellosBefore = signalHellos.length;
      const c = client({ directUrl, directOnly: true, ticket });
      const result = await c.connect();
      assert.equal(result.ok, false);
      const update = offline(c.updates);
      assert.ok(update, "No offline update.");
      assert.equal(update.reference, "direct/authentication_required");
      assert.equal(signalHellos.length, hellosBefore, "A directOnly client used Signal.");
      return { message: update.message, reference: update.reference };
    });
  }

  await step("auth refusal without directOnly: the client falls back to Signal", async () => {
    const hellosBefore = signalHellos.length;
    const c = client({ directUrl, ticket: "expired" });
    void c.connect();
    await waitFor(wake, () => (signalHellos.length > hellosBefore ? true : null));
    assert.equal(offline(c.updates), undefined, "The fallback reported offline.");
    return { updates: c.updates.map((update) => update.state) };
  });

  await step("fallback: no listener at the direct address -> Signal, with no offline update", async () => {
    const hellosBefore = signalHellos.length;
    const started = performance.now();
    const c = client({ directUrl: closedUrl });
    void c.connect();
    await waitFor(wake, () => (signalHellos.length > hellosBefore ? true : null));
    assert.equal(offline(c.updates), undefined);
    assert.ok(c.diagnostics.some((d) => d.step === "direct" && d.detail?.startsWith("failed")));
    return { toSignalMs: Math.round(performance.now() - started), updates: c.updates.map((u) => u.state) };
  });

  await step("fallback: the host refuses the ticket's host -> Signal", async () => {
    const hellosBefore = signalHellos.length;
    const c = client({ directUrl, ticket: "wrong-host" });
    void c.connect();
    await waitFor(wake, () => (signalHellos.length > hellosBefore ? true : null));
    assert.equal(offline(c.updates), undefined);
    return { diagnostics: c.diagnostics.filter((d) => d.step === "direct").map((d) => d.detail) };
  });

  // A direct-only host is retried over direct, quietly, until the client's 30 s connect deadline.
  // Only then is the client offline, with a plain message, and Signal is never used.
  await step(
    "directOnly with no listener: retries direct until the deadline, then offline with a plain message, no Signal",
    async () => {
      const hellosBefore = signalHellos.length;
      const c = client({ directUrl: closedUrl, directOnly: true });
      const connecting = c.connect();
      await new Promise((resolveWait) => setTimeout(resolveWait, 3_000));
      assert.equal(offline(c.updates), undefined, "The client went offline before its deadline.");
      assert.ok(c.diagnostics.filter((d) => d.step === "direct").length >= 2, "The client did not retry direct.");
      const result = await connecting;
      assert.equal(result.ok, false);
      const update = offline(c.updates);
      assert.ok(update?.message, "No offline message.");
      assert.equal(signalHellos.length, hellosBefore);
      return { message: update.message, reference: update.reference ?? null };
    },
    undefined,
    45_000,
  );

  await step("no direct address (a local install): Signal and WebRTC only", async () => {
    const hellosBefore = signalHellos.length;
    const connectionsBefore = direct?.connectionCount() ?? 0;
    const c = client({});
    void c.connect();
    await waitFor(wake, () => (signalHellos.length > hellosBefore ? true : null));
    assert.ok(!c.diagnostics.some((d) => d.step === "direct"), "The client tried a direct socket.");
    assert.equal(direct?.connectionCount(), connectionsBefore);
    return { hello: true };
  });

  await step("directOnly on the host: a WebRTC peer is asked for a newer app", async () => {
    const bridge = new LoopbackBridge();
    const peerId = "webrtc-old-app";
    const keys = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const sessionId = `session-${randomUUID()}`;
    const ticket = await issueTicket({ sessionId, clientPublicKey: keys.publicKey });
    const claims = await Effect.runPromise(verifyClientTicket(ticket));
    const peer = new TeamWebRtcHostPeer(
      {
        bridge,
        store: team,
        appVersion: HOST_VERSION,
        transferDirectory: join(root, "transfers-webrtc"),
        verifyClientTicket,
        refuseWebRtc: () => true,
      },
      { peerId, hostId: identity.serverId, localApiPort: apiPort },
    );
    cleanups.push(() => Effect.runPromise(peer.dispose()));
    await Effect.runPromise(
      peer.incoming({
        hostId: identity.serverId,
        connectionId: randomUUID(),
        sessionId,
        userId: claims.userId,
        membershipId: claims.membershipId,
        role: claims.role,
        sessionExpiresAt: claims.sessionExpiresAt,
      }),
    );
    const binding = { localFingerprint: "HOST:FP", remoteFingerprint: "CLIENT:FP" };
    bridge.emit("connected", peerId, binding);
    const clientNonce = randomBytes(32).toString("base64url");
    const transcript = (hostNonce?: string) =>
      teamProtocolV2AuthenticationTranscript({
        hostId: identity.serverId,
        sessionId,
        ticket,
        clientPublicKey: keys.publicKey,
        clientNonce,
        ...(hostNonce ? { hostNonce } : {}),
        clientFingerprint: binding.remoteFingerprint,
        hostFingerprint: binding.localFingerprint,
      });
    bridge.emit(
      "data",
      peerId,
      "rpc",
      encodeTeamProtocolV2Frame({
        version: 2,
        type: "auth-init",
        ticket,
        clientPublicKey: keys.publicKey,
        clientNonce,
        signature: sign(null, Buffer.from(transcript()), keys.privateKey).toString("base64url"),
      }),
    );
    const ready = await bridge.next((data) => {
      const frame = authFrame(data);
      return frame?.type === "auth-ready" ? frame : null;
    });
    bridge.emit(
      "data",
      peerId,
      "rpc",
      encodeTeamProtocolV2Frame({ version: 2, type: "auth-complete", clientNonce, hostNonce: ready.hostNonce }),
    );
    await bridge.next((data) => (authFrame(data)?.type === "auth-confirmed" ? true : null));
    const ask = async (path: string) => {
      const requestId = randomUUID();
      bridge.emit(
        "data",
        peerId,
        "rpc",
        encodeTeamProtocolV2Frame({
          version: 2,
          type: "request",
          requestId,
          operation: "http.request",
          payload: { method: "GET", path, body: null, capabilities: [...TEAM_BOOTSTRAP_CAPABILITIES] },
        }),
      );
      return bridge.next((data) => {
        try {
          const frame = decodeTeamProtocolV2RpcFrame(data);
          return frame.type === "response" && frame.requestId === requestId ? frame : null;
        } catch {
          return null;
        }
      });
    };
    const compatibility = await ask(TEAM_API_ROUTES.compatibility);
    assert.ok("result" in compatibility, "The compatibility read failed.");
    const body = isDynamicRecord(compatibility.result) ? compatibility.result.body : null;
    const protocol = isDynamicRecord(body) && isDynamicRecord(body.protocol) ? body.protocol : null;
    assert.ok(protocol && Number(protocol.minimum) > 8, "The protocol range does not ask for a newer app.");
    const roster = await ask(TEAM_API_ROUTES.agents.all);
    assert.ok("error" in roster, "A refused WebRTC peer read the roster.");
    assert.equal(roster.error.status, 426);
    assert.equal(roster.error.code, "direct_connection_required");
    return { protocol, refusal: { status: roster.error.status, message: roster.error.message } };
  });

  report.passed = report.steps.every((entry) => entry.passed);
  void directSockets;
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => undefined);
  if (direct) await Effect.runPromise(direct.stop()).catch(() => undefined);
  signal?.stop(true);
  if (api) await Effect.runPromise(api.stop()).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const entry of report.steps)
    process.stdout.write(
      `${`${entry.passed ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}`}\n`,
    );
  process.stdout.write(`${report.passed ? "Passed" : "Failed"}. Report: ${join(OUT, "report.json")}\n`);
}
process.exit(report.passed ? 0 : 1);

function authFrame(data: string) {
  try {
    return decodeTeamProtocolV2AuthFrame(data);
  } catch {
    return null;
  }
}
