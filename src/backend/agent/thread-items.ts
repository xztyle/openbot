import { RequestError } from "@agentclientprotocol/sdk";
import { runsClaudeCode } from "@openbot/contracts/agent-providers";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  agentProviderName,
  COMPUTER_USE_MCP_SERVER_NAME,
  type ConversationTraceToolCategory,
  DEFAULT_PROVIDER_ACCOUNT_ID,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { redactSecrets, redactText } from "@openbot/logging";
import { type AgentProvider, MissingClaudeSessionError, RequestTimeoutError } from "../agent-client";
import { AppServerError } from "../app-server-client";
import { normalizeSendMessageArguments } from "../openbot-tools";
import {
  bridgedToolName,
  type DynamicToolCallParams,
  getArray,
  getRecord,
  getString,
  isRecord,
  reasoningText,
  type ThreadItem,
} from "../protocol";
import { isCodexSandboxUnavailableDiagnostic } from "./provider-diagnostics";
import { findTool } from "./tool-catalog";

export function isNonActionableCodexWarning(message: string): boolean {
  return (
    message.startsWith("Skill descriptions were shortened to fit") ||
    // Codex sends this when it changes transport, and the same turn continues over HTTPS
    // (`codex-rs/core/src/responses_retry.rs`). A final failure comes as an `error` (#2559).
    message.startsWith("Falling back from WebSockets to HTTPS transport.") ||
    // Codex's start check of its own sandbox, which the jail keeps off (`CODEX_JAILED_CONFIG_OVERRIDES`).
    isCodexSandboxUnavailableDiagnostic(message)
  );
}

export function isArchivedThreadError(error: unknown): boolean {
  return error instanceof AppServerError && /\bis archived\b/i.test(error.message);
}

/**
 * The Codex process has no saved rollout for this unloaded thread in its `CODEX_HOME`: the thread
 * never saved a turn, or it belongs to another provider account. Codex 0.163.0 answers
 * `thread/turns/list` with this error then, and with the history of a thread that has a rollout.
 */
export function isCodexMissingRollout(error: unknown): boolean {
  if (!(error instanceof AppServerError)) return false;
  if (error.code === -32600 && error.message.startsWith("thread not loaded:")) return true;
  // Codex 0.172 answers a paged read of a thread whose rollout it moved to `archived_sessions`
  // (`thread/archive`) with this error. OpenBot's own transcript stays the source of truth.
  return /\binvalid paginated history lineage\b.*\bmissing source rollout\b/i.test(error.message);
}

/**
 * Codex has no rollout for this id. A new session is the recovery. Codex 0.163.0 answers
 * `thread/resume` with `no rollout found`, and `turn/start` on an unloaded thread with `thread not found`.
 */
function isCodexMissingThreadError(error: unknown): boolean {
  return (
    error instanceof AppServerError &&
    (/thread not found:/i.test(error.message) || /\bno rollout found\b/i.test(error.message))
  );
}

/**
 * Codex refused `turn/start` because a compaction turn runs on the thread. Codex 0.160.1 answers a
 * `NotSubmitted` input with this internal error, so the input did not reach the turn and the caller
 * can queue it again for when the compaction ends.
 */
export function isCodexCompactionRefusal(error: unknown): boolean {
  return (
    error instanceof AppServerError &&
    error.code === -32603 &&
    error.message.startsWith("failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact")
  );
}

/**
 * The provider refused the session's own history. Grok keeps the `encrypted_content` of each
 * reasoning item in its session and sends it back on every request, and xAI accepts it only from
 * the caller it was issued to. After a sign-in to another account or a new API key, each turn of
 * that session fails the same way, so only a new session, given the OpenBot transcript, recovers.
 */
function isForeignReasoningError(message: string): boolean {
  return /\bencrypted_content\b.*\bnot issued to this caller\b/i.test(message);
}

/**
 * OpenCode's model gateway answers a request that it does not accept with one generic 400 that
 * names no field. A session that grew too long for its model, often after the agent moved to
 * another model on the same session, fails each turn this way, and OpenCode does not compact it
 * (#2351). Only a new session, given the OpenBot transcript, recovers.
 */
function isRejectedOpenCodeRequest(provider: AgentProvider, message: string): boolean {
  return provider === "opencode" && /\bthe request contains invalid parameters\b/i.test(message);
}

