import { createOpenBotLogger } from "@openbot/logging";
import type {
  DatabaseReadRequest,
  DatabaseReadRequestOf,
  DatabaseReadResultReply,
  DatabaseReadResults,
  DatabaseReadWorkerMessage,
  DatabaseReadWorkerReply,
} from "./database-read-protocol";

const logger = createOpenBotLogger("database-reader");

type DatabaseReadWorkerControlMessage = DatabaseReadWorkerMessage | { type: "cancel-flag"; flag: SharedArrayBuffer };

/** A worker thread as the reader uses it; `node:worker_threads` `Worker` is one. */
export interface DatabaseReadWorkerHandle {
  postMessage(message: DatabaseReadWorkerControlMessage): void;
  on(event: "message", listener: (message: DatabaseReadWorkerReply) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  terminate(): unknown;
  unref?(): void;
}

export interface DatabaseReaderOptions {
  /** Starts one worker. The app starts its bundled entry; a test or script starts the source. */
  spawn: () => DatabaseReadWorkerHandle;
  /** The most workers at a time: a long search on one leaves another for the reads of open chats. */
  workers?: number;
  /** How long a running read can execute before it is cancelled or its worker is replaced. */
  deadlineMs?: number;
  /** How long a read waits in the queue for an idle worker before it fails as busy. */
  queueLimitMs?: number;
  /** Backoff delays before retrying worker starts after repeated failures. */
  startRetryDelaysMs?: readonly number[];
  /** How long `close` waits for each worker to close its connection. */
  closeWaitMs?: number;
}

const DEFAULT_WORKERS = 2;
const DEFAULT_DEADLINE_MS = 15_000;
const DEFAULT_QUEUE_LIMIT_MS = 15_000;
const DEFAULT_CLOSE_WAIT_MS = 2_000;
const CANCEL_GRACE_MS = 2_000;
const LAST_JOB_ID = 0x7fff_ffff;
/** This many workers that fail within `FAILURE_WINDOW_MS` pause workers and retry with backoff. */
const FAILURE_LIMIT = 3;
const FAILURE_WINDOW_MS = 60_000;
const WORKER_START_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000];

interface QueuedRead {
  id: number;
  request: DatabaseReadRequest;
  accept: (reply: DatabaseReadResultReply) => void;
  reject: (error: Error) => void;
  queueTimer: NodeJS.Timeout;
}

interface ActiveRead {
  id: number;
  request: DatabaseReadRequest;
  accept: (reply: DatabaseReadResultReply) => void;
  reject: (error: Error) => void;
  deadline: NodeJS.Timeout;
  cancelled: boolean;
  cancelGrace: NodeJS.Timeout | null;
}

interface ReadWorker {
  handle: DatabaseReadWorkerHandle;
  cancelled: Int32Array;
  active: ActiveRead | null;
  retired: boolean;
}

/** Why a read did not come from a worker. The caller then reads on the main connection. */
export class DatabaseReaderUnavailable extends Error {}

/**
 * Owns the database read workers of the main process and sends each read to one of them.
 *
 * A read that a worker cannot answer is rejected, never answered from somewhere else: the caller
 * then makes the same read on the main connection, so a worker that fails, is slow or is missing
 * changes when a read runs, not what it returns. Each worker runs one read at a time while extra
 * reads wait in a queue with its own wait limit. Timed-out message searches cancel cooperatively
 * through a shared flag without killing the worker; repeated worker failures back off and retry
 * (30s / 2m / 10m) before staying on the main thread.
 *
 * `close` must run before the main connection closes (see `DatabaseReadWorkerMessage`). Knows
 * nothing about agents and never imports the facade.
 */
export class DatabaseReader {
  readonly #spawn: () => DatabaseReadWorkerHandle;
  readonly #size: number;
  readonly #deadlineMs: number;
  readonly #queueLimitMs: number;
  readonly #startRetryDelaysMs: readonly number[];
  readonly #closeWaitMs: number;
  readonly #workers: ReadWorker[] = [];
  readonly #queue: QueuedRead[] = [];
  readonly #failures: number[] = [];
  #nextId = 0;
  #answered = 0;
  #retryRound = 0;
  #nextStartAt = 0;
  #off = false;
  #closed = false;

  constructor(options: DatabaseReaderOptions) {
    this.#spawn = options.spawn;
    this.#size = Math.max(1, options.workers ?? DEFAULT_WORKERS);
    this.#deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    this.#queueLimitMs = options.queueLimitMs ?? DEFAULT_QUEUE_LIMIT_MS;
    this.#startRetryDelaysMs = options.startRetryDelaysMs ?? WORKER_START_RETRY_DELAYS_MS;
    this.#closeWaitMs = options.closeWaitMs ?? DEFAULT_CLOSE_WAIT_MS;
  }

  /** How many reads a worker answered, for diagnostics and checks. */
  get answered(): number {
    return this.#answered;
  }

  /** False after `close`, during start-retry backoff, or after all retries failed. */
  get available(): boolean {
    return !this.#off && !this.#closed && (this.#workers.length > 0 || Date.now() >= this.#nextStartAt);
  }

