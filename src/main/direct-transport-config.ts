import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { TeamDirectHostListen } from "./team-direct-host";

/**
 * The direct transport of a host with a public address (`docs/architecture/direct-transport.md`).
 * It is off unless the environment sets both values:
 * - `OPENBOT_DIRECT_LISTEN`: the address and port of the listener, such as `172.29.30.3:8453`. A
 *   proxy with TLS (nginx behind Cloudflare) passes the public endpoint to it.
 * - `OPENBOT_DIRECT_URL`: the public `wss:` address that devices use, such as
 *   `wss://direct.example.com/v1/direct`. Its path is the listener's path.
 * `OPENBOT_DIRECT_ONLY=1` sets the first value of `directOnly`; the operator route
 * `POST /v1/direct-transport` changes it while the host runs, and the file keeps that change.
 */
export interface DirectTransportConfig {
  listen: TeamDirectHostListen;
  publicUrl: string;
}

export function readDirectTransportConfig(environment: NodeJS.ProcessEnv): DirectTransportConfig | null {
  const listen = environment.OPENBOT_DIRECT_LISTEN?.trim() ?? "";
  const publicUrl = environment.OPENBOT_DIRECT_URL?.trim() ?? "";
  if (!listen || !publicUrl) return null;
  const match = /^(.+):(\d{1,5})$/u.exec(listen);
  const port = Number(match?.[2]);
  if (!match?.[1] || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") return null;
  return {
    listen: { host: match[1].replace(/^\[|\]$/gu, ""), port, path: url.pathname || "/" },
    publicUrl: url.toString(),
  };
}

/** The `directOnly` setting: the file's value when it has one, else the environment's. */
export class DirectOnlySetting {
  readonly #file: string;
  #value: boolean;

  constructor(file: string, initial: boolean) {
    this.#file = file;
    this.#value = initial;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (isDynamicRecord(saved) && typeof saved.directOnly === "boolean") this.#value = saved.directOnly;
    } catch {
      // No saved value: the environment's stands.
    }
  }

  get(): boolean {
    return this.#value;
  }

  set(value: boolean): void {
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ directOnly: value })}\n`, { mode: 0o600 });
    renameSync(temporary, this.#file);
    this.#value = value;
  }
}
