import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { BROWSER_TAKEOVER_REASONS, VAULT_TEXT_LIMIT, type VaultContactFields } from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import { advertisedJsonSchema } from "./agent/advertised-json-schema";
import { API_KEY_NAME_PATTERN } from "./agent-api-keys";
import {
  BROWSER_FILL_FIELDS_MAX_FIELDS,
  BROWSER_FILL_FIELDS_MAX_TEXT_BYTES,
  BROWSER_FILL_FIELDS_MAX_TIMEOUT_MS,
} from "./browser-fill-fields";

export const OPENBOT_BROWSER_NAMESPACE = "openbot_browser";

const identifier = z.string().min(1).max(INPUT_LIMITS.identifier);
const requiredString = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);
const tabId = requiredString(INPUT_LIMITS.identifier);
const revision = z.number().int().nonnegative();
const timeout = z.number().int().min(0).max(30_000).optional();
/** The longest pause of `wait_for`: one call, instead of a model step for each wait. */
export const BROWSER_DELAY_LIMIT_MS = 60_000;
const delay = z
  .number()
  .int()
  .min(1)
  .max(BROWSER_DELAY_LIMIT_MS)
  .optional()
  .describe(
    "Pause this many milliseconds first, up to 60000. Alone, with no other condition, wait_for is a plain pause: use it to wait, never a text that does not appear.",
  );
const image = z.enum(["auto", "always", "never"]).optional();
const nonBlankString = (max: number) => z.string().max(max).trim().min(1);
const modifiers = z
  .array(z.enum(["Alt", "Control", "Meta", "Shift"]))
  .min(1)
  .max(4)
  .optional();

const browserTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ref"), ref: identifier, revision }),
  z.object({
    kind: z.literal("role"),
    role: nonBlankString(64),
    name: nonBlankString(500).exactOptional(),
    exact: z.boolean().exactOptional(),
  }),
  z.object({ kind: z.literal("text"), text: nonBlankString(500), exact: z.boolean().exactOptional() }),
  z.object({ kind: z.literal("css"), selector: nonBlankString(2_000) }),
  z.object({
    kind: z.literal("point"),
    x: z.number().min(0).max(INPUT_LIMITS.browserCoordinate),
    y: z.number().min(0).max(INPUT_LIMITS.browserCoordinate),
  }),
]);

const vaultText = z.string().max(VAULT_TEXT_LIMIT).optional();

const vaultContactShape = {
  fullName: vaultText.describe("Contact: the full name."),
  address: vaultText.describe("Contact: the street address."),
  address2: vaultText.describe("Contact: the apartment, suite or floor."),
  city: vaultText.describe("Contact: the city."),
  region: vaultText.describe("Contact: the state, province or region."),
  postalCode: vaultText.describe("Contact: the postal code."),
  country: z
    .string()
    .regex(/^[A-Za-z]{2}$|^$/u)
    .optional()
    .describe("Contact: the ISO 3166-1 alpha-2 country code, such as US or DE."),
  phone: vaultText.describe("Contact: the phone number."),
  email: vaultText.describe("Contact: the email address."),
} satisfies { [Key in Exclude<keyof VaultContactFields, "label">]: z.ZodType };

function browserTool<const Name extends string, Shape extends z.ZodRawShape>(definition: {
  name: Name;
  description: string;
  shape: Shape;
  /** Maps the slips a model makes with this tool's arguments to the real shape, before validation. */
  normalize?: (value: DynamicRecord) => DynamicRecord;
  /** Added to the error of an invalid call: what a valid call looks like. */
  usage?: string;
}) {
  const schema = z.strictObject(definition.shape);
  return {
    name: definition.name,
    description: definition.description,
    shape: definition.shape,
    schema,
    parse(input: unknown) {
      const value = definition.normalize && isDynamicRecord(input) ? definition.normalize(input) : input;
      const result = schema.safeParse(value);
      if (result.success) return { tool: definition.name, args: result.data };
      // A timeout above the limit waits the longest time the tool allows, instead of failing the step.
      const clamped = clampedTimeouts(value, result.error);
      const retried = clamped ? schema.safeParse(clamped) : undefined;
      if (retried?.success) return { tool: definition.name, args: retried.data };
      throw new Error(
        `Invalid browser tool arguments: ${z.prettifyError(result.error)}${targetHint(result.error)}${definition.usage ? `\n${definition.usage}` : ""}`,
      );
    },
  };
}

