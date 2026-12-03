import {
  agentFaceSVG,
  agentHue,
  agentTraits,
  type Brand,
  type FaceState,
  type FaceStyle,
  type HueColors,
  resolveStyle,
  SKIN_TONES,
  type Theme,
} from "@openbot/brand/faces";
import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import { memo, useEffect, useMemo } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { useUniwind } from "uniwind";
import { atelierBrandFromTheme, isDarkTheme } from "@/features/settings/model/appearance";
import {
  DISCONNECTED_APPEARANCE,
  useConnectionAppearance,
} from "@/features/workspace/components/use-connection-appearance";
import { useMotionPreference, useReducedMotion } from "@/shared/lib/motion";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { useScreenFocusedWhile } from "@/shared/lib/use-screen-focused-while";

/** Computes the Atelier hue palette (`tile`, `fg`, `text`, `tint`, `muted`) for an agent or member id. */
export function resolveAtelierAgentHue(id: string, uniwindTheme: string, brand?: Brand): HueColors {
  const resolvedBrand = brand ?? atelierBrandFromTheme(uniwindTheme);
  const resolvedTheme: Theme = isDarkTheme(uniwindTheme) ? "dark" : "light";
  return agentHue(resolvedBrand, agentTraits(id).hue, resolvedTheme);
}

const SMALL_FACE_MAX_SIZE = 24;
const FACE_SVG_CACHE_LIMIT = 400;
const SLEEPING_OPACITY = 0.78;

const FILTER_BLOCK_PATTERN = /<filter\b[^>]*>[\s\S]*?<\/filter>|<filter\b[^>]*\/>/gi;
const FILTER_ATTR_PATTERN = /\s+filter=(?:"url\(#[^)]*\)"|'url\(#[^)]*\)')/gi;
const SMIL_ELEMENT_PATTERN =
  /<(?:animate(?:Transform|Motion|Color)?|set)\b[^>]*\/>|<(?:animate(?:Transform|Motion|Color)?|set)\b[^>]*>[\s\S]*?<\/(?:animate(?:Transform|Motion|Color)?|set)>/gi;

const faceSvgCache = new Map<string, string>();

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

function resolveFaceSvg({
  id,
  name,
  style,
  faceSeed,
  skin,
  state,
  theme,
  brand,
  small,
}: {
  id: string;
  name: string;
  style: FaceStyle;
  faceSeed: string;
  skin: number | "varied";
  state: FaceState;
  theme: Theme;
  brand: Brand;
  small: boolean;
}): string {
  const key = [id, name, style, faceSeed, skin, state, theme, brand, small ? "s" : "l"].join("|");
  const cached = faceSvgCache.get(key);
  if (cached !== undefined) {
    faceSvgCache.delete(key);
    faceSvgCache.set(key, cached);
    return cached;
  }
  const raw = agentFaceSVG({
    id,
    name,
    style,
    ...(faceSeed ? { seed: faceSeed } : {}),
    skin,
    state,
    theme,
    brand,
    size: small ? SMALL_FACE_MAX_SIZE : 48,
    animate: false,
  });
  const sanitized = sanitizeFaceSvgForNative(raw);
  faceSvgCache.set(key, sanitized);
  if (faceSvgCache.size > FACE_SVG_CACHE_LIMIT) {
    const oldest = faceSvgCache.keys().next().value;
    if (oldest !== undefined) faceSvgCache.delete(oldest);
  }
  return sanitized;
}

export interface AtelierFaceProps {
  /** Stable agent identity seed (usually `agent.avatarSeed`). Drives hue and default person. */
  id: string;
  /** Optional agent name (and title) used for role hat / orchestrator rosette matching. */
  name?: string;
  title?: string;
  /** Face family override (`"portrait" | "sketch" | "flat" | "clay" | "character"`). Defaults to `"portrait"`. */
  style?: AgentFaceStyle | "auto" | null;
  /** Re-rolled face seed override. Absent: uses `id`. */
  faceSeed?: string | null;
  /** Skin tone override (`"1"`–`"8"`, index `0`–`7`, or `"varied"`). Defaults to tone 0. */
  skin?: AgentFaceSkin | number | "varied" | null;
  /** Live expression state. Defaults to `"idle"`. */
  state?: FaceState;
  /** Workspace brand palette. Defaults to `"craft"`. */
  brand?: Brand;
  /** Optional theme override; defaults to current Uniwind color scheme. */
  theme?: Theme;
  /** Rendered width and height in dp. Defaults to 54. */
  size?: number;
  /** Whether Reanimated state motion is enabled. Defaults to true. */
  animated?: boolean;
  /** When true, dims the face and holds motion still. */
  disconnected?: boolean;
}

