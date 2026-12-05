import {
  REMOTE_RETRY_INTERVAL_MS,
  REMOTE_RETRY_LIMIT,
  WEB_RETRY_COOLDOWN_MS,
} from "@openbot/team-client/remote-recovery";

export type ReconnectTimers = (run: () => void, delayMs: number) => () => void;

const browserTimers: ReconnectTimers = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
};

const JITTER = 0.2;

function reconnectDelayMs(tries: number, random: () => number = Math.random): number {
  const base = tries >= REMOTE_RETRY_LIMIT ? WEB_RETRY_COOLDOWN_MS : REMOTE_RETRY_INTERVAL_MS * 2 ** Math.max(0, tries);
  return Math.round(base * (1 + JITTER * random()));
}

export function createReconnectLoop(options: {
  connectAgain(hostId: string, connected: () => void): Promise<void>;
  retryable(error: unknown): boolean;
  fail(hostId: string, error: unknown): void;
  timers?: ReconnectTimers;
  random?: () => number;
}) {
  const timers = options.timers ?? browserTimers;
  let generation = 0;
  let tries = 0;
  let running = false;
  let cancelTimer: (() => void) | null = null;

  function clearTimer() {
    cancelTimer?.();
    cancelTimer = null;
  }

  function later(hostId: string) {
    const delayMs = reconnectDelayMs(tries, options.random);
    tries += 1;
    clearTimer();
    cancelTimer = timers(() => {
      cancelTimer = null;
      void reconnect(hostId);
    }, delayMs);
  }

  async function reconnect(hostId: string) {
    if (running || cancelTimer) return;
    running = true;
    const current = generation;
    try {
      await options.connectAgain(hostId, () => {
        if (current === generation) tries = 0;
      });
    } catch (error) {
      if (current !== generation) return;
      if (options.retryable(error)) later(hostId);
      else options.fail(hostId, error);
    } finally {
      running = false;
    }
  }

  function reset() {
    clearTimer();
    tries = 0;
  }

  function stop() {
    generation += 1;
    reset();
  }

  function networkRestored(hostId: string | null) {
    if (!cancelTimer || !hostId) return;
    reset();
    void reconnect(hostId);
  }

  return { reconnect, retryLater: later, reset, stop, networkRestored };
}
