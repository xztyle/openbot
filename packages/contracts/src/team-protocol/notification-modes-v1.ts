// Optional notification-modes wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent: per-surface notification
// delivery modes on a server.
// - `webMode`: `"native"` (extensible for future web delivery providers).
// - `mobileMode`: `"native"` | `"pushward"`. When `"pushward"` is selected and an Integration Key
//   is configured on the host, all mobile-targeted notifications (push notifications, Needs-you
//   periodic reminders, and Live Activities) route through PushWard instead of the native relay.
// - The PushWard Integration Key (`hlk_...`) is write-only: it is stored securely on the host and
//   never returned in responses. Clients receive only `{ configured: boolean, keyHint: string | null }`.
//
// - `POST /v1/admin/notification-modes` `{}` answers `NotificationModesSettings`. Any authenticated
//   member may read the active modes so clients know whether to suppress duplicate native channels;
//   only owners and admins see `keyHint`.
// - `POST /v1/admin/notification-modes/update` `{ mobileMode?, webMode?, pushwardApiKey?, ... }`
//   updates settings (owner/admin only) and answers the saved `NotificationModesSettings`.
//   Pass `pushwardApiKey: null` to clear the stored key; omit it to keep the current key.
// - `POST /v1/admin/notification-modes/test-pushward` `{}` sends a test notification through PushWard
//   (owner/admin only) and answers `{ ok: boolean, detail?: string }`.
import { isBoolean, isDynamicRecord, isOneOf, isString } from "../runtime-values";
import { adminRoute, boolean, empty, fields, nullable, type OptionalRouteCodec, oneOf, string } from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";

export const NOTIFICATION_MODES_CAPABILITY = FORK_HOST_CAPABILITY;

export const NOTIFICATION_MODES_ROUTES = {
  get: "/v1/admin/notification-modes",
  update: "/v1/admin/notification-modes/update",
  testPushward: "/v1/admin/notification-modes/test-pushward",
} as const;

export const MOBILE_NOTIFICATION_MODES = ["native", "pushward"] as const;
export type MobileNotificationMode = (typeof MOBILE_NOTIFICATION_MODES)[number];

export const WEB_NOTIFICATION_MODES = ["native"] as const;
export type WebNotificationMode = (typeof WEB_NOTIFICATION_MODES)[number];

export const PUSHWARD_KEY_MAX_LENGTH = 256;
export const PUSHWARD_HINT_MAX_LENGTH = 32;
export const PUSHWARD_TEST_DETAIL_MAX_LENGTH = 240;

export interface PushWardSettings {
  /** True when a PushWard Integration Key is saved on the host. The raw key never leaves the host. */
  configured: boolean;
  /** Safe masked hint such as `hlk_…a1b2`, or `null` when not configured or hidden from non-admins. */
  keyHint: string | null;
  /** Route mobile push notifications through PushWard when `mobileMode === "pushward"`. */
  pushNotifications: boolean;
  /** Route Live Activities through PushWard when `mobileMode === "pushward"`. */
  liveActivities: boolean;
  /** Route periodic Needs-you reminders through PushWard when `mobileMode === "pushward"`. */
  reminders: boolean;
}

export interface NotificationModesSettings {
  mobileMode: MobileNotificationMode;
  webMode: WebNotificationMode;
  pushward: PushWardSettings;
}

export interface UpdateNotificationModesInput {
  mobileMode?: MobileNotificationMode;
  webMode?: WebNotificationMode;
  /** New PushWard Integration Key (`hlk_...`). Pass `null` to clear; omit to keep existing. */
  pushwardApiKey?: string | null;
  pushwardPushNotifications?: boolean;
  pushwardLiveActivities?: boolean;
  pushwardReminders?: boolean;
}

export interface PushWardTestResult {
  ok: boolean;
  detail?: string;
}

export const DEFAULT_NOTIFICATION_MODES_SETTINGS: NotificationModesSettings = {
  mobileMode: "native",
  webMode: "native",
  pushward: {
    configured: false,
    keyHint: null,
    pushNotifications: true,
    liveActivities: true,
    reminders: true,
  },
};

/** Returns a safe masked hint for a PushWard Integration Key without exposing secret characters. */
export function maskPushWardApiKey(rawKey: string | null | undefined): string | null {
  const trimmed = rawKey?.trim() ?? "";
  if (!trimmed) return null;
  const suffix = trimmed.length >= 4 ? trimmed.slice(-4) : "";
  if (trimmed.startsWith("hlk_") && suffix) return `hlk_…${suffix}`;
  return suffix ? `…${suffix}` : "••••";
}

const pushwardWire = fields({
  configured: boolean,
  keyHint: nullable(string(PUSHWARD_HINT_MAX_LENGTH)),
  pushNotifications: boolean,
  liveActivities: boolean,
  reminders: boolean,
});

