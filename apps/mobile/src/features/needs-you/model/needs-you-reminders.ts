/*
 * Schedules the phone's reminders for Needs you items (chat cards and pinned cards) as local
 * notifications, from the plan of `@openbot/team-client/needs-you-reminders`. A reminder repeats until
 * the item is answered: each time the host's list changes, the phone removes the reminders of items
 * that are gone and plans the rest again. Local notifications fire with no connection, so a reminder
 * reaches the owner also while the app is closed.
 *
 * The Notification Service Extension (iOS) and the messaging service (Android) schedule a first series
 * for a push that the app did not see (ids that start with `NATIVE_REMINDER_PREFIX`); the app replaces
 * them with its own plan once it has the host's list.
 */
import { AGENT_ATTENTION_KINDS, type AgentAttentionItem } from "@openbot/contracts/ipc";
import type { NotificationSound } from "@openbot/contracts/notification-relay";
import { NOTIFICATION_SOUND_FILES } from "@openbot/contracts/notification-relay";
import { isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { NEEDS_YOU_REMINDER_PREFIX, type NeedsYouReminder } from "@openbot/team-client/needs-you-reminders";
import { ticketAnswers, ticketTitle } from "@openbot/team-client/ticket-answers";
import * as Notifications from "expo-notifications";
import { CHAT_CARD_KIND, isPinnedCard } from "@/features/needs-you/model/needs-you";
import { waitedText } from "@/features/needs-you/model/waited-text";
import { androidChannelId } from "@/features/push-notifications/android-notification-channels";
import { isAndroid } from "@/shared/lib/platform";
import { currentText } from "@/shared/lib/text";

/** Reminders that the native extension scheduled for a push. The app's own plan replaces them. */
export const NATIVE_REMINDER_PREFIX = "native-needs-you:";

/**
 * The action buttons of a reminder. A pinned card that asks for an OK answers from the notification;
 * every other item opens the app. Each button needs the phone unlocked and opens the app, which sends
 * the answer over its own connection: no extension answers for the owner.
 */
export const NEEDS_YOU_CATEGORIES = {
  pinnedApproval: "atelier.pinned-approval",
  pinnedReview: "atelier.pinned-review",
  open: "atelier.needs-you",
} as const;

export const NEEDS_YOU_ACTIONS = {
  approve: "approve",
  decline: "decline",
  accept: "accept",
  sendBack: "send-back",
  open: "open",
} as const;

/** The data of a reminder, which a tap or a button reads back. */
export interface NeedsYouReminderData {
  needsYou: true;
  serverId: string;
  agentId: string;
  threadId: string;
  requestId: string;
  kind: AgentAttentionItem["kind"];
}

let categoriesReady: Promise<void> | null = null;

/** Registers the action buttons once per app run, in the interface language of that moment. */
export function registerNeedsYouCategories(): Promise<void> {
  categoriesReady ??= (async () => {
    const { t } = currentText();
    const confirm = { opensAppToForeground: true, isAuthenticationRequired: true } as const;
    await Notifications.setNotificationCategoryAsync(NEEDS_YOU_CATEGORIES.pinnedApproval, [
      {
        identifier: NEEDS_YOU_ACTIONS.approve,
        buttonTitle: t("workspace.needsYou.ticket.approve"),
        options: confirm,
      },
      {
        identifier: NEEDS_YOU_ACTIONS.decline,
        buttonTitle: t("workspace.needsYou.ticket.decline"),
        options: { ...confirm, isDestructive: true },
      },
    ]);
    await Notifications.setNotificationCategoryAsync(NEEDS_YOU_CATEGORIES.pinnedReview, [
      {
        identifier: NEEDS_YOU_ACTIONS.accept,
        buttonTitle: t("workspace.needsYou.ticket.acceptAsIs"),
        options: confirm,
      },
      // A send-back needs a note, which the app asks for.
      {
        identifier: NEEDS_YOU_ACTIONS.sendBack,
        buttonTitle: t("workspace.needsYou.ticket.sendBack"),
        options: confirm,
      },
    ]);
    await Notifications.setNotificationCategoryAsync(NEEDS_YOU_CATEGORIES.open, [
      {
        identifier: NEEDS_YOU_ACTIONS.open,
        buttonTitle: t("mobile.workspace.needsYou.action.open"),
        options: confirm,
      },
    ]);
  })().catch(() => {
    categoriesReady = null;
  });
  return categoriesReady;
}

/** The button set of an item: answers only for a pinned card whose question is an OK. */
function categoryOf(item: AgentAttentionItem): (typeof NEEDS_YOU_CATEGORIES)[keyof typeof NEEDS_YOU_CATEGORIES] {
  if (!isPinnedCard(item) || item.signIn) return NEEDS_YOU_CATEGORIES.open;
  if (item.asks === "approval") return NEEDS_YOU_CATEGORIES.pinnedApproval;
  if (item.asks === "review-escalated") return NEEDS_YOU_CATEGORIES.pinnedReview;
  return NEEDS_YOU_CATEGORIES.open;
}

/** Reads the data of a reminder, or `null` for another notification. */
export function needsYouReminderData(data: unknown): NeedsYouReminderData | null {
  if (!isDynamicRecord(data) || data.needsYou !== true) return null;
  const { serverId, agentId, threadId, requestId, kind } = data;
  if (!isString(serverId) || !isString(agentId) || !isString(requestId)) return null;
  return {
    needsYou: true,
    serverId,
    agentId,
    threadId: isString(threadId) ? threadId : "",
    requestId,
    kind: isOneOf(AGENT_ATTENTION_KINDS, kind) ? kind : "question",
  };
}

/** The ids of the reminders that are scheduled now: the app's and the extension's. */
async function scheduledReminderIds(): Promise<string[]> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  return scheduled
    .map((request) => request.identifier)
    .filter((id) => id.startsWith(NEEDS_YOU_REMINDER_PREFIX) || id.startsWith(NATIVE_REMINDER_PREFIX));
}

