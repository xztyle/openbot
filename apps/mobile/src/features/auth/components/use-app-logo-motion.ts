import { useCallback, useEffect, useRef } from "react";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { haptics } from "@/shared/lib/haptics";
import { useReducedMotion } from "@/shared/lib/motion";

export type AppLogoAnimation = "none" | "blink";

const BREATHE_HALF_MS = 1_200;
const PRESS_DURATION_MS = 320;
const EASE_SINE = Easing.inOut(Easing.sin);
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

export function useAppLogoMotion({ animation }: { animation: AppLogoAnimation }) {
  const reduceMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const rotateDeg = useSharedValue(0);
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopAnimations = useCallback(() => {
    cancelAnimation(scale);
    cancelAnimation(rotateDeg);
  }, [rotateDeg, scale]);

  const reset = useCallback(() => {
    scale.set(1);
    rotateDeg.set(0);
  }, [rotateDeg, scale]);

  const startIdle = useCallback(() => {
    stopAnimations();
    reset();
    if (animation !== "blink" || reduceMotion) return;
    scale.set(
      withRepeat(
        withSequence(
          ReduceMotion.Never,
          withTiming(1.045, { duration: BREATHE_HALF_MS, easing: EASE_SINE }),
          withTiming(1, { duration: BREATHE_HALF_MS, easing: EASE_SINE }),
        ),
        -1,
        false,
        undefined,
        ReduceMotion.Never,
      ),
    );
  }, [animation, reduceMotion, reset, scale, stopAnimations]);

  useEffect(() => {
    startIdle();
    return () => {
      if (resumeTimer.current) clearTimeout(resumeTimer.current);
      stopAnimations();
    };
  }, [startIdle, stopAnimations]);

  const handlePressIn = useCallback(() => {
    void haptics.impact();
    if (resumeTimer.current) clearTimeout(resumeTimer.current);
    stopAnimations();
    reset();

    if (!reduceMotion) {
      scale.set(
        withSequence(
          ReduceMotion.Never,
          withTiming(0.9, { duration: 100, easing: EASE_OUT }),
          withTiming(1.07, { duration: 120, easing: EASE_OUT }),
          withTiming(1, { duration: 100, easing: EASE_OUT }),
        ),
      );
      rotateDeg.set(
        withSequence(
          ReduceMotion.Never,
          withTiming(-5, { duration: 100, easing: EASE_OUT }),
          withTiming(3, { duration: 120, easing: EASE_OUT }),
          withTiming(0, { duration: 100, easing: EASE_OUT }),
        ),
      );
    }

    resumeTimer.current = setTimeout(startIdle, PRESS_DURATION_MS);
  }, [reduceMotion, reset, rotateDeg, scale, startIdle, stopAnimations]);

  const logoAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.get() }, { rotate: `${rotateDeg.get()}deg` }],
  }));

  return { handlePressIn, logoAnimatedStyle };
}
