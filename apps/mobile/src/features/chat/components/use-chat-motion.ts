import type { AnchoredEndSpaceConfig, LegendListRef } from "@legendapp/list/react-native";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Keyboard, type LayoutChangeEvent, type NativeScrollEvent } from "react-native";
import { useKeyboardHandler } from "react-native-keyboard-controller";
import {
  cancelAnimation,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useReducedMotion } from "@/shared/lib/motion";
import { isAndroid } from "@/shared/lib/platform";
import { chatContentIsVisible } from "../model/chat-layout";

/** The space under each row of the list. */
export const CHAT_ROW_GAP = 10;
/** A message from search opens this far under the header. */
const FOCUS_GAP = 12;
/** On Android the chat takes the latest message this many frames after the last row has its size. */
const ANDROID_PLACE_FRAMES = 2;
/** The longest wait on Android before the chat takes the latest message, also without a measured row. */
const ANDROID_PLACE_TIMEOUT_MS = 250;
/** How long the list keeps the latest message in view after the chat has its rows and its latest page. */
const OPENING_FOLLOW_MS = 600;

type AnchorReadyInfo = Parameters<NonNullable<AnchoredEndSpaceConfig["onReady"]>>[0];

export function useChatMotion(
  header: number,
  keyboardOffset: number,
  ready: boolean,
  /** The list has rows. Rows that come into an empty list get a new first position. */
  hasRows: boolean,
  lastUserId: string | null,
  requiredInputId: string | null = null,
  /** The chat opens at a message from search: do not move to the latest message while it loads. */
  holdOpening = false,
  /** The chat shows the messages that the phone kept, and reads the latest page of the host. */
  catchingUp = false,
) {
  const listRef = useRef<LegendListRef>(null);
  const reducedMotion = useReducedMotion();
  const keyboardHeight = useSharedValue(0);
  const targetKeyboardHeight = useSharedValue(0);
  // 0 while the keyboard is down, 1 while it is fully up, and every value
  // between during an interactive dismissal. The composer reads this to size
  // itself, so a swipe drives the shape change frame by frame.
  const keyboardProgress = useSharedValue(0);
  const keyboardClosing = useSharedValue(false);
  const keyboardInteractive = useSharedValue(false);
  // Track native opening, closing, and interactive frames so composer motion stays
  // synchronized with KeyboardAwareLegendList padding across every transition.
  useKeyboardHandler(
    {
      onStart: (event) => {
        "worklet";
        cancelAnimation(keyboardHeight);
        cancelAnimation(keyboardProgress);
        keyboardInteractive.set(false);
        targetKeyboardHeight.set(Math.max(0, event.height));
        if (event.height > 0) {
          keyboardClosing.set(false);
        } else {
          keyboardClosing.set(true);
          if (event.duration <= 0) {
            keyboardHeight.set(0);
            keyboardProgress.set(0);
          }
        }
      },
      onMove: (event) => {
        "worklet";
        keyboardHeight.set(event.progress === 0 ? 0 : event.height);
        keyboardProgress.set(event.progress);
      },
      onInteractive: (event) => {
        "worklet";
        if (keyboardClosing.get()) return;
        keyboardInteractive.set(true);
        keyboardHeight.set(event.progress === 0 ? 0 : event.height);
        keyboardProgress.set(event.progress);
      },
      onEnd: (event) => {
        "worklet";
        keyboardClosing.set(false);
        keyboardInteractive.set(false);
        if (event.height <= 0 || event.progress === 0) {
          targetKeyboardHeight.set(0);
          keyboardHeight.set(0);
          keyboardProgress.set(0);
        } else {
          targetKeyboardHeight.set(event.height);
          keyboardHeight.set(event.height);
          keyboardProgress.set(event.progress);
        }
      },
    },
    [keyboardHeight, targetKeyboardHeight, keyboardProgress, keyboardClosing, keyboardInteractive],
  );
  useEffect(() => {
    // A native picker or interrupted dismissal can omit the controller's final frame.
    const subscription = Keyboard.addListener("keyboardDidHide", () => {
      keyboardClosing.set(false);
      keyboardInteractive.set(false);
      targetKeyboardHeight.set(0);
      keyboardHeight.set(0);
      keyboardProgress.set(0);
    });
    return () => subscription.remove();
  }, [keyboardHeight, targetKeyboardHeight, keyboardProgress, keyboardClosing, keyboardInteractive]);
  const composerStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.max(0, keyboardHeight.get() - keyboardOffset) }],
  }));
  const composerHeight = useSharedValue(0);
  const viewport = useSharedValue(0);
  const content = useSharedValue(0);
  // The list writes its scroll position here on the UI thread, so scrolling runs no JavaScript here.
  const scrollOffset = useSharedValue(0);
  const lowestOffset = useSharedValue(0);
  const scrolledUp = useSharedValue(false);
  const firstOffset = useSharedValue(0);
  const firstOpacity = useSharedValue(1);
  const responseOpacity = useSharedValue(1);
  const revealed = useSharedValue(false);
  const [atLatest, setAtLatest] = useState(false);
  const atLatestNow = useRef(false);
  // The opening position is not the user's choice. Until the user drags the
  // list, the whole chat counts as seen, wherever the list lands.
  const [userScrolled, setUserScrolled] = useState(false);
  const [historyVisible, setHistoryVisible] = useState(false);
  const [responseVisible, setResponseVisible] = useState(true);
  const pending = useRef<{ baseline: string | null; first: boolean; fromLatest: boolean } | null>(null);
  const followLatest = useRef(true);
  const [keyboardLiftBehavior, setKeyboardLiftBehavior] = useState<"whenAtEnd" | "never">("whenAtEnd");
  // Counts the returns to the latest messages from a window around a searched message.
  const [latestGeneration, setLatestGeneration] = useState(0);
  const lastRequiredInputId = useRef(requiredInputId);
  const requiredInputFrame = useRef<number | null>(null);
  const sendScrollFrame = useRef<number | null>(null);
  const measurements = useRef({ viewport: 0, content: 0, composer: 0 });
  // Whether the list had rows when it last finished its first position. Null until it does once.
  const [placedWithRows, setPlacedWithRows] = useState<boolean | null>(null);
  // Rows that come into an empty list get a new first position, so the list waits for it. An empty
  // list has no position to wait for, and Legend List calls `onReady` only after it lays out a row.
  const listPlaced = !hasRows || placedWithRows === true;
  const shown = useRef(false);
  // While the chat opens, the list keeps the latest message in view: older rows come above the
  // first rows and get their sizes, and the latest page can add messages after the kept ones.
  const [openingFollow, setOpeningFollow] = useState(!holdOpening);
  const heldOpening = useRef(holdOpening);
  const current = useRef({ lastUserId, hasRows });
  useLayoutEffect(() => {
    current.current = { lastUserId, hasRows };
  }, [lastUserId, hasRows]);

  const finishFirstMessage = useCallback(() => setResponseVisible(true), []);
  const updateAtLatest = useCallback((visible: boolean) => {
    atLatestNow.current = visible;
    setAtLatest(visible);
  }, []);
  const reveal = useCallback(() => {
    if (shown.current) return;
    shown.current = true;
    revealed.set(true);
    setHistoryVisible(true);
  }, [revealed]);
  /** The list finished the first position of its rows. */
  const onListReady = useCallback((withRows: boolean) => setPlacedWithRows(withRows), []);

  // The list shows once it has its place at the latest message. A message from search shows it itself.
  useLayoutEffect(() => {
    // The hold stays recorded until the list shows: it can end while the history still loads.
    if (holdOpening) heldOpening.current = true;
    if (shown.current || !listPlaced || !ready || holdOpening) return;
    const held = heldOpening.current;
    heldOpening.current = false;
    // The message from search did not open the chat, and the list did not take the end while it waited.
    if (held) void (listRef.current?.scrollToEnd({ animated: false }) ?? Promise.resolve()).then(reveal, reveal);
    else reveal();
  }, [listPlaced, ready, holdOpening, reveal]);
  // Android moves the list to the latest message with a native scroll, and Legend List can wait for
  // seconds for that scroll to report before it calls `onReady`. Once the last row has its size,
  // the chat takes the end itself: this ends the wait, and the list calls `onReady`. iOS places the
  // list without a native scroll, so it keeps the wait.
  useEffect(() => {
    if (!isAndroid || shown.current || !hasRows || placedWithRows === true || !ready || holdOpening) return;
    const started = Date.now();
    let measuredFrames = 0;
    let frame = requestAnimationFrame(function place() {
      const list = listRef.current;
      const state = list?.getState();
      const last = state ? state.data.length - 1 : -1;
      // The size of a row is unset until the list has measured it.
      if (state && last >= 0 && state.sizeAtIndex(last) > 0) measuredFrames += 1;
      if (list && (measuredFrames > ANDROID_PLACE_FRAMES || Date.now() - started >= ANDROID_PLACE_TIMEOUT_MS)) {
        // The list calls `onReady` when this ends its wait. The end of the scroll places the list
        // also if it had no wait left to end.
        void list.scrollToEnd({ animated: false }).then(() => setPlacedWithRows(true));
        return;
      }
      frame = requestAnimationFrame(place);
    });
    return () => cancelAnimationFrame(frame);
  }, [hasRows, placedWithRows, ready, holdOpening]);
  useEffect(() => {
    if (!openingFollow || !ready || catchingUp) return;
    const timer = setTimeout(() => setOpeningFollow(false), OPENING_FOLLOW_MS);
    return () => clearTimeout(timer);
  }, [openingFollow, ready, catchingUp]);
  useLayoutEffect(() => {
    if (requiredInputId !== lastRequiredInputId.current && requiredInputId && followLatest.current && shown.current) {
      // The question row renders in this commit; its size is known from the next frame.
      if (requiredInputFrame.current !== null) cancelAnimationFrame(requiredInputFrame.current);
      requiredInputFrame.current = requestAnimationFrame(() => {
        requiredInputFrame.current = null;
        if (followLatest.current) void listRef.current?.scrollToEnd({ animated: !reducedMotion });
      });
    }
    lastRequiredInputId.current = requiredInputId;
  }, [requiredInputId, reducedMotion]);
  useEffect(
    () => () => {
      if (requiredInputFrame.current !== null) cancelAnimationFrame(requiredInputFrame.current);
      if (sendScrollFrame.current !== null) cancelAnimationFrame(sendScrollFrame.current);
    },
    [],
  );

  const onViewportLayout = useCallback(
    (event: Pick<LayoutChangeEvent, "nativeEvent">) => {
      measurements.current.viewport = event.nativeEvent.layout.height;
      viewport.set(event.nativeEvent.layout.height);
    },
    [viewport],
  );
  const onContentSizeChange = useCallback(
    (_width: number, height: number) => {
      const previousHeight = measurements.current.content;
      measurements.current.content = height;
      content.set(height);
      if (height < previousHeight) {
        const m = measurements.current;
        const maxOffset = Math.max(
          0,
          height - m.viewport + m.composer + Math.max(0, targetKeyboardHeight.get() - keyboardOffset),
        );
        lowestOffset.set(Math.min(lowestOffset.get(), maxOffset));
      }
    },
    [content, lowestOffset, targetKeyboardHeight, keyboardOffset],
  );
  const onComposerLayout = useCallback(
    (event: Pick<LayoutChangeEvent, "nativeEvent">) => {
      const height = event.nativeEvent.layout.height + 20;
      measurements.current.composer = height;
      composerHeight.set(height);
    },
    [composerHeight],
  );
  /**
   * The rows from the latest user message to the end have their sizes, so the blank space under that
   * message is known. A sent message now moves to the top of the chat.
   */
  const onAnchorReady = useCallback(
    (info: AnchorReadyInfo) => {
      const send = pending.current;
      const list = listRef.current;
      if (!send || !list || info.anchorKey === undefined || info.anchorKey === send.baseline) return;
      pending.current = null;
      reveal();
      // From older messages the list jumps: a long animated scroll would render every row on the way.
      const animated = !send.first && send.fromLatest && !reducedMotion;
      if (sendScrollFrame.current !== null) cancelAnimationFrame(sendScrollFrame.current);
      if (animated) {
        sendScrollFrame.current = requestAnimationFrame(() => {
          sendScrollFrame.current = requestAnimationFrame(() => {
            sendScrollFrame.current = null;
            void listRef.current?.scrollToEnd({ animated: true });
          });
        });
      } else {
        sendScrollFrame.current = null;
        void list.scrollToEnd({ animated: false });
      }
      if (!send.first || info.anchorIndex === undefined) return;
      const m = measurements.current;
      const lift = Math.max(0, targetKeyboardHeight.get() - keyboardOffset);
      const userHeight = Math.max(0, list.getState().sizeAtIndex(info.anchorIndex) - CHAT_ROW_GAP);
      // The first message rises from the composer to its place under the header.
      firstOffset.set(Math.max(0, m.viewport - lift - m.composer - header - userHeight));
      firstOpacity.set(withTiming(1, { duration: 200, reduceMotion: ReduceMotion.System }));
      firstOffset.set(
        withSpring(0, { duration: 400, dampingRatio: 1, reduceMotion: ReduceMotion.System }, (finished) => {
          if (!finished) return;
          responseOpacity.set(withTiming(1, { duration: 350, reduceMotion: ReduceMotion.System }));
          scheduleOnRN(finishFirstMessage);
        }),
      );
    },
    [
      finishFirstMessage,
      firstOffset,
      firstOpacity,
      header,
      targetKeyboardHeight,
      keyboardOffset,
      reducedMotion,
      responseOpacity,
      reveal,
    ],
  );

  /** The reader, not the chat, now chooses the position. */
  const leaveLatest = useCallback(() => {
    setOpeningFollow(false);
    setUserScrolled(true);
    followLatest.current = false;
    setKeyboardLiftBehavior("never");
  }, []);

  useAnimatedReaction(
    () =>
      revealed.get() &&
      chatContentIsVisible(
        content.get(),
        viewport.get(),
        scrollOffset.get(),
        composerHeight.get() + Math.max(0, keyboardHeight.get() - keyboardOffset),
      ),
    (visible, previous) => {
      if (visible !== previous) scheduleOnRN(updateAtLatest, visible);
    },
  );
  useAnimatedReaction(
    () => ({
      y: scrollOffset.get(),
      h: content.get(),
      v: viewport.get(),
      obs: composerHeight.get() + Math.max(0, keyboardHeight.get() - keyboardOffset),
    }),
    (next, prev) => {
      if (!revealed.get() || scrolledUp.get()) return;
      if (prev && next.h < prev.h) {
        const maxOffset = Math.max(0, next.h - next.v + next.obs);
        lowestOffset.set(Math.min(lowestOffset.get(), maxOffset, next.y));
        return;
      }
      // A status-bar tap or an assistive scroll moves the list up without a drag.
      lowestOffset.set(Math.max(lowestOffset.get(), next.y));
      if (next.y >= lowestOffset.get() - 24) return;
      if (chatContentIsVisible(next.h, next.v, next.y, next.obs)) {
        lowestOffset.set(next.y);
        return;
      }
      scrolledUp.set(true);
      scheduleOnRN(leaveLatest);
    },
  );
  const historyStyle = useAnimatedStyle(() => ({
    opacity: withTiming(revealed.get() ? 1 : 0, { duration: 150, reduceMotion: ReduceMotion.System }),
  }));
  const firstMessageStyle = useAnimatedStyle(() => ({
    opacity: firstOpacity.get(),
    transform: [{ translateY: firstOffset.get() }],
  }));
  const responseStyle = useAnimatedStyle(() => ({ opacity: responseOpacity.get() }));

  const beginSend = useCallback(
    (canRise = !current.current.hasRows) => {
      // A sent message takes its own place in the list.
      setOpeningFollow(false);
      followLatest.current = true;
      setKeyboardLiftBehavior("whenAtEnd");
      const baseline = current.current.lastUserId;
      const first = canRise && baseline === null;
      pending.current = { baseline, first, fromLatest: atLatestNow.current };
      if (first) {
        firstOpacity.set(0);
        responseOpacity.set(0);
        setResponseVisible(false);
      }
    },
    [firstOpacity, responseOpacity],
  );
  const cancelSend = useCallback(() => {
    pending.current = null;
    if (sendScrollFrame.current !== null) cancelAnimationFrame(sendScrollFrame.current);
    sendScrollFrame.current = null;
    cancelAnimation(firstOffset);
    firstOffset.set(0);
    firstOpacity.set(1);
    responseOpacity.set(1);
    setResponseVisible(true);
  }, [firstOffset, firstOpacity, responseOpacity]);
  const onScrollBeginDrag = useCallback(() => {
    // A drag is the reader's choice. A move of the list while rows get their sizes is not.
    leaveLatest();
    reveal();
    cancelSend();
  }, [leaveLatest, reveal, cancelSend]);
  /** Opens the chat with row `index` under the header, instead of at the latest message. */
  const openAt = useCallback(
    (index: number): Promise<void> => {
      leaveLatest();
      const scrolled = listRef.current?.scrollToIndex({ index, viewOffset: header + FOCUS_GAP, animated: false });
      return (scrolled ?? Promise.resolve()).then(reveal, reveal);
    },
    [leaveLatest, header, reveal],
  );
  /** Positions the chat at the latest message again, after the latest page replaces a window around a searched message. */
  const returnToLatest = useCallback(() => {
    followLatest.current = true;
    shown.current = false;
    heldOpening.current = false;
    revealed.set(false);
    scrolledUp.set(false);
    lowestOffset.set(0);
    setUserScrolled(false);
    setHistoryVisible(false);
    setPlacedWithRows(null);
    setOpeningFollow(true);
    setKeyboardLiftBehavior("whenAtEnd");
    setLatestGeneration((generation) => generation + 1);
  }, [lowestOffset, revealed, scrolledUp]);
  const onScrollEndDrag = useCallback(
    (event: { nativeEvent: Pick<NativeScrollEvent, "contentOffset"> }) => {
      // Only a user scroll can resume following. Keyboard dismissal can make the
      // reply visible without the user choosing to return to it.
      const m = measurements.current;
      const effectiveKeyboardHeight =
        keyboardClosing.get() || keyboardInteractive.get() ? 0 : targetKeyboardHeight.get();
      followLatest.current = chatContentIsVisible(
        m.content,
        m.viewport,
        event.nativeEvent.contentOffset.y,
        m.composer + Math.max(0, effectiveKeyboardHeight - keyboardOffset),
      );
      setKeyboardLiftBehavior(followLatest.current ? "whenAtEnd" : "never");
    },
    [keyboardClosing, keyboardInteractive, targetKeyboardHeight, keyboardOffset],
  );
  const scrollToLatest = useCallback(() => {
    followLatest.current = true;
    setKeyboardLiftBehavior("whenAtEnd");
    void listRef.current?.scrollToEnd({ animated: !reducedMotion });
  }, [reducedMotion]);

  return useMemo(
    () => ({
      listRef,
      listPlaced,
      /** While a message from search opens the chat, the list does not take the latest message. */
      startsAtEnd: !holdOpening,
      atLatest,
      userScrolled,
      historyVisible,
      responseVisible,
      composerHeight,
      composerStyle,
      keyboardHeight,
      keyboardProgress,
      keyboardLiftBehavior,
      /**
       * The list keeps the latest message in view. A question waits for the reader at the end of the
       * chat while it grows, and an opening chat stays at the latest message until the reader drags.
       */
      followsEnd: (requiredInputId !== null && keyboardLiftBehavior === "whenAtEnd") || (openingFollow && !holdOpening),
      scrollOffset,
      historyStyle,
      firstMessageStyle,
      responseStyle,
      onListReady,
      onAnchorReady,
      onViewportLayout,
      onContentSizeChange,
      onComposerLayout,
      onScrollBeginDrag,
      onScrollEndDrag,
      beginSend,
      cancelSend,
      scrollToLatest,
      openAt,
      returnToLatest,
      latestGeneration,
    }),
    [
      listPlaced,
      holdOpening,
      atLatest,
      userScrolled,
      historyVisible,
      responseVisible,
      composerHeight,
      composerStyle,
      keyboardHeight,
      keyboardProgress,
      keyboardLiftBehavior,
      requiredInputId,
      openingFollow,
      scrollOffset,
      historyStyle,
      firstMessageStyle,
      responseStyle,
      onListReady,
      onAnchorReady,
      onViewportLayout,
      onContentSizeChange,
      onComposerLayout,
      onScrollBeginDrag,
      onScrollEndDrag,
      beginSend,
      cancelSend,
      scrollToLatest,
      openAt,
      returnToLatest,
      latestGeneration,
    ],
  );
}

export type ChatMotion = ReturnType<typeof useChatMotion>;
