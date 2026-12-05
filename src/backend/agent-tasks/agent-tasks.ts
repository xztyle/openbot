import { createHash } from "node:crypto";
import { agentProviderDescriptor } from "@openbot/contracts/agent-providers";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_TASK_QUEUED_PREVIEW,
  type AgentEvent,
  type AgentSummary,
  type AgentTask,
  type AgentTaskHold,
  type AgentTasksSnapshot,
  agentTaskLimit,
  type ConversationSnapshot,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Semaphore } from "effect";
import { z } from "zod";
import type { ConversationRuntime } from "../agent/conversation-runtime";
import { TASK_REPORT_CUT_MARK, type TaskReportState } from "../agent/delivery-content";
import type { TaskLanes } from "../agent/drain-scheduler";
import { type OpenBotToolResponse, openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import type { MailboxStore, TaskWork } from "../mailbox-store";
import type { DynamicToolCallParams } from "../protocol";
import type { AgentTaskOrigin, AgentTaskRecord, AgentTaskStore } from "./agent-task-store";

const logger = createOpenBotLogger("agent-tasks");

/** The most unfinished tasks that an agent can have when it starts or messages one itself. The user can have up to `INPUT_LIMITS.agentTasks`. */
const AGENT_STARTED_UNFINISHED_TASKS = 8;

export const START_TASK_TOOL = "start_task";
export const MESSAGE_TASK_TOOL = "message_task";
export const CLOSE_TASK_TOOL = "close_task";

const TASK_TOOLS: ReadonlySet<string> = new Set([START_TASK_TOOL, MESSAGE_TASK_TOOL, CLOSE_TASK_TOOL]);

const TASK_REPORT_ANSWER_LIMIT = 6000;
const TASK_REPORT_ERROR_LIMIT = 500;
const TASK_REPORT_RUNNING_LIMIT = 8;

export const startTaskToolSchema = z.strictObject({
  title: z.string().trim().min(1).max(INPUT_LIMITS.agentTaskTitle),
  brief: z.string().trim().min(1).max(INPUT_LIMITS.messageText),
});

const taskIdSchema = z.string().trim().min(1).max(INPUT_LIMITS.identifier);

export const messageTaskToolSchema = z.strictObject({
  taskId: taskIdSchema,
  text: z.string().trim().min(1).max(INPUT_LIMITS.messageText),
});

export const closeTaskToolSchema = z.strictObject({
  taskId: taskIdSchema,
});

type TurnCompletedEvent = Extract<AgentEvent, { type: "turn-completed" }>;

export interface AgentTasksHooks {
  emit(event: AgentEvent): void;
  /** The agent, for its provider and its task limit. */
  agent(agentId: string): AgentSummary | undefined;
  /** The task limit of an agent that has no limit of its own on this host. */
  defaultTaskLimit(): number;
  /** Why the drain holds the next message of this task, as the drain names it, or null. Read late. */
  hold(agentId: string, taskId: string): string | null;
  /** A message is queued in a task: the queue and the drain take it. */
  queued(agentId: string): void;
  /** Whether a turn is currently recorded as active on this thread in storage. */
  turnActive(agentId: string, threadId: string): boolean;
  /** Idle finished tasks were closed to keep a free slot when the agent started a new task. */
  archived(agentId: string, tasks: readonly AgentTaskRecord[]): Effect.Effect<void>;
  /** Final answer text of a completed turn in a task thread, or null when none exists. */
  turnAnswer(agentId: string, threadId: string, turnId: string): string | null;
  /** Stops and closes one task, as initiated by the agent's `close_task` tool. */
  closeTask(agentId: string, taskId: string): Effect.Effect<void, unknown>;
  /** Runs background task-report delivery on the service's scope. */
  fork(work: Effect.Effect<void>): void;
}

/** Where a task tool was called, as the tool router knows it. */
export interface AgentTaskCaller {
  agentId: string;
  /** A channel, messaging or task turn: only the agent's own chat starts or controls a task. */
  inExecutionThread: boolean;
  requesterIds: readonly string[];
}

export interface AgentTasksOptions {
  store: AgentTaskStore;
  mailbox: MailboxStore;
  conversation: ConversationRuntime;
  hooks: AgentTasksHooks;
}

/**
 * Owns the tasks of each agent: conversations with their own thread and provider session that run
 * beside the agent's own chat. It gives the drain one lane per open task, keeps the events of task
 * threads out of the agent's own chat, reports finished agent-started tasks back to the parent
 * chat, and builds the task list that the Tasks tab of the side panel shows.
 *
 * It never imports the agent service facade.
 */
export class AgentTasks implements TaskLanes {
  readonly #store: AgentTaskStore;
  readonly #mailbox: MailboxStore;
  readonly #conversation: ConversationRuntime;
  readonly #hooks: AgentTasksHooks;
  /** The last progress line of each running task turn, by task id. */
  readonly #progress = new Map<string, string>();
  /** The last turn of each task that a Stop asked to end, by task id. */
  readonly #stoppedTurns = new Map<string, string>();
  /** The last turn of each task that the user explicitly stopped, by task id. */
  readonly #userStops = new Map<string, string>();
  /** In-flight task report deliveries, by task id. */
  readonly #pendingReports = new Map<string, number>();
  readonly #starts = Semaphore.makeUnsafe(1);

  constructor(options: AgentTasksOptions) {
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#conversation = options.conversation;
    this.#hooks = options.hooks;
  }

  threadId(taskId: string): string | null {
    const task = this.#store.task(taskId);
    return task && task.closedAt === null ? task.threadId : null;
  }

  /** Whether a task report is currently being queued for this task. */
  reporting(taskId: string): boolean {
    return this.#pendingReports.has(taskId);
  }

  /** The title of a task, open or closed, or null when it is gone. */
  title(taskId: string): string | null {
    return this.#store.task(taskId)?.title ?? null;
  }

  openTaskIds(agentId: string): readonly string[] {
    return this.#store.openTaskIds(agentId);
  }

  limit(agentId: string): number {
    const agent = this.#hooks.agent(agentId);
    return agent ? agentTaskLimit(agent, this.#hooks.defaultTaskLimit()) : 1;
  }

  /** Whether the agent's provider runs one turn at a time, across its own chat and its tasks. */
  oneTurnAtATime(agentId: string): boolean {
    const agent = this.#hooks.agent(agentId);
    return agent !== undefined && !agentProviderDescriptor(agent.provider).concurrentTurns;
  }

  /** The error of a task turn, redacted by the caller. The panel shows it until the next turn starts. */
  failed(taskId: string, message: string): void {
    const task = this.#store.task(taskId);
    if (!task) return;
    this.#store.setError(taskId, message.slice(0, INPUT_LIMITS.agentTaskError));
    this.changed(task.agentId);
  }

  /** Report state for an agent-started task, used to frame its report in the parent chat. */
  taskReport(taskId: string): TaskReportState | null {
    const task = this.#store.task(taskId);
    if (!task || !isStartedTask(task)) return null;
    const stillRunning = this.#store
      .openTaskIds(task.agentId)
      .flatMap((otherId) => this.#store.task(otherId) ?? [])
      .filter((other) => other.taskId !== task.taskId && isStartedTask(other) && !this.#finished(other))
      .slice(0, TASK_REPORT_RUNNING_LIMIT)
      .map((other) => ({ taskId: other.taskId, title: other.title }));
    const outcome = task.outcome === "interrupted" && this.#userStops.has(task.taskId) ? "stopped" : task.outcome;
    return { taskId: task.taskId, title: task.title, outcome, closed: task.closedAt !== null, stillRunning };
  }

  snapshot(agentId: string): AgentTasksSnapshot {
    const tasks = this.#store.list(agentId);
    const work = tasks.some((task) => task.closedAt === null) ? this.#mailbox.taskWork(agentId) : new Map();
    return {
      agentId,
      tasks: tasks.map((task) => this.#publicTask(task, work)),
      limit: this.limit(agentId),
    };
  }

  /** The task's conversation. Its thread loads here, also for a task that no turn has used since boot. */
  read(agentId: string, taskId: string): ConversationSnapshot {
    const task = this.#store.task(taskId);
    if (!task || task.agentId !== agentId) throw new Error(sourceText("error.backend.taskNotFound"));
    this.#conversation.registerTaskThread(agentId, task.threadId);
    return this.#conversation.ensureSnapshot(agentId, task.threadId);
  }

  /** The open task of this agent, ready for a message. */
  requireOpen(agentId: string, taskId: string): AgentTaskRecord {
    const task = this.#store.task(taskId);
    if (!task || task.agentId !== agentId) throw new Error(sourceText("error.backend.taskNotFound"));
    if (task.closedAt !== null) throw new Error(sourceText("error.backend.taskClosed"));
    this.#conversation.registerTaskThread(agentId, task.threadId);
    return task;
  }

  /** A task of this agent, open or closed. */
  require(agentId: string, taskId: string): AgentTaskRecord {
    const task = this.#store.task(taskId);
    if (!task || task.agentId !== agentId) throw new Error(sourceText("error.backend.taskNotFound"));
    return task;
  }

  /** The title is the first line of the message that starts the task. */
  create(agentId: string, text: string, origin: AgentTaskOrigin): AgentTaskRecord {
    const title = taskTitle(text);
    if (!title) throw new Error(sourceText("error.backend.taskTitleRequired"));
    this.#requireRoom(agentId);
    const task = this.#store.create({ agentId, origin, title });
    this.#conversation.registerTaskThread(agentId, task.threadId);
    return task;
  }

  /** The task list holds `INPUT_LIMITS.agentTasks` tasks, open ones first, so more open tasks could not be seen or stopped. */
  #requireRoom(agentId: string): void {
    if (this.#store.openTaskIds(agentId).length >= INPUT_LIMITS.agentTasks)
      throw new Error(sourceText("error.backend.taskOpenLimitReached", { count: INPUT_LIMITS.agentTasks }));
  }

  /** Removes a new task that took no message, because the move into it was refused. */
  discard(task: AgentTaskRecord): void {
    this.#conversation.forgetExecutionThread(task.threadId);
    this.#store.discard(task.taskId);
  }

  /** The task as the task list shows it. */
  publicTask(task: AgentTaskRecord): AgentTask {
    return this.#publicTask(task, task.closedAt === null ? this.#mailbox.taskWork(task.agentId) : new Map());
  }

  close(task: AgentTaskRecord): void {
    this.#closeQuietly(task);
    this.changed(task.agentId);
  }

  #closeQuietly(task: AgentTaskRecord): void {
    this.#store.close(task.taskId);
    this.#progress.delete(task.taskId);
    this.#stoppedTurns.delete(task.taskId);
    this.#userStops.delete(task.taskId);
  }

  reopen(task: AgentTaskRecord): void {
    if (task.closedAt !== null) this.#requireRoom(task.agentId);
    this.#store.reopen(task.taskId);
    this.#conversation.registerTaskThread(task.agentId, task.threadId);
    this.changed(task.agentId);
  }

  /** The turn that a Stop asked to end: a message sent to the task does not steer into it. */
  markStopped(taskId: string, turnId: string, byUser = true): void {
    this.#stoppedTurns.set(taskId, turnId);
    if (byUser) this.#userStops.set(taskId, turnId);
    else this.#userStops.delete(taskId);
  }

  stoppedTurn(taskId: string): string | null {
    return this.#stoppedTurns.get(taskId) ?? null;
  }

  /** The agent id and thread id of every task, for boot recovery. */
  executionThreads(): Array<{ id: string; threadId: string }> {
    return this.#store.executionThreads();
  }

  /** The thread of the task that a delivery runs in, or null for the agent's own chat. */
  threadForDelivery(deliveryId: string): string | null {
    const taskId = this.#mailbox.taskIdForDelivery(deliveryId);
    return taskId ? this.threadId(taskId) : null;
  }

  taskForThread(threadId: string): string | null {
    return this.#store.taskForThread(threadId)?.taskId ?? null;
  }

  /** The task threads of this agent. The caller releases their provider sessions before `deleteForAgent`. */
  threadIdsForAgent(agentId: string): string[] {
    return this.#store.threadIdsForAgent(agentId);
  }

  deleteForAgent(agentId: string): void {
    for (const taskId of this.#store.taskIdsForAgent(agentId)) {
      this.#progress.delete(taskId);
      this.#stoppedTurns.delete(taskId);
      this.#userStops.delete(taskId);
    }
    this.#store.deleteForAgent(agentId);
  }

  dispose(): void {
    this.#progress.clear();
    this.#stoppedTurns.clear();
    this.#userStops.clear();
    this.#pendingReports.clear();
  }

  /**
   * Answers `start_task`, `message_task`, and `close_task`; null for every other tool.
   */
  readonly handleTool = Effect.fn("AgentTasks.handleTool")(function* (
    this: AgentTasks,
    params: DynamicToolCallParams,
    caller: AgentTaskCaller,
  ): Effect.fn.Return<OpenBotToolResponse | null> {
    if (!TASK_TOOLS.has(params.tool)) return null;
    if (params.tool === MESSAGE_TASK_TOOL) {
      const parsed = messageTaskToolSchema.safeParse(params.arguments);
      if (!parsed.success) return openBotToolFailure(sourceText("error.backend.taskToolInvalid"));
      if (caller.inExecutionThread) return openBotToolFailure(sourceText("error.backend.taskOwnChatOnly"));
      return yield* this.#starts.withPermit(this.#message(params, caller, parsed.data));
    }
    if (params.tool === CLOSE_TASK_TOOL) {
      const parsed = closeTaskToolSchema.safeParse(params.arguments);
      if (!parsed.success) return openBotToolFailure(sourceText("error.backend.taskToolInvalid"));
      if (caller.inExecutionThread) return openBotToolFailure(sourceText("error.backend.taskOwnChatOnly"));
      return yield* this.#close(caller, parsed.data.taskId);
    }
    const parsed = startTaskToolSchema.safeParse(params.arguments);
    if (!parsed.success) return openBotToolFailure(sourceText("error.backend.taskToolInvalid"));
    if (caller.inExecutionThread) return openBotToolFailure(sourceText("error.backend.taskOwnChatOnly"));
    return yield* this.#starts.withPermit(this.#start(params, caller, parsed.data));
  });

  #startedBy(agentId: string, taskId: string): AgentTaskRecord | null {
    const task = this.#store.task(taskId);
    return task && isStartedTask(task) && task.agentId === agentId ? task : null;
  }

  readonly #message = Effect.fn("AgentTasks.message")(function* (
    this: AgentTasks,
    params: DynamicToolCallParams,
    caller: AgentTaskCaller,
    input: z.infer<typeof messageTaskToolSchema>,
  ): Effect.fn.Return<OpenBotToolResponse> {
    const task = this.#startedBy(caller.agentId, input.taskId);
    if (!task) return openBotToolFailure(sourceText("error.backend.taskNotFound"));
    const idempotencyKey = `message-task:${createHash("sha256")
      .update(JSON.stringify([caller.agentId, params.turnId, params.callId]))
      .digest("hex")}`;
    if (this.#mailbox.deliveryForKey(idempotencyKey)) return messagedTaskResult(task, false);
    const running = task.closedAt === null && !this.#finished(task);
    if (!running && this.#unfinishedTasks(caller.agentId) >= AGENT_STARTED_UNFINISHED_TASKS)
      return openBotToolFailure(sourceText("error.backend.taskOpenLimit", { count: AGENT_STARTED_UNFINISHED_TASKS }));
    if (task.closedAt !== null) {
      if (this.#store.openTaskIds(caller.agentId).length >= INPUT_LIMITS.agentTasks)
        return openBotToolFailure(sourceText("error.backend.taskOpenLimitReached", { count: INPUT_LIMITS.agentTasks }));
      this.reopen(task);
    }
    const queued = yield* this.#mailbox
      .enqueue({
        sender: { kind: "agent", agentId: caller.agentId },
        requesterIds: caller.requesterIds,
        taskId: task.taskId,
        recipientAgentIds: [caller.agentId],
        text: input.text,
        replyToMessageId: null,
        idempotencyKey,
      })
      .pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not queue a message for a task.", { agentId: caller.agentId, error: failure.cause });
            return false;
          }),
        ),
      );
    if (!queued) return openBotToolFailure(sourceText("error.backend.taskStartFailed"));
    this.changed(caller.agentId);
    this.#hooks.queued(caller.agentId);
    return messagedTaskResult(task, running);
  });

  readonly #close = Effect.fn("AgentTasks.close")(function* (
    this: AgentTasks,
    caller: AgentTaskCaller,
    taskId: string,
  ): Effect.fn.Return<OpenBotToolResponse> {
    const task = this.#startedBy(caller.agentId, taskId);
    if (!task) return openBotToolFailure(sourceText("error.backend.taskNotFound"));
    if (task.closedAt === null) {
      const closed = yield* this.#hooks.closeTask(caller.agentId, task.taskId).pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not close a task for its agent.", { agentId: caller.agentId, error: failure });
            return false;
          }),
        ),
      );
      if (!closed) return openBotToolFailure(sourceText("error.backend.taskStillRunning"));
    }
    return openBotToolResult({ taskId: task.taskId, title: task.title, state: "closed" });
  });

  readonly #start = Effect.fn("AgentTasks.start")(function* (
    this: AgentTasks,
    params: DynamicToolCallParams,
    caller: AgentTaskCaller,
    input: z.infer<typeof startTaskToolSchema>,
  ): Effect.fn.Return<OpenBotToolResponse> {
    const idempotencyKey = `start-task:${createHash("sha256")
      .update(JSON.stringify([caller.agentId, params.turnId, params.callId]))
      .digest("hex")}`;
    const started = this.#mailbox.deliveryForKey(idempotencyKey);
    const startedTaskId = started ? this.#mailbox.taskIdForDelivery(started.delivery.id) : null;
    const startedTask = startedTaskId ? this.#store.task(startedTaskId) : null;
    if (startedTask) return this.#startedResult(startedTask);
    const open = this.#store.openTaskIds(caller.agentId).flatMap((taskId) => this.#store.task(taskId) ?? []);
    if (this.#unfinishedTasks(caller.agentId) >= AGENT_STARTED_UNFINISHED_TASKS)
      return openBotToolFailure(sourceText("error.backend.taskOpenLimit", { count: AGENT_STARTED_UNFINISHED_TASKS }));
    const archived = this.#archivedToKeepAFreePlace(open);
    if (open.length - archived.length >= INPUT_LIMITS.agentTasks)
      return openBotToolFailure(sourceText("error.backend.taskOpenLimitReached", { count: INPUT_LIMITS.agentTasks }));
    for (const task of archived) this.#closeQuietly(task);
    const task = this.create(caller.agentId, input.title, "agent");
    if (archived.length > 0) yield* this.#hooks.archived(caller.agentId, archived);
    const queued = yield* this.#mailbox
      .enqueue({
        sender: { kind: "agent", agentId: caller.agentId },
        requesterIds: caller.requesterIds,
        taskId: task.taskId,
        heldRequestIds: this.#mailbox.openTeammateRequestIds(caller.agentId, params.turnId),
        recipientAgentIds: [caller.agentId],
        text: input.brief,
        replyToMessageId: null,
        idempotencyKey,
      })
      .pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not queue the brief of a new task.", { agentId: caller.agentId, error: failure.cause });
            return false;
          }),
        ),
      );
    for (const archivedTask of archived) yield* this.releaseHeldRequests(archivedTask);
    if (!queued) {
      this.discard(task);
      if (archived.length > 0) this.changed(caller.agentId);
      return openBotToolFailure(sourceText("error.backend.taskStartFailed"));
    }
    this.changed(caller.agentId);
    this.#hooks.queued(caller.agentId);
    return this.#startedResult(task);
  });

  #archivedToKeepAFreePlace(open: readonly AgentTaskRecord[]): AgentTaskRecord[] {
    const openAfterStartWithAFreePlace = INPUT_LIMITS.agentTasks - 1;
    const placesToFree = open.length + 1 - openAfterStartWithAFreePlace;
    if (placesToFree <= 0) return [];
    const idleStartedTasks = open.filter(
      (task) =>
        isStartedTask(task) &&
        this.#finished(task) &&
        this.#mailbox.openRequestsHeldByTask(task.agentId, task.taskId).length === 0 &&
        !this.#mailbox.hasTaskUserMessage(task.taskId),
    );
    return idleStartedTasks.sort((left, right) => left.updatedAt.localeCompare(right.updatedAt)).slice(0, placesToFree);
  }

  #startedResult(task: AgentTaskRecord): OpenBotToolResponse {
    const waiting = [
      ...new Set(
        this.#mailbox
          .openRequestsHeldByTask(task.agentId, task.taskId)
          .flatMap((requestId) => this.#mailbox.requestSenderAgentId(requestId) ?? []),
      ),
    ].map((agentId) => this.#hooks.agent(agentId)?.name ?? agentId);
    return startedTaskResult(task, waiting);
  }

  /** Sends a closing task report when a closed/archived task still held teammate requests. */
  readonly releaseHeldRequests = Effect.fn("AgentTasks.releaseHeldRequests")(function* (
    this: AgentTasks,
    task: AgentTaskRecord,
  ): Effect.fn.Return<void> {
    const requestIds = this.#requestsLeft(task);
    if (requestIds.length === 0) return;
    const queued = yield* this.#mailbox
      .enqueue({
        sender: { kind: "agent", agentId: task.agentId },
        requesterIds: this.#mailbox.taskRequesterIds(task.taskId),
        senderTaskId: task.taskId,
        heldRequestIds: requestIds,
        recipientAgentIds: [task.agentId],
        text: task.title,
        replyToMessageId: null,
        expectsReply: false,
        idempotencyKey: `task-release:${createHash("sha256")
          .update(JSON.stringify([task.taskId, requestIds]))
          .digest("hex")}`,
      })
      .pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not queue the report of a closed task.", {
              agentId: task.agentId,
              error: failure.cause,
            });
            return false;
          }),
        ),
      );
    if (queued) this.#hooks.queued(task.agentId);
  });

  /** Releases teammate requests held by a task whose provider work was lost. */
  readonly releaseAfterLostWork = Effect.fn("AgentTasks.releaseAfterLostWork")(function* (
    this: AgentTasks,
    taskId: string,
  ): Effect.fn.Return<void> {
    const task = this.#store.task(taskId);
    if (
      !task ||
      task.closedAt !== null ||
      this.#mailbox.taskAwaitsTeammate(task.agentId, taskId) ||
      this.#requestsLeft(task).length === 0
    )
      return;
    this.#store.setOutcome(taskId, "interrupted");
    this.changed(task.agentId);
    yield* this.releaseHeldRequests(task);
  });

  #requestsLeft(task: AgentTaskRecord): string[] {
    return this.#mailbox.requestsLeftByTask(task.agentId, task.taskId).filter((requestId) => {
      const requesterId = this.#mailbox.requestSenderAgentId(requestId);
      return requesterId !== null && this.#hooks.agent(requesterId) !== undefined;
    });
  }

  changed(agentId: string): void {
    this.#hooks.emit({ type: "agent-tasks-changed", snapshot: this.snapshot(agentId) });
  }

  /**
   * Takes the events of task threads: they reach the task's panel, never the agent's own chat.
   * True when the event was taken. A prompt or an approval of a task turn passes. Its `threadId` is the
   * task's thread, so the task's panel shows it and the agent's chat leaves it out.
   */
  event(event: AgentEvent): boolean {
    switch (event.type) {
      case "conversation": {
        const task = this.#taskOf(event.snapshot.threadId);
        if (!task) return false;
        this.#hooks.emit({ type: "agent-task-conversation", taskId: task.taskId, snapshot: event.snapshot });
        return true;
      }
      case "conversation-delta": {
        const task = this.#taskOf(event.threadId);
        if (!task) return false;
        this.#hooks.emit({ ...event, type: "agent-task-conversation-delta", taskId: task.taskId });
        return true;
      }
      case "turn-progress": {
        const task = this.#taskOf(event.threadId);
        if (!task) return false;
        this.#progress.set(task.taskId, event.detail.slice(0, INPUT_LIMITS.agentTaskProgress));
        this.changed(task.agentId);
        return true;
      }
      case "turn-started": {
        const task = this.#taskOf(event.threadId);
        if (!task) return false;
        this.#progress.delete(task.taskId);
        if (this.#userStops.get(task.taskId) !== event.turnId) this.#userStops.delete(task.taskId);
        if (task.error !== null) this.#store.setError(task.taskId, null);
        this.#store.touch(task.taskId);
        this.changed(task.agentId);
        return true;
      }
      case "turn-completed": {
        const task = this.#taskOf(event.threadId);
        if (!task) return false;
        const announced = !event.quiet;
        const reports = announced && this.#reportsTurn(task, event);
        this.#progress.delete(task.taskId);
        this.#store.setOutcome(
          task.taskId,
          event.status === "completed" ? "completed" : event.status === "failed" ? "failed" : "interrupted",
        );
        this.changed(task.agentId);
        if (reports) this.#hooks.fork(this.#reportOnce(task, event));
        return true;
      }
      case "queue-changed":
        // A queued task message changes the task's state, and the drain's reason to hold it.
        if (this.#store.openTaskIds(event.snapshot.agentId).length > 0) this.changed(event.snapshot.agentId);
        return false;
      default:
        return false;
    }
  }

  #reportsTurn(task: AgentTaskRecord, event: TurnCompletedEvent): boolean {
    if (!isStartedTask(task) || task.closedAt !== null) return false;
    if (event.origin === "user" && this.#mailbox.openRequestsHeldByTask(task.agentId, task.taskId).length === 0)
      return false;
    if (this.#mailbox.taskAwaitsAgent(task.agentId, task.taskId)) return false;
    const stopped = this.#stoppedTurns.get(task.taskId) === event.turnId;
    return !stopped || this.#userStops.get(task.taskId) === event.turnId;
  }

  #reportOnce(task: AgentTaskRecord, event: TurnCompletedEvent): Effect.Effect<void> {
    this.#pendingReports.set(task.taskId, (this.#pendingReports.get(task.taskId) ?? 0) + 1);
    return this.#report(task, event).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const left = (this.#pendingReports.get(task.taskId) ?? 1) - 1;
          if (left > 0) this.#pendingReports.set(task.taskId, left);
          else this.#pendingReports.delete(task.taskId);
        }),
      ),
    );
  }

  readonly #report = Effect.fn("AgentTasks.report")(function* (
    this: AgentTasks,
    ended: AgentTaskRecord,
    event: TurnCompletedEvent,
  ): Effect.fn.Return<void> {
    const task = this.#store.task(ended.taskId) ?? ended;
    const text = taskReportText(task, event.status, this.#hooks.turnAnswer(task.agentId, task.threadId, event.turnId));
    const queued = yield* this.#mailbox
      .enqueue({
        sender: { kind: "agent", agentId: task.agentId },
        requesterIds: this.#mailbox.taskRequesterIds(task.taskId),
        senderTaskId: task.taskId,
        heldRequestIds: this.#mailbox.openRequestsHeldByTask(task.agentId, task.taskId),
        recipientAgentIds: [task.agentId],
        text,
        replyToMessageId: null,
        expectsReply: false,
        idempotencyKey: `task-report:${event.turnId}`,
      })
      .pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not queue a task report.", { agentId: task.agentId, error: failure.cause });
            return false;
          }),
        ),
      );
    if (queued) this.#hooks.queued(task.agentId);
  });

  #unfinishedTasks(agentId: string): number {
    return this.#store
      .openTaskIds(agentId)
      .flatMap((taskId) => this.#store.task(taskId) ?? [])
      .filter((task) => !this.#finished(task)).length;
  }

  #finished(task: AgentTaskRecord): boolean {
    return (
      !this.#conversation.loadedExecutionSnapshot(task.threadId)?.activeTurnId &&
      !this.#hooks.turnActive(task.agentId, task.threadId) &&
      !this.#mailbox.taskBusy(task.agentId, task.taskId)
    );
  }

  #taskOf(threadId: string | null): AgentTaskRecord | null {
    if (!threadId || !this.#conversation.isTaskThread(threadId)) return null;
    return this.#store.taskForThread(threadId);
  }

  #publicTask(task: AgentTaskRecord, work: ReadonlyMap<string, TaskWork>): AgentTask {
    const snapshot = this.#conversation.loadedExecutionSnapshot(task.threadId);
    const taskWork = task.closedAt === null ? work.get(task.taskId) : undefined;
    const activeTurnId = task.closedAt === null ? (snapshot?.activeTurnId ?? null) : null;
    const queuedMessages = (taskWork?.queuedMessages ?? []).map((message) => ({
      deliveryId: message.deliveryId,
      text: message.text.slice(0, AGENT_TASK_QUEUED_PREVIEW),
      createdAt: message.createdAt,
    }));
    const running = activeTurnId !== null || taskWork?.active === true;
    const state =
      task.closedAt !== null ? "closed" : running ? "running" : queuedMessages.length > 0 ? "queued" : "idle";
    const hold = state === "queued" ? publicHold(this.#hooks.hold(task.agentId, task.taskId)) : null;
    return {
      id: task.taskId,
      agentId: task.agentId,
      threadId: task.threadId,
      origin: task.origin,
      title: task.title,
      state,
      outcome: task.outcome,
      hold,
      activeTurnId,
      progress: activeTurnId ? (this.#progress.get(task.taskId) ?? null) : null,
      error: task.outcome === "failed" ? task.error : null,
      queuedMessages,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      closedAt: task.closedAt,
    };
  }
}

