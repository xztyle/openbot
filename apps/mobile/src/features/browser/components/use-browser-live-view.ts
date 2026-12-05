import type { BrowserViewContextMenu, BrowserViewCursor } from "@openbot/contracts/team-protocol/browser-view-v1";
import { type SkImage, Skia } from "@shopify/react-native-skia";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSharedValue } from "react-native-reanimated";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import type { RemoteBrowserViewSession } from "../model/browser-view-bridge";
import type { Size } from "../model/live-view-geometry";
import { createLiveViewInputQueue } from "../model/live-view-input-queue";

export type BrowserLiveViewStatus =
  | { kind: "connecting" }
  | { kind: "live" }
  /** The view ended. `reason` is the host's English text, or null. */
  | { kind: "ended"; reason: string | null }
  /** The phone has no connection to the host that could carry a view. */
  | { kind: "offline" };

/** How long a copy waits for the host's answer. */
const SELECTION_TIMEOUT_MS = 5_000;
/** Decoded frames kept after they leave the screen, so the UI thread never draws a released one. */
const RETIRED_FRAMES = 2;
/** How long a view waits for its first decoded frame before closing and retrying. */
const FIRST_FRAME_TIMEOUT_MS = 12_000;
/** Bounded exponential backoff delays before surfacing the manual reconnect action. */
const AUTO_RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000] as const;

/**
 * One live view of a host browser tab while `active` is true. A new tab or the end of `active`
 * closes the view and releases Skia GPU textures; when `active` stays true and the stream drops or
 * stalls before its first frame, it retries with bounded backoff before showing an ended state.
 * `onContextMenu` hears the menu of a right-click, from a host that sends it.
 */
