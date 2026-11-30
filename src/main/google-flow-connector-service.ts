// Google Flow on this host: the owner's sign-in, its check, renewal and sign-out, the credit balance and
// the optional keys (`google-flow-connector-v1`, Settings > Connectors > Google Flow).

import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { GoogleFlowConnectorKeysInput, GoogleFlowConnectorStatus, SecretActor } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, registerSecretValue, toLogValue } from "@openbot/logging";
import { Effect, Schema } from "effect";
import type { BrowserScreencastFrame, BrowserViewportInput } from "../backend/browser-cdp";
import {
  GOOGLE_FLOW_KEY_NAMES,
  GOOGLE_FLOW_PROFILE,
  type GoogleFlowCli,
  type GoogleFlowKey,
} from "../backend/google-flow/google-flow-cli";
import { type GoogleFlowSignInResult, GoogleFlowSignInWindow } from "./google-flow-sign-in-window";

const logger = createOpenBotLogger("google-flow-connector");

const SIGN_IN_LIMIT_MS = 20 * 60_000;

type State = "unavailable" | "not-connected" | "checking" | "signing-in" | "saving" | "connected" | "expired" | "error";

export interface GoogleFlowConnectorDependencies {
  cli: GoogleFlowCli;
  /** The shared vault keys that only the host reads. */
  keys: {
    read: (name: string) => string | null;
    save: (name: string, value: string, actor: SecretActor) => void;
    remove: (name: string, actor: SecretActor) => void;
  };
  /** `resources/google-flow/google-flow-session.py`. */
  sessionScript: string;
}

interface SignIn {
  window: GoogleFlowSignInWindow;
  timer: ReturnType<typeof setTimeout>;
  stopped: boolean;
}

/** A failure of a Google Flow action; its cause is the plain sentence the owner reads. */
export class GoogleFlowConnectorFailed extends Schema.TaggedError<GoogleFlowConnectorFailed>()(
  "GoogleFlowConnectorFailed",
  { cause: Schema.Defect() },
) {}

const failed = (text: string) => Effect.fail(new GoogleFlowConnectorFailed({ cause: new Error(text) }));

/**
 * The owner signs in with gflow's own Chrome, as `gflow auth login --browser chrome` does, on the
 * host's private display (`GoogleFlowSignInWindow`). Atelier's live view shows that window and takes
 * the owner's pointer and keys, like a takeover of Atelier's own browser, so the session, its cookies
 * and Flow's own app state are made in gflow's profile and never copied from another browser. Once
 * Flow shows its app, the host closes Chrome (it writes its cookies) and asks Flow whether the profile
 * works. The session never leaves the host and never reaches an agent.
 */
export class GoogleFlowConnectorService {
  readonly #deps: GoogleFlowConnectorDependencies;
  #state: State = "checking";
  #account: string | null = null;
  #credits: number | null = null;
  #error: string | null = null;
  #checked = false;
  #check: Promise<void> | null = null;
  #signIn: SignIn | null = null;

  constructor(dependencies: GoogleFlowConnectorDependencies) {
    this.#deps = dependencies;
  }