/**
 * Muse stores a failed MCP startup audit in the session, and `session/resume` cannot clear it. Each
 * later turn of that session fails in milliseconds, even after the failed server is removed
 * (#2369). Only a new session, given the OpenBot transcript, recovers.
 */
function isMuseMcpStartupFault(provider: AgentProvider, message: string): boolean {
  return provider === "muse" && /\bMCP startup audit failed\b/i.test(message);
}

/**
 * Claude Code compacts a session that is too long for the model before it gives up, and then ends
 * each later turn of that session with this text, also after a restart.
 */
function isClaudeContextOverflow(provider: AgentProvider, message: string): boolean {
  return runsClaudeCode(provider) && /^Prompt is too long\b/.test(message);
}

/**
 * The failure to show when the provider refused the session's own history, or null when it did
 * not. Each turn of a refused session fails the same way, so the caller closes the session.
 */
export function refusedSessionFailure(provider: AgentProvider, message: string): string | null {
  if (isForeignReasoningError(message))
    return sourceText("error.provider.foreignReasoning", { provider: providerLabel(provider) });
  if (isRejectedOpenCodeRequest(provider, message)) return sourceText("error.provider.opencodeSessionRejected");
  if (isMuseMcpStartupFault(provider, message)) return sourceText("error.provider.museMcpStartupFault");
  if (isClaudeContextOverflow(provider, message)) return sourceText("error.provider.claudeContextFull");
  // A session that still runs in Codex's own sandbox: the new session starts with `danger-full-access`
  // in the jail, where the jail is the only sandbox. A failure after that is shown in plain words.
  if (provider === "codex" && isCodexSandboxUnavailableDiagnostic(message))
    return sourceText("error.provider.codexSandboxUnavailable");
  return null;
}

export function isMissingProviderSessionError(error: unknown, provider: AgentProvider): boolean {
  // ACP clients convert confirmed missing-session responses before this boundary.
  // Provider diagnostics can mention missing resources without proving that this session is gone.
  if (error instanceof RequestError) return false;
  if (runsClaudeCode(provider)) return error instanceof MissingClaudeSessionError;
  if (provider === "codex") return isCodexMissingThreadError(error);
  if (
    (provider !== "grok" &&
      provider !== "opencode" &&
      provider !== "antigravity" &&
      provider !== "cursor" &&
      provider !== "cline" &&
      provider !== "kimi" &&
      provider !== "devin" &&
      provider !== "acp") ||
    !(error instanceof Error)
  ) {
    return false;
  }
  return (
    /\bunknown grok session\b/i.test(error.message) ||
    /\bsession\b.*\b(?:not found|does not exist|unknown)\b/i.test(error.message) ||
    /\b(?:not found|unknown)\b.*\bsession\b/i.test(error.message)
  );
}

export function isRequestTimeout(error: unknown, method: string): error is RequestTimeoutError {
  return error instanceof RequestTimeoutError && error.method === method;
}

export function isDynamicToolCall(value: unknown): value is DynamicToolCallParams {
  return (
    isRecord(value) &&
    isString(value.threadId) &&
    isString(value.turnId) &&
    isString(value.callId) &&
    (isString(value.namespace) || value.namespace === null) &&
    isString(value.tool) &&
    "arguments" in value
  );
}

export function toThreadItem(value: DynamicRecord): ThreadItem | null {
  const type = getString(value, "type");
  if (type === "reasoning") {
    const id = getString(value, "id");
    return {
      type: "agentMessage",
      ...(id === null ? {} : { id }),
      phase: "commentary",
      text: reasoningText(value),
    };
  }
  return type ? { ...value, type } : null;
}

/** What a tool step was, in the closed set product analytics reports. */
type ToolUsageKind =
  | "command"
  | "file_change"
  | "file_read"
  | "web_search"
  | "web_fetch"
  | "mcp"
  | "image_generation"
  | "subagent"
  | "other";

/**
 * One finished tool step. `server` and `tool` are the provider's raw names, not yet safe to send:
 * the main process keeps them only for OpenBot's own servers and catalog plugins.
 */
export interface ToolUsage {
  kind: ToolUsageKind;
  server?: string;
  tool?: string;
  failed: boolean;
}

/** A tool step and the turn it ran in. */
export interface ToolUsageSignal extends ToolUsage {
  agentId: string;
  turnId: string;
}

