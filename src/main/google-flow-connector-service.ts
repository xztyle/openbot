// Google Flow on this host: the owner's sign-in, its check, renewal and sign-out, the credit balance and
// the optional keys (`google-flow-connector-v1`, Settings > Connectors > Google Flow).

import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GoogleFlowConnectorKeysInput, GoogleFlowConnectorStatus, SecretActor } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, registerSecretValue, toLogValue } from "@openbot/logging";
import { Effect, Schema } from "effect";
import { runCauseEffect } from "../backend/effect-boundary";
import {
  GOOGLE_FLOW_KEY_NAMES,
  GOOGLE_FLOW_PROFILE,
  type GoogleFlowCli,
  type GoogleFlowKey,
} from "../backend/google-flow/google-flow-cli";

const logger = createOpenBotLogger("google-flow-connector");

/** Flow's own page: Google's sign-in, then the Flow editor. gflow's login opens the same address. */
const FLOW_URL = "https://labs.google/fx/tools/flow?hl=en";
const SIGN_IN_POLL_MS = 2_000;
/** After the session cookies appear, Google and Flow still set a few: wait before taking them. */
const SIGN_IN_SETTLE_MS = 4_000;
const SIGN_IN_LIMIT_MS = 20 * 60_000;
/** The cookies of the sign-in that gflow's profile keeps: Google's and Flow's own. */
const KEPT_DOMAINS = /(?:^|\.)(?:google\.com|labs\.google|googleapis\.com|googleusercontent\.com)$/u;

type State = "unavailable" | "not-connected" | "checking" | "signing-in" | "saving" | "connected" | "expired" | "error";

/** A cookie of the sign-in page, as the host's browser reads it. */
export interface GoogleFlowSignInCookie {
  name: string;
  value: string;
  domain?: string | undefined;
  path?: string | undefined;
  secure?: boolean | undefined;
  httpOnly?: boolean | undefined;
  session?: boolean | undefined;
  expirationDate?: number | undefined;
  sameSite?: string | undefined;
}

/** What the sign-in needs of the host's browser (`BrowserHost`): a private page, its cookies, its close. */
export interface GoogleFlowSignInBrowser {
  openPrivate(url: string): Effect.Effect<{ id: string }, { readonly cause: unknown }>;
  privateTab(tabId: string): string | null;
  privateCookies(tabId: string): Effect.Effect<readonly GoogleFlowSignInCookie[], { readonly cause: unknown }>;
  close(tabId: string): Effect.Effect<void, { readonly cause: unknown }>;
}

export interface GoogleFlowConnectorDependencies {
  cli: GoogleFlowCli;
  browser: GoogleFlowSignInBrowser;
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
  tabId: string;
  timer: ReturnType<typeof setTimeout> | null;
  deadline: number;
  stopped: boolean;
}

/** A failure of a Google Flow action; its cause is the plain sentence the owner reads. */
export class GoogleFlowConnectorFailed extends Schema.TaggedError<GoogleFlowConnectorFailed>()(
  "GoogleFlowConnectorFailed",
  { cause: Schema.Defect() },
) {}

const failed = (text: string) => Effect.fail(new GoogleFlowConnectorFailed({ cause: new Error(text) }));

