import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_ACCESS_MODES,
  AGENT_BACKUP_MODEL_LIMIT,
  AGENT_PROVIDERS,
  AGENT_REASONING_EFFORTS,
  type AgentAccess,
  type AgentSummary,
  AVATAR_HUES,
  AVATAR_SEED_PATTERN,
  agentComputerUseEnabled,
  isAvatarHue,
  isProviderAccountId,
  type UpdateAgentInput,
  workspaceAccessEnforced,
} from "@openbot/contracts/ipc";
import {
  AGENT_GRANTABLE_CAPABILITY_TYPES,
  UNTRUSTED_LIMITS,
  WEB_READ_DEFAULT_PER_HOUR,
} from "@openbot/contracts/untrusted-agents";
import { z } from "zod";

const profileFields = {
  name: z.string().trim().min(1).max(INPUT_LIMITS.agentName),
  title: z.string().max(INPUT_LIMITS.agentTitle),
  description: z
    .string()
    .max(INPUT_LIMITS.agentDescription)
    .describe(
      `Standing instructions, at most ${INPUT_LIMITS.agentDescription} characters. Shorten longer instructions before calling this tool.`,
    ),
  avatarSeed: z
    .string()
    .regex(AVATAR_SEED_PATTERN, "Invalid avatar seed.")
    .describe("1-128 lowercase letters, digits, colons or hyphens."),
  // A number schema, not z.literal: Gemini rejects a request whose tool schema has a non-string enum.
  avatarHue: z
    .number()
    .int()
    .refine(isAvatarHue, "Invalid avatar hue.")
    .nullable()
    .describe(`One of ${AVATAR_HUES.join(", ")}, or null for an automatic hue.`),
};

/** A capability that an agent may give an agent it manages: only the safe types, never a policy. */
const grantSchema = z
  .object({
    type: z
      .enum(AGENT_GRANTABLE_CAPABILITY_TYPES)
      .describe('"web.read": search the web and read public pages. "agent.message": write to the agents in agentIds.'),
    agentIds: z
      .array(z.string().trim().min(1).max(INPUT_LIMITS.identifier))
      .max(UNTRUSTED_LIMITS.agentIds)
      .describe("agent.message only: your own id, or ids of agents you manage.")
      .optional(),
    allowDomains: z
      .array(z.string().trim().min(1).max(UNTRUSTED_LIMITS.domain))
      .max(UNTRUSTED_LIMITS.domains)
      .describe("web.read only: limit reading to these sites, such as infojobs.net. Omit for any public site.")
      .optional(),
    denyDomains: z
      .array(z.string().trim().min(1).max(UNTRUSTED_LIMITS.domain))
      .max(UNTRUSTED_LIMITS.domains)
      .describe("web.read only: sites it may never read.")
      .optional(),
    perHour: z
      .number()
      .int()
      .min(1)
      .max(WEB_READ_DEFAULT_PER_HOUR)
      .describe(`web.read only: searches and page reads per hour, at most ${WEB_READ_DEFAULT_PER_HOUR} (the default).`)
      .optional(),
    label: z.string().trim().max(UNTRUSTED_LIMITS.label).optional(),
  })
  .strict();

const restrictFields = {
  sheet: z
    .string()
    .max(UNTRUSTED_LIMITS.sheet)
    .describe("The facts it works from, which it reads and cannot change. Only when it has no sheet yet.")
    .optional(),
  capabilities: z
    .array(grantSchema)
    .max(4)
    .describe("What it may do. Each one keeps the owner's approval for anything it sends.")
    .optional(),
};

export const restrictAgentToolSchema = z
  .object({
    agentId: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.identifier)
      .describe("An agent you created or that reports to you."),
    ...restrictFields,
  })
  .strict();