  /** A page of a chat, with the member's read state when `readStateFor` names one. */
  conversationPage(
    request: DatabaseReadRequestOf<"conversation-page">,
  ): Promise<DatabaseReadResults["conversation-page"]> {
    return this.#send(request, (reply) => (reply.kind === "conversation-page" ? reply.result : null));
  }

  /** A page with its read state, encoded as the body of a Team API response. */
  conversationPageResponse(
    request: DatabaseReadRequestOf<"conversation-page-response">,
  ): Promise<DatabaseReadResults["conversation-page-response"]> {
    return this.#send(request, (reply) => (reply.kind === "conversation-page-response" ? reply.result : null));
  }

  /** The read states of chats, by agent. */
  readStates(request: DatabaseReadRequestOf<"read-states">): Promise<DatabaseReadResults["read-states"]> {
    return this.#send(request, (reply) => (reply.kind === "read-states" ? reply.result : null));
  }

  searchMessages(request: DatabaseReadRequestOf<"search-messages">): Promise<DatabaseReadResults["search-messages"]> {
    return this.#send(request, (reply) => (reply.kind === "search-messages" ? reply.result : null));
  }

  searchFiles(request: DatabaseReadRequestOf<"search-files">): Promise<DatabaseReadResults["search-files"]> {
    return this.#send(request, (reply) => (reply.kind === "search-files" ? reply.result : null));
  }
  searchChannelMessages(
    request: DatabaseReadRequestOf<"search-channel-messages">,
  ): Promise<DatabaseReadResults["search-channel-messages"]> {
    return this.#send(request, (reply) => (reply.kind === "search-channel-messages" ? reply.result : null));
  }

  /** Sends one read; `pick` takes the result out of the reply of the same kind. */
  #send<T>(request: DatabaseReadRequest, pick: (reply: DatabaseReadResultReply) => T | null): Promise<T> {
    if (!this.available) return Promise.reject(new DatabaseReaderUnavailable("The database reader is off."));
    const id = this.#nextJobId();
    return new Promise<T>((resolve, reject) => {
      const accept = (reply: DatabaseReadResultReply) => {
        const result = pick(reply);
        if (result === null) reject(new Error(`A database read worker answered ${request.kind} with ${reply.kind}.`));
        else {
          this.#answered += 1;
          this.#retryRound = 0;
          this.#nextStartAt = 0;
          resolve(result);
        }
      };
      const queued: QueuedRead = {
        id,
        request,
        accept,
        reject,
        queueTimer: setTimeout(() => {
          const index = this.#queue.indexOf(queued);
          if (index === -1) return;
          this.#queue.splice(index, 1);
          reject(
            new DatabaseReaderUnavailable(
              `The database read queue is busy (${request.kind} waited longer than ${this.#queueLimitMs} ms).`,
            ),
          );
        }, this.#queueLimitMs),
      };
      queued.queueTimer.unref();
      this.#queue.push(queued);
      this.#drainQueue();
    });
  }

  /**
   * Closes every worker's connection and waits a short time for each, so that the main connection
   * closes last. Reads that still wait fail, and their callers read on the main connection.
   */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#rejectQueue("The database is closing.");
    for (const worker of this.#workers.splice(0)) {
      worker.retired = true;
      if (worker.active) Atomics.store(worker.cancelled, 0, worker.active.id);
      const closed = new Int32Array(new SharedArrayBuffer(4));
      try {
        worker.handle.postMessage({ type: "close", closed });
        // The worker answers between two reads. A read that runs longer than this keeps its connection
        // open; SQLite then keeps the log, and the next start checks the database as after a crash.
        if (Atomics.wait(closed, 0, 0, this.#closeWaitMs) === "timed-out")
          logger.warn("A database read worker did not close its connection in time.");
      } catch (error) {
        logger.warn("A database read worker did not close.", error instanceof Error ? error.message : String(error));
      }
      this.#rejectActive(worker, "The database is closing.");
      void worker.handle.terminate();
    }
  }

  #nextJobId(): number {
    this.#nextId = this.#nextId >= LAST_JOB_ID ? 1 : this.#nextId + 1;
    return this.#nextId;
  }

  #drainQueue(): void {
    while (this.#queue.length > 0 && this.available) {
      let worker = this.#workers.find((candidate) => !candidate.retired && candidate.active === null);
      if (!worker) {
        if (this.#workers.length >= this.#size) break;
        try {
          worker = this.#start();
        } catch (error) {
          const queued = this.#queue.shift();
          if (queued) {
            clearTimeout(queued.queueTimer);
            queued.reject(new DatabaseReaderUnavailable("A database read worker did not start."));
          }
          this.#failed(error instanceof Error ? error.message : String(error));
          continue;
        }
      }
      const queued = this.#queue.shift();
      if (!queued) break;
      clearTimeout(queued.queueTimer);
      this.#runOnWorker(worker, queued);
    }
  }

