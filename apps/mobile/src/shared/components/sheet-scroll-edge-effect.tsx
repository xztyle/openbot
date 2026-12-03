import MaskedView from "@react-native-masked-view/masked-view";
import { useId } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { ProgressiveSheetBlur } from "@/shared/components/progressive-sheet-blur";
import { isIOS } from "@/shared/lib/platform";

const ANDROID_SHEET_FADE_STOPS = [
  { offset: "0", opacity: 1 },
  { offset: "0.24", opacity: 0.85 },
  { offset: "0.5", opacity: 0.5 },
  { offset: "0.72", opacity: 0.19 },
  { offset: "0.9", opacity: 0.028 },
  { offset: "1", opacity: 0 },
] as const;

const ANDROID_OPAQUE_TOP_FADE_STOPS = [
  { offset: "0", opacity: 1 },
  { offset: "0.62", opacity: 1 },
  { offset: "0.78", opacity: 0.92 },
  { offset: "0.9", opacity: 0.35 },
  { offset: "1", opacity: 0 },
] as const;

interface SheetScrollEdgeEffectProps {
  style: StyleProp<ViewStyle>;
  edge?: "top" | "bottom";
  /** The color under the content: a sheet, or the canvas of a full screen. */
  surface?: "canvas" | "sheet";
  /** Keeps the upper band solid opaque so floating headers stay readable over scrolled content. */
  opaqueTop?: boolean;
}

/**
 * The edge where content scrolls under a bar. Sheets and full screens have the same effect: a
 * progressive blur on iOS, and on Android, which has no cheap blur, a fade into the surface color.
 */
export function SheetScrollEdgeEffect({
  style,
  edge = "top",
  surface = "canvas",
  opaqueTop = false,
}: SheetScrollEdgeEffectProps) {
  const maskId = `sheet-scroll-edge-mask-${useId().replaceAll(":", "")}`;
  if (isIOS) return <ProgressiveSheetBlur style={style} edge={edge} surface={surface} opaqueTop={opaqueTop} />;

  const stops = opaqueTop ? ANDROID_OPAQUE_TOP_FADE_STOPS : ANDROID_SHEET_FADE_STOPS;

  return (
    <View pointerEvents="none" style={style}>
      <MaskedView
        style={{ flex: 1 }}
        maskElement={
          <Svg height="100%" width="100%">
            <Defs>
              <LinearGradient id={maskId} x1="0" x2="0" y1={edge === "top" ? "0" : "1"} y2={edge === "top" ? "1" : "0"}>
                {stops.map(({ offset, opacity }) => (
                  <Stop key={offset} offset={offset} stopColor="#000000" stopOpacity={opacity} />
                ))}
              </LinearGradient>
            </Defs>
            <Rect fill={`url(#${maskId})`} height="100%" width="100%" />
          </Svg>
        }
      >
        <View className={surface === "sheet" ? "flex-1 bg-sheet" : "flex-1 bg-background"} />
      </MaskedView>
    </View>
  );
}
