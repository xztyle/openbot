import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, registerSecretValue } from "@openbot/logging";

const logger = createOpenBotLogger("google-flow");

/**
 * gflow-cli (Google Flow: Veo video and Nano Banana images), run by the host for the owner's Google
 * account. It is unofficial: it drives Flow through a Chrome profile signed in to that account.
 *
 * Everything gflow keeps lives in `root`, a folder in Atelier's own data that no agent's jail reaches:
 * the Chrome profile with the Google session, gflow's catalog, its settings and the X display's key.
 * A run gets a clean environment (none of Atelier's own variables), a working folder of its own (gflow
 * reads a `.env` file there), and only the optional keys that the owner saved for gflow. Agents never
 * run gflow; they call Atelier's tools, and the host runs it for them.
 */

/** The one gflow profile Atelier uses: the owner's Google account. */
export const GOOGLE_FLOW_PROFILE = "atelier";

/** The installed gflow program in the host image; `OPENBOT_GFLOW_BIN` replaces it (tests). */
const DEFAULT_BINARY = "/opt/gflow/bin/gflow";

/**
 * The optional keys of gflow, saved by the owner as shared vault keys that only the host reads
 * (`HOST_ONLY_SECRET_NAMES`). Only the gflow process gets them, in its environment.
 */
export const GOOGLE_FLOW_KEY_NAMES = {
  geminiTts: "GFLOW_CLI_GEMINI_TTS_API_KEY",
  transcribeUrl: "GFLOW_CLI_LLM_BASE_URL",
  transcribeKey: "GFLOW_CLI_LLM_API_KEY",
  transcribeModel: "GFLOW_CLI_TRANSCRIBE_MODEL",
} as const;
export type GoogleFlowKey = keyof typeof GOOGLE_FLOW_KEY_NAMES;
export const GOOGLE_FLOW_SECRET_NAMES: readonly string[] = Object.values(GOOGLE_FLOW_KEY_NAMES);

/** The keys whose value is not a secret: the owner can read them back. */
export const GOOGLE_FLOW_PLAIN_KEYS: ReadonlySet<GoogleFlowKey> = new Set(["transcribeUrl", "transcribeModel"]);

export interface GoogleFlowRun {
  code: number;
  /** gflow's JSON answer (`--json`), or null when stdout was not a JSON object. A list is `items`. */
  json: DynamicRecord | null;
  stdout: string;
  timedOut?: boolean | undefined;
  aborted?: boolean | undefined;
}

export interface GoogleFlowRunOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  /** The run's own folder in `root`: gflow writes its files there (`GFLOW_CLI_OUTPUT_DIR`). */
  runDir?: string | undefined;
  /** Commands that open the Google session wait for each other: one at a time, as Flow likes it. */
  session?: boolean | undefined;
}

export interface GoogleFlowCliOptions {
  /** Atelier's folder for Google Flow, out of every agent's reach. */
  root: string;
  /** Reads a shared vault key; only the host can. */
  readKey: (name: string) => string | null;
  /** The gflow program. Default: `OPENBOT_GFLOW_BIN`, else the host image's. */
  binary?: string | undefined;
  environment?: NodeJS.ProcessEnv | undefined;
}

const STDOUT_LIMIT = 8_000_000;
const STDERR_LIMIT = 64_000;
/** Remove orphaned run and temp entries older than 2 hours (longer than any gflow timeout). */
const STALE_DIR_MAX_AGE_MS = 2 * 60 * 60_000;

function abortedRun(): GoogleFlowRun {
  return { code: 143, json: null, stdout: "", timedOut: false, aborted: true };
}

function killProcessGroup(
  child: { pid?: number | undefined; kill(signal?: NodeJS.Signals | number): boolean },
  signal: NodeJS.Signals,
): void {
  const pid = child.pid;
  if (pid && process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Process group may already have exited; fall back to direct signal.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited.
  }
}

export class GoogleFlowCli {
  readonly root: string;
  readonly #readKey: (name: string) => string | null;
  readonly #binary: string;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #display: GoogleFlowDisplay;
  /** The end of the last session command: the next one starts after it. */
  #sessionQueue: Promise<unknown> = Promise.resolve();
  readonly #activeRuns = new Set<string>();
  readonly #activeStops = new Set<() => void>();
  #pruned = false;

