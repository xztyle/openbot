/**
 * The standing permission for paid media (images, video and audio that an agent makes with the owner's
 * Google Flow credits or MiniMax plan). Off by default. When the owner turns it on for an agent, the
 * agent makes media with no card inside a budget: Flow credits for each day and a share of the MiniMax
 * plan for each week. Over the budget the normal owner card comes back. Only the owner changes it.
 */
import { isBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export type MediaAllowanceSettings = {
  agentId: string;
  enabled: boolean;
  /** Flow credits that the agent may spend in 24 hours with no card. */
  flowCreditsPerDay: number;
  /** The share of the MiniMax plan's weekly allowance that the agent may use in 7 days, in percent. */
  minimaxWeeklyPercent: number;
};

export const DEFAULT_FLOW_CREDITS_PER_DAY = 100;
export const DEFAULT_MINIMAX_WEEKLY_PERCENT = 15;
export const MAX_FLOW_CREDITS_PER_DAY = 100_000;

export interface MediaAllowanceView {
  settings: MediaAllowanceSettings;
  /** What the agent used inside the windows now. */
  usage: { flowCredits: number; minimaxPercent: number };
}

export function defaultMediaAllowance(agentId: string): MediaAllowanceSettings {
  return {
    agentId,
    enabled: false,
    flowCreditsPerDay: DEFAULT_FLOW_CREDITS_PER_DAY,
    minimaxWeeklyPercent: DEFAULT_MINIMAX_WEEKLY_PERCENT,
  };
}

function wholeBetween(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
}

/** Settings from untrusted input: a wrong value falls back to the default, a wrong shape to null. */
export function normalizeMediaAllowance(value: unknown): MediaAllowanceSettings | null {
  if (!isDynamicRecord(value) || !isBoundedString(value.agentId, 200)) return null;
  return {
    agentId: value.agentId,
    enabled: value.enabled === true,
    flowCreditsPerDay: wholeBetween(value.flowCreditsPerDay, 1, MAX_FLOW_CREDITS_PER_DAY, DEFAULT_FLOW_CREDITS_PER_DAY),
    minimaxWeeklyPercent: wholeBetween(value.minimaxWeeklyPercent, 1, 100, DEFAULT_MINIMAX_WEEKLY_PERCENT),
  };
}

export function decodeMediaAllowanceView(value: unknown): MediaAllowanceView {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.usage)) throw new Error("Invalid media allowance.");
  const settings = normalizeMediaAllowance(value.settings);
  const { flowCredits, minimaxPercent } = value.usage;
  if (!settings || typeof flowCredits !== "number" || typeof minimaxPercent !== "number")
    throw new Error("Invalid media allowance.");
  return { settings, usage: { flowCredits, minimaxPercent } };
}
