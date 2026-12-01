/*
 * Pure, framework-free UI block helpers for decision cards and legacy late-answer persistence.
 * Shared across desktop, web, and mobile without browser globals, SolidJS, or UI imports.
 */

import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import {
  type ConversationUiBlock,
  normalizeConversationUiBlock,
  type UiBlockState,
} from "@openbot/contracts/ui-blocks";
import type { AppMessages, Translate } from "@openbot/i18n";
import type { AppMobileMessages } from "@openbot/i18n/mobile";
import type { DeviceKeyValuePort } from "./device-storage-port";

export const LEGACY_DECISION_ANSWERS_STORAGE_KEY = "openbot:legacy-decision-answers";
export const LEGACY_DECISION_ANSWERS_LIMIT = 100;

export type UiBlockLateAnswerTranslate = Translate<
  Pick<AppMessages & AppMobileMessages, "uiBlock.decision.lateMessage">
>;

export interface LegacyDecisionAnswerStoreOptions {
  storageKey?: string | undefined;
  limit?: number | undefined;
}

export interface LegacyDecisionAnswerStore {
  /** The answer this device gave to a legacy card, read back through the block's own contract. */
  get(block: ConversationUiBlock): UiBlockState | undefined;
  /** Persists the answer for `blockId`, keeping at most `limit` (default 100) entries. */
  remember(blockId: string, state: UiBlockState): void;
  /** Clears in-memory cache so the next read reloads from `kv`. */
  reload(): void;
}

/** The place a link opens, in a word: Meta, Google, TikTok, or the site's host. */
export function linkPlace(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
  if (/(^|\.)(facebook|instagram|meta)\.com$/u.test(host)) return "Meta";
  if (/(^|\.)google\.com$/u.test(host)) return "Google";
  if (/(^|\.)tiktok\.com$/u.test(host)) return "TikTok";
  return host;
}

/** An ads manager page: its button says it shows the campaign. */
export function isAdsManager(url: string): boolean {
  return /^https:\/\/(adsmanager\.facebook\.com|business\.facebook\.com|ads\.google\.com|ads\.tiktok\.com)\//u.test(
    url,
  );
}

/** The owner's answer to a legacy card, as the message that reaches the agent: the question and the choice. */
export function lateAnswerMessage(
  spec: Pick<ConversationUiBlock["spec"], "title">,
  answers: Readonly<Record<string, readonly string[]>>,
  t: UiBlockLateAnswerTranslate,
): string {
  const chosen = Object.values(answers).flat().filter(Boolean).join(", ");
  return t("uiBlock.decision.lateMessage", { title: spec.title ?? "", answer: chosen });
}

/**
 * Per-device store for answers given to legacy decision cards (from before lasting ids).
 * Bounded to 100 entries by default and backed by `DeviceKeyValuePort`.
 */
export function createLegacyDecisionAnswerStore(
  kv: DeviceKeyValuePort,
  options?: LegacyDecisionAnswerStoreOptions,
): LegacyDecisionAnswerStore {
  const storageKey = options?.storageKey ?? LEGACY_DECISION_ANSWERS_STORAGE_KEY;
  const limit = Math.max(1, options?.limit ?? LEGACY_DECISION_ANSWERS_LIMIT);
  const entries = new Map<string, unknown>();
  let loaded = false;

  const ensureLoaded = (): void => {
    if (loaded) return;
    loaded = true;
    try {
      const raw = kv.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (isDynamicRecord(saved)) {
        for (const [blockId, state] of Object.entries(saved)) entries.set(blockId, state);
      }
    } catch {
      // Blocked or corrupted storage keeps answers in memory only.
    }
  };

  return {
    get: (block) => {
      ensureLoaded();
      const state = entries.get(block.blockId);
      return state === undefined ? undefined : normalizeConversationUiBlock({ ...block, state })?.state;
    },
    remember: (blockId, state) => {
      ensureLoaded();
      entries.delete(blockId);
      entries.set(blockId, state);
      while (entries.size > limit) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      try {
        kv.setItem(storageKey, JSON.stringify(Object.fromEntries(entries)));
      } catch {
        // Blocked or full storage keeps it in memory only.
      }
    },
    reload: () => {
      entries.clear();
      loaded = false;
    },
  };
}
