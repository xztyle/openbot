import { useThemeColor } from "heroui-native/hooks";
import { memo, useId } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useCSSVariable } from "uniwind";

// Smooth cubic falloff with a deeper opaque plateau so floating headers and ticket chips stay
// readable over scrolled message text without stacking expensive BlurView compositor passes.
const FADE_STOPS = [
  { offset: 0, opacity: 1 },
  { offset: 0.42, opacity: 0.96 },
  { offset: 0.65, opacity: 0.72 },
  { offset: 0.82, opacity: 0.3 },
  { offset: 0.93, opacity: 0.06 },
  { offset: 0.99, opacity: 0 },
] as const;

export const ProgressiveSheetBlur = memo(function ProgressiveSheetBlur({
  style,
  edge = "top",
  surface = "sheet",
}: {
  style: StyleProp<ViewStyle>;
  edge?: "top" | "bottom";
  /** The color of the edge fade: a sheet, or the canvas of a full screen. */
  surface?: "canvas" | "sheet";
}) {
  const gradientId = `sheet-edge-${useId().replaceAll(":", "")}`;
  const background = useThemeColor("background");
  const sheetBackground = useCSSVariable("--openbot-bg-sheet");
  const stopColor =
    surface === "sheet" && typeof sheetBackground === "string" && sheetBackground.length > 0
      ? sheetBackground
      : background;

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={style}
    >
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient
            id={gradientId}
            x1="0%"
            x2="0%"
            y1={edge === "top" ? "0%" : "100%"}
            y2={edge === "top" ? "100%" : "0%"}
          >
            {FADE_STOPS.map(({ offset, opacity }) => (
              <Stop key={offset} offset={offset} stopColor={stopColor} stopOpacity={opacity} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
});
