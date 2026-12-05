import { win32 } from "node:path";
import { type PromptResponse, RequestError } from "@agentclientprotocol/sdk";
import { sourceText } from "@openbot/i18n/source";
import { isRecord } from "./protocol";

interface AcpTaskTurns {
  readonly startsTask: (toolCallId: string, input: unknown) => boolean;
  readonly toolCallKey: (toolCallId: string) => string;
}

/**
 * What one ACP agent does differently from the protocol. `AcpAgentClient` reads each hook at the
 * place that the agent's behavior changes; an absent hook is the protocol's own behavior. Add a hook
 * only for an observed agent version, and name that version where the hook is set.
 */
export interface AcpFlavor {
  /** The `clientInfo` that `initialize` sends. Absent: `OPENBOT_ACP_CLIENT_INFO`. */
  clientInfo?: { name: string; title: string; version: string };
  /**
   * Whether an error names this missing session. `null` gives the decision to the protocol's
   * `-32002` rule. Another error code or another session must never replace a provider session.
   */
  sessionNotFound?(error: RequestError, sessionId: string): boolean | null;
  /** Whether `-32000` on session open means the provider lost sign-in. */
  authRequiredSignsOut?: boolean;
  /**
   * The message of a failed turn, from the redacted failure text. `redact` masks more text, `log`
   * writes a diagnostic that it redacts first, and `model` is the session's model.
   */
  turnFailure?(
    error: unknown,
    detail: string,
    redact: (text: string) => string,
    log: (text: string) => void,
    model: string | null,
  ): string;
  /** The message of a turn that ended with no answer text. Absent: such a turn succeeds. */
  emptyAnswerFailure?(reasoned: boolean): string;
  /** An error text that means the model ended its turn without a response. */
  emptyAnswerError?: RegExp;
  /**
   * What to do when `session/load` or `session/resume` fails: wait once for a process that still
   * starts, or list the sessions to find out whether this one exists. `null` reports the failure.
   */
  restoreFailure?(error: unknown, method: "load" | "resume"): "wait-for-start" | "list-sessions" | null;
  /** Whether a prompt error means the session changed on disk and should be reopened once. */
  staleSession?(error: unknown): boolean;
  /** A failed model refresh keeps the last list that the agent gave. */
  keepModelsOnRefreshFailure?: true;
  /** Whether `session/set_model` failed only to persist the default to disk, leaving the session model set. */
  modelSetUnsaved?(error: RequestError): boolean;
  /** An agent that sends a failed prompt as answer text and ends the turn as a success. */
  sdkHarness?: {
    /** The session whose prompt failed, from a stderr line. */
    failedSession(stderrLine: string): string | undefined;
    /** The start of an answer that is the failure text, when no stderr line came. */
    answerIsFailure: RegExp;
    /** The message of a turn that failed in this way, from the failure text. */
    turnFailure(text: string): string;
    /** The message of an answer chunk that reports an exhausted quota, or `null`. */
    quota(text: string): string | null;
  };
  /** A stop finishes the turn locally, and the next prompt opens the session again first. */
  cancelLocallyThenResume?: true;
  /** Agent `_meta` capability flag indicating mid-turn steering via a second `session/prompt`. */
  steerByPromptCapability?: string;
  /** A turn that does not complete marks its open tool calls as stopped. */
  interruptToolsOnStop?: true;
  /** Answer text is shown at once, not only when `session/prompt` answers. */
  streamAnswerBeforePromptReturns?: true;
  /**
   * `session/prompt` stays open with no update while background tasks run, so a silent turn is not
   * stalled and OpenBot does not end it (`ACP_TURN_STALL_MS`).
   */
  promptOpenForBackgroundTasks?: true;
  /** Agent may run background turns that are not streamed immediately. */
  unsentBackgroundTurns?: true;
  /** Background task tool call matching for Kimi. */
  unsentTaskTurns?: AcpTaskTurns;
  /** Separate `agent_message_chunk` message IDs with a blank line. */
  messagePerId?: true;
  /** Flavor-specific turn stall limit in milliseconds. */
  turnStallMs?: number;
  /** Tool names that spawn subagents. */
  subagentTools?: readonly string[];
  /**
   * The agent keeps one MCP server of each name for a directory, and a session that opens there
   * replaces the server that the others in it use. Their OpenBot servers then share one token.
   */
  mcpServersPerDirectory?: true;
  /** Maximum duration in milliseconds for an MCP dynamic tool call before the agent times it out. */
  mcpToolCallLimitMs?: number;
  /** MCP servers are fixed at session creation and cannot update on resume. */
  mcpToolsFixedAtStart?: true;
  /** OpenBot compacts by replacing the session, for an agent that reports `usage_update` and has no compact request. */
  contextCompaction?: "handoff";
  /** The agent compacts its own context automatically. */
  compactsItself?: true;
  /** Tool permission titles carry the bare tool name (Kimi CLI 1.x). */
  toolNameInTitle?: true;
  /** Identifies the logical run of a prompt response so steered replies share usage attribution. */
  promptRun?(response: PromptResponse): string | undefined;
}

