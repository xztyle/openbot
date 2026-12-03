// Measures the direct transport against WebRTC with real network delay: connect time, the first
// reads after a connect (compatibility, then a roster of about 300 KB with two small reads), a 2 MB
// download right after the connect, and a reconnect. Both run the real client peer in headless
// Chromium against a real host (`TeamApiServer`, `TeamWebRtcHostPeer`):
// - WebRTC: a stand-in Signal relays the real client's `hello`, offer, answer and candidates to a
//   second headless Chromium page that holds the host's end of the connection, as the host's
//   hidden WebRTC window does, and hands the channels' data to the host peer. No TURN: the pair is
//   host to host, so WebRTC is measured a little faster than on the private install, where every
//   path is relayed.
// - direct: the real `TeamDirectHost`, over `ws:` (no TLS on either path).
// The client and the host run in two network namespaces joined by a veth pair; `tc netem` delays
// each direction by half the RTT on the veth ends inside the namespaces only. Nothing touches the
// interfaces of the machine. Needs `sudo` for `ip netns`.
// Run: `bun scripts/direct-transport-latency-e2e.ts [--rtt=150] [--runs=5] [--rate=50mbit]`.
// Writes .openbot-build/direct-transport-latency-e2e/report.json.
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REMOTE_TICKET_AUDIENCE } from "@openbot/contracts/signal-protocol/ticket";
import { TEAM_PROTOCOL_V2_CHANNELS } from "@openbot/contracts/team-protocol/v2";
import { encodeTeamWebRtcPayload, TeamWebRtcPayloadDecoder } from "@openbot/team-client/webrtc-framing";
import { plugin } from "bun";
import { Effect } from "effect";
import { importJWK, jwtVerify, SignJWT } from "jose";
import { chromium } from "playwright-core";
import type { TeamWebRtcBridge } from "../src/main/team-webrtc-bridge";

const NAME = "direct-transport-latency-e2e";
const OUT = resolve(import.meta.dirname, `../.openbot-build/${NAME}`);
const HOST_VERSION = "0.0.0-latency";
const CLIENT_NS = "dt-client";
const HOST_NS = "dt-host";
const CLIENT_IP = "10.77.0.1";
const HOST_IP = "10.77.0.2";
const DIRECT_PORT = 8453;
const SIGNAL_PORT = 8081;
const HOST_PAGE_PORT = 8082;
const CLIENT_PAGE_PORT = 8083;

type BridgeEvents = TeamWebRtcBridge extends EventEmitter<infer Events> ? Events : never;

/** One run of one transport, as the page measures it (`direct-transport-latency-page.ts`). */
interface Run {
  connectMs: number;
  firstReadsMs: number;
  rosterBytes: number;
  downloadMs: number;
  downloadBytes: number;
  reconnectMs: number;
}
type Transport = "webrtc" | "direct";
/** What the page runs for one transport. */
interface Scenario {
  transport: Transport;
  hostId: string;
  hostPublicKey: string;
  signalUrl: string;
  directUrl: string;
  attachmentId: string;
  runs: number;
}
interface ClientReport {
  passed: boolean;
  error?: string;
  runsByTransport?: Record<Transport, Run[]>;
  summary?: Record<Transport, Run>;
}
interface LatencyReport extends ClientReport {
  rttMs: number;
  rate: string;
  runs: number;
}
/** What the host process tells its page: a relayed negotiation frame, a payload to send, or a close. */
interface PageCommand {
  t: "offer" | "ice-candidate" | "send" | "close";
  connectionId: string;
  sdp?: string;
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  channel?: string;
  text?: string;
  b64?: string;
}

declare global {
  interface Window {
    ready?: boolean;
    runScenario?: (scenario: Scenario) => Promise<Run[]>;
  }
}

function option(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? fallback;
}
const role = option("role", "orchestrator");
const dir = option("dir", "");

function browserEnvironment(): NodeJS.ProcessEnv {
  const libs = "/opt/openbot/test-libs";
  return existsSync(libs)
    ? {
        ...process.env,
        LD_LIBRARY_PATH: `${libs}/root/usr/lib/x86_64-linux-gnu:${libs}/root/lib/x86_64-linux-gnu`,
        FONTCONFIG_FILE: `${libs}/fonts.conf`,
      }
    : process.env;
}