/** The arguments with each top-level timeoutMs above its maximum set to it, when that is every issue. */
function clampedTimeouts(value: unknown, error: z.ZodError): DynamicRecord | undefined {
  if (!isDynamicRecord(value)) return undefined;
  let timeoutMs: number | undefined;
  for (const issue of error.issues) {
    if (issue.code !== "too_big" || issue.path.length !== 1 || issue.path[0] !== "timeoutMs") return undefined;
    timeoutMs = Number(issue.maximum);
  }
  return timeoutMs === undefined ? undefined : { ...value, timeoutMs };
}

const TARGET_HINT =
  '\nA target is an object, such as {"kind":"ref","ref":"e12","revision":3} with the ref and revision of your latest snapshot, {"kind":"text","text":"Sign in"}, {"kind":"role","role":"button","name":"Save"}, {"kind":"css","selector":"#email"}, or {"kind":"point","x":100,"y":200}.';

/** Models often send a target as a bare string or without the snapshot revision. */
function targetHint(error: z.ZodError) {
  return error.issues.some((issue) => issue.path.some((key) => key === "target" || key === "source"))
    ? TARGET_HINT
    : "";
}

// Keep unused legacy fields accepted, but require the fields each action reads.
const legacyActionFields = {
  ref: identifier.optional(),
  text: z.string().max(INPUT_LIMITS.browserActionText).optional(),
  submit: z.boolean().optional(),
  key: z.string().max(128).optional(),
  deltaY: z.number().optional(),
};
const legacyActionSchema = z.discriminatedUnion("type", [
  z.object({ ...legacyActionFields, type: z.literal("click"), ref: tabId }),
  z.object({
    ...legacyActionFields,
    type: z.literal("type"),
    ref: tabId,
    text: requiredString(INPUT_LIMITS.browserActionText),
  }),
  z.object({ ...legacyActionFields, type: z.literal("key"), key: requiredString(32) }),
  z.object({ ...legacyActionFields, type: z.literal("scroll"), deltaY: z.number() }),
  z.object({ ...legacyActionFields, type: z.literal("back") }),
  z.object({ ...legacyActionFields, type: z.literal("forward") }),
  z.object({ ...legacyActionFields, type: z.literal("reload") }),
]);

const targetAction = { tabId, target: browserTargetSchema, timeoutMs: timeout };

/** The most runs of one `evaluate` call with `repeat`. */
export const BROWSER_EVALUATE_REPEAT_LIMIT = 50;

/** The most steps that one `run_steps` call runs. */
export const BROWSER_RUN_STEPS_LIMIT = 20;

/**
 * One step of `run_steps`: the arguments of the single tool of that name, without `tabId`. Sign-in,
 * card, upload and script tools are not steps: they keep their own checks and cards.
 */
const browserStepSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("click"),
    target: browserTargetSchema,
    button: z.enum(["left", "middle", "right"]).optional(),
    clickCount: z.number().int().min(1).max(2).optional(),
    modifiers,
  }),
  z.strictObject({
    action: z.literal("type"),
    target: browserTargetSchema.optional(),
    text: z.string().max(INPUT_LIMITS.browserActionText),
    mode: z.enum(["replace", "append"]).optional(),
    submit: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("press"), key: requiredString(128), target: browserTargetSchema.optional() }),
  z.strictObject({ action: z.literal("hover"), target: browserTargetSchema }),
  z.strictObject({
    action: z.literal("scroll"),
    target: browserTargetSchema.optional(),
    deltaX: z.number().min(-100_000).max(100_000).optional(),
    deltaY: z.number().min(-100_000).max(100_000).optional(),
  }),
  z.strictObject({
    action: z.literal("select_option"),
    target: browserTargetSchema,
    values: z.array(z.string().max(1_000)).min(1).max(100),
  }),
  z.strictObject({ action: z.literal("set_checked"), target: browserTargetSchema, checked: z.boolean() }),
  z.strictObject({
    action: z.literal("wait_for"),
    target: browserTargetSchema.optional(),
    text: requiredString(2_000).optional(),
    url: requiredString(INPUT_LIMITS.browserUrl).optional(),
    state: z.enum(["load", "domcontentloaded", "dom-quiet"]).optional(),
    delayMs: delay,
  }),
  z.strictObject({
    action: z.literal("navigate"),
    url: requiredString(INPUT_LIMITS.browserUrl).optional(),
    direction: z.enum(["back", "forward", "reload"]).optional(),
  }),
]);

export type BrowserStep = z.infer<typeof browserStepSchema>;

