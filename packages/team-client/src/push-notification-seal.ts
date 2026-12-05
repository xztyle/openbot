import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import {
  decodeLiveActivityBytes,
  LIVE_ACTIVITY_NONCE_BYTES,
  LIVE_ACTIVITY_SECRET_BYTES,
  sealLiveActivity,
} from "./live-activity-seal";

/**
 * The host sends an iOS notification through the OpenBot relay and Apple, so it seals the agent name
 * and the text with keys that only the phone and the host know. The Notification Service Extension
 * of the app opens it before iOS shows it (`NotificationService.swift` in the mobile app plugins).
 *
 * The seal is the Live Activity seal with keys of their own, made from the same host secret, so a
 * sealed notification does not open as a Live Activity update or the reverse.
 */
export interface PushNotificationKeys {
  seal: Uint8Array;
  tag: Uint8Array;
}

export const PUSH_NOTIFICATION_KINDS = [
  "reply",
  "failed",
  "input",
  "approval",
  "browser",
  "sign-in",
  "workflow",
  "summary",
  "alert",
  "mention",
  "dm",
  "resolved",
] as const;

export type PushNotificationKind = (typeof PUSH_NOTIFICATION_KINDS)[number];

/** What the extension shows, and what the app opens when the user taps the notification. */
export interface PushNotificationContent {
  serverId: string;
  agentId: string;
  threadId: string | null;
  kind: PushNotificationKind;
  title: string;
  body: string;
  channelId?: string;
  messageId?: string;
  requestId?: string;
  createdAt?: string;
  previewText?: string;
  previewTruncated?: boolean;
}

const TAG_BYTES = 16;
const BLOCK_BYTES = 32;

export function pushNotificationKeys(secret: Uint8Array): PushNotificationKeys {
  if (secret.length !== LIVE_ACTIVITY_SECRET_BYTES) throw new Error("The notification secret has a wrong size.");
  const derive = (label: string) => hmac(sha256, secret, utf8ToBytes(`openbot push notification ${label}`));
  return { seal: derive("seal"), tag: derive("tag") };
}

/** Seals `content` for the extension. Use a new random `nonce` for each seal. */
export function sealPushNotification(
  content: PushNotificationContent,
  keys: PushNotificationKeys,
  nonce: Uint8Array,
): string {
  return sealLiveActivity(JSON.stringify(content), keys, nonce);
}

/** Opens a sealed notification, or returns `null` when the tag or the content is not valid. */
export function openPushNotification(sealed: string, keys: PushNotificationKeys): PushNotificationContent | null;
export function openPushNotification(
  sealed: string,
  expectedServerId: string,
  keys: PushNotificationKeys,
): PushNotificationContent | null;
export function openPushNotification(
  sealed: string,
  keysOrServerId: PushNotificationKeys | string,
  maybeKeys?: PushNotificationKeys,
): PushNotificationContent | null {
  const expectedServerId = isString(keysOrServerId) ? keysOrServerId : undefined;
  const keys = isString(keysOrServerId) ? maybeKeys : keysOrServerId;
  if (!keys) return null;
  const bytes = decodeLiveActivityBytes(sealed);
  if (!bytes || bytes.length <= LIVE_ACTIVITY_NONCE_BYTES + TAG_BYTES) return null;
  const body = bytes.subarray(0, bytes.length - TAG_BYTES);
  const tag = bytes.subarray(bytes.length - TAG_BYTES);
  const expected = hmac(sha256, keys.tag, body).subarray(0, TAG_BYTES);
  let difference = 0;
  for (let index = 0; index < TAG_BYTES; index += 1) {
    difference |= (expected[index] ?? 0) ^ (tag[index] ?? 0);
  }
  if (difference !== 0) return null;
  const nonce = body.subarray(0, LIVE_ACTIVITY_NONCE_BYTES);
  const cipher = body.subarray(LIVE_ACTIVITY_NONCE_BYTES);
  const plain = new Uint8Array(cipher.length);
  for (let offset = 0; offset < cipher.length; offset += BLOCK_BYTES) {
    const block = offset / BLOCK_BYTES;
    const stream = hmac(
      sha256,
      keys.seal,
      concatBytes(
        nonce,
        new Uint8Array([(block >>> 24) & 0xff, (block >>> 16) & 0xff, (block >>> 8) & 0xff, block & 0xff]),
      ),
    );
    for (let index = 0; index < BLOCK_BYTES && offset + index < cipher.length; index += 1) {
      plain[offset + index] = (cipher[offset + index] ?? 0) ^ (stream[index] ?? 0);
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
  if (!isDynamicRecord(parsed)) return null;
  const {
    serverId,
    agentId,
    threadId,
    kind,
    title,
    body: text,
    channelId,
    messageId,
    requestId,
    createdAt,
    previewText,
    previewTruncated,
  } = parsed;
  if (!isString(serverId) || !isString(agentId) || !isString(title) || !isString(text)) return null;
  if (expectedServerId !== undefined && serverId !== expectedServerId) return null;
  if (threadId !== null && threadId !== undefined && !isString(threadId)) return null;
  if (!isOneOf(PUSH_NOTIFICATION_KINDS, kind)) return null;
  if (channelId !== undefined && !isString(channelId)) return null;
  if (messageId !== undefined && !isString(messageId)) return null;
  if (requestId !== undefined && !isString(requestId)) return null;
  if (createdAt !== undefined && !isString(createdAt)) return null;
  if (previewText !== undefined && !isString(previewText)) return null;
  if (previewTruncated !== undefined && typeof previewTruncated !== "boolean") return null;
  return {
    serverId,
    agentId,
    threadId: isString(threadId) ? threadId : null,
    kind,
    title,
    body: text,
    ...(channelId !== undefined ? { channelId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(previewText ? { previewText } : {}),
    ...(previewTruncated === true ? { previewTruncated: true } : {}),
  };
}
