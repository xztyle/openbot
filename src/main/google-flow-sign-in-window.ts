// The Google Flow sign-in window: gflow's own Chrome on the host's private display, which the owner
// sees and uses through Atelier's live view (`resources/google-flow/google-flow-session.py signin`).

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import type { BrowserScreencastFrame, BrowserViewportInput } from "../backend/browser-cdp";
import { buttonMask, namedKey, SHIFT_MODIFIER } from "../backend/browser-cdp-input";

const logger = createOpenBotLogger("google-flow-connector");

/** The result of a sign-in that ended with a check of the profile. */
export interface GoogleFlowSignInResult {
  outcome: string;
  authenticated: boolean;
  email: string | null;
}

/** The CDP input commands the window takes, and their fields (Chrome DevTools Protocol, `Input`). */
type InputMethod = "Input.insertText" | "Input.dispatchKeyEvent" | "Input.dispatchMouseEvent";
interface InputParams {
  type?: string;
  text?: string;
  unmodifiedText?: string;
  key?: string;
  code?: string;
  keyCode?: number;
  windowsVirtualKeyCode?: number;
  nativeVirtualKeyCode?: number;
  modifiers?: number;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  button?: string;
  buttons?: number;
  clickCount?: number;
}

interface View {
  onFrame: (frame: BrowserScreencastFrame) => void;
  onEnded?: ((reason: string) => void) | undefined;
}

/**
 * One sign-in: the Chrome process of gflow's profile, the frames of its page and the owner's input.
 * `tabId` names it to the live view, as a tab of the host's browser is named; the live view routes it
 * here (`host-service.ts`). `ready` fires when Google and Flow are signed in; `close` then closes
 * Chrome, which writes its cookies, and answers gflow's own check of the profile.
 */
export class GoogleFlowSignInWindow {
  readonly tabId: string;
  readonly #process: ChildProcessWithoutNullStreams;
  #view: View | null = null;
  #sequence = 0;
  #button: "left" | "middle" | "right" | null = null;
  #closed: Promise<GoogleFlowSignInResult | null>;
  #ended = false;

  /** `kind` names the window to the live view: Flow's own sign-in, or another Google page (`page`). */
  constructor(
    process: ChildProcessWithoutNullStreams,
    onReady: () => void,
    kind: "google-flow" | "google-page" = "google-flow",
  ) {
    this.tabId = `${kind}-sign-in-${randomUUID()}`;
    this.#process = process;
    let resolveClosed: (result: GoogleFlowSignInResult | null) => void = () => undefined;
    this.#closed = new Promise((resolve) => {
      resolveClosed = resolve;
    });
    let result: GoogleFlowSignInResult | null = null;
    const lines = createInterface({ input: process.stdout });
    lines.on("line", (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isDynamicRecord(message)) return;
      if (message.type === "frame" && isString(message.data) && isNumber(message.width) && isNumber(message.height)) {
        const view = this.#view;
        if (!view || message.width <= 0 || message.height <= 0) return;
        this.#sequence += 1;
        view.onFrame({
          sequence: this.#sequence,
          width: message.width,
          height: message.height,
          image: new Uint8Array(Buffer.from(message.data, "base64")),
        });
        return;
      }
      if (message.type === "ready") {
        onReady();
        return;
      }
      if (message.type === "closed")
        result = {
          outcome: isString(message.outcome) ? message.outcome : "error",
          authenticated: message.authenticated === true,
          email: isString(message.email) && message.email.length <= 320 ? message.email : null,
        };
    });
    // Only the names of gflow's log events would be safe; the window's own text is not kept.
    process.stderr.resume();
    process.on("error", () => undefined);
    process.on("close", (code) => {
      this.#ended = true;
      this.#view?.onEnded?.("The sign-in window closed.");
      this.#view = null;
      if (code !== 0 && result === null) logger.warn("The Google Flow sign-in window ended.", { code });
      resolveClosed(result);
    });
  }

  get ended(): boolean {
    return this.#ended;
  }

  #send(message: unknown): void {
    if (this.#ended || this.#process.stdin.destroyed) return;
    this.#process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** The page of a `page` window (`google-flow-session.py page`): on stdin, never on the command line. */
  open(url: string): void {
    this.#send({ type: "open", url });
  }

  /** Starts the frames at the size of the owner's view. A new view replaces the old one. */
  startView(
    onFrame: (frame: BrowserScreencastFrame) => void,
    onEnded: ((reason: string) => void) | undefined,
    viewport: { width: number; height: number } | undefined,
  ): () => void {
    const view: View = { onFrame, onEnded };
    this.#view = view;
    this.#send({
      type: "view",
      width: Math.round(viewport?.width ?? 1280),
      height: Math.round(viewport?.height ?? 800),
    });
    return () => {
      if (this.#view !== view) return;
      this.#view = null;
      this.#send({ type: "stop" });
    };
  }

  /** The owner's pointer and keys, in the page's CSS pixels, as the host's browser dispatches them. */
  input(input: BrowserViewportInput): void {
    const cdp = (method: InputMethod, params: InputParams) => this.#send({ type: "cdp", method, params });
    if (input.type === "paste") {
      cdp("Input.insertText", { text: input.text });
      return;
    }
    if (input.type === "cut") return;
    if (input.type === "key") {
      const modifiers = input.modifiers;
      if (input.action === "char") {
        cdp("Input.dispatchKeyEvent", { type: "char", modifiers, text: input.text });
        return;
      }
      const { text, ...codes } = namedKey(input.key);
      const character = input.action === "down" && (modifiers & ~SHIFT_MODIFIER) === 0 ? text : undefined;
      cdp("Input.dispatchKeyEvent", {
        type: input.action === "up" ? "keyUp" : character === undefined ? "rawKeyDown" : "keyDown",
        modifiers,
        key: input.key,
        code: input.code,
        ...codes,
        ...(character === undefined ? {} : { text: character, unmodifiedText: character }),
      });
      return;
    }
    const { x, y, modifiers } = input;
    if (input.action === "wheel") {
      cdp("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: input.deltaX,
        deltaY: input.deltaY,
        modifiers,
      });
      return;
    }
    const held = this.#button;
    if (input.action === "down") this.#button = input.button;
    if (input.action === "up") this.#button = null;
    cdp("Input.dispatchMouseEvent", {
      type: input.action === "move" ? "mouseMoved" : input.action === "down" ? "mousePressed" : "mouseReleased",
      x,
      y,
      button: input.action === "move" ? (held ?? "none") : input.button,
      buttons:
        input.action === "down" ? buttonMask(input.button) : input.action === "move" && held ? buttonMask(held) : 0,
      clickCount: input.action === "move" ? 0 : input.clickCount,
      modifiers,
    });
  }

  /** Closes Chrome, which writes its cookies to the profile, and answers gflow's check of it. */
  async close(): Promise<GoogleFlowSignInResult | null> {
    this.#send({ type: "close" });
    return await this.#closed;
  }

  /** Stops the sign-in with no check. */
  async cancel(): Promise<void> {
    if (!this.#ended) this.#process.stdin.end();
    const killer = setTimeout(() => this.#process.kill("SIGKILL"), 20_000);
    await this.#closed;
    clearTimeout(killer);
  }
}
