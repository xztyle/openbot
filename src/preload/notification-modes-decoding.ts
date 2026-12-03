import { isBoolean, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import {
  MOBILE_NOTIFICATION_MODES,
  type NotificationModesSettings,
  PUSHWARD_HINT_MAX_LENGTH,
  PUSHWARD_TEST_DETAIL_MAX_LENGTH,
  type PushWardTestResult,
  WEB_NOTIFICATION_MODES,
} from "@openbot/contracts/team-protocol/notification-modes-v1";

/** Independent main-to-renderer boundary for notification modes. Do not import or alias the `FromHost` decoder. */
export function decodeNotificationModesSettingsFromMain(value: unknown): NotificationModesSettings {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(MOBILE_NOTIFICATION_MODES, value.mobileMode) ||
    !isOneOf(WEB_NOTIFICATION_MODES, value.webMode) ||
    !isDynamicRecord(value.pushward)
  ) {
    throw new Error("Invalid notification mode settings from main.");
  }
  const pw = value.pushward;
  if (
    !isBoolean(pw.configured) ||
    (pw.keyHint !== null && (!isString(pw.keyHint) || pw.keyHint.length > PUSHWARD_HINT_MAX_LENGTH)) ||
    !isBoolean(pw.pushNotifications) ||
    !isBoolean(pw.liveActivities) ||
    !isBoolean(pw.reminders)
  ) {
    throw new Error("Invalid PushWard settings from main.");
  }
  return {
    mobileMode: value.mobileMode,
    webMode: value.webMode,
    pushward: {
      configured: pw.configured,
      keyHint: pw.keyHint && pw.keyHint.length > 0 ? pw.keyHint : null,
      pushNotifications: pw.pushNotifications,
      liveActivities: pw.liveActivities,
      reminders: pw.reminders,
    },
  };
}

/** Independent main-to-renderer boundary for PushWard test results. Do not import or alias the `FromHost` decoder. */
export function decodePushWardTestResultFromMain(value: unknown): PushWardTestResult {
  if (
    !isDynamicRecord(value) ||
    !isBoolean(value.ok) ||
    (value.detail !== undefined && (!isString(value.detail) || value.detail.length > PUSHWARD_TEST_DETAIL_MAX_LENGTH))
  ) {
    throw new Error("Invalid PushWard test result from main.");
  }
  const detail = value.detail?.trim();
  return {
    ok: value.ok,
    ...(detail ? { detail } : {}),
  };
}
