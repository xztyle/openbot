import { SKIN_TONES } from "@openbot/brand/faces";
import type { AgentFaceSkin } from "@openbot/contracts/agent-face";

// Pure helpers of the Atelier face, apart from the component so that code that has no screen (the
// Live Activity) and the tests that run it do not load React Native SVG.

const FILTER_BLOCK_PATTERN = /<filter\b[^>]*>[\s\S]*?<\/filter>|<filter\b[^>]*\/>/gi;
const FILTER_ATTR_PATTERN = /\s+filter=(?:"url\(#[^)]*\)"|'url\(#[^)]*\)')/gi;
const SMIL_ELEMENT_PATTERN =
  /<(?:animate(?:Transform|Motion|Color)?|set)\b[^>]*\/>|<(?:animate(?:Transform|Motion|Color)?|set)\b[^>]*>[\s\S]*?<\/(?:animate(?:Transform|Motion|Color)?|set)>/gi;

/**
 * Strips `<filter>` blocks, `filter="url(#...)"` attributes, and SMIL `<animate*>` elements
 * that `react-native-svg` cannot render natively.
 */
export function sanitizeFaceSvgForNative(svg: string): string {
  return svg.replace(FILTER_BLOCK_PATTERN, "").replace(FILTER_ATTR_PATTERN, "").replace(SMIL_ELEMENT_PATTERN, "");
}

/** Converts a stored skin tone (`"1"`–`"8"`, index `0`–`7`, or `"varied"`) into a face skin option. */
export function parseFaceSkin(value: AgentFaceSkin | number | "varied" | null | undefined): number | "varied" {
  if (value === "varied") return "varied";
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 && value < SKIN_TONES.length ? value : 0;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= SKIN_TONES.length ? parsed - 1 : 0;
  }
  return 0;
}
