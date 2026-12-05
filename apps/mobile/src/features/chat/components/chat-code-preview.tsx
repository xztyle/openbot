import type { ChatPreviewKind } from "@openbot/contracts/chat-preview";
import { Image } from "expo-image";
import { Skeleton, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CodeXml from "lucide-react-native/icons/code-xml";
import Workflow from "lucide-react-native/icons/workflow";
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { useUniwind } from "uniwind";
import { type CodePreviewEntry, storeCodePreview } from "@/features/chat/model/code-preview-store";
import { loadMermaidDiagram, useMermaidDiagram, useMermaidHeld } from "@/features/chat/model/mermaid-diagrams";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { expoGoDomOptions } from "@/shared/lib/expo-go-dom";
import { haptics } from "@/shared/lib/haptics";
import { useReducedMotion } from "@/shared/lib/motion";
import { useText } from "@/shared/lib/text";
import HtmlPreview from "./html-preview.dom";
import { RemoteContentHold } from "./remote-content-hold";
import { useHistoryShown } from "./use-history-shown";
import { useListSettled } from "./use-list-settled";

/** The lines of code that the card shows while the block streams, or when it cannot draw it. */
const EXCERPT_LINES = 4;
const PRESS_EASING = cubicBezier(0.23, 1, 0.32, 1);
/** The picture is landscape: twice as wide as it is high. */
const PREVIEW_ASPECT = 2;
/** A wide, flat diagram is not drawn lower than this. */
const DIAGRAM_MIN_HEIGHT = 72;
/** The card is as wide as the bubble allows, as an image attachment is. */
const CARD_SIDE_SPACE = 80;
/**
 * Cap concurrently mounted inline HTML card WebViews so long chats with `recycleItems={false}` do
 * not accumulate unbounded native WebView processes. Older cards fall back to `CodeExcerpt` while
 * tapping any card still opens the full-screen preview.
 */
const MAX_LIVE_HTML_CARDS = 3;
const MAX_HTML_CARD_RETRIES = 2;

const liveHtmlCards = new Set<symbol>();
const htmlCardListeners = new Set<() => void>();

function notifyHtmlCardListeners(): void {
  for (const listener of htmlCardListeners) listener();
}

function subscribeHtmlCards(listener: () => void): () => void {
  htmlCardListeners.add(listener);
  return () => htmlCardListeners.delete(listener);
}

function claimHtmlCardSlot(id: symbol): void {
  liveHtmlCards.delete(id);
  liveHtmlCards.add(id);
  while (liveHtmlCards.size > MAX_LIVE_HTML_CARDS) {
    const oldest = liveHtmlCards.values().next().value;
    if (!oldest) break;
    liveHtmlCards.delete(oldest);
  }
  notifyHtmlCardListeners();
}

function releaseHtmlCardSlot(id: symbol): void {
  if (!liveHtmlCards.delete(id)) return;
  notifyHtmlCardListeners();
}

function useHtmlCardSlot(): boolean {
  const [slotId] = useState(() => Symbol("html-card"));
  useEffect(() => {
    claimHtmlCardSlot(slotId);
    return () => releaseHtmlCardSlot(slotId);
  }, [slotId]);
  return useSyncExternalStore(subscribeHtmlCards, () => liveHtmlCards.has(slotId));
}

/**
 * A ```html or ```mermaid block in a reply, or the page of a visual reply: a card with a header and
 * a small picture of the page or the diagram, so the block does not fill the conversation. A tap
 * opens it on a screen of its own. While the block streams, the card shows its first lines of code
 * instead. A visual reply passes its `file`, so the screen can share it.
 */
export const ChatCodePreview = memo(function ChatCodePreview({
  kind,
  text,
  language,
  streaming = false,
  file,
  remoteContent = false,
}: {
  kind: ChatPreviewKind;
  text: string;
  language?: string;
  streaming?: boolean;
  file?: CodePreviewEntry["file"];
  remoteContent?: boolean;
}) {
  const { t } = useText();
  const reducedMotion = useReducedMotion();
  // A card that mounts during a fast fling of the chat draws its page or diagram when the list slows down.
  const settled = useListSettled();
  // A web view starts only once the chat shows its history, so it does not slow the chat that opens.
  const historyShown = useHistoryShown();
  const [muted, foreground] = useThemeColor(["muted", "foreground"]);
  const [pressed, setPressed] = useState(false);
  const screen = useWindowDimensions();
  const [width, setWidth] = useState(() => Math.max(0, Math.round(screen.width - CARD_SIDE_SPACE) - 2));
  const previewHeight = Math.round(width / PREVIEW_ASPECT);
  const title = kind === "html" ? t("mobile.chat.preview.htmlTitle") : t("mobile.chat.preview.mermaidTitle");
  const lineCount = text.split("\n").length;
  const Icon = kind === "html" ? CodeXml : Workflow;
  const held = useMermaidHeld(text, remoteContent) && kind === "mermaid" && !streaming;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={t("mobile.chat.preview.openHint")}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      style={{ width: screen.width - CARD_SIDE_SPACE, maxWidth: "100%" }}
      // The picture fills the card inside its 1-point border.
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width) - 2;
        if (next > 0) setWidth((current) => (current === next ? current : next));
      }}
      onPress={() => {
        void haptics.impact("soft");
        const previewId = storeCodePreview({ kind, source: text, language, remoteContent, ...(file ? { file } : {}) });
        pushGuarded({ pathname: "/code-preview/[previewId]", params: { previewId } });
      }}
    >
      <Animated.View
        className="overflow-hidden border border-separator bg-control/50"
        style={{
          borderRadius: 18,
          borderCurve: "continuous",
          transform: [{ scale: pressed && !reducedMotion ? 0.97 : 1 }],
          transitionProperty: "transform",
          transitionDuration: 120,
          transitionTimingFunction: PRESS_EASING,
        }}
      >
        <View className="flex-row items-center gap-2.5 border-b border-separator px-3 py-2.5">
          <Icon size={18} color={String(foreground)} />
          <View className="min-w-0 shrink grow flex-row items-baseline gap-2">
            <Typography.Paragraph type="body-sm" className="shrink font-semibold text-foreground" numberOfLines={1}>
              {title}
            </Typography.Paragraph>
            <Typography.Paragraph type="body-xs" className="text-muted" numberOfLines={1}>
              {t("mobile.chat.preview.lines", { count: lineCount })}
            </Typography.Paragraph>
          </View>
          <ChevronRight size={18} color={String(muted)} />
        </View>
        {held ? (
          <RemoteContentHold
            message={t("mobile.chat.preview.diagramRemoteContent")}
            action={t("mobile.chat.preview.loadDiagram")}
            onPress={() => loadMermaidDiagram(text)}
          />
        ) : null}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {held ? null : streaming ? (
            <CodeExcerpt text={text} />
          ) : width <= 0 ? null : !settled || (kind === "html" && !historyShown) ? (
            <View style={{ height: previewHeight }} />
          ) : kind === "html" ? (
            <HtmlCardPreview text={text} title={title} height={previewHeight} />
          ) : (
            <DiagramCardPreview
              text={text}
              title={title}
              width={width}
              height={previewHeight}
              draw={historyShown}
              remoteContent={remoteContent}
            />
          )}
        </View>
      </Animated.View>
    </Pressable>
  );
});

