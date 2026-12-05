import { useThemeColor } from "heroui-native/hooks";
import { memo, useId } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useCSSVariable } from "uniwind";

// Smooth cubic falloff that reaches zero before the view edge, avoiding a clipping seam
// without stacking multiple MaskedView + BlurView compositor passes.
const SHEET_FADE_STOPS = [
  { offset: 0, opacity: 1 },
  { offset: 0.24, opacity: 0.85 },
  { offset: 0.48, opacity: 0.5 },
  { offset: 0.7, opacity: 0.19 },
  { offset: 0.88, opacity: 0.028 },
  { offset: 0.96, opacity: 0 },
] as const;

// Solid opaque upper plateau for floating chat headers and ticket chips over scrolled messages.
// Fallback stops used when the scrim height is not specified as a numeric style height.
const OPAQUE_TOP_FADE_STOPS = [
  { offset: 0, opacity: 1 },
  { offset: 0.62, opacity: 1 },
  { offset: 0.78, opacity: 0.92 },
  { offset: 0.9, opacity: 0.35 },
  { offset: 1, opacity: 0 },
] as const;

/** Fixed fade tail below the solid opaque header band (matches ChatHeader's 28 pt clearance below 48 pt pills). */
const OPAQUE_TOP_FADE_TAIL = 28;

function resolveOpaqueTopStops(totalHeight: number | undefined, opaqueHeight?: number) {
  if (typeof totalHeight !== "number" || !Number.isFinite(totalHeight) || totalHeight <= OPAQUE_TOP_FADE_TAIL) {
    return OPAQUE_TOP_FADE_STOPS;
  }
  const solidPx =
    typeof opaqueHeight === "number" && Number.isFinite(opaqueHeight)
      ? opaqueHeight
      : totalHeight - OPAQUE_TOP_FADE_TAIL;
  const solidEnd = Math.min(0.92, Math.max(0.62, solidPx / totalHeight));
  const tail = 1 - solidEnd;
  return [
    { offset: 0, opacity: 1 },
    { offset: solidEnd, opacity: 1 },
    { offset: solidEnd + tail * 0.42, opacity: 0.92 },
    { offset: solidEnd + tail * 0.74, opacity: 0.35 },
    { offset: 1, opacity: 0 },
  ] as const;
}

export const ProgressiveSheetBlur = memo(function ProgressiveSheetBlur({
  style,
  edge = "top",
  surface = "sheet",
  opaqueTop = false,
  opaqueHeight,
}: {
  style: StyleProp<ViewStyle>;
  edge?: "top" | "bottom";
  /** The color of the edge fade: a sheet, or the canvas of a full screen. */
  surface?: "canvas" | "sheet";
  /** Keeps the upper band solid opaque so floating headers stay readable over scrolled content. */
  opaqueTop?: boolean;
  /** Optional explicit height in points for the solid opaque band when `opaqueTop` is true. */
  opaqueHeight?: number;
}) {
  const gradientId = `sheet-edge-${useId().replaceAll(":", "")}`;
  const background = useThemeColor("background");
  const sheetBackground = useCSSVariable("--openbot-bg-sheet");
  const stopColor =
    surface === "sheet" && typeof sheetBackground === "string" && sheetBackground.length > 0
      ? sheetBackground
      : background;
  const flattenedHeight = opaqueTop ? StyleSheet.flatten(style)?.height : undefined;
  const numericHeight = typeof flattenedHeight === "number" ? flattenedHeight : undefined;
  const stops = opaqueTop ? resolveOpaqueTopStops(numericHeight, opaqueHeight) : SHEET_FADE_STOPS;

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
            {stops.map(({ offset, opacity }) => (
              <Stop key={offset} offset={offset} stopColor={stopColor} stopOpacity={opacity} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
});