const SUBMIT_SECRET_DESCRIPTION =
  "Type a password or a sign-in code into the page without you ever seeing it, and submit. For a NEW account: call save_generated_login, type the username or email yourself, then call submit_secret with just {tabId, method:\"password\", loginId}. Atelier finds the password field (and its confirm field) by itself, types the saved password, and presses Enter; nothing else is needed, and no owner card appears in a Hands-free space. Pass targets (an array of target objects) only to pick a field yourself, always required for otp and authenticator; pass submitTarget (one target object) to click a button instead of pressing Enter. The password field must be visible: if the page asks for the email first, finish that step, then call this. For a code, take a fresh snapshot first and identify password, email/SMS code or authenticator-app code from the page; select any login-method option first; a card asks the user unless loginId or secretKey is given. Never pass a secret as an argument. A password field in a frame of the same site (login.example.com inside www.example.com) is filled too; one in a frame from another site never is: navigate this tab to that frame's own address and call again. For two-step verification on a new account: choose the authenticator-app option at sign-up, open its text key (not the QR picture), call save_two_step_key_from_page with the key's ref and the loginId, then call submit_secret with method=authenticator, that loginId and the code field in targets; do the same at every later sign-in that asks for a code. If the site insists on a phone number or SMS, stop and report it: you have no phone. Solve a CAPTCHA yourself. Not for a bank's 3-D Secure payment code. Fill saved cards with fill_card.";

const SUBMIT_SECRET_USAGE =
  'submit_secret takes {"tabId":"<tab id>","method":"password","loginId":"<id from save_generated_login or list_logins>"}. Optional: "targets" (an ARRAY of target objects, such as [{"kind":"ref","ref":"e12","revision":3}]; leave it out for a password and Atelier finds the field), "submission" ("click" with "submitTarget", "enter" or "on_input"; default enter), "submitTarget" (one target object). Codes need method "otp" or "authenticator", "targets" and "digits". Use openbot.tool_describe with name openbot_browser.submit_secret for the full schema.';

/** The slips that `normalizeSubmitSecret` repairs: the other keys pass through as they are. */
interface SubmitSecretSlips {
  target?: unknown;
  field?: unknown;
  passwordTarget?: unknown;
  targets?: unknown;
  method?: unknown;
  submission?: unknown;
  submitTarget?: unknown;
}

const lowerEnum = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase().replaceAll("-", "_") : value;

/** Models send one target as `target`, a bare object, or a string, and write enum values in capitals. */
function normalizeSubmitSecret(input: DynamicRecord): DynamicRecord {
  const { target, field, passwordTarget, ...rest }: SubmitSecretSlips & DynamicRecord = input;
  const single = [target, field, passwordTarget].find(isDynamicRecord);
  const given = rest.targets;
  const list = Array.isArray(given) ? given : isDynamicRecord(given) ? [given] : single ? [single] : undefined;
  const method = lowerEnum(rest.method);
  const submitTarget = rest.submitTarget;
  const asked = lowerEnum(rest.submission);
  // Click needs a button and the other two forbid one: the call means what its arguments show.
  const submission =
    submitTarget !== undefined && asked !== "on_input"
      ? "click"
      : asked === "click" || asked === undefined
        ? "enter"
        : asked;
  const { targets: _targets, submitTarget: _submit, ...others } = rest;
  return {
    ...others,
    method,
    submission,
    ...(list && list.length > 0 ? { targets: list } : {}),
    ...(submitTarget !== undefined && submission === "click" ? { submitTarget } : {}),
  };
}

