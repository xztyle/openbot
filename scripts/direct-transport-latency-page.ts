// The page of `direct-transport-latency-e2e.ts`: the real client peer in headless Chromium. It
// connects to the host over WebRTC (through a stand-in Signal) or over the direct transport, and
// times the connect, the first reads, a 2 MB download and a reconnect.
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { createRemoteTeamPeer, type RemoteTeamConnectionUpdate } from "@openbot/team-client/remote-peer";

interface Scenario {
  transport: "webrtc" | "direct";
  hostId: string;
  hostPublicKey: string;
  signalUrl: string;
  directUrl: string;
  attachmentId: string;
  runs: number;
}

interface Run {
  connectMs: number;
  firstReadsMs: number;
  rosterBytes: number;
  downloadMs: number;
  downloadBytes: number;
  reconnectMs: number;
}

async function runScenario(scenario: Scenario): Promise<Run[]> {
  const runs: Run[] = [];
  for (let index = 0; index < scenario.runs; index += 1) {
    const waiters = new Set<(update: RemoteTeamConnectionUpdate) => void>();
    /** The connection steps of this run, for the error of a run that fails. */
    const steps: string[] = [];
    const peer = createRemoteTeamPeer(
      {
        current: {
          getBootstrap: async (_hostId, clientPublicKey, existingSessionId) => {
            const response = await fetch("/ticket", {
              method: "POST",
              body: JSON.stringify({ clientPublicKey, sessionId: existingSessionId }),
            });
            const answer = await response.json();
            return {
              sessionId: answer.sessionId,
              ticket: answer.ticket,
              signalUrl: scenario.signalUrl,
              ...(scenario.transport === "direct" ? { directUrl: scenario.directUrl, directOnly: true as const } : {}),
            };
          },
          endSession: async () => undefined,
          onConnectionUpdate: async (update) => {
            for (const waiter of waiters) waiter(update);
          },
          onTeamEvent: async () => undefined,
          onDiagnostic: async (diagnostic) => {
            steps.push(`${diagnostic.step}${diagnostic.detail ? `: ${diagnostic.detail}` : ""}`);
          },
        },
      },
      { heartbeatIdleMs: 0, downloadLimitBytes: 100 * 1024 * 1024 },
    );
    const online = () =>
      new Promise<void>((resolve, reject) => {
        const waiter = (update: RemoteTeamConnectionUpdate) => {
          if (update.state === "online") {
            waiters.delete(waiter);
            resolve();
          } else if (update.state === "offline") {
            waiters.delete(waiter);
            reject(new Error(`${update.message ?? "offline"} (${update.reference ?? ""}) after ${steps.join(" | ")}`));
          }
        };
        waiters.add(waiter);
      });
    const command = (body: { type: "connect" } | { type: "disconnect" }) =>
      peer.execute(
        body.type === "connect"
          ? { id: crypto.randomUUID(), type: "connect", hostId: scenario.hostId, hostPublicKey: scenario.hostPublicKey }
          : { id: crypto.randomUUID(), type: "disconnect" },
      );
    const read = async (path: string) => {
      const result = await peer.execute({ id: crypto.randomUUID(), type: "request", method: "GET", path, body: null });
      if (!result.ok) throw new Error(`${path}: ${result.error}`);
      return result.body;
    };
    let started = performance.now();
    const connected = online();
    const result = await command({ type: "connect" });
    if (!result.ok) throw new Error(`${result.error} (${result.reference ?? ""}) after ${steps.join(" | ")}`);
    await connected;
    const connectMs = performance.now() - started;
    // What a connect reads first: the compatibility read, then the roster and two small reads together.
    started = performance.now();
    await read(TEAM_API_ROUTES.compatibility);
    const [roster] = await Promise.all([
      read(TEAM_API_ROUTES.agents.all),
      read(TEAM_API_ROUTES.agents.status),
      read(TEAM_API_ROUTES.identity),
    ]);
    const firstReadsMs = performance.now() - started;
    started = performance.now();
    const file = await read(TEAM_API_ROUTES.attachment(scenario.attachmentId));
    const downloadMs = performance.now() - started;
    const downloadBytes =
      file && typeof file === "object" && "base64" in file && typeof file.base64 === "string"
        ? Math.floor((file.base64.length * 3) / 4)
        : 0;
    await command({ type: "disconnect" });
    started = performance.now();
    const again = online();
    const reconnected = await command({ type: "connect" });
    if (!reconnected.ok)
      throw new Error(`${reconnected.error} (${reconnected.reference ?? ""}) after ${steps.join(" | ")}`);
    await again;
    const reconnectMs = performance.now() - started;
    await peer.dispose();
    runs.push({
      connectMs: Math.round(connectMs),
      firstReadsMs: Math.round(firstReadsMs),
      rosterBytes: JSON.stringify(roster).length,
      downloadMs: Math.round(downloadMs),
      downloadBytes,
      reconnectMs: Math.round(reconnectMs),
    });
  }
  return runs;
}

Object.assign(window, { runScenario });
