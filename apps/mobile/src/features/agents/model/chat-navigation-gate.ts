// AppleZoom reveals tappable agent rows before its native return transition ends.
// Navigating during that window can lose the first tap when reopening the same chat,
// so retain it until transitionEnd and route focus have both settled (in either order).
const TRANSITION_SAFETY_MS = 500;
const START_SAFETY_MS = 900;
const PENDING_TTL_MS = 1_000;

export function createChatNavigationGate() {
  let transitioning = false;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: { navigate: () => void; isFocused: () => boolean; requestedAt: number } | null = null;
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
    if (Date.now() - pending.requestedAt > PENDING_TTL_MS) {
      pending = null;
      return;
    }
    if (!pending.isFocused()) return;
    const { navigate } = pending;
    pending = null;
    // Mark transitioning synchronously so a rapid 2nd/3rd tap cannot dispatch another push
    // before native `transitionStart` arrives. A short safety timer clears the lock if the
    // navigation turns out to be a no-op.
    transitioning = true;
    armSafetyTimer(TRANSITION_SAFETY_MS);
    navigate();
  }

  return {
    request(navigate: () => void, isFocused: () => boolean) {
      // Nested navigators may already be focused without emitting an initial focus
      // event. Tracking focus in a boolean initially set to false blocked every tap
      // on first load. Read isFocused() on each flush; focus events only retry a
      // pending tap when focus arrives after transitionEnd.
      pending = { navigate, isFocused, requestedAt: Date.now() };
      flush();
    },
    start() {
      transitioning = true;
      armSafetyTimer(START_SAFETY_MS);
    },
    finish() {
      clearSafetyTimer();
      transitioning = false;
      flush();
    },
    focus() {
      flush();
    },
    blur() {
      pending = null;
    },
    cancel() {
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
