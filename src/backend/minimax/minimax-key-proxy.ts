import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, registerSecretValue } from "@openbot/logging";
import { minimaxApiHost } from "./minimax-text";

const logger = createOpenBotLogger("minimax-key-proxy");

/** A long prompt with images fits; the body is read whole before it goes upstream. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** Only what the Anthropic Messages API reads. The credential headers are replaced. */
const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "authorization",
  "x-api-key",
  "connection",
  "content-length",
  "transfer-encoding",
  "accept-encoding",
  "proxy-authorization",
  "keep-alive",
  "upgrade",
]);
const DROPPED_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

/**
 * A loopback pass-through to MiniMax's Anthropic-compatible endpoint that adds the MiniMax key.
 *
 * The Claude Code process of a MiniMax agent gets this address and a bearer that opens it, never the
 * key: the key stays in the host process, read from Keys and passwords at each request. Every other
 * byte goes through unchanged, event streams included.
 */
export class MiniMaxKeyProxy {
  readonly #readKey: () => string | null;
  readonly #token = randomBytes(32).toString("hex");
  #server: Server | null = null;
  #port: number | null = null;

  constructor(readKey: () => string | null) {
    this.#readKey = readKey;
    registerSecretValue(this.#token);
  }

  /** Starts on 127.0.0.1 with a free port. A second call keeps the first server. */
  async start(): Promise<void> {
    if (this.#server) return;
    const server = createServer((request, response) => {
      void this.#handle(request, response).catch((error: unknown) => {
        logger.warn("A MiniMax request failed in the key proxy.", {
          message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
        });
        if (!response.headersSent) sendError(response, 502, "api_error", "MiniMax did not answer.");
        else response.destroy();
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // A proxy left running by a service that did not stop it must not keep the process alive.
    server.unref();
    const address = server.address();
    this.#port = typeof address === "object" && address ? address.port : null;
    this.#server = server;
  }

  /** The address and the bearer that a MiniMax Claude Code process gets. Null until the proxy runs. */
  endpoint(): { baseUrl: string; token: string } | null {
    return this.#port === null ? null : { baseUrl: `http://127.0.0.1:${this.#port}/anthropic`, token: this.#token };
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  #authorized(request: IncomingMessage): boolean {
    const header = request.headers.authorization;
    const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const apiKey = typeof request.headers["x-api-key"] === "string" ? request.headers["x-api-key"].trim() : "";
    const given = Buffer.from(bearer || apiKey);
    const expected = Buffer.from(this.#token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url ?? "/";
    if (!path.startsWith("/anthropic/") || !this.#authorized(request)) {
      sendError(response, 403, "permission_error", "This address is only for Atelier's MiniMax agents.");
      return;
    }
    const key = this.#readKey();
    if (!key) {
      sendError(response, 401, "authentication_error", sourceText("error.provider.minimaxSignIn"));
      return;
    }
    const body = await readBody(request);
    if (body === null) {
      sendError(response, 413, "request_too_large", "The request is too large.");
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (DROPPED_REQUEST_HEADERS.has(name) || value === undefined) continue;
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    headers.set("authorization", `Bearer ${key}`);
    const abort = new AbortController();
    response.on("close", () => abort.abort());
    const upstream = await fetch(`${minimaxApiHost()}${path}`, {
      method: request.method ?? "POST",
      headers,
      ...(body.length > 0 && request.method !== "GET" && request.method !== "HEAD"
        ? { body: new Uint8Array(body) }
        : {}),
      signal: abort.signal,
      redirect: "manual",
    });
    const responseHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders[name] = value;
    });
    response.writeHead(upstream.status, responseHeaders);
    if (!upstream.body) {
      response.end();
      return;
    }
    // Each chunk as it comes, so the event stream of a turn reaches the CLI at once.
    const reader = upstream.body.getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!response.write(chunk.value)) await Promise.race([once(response, "drain"), once(response, "close")]);
      if (response.destroyed) {
        await reader.cancel();
        return;
      }
    }
    response.end();
  }
}

function sendError(response: ServerResponse, status: number, type: string, message: string): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ type: "error", error: { type, message } }));
}

async function readBody(request: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