function startedTaskResult(task: AgentTaskRecord, waiting: readonly string[]): OpenBotToolResponse {
  const note =
    "The task runs in its own conversation beside this chat, and the user can follow it in its tab. When its turn ends, OpenBot sends its final answer to your main chat as a task report. Start the other independent tasks now, do the quick parts yourself, tell the user in one sentence what runs, and end your turn. Do not wait for the task or read it to check progress.";
  return openBotToolResult({
    taskId: task.taskId,
    title: task.title,
    note:
      waiting.length === 0
        ? note
        : `${note} ${waiting.join(", ")} still wait for the result of their request: OpenBot sends them your answer to the task report as your reply. Do not send them a status or a result now.`,
  });
}

function messagedTaskResult(task: AgentTaskRecord, running: boolean): OpenBotToolResponse {
  return openBotToolResult({
    taskId: task.taskId,
    title: task.title,
    state: running ? "queued after the current turn of the task" : "sent",
    note: "The task answers in its own conversation, and OpenBot sends that answer to your main chat as a task report. Continue with other work or end your turn.",
  });
}

function isStartedTask(task: AgentTaskRecord): boolean {
  return task.origin === "agent";
}

function taskReportText(task: AgentTaskRecord, status: string, answer: string | null): string {
  const trimmed = answer?.trim();
  if (trimmed) return cutAnswer(trimmed);
  if (status === "failed" && task.error) return task.error.slice(0, TASK_REPORT_ERROR_LIMIT);
  return task.title;
}

function cutAnswer(answer: string): string {
  if (answer.length <= TASK_REPORT_ANSWER_LIMIT) return answer;
  return `${answer.slice(0, TASK_REPORT_ANSWER_LIMIT)}\n${TASK_REPORT_CUT_MARK}`;
}

/** The first line of the text, cut to the title limit. */
function taskTitle(text: string): string {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part.length > 0) ?? "";
  return line.length > INPUT_LIMITS.agentTaskTitle ? `${line.slice(0, INPUT_LIMITS.agentTaskTitle - 1)}…` : line;
}

/** The drain names more reasons than the user needs: the ones a task cannot change become "agent-busy". */
function publicHold(reason: string | null): AgentTaskHold | null {
  switch (reason) {
    case null:
      return null;
    case "task-limit":
      return "task-limit";
    case "agent-client-changing":
      return "agent-restarting";
    case "usage-limit":
      return "usage-limit";
    case "machine":
      return "server-busy";
    case "one-turn":
      return "one-turn";
    default:
      return "agent-busy";
  }
}