  #runOnWorker(worker: ReadWorker, queued: QueuedRead): void {
    const active: ActiveRead = {
      id: queued.id,
      request: queued.request,
      accept: queued.accept,
      reject: queued.reject,
      deadline: setTimeout(() => {
        this.#onRunDeadline(worker, active);
      }, this.#deadlineMs),
      cancelled: false,
      cancelGrace: null,
    };
    active.deadline.unref();
    worker.active = active;
    Atomics.store(worker.cancelled, 0, 0);
    try {
      worker.handle.postMessage({ type: "read", id: active.id, request: active.request });
    } catch (error) {
      this.#retire(worker, error instanceof Error ? error.message : String(error));
    }
  }

  #onRunDeadline(worker: ReadWorker, active: ActiveRead): void {
    if (worker.retired || worker.active !== active) return;
    const reason = `A read (${active.request.kind}) took longer than ${this.#deadlineMs} ms.`;
    if (active.request.kind === "search-messages") {
      active.cancelled = true;
      Atomics.store(worker.cancelled, 0, active.id);
      active.reject(new DatabaseReaderUnavailable(reason));
      logger.warn("Cancelled a slow message search in the database read worker.", {
        id: active.id,
        deadlineMs: this.#deadlineMs,
      });
      active.cancelGrace = setTimeout(() => {
        if (worker.active === active) this.#retire(worker, `${reason} Cancel did not finish in time.`);
      }, CANCEL_GRACE_MS);
      active.cancelGrace.unref();
      return;
    }
    this.#retire(worker, reason);
  }

  #start(): ReadWorker {
    const handle = this.#spawn();
    const cancelBuffer = new SharedArrayBuffer(4);
    const cancelled = new Int32Array(cancelBuffer);
    const worker: ReadWorker = { handle, cancelled, active: null, retired: false };
    handle.unref?.();
    handle.on("message", (reply) => this.#receive(worker, reply));
    handle.on("error", (error) => this.#retire(worker, error.message));
    handle.on("exit", (code) => {
      if (!worker.retired) this.#retire(worker, `It stopped with code ${code}.`);
    });
    try {
      handle.postMessage({ type: "cancel-flag", flag: cancelBuffer });
    } catch (error) {
      worker.retired = true;
      void handle.terminate();
      throw error;
    }
    this.#workers.push(worker);
    return worker;
  }

  #receive(worker: ReadWorker, reply: DatabaseReadWorkerReply): void {
    const active = worker.active;
    if (!active || active.id !== reply.id) return;
    clearTimeout(active.deadline);
    if (active.cancelGrace) clearTimeout(active.cancelGrace);
    worker.active = null;
    Atomics.compareExchange(worker.cancelled, 0, active.id, 0);
    if (!active.cancelled) {
      if (reply.type === "result") active.accept(reply);
      // A query that fails is not a failure of the worker: the main connection reads it again and
      // fails in the same way, with the error the caller expects.
      else active.reject(new Error(reply.message));
    }
    this.#drainQueue();
  }

  /** Ends a worker that crashed or is stuck, and fails its read. The next read starts another one. */
  #retire(worker: ReadWorker, reason: string): void {
    if (worker.retired) return;
    worker.retired = true;
    const index = this.#workers.indexOf(worker);
    if (index !== -1) this.#workers.splice(index, 1);
    this.#rejectActive(worker, reason);
    // A worker inside `sqlite3_step` ends when the statement returns; it holds no lock that a writer needs.
    void worker.handle.terminate();
    this.#failed(reason);
    if (this.available) this.#drainQueue();
  }

  #rejectActive(worker: ReadWorker, reason: string): void {
    const active = worker.active;
    if (!active) return;
    worker.active = null;
    clearTimeout(active.deadline);
    if (active.cancelGrace) clearTimeout(active.cancelGrace);
    if (!active.cancelled) active.reject(new DatabaseReaderUnavailable(reason));
  }

  #rejectQueue(reason: string): void {
    for (const queued of this.#queue.splice(0)) {
      clearTimeout(queued.queueTimer);
      queued.reject(new DatabaseReaderUnavailable(reason));
    }
  }

  #failed(reason: string): void {
    if (this.#closed) return;
    const now = Date.now();
    this.#failures.push(now);
    while (this.#failures.length > 0 && now - (this.#failures[0] ?? now) > FAILURE_WINDOW_MS) this.#failures.shift();
    logger.warn("A database read worker failed; its reads run on the main thread.", reason);
    const hitLimit = this.#retryRound > 0 || this.#failures.length >= FAILURE_LIMIT;
    if (!hitLimit || this.#off) return;
    this.#failures.length = 0;
    const retryDelayMs = this.#startRetryDelaysMs[this.#retryRound];
    this.#retryRound += 1;
    for (const worker of this.#workers.splice(0)) {
      worker.retired = true;
      this.#rejectActive(worker, "The database reader is off.");
      void worker.handle.terminate();
    }
    this.#rejectQueue("The database reader is off.");
    if (retryDelayMs === undefined) {
      this.#off = true;
      logger.warn("The database read workers failed too often; all reads run on the main thread until a restart.");
      return;
    }
    this.#nextStartAt = now + retryDelayMs;
    logger.warn("The database read workers failed too often; reads run on the main thread for a time.", {
      retryRound: this.#retryRound,
      retryDelayMs,
    });
  }
}
