import type { FaceState } from "@openbot/brand/faces";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { StatusBar } from "expo-status-bar";
import { Typography } from "heroui-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";

import { AtelierFace } from "@/features/agents/components/atelier-face";
import { AppLogo } from "@/features/auth/components/app-logo";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useReducedMotion } from "@/shared/lib/motion";
import { SPLASH_EASE_IN_OUT, SPLASH_EASE_OUT } from "@/shared/lib/splash-motion";
import { useText } from "@/shared/lib/text";
import { useBloubStage } from "./bloub-stage-context";
import { BLOUB_MOVE_MS, type BloubMood, type BloubStageRequest } from "./bloub-stage-store";
import { StageBackButton } from "./stage-back-button";

const STAGE_RADIUS = 36;
const STAGE_MOVE = { duration: BLOUB_MOVE_MS, easing: SPLASH_EASE_IN_OUT };
const CLEAR_DELAY_MS = 220;
const VEIL = { duration: 300, easing: SPLASH_EASE_OUT };
const SPLASH_DISMISS_FADE_MS = 140;
const SPLASH_DISMISS_VEIL = { duration: SPLASH_DISMISS_FADE_MS, easing: SPLASH_EASE_OUT };

// Matches packages/ui/src/features/account/AppLoadingScreen.tsx wave rhythm and crew identities.
const WAVE_HALF_MS = 800;
const BOB_STAGGER_MS = 180;
const BOB_OFFSET = -7;
const STATUS_ROTATE_MS = 2_400;
const CREW_FACE_SIZE = 56;
const CREW_LOGO_SIZE = 48;

const ATELIER_CREW = [
  { id: "atelier-crew-3", name: "Designer" },
  { id: "atelier-crew-4", name: "Researcher" },
  { id: "atelier-crew-14", name: "Writer" },
] as const;

const LOADING_LINES = [
  "mobile.app.loadingLine.wake",
  "mobile.app.loadingLine.coffee",
  "mobile.app.loadingLine.tokens",
  "mobile.app.loadingLine.prompts",
  "mobile.app.loadingLine.sleepy",
  "mobile.app.loadingLine.almost",
] as const satisfies readonly MobileTextKey[];

const SCANNER_FRAME_SIZE = 236;
const CORNER_LENGTH = 36;
const CORNER_THICKNESS = 4;
const CORNER_RADIUS = 16;

function crewFaceState(mood: BloubMood): "idle" | "working" | "failed" | "success" {
  switch (mood) {
    case "think":
      return "working";
    case "sad":
      return "failed";
    case "happy":
      return "success";
    default:
      return "idle";
  }
}

function CrewMember({
  id,
  name,
  index,
  state,
  bobbing,
}: {
  id: string;
  name: string;
  index: number;
  state: FaceState;
  bobbing: boolean;
}) {
  const translateY = useSharedValue(0);

  useEffect(() => {
    cancelAnimation(translateY);
    if (!bobbing) {
      translateY.set(withTiming(0, { duration: 180, easing: SPLASH_EASE_OUT }));
      return;
    }
    const sine = Easing.inOut(Easing.sin);
    translateY.set(
      withDelay(
        index * BOB_STAGGER_MS,
        withRepeat(
          withSequence(
            withTiming(BOB_OFFSET, { duration: WAVE_HALF_MS, easing: sine }),
            withTiming(0, { duration: WAVE_HALF_MS, easing: sine }),
          ),
          -1,
          false,
        ),
      ),
    );
    return () => cancelAnimation(translateY);
  }, [bobbing, index, translateY]);

  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.get() }],
  }));

  return (
    <Animated.View style={style}>
      <AtelierFace id={id} name={name} state={state} size={CREW_FACE_SIZE} animated={false} />
    </Animated.View>
  );
}

