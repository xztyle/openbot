/**
 * Foreground-aware, single-flight interval poller for host resources that have no push event
 * (loops 30 s, decisions 60 s, insight 2 min, alerts 10 min).
 */
export interface ForegroundPollerOptions {
  /** Milliseconds between polls while active. */
  intervalMs: number;
  /** The refresh work to run. Errors are passed to `onError` and do not stop future ticks. */
  run: () => Promise<void> | void;
  /** Optional error hook; swallowed silently if omitted. */
  onError?: (error: unknown) => void;
  /** Override clock for tests. */
  now?: () => number;
  /** Override interval scheduler for tests; returns a cancel function. */
  scheduleInterval?: (fn: () => void, ms: number) => () => void;
}

export interface ForegroundPoller {
  /** Turn polling on or off (for app foreground and screen focus). */
  setActive(active: boolean): void;
  /** Trigger a single-flight refresh now (queues one trailing run if already in flight). */
  trigger(): Promise<void>;
  /** Stop polling and prevent any further runs. */
  dispose(): void;
  /** True while a run is currently executing. */
  isInFlight(): boolean;
}

function defaultScheduleInterval(fn: () => void, ms: number): () => void {
  const handle = setInterval(fn, ms);
  return () => clearInterval(handle);
}

export function createForegroundPoller(options: ForegroundPollerOptions): ForegroundPoller {
  const now = options.now ?? Date.now;
  const schedule = options.scheduleInterval ?? defaultScheduleInterval;

  let active = false;
  let disposed = false;
  let inFlight: Promise<void> | null = null;
  let trailing = false;
  let lastCompletedAt = 0;
  let stopSchedule: (() => void) | null = null;

  const stopTimer = () => {
    stopSchedule?.();
    stopSchedule = null;
  };

  const execute = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (inFlight) {
      trailing = true;
      return inFlight;
    }
    const runLoop = async () => {
      try {
        do {
          trailing = false;
          if (disposed) return;
          try {
            await options.run();
          } catch (error) {
            options.onError?.(error);
          } finally {
            lastCompletedAt = now();
          }
        } while (trailing && !disposed);
      } finally {
        inFlight = null;
      }
    };
    inFlight = runLoop();
    return inFlight;
  };

  const startTimer = () => {
    stopTimer();
    if (!active || disposed || options.intervalMs <= 0) return;
    stopSchedule = schedule(() => {
      // Periodic ticks skip if a run is already in flight; only explicit trigger() queues trailing.
      if (!active || disposed || inFlight) return;
      void execute();
    }, options.intervalMs);
  };

  return {
    setActive(next) {
      if (disposed || active === next) return;
      active = next;
      if (!active) {
        stopTimer();
        return;
      }
      startTimer();
      if (lastCompletedAt === 0 || now() - lastCompletedAt >= options.intervalMs) {
        void execute();
      }
    },
    trigger() {
      return execute();
    },
    dispose() {
      disposed = true;
      active = false;
      trailing = false;
      stopTimer();
    },
    isInFlight: () => inFlight !== null,
  };
}
