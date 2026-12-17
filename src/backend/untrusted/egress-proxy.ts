import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import { createOpenBotLogger } from "@openbot/logging";
import { isRegisteredBridgePort, setUntrustedProxyPort } from "./untrusted-bridge-link";

const logger = createOpenBotLogger("untrusted-egress");

/**
 * The model services that a provider of an untrusted agent may reach: its own API and sign-in, and
 * nothing else. The jail lets the agent's process open a TCP connection only to this proxy's port
 * (`agent-jail.py --untrusted`), so these hosts on port 443 are the whole network of the agent.
 */
export const UNTRUSTED_EGRESS_HOSTS: readonly string[] = [
  // Claude
  "api.anthropic.com",
  "console.anthropic.com",
  "platform.claude.com",
  "claude.ai",
  // Codex
  "chatgpt.com",
  "api.openai.com",
  "auth.openai.com",
  // Gemini (Antigravity): Google's sign-in, Code Assist and model APIs.
  "accounts.google.com",
  "oauth2.googleapis.com",
  "www.googleapis.com",
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "generativelanguage.googleapis.com",
  "codeassist.google.com",
  // OpenCode, Grok, Cursor and Kimi: their own model services.
  "opencode.ai",
  "api.x.ai",
  "api.cursor.sh",
  "api2.cursor.sh",
  "api.moonshot.ai",
  "api.kimi.com",
  // More hosts for a provider the owner runs, comma separated. Never a general site.
  ...(process.env.OPENBOT_UNTRUSTED_EGRESS_EXTRA ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => /^[a-z0-9.-]+$/u.test(host)),
];

/**
 * A request that is not a CONNECT. Only `/bridge/<port>/...` of a registered bridge is forwarded (the
 * tools of an agent on an ACP provider); anything else is refused.
 */
function forwardBridge(request: IncomingMessage, response: ServerResponse): boolean {
  const path = (request.url ?? "").replace(/^http:\/\/127\.0\.0\.1:\d+/u, "");
  const match = /^\/bridge\/(\d{1,5})(\/mcp(?:[/?].*)?)$/u.exec(path);
  const port = match ? Number.parseInt(match[1] ?? "", 10) : Number.NaN;
  if (!match || !isRegisteredBridgePort(port)) return false;
  const upstream = httpRequest(
    { host: "127.0.0.1", port, path: match[2] ?? "/mcp", method: request.method, headers: request.headers },
    (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
  return true;
}

/** Whether `host:port` is a model service an untrusted agent may reach. */
export function untrustedEgressAllowed(
  host: string,
  port: number,
  hosts: readonly string[] = UNTRUSTED_EGRESS_HOSTS,
): boolean {
  return port === 443 && hosts.includes(host.toLowerCase());
}

/**
 * An HTTP CONNECT proxy on the loopback that tunnels only to `UNTRUSTED_EGRESS_HOSTS`. Any other
 * request, plain HTTP included, is refused and logged without its path. It starts on first use and
 * keeps one port for the run of main.
 */
export class UntrustedEgressProxy {
  readonly #hosts: readonly string[];
  #server: Server | null = null;
  #port: Promise<number> | null = null;
  readonly #sockets = new Set<Socket>();

  constructor(hosts: readonly string[] = UNTRUSTED_EGRESS_HOSTS) {
    this.#hosts = hosts;
  }

  /** The port on 127.0.0.1. */
  port(): Promise<number> {
    this.#port ??= new Promise<number>((resolve, reject) => {
      const server = createServer((request, response) => {
        if (forwardBridge(request, response)) return;
        logger.warn("An untrusted agent's process sent a plain request. Refused.", { method: request.method });
        response.writeHead(403).end();
      });
      server.on("connect", (request, client: Socket, head) => {
        const [host = "", portText = ""] = (request.url ?? "").split(":");
        const port = Number.parseInt(portText, 10);
        if (!untrustedEgressAllowed(host, port, this.#hosts)) {
          logger.warn("An untrusted agent's process asked for a host it may not reach. Refused.", {
            host: host.slice(0, 120),
            port,
          });
          client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
          return;
        }
        const upstream = connect(port, host, () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        this.#sockets.add(client);
        this.#sockets.add(upstream);
        const close = () => {
          client.destroy();
          upstream.destroy();
          this.#sockets.delete(client);
          this.#sockets.delete(upstream);
        };
        upstream.on("error", close);
        client.on("error", close);
        upstream.on("close", close);
        client.on("close", close);
      });
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") {
          setUntrustedProxyPort(address.port);
          resolve(address.port);
        } else reject(new Error("The egress proxy has no port."));
      });
      server.unref();
      this.#server = server;
    });
    return this.#port;
  }

  close(): void {
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    this.#server?.close();
    setUntrustedProxyPort(null);
    this.#server = null;
    this.#port = null;
  }
}