const BROWSER_TOOL_DEFINITIONS = [
  browserTool({
    name: "open",
    description: "Open an HTTP(S) URL in a new persistent private-browser tab.",
    shape: { url: requiredString(INPUT_LIMITS.browserUrl), browser: z.literal("chrome").optional() },
  }),
  browserTool({
    name: "list_tabs",
    description:
      "List browser tabs owned by this agent, including popup openerTabId and blocked-popup feedback. After a sign-in click, check for a new tab, take a fresh snapshot there, and continue the sign-in. When it closes, return to the opener and verify sign-in succeeded.",
    shape: {},
  }),
  browserTool({
    name: "status",
    description:
      "Get tabs with their full address (query included) and title, active control state, environments, recordings, and diagnostic error counts.",
    shape: {},
  }),
  browserTool({
    name: "snapshot",
    description:
      "Read the current semantic page and obtain revision-bound element references. An adaptive image is returned separately when useful. The output is bounded: text in the viewport comes first, and truncated is true when text or elements were left out. Scroll, or wait for text, to read more.",
    shape: { tabId, image },
  }),
  browserTool({
    name: "submit_secret",
    description: SUBMIT_SECRET_DESCRIPTION,
    usage: SUBMIT_SECRET_USAGE,
    normalize: normalizeSubmitSecret,
    shape: {
      tabId,
      method: z
        .enum(["password", "otp", "authenticator"])
        .describe(
          "Selects the card: password for an account password; otp for a numeric email/SMS code; authenticator for a numeric authenticator-app code. Generic 2FA labels or masked inputs do not establish the method.",
        ),
      targets: z
        .array(browserTargetSchema)
        .min(1)
        .max(12)
        .optional()
        .describe(
          'Optional for method=password: leave it out and Atelier finds the visible password field itself, in the page, in frames of the same site and in open shadow roots, plus the confirm-password field of a sign-up form (it gets the same password). Otherwise pass an array of target objects (never a single object), from a fresh snapshot, such as [{"kind":"ref","ref":"e12","revision":3}]. Required for otp and authenticator: the one whole-code field, or all single-digit fields in entry order. Never include username or email fields.',
        ),
      digits: z
        .number()
        .int()
        .min(0)
        .max(12)
        .default(6)
        .describe(
          "For codes, explicitly supply the required length from page instructions or the count of single-digit fields. Codes require 4–12 digits; do not infer six from the default. For passwords, omit digits or use 0; no digit limit applies to the password.",
        ),
      submission: z
        .enum(["click", "enter", "on_input"])
        .optional()
        .describe(
          "Optional. Default: click when you pass submitTarget, else enter (Atelier fills the fields, then presses Enter in the last one). click needs submitTarget, the Continue, Verify, Next, Sign in or Create account button, even if it is disabled before entry. on_input ONLY fills the fields: use it only when the site submits by itself on the final digit.",
        ),
      submitTarget: browserTargetSchema
        .optional()
        .describe(
          "The active step’s Continue, Verify, Next, Sign in or Create account button from the same fresh snapshot, as one target object. A currently disabled button can become enabled after entry. It must be in the main page, not in a frame: for a form in a frame, leave it out and Atelier presses Enter.",
        ),
      loginId: identifier
        .optional()
        .describe(
          "For password or authenticator: the id of a saved login from list_logins or save_generated_login. Atelier fills its password or current code without asking the user. With it and one code field, omit digits: the saved code sets the length.",
        ),
      secretKey: z
        .string()
        .regex(API_KEY_NAME_PATTERN)
        .optional()
        .describe(
          "For password or authenticator, instead of loginId: the name of a saved key from openbot.list_api_keys, such as SITE_PASSWORD, or for authenticator a two-step setup key such as SITE_TOTP. Atelier fills the password or the current code; you never see it. The first fill of a key on a site waits for the owner's approval.",
        ),
      username: z
        .string()
        .max(VAULT_TEXT_LIMIT)
        .optional()
        .describe(
          "For password without loginId or secretKey: the username or email of this sign-in, as typed on the page. When the user saves the password in the Atelier Vault from the card, the login gets this username.",
        ),
    },
  }),
  browserTool({
    name: "list_logins",
    description:
      "List the logins that the user shared with Atelier for the tab's current HTTPS site: id, title, username, and whether it has an authenticator code. Passwords and codes are never returned. Type the username yourself, then call submit_secret with loginId.",
    shape: { tabId },
  }),
  browserTool({
    name: "list_vault_items",
    description:
      "List what the user saved in the Atelier Vault. A login shows id, website, username and hasTwoStepKey; its password, two-step key and notes are never returned, so sign in with list_logins and submit_secret. A card shows id, label, nameOnCard, brand, last4, expiry and hasSecurityCode; its number and security code are never returned, so fill card fields with fill_card. A contact shows every field: type them with fill_fields, type, or select_option. addedBy names the agent that added an item; it is absent when the user added it.",
    shape: {},
  }),
  browserTool({
    name: "save_vault_item",
    description:
      "Add contact info to the Atelier Vault, or change a saved item. A contact without id is new; with id, it changes. A login or a card needs its id from list_vault_items (not from list_logins). A login changes only its username; a card changes only fields that are not secret. You cannot set a password, a website, a card number or a security code. An omitted field keeps its value. Returns the id, kind and name, never a secret.",
    shape: {
      kind: z.enum(["contact", "login", "card"]),
      id: identifier.optional().describe("The item to change. Omit it to add a contact."),
      label: vaultText.describe("Contact or card: a short name, such as Home or Work card."),
      ...vaultContactShape,
      username: vaultText.describe("Login: the username or email."),
      nameOnCard: vaultText.describe("Card: the name on the card."),
      expMonth: z.number().int().min(1).max(12).optional().describe("Card: the expiry month."),
      expYear: z.number().int().min(2000).max(2099).optional().describe("Card: the four-digit expiry year."),
      billingContactId: identifier
        .nullable()
        .optional()
        .describe("Card: the id of the contact for the billing address, or null for none."),
    },
  }),
  browserTool({
    name: "save_generated_login",
    description:
      "Only for a NEW account that you create yourself on a site. Atelier makes a strong password, keeps it in this space's Vault as a new login for the website and username, and returns only the login's id: you never see the password and need no approval. Then type the username yourself and call submit_secret with method=password and that loginId, and Atelier types the password. For an account the owner already has, never use this: ask for its password with submit_secret instead.",
    shape: {
      website: z.string().min(1).max(VAULT_TEXT_LIMIT).describe("The HTTPS address of the sign-up or sign-in page."),
      username: z.string().min(1).max(VAULT_TEXT_LIMIT).describe("The username or email of the new account."),
    },
  }),
  browserTool({
    name: "delete_vault_item",
    description:
      "Delete a login, card or contact from the Atelier Vault by its id from list_vault_items (not from list_logins). A card that uses a deleted contact for billing keeps no billing address. This cannot be undone: ask first unless you added the item or the user asked for the delete.",
    shape: { id: identifier },
  }),
  browserTool({
    name: "save_secret_from_page",
    description: [
      "Save a secret that the page shows, such as an API key or a token that a service just generated, straight into the Atelier key store. The value never reaches you: Atelier reads the element, saves it, and returns only the name and the file path.",
      "Take a fresh snapshot first and point the target at the element that shows the secret, a field or the text itself, with its ref. Never target it by its text: that would put the secret in your arguments.",
      "From then on the tab's snapshots, titles and addresses show [saved secret] in its place, and screenshots and evaluate are unavailable until the page navigates. The snapshot you took before still holds the value: do not repeat, quote, log or remember it.",
      "shared defaults to true: every agent of this server can read it, so a teammate can use the key you got. Set false to keep it for you only. A new value replaces a saved key with the same name.",
      "Use the key only by reading the file in your command, and quote the path: NAME=\"$(cat '<path>')\" command. It refuses an empty value, one shorter than 8 characters, or one larger than 16 KiB.",
    ].join(" "),
    shape: {
      tabId,
      target: browserTargetSchema,
      name: z
        .string()
        .regex(API_KEY_NAME_PATTERN)
        .describe(
          "The environment variable name of the key, such as ALPACA_API_SECRET: A-Z, 0-9 and _, up to 64 characters.",
        ),
      shared: z.boolean().optional().describe("True (the default) for every agent of the server; false for you only."),
      timeoutMs: timeout,
    },
  }),
  browserTool({
    name: "save_two_step_key_from_page",
    description: [
      'Turn on authenticator-app two-step verification for an account you made yourself: store the setup key that the site shows (the text under or beside its QR code, often behind a link such as "Can\'t scan?", "Enter code manually" or "Setup key") on that account\'s saved login in the Atelier Vault. The key never reaches you: Atelier reads the element, checks that it is a valid authenticator key, saves it on the login and returns only the login\'s name.',
      "Take a fresh snapshot first and point the target at the element that shows the key, with its ref. Never target it by its text. A QR picture alone cannot be read: open the text-key option of the page first.",
      "Then take a fresh snapshot, find the field that asks for the 6-digit code and call submit_secret with method=authenticator, that loginId and targets set to that field: Atelier types the current code, so the site accepts the new authenticator. Do this once to finish setup, and again at each later sign-in that asks for a code. Save the site's backup codes with save_secret_from_page, never in chat or notes.",
      "From then on the tab's snapshots, titles and addresses show [saved secret] in its place, and screenshots and evaluate are unavailable until the page navigates. The snapshot you took before still holds the key: do not repeat, quote, log or remember it. Phone-number (SMS) verification cannot be done: you have no phone.",
    ].join(" "),
    shape: {
      tabId,
      target: browserTargetSchema,
      loginId: identifier.describe(
        "The id of the saved login of this account, from save_generated_login or list_logins.",
      ),
      timeoutMs: timeout,
    },
  }),
  browserTool({
    name: "fill_card",
    description:
      "Type a saved card from list_vault_items into card fields from one fresh snapshot: the number, and any of the security code, a single expiry field or month and year fields (inputs or native selects), and the name on the card. Fields can be on the HTTPS page or in an HTTPS payment frame. You never see the number or the security code: snapshots hide them. Does not submit. The first fill of a card on a site waits for the server owner's approval. Returns the filled field names and a fresh snapshot. Screenshots, evaluate and recording are unavailable until the page navigates.",
    shape: {
      tabId,
      cardId: identifier,
      targets: z
        .strictObject({
          number: browserTargetSchema,
          securityCode: browserTargetSchema.optional(),
          expiry: browserTargetSchema.optional().describe("One field for month and year, such as MM/YY."),
          expMonth: browserTargetSchema.optional(),
          expYear: browserTargetSchema.optional(),
          nameOnCard: browserTargetSchema.optional(),
        })
        .refine((targets) => !(targets.expiry && (targets.expMonth || targets.expYear)), {
          message: "Use expiry, or expMonth and expYear, not both.",
        }),
      amount: z
        .number()
        .min(0)
        .optional()
        .describe(
          "The total you will pay on this page. The trust policy checks it against your budget; without it, a budget asks the owner.",
        ),
      currency: z
        .string()
        .regex(/^[A-Za-z]{3}$/u)
        .optional()
        .describe("The currency of amount, such as USD."),
      timeoutMs: timeout,
    },
  }),
  browserTool({
    name: "request_takeover",
    description:
      "Ask the user to take over a tab for unclear OAuth account selection, passkeys, a phone, SMS or app approval you cannot read, a payment step that you cannot complete, or when secure password/code handoff or card fill is unavailable. Solve a CAPTCHA yourself first: click its checkbox; for an image or puzzle challenge, screenshot its region, read the instruction, click the right tiles or positions with point targets (drag for a slider), check with a new screenshot, and submit; ask for a new challenge when unsure; try up to 3 rounds. Only when it still fails, request takeover and say briefly why in the owner's language. Atelier also clicks a remaining checkbox once before asking; if that passes, the result says so and no one is asked.",
    shape: {
      tabId,
      reason: z
        .enum(BROWSER_TAKEOVER_REASONS)
        .optional()
        .describe("sign-in-blocked: the site refused the sign-in from the browser's network address."),
    },
  }),
  browserTool({
    name: "navigate",
    description:
      "Navigate to an HTTP(S) URL, history entry, or reload, wait for the page to settle, and return a fresh snapshot.",
    shape: {
      tabId,
      url: requiredString(INPUT_LIMITS.browserUrl).optional(),
      direction: z.enum(["back", "forward", "reload"]).optional(),
      timeoutMs: timeout,
    },
  }),
  browserTool({
    name: "click",
    description:
      "Click a unique semantic, CSS, ref, or coordinate target using trusted CDP input and return a fresh snapshot.",
    shape: {
      ...targetAction,
      button: z.enum(["left", "middle", "right"]).optional(),
      clickCount: z.number().int().min(1).max(2).optional(),
      modifiers,
    },
  }),
  browserTool({
    name: "type",
    description:
      "Enter text in a unique target using trusted CDP input and return a fresh snapshot. Omit the target to send the text as keystrokes to whatever the page has focused, which is how an application that draws its own surface, such as a spreadsheet grid on a canvas, takes input: click or navigate to the cell first, then type. In that mode a tab character moves to the next column and a newline commits the row, so one call can fill a row or a column, and the snapshot's focus field says where those keystrokes will land. Mode applies only to an element target.",
    shape: {
      tabId,
      target: browserTargetSchema.optional(),
      timeoutMs: timeout,
      text: z.string().max(INPUT_LIMITS.browserActionText),
      mode: z.enum(["replace", "append"]).optional(),
      submit: z.boolean().optional(),
    },
  }),
  browserTool({
    name: "fill_fields",
    description:
      "Replace 1 to 16 already inspected ordinary main-frame text fields from one fresh snapshot, with at most 16 KiB combined UTF-8 text. Performs one queued operation and returns one final snapshot. Does not submit. Refuses known password, code, and payment fields: use fill_card for card fields. Partial results report confirmed and uncertain zero-based indices. Read the page before continuing; never automatically retry or undo a partial fill.",
    shape: {
      tabId,
      revision,
      fields: z
        .array(z.strictObject({ ref: identifier, text: z.string().max(BROWSER_FILL_FIELDS_MAX_TEXT_BYTES) }))
        .min(1)
        .max(BROWSER_FILL_FIELDS_MAX_FIELDS)
        .refine((fields) => new Set(fields.map((field) => field.ref)).size === fields.length, "Duplicate field refs.")
        .refine(
          (fields) =>
            fields.reduce((bytes, field) => bytes + new TextEncoder().encode(field.text).byteLength, 0) <=
            BROWSER_FILL_FIELDS_MAX_TEXT_BYTES,
          "Combined field text exceeds 16 KiB UTF-8.",
        ),
      timeoutMs: z.number().int().min(1).max(BROWSER_FILL_FIELDS_MAX_TIMEOUT_MS).optional(),
    },
  }),
  browserTool({
    name: "run_steps",
    description:
      "Run up to 20 known browser steps in order in one call and get one final snapshot, instead of one call and one snapshot per step: for example navigate, type a search, press Enter, and wait_for the results, or click Next several times. Each step takes the arguments of the tool of the same name without tabId: click, type, press, hover, scroll, select_option, set_checked, wait_for, navigate. Refs from your last snapshot stay valid until a step loads a new page; after that, use role, text or CSS targets. The run stops at the first failed step and returns which steps ran, the error, and the snapshot. Use single tools to explore a page you do not know; use submit_secret, fill_card and upload_files on their own.",
    shape: {
      tabId,
      steps: z.array(browserStepSchema).min(1).max(BROWSER_RUN_STEPS_LIMIT),
      timeoutMs: timeout.describe("The limit of each step, as for the single tools. Default 10000."),
    },
  }),
  browserTool({
    name: "press",
    description: "Press a key or shortcut such as Enter, Control+A, or Meta+Shift+P and return a fresh snapshot.",
    shape: { tabId, key: requiredString(128), target: browserTargetSchema.optional(), timeoutMs: timeout },
  }),
  browserTool({
    name: "hover",
    description: "Hover a unique target with trusted CDP pointer input and return a fresh snapshot.",
    shape: targetAction,
  }),
  browserTool({
    name: "scroll",
    description: "Scroll the page or a target container by X/Y pixels and return a fresh snapshot.",
    shape: {
      tabId,
      target: browserTargetSchema.optional(),
      deltaX: z.number().min(-100_000).max(100_000).optional(),
      deltaY: z.number().min(-100_000).max(100_000).optional(),
      timeoutMs: timeout,
    },
  }),
  browserTool({
    name: "select_option",
    description: "Select one or more native select options by value or label and return a fresh snapshot.",
    shape: { ...targetAction, values: z.array(z.string().max(1_000)).min(1).max(100) },
  }),
  browserTool({
    name: "set_checked",
    description: "Set a checkbox or radio target to the requested checked state and return a fresh snapshot.",
    shape: { ...targetAction, checked: z.boolean() },
  }),
  browserTool({
    name: "drag",
    description: "Drag from one unique target to another with trusted CDP pointer input and return a fresh snapshot.",
    shape: { tabId, source: browserTargetSchema, target: browserTargetSchema, timeoutMs: timeout },
  }),
  browserTool({
    name: "upload_files",
    description:
      "Set local files readable by Atelier on a file input after validating paths, then return a fresh snapshot.",
    shape: {
      ...targetAction,
      paths: z.array(z.string().min(1).max(INPUT_LIMITS.path)).min(1).max(INPUT_LIMITS.attachments),
    },
  }),
  browserTool({
    name: "wait_for",
    description:
      "Wait for a URL, text, semantic target, load state, or DOM quiet condition, then return a fresh snapshot. To pause, pass delayMs alone.",
    shape: {
      tabId,
      target: browserTargetSchema.optional(),
      text: requiredString(2_000).optional(),
      url: requiredString(INPUT_LIMITS.browserUrl).optional(),
      state: z.enum(["load", "domcontentloaded", "dom-quiet"]).optional(),
      delayMs: delay,
      timeoutMs: timeout,
    },
  }),
  browserTool({
    name: "evaluate",
    description:
      "Evaluate JavaScript in the main frame's own page context, with the same access to page scripts, DOM and cookies as the page itself. Prefer snapshots and semantic actions; use this for inspection or unsupported interactions. On payment and checkout pages, read with snapshot or status instead: there, a script that does more than a plain read asks the owner as a payment. Returns only a JSON-serializable value up to 64 KB. To collect across pages, pass repeat: the script runs up to that many times in one call, intervalMs apart, and the call returns the list of results; it stops early when the script returns null or false. Use this rather than one call per page.",
    shape: {
      tabId,
      expression: z
        .string()
        .min(1)
        .max(64_000)
        .refine((value) => value.trim().length > 0, {
          message: "expression must not be blank",
        }),
      awaitPromise: z.boolean().optional(),
      timeoutMs: timeout.describe("The limit of each run."),
      repeat: z.number().int().min(1).max(BROWSER_EVALUATE_REPEAT_LIMIT).optional(),
      intervalMs: z.number().int().min(0).max(30_000).optional().describe("The pause between runs. Default 0."),
    },
  }),
  browserTool({
    name: "set_environment",
    description:
      "Set a memory-bounded viewport, color scheme, and reduced-motion emulation without changing browser identity or user agent.",
    shape: {
      tabId,
      preset: z.enum(["fill", "desktop", "tablet", "mobile", "custom"]).optional(),
      width: z.number().int().min(320).max(INPUT_LIMITS.browserDimension).optional(),
      height: z.number().int().min(240).max(INPUT_LIMITS.browserDimension).optional(),
      deviceScaleFactor: z.number().min(0.5).max(4).optional(),
      colorScheme: z.enum(["light", "dark", "system"]).optional(),
      reducedMotion: z.boolean().optional(),
    },
  }),
  browserTool({
    name: "recording_start",
    description:
      "Start a sandboxed video-only WebM recording of a tab. It stops automatically after 5 minutes or 100 MB.",
    shape: { tabId },
  }),
  browserTool({
    name: "recording_stop",
    description: "Stop a tab recording and return the saved Downloads path and artifact metadata.",
    shape: { tabId },
  }),
  browserTool({
    name: "act",
    description:
      "Legacy compatibility tool. Prefer the specialized tools. Click, type, press, scroll, navigate history, or reload.",
    shape: {
      tabId,
      revision,
      action: legacyActionSchema,
    },
  }),
  browserTool({
    name: "screenshot",
    description:
      "Capture the visible page as an image you can see, with a note that maps image pixels to viewport point targets. Pass region (viewport CSS pixels) to look closely at a small part, such as a CAPTCHA challenge: it is drawn up to 3 times larger. Then click what you saw with a point target, which reaches frames from other sites too.",
    shape: {
      tabId,
      region: z
        .strictObject({
          x: z.number().min(0).max(INPUT_LIMITS.browserCoordinate),
          y: z.number().min(0).max(INPUT_LIMITS.browserCoordinate),
          width: z.number().min(8).max(INPUT_LIMITS.browserCoordinate),
          height: z.number().min(8).max(INPUT_LIMITS.browserCoordinate),
        })
        .optional()
        .describe("The part of the viewport to capture, in CSS pixels, as point targets use."),
    },
  }),
  browserTool({
    name: "close_tab",
    description: "Close a browser tab and clean up its CDP leases and recorder.",
    shape: { tabId },
  }),
] as const;

