import type { LocalMcpSession } from "../local-mcp-bridge";

/**
 * How an untrusted agent on an ACP provider (Gemini, OpenCode and the others) reaches OpenBot's tools.
 * Its jail opens one TCP port, the egress proxy's, so the MCP bridge of the provider client cannot be
 * reached on its own port. The session's server address is moved to the proxy, which forwards
 * `/bridge/<port>/mcp` to the bridge on that loopback port, and only to a port that a client
 * registered here. The bridge still checks the session's own token on every call.
 */
let proxyPort: number | null = null;
const bridgePorts = new Set<number>();

/** The egress proxy tells the link its port once it listens. */
export function setUntrustedProxyPort(port: number | null): void {
  proxyPort = port;
}

export function untrustedProxyPortNow(): number | null {
  return proxyPort;
}

/** Whether the proxy may forward to this loopback port: only a bridge of a provider client. */
export function isRegisteredBridgePort(port: number): boolean {
  return bridgePorts.has(port);
}

/** The session with its server addresses moved onto the proxy. It fails when the proxy does not run. */
export function untrustedBridgeSession(session: LocalMcpSession): LocalMcpSession {
  if (proxyPort === null) throw new Error("The egress proxy of untrusted agents is not running.");
  const servers = session.servers.map((server) => {
    const url = new URL(server.url);
    const port = Number.parseInt(url.port, 10);
    if (url.hostname !== "127.0.0.1" || !Number.isInteger(port)) return server;
    bridgePorts.add(port);
    return { ...server, url: `http://127.0.0.1:${proxyPort}/bridge/${port}${url.pathname}` };
  });
  return { ...session, servers };
}
