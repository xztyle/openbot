import type { StyleProp, ViewStyle } from "react-native";

import { ProgressiveSheetBlur } from "@/shared/components/progressive-sheet-blur";

interface SheetScrollEdgeEffectProps {
  style: StyleProp<ViewStyle>;
  edge?: "top" | "bottom";
  /** The color under the content: a sheet, or the canvas of a full screen. */
  surface?: "canvas" | "sheet";
  /** Keeps the upper band solid opaque so floating headers stay readable over scrolled content. */
  opaqueTop?: boolean;
  /** Optional explicit height in points for the solid opaque band when `opaqueTop` is true. */
  opaqueHeight?: number;
}

/**
 * The edge where content scrolls under a bar. Renders a direct SVG gradient into the resolved
 * surface color on both iOS and Android without offscreen `MaskedView` compositing passes.
 */
export function SheetScrollEdgeEffect({
  style,
  edge = "top",
  surface = "canvas",
  opaqueTop = false,
  opaqueHeight,
}: SheetScrollEdgeEffectProps) {
  return (
    <ProgressiveSheetBlur
      style={style}
      edge={edge}
      surface={surface}
      opaqueTop={opaqueTop}
      opaqueHeight={opaqueHeight}
    />
  );
}