// --- orchestrator ------------------------------------------------------------------------------

async function orchestrate() {
  const rtt = Number(option("rtt", "150"));
  const runs = Number(option("runs", "5"));
  const rate = option("rate", "50mbit");
  const work = mkdtempSync(join(tmpdir(), "openbot-direct-latency-"));
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  writeFileSync(
    join(work, "keys.json"),
    JSON.stringify({
      privateJwk: keys.privateKey.export({ format: "jwk" }),
      publicJwk: keys.publicKey.export({ format: "jwk" }),
    }),
  );
  const built = spawnSync(
    "bun",
    [
      "build",
      resolve(import.meta.dirname, "direct-transport-latency-page.ts"),
      "--target=browser",
      "--outfile",
      join(work, "client.js"),
    ],
    { stdio: "inherit" },
  );
  if (built.status !== 0) throw new Error("The page did not build.");
  const sudo = (...args: string[]) => {
    const result = spawnSync("sudo", ["-n", ...args], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`sudo ${args.join(" ")}: ${result.stderr}`);
  };
  const teardown = () => {
    for (const namespace of [CLIENT_NS, HOST_NS]) spawnSync("sudo", ["-n", "ip", "netns", "del", namespace]);
  };
  teardown();
  const report: LatencyReport = { rttMs: rtt, rate, runs, passed: false };
  const children: ReturnType<typeof spawn>[] = [];
  try {
    sudo("ip", "netns", "add", CLIENT_NS);
    sudo("ip", "netns", "add", HOST_NS);
    sudo("ip", "link", "add", "dt-c0", "type", "veth", "peer", "name", "dt-h0");
    sudo("ip", "link", "set", "dt-c0", "netns", CLIENT_NS);
    sudo("ip", "link", "set", "dt-h0", "netns", HOST_NS);
    for (const [namespace, device, address] of [
      [CLIENT_NS, "dt-c0", CLIENT_IP],
      [HOST_NS, "dt-h0", HOST_IP],
    ] as const) {
      sudo("ip", "netns", "exec", namespace, "ip", "addr", "add", `${address}/24`, "dev", device);
      sudo("ip", "netns", "exec", namespace, "ip", "link", "set", device, "up");
      sudo("ip", "netns", "exec", namespace, "ip", "link", "set", "lo", "up");
      // Chromium gathers no candidates on a network with no default route.
      sudo("ip", "netns", "exec", namespace, "ip", "route", "add", "default", "dev", device);
      // Half the RTT on each direction, on the test veth inside the test namespace only.
      sudo(
        "ip",
        "netns",
        "exec",
        namespace,
        "tc",
        "qdisc",
        "add",
        "dev",
        device,
        "root",
        "netem",
        "delay",
        `${rtt / 2}ms`,
        "rate",
        rate,
      );
    }
    const run = (namespace: string, args: string[]) => {
      // `sudo` drops `LD_*` from the environment, so `env` sets the browser's libraries again.
      const environment = browserEnvironment();
      const pass = ["HOME", "PATH", "LD_LIBRARY_PATH", "FONTCONFIG_FILE", "LATENCY_DEBUG"].flatMap((key) =>
        environment[key] ? [`${key}=${environment[key]}`] : [],
      );
      const child = spawn(
        "sudo",
        [
          "-n",
          "ip",
          "netns",
          "exec",
          namespace,
          "sudo",
          "-n",
          "-u",
          process.env.USER ?? "ubuntu",
          "env",
          ...pass,
          process.execPath,
          ...args,
        ],
        { stdio: ["ignore", "inherit", "inherit"] },
      );
      children.push(child);
      return child;
    };
    run(HOST_NS, [import.meta.filename, "--role=host", `--dir=${work}`]);
    await waitForFile(join(work, "host.json"), 120_000);
    const clientDone = new Promise<number>((resolveExit) => {
      run(CLIENT_NS, [import.meta.filename, "--role=client", `--dir=${work}`, `--runs=${runs}`]).on("exit", (code) =>
        resolveExit(code ?? 1),
      );
    });
    const code = await clientDone;
    const measured: ClientReport = JSON.parse(readFileSync(join(work, "client-report.json"), "utf8"));
    Object.assign(report, measured, { passed: code === 0 && measured.passed });
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
  } finally {
    writeFileSync(join(work, "stop"), "");
    await Promise.race([
      Promise.all(children.map((child) => new Promise((done) => child.once("exit", done)))),
      new Promise((done) => setTimeout(done, 10_000)),
    ]);
    teardown();
    rmSync(work, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report.summary ?? report, null, 2)}\nReport: ${join(OUT, "report.json")}\n`);
  }
  process.exit(report.passed ? 0 : 1);
}

async function waitForFile(path: string, limitMs: number) {
  const started = Date.now();
  while (!existsSync(path)) {
    if (Date.now() - started > limitMs) throw new Error(`${path} did not appear.`);
    await Bun.sleep(100);
  }
}

// --- host --------------------------------------------------------------------------------------

async function host() {
  plugin({
    name: "latency-electron-boundary",
    setup(build) {
      class Inert {}
      build.module("electron", () => ({
        loader: "object",
        exports: {
          app: { getPath: () => tmpdir(), getVersion: () => HOST_VERSION, isPackaged: false, on: () => undefined },
          BrowserWindow: Object.assign(class extends Inert {}, { getAllWindows: () => [] }),
          MessageChannelMain: class extends Inert {},
          Notification: Object.assign(class extends Inert {}, { isSupported: () => false }),
          ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
          powerMonitor: { on: () => undefined },
          safeStorage: { isEncryptionAvailable: () => false },
          shell: { openExternal: async () => undefined },
          webContents: { getAllWebContents: () => [] },
        },
      }));
    },
  });
  const { AgentService } = await import("../src/backend/agent-service");
  const { AgentStore } = await import("../src/backend/agent-store");
  const { runCauseEffect } = await import("../src/backend/effect-boundary");
  const { MailboxStore } = await import("../src/backend/mailbox-store");
  const { OpenBotDatabase } = await import("../src/backend/openbot-database");
  const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
  const { TeamApiServer } = await import("../src/main/team-api-server");
  const { TeamStore } = await import("../src/main/team-store");
  const { TeamWebRtcHostPeer } = await import("../src/main/team-webrtc-host-peer");
  const { TeamDirectHost } = await import("../src/main/team-direct-host");
  const { RemoteWorkflowError } = await import("../src/main/remote-service-effects");

  const root = mkdtempSync(join(tmpdir(), "openbot-latency-host-"));
  const userData = join(root, "user-data");
  const database = new OpenBotDatabase(userData);
  const agentStore = new AgentStore(userData, join(root, "home"), database);
  const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(agentStore.initialize());
  await runCauseEffect(mailbox.initialize());
  await runCauseEffect(team.initialize());
  const inert = () => Effect.die(new Error("Not used."));
  const agents = new AgentService({
    store: agentStore,
    mailbox,
    browser: {
      listTabs: () => [],
      beginTakeover: inert,
      endTakeover: () => {},
      userControlTabFor: () => null,
      awaitUserControlRelease: inert,
      resolveUploadTarget: inert,
      handleDynamicTool: inert,
      onChanged: () => () => {},
      onControlChanged: () => () => {},
      onDocumentChanged: () => () => {},
      clearControls: () => {},
      endControl: () => {},
      close: () => Effect.void,
      clearAgentSession: () => Effect.void,
    },
    sidebarLayout: sidebar,
  });
  const identity = await runCauseEffect(team.configure("Latency Host", "owner-user", "owner-password-123"));
  // A roster about the size of the private install's (298 KB for 144 agents).
  for (let index = 0; index < 144; index += 1) {
    await runCauseEffect(
      agents.createAgentProfile({
        name: `Agent ${index}`,
        description: `Handles area ${index}. `.repeat(60).slice(0, 1_200),
        avatarSeed: `agent-${index}`,
        avatarHue: null,
      }),
    );
  }
  const [attachment] = await runCauseEffect(
    agents.prepareImportedAttachments(
      [],
      [{ name: "two-megabytes.txt", mimeType: "text/plain", bytes: Buffer.from("x".repeat(2 * 1024 * 1024)) }],
    ),
  );
  if (!attachment) throw new Error("The attachment was not prepared.");
  const browserStub = {
    listTabs: () => [],
    getControlState: () => ({ sessions: [] }),
    open: inert,
    activate: inert,
    navigate: inert,
    reload: inert,
    stop: inert,
    takeUserControl: inert,
    releaseUserControl: () => {},
    releaseUserControlRefused: () => {},
    releaseUserControlHeldBy: () => {},
    close: inert,
    capturePreview: inert,
    setVisible: inert,
    getDisplayState: () => ({ tabs: [], activeTabId: null }),
    loadUrl: inert,
    isPrivate: () => false,
    startView: inert,
    dispatchViewInput: inert,
    copyViewSelection: inert,
    importSignIn: inert,
  };
  const api = new TeamApiServer({
    store: team,
    agents,
    mailbox,
    browser: browserStub,
    sidebarLayout: sidebar,
    appVersion: HOST_VERSION,
  });
  const apiPort = await Effect.runPromise(api.start());
  const keys = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));
  const publicKey = await importJWK(keys.publicJwk, "ES256");
  const verifyClientTicket = (ticket: string) =>
    Effect.tryPromise({
      try: async () => {
        const { payload } = await jwtVerify(ticket, publicKey, {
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

  const direct = new TeamDirectHost({
    store: team,
    appVersion: HOST_VERSION,
    transferDirectory: join(root, "transfers-direct"),
    verifyClientTicket,
  });
  await Effect.runPromise(
    direct.start({
      hostId: identity.serverId,
      localApiPort: apiPort,
      listen: { host: "0.0.0.0", port: DIRECT_PORT, path: "/v1/direct" },
    }),
  );

  // The WebRTC path: the host page holds the connections; this bridge feeds the host peers.
  type Channel = "rpc" | "events" | "files" | "desktop";
  const bridge = new (class extends EventEmitter<BridgeEvents> {
    readonly send = (peerId: string, channel: Channel, data: string | ArrayBuffer) =>
      Effect.sync(() => {
        for (const frame of encodeTeamWebRtcPayload(data, 256 * 1024))
          toPage({
            t: "send",
            connectionId: peerId,
            channel,
            ...(typeof frame === "string" ? { text: frame } : { b64: Buffer.from(frame).toString("base64") }),
          });
        return null;
      });
    readonly disconnectPeer = (peerId: string) => Effect.sync(() => toPage({ t: "close", connectionId: peerId }));
  })();
  bridge.setMaxListeners(0);
  const decoders = new Map<string, TeamWebRtcPayloadDecoder>();
  let pageSocket: { send(data: string): void } | null = null;
  const toPage = (message: PageCommand) => pageSocket?.send(JSON.stringify(message));
  const clients = new Map<string, { send(data: string): void }>();

  Bun.serve<{ path: string; connectionId: string }>({
    port: SIGNAL_PORT,
    hostname: "0.0.0.0",
    fetch(request, server) {
      const path = new URL(request.url).pathname;
      return server.upgrade(request, { data: { path, connectionId: randomUUID() } })
        ? undefined
        : new Response(null, { status: 400 });
    },
    websocket: {
      async message(socket, raw) {
        const data = socket.data;
        const message = JSON.parse(String(raw));
        if (process.env.LATENCY_DEBUG) process.stderr.write(`signal ${data.path} ${message.t ?? message.type}\n`);
        if (data.path === "/host") {
          pageSocket = socket;
          if (message.t === "connected") {
            bridge.emit("connected", message.connectionId, {
              localFingerprint: message.local,
              remoteFingerprint: message.remote,
            });
          } else if (message.t === "data") {
            const key = `${message.connectionId}:${message.channel}`;
            const decoder = decoders.get(key) ?? new TeamWebRtcPayloadDecoder();
            decoders.set(key, decoder);
            const payload =
              message.text !== undefined ? message.text : new Uint8Array(Buffer.from(message.b64, "base64")).buffer;
            const decoded = decoder.push(payload);
            if (decoded !== undefined) bridge.emit("data", message.connectionId, message.channel, decoded);
          } else if (message.t === "disconnected") {
            bridge.emit("disconnected", message.connectionId);
          } else if (message.t === "answer" || message.t === "ice-candidate") {
            const { t, connectionId, ...rest } = message;
            clients
              .get(connectionId)
              ?.send(JSON.stringify({ type: t, version: 1, connectionId, channel: "team", ...rest }));
          }
          return;
        }
        // A client socket of the stand-in Signal.
        if (message.type === "hello") {
          const claims = await Effect.runPromise(verifyClientTicket(message.token));
          const connectionId = data.connectionId;
          clients.set(connectionId, socket);
          const peer = new TeamWebRtcHostPeer(
            {
              bridge,
              store: team,
              appVersion: HOST_VERSION,
              transferDirectory: join(root, "transfers"),
              verifyClientTicket,
            },
            { peerId: connectionId, hostId: identity.serverId, localApiPort: apiPort },
          );
          await Effect.runPromise(
            peer.incoming({
              hostId: identity.serverId,
              connectionId,
              sessionId: claims.sessionId,
              userId: claims.userId,
              membershipId: claims.membershipId,
              role: claims.role,
              sessionExpiresAt: claims.sessionExpiresAt,
            }),
          );
          socket.send(
            JSON.stringify({
              type: "ready",
              version: 1,
              connectionId,
              resumeToken: `resume-${connectionId}`,
              iceServers: [{ urls: `stun:${HOST_IP}:3478` }],
            }),
          );
        } else if (message.type === "offer" || message.type === "ice-candidate") {
          toPage({
            t: message.type,
            connectionId: message.connectionId,
            sdp: message.sdp,
            candidate: message.candidate,
            sdpMid: message.sdpMid,
            sdpMLineIndex: message.sdpMLineIndex,
          });
        }
      },
    },
  });
  Bun.serve({
    port: HOST_PAGE_PORT,
    hostname: "127.0.0.1",
    fetch: () => new Response(HOST_PAGE, { headers: { "content-type": "text/html" } }),
  });
  const browser = await chromium.launch({ headless: true, args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${HOST_PAGE_PORT}/`);
  await page.waitForFunction(() => window.ready === true);
  writeFileSync(
    join(dir, "host.json"),
    JSON.stringify({ hostId: identity.serverId, hostPublicKey: identity.publicKey, attachmentId: attachment.id }),
  );
  await waitForFile(join(dir, "stop"), 3_600_000);
  await browser.close();
  await Effect.runPromise(direct.stop());
  await Effect.runPromise(api.stop());
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
}

