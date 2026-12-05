import type { FaceState } from "@openbot/brand/faces";
import { useIsFocused } from "expo-router";
import { useThemeColor } from "heroui-native/hooks";
import type { LucideIcon } from "lucide-react-native";
import CalendarCheck from "lucide-react-native/icons/calendar-check";
import Code from "lucide-react-native/icons/code";
import PenLine from "lucide-react-native/icons/pen-line";
import Search from "lucide-react-native/icons/search";
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";

import { AtelierFace, AtelierFaceThumbnail } from "@/features/agents/components/atelier-face";
import { useWorkspaceAppearance } from "@/features/workspace/components/workspace-theme-sync";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";

// CSS animations take `cubicBezier`.
const EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);
const EASE_IN_OUT = cubicBezier(0.77, 0, 0.175, 1);
const ENTER_MS = 300;
const ENTER_STAGGER_MS = 45;
const POP_IN = {
  from: { opacity: 0, transform: [{ translateY: 10 }, { scale: 0.9 }] },
  to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
};
// Reduce Motion keeps the fade and drops the movement.
const FADE_IN = { from: { opacity: 0 }, to: { opacity: 1 } };
const FLOAT = { from: { transform: [{ translateY: 0 }] }, to: { transform: [{ translateY: -6 }] } };

/** How a group moves: fully, with fades only (Reduce Motion), or not at all. */
export type CrowdMotion = "full" | "fade" | "none";

/** A placeholder Atelier agent face in a scene. It is not a real agent and opens nothing. */
interface SceneAgent {
  id: string;
  name: string;
  state: FaceState;
  size: number;
  /** The center of the character, as a share of the scene. */
  x: `${number}%`;
  y: `${number}%`;
  floatMs: number;
}

// One group stands in the welcome of the first run and on the home of a server with no agents, so
// the welcome can hand its characters to the home. The biggest one stands in the middle and the
// others close round it at different sizes, as in a group photo. Placeholder faces only: no state
// is working, because a working face would claim that something runs.
const CROWD: readonly SceneAgent[] = [
  { id: "atelier-crew-3", name: "Designer", state: "idle", size: 112, x: "50%", y: "54%", floatMs: 3200 },
  { id: "atelier-crew-4", name: "Researcher", state: "idle", size: 74, x: "21%", y: "62%", floatMs: 2800 },
  { id: "atelier-crew-14", name: "Writer", state: "waiting", size: 80, x: "80%", y: "60%", floatMs: 3600 },
  { id: "onboarding:hello:top-left", name: "Planner", state: "sleeping", size: 58, x: "28%", y: "27%", floatMs: 3400 },
  { id: "onboarding:hello:top-right", name: "Engineer", state: "idle", size: 62, x: "72%", y: "25%", floatMs: 3000 },
  { id: "onboarding:hello:top", name: "Director", state: "waiting", size: 42, x: "50%", y: "12%", floatMs: 2600 },
  { id: "onboarding:hello:far-left", name: "Builder", state: "idle", size: 44, x: "8%", y: "38%", floatMs: 3300 },
  { id: "onboarding:hello:far-right", name: "Support", state: "sleeping", size: 46, x: "92%", y: "36%", floatMs: 2900 },
  { id: "onboarding:hello:bottom-left", name: "Analyst", state: "idle", size: 50, x: "33%", y: "88%", floatMs: 3100 },
  { id: "onboarding:hello:bottom-right", name: "Marketer", state: "idle", size: 46, x: "67%", y: "89%", floatMs: 3500 },
];