/** The protocol's own behavior: Grok and Cline. */
export const DEFAULT_ACP_FLAVOR: AcpFlavor = {};

/**
 * Cursor puts the missing session in `data.message` and reports only "Invalid params" in `message`.
 * Other invalid parameters must not cause a provider session to be replaced.
 */
export const CURSOR_ACP_FLAVOR: AcpFlavor = {
  sessionNotFound: (error, sessionId) =>
    error.code === -32602 ? isRecord(error.data) && error.data.message === `Session "${sessionId}" not found` : null,
};

function kimiStaleSession(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    error.code === -32600 &&
    isRecord(error.data) &&
    error.data.code === "session.stale"
  );
}

const KIMI_CODE_TOOL_CALL_TURN = /^\d+:/u;

const KIMI_TASK_TURNS: AcpTaskTurns = {
  startsTask: (toolCallId, input) =>
    KIMI_CODE_TOOL_CALL_TURN.test(toolCallId) &&
    isRecord(input) &&
    (input.run_in_background === true || typeof input.task_id === "string"),
  toolCallKey: (toolCallId) => toolCallId.replace(KIMI_CODE_TOOL_CALL_TURN, ""),
};

export const KIMI_ACP_FLAVOR: AcpFlavor = {
  sessionNotFound: (error) =>
    error.code === -32602 ? isRecord(error.data) && error.data.session_id === "Session not found" : null,
  modelSetUnsaved: (error) =>
    error.code === -32603 &&
    isRecord(error.data) &&
    typeof error.data.details === "string" &&
    error.data.details.includes("config.toml"),
  subagentTools: ["Agent"],
  authRequiredSignsOut: true,
  emptyAnswerFailure: () => sourceText("error.provider.tryAgain"),
  mcpToolsFixedAtStart: true,
  turnStallMs: 12 * 60_000,
  staleSession: kimiStaleSession,
  unsentBackgroundTurns: true,
  unsentTaskTurns: KIMI_TASK_TURNS,
  messagePerId: true,
};

export const KIMI_CLI_ACP_FLAVOR: AcpFlavor = { ...KIMI_ACP_FLAVOR, toolNameInTitle: true };

export const DEVIN_ACP_FLAVOR: AcpFlavor = {
  sessionNotFound: (error) =>
    error.code === -32016 ? isRecord(error.data) && error.data["cognition.ai/errorKind"] === "session_not_found" : null,
  steerByPromptCapability: "cognition.ai/midTurnPrompts",
  mcpToolCallLimitMs: 120_000,
  compactsItself: true,
  emptyAnswerError: /\bThe model ended its turn without a response\b/u,
  promptRun: (response) => {
    const run = isRecord(response._meta) ? response._meta["cognition.ai/userMessageId"] : undefined;
    return typeof run === "string" ? run : undefined;
  },
};

/**
 * omp 18.8.4 wraps its exact missing-ID error in an internal error (#1690). Other internal failures,
 * including an error for another session, are not lifecycle signals.
 */
function ompSessionNotFound(error: RequestError, sessionId: string): boolean | null {
  return error.code === -32603
    ? isRecord(error.data) && error.data.details === `Unsupported ACP session: ${sessionId}`
    : null;
}

/** Oh My Pi (`omp acp`). Its rules are here when they do not apply to every custom agent. */
const OMP_ACP_FLAVOR: AcpFlavor = { sessionNotFound: ompSessionNotFound };

/**
 * A custom agent without a flavor of its own. It keeps omp's rule: the rule needs the exact session
 * ID, and an agent can reuse omp's error text.
 */
const CUSTOM_ACP_FLAVOR: AcpFlavor = { sessionNotFound: ompSessionNotFound };

const CUSTOM_AGENT_FLAVORS: Readonly<Partial<Record<string, AcpFlavor>>> = {
  omp: OMP_ACP_FLAVOR,
  kimi: {
    ...CUSTOM_ACP_FLAVOR,
    mcpToolsFixedAtStart: true,
    staleSession: kimiStaleSession,
    unsentBackgroundTurns: true,
    unsentTaskTurns: KIMI_TASK_TURNS,
    messagePerId: true,
  },
  devin: { ...CUSTOM_ACP_FLAVOR, compactsItself: true },
};

/**
 * The flavor of a custom agent, from the exact name of its command: `omp`, `/usr/local/bin/omp`
 * and `C:\bin\omp.exe` are Oh My Pi, `omp-dev` is not. A name in the middle of another name never
 * selects a flavor, because a wrong flavor can replace a session.
 */
export function customAgentFlavor(command: string): AcpFlavor {
  const name = win32
    .basename(command)
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat)$/u, "");
  return CUSTOM_AGENT_FLAVORS[name] ?? CUSTOM_ACP_FLAVOR;
}

const FAILURE_DETAIL_LIMIT = 200;

/** The provider's text after a failure kind. The renderer shows its generic sentence for text over 400 characters. */
export function shownFailureDetail(text: string): string {
  const characters = Array.from(text);
  return characters.length > FAILURE_DETAIL_LIMIT
    ? `${characters.slice(0, FAILURE_DETAIL_LIMIT - 1).join("")}…`
    : characters.join("");
}