export const createAgentToolSchema = z
  .object({
    ...profileFields,
    title: profileFields.title.optional(),
    avatarSeed: profileFields.avatarSeed.optional(),
    avatarHue: profileFields.avatarHue.optional(),
    initialMessage: z.string().trim().min(1).max(INPUT_LIMITS.messageText),
    provider: z
      .enum(AGENT_PROVIDERS)
      .describe(
        "Provider for the new agent. Omit provider and model to give it your own provider and model. See list_models.",
      )
      .optional(),
    model: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.modelName)
      .describe("Model id from list_models. Omit it with a provider to use that provider's default model.")
      .optional(),
    reasoningEffort: z
      .enum(AGENT_REASONING_EFFORTS)
      .describe(
        "Reasoning effort that the model supports, from list_models. Omit to use your own effort when the new agent gets your model, else the model's default.",
      )
      .optional(),
    background: z
      .boolean()
      .describe(
        "true makes a background teammate: it stays out of the user's agent lists, starts with notifications off, and works with agents as usual. Default false.",
      )
      .optional(),
    computerUse: z
      .boolean()
      .describe(
        "true gives the new agent Computer Use (control of desktop apps), only when its work needs it and you have it. Default false; the browser tools do not need it.",
      )
      .optional(),
    access: z
      .enum(AGENT_ACCESS_MODES)
      .describe(
        "workspace limits the new agent to writing in its workspace and the shared folder. Default: your own access. full only when you have it.",
      )
      .optional(),
    untrusted: z
      .boolean()
      .describe(
        "true makes a restricted agent: no shell, files, browser, keys, Motion or other agents; only the capabilities you give it, and the owner approves what it sends. Use it for helpers that only read and report.",
      )
      .optional(),
    sheet: restrictFields.sheet,
    capabilities: restrictFields.capabilities,
  })
  .strict();

/**
 * What a new agent may do. It gets least privilege that still works: Computer Use only when asked for,
 * and the caller's own access unless it asks for workspace. Workspace by default would stop Grok and
 * OpenCode agents on Linux and sandbox Bash. A caller cannot give more than it has (upstream 57329ace4).
 * Returns the error for a request to widen, which the calling agent can correct.
 */
export function newAgentLimits(
  caller: AgentSummary,
  request: { access?: AgentAccess | undefined; computerUse?: boolean | undefined },
): Pick<UpdateAgentInput, "access" | "computerUse"> | string {
  if (request.computerUse === true && !agentComputerUseEnabled(caller))
    return "You do not have Computer Use, so a new agent cannot get it from you. Omit computerUse; only the user can turn it on.";
  if (request.access === "full" && workspaceAccessEnforced(caller))
    return "Your access is workspace, so a new agent cannot get full access from you. Omit access; only the user can widen it.";
  return {
    ...(request.access === "workspace" || workspaceAccessEnforced(caller) ? { access: "workspace" } : {}),
    ...(request.computerUse === true ? {} : { computerUse: false }),
  };
}

export const listModelsToolSchema = z
  .object({
    provider: z.enum(AGENT_PROVIDERS).describe("Show only the models of this provider.").optional(),
  })
  .strict();

const providerAccountId = z.string().refine(isProviderAccountId, "Use an account id from list_models.");

export const updateProfileToolSchema = z
  .object({
    agentId: z.string().trim().min(1).max(INPUT_LIMITS.identifier),
    name: profileFields.name.optional(),
    title: profileFields.title.optional(),
    description: profileFields.description.optional(),
    avatarSeed: profileFields.avatarSeed.optional(),
    avatarHue: profileFields.avatarHue.optional(),
    avatarPath: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.path)
      .describe(
        "Local PNG, JPEG, or WebP file, up to 512 KB. Resize or compress a copy with your available tools first if needed. Use an absolute path or a path relative to your workspace. Do not combine with avatarSeed.",
      )
      .optional(),
    provider: z
      .enum(AGENT_PROVIDERS)
      .describe("New provider for the agent. Pass a model with it, or omit the model to use the provider's default.")
      .optional(),
    model: z.string().trim().min(1).max(INPUT_LIMITS.modelName).describe("New model id from list_models.").optional(),
    reasoningEffort: z
      .enum(AGENT_REASONING_EFFORTS)
      .describe(
        "New reasoning effort that the model supports, from list_models. Omit to keep the current effort when the model supports it, else to use the model's default.",
      )
      .optional(),
    providerAccountId: providerAccountId
      .nullable()
      .describe(
        "Account id from list_models ('default' is the provider's own sign-in), or null for it (also after a provider change). A provider, account or custom-agent change while the agent works waits as pendingRuntime for its next turn. With pooled accounts, a named account stays until a limit; null gives it to the pool.",
      )
      .optional(),
    backupModels: z
      .object({
        automatic: z
          .boolean()
          .describe(
            "true: when a usage limit holds a message, or a provider error fails a turn before it did work, the agent moves at once to the first ready model in order. false: it asks in the chat first.",
          ),
        order: z
          .array(
            z
              .object({
                provider: z.enum(AGENT_PROVIDERS),
                model: z.string().trim().min(1).max(INPUT_LIMITS.modelName).describe("Model id from list_models."),
                providerAccountId: providerAccountId
                  .describe("Account id from list_models. Omit it for the provider's own sign-in.")
                  .optional(),
              })
              .strict(),
          )
          .max(AGENT_BACKUP_MODEL_LIMIT)
          .describe("The backup models to try, first to last. They use the agent's reasoning effort where they can."),
      })
      .strict()
      .nullable()
      .describe(
        "Replaces the agent's backup models. null removes them: the agent asks in the chat, with no saved order.",
      )
      .optional(),
    access: z
      .enum(AGENT_ACCESS_MODES)
      .describe("workspace limits the agent to writing in its workspace. Only the user can set full.")
      .optional(),
    computerUse: z
      .boolean()
      .describe("false turns Computer Use off for the agent. Only the user can turn it on.")
      .optional(),
    notifications: z.boolean().describe("Whether the user gets notifications for the agent.").optional(),
    background: z
      .boolean()
      .describe("true hides the agent from the user's agent lists as a background teammate; false shows it again.")
      .optional(),
    reportsToAgentId: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.identifier)
      .nullable()
      .describe(
        "Stable id from list_agents of the agent's manager in the org chart, in the same space, or null to put it at the top level. A manager that already reports to this agent fails.",
      )
      .optional(),
  })
  .strict();

