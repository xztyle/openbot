// Google sign-in pages of this host's provider CLIs in real Chrome, which the owner uses through the
// live view (`google-flow-session.py page`): Google refuses its sign-in in Atelier's own browser.

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, registerSecretValue } from "@openbot/logging";
import { Effect } from "effect";
import type { BrowserScreencastFrame, BrowserViewportInput } from "../backend/browser-cdp";
import { BrowserOperationError } from "../backend/browser-effects";
import type { GoogleFlowCli } from "../backend/google-flow/google-flow-cli";
import { GoogleFlowSignInWindow } from "./google-flow-sign-in-window";
import type { SignInPageBrowser } from "./host-sign-in-pages";

const logger = createOpenBotLogger("google-sign-in-windows");

/** Only Google's own OAuth page opens in Chrome. Any other page stays in this host's browser. */
export function isGoogleSignInPage(url: string): boolean {
  const parsed = URL.parse(url);
  return (
    parsed !== null &&
    parsed.protocol === "https:" &&
    parsed.hostname === "accounts.google.com" &&
    !parsed.username &&
    !parsed.password
  );
}

export interface GoogleSignInWindowsDependencies {
  /** gflow's environment: its Python with Playwright, Chrome and the private display. */
  cli: Pick<GoogleFlowCli, "available" | "spawnPython" | "root">;
  /** `resources/google-flow/google-flow-session.py`. */
  sessionScript: string;
}

interface OpenWindow {
  window: GoogleFlowSignInWindow;
  profile: string;
}

/**
 * Google refuses its sign-in in an embedded browser, and Atelier's browser is one: the owner who
 * signed Gemini in from the web or the phone met Google's refusal page. So a Google sign-in page that
 * a provider CLI prints opens in gflow's real Chrome on the host's private display, on a new empty
 * profile, as Google Flow's own sign-in does. The owner signs in through the live view, which takes
 * clicks and typing on every client. Google sends Chrome back to the CLI's loopback listener on this
 * host, so the CLI gets the grant and keeps the token where it keeps it; Chrome keeps nothing: its
 * profile is removed when the window closes.
 */
export class GoogleSignInWindows {
  readonly #deps: GoogleSignInWindowsDependencies;
  readonly #windows = new Map<string, OpenWindow>();

  constructor(dependencies: GoogleSignInWindowsDependencies) {
    this.#deps = dependencies;
  }

  /** Whether Chrome can open a page here: gflow and its Chrome are in this host's image. */
  available(): boolean {
    return this.#deps.cli.available();
  }

  readonly openPrivate = Effect.fn("GoogleSignInWindows.openPrivate")(function* (
    this: GoogleSignInWindows,
    url: string,
  ) {
    if (!isGoogleSignInPage(url))
      return yield* new BrowserOperationError({
        cause: new Error(sourceText("error.provider.geminiBrowserUnavailable")),
      });
    registerSecretValue(url);
    const profile = join(this.#deps.cli.root, "sign-in-pages", randomUUID());
    const child = yield* Effect.tryPromise({
      try: () => this.#deps.cli.spawnPython(this.#deps.sessionScript, ["page", profile]),
      catch: (cause) => new BrowserOperationError({ cause }),
    });
    const window = new GoogleFlowSignInWindow(child, () => undefined, "google-page");
    window.open(url);
    this.#windows.set(window.tabId, { window, profile });
    child.once("close", () => {
      void this.#forget(window.tabId);
    });
    logger.info("A Google sign-in page opened in Chrome.", {});
    return { id: window.tabId };
  }).bind(this);

  /** Whether `tabId` is a window that this opened and has not forgotten. */
  has(tabId: string): boolean {
    return this.#windows.has(tabId);
  }

  /** The window, while Chrome shows it. Chrome keeps a popup in the same window, so the id stays. */
  privateTab(tabId: string): string | null {
    const open = this.#windows.get(tabId);
    return open && !open.window.ended ? tabId : null;
  }

  readonly close = Effect.fn("GoogleSignInWindows.close")(function* (this: GoogleSignInWindows, tabId: string) {
    const open = this.#windows.get(tabId);
    if (!open) return;
    yield* Effect.promise(() => open.window.cancel());
    yield* Effect.promise(() => this.#forget(tabId));
  }).bind(this);

  /** Closes every window, at shutdown. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.#windows.values()].map((open) => open.window.cancel()));
    await Promise.all([...this.#windows.keys()].map((tabId) => this.#forget(tabId)));
  }

  async #forget(tabId: string): Promise<void> {
    const open = this.#windows.get(tabId);
    if (!open) return;
    if (!open.window.ended) return;
    this.#windows.delete(tabId);
    await rm(open.profile, { recursive: true, force: true }).catch(() => undefined);
  }

  /** The live view of a window, which the host's view gateway routes here by its id. */
  ownsView(tabId: string): boolean {
    return this.privateTab(tabId) !== null;
  }

  readonly startView = (
    tabId: string,
    onFrame: (frame: BrowserScreencastFrame) => void,
    onEnded?: (reason: string) => void,
    options: { viewport?: { width: number; height: number } | undefined } = {},
  ) =>
    Effect.suspend(() => {
      const open = this.#windows.get(tabId);
      if (!open || open.window.ended)
        return Effect.fail(
          new BrowserOperationError({
            cause: new Error(sourceText("error.provider.hostSignInEnded", { provider: "Google" })),
          }),
        );
      const stop = open.window.startView(onFrame, onEnded, options.viewport);
      return Effect.succeed(() => Effect.sync(stop));
    });

  readonly dispatchViewInput = (tabId: string, input: BrowserViewportInput) =>
    Effect.sync(() => {
      this.#windows.get(tabId)?.window.input(input);
    });
}

/**
 * The sign-in page browser of this host for provider CLIs: Google's page in Chrome when this host
 * has it, every other page (and Google's, when it has no Chrome) in this host's own browser.
 */
export function googlePagesInChrome(browser: SignInPageBrowser, windows: GoogleSignInWindows): SignInPageBrowser {
  return {
    openPrivate: (url) =>
      windows.available() && isGoogleSignInPage(url) ? windows.openPrivate(url) : browser.openPrivate(url),
    privateTab: (tabId) => (windows.has(tabId) ? windows.privateTab(tabId) : browser.privateTab(tabId)),
    close: (tabId) => (windows.has(tabId) ? windows.close(tabId) : browser.close(tabId)),
  };
}