/** The host's end of each WebRTC connection, as the host's hidden window holds it. */
const HOST_PAGE = `<!doctype html><script>
const socket = new WebSocket("ws://127.0.0.1:${SIGNAL_PORT}/host");
const connections = new Map();
const fingerprint = (sdp) => (/^a=fingerprint:sha-256\\s+([^\\r\\n]+)$/im.exec(sdp)?.[1] ?? "").trim().toUpperCase();
const kinds = ${JSON.stringify({ ...TEAM_PROTOCOL_V2_CHANNELS, desktop: "openbot.remote-desktop.signal.v1" })};
const kindOf = (label) => Object.keys(kinds).find((kind) => kinds[kind] === label);
const toBase64 = (buffer) => { let s = ""; const b = new Uint8Array(buffer); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
socket.onopen = () => { socket.send(JSON.stringify({ t: "hello" })); window.ready = true; };
socket.onmessage = async (event) => {
  const message = JSON.parse(event.data);
  const id = message.connectionId;
  if (message.t === "offer") {
    let entry = connections.get(id);
    if (!entry) {
      const pc = new RTCPeerConnection({ iceServers: [] });
      entry = { pc, channels: {} };
      connections.set(id, entry);
      pc.onicecandidate = (e) => { if (e.candidate?.candidate) socket.send(JSON.stringify({ t: "ice-candidate", connectionId: id, candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex })); };
      pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" || pc.connectionState === "closed") socket.send(JSON.stringify({ t: "disconnected", connectionId: id })); };
      pc.ondatachannel = (e) => {
        const channel = e.channel; const kind = kindOf(channel.label); if (!kind) return;
        channel.binaryType = "arraybuffer";
        entry.channels[kind] = channel;
        channel.onmessage = (m) => socket.send(JSON.stringify(typeof m.data === "string" ? { t: "data", connectionId: id, channel: kind, text: m.data } : { t: "data", connectionId: id, channel: kind, b64: toBase64(m.data) }));
        channel.onopen = () => {
          if (Object.keys(kinds).every((k) => entry.channels[k]?.readyState === "open"))
            socket.send(JSON.stringify({ t: "connected", connectionId: id, local: fingerprint(pc.localDescription.sdp), remote: fingerprint(pc.remoteDescription.sdp) }));
        };
      };
    }
    await entry.pc.setRemoteDescription({ type: "offer", sdp: message.sdp });
    const answer = await entry.pc.createAnswer();
    await entry.pc.setLocalDescription(answer);
    socket.send(JSON.stringify({ t: "answer", connectionId: id, sdp: answer.sdp }));
  } else if (message.t === "ice-candidate") {
    await connections.get(id)?.pc.addIceCandidate({ candidate: message.candidate, sdpMid: message.sdpMid, sdpMLineIndex: message.sdpMLineIndex });
  } else if (message.t === "send") {
    const channel = connections.get(id)?.channels[message.channel];
    if (channel?.readyState === "open") channel.send(message.text !== undefined ? message.text : fromBase64(message.b64));
  } else if (message.t === "close") {
    connections.get(id)?.pc.close();
    connections.delete(id);
  }
};
</script>`;

