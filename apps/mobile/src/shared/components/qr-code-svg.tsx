import { create } from "qrcode/lib/core/qrcode";
import { useMemo } from "react";
import Svg, { Path, Rect } from "react-native-svg";

/** The quiet zone around the code, in modules. */
const MARGIN = 2;

/**
 * A QR code of a text, drawn as one path. It is black on white in both color schemes: a camera
 * reads dark modules on a light ground.
 */
export function QrCodeSvg({ value, size = 200, label }: { value: string; size?: number; label: string }) {
  const { total, path } = useMemo(() => {
    const code = create(value, { errorCorrectionLevel: "M" });
    const count = code.modules.size;
    let modules = "";
    for (let row = 0; row < count; row += 1)
      for (let column = 0; column < count; column += 1)
        if (code.modules.get(row, column)) modules += `M${column + MARGIN} ${row + MARGIN}h1v1h-1z`;
    return { total: count + MARGIN * 2, path: modules };
  }, [value]);
  return (
    <Svg
      width={size}
      height={size}
      viewBox={`0 0 ${total} ${total}`}
      accessibilityRole="image"
      accessibilityLabel={label}
    >
      <Rect width={total} height={total} fill="#ffffff" />
      <Path d={path} fill="#000000" />
    </Svg>
  );
}