  constructor(options: GoogleFlowCliOptions) {
    this.root = options.root;
    this.#readKey = options.readKey;
    this.#environment = options.environment ?? process.env;
    this.#binary = options.binary ?? this.#environment.OPENBOT_GFLOW_BIN?.trim() ?? DEFAULT_BINARY;
    this.#display = new GoogleFlowDisplay(join(this.root, "x11"), this.#environment);
  }

  /** Whether gflow is installed on this host. */
  available(): boolean {
    return existsSync(this.#binary);
  }

  /** gflow's own folder: the profiles, the catalog, `config.toml`. */
  get home(): string {
    return join(this.root, "gflow");
  }

  /** The Chrome profile of the owner's Google account. */
  get profileDir(): string {
    return join(this.home, `profile_${GOOGLE_FLOW_PROFILE}`);
  }

  /** The Python of gflow's own environment, which has Playwright (the session import). */
  get python(): string {
    return join(dirname(this.#binary), "python");
  }

  /** A new run folder, with `in` and `out`. Remove it with `removeRunDir`. */
  async makeRunDir(): Promise<string> {
    await this.#ensureRoot();
    const id = randomUUID();
    const dir = join(this.root, "runs", id);
    this.#activeRuns.add(id);
    await mkdir(join(dir, "in"), { recursive: true, mode: 0o700 });
    await mkdir(join(dir, "out"), { recursive: true, mode: 0o700 });
    return dir;
  }

  async removeRunDir(dir: string): Promise<void> {
    const prefix = `${join(this.root, "runs")}/`;
    if (dir.startsWith(prefix)) this.#activeRuns.delete(dir.slice(prefix.length));
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** Whether the owner saved this optional key. */
  hasKey(key: GoogleFlowKey): boolean {
    const value = this.#readKey(GOOGLE_FLOW_KEY_NAMES[key]);
    return Boolean(value?.trim());
  }

  readKey(key: GoogleFlowKey): string | null {
    const value = this.#readKey(GOOGLE_FLOW_KEY_NAMES[key])?.trim();
    return value ? value : null;
  }

  /** Runs gflow with `args`. Never throws for a gflow failure: read `code` and `json`. */
  run(args: readonly string[], options: GoogleFlowRunOptions = {}): Promise<GoogleFlowRun> {
    if (options.signal?.aborted) return Promise.resolve(abortedRun());
    if (!options.session) return this.#run(this.#binary, args, options);
    return this.#enqueue(options.signal, () => this.#run(this.#binary, args, options));
  }

  /** Runs a Python script with gflow's environment (the session import). */
  runPython(script: string, args: readonly string[], options: GoogleFlowRunOptions = {}): Promise<GoogleFlowRun> {
    if (options.signal?.aborted) return Promise.resolve(abortedRun());
    return this.#enqueue(options.signal, () => this.#run(this.python, ["-I", script, ...args], options));
  }

  #enqueue(signal: AbortSignal | undefined, task: () => Promise<GoogleFlowRun>): Promise<GoogleFlowRun> {
    if (signal?.aborted) return Promise.resolve(abortedRun());
    let started = false;
    const runIfActive = () => {
      if (signal?.aborted) return Promise.resolve(abortedRun());
      started = true;
      return task();
    };
    const next = this.#sessionQueue.then(runIfActive, runIfActive);
    this.#sessionQueue = next.catch(() => undefined);
    if (!signal) return next;
    return new Promise<GoogleFlowRun>((resolve, reject) => {
      const onAbort = () => {
        if (!started) resolve(abortedRun());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      next.then(
        (result) => {
          signal.removeEventListener("abort", onAbort);
          resolve(result);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  /**
   * Starts a long-running Python script of gflow's environment with pipes, such as the sign-in window
   * (`google-flow-session.py signin`). It gets the same clean environment and display as a gflow run.
   */
  async spawnPython(script: string, args: readonly string[]): Promise<ChildProcessWithoutNullStreams> {
    const env = await this.#env(undefined);
    return spawn(this.python, ["-I", script, ...args], { cwd: join(this.root, "home"), env, stdio: "pipe" });
  }

  async close(): Promise<void> {
    for (const stop of this.#activeStops) stop();
    await this.#display.stop();
    await this.#cleanDir(join(this.root, "tmp"), 0);
  }

  async #ensureRoot(): Promise<void> {
    for (const dir of [
      this.root,
      this.home,
      join(this.root, "runs"),
      join(this.root, "tmp"),
      join(this.root, "home"),
    ]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700).catch(() => undefined);
    }
    if (!this.#pruned) {
      this.#pruned = true;
      await this.#cleanDir(join(this.root, "runs"), STALE_DIR_MAX_AGE_MS, this.#activeRuns);
      await this.#cleanDir(join(this.root, "tmp"), STALE_DIR_MAX_AGE_MS);
    }
  }

  async #cleanDir(dir: string, maxAgeMs: number, keep?: ReadonlySet<string>): Promise<void> {
    const cutoff = maxAgeMs > 0 ? Date.now() - maxAgeMs : Number.POSITIVE_INFINITY;
    const entries = await readdir(dir).catch(() => []);
    for (const name of entries) {
      if (keep?.has(name)) continue;
      const full = join(dir, name);
      if (maxAgeMs > 0) {
        const info = await stat(full).catch(() => null);
        if (!info || info.mtimeMs >= cutoff) continue;
      }
      await rm(full, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async #env(runDir: string | undefined): Promise<NodeJS.ProcessEnv> {
    await this.#ensureRoot();
    const home = join(this.root, "home");
    const env: NodeJS.ProcessEnv = {
      PATH: this.#environment.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      HOME: home,
      TMPDIR: join(this.root, "tmp"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_CACHE_HOME: join(home, ".cache"),
      GFLOW_CLI_HOME: this.home,
      GFLOW_CLI_PROFILE: GOOGLE_FLOW_PROFILE,
      GFLOW_CLI_OUTPUT_DIR: runDir ? join(runDir, "out") : join(this.root, "runs"),
      // No usage counters, no update check: Atelier pins the version in its image.
      GFLOW_CLI_TELEMETRY: "off",
      DO_NOT_TRACK: "1",
      GFLOW_CLI_UPDATE_CHECK: "0",
      // Another run of the profile finishes first instead of failing at once.
      GFLOW_CLI_LEASE_WAIT_SECONDS: "900",
      GFLOW_CLI_LOG_FORMAT: "json",
      PYTHONDONTWRITEBYTECODE: "1",
      NO_COLOR: "1",
      COLUMNS: "200",
    };
    for (const name of ["OPENBOT_GFLOW_FAKE_STATE", "OPENBOT_GFLOW_FAKE_LOG"]) {
      const value = this.#environment[name];
      if (value) env[name] = value;
    }
    for (const name of GOOGLE_FLOW_SECRET_NAMES) {
      const value = this.#readKey(name)?.trim();
      if (!value) continue;
      if (name !== GOOGLE_FLOW_KEY_NAMES.transcribeUrl && name !== GOOGLE_FLOW_KEY_NAMES.transcribeModel)
        registerSecretValue(value);
      env[name] = value;
    }
    const display = await this.#display.ensure();
    if (display) {
      env.DISPLAY = display.display;
      env.XAUTHORITY = display.authority;
    }
    return env;
  }

  async #run(command: string, args: readonly string[], options: GoogleFlowRunOptions): Promise<GoogleFlowRun> {
    if (options.signal?.aborted) return abortedRun();
    const env = await this.#env(options.runDir);
    if (options.signal?.aborted) return abortedRun();
    const cwd = options.runDir ?? join(this.root, "home");
    return await new Promise<GoogleFlowRun>((resolve) => {
      const child = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (stdout.length < STDOUT_LIMIT) stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        if (stderr.length < STDERR_LIMIT) stderr += chunk;
      });
      const stop = () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        killProcessGroup(child, "SIGTERM");
        if (!killTimer) {
          killTimer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) killProcessGroup(child, "SIGKILL");
          }, 5_000);
          killTimer.unref();
        }
      };
      const onTimeout = () => {
        timedOut = true;
        stop();
      };
      const onAbort = () => {
        aborted = true;
        stop();
      };
      this.#activeStops.add(stop);
      const timer = options.timeoutMs ? setTimeout(onTimeout, options.timeoutMs) : null;
      timer?.unref();
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
      const finish = (code: number) => {
        if (settled) return;
        settled = true;
        this.#activeStops.delete(stop);
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", onAbort);
        // Only the names of gflow's own log events: its text can hold a page, a path or a cookie.
        if (code !== 0)
          logger.warn("gflow ended with an error.", {
            command: args.slice(0, 2).join(" "),
            code,
            timedOut,
            aborted,
            events: logEvents(stderr),
          });
        resolve({ code, json: parseJson(stdout), stdout, timedOut, aborted });
      };
      child.on("error", () => finish(127));
      child.on("close", (code, signal) => finish(code ?? (signal ? 143 : 1)));
    });
  }
}

/** The last event names of gflow's JSON log lines (`GFLOW_CLI_LOG_FORMAT=json`), such as `mint.retried`. */
function logEvents(stderr: string): string[] {
  const events: string[] = [];
  for (const line of stderr.split("\n")) {
    try {
      const entry = JSON.parse(line);
      if (isDynamicRecord(entry) && typeof entry.event === "string" && /^[\w.:-]{1,80}$/u.test(entry.event))
        events.push(entry.event);
    } catch {
      // Not a log line of gflow's.
    }
  }
  return events.slice(-10);
}

/** gflow prints one JSON value on stdout with `--json`; logs go to stderr. A list becomes `items`. */
function parseJson(stdout: string): DynamicRecord | null {
  const text = stdout.trim();
  if (!text) return null;
  const read = (value: string): DynamicRecord | null => {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return { items: parsed };
      return isDynamicRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  // Log lines before the answer: the answer is the last line.
  return read(text) ?? read(text.split("\n").at(-1) ?? "");
}

/**
 * A private X display for gflow's Chrome. Some Flow commands drive Flow's own page in a visible
 * window, and the sign-in check can open one. The display has an access key in Atelier's own folder,
 * so no agent can connect to it, look at its windows or type into them, even when it finds its socket.
 */
class GoogleFlowDisplay {
  readonly #dir: string;
  readonly #environment: NodeJS.ProcessEnv;
  #running: { display: string; authority: string; stop: () => Promise<void> } | null = null;
  #starting: Promise<{ display: string; authority: string } | null> | null = null;
  #stopping = false;

  constructor(dir: string, environment: NodeJS.ProcessEnv) {
    this.#dir = dir;
    this.#environment = environment;
  }

  ensure(): Promise<{ display: string; authority: string } | null> {
    if (this.#stopping) return Promise.resolve(null);
    if (this.#running) return Promise.resolve(this.#running);
    this.#starting ??= this.#start().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    await this.#starting?.catch(() => null);
    const running = this.#running;
    this.#running = null;
    if (running) await running.stop();
  }

  async #start(): Promise<{ display: string; authority: string } | null> {
    if (this.#stopping) return null;
    if (this.#environment.OPENBOT_GFLOW_NO_DISPLAY === "1") return null;
    if (!existsSync("/usr/bin/Xvfb") || !existsSync("/usr/bin/xauth")) return null;
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const authority = join(this.#dir, "Xauthority");
    for (let number = 140; number < 180; number += 1) {
      if (this.#stopping) return null;
      if (existsSync(`/tmp/.X11-unix/X${number}`) || existsSync(`/tmp/.X${number}-lock`)) continue;
      const display = `:${number}`;
      await rm(authority, { force: true });
      const added = await exitCode("/usr/bin/xauth", [
        "-q",
        "-f",
        authority,
        "add",
        display,
        "MIT-MAGIC-COOKIE-1",
        randomBytes(16).toString("hex"),
      ]);
      if (added !== 0 || this.#stopping) return null;
      await chmod(authority, 0o600).catch(() => undefined);
      const child = spawn(
        "/usr/bin/Xvfb",
        [display, "-screen", "0", "1920x1080x24", "-nolisten", "tcp", "-auth", authority, "-noreset"],
        { stdio: "ignore", detached: false },
      );
      let exited = false;
      child.on("exit", () => {
        exited = true;
        if (this.#running?.display === display) this.#running = null;
      });
      child.on("error", () => {
        exited = true;
      });
      const stopChild = async () => {
        if (exited || child.exitCode !== null || child.signalCode !== null) return;
        try {
          child.kill("SIGTERM");
        } catch {
          return;
        }
        const stopped = await waitFor(() => exited || child.exitCode !== null || child.signalCode !== null, 2_000);
        if (!stopped) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already exited.
          }
        }
      };
      const ready = await waitFor(() => this.#stopping || exited || existsSync(`/tmp/.X11-unix/X${number}`), 5_000);
      if (this.#stopping) {
        await stopChild();
        return null;
      }
      if (exited || !ready) {
        child.kill("SIGKILL");
        continue;
      }
      this.#running = { display, authority, stop: stopChild };
      return this.#running;
    }
    return null;
  }
}

function exitCode(command: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}
