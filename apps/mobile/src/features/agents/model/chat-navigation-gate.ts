// AppleZoom reveals tappable agent rows before its native return transition ends.
// Navigating during that window can lose the first tap when reopening the same chat,
// so retain it until transitionEnd and route focus have both settled (in either order).
const TRANSITION_SAFETY_MS = 200;
const START_SAFETY_MS = 5_000;
const PENDING_TTL_MS = 1_500;
const RETURN_PENDING_TTL_MS = 5_000;

type GateNavigate = (() => boolean) | (() => void);

export function createChatNavigationGate() {
  let transitioning = false;
  let epoch = 0;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: {
    navigate: GateNavigate;
    isFocused: () => boolean;
    requestedAt: number;
    queuedWhileFocused: boolean;
  } | null = null;
  // The home rows that open each chat. A chat opened from the search sheet goes through its row, so
  // the chat has the row's zoom source and zooms back into the row when it closes.
  const openers = new Map<string, () => void>();

  function clearSafetyTimer() {
    if (safetyTimer !== null) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
  }

  function armSafetyTimer(delayMs: number) {
    clearSafetyTimer();
    safetyTimer = setTimeout(() => {
      safetyTimer = null;
      transitioning = false;
      flush();
    }, delayMs);
  }

  function flush() {
    if (transitioning || !pending) return;
    const ttlMs = pending.queuedWhileFocused ? PENDING_TTL_MS : RETURN_PENDING_TTL_MS;
    if (Date.now() - pending.requestedAt > ttlMs) {
      pending = null;
      return;
    }
    if (!pending.isFocused()) return;
    const { navigate } = pending;
    pending = null;
    // Mark transitioning synchronously so a rapid 2nd/3rd tap cannot dispatch another push
    // before native `transitionStart` arrives. A short safety timer clears the lock if the
    // navigation turns out to be a no-op; callers that return `false` unlock immediately.
    const callEpoch = ++epoch;
    transitioning = true;
    armSafetyTimer(TRANSITION_SAFETY_MS);
    let started: boolean | undefined;
    try {
      const result = navigate();
      started = typeof result === "boolean" ? result : undefined;
    } catch (error) {
      if (epoch === callEpoch) {
        clearSafetyTimer();
        transitioning = false;
      }
      throw error;
    }
    if (started === false && epoch === callEpoch) {
      clearSafetyTimer();
      transitioning = false;
      flush();
    }
  }

  return {
    request(navigate: GateNavigate, isFocused: () => boolean) {
      // Nested navigators may already be focused without emitting an initial focus
      // event. Tracking focus in a boolean initially set to false blocked every tap
      // on first load. Read isFocused() on each flush; focus events only retry a
      // pending tap when focus arrives after transitionEnd.
      pending = {
        navigate,
        isFocused,
        requestedAt: Date.now(),
        queuedWhileFocused: isFocused(),
      };
      flush();
    },
    start() {
      epoch += 1;
      transitioning = true;
      armSafetyTimer(START_SAFETY_MS);
    },
    finish() {
      epoch += 1;
      clearSafetyTimer();
      transitioning = false;
      flush();
    },
    focus() {
      flush();
    },
    blur() {
      // Only discard taps queued while the home list was focused. Cross-screen navigations
      // queued while returning to tabs wait for the later focus/finish events.
      if (pending?.queuedWhileFocused) {
        pending = null;
      }
    },
    cancel() {
      epoch += 1;
      clearSafetyTimer();
      transitioning = false;
      pending = null;
    },
    /** Registers the home row that opens a chat. Returns a function that removes it. */
    registerOpener(chatId: string, open: () => void) {
      openers.set(chatId, open);
      return () => {
        if (openers.get(chatId) === open) openers.delete(chatId);
      };
    },
    /** Opens a chat through its home row. Returns false when the home screen shows no row for it. */
    openFromHome(chatId: string): boolean {
      const open = openers.get(chatId);
      open?.();
      return Boolean(open);
    },
  };
}
