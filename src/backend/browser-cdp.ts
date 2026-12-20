import { stat } from "node:fs/promises";
import type {
  BrowserActionHistoryEntry,
  BrowserDiagnosticEntry,
  BrowserEnvironment,
  BrowserJsonValue,
  BrowserSnapshot,
  BrowserTarget,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { Deferred, Effect, Exit, Fiber, Result, Scope } from "effect";
import type { NativeImage, WebContents } from "electron";
import {
  BROWSER_CARD_FIELDS,
  type BrowserCardField,
  type BrowserCardFieldDescription,
  type BrowserCardFillResult,
  type BrowserCardTargets,
  CARD_FIELD_CHECK_FUNCTION,
  CARD_FIELD_DESCRIPTION_FUNCTION,
  CARD_FIELD_FINGERPRINT_FUNCTION,
  CARD_FIELD_SELECT_FUNCTION,
  CARD_SELECT_OPTION_FUNCTION,
  cardFieldAccepts,
  cardFieldText,
  parseCardFieldDescription,
} from "./browser-card-fill";
import {
  buttonMask,
  dispatchMouseClick,
  dispatchShortcut,
  dispatchTextKey,
  modifierMask,
  namedKey,
  SHIFT_MODIFIER,
} from "./browser-cdp-input";
import {
  boundSerializedSnapshot,
  CardValueScrub,
  collectBoundedSnapshot,
  collectFocus,
  cssObjectMatch,
  fallbackRole,
  MAX_SNAPSHOT_SCANNED_NODES,
  pageContainsText,
  type SemanticMatch,
  type SnapshotTarget,
  semanticAxMatches,
  type TargetRecord,
  visibleTextObjectMatches,
} from "./browser-cdp-snapshot";
import {
  assertBeforeDeadline,
  automationContextId,
  axValue,
  type CdpResult,
  clamp,
  exceptionDescription,
  frameAutomationContextId,
  isFiniteNumber,
  isRecord,
  isSessionGone,
  numberValue,
  recordValue,
  type SendCommand,
  skipGoneFrame,
  stringValue,
} from "./browser-cdp-values";
import { type ChallengeWidget, readChallengeWidget } from "./browser-challenge";
import { type BrowserOperationError, browserCall, browserFailure, browserSync } from "./browser-effects";
import {
  type BrowserFillFieldsProgress,
  type BrowserPreparedField,
  FILL_FIELD_STATE_FUNCTION,
  fillFieldsFailure,
  fillPreparedFields,
} from "./browser-fill-fields";
import { describeBrowserTarget, stopLoadingAndWait, waitForLoading } from "./browser-navigation";
import { BrowserPageRequests } from "./browser-page-requests";
import { allowedFrames, framePasswordNodes } from "./browser-password-frames";
import { createFramePacer } from "./browser-screencast-pacing";
import { BROWSER_SCOPE_HINT, BROWSER_VALUE_NOT_JSON, BROWSER_VALUE_TOO_LARGE } from "./model-text-limit";
import type { VaultCardSecret } from "./vault-items";

const ACTION_TIMEOUT_MS = 10_000;
const WAIT_TIMEOUT_MS = 30_000;
const MAX_RESULT_BYTES = 64 * 1024;
const DOCUMENT_ID_PROPERTY = "__openbot_browser_document_id__";
const MAX_SNAPSHOT_FRAMES = 12;
const DOM_QUIET_MS = 150;
const REQUEST_QUIET_MS = 100;
const REQUEST_BUSY_MS = 800;
const REQUEST_POLL_MS = 25;

type ActionDispatch = () => void;

export interface SnapshotReadResult {
  snapshot: BrowserSnapshot;
  recommendImage: boolean;
  imageReason: string;
}

export interface BrowserUploadAssignment {
  inputId: string;
  documentId: string;
}

export interface SnapshotContext {
  tabId: string;
  revision: number;
  environment: BrowserEnvironment;
  diagnostics: BrowserDiagnosticEntry[];
  actions: BrowserActionHistoryEntry[];
}

/**
 * How many times in a row a live view's screencast starts again after a lease fails before it ends.
 * A lease fails when an agent operation that missed its deadline detaches the debugger under it.
 */
const SCREENCAST_RESTARTS = 5;
const SCREENCAST_RESTART_DELAY_MS = 200;

export interface BrowserScreencastOptions {
  quality: number;
  maxWidth: number;
  maxHeight: number;
  /**
   * The page size, in CSS pixels, that the viewer asks the page to keep while it watches. A tab that
   * fills the panel otherwise changes size with the host's window. A tab with a size of its own
   * keeps that size.
   */
  viewport?: { width: number; height: number };
}

export interface BrowserScreencastFrame {
  sequence: number;
  width: number;
  height: number;
  image: Uint8Array;
}

/** Pointer and key input in the page's own CSS pixels. */
export type BrowserViewportInput =
  | {
      type: "pointer";
      action: "move" | "down" | "up" | "wheel";
      x: number;
      y: number;
      button: "left" | "middle" | "right";
      clickCount: number;
      deltaX: number;
      deltaY: number;
      modifiers: number;
    }
  | { type: "key"; action: "down" | "up" | "char"; key: string; code: string; text: string; modifiers: number }
  | { type: "paste"; text: string }
  | { type: "cut"; text: string };

/**
 * The focused element and its document, past open shadow roots and into frames of the page's own
 * origin. A frame of another origin is closed to the automation world, so focus there stops at the
 * frame. An element in a frame belongs to that frame's realm, so it is known by its tag, not by
 * `instanceof`. A field's selection is not part of `getSelection()`, and a password field gives
 * nothing, as it does for a user's copy.
 */
const FOCUSED_SELECTION = `
  let doc = document;
  let active = doc.activeElement;
  for (;;) {
    if (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    else if (active?.tagName === "IFRAME" && active.contentDocument?.activeElement) {
      doc = active.contentDocument;
      active = doc.activeElement;
    } else break;
  }
  const isField = active?.tagName === "TEXTAREA" || active?.tagName === "INPUT";
  const selected = () => {
    if (active?.tagName === "INPUT" && active.type === "password") return "";
    if (isField) {
      const start = active.selectionStart;
      const end = active.selectionEnd;
      return typeof start === "number" && typeof end === "number" ? active.value.slice(start, end) : "";
    }
    const root = active?.getRootNode() ?? doc;
    const selection = typeof root.getSelection === "function" ? root.getSelection() : doc.getSelection();
    return selection?.toString() ?? "";
  };`;

/**
 * The frame element that holds focus when this world cannot look inside it, or null when the focus
 * is in reach. A same-origin frame is walked into by `FOCUSED_SELECTION` itself.
 */
const FOCUSED_FRAME_SCRIPT = `(() => {${FOCUSED_SELECTION}
  return active?.tagName === "IFRAME" || active?.tagName === "FRAME" ? active : null;
})()`;

/** Frames inside frames. Past this the focus is treated as in the last frame reached. */
const MAX_FOCUSED_FRAME_DEPTH = 8;

/**
 * The page's selection, read in the automation world so the page's own scripts cannot answer for it.
 * A selection longer than `max` answers null. An `email` or `number` input has no selection to read.
 */
const SELECTION_TEXT_SCRIPT = `(max) => {${FOCUSED_SELECTION}
  const text = selected();
  return text.length > max ? null : text;
}`;

/**
 * The second half of a cut, once its text is on the member's clipboard. It deletes only the same
 * selection, and only where the user could have typed over it: a selection that changed meanwhile
 * is not the text the member has.
 */
const CUT_SCRIPT = `(expected) => {${FOCUSED_SELECTION}
  const editable = isField ? !active.readOnly && !active.disabled : active?.isContentEditable === true;
  if (!editable || selected() !== expected) return false;
  return doc.execCommand("delete");
}`;

/**
 * A paste event on the focused element, carrying the member's text, as a real paste fires one. A page
 * that handles it - an editor that formats the text, a code form split over several fields - cancels
 * it, and the text is inserted only when nothing did.
 */
const PASTE_EVENT_SCRIPT = `(text) => {${FOCUSED_SELECTION}
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true });
  return (active ?? doc.body).dispatchEvent(event);
}`;

/** The letter of a shortcut. On a layout whose letters are not Latin, it is the key's place. */
function shortcutLetter(key: string, code: string): string {
  if (/^[a-z]$/iu.test(key)) return key.toLowerCase();
  return /^Key[A-Z]$/u.test(code) ? code.slice(3).toLowerCase() : "";
}

/** The text a secret shows in: a field's value, or the rendered text of any other element. */
const PAGE_SECRET_TEXT_FUNCTION = `function() {
  if (!this.isConnected) return null;
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) return this.value;
  return this.innerText ?? this.textContent ?? '';
}`;

/**
 * The confirm field of a sign-up form, for the password field the agent named: the one other
 * password field of its form (or of its document, with no form) that a label, a name or the
 * autocomplete of both says is the same new password typed again. Google's form has "Password" and
 * "Confirm"; other sites say "Repeat", "Again", "Re-enter" or "Verify". Null when there is none, or
 * when it is not clear which field it is.
 */
const CONFIRM_PASSWORD_SCRIPT = `function() {
  const scope = this.form ?? this.getRootNode();
  const others = [...scope.querySelectorAll('input[type="password"]')].filter((field) => field !== this && !field.disabled && !field.readOnly && field.getClientRects().length > 0);
  if (others.length !== 1) return null;
  const other = others[0];
  const words = /confirm|repeat|again|re-?type|re-?enter|verif|retype|confirmar|repetir|repita|vuelve|wiederhol|bestätig|confirmer|ripeti|conferma|повтор|確認|확인|确认|tekrar|powtórz/i;
  const text = (field) => [field.name, field.id, field.placeholder, field.getAttribute('aria-label'), field.getAttribute('autocomplete'), ...[...(field.labels ?? [])].map((label) => label.textContent), ...(field.getAttribute('aria-labelledby') ?? '').split(/\\s+/).map((id) => id && field.ownerDocument.getElementById(id)?.textContent)].filter(Boolean).join(' ');
  const newPassword = (field) => (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\\s+/).includes('new-password');
  if (words.test(text(other)) || words.test(text(this)) || (newPassword(this) && newPassword(other))) return other;
  return null;
}`;

/**
 * The password field of a sign-up or sign-in step, found without a target: visible, enabled password
 * fields of the page, of open shadow roots and of frames of the same site. One group of fields (a form,
 * or a document or shadow root with no form) is chosen: one with two or more fields (a password and its
 * confirm field), else the first with `autocomplete="new-password"`, else the first. Returns the fields
 * (the last two of a larger group) each followed by the frame element that holds it, or null.
 */
const DETECT_PASSWORD_FIELDS_SCRIPT = `(function() {
  const found = [];
  const visible = (field) => {
    if (field.getClientRects().length === 0) return false;
    const style = field.ownerDocument.defaultView?.getComputedStyle(field);
    return !style || (style.visibility !== 'hidden' && style.display !== 'none');
  };
  let budget = 20000;
  const collect = (root, depth) => {
    for (const field of root.querySelectorAll('input[type="password"]')) {
      if (!field.disabled && !field.readOnly && visible(field)) found.push(field);
    }
    for (const element of root.querySelectorAll('*')) {
      if (--budget < 0) return;
      if (element.shadowRoot) collect(element.shadowRoot, depth);
      if (depth < 4 && (element.localName === 'iframe' || element.localName === 'frame')) {
        try { if (element.contentDocument) collect(element.contentDocument, depth + 1); } catch (error) {}
      }
    }
  };
  collect(document, 0);
  if (found.length === 0) return null;
  const groups = new Map();
  for (const field of found) {
    const key = field.form ?? field.getRootNode();
    groups.set(key, [...(groups.get(key) ?? []), field]);
  }
  const all = [...groups.values()];
  const newPassword = (field) => (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\\s+/).includes('new-password');
  const group = all.find((fields) => fields.length >= 2) ?? all.find((fields) => fields.some(newPassword)) ?? all[0];
  const chosen = group.slice(-2);
  return chosen.flatMap((field) => [field, field.ownerDocument.defaultView?.frameElement ?? null]);
})()`;

/** Ctrl or Meta: either one is the command modifier, whichever system the client runs. */
const COMMAND_MODIFIERS = 2 | 4;

/** A part of the viewport in CSS pixels, for a close look at a small widget such as a CAPTCHA grid. */
export interface BrowserScreenshotRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How long a password step with no field yet is waited for: the page may still draw it. */
const PASSWORD_FIELD_WAIT_MS = 3_500;
const PASSWORD_FIELD_POLL_MS = 300;
const NO_PASSWORD_FIELD_MESSAGE =
  "No visible password field on this page (checked the page, frames of this site and open shadow roots). If the page first asks for an email or username, fill it and press its Continue button, then call submit_secret again once the password field shows. If the sign-up form opens only after a click, click it first. A field in a frame of the same site (such as login.example.com inside www.example.com) is found too; a field in a frame from another site is never typed into: navigate this tab to that frame's own address. Take a fresh snapshot to see the page.";

export class BrowserCdpEngine {
  readonly #contents: WebContents;
  /**
   * The button a live view holds down. Chromium ends a drag at a move that names no button, so a
   * move between a press and a release names this one.
   */
  #viewButton: "left" | "middle" | "right" | null = null;
  #targets = new Map<string, TargetRecord>();
  #lastSnapshot: BrowserSnapshot | null = null;
  #environment: BrowserEnvironment | null = null;
  /** The page sizes of the open views that asked for one. The newest one applies. */
  readonly #viewViewports: Array<{ width: number; height: number }> = [];
  #navigationGeneration = 0;
  #documentGeneration = 0;
  #readyDocument = -1;
  #committedDocument = 0;
  readonly #cardScrub = new CardValueScrub();
  readonly #pageRequests: BrowserPageRequests;

  readonly prepareSecret = Effect.fn("BrowserCdp.prepareSecret")(function* (
    this: BrowserCdpEngine,
    targets: BrowserTarget[],
    origin: string,
    submission: "on_input" | "enter" | "click",
    submitTarget?: BrowserTarget,
    /**
     * A password goes whole into every field: the password and its confirm field on a sign-up form.
     * With one field named, the confirm field of its form is added. Without this, several fields
     * take one digit each.
     */
    password = false,
  ): Effect.fn.Return<
    {
      enter: (secret: string) => Effect.Effect<void, BrowserOperationError>;
      clear: (secret: string) => Effect.Effect<boolean, BrowserOperationError>;
      /**
       * Which secret the fields are built for, so a fill that no user approves goes only there: every
       * field is a password field, or every field asks for a one-time code, and no native submission of
       * them or of the submit button is GET. A code field has `autocomplete="one-time-code"`, or is a
       * text, tel or number input with a code word (otp, totp, authentication code, verification code)
       * in its id, name, aria-label, placeholder, title or label, as older Keycloak, Okta and other
       * sign-in pages have; a field named only "code" or "passcode" counts when the visible text of its
       * form names an authenticator app and no email or SMS. A name with backup, recovery, mail, phone,
       * sms, or a promo, address or card word is not one (upstream 49ba8db56, 569260c9b). A GET
       * submission would put the value in a URL. The fingerprint check of `enter` keeps this true until
       * the fill; the label text is read here only.
       */
      fields: {
        password: boolean;
        oneTimeCode: boolean;
        /** Every field is a password field and the only problem is a form that may send by GET to this site. */
        passwordViaGet: boolean;
        /** Why the fields do not fit a password, for the agent, or null. */
        problem: string | null;
      };
    },
    BrowserOperationError
  > {
    const generation = this.#navigationGeneration;
    // A submitter that overrides the form to GET is part of it, so a page cannot add one while the
    // vault read waits.
    const fingerprintFields = `[this.localName, this.type, this.id, this.name, this.getAttribute('autocomplete'), this.getAttribute('aria-label'), this.form?.action, this.form?.method, [...(this.form?.elements ?? [])].some((element) => element.hasAttribute('formmethod') && element.getAttribute('formmethod').trim().toLowerCase() !== 'post')]`;
    const fingerprint = `function() { return JSON.stringify(${fingerprintFields}); }`;
    const nodes = yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const inputs: Array<{ backendNodeId: number; sessionId?: string | undefined; frameId?: string | undefined }> =
          [];
        // The origins that may hold the value: the page's own, and those of its frames on the same site
        // (login.example.com inside www.example.com). A frame of any other site is never typed into.
        const origins = [...new Set([origin, ...(yield* this.#sameSiteFrameOrigins(send, origin)).values()])];
        if (targets.length === 0) {
          // No target: find the password field and its confirm field, waiting a moment for a step that is still drawing.
          const until = Date.now() + PASSWORD_FIELD_WAIT_MS;
          for (;;) {
            inputs.push(...(yield* this.#detectPasswordFields(send, origin)));
            if (inputs.length > 0 || Date.now() >= until) break;
            yield* Effect.sleep(PASSWORD_FIELD_POLL_MS);
          }
          if (inputs.length === 0) return yield* browserFailure(new Error(NO_PASSWORD_FIELD_MESSAGE));
        }
        for (const target of targets) inputs.push(yield* this.#resolveElementEffect(send, target, Date.now() + 10_000));
        const named = inputs[0];
        if (password && targets.length === 1 && named && !named.sessionId) {
          const confirm = yield* this.#confirmPasswordField(send, named.backendNodeId);
          if (confirm !== null) inputs.push({ backendNodeId: confirm });
        }
        const button:
          | { backendNodeId: number; sessionId?: string | undefined; frameId?: string | undefined }
          | undefined = submitTarget
          ? yield* this.#resolveElementEffect(send, submitTarget, Date.now() + 10_000)
          : undefined;
        const callOn = (
          node: { backendNodeId: number; frameId?: string | undefined },
          declaration: string,
          args: unknown[],
        ) => this.#callOnNode(send, node.backendNodeId, declaration, args, undefined, node.frameId);
        for (const node of [...inputs, ...(button ? [button] : [])]) {
          if (node.sessionId)
            return yield* browserFailure(
              new Error(
                "That field is in a frame from another site, which Atelier cannot type into. Navigate this tab to the frame's own address (its src) and call submit_secret again.",
              ),
            );
          const valid = yield* callOn(
            node,
            `function(origins, input) { return this.isConnected && this.ownerDocument.defaultView !== null && origins.includes(this.ownerDocument.location.origin) && (!input || (this.localName === 'input' && !this.disabled && !this.readOnly && ['password','text','tel','number'].includes(this.type))); }`,
            [origins, inputs.includes(node)],
          ).pipe(
            Effect.catch(() =>
              browserFailure(
                new Error(
                  "The field or button is gone or in a frame from another site. Take a fresh snapshot (or leave targets out for a password) and call submit_secret again.",
                ),
              ),
            ),
          );
          if (valid !== true)
            return yield* browserFailure(
              new Error(
                inputs.includes(node)
                  ? "That target is not an enabled text or password field of this page, or it is in a frame from another site. Take a fresh snapshot, or leave targets out and Atelier finds the password field."
                  : "The submit target is not on this page's own site. Take a fresh snapshot, or leave submitTarget out to press Enter.",
              ),
            );
        }
        if (new Set(inputs.map((node) => node.backendNodeId)).size !== inputs.length)
          return yield* browserFailure(new Error("Authentication fields must be distinct."));
        const fingerprints: string[] = [];
        for (const node of [...inputs, ...(button ? [button] : [])]) {
          const value = yield* callOn(node, fingerprint, []);
          if (!isString(value)) return yield* browserFailure(new Error("Authentication target is unavailable."));
          fingerprints.push(value);
        }
        // A native submission that could send the value in a URL: a form whose effective method is not
        // POST (a form with no method is GET), or a submitter in it that overrides to GET. A field with
        // no form is sent only by the page's own script.
        const fields: { password: boolean; oneTimeCode: boolean; passwordViaGet: boolean; problem: string | null } = {
          password: inputs.length > 0,
          oneTimeCode: inputs.length > 0,
          passwordViaGet: inputs.length > 0,
          problem: null,
        };
        for (const node of inputs) {
          const kind = yield* callOn(
            node,
            `function() {
              const form = this.form;
              const overrides = (element) => element.hasAttribute('formmethod') && element.getAttribute('formmethod').trim().toLowerCase() !== 'post';
              const posts = !form || (form.method === 'post' && ![...form.elements].some(overrides));
              // A GET form that stays on this site: its script usually takes over (most sign-up forms have no method at all).
              let sameSite = false;
              try { sameSite = !form || (new URL(form.action, this.ownerDocument.baseURI).origin === this.ownerDocument.location.origin && ![...form.elements].some((element) => element.hasAttribute('formaction') && new URL(element.getAttribute('formaction'), this.ownerDocument.baseURI).origin !== this.ownerDocument.location.origin)); } catch (error) {}
              const words = (text) => text.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
              const labelledBy = (this.getAttribute('aria-labelledby') ?? '').split(/\\s+/).map((id) => (id && this.getRootNode().getElementById?.(id)?.textContent) || '');
              const named = words([this.id, this.name, this.getAttribute('aria-label') ?? '', this.getAttribute('placeholder') ?? '', this.title, ...[...(this.labels ?? [])].map((label) => label.textContent ?? ''), ...labelledBy].join(' '));
              const codeWord = /totp|\\b(?:otp|2fa|mfa)+(?:code|token|pin)?\\b|\\bauthenticator\\b|\\bauthentication ?(?:app|code)\\b|\\bone ?time ?(?:code|password|passcode|pin)\\b|\\bverification ?code\\b|\\btwo ?(?:factor|step)\\b|\\bmulti ?factor\\b/;
              const authenticatorForm = () => { const text = words(this.form?.innerText ?? ''); return /\\bauthenticator\\b|\\bauthentication ?app\\b|\\btotp\\b/.test(text) && !/\\be ?mail(?:ed)?\\b|\\bsms\\b|\\btext (?:message|messaged)\\b|\\btexted\\b/.test(text); };
              const oneTimeCode = (this.getAttribute('autocomplete') ?? '').toLowerCase().split(/\\s+/).includes('one-time-code') || (['text', 'tel', 'number'].includes(this.type) && (codeWord.test(named) || (/\\b(?:pass)?code\\b/.test(named) && authenticatorForm())) && !/backup|recovery|mail|phone|sms|name|label|promo|coupon|voucher|discount|gift|invite|referral|zip|postal|country|card|cvc|cvv|csc/.test(named));
              return { password: this.type === 'password', oneTimeCode, posts, sameSite, type: this.type };
            }`,
            [],
          );
          const record = isDynamicRecord(kind) ? kind : {};
          const posts = record.posts === true;
          const getKeepsSite = posts || record.sameSite === true;
          if (record.password !== true && fields.problem === null)
            fields.problem = `The target is an input of type ${isString(record.type) ? record.type : "unknown"}, not a password field. Leave targets out and Atelier finds the password field itself.`;
          if (!getKeepsSite && fields.problem === null)
            fields.problem =
              "That password field is in a form that sends its fields to another site, so Atelier will not type into it. Check that this is the sign-up or sign-in page of the site itself.";
          fields.password &&= record.password === true && posts;
          fields.oneTimeCode &&= record.oneTimeCode === true && posts;
          fields.passwordViaGet &&= record.password === true && getKeepsSite;
        }
        if (button) {
          const posts = yield* callOn(
            button,
            `function() {
              if (!this.form) return true;
              if (this.hasAttribute('formmethod')) return this.getAttribute('formmethod').trim().toLowerCase() === 'post';
              return this.form.method === 'post';
            }`,
            [],
          );
          if (posts !== true) fields.password = fields.oneTimeCode = false;
        }
        if (fields.password || fields.passwordViaGet) fields.problem = null;
        return { inputs, button, fingerprints, fields, origins };
      }),
    );
    if (generation !== this.#navigationGeneration)
      return yield* browserFailure(new Error("Authentication page changed."));
    const enter = (secret: string) =>
      Effect.gen({ self: this }, function* () {
        yield* Effect.gen({ self: this }, function* () {
          yield* this.#leaseEffect((send) =>
            Effect.gen({ self: this }, function* () {
              if (generation !== this.#navigationGeneration)
                return yield* browserFailure(new Error("Authentication page changed."));
              for (const [index, node] of [...nodes.inputs, ...(nodes.button ? [nodes.button] : [])].entries()) {
                const frameId = node.frameId;
                if (
                  (yield* this.#callOnNode(send, node.backendNodeId, fingerprint, [], undefined, frameId)) !==
                  nodes.fingerprints[index]
                )
                  return yield* browserFailure(new Error("Authentication target changed."));
                const valid = yield* this.#callOnNode(
                  send,
                  node.backendNodeId,
                  `function(origins, input) { return this.isConnected && origins.includes(this.ownerDocument.location?.origin) && (!input || (!this.disabled && !this.readOnly)); }`,
                  [nodes.origins, nodes.inputs.includes(node)],
                  undefined,
                  frameId,
                );
                if (valid !== true) return yield* browserFailure(new Error("Authentication target changed."));
              }
              for (const [index, node] of nodes.inputs.entries()) {
                if (generation !== this.#navigationGeneration)
                  return yield* browserFailure(new Error("Authentication page changed."));
                yield* send("DOM.focus", { backendNodeId: node.backendNodeId });
                yield* this.#callOnNode(
                  send,
                  node.backendNodeId,
                  `function(origins) {
                if (!this.isConnected || !origins.includes(this.ownerDocument.location?.origin) || this.disabled || this.readOnly) throw new Error('Authentication target changed.');
                this.select();
              }`,
                  [nodes.origins],
                  undefined,
                  node.frameId,
                );
                if (generation !== this.#navigationGeneration)
                  return yield* browserFailure(new Error("Authentication page changed."));
                // Native entry emits trusted input events across shadow roots, as regular browser typing
                // does. Synthetic value setters can leave component forms unaware of the filled field.
                yield* send("Input.insertText", {
                  text: password || nodes.inputs.length === 1 ? secret : secret[index],
                });
              }
              if (submission === "on_input" || generation !== this.#navigationGeneration) return;
              if (submission === "click" && nodes.button) {
                yield* this.#callOnNode(
                  send,
                  nodes.button.backendNodeId,
                  `function(origins, expected) {
                return new Promise((resolve, reject) => {
                  const finish = (error) => { observer.disconnect(); clearTimeout(timer); error ? reject(new Error(error)) : resolve(); };
                  const check = () => {
                    if (!this.isConnected || !origins.includes(this.ownerDocument.location?.origin) || JSON.stringify(${fingerprintFields}) !== expected) return finish('Authentication target changed.');
                    if (!this.disabled && this.getAttribute('aria-disabled') !== 'true') finish();
                  };
                  const observer = new MutationObserver(check);
                  const timer = setTimeout(() => finish('Authentication submit button is not ready.'), 2000);
                  observer.observe(this, { attributes: true });
                  observer.observe(this.getRootNode(), { childList: true, subtree: true });
                  check();
                });
              }`,
                  [nodes.origins, nodes.fingerprints.at(-1)],
                );
                const point = yield* this.#elementPointEffect(send, nodes.button.backendNodeId, true);
                if (generation !== this.#navigationGeneration)
                  return yield* browserFailure(new Error("Authentication page changed."));
                yield* dispatchMouseClick(send, point, "left", 1, 0);
              } else if (submission === "enter") {
                const last = nodes.inputs.at(-1);
                if (!last) return yield* browserFailure(new Error("Authentication target changed."));
                // An input handler can change the form after the fill; the click branch checks the same.
                if (
                  (yield* this.#callOnNode(send, last.backendNodeId, fingerprint, [], undefined, last.frameId)) !==
                  nodes.fingerprints[nodes.inputs.length - 1]
                )
                  return yield* browserFailure(new Error("Authentication target changed."));
                yield* send("DOM.focus", { backendNodeId: last.backendNodeId });
                yield* dispatchShortcut(send, "Enter");
              }
            }),
          );
        }).pipe(
          Effect.catch(() =>
            Effect.gen({ self: this }, function* () {
              return yield* browserFailure(
                new Error("Secure authentication could not be completed. Take over to check the page."),
              );
            }),
          ),
        );
      });
    /**
     * Empties the filled fields, attached or detached, and reports whether the document is now free
     * of the value: every field is empty and no title, URL, text, value or attribute contains it.
     */
    const clear = (secret: string) =>
      this.#leaseEffect((send) =>
        Effect.gen({ self: this }, function* () {
          for (const node of nodes.inputs) {
            const cleared = yield* this.#callOnNode(
              send,
              node.backendNodeId,
              `function() { this.value = ''; return this.value === ''; }`,
              [],
              undefined,
              node.frameId,
            ).pipe(Effect.catch(() => Effect.succeed(false)));
            if (cleared !== true) return false;
          }
          const executionContextId = yield* automationContextId(send);
          const scan = yield* send("Runtime.callFunctionOn", {
            executionContextId,
            functionDeclaration: SECRET_SCAN_FUNCTION,
            arguments: [{ value: secret }],
            returnByValue: true,
          });
          return !recordValue(scan.exceptionDetails) && recordValue(scan.result)?.value === false;
        }),
      ).pipe(Effect.catch(() => Effect.succeed(false)));
    return { enter, clear, fields: nodes.fields };
  });

  /**
   * Types a saved card into the fields that the agent named, in the main page or in an HTTPS payment
   * frame that runs in its own process. Each field is checked before any value goes in: attached, in
   * an HTTPS frame that `checkOrigin` allows, enabled, of a kind that takes the value, and for the
   * number and the code, not in a form that sends its fields in the page address. When `allowFill`
   * then refuses, nothing is typed and the result is empty; when it allows, it can prepare the tab
   * first. Each field is then filled with native input after its identity is checked again. Snapshots
   * hide the values from before the first one is typed.
   */
  readonly fillCard = Effect.fn("BrowserCdp.fillCard")(function* (
    this: BrowserCdpEngine,
    targets: BrowserCardTargets,
    card: VaultCardSecret,
    policy: {
      checkOrigin: (origin: string) => void;
      allowFill: () => Effect.Effect<boolean, BrowserOperationError>;
      onFill: () => void;
    },
    deadline: number,
  ): Effect.fn.Return<BrowserCardFillResult, BrowserOperationError> {
    const generation = this.#navigationGeneration;
    const unavailable = (field: BrowserCardField, reason: string) =>
      browserFailure(new Error(`The ${field} target ${reason}`));
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const fields: Array<{
          field: BrowserCardField;
          backendNodeId: number;
          sessionId?: string | undefined;
          description: BrowserCardFieldDescription;
          text: string;
          fingerprint: string;
        }> = [];
        const seen = new Set<string>();
        for (const field of BROWSER_CARD_FIELDS) {
          const target = targets[field];
          if (!target) continue;
          const node = yield* this.#resolveElementEffect(send, target, deadline);
          const key = `${node.sessionId ?? "main"}:${node.backendNodeId}`;
          if (seen.has(key)) return yield* browserFailure(new Error("Each card field needs its own target."));
          seen.add(key);
          const description = parseCardFieldDescription(
            yield* this.#callOnNode(send, node.backendNodeId, CARD_FIELD_DESCRIPTION_FUNCTION, [], node.sessionId),
          );
          if (!description?.connected)
            return yield* unavailable(field, "is unavailable here. Take a fresh snapshot, or use request_takeover.");
          if (!description.secure) return yield* unavailable(field, "is not in an HTTPS page. Use request_takeover.");
          yield* browserSync(() => policy.checkOrigin(description.origin));
          if (description.disabled || !cardFieldAccepts(field, description))
            return yield* unavailable(field, "is not an enabled field that takes this value.");
          if (description.sendsGet && (field === "number" || field === "securityCode"))
            return yield* unavailable(
              field,
              "is in a form that sends its fields in the page address. Use request_takeover.",
            );
          const text = cardFieldText(field, card, description);
          if (text === null)
            return yield* unavailable(
              field,
              "has no saved value on this card. Leave it to the user with request_takeover.",
            );
          const fingerprint = yield* this.#callOnNode(
            send,
            node.backendNodeId,
            CARD_FIELD_FINGERPRINT_FUNCTION,
            [],
            node.sessionId,
          );
          if (!isString(fingerprint)) return yield* unavailable(field, "is unavailable. Take a fresh snapshot.");
          fields.push({ field, ...node, description, text, fingerprint });
        }
        if (!(yield* policy.allowFill())) return { filled: [], unconfirmed: [] };
        yield* browserSync(() => assertBeforeDeadline(deadline));
        if (generation !== this.#navigationGeneration)
          return yield* browserFailure(new Error("The card page changed. Take a fresh snapshot."));
        this.#cardScrub.add(card.number, card.securityCode);
        policy.onFill();
        const filled: BrowserCardField[] = [];
        const unconfirmed: BrowserCardField[] = [];
        yield* Effect.gen({ self: this }, function* () {
          for (const entry of fields) {
            yield* browserSync(() => assertBeforeDeadline(deadline));
            if (generation !== this.#navigationGeneration)
              return yield* browserFailure(new Error("The card page changed."));
            if (entry.description.tag === "select") {
              yield* this.#callOnNode(
                send,
                entry.backendNodeId,
                CARD_SELECT_OPTION_FUNCTION,
                [entry.field === "expYear" ? "year" : "month", card.expMonth, card.expYear, entry.fingerprint],
                entry.sessionId,
              );
              filled.push(entry.field);
              continue;
            }
            yield* send("DOM.focus", { backendNodeId: entry.backendNodeId }, entry.sessionId);
            yield* this.#callOnNode(
              send,
              entry.backendNodeId,
              CARD_FIELD_SELECT_FUNCTION,
              [entry.fingerprint],
              entry.sessionId,
            );
            // Native entry sends trusted input events, so payment frames and masked fields take the value.
            yield* send("Input.insertText", { text: entry.text }, entry.sessionId);
            filled.push(entry.field);
            const holds = yield* this.#callOnNode(
              send,
              entry.backendNodeId,
              CARD_FIELD_CHECK_FUNCTION,
              [entry.text, entry.field !== "nameOnCard"],
              entry.sessionId,
            ).pipe(Effect.catch(() => Effect.succeed(false)));
            if (holds !== true) unconfirmed.push(entry.field);
          }
        }).pipe(
          Effect.catch((failure) =>
            browserFailure(
              new Error(
                `Card fill stopped. Filled fields: ${filled.join(", ") || "none"}. Read the page before you continue. ${failure.cause instanceof Error ? this.#cardScrub.text(failure.cause.message) : ""}`.trim(),
              ),
            ),
          ),
        );
        return { filled, unconfirmed };
      }),
    );
  });
  #retainDebugger = false;
  #idleDetach: NodeJS.Immediate | undefined;
  #ownsDebugger = false;
  #closing = false;
  #disposed = false;
  readonly #scope = Scope.makeUnsafe();
  /**
   * How many leases are running. A lease detaches on the way out, and until this counter existed it
   * detached whenever it was the one that had attached -- which is wrong as soon as two overlap. An
   * operation that missed its deadline goes on running while the next one starts, so the one that
   * finished first took the other's debugger down with it: `target closed while handling command` on
   * the command in flight, then `No target available` for every command after it, on a page that was
   * perfectly healthy.
   */
  #activeLeases = 0;
  /**
   * The live view streams to tell when this engine detaches the debugger itself. Electron's own
   * `detach` event is documented only for a closed page or opened DevTools.
   */
  readonly #detachListeners = new Set<() => void>();
  #highlightSessionId: string | undefined;
  readonly #uploadDocumentIds = new Set<string>();
  readonly #targetSessions = new Map<string, { sessionId: string; url: string }>();

  /** The page as the last snapshot read it, for the trust gate's look at what a step targets. */
  lastSnapshot(): BrowserSnapshot | null {
    return this.#lastSnapshot;
  }

  constructor(contents: WebContents, pageRequests = new BrowserPageRequests()) {
    this.#contents = contents;
    this.#pageRequests = pageRequests;
    const contentsId = contents.id;
    contents.once("destroyed", () => pageRequests.forget(contentsId));
    contents.once("close", () => {
      // Native teardown can start before isDestroyed() becomes true. Detaching a debugger
      // during that interval can crash Electron; Chromium will dispose it with the page.
      this.#closing = true;
    });
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) this.#navigationGeneration += 1;
      if (details.isMainFrame && !details.isSameDocument) this.#documentGeneration += 1;
      this.#targets.clear();
      this.#lastSnapshot = null;
    });
    // Main frame only. The payment frames of the old document go with it.
    contents.on("did-navigate", () => {
      this.#committedDocument = this.#documentGeneration;
      this.#cardScrub.endDocument();
    });
    contents.on("dom-ready", () => {
      if (this.#committedDocument === this.#documentGeneration) this.#readyDocument = this.#documentGeneration;
    });
    contents.debugger.on("message", (_event, method, params, sessionId) => {
      if (method === "Target.attachedToTarget" && isRecord(params)) {
        const attachedSessionId = stringValue(params.sessionId) || sessionId || "";
        const targetInfo = recordValue(params.targetInfo);
        const targetId = stringValue(targetInfo?.targetId);
        if (attachedSessionId && targetId) {
          this.#targetSessions.set(targetId, { sessionId: attachedSessionId, url: stringValue(targetInfo?.url) });
        }
      }
      if (method === "Target.detachedFromTarget" && isRecord(params)) {
        this.#forgetTargetSession(stringValue(params.sessionId));
      }
    });
    contents.debugger.on("detach", () => this.#clearDebuggerSessions());
  }

  #forgetTargetSession(sessionId: string): void {
    for (const [targetId, target] of this.#targetSessions) {
      if (target.sessionId === sessionId) this.#targetSessions.delete(targetId);
    }
  }

  readonly snapshot = Effect.fn("BrowserCdp.snapshot")(function* (
    this: BrowserCdpEngine,
    context: SnapshotContext,
  ): Effect.fn.Return<SnapshotReadResult, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const navigationGeneration = this.#navigationGeneration;
        const [metrics, parsed, focus] = yield* Effect.all(
          [
            send("Page.getLayoutMetrics"),
            collectBoundedSnapshot(send, this.#snapshotTargets(), context.revision, true),
            collectFocus(send).pipe(Effect.catch(() => Effect.succeed(null))),
          ],
          { concurrency: "unbounded" },
        );
        if (navigationGeneration !== this.#navigationGeneration) {
          return yield* browserFailure(new Error("Page navigated during the browser snapshot. Take a fresh snapshot."));
        }
        const viewport = readViewport(metrics, context.environment);
        const snapshot: BrowserSnapshot = {
          tabId: context.tabId,
          revision: context.revision,
          title: this.#contents.getTitle().slice(0, 500),
          url: this.#contents.getURL(),
          loading: this.#contents.isLoading(),
          viewport,
          text: parsed.text,
          elements: parsed.elements,
          truncated: parsed.truncated,
          focus,
          diagnostics: context.diagnostics,
          actions: context.actions,
        };
        boundSerializedSnapshot(snapshot);
        const retainedRefs = new Set(snapshot.elements.map((element) => element.ref));
        this.#targets = new Map([...parsed.targets].filter(([ref]) => retainedRefs.has(ref)));
        this.#lastSnapshot = snapshot;
        const lowCoverage = parsed.elements.length < 3 && parsed.text.length > 200;
        const recommendImage = parsed.hasVisualSurface || parsed.hasFrame || lowCoverage;
        const imageReason = parsed.hasVisualSurface
          ? "canvas-or-video"
          : parsed.hasFrame
            ? "iframe"
            : "low-semantic-coverage";
        // The kept references compare the page with the unscrubbed elements.
        return { snapshot: this.#cardScrub.snapshot(snapshot), recommendImage, imageReason };
      }),
    );
  });

  readonly click = Effect.fn("BrowserCdp.click")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
    options: {
      button?: "left" | "middle" | "right" | undefined;
      clickCount?: number | undefined;
      modifiers?: string[] | undefined;
    } = {},
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const point = yield* this.#targetPointEffect(send, target, true, true, deadline);
        const { sessionId, ...coordinates } = point;
        const button = options.button ?? "left";
        const totalClicks = options.clickCount ?? 1;
        const modifiers = modifierMask(options.modifiers ?? []);
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* dispatchMouseClick(send, coordinates, button, totalClicks, modifiers, sessionId);
      }),
    );
  });

  /** The Turnstile, reCAPTCHA or hCaptcha widget of the page that waits for a person, or null. */
  readonly challengeWidget = Effect.fn("BrowserCdp.challengeWidget")(function* (this: BrowserCdpEngine) {
    return yield* this.#leaseEffect((send) =>
      readChallengeWidget(this.#contents, send, [...this.#targetSessions.keys()]),
    );
  });

  /**
   * Reads the check widget again and sends one trusted left click to its checkbox, as a person would,
   * in one debugger lease: a new lease applies the tab's environment, and a click right after that can
   * land before the page has laid out again. The widget it clicked, or null when there was none.
   */
  readonly clickChallengeCheckbox = Effect.fn("BrowserCdp.clickChallengeCheckbox")(function* (
    this: BrowserCdpEngine,
  ): Effect.fn.Return<ChallengeWidget | null, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const widget = yield* readChallengeWidget(this.#contents, send, [...this.#targetSessions.keys()]);
        if (!widget?.checkbox || widget.puzzle) return null;
        yield* dispatchMouseClick(send, widget.checkbox, "left", 1, 0);
        return widget;
      }),
    );
  });

  readonly hover = Effect.fn("BrowserCdp.hover")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const point = yield* this.#targetPointEffect(send, target, true, true, deadline);
        const { sessionId, ...coordinates } = point;
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* send("Input.dispatchMouseEvent", { type: "mouseMoved", ...coordinates }, sessionId);
      }),
    );
  });

  readonly type = Effect.fn("BrowserCdp.type")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget | undefined,
    text: string,
    options: { mode?: "replace" | "append" | undefined; submit?: boolean } = {},
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    const mode = options.mode ?? "replace";
    if (!target) return yield* this.#typeFocusedEffect(text, options.submit === true, deadline, onDispatch);
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const resolved = yield* this.#resolveTargetEffect(send, target, deadline);
        if (!resolved.backendNodeId) return yield* browserFailure(new Error("Typing requires an element target."));
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* send("DOM.focus", { backendNodeId: resolved.backendNodeId }, resolved.sessionId);
        const useEndKey = yield* this.#callOnNode(
          send,
          resolved.backendNodeId,
          `function(mode) {
          if (!('value' in this) && !this.isContentEditable) throw new Error('Target does not accept text.');
          if (mode === 'replace') {
            if ('select' in this && typeof this.select === 'function') this.select();
            else {
              const selection = this.ownerDocument.getSelection(); const range = this.ownerDocument.createRange();
              range.selectNodeContents(this); selection.removeAllRanges(); selection.addRange(range);
            }
          } else if ('value' in this && typeof this.setSelectionRange === 'function') {
            const tag = this.localName;
            const selectable = tag === 'textarea' ||
              (tag === 'input' && ['text', 'search', 'tel', 'url', 'password'].includes(this.type));
            if (!selectable) return true;
            const end = String(this.value).length; this.setSelectionRange(end, end);
          } else if (this.isContentEditable) {
            const selection = this.ownerDocument.getSelection(); const range = this.ownerDocument.createRange();
            range.selectNodeContents(this); range.collapse(false); selection.removeAllRanges(); selection.addRange(range);
          }
          return false;
        }`,
          [mode],
          resolved.sessionId,
        );
        if (useEndKey === true) yield* dispatchShortcut(send, "End", resolved.sessionId);
        yield* browserSync(() => assertBeforeDeadline(deadline));
        yield* send("Input.insertText", { text }, resolved.sessionId);
        // Submitting is part of typing rather than a second action, because it has to reach the node
        // this lease already resolved. Re-resolving a snapshot ref here would fingerprint the element
        // against its pre-typing text, so a contenteditable would fail with "The target changed after
        // the snapshot" and `submit: true` would insert the text without ever submitting it.
        if (options.submit === true) {
          yield* browserSync(() => assertBeforeDeadline(deadline));
          yield* dispatchShortcut(send, "Enter", resolved.sessionId);
        }
      }),
    );
  });

  /** One lease retains all exact field handles until the last native input and cleanup complete. */
  readonly fillFields = Effect.fn("BrowserCdp.fillFields")(function* (
    this: BrowserCdpEngine,
    revision: number,
    fields: readonly { ref: string; text: string }[],
    deadline: number,
    progress: BrowserFillFieldsProgress,
    checkPolicy: () => void,
  ): Effect.fn.Return<void, BrowserOperationError> {
    if (!this.#lastSnapshot || this.#lastSnapshot.revision !== revision)
      return yield* fillFieldsFailure("stale_snapshot");
    const generation = this.#navigationGeneration;
    const origin = yield* browserSync(() => new URL(this.#contents.getURL()).origin);
    yield* this.#leaseEffect(
      (send) =>
        Effect.gen({ self: this }, function* () {
          const document = yield* send("DOM.getDocument", { depth: 0 });
          const documentNodeId = numberValue(recordValue(document.root)?.backendNodeId);
          if (!documentNodeId) return yield* fillFieldsFailure("document_changed");
          const contextId = yield* automationContextId(send);
          const objects: string[] = [];
          const prepared: BrowserPreparedField[] = [];
          const checkDocument = () =>
            Effect.gen({ self: this }, function* () {
              if (progress.stopped || Date.now() >= deadline) return yield* fillFieldsFailure("deadline");
              if (generation !== this.#navigationGeneration) return yield* fillFieldsFailure("document_changed");
              yield* browserSync(checkPolicy);
              const current = yield* send("DOM.getDocument", { depth: 0 });
              if (numberValue(recordValue(current.root)?.backendNodeId) !== documentNodeId)
                return yield* fillFieldsFailure("document_changed");
            });
          const state = (
            objectId: string,
            expected: string | null,
            select = false,
            text: string | null = null,
            requireActive = false,
          ) =>
            Effect.gen(function* () {
              const result = yield* send("Runtime.callFunctionOn", {
                objectId,
                functionDeclaration: FILL_FIELD_STATE_FUNCTION,
                arguments: [expected, origin, select, text, requireActive].map((value) => ({ value })),
                returnByValue: true,
              });
              const value = recordValue(result.result)?.value;
              if (result.exceptionDetails || !isString(value)) return yield* fillFieldsFailure("target_changed");
              return value;
            });
          yield* Effect.gen({ self: this }, function* () {
            // No focus or input occurs until every field passes this preflight.
            for (const [index, field] of fields.entries()) {
              progress.failedIndex = index;
              yield* checkDocument();
              const record = this.#targets.get(field.ref);
              if (!record || record.targetId) return yield* fillFieldsFailure("invalid_target");
              const target: BrowserTarget = { kind: "ref", ref: field.ref, revision };
              // A hidden or changed ref fails here before any input. Report a fixed reason code.
              const resolved = yield* this.#resolveElementEffect(send, target, deadline).pipe(
                Effect.catch(() =>
                  Effect.fail(fillFieldsFailure(Date.now() >= deadline ? "deadline" : "invalid_target")),
                ),
              );
              const object = yield* send("DOM.resolveNode", {
                backendNodeId: resolved.backendNodeId,
                executionContextId: contextId,
              });
              const objectId = stringValue(recordValue(object.object)?.objectId);
              if (!objectId) return yield* fillFieldsFailure("invalid_target");
              objects.push(objectId);
              const fingerprint = yield* state(objectId, null).pipe(
                Effect.catch(() => Effect.fail(fillFieldsFailure("invalid_target"))),
              );
              // verify() requires the same value at dispatch, so this is the value that input replaces.
              const preflightEmpty = JSON.parse(fingerprint)[1] === "";
              const verify = () =>
                Effect.gen({ self: this }, function* () {
                  yield* checkDocument();
                  const current = yield* this.#targetFingerprint(send, resolved.backendNodeId).pipe(
                    Effect.catch(() =>
                      Effect.fail(fillFieldsFailure(Date.now() >= deadline ? "deadline" : "target_changed")),
                    ),
                  );
                  if (
                    !current.visible ||
                    current.role !== record.element.role ||
                    current.name !== record.element.name ||
                    current.tag !== record.element.tag ||
                    current.visibleText !== record.visibleText
                  )
                    return yield* fillFieldsFailure("target_changed");
                  yield* state(objectId, fingerprint);
                });
              prepared.push({
                verify,
                replace: (onDispatch) =>
                  Effect.gen({ self: this }, function* () {
                    yield* send("DOM.focus", { backendNodeId: resolved.backendNodeId });
                    // Focus handlers can replace a node or change its policy. Recheck the retained
                    // object and its selection, rather than searching for a replacement target.
                    yield* state(objectId, fingerprint, true);
                    yield* verify();
                    yield* state(objectId, fingerprint, false, null, true);
                    if (generation !== this.#navigationGeneration) return yield* fillFieldsFailure("document_changed");
                    if (progress.stopped || Date.now() >= deadline) return yield* fillFieldsFailure("deadline");
                    yield* browserSync(checkPolicy);
                    yield* Effect.gen({ self: this }, function* () {
                      onDispatch();
                      if (field.text.length > 0) yield* send("Input.insertText", { text: field.text });
                      // An empty field needs no input. A Backspace there still runs page key handlers.
                      else if (!preflightEmpty) yield* dispatchShortcut(send, "Backspace");
                      // An already dispatched command must drain before its queue slot can end.
                      // Acknowledgment alone does not prove which field kept the text.
                      // Closing or takeover can start inside the input acknowledgment callback.
                      // Do not send a new confirmation command to that withdrawn tab.
                      yield* browserSync(checkPolicy);
                      if (generation !== this.#navigationGeneration)
                        return yield* fillFieldsFailure("document_changed");
                      yield* state(objectId, fingerprint, false, field.text);
                      if (generation !== this.#navigationGeneration)
                        return yield* fillFieldsFailure("document_changed");
                    }).pipe(Effect.uninterruptible);
                  }),
              });
            }
            progress.failedIndex = null;
            yield* fillPreparedFields(prepared, progress, deadline, checkPolicy);
          }).pipe(
            Effect.ensuring(
              Effect.suspend(() =>
                Effect.forEach(objects, (objectId) => send("Runtime.releaseObject", { objectId }).pipe(Effect.ignore), {
                  discard: true,
                }),
              ),
            ),
          );
        }),
      false,
    );
  });

  // An application that draws its own surface -- a spreadsheet grid on a canvas, a code editor, a
  // map -- has no element to focus and no value to set: it reads the keystrokes the page already
  // has focus for. So this path sends the key events a person produces rather than an insertion
  // into a node, and keeps tab and newline as the keys that move between a grid's columns and rows
  // instead of inserting them as characters. Selection has no meaning without a node, so `mode` is
  // rejected at the tool boundary rather than silently ignored here.

  readonly #typeFocusedEffect = Effect.fn("BrowserCdp.typeFocused")(function* (
    this: BrowserCdpEngine,
    text: string,
    submit: boolean,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    const characters = [...text.replace(/\r\n?/g, "\n")];
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        let sent = 0;
        for (const character of characters) {
          // Each keystroke is its own event, so a deadline reached part way through leaves what the
          // page already took. Reporting only that the action timed out would let a caller repeat a
          // send that half happened, which in a spreadsheet writes the data twice.
          yield* browserSync(() => assertTypingProgressBeforeDeadline(deadline, sent, characters.length));
          if (character === "\n") yield* dispatchShortcut(send, "Enter");
          else if (character === "\t") yield* dispatchShortcut(send, "Tab");
          else yield* dispatchTextKey(send, character);
          sent += 1;
        }
        if (submit) {
          yield* browserSync(() => assertTypingProgressBeforeDeadline(deadline, sent, characters.length));
          yield* dispatchShortcut(send, "Enter");
        }
      }),
    );
  });

  readonly press = Effect.fn("BrowserCdp.press")(function* (
    this: BrowserCdpEngine,
    key: string,
    target?: BrowserTarget,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        let sessionId: string | undefined;
        if (target) {
          if (target.kind === "point")
            return yield* browserFailure(new Error("Press requires an element target, not coordinates."));
          const resolved = yield* this.#resolveTargetEffect(send, target, deadline);
          sessionId = resolved.sessionId;
          if (resolved.backendNodeId) {
            yield* browserSync(() => assertBeforeDeadline(deadline));
            onDispatch?.();
            yield* send("DOM.focus", { backendNodeId: resolved.backendNodeId }, sessionId);
          }
        }
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* dispatchShortcut(send, key, sessionId);
      }),
    );
  });

  readonly scroll = Effect.fn("BrowserCdp.scroll")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget | undefined,
    deltaX: number,
    deltaY: number,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        if (!target) {
          yield* browserSync(() => assertBeforeDeadline(deadline));
          onDispatch?.();
          yield* send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: 1,
            y: 1,
            deltaX: clamp(deltaX, -100_000, 100_000),
            deltaY: clamp(deltaY, -100_000, 100_000),
          });
          return;
        }
        const resolved = yield* this.#resolveTargetEffect(send, target, deadline);
        if (!resolved.backendNodeId) {
          yield* browserSync(() => assertBeforeDeadline(deadline));
          onDispatch?.();
          yield* send(
            "Input.dispatchMouseEvent",
            {
              type: "mouseWheel",
              x: resolved.x,
              y: resolved.y,
              deltaX,
              deltaY,
            },
            resolved.sessionId,
          );
          return;
        }
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* this.#callOnNode(
          send,
          resolved.backendNodeId,
          "function(x, y) { this.scrollBy({ left: x, top: y, behavior: 'instant' }); }",
          [deltaX, deltaY],
          resolved.sessionId,
        );
      }),
    );
  });

  readonly selectOption = Effect.fn("BrowserCdp.selectOption")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
    values: string[],
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const resolved = yield* this.#resolveElementEffect(send, target, deadline);
        const plan = yield* this.#callOnNode(
          send,
          resolved.backendNodeId,
          `function(values) {
          if (this.localName !== 'select') throw new Error('Target is not a select element.');
          if (!this.multiple && values.length > 1) throw new Error('A single-select accepts only one requested value.');
          const desiredIndices = [];
          const enabledIndices = [];
          for (let index = 0; index < this.options.length; index++) {
            const option = this.options[index];
            const disabled = option.disabled || option.parentElement?.disabled === true;
            if (!disabled) enabledIndices.push(index);
          }
          for (const value of values) {
            const valueMatches = Array.from(this.options, (option, index) => option.value === value ? index : -1)
              .filter(index => index >= 0);
            const textMatches = valueMatches.length > 0 ? [] :
              Array.from(this.options, (option, index) => option.label === value || option.text === value ? index : -1)
                .filter(index => index >= 0);
            const matches = valueMatches.length > 0 ? valueMatches : textMatches;
            if (matches.length === 0) throw new Error('One or more requested options do not exist.');
            if (matches.length > 1) throw new Error('A requested option is ambiguous. Use a unique option value.');
            const option = this.options[matches[0]];
            if (option.disabled || option.parentElement?.disabled === true) {
              throw new Error('A requested option is disabled.');
            }
            desiredIndices.push(matches[0]);
          }
          const uniqueDesiredIndices = [...new Set(desiredIndices)];
          const desiredIndex = uniqueDesiredIndices[0];
          const desiredLabel = desiredIndex === undefined ? '' : this.options[desiredIndex].label || this.options[desiredIndex].text;
          const desiredInitial = Array.from(desiredLabel)[0]?.toLocaleLowerCase() || '';
          const typeaheadCycleIndices = desiredInitial === '' ? [] : enabledIndices.filter(index =>
            (this.options[index].label || this.options[index].text).toLocaleLowerCase().startsWith(desiredInitial));
          return {
            multiple: this.multiple,
            desiredIndices: this.multiple ? uniqueDesiredIndices : uniqueDesiredIndices.slice(0, 1),
            desiredLabel,
            selectedIndex: this.selectedIndex,
            typeaheadCycleIndices,
            enabledIndices,
          };
        }`,
          [values],
          resolved.sessionId,
        );
        if (!isDynamicRecord(plan) || !isBoolean(plan.multiple)) {
          return yield* browserFailure(new Error("Select target returned an invalid option plan."));
        }
        const desiredIndices = Array.isArray(plan.desiredIndices) ? plan.desiredIndices.filter(isNumber) : [];
        if (plan.multiple) desiredIndices.sort((left, right) => left - right);
        const enabledIndices = Array.isArray(plan.enabledIndices) ? plan.enabledIndices.filter(isNumber) : [];
        const [firstDesiredIndex] = desiredIndices;
        if (firstDesiredIndex === undefined || desiredIndices.some((index) => !enabledIndices.includes(index))) {
          return yield* browserFailure(new Error("Select target returned an invalid option plan."));
        }
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* send("DOM.focus", { backendNodeId: resolved.backendNodeId }, resolved.sessionId);
        if (!plan.multiple) {
          const cycleIndices = Array.isArray(plan.typeaheadCycleIndices)
            ? plan.typeaheadCycleIndices.filter(isNumber)
            : [];
          if (!isString(plan.desiredLabel) || !isNumber(plan.selectedIndex)) {
            return yield* browserFailure(new Error("Select target returned an invalid keyboard navigation plan."));
          }
          const selectedIndex = plan.selectedIndex;
          const targetRank = enabledIndices.indexOf(firstDesiredIndex);
          if (firstDesiredIndex !== selectedIndex && cycleIndices.length > 0) {
            const firstCycleRank = cycleIndices.findIndex((index) => index > selectedIndex);
            const startCycleRank = firstCycleRank < 0 ? 0 : firstCycleRank;
            const targetCycleRank = cycleIndices.indexOf(firstDesiredIndex);
            if (targetCycleRank < 0) {
              return yield* browserFailure(new Error("Select target returned an invalid typeahead navigation plan."));
            }
            const steps = ((targetCycleRank - startCycleRank + cycleIndices.length) % cycleIndices.length) + 1;
            const initial = Array.from(plan.desiredLabel)[0];
            if (!initial) return yield* browserFailure(new Error("Select target returned an empty typeahead key."));
            // Chromium keeps a typeahead buffer per select for about a second, so a second
            // `select_option` inside that window appends to the characters the first one typed: `a`
            // after `b` searches for `ba`, matches nothing, and leaves the selection where it was.
            // A focus round-trip clears the buffer. Waiting the timer out is the only alternative and
            // costs a second on every call.
            yield* this.#callOnNode(
              send,
              resolved.backendNodeId,
              "function() { this.blur(); }",
              [],
              resolved.sessionId,
            );
            yield* send("DOM.focus", { backendNodeId: resolved.backendNodeId }, resolved.sessionId);
            for (let index = 0; index < steps; index++) {
              yield* dispatchTextKey(send, initial, resolved.sessionId);
            }
          } else if (firstDesiredIndex !== selectedIndex) {
            yield* dispatchShortcut(send, "Home", resolved.sessionId);
            for (let index = 0; index < targetRank; index++) {
              yield* dispatchShortcut(send, "ArrowDown", resolved.sessionId);
            }
          }
        } else {
          const additiveModifiers = process.platform === "darwin" ? ["Meta"] : ["Control"];
          for (const [index, desiredIndex] of desiredIndices.entries()) {
            const optionNodeId = yield* this.#optionBackendNodeIdEffect(
              send,
              resolved.backendNodeId,
              desiredIndex,
              resolved.sessionId,
            );
            const point = yield* this.#elementPointEffect(send, optionNodeId, false, resolved.sessionId);
            const { sessionId, ...coordinates } = point;
            const modifiers = index === 0 ? 0 : modifierMask(additiveModifiers);
            yield* send(
              "Input.dispatchMouseEvent",
              { type: "mousePressed", ...coordinates, button: "left", clickCount: 1, modifiers },
              sessionId,
            );
            yield* send(
              "Input.dispatchMouseEvent",
              { type: "mouseReleased", ...coordinates, button: "left", clickCount: 1, modifiers },
              sessionId,
            );
          }
        }
        const selected = yield* this.#callOnNode(
          send,
          resolved.backendNodeId,
          "function() { return Array.from(this.options, (option, index) => option.selected ? index : -1).filter(index => index >= 0); }",
          [],
          resolved.sessionId,
        );
        const selectedIndices = Array.isArray(selected) ? selected.filter(isNumber) : [];
        if (
          selectedIndices.length !== desiredIndices.length ||
          selectedIndices.some((index, position) => index !== desiredIndices[position])
        ) {
          // An option with no label has nothing to type towards, and on macOS typeahead is the only
          // keyboard strategy a closed select honours -- ArrowDown opens the native popup instead of
          // moving the selection, and no CDP key event reaches that popup. Say so, because the indices
          // alone leave the caller with nothing to act on.
          const unreachable =
            !plan.multiple && plan.desiredLabel === ""
              ? " An option with no label can only be reached by keyboard where a closed select honours arrow keys, which macOS does not."
              : "";
          return yield* browserFailure(
            new Error(
              `Native select interaction did not produce the requested selection (expected ${desiredIndices.join(",")}, got ${selectedIndices.join(",")}).${unreachable}`,
            ),
          );
        }
      }),
    );
  });

  readonly setChecked = Effect.fn("BrowserCdp.setChecked")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
    checked: boolean,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const resolved = yield* this.#resolveElementEffect(send, target, deadline);
        const state = yield* this.#callOnNode(
          send,
          resolved.backendNodeId,
          `function() {
          if (this.localName !== 'input' || (this.type !== 'checkbox' && this.type !== 'radio')) {
            throw new Error('Target is not checkable.');
          }
          return {
            checked: Boolean(this.checked),
            radio: this.localName === 'input' && this.type === 'radio',
          };
        }`,
          [],
          resolved.sessionId,
        );
        if (!isDynamicRecord(state) || !isBoolean(state.checked) || !isBoolean(state.radio)) {
          return yield* browserFailure(new Error("Target returned an invalid checked state."));
        }
        if (state.radio && state.checked && !checked) {
          return yield* browserFailure(
            new Error("A selected radio button cannot be cleared directly. Select another radio option instead."),
          );
        }
        if (state.checked !== checked) {
          yield* browserSync(() => assertBeforeDeadline(deadline));
          onDispatch?.();
          const point = yield* this.#elementPointEffect(send, resolved.backendNodeId, true, resolved.sessionId);
          const { sessionId, ...coordinates } = point;
          yield* send(
            "Input.dispatchMouseEvent",
            { type: "mousePressed", ...coordinates, button: "left", clickCount: 1 },
            sessionId,
          );
          yield* send(
            "Input.dispatchMouseEvent",
            { type: "mouseReleased", ...coordinates, button: "left", clickCount: 1 },
            sessionId,
          );
        }
        const updated = yield* this.#callOnNode(
          send,
          resolved.backendNodeId,
          "function() { return Boolean(this.checked); }",
          [],
          resolved.sessionId,
        );
        if (updated !== checked)
          return yield* browserFailure(new Error("Target did not reach the requested checked state."));
      }),
    );
  });

  readonly drag = Effect.fn("BrowserCdp.drag")(function* (
    this: BrowserCdpEngine,
    source: BrowserTarget,
    target: BrowserTarget,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const initialFrom = yield* this.#targetPointEffect(send, source, true, true, deadline);
        const initialTo = yield* this.#targetPointEffect(send, target, true, true, deadline);
        if (initialFrom.sessionId !== initialTo.sessionId)
          return yield* browserFailure(new Error("Cross-frame drag is not supported."));
        const from = yield* this.#targetPointEffect(send, source, true, false, deadline);
        const to = yield* this.#targetPointEffect(send, target, true, false, deadline);
        const sessionId = from.sessionId;
        const interceptedDragData = Deferred.makeUnsafe<CdpResult | null>();
        const stopWaitingForIntercept = yield* browserSync(() => {
          let stopWaitingForIntercept = () => undefined;
          const debuggerClient = this.#contents.debugger;
          const listener = (_event: Electron.Event, method: string, params: unknown, messageSessionId?: string) => {
            if (method !== "Input.dragIntercepted" || (sessionId !== undefined && messageSessionId !== sessionId)) {
              return;
            }
            stopWaitingForIntercept();
            Deferred.doneUnsafe(
              interceptedDragData,
              Effect.succeed(isRecord(params) ? (recordValue(params.data) ?? null) : null),
            );
          };
          const timeout = setTimeout(() => {
            stopWaitingForIntercept();
            Deferred.doneUnsafe(interceptedDragData, Effect.succeed(null));
          }, 2_000);
          stopWaitingForIntercept = () => {
            clearTimeout(timeout);
            debuggerClient.removeListener("message", listener);
          };
          debuggerClient.on("message", listener);
          return stopWaitingForIntercept;
        });
        let pressSent = false;
        yield* Effect.gen({ self: this }, function* () {
          yield* browserSync(() => assertBeforeDeadline(deadline));
          onDispatch?.();
          yield* send("Input.setInterceptDrags", { enabled: true }, sessionId);
          yield* send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y }, sessionId);
          pressSent = true;
          yield* send(
            "Input.dispatchMouseEvent",
            { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 },
            sessionId,
          );
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              stopWaitingForIntercept();
              yield* send("Input.setInterceptDrags", { enabled: false }, sessionId).pipe(Effect.ignore);
              if (pressSent)
                yield* send(
                  "Input.dispatchMouseEvent",
                  {
                    type: "mouseReleased",
                    x: from.x,
                    y: from.y,
                    button: "left",
                    clickCount: 1,
                  },
                  sessionId,
                ).pipe(Effect.ignore);
            }),
          ),
          Effect.catch((operationFailure) =>
            Effect.gen({ self: this }, function* () {
              const error = operationFailure.cause;
              // The listener and the drag intercept would otherwise outlive a drag that never started.
              stopWaitingForIntercept();
              yield* send("Input.setInterceptDrags", { enabled: false }, sessionId).pipe(Effect.ignore);
              // The press can reach the page even when its reply fails, and a held button breaks later input.
              if (pressSent) {
                yield* send(
                  "Input.dispatchMouseEvent",
                  { type: "mouseReleased", x: from.x, y: from.y, button: "left", clickCount: 1 },
                  sessionId,
                ).pipe(Effect.ignore);
              }
              return yield* browserFailure(error);
            }),
          ),
        );
        let released = false;
        yield* Effect.gen({ self: this }, function* () {
          const activationX = from.x + Math.sign(to.x - from.x) * 4;
          const activationY = from.y + Math.sign(to.y - from.y) * 4;
          yield* send(
            "Input.dispatchMouseEvent",
            {
              type: "mouseMoved",
              x: activationX,
              y: activationY,
              button: "left",
              buttons: 1,
            },
            sessionId,
          );
          for (let step = 1; step <= 8; step++) {
            yield* send(
              "Input.dispatchMouseEvent",
              {
                type: "mouseMoved",
                x: activationX + ((to.x - activationX) * step) / 8,
                y: activationY + ((to.y - activationY) * step) / 8,
                button: "left",
                buttons: 1,
              },
              sessionId,
            );
          }
          const dragData = yield* Deferred.await(interceptedDragData);
          if (!dragData) return yield* browserFailure(new Error("The source did not start a native drag operation."));
          yield* send("Input.dispatchDragEvent", { type: "dragEnter", x: to.x, y: to.y, data: dragData }, sessionId);
          yield* send("Input.dispatchDragEvent", { type: "dragOver", x: to.x, y: to.y, data: dragData }, sessionId);
          yield* send("Input.dispatchDragEvent", { type: "drop", x: to.x, y: to.y, data: dragData }, sessionId);
          yield* send(
            "Input.dispatchMouseEvent",
            { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 },
            sessionId,
          );
          released = true;
        }).pipe(
          Effect.ensuring(
            Effect.gen({ self: this }, function* () {
              stopWaitingForIntercept();
              yield* send("Input.setInterceptDrags", { enabled: false }, sessionId).pipe(Effect.ignore);
              if (!released) {
                yield* send(
                  "Input.dispatchMouseEvent",
                  { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 },
                  sessionId,
                ).pipe(Effect.ignore);
              }
            }).pipe(Effect.orDie),
          ),
        );
      }),
    );
  });

  readonly resolveUploadTarget = Effect.fn("BrowserCdp.resolveUploadTarget")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
  ): Effect.fn.Return<BrowserUploadAssignment, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const resolved = yield* this.#resolveElementEffect(send, target);
        return yield* this.#identifyUploadTargetEffect(send, resolved);
      }),
    );
  });

  readonly uploadFiles = Effect.fn("BrowserCdp.uploadFiles")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
    paths: string[],
    onTargetResolved?: (assignment: BrowserUploadAssignment) => void,
    deadline?: number,
    onDispatch?: ActionDispatch,
  ): Effect.fn.Return<BrowserUploadAssignment, BrowserOperationError> {
    if (paths.length === 0 || paths.length > 10)
      return yield* browserFailure(new Error("Upload requires between 1 and 10 files."));
    if (Buffer.byteLength(JSON.stringify(paths)) > MAX_RESULT_BYTES)
      return yield* browserFailure(new Error("Upload path arguments exceed 64 KB."));
    for (const path of paths) {
      const info = yield* browserCall(() => stat(path).catch(() => null));
      if (!info?.isFile())
        return yield* browserFailure(new Error(`Upload file does not exist or is not a regular file: ${path}`));
    }
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const resolved = yield* this.#resolveElementEffect(send, target, deadline);
        const assignment = yield* this.#identifyUploadTargetEffect(send, resolved);
        onTargetResolved?.(assignment);
        yield* browserSync(() => assertBeforeDeadline(deadline));
        onDispatch?.();
        yield* send(
          "DOM.setFileInputFiles",
          { backendNodeId: resolved.backendNodeId, files: paths },
          resolved.sessionId,
        );
        return assignment;
      }),
    );
  });

  readonly #identifyUploadTargetEffect = Effect.fn("BrowserCdp.identifyUploadTarget")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    resolved: { backendNodeId: number; sessionId?: string | undefined },
  ): Effect.fn.Return<BrowserUploadAssignment, BrowserOperationError> {
    const documentId = yield* this.#callOnNode(
      send,
      resolved.backendNodeId,
      documentIdFunctionDeclaration(),
      [],
      resolved.sessionId,
    );
    if (!isString(documentId)) return yield* browserFailure(new Error("Unable to identify the upload document."));
    this.#uploadDocumentIds.add(documentId);
    return {
      inputId: `${documentId}:${resolved.backendNodeId}`,
      documentId,
    };
  });

  readonly documentIds = Effect.fn("BrowserCdp.documentIds")(function* (
    this: BrowserCdpEngine,
  ): Effect.fn.Return<Set<string>, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const ids = new Set<string>();
        let complete = true;
        for (const capture of this.#snapshotTargets(Number.POSITIVE_INFINITY)) {
          if (ids.size === this.#uploadDocumentIds.size) break;
          const contextId = yield* automationContextId(send, capture.sessionId);
          const result = yield* send(
            "Runtime.evaluate",
            {
              expression: documentIdsExpression([...this.#uploadDocumentIds]),
              contextId,
              returnByValue: true,
            },
            capture.sessionId,
          );
          const exception = recordValue(result.exceptionDetails);
          if (exception) return yield* browserFailure(new Error(exceptionDescription(exception)));
          const payload = recordValue(recordValue(result.result)?.value);
          const values = payload?.ids;
          if (!Array.isArray(values) || !isBoolean(payload?.complete))
            return yield* browserFailure(new Error("Browser documents returned invalid identities."));
          if (!payload.complete) complete = false;
          for (const value of values) {
            if (isString(value)) ids.add(value);
          }
        }
        // A scan that hit the node budget proves nothing about the documents it never reached, and the
        // caller frees the staged files of every id missing from this set. So an unvisited document is
        // presumed open: keeping a staging directory until the tab closes costs a temp directory, while
        // freeing one whose input is still live hands the page a path that no longer exists.
        if (!complete) return new Set(this.#uploadDocumentIds);
        for (const documentId of this.#uploadDocumentIds) {
          if (!ids.has(documentId)) this.#uploadDocumentIds.delete(documentId);
        }
        return ids;
      }),
    );
  });

  hasUploadDocuments(): boolean {
    return this.#uploadDocumentIds.size > 0;
  }

  invalidateReferences(): void {
    this.#targets.clear();
    this.#lastSnapshot = null;
  }

  /**
   * The secret that an element shows, for `save_secret_from_page`: the value of a field, or the text of
   * any other element, trimmed. It stays in the host: from now on the tab's snapshots, titles and
   * addresses hide it, and a target or a wait that names it is refused.
   */
  readonly readSecret = Effect.fn("BrowserCdp.readSecret")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
    deadline: number,
  ): Effect.fn.Return<string, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const node = yield* this.#resolveElementEffect(send, target, deadline);
        const text = yield* this.#callOnNode(send, node.backendNodeId, PAGE_SECRET_TEXT_FUNCTION, [], node.sessionId);
        if (!isString(text))
          return yield* browserFailure(new Error("The target is unavailable. Take a fresh snapshot."));
        const value = text.trim();
        this.#cardScrub.addSecret(value);
        return value;
      }),
    );
  });

  /** `value` without the card values that `fillCard` typed in this tab, for a title or a URL. */
  scrubText(value: string): string {
    return this.#cardScrub.text(value);
  }

  /** A target or a wait that names a typed card value would tell the agent whether the page holds it. */
  #namesCardValue(...values: Array<string | undefined>): boolean {
    return values.some((value) => value !== undefined && this.#cardScrub.reveals(value));
  }

  cancelPendingCommands(): boolean {
    if (!this.#ownsDebugger) return false;
    this.#detachOwnedDebugger();
    return true;
  }

  readonly setEnvironment = Effect.fn("BrowserCdp.setEnvironment")(function* (
    this: BrowserCdpEngine,
    environment: BrowserEnvironment,
  ): Effect.fn.Return<void, BrowserOperationError> {
    const previousEnvironment = this.#environment;
    const previousRetainDebugger = this.#retainDebugger;
    this.#retainDebugger = true;
    yield* Effect.gen({ self: this }, function* () {
      yield* this.#leaseEffect(
        (send) =>
          Effect.gen({ self: this }, function* () {
            yield* Effect.gen({ self: this }, function* () {
              yield* this.#applyEnvironmentEffect(send, this.#appliedEnvironment(environment) ?? environment);
            }).pipe(
              Effect.catch((operationFailure) =>
                Effect.gen({ self: this }, function* () {
                  const error = operationFailure.cause;
                  const previous = this.#appliedEnvironment(previousEnvironment);
                  if (previous) yield* this.#applyEnvironmentEffect(send, previous);
                  else yield* this.#clearEnvironmentEffect(send);
                  return yield* browserFailure(error);
                }),
              ),
            );
          }),
        false,
      );
      this.#environment = environment;
    }).pipe(
      Effect.catch((operationFailure) =>
        Effect.gen({ self: this }, function* () {
          const error = operationFailure.cause;
          this.#retainDebugger = previousRetainDebugger;
          if (!this.#retainDebugger) this.#detachOwnedDebugger();
          return yield* browserFailure(error);
        }),
      ),
    );
  });

  /** The viewport size in CSS pixels, the space of point targets. */
  readonly viewportSize = Effect.fn("BrowserCdp.viewportSize")(function* (
    this: BrowserCdpEngine,
  ): Effect.fn.Return<{ width: number; height: number }, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen(function* () {
        const metrics = yield* send("Page.getLayoutMetrics");
        const viewport = recordValue(metrics.cssLayoutViewport);
        return {
          width: Math.floor(numberValue(viewport?.clientWidth)),
          height: Math.floor(numberValue(viewport?.clientHeight)),
        };
      }),
    );
  });

  readonly screenshot = Effect.fn("BrowserCdp.screenshot")(function* (
    this: BrowserCdpEngine,
    region?: BrowserScreenshotRegion,
  ): Effect.fn.Return<NativeImage, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const environment = this.#appliedEnvironment(this.#environment);
        const fill = !environment || environment.viewport.mode === "fill";
        if (fill) {
          // Hidden views need a capture surface. Preserve the page's full viewport,
          // including scrollbars: layoutViewport.clientWidth would shrink it and
          // can dispose a responsive page's OAuth callback during preview capture.
          const contextId = yield* automationContextId(send);
          const result = yield* send("Runtime.evaluate", {
            expression: "({ width: innerWidth, height: innerHeight, scale: devicePixelRatio })",
            contextId,
            returnByValue: true,
          });
          const viewport = recordValue(recordValue(result.result)?.value);
          yield* send("Emulation.setDeviceMetricsOverride", {
            width: numberValue(viewport?.width),
            height: numberValue(viewport?.height),
            deviceScaleFactor: numberValue(viewport?.scale),
            mobile: false,
          });
        }
        return yield* Effect.gen({ self: this }, function* () {
          return yield* browserCall(() =>
            region
              ? this.#contents.capturePage({
                  x: Math.round(region.x),
                  y: Math.round(region.y),
                  width: Math.round(region.width),
                  height: Math.round(region.height),
                })
              : this.#contents.capturePage(),
          );
        }).pipe(
          Effect.ensuring(
            Effect.gen({ self: this }, function* () {
              if (fill) yield* send("Emulation.clearDeviceMetricsOverride");
            }).pipe(Effect.orDie),
          ),
        );
      }),
    );
  });

  readonly startScreencast = Effect.fn("BrowserCdp.startScreencast")(function* (
    this: BrowserCdpEngine,
    options: BrowserScreencastOptions,
    onFrame: (frame: BrowserScreencastFrame) => void,
    onEnded?: (error: unknown) => void,
  ): Effect.fn.Return<() => Effect.Effect<void>, BrowserOperationError> {
    let live = false;
    let stopRequested = false;
    const stopped = Deferred.makeUnsafe<void>();
    const stop = () => {
      stopRequested = true;
      Deferred.doneUnsafe(stopped, Effect.void);
    };
    const ready = Deferred.makeUnsafe<void, BrowserOperationError>();
    const started = () => Deferred.doneUnsafe(ready, Effect.void);
    // The size goes in before the first lease, which applies it with the rest of the environment.
    const viewport = options.viewport ? { ...options.viewport } : null;
    if (viewport) this.#viewViewports.push(viewport);
    let viewportHeld = viewport !== null;
    const releaseViewport = () => {
      if (!viewportHeld || !viewport) return false;
      viewportHeld = false;
      this.#viewViewports.splice(this.#viewViewports.indexOf(viewport), 1);
      return true;
    };
    let sequence = 0;
    // The number counts the frames the client is given, not the ones the page drew.
    const pacer = createFramePacer<Omit<BrowserScreencastFrame, "sequence">>((frame) => {
      sequence += 1;
      onFrame({ ...frame, sequence });
    });
    const listener = (_event: unknown, method: string, params?: DynamicRecord | unknown, sessionId?: string): void => {
      if (method !== "Page.screencastFrame" || !isDynamicRecord(params)) return;
      const metadata = recordValue(params.metadata);
      const data = stringValue(params.data);
      const frameSessionId = numberValue(params.sessionId);
      // The page is told it may send the next frame whether or not this one could be read, so a
      // frame the client cannot use never ends the stream.
      // The root session is reported as an empty string, which `sendCommand` refuses: sending it
      // would fail every acknowledgement, and the page stops after the few frames it may hold
      // unacknowledged.
      void this.#contents.debugger
        .sendCommand("Page.screencastFrameAck", { sessionId: frameSessionId }, sessionId || undefined)
        .catch(() => undefined);
      if (!data) return;
      pacer.offer({
        image: Buffer.from(data, "base64"),
        // The device size is the CSS viewport the fractional input coordinates are measured against.
        width: Math.max(1, Math.round(numberValue(metadata?.deviceWidth))),
        height: Math.max(1, Math.round(numberValue(metadata?.deviceHeight))),
      });
    };
    // A stalled agent operation can detach the debugger under the stream, which ends the screencast
    // without a word. The stream then starts again on a new lease, so the view does not freeze.
    // The detach can also come while this lease sends a command: the command fails with "target
    // closed". That is the same detach, so a stream that has shown the page starts again then too,
    // a few times in a row, and ends only when the tab itself has gone.
    let failuresInARow = 0;
    const running = yield* Effect.forkIn(
      Effect.gen({ self: this }, function* () {
        yield* Effect.gen({ self: this }, function* () {
          while (!stopRequested) {
            const detached = Deferred.makeUnsafe<void>();
            const onDetach = () => {
              Deferred.doneUnsafe(detached, Effect.void);
            };
            let streamed = false;
            const attempt = this.#leaseEffect(
              (send) =>
                Effect.gen({ self: this }, function* () {
                  this.#contents.debugger.on("message", listener);
                  this.#contents.debugger.on("detach", onDetach);
                  this.#detachListeners.add(onDetach);
                  yield* Effect.gen({ self: this }, function* () {
                    yield* send("Page.startScreencast", {
                      format: "jpeg",
                      quality: options.quality,
                      maxWidth: options.maxWidth,
                      maxHeight: options.maxHeight,
                      everyNthFrame: 1,
                    });
                    live = true;
                    streamed = true;
                    failuresInARow = 0;
                    started();
                    yield* Effect.raceFirst(Deferred.await(stopped), Deferred.await(detached));
                  }).pipe(
                    Effect.ensuring(
                      Effect.gen({ self: this }, function* () {
                        this.#contents.debugger.off("message", listener);
                        this.#contents.debugger.off("detach", onDetach);
                        this.#detachListeners.delete(onDetach);
                        if (!stopRequested) return;
                        yield* send("Page.stopScreencast").pipe(Effect.ignore);
                        // The debugger can stay attached for an agent, and the page keeps an
                        // emulated size until it is told otherwise.
                        if (!releaseViewport()) return;
                        const environment = this.#appliedEnvironment(this.#environment);
                        yield* (
                          environment
                            ? this.#applyEnvironmentEffect(send, environment)
                            : this.#clearEnvironmentEffect(send)
                        ).pipe(Effect.ignore);
                      }).pipe(Effect.orDie),
                    ),
                  );
                }),
              false,
            );
            const outcome = yield* Effect.result(attempt);
            if (Result.isSuccess(outcome)) continue;
            const tabGone = this.#disposed || this.#closing || this.#contents.isDestroyed();
            if (!live || stopRequested || tabGone || (!streamed && failuresInARow >= SCREENCAST_RESTARTS)) {
              return yield* Effect.fail(outcome.failure);
            }
            if (!streamed) failuresInARow += 1;
            yield* Effect.sleep(SCREENCAST_RESTART_DELAY_MS * Math.max(1, failuresInARow));
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              pacer.stop();
              // After a failed stream, the next lease applies the environment without this size.
              releaseViewport();
            }),
          ),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (!live) Deferred.doneUnsafe(ready, Effect.fail(error));
            else if (!stopRequested) onEnded?.(error.cause);
          }),
        ),
      ),
      this.#scope,
      { startImmediately: true },
    );
    running.addObserver(() => {
      if (!live) Deferred.doneUnsafe(ready, Effect.fail(browserFailure(new Error("Browser tab was closed."))));
    });

    yield* Deferred.await(ready).pipe(
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          stop();
          yield* Fiber.interrupt(running);
        }),
      ),
    );
    return () =>
      Effect.gen(function* () {
        stop();
        yield* Fiber.await(running);
      });
  });

  readonly dispatchViewportInput = Effect.fn("BrowserCdp.dispatchViewportInput")(function* (
    this: BrowserCdpEngine,
    input: BrowserViewportInput,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect(
      (send) =>
        Effect.gen({ self: this }, function* () {
          // The page sees a paste event first, as with a real paste. The text never touches the
          // host's clipboard.
          if (input.type === "paste") {
            const world = yield* this.#focusedWorld(send);
            const result = yield* send(
              "Runtime.evaluate",
              {
                expression: `(${PASTE_EVENT_SCRIPT})(${JSON.stringify(input.text)})`,
                contextId: world.contextId,
                returnByValue: true,
              },
              world.sessionId,
            );
            if (recordValue(result.result)?.value !== false) yield* send("Input.insertText", { text: input.text });
            return;
          }
          if (input.type === "cut") {
            const world = yield* this.#focusedWorld(send);
            yield* send(
              "Runtime.evaluate",
              {
                expression: `(${CUT_SCRIPT})(${JSON.stringify(input.text)})`,
                contextId: world.contextId,
                returnByValue: true,
              },
              world.sessionId,
            );
            return;
          }
          if (input.type === "key") {
            if (input.action === "char") {
              yield* send("Input.dispatchKeyEvent", { type: "char", modifiers: input.modifiers, text: input.text });
              return;
            }
            // A client sends a character event only for a printable key, so Enter's `\r` is added here.
            // A command modifier gets none, as in `dispatchShortcut`: `Ctrl+Enter` is not a line break.
            const { text, ...keyCodes } = namedKey(input.key);
            const character = input.action === "down" && (input.modifiers & ~SHIFT_MODIFIER) === 0 ? text : undefined;
            // A letter has no key code here, so Chromium finds no editing command for Ctrl+A. The
            // command is named instead, which also reads a Mac client's Cmd+A on a Linux host.
            const selectAll =
              input.action === "down" &&
              shortcutLetter(input.key, input.code) === "a" &&
              (input.modifiers & COMMAND_MODIFIERS) !== 0 &&
              (input.modifiers & ~COMMAND_MODIFIERS) === 0;
            yield* send("Input.dispatchKeyEvent", {
              type: input.action === "up" ? "keyUp" : character === undefined ? "rawKeyDown" : "keyDown",
              modifiers: input.modifiers,
              key: input.key,
              code: input.code,
              ...keyCodes,
              ...(character === undefined ? {} : { text: character, unmodifiedText: character }),
              ...(selectAll ? { commands: ["selectAll"] } : {}),
            });
            return;
          }
          if (input.action === "wheel") {
            yield* send("Input.dispatchMouseEvent", {
              type: "mouseWheel",
              x: input.x,
              y: input.y,
              deltaX: input.deltaX,
              deltaY: input.deltaY,
              modifiers: input.modifiers,
            });
            return;
          }
          const held = this.#viewButton;
          if (input.action === "down") this.#viewButton = input.button;
          if (input.action === "up") this.#viewButton = null;
          yield* send("Input.dispatchMouseEvent", {
            type: input.action === "move" ? "mouseMoved" : input.action === "down" ? "mousePressed" : "mouseReleased",
            x: input.x,
            y: input.y,
            button: input.action === "move" ? (held ?? "none") : input.button,
            buttons:
              input.action === "down"
                ? buttonMask(input.button)
                : input.action === "move" && held
                  ? buttonMask(held)
                  : 0,
            clickCount: input.action === "move" ? 0 : input.clickCount,
            modifiers: input.modifiers,
          });
        }),
      // A paste or a cut works in the focused frame, which can be a frame in another process.
      input.type === "paste" || input.type === "cut",
    );
  });

  /**
   * The text a member's copy takes from the page, or null when it is longer than `max`. It goes back
   * to the member's own clipboard; the host's clipboard belongs to whoever sits at the host, and a
   * copy must neither read nor replace it.
   */
  readonly viewportSelectionText = Effect.fn("BrowserCdp.viewportSelectionText")(function* (
    this: BrowserCdpEngine,
    max: number,
  ): Effect.fn.Return<string | null, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const world = yield* this.#focusedWorld(send);
        const result = yield* send(
          "Runtime.evaluate",
          { expression: `(${SELECTION_TEXT_SCRIPT})(${max})`, contextId: world.contextId, returnByValue: true },
          world.sessionId,
        );
        // Null is a selection longer than `max`, which is not sent.
        const value = recordValue(result.result)?.value;
        return value === null ? null : stringValue(value);
      }),
    );
  });

  /**
   * The automation world of the frame that holds focus. The page's own world cannot reach into a
   * frame of another origin, so each frame the focus passes through names the next: the focused
   * `<iframe>` element gives its frame ID, which is a target of its own when the frame runs in
   * another process. The lease must attach frames, or such a target has no session.
   */
  readonly #focusedWorld = Effect.fn("BrowserCdp.focusedWorld")(function* (this: BrowserCdpEngine, send: SendCommand) {
    let sessionId: string | undefined;
    let contextId = yield* automationContextId(send);
    for (let depth = 0; depth < MAX_FOCUSED_FRAME_DEPTH; depth += 1) {
      const probe = yield* send(
        "Runtime.evaluate",
        { expression: FOCUSED_FRAME_SCRIPT, contextId, returnByValue: false },
        sessionId,
      );
      const objectId = stringValue(recordValue(probe.result)?.objectId);
      if (!objectId) break;
      const described = yield* send("DOM.describeNode", { objectId }, sessionId);
      yield* send("Runtime.releaseObject", { objectId }, sessionId).pipe(Effect.ignore);
      const frameId = stringValue(recordValue(described.node)?.frameId);
      if (!frameId) break;
      const target = this.#targetSessions.get(frameId);
      if (target) {
        sessionId = target.sessionId;
        contextId = yield* automationContextId(send, sessionId);
      } else {
        contextId = yield* frameAutomationContextId(send, frameId, sessionId);
      }
    }
    return { contextId, sessionId };
  });

  /**
   * Forgets the button a live view held. A view that closes during a drag sends no release, and the
   * next view's first move would otherwise drag. That move names no button, so the page ends its drag.
   */
  releaseViewButton(): void {
    this.#viewButton = null;
  }

  readonly navigate = Effect.fn("BrowserCdp.navigate")(function* (
    this: BrowserCdpEngine,
    url: string,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect(
      (send) =>
        Effect.gen({ self: this }, function* () {
          yield* send("Network.enable");
          yield* send("Network.setCacheDisabled", { cacheDisabled: true });
          yield* Effect.gen({ self: this }, function* () {
            const result = yield* send("Page.navigate", { url });
            const errorText = stringValue(result.errorText);
            if (errorText) return yield* browserFailure(new Error(`Navigation failed: ${errorText}`));
            yield* waitForLoading(this.#contents, WAIT_TIMEOUT_MS);
          }).pipe(
            Effect.ensuring(
              Effect.gen({ self: this }, function* () {
                yield* send("Network.setCacheDisabled", { cacheDisabled: false }).pipe(Effect.ignore);
                yield* send("Network.disable").pipe(Effect.ignore);
              }).pipe(Effect.orDie),
            ),
          );
        }),
      false,
    );
  });

  readonly destroy = Effect.fn("BrowserCdp.destroy")(function* (this: BrowserCdpEngine) {
    this.#disposed = true;
    yield* Scope.close(this.#scope, Exit.void);
    this.#retainDebugger = false;
    clearImmediate(this.#idleDetach);
    this.#idleDetach = undefined;
    this.#detachOwnedDebugger();
    this.#targetSessions.clear();
    this.#targets.clear();
    this.#lastSnapshot = null;
    this.#highlightSessionId = undefined;
    this.#uploadDocumentIds.clear();
  });

  readonly waitFor = Effect.fn("BrowserCdp.waitFor")(function* (
    this: BrowserCdpEngine,
    condition: {
      target?: BrowserTarget | undefined;
      text?: string | undefined;
      url?: string | undefined;
      state?: string | undefined;
    },
    timeoutMs = WAIT_TIMEOUT_MS,
  ): Effect.fn.Return<void, BrowserOperationError> {
    if (this.#namesCardValue(condition.text, condition.url))
      return yield* browserFailure(new Error("A wait cannot name a filled card value."));
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const deadline = Date.now() + clamp(timeoutMs, 1, WAIT_TIMEOUT_MS);
        const matches = () =>
          Effect.gen({ self: this }, function* () {
            let matched = true;
            if (condition.url) matched &&= this.#contents.getURL().includes(condition.url);
            const text = condition.text;
            if (text) {
              matched &&= yield* pageContainsText(send, this.#snapshotTargets(), text, deadline);
            }
            const target = condition.target;
            if (target) {
              yield* Effect.gen({ self: this }, function* () {
                yield* this.#resolveTargetEffect(send, target, deadline, true);
              }).pipe(
                Effect.catch(() =>
                  Effect.sync(() => {
                    matched = false;
                  }),
                ),
              );
            }
            if (condition.state === "load") matched &&= !this.#contents.isLoading();
            if (condition.state === "domcontentloaded") {
              const contextId = yield* automationContextId(send);
              const result = yield* send("Runtime.evaluate", {
                expression: "document.readyState !== 'loading'",
                contextId,
                returnByValue: true,
              });
              matched &&= recordValue(result.result)?.value === true;
            }
            return matched;
          });
        while (true) {
          if (yield* matches()) {
            if (condition.state !== "dom-quiet") return;
            yield* waitForDomQuietAcrossTargets(send, this.#snapshotTargets(), deadline - Date.now()).pipe(
              Effect.catch((failure) =>
                browserSync(() => {
                  const error = failure.cause;
                  if (error instanceof Error && error.message === "DOM did not become quiet.") {
                    throw new Error("Browser wait condition timed out.");
                  }
                  throw error;
                }),
              ),
            );
            if (yield* matches()) return;
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) return yield* browserFailure(new Error("Browser wait condition timed out."));
          yield* waitForPageSignal(this.#contents, Math.min(remaining, 500));
        }
      }),
    );
  });

  readonly evaluate = Effect.fn("BrowserCdp.evaluate")(function* (
    this: BrowserCdpEngine,
    expression: string,
    awaitPromise = true,
    timeoutMs = ACTION_TIMEOUT_MS,
  ): Effect.fn.Return<BrowserJsonValue, BrowserOperationError> {
    return yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        // No `Runtime.enable`: Runtime.evaluate does not need it. While it is on, Chromium serializes
        // each console argument for DevTools, and bot checks (DataDome, rebrowser) see that from the
        // page and block the agent.
        const result = yield* send("Runtime.evaluate", {
          expression,
          awaitPromise,
          returnByValue: true,
          userGesture: true,
          timeout: clamp(timeoutMs, 1, WAIT_TIMEOUT_MS),
          disableBreaks: true,
        });
        const exception = recordValue(result.exceptionDetails);
        if (exception) {
          const description = exceptionDescription(exception);
          return yield* browserFailure(
            new Error(
              `Browser evaluation failed: ${description}${/has already been declared/u.test(description) ? ` ${BROWSER_SCOPE_HINT}` : ""}`,
            ),
          );
        }
        const remoteObject = recordValue(result.result);
        if (!remoteObject || !("value" in remoteObject) || "unserializableValue" in remoteObject) {
          return yield* browserFailure(new Error(BROWSER_VALUE_NOT_JSON));
        }
        const value = remoteObject.value;
        let serialized: string | undefined;
        try {
          serialized = JSON.stringify(value);
        } catch {
          return yield* browserFailure(new Error(BROWSER_VALUE_NOT_JSON));
        }
        if (serialized === undefined) return yield* browserFailure(new Error(BROWSER_VALUE_NOT_JSON));
        const bytes = Buffer.byteLength(serialized, "utf8");
        if (bytes > MAX_RESULT_BYTES) {
          return yield* browserFailure(
            new Error(`Browser evaluation result exceeds 64 KB (${bytes} bytes). ${BROWSER_VALUE_TOO_LARGE}`),
          );
        }
        // `serialized` is the value the caller receives, so parse that rather than asserting over
        // `value`: JSON.stringify already dropped anything a JSON value cannot hold.
        const jsonValue: BrowserJsonValue = yield* browserSync(() => JSON.parse(serialized));
        return jsonValue;
      }),
    );
  });

  readonly settle = Effect.fn("BrowserCdp.settle")(function* (
    this: BrowserCdpEngine,
    timeoutMs = ACTION_TIMEOUT_MS,
    since = Date.now(),
  ): Effect.fn.Return<void, BrowserOperationError> {
    const deadline = Date.now() + timeoutMs;
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        // A form submission or a scripted redirect starts its navigation after the input that caused
        // it returns, so the quiet wait can run in the document that is going away. Chromium rejects
        // that evaluation when the page navigates. The navigation is the result of the action, not a
        // failure of it: wait for the next document instead of reporting an error, because the
        // caller then stops the load and leaves the tab on an empty document. The old document can
        // also become quiet while the server prepares the next one. A page that never becomes quiet
        // and changes its URL in place (`replaceState`) loads no new document, so it keeps the short
        // quiet limit.
        while (true) {
          const navigationGeneration = this.#navigationGeneration;
          if (this.#contents.isLoading()) yield* this.#waitForDocumentReady(deadline);
          const [contexts] = yield* Effect.all(
            [
              watchDomAcrossTargets(send, this.#snapshotTargets(), Math.min(deadline - Date.now(), 1_500)),
              this.#waitForQuietRequests(since, deadline),
            ],
            { concurrency: "unbounded" },
          );
          const quiet = yield* waitForDomQuietAcrossTargets(
            send,
            this.#snapshotTargets(),
            Math.min(deadline - Date.now(), 1_500),
            {
              contexts,
              floorMs: this.#requestQuietFloorMs(since),
              replaced: () => navigationGeneration !== this.#navigationGeneration || !this.#documentReady(),
            },
          ).pipe(
            Effect.as(true),
            Effect.catch((failure) =>
              browserSync(() => {
                const error = failure.cause;
                if (error instanceof Error && error.message === "DOM did not become quiet.") return true;
                if (navigationGeneration !== this.#navigationGeneration || !this.#documentReady()) return false;
                throw error;
              }),
            ),
          );
          const navigating = yield* browserSync(
            () => navigationGeneration !== this.#navigationGeneration && !this.#documentReady(),
          );
          if (Date.now() >= deadline || (quiet && !navigating)) return;
        }
      }),
    );
  });

  #documentReady(): boolean {
    return this.#readyDocument === this.#documentGeneration || !this.#contents.isLoading();
  }

  #waitForDocumentReady(deadline: number): Effect.Effect<void, BrowserOperationError> {
    return Effect.gen({ self: this }, function* () {
      if (this.#documentReady()) return;
      const ready = yield* waitForDocumentSignal(this.#contents, Math.max(1, deadline - Date.now()), () =>
        this.#documentReady(),
      );
      if (!ready) yield* waitForLoading(this.#contents, 1);
    });
  }

  #waitForQuietRequests(since: number, deadline: number): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const busyUntil = Math.min(deadline, Date.now() + REQUEST_BUSY_MS);
      while (!this.#requestsQuiet(since, busyUntil)) yield* Effect.sleep(REQUEST_POLL_MS);
    });
  }

  #requestQuietFloorMs(since: number): number {
    if (this.#contents.isDestroyed()) return 0;
    const { changedAt } = this.#pageRequests.state(this.#contents.id, since);
    return DOM_QUIET_MS - (Date.now() - changedAt);
  }

  #requestsQuiet(since: number, busyUntil: number): boolean {
    const now = Date.now();
    if (now >= busyUntil || this.#contents.isDestroyed()) return true;
    const state = this.#pageRequests.state(this.#contents.id, since);
    return state.pending === 0 && now - state.changedAt >= REQUEST_QUIET_MS;
  }

  readonly stopLoading = Effect.fn("BrowserCdp.stopLoading")(function* (
    this: BrowserCdpEngine,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* stopLoadingAndWait(this.#contents);
  });

  readonly highlight = Effect.fn("BrowserCdp.highlight")(function* (
    this: BrowserCdpEngine,
    target: BrowserTarget,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* this.#leaseEffect((send) =>
      Effect.gen({ self: this }, function* () {
        const resolved = yield* this.#resolveElementEffect(send, target);
        yield* send("Overlay.enable", {}, resolved.sessionId);
        yield* send(
          "Overlay.highlightNode",
          {
            backendNodeId: resolved.backendNodeId,
            highlightConfig: {
              showInfo: false,
              contentColor: { r: 59, g: 130, b: 246, a: 0.12 },
              borderColor: { r: 59, g: 130, b: 246, a: 0.95 },
            },
          },
          resolved.sessionId,
        );
        this.#highlightSessionId = resolved.sessionId;
      }),
    );
  });

  readonly hideHighlight = Effect.fn("BrowserCdp.hideHighlight")(function* (
    this: BrowserCdpEngine,
  ): Effect.fn.Return<void, BrowserOperationError> {
    const sessionId = this.#highlightSessionId;
    this.#highlightSessionId = undefined;
    yield* this.#leaseEffect((send) => send("Overlay.hideHighlight", {}, sessionId).pipe(Effect.asVoid));
  });

  readonly #resolveElementEffect = Effect.fn("BrowserCdp.resolveElement")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    target: BrowserTarget,
    deadline?: number,
  ): Effect.fn.Return<{ backendNodeId: number; sessionId?: string | undefined }, BrowserOperationError> {
    const resolved = yield* this.#resolveTargetEffect(send, target, deadline);
    if (!resolved.backendNodeId)
      return yield* browserFailure(new Error("This operation requires an element target, not coordinates."));
    return {
      backendNodeId: resolved.backendNodeId,
      ...(resolved.sessionId === undefined ? {} : { sessionId: resolved.sessionId }),
    };
  });

  readonly #resolveTargetEffect = Effect.fn("BrowserCdp.resolveTarget")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    target: BrowserTarget,
    deadline?: number,
    allowNonActionableRole = false,
  ): Effect.fn.Return<
    { backendNodeId?: number; sessionId?: string | undefined; x: number; y: number },
    BrowserOperationError
  > {
    if (
      this.#namesCardValue(
        target.kind === "role" ? target.name : undefined,
        target.kind === "text" ? target.text : undefined,
        target.kind === "css" ? target.selector : undefined,
      )
    )
      return yield* browserFailure(new Error("A target cannot name a filled card value."));
    if (target.kind === "point") {
      const metrics = yield* send("Page.getLayoutMetrics");
      const viewport = recordValue(metrics.cssLayoutViewport);
      const width = numberValue(viewport?.clientWidth);
      const height = numberValue(viewport?.clientHeight);
      if (target.x < 0 || target.y < 0 || target.x >= width || target.y >= height) {
        return yield* browserFailure(new Error(`Point target is outside the current viewport (${width}x${height}).`));
      }
      return { x: target.x, y: target.y };
    }
    if (target.kind === "ref") {
      if (!this.#lastSnapshot || target.revision !== this.#lastSnapshot.revision) {
        return yield* browserFailure(new Error("Stale browser reference. Take a fresh snapshot before acting."));
      }
      const record = this.#targets.get(target.ref);
      const sessionId = record?.targetId ? this.#targetSessions.get(record.targetId)?.sessionId : undefined;
      // A frame in another process that went away: its node id can name another node in the page's session.
      if (!record || (record.targetId && sessionId === undefined))
        return yield* browserFailure(new Error("Element reference is no longer available. Take a fresh snapshot."));
      if (deadline !== undefined) {
        yield* browserSync(() => assertBeforeDeadline(deadline));
        const current = yield* this.#targetFingerprint(send, record.backendNodeId, sessionId).pipe(
          Effect.catch(() => Effect.succeed(null)),
        );
        yield* browserSync(() => assertBeforeDeadline(deadline));
        if (!current?.visible) return yield* browserFailure(new Error("Element reference is no longer visible."));
        if (
          current.role !== record.element.role ||
          current.name !== record.element.name ||
          current.tag !== record.element.tag ||
          current.visibleText !== record.visibleText
        ) {
          return yield* browserFailure(new Error("Stale browser reference. The target changed after the snapshot."));
        }
      }
      return {
        backendNodeId: record.backendNodeId,
        ...(sessionId === undefined ? {} : { sessionId }),
        x: 0,
        y: 0,
      };
    }
    if (target.kind === "css") {
      const matches: Array<{ objectId: string; sessionId?: string | undefined }> = [];
      let ambiguous = false;
      yield* Effect.gen({ self: this }, function* () {
        for (const capture of this.#snapshotTargets(Number.POSITIVE_INFINITY)) {
          const match = yield* cssObjectMatch(send, target.selector, capture.sessionId).pipe(
            skipGoneFrame(capture.sessionId, { ambiguous: false, objectId: undefined }),
          );
          ambiguous ||= match.ambiguous;
          if (match.objectId)
            matches.push({
              objectId: match.objectId,
              ...(capture.sessionId === undefined ? {} : { sessionId: capture.sessionId }),
            });
        }
      }).pipe(
        Effect.catch((operationFailure) =>
          Effect.gen({ self: this }, function* () {
            const error = operationFailure.cause;
            yield* Effect.all(
              matches
                .map((match) =>
                  send("Runtime.releaseObject", { objectId: match.objectId }, match.sessionId).pipe(Effect.ignore),
                )
                .map((operation) => Effect.exit(operation)),
              { concurrency: "unbounded" },
            );
            return yield* browserFailure(error);
          }),
        ),
      );
      if (ambiguous || matches.length > 1) {
        yield* Effect.all(
          matches
            .map((match) =>
              send("Runtime.releaseObject", { objectId: match.objectId }, match.sessionId).pipe(Effect.ignore),
            )
            .map((operation) => Effect.exit(operation)),
          { concurrency: "unbounded" },
        );
        return yield* browserFailure(new Error(`CSS selector is ambiguous (at least 2 matches): ${target.selector}`));
      }
      const match = matches[0];
      if (!match) return yield* browserFailure(new Error(`No element matches CSS selector: ${target.selector}`));
      return yield* Effect.gen({ self: this }, function* () {
        const described = yield* send("DOM.describeNode", { objectId: match.objectId, depth: 0 }, match.sessionId);
        const describedNode = recordValue(described.node);
        const backendNodeId = numberValue(describedNode?.backendNodeId);
        if (!backendNodeId)
          return yield* browserFailure(new Error(`Unable to resolve CSS selector: ${target.selector}`));
        return {
          backendNodeId,
          ...(match.sessionId === undefined ? {} : { sessionId: match.sessionId }),
          x: 0,
          y: 0,
        };
      }).pipe(
        Effect.ensuring(
          Effect.gen({ self: this }, function* () {
            yield* send("Runtime.releaseObject", { objectId: match.objectId }, match.sessionId).pipe(Effect.ignore);
          }).pipe(Effect.orDie),
        ),
      );
    }
    const navigationGeneration = this.#navigationGeneration;
    const candidates: SemanticMatch[] = [];
    const seen = new Set<string>();
    for (const capture of this.#snapshotTargets(Number.POSITIVE_INFINITY)) {
      for (const candidate of yield* semanticAxMatches(send, capture, target, allowNonActionableRole, deadline).pipe(
        skipGoneFrame(capture.sessionId, []),
      )) {
        const key = `${capture.targetId ?? "main"}:${candidate.backendNodeId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(candidate);
        if (candidates.length >= 2) break;
      }
      if (candidates.length >= 2) break;
      if (target.kind === "text") {
        const objectIds = yield* visibleTextObjectMatches(send, capture, target, deadline).pipe(
          skipGoneFrame(capture.sessionId, []),
        );
        yield* Effect.gen({ self: this }, function* () {
          for (const objectId of objectIds) {
            const described = yield* send("DOM.describeNode", { objectId, depth: 0 }, capture.sessionId).pipe(
              skipGoneFrame(capture.sessionId, undefined),
            );
            if (!described) continue;
            const node = recordValue(described.node);
            const backendNodeId = numberValue(node?.backendNodeId);
            if (!backendNodeId) continue;
            const key = `${capture.targetId ?? "main"}:${backendNodeId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            candidates.push({
              backendNodeId,
              ...(capture.sessionId === undefined ? {} : { sessionId: capture.sessionId }),
              ...(capture.targetId === undefined ? {} : { targetId: capture.targetId }),
              role: fallbackRole(node ?? {}),
              name: target.text,
            });
            if (candidates.length >= 2) break;
          }
        }).pipe(
          Effect.ensuring(
            Effect.gen({ self: this }, function* () {
              yield* Effect.all(
                objectIds
                  .map((objectId) => send("Runtime.releaseObject", { objectId }, capture.sessionId).pipe(Effect.ignore))
                  .map((operation) => Effect.exit(operation)),
                { concurrency: "unbounded" },
              );
            }).pipe(Effect.orDie),
          ),
        );
      }
      if (candidates.length >= 2) break;
    }
    if (navigationGeneration !== this.#navigationGeneration) {
      return yield* browserFailure(
        new Error("Page navigated during semantic target collection. Take a fresh snapshot."),
      );
    }
    const [found] = candidates;
    if (!found) return yield* browserFailure(new Error(`No element matches ${describeBrowserTarget(target)}.`));
    if (candidates.length > 1) {
      const sample = candidates
        .slice(0, 5)
        .map(
          (candidate) =>
            `${candidate.targetId ?? "main"}:${candidate.backendNodeId} ${candidate.role} “${candidate.name.slice(0, 80)}”`,
        )
        .join("; ");
      return yield* browserFailure(new Error(`Target is ambiguous (at least 2 matches). Candidates: ${sample}`));
    }
    return {
      backendNodeId: found.backendNodeId,
      ...(found.sessionId === undefined ? {} : { sessionId: found.sessionId }),
      x: 0,
      y: 0,
    };
  });

  readonly #targetFingerprint = Effect.fn("BrowserCdp.targetFingerprint")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    backendNodeId: number,
    sessionId?: string,
  ): Effect.fn.Return<
    { role: string; name: string; tag: string; visibleText: string; visible: boolean },
    BrowserOperationError
  > {
    const [description, partialAxTree, pageState] = yield* Effect.all(
      [
        send("DOM.describeNode", { backendNodeId, depth: 0 }, sessionId),
        send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: false }, sessionId),
        this.#callOnNode(
          send,
          backendNodeId,
          String.raw`function() {
          if (this.nodeType !== 1 || !this.isConnected || this.getClientRects().length === 0) return null;
          let element = this;
          while (element) {
            if (element.hidden || element.inert || String(element.getAttribute('aria-hidden')).toLowerCase() === 'true') return null;
            const style = getComputedStyle(element);
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden' || style.opacity === '0') return null;
            const parent = element.parentElement;
            if (parent) element = parent;
            else {
              const root = element.getRootNode();
              element = root?.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? root.host : null;
            }
          }
          return { visibleText: String(this.innerText ?? this.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) };
        }`,
          [],
          sessionId,
        ),
      ],
      { concurrency: "unbounded" },
    );
    const node = recordValue(description.node);
    const axNodes = Array.isArray(partialAxTree.nodes) ? partialAxTree.nodes.filter(isRecord) : [];
    const ax = axNodes.find((candidate) => numberValue(candidate.backendDOMNodeId) === backendNodeId) ?? axNodes[0];
    const state = recordValue(pageState);
    return {
      role: ax ? axValue(ax.role).toLowerCase() || fallbackRole(node ?? {}) : fallbackRole(node ?? {}),
      name: ax ? axValue(ax.name).slice(0, 500) : "",
      tag: (stringValue(node?.localName) || stringValue(node?.nodeName)).toLowerCase(),
      visibleText: stringValue(state?.visibleText),
      visible: state !== undefined,
    };
  });

  readonly #targetPointEffect = Effect.fn("BrowserCdp.targetPoint")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    target: BrowserTarget,
    hitTest: boolean,
    scrollIntoView = true,
    deadline?: number,
  ): Effect.fn.Return<{ x: number; y: number; sessionId?: string | undefined }, BrowserOperationError> {
    const resolved = yield* this.#resolveTargetEffect(send, target, deadline);
    yield* browserSync(() => assertBeforeDeadline(deadline));
    if (!resolved.backendNodeId) return { x: resolved.x, y: resolved.y };
    return yield* this.#elementPointEffect(send, resolved.backendNodeId, hitTest, resolved.sessionId, scrollIntoView);
  });

  readonly #elementPointEffect = Effect.fn("BrowserCdp.elementPoint")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    backendNodeId: number,
    hitTest: boolean,
    sessionId?: string,
    scrollIntoView = true,
  ): Effect.fn.Return<{ x: number; y: number; sessionId?: string | undefined }, BrowserOperationError> {
    if (scrollIntoView) yield* send("DOM.scrollIntoViewIfNeeded", { backendNodeId }, sessionId);
    const box = yield* send("DOM.getBoxModel", { backendNodeId }, sessionId);
    const model = recordValue(box.model);
    const quad = Array.isArray(model?.content) ? model.content.filter(isFiniteNumber) : [];
    if (quad.length < 8) return yield* browserFailure(new Error("Element has no visible clickable bounds."));
    const metrics = yield* send("Page.getLayoutMetrics", {}, sessionId);
    const viewport = recordValue(metrics.cssLayoutViewport);
    const viewportWidth = numberValue(viewport?.clientWidth);
    const viewportHeight = numberValue(viewport?.clientHeight);
    const corners = quad.slice(0, 8);
    const xs = corners.filter((_, index) => index % 2 === 0);
    const ys = corners.filter((_, index) => index % 2 === 1);
    const left = Math.max(0, Math.min(...xs));
    const right = Math.min(viewportWidth - 1, Math.max(...xs));
    const top = Math.max(0, Math.min(...ys));
    const bottom = Math.min(viewportHeight - 1, Math.max(...ys));
    if (viewportWidth <= 0 || viewportHeight <= 0 || right < left || bottom < top) {
      return yield* browserFailure(new Error("Element has no visible clickable bounds."));
    }
    const insetX = Math.min(4, Math.max(0, (right - left) / 4));
    const insetY = Math.min(4, Math.max(0, (bottom - top) / 4));
    const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const session = sessionId === undefined ? {} : { sessionId };
    if (!hitTest) return { ...center, ...session };
    const points = uniquePoints([
      center,
      { x: left + insetX, y: top + insetY },
      { x: right - insetX, y: top + insetY },
      { x: left + insetX, y: bottom - insetY },
      { x: right - insetX, y: bottom - insetY },
    ]);
    let blockerId = 0;
    for (const point of points) {
      const hit = yield* send(
        "DOM.getNodeForLocation",
        { x: Math.round(point.x), y: Math.round(point.y), includeUserAgentShadowDOM: true },
        sessionId,
      );
      const hitId = numberValue(hit.backendNodeId);
      if (hitId && (yield* hitActivatesTarget(send, hitId, backendNodeId, sessionId))) {
        return { ...point, ...session };
      }
      blockerId ||= hitId;
    }
    if (!blockerId) return yield* browserFailure(new Error("Element has no visible clickable point."));
    const blocker = yield* send("DOM.describeNode", { backendNodeId: blockerId, depth: 0 }, sessionId);
    const node = recordValue(blocker.node);
    const name = stringValue(node?.nodeName).toLowerCase() || "element";
    return yield* browserFailure(
      new Error(
        `Target is covered by ${name} (backendNodeId ${blockerId}). Dismiss the covering layer or choose a visible point.`,
      ),
    );
  });

  /**
   * The frames of this tab's own session whose origin is another one of the same site as `origin`, such
   * as `login.example.com` in a page of `www.example.com`: frame id to origin. A frame of another site is
   * left out, and so is anything below it.
   */
  readonly #sameSiteFrameOrigins = Effect.fn("BrowserCdp.sameSiteFrameOrigins")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    origin: string,
  ): Effect.fn.Return<Map<string, string>, BrowserOperationError> {
    const tree = yield* send("Page.getFrameTree", {}).pipe(Effect.catch(() => Effect.succeed({})));
    return allowedFrames(origin, tree);
  });

  /**
   * The password fields in frames of the same site as `origin` whose document the page's own script cannot
   * read (a frame of another origin). Read through the debugger; only visible, enabled fields count.
   */
  readonly #detectFramePasswordFields = Effect.fn("BrowserCdp.detectFramePasswordFields")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    origin: string,
  ): Effect.fn.Return<Array<{ backendNodeId: number; frameId: string }>, BrowserOperationError> {
    const frames = yield* this.#sameSiteFrameOrigins(send, origin);
    if (frames.size < 2) return [];
    const document = yield* send("DOM.getDocument", { depth: -1, pierce: true });
    const candidates = framePasswordNodes(document, frames);
    const usable: Array<{ backendNodeId: number; frameId: string }> = [];
    for (const node of candidates) {
      const ok = yield* this.#callOnNode(
        send,
        node.backendNodeId,
        `function() {
          if (!this.isConnected || this.disabled || this.readOnly || this.getClientRects().length === 0) return false;
          const style = this.ownerDocument.defaultView?.getComputedStyle(this);
          return !style || (style.visibility !== 'hidden' && style.display !== 'none');
        }`,
        [],
        undefined,
        node.frameId,
      ).pipe(Effect.catch(() => Effect.succeed(false)));
      if (ok === true) usable.push(node);
    }
    // One document's fields only, the last two of it: a password and its confirm field.
    const first = usable[0];
    if (!first) return [];
    return usable.filter((node) => node.frameId === first.frameId).slice(-2);
  });

  /** The password fields that `DETECT_PASSWORD_FIELDS_SCRIPT` finds, with the frame of each. */
  readonly #detectPasswordFields = Effect.fn("BrowserCdp.detectPasswordFields")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    origin: string,
  ): Effect.fn.Return<Array<{ backendNodeId: number; frameId?: string | undefined }>, BrowserOperationError> {
    const inPage = yield* this.#detectOwnPasswordFields(send);
    return inPage.length > 0 ? inPage : yield* this.#detectFramePasswordFields(send, origin);
  });

  readonly #detectOwnPasswordFields = Effect.fn("BrowserCdp.detectOwnPasswordFields")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
  ): Effect.fn.Return<Array<{ backendNodeId: number; frameId?: string | undefined }>, BrowserOperationError> {
    const contextId = yield* automationContextId(send);
    const evaluated = yield* send("Runtime.evaluate", {
      expression: DETECT_PASSWORD_FIELDS_SCRIPT,
      contextId,
      returnByValue: false,
    });
    const arrayId = stringValue(recordValue(evaluated.result)?.objectId);
    if (!arrayId) return [];
    const objectIds: string[] = [arrayId];
    return yield* Effect.gen({ self: this }, function* () {
      const listed = yield* send("Runtime.getProperties", { objectId: arrayId, ownProperties: true });
      const items = new Map<number, string>();
      for (const property of Array.isArray(listed.result) ? listed.result.filter(isRecord) : []) {
        const index = Number(stringValue(property.name));
        const objectId = stringValue(recordValue(property.value)?.objectId);
        if (Number.isInteger(index) && objectId) {
          items.set(index, objectId);
          objectIds.push(objectId);
        }
      }
      const fields: Array<{ backendNodeId: number; frameId?: string | undefined }> = [];
      for (const index of [...items.keys()].filter((key) => key % 2 === 0).sort((a, b) => a - b)) {
        const described = yield* send("DOM.describeNode", { objectId: items.get(index) });
        const backendNodeId = numberValue(recordValue(described.node)?.backendNodeId);
        if (!backendNodeId) continue;
        const frameObject = items.get(index + 1);
        const frameId = frameObject
          ? stringValue(recordValue((yield* send("DOM.describeNode", { objectId: frameObject })).node)?.frameId)
          : "";
        fields.push({ backendNodeId, ...(frameId ? { frameId } : {}) });
      }
      return fields;
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          for (const objectId of objectIds) yield* send("Runtime.releaseObject", { objectId }).pipe(Effect.ignore);
        }).pipe(Effect.orDie),
      ),
    );
  });

  /** The confirm field of the password field, by `CONFIRM_PASSWORD_SCRIPT`, or null. */
  readonly #confirmPasswordField = Effect.fn("BrowserCdp.confirmPasswordField")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    backendNodeId: number,
  ): Effect.fn.Return<number | null, BrowserOperationError> {
    const executionContextId = yield* automationContextId(send);
    const resolved = yield* send("DOM.resolveNode", { backendNodeId, executionContextId });
    const objectId = stringValue(recordValue(resolved.object)?.objectId);
    if (!objectId) return null;
    const result = yield* send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: CONFIRM_PASSWORD_SCRIPT,
      returnByValue: false,
    });
    yield* send("Runtime.releaseObject", { objectId }).pipe(Effect.ignore);
    const found = stringValue(recordValue(result.result)?.objectId);
    if (!found) return null;
    const described = yield* send("DOM.describeNode", { objectId: found, depth: 0 });
    yield* send("Runtime.releaseObject", { objectId: found }).pipe(Effect.ignore);
    const confirm = numberValue(recordValue(described.node)?.backendNodeId);
    return confirm > 0 && confirm !== backendNodeId ? confirm : null;
  });

  readonly #callOnNode = Effect.fn("BrowserCdp.callOnNode")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    backendNodeId: number,
    declaration: string,
    args: unknown[],
    sessionId?: string,
    /** The frame that holds the node, when it is not the page's own: the node resolves in that frame's world. */
    frameId?: string,
  ): Effect.fn.Return<unknown, BrowserOperationError> {
    const executionContextId = frameId
      ? yield* frameAutomationContextId(send, frameId, sessionId)
      : yield* automationContextId(send, sessionId);
    const resolved = yield* send("DOM.resolveNode", { backendNodeId, executionContextId }, sessionId);
    const objectId = stringValue(recordValue(resolved.object)?.objectId);
    if (!objectId) return yield* browserFailure(new Error("Element is no longer attached to the document."));
    return yield* Effect.gen({ self: this }, function* () {
      const result = yield* send(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: declaration,
          arguments: args.map((value) => ({ value })),
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        },
        sessionId,
      );
      const exception = recordValue(result.exceptionDetails);
      if (exception) return yield* browserFailure(new Error(exceptionDescription(exception)));
      return recordValue(result.result)?.value;
    }).pipe(
      Effect.ensuring(
        Effect.gen({ self: this }, function* () {
          yield* send("Runtime.releaseObject", { objectId }, sessionId).pipe(Effect.ignore);
        }).pipe(Effect.orDie),
      ),
    );
  });

  readonly #optionBackendNodeIdEffect = Effect.fn("BrowserCdp.optionBackendNodeId")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    selectBackendNodeId: number,
    optionIndex: number,
    sessionId?: string,
  ): Effect.fn.Return<number, BrowserOperationError> {
    const executionContextId = yield* automationContextId(send, sessionId);
    const select = yield* send(
      "DOM.resolveNode",
      { backendNodeId: selectBackendNodeId, executionContextId },
      sessionId,
    );
    const selectObjectId = stringValue(recordValue(select.object)?.objectId);
    if (!selectObjectId)
      return yield* browserFailure(new Error("Select element is no longer attached to the document."));
    let optionObjectId = "";
    return yield* Effect.gen({ self: this }, function* () {
      const option = yield* send(
        "Runtime.callFunctionOn",
        {
          objectId: selectObjectId,
          functionDeclaration: "function(index) { return this.options[index]; }",
          arguments: [{ value: optionIndex }],
          returnByValue: false,
        },
        sessionId,
      );
      optionObjectId = stringValue(recordValue(option.result)?.objectId);
      if (!optionObjectId) return yield* browserFailure(new Error("Requested select option is no longer available."));
      const described = yield* send("DOM.describeNode", { objectId: optionObjectId, depth: 0 }, sessionId);
      const backendNodeId = numberValue(recordValue(described.node)?.backendNodeId);
      if (!backendNodeId)
        return yield* browserFailure(new Error("Requested select option is no longer attached to the document."));
      return backendNodeId;
    }).pipe(
      Effect.ensuring(
        Effect.gen({ self: this }, function* () {
          yield* Effect.all(
            [
              optionObjectId ? send("Runtime.releaseObject", { objectId: optionObjectId }, sessionId) : Effect.void,
              send("Runtime.releaseObject", { objectId: selectObjectId }, sessionId),
            ].map((operation) => Effect.exit(operation)),
            { concurrency: "unbounded" },
          );
        }).pipe(Effect.orDie),
      ),
    );
  });

  #snapshotTargets(limit = MAX_SNAPSHOT_FRAMES): SnapshotTarget[] {
    return [
      {},
      ...[...this.#targetSessions.entries()]
        .slice(0, Math.max(0, limit - 1))
        .map(([targetId, target]) => ({ ...target, targetId })),
    ];
  }

  readonly #leaseEffect = Effect.fn("BrowserCdp.lease")(function* <T>(
    this: BrowserCdpEngine,
    operation: (send: SendCommand) => Effect.Effect<T, BrowserOperationError>,
    attachFrames = true,
  ): Effect.fn.Return<T, BrowserOperationError> {
    if (this.#disposed || this.#closing || this.#contents.isDestroyed())
      return yield* browserFailure(new Error("Browser tab was closed."));
    if (!this.#contents.debugger.isAttached()) {
      yield* browserSync(() => this.#contents.debugger.attach("1.3"));
      this.#ownsDebugger = true;
    }
    this.#activeLeases += 1;
    const send: SendCommand = (method, params = {}, sessionId) =>
      Effect.gen({ self: this }, function* () {
        const result = yield* browserCall(() => this.#contents.debugger.sendCommand(method, params, sessionId)).pipe(
          // Chromium can end a frame's session and send no detach event for it. Forget that session.
          Effect.tapError((failure) =>
            Effect.sync(() => {
              if (sessionId !== undefined && isSessionGone(failure)) this.#forgetTargetSession(sessionId);
            }),
          ),
        );
        if (!isDynamicRecord(result))
          return yield* browserFailure(new Error(`CDP ${method} returned an invalid result.`));
        return result;
      });
    return yield* Effect.gen({ self: this }, function* () {
      yield* send("Emulation.setFocusEmulationEnabled", { enabled: true });
      if (attachFrames) {
        yield* send("Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
          filter: [{ type: "iframe", exclude: false }],
        }).pipe(Effect.ignore);
      }
      const environment = this.#appliedEnvironment(this.#environment);
      if (environment) yield* this.#applyEnvironmentEffect(send, environment);
      return yield* operation(send);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          this.#activeLeases -= 1;
          this.#releaseIdleDebugger();
        }),
      ),
    );
  });

  /**
   * A lease can end inside a CDP message: a command fails while Chromium detaches the frame sessions of
   * a committing navigation. A detach there frees the sessions that Chromium still uses, and the main
   * process crashes. Detach on a later task, if the debugger is still idle then.
   */
  #releaseIdleDebugger(): void {
    if (!this.#debuggerIdle() || this.#idleDetach) return;
    this.#idleDetach = setImmediate(() => {
      this.#idleDetach = undefined;
      if (this.#debuggerIdle()) this.#detachOwnedDebugger();
    });
  }

  #debuggerIdle(): boolean {
    return this.#activeLeases === 0 && !this.#retainDebugger;
  }

  #detachOwnedDebugger(): void {
    if (!this.#ownsDebugger) return;
    this.#ownsDebugger = false;
    this.#clearDebuggerSessions();
    if (this.#closing || this.#contents.isDestroyed() || !this.#contents.debugger.isAttached()) return;
    this.#contents.debugger.detach();
    for (const listener of [...this.#detachListeners]) listener();
  }

  #clearDebuggerSessions(): void {
    this.#targetSessions.clear();
    this.#highlightSessionId = undefined;
  }

  readonly #applyEnvironmentEffect = Effect.fn("BrowserCdp.applyEnvironment")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
    environment: BrowserEnvironment,
  ): Effect.fn.Return<void, BrowserOperationError> {
    if (environment.viewport.mode === "fill") {
      yield* send("Emulation.clearDeviceMetricsOverride");
    } else {
      yield* send("Emulation.setDeviceMetricsOverride", {
        width: environment.viewport.width,
        height: environment.viewport.height,
        deviceScaleFactor: environment.viewport.deviceScaleFactor,
        // Viewport presets deliberately do not alter browser identity or mobile page semantics.
        mobile: false,
        screenWidth: environment.viewport.width,
        screenHeight: environment.viewport.height,
      });
    }
    const features: Array<{ name: string; value: string }> = [];
    if (environment.colorScheme !== "system") {
      features.push({ name: "prefers-color-scheme", value: environment.colorScheme });
    }
    if (environment.reducedMotion) features.push({ name: "prefers-reduced-motion", value: "reduce" });
    yield* send("Emulation.setEmulatedMedia", { features });
  });

  readonly #clearEnvironmentEffect = Effect.fn("BrowserCdp.clearEnvironment")(function* (
    this: BrowserCdpEngine,
    send: SendCommand,
  ): Effect.fn.Return<void, BrowserOperationError> {
    yield* send("Emulation.clearDeviceMetricsOverride");
    yield* send("Emulation.setEmulatedMedia", { features: [] });
  });

  /**
   * The environment the page gets: the tab's own, with the page size of the newest view that asked
   * for one when the tab fills its panel. A size the agent set for the tab is not replaced.
   */
  #appliedEnvironment(environment: BrowserEnvironment | null): BrowserEnvironment | null {
    const viewport = this.#viewViewports.at(-1);
    if (!viewport || environment?.viewport.mode === "custom") return environment;
    return {
      colorScheme: environment?.colorScheme ?? "system",
      reducedMotion: environment?.reducedMotion ?? false,
      // A scale of 0 keeps the display's own, so the page stays sharp on the host's screen.
      viewport: { mode: "custom", width: viewport.width, height: viewport.height, deviceScaleFactor: 0, preset: null },
    };
  }
}

