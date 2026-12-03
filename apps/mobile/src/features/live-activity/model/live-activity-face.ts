import { agentFaceSVG, agentHue, agentTraits, type Brand, type FaceState, resolveStyle } from "@openbot/brand/faces";
import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import type {
  AvatarHue,
  WorkspaceAppearance,
  WorkspaceFaceDefault,
  WorkspaceSkinDefault,
} from "@openbot/contracts/ipc";
import type { LiveActivityMood } from "@openbot/team-client/live-activity-props";
import { ImageFormat, PaintStyle, Skia } from "@shopify/react-native-skia";
import { parseFaceSkin, sanitizeFaceSvgForNative } from "@/features/agents/components/atelier-face";

const DEFAULT_FACE_PIXELS = 64;

const MOOD_TO_FACE_STATE: Readonly<Record<LiveActivityMood, FaceState>> = {
  idle: "idle",
  working: "working",
  responded: "idle",
  waiting: "waiting",
  failed: "failed",
};

export interface LiveActivityFaceProfile {
  family: AgentFaceStyle | WorkspaceFaceDefault;
  skin: AgentFaceSkin | WorkspaceSkinDefault;
  brand: Brand;
}

export interface RenderAtelierFaceOptions {
  seed: string;
  hue: AvatarHue | null;
  mood: LiveActivityMood;
  name?: string | undefined;
  faceStyle?: AgentFaceStyle | null | undefined;
  faceSeed?: string | null | undefined;
  faceSkin?: AgentFaceSkin | null | undefined;
  appearance?: WorkspaceAppearance | null | undefined;
  size?: number | undefined;
}

/** Resolves the Atelier face family, skin key, and workspace brand for a Live Activity avatar. */
export function resolveLiveActivityFaceProfile(
  agent: { faceStyle?: AgentFaceStyle | null | undefined; faceSkin?: AgentFaceSkin | null | undefined },
  appearance?: WorkspaceAppearance | null,
): LiveActivityFaceProfile {
  return {
    family: agent.faceStyle ?? appearance?.faces ?? "mixed",
    skin: agent.faceSkin ?? appearance?.skin ?? "varied",
    brand: appearance?.theme ?? "craft",
  };
}

/**
 * Returns the Atelier palette accent for an agent on the Live Activity (high-contrast on the
 * black Dynamic Island and warm Craft palette on the Lock Screen).
 */
export function getAtelierLiveActivityColor(seed: string, _hue: AvatarHue | null, brand: Brand = "craft"): string {
  const traits = agentTraits(seed);
  return agentHue(brand, traits.hue, "dark").text;
}

/**
 * Rasterizes an Atelier illustrated agent face to a crisp PNG data URL for the iOS App Group.
 * Draws a soft circular hue tint behind the sanitized SVG and degrades cleanly to `null` if Skia
 * cannot parse the SVG or allocate a surface.
 */
export function renderAtelierFaceAvatar({
  seed,
  mood,
  name,
  faceStyle,
  faceSeed,
  faceSkin,
  appearance,
  size = DEFAULT_FACE_PIXELS,
}: RenderAtelierFaceOptions): string | null {
  const profile = resolveLiveActivityFaceProfile({ faceStyle, faceSkin }, appearance);
  const style = resolveStyle(seed, profile.family === "mixed" ? "auto" : profile.family);
  const skin = parseFaceSkin(profile.skin);
  const state = MOOD_TO_FACE_STATE[mood] ?? "idle";
  const rawSvg = agentFaceSVG({
    id: seed,
    ...(name ? { name } : {}),
    style,
    ...(faceSeed?.trim() ? { seed: faceSeed.trim() } : {}),
    skin,
    state,
    theme: "light",
    brand: profile.brand,
    size: 64,
    animate: false,
  });
  const sanitized = sanitizeFaceSvgForNative(rawSvg);
  const svg = Skia.SVG.MakeFromString(sanitized);
  if (!svg) return null;

  const surface = Skia.Surface.Make(size, size);
  if (!surface) {
    svg.dispose();
    return null;
  }

  const paint = Skia.Paint();
  let snapshot: ReturnType<typeof surface.makeImageSnapshot> | null = null;
  try {
    const canvas = surface.getCanvas();
    const traits = agentTraits(seed, name ?? "");
    const hueColors = agentHue(profile.brand, traits.hue, "light");
    const radius = size / 2;

    paint.setAntiAlias(true);
    paint.setStyle(PaintStyle.Fill);
    paint.setColor(Skia.Color(hueColors.tint));
    canvas.drawCircle(radius, radius, radius, paint);

    canvas.drawSvg(svg, size, size);

    paint.setStyle(PaintStyle.Stroke);
    paint.setStrokeWidth(Math.max(1, size * 0.025));
    paint.setColor(Skia.Color(hueColors.tile));
    paint.setAlphaf(0.18);
    canvas.drawCircle(radius, radius, radius - Math.max(0.5, size * 0.0125), paint);

    surface.flush();
    snapshot = surface.makeImageSnapshot();
    return `data:image/png;base64,${snapshot.encodeToBase64(ImageFormat.PNG)}`;
  } finally {
    snapshot?.dispose();
    paint.dispose();
    surface.dispose();
    svg.dispose();
  }
}
