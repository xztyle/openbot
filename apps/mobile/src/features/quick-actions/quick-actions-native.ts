import { type NativeModule, requireOptionalNativeModule } from "expo";
import { AppState } from "react-native";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";
import { type QuickActionItem, type QuickActionTarget, readQuickActionId } from "./model/quick-action-items";

declare class QuickActionsModule extends NativeModule<{ onQuickAction: (event: { id: string }) => void }> {
  /** Returns false when the phone keeps the old items. */
  setItems(items: QuickActionItem[]): Promise<boolean>;
}

/** `modules/quick-actions`. A build without it, such as Expo Go, has no quick actions. */
const native = requireOptionalNativeModule<QuickActionsModule>("OpenBotQuickActions");

let listening = false;
let navigate: ((target: QuickActionTarget) => void) | null = null;
let pending: QuickActionTarget | null = null;
/** An Android shortcut that the user pinned stays without a session. Its action must not wait for the next account. */
let signedOut = false;
/** The items last confirmed saved by the phone. Android limits the updates of an app in the background. */
let published: string | null = null;
/** Latest desired shortcut snapshot waiting to be committed to native. */
let desired: { value: string; items: QuickActionItem[] } | null = null;
/** Active serialized native write loop so overlapping calls never complete out of order. */
let flushPromise: Promise<void> | null = null;
/** Foreground listener that retries a failed or rejected `setItems` call once the app becomes active. */
let retrySubscription: { remove(): void } | null = null;

/** Hears the chosen actions from the start, so the action that starts the app waits for the screens. */
export function installQuickActions(): void {
  if (listening || !native) return;
  listening = true;
  native.addListener("onQuickAction", ({ id }) => {
    const target = readQuickActionId(id);
    if (!target || signedOut) return;
    if (navigate) navigate(target);
    else pending = target;
  });
}

/** Opens the chosen actions while the signed-in screens show. An action that came before opens now. */
export function setQuickActionNavigator(open: (target: QuickActionTarget) => void): () => void {
  signedOut = false;
  navigate = open;
  const waiting = pending;
  pending = null;
  if (waiting) open(waiting);
  return () => {
    if (navigate === open) navigate = null;
  };
}

function clearRetry(): void {
  retrySubscription?.remove();
  retrySubscription = null;
}

function scheduleForegroundRetry(): void {
  if (retrySubscription) return;
  retrySubscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    clearRetry();
    if (desired && desired.value !== published) void flushQuickActions();
  });
}

async function flushQuickActions(): Promise<void> {
  if (!native) return;
  if (flushPromise) return flushPromise;
  flushPromise = (async () => {
    while (desired && desired.value !== published) {
      const target = desired;
      let saved = false;
      try {
        saved = await native.setItems([...target.items]);
      } catch (error) {
        supportLog.add("warn", "app", `Quick actions not saved: ${supportLogValue(error)}`);
      }
      if (saved) {
        published = target.value;
        if (desired === target) clearRetry();
      } else if (desired === target) {
        scheduleForegroundRetry();
        break;
      }
    }
  })().finally(() => {
    flushPromise = null;
    if (desired && desired.value !== published && !retrySubscription) {
      void flushQuickActions();
    }
  });
  return flushPromise;
}

export async function publishQuickActions(items: readonly QuickActionItem[]): Promise<void> {
  if (!native) return;
  const value = JSON.stringify(items);
  if (value === published && (!desired || desired.value === value)) return;
  desired = { value, items: [...items] };
  clearRetry();
  return flushQuickActions();
}

/** Without a session the icon offers nothing, and an action chosen before does not open after sign-in. */
export function resetQuickActions(): void {
  signedOut = true;
  pending = null;
  void publishQuickActions([]);
}