// The kinds of work agents do float between them as small badges.
const BADGES: readonly { id: string; icon: LucideIcon; x: `${number}%`; y: `${number}%`; floatMs: number }[] = [
  { id: "code", icon: Code, x: "12%", y: "13%", floatMs: 3000 },
  { id: "write", icon: PenLine, x: "88%", y: "11%", floatMs: 3400 },
  { id: "plan", icon: CalendarCheck, x: "10%", y: "84%", floatMs: 2800 },
  { id: "search", icon: Search, x: "90%", y: "82%", floatMs: 3200 },
];
const BADGE_SIZE = 40;
const BADGE_FLOAT = { from: { transform: [{ translateY: 0 }] }, to: { transform: [{ translateY: -5 }] } };
// The badges arrive after the characters.
const BADGE_DELAY_MS = 420;

/**
 * Both screens lay out the group alike, so it stands in the same places on both: from this far
 * under the top inset, which leaves the home's header row and its blur clear, the group takes
 * `CROWD_SHARE` of the height above the main action and the text `TEXT_SHARE` under it.
 */
export const CROWD_TOP = 52;
export const CROWD_SHARE = 3;
export const TEXT_SHARE = 2;

/** The share of the group area, from "17%" to 0.17. */
function share(value: `${number}%`): number {
  return Number.parseFloat(value) / 100;
}

/** A placeholder character that pops in at its point, then floats. Only index 0 animates its face. */
function FloatingAgent({
  member,
  index,
  reducedMotion,
  focused,
  instant = false,
  faceStyle,
  faceSkin,
}: {
  member: SceneAgent;
  index: number;
  reducedMotion: boolean;
  focused: boolean;
  /** It is there at once: the same character stood in its place on the screen before. */
  instant?: boolean;
  faceStyle?: "portrait" | "sketch" | "flat" | "clay" | "character" | "auto";
  faceSkin?: "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "varied";
}) {
  const enterDelay = index * ENTER_STAGGER_MS;
  return (
    <Animated.View
      style={{
        position: "absolute",
        left: member.x,
        top: member.y,
        marginLeft: -member.size / 2,
        marginTop: -member.size / 2,
        ...(instant
          ? null
          : {
              animationName: reducedMotion ? FADE_IN : POP_IN,
              animationDuration: ENTER_MS,
              animationDelay: enterDelay,
              animationFillMode: "backwards" as const,
              animationTimingFunction: EASE_OUT,
            }),
      }}
    >
      <Animated.View
        style={
          reducedMotion
            ? undefined
            : {
                animationName: FLOAT,
                animationDuration: member.floatMs,
                animationDelay: instant ? 0 : enterDelay + ENTER_MS,
                animationDirection: "alternate",
                animationIterationCount: "infinite",
                animationTimingFunction: EASE_IN_OUT,
                animationPlayState: focused ? "running" : "paused",
              }
        }
      >
        {index === 0 ? (
          <AtelierFace
            id={member.id}
            name={member.name}
            style={faceStyle}
            skin={faceSkin}
            state={member.state}
            size={member.size}
            animated={!reducedMotion}
          />
        ) : (
          <AtelierFaceThumbnail
            id={member.id}
            name={member.name}
            style={faceStyle}
            skin={faceSkin}
            state={member.state}
            size={member.size}
          />
        )}
      </Animated.View>
    </Animated.View>
  );
}

function Badge({
  badge,
  index,
  motion,
  focused,
  instant,
}: {
  badge: (typeof BADGES)[number];
  index: number;
  motion: CrowdMotion;
  focused: boolean;
  instant: boolean;
}) {
  const muted = String(useThemeColor("muted"));
  const Icon = badge.icon;
  return (
    <Animated.View
      className="absolute"
      style={{
        left: badge.x,
        top: badge.y,
        marginLeft: -BADGE_SIZE / 2,
        marginTop: -BADGE_SIZE / 2,
        ...(instant
          ? null
          : {
              animationName: motion === "full" ? POP_IN : FADE_IN,
              animationDuration: motion === "none" ? 0 : ENTER_MS,
              animationDelay: BADGE_DELAY_MS + index * 60,
              animationFillMode: "backwards" as const,
              animationTimingFunction: EASE_OUT,
            }),
      }}
    >
      <Animated.View
        className="items-center justify-center rounded-full bg-grouped"
        style={[
          { width: BADGE_SIZE, height: BADGE_SIZE },
          motion === "full"
            ? {
                animationName: BADGE_FLOAT,
                animationDuration: badge.floatMs,
                animationDelay: instant ? 0 : BADGE_DELAY_MS + ENTER_MS,
                animationDirection: "alternate",
                animationIterationCount: "infinite",
                animationPlayState: focused ? "running" : "paused",
              }
            : null,
        ]}
      >
        <Icon size={18} color={muted} strokeWidth={1.9} />
      </Animated.View>
    </Animated.View>
  );
}