// --- client ------------------------------------------------------------------------------------

async function client() {
  const runs = Number(option("runs", "5"));
  const keys = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));
  const privateKey = await importJWK(keys.privateJwk, "ES256");
  const hostInfo = JSON.parse(readFileSync(join(dir, "host.json"), "utf8"));
  const script = readFileSync(join(dir, "client.js"), "utf8");
  // The account service stand-in: next to the client, so its time is not in either path.
  Bun.serve({
    port: CLIENT_PAGE_PORT,
    hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/client.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (path === "/ticket") {
        const body = await request.json();
        const sessionId = body.sessionId ?? `session-${randomUUID()}`;
        const now = Math.floor(Date.now() / 1_000);
        const ticket = await new SignJWT({
          sessionId,
          hostId: hostInfo.hostId,
          userId: "account-owner",
          membershipId: "membership-owner",
          role: "owner",
          authEpoch: 1,
          sessionExpiresAt: now + 3_600,
          clientPublicKey: body.clientPublicKey,
        })
          .setProtectedHeader({ alg: "ES256" })
          .setAudience(REMOTE_TICKET_AUDIENCE)
          .setIssuedAt(now)
          .setExpirationTime(now + 180)
          .sign(privateKey);
        return Response.json({ sessionId, ticket });
      }
      return new Response('<!doctype html><script src="/client.js"></script>', {
        headers: { "content-type": "text/html" },
      });
    },
  });
  const browser = await chromium.launch({ headless: true, args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
  const result: ClientReport = { passed: false };
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${CLIENT_PAGE_PORT}/`);
    await page.waitForFunction(() => window.runScenario !== undefined);
    const measured: Record<Transport, Run[]> = { webrtc: [], direct: [] };
    for (const transport of ["webrtc", "direct"] as const) {
      measured[transport] = await page.evaluate((scenario) => window.runScenario?.(scenario) ?? Promise.resolve([]), {
        transport,
        hostId: hostInfo.hostId,
        hostPublicKey: hostInfo.hostPublicKey,
        signalUrl: `ws://${HOST_IP}:${SIGNAL_PORT}/v1/signal`,
        directUrl: `ws://${HOST_IP}:${DIRECT_PORT}/v1/direct`,
        attachmentId: hostInfo.attachmentId,
        runs,
      });
    }
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)] ?? 0;
    };
    const summarize = (rows: Run[]): Run => ({
      connectMs: median(rows.map((row) => row.connectMs)),
      firstReadsMs: median(rows.map((row) => row.firstReadsMs)),
      rosterBytes: median(rows.map((row) => row.rosterBytes)),
      downloadMs: median(rows.map((row) => row.downloadMs)),
      downloadBytes: median(rows.map((row) => row.downloadBytes)),
      reconnectMs: median(rows.map((row) => row.reconnectMs)),
    });
    const summary = { webrtc: summarize(measured.webrtc), direct: summarize(measured.direct) };
    Object.assign(result, { runsByTransport: measured, summary, passed: true });
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    await browser.close();
    writeFileSync(join(dir, "client-report.json"), JSON.stringify(result));
  }
  process.exit(result.passed ? 0 : 1);
}

// The roles run after every constant above exists.
if (role === "orchestrator") await orchestrate();
else if (role === "host") await host();
else if (role === "client") await client();
