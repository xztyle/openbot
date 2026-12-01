import { Button, type ButtonRootProps } from "heroui-native";
import { useEffect, useRef } from "react";
import { type LayoutChangeEvent, StyleSheet } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useCSSVariable } from "uniwind";
import { haptics } from "@/shared/lib/haptics";
import { useReducedMotion } from "@/shared/lib/motion";

export interface UiHoldButtonProps {
  holdMs: number;
  variant?: ButtonRootProps["variant"];
  disabled?: boolean;
  label: string;
  accessibilityHint?: string;
  /** Runs when the user holds the button for the full duration. */
  onComplete: () => void;
  /** Runs on a short tap (or when Reduce Motion is on) to open a two-step confirm. */
  onPressWithoutHold: () => void;
}

/**
 * Press-and-hold confirmation button with a Reanimated fill bar.
 * When Reduce Motion is active, falls back directly to two-tap confirmation.
 */
export function UiHoldButton({
  holdMs,
  variant = "primary",
  disabled = false,
  label,
  accessibilityHint,
  onComplete,
  onPressWithoutHold,
}: UiHoldButtonProps) {
  const reducedMotion = useReducedMotion();
  const [foreground, onAccent] = useCSSVariable(["--openbot-text-primary", "--openbot-text-on-accent"]);
  const progress = useSharedValue(0);
  const buttonWidth = useSharedValue(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const completedRef = useRef(false);

  const cancelHold = () => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    cancelAnimation(progress);
    progress.set(withTiming(0, { duration: 140 }));
  };

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    },
    [],
  );

  const fillStyle = useAnimatedStyle(() => ({
    width: buttonWidth.get() * progress.get(),
  }));

  if (reducedMotion) {
    return (
      <Button
        variant={variant}
        size="sm"
        isDisabled={disabled}
        accessibilityHint={accessibilityHint}
        onPress={() => {
          if (disabled) return;
          void haptics.selection();
          onPressWithoutHold();
        }}
      >
        <Button.Label>{label}</Button.Label>
      </Button>
    );
  }

  const fillColor = variant === "primary" || variant === "danger" ? String(onAccent) : String(foreground);

  const handleLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    buttonWidth.set(nativeEvent.layout.width);
  };

  const handlePressIn = () => {
    if (disabled || timerRef.current !== undefined) return;
    completedRef.current = false;
    void haptics.impact("soft");
    cancelAnimation(progress);
    progress.set(0);
    progress.set(withTiming(1, { duration: holdMs, easing: Easing.linear }));
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      completedRef.current = true;
      progress.set(0);
      void haptics.notification("success");
      onComplete();
    }, holdMs);
  };

  const handlePressOut = () => {
    if (completedRef.current) return;
    cancelHold();
  };

  const handlePress = () => {
    if (completedRef.current) {
      completedRef.current = false;
      return;
    }
    cancelHold();
    if (!disabled) {
      void haptics.selection();
      onPressWithoutHold();
    }
  };

  return (
    <Button
      variant={variant}
      size="sm"
      isDisabled={disabled}
      accessibilityHint={accessibilityHint}
      className="overflow-hidden"
      onLayout={handleLayout}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={handlePress}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.fill, { backgroundColor: fillColor, opacity: 0.24 }, fillStyle]}
      />
      <Button.Label>{label}</Button.Label>
    </Button>
  );
}

const styles = StyleSheet.create({
  fill: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
  },
});