function assertTypingProgressBeforeDeadline(deadline: number | undefined, sent: number, total: number): void {
  if (deadline === undefined || Date.now() < deadline) return;
  throw new Error(
    `Browser typing timed out after ${sent} of ${total} characters reached the page. The page kept them. Read the page before sending the rest, or the repeated part is entered twice.`,
  );
}

function readViewport(metrics: CdpResult, environment: BrowserEnvironment): BrowserEnvironment["viewport"] {
  const viewport = recordValue(metrics.cssLayoutViewport);
  return {
    ...environment.viewport,
    width: Math.round(numberValue(viewport?.clientWidth) || environment.viewport.width),
    height: Math.round(numberValue(viewport?.clientHeight) || environment.viewport.height),
  };
}

function uniquePoints(points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  const seen = new Set<string>();
  return points.filter((point) => {
    const key = `${Math.round(point.x)}:${Math.round(point.y)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const hitActivatesTarget = Effect.fn("Browser.hitActivatesTarget")(function* (
  send: SendCommand,
  candidate: number,
  target: number,
  sessionId?: string,
) {
  if (candidate === target) return true;
  const executionContextId = yield* automationContextId(send, sessionId);
  const objectIds: string[] = [];
  return yield* Effect.gen(function* () {
    // describeNode does not reliably include parentId. Resolve both nodes in
    // our isolated world so a button's own child is not treated as an overlay.
    for (const backendNodeId of [target, candidate]) {
      const resolved = yield* send("DOM.resolveNode", { backendNodeId, executionContextId }, sessionId);
      const objectId = stringValue(recordValue(resolved.object)?.objectId);
      if (!objectId) return false;
      objectIds.push(objectId);
    }
    const result = yield* send(
      "Runtime.callFunctionOn",
      {
        objectId: objectIds[0],
        // A pseudo-element hit, such as a styled label's ::after, belongs to its element. A click
        // on a label activates the control it names, as with a custom radio over a hidden input.
        functionDeclaration: `function(candidate) {
          const start = candidate instanceof CSSPseudoElement ? candidate.element : candidate;
          for (let node = start; node; node = node.parentNode || node.host) {
            if (node === this) return true;
            if (node.localName === 'label' && node.control === this) return true;
          }
          return false;
        }`,
        arguments: [{ objectId: objectIds[1] }],
        returnByValue: true,
      },
      sessionId,
    );
    return recordValue(result.result)?.value === true;
  }).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        yield* Effect.all(
          objectIds.map((objectId) => send("Runtime.releaseObject", { objectId }, sessionId).pipe(Effect.ignore)),
          { concurrency: "unbounded" },
        );
      }).pipe(Effect.orDie),
    ),
  );
});

type DomQuietMode = "watch" | "wait" | "fresh";

interface DomWatch {
  readonly contexts: ReadonlyMap<string | undefined, number>;
  readonly floorMs: number;
  readonly replaced: () => boolean;
}

const DOM_WATCH_KEY = "openbot.domQuietWatch";
const DOM_WATCH_LIFETIME_MS = 30_000;

function domQuietScript(mode: DomQuietMode, deadlineMs: number, floorMs: number): string {
  return `(() => {
  const key = Symbol.for(${JSON.stringify(DOM_WATCH_KEY)});
  let watch = globalThis[key];
  if (!watch) {
    const created = { last: performance.now(), observers: [], roots: new Set(), expiry: undefined };
    const discover = () => {
      const pending = [document];
      let scanned = 0;
      while (pending.length && scanned < ${MAX_SNAPSHOT_SCANNED_NODES}) {
        const root = pending.shift();
        if (!root) continue;
        if (!created.roots.has(root)) {
          const observer = new MutationObserver(changed);
          observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
          created.roots.add(root);
          created.observers.push(observer);
          created.last = performance.now();
        }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let node;
        while ((node = walker.nextNode()) && scanned < ${MAX_SNAPSHOT_SCANNED_NODES}) {
          scanned++;
          if (node.shadowRoot) pending.push(node.shadowRoot);
          if (node.localName === 'iframe' || node.localName === 'frame') {
            try { if (node.contentDocument) pending.push(node.contentDocument); } catch {}
          }
        }
      }
    };
    const changed = () => {
      created.last = performance.now();
      discover();
    };
    created.stop = () => {
      clearTimeout(created.expiry);
      for (const observer of created.observers) observer.disconnect();
      if (globalThis[key] === created) delete globalThis[key];
    };
    discover();
    globalThis[key] = created;
    watch = created;
  }
  clearTimeout(watch.expiry);
  watch.expiry = setTimeout(watch.stop, ${DOM_WATCH_LIFETIME_MS});
  if (${JSON.stringify(mode)} === 'watch') return true;
  if (${JSON.stringify(mode)} === 'fresh') watch.last = performance.now();
  const started = performance.now();
  return new Promise(resolve => {
    let quietTimer;
    let deadlineTimer;
    const done = value => {
      clearTimeout(quietTimer);
      clearTimeout(deadlineTimer);
      watch.stop();
      resolve(value);
    };
    const check = () => {
      const now = performance.now();
      const left = Math.max(${DOM_QUIET_MS} - (now - watch.last), ${floorMs} - (now - started));
      if (left <= 0) done(true);
      else quietTimer = setTimeout(check, Math.ceil(left));
    };
    deadlineTimer = setTimeout(() => done(false), ${deadlineMs});
    check();
  });
})()`;
}

const evaluateDomQuiet = (
  send: SendCommand,
  sessionId: string | undefined,
  contextId: number,
  mode: DomQuietMode,
  deadlineMs: number,
  floorMs = 0,
) =>
  send(
    "Runtime.evaluate",
    {
      expression: domQuietScript(mode, deadlineMs, Math.max(0, Math.round(floorMs))),
      contextId,
      awaitPromise: mode !== "watch",
      returnByValue: true,
    },
    sessionId,
  );

const watchDomAcrossTargets = Effect.fn("Browser.watchDomAcrossTargets")(function* (
  send: SendCommand,
  captures: SnapshotTarget[],
  timeoutMs: number,
) {
  if (timeoutMs <= 0) return new Map<string | undefined, number>();
  const started = yield* Effect.all(
    captures.map((capture) =>
      Effect.gen(function* () {
        const contextId = yield* automationContextId(send, capture.sessionId);
        yield* evaluateDomQuiet(send, capture.sessionId, contextId, "watch", timeoutMs);
        const entry: [string | undefined, number] = [capture.sessionId, contextId];
        return [entry];
      }).pipe(
        Effect.timeoutOrElse({ duration: Math.floor(timeoutMs), orElse: () => Effect.succeed([]) }),
        Effect.catch(() => Effect.succeed([])),
      ),
    ),
    { concurrency: "unbounded" },
  );
  return new Map(started.flat());
});

const waitForDomQuietAcrossTargets = Effect.fn("Browser.waitForDomQuietAcrossTargets")(function* (
  send: SendCommand,
  captures: SnapshotTarget[],
  timeoutMs: number,
  watch?: DomWatch,
) {
  if (timeoutMs <= 0) return yield* browserFailure(new Error("DOM did not become quiet."));
  const deadlineMs = Math.max(1, Math.floor(timeoutMs));
  const results = yield* Effect.all(
    captures.map((capture) => {
      const fresh = Effect.gen(function* () {
        const contextId = yield* automationContextId(send, capture.sessionId);
        return yield* evaluateDomQuiet(send, capture.sessionId, contextId, "fresh", deadlineMs);
      });
      const watchedContext = watch?.contexts.get(capture.sessionId);
      const read =
        watch === undefined || watchedContext === undefined
          ? fresh
          : evaluateDomQuiet(send, capture.sessionId, watchedContext, "wait", deadlineMs, watch.floorMs).pipe(
              Effect.catch((failure) => (watch.replaced() ? Effect.fail(failure) : fresh)),
            );
      return read.pipe(
        // A frame that went away has no more changes.
        skipGoneFrame(capture.sessionId, { result: { type: "boolean", value: true } }),
        // A frame whose timers do not run, such as a 1x1 cross-origin ad frame, never reaches the
        // deadline timer above, and a frame that answers nothing never returns. Either one would hold
        // every caller until the caller's own deadline.
        Effect.timeoutOrElse({
          duration: deadlineMs,
          orElse: () => Effect.succeed({ result: { type: "boolean", value: false } }),
        }),
      );
    }),
    { concurrency: "unbounded" },
  );
  if (results.some((result) => recordValue(result.result)?.value !== true)) {
    return yield* browserFailure(new Error("DOM did not become quiet."));
  }
});

/** Runs in the automation world. Returns true when the document shows the value anywhere a snapshot reads. */
const SECRET_SCAN_FUNCTION = `function(secret) {
  const found = (value) => typeof value === 'string' && value.includes(secret);
  if (found(document.title) || found(location.href)) return true;
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (found(node.data)) return true;
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if ('value' in node && found(String(node.value))) return true;
      for (const attribute of node.attributes) if (found(attribute.value)) return true;
      if (node.shadowRoot && walk(node.shadowRoot)) return true;
    }
    return false;
  };
  return walk(document);
}`;

function documentIdFunctionDeclaration(): string {
  return `function() {
    const documentNode = this.nodeType === Node.DOCUMENT_NODE ? this : this.ownerDocument;
    if (!documentNode) return null;
    const key = ${JSON.stringify(DOCUMENT_ID_PROPERTY)};
    if (typeof documentNode[key] !== 'string') {
      const values = crypto.getRandomValues(new Uint32Array(4));
      const value = Array.from(values, number => number.toString(16).padStart(8, '0')).join('');
      Object.defineProperty(documentNode, key, { value });
    }
    return documentNode[key];
  }`;
}

function documentIdsExpression(documentIds: string[]): string {
  return `(() => {
    const key = ${JSON.stringify(DOCUMENT_ID_PROPERTY)};
    const wanted = new Set(${JSON.stringify(documentIds)});
    const pending = [document];
    const seen = new Set();
    const ids = [];
    let scanned = 0;
    // The same walk target discovery uses, because it has to reach the same documents: an upload can
    // be assigned to an input in an iframe nested inside a shadow root, and \`querySelectorAll\` stops
    // at the shadow boundary. A document this misses looks closed to the caller, which frees the
    // staged files the still-open input is holding.
    while (pending.length && scanned < ${MAX_SNAPSHOT_SCANNED_NODES} && wanted.size > 0) {
      const root = pending.shift();
      if (!root || seen.has(root)) continue;
      seen.add(root);
      const documentNode = root.nodeType === Node.DOCUMENT_NODE ? root : root.ownerDocument;
      if (documentNode && typeof documentNode[key] === 'string' && wanted.has(documentNode[key])) {
        ids.push(documentNode[key]);
        wanted.delete(documentNode[key]);
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let node;
      while ((node = walker.nextNode()) && scanned < ${MAX_SNAPSHOT_SCANNED_NODES}) {
        scanned++;
        if (node.shadowRoot) pending.push(node.shadowRoot);
        if (node.localName === 'iframe' || node.localName === 'frame') {
          try { if (node.contentDocument) pending.push(node.contentDocument); } catch {}
        }
      }
    }
    // Completeness is what the caller needs and cannot infer: an id absent from a truncated scan was
    // never looked for, while an id absent from an exhaustive one is genuinely gone.
    return { ids, complete: wanted.size === 0 || scanned < ${MAX_SNAPSHOT_SCANNED_NODES} };
  })()`;
}
const waitForDocumentSignal = Effect.fn("Browser.waitForDocumentSignal")(
  (contents: WebContents, timeoutMs: number, ready: () => boolean) =>
    Effect.callback<boolean>((resume) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        contents.off("dom-ready", check);
        contents.off("did-stop-loading", check);
        contents.off("destroyed", closed);
      };
      const finish = (value: boolean) => {
        cleanup();
        resume(Effect.succeed(value));
      };
      const closed = () => finish(true);
      const check = () => {
        if (contents.isDestroyed() || ready()) finish(true);
      };
      timer = setTimeout(() => finish(false), timeoutMs);
      contents.on("dom-ready", check);
      contents.on("did-stop-loading", check);
      contents.once("destroyed", closed);
      check();
      return Effect.sync(cleanup);
    }),
);

const waitForPageSignal = Effect.fn("Browser.waitForPageSignal")((contents: WebContents, timeoutMs: number) =>
  Effect.callback<void>((resume) => {
    let timer: NodeJS.Timeout;
    const cleanup = () => {
      clearTimeout(timer);
      contents.off("did-stop-loading", signal);
      contents.off("did-navigate-in-page", signal);
    };
    const signal = () => {
      cleanup();
      resume(Effect.void);
    };
    timer = setTimeout(signal, timeoutMs);
    contents.once("did-stop-loading", signal);
    contents.once("did-navigate-in-page", signal);
    return Effect.sync(cleanup);
  }),
);