function roleWordsOf(name?: string, title?: string): string {
  const cleanName = name?.trim() ?? "";
  const cleanTitle = title?.trim() ?? "";
  if (cleanName && cleanTitle) return `${cleanName} · ${cleanTitle}`;
  return cleanName || cleanTitle;
}

/**
 * Renders an Atelier illustrated agent face with `react-native-svg` (`SvgXml`) and Reanimated
 * state animations that respect `useReducedMotion()`.
 */
export const AtelierFace = memo(function AtelierFace({
  id,
  name,
  title,
  style,
  faceSeed,
  skin,
  state = "idle",
  brand,
  theme,
  size = 54,
  animated = true,
  disconnected = false,
}: AtelierFaceProps) {
  const { theme: uniwindTheme } = useUniwind();
  const resolvedTheme: Theme = theme ?? (isDarkTheme(uniwindTheme) ? "dark" : "light");
  const resolvedBrand: Brand = brand ?? atelierBrandFromTheme(uniwindTheme);
  const reducedMotion = useReducedMotion();
  const facesMotion = useMotionPreference("agentFaces");
  const canAnimate = animated && !disconnected && !reducedMotion && facesMotion;
  const focused = useScreenFocusedWhile(canAnimate);
  const foreground = useAppForeground();
  const shouldAnimate = canAnimate && focused && foreground;
  const connection = useConnectionAppearance(disconnected);

  const resolvedStyle = resolveStyle(id, style ?? undefined);
  const resolvedSkin = parseFaceSkin(skin);
  const roleWords = roleWordsOf(name, title);
  const small = size <= SMALL_FACE_MAX_SIZE;

  const xml = useMemo(
    () =>
      resolveFaceSvg({
        id,
        name: roleWords,
        style: resolvedStyle,
        faceSeed: faceSeed?.trim() ?? "",
        skin: resolvedSkin,
        state,
        theme: resolvedTheme,
        brand: resolvedBrand,
        small,
      }),
    [id, roleWords, resolvedStyle, faceSeed, resolvedSkin, state, resolvedTheme, resolvedBrand, small],
  );

  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const scale = useSharedValue(1);
  const rotateDeg = useSharedValue(0);
  const stateOpacity = useSharedValue(state === "sleeping" ? SLEEPING_OPACITY : 1);

  useEffect(() => {
    cancelAnimation(translateX);
    cancelAnimation(translateY);
    cancelAnimation(scale);
    cancelAnimation(rotateDeg);
    cancelAnimation(stateOpacity);

    const restOpacity = state === "sleeping" ? SLEEPING_OPACITY : 1;
    translateX.set(0);
    translateY.set(0);
    scale.set(1);
    rotateDeg.set(0);
    stateOpacity.set(restOpacity);

    if (!shouldAnimate) return;

    const sine = Easing.inOut(Easing.sin);

    switch (state) {
      case "idle":
        scale.set(
          withRepeat(
            withSequence(
              withTiming(1.022, { duration: 1900, easing: sine }),
              withTiming(1, { duration: 1900, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-0.8, { duration: 1900, easing: sine }),
              withTiming(0, { duration: 1900, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        break;

      case "working":
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-1.5, { duration: 750, easing: sine }),
              withTiming(0, { duration: 750, easing: sine }),
              withTiming(0.8, { duration: 750, easing: sine }),
              withTiming(0, { duration: 750, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        rotateDeg.set(
          withRepeat(
            withSequence(
              withTiming(-2.2, { duration: 750, easing: sine }),
              withTiming(0, { duration: 750, easing: sine }),
              withTiming(2.2, { duration: 750, easing: sine }),
              withTiming(0, { duration: 750, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        break;

      case "talking":
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-2.4, { duration: 240, easing: Easing.out(Easing.quad) }),
              withTiming(0, { duration: 240, easing: Easing.in(Easing.quad) }),
              withTiming(-1.4, { duration: 200, easing: Easing.out(Easing.quad) }),
              withTiming(0, { duration: 220, easing: Easing.in(Easing.quad) }),
            ),
            -1,
            false,
          ),
        );
        scale.set(
          withRepeat(
            withSequence(
              withTiming(1.032, { duration: 240, easing: sine }),
              withTiming(1, { duration: 240, easing: sine }),
              withTiming(1.018, { duration: 200, easing: sine }),
              withTiming(1, { duration: 220, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        break;

      case "waiting":
        stateOpacity.set(
          withRepeat(
            withSequence(
              withTiming(0.84, { duration: 950, easing: sine }),
              withTiming(1, { duration: 950, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        scale.set(
          withRepeat(
            withSequence(
              withTiming(1.035, { duration: 950, easing: sine }),
              withTiming(1, { duration: 950, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        break;

      case "success":
        scale.set(
          withSequence(
            withTiming(1.1, { duration: 160, easing: Easing.out(Easing.back(2)) }),
            withTiming(0.97, { duration: 120, easing: sine }),
            withTiming(1.04, { duration: 140, easing: sine }),
            withTiming(1, { duration: 160, easing: sine }),
          ),
        );
        translateY.set(
          withSequence(
            withTiming(-3, { duration: 160, easing: Easing.out(Easing.quad) }),
            withTiming(0, { duration: 140, easing: Easing.in(Easing.quad) }),
            withTiming(-1, { duration: 120, easing: Easing.out(Easing.quad) }),
            withTiming(0, { duration: 160, easing: Easing.in(Easing.quad) }),
          ),
        );
        break;

      case "failed":
        translateX.set(
          withSequence(
            withTiming(-3, { duration: 65, easing: Easing.linear }),
            withTiming(3, { duration: 80, easing: Easing.linear }),
            withTiming(-2.2, { duration: 75, easing: Easing.linear }),
            withTiming(2.2, { duration: 75, easing: Easing.linear }),
            withTiming(-1, { duration: 65, easing: Easing.linear }),
            withTiming(0, { duration: 60, easing: Easing.linear }),
          ),
        );
        break;

      case "sleeping":
        scale.set(
          withRepeat(
            withSequence(
              withTiming(1.015, { duration: 2200, easing: sine }),
              withTiming(1, { duration: 2200, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(1, { duration: 2200, easing: sine }),
              withTiming(0, { duration: 2200, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        stateOpacity.set(
          withRepeat(
            withSequence(
              withTiming(0.7, { duration: 2200, easing: sine }),
              withTiming(SLEEPING_OPACITY, { duration: 2200, easing: sine }),
            ),
            -1,
            false,
          ),
        );
        break;
    }

    return () => {
      cancelAnimation(translateX);
      cancelAnimation(translateY);
      cancelAnimation(scale);
      cancelAnimation(rotateDeg);
      cancelAnimation(stateOpacity);
    };
  }, [rotateDeg, scale, shouldAnimate, state, stateOpacity, translateX, translateY]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: stateOpacity.get() * connection.get().opacity,
    transform: [
      { translateX: translateX.get() },
      { translateY: translateY.get() },
      { scale: scale.get() },
      { rotate: `${rotateDeg.get()}deg` },
    ],
  }));

  return (
    <Animated.View pointerEvents="none" style={[{ width: size, height: size }, animatedStyle]}>
      <SvgXml
        xml={xml}
        width={size}
        height={size}
        pointerEvents="none"
        accessibilityElementsHidden
        accessible={false}
      />
    </Animated.View>
  );
});

/**
 * Static, lightweight Atelier face for dense lists and pickers. Avoids Reanimated worklets and
 * animation clocks per row.
 */
export const AtelierFaceThumbnail = memo(function AtelierFaceThumbnail({
  id,
  name,
  title,
  style,
  faceSeed,
  skin,
  state = "idle",
  brand,
  theme,
  size = 48,
  disconnected = false,
}: Omit<AtelierFaceProps, "animated">) {
  const { theme: uniwindTheme } = useUniwind();
  const resolvedTheme: Theme = theme ?? (isDarkTheme(uniwindTheme) ? "dark" : "light");
  const resolvedBrand: Brand = brand ?? atelierBrandFromTheme(uniwindTheme);
  const resolvedStyle = resolveStyle(id, style ?? undefined);
  const resolvedSkin = parseFaceSkin(skin);
  const roleWords = roleWordsOf(name, title);
  const small = size <= SMALL_FACE_MAX_SIZE;

  const xml = useMemo(
    () =>
      resolveFaceSvg({
        id,
        name: roleWords,
        style: resolvedStyle,
        faceSeed: faceSeed?.trim() ?? "",
        skin: resolvedSkin,
        state,
        theme: resolvedTheme,
        brand: resolvedBrand,
        small,
      }),
    [id, roleWords, resolvedStyle, faceSeed, resolvedSkin, state, resolvedTheme, resolvedBrand, small],
  );

  const opacity = (disconnected ? DISCONNECTED_APPEARANCE.opacity : 1) * (state === "sleeping" ? SLEEPING_OPACITY : 1);

  return (
    <View pointerEvents="none" style={{ width: size, height: size, opacity }}>
      <SvgXml
        xml={xml}
        width={size}
        height={size}
        pointerEvents="none"
        accessibilityElementsHidden
        accessible={false}
      />
    </View>
  );
});