export const BROWSER_DYNAMIC_TOOLS = [
  {
    type: "namespace" as const,
    name: OPENBOT_BROWSER_NAMESPACE,
    description: "Operate Atelier's private, persistent native Electron/CDP browser.",
    tools: BROWSER_TOOL_DEFINITIONS.map((definition) => ({
      type: "function" as const,
      name: definition.name,
      description: definition.description,
      inputSchema: advertisedJsonSchema(definition.schema),
    })),
  },
];

export type BrowserToolCall = ReturnType<(typeof BROWSER_TOOL_DEFINITIONS)[number]["parse"]>;
export type BrowserToolArguments<Name extends BrowserToolCall["tool"]> = Extract<
  BrowserToolCall,
  { tool: Name }
>["args"];

export function parseBrowserToolCall(tool: string, value: unknown): BrowserToolCall {
  const definition = BROWSER_TOOL_DEFINITIONS.find((candidate) => candidate.name === tool);
  if (!definition) throw new Error(`Unknown browser tool: ${tool}`);
  return definition.parse(value);
}

// Upload staging parses the same arguments before it resolves and authorizes local files.
export function parseBrowserToolArguments(tool: "upload_files", value: unknown): BrowserToolArguments<"upload_files">;
export function parseBrowserToolArguments(tool: string, value: unknown): BrowserToolCall["args"];
export function parseBrowserToolArguments(tool: string, value: unknown): BrowserToolCall["args"] {
  return parseBrowserToolCall(tool, value).args;
}