/** Removes every reminder, as when the owner signs out or turns notifications off. */
export async function cancelNeedsYouReminders(): Promise<void> {
  for (const id of await scheduledReminderIds()) await Notifications.cancelScheduledNotificationAsync(id);
}

/**
 * Replaces the scheduled reminders with `plan`. `agentName` names the agent of an item; `sound` is the
 * phone's notification sound, or `null` for silent reminders. A reminder that `keep` accepts stays,
 * such as one of a server whose list has not come yet.
 */
export async function scheduleNeedsYouReminders(
  plan: readonly NeedsYouReminder[],
  agentName: (serverId: string, agentId: string) => string,
  sound: NotificationSound | null,
  keep: (id: string) => boolean = () => false,
): Promise<void> {
  await registerNeedsYouCategories();
  const text = currentText();
  const { t } = text;
  const wanted = new Set(plan.map((reminder) => reminder.id));
  for (const id of await scheduledReminderIds()) {
    // A reminder of the same item at the same step is the same: it keeps its time.
    if (!wanted.has(id) && !keep(id)) await Notifications.cancelScheduledNotificationAsync(id);
  }
  const kept = new Set(await scheduledReminderIds());
  for (const reminder of plan) {
    if (kept.has(reminder.id)) continue;
    const { item, serverId } = reminder;
    const name = agentName(serverId, item.agentId);
    const what = isPinnedCard(item) ? ticketTitle(item) : t(CHAT_CARD_KIND[item.kind]);
    const answers = isPinnedCard(item) ? ticketAnswers(item, t) : null;
    const data: NeedsYouReminderData = {
      needsYou: true,
      serverId,
      agentId: item.agentId,
      threadId: item.threadId,
      requestId: String(item.requestId),
      kind: item.kind,
    };
    await Notifications.scheduleNotificationAsync({
      identifier: reminder.id,
      content: {
        title: t("mobile.workspace.needsYou.reminder.title", { name }),
        body: t("mobile.workspace.needsYou.reminder.body", { what, waited: waitedText(reminder.waitedMs, text) }),
        data: { ...data },
        categoryIdentifier: answers?.primary?.decision ? categoryOf(item) : NEEDS_YOU_CATEGORIES.open,
        // iOS groups the reminders of one item, so they replace one another on the Lock Screen.
        threadIdentifier: reminder.itemKey,
        sound: sound === null ? false : sound === "default" ? "default" : NOTIFICATION_SOUND_FILES[sound],
        // After an hour a reminder breaks through Focus (time-sensitive), as an unanswered OK matters.
        interruptionLevel: reminder.urgent ? "timeSensitive" : "active",
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(reminder.at),
        ...(isAndroid ? { channelId: androidChannelId(sound) } : {}),
      },
    });
  }
}