export function useBrowserLiveView(
  serverId: string,
  tabId: string | null,
  active: boolean,
  onContextMenu: (menu: BrowserViewContextMenu) => void,
) {
  const { openBrowserView } = useMobileWorkspaceActions();
  const contextMenu = useRef(onContextMenu);
  contextMenu.current = onContextMenu;
  const image = useSharedValue<SkImage | null>(null);
  const currentImage = useRef<SkImage | null>(null);
  const retired = useRef<SkImage[]>([]);
  const pendingDispose = useRef<SkImage[]>([]);
  const disposeFrame = useRef<number | null>(null);
  const [status, setStatus] = useState<BrowserLiveViewStatus>({ kind: "connecting" });
  const [frame, setFrame] = useState<Size | null>(null);
  const [cursor, setCursor] = useState<BrowserViewCursor>("default");
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const session = useRef<RemoteBrowserViewSession | null>(null);
  const drawn = useRef<number | null>(null);
  const selections = useRef<((text: string | null) => void)[]>([]);
  const shownTab = useRef(tabId);
  const retryCount = useRef(0);
  /** Input for the page. Moves and scroll steps wait for the next frame of the screen and go as one. */
  const queue = useMemo(
    () =>
      createLiveViewInputQueue(
        (inputs) => session.current?.input(inputs),
        (callback) => {
          const id = requestAnimationFrame(() => callback());
          return () => cancelAnimationFrame(id);
        },
      ),
    [],
  );

  const disposeRetiredImages = useCallback(() => {
    while (retired.current.length > 0) {
      const item = retired.current.shift();
      if (item) pendingDispose.current.push(item);
    }
    if (pendingDispose.current.length === 0) return;
    if (disposeFrame.current === null) {
      disposeFrame.current = requestAnimationFrame(() => {
        disposeFrame.current = null;
        while (pendingDispose.current.length > 0) pendingDispose.current.shift()?.dispose();
      });
    }
  }, []);

  /** Detaches the active Skia texture from the shared value and disposes all GPU textures on the next frame. */
  const clearShownImage = useCallback(() => {
    const shown = currentImage.current;
    currentImage.current = null;
    image.value = null;
    if (shown) pendingDispose.current.push(shown);
    disposeRetiredImages();
  }, [disposeRetiredImages, image]);

  useEffect(
    () => () => {
      // Defer GPU texture disposal by one frame after clearing `image.value` so the UI thread
      // never draws a freed texture during a navigation pop transition.
      clearShownImage();
    },
    [clearShownImage],
  );

  const reconnect = useCallback(() => {
    retryCount.current = 0;
    setReconnectNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    // `reconnectNonce` intentionally forces a fresh view session on bounded backoff or manual retry.
    void reconnectNonce;
    // A frame belongs to its tab. Switching tabs or pausing/backgrounding releases its GPU texture.
    if (shownTab.current !== tabId) {
      shownTab.current = tabId;
      clearShownImage();
      setFrame(null);
      setCursor("default");
      retryCount.current = 0;
    }
    if (!active || !tabId) {
      clearShownImage();
      setFrame(null);
      setCursor("default");
      retryCount.current = 0;
      return;
    }
    let cancelled = false;
    let live = false;
    let firstFrameTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    setStatus({ kind: "connecting" });
    setCursor("default");
    drawn.current = null;

    const clearTimers = () => {
      if (firstFrameTimer !== null) {
        clearTimeout(firstFrameTimer);
        firstFrameTimer = null;
      }
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const handleDisconnect = (reason: string | null) => {
      clearTimers();
      if (cancelled) return;
      const delay = AUTO_RECONNECT_DELAYS_MS[retryCount.current];
      if (delay !== undefined) {
        retryCount.current += 1;
        setStatus({ kind: "connecting" });
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!cancelled) setReconnectNonce((value) => value + 1);
        }, delay);
        return;
      }
      setStatus({ kind: "ended", reason });
    };

    const view = openBrowserView(serverId, tabId, (event) => {
      if (cancelled) return;
      if (event.type === "frame") {
        let decoded: SkImage | null = null;
        let encoded: ReturnType<typeof Skia.Data.fromBase64> | null = null;
        try {
          encoded = Skia.Data.fromBase64(event.jpeg);
          decoded = Skia.Image.MakeImageFromEncoded(encoded);
        } catch {
          decoded = null;
        } finally {
          encoded?.dispose();
        }
        if (cancelled) {
          decoded?.dispose();
          return;
        }
        if (decoded) {
          const previous = currentImage.current;
          currentImage.current = decoded;
          image.value = decoded;
          if (previous) retired.current.push(previous);
          while (retired.current.length > RETIRED_FRAMES) retired.current.shift()?.dispose();
          drawn.current = event.sequence;
          setFrame((current) =>
            current?.width === event.width && current.height === event.height
              ? current
              : { width: event.width, height: event.height },
          );
          if (!live) {
            live = true;
            retryCount.current = 0;
            if (firstFrameTimer !== null) {
              clearTimeout(firstFrameTimer);
              firstFrameTimer = null;
            }
            setStatus({ kind: "live" });
          }
        }
        // A queued move or scroll names the frame that was on screen when the finger made it. It goes
        // before this frame is reported drawn: the host forgets older frames then, and drops input
        // that names one.
        queue.flush();
        view?.frameDone(event.sequence, decoded !== null);
      } else if (event.type === "message") {
        const message = event.message;
        if (message.type === "cursor") setCursor(message.cursor);
        else if (message.type === "copied") selections.current.shift()?.(message.text);
        else if (message.type === "copyTooLarge") selections.current.shift()?.(null);
        else contextMenu.current(message);
      } else {
        if (session.current === view) session.current = null;
        handleDisconnect(event.reason);
      }
    });
    if (!view) {
      setStatus({ kind: "offline" });
      return;
    }
    session.current = view;
    firstFrameTimer = setTimeout(() => {
      firstFrameTimer = null;
      if (cancelled || live) return;
      // Surface the manual Reconnect action immediately after a stalled first-frame wait
      // instead of stacking multiple 12 s auto-retry timeouts before showing it.
      cancelled = true;
      clearTimers();
      queue.clear();
      view.close();
      if (session.current === view) session.current = null;
      setStatus({ kind: "ended", reason: null });
    }, FIRST_FRAME_TIMEOUT_MS);
    return () => {
      cancelled = true;
      clearTimers();
      queue.clear();
      view.close();
      if (session.current === view) session.current = null;
      drawn.current = null;
      selections.current = [];
      disposeRetiredImages();
    };
  }, [active, clearShownImage, disposeRetiredImages, image, openBrowserView, queue, reconnectNonce, serverId, tabId]);

  /** The page's selected text, or null when it is longer than one copy carries. Rejects when the host does not answer. */
  const requestSelection = useCallback(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const view = session.current;
        if (!view) {
          reject(new Error("The live view is not connected."));
          return;
        }
        // The waiter keeps its place after a timeout: the host answers each copy in order, so a late
        // answer is this one's, and the rejected promise ignores it. The next copy gets its own.
        const timer = setTimeout(() => reject(new Error("The host did not answer.")), SELECTION_TIMEOUT_MS);
        const answer = (text: string | null) => {
          clearTimeout(timer);
          resolve(text);
        };
        selections.current.push(answer);
        // After the input that waits, such as the end of a drag that selected the text.
        queue.push({ type: "copy" });
      }),
    [queue],
  );

  return {
    image,
    status,
    frame,
    cursor,
    /** The frame on screen, which a point on the page belongs to. */
    drawnSequence: useCallback(() => drawn.current, []),
    /** Input for the page, in order. A move or a scroll step waits for the next frame of the screen. */
    send: queue.push,
    requestSelection,
    reconnect,
  };
}
