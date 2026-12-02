import MaskedView from "@react-native-masked-view/masked-view";
import { Typography } from "heroui-native";
import { useEffect, useId, useState } from "react";
import { type ColorValue, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useReducedMotion } from "@/shared/lib/motion";
import { isAndroid } from "@/shared/lib/platform";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { useScreenFocusedWhile } from "@/shared/lib/use-screen-focused-while";

/**
 * Text in the foreground colour with a muted band that moves across it, as the desktop activity
 * label does. The text is ordinary content and sets the size. The band is drawn above it, only where
 * the text is, so the text stays visible when the band cannot draw.
 */
export function ThinkingTextGradient({
  text,
  enabled,
  foreground,
  muted,
  type = "body-sm",
  numberOfLines,
}: {
  text: string;
  enabled: boolean;
  foreground: ColorValue;
  muted: ColorValue;
  type?: "body" | "body-sm";
  /** The most lines the text shows; the last shown line ends with an ellipsis. */
  numberOfLines?: number;
}) {
  const gradientId = `thinking-text-band-${useId().replaceAll(":", "")}`;
  const [width, setWidth] = useState(0);
  const reducedMotion = useReducedMotion();
  const appForeground = useAppForeground();
  const focused = useScreenFocusedWhile(enabled && !reducedMotion);
  const active = enabled && !reducedMotion && focused && appForeground;
  const progress = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(progress);
    progress.set(0);
    if (active)
      progress.set(
        withRepeat(
          withTiming(1, {
            duration: 2250,
            easing: Easing.bezier(0.25, 0.1, 0.25, 1),
            reduceMotion: ReduceMotion.System,
          }),
          -1,
          false,
        ),
      );
    return () => cancelAnimation(progress);
  }, [active, progress]);
  const bandStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -2 * width * (1 - interpolate(progress.get(), [0, 0.18, 0.82, 1], [0, 0, 1, 1])) }],
  }));
  const copy = (color: ColorValue) => (
    <Typography.Paragraph type={type} numberOfLines={numberOfLines} style={{ color }}>
      {text}
    </Typography.Paragraph>
  );
  const band = (color: ColorValue) => (
    <Animated.View style={[{ position: "absolute", top: 0, bottom: 0, left: 0, width: width * 3 }, bandStyle]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0.3" stopColor={color} stopOpacity={0} />
            <Stop offset="0.45" stopColor={color} stopOpacity={1} />
            <Stop offset="0.55" stopColor={color} stopOpacity={1} />
            <Stop offset="0.7" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </Animated.View>
  );
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {copy(foreground)}
      {active && width > 0 ? (
        // iOS masks with a layer, so a moving mask costs nothing. Android draws the mask into a new
        // bitmap each time a view in it changes, so there the band moves under a still text mask.
        // Android also gives the masked view its layer only when it first draws, so that frame masks
        // the screen itself and shows black. A layer from the props exists before that frame.
        <MaskedView
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          renderToHardwareTextureAndroid
          maskElement={isAndroid ? copy("#000") : band("#000")}
        >
          {isAndroid ? band(muted) : copy(muted)}
        </MaskedView>
      ) : null}
    </View>
  );
}
