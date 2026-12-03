import { useThemeColor } from "heroui-native/hooks";
import Reply from "lucide-react-native/icons/reply";
import { createContext, memo, type PropsWithChildren, useCallback, useContext, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  type LongPressGestureConfig,
  type PanGesture,
  type PanGestureConfig,
  useCompetingGestures,
  useLongPressGesture,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics } from "@/shared/lib/haptics";

const ChatMessageSwipeContext = createContext<PanGesture | null>(null);
/** Left-edge zone reserved for native stack swipe-back so edge drags never trigger swipe-to-reply. */
const EDGE_BACK_ZONE_PX = 36;

/** Exposes the owning message's swipe-to-reply pan gesture so nested horizontal scrollers can block it. */
export function useChatMessageSwipeGesture(): PanGesture | null {
  return useContext(ChatMessageSwipeContext);
}

/**
 * A swipe to the right replies, and a touch and hold selects text in the bubble. The action row
 * under the message has the same actions, so a screen reader uses that row.
 */
export const ChatMessageGesture = memo(function ChatMessageGesture({
  children,
  selecting,
  onReply,
  onSelectText,
}: PropsWithChildren<{
  /** The text is selected in the bubble: the handles get the touches, not the swipe. */
  selecting: boolean;
  onReply?: () => void;
  onSelectText?: () => void;
}>) {
  const muted = useThemeColor("muted");
  const offset = useSharedValue(0);
  const bubbleStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.get() }] }));
  const iconStyle = useAnimatedStyle(() => ({ opacity: Math.min(1, offset.get() / 64) }));
  // The reply icon behind the bubble mounts with the first swipe, not with each row of the chat.
  // It is clear until the bubble has moved, so it shows in time.
  const [iconShown, setIconShown] = useState(false);
  const handlers = useRef({ onReply, onSelectText });
  handlers.current = { onReply, onSelectText };
  const canReply = Boolean(onReply) && !selecting;
  const canSelect = Boolean(onSelectText) && !selecting;
  const showIcon = useCallback(() => setIconShown(true), []);
  const reply = useCallback(() => {
    void haptics.impact();
    handlers.current.onReply?.();
  }, []);
  const selectText = useCallback(() => {
    void haptics.impact();
    handlers.current.onSelectText?.();
  }, []);
  // Build the gestures once per row. A streaming reply re-renders its row for each chunk, and new
  // configs would reconfigure the native handler each time.
  const swipeConfig = useMemo<PanGestureConfig>(
    () => ({
      enabled: canReply,
      activeOffsetX: 20,
      failOffsetX: -8,
      failOffsetY: [-10, 10],
      cancelsTouchesInView: false,
      onTouchesDown: (event) => {
        "worklet";
        const touch = event.changedTouches[0];
        if (touch && touch.absoluteX < EDGE_BACK_ZONE_PX) {
          GestureStateManager.fail(event.handlerTag);
        }
      },
      onBegin: (event) => {
        "worklet";
        if (event.absoluteX < EDGE_BACK_ZONE_PX) {
          GestureStateManager.fail(event.handlerTag);
        }
      },
      onActivate: () => {
        "worklet";
        scheduleOnRN(showIcon);
      },
      onUpdate: (event) => {
        "worklet";
        offset.set(Math.max(0, Math.min(event.translationX, 64) + Math.max(0, event.translationX - 64) * 0.15));
      },
      onDeactivate: (event) => {
        "worklet";
        if (!event.canceled && (event.translationX >= 64 || (event.translationX >= 24 && event.velocityX >= 650))) {
          scheduleOnRN(reply);
        }
      },
      onFinalize: () => {
        "worklet";
        offset.set(withSpring(0, { duration: 400, dampingRatio: 1, reduceMotion: ReduceMotion.System }));
      },
    }),
    [canReply, offset, reply, showIcon],
  );
  const holdConfig = useMemo<LongPressGestureConfig>(
    () => ({
      enabled: canSelect,
      onActivate: () => {
        "worklet";
        scheduleOnRN(selectText);
      },
    }),
    [canSelect, selectText],
  );
  const swipe = usePanGesture(swipeConfig);
  const hold = useLongPressGesture(holdConfig);
  const gesture = useCompetingGestures(swipe, hold);

  return (
    <View className="max-w-[88%] self-start">
      {iconShown ? (
        <Animated.View pointerEvents="none" className="absolute bottom-0 left-0 top-0 justify-center" style={iconStyle}>
          <Reply color={muted} size={22} />
        </Animated.View>
      ) : null}
      <GestureDetector gesture={gesture}>
        <Animated.View style={bubbleStyle}>
          <ChatMessageSwipeContext value={swipe}>{children}</ChatMessageSwipeContext>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});
