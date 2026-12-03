// The desktop notification switches and the event main sends when the user clicks a notification.
export {
  DEFAULT_NOTIFICATION_MODES_SETTINGS,
  decodeNotificationModesSettings,
  decodePushWardTestResult,
  decodeUpdateNotificationModesInput,
  MOBILE_NOTIFICATION_MODES,
  type MobileNotificationMode,
  maskPushWardApiKey,
  type NotificationModesSettings,
  type PushWardSettings,
  type PushWardTestResult,
  type UpdateNotificationModesInput,
  WEB_NOTIFICATION_MODES,
  type WebNotificationMode,
} from "./team-protocol/notification-modes-v1";

export interface NotificationPreference {
  desktopNotifications: boolean;
  /** Show the start of the agent's reply, question or command instead of a fixed text. */
  messagePreview: boolean;
}

// The conversation a clicked notification was about. The renderer opens it.
export interface NotificationOpenedEvent {
  serverId: string;
  agentId: string;
  threadId: string | null;
  /** The channel of a channel notification. The renderer opens the channel, not the agent chat. */
  channelId?: string;
}