/**
 * A layer that holds one member of the group. When the group leaves, it flies off the screen away
 * from the middle of the group, tilts and fades.
 */
function Departure({
  x,
  y,
  index,
  reach,
  leaving,
  motion,
  children,
}: {
  x: `${number}%`;
  y: `${number}%`;
  index: number;
  reach: number;
  leaving: boolean;
  motion: CrowdMotion;
  children: ReactNode;
}) {
  const fullMotion = motion === "full";
  const dx = share(x) - 0.5;
  const dy = share(y) - 0.5;
  const length = Math.hypot(dx, dy) || 1;
  return (
    <Animated.View
      pointerEvents="none"
      className="absolute inset-0"
      style={{
        opacity: leaving ? 0 : 1,
        ...(fullMotion
          ? {
              transform: [
                { translateX: leaving ? (dx / length) * reach : 0 },
                { translateY: leaving ? (dy / length) * reach : 0 },
                { rotate: leaving ? `${dx < 0 ? -18 : 18}deg` : "0deg" },
              ],
              transitionProperty: ["opacity", "transform"],
              transitionDuration: 300,
              transitionDelay: leaving ? index * 18 : 0,
            }
          : {
              transitionProperty: ["opacity"],
              transitionDuration: motion === "none" ? 0 : 300,
              transitionDelay: 0,
            }),
        transitionTimingFunction: EASE_OUT,
      }}
    >
      {children}
    </Animated.View>
  );
}

/**
 * The group of placeholder Atelier characters and work badges. It fills its parent. `leaving` flies
 * it off the screen. `instant` shows it at once, with no entrance: the same group stood in the same
 * places on the screen before, which fades off it.
 */
export function AgentCrowd({
  motion,
  leaving = false,
  instant = false,
}: {
  motion: CrowdMotion;
  leaving?: boolean;
  instant?: boolean;
}) {
  const focused = useIsFocused();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const appearance = useWorkspaceAppearance(activeServerId);
  const faceStyle = appearance ? (appearance.faces === "mixed" ? "auto" : appearance.faces) : undefined;
  const faceSkin = appearance?.skin;
  const [area, setArea] = useState({ width: 0, height: 0 });
  const reach = Math.max(area.width, area.height) * 0.9;
  return (
    <View
      className="absolute inset-0"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent: { layout } }) => setArea({ width: layout.width, height: layout.height })}
    >
      {CROWD.map((member, index) => (
        <Departure
          key={member.id}
          x={member.x}
          y={member.y}
          index={index}
          reach={reach}
          leaving={leaving}
          motion={motion}
        >
          <FloatingAgent
            member={member}
            index={index}
            reducedMotion={motion !== "full"}
            focused={focused}
            instant={instant}
            faceStyle={faceStyle}
            faceSkin={faceSkin}
          />
        </Departure>
      ))}
      {BADGES.map((badge, index) => (
        <Departure
          key={badge.id}
          x={badge.x}
          y={badge.y}
          index={CROWD.length + index}
          reach={reach}
          leaving={leaving}
          motion={motion}
        >
          <Badge badge={badge} index={index} motion={motion} focused={focused} instant={instant} />
        </Departure>
      ))}
    </View>
  );
}
