import { type AvatarMood, avatarMoodPresentation } from "@openbot/brand/bloub-avatar-motion";
import type { FaceState } from "@openbot/brand/faces";
import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import type { AvatarHue, WorkspaceAppearance } from "@openbot/contracts/ipc";
import { memo } from "react";
import { convertToRGBA, type SharedValue } from "react-native-reanimated";
import { AgentOrbitRings } from "@/features/agents/components/agent-orbit-rings";
import { AtelierFace, AtelierFaceThumbnail } from "@/features/agents/components/atelier-face";
import { useAgentActivity } from "@/features/workspace/components/use-agent-activity";
import { DISCONNECTED_APPEARANCE } from "@/features/workspace/components/use-connection-appearance";
import { useAgentFailedTurn } from "@/features/workspace/components/use-live-workspace";
import { useWorkspaceAppearance } from "@/features/workspace/components/workspace-theme-sync";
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
  /** Turns the desktop's orbit rings around custom photos while the agent works. */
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

function workspaceDefaultStyle(appearance: WorkspaceAppearance | null): AgentFaceStyle | "auto" | undefined {
  if (!appearance) return undefined;
  return appearance.faces === "mixed" ? "auto" : appearance.faces;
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
  /** Retained for caller compatibility; Atelier faces compute hues from the workspace theme. */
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
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const resolvedServerId = props.serverId ?? agent?.serverId ?? activeServerId;
  const appearance = useWorkspaceAppearance(resolvedServerId);
  const defaultStyle = workspaceDefaultStyle(appearance);
  const effectiveFaceStyle =
    props.faceStyle === undefined ? (agent?.faceStyle ?? defaultStyle) : (props.faceStyle ?? defaultStyle);
  const effectiveFaceSeed = props.faceSeed === undefined ? agent?.faceSeed : props.faceSeed;
  const effectiveFaceSkin =
    props.faceSkin === undefined ? (agent?.faceSkin ?? appearance?.skin) : (props.faceSkin ?? appearance?.skin);
  const resolvedFaceState: FaceState =
    props.faceState ??
    (agent?.sleepingSince && props.mood !== "working" && props.mood !== "talking"
      ? "sleeping"
      : MOOD_TO_FACE_STATE[props.mood ?? "idle"]);
  const hasCustomPhoto = props.imageUrl === undefined ? Boolean(agent?.avatarUrl) : Boolean(props.imageUrl);
  const animateFace = props.animateIdle !== false || isActiveFaceState(resolvedFaceState);

  const avatar = (
    <AgentPhoto {...props} imageUrl={resolvePhotoImageUrl(props.imageUrl, agent)} size={size}>
      {animateFace ? (
        <AtelierFace
          id={props.seed}
          name={props.name ?? agent?.name}
          title={props.title ?? agent?.title}
          style={effectiveFaceStyle}
          faceSeed={effectiveFaceSeed}
          skin={effectiveFaceSkin}
          state={resolvedFaceState}
          size={size}
          animated
          disconnected={props.disconnected}
        />
      ) : (
        <AtelierFaceThumbnail
          id={props.seed}
          name={props.name ?? agent?.name}
          title={props.title ?? agent?.title}
          style={effectiveFaceStyle}
          faceSeed={effectiveFaceSeed}
          skin={effectiveFaceSkin}
          state={resolvedFaceState}
          size={size}
          disconnected={props.disconnected}
        />
      )}
    </AgentPhoto>
  );
  if (!props.rings || !hasCustomPhoto) return avatar;
  return (
    <AgentOrbitRings active={!props.disconnected && avatarMoodPresentation(props.mood ?? "idle").rings} size={size}>
      {avatar}
    </AgentOrbitRings>
  );
});

// Dense lists and pickers render static Atelier face thumbnails without per-row animation clocks.
export const BloubAvatarThumbnail = memo(function BloubAvatarThumbnail(
  props: Omit<BloubAvatarProps, "agentId"> & AgentPhotoProps & { disconnected?: boolean },
) {
  const size = props.size ?? 48;
  const agent = useMobileWorkspaceSelector((workspace) => findAgent(workspace.agents, props.agentId, props.serverId));
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const resolvedServerId = props.serverId ?? agent?.serverId ?? activeServerId;
  const appearance = useWorkspaceAppearance(resolvedServerId);
  const defaultStyle = workspaceDefaultStyle(appearance);
  const effectiveFaceStyle =
    props.faceStyle === undefined ? (agent?.faceStyle ?? defaultStyle) : (props.faceStyle ?? defaultStyle);
  const effectiveFaceSeed = props.faceSeed === undefined ? agent?.faceSeed : props.faceSeed;
  const effectiveFaceSkin =
    props.faceSkin === undefined ? (agent?.faceSkin ?? appearance?.skin) : (props.faceSkin ?? appearance?.skin);

  return (
    <AgentPhoto {...props} imageUrl={resolvePhotoImageUrl(props.imageUrl, agent)} size={size}>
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
    </AgentPhoto>
  );
});

// Draws a static Atelier face without a photo lookup, for pickers and marketplace listings.
export const AvatarThumbnail = memo(function AvatarThumbnail({
  seed,
  name,
  title,
  faceStyle,
  faceSeed,
  faceSkin,
  faceState,
  serverId,
  size = 48,
  disconnected = false,
}: Omit<BloubAvatarProps, "agentId"> & {
  disconnected?: boolean;
  /** Retained for caller compatibility. */
  animateColor?: boolean;
}) {
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const appearance = useWorkspaceAppearance(serverId ?? activeServerId);
  const defaultStyle = workspaceDefaultStyle(appearance);
  return (
    <AtelierFaceThumbnail
      id={seed}
      name={name}
      title={title}
      style={faceStyle ?? defaultStyle}
      faceSeed={faceSeed}
      skin={faceSkin ?? appearance?.skin}
      state={faceState ?? "idle"}
      size={size}
      disconnected={disconnected}
    />
  );
});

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