/**
 * The owner signs in to Google and Flow on a private page of this host's browser, which they watch and
 * use through its live view: the same page and view as a provider's sign-in on a server. The live view
 * shows only this browser's own pages, so gflow's own sign-in window (`gflow auth login`) cannot be
 * shown; instead, once Google and Flow have set their session cookies, the host hands them to gflow's
 * Chrome profile (`google-flow-session.py import`), closes the page (which clears its session), and
 * asks Flow whether the profile works. The cookies never leave the host and never reach an agent.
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
    const tab = yield* this.#deps.browser
      .openPrivate(FLOW_URL)
      .pipe(Effect.mapError((error) => new GoogleFlowConnectorFailed({ cause: error.cause })));
    this.#signIn = { tabId: tab.id, timer: null, deadline: Date.now() + SIGN_IN_LIMIT_MS, stopped: false };
    this.#state = "signing-in";
    this.#error = null;
    this.#schedule(this.#signIn, SIGN_IN_POLL_MS);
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
    const signInTab = this.#signIn ? this.#deps.browser.privateTab(this.#signIn.tabId) : null;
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

  async #session(args: string[]): Promise<{
    outcome: string;
    authenticated: boolean;
    email: string | null;
    given: number | null;
    kept: number | null;
  }> {
    const run = await this.#deps.cli.runPython(this.#deps.sessionScript, args, { timeoutMs: 4 * 60_000 });
    const record = isDynamicRecord(run.json) ? run.json : {};
    const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    return {
      outcome: isString(record.outcome) ? record.outcome : "error",
      authenticated: record.authenticated === true,
      email: isString(record.email) && record.email.length <= 320 ? record.email : null,
      given: count(record.given),
      kept: count(record.kept),
    };
  }

  #schedule(signIn: SignIn, delay: number): void {
    signIn.timer = setTimeout(() => void this.#poll(signIn), delay);
    signIn.timer.unref?.();
  }

  /** Watches the sign-in page until Google and Flow have set their session. */
  async #poll(signIn: SignIn): Promise<void> {
    if (signIn.stopped || this.#signIn !== signIn) return;
    if (Date.now() > signIn.deadline) {
      await this.#endSignIn();
      this.#state = this.#account ? "expired" : "not-connected";
      this.#error = sourceText("error.connector.googleFlowSignInTimeout");
      return;
    }
    const cookies = await runCauseEffect(this.#deps.browser.privateCookies(signIn.tabId)).catch(() => null);
    if (signIn.stopped || this.#signIn !== signIn) return;
    if (!cookies) {
      await this.#endSignIn();
      this.#state = "not-connected";
      this.#error = sourceText("error.connector.googleFlowSignInClosed");
      void this.#startCheck();
      return;
    }
    const google = cookies.some(
      (cookie) => cookie.name === "SAPISID" && /(?:^|\.)google\.com$/u.test(cookie.domain ?? ""),
    );
    const flow = cookies.some(
      (cookie) =>
        ((cookie.name === "OSID" || cookie.name === "__Secure-OSID") &&
          /flow\.google\.com$/u.test(cookie.domain ?? "")) ||
        (cookie.name === "__Secure-next-auth.session-token" && /labs\.google$/u.test(cookie.domain ?? "")),
    );
    if (!google || !flow) {
      this.#schedule(signIn, SIGN_IN_POLL_MS);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, SIGN_IN_SETTLE_MS));
    if (signIn.stopped || this.#signIn !== signIn) return;
    const final = (await runCauseEffect(this.#deps.browser.privateCookies(signIn.tabId)).catch(() => null)) ?? cookies;
    this.#state = "saving";
    await this.#handOver(signIn, final);
  }

  /** Puts the sign-in's cookies into gflow's profile, closes the page and checks the session. */
  async #handOver(signIn: SignIn, cookies: readonly GoogleFlowSignInCookie[]): Promise<void> {
    const kept = cookies
      .filter((cookie) => KEPT_DOMAINS.test((cookie.domain ?? "").replace(/^\./u, "")))
      .map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain ?? "",
        path: cookie.path ?? "/",
        secure: cookie.secure === true,
        httpOnly: cookie.httpOnly === true,
        sameSite:
          cookie.sameSite === "strict"
            ? "Strict"
            : cookie.sameSite === "lax"
              ? "Lax"
              : cookie.sameSite === "no_restriction"
                ? "None"
                : undefined,
        ...(cookie.session || !cookie.expirationDate ? {} : { expires: cookie.expirationDate }),
      }));
    const runDir = await this.#deps.cli.makeRunDir();
    try {
      const file = join(runDir, "in", "cookies.json");
      await writeFile(file, JSON.stringify(kept), { mode: 0o600 });
      // A sign-in after a sign-out or with another account replaces the old profile.
      await rm(this.#deps.cli.profileDir, { recursive: true, force: true });
      const result = await this.#session(["import", this.#deps.cli.profileDir, file]);
      logger.info("Google Flow sign-in handed to gflow's profile.", {
        outcome: result.outcome,
        given: result.given,
        kept: result.kept,
      });
      await this.#endSignIn(signIn);
      if (result.authenticated) {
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
    } catch (error) {
      logger.warn("Google Flow sign-in hand-over failed.", { error: toLogValue(error) });
      await this.#endSignIn(signIn);
      this.#state = "error";
      this.#error = sourceText("error.connector.googleFlowNotAccepted");
    } finally {
      this.#checked = true;
      await this.#deps.cli.removeRunDir(runDir);
    }
  }

  async #endSignIn(only?: SignIn): Promise<void> {
    const signIn = this.#signIn;
    if (!signIn || (only && only !== signIn)) return;
    signIn.stopped = true;
    if (signIn.timer) clearTimeout(signIn.timer);
    this.#signIn = null;
    if (this.#state === "signing-in" || this.#state === "saving") this.#state = "checking";
    // Closing the page clears its private session: the cookies stay only in gflow's profile.
    await runCauseEffect(this.#deps.browser.close(signIn.tabId)).catch(() => undefined);
  }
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