function CodeExcerpt({ text }: { text: string }) {
  // Each line keeps its row in the block, which is a stable key while the block streams.
  const excerpt = text
    .split("\n")
    .map((line, row) => ({ line, row }))
    .filter(({ line }) => line.trim())
    .slice(0, EXCERPT_LINES);
  return (
    <View className="gap-0.5 px-3 py-2.5">
      {excerpt.map(({ line, row }, index) => (
        <Typography.Code
          key={row}
          numberOfLines={1}
          className="bg-transparent p-0 text-muted"
          // The last line fades, so the excerpt reads as the start of a longer block.
          style={{ fontSize: 12, lineHeight: 17, opacity: index === EXCERPT_LINES - 1 ? 0.45 : 1 }}
        >
          {line}
        </Typography.Code>
      ))}
    </View>
  );
}

/** The page at a phone width, scaled down to the card. It takes no touches, so the card opens it. */
function HtmlCardPreview({ text, title, height }: { text: string; title: string; height: number }) {
  const background = useThemeColor("background");
  const hasSlot = useHtmlCardSlot();
  const [generation, setGeneration] = useState(0);
  const [crashed, setCrashed] = useState(false);
  const retriesRef = useRef(0);
  if (!hasSlot || crashed) return <CodeExcerpt text={text} />;
  const recover = () => {
    if (retriesRef.current >= MAX_HTML_CARD_RETRIES) {
      setCrashed(true);
      return;
    }
    retriesRef.current += 1;
    setGeneration((current) => current + 1);
  };
  return (
    <View style={{ height }} pointerEvents="none">
      <HtmlPreview
        key={generation}
        source={text}
        title={title}
        mode="card"
        background={String(background)}
        dom={{
          ...expoGoDomOptions,
          style: { flex: 1 },
          containerStyle: { flex: 1 },
          pointerEvents: "none",
          scrollEnabled: false,
          onContentProcessDidTerminate: recover,
          onRenderProcessGone: recover,
        }}
      />
    </View>
  );
}

/**
 * The diagram from the shared renderer at the full width of the card. A tall diagram shows its
 * top and the card cuts the rest; the screen shows it whole. Until `draw`, a diagram that is not
 * drawn yet waits in its drawing state, so the renderer's web view does not start.
 */
function DiagramCardPreview({
  text,
  title,
  width,
  height,
  draw,
  remoteContent,
}: {
  text: string;
  title: string;
  width: number;
  height: number;
  draw: boolean;
  remoteContent: boolean;
}) {
  const { t } = useText();
  const { theme } = useUniwind();
  const diagram = useMermaidDiagram(text, isDarkTheme(theme), remoteContent, draw);
  if (diagram?.status === "failed" || diagram?.status === "held") return <CodeExcerpt text={text} />;
  if (!diagram || diagram.status === "drawing")
    return (
      <Skeleton
        isLoading
        accessible
        accessibilityLabel={t("mobile.chat.preview.drawing")}
        className="rounded-none"
        style={{ height }}
      />
    );
  if (!diagram.pngUrl || !diagram.width) return <CodeExcerpt text={text} />;
  const imageHeight = (width * diagram.height) / diagram.width;
  const frameHeight = Math.max(DIAGRAM_MIN_HEIGHT, Math.min(height, imageHeight));
  return (
    <View
      style={{
        height: frameHeight,
        overflow: "hidden",
        justifyContent: imageHeight < frameHeight ? "center" : "flex-start",
      }}
    >
      <Image
        source={diagram.pngUrl}
        recyclingKey={diagram.pngUrl}
        contentFit="fill"
        transition={0}
        accessibilityLabel={title}
        style={{ width, height: imageHeight }}
      />
    </View>
  );
}