const CODEX_ITEM_KINDS = new Map<string, ToolUsageKind>([
  ["commandExecution", "command"],
  ["fileChange", "file_change"],
  ["imageView", "file_read"],
  ["webSearch", "web_search"],
  ["imageGeneration", "image_generation"],
  ["image_generation_call", "image_generation"],
  ["collabAgentToolCall", "subagent"],
]);

const CLAUDE_TOOL_KINDS = new Map<string, ToolUsageKind>([
  ["Bash", "command"],
  ["BashOutput", "command"],
  ["KillShell", "command"],
  ["Read", "file_read"],
  ["Glob", "file_read"],
  ["Grep", "file_read"],
  ["LS", "file_read"],
  ["NotebookRead", "file_read"],
  ["Edit", "file_change"],
  ["MultiEdit", "file_change"],
  ["Write", "file_change"],
  ["NotebookEdit", "file_change"],
  ["WebSearch", "web_search"],
  ["WebFetch", "web_fetch"],
  ["Task", "subagent"],
  ["Agent", "subagent"],
]);

const ACP_TOOL_KINDS = new Map<string, ToolUsageKind>([
  ["execute", "command"],
  ["read", "file_read"],
  ["search", "file_read"],
  ["edit", "file_change"],
  ["delete", "file_change"],
  ["move", "file_change"],
  ["fetch", "web_fetch"],
]);

/**
 * Classifies a completed tool item for analytics, or answers `null` for an item that is not a tool.
 *
 * Codex names its item types; Claude names a built-in tool or `mcp__<server>__<tool>`; an ACP agent
 * sends a free-text title, so only its `toolKind` enum is read and the title never is.
 */
export function toolUsage(item: ThreadItem): ToolUsage | null {
  const status = getString(item, "status");
  const failed = status === "failed" || status === "declined";
  const bridged = bridgedTool(item);
  if (bridged) return { kind: "mcp", server: bridged.namespace, tool: bridged.tool, failed };
  const codexKind = CODEX_ITEM_KINDS.get(item.type);
  if (codexKind) return { kind: codexKind, failed };
  if (item.type === "mcpToolCall") {
    const server = getString(item, "server");
    const tool = getString(item, "tool");
    return { kind: "mcp", ...(server ? { server } : {}), ...(tool ? { tool } : {}), failed };
  }
  if (item.type === "dynamicToolCall") {
    const namespace = getString(item, "namespace");
    const tool = getString(item, "tool");
    return namespace
      ? { kind: "mcp", server: namespace, ...(tool ? { tool } : {}), failed }
      : { kind: "other", failed };
  }
  if (item.type !== "toolCall") return null;
  const acpKind = getString(item, "toolKind");
  if (acpKind !== null) return { kind: ACP_TOOL_KINDS.get(acpKind) ?? "other", failed };
  const name = getString(item, "name") ?? "";
  const claudeKind = CLAUDE_TOOL_KINDS.get(name);
  if (claudeKind) return { kind: claudeKind, failed };
  const mcp = /^mcp__(.+?)__(.+)$/u.exec(name);
  if (!mcp?.[1] || !mcp[2]) return { kind: "other", failed };
  // A server name can contain `__`, so `mcp__openbot__acme__list` does not show where the server
  // name stops. Such a step keeps no names: a user's server must never pass as a built-in one.
  if (mcp[2].includes("__")) return { kind: "mcp", failed };
  return { kind: "mcp", server: mcp[1], tool: mcp[2], failed };
}

/** The built-in tool that a `tool_call` bridge item calls. A name outside the catalog is model text and stays out. */
function bridgedTool(item: ThreadItem) {
  const name = bridgedToolName(item);
  return name ? findTool(name) : undefined;
}

const TOOL_RESULT_PROGRESS = "Reviewing the latest tool result…";

/**
 * The OpenBot tool that an item calls, or null for any other tool: a Codex, Pi or Muse item names
 * it, a Claude item names it `mcp__openbot__<tool>`, and a `tool_call` bridge item names it in its
 * arguments. A tool of another MCP server with the same name is not OpenBot's.
 */
