import { type AvatarMood, avatarMoodPresentation } from "@openbot/brand/bloub-avatar-motion";
import type { FaceState } from "@openbot/brand/faces";
import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import type { AvatarHue } from "@openbot/contracts/ipc";
import { memo, useMemo } from "react";
import Animated, {
  convertToRGBA,
  type DerivedValue,
  type SharedValue,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
} from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";
import { useAgentColorTransition } from "@/features/agents/components/agent-color-glow";
import { AgentOrbitRings } from "@/features/agents/components/agent-orbit-rings";
import { AtelierFace, AtelierFaceThumbnail } from "@/features/agents/components/atelier-face";
import { useBloubActivityFrame } from "@/features/agents/components/use-bloub-activity-frame";
import {
  type BloubActivityFrame,
  bloubActivityGeometry,
  bloubRestEngineFrame,
  getBloubAvatarColor,
} from "@/features/agents/model/bloub-activity";
import { useAgentActivity } from "@/features/workspace/components/use-agent-activity";
import {
  DISCONNECTED_APPEARANCE,
  useConnectionAppearance,
} from "@/features/workspace/components/use-connection-appearance";
import { useAgentFailedTurn } from "@/features/workspace/components/use-live-workspace";
import { type MobileAgent, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { agentActivityMood, type MobileAgentActivity } from "@/features/workspace/model/agent-activity";
import { showsOnline } from "@/features/workspace/model/server-status";
import { AgentPhoto, type AgentPhotoProps } from "./agent-photo";

interface AtelierFaceOverrides {
  /** Optional agent name for role hat / orchestrator rosette matching. */
  name?: string;
  /** Optional agent title for role hat / orchestrator rosette matching. */
  title?: string;
  /** Atelier face family override (`null` previews workspace default; `undefined` uses agent record). */
  faceStyle?: AgentFaceStyle | null;
  /** Atelier face re-roll seed override (`null` previews agent seed; `undefined` uses agent record). */
  faceSeed?: string | null;
  /** Atelier face skin tone override (`null` previews workspace default; `undefined` uses agent record). */
  faceSkin?: AgentFaceSkin | null;
  /** Explicit Atelier face expression state override. */
  faceState?: FaceState;
}

interface BloubAvatarProps extends AgentPhotoProps, AtelierFaceOverrides {
  agentId: string;
  hue: AvatarHue | null;
  seed: string;
  size?: number;
  animateIdle?: boolean;
  /** Turns the desktop's orbit rings around the avatar while the agent works. */
  rings?: boolean;
}

const MOOD_TO_FACE_STATE: Readonly<Record<AvatarMood, FaceState>> = {
  idle: "idle",
  working: "working",
  talking: "talking",
  waiting: "waiting",
  failed: "failed",
  responded: "idle",
  connecting: "working",
  asleep: "sleeping",
};

function resolveAgentFaceState({
  activity,
  sleepingSince,
  failed,
  disconnected,
}: {
  activity: MobileAgentActivity | undefined;
  sleepingSince: string | undefined;
  failed: boolean;
  disconnected: boolean;
}): FaceState {
  if (disconnected) return sleepingSince ? "sleeping" : "idle";
  if (activity) {
    if (activity.phase === "waiting") return "waiting";
    if (activity.phase === "responding") return "talking";
    return "working";
  }
  if (sleepingSince) return "sleeping";
  if (failed) return "failed";
  return "idle";
}

interface AgentIndex {
  byId: Map<string, MobileAgent>;
  byServerAndId: Map<string, MobileAgent>;
}

const agentIndexCache = new WeakMap<readonly MobileAgent[], AgentIndex>();

function getAgentIndex(agents: readonly MobileAgent[]): AgentIndex {
  const cached = agentIndexCache.get(agents);
  if (cached) return cached;
  const byId = new Map<string, MobileAgent>();
  const byServerAndId = new Map<string, MobileAgent>();
  for (const agent of agents) {
    if (!byId.has(agent.id)) byId.set(agent.id, agent);
    byServerAndId.set(`${agent.serverId}\0${agent.id}`, agent);
  }
  const index: AgentIndex = { byId, byServerAndId };
  agentIndexCache.set(agents, index);
  return index;
}

function findAgent(
  agents: readonly MobileAgent[],
  agentId: string | undefined,
  serverId: string | undefined,
): MobileAgent | undefined {
  if (!agentId) return undefined;
  const index = getAgentIndex(agents);
  return serverId === undefined ? index.byId.get(agentId) : index.byServerAndId.get(`${serverId}\0${agentId}`);
}

function isActiveFaceState(state: FaceState): boolean {
  return state === "working" || state === "talking" || state === "waiting";
}

function resolvePhotoImageUrl(
  imageUrl: string | null | undefined,
  agent: MobileAgent | undefined,
): string | null | undefined {
  if (imageUrl !== undefined) return imageUrl;
  // Pass null when the agent has no custom avatar so AgentPhoto skips its own workspace scan.
  return agent?.avatarUrl ? undefined : null;
}

const AVATAR_PAPER = "#f9f9f9";
const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

function AvatarEye({ frame, index }: { frame: DerivedValue<BloubActivityFrame>; index: number }) {
  const props = useAnimatedProps(() => frame.get().eyes[index] ?? { d: "", opacity: 0, matrix: [1, 0, 0, 1, 0, 0] });
  return <AnimatedPath fill={AVATAR_PAPER} animatedProps={props} />;
}

function AvatarDot({
  frame,
  index,
  color,
}: {
  frame: DerivedValue<BloubActivityFrame>;
  index: number;
  color: DerivedValue<string>;
}) {
  const props = useAnimatedProps(() => ({
    ...(frame.get().dots[index] ?? { cx: 0, cy: 0, r: 0, opacity: 0 }),
    fill: color.get(),
  }));
  return <AnimatedCircle animatedProps={props} />;
}

export function BloubAvatar({
  agentId,
  serverId: hostId,
  hue,
  seed,
  size = 54,
  animateIdle = true,
  rings = false,
  name,
  title,
  faceStyle,
  faceSeed,
  faceSkin,
  faceState,
}: BloubAvatarProps) {
  const agent = useMobileWorkspaceSelector((workspace) => findAgent(workspace.agents, agentId, hostId));
  const serverId = hostId ?? agent?.serverId;
  const disconnected = useMobileWorkspaceSelector(
    (workspace) => !workspace.servers.some((server) => server.id === serverId && showsOnline(server)),
  );
  const activity = useAgentActivity(agentId);
  const failedTurnId = useAgentFailedTurn(serverId ?? "", agentId);
  const resolvedFaceState =
    faceState ??
    resolveAgentFaceState({
      activity,
      sleepingSince: agent?.sleepingSince,
      failed: Boolean(failedTurnId),
      disconnected,
    });
  return (
    <BloubAvatarPreviewBody
      agent={agent}
      agentId={agentId}
      serverId={serverId}
      hue={hue}
      seed={seed}
      size={size}
      animateIdle={animateIdle}
      rings={rings}
      disconnected={disconnected}
      mood={disconnected ? "idle" : agentActivityMood(activity)}
      name={name ?? agent?.name}
      title={title ?? agent?.title}
      faceStyle={faceStyle}
      faceSeed={faceSeed}
      faceSkin={faceSkin}
      faceState={resolvedFaceState}
    />
  );
}

interface AvatarPreviewOptions {
  disconnected?: boolean;
  mood?: AvatarMood;
  /** Eases the body to a new colour instead of swapping it. The value must hold this avatar's colour. */
  animatedColor?: SharedValue<string>;
}

type BloubAvatarPreviewProps = Omit<BloubAvatarProps, "agentId"> & AgentPhotoProps & AvatarPreviewOptions;

export const BloubAvatarPreview = memo(function BloubAvatarPreview(props: BloubAvatarPreviewProps) {
  const agent = useMobileWorkspaceSelector((workspace) => findAgent(workspace.agents, props.agentId, props.serverId));
  return <BloubAvatarPreviewBody {...props} agent={agent} />;
});

const BloubAvatarPreviewBody = memo(function BloubAvatarPreviewBody({
  agent,
  ...props
}: BloubAvatarPreviewProps & { agent: MobileAgent | undefined }) {
  const size = props.size ?? 54;
  const resolvedServerId = props.serverId ?? agent?.serverId;
  const forkHost = useMobileWorkspaceSelector((workspace) =>
    resolvedServerId ? workspace.isForkHost(resolvedServerId) : false,
  );
  const effectiveFaceStyle = props.faceStyle === undefined ? agent?.faceStyle : props.faceStyle;
  const effectiveFaceSeed = props.faceSeed === undefined ? agent?.faceSeed : props.faceSeed;
  const effectiveFaceSkin = props.faceSkin === undefined ? agent?.faceSkin : props.faceSkin;
  const useAtelierFace = Boolean(forkHost || effectiveFaceStyle || effectiveFaceSeed || effectiveFaceSkin);
  const resolvedFaceState: FaceState =
    props.faceState ??
    (agent?.sleepingSince && props.mood !== "working" && props.mood !== "talking"
      ? "sleeping"
      : MOOD_TO_FACE_STATE[props.mood ?? "idle"]);
  const hasCustomPhoto = props.imageUrl === undefined ? Boolean(agent?.avatarUrl) : Boolean(props.imageUrl);
  const animateFace = props.animateIdle !== false || isActiveFaceState(resolvedFaceState);

  const avatar = (
    <AgentPhoto {...props} imageUrl={resolvePhotoImageUrl(props.imageUrl, agent)} size={size}>
      {useAtelierFace ? (
        <AtelierFace
          id={props.seed}
          name={props.name ?? agent?.name}
          title={props.title ?? agent?.title}
          style={effectiveFaceStyle}
          faceSeed={effectiveFaceSeed}
          skin={effectiveFaceSkin}
          state={resolvedFaceState}
          size={size}
          animated={animateFace}
          disconnected={props.disconnected}
        />
      ) : (
        <AnimatedAvatarPreview {...props} />
      )}
    </AgentPhoto>
  );
  if (!props.rings || (useAtelierFace && !hasCustomPhoto)) return avatar;
  // The ring wrapper stays mounted when work starts and stops, so the face keeps its glide.
  return (
    <AgentOrbitRings active={!props.disconnected && avatarMoodPresentation(props.mood ?? "idle").rings} size={size}>
      {avatar}
    </AgentOrbitRings>
  );
});

const AnimatedAvatarPreview = memo(function AnimatedAvatarPreview({
  hue,
  seed,
  size = 54,
  disconnected = false,
  mood = "idle",
  animateIdle = true,
  animatedColor,
}: Omit<BloubAvatarProps, "agentId"> & AvatarPreviewOptions) {
  const appearance = useConnectionAppearance(disconnected);
  const appearanceStyle = useAnimatedStyle(() => ({ opacity: appearance.get().opacity }));
  const frame = useBloubActivityFrame(seed, mood, animateIdle && !disconnected);
  const color = getBloubAvatarColor(seed, hue);
  const bodyColor = useDerivedValue(() =>
    saturateColor(animatedColor ? animatedColor.get() : color, appearance.get().saturation),
  );
  const dotColor = useDerivedValue(() => saturateColor(color, appearance.get().saturation));

  // The opacity stays on the native view: react-native-svg on Android crashes with
  // "Underflow in restore" when a filtered <G> has an opacity other than 1.
  return (
    <Animated.View pointerEvents="none" style={[{ width: size, height: size }, appearanceStyle]}>
      <Svg
        accessibilityElementsHidden
        accessible={false}
        height={size}
        pointerEvents="none"
        viewBox="-158 -158 316 316"
        width={size}
      >
        {/* Mobile-only feedback: keep the synced avatar profile and color untouched. */}
        {/* The body and eyes are opaque in every pose the phone plays, so paper eyes on the coloured
            body draw what a body mask with cut-out eyes drew, without a mask layer on each redraw. */}
        <AvatarBody frame={frame} color={bodyColor} />
        <AvatarEye frame={frame} index={0} />
        <AvatarEye frame={frame} index={1} />
        <AvatarDot frame={frame} index={0} color={dotColor} />
        <AvatarDot frame={frame} index={1} color={dotColor} />
        <AvatarDot frame={frame} index={2} color={dotColor} />
      </Svg>
    </Animated.View>
  );
});

function AvatarBody({ frame, color }: { frame: DerivedValue<BloubActivityFrame>; color: DerivedValue<string> }) {
  const props = useAnimatedProps(() => ({ ...frame.get().body, fill: color.get() }));
  return <AnimatedPath animatedProps={props} />;
}

// Choices show the same idle pose without mounting animation clocks, worklets,
// filters, or masks for every item in the picker.
export const BloubAvatarThumbnail = memo(function BloubAvatarThumbnail(
  props: Omit<BloubAvatarProps, "agentId"> & AgentPhotoProps & { disconnected?: boolean },
) {
  const size = props.size ?? 48;
  const agent = useMobileWorkspaceSelector((workspace) => findAgent(workspace.agents, props.agentId, props.serverId));
  const resolvedServerId = props.serverId ?? agent?.serverId;
  const forkHost = useMobileWorkspaceSelector((workspace) =>
    resolvedServerId ? workspace.isForkHost(resolvedServerId) : false,
  );
  const effectiveFaceStyle = props.faceStyle === undefined ? agent?.faceStyle : props.faceStyle;
  const effectiveFaceSeed = props.faceSeed === undefined ? agent?.faceSeed : props.faceSeed;
  const effectiveFaceSkin = props.faceSkin === undefined ? agent?.faceSkin : props.faceSkin;
  const useAtelierFace = Boolean(forkHost || effectiveFaceStyle || effectiveFaceSeed || effectiveFaceSkin);

  return (
    <AgentPhoto {...props} imageUrl={resolvePhotoImageUrl(props.imageUrl, agent)} size={size}>
      {useAtelierFace ? (
        <AtelierFaceThumbnail
          id={props.seed}
          name={props.name ?? agent?.name}
          title={props.title ?? agent?.title}
          style={effectiveFaceStyle}
          faceSeed={effectiveFaceSeed}
          skin={effectiveFaceSkin}
          state={props.faceState ?? (agent?.sleepingSince ? "sleeping" : "idle")}
          size={size}
          disconnected={props.disconnected}
        />
      ) : (
        <AvatarThumbnail {...props} />
      )}
    </AgentPhoto>
  );
});

// Draws the idle pose without the photo lookup, for pickers that never show a photo.
export const AvatarThumbnail = memo(function AvatarThumbnail({
  seed,
  hue,
  size = 48,
  disconnected = false,
  animateColor = false,
}: Omit<BloubAvatarProps, "agentId"> & {
  disconnected?: boolean;
  /** Eases the body to a new colour, for a picker where the colour changes in place. */
  animateColor?: boolean;
}) {
  const frame = useMemo(() => bloubRestEngineFrame(bloubActivityGeometry(seed)), [seed]);
  return (
    <Svg
      accessibilityElementsHidden
      accessible={false}
      opacity={disconnected ? DISCONNECTED_APPEARANCE.opacity : 1}
      height={size}
      pointerEvents="none"
      viewBox="-158 -158 316 316"
      width={size}
    >
      {animateColor ? (
        <AnimatedThumbnailBody
          d={frame.bodyPath}
          color={thumbnailColor(getBloubAvatarColor(seed, hue), disconnected)}
          opacity={frame.bodyAlpha}
        />
      ) : (
        <Path
          d={frame.bodyPath}
          fill={thumbnailColor(getBloubAvatarColor(seed, hue), disconnected)}
          opacity={frame.bodyAlpha}
        />
      )}
      {(["left", "right"] as const).map((side) => {
        const eye = frame.eyes[side === "left" ? 0 : 1];
        return eye ? (
          <Path key={side} d={eye.d} fill={AVATAR_PAPER} opacity={eye.alpha} transform={eye.matrix} />
        ) : null;
      })}
    </Svg>
  );
});

function AnimatedThumbnailBody({ d, color, opacity }: { d: string; color: string; opacity: number }) {
  const animated = useAgentColorTransition(color);
  const props = useAnimatedProps(() => ({ fill: animated.get() }));
  return <AnimatedPath d={d} opacity={opacity} animatedProps={props} />;
}

function saturateColor(color: string, saturation: number) {
  "worklet";
  if (saturation >= 1) return color;
  const [r, g, b, a] = convertToRGBA(color);
  const gray = r * 0.213 + g * 0.715 + b * 0.072;
  const channel = (value: number) => Math.round((gray + (value - gray) * saturation) * 255);
  return `rgba(${channel(r)}, ${channel(g)}, ${channel(b)}, ${a})`;
}

export function thumbnailColor(color: string, disconnected: boolean) {
  return disconnected ? saturateColor(color, DISCONNECTED_APPEARANCE.saturation) : color;
}
