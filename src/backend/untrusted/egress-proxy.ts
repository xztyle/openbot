import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { createOpenBotLogger } from "@openbot/logging";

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
];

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
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("The egress proxy has no port."));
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
    this.#server = null;
    this.#port = null;
  }
}