/** Minimal white corner-bracket viewfinder drawn over the live QR camera. */
function ScannerFrame({ found, reduced }: { found: boolean; reduced: boolean }) {
  const scale = useSharedValue(1);
  useEffect(() => {
    scale.set(reduced ? (found ? 0.92 : 1) : withTiming(found ? 0.92 : 1, { duration: 240, easing: SPLASH_EASE_OUT }));
  }, [found, reduced, scale]);

  const frameStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.get() }],
  }));

  return (
    <Animated.View
      entering={FadeIn.duration(reduced ? 140 : 280).delay(reduced ? 0 : 180)}
      exiting={FadeOut.duration(140)}
      pointerEvents="none"
      style={[styles.scannerFrame, frameStyle]}
    >
      <View style={[styles.corner, styles.cornerTopLeft]} />
      <View style={[styles.corner, styles.cornerTopRight]} />
      <View style={[styles.corner, styles.cornerBottomLeft]} />
      <View style={[styles.corner, styles.cornerBottomRight]} />
    </Animated.View>
  );
}

function StageCaption({
  request,
  textColor,
  mutedColor,
  reduced,
  lineKey,
}: {
  request: BloubStageRequest;
  textColor: string;
  mutedColor: string;
  reduced: boolean;
  lineKey: MobileTextKey;
}) {
  const { t } = useText();
  if (request.shape.kind !== "cover") return null;

  const caption = request.caption;
  const enter = reduced ? FadeIn.duration(140) : FadeIn.duration(260).easing(SPLASH_EASE_OUT);
  const exit = FadeOut.duration(140);

  if (caption?.title) {
    return (
      <Animated.View
        key={`title-${caption.title}-${caption.text}`}
        entering={enter}
        exiting={exit}
        pointerEvents="none"
        className="mt-6 max-w-xs items-center gap-2 px-6"
      >
        <Typography.Heading
          type="h2"
          align="center"
          accessibilityRole="header"
          className="tracking-openbot-tight"
          style={{ color: textColor }}
        >
          {caption.title}
        </Typography.Heading>
        <Typography.Paragraph align="center" style={{ color: mutedColor }}>
          {caption.text}
        </Typography.Paragraph>
      </Animated.View>
    );
  }

  const primaryLine = request.loader ? t(lineKey) : (caption?.text ?? t(lineKey));
  const detailLine = request.loader && caption?.text && caption.text !== primaryLine ? caption.text : null;

  return (
    <View
      pointerEvents="none"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={detailLine ?? primaryLine}
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="polite"
      className="mt-6 min-h-14 max-w-xs items-center gap-1.5 px-6"
    >
      <Animated.View key={`status-${primaryLine}`} entering={enter} exiting={exit}>
        <Typography.Paragraph type="body-sm" align="center" numberOfLines={2} style={{ color: textColor }}>
          {primaryLine}
        </Typography.Paragraph>
      </Animated.View>
      {detailLine ? (
        <Animated.View key={`detail-${detailLine}`} entering={enter} exiting={exit}>
          <Typography.Paragraph type="body-xs" align="center" numberOfLines={2} style={{ color: mutedColor }}>
            {detailLine}
          </Typography.Paragraph>
        </Animated.View>
      ) : null}
    </View>
  );
}

function StageBack({ request, top, tintColor }: { request: BloubStageRequest; top: number; tintColor: string }) {
  const back = request.back;
  if (!back) return null;
  const overCamera = request.shape.kind === "clear";
  return (
    <Animated.View
      key={`${back.icon}-${overCamera}`}
      entering={FadeIn.duration(200).delay(220).easing(SPLASH_EASE_OUT)}
      exiting={FadeOut.duration(120)}
      className="absolute left-4"
      style={{ top }}
    >
      <StageBackButton
        icon={back.icon}
        label={back.label}
        color={overCamera ? "#ffffff" : tintColor}
        disabled={back.disabled}
        onPress={() => request.back?.onPress()}
      />
    </Animated.View>
  );
}

/**
 * The Atelier Crew stage for splash handoff, app loading, sign-in headers, and QR scanning.
 * Draws the active workspace Atelier symbol over three animated Atelier agent faces on the
 * Atelier paper/umber canvas, with rotating status lines while loading.
 */
