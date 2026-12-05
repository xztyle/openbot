import { HeaderHeightContext, HeaderShownContext } from "expo-router/react-navigation";
import { type Ref, useCallback, useContext, useMemo, useState } from "react";
import {
  FlatList,
  type FlatListProps,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { SheetScrollEdgeEffect } from "@/shared/components/sheet-scroll-edge-effect";
import { isAndroid, isIOS } from "@/shared/lib/platform";

/** Scroll distance (in points) over which the top edge fade reveals after leaving rest offset 0. */
const SCROLL_EDGE_FADE_DISTANCE = 24;

export interface SheetFlatListProps<ItemT> extends Omit<FlatListProps<ItemT>, "renderScrollComponent"> {
  ref?: Ref<FlatList<ItemT>>;
  className?: string;
  headerOverlaysContent?: boolean;
  scrollEdgeEffect?: boolean;
  /** False stops the scroll that keeps a focused field and the content above the keyboard. */
  keyboardAware?: boolean;
}

export function SheetFlatList<ItemT>({
  ref,
  className = "bg-sheet",
  headerOverlaysContent = true,
  scrollEdgeEffect = true,
  keyboardAware = true,
  alwaysBounceVertical = false,
  contentInsetAdjustmentBehavior,
  contentContainerStyle,
  keyboardDismissMode = "interactive",
  keyboardShouldPersistTaps = "handled",
  nestedScrollEnabled = isAndroid,
  onLayout,
  onScroll,
  overScrollMode = "auto",
  removeClippedSubviews = false,
  scrollEventThrottle = 16,
  showsVerticalScrollIndicator = false,
  style,
  ...rest
}: SheetFlatListProps<ItemT>) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const headerShown = useContext(HeaderShownContext);
  const nativeHeader = isIOS && headerShown;
  const showIosNativeHeaderEdge = scrollEdgeEffect !== false && nativeHeader && headerOverlaysContent;
  const showIosTopEdge = scrollEdgeEffect !== false && isIOS && !nativeHeader;
  const showAndroidFade = scrollEdgeEffect !== false && isAndroid;
  const hasTopEdge = showIosNativeHeaderEdge || showIosTopEdge || showAndroidFade;

  const resolvedContentInsetAdjustmentBehavior =
    contentInsetAdjustmentBehavior ?? (nativeHeader && headerOverlaysContent ? "automatic" : "never");
  const restY =
    nativeHeader && headerOverlaysContent && resolvedContentInsetAdjustmentBehavior !== "never" ? -headerHeight : 0;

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
  // the first render. A list that cannot scroll never takes the drag, so the content is always
  // 1 point taller than the viewport.
  const [viewportHeight, setViewportHeight] = useState(0);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      if (isAndroid) setViewportHeight(event.nativeEvent.layout.height);
      onLayout?.(event);
    },
    [onLayout],
  );

  const renderScrollComponent = useCallback(
    (scrollProps: ScrollViewProps) => (
      <KeyboardAwareScrollView
        {...scrollProps}
        enabled={keyboardAware}
        bottomOffset={16}
        disableScrollOnKeyboardHide
        mode="insets"
        automaticallyAdjustKeyboardInsets={false}
      />
    ),
    [keyboardAware],
  );

  const mergedContentContainerStyle = useMemo<StyleProp<ViewStyle>>(
    () => [
      { flexGrow: 1 },
      isAndroid && viewportHeight > 0 ? { minHeight: viewportHeight + 1 } : null,
      contentContainerStyle,
    ],
    [contentContainerStyle, viewportHeight],
  );

  return (
    <View className={className} style={{ flex: 1 }}>
      <FlatList
        {...rest}
        ref={ref}
        renderScrollComponent={renderScrollComponent}
        style={[{ flex: 1 }, style]}
        contentContainerStyle={mergedContentContainerStyle}
        contentInsetAdjustmentBehavior={resolvedContentInsetAdjustmentBehavior}
        alwaysBounceVertical={alwaysBounceVertical}
        overScrollMode={overScrollMode}
        nestedScrollEnabled={nestedScrollEnabled}
        onLayout={handleLayout}
        onScroll={hasTopEdge || onScroll ? handleScroll : undefined}
        scrollEventThrottle={scrollEventThrottle}
        removeClippedSubviews={removeClippedSubviews}
        keyboardDismissMode={keyboardDismissMode}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        showsVerticalScrollIndicator={showsVerticalScrollIndicator}
      />
      {showIosNativeHeaderEdge ? (
        <Animated.View
          pointerEvents="none"
          style={[{ position: "absolute", top: 0, left: 0, right: 0, height: headerHeight + 48 }, edgeAnimatedStyle]}
        >
          <SheetScrollEdgeEffect surface="sheet" style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}
      {showIosTopEdge ? (
        <Animated.View
          pointerEvents="none"
          style={[{ position: "absolute", top: 0, left: 0, right: 0, height: 34 }, edgeAnimatedStyle]}
        >
          <SheetScrollEdgeEffect surface="sheet" style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}
      {showAndroidFade ? (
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
