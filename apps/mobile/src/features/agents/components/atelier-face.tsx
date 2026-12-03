import {
  agentFaceSVG,
  agentHue,
  agentTraits,
  type Brand,
  type FaceState,
  type FaceStyle,
  type HueColors,
  resolveStyle,
  type Theme,
} from "@openbot/brand/faces";
import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import { ImageFormat, type SkImage, Skia } from "@shopify/react-native-skia";
import { Directory, File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { PixelRatio, View } from "react-native";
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
import { parseFaceSkin, sanitizeFaceSvgForNative } from "@/features/agents/model/atelier-face-svg";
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
const FACE_THUMB_CACHE_LIMIT = 500;
const FACE_THUMB_DIR = "atelier-face-thumbs";
const RASTER_BATCH_SIZE = 4;
const SLEEPING_OPACITY = 0.78;

interface FaceSvgSpec {
  id: string;
  name: string;
  style: FaceStyle;
  faceSeed: string;
  skin: number | "varied";
  state: FaceState;
  theme: Theme;
  brand: Brand;
  small: boolean;
}

const faceSvgCache = new Map<string, string>();
const thumbUriCache = new Map<string, string>();
const diskThumbByFileName = new Map<string, string>();
const thumbFailedKeys = new Set<string>();
const thumbListeners = new Map<string, Set<() => void>>();

interface ThumbRasterJob {
  key: string;
  fileName: string;
  px: number;
  spec: FaceSvgSpec;
}

const pendingThumbJobs = new Map<string, ThumbRasterJob>();
let thumbHydrationStarted = false;
let thumbDirCreated = false;
let thumbWriteSeq = 0;
let thumbDrainScheduled = false;
let thumbDrainRunning = false;
const SKIA_AVAILABLE = typeof Skia?.SVG?.MakeFromString === "function" && typeof Skia?.Surface?.Make === "function";

function thumbSizeBucket(size: number) {
  if (size <= SMALL_FACE_MAX_SIZE) return SMALL_FACE_MAX_SIZE;
  if (size <= 36) return 36;
  if (size <= 48) return 48;
  return 64;
}

const FACE_THUMB_CACHE_VERSION = "v2";
const FACE_THUMB_PREFIX = `${FACE_THUMB_CACHE_VERSION}-`;

function hashThumbKey(key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < key.length; i += 1) {
    const ch = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `${FACE_THUMB_PREFIX}${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}.png`;
}

function rememberThumbUri(key: string, fileName: string, uri: string): void {
  thumbUriCache.delete(key);
  thumbUriCache.set(key, uri);
  if (thumbUriCache.size > FACE_THUMB_CACHE_LIMIT) {
    const oldest = thumbUriCache.keys().next().value;
    if (oldest !== undefined) thumbUriCache.delete(oldest);
  }
  diskThumbByFileName.set(fileName, uri);
}

function lookupCachedThumbUri(key: string, fileName: string): string | undefined {
  const cached = thumbUriCache.get(key);
  if (cached !== undefined) {
    thumbUriCache.delete(key);
    thumbUriCache.set(key, cached);
    return cached;
  }
  const onDisk = diskThumbByFileName.get(fileName);
  if (onDisk !== undefined) {
    rememberThumbUri(key, fileName, onDisk);
    return onDisk;
  }
  return undefined;
}

function invalidateCachedThumb(key: string, fileName: string): void {
  thumbUriCache.delete(key);
  diskThumbByFileName.delete(fileName);
  thumbFailedKeys.add(key);
}

function notifyThumbKey(key: string): void {
  const listeners = thumbListeners.get(key);
  if (!listeners || listeners.size === 0) return;
  for (const listener of [...listeners]) listener();
}

function scheduleThumbHydration(): void {
  if (thumbHydrationStarted || !SKIA_AVAILABLE) return;
  thumbHydrationStarted = true;
  setTimeout(() => {
    try {
      const folder = new Directory(Paths.cache, FACE_THUMB_DIR);
      if (!folder.exists) return;
      thumbDirCreated = true;
      for (const entry of folder.list()) {
        if (entry instanceof Directory) continue;
        if (!entry.name.endsWith(".png")) continue;
        if (entry.name.startsWith(FACE_THUMB_PREFIX)) {
          diskThumbByFileName.set(entry.name, entry.uri);
        } else {
          // Remove stale pre-v2 thumbnails whose SVG rasterization was not scaled to full px.
          try {
            entry.delete();
          } catch {
            // Ignore cleanup errors for stale cache entries.
          }
        }
      }
    } catch {
      // Unreadable cache directory simply rasterizes on demand or falls back to SvgXml.
    }
  }, 0);
}

function rasterizeFacePngBase64(xml: string, px: number, small: boolean): string | null {
  if (!SKIA_AVAILABLE) return null;
  let svg: ReturnType<typeof Skia.SVG.MakeFromString> = null;
  let surface: ReturnType<typeof Skia.Surface.Make> = null;
  let snapshot: SkImage | null = null;
  try {
    svg = Skia.SVG.MakeFromString(xml);
    if (!svg) return null;
    surface = Skia.Surface.Make(px, px);
    if (!surface) return null;
    const svgSize = small ? SMALL_FACE_MAX_SIZE : 48;
    const scale = px / svgSize;
    const canvas = surface.getCanvas();
    canvas.clear(Skia.Color("transparent"));
    canvas.save();
    canvas.scale(scale, scale);
    canvas.drawSvg(svg, svgSize, svgSize);
    canvas.restore();
    surface.flush();
    snapshot = surface.makeImageSnapshot();
    const base64 = snapshot.encodeToBase64(ImageFormat.PNG);
    return base64.length > 0 ? base64 : null;
  } catch {
    return null;
  } finally {
    snapshot?.dispose();
    surface?.dispose();
    svg?.dispose();
  }
}

async function processThumbJob(job: ThumbRasterJob): Promise<void> {
  if (lookupCachedThumbUri(job.key, job.fileName) !== undefined) {
    notifyThumbKey(job.key);
    return;
  }
  const folder = new Directory(Paths.cache, FACE_THUMB_DIR);
  const target = new File(folder, job.fileName);
  try {
    if (target.exists) {
      rememberThumbUri(job.key, job.fileName, target.uri);
      notifyThumbKey(job.key);
      return;
    }
    const xml = resolveFaceSvg(job.spec);
    const base64 = rasterizeFacePngBase64(xml, job.px, job.spec.small);
    if (!base64) {
      thumbFailedKeys.add(job.key);
      notifyThumbKey(job.key);
      return;
    }
    if (!thumbDirCreated) {
      folder.create({ intermediates: true, idempotent: true });
      thumbDirCreated = true;
    }
    const temporary = new File(folder, `${job.fileName}.${++thumbWriteSeq}.tmp`);
    try {
      await temporary.write(base64, { encoding: "base64" });
      await temporary.move(target, { overwrite: true });
      rememberThumbUri(job.key, job.fileName, target.uri);
    } catch {
      try {
        if (temporary.exists) temporary.delete();
      } catch {
        // Ignore temp cleanup errors.
      }
      thumbFailedKeys.add(job.key);
    }
  } catch {
    thumbFailedKeys.add(job.key);
  }
  notifyThumbKey(job.key);
}

function scheduleThumbDrain(): void {
  if (thumbDrainScheduled || thumbDrainRunning) return;
  thumbDrainScheduled = true;
  setTimeout(() => {
    thumbDrainScheduled = false;
    void drainThumbQueue();
  }, 0);
}

async function drainThumbQueue(): Promise<void> {
  if (thumbDrainRunning) return;
  thumbDrainRunning = true;
  try {
    let processed = 0;
    while (processed < RASTER_BATCH_SIZE && pendingThumbJobs.size > 0) {
      const next = pendingThumbJobs.entries().next().value;
      if (!next) break;
      const [key, job] = next;
      pendingThumbJobs.delete(key);
      // Skip jobs whose mounted thumbnails all unmounted before their turn.
      const listeners = thumbListeners.get(key);
      if (!listeners || listeners.size === 0) continue;
      await processThumbJob(job);
      processed += 1;
    }
  } finally {
    thumbDrainRunning = false;
    if (pendingThumbJobs.size > 0) scheduleThumbDrain();
  }
}

function subscribeFaceThumb(job: ThumbRasterJob, listener: () => void): () => void {
  let set = thumbListeners.get(job.key);
  if (!set) {
    set = new Set();
    thumbListeners.set(job.key, set);
  }
  set.add(listener);
  if (!pendingThumbJobs.has(job.key)) {
    pendingThumbJobs.set(job.key, job);
    scheduleThumbDrain();
  }
  return () => {
    const current = thumbListeners.get(job.key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      thumbListeners.delete(job.key);
      pendingThumbJobs.delete(job.key);
    }
  };
}

function resolveFaceSvg({ id, name, style, faceSeed, skin, state, theme, brand, small }: FaceSvgSpec): string {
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
 * Static, lightweight Atelier face for dense lists and pickers. Rasterizes to a cached Skia PNG
 * rendered via `expo-image` to avoid per-row `SvgXml` parsing and Reanimated worklets, falling
 * back cleanly to `SvgXml` if Skia rasterization is unavailable or fails.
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
  const cleanFaceSeed = faceSeed?.trim() ?? "";
  const sizeBucket = thumbSizeBucket(size);
  const small = sizeBucket <= SMALL_FACE_MAX_SIZE;
  const pixelRatio = Math.max(1, Math.min(Math.round(PixelRatio.get()), 3));
  const px = sizeBucket * pixelRatio;

  const thumbKey = [
    id,
    roleWords,
    resolvedStyle,
    cleanFaceSeed,
    resolvedSkin,
    state,
    resolvedTheme,
    resolvedBrand,
    sizeBucket,
    pixelRatio,
  ].join("|");
  const fileName = useMemo(() => hashThumbKey(thumbKey), [thumbKey]);

  const [failedUri, setFailedUri] = useState<string | null>(null);

  if (SKIA_AVAILABLE && !thumbHydrationStarted) scheduleThumbHydration();

  const subscribeThumb = useCallback(
    (onStoreChange: () => void) => {
      if (!SKIA_AVAILABLE) return () => undefined;
      if (lookupCachedThumbUri(thumbKey, fileName) !== undefined || thumbFailedKeys.has(thumbKey)) {
        return () => undefined;
      }
      return subscribeFaceThumb(
        {
          key: thumbKey,
          fileName,
          px,
          spec: {
            id,
            name: roleWords,
            style: resolvedStyle,
            faceSeed: cleanFaceSeed,
            skin: resolvedSkin,
            state,
            theme: resolvedTheme,
            brand: resolvedBrand,
            small,
          },
        },
        onStoreChange,
      );
    },
    [
      cleanFaceSeed,
      fileName,
      id,
      px,
      resolvedBrand,
      resolvedSkin,
      resolvedStyle,
      resolvedTheme,
      roleWords,
      small,
      state,
      thumbKey,
    ],
  );

  const getThumbSnapshot = useCallback((): string | "failed" | undefined => {
    if (!SKIA_AVAILABLE || thumbFailedKeys.has(thumbKey)) return "failed";
    return lookupCachedThumbUri(thumbKey, fileName);
  }, [fileName, thumbKey]);

  const thumbState = useSyncExternalStore(subscribeThumb, getThumbSnapshot, getThumbSnapshot);
  const useSvgFallback = thumbState === "failed" || (thumbState !== undefined && thumbState === failedUri);
  const activeUri =
    thumbState !== undefined && thumbState !== "failed" && thumbState !== failedUri ? thumbState : undefined;

  const fallbackXml = useMemo(
    () =>
      useSvgFallback
        ? resolveFaceSvg({
            id,
            name: roleWords,
            style: resolvedStyle,
            faceSeed: cleanFaceSeed,
            skin: resolvedSkin,
            state,
            theme: resolvedTheme,
            brand: resolvedBrand,
            small,
          })
        : null,
    [
      cleanFaceSeed,
      id,
      resolvedBrand,
      resolvedSkin,
      resolvedStyle,
      resolvedTheme,
      roleWords,
      small,
      state,
      useSvgFallback,
    ],
  );

  const opacity = (disconnected ? DISCONNECTED_APPEARANCE.opacity : 1) * (state === "sleeping" ? SLEEPING_OPACITY : 1);

  if (activeUri) {
    return (
      <View pointerEvents="none" style={{ width: size, height: size, opacity }}>
        <Image
          source={{ uri: activeUri }}
          recyclingKey={activeUri}
          transition={0}
          contentFit="contain"
          style={{ width: size, height: size }}
          accessibilityElementsHidden
          accessible={false}
          onError={() => {
            invalidateCachedThumb(thumbKey, fileName);
            setFailedUri(activeUri);
          }}
        />
      </View>
    );
  }

  if (fallbackXml) {
    return (
      <View pointerEvents="none" style={{ width: size, height: size, opacity }}>
        <SvgXml
          xml={fallbackXml}
          width={size}
          height={size}
          pointerEvents="none"
          accessibilityElementsHidden
          accessible={false}
        />
      </View>
    );
  }

  const placeholderTint = agentHue(resolvedBrand, agentTraits(id).hue, resolvedTheme).tint;
  return (
    <View pointerEvents="none" style={{ width: size, height: size, opacity }}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: placeholderTint,
          opacity: 0.35,
        }}
      />
    </View>
  );
});