export function BloubStage({
  nativeSplashHidden: _nativeSplashHidden,
  onLayout,
}: {
  /** False while the native splash still shows over the stage. */
  nativeSplashHidden: boolean;
  onLayout?: () => void;
}) {
  const { store, lift, look } = useBloubStage();
  const active = useSyncExternalStore(store.subscribe, store.active);
  const request = active?.request ?? null;
  const window = useWindowDimensions();
  const [size, setSize] = useState({ width: window.width, height: window.height });
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { theme } = useUniwind();
  const dark = isDarkTheme(theme);

  const canvasColor = String(useCSSVariable("--openbot-bg-native-canvas") ?? (dark ? "#171411" : "#f6f1e7"));
  const headerColor = String(useCSSVariable("--openbot-bg-surface-raised") ?? (dark ? "#2b2620" : "#efe8da"));
  const borderColor = String(useCSSVariable("--openbot-border") ?? (dark ? "#3a332b" : "#e3d9c7"));
  const textColor = String(useCSSVariable("--openbot-text-primary") ?? (dark ? "#f3ece1" : "#1f1a15"));
  const mutedColor = String(useCSSVariable("--openbot-text-muted") ?? (dark ? "#a99d8d" : "#6a5e50"));

  const height = size.height;
  const top = insets.top;
  const shape = request?.shape ?? null;

  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (request) setShown(true);
  }, [request]);

  const dismissFade = !shape && shown;
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!dismissFade) {
      setDismissed(false);
      return;
    }
    const delay = reduced ? 0 : SPLASH_DISMISS_FADE_MS + 32;
    const timer = setTimeout(() => setDismissed(true), delay);
    return () => clearTimeout(timer);
  }, [dismissFade, reduced]);

  const stageMounted = Boolean(request) || !shown || !dismissed;
  const isHeader = shape?.kind === "header";
  const isClear = shape?.kind === "clear";
  const isCover = !shape ? !shown : shape.kind === "cover";
  const target = !shape
    ? shown
      ? 0
      : height + STAGE_RADIUS
    : shape.kind === "header"
      ? shape.bottom
      : height + STAGE_RADIUS;
  const mood: BloubMood = request?.mood ?? "idle";
  const faceState = crewFaceState(mood);

  // Rotate the 6 Atelier Crew status lines while a cover loader is displayed.
  const [lineIndex, setLineIndex] = useState(0);
  const rotating = Boolean(request?.loader && isCover && !request?.caption?.title);
  useEffect(() => {
    if (!rotating) {
      setLineIndex(0);
      return;
    }
    const timer = setInterval(() => {
      setLineIndex((current) => (current + 1) % LOADING_LINES.length);
    }, STATUS_ROTATE_MS);
    return () => clearInterval(timer);
  }, [rotating]);
  const currentLine = LOADING_LINES[lineIndex] ?? LOADING_LINES[0];

  const edge = useSharedValue(height + STAGE_RADIUS);
  const veil = useSharedValue(1);

  useEffect(() => {
    if (dismissFade) {
      edge.set(reduced ? 0 : withDelay(SPLASH_DISMISS_FADE_MS, withTiming(0, { duration: 0 })));
      return;
    }
    edge.set(reduced ? target : withTiming(target, STAGE_MOVE));
  }, [dismissFade, edge, reduced, target]);

  useEffect(() => {
    if (dismissFade) {
      veil.set(reduced ? 0 : withTiming(0, SPLASH_DISMISS_VEIL));
      return;
    }
    veil.set(isClear ? withDelay(reduced ? 0 : CLEAR_DELAY_MS, withTiming(0, VEIL)) : withTiming(1, VEIL));
  }, [dismissFade, isClear, reduced, veil]);

  const activeId = active?.id;
  useEffect(() => {
    if (activeId !== undefined) look(0, 0);
  }, [activeId, look]);

  const [statusStyle, setStatusStyle] = useState<"light" | "dark" | null>(request ? (dark ? "light" : "dark") : null);
  const wantedStatus = request ? (isClear ? "light" : dark ? "light" : "dark") : null;
  useEffect(() => {
    if (wantedStatus) {
      setStatusStyle(wantedStatus);
      return;
    }
    const timer = setTimeout(() => setStatusStyle(null), reduced ? 0 : SPLASH_DISMISS_FADE_MS / 2);
    return () => clearTimeout(timer);
  }, [reduced, wantedStatus]);

  const span = height + STAGE_RADIUS;
  const surfaceStyle = useAnimatedStyle(() => ({
    opacity: veil.get(),
    transform: [{ translateY: edge.get() - lift.get() - span }],
  }));

  const crewContainerStyle = useAnimatedStyle(() => {
    const visible = Math.min(Math.max(edge.get() - lift.get(), 0), height);
    const available = Math.max(0, visible - top);
    const center = top + available * 0.5;
    const opacity = Math.min(Math.max(available / 72, 0), 1) * veil.get();
    const scale = Math.min(Math.max(available / 220, 0.58), 1);
    return {
      opacity,
      transform: [{ translateY: center }, { scale }],
    };
  });

  const bobbing = Boolean(request && !reduced && !isClear && (isCover || mood === "think"));
  const showScanner = Boolean(request && isClear && (mood === "frame" || mood === "found"));

  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) => {
        setSize((current) =>
          current.width === layout.width && current.height === layout.height
            ? current
            : { width: layout.width, height: layout.height },
        );
        onLayout?.();
      }}
    >
      {statusStyle ? <StatusBar style={statusStyle} /> : null}
      {stageMounted ? (
        <View
          pointerEvents={shape?.kind === "cover" ? "auto" : "none"}
          accessibilityElementsHidden={!isCover}
          importantForAccessibility={isCover ? "auto" : "no-hide-descendants"}
          style={StyleSheet.absoluteFill}
        >
          <Animated.View style={[styles.surface, { height: span }, surfaceStyle]}>
            <View
              style={[
                styles.surfaceClip,
                {
                  backgroundColor: isHeader ? headerColor : canvasColor,
                  borderBottomWidth: isHeader ? StyleSheet.hairlineWidth : 0,
                  borderBottomColor: borderColor,
                },
              ]}
            />
          </Animated.View>

          <Animated.View pointerEvents="none" style={[styles.crewAnchor, crewContainerStyle]}>
            <View style={styles.crewCentered}>
              <AppLogo size={CREW_LOGO_SIZE} />
              <View className="mt-5 flex-row items-center justify-center gap-4" accessibilityElementsHidden>
                {ATELIER_CREW.map((member, index) => (
                  <CrewMember
                    key={member.id}
                    id={member.id}
                    name={member.name}
                    index={index}
                    state={faceState}
                    bobbing={bobbing}
                  />
                ))}
              </View>
              {request ? (
                <StageCaption
                  request={request}
                  textColor={textColor}
                  mutedColor={mutedColor}
                  reduced={reduced}
                  lineKey={currentLine}
                />
              ) : null}
            </View>
          </Animated.View>
        </View>
      ) : null}

      {showScanner ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scannerCenter]}>
          <ScannerFrame found={mood === "found"} reduced={reduced} />
        </View>
      ) : null}

      {request ? <StageBack request={request} top={top + 6} tintColor={textColor} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { position: "absolute", left: 0, right: 0, top: 0 },
  surfaceClip: {
    flex: 1,
    overflow: "hidden",
    borderBottomLeftRadius: STAGE_RADIUS,
    borderBottomRightRadius: STAGE_RADIUS,
    borderCurve: "continuous",
  },
  crewAnchor: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    height: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  crewCentered: {
    alignItems: "center",
    justifyContent: "center",
  },
  scannerCenter: {
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 24,
  },
  scannerFrame: {
    width: SCANNER_FRAME_SIZE,
    height: SCANNER_FRAME_SIZE,
  },
  corner: {
    position: "absolute",
    width: CORNER_LENGTH,
    height: CORNER_LENGTH,
    borderColor: "#ffffff",
  },
  cornerTopLeft: {
    left: 0,
    top: 0,
    borderTopWidth: CORNER_THICKNESS,
    borderLeftWidth: CORNER_THICKNESS,
    borderTopLeftRadius: CORNER_RADIUS,
  },
  cornerTopRight: {
    right: 0,
    top: 0,
    borderTopWidth: CORNER_THICKNESS,
    borderRightWidth: CORNER_THICKNESS,
    borderTopRightRadius: CORNER_RADIUS,
  },
  cornerBottomLeft: {
    left: 0,
    bottom: 0,
    borderBottomWidth: CORNER_THICKNESS,
    borderLeftWidth: CORNER_THICKNESS,
    borderBottomLeftRadius: CORNER_RADIUS,
  },
  cornerBottomRight: {
    right: 0,
    bottom: 0,
    borderBottomWidth: CORNER_THICKNESS,
    borderRightWidth: CORNER_THICKNESS,
    borderBottomRightRadius: CORNER_RADIUS,
  },
});
