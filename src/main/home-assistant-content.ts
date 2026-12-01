import type { AppTranslate } from "@openbot/i18n";

/**
 * What the Home Assistant relay sends to the phone. Home Assistant passes it through Google's Firebase
 * without end-to-end encryption, so it must say nothing about the owner's work. These functions take
 * counts only, never an agent, a card or a message, so no name, text or id can reach the phone.
 */

export const STATUS_TAG = "atelier-status";
export const CHAT_CARDS_TAG = "atelier-chat-cards";
export const PINNED_CARDS_TAG = "atelier-pinned-cards";
/** A tap on a notification opens the Atelier app, at its home. */
const APP_URL = "atelier://";

export type CardKind = "chat" | "pinned";

/** The body of `notify.<target>` in Home Assistant. Only these fields can leave the host. */
export interface HomeAssistantMessage {
  readonly message: string;
  readonly title?: string;
  readonly data: HomeAssistantData;
}

/** The fields of the companion app that the relay uses (Live Activities and notifications). */
export interface HomeAssistantData {
  readonly tag: string;
  readonly group?: string;
  readonly url?: string;
  readonly push?: { readonly "interruption-level": "time-sensitive" | "active" };
  readonly live_update?: true;
  readonly silent?: true;
  readonly critical_text?: string;
  readonly progress?: number;
  readonly progress_max?: number;
  readonly notification_icon?: string;
  readonly notification_icon_color?: string;
  readonly progress_bar_color?: string;
  readonly background_color?: string;
  readonly text_color?: string;
}

export interface StatusCounts {
  /** Chat cards and pinned cards that wait for the owner. */
  readonly needs: number;
  readonly working: number;
  readonly agents: number;
}

const NEEDS_STYLE = {
  notification_icon: "mdi:hand-back-right",
  notification_icon_color: "#E0662F",
  background_color: "#171411",
  text_color: "#F6F1E7",
};

const WORKING_STYLE = {
  notification_icon: "mdi:cog-outline",
  notification_icon_color: "#B4441F",
  progress_bar_color: "#B4441F",
  background_color: "#F6F1E7",
  text_color: "#171411",
};

/** One notification for all the cards of one kind that wait; a newer one replaces it on the phone. */
export function cardNotification(kind: CardKind, count: number, t: AppTranslate): HomeAssistantMessage {
  const chat = kind === "chat";
  return {
    title: t("notification.homeAssistant.title"),
    message: chat
      ? t("notification.homeAssistant.chatCards", { count })
      : t("notification.homeAssistant.pinnedCards", { count }),
    data: {
      tag: chat ? CHAT_CARDS_TAG : PINNED_CARDS_TAG,
      group: "atelier",
      url: APP_URL,
      // A chat card stops an agent, so it may break through Focus.
      push: { "interruption-level": chat ? "time-sensitive" : "active" },
    },
  };
}

/** The Live Activity: who needs the owner and who works; null when there is nothing to show. */
export function statusActivity(counts: StatusCounts, t: AppTranslate): HomeAssistantMessage | null {
  const working = t("notification.homeAssistant.working", { count: counts.working });
  const base = { tag: STATUS_TAG, live_update: true } as const;
  if (counts.needs > 0) {
    const needs = t("notification.homeAssistant.needsYou", { count: counts.needs });
    return {
      title: t("notification.homeAssistant.title"),
      message: counts.working > 0 ? `${needs} · ${working}` : needs,
      data: { ...base, ...NEEDS_STYLE, critical_text: String(counts.needs) },
    };
  }
  if (counts.working === 0) return null;
  const max = Math.max(counts.agents, counts.working);
  return {
    title: t("notification.homeAssistant.title"),
    message: working,
    data: {
      ...base,
      ...WORKING_STYLE,
      silent: true,
      progress: counts.working,
      progress_max: max,
      critical_text: `${counts.working}/${max}`,
    },
  };
}

/** Removes a notification, or ends the Live Activity, with this tag. */
export function clearMessage(tag: string): HomeAssistantMessage {
  return { message: "clear_notification", data: { tag } };
}