  /** The status now. The first read starts a check and answers `checking`. */
  status(canManage: boolean): GoogleFlowConnectorStatus {
    if (!this.#deps.cli.available()) return this.#snapshot("unavailable", canManage);
    if (!this.#checked && !this.#check && !this.#signIn) void this.#startCheck();
    return this.#snapshot(this.#state, canManage);
  }

  /** Checks the session and the balance again. Answers at once; the client reads `status` after. */
  readonly refresh = (canManage: boolean) =>
    Effect.sync(() => {
      if (this.#deps.cli.available() && !this.#signIn && !this.#check) void this.#startCheck();
      return this.status(canManage);
    });

  readonly signIn = Effect.fn("GoogleFlowConnector.signIn")(function* (
    this: GoogleFlowConnectorService,
    canManage: boolean,
  ) {
    if (!canManage) return yield* failed(sourceText("error.connector.googleFlowOwnerOnly"));
    if (!this.#deps.cli.available()) return this.status(canManage);
    if (this.#signIn) return this.status(canManage);
    // A new sign-in replaces the profile: an old or half-made session must not mix with it.
    yield* Effect.promise(() => rm(this.#deps.cli.profileDir, { recursive: true, force: true }));
    const process = yield* Effect.tryPromise({
      try: () => this.#deps.cli.spawnPython(this.#deps.sessionScript, ["signin", this.#deps.cli.profileDir]),
      catch: (cause) => new GoogleFlowConnectorFailed({ cause }),
    });
    const signIn: SignIn = {
      window: new GoogleFlowSignInWindow(process, () => void this.#finish(signIn)),
      timer: setTimeout(() => void this.#timeOut(signIn), SIGN_IN_LIMIT_MS),
      stopped: false,
    };
    signIn.timer.unref?.();
    this.#signIn = signIn;
    this.#state = "signing-in";
    this.#error = null;
    this.#account = null;
    this.#credits = null;
    return this.status(canManage);
  }).bind(this);

  readonly cancelSignIn = Effect.fn("GoogleFlowConnector.cancelSignIn")(function* (
    this: GoogleFlowConnectorService,
    canManage: boolean,
  ) {
    if (!canManage) return yield* failed(sourceText("error.connector.googleFlowOwnerOnly"));
    yield* Effect.promise(() => this.#endSignIn());
    void this.#startCheck();
    return this.status(canManage);
  }).bind(this);

  readonly renew = Effect.fn("GoogleFlowConnector.renew")(function* (
    this: GoogleFlowConnectorService,
    canManage: boolean,
  ) {
    if (!canManage) return yield* failed(sourceText("error.connector.googleFlowOwnerOnly"));
    if (!this.#deps.cli.available() || this.#signIn) return this.status(canManage);
    this.#state = "checking";
    this.#check = (async () => {
      const run = await this.#deps.cli.run(["auth", "renew", "--profile", GOOGLE_FLOW_PROFILE, "--json"], {
        session: true,
        timeoutMs: 4 * 60_000,
      });
      if (run.code !== 0) logger.warn("Google Flow renewal did not finish.", { code: run.code });
      await this.#runCheck();
    })().finally(() => {
      this.#check = null;
    });
    return this.status(canManage);
  }).bind(this);

  readonly signOut = Effect.fn("GoogleFlowConnector.signOut")(function* (
    this: GoogleFlowConnectorService,
    canManage: boolean,
  ) {
    if (!canManage) return yield* failed(sourceText("error.connector.googleFlowOwnerOnly"));
    yield* Effect.promise(async () => {
      await this.#endSignIn();
      await this.#check?.catch(() => undefined);
      // The Chrome profile holds the session; gflow's catalog and settings stay.
      await rm(this.#deps.cli.profileDir, { recursive: true, force: true });
    });
    this.#state = "not-connected";
    this.#account = null;
    this.#credits = null;
    this.#error = null;
    this.#checked = true;
    return this.status(canManage);
  }).bind(this);

  readonly saveKeys = Effect.fn("GoogleFlowConnector.saveKeys")(function* (
    this: GoogleFlowConnectorService,
    input: GoogleFlowConnectorKeysInput,
    canManage: boolean,
    actor: SecretActor,
  ) {
    if (!canManage) return yield* failed(sourceText("error.connector.googleFlowOwnerOnly"));
    const url = input.transcribeUrl?.trim();
    if (url && !transcribeUrlAllowed(url)) return yield* failed(sourceText("error.connector.googleFlowAddressInvalid"));
    const changes: [GoogleFlowKey, string | undefined][] = [
      ["geminiTts", input.geminiTts],
      ["transcribeUrl", input.transcribeUrl],
      ["transcribeKey", input.transcribeKey],
      ["transcribeModel", input.transcribeModel],
    ];
    yield* Effect.try({
      try: () => {
        for (const [key, value] of changes) {
          if (value === undefined) continue;
          const name = GOOGLE_FLOW_KEY_NAMES[key];
          const trimmed = value.trim();
          if (!trimmed) {
            if (this.#deps.keys.read(name) !== null) this.#deps.keys.remove(name, actor);
            continue;
          }
          if (key === "geminiTts" || key === "transcribeKey") registerSecretValue(trimmed);
          this.#deps.keys.save(name, trimmed, actor);
        }
      },
      catch: (cause) => new GoogleFlowConnectorFailed({ cause }),
    });
    return this.status(canManage);
  }).bind(this);

  close(): Promise<void> {
    return this.#endSignIn();
  }

  #snapshot(state: State, canManage: boolean): GoogleFlowConnectorStatus {
    const read = (key: GoogleFlowKey) => this.#deps.keys.read(GOOGLE_FLOW_KEY_NAMES[key])?.trim() || null;
    const signInTab = this.#signIn && !this.#signIn.window.ended ? this.#signIn.window.tabId : null;
    return {
      state,
      account: state === "connected" || state === "expired" ? this.#account : null,
      credits: state === "connected" ? this.#credits : null,
      signInTabId: state === "signing-in" ? signInTab : null,
      error: this.#error,
      keys: {
        geminiTts: read("geminiTts") !== null,
        transcribeUrl: read("transcribeUrl"),
        transcribeKey: read("transcribeKey") !== null,
        transcribeModel: read("transcribeModel"),
      },
      canManage,
    };
  }

  #startCheck(): Promise<void> {
    if (this.#check) return this.#check;
    if (this.#state !== "connected" && this.#state !== "expired") this.#state = "checking";
    this.#check = this.#runCheck().finally(() => {
      this.#check = null;
    });
    return this.#check;
  }

  /** Asks Flow whether the profile's session works, then reads the credit balance. Costs no credits. */
  async #runCheck(): Promise<void> {
    try {
      const marker = join(this.#deps.cli.profileDir, ".gflow_browser_strategy");
      if (!existsSync(marker)) {
        this.#state = "not-connected";
        this.#account = null;
        this.#credits = null;
        return;
      }
      const result = await this.#session(["status", this.#deps.cli.profileDir]);
      if (this.#signIn) return;
      if (!result.authenticated) {
        this.#state = result.outcome === "error" || result.outcome === "verification_error" ? "error" : "expired";
        this.#credits = null;
        this.#error =
          this.#state === "error"
            ? sourceText("error.connector.googleFlowCheckFailed")
            : sourceText("error.connector.googleFlowExpired");
        return;
      }
      const credits = await this.#readCredits();
      this.#state = "connected";
      this.#account = result.email;
      this.#error = null;
      this.#credits = credits;
    } catch (error) {
      logger.warn("Google Flow check failed.", { error: toLogValue(error) });
      this.#state = "error";
      this.#error = sourceText("error.connector.googleFlowCheckFailed");
    } finally {
      this.#checked = true;
    }
  }

  async #readCredits(): Promise<number | null> {
    const run = await this.#deps.cli.run(["credits", "user", "--profile", GOOGLE_FLOW_PROFILE, "--json"], {
      session: true,
      timeoutMs: 3 * 60_000,
    });
    const record = isDynamicRecord(run.json) ? run.json : null;
    return run.code === 0 && record && typeof record.credits === "number"
      ? Math.max(0, Math.floor(record.credits))
      : null;
  }

  async #session(args: string[]): Promise<GoogleFlowSignInResult> {
    const run = await this.#deps.cli.runPython(this.#deps.sessionScript, args, { timeoutMs: 4 * 60_000 });
    const record = isDynamicRecord(run.json) ? run.json : {};
    return {
      outcome: isString(record.outcome) ? record.outcome : "error",
      authenticated: record.authenticated === true,
      email: isString(record.email) && record.email.length <= 320 ? record.email : null,
    };
  }

  /** Flow shows its app: close Chrome so it writes the session, then check the profile. */
  async #finish(signIn: SignIn): Promise<void> {
    if (signIn.stopped || this.#signIn !== signIn) return;
    signIn.stopped = true;
    clearTimeout(signIn.timer);
    this.#state = "saving";
    try {
      const result = await signIn.window.close();
      logger.info("Google Flow sign-in window closed.", { outcome: result?.outcome ?? "none" });
      if (result?.authenticated) {
        const credits = await this.#readCredits();
        this.#state = "connected";
        this.#account = result.email;
        this.#error = null;
        this.#credits = credits;
      } else {
        this.#state = "error";
        this.#account = null;
        this.#credits = null;
        this.#error = sourceText("error.connector.googleFlowNotAccepted");
      }
    } finally {
      this.#checked = true;
      if (this.#signIn === signIn) this.#signIn = null;
    }
  }

  async #timeOut(signIn: SignIn): Promise<void> {
    if (signIn.stopped || this.#signIn !== signIn) return;
    await this.#endSignIn();
    this.#state = "not-connected";
    this.#error = sourceText("error.connector.googleFlowSignInTimeout");
  }

  async #endSignIn(): Promise<void> {
    const signIn = this.#signIn;
    if (!signIn) return;
    signIn.stopped = true;
    clearTimeout(signIn.timer);
    this.#signIn = null;
    if (this.#state === "signing-in" || this.#state === "saving") this.#state = "checking";
    await signIn.window.cancel();
  }

  /** The live view of the sign-in window, which the host's view gateway routes here by its id. */
  ownsView(tabId: string): boolean {
    return this.#signIn?.window.tabId === tabId && !this.#signIn.window.ended;
  }

  readonly startView = (
    tabId: string,
    onFrame: (frame: BrowserScreencastFrame) => void,
    onEnded?: (reason: string) => void,
    options: { viewport?: { width: number; height: number } | undefined } = {},
  ) =>
    Effect.suspend(() => {
      const window = this.#signIn?.window;
      if (!window || window.tabId !== tabId || window.ended)
        return Effect.fail(
          new GoogleFlowConnectorFailed({ cause: new Error(sourceText("error.connector.googleFlowSignInClosed")) }),
        );
      const stop = window.startView(onFrame, onEnded, options.viewport);
      return Effect.succeed(() => Effect.sync(stop));
    });

  readonly dispatchViewInput = (tabId: string, input: BrowserViewportInput) =>
    Effect.sync(() => {
      const window = this.#signIn?.window;
      if (window?.tabId === tabId) window.input(input);
    });
}

/** gflow takes https, or plain http only for this computer (a local Whisper server). */
export function transcribeUrlAllowed(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}