function openBotTool(item: ThreadItem): string | null {
  const bridged = bridgedToolName(item);
  if (bridged) return bridged.startsWith("openbot.") ? bridged.slice("openbot.".length) : null;
  if (item.type === "toolCall") return /^mcp__openbot__(.+)$/u.exec(getString(item, "name") ?? "")?.[1] ?? null;
  if (item.type === "mcpToolCall" && getString(item, "server") !== "openbot") return null;
  return item.type === "dynamicToolCall" || item.type === "mcpToolCall" ? getString(item, "tool") : null;
}

/**
 * The agents that a `send_message` item went to. A bridge item holds the tool's arguments in its own
 * arguments, and some providers send them as JSON text.
 */
function messageRecipients(item: ThreadItem): string[] {
  let value = bridgedToolName(item) ? getRecord(item, "arguments")?.arguments : item.arguments;
  if (isString(value)) {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return getArray(isDynamicRecord(value) ? normalizeSendMessageArguments(value) : value, "recipientAgentIds")
    .filter(isString)
    .filter((id) => id.length > 0 && id.length <= INPUT_LIMITS.identifier)
    .slice(0, INPUT_LIMITS.messageRecipients);
}

/** What the trace keeps of a tool step: its shell command, and the agents that an OpenBot message went to. */
export function toolTraceDetail(item: ThreadItem): { command: string | null; recipientAgentIds: string[] | null } {
  const command = getString(item, "command");
  const recipients = openBotTool(item) === "send_message" ? messageRecipients(item) : [];
  return { command, recipientAgentIds: recipients.length > 0 ? recipients : null };
}

const TOOL_STEP_LABEL_LIMIT = 160;

function stepLabel(value: string | null | undefined): string | null {
  const line = value ? redactSecrets(value).replace(/\s+/gu, " ").trim() : "";
  if (!line) return null;
  return line.length > TOOL_STEP_LABEL_LIMIT ? `${line.slice(0, TOOL_STEP_LABEL_LIMIT - 1).trimEnd()}…` : line;
}

/** The arguments of a tool item as a record. Some providers send them as JSON text. */
function toolArguments(item: ThreadItem): DynamicRecord | null {
  let value: unknown = bridgedToolName(item) ? getRecord(item, "arguments")?.arguments : item.arguments;
  if (isString(value)) {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return isRecord(value) ? value : null;
}

const BROWSE_TOOL = /(browser|navigate|open_url|fetch|screenshot|page|tab)/u;
const SEARCH_TOOL = /(search|grep|glob|find)/u;
const FILE_TOOL = /(read|write|edit|file|patch|notebook|ls\b|list_dir)/u;

/**
 * What a tool step did and a short name of what it used, for the step trail of a workspace answer:
 * the command of a shell step, the query of a search, the path of a file step, the skill it loaded,
 * the address it browsed, or the tool's own name. Every label is redacted and cut.
 */
export function toolStepView(item: ThreadItem): { category: ConversationTraceToolCategory; label: string | null } {
  const args = toolArguments(item);
  const argument = (...keys: string[]) => {
    for (const key of keys) {
      const value = args ? getString(args, key) : null;
      if (value?.trim()) return value;
    }
    return null;
  };
  if (item.type === "commandExecution") return { category: "shell", label: stepLabel(getString(item, "command")) };
  if (item.type === "fileChange") {
    const paths = getArray(item, "changes")
      .map((change) => (isRecord(change) ? getString(change, "path") : null))
      .filter(isString);
    const more = paths.length > 1 ? ` +${paths.length - 1}` : "";
    return { category: "file", label: stepLabel(paths[0] ? `${paths[0]}${more}` : null) };
  }
  if (item.type === "webSearch")
    return { category: "search", label: stepLabel(getString(item, "query") ?? argument("query")) };
  const skill = getString(item, "skill");
  if (skill) return { category: "skill", label: stepLabel(skill) };
  const openBot = openBotTool(item);
  if (openBot === "read_local_skill") return { category: "skill", label: stepLabel(argument("name", "skill", "slug")) };
  const acpKind = item.type === "toolCall" ? getString(item, "toolKind") : null;
  const name =
    bridgedToolName(item) ??
    (getString(item, "server") && getString(item, "tool")
      ? `${getString(item, "server")}.${getString(item, "tool")}`
      : null) ??
    getString(item, "tool") ??
    getString(item, "name") ??
    getString(item, "title") ??
    item.type;
  const readable = name.replace(/^mcp__(.+?)__/u, "$1.");
  const descriptor = `${readable} ${acpKind ?? ""}`.toLowerCase();
  if (getString(item, "command") || acpKind === "execute" || /\b(bash|shell|exec)\b/u.test(descriptor))
    return { category: "shell", label: stepLabel(getString(item, "command") ?? argument("command", "cmd")) };
  if (acpKind === "fetch" || BROWSE_TOOL.test(descriptor))
    return { category: "browse", label: stepLabel(argument("url", "href") ?? readable) };
  if (acpKind === "search" || /websearch|web_search/u.test(descriptor) || SEARCH_TOOL.test(descriptor))
    return { category: "search", label: stepLabel(argument("query", "pattern", "q") ?? readable) };
  if (
    acpKind === "read" ||
    acpKind === "edit" ||
    acpKind === "delete" ||
    acpKind === "move" ||
    FILE_TOOL.test(descriptor)
  )
    return {
      category: "file",
      label: stepLabel(argument("file_path", "path", "filePath", "notebook_path") ?? readable),
    };
  return { category: "tool", label: stepLabel(acpKind ? (getString(item, "title") ?? readable) : readable) };
}

/** Whether a finished tool item failed: its status says so, or its command ended with an exit code other than 0. */
export function toolFailed(item: ThreadItem): boolean {
  const status = getString(item, "status");
  const exitCode = item.exitCode;
  return status === "failed" || status === "declined" || (typeof exitCode === "number" && exitCode !== 0);
}

/** Whether an item is a tool step: a tool call, a command, a file change, a web search or a computer action. */
export function isToolItem(item: ThreadItem): boolean {
  return /(tool.*call|commandexecution|filechange|websearch|computeraction)/u.test(item.type.toLowerCase());
}

/** The longest reason the activity line and the log keep. The full text stays with the provider. */
const TOOL_FAILURE_REASON_LIMIT = 240;

/** A failed tool step: the tool that failed and why, as one redacted line each. */
export interface ToolFailure {
  tool: string;
  reason: string | null;
}

function firstLine(text: string, last = false): string {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  return (last ? lines.at(-1) : lines[0]) ?? "";
}

function oneLine(text: string): string {
  const line = redactText(text).replace(/\s+/gu, " ").trim();
  return line.length > TOOL_FAILURE_REASON_LIMIT ? `${line.slice(0, TOOL_FAILURE_REASON_LIMIT).trimEnd()}…` : line;
}

/** The text a provider put in a failed step: an `error`, a `result`, or the content a tool returned. */
function failureText(item: ThreadItem): string {
  for (const key of ["error", "failure", "result"] as const) {
    const value = item[key];
    if (isString(value) && value.trim()) return firstLine(value);
    if (isRecord(value)) {
      const message = getString(value, "message") ?? getString(value, "error") ?? getString(value, "text");
      if (message?.trim()) return firstLine(message);
    }
  }
  const contentItems = item.contentItems;
  if (Array.isArray(contentItems)) {
    const text = contentItems
      .filter(isRecord)
      .map((content) => getString(content, "text") ?? "")
      .find((value) => value.trim());
    if (text) return firstLine(text);
  }
  // A shell step has no error text; the last line of its output is usually the failure.
  const output = getString(item, "aggregatedOutput");
  const exitCode = item.exitCode;
  const code = typeof exitCode === "number" ? `exit code ${exitCode}` : "";
  return [code, output ? firstLine(output, true) : ""].filter(Boolean).join(": ");
}

/**
 * What a completed tool step that failed was, or null when the step did not fail. A provider names
 * the failure differently: Codex puts an `error` on an MCP call and `success: false` on a dynamic one,
 * Claude marks a result `is_error`, and an ACP agent sets the status. A declined step is the user's
 * own choice, so it is not a failure. Both fields are redacted and cut: they reach the log and the
 * activity line, and a tool quotes what it was given.
 */
export function toolFailure(item: ThreadItem): ToolFailure | null {
  if (!isToolItem(item)) return null;
  const dynamicFailed = item.type === "dynamicToolCall" && item.success === false;
  if (getString(item, "status") !== "failed" && !dynamicFailed) return null;
  const server = getString(item, "server") ?? getString(item, "namespace");
  const named = getString(item, "tool") ?? getString(item, "name") ?? getString(item, "title");
  const claude = named ? /^mcp__(.+?)__(.+)$/u.exec(named) : null;
  const tool =
    item.type === "commandExecution"
      ? "command"
      : item.type === "fileChange"
        ? "file change"
        : claude?.[1] && claude[2]
          ? `${claude[1]}.${claude[2]}`
          : server && named
            ? `${server}.${named}`
            : (named ?? item.type);
  return { tool: oneLine(tool), reason: oneLine(failureText(item)) || null };
}

export function toolProgressText(item: ThreadItem, completed: boolean): string | null {
  if (!isToolItem(item)) return null;
  const failure = completed ? toolFailure(item) : null;
  if (failure) {
    return failure.reason
      ? sourceText("status.agent.toolFailed", { tool: failure.tool, reason: failure.reason })
      : sourceText("status.agent.toolFailedNoReason", { tool: failure.tool });
  }

  const descriptor = [
    item.type,
    getString(item, "name"),
    getString(item, "title"),
    getString(item, "tool"),
    bridgedTool(item)?.name,
  ]
    .filter(isString)
    .join(" ")
    .toLowerCase();
  // Before the generic words below, because a driver tool such as `get_window_state` matches them.
  // The completed text is what the user reads while the model decides the next action, so a long
  // wait after it is the model, not the driver.
  if (getString(item, "server") === COMPUTER_USE_MCP_SERVER_NAME || descriptor.includes(COMPUTER_USE_MCP_SERVER_NAME)) {
    return sourceText(completed ? "status.computerUse.progressDeciding" : "status.computerUse.progressActing");
  }
  // OpenBot's own memory and skill tools, before the generic words too. A memory search reports what
  // it found itself, while it runs, so its end adds no line.
  const openBot = openBotTool(item);
  if (openBot === "search_memories" || openBot === "list_memories") {
    return completed ? null : sourceText("status.agent.memoriesSearching");
  }
  if (openBot === "remember" || openBot === "forget_memory" || openBot === "set_memory_inclusion") {
    return completed ? TOOL_RESULT_PROGRESS : sourceText("status.agent.memoriesUpdating");
  }
  if (openBot === "dashboard") return completed ? TOOL_RESULT_PROGRESS : sourceText("status.agent.dashboardUpdating");
  if (openBot === "read_local_skill") return completed ? TOOL_RESULT_PROGRESS : sourceText("status.agent.skillReading");
  const skill = getString(item, "name") === "Skill" ? getString(item, "skill") : null;
  if (skill) return completed ? TOOL_RESULT_PROGRESS : sourceText("status.agent.skillUsing", { name: skill });
  if (descriptor.includes("capture_screen")) {
    return sourceText(completed ? "status.agent.screenCaptureReviewing" : "status.agent.screenCaptureProgress");
  }
  if (/(search|browser|fetch|navigate|open_url|web)/u.test(descriptor)) {
    return completed ? "Reviewing the sources and information I found…" : "Searching for current information…";
  }
  if (/(read|find|list|get|inspect|snapshot)/u.test(descriptor)) {
    return completed ? "Reviewing the information I gathered…" : "Gathering the relevant information…";
  }
  if (/(test|check|lint|build|verify)/u.test(descriptor)) {
    return completed ? "Reviewing the verification results…" : "Checking the work…";
  }
  if (/(write|edit|patch|create|update|delete|move|filechange)/u.test(descriptor)) {
    return completed ? "Reviewing the changes I made…" : "Making the requested changes…";
  }
  if (/(agent|delegate|message|send)/u.test(descriptor)) {
    return completed ? "Reviewing the other agent’s response…" : "Coordinating with another agent…";
  }
  return completed ? TOOL_RESULT_PROGRESS : "Working through the next tool-assisted step…";
}

/** The provider account after the first that an agent runs on, or null for the provider's own sign-in. */
export function agentProviderAccount(agent: { providerAccountId?: string | undefined }): string | null {
  const accountId = agent.providerAccountId;
  return accountId && accountId !== DEFAULT_PROVIDER_ACCOUNT_ID ? accountId : null;
}

export function providerForAgent(agent: { provider: AgentProvider }): AgentProvider {
  return agent.provider;
}

export function providerLabel(provider: AgentProvider): string {
  return agentProviderName(provider);
}
