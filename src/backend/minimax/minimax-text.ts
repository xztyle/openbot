import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClaudeCodeVariant, ClaudeCodeVariantModel } from "../claude-client";

/**
 * MiniMax's text model in the Claude Code CLI, as the M Plan guide sets it up
 * (https://platform.minimax.io/docs/m-plan/claude-code.md, read 2026-11-30):
 *
 * - `ANTHROPIC_BASE_URL` is `https://api.minimax.io/anthropic` (the international service);
 * - the credential is an M Plan API key, sent as `ANTHROPIC_AUTH_TOKEN`;
 * - the model is `MiniMax-M3.1-Flash`, given to the CLI as `MiniMax-M3.1-Flash[1m]` so that Claude Code
 *   knows its 1M context window, and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is the guide's 512K;
 * - the efforts are `low`, `medium`, `high`, `xhigh` and `max`; thinking is always on.
 *
 * The plan includes only M3.1 Flash for text. The owner's Explore tier does not include the Highspeed
 * models, so none is listed here.
 *
 * The agent's process never gets the key: it gets the address and the bearer of the host's key proxy
 * (`minimax-key-proxy.ts`), which adds the key upstream.
 */
export const MINIMAX_TEXT_MODELS: readonly ClaudeCodeVariantModel[] = [
  {
    id: "MiniMax-M3.1-Flash",
    displayName: "MiniMax M3.1 Flash",
    sdkModel: "MiniMax-M3.1-Flash[1m]",
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    // `max` costs the most plan usage; `high` is the CLI's own default for an effort model.
    defaultEffort: "high",
  },
];

/** The M Plan guide's recommended compaction size: 512K of the 1M window. */
export const MINIMAX_COMPACT_WINDOW = 524_288;

/** The shared key in Keys and passwords. The host reads it; no agent can. */
export const MINIMAX_KEY_NAME = "MINIMAX_API_KEY";

/** The MiniMax service the host calls. A test points it at a fake endpoint. */
export function minimaxApiHost(): string {
  const configured = process.env.OPENBOT_MINIMAX_API_HOST?.trim().replace(/\/+$/u, "");
  return configured && /^https?:\/\/[^/\s]+$/u.test(configured) ? configured : "https://api.minimax.io";
}

/** Where the address and the bearer of the key proxy come from. Null until it runs. */
export type MiniMaxEndpointSource = () => { baseUrl: string; token: string } | null;

/**
 * The Claude Code folder of MiniMax: its own, so that the CLI never reads the owner's claude.ai sign-in
 * and its sessions and settings stay apart from Claude's.
 */
export function minimaxClaudeHome(stateDirectory: string | undefined): string {
  const home = stateDirectory ? join(stateDirectory, "minimax-claude") : join(homedir(), ".openbot-minimax-claude");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

/**
 * The variables of a MiniMax Claude Code process, after the agent environment. The credential is the key
 * proxy's bearer, never the key. Without the proxy the process gets no credential and the account check
 * reports that the key is missing.
 */
export function minimaxClaudeEnvironment(options: {
  endpoint: { baseUrl: string; token: string } | null;
  stateDirectory: string | undefined;
}): Record<string, string> {
  const model = MINIMAX_TEXT_MODELS[0]?.sdkModel ?? "MiniMax-M3.1-Flash[1m]";
  return {
    CLAUDE_CONFIG_DIR: minimaxClaudeHome(options.stateDirectory),
    ...(options.endpoint
      ? { ANTHROPIC_BASE_URL: options.endpoint.baseUrl, ANTHROPIC_AUTH_TOKEN: options.endpoint.token }
      : {}),
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(MINIMAX_COMPACT_WINDOW),
    // Nothing else goes to Anthropic: no telemetry, no update check, no feedback survey.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

/** The Claude Code variant of MiniMax: no `claude auth status`, a fixed model list, no Anthropic usage. */
export function minimaxClaudeVariant(hasKey: () => boolean): ClaudeCodeVariant {
  return {
    provider: "minimax",
    readAccount: () => (hasKey() ? { email: null, planType: "M Plan" } : null),
    models: MINIMAX_TEXT_MODELS,
  };
}
