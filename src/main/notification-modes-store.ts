import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isBoolean, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import {
  DEFAULT_NOTIFICATION_MODES_SETTINGS,
  MOBILE_NOTIFICATION_MODES,
  type MobileNotificationMode,
  maskPushWardApiKey,
  type NotificationModesSettings,
  PUSHWARD_KEY_MAX_LENGTH,
  type UpdateNotificationModesInput,
  WEB_NOTIFICATION_MODES,
  type WebNotificationMode,
} from "@openbot/contracts/team-protocol/notification-modes-v1";
import { registerSecretValue } from "@openbot/logging";

export type PushWardFeature = "pushNotifications" | "liveActivities" | "reminders";

interface StoredNotificationModes {
  version: 1;
  mobileMode: MobileNotificationMode;
  webMode: WebNotificationMode;
  pushwardApiKey: string | null;
  pushwardPushNotifications: boolean;
  pushwardLiveActivities: boolean;
  pushwardReminders: boolean;
}

function defaultStored(): StoredNotificationModes {
  return {
    version: 1,
    mobileMode: DEFAULT_NOTIFICATION_MODES_SETTINGS.mobileMode,
    webMode: DEFAULT_NOTIFICATION_MODES_SETTINGS.webMode,
    pushwardApiKey: null,
    pushwardPushNotifications: DEFAULT_NOTIFICATION_MODES_SETTINGS.pushward.pushNotifications,
    pushwardLiveActivities: DEFAULT_NOTIFICATION_MODES_SETTINGS.pushward.liveActivities,
    pushwardReminders: DEFAULT_NOTIFICATION_MODES_SETTINGS.pushward.reminders,
  };
}

function sanitizeKey(value: unknown): string | null {
  if (!isString(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > PUSHWARD_KEY_MAX_LENGTH) return null;
  return trimmed;
}

/**
 * Persists the host's per-surface notification delivery modes and PushWard Integration Key in one
 * user-readable JSON file (`0600`). The raw Integration Key stays inside the main process and is
 * registered with the log redactor whenever it is loaded or saved.
 */
export class NotificationModesStore {
  readonly #path: string;
  readonly #listeners = new Set<(settings: NotificationModesSettings) => void>();
  #value: StoredNotificationModes | undefined;

  constructor(path: string) {
    this.#path = path;
  }

  #read(): StoredNotificationModes {
    if (this.#value) return this.#value;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.#path, "utf8"));
    } catch {
      parsed = null;
    }
    const defaults = defaultStored();
    if (!isDynamicRecord(parsed)) {
      this.#value = defaults;
      return this.#value;
    }
    const pushwardApiKey = sanitizeKey(parsed.pushwardApiKey);
    if (pushwardApiKey) registerSecretValue(pushwardApiKey);
    this.#value = {
      version: 1,
      mobileMode: isOneOf(MOBILE_NOTIFICATION_MODES, parsed.mobileMode) ? parsed.mobileMode : defaults.mobileMode,
      webMode: isOneOf(WEB_NOTIFICATION_MODES, parsed.webMode) ? parsed.webMode : defaults.webMode,
      pushwardApiKey,
      pushwardPushNotifications: isBoolean(parsed.pushwardPushNotifications)
        ? parsed.pushwardPushNotifications
        : defaults.pushwardPushNotifications,
      pushwardLiveActivities: isBoolean(parsed.pushwardLiveActivities)
        ? parsed.pushwardLiveActivities
        : defaults.pushwardLiveActivities,
      pushwardReminders: isBoolean(parsed.pushwardReminders) ? parsed.pushwardReminders : defaults.pushwardReminders,
    };
    return this.#value;
  }

  #write(value: StoredNotificationModes): void {
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
    chmodSync(this.#path, 0o600);
  }

  /** Eagerly reads the file so any stored secret is registered with the log redactor at startup. */
  load(): void {
    this.#read();
  }

  /** Returns the public settings view without ever exposing the raw PushWard key. */
  getPublicSettings(includeHint: boolean): NotificationModesSettings {
    const stored = this.#read();
    return {
      mobileMode: stored.mobileMode,
      webMode: stored.webMode,
      pushward: {
        configured: stored.pushwardApiKey !== null,
        keyHint: includeHint ? maskPushWardApiKey(stored.pushwardApiKey) : null,
        pushNotifications: stored.pushwardPushNotifications,
        liveActivities: stored.pushwardLiveActivities,
        reminders: stored.pushwardReminders,
      },
    };
  }

  /** Returns the stored PushWard Integration Key for host-side outbound requests only. */
  getPushWardApiKey(): string | null {
    return this.#read().pushwardApiKey;
  }

  /** Returns true when PushWard is selected for mobile, a key is saved, and `feature` is enabled. */
  isPushWardActiveFor(feature: PushWardFeature): boolean {
    const stored = this.#read();
    if (stored.mobileMode !== "pushward" || stored.pushwardApiKey === null) return false;
    switch (feature) {
      case "pushNotifications":
        return stored.pushwardPushNotifications;
      case "liveActivities":
        return stored.pushwardLiveActivities;
      case "reminders":
        return stored.pushwardReminders;
    }
  }

  /** Applies partial updates, persists atomically with mode `0600`, and notifies listeners. */
  update(input: UpdateNotificationModesInput): NotificationModesSettings {
    const current = this.#read();
    const next: StoredNotificationModes = { ...current };
    if (input.mobileMode !== undefined && isOneOf(MOBILE_NOTIFICATION_MODES, input.mobileMode)) {
      next.mobileMode = input.mobileMode;
    }
    if (input.webMode !== undefined && isOneOf(WEB_NOTIFICATION_MODES, input.webMode)) {
      next.webMode = input.webMode;
    }
    if (input.pushwardApiKey !== undefined) {
      if (input.pushwardApiKey === null) {
        next.pushwardApiKey = null;
      } else {
        const trimmed = input.pushwardApiKey.trim();
        if (!trimmed) {
          next.pushwardApiKey = null;
        } else {
          if (trimmed.length > PUSHWARD_KEY_MAX_LENGTH) {
            throw new Error("PushWard integration key is too long.");
          }
          next.pushwardApiKey = trimmed;
          registerSecretValue(trimmed);
        }
      }
    }
    if (input.pushwardPushNotifications !== undefined) {
      next.pushwardPushNotifications = input.pushwardPushNotifications;
    }
    if (input.pushwardLiveActivities !== undefined) {
      next.pushwardLiveActivities = input.pushwardLiveActivities;
    }
    if (input.pushwardReminders !== undefined) {
      next.pushwardReminders = input.pushwardReminders;
    }
    this.#value = next;
    this.#write(next);
    const publicSettings = this.getPublicSettings(true);
    for (const listener of this.#listeners) listener(publicSettings);
    return publicSettings;
  }

  onChange(listener: (settings: NotificationModesSettings) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}
