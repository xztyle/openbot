import type {
  AgentEvent,
  ClientAgentSummary,
  ServerNotificationLevel,
  TeamRealtimeEvent,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import type { AppTranslate } from "@openbot/i18n";
import { redactText } from "@openbot/logging";
import {
  type AgentNotificationChannel,
  notificationForAgentEvent,
  notificationRequestKey,
} from "@openbot/team-client/agent-notifications";
import type { ChannelNotificationContent } from "@openbot/team-client/channel-notifications";
import { isNotificationTextEnabled } from "./web-notification-text";

const PERMISSION_ASKED_KEY = "openbot.web.notification-permission-asked";
/** The tab of this browser that has focus. The tab that speaks for a host is often in the background. */
const FOCUSED_TAB_KEY = "openbot.web.focused-tab";
/** Short-lived cross-tab lease so N open tabs do not play N sounds or race on `new Notification`. */
const EVENT_LEASE_KEY = "openbot.web.notification-leases";
const EVENT_LEASE_MS = 10_000;
const EVENT_LEASE_LIMIT = 80;
const NOTIFICATION_CHANNEL = "openbot.web.notifications";
const TAB_ID = crypto.randomUUID();

/**
 * Asks the browser for notification permission and returns the current permission state. The browser
 * shows its prompt only from a user action. Without `again`, this browser asks once; a menu choice for
 * notifications asks again while the browser has no answer.
 */
export function requestWebNotificationPermission(
  again = false,
  onResult?: (permission: NotificationPermission) => void,
): NotificationPermission | "unsupported" {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  // A send that a queue releases later is no user action. The browser would ignore the request.
  if (navigator.userActivation && !navigator.userActivation.isActive) return "default";
  try {
    if (!again && window.localStorage.getItem(PERMISSION_ASKED_KEY)) return "default";
    window.localStorage.setItem(PERMISSION_ASKED_KEY, "1");
  } catch {
    // Without storage, the browser's own answer still stops a second prompt.
  }
  try {
    // Older Safari answers through a callback and returns no promise.
    void Promise.resolve(Notification.requestPermission())
      .then((result) => onResult?.(result))
      .catch(() => undefined);
  } catch {
    // A refused request must not stop the send that asked for it.
  }
  return "default";
}

/** A tab that crashed cannot remove its record, so a record ends unless its focused tab renews it. */
const FOCUS_RECORD_MS = 60_000;

/** The focused tab and the end of its record, or null. */
function readFocusRecord(): { tabId: string; until: number } | null {
  try {
    const [tabId, until] = (window.localStorage.getItem(FOCUSED_TAB_KEY) ?? "").split(" ");
    const end = Number(until);
    return tabId && Number.isFinite(end) ? { tabId, until: end } : null;
  } catch {
    return null;
  }
}

function anotherTabFocused(): boolean {
  if (document.hasFocus()) return false;
  const record = readFocusRecord();
  return Boolean(record && record.tabId !== TAB_ID && record.until > Date.now());
}

/** Claims a cross-tab lease for `leaseKey`. Returns false when another tab already holds it. */
function claimWebNotificationLease(leaseKey: string): boolean {
  const now = Date.now();
  try {
    const raw = window.localStorage.getItem(EVENT_LEASE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const leases: Record<string, { tabId: string; until: number }> = {};
    if (isDynamicRecord(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (!isDynamicRecord(value) || !isString(value.tabId) || !isNumber(value.until)) continue;
        if (value.until > now) leases[key] = { tabId: value.tabId, until: value.until };
      }
    }
    const existing = leases[leaseKey];
    if (existing && existing.tabId !== TAB_ID) return false;
    leases[leaseKey] = { tabId: TAB_ID, until: now + EVENT_LEASE_MS };
    const entries = Object.entries(leases);
    const trimmed =
      entries.length > EVENT_LEASE_LIMIT
        ? Object.fromEntries(entries.sort((a, b) => b[1].until - a[1].until).slice(0, EVENT_LEASE_LIMIT))
        : leases;
    window.localStorage.setItem(EVENT_LEASE_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    return true;
  }
}

function agentEventLeaseKey(hostId: string, event: AgentEvent | TeamRealtimeEvent): string | null {
  switch (event.type) {
    case "prompt":
    case "approval":
    case "browser-takeover-requested":
    case "agent-input-resolved":
    case "browser-takeover-resolved":
      return notificationRequestKey(hostId, event);
    case "turn-completed":
      return `${hostId}:turn:${event.agentId}:${event.turnId}:${event.status}`;
    case "error":
      return `${hostId}:error:${event.agentId ?? ""}:${event.code}:${event.message}`;
    default:
      return null;
  }
}

/**
 * Coordinates sound cues across tabs: skips when another tab holds focus, and claims a short-lived
 * cross-tab lease for the event so N open tabs play the cue once.
 */
export function claimWebNotificationSound(hostId: string, event: AgentEvent | TeamRealtimeEvent): boolean {
  if (anotherTabFocused()) return false;
  const leaseKey = agentEventLeaseKey(hostId, event);
  return leaseKey === null ? true : claimWebNotificationLease(leaseKey);
}

let notificationChannel: BroadcastChannel | null = null;
let notificationChannelUsers = 0;

function closeLocalRequestNotification(key: string): void {
  const notification = requestNotifications.get(key);
  if (!notification) return;
  requestNotifications.delete(key);
  notification.close();
}

function relayWithdrawal(key: string): void {
  try {
    if (notificationChannel) {
      notificationChannel.postMessage({ type: "withdraw", key });
      return;
    }
    if (typeof BroadcastChannel === "undefined") return;
    const ephemeral = new BroadcastChannel(NOTIFICATION_CHANNEL);
    ephemeral.postMessage({ type: "withdraw", key });
    ephemeral.close();
  } catch {
    // Best-effort cross-tab relay.
  }
}

/** Keeps the record of the focused tab current, so that no tab of this browser notifies while one has focus. */
export function watchWebTabFocus(): () => void {
  let renewal: ReturnType<typeof setInterval> | undefined;
  const mark = () => {
    try {
      window.localStorage.setItem(FOCUSED_TAB_KEY, `${TAB_ID} ${Date.now() + FOCUS_RECORD_MS}`);
    } catch {
      // Without storage, each tab knows only its own focus.
    }
  };
  const focus = () => {
    clearInterval(renewal);
    mark();
    renewal = setInterval(mark, FOCUS_RECORD_MS / 2);
  };
  const blur = () => {
    clearInterval(renewal);
    renewal = undefined;
    try {
      if (readFocusRecord()?.tabId === TAB_ID) window.localStorage.removeItem(FOCUSED_TAB_KEY);
    } catch {
      // As above.
    }
  };
  const onChannelMessage = (event: MessageEvent) => {
    if (isDynamicRecord(event.data) && event.data.type === "withdraw" && isString(event.data.key))
      closeLocalRequestNotification(event.data.key);
  };
  if (typeof BroadcastChannel !== "undefined") {
    try {
      notificationChannel ??= new BroadcastChannel(NOTIFICATION_CHANNEL);
      notificationChannelUsers += 1;
      notificationChannel.addEventListener("message", onChannelMessage);
    } catch {
      // BroadcastChannel unavailable.
    }
  }
  if (document.hasFocus()) focus();
  window.addEventListener("focus", focus);
  window.addEventListener("blur", blur);
  window.addEventListener("pagehide", blur);
  return () => {
    window.removeEventListener("focus", focus);
    window.removeEventListener("blur", blur);
    window.removeEventListener("pagehide", blur);
    if (notificationChannel) {
      notificationChannel.removeEventListener("message", onChannelMessage);
      notificationChannelUsers = Math.max(0, notificationChannelUsers - 1);
      if (notificationChannelUsers === 0) {
        notificationChannel.close();
        notificationChannel = null;
      }
    }
    blur();
  };
}

function browserFocused(): boolean {
  if (document.hasFocus()) return true;
  const record = readFocusRecord();
  return Boolean(record && record.until > Date.now());
}

/** The tag of a page notification about `what` (a request, a chat or a channel) of a host, the same in each tab. */
function notificationTag(hostId: string, what: string): string {
  return `openbot:${hostId}:${what}`;
}

/** The shown notifications that wait for an answer, by request, as on desktop. */
const requestNotifications = new Map<string, Notification>();
/** As many as the desktop keeps. */
const REQUEST_NOTIFICATION_LIMIT = 50;

/** Closes the notification of a request that was answered or cancelled, on any device and in any tab. */
export function withdrawWebAgentNotification(hostId: string, event: AgentEvent): void {
  if (event.type !== "agent-input-resolved" && event.type !== "browser-takeover-resolved") return;
  const key = notificationRequestKey(hostId, event);
  if (!key) return;
  closeLocalRequestNotification(key);
  relayWithdrawal(key);
}

/**
 * Shows a host's agent event as a browser notification while no tab of the app has focus, as the
 * desktop does while its window does not have focus. Each tab that opened the host gets the event, so
 * a cross-tab lease and shared tag keep one notification per event.
 */
export function showWebAgentNotification(options: {
  hostId: string;
  event: AgentEvent;
  agents: ClientAgentSummary[];
  level: ServerNotificationLevel;
  translate: AppTranslate;
  /** The channel whose thread the event came from, or null. */
  channel: AgentNotificationChannel | null;
  /** The agent whose chat shows this teammate's request, or null. The notification then opens that chat. */
  delegatorAgentId?: string | null;
  onOpen(agentId: string, channelId: string | undefined): void;
}): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || browserFocused()) return;
  // The question or the approval reason shows only when the user turned it on: a notification can
  // show on a lock screen.
  const content = notificationForAgentEvent(
    options.event,
    options.agents,
    options.translate,
    options.level,
    isNotificationTextEnabled() ? { reply: null, redact: redactText } : null,
    options.channel,
    options.channel ? null : (options.delegatorAgentId ?? null),
  );
  if (!content) return;
  const key = notificationRequestKey(options.hostId, options.event);
  const leaseKey = key ?? agentEventLeaseKey(options.hostId, options.event);
  if (leaseKey && !claimWebNotificationLease(leaseKey)) return;
  try {
    const notification = new Notification(content.title, {
      body: content.body,
      // A request's key names its host already.
      tag: key ? `openbot:${key}` : notificationTag(options.hostId, `agent:${content.agentId}`),
    });
    if (key) {
      // A provider can use a request id again. The newest notification replaces the one before it.
      requestNotifications.get(key)?.close();
      requestNotifications.set(key, notification);
      // A lost connection can drop the answer of a request, so the oldest entries go.
      for (const oldest of requestNotifications.keys()) {
        if (requestNotifications.size <= REQUEST_NOTIFICATION_LIMIT) break;
        requestNotifications.delete(oldest);
      }
      notification.addEventListener("close", () => {
        if (requestNotifications.get(key) === notification) requestNotifications.delete(key);
      });
    }
    notification.addEventListener("click", () => {
      window.focus();
      notification.close();
      options.onOpen(content.agentId, content.channelId);
    });
  } catch {
    // Some mobile browsers show notifications only from a service worker.
  }
}

/** The shown reply notification of each channel, by host. A newer reply in the channel replaces it. */
const channelNotifications = new Map<string, Notification>();

/**
 * Shows channel replies as browser notifications while no tab of the app has focus, as the desktop does.
 * A cross-tab lease and channel tag keep one notification per reply across tabs.
 */
export function showWebChannelNotifications(options: {
  hostId: string;
  replies: readonly ChannelNotificationContent[];
  onOpen(channelId: string): void;
}): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || browserFocused()) return;
  for (const reply of options.replies) {
    if (!claimWebNotificationLease(`channel:${options.hostId}:${reply.channelId}:${reply.agentId}:${reply.body}`))
      continue;
    const key = `${options.hostId}\n${reply.channelId}`;
    try {
      const notification = new Notification(reply.title, {
        body: reply.body,
        tag: notificationTag(options.hostId, reply.channelId),
      });
      channelNotifications.get(key)?.close();
      channelNotifications.set(key, notification);
      notification.addEventListener("close", () => {
        if (channelNotifications.get(key) === notification) channelNotifications.delete(key);
      });
      notification.addEventListener("click", () => {
        window.focus();
        notification.close();
        options.onOpen(reply.channelId);
      });
    } catch {
      // As above.
    }
  }
}