const settingsWire = fields({
  mobileMode: oneOf(...MOBILE_NOTIFICATION_MODES),
  webMode: oneOf(...WEB_NOTIFICATION_MODES),
  pushward: pushwardWire,
});

const updateWire = fields(
  {},
  {
    mobileMode: oneOf(...MOBILE_NOTIFICATION_MODES),
    webMode: oneOf(...WEB_NOTIFICATION_MODES),
    pushwardApiKey: nullable(string(PUSHWARD_KEY_MAX_LENGTH)),
    pushwardPushNotifications: boolean,
    pushwardLiveActivities: boolean,
    pushwardReminders: boolean,
  },
);

const testResultWire = fields(
  {
    ok: boolean,
  },
  {
    detail: string(PUSHWARD_TEST_DETAIL_MAX_LENGTH),
  },
);

export const NOTIFICATION_MODES_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [NOTIFICATION_MODES_ROUTES.get, adminRoute(empty, settingsWire)],
  [NOTIFICATION_MODES_ROUTES.update, adminRoute(updateWire, settingsWire)],
  [NOTIFICATION_MODES_ROUTES.testPushward, adminRoute(empty, testResultWire)],
]);

/** Decodes `NotificationModesSettings` from a wire or IPC payload. Throws on malformed data. */
export function decodeNotificationModesSettings(value: unknown): NotificationModesSettings {
  const decoded = settingsWire(value);
  if (!isDynamicRecord(decoded) || !isDynamicRecord(decoded.pushward)) {
    throw new Error("Invalid notification mode settings.");
  }
  const mobileMode = isOneOf(MOBILE_NOTIFICATION_MODES, decoded.mobileMode) ? decoded.mobileMode : "native";
  const webMode = isOneOf(WEB_NOTIFICATION_MODES, decoded.webMode) ? decoded.webMode : "native";
  const pw = decoded.pushward;
  return {
    mobileMode,
    webMode,
    pushward: {
      configured: pw.configured === true,
      keyHint: isString(pw.keyHint) && pw.keyHint.length > 0 ? pw.keyHint : null,
      pushNotifications: pw.pushNotifications !== false,
      liveActivities: pw.liveActivities !== false,
      reminders: pw.reminders !== false,
    },
  };
}

/** Decodes an `UpdateNotificationModesInput` from a request body or IPC payload. Throws on malformed data. */
export function decodeUpdateNotificationModesInput(value: unknown): UpdateNotificationModesInput {
  const decoded = updateWire(value);
  if (!isDynamicRecord(decoded)) throw new Error("Invalid notification mode update.");
  const input: UpdateNotificationModesInput = {};
  if (decoded.mobileMode !== undefined) {
    if (!isOneOf(MOBILE_NOTIFICATION_MODES, decoded.mobileMode)) throw new Error("Invalid mobile notification mode.");
    input.mobileMode = decoded.mobileMode;
  }
  if (decoded.webMode !== undefined) {
    if (!isOneOf(WEB_NOTIFICATION_MODES, decoded.webMode)) throw new Error("Invalid web notification mode.");
    input.webMode = decoded.webMode;
  }
  if (decoded.pushwardApiKey !== undefined) {
    if (decoded.pushwardApiKey !== null && !isString(decoded.pushwardApiKey)) {
      throw new Error("Invalid PushWard key.");
    }
    input.pushwardApiKey = decoded.pushwardApiKey === null ? null : decoded.pushwardApiKey.trim();
  }
  if (decoded.pushwardPushNotifications !== undefined) {
    if (!isBoolean(decoded.pushwardPushNotifications)) throw new Error("Invalid PushWard push toggle.");
    input.pushwardPushNotifications = decoded.pushwardPushNotifications;
  }
  if (decoded.pushwardLiveActivities !== undefined) {
    if (!isBoolean(decoded.pushwardLiveActivities)) throw new Error("Invalid PushWard Live Activities toggle.");
    input.pushwardLiveActivities = decoded.pushwardLiveActivities;
  }
  if (decoded.pushwardReminders !== undefined) {
    if (!isBoolean(decoded.pushwardReminders)) throw new Error("Invalid PushWard reminders toggle.");
    input.pushwardReminders = decoded.pushwardReminders;
  }
  return input;
}

/** Decodes a `PushWardTestResult` from a wire or IPC payload. Throws on malformed data. */
export function decodePushWardTestResult(value: unknown): PushWardTestResult {
  const decoded = testResultWire(value);
  if (!isDynamicRecord(decoded) || !isBoolean(decoded.ok)) {
    throw new Error("Invalid PushWard test result.");
  }
  return {
    ok: decoded.ok,
    ...(isString(decoded.detail) && decoded.detail.trim() ? { detail: decoded.detail.trim() } : {}),
  };
}
