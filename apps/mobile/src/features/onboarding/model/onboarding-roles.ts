import { agentHue, agentTraits } from "@openbot/brand/faces";
import type { AvatarHue } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";

import { resolveAtelierAgentHue } from "@/features/agents/components/atelier-face";

/** A starting role for the first agent, rendered as an Atelier face with role-matched hat. */
export interface OnboardingRole {
  id: "builder" | "researcher" | "planner" | "writer" | "helper";
  /** Role keyword passed to AtelierFace so the face picks its matching hat in every locale. */
  roleWord: string;
  /** Stable seed driving the Atelier face identity and hue. */
  avatarSeed: string;
  avatarHue: AvatarHue;
  title: MobileTextKey;
  description: MobileTextKey;
  ideas: readonly [MobileTextKey, MobileTextKey, MobileTextKey];
}

export const ONBOARDING_ROLES: readonly OnboardingRole[] = [
  {
    id: "builder",
    roleWord: "Builder",
    avatarSeed: "onboarding:3",
    avatarHue: 245,
    title: "mobile.onboarding.role.builder",
    description: "mobile.onboarding.role.builderBody",
    ideas: ["mobile.onboarding.idea.builder1", "mobile.onboarding.idea.builder2", "mobile.onboarding.idea.builder3"],
  },
  {
    id: "researcher",
    roleWord: "Researcher",
    avatarSeed: "onboarding:9",
    avatarHue: 185,
    title: "mobile.onboarding.role.researcher",
    description: "mobile.onboarding.role.researcherBody",
    ideas: [
      "mobile.onboarding.idea.researcher1",
      "mobile.onboarding.idea.researcher2",
      "mobile.onboarding.idea.researcher3",
    ],
  },
  {
    id: "planner",
    roleWord: "Planner",
    avatarSeed: "onboarding:6",
    avatarHue: 30,
    title: "mobile.onboarding.role.planner",
    description: "mobile.onboarding.role.plannerBody",
    ideas: ["mobile.onboarding.idea.planner1", "mobile.onboarding.idea.planner2", "mobile.onboarding.idea.planner3"],
  },
  {
    id: "writer",
    roleWord: "Writer",
    avatarSeed: "onboarding:25",
    avatarHue: 320,
    title: "mobile.onboarding.role.writer",
    description: "mobile.onboarding.role.writerBody",
    ideas: ["mobile.onboarding.idea.writer1", "mobile.onboarding.idea.writer2", "mobile.onboarding.idea.writer3"],
  },
  {
    id: "helper",
    roleWord: "Support",
    avatarSeed: "onboarding:2",
    avatarHue: 150,
    title: "mobile.onboarding.role.helper",
    description: "mobile.onboarding.role.helperBody",
    ideas: ["mobile.onboarding.idea.helper1", "mobile.onboarding.idea.helper2", "mobile.onboarding.idea.helper3"],
  },
];

/** The picker shows the roles, then the choice to start from scratch. */
export const CUSTOM_CHOICE = ONBOARDING_ROLES.length;
export const CHOICE_COUNT = ONBOARDING_ROLES.length + 1;
// The choice to start from scratch has no colour yet, so it glows in a neutral grey.
const CUSTOM_SWATCH = "#8e8e93";

/** Default Atelier Craft swatches for each choice in picker order. */
export const CHOICE_SWATCHES: readonly string[] = [
  ...ONBOARDING_ROLES.map((role) => agentHue("craft", agentTraits(role.avatarSeed).hue, "light").tile),
  CUSTOM_SWATCH,
];

/** Theme-aware Atelier swatches for each choice in picker order. */
export function onboardingChoiceSwatches(uniwindTheme: string): readonly string[] {
  return [...ONBOARDING_ROLES.map((role) => resolveAtelierAgentHue(role.avatarSeed, uniwindTheme).tile), CUSTOM_SWATCH];
}

/** The ideas for an agent that the user makes from scratch: they fit any role. */
export const CUSTOM_AGENT_IDEAS: OnboardingRole["ideas"] = [
  "mobile.onboarding.idea.helper1",
  "mobile.onboarding.idea.helper2",
  "mobile.onboarding.idea.helper3",
];