/** One `update_agents` call reaches at most this many agents. */
const UPDATE_AGENTS_LIMIT = 100;

const updateProfileFields = updateProfileToolSchema.shape;

export const updateAgentsToolSchema = z
  .object({
    agentIds: z
      .array(updateProfileFields.agentId)
      .min(1)
      .max(UPDATE_AGENTS_LIMIT)
      .refine((ids) => new Set(ids).size === ids.length, "Pass each agent id once.")
      .describe("Stable ids from list_agents of the agents to change."),
    provider: updateProfileFields.provider,
    model: updateProfileFields.model,
    reasoningEffort: updateProfileFields.reasoningEffort,
    access: updateProfileFields.access,
    computerUse: updateProfileFields.computerUse,
    notifications: updateProfileFields.notifications,
  })
  .strict();

export const readAgentToolSchema = z
  .object({
    agentId: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.identifier)
      .describe("Stable id from list_agents. Omit it to read your own agent.")
      .optional(),
  })
  .strict();

export const PROFILE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_models",
  "read_agent",
  "create_agent",
  "update_profile",
  "update_agents",
  "restrict_agent",
]);

/**
 * Only the user can widen what an agent may do. An agent can restrict itself or a teammate, and a
 * request for the value the agent already has changes nothing.
 */
export function widensAgentSettings(
  target: AgentSummary,
  access: AgentAccess | undefined,
  computerUse: boolean | undefined,
): boolean {
  return (
    (access === "full" && workspaceAccessEnforced(target)) || (computerUse === true && !agentComputerUseEnabled(target))
  );
}

/** Only a restriction is written, so a user change between the check and this write is never undone. */
export function restrictionInput(
  access: AgentAccess | undefined,
  computerUse: boolean | undefined,
): Pick<UpdateAgentInput, "access" | "computerUse"> {
  return { ...(access === "workspace" ? { access } : {}), ...(computerUse === false ? { computerUse } : {}) };
}

/**
 * Describe a failed profile tool call, or the schema failure of another tool, which `describeName` names
 * so the agent can load its schema. Schema failures omit submitted instructions and unknown field
 * names. A schema parsed with `reportInput` gives the checked value, so a trimmed field reports its
 * trimmed length.
 */
export function profileToolErrorMessage(error: unknown, describeName?: string): string {
  if (!(error instanceof z.ZodError)) return error instanceof Error ? error.message : String(error);
  const details = error.issues.map((issue) => {
    if (issue.code === "unrecognized_keys")
      return describeName ? "Remove the fields that this tool does not have." : "Remove unsupported profile fields.";
    const field = issue.path.join(".") || "arguments";
    if (issue.code === "too_big" && issue.origin === "string" && typeof issue.input === "string") {
      return `${field} must have at most ${issue.maximum} characters; received ${issue.input.length}. Shorten it and retry.`;
    }
    return `${field}: ${issue.message}`;
  });
  const schema = describeName ? ` openbot.tool_describe with "${describeName}" shows its schema.` : "";
  return `${details.join(" ")} Correct the arguments and retry.${schema}`;
}
