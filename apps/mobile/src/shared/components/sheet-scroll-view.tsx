import { HeaderHeightContext, HeaderShownContext } from "expo-router/react-navigation";
import { type PropsWithChildren, type ReactNode, useCallback, useContext, useState } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  StyleSheet,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { SheetScrollEdgeEffect } from "@/shared/components/sheet-scroll-edge-effect";
import { isAndroid, isIOS } from "@/shared/lib/platform";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);
/** Scroll distance (in points) over which the top edge fade reveals after leaving rest offset 0. */
const SCROLL_EDGE_FADE_DISTANCE = 24;

interface SheetScrollViewProps extends PropsWithChildren {
  className?: string;
  contentContainerClassName?: string;
  contentInsetAdjustmentBehavior?: ScrollViewProps["contentInsetAdjustmentBehavior"];
  header?: ReactNode;
  headerOverlaysContent?: boolean;
  scrollEdgeEffect?: boolean;
  keyboardDismissMode?: ScrollViewProps["keyboardDismissMode"];
  keyboardShouldPersistTaps?: ScrollViewProps["keyboardShouldPersistTaps"];
  showsVerticalScrollIndicator?: boolean;
  onScroll?: ScrollViewProps["onScroll"];
  scrollEventThrottle?: ScrollViewProps["scrollEventThrottle"];
  /** False stops the scroll that keeps a focused field and the content above the keyboard. */
  keyboardAware?: boolean;
  /**
   * Android: the native header is transparent (`SheetPageStack` `clearHeader`), and nothing covers the
   * content under it, so a backdrop such as the agent glow shows through. Android has no blur that works
   * over a scroll view (its `BlurTargetView` draws a grainy band there). iOS keeps its default header.
   */
  clearHeader?: boolean;
}

export function SheetScrollView({
  children,
  className = "bg-sheet",
  contentContainerClassName,
  contentInsetAdjustmentBehavior = "automatic",
  header,
  headerOverlaysContent = true,
  scrollEdgeEffect = true,
  keyboardDismissMode,
  keyboardShouldPersistTaps,
  showsVerticalScrollIndicator = false,
  onScroll,
  scrollEventThrottle = 16,
  keyboardAware = true,
  clearHeader = false,
}: SheetScrollViewProps) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const headerShown = useContext(HeaderShownContext);
  const insets = useSafeAreaInsets();
  // Android: the transparent header lies over the content, so the content starts below it. Expo Router
  // adds the status bar inset to a 56-point Android header, but a sheet header does not reach the status
  // bar (`sheetHeaderInsetOptions`), so the inset comes off again.
  const androidClearHeader = isAndroid && clearHeader && headerShown && !header;
  const androidHeaderClearance = Math.max(0, headerHeight - insets.top);
  const nativeHeader = isIOS && headerShown && !header;
  const stickyEdge = scrollEdgeEffect && !nativeHeader;
  // Android draws no blur at the sheet edge. A sticky header gets the opaque sheet color instead.
  const showCustomEdge = stickyEdge && isIOS;
  const showIosNativeHeaderEdge = scrollEdgeEffect !== false && nativeHeader && headerOverlaysContent;
  // Android: the content fades in the sheet color below the opaque native header, or at the top of a
  // sheet without a header. iOS draws its blur in the same cases.
  const androidFade = isAndroid && !header && (headerShown || scrollEdgeEffect) && !androidClearHeader;
  const hasTopEdge = showCustomEdge || showIosNativeHeaderEdge || androidFade;
  const resolvedInsetBehavior = nativeHeader
    ? headerOverlaysContent
      ? "automatic"
      : "never"
    : contentInsetAdjustmentBehavior;
  const restY = nativeHeader && headerOverlaysContent && resolvedInsetBehavior !== "never" ? -headerHeight : 0;
  const edgeOpacity = useSharedValue(0);
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (hasTopEdge) {
        const scrolled = event.nativeEvent.contentOffset.y - restY;
        const next = Math.min(1, Math.max(0, scrolled / SCROLL_EDGE_FADE_DISTANCE));
        if (edgeOpacity.get() !== next) edgeOpacity.set(next);
      }
      onScroll?.(event);
    },
    [edgeOpacity, hasTopEdge, onScroll, restY],
  );
  const edgeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: edgeOpacity.get(),
  }));
  // Android: the sheet finds its scroll view only when it lays out, so nested scrolling is on from
  // the first render. A drag that starts on the list then goes to the list, and at the top of the list
  // a downward drag moves the sheet. A list that cannot scroll never takes the drag, so the content is
  // always 1 point taller than the list.
  const [viewportHeight, setViewportHeight] = useState(0);
  const androidScrollProps = isAndroid
    ? {
        nestedScrollEnabled: true,
        onLayout: (event: LayoutChangeEvent) => setViewportHeight(event.nativeEvent.layout.height),
        contentContainerStyle: viewportHeight > 0 ? { minHeight: viewportHeight + 1 } : undefined,
      }
    : null;

  return (
    <View style={{ flex: 1 }}>
      <StyledKeyboardAwareScrollView
        className={className}
        enabled={keyboardAware}
        bottomOffset={16}
        disableScrollOnKeyboardHide
        mode="insets"
        automaticallyAdjustKeyboardInsets={false}
        style={{ flex: 1 }}
        alwaysBounceVertical={false}
        {...androidScrollProps}
        overScrollMode="auto"
        contentInsetAdjustmentBehavior={resolvedInsetBehavior}
        keyboardDismissMode={keyboardDismissMode}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        showsVerticalScrollIndicator={showsVerticalScrollIndicator}
        onScroll={hasTopEdge || onScroll ? handleScroll : undefined}
        scrollEventThrottle={scrollEventThrottle}
        stickyHeaderIndices={stickyEdge ? [0] : undefined}
      >
        <View
          className={isAndroid && stickyEdge && header ? "z-10 bg-sheet" : "z-10"}
          style={header ? undefined : { height: 1, marginBottom: -1 }}
        >
          {showCustomEdge ? (
            <Animated.View
              pointerEvents="none"
              style={[
                header
                  ? { bottom: -24, left: 0, position: "absolute", right: 0, top: 0 }
                  : { height: 34, left: 0, position: "absolute", right: 0, top: 0 },
                edgeAnimatedStyle,
              ]}
            >
              <SheetScrollEdgeEffect surface="sheet" style={StyleSheet.absoluteFill} />
            </Animated.View>
          ) : null}
          {header}
        </View>
        {androidClearHeader ? <View style={{ height: androidHeaderClearance }} /> : null}
        <View className={contentContainerClassName}>{children}</View>
      </StyledKeyboardAwareScrollView>
      {showIosNativeHeaderEdge ? (
        <Animated.View
          pointerEvents="none"
          style={[{ position: "absolute", top: 0, left: 0, right: 0, height: headerHeight + 48 }, edgeAnimatedStyle]}
        >
          <SheetScrollEdgeEffect surface="sheet" style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}
      {androidFade ? (
        <Animated.View
          pointerEvents="none"
          style={[{ position: "absolute", top: 0, left: 0, right: 0, height: 32 }, edgeAnimatedStyle]}
        >
          <SheetScrollEdgeEffect surface="sheet" style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}
    </View>
  );
}
