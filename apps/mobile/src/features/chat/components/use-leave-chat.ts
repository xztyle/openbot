import { router, usePreventZoomTransitionDismissal } from "expo-router";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { type ParamListBase, useNavigation } from "expo-router/react-navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { KeyboardController } from "react-native-keyboard-controller";
import { HOME_TAB_ROUTE } from "@/shared/lib/app-navigation";

/** No touch is right of -1, so no swipe can start while the Back button is closing the chat. */
const NO_DISMISSAL = { maxX: -1 };
/** Fallback timeout to clear stuck close locks if a close transition never completes or cancels. */
const CLOSE_LOCK_TIMEOUT_MS = 1_200;

/**
 * Leaves the chat, once. The back button sits in the edge that the iOS swipe back starts from, so
 * one swipe can press it too, and a swipe can catch the zoom back that the button started. Two
 * closes put the native stack out of step with JS, and iOS then starts the zoom back from a removed
 * view and stops the app. So Back does nothing while the chat closes, and it turns off the swipe
 * before the chat closes. Otherwise full-screen swipe-back stays active across the screen.
 */
export function useLeaveChat(): () => void {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const closing = useRef(false);
  const programmaticLeaving = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [leaving, setLeaving] = useState(false);
  usePreventZoomTransitionDismissal({ unstable_dismissalBoundsRect: leaving ? NO_DISMISSAL : undefined });

  const clearResetTimer = useCallback(() => {
    if (resetTimer.current !== null) {
      clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  }, []);

  const resetLocks = useCallback(() => {
    clearResetTimer();
    programmaticLeaving.current = false;
    closing.current = false;
    setLeaving(false);
  }, [clearResetTimer]);

  const scheduleFallbackReset = useCallback(() => {
    clearResetTimer();
    resetTimer.current = setTimeout(() => {
      resetTimer.current = null;
      if (navigation.isFocused()) {
        programmaticLeaving.current = false;
        closing.current = false;
        setLeaving(false);
      }
    }, CLOSE_LOCK_TIMEOUT_MS);
  }, [clearResetTimer, navigation]);

  useEffect(() => {
    const unsubscribes = [
      navigation.addListener("focus", () => {
        resetLocks();
      }),
      navigation.addListener("blur", () => {
        clearResetTimer();
      }),
      navigation.addListener("transitionStart", (event) => {
        if (event.data.closing) {
          closing.current = true;
          scheduleFallbackReset();
        }
      }),
      navigation.addListener("transitionEnd", (event) => {
        // An open transition finishing (`!closing`) must not cancel an in-flight programmatic leave.
        if (!event.data.closing && !programmaticLeaving.current) {
          resetLocks();
        }
      }),
      navigation.addListener("gestureCancel", () => {
        resetLocks();
      }),
    ];
    return () => {
      clearResetTimer();
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [navigation, clearResetTimer, resetLocks, scheduleFallbackReset]);

  useEffect(() => {
    if (!leaving) return;
    // iOS applies the new swipe bounds after the commit that sets them. The frame after it pops the
    // chat, so the zoom back starts with the swipe off.
    const frame = requestAnimationFrame(() => {
      if (router.canGoBack()) router.back();
      else router.replace(HOME_TAB_ROUTE);
    });
    return () => cancelAnimationFrame(frame);
  }, [leaving]);

  return useCallback(() => {
    if (closing.current || programmaticLeaving.current) return;
    closing.current = true;
    programmaticLeaving.current = true;
    scheduleFallbackReset();
    void KeyboardController.dismiss();
    setLeaving(true);
  }, [scheduleFallbackReset]);
}
