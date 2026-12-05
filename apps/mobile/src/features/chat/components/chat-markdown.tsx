import {
  type FileReferenceTone,
  fileReferenceBadge,
  fileReferenceName,
  fileReferenceTone,
  isFileReference,
} from "@openbot/brand/file-reference";
import { chatPreviewKind } from "@openbot/contracts/chat-preview";
import { chatTagReferences } from "@openbot/contracts/chat-tag-references";
import type { MobileTranslate } from "@openbot/i18n/mobile";
import { hostFileCalls } from "@openbot/team-client/host-feature-clients";
import { parseWorkspaceDeepLink, type WorkspaceLocationTarget } from "@openbot/team-client/workspace-location";
import * as Linking from "expo-linking";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Blocks from "lucide-react-native/icons/blocks";
import FileText from "lucide-react-native/icons/file-text";
import Sparkles from "lucide-react-native/icons/sparkles";
import type { Token, Tokens } from "marked";
import { Fragment, memo, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type ColorValue,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { ScrollView as GestureScrollView } from "react-native-gesture-handler";
import { UITextView } from "react-native-uitextview";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { shareLocalAttachment } from "@/features/chat/components/attachment-preview";
import { ChatLinkIcon } from "@/features/chat/components/chat-link-icon";
import {
  StreamingBlock,
  StreamingTailText,
  StreamRevealProvider,
} from "@/features/chat/components/streaming-tail-text";
import { applyWorkspaceTargetContext, navigateToWorkspaceTarget } from "@/features/links/model/incoming-links";
import { useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { openAgentChat, openChannelChat, pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useMotionPreference } from "@/shared/lib/motion";
import { currentText, useText } from "@/shared/lib/text";
import { withChatChartTables } from "../model/chat-chart-table";
import { parseFinishedChatMarkdown, parseStreamingChatMarkdown } from "../model/chat-markdown-parser";
import { plainMentionParts } from "../model/chat-mentions";
import { createReplyReveal, finishedReplyReveal } from "../model/reply-reveal";
import { ChatCodeBlock } from "./chat-code-block";
import { ChatCodePreview } from "./chat-code-preview";
import { ChatMath } from "./chat-math";
import { useChatMessageSwipeGesture } from "./chat-message-gesture";
import { type ReplyPlayback, useReplyPlayback } from "./use-reply-playback";

interface MarkdownTokenByType {
  paragraph: Tokens.Paragraph;
  heading: Tokens.Heading;
  blockquote: Tokens.Blockquote;
  list: Tokens.List;
  code: Tokens.Code;
  table: Tokens.Table;
  text: Tokens.Text;
  escape: Tokens.Escape;
  strong: Tokens.Strong;
  em: Tokens.Em;
  del: Tokens.Del;
  codespan: Tokens.Codespan;
  link: Tokens.Link;
  image: Tokens.Image;
  blockMath: MathToken;
  inlineMath: MathToken;
}

interface MathToken extends Tokens.Generic {
  type: "blockMath" | "inlineMath";
  text: string;
  display: boolean;
}

// Marked's public Token union includes extension tokens; narrow its built-in tokens here.
// Keeps the link icon on the same line as the first word of the link.
const NO_BREAK_SPACE = "\u00a0";
/** A selection that the handles still change reaches the chat after this pause. */
const SELECTION_REPORT_DELAY_MS = 80;

function tokenIs<K extends keyof MarkdownTokenByType>(token: Token, type: K): token is MarkdownTokenByType[K] {
  return token.type === type;
}

/**
 * Where a native selectable paragraph reports the text the reader selected in it. Unset where the
 * text is not a native text view: while a reply streams or reveals, in Expo Go and on Android.
 */
interface NativeSelectionTarget {
  /** Changes when the selection ends outside the paragraph, which then draws again without it. */
  generation: number;
  report: (paragraph: string, selected: string) => void;
}

interface TextPresentation {
  selectable: boolean;
  nativeSelection?: NativeSelectionTarget;
  type: "body" | "body-sm" | "h4" | "h5";
  style: TextStyle;
  offsetStyle: TextStyle;
  codeColor: ColorValue;
  codeBackground: ColorValue;
  animateTail: boolean;
  /** The reply still streams, so a preview card shows code until its block is complete. */
  streaming: boolean;
  /** The text will not change, so a code block can keep its highlight for the app run. */
  finished: boolean;
  agents: readonly MobileAgent[];
  mentionOffset: number;
  fontScale: number;
  t: MobileTranslate;
  linkFavicons: boolean;
  remoteContent: boolean;
  serverId: string;
  openWorkspaceLink: (target: WorkspaceLocationTarget) => void;
  openFileReference: (path: string) => void;
}

/** The HeroUI font size of each text type, in points, which inline math is sized against. */
const TEXT_SIZES: Record<TextPresentation["type"], number> = { body: 16, "body-sm": 14, h4: 20, h5: 18 };

function textSize(presentation: TextPresentation): number {
  return TEXT_SIZES[presentation.type] * presentation.fontScale;
}

/** Checks parsed inline tokens for shifted inline views (mentions, math, Android code chips). */
function tokensNeedInlineOffset(tokens: readonly Token[], agents: readonly MobileAgent[]): boolean {
  for (const token of tokens) {
    if (
      token.type === "agentMention" ||
      token.type === "skillMention" ||
      token.type === "memberMention" ||
      token.type === "channelMention" ||
      token.type === "inlineMath"
    ) {
      return true;
    }
    if (tokenIs(token, "codespan") && Platform.OS === "android" && isFileReference(token.text.trim())) return true;
    if (tokenIs(token, "text")) {
      if (token.tokens) {
        if (tokensNeedInlineOffset(token.tokens, agents)) return true;
      } else if (
        agents.length > 0 &&
        token.text.includes("@") &&
        plainMentionParts(token.text, agents).some((part) => part.agent)
      ) {
        return true;
      }
    } else if (tokenIs(token, "link")) {
      if (tokensNeedInlineOffset(token.tokens, NO_AGENTS)) return true;
    } else if (tokenIs(token, "strong") || tokenIs(token, "em") || tokenIs(token, "del")) {
      if (tokensNeedInlineOffset(token.tokens, agents)) return true;
    }
  }
  return false;
}

// The inline badge is shifted to align its label with native text. Reserve the
// same space in the owning text view so its last line does not clip the capsule.
function textContainerStyle(tokens: readonly Token[], presentation: TextPresentation): TextStyle {
  return tokensNeedInlineOffset(tokens, presentation.agents) ? presentation.offsetStyle : presentation.style;
}

/**
 * Android puts the bottom of a view inside text on the text baseline, so a chip sits too high. It
 * moves down by the descender, as a mention does.
 */
function inlineChipStyle(presentation: TextPresentation): ViewStyle | undefined {
  return Platform.OS === "android" ? { transform: [{ translateY: presentation.mentionOffset }] } : undefined;
}

/** Joins the type badge of a file to the first characters of its name, so a line never ends between them. */
const WORD_JOINER = "\u2060";

function webLink(href: string): string | null {
  try {
    const url = new URL(href);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

interface ResolvedMessageLink {
  url: string;
  workspaceTarget: WorkspaceLocationTarget | null;
}

function resolveMessageLink(href: string): ResolvedMessageLink | null {
  const workspaceTarget = parseWorkspaceDeepLink(href);
  if (workspaceTarget) return { url: href.trim(), workspaceTarget };
  const url = webLink(href);
  return url ? { url, workspaceTarget: null } : null;
}

// Source positions remain stable as the last token grows during streaming.
function sourceEntries<T>(values: T[], source: (value: T) => string) {
  let offset = 0;
  return values.map((value) => {
    const entry = { value, offset };
    offset += source(value).length + 1;
    return entry;
  });
}

/** The colour family of each file tone, as the desktop `data-file-tone` rules use them. */
const FILE_TONE_COLORS: Record<FileReferenceTone, [string, string]> = {
  source: ["--openbot-file-blue", "--openbot-file-blue-soft"],
  script: ["--openbot-file-yellow", "--openbot-file-yellow-soft"],
  markup: ["--openbot-file-orange", "--openbot-file-orange-soft"],
  style: ["--openbot-file-teal", "--openbot-file-teal-soft"],
  data: ["--openbot-file-green", "--openbot-file-green-soft"],
  document: ["--openbot-file-red", "--openbot-file-red-soft"],
  media: ["--openbot-file-pink", "--openbot-file-pink-soft"],
  default: ["--openbot-file-default", "--openbot-file-default-soft"],
};

/**
 * Inline code that names a file, drawn as the desktop file reference: a type badge and the name
 * in the colour of its file family. Tapping resolves the file on the host and opens/shares it.
 */
function FileReference({ text, presentation }: { text: string; presentation: TextPresentation }) {
  const filePath = text.trim();
  const name = fileReferenceName(filePath);
  const [color, soft] = useCSSVariable(FILE_TONE_COLORS[fileReferenceTone(name)]);
  const small = presentation.type === "body-sm";
  const open = () => presentation.openFileReference(filePath);
  const label = presentation.t("mobile.chat.attachment.openOrSave", { name });
  if (Platform.OS === "android") {
    // Android does not move a view that is wider than the rest of the line to the next line, so a long
    // path was cut at the edge of the message. Only the small badge is a view; the name is text of the
    // paragraph and wraps as text does.
    return (
      <>
        <Pressable
          collapsable={false}
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={open}
          className="pl-0.5 pr-1"
          style={inlineChipStyle(presentation)}
        >
          <FileBadge name={name} color={String(color)} soft={String(soft)} />
        </Pressable>
        <Text
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={open}
          style={{ color: String(color), fontWeight: "600", ...(small ? { fontSize: 12 } : null) }}
        >
          {`${WORD_JOINER}${filePath}`}
        </Text>
      </>
    );
  }
  return (
    <Pressable
      collapsable={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={open}
      className="max-w-full shrink flex-row items-center gap-1 self-start px-0.5"
      style={({ pressed }) => (pressed ? { opacity: 0.65 } : undefined)}
    >
      <FileBadge name={name} color={String(color)} soft={String(soft)} />
      <Typography
        selectable={presentation.selectable || Boolean(presentation.nativeSelection)}
        numberOfLines={1}
        ellipsizeMode="middle"
        type={small ? "body-xs" : presentation.type}
        className="shrink"
        style={{ ...presentation.style, color: String(color), fontWeight: "600" }}
      >
        {filePath}
      </Typography>
    </Pressable>
  );
}

/** The type of a file, as two or three letters or a document icon, on the soft colour of its family. */
function FileBadge({ name, color, soft }: { name: string; color: string; soft: string }) {
  const badge = fileReferenceBadge(name);
  return (
    <View className="h-4 min-w-4 items-center justify-center rounded px-0.5" style={{ backgroundColor: soft }}>
      {badge ? (
        <Typography style={{ color, fontSize: 8, lineHeight: 10, fontWeight: "800" }}>{badge}</Typography>
      ) : (
        <FileText size={11} color={color} strokeWidth={2} />
      )}
    </View>
  );
}

const CODE_FONT = Platform.OS === "ios" ? "Menlo" : "monospace";

function CodeSpan({ text, presentation }: { text: string; presentation: TextPresentation }) {
  if (isFileReference(text.trim())) return <FileReference text={text} presentation={presentation} />;
  const small = presentation.type === "body-sm";
  return (
    <Text
      style={{
        ...presentation.style,
        color: presentation.codeColor,
        backgroundColor: presentation.codeBackground,
        fontFamily: CODE_FONT,
        fontSize: small ? 12 : 14,
      }}
    >
      {`${NO_BREAK_SPACE}${text}${NO_BREAK_SPACE}`}
    </Text>
  );
}

/**
 * The size of a mention chip: as tall as its letters, not as the line, so it does not push the line
 * apart. The label is one point smaller than the text. Native inline views sit on the baseline with
 * their bottom edge, so the chip moves down until it is centred on the letters around it.
 */
function mentionChip(presentation: TextPresentation) {
  const size = TEXT_SIZES[presentation.type] - 1;
  const lineHeight = Math.round(size * 1.25);
  const padding = 1;
  // The chip's middle goes on the middle of the letters around it, a little under half the text size
  // above their baseline (set on a device); the chip's bottom edge starts on that baseline.
  const below = (lineHeight + padding * 2) / 2 - TEXT_SIZES[presentation.type] * 0.45;
  return {
    label: { ...presentation.style, fontSize: size, lineHeight },
    mark: (size + 1) * presentation.fontScale,
    style: {
      paddingVertical: padding * presentation.fontScale,
      transform: [{ translateY: below * presentation.fontScale }],
      borderCurve: "circular" as const,
    },
  };
}

function AgentMention({ agent, presentation }: { agent: MobileAgent; presentation: TextPresentation }) {
  const chip = mentionChip(presentation);
  return (
    <Pressable
      collapsable={false}
      accessibilityRole="link"
      accessibilityLabel={presentation.t("mobile.chat.exchange.openChat", { name: agent.name })}
      onPress={() => {
        void haptics.selection();
        openAgentChat(agent.id);
      }}
      className="max-w-full flex-row items-center gap-1 rounded-full bg-control/30 pr-1.5 pl-1"
      style={({ pressed }) => [chip.style, pressed ? { opacity: 0.65 } : undefined]}
    >
      <BloubAvatarThumbnail
        agentId={agent.id}
        serverId={agent.serverId}
        hue={agent.avatarHue}
        seed={agent.avatarSeed}
        size={chip.mark}
      />
      <Typography type={presentation.type} style={chip.label} className="shrink">
        {agent.name}
      </Typography>
    </Pressable>
  );
}

/**
 * A skill or an app that a message names: the same chip as an agent mention, with the skill or app mark
 * for the avatar, as the desktop chip has.
 */
function SkillMention({ name, app, presentation }: { name: string; app: boolean; presentation: TextPresentation }) {
  const Mark = app ? Blocks : Sparkles;
  const chip = mentionChip(presentation);
  return (
    <View
      collapsable={false}
      className="max-w-full flex-row items-center gap-1 rounded-full bg-control/30 pr-1.5 pl-1"
      style={chip.style}
    >
      <Mark
        color={presentation.style.color === undefined ? undefined : String(presentation.style.color)}
        size={chip.mark - 2 * presentation.fontScale}
        strokeWidth={2}
      />
      <Typography type={presentation.type} style={chip.label} className="shrink">
        {name}
      </Typography>
    </View>
  );
}

/** A member or channel reference chip (`@[Ana](member:...)` or `#[general](channel:...)`). */
function TagReferenceMention({
  prefix,
  name,
  channelId,
  presentation,
}: {
  prefix: "@" | "#";
  name: string;
  channelId?: string;
  presentation: TextPresentation;
}) {
  const chip = mentionChip(presentation);
  if (channelId && presentation.serverId) {
    return (
      <Pressable
        collapsable={false}
        accessibilityRole="link"
        accessibilityLabel={presentation.t("workspace.sidebar.publicChannel", { name })}
        onPress={() => {
          void haptics.selection();
          openChannelChat(channelId, presentation.serverId);
        }}
        className="max-w-full flex-row items-center rounded-full bg-control/30 px-1.5"
        style={({ pressed }) => [chip.style, pressed ? { opacity: 0.65 } : undefined]}
      >
        <Typography type={presentation.type} style={chip.label} className="shrink">
          {`${prefix}${name}`}
        </Typography>
      </Pressable>
    );
  }
  return (
    <View
      collapsable={false}
      className="max-w-full flex-row items-center rounded-full bg-control/30 px-1.5"
      style={chip.style}
    >
      <Typography type={presentation.type} style={chip.label} className="shrink">
        {`${prefix}${name}`}
      </Typography>
    </View>
  );
}

function openMessageLink(url: string, openWorkspaceLink: (target: WorkspaceLocationTarget) => void): void {
  void haptics.impact("soft");
  const workspaceTarget = parseWorkspaceDeepLink(url);
  if (workspaceTarget) {
    openWorkspaceLink(workspaceTarget);
    return;
  }
  void Linking.openURL(url).catch((error: unknown) => {
    void haptics.notification("error");
    const { t } = currentText();
    showFailureAlert(
      error,
      "browser",
      t("mobile.chat.markdown.linkFailedTitle"),
      t("mobile.chat.markdown.linkFailedMessage"),
    );
  });
}

/**
 * The inline tokens of a block, always drawn inside the block's text. A nested text takes the size,
 * line height and font of the text around it, so a span needs only what it changes. It is a plain
 * native text span, not a HeroUI `Typography`: a long reply has hundreds of spans, and each
 * `Typography` adds four components and its class names to every row the chat mounts.
 */
function inline(tokens: Token[], presentation: TextPresentation): ReactNode {
  return sourceEntries(tokens, (token) => token.raw).map(({ value: token, offset }) => {
    if (token.type === "agentMention") {
      const reference = chatTagReferences(token.raw)[0];
      const agent = presentation.agents.find((candidate) => candidate.id === reference?.id);
      if (!agent) return <Text key={offset} style={presentation.style}>{`@${reference?.name ?? "Agent"}`}</Text>;
      return <AgentMention key={offset} agent={agent} presentation={presentation} />;
    }
    if (token.type === "skillMention") {
      const reference = chatTagReferences(token.raw)[0];
      return (
        <SkillMention
          key={offset}
          name={reference?.name ?? ""}
          app={reference?.kind === "mcp"}
          presentation={presentation}
        />
      );
    }
    if (token.type === "memberMention" || token.type === "channelMention") {
      const reference = chatTagReferences(token.raw)[0];
      return (
        <TagReferenceMention
          key={offset}
          prefix={token.type === "channelMention" ? "#" : "@"}
          name={reference?.name ?? ""}
          channelId={reference?.kind === "channel" ? reference.id : undefined}
          presentation={presentation}
        />
      );
    }
    if (token.type === "br") return "\n";
    // The list row draws the task mark, so the checkbox token adds nothing.
    if (token.type === "checkbox") return null;
    if (tokenIs(token, "inlineMath")) {
      return (
        <ChatMath
          key={offset}
          tex={token.text}
          display={token.display}
          block={false}
          textSize={textSize(presentation)}
          color={presentation.style.color}
          fallback={<CodeSpan text={token.raw} presentation={presentation} />}
        />
      );
    }
    if (tokenIs(token, "text")) {
      if (token.tokens) return inline(token.tokens, presentation);
      return (
        <Fragment key={offset}>
          {sourceEntries(plainMentionParts(token.text, presentation.agents), (part) => part.text).map(
            ({ value: part, offset: partOffset }) =>
              part.agent ? (
                <AgentMention key={partOffset} agent={part.agent} presentation={presentation} />
              ) : presentation.animateTail ? (
                <StreamingTailText
                  key={partOffset}
                  body={part.text}
                  enabled
                  type={presentation.type}
                  style={presentation.style}
                />
              ) : (
                // Text that does not animate is a plain string of the block's text.
                part.text
              ),
          )}
        </Fragment>
      );
    }
    if (tokenIs(token, "escape")) return token.text;
    if (tokenIs(token, "codespan")) {
      return <CodeSpan key={offset} text={token.text} presentation={presentation} />;
    }
    if (tokenIs(token, "strong") || tokenIs(token, "em") || tokenIs(token, "del")) {
      const style: TextStyle = {
        ...presentation.style,
        ...(token.type === "strong"
          ? { fontWeight: "700" }
          : token.type === "em"
            ? { fontStyle: "italic" }
            : { textDecorationLine: "line-through" }),
      };
      return (
        <Text key={offset} style={style}>
          {inline(token.tokens, { ...presentation, style })}
        </Text>
      );
    }
    if (tokenIs(token, "link") || tokenIs(token, "image")) {
      const resolved = resolveMessageLink(token.href);
      const label = tokenIs(token, "image")
        ? token.text || presentation.t("mobile.chat.markdown.image")
        : inline(token.tokens, { ...presentation, agents: [] });
      if (!resolved) return <Fragment key={offset}>{label}</Fragment>;
      const open = () => openMessageLink(resolved.url, presentation.openWorkspaceLink);
      return (
        <Text
          key={offset}
          style={presentation.style}
          accessibilityRole="link"
          accessibilityHint={resolved.url}
          onPress={open}
        >
          {tokenIs(token, "link") ? (
            <>
              <ChatLinkIcon
                url={resolved.url}
                favicon={presentation.linkFavicons && !resolved.workspaceTarget}
                color={presentation.style.color}
                compact={presentation.type === "body-sm"}
              />
              {NO_BREAK_SPACE}
            </>
          ) : null}
          <Text style={{ ...presentation.style, textDecorationLine: "underline" }} onPress={open}>
            {label}
          </Text>
        </Text>
      );
    }
    // HTML remains inert text; Markdown images are opened only after an explicit tap.
    return token.raw;
  });
}

/** The HeroUI text types as plain styles: a native text view takes no class names. */
const NATIVE_TEXT_STYLES: Record<TextPresentation["type"], TextStyle> = {
  body: { fontSize: 16, lineHeight: 28 },
  "body-sm": { fontSize: 14, lineHeight: 24 },
  h4: { fontSize: 20, lineHeight: 28, letterSpacing: -0.5 },
  h5: { fontSize: 18, lineHeight: 28, letterSpacing: -0.45 },
};

/**
 * A part of a native paragraph, in the order the text view draws it. An inline view, such as a
 * mention or a code chip, takes one character in the text view and gives its own text to a quote.
 */
interface SelectableSegment {
  length: number;
  text: string;
}

function selectedSegmentsText(segments: readonly SelectableSegment[], start: number, end: number): string {
  let offset = 0;
  let selected = "";
  for (const segment of segments) {
    const from = Math.max(start, offset);
    const to = Math.min(end, offset + segment.length);
    if (from < to) {
      selected +=
        segment.length === segment.text.length ? segment.text.slice(from - offset, to - offset) : segment.text;
    }
    offset += segment.length;
  }
  return selected;
}

/**
 * The inline tokens as children of a native text view, with the same look as `inline`. Strings and
 * nested `UITextView`s are text; any other view is an inline view. The text view cannot hold a
 * fragment, so this returns a flat list, and it records each part in `segments` in drawing order.
 */
function selectableInline(tokens: Token[], presentation: TextPresentation, segments: SelectableSegment[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  const text = (value: string) => {
    if (!value) return;
    segments.push({ length: value.length, text: value });
    nodes.push(value);
  };
  const inlineView = (node: ReactNode, quote: string) => {
    segments.push({ length: 1, text: quote });
    nodes.push(node);
  };
  for (const { value: token, offset } of sourceEntries(tokens, (entry) => entry.raw)) {
    if (token.type === "agentMention") {
      const reference = chatTagReferences(token.raw)[0];
      const agent = presentation.agents.find((candidate) => candidate.id === reference?.id);
      if (agent) inlineView(<AgentMention key={offset} agent={agent} presentation={presentation} />, `@${agent.name}`);
      else text(`@${reference?.name ?? "Agent"}`);
    } else if (token.type === "skillMention") {
      const reference = chatTagReferences(token.raw)[0];
      const name = reference?.name ?? "";
      inlineView(
        <SkillMention key={offset} name={name} app={reference?.kind === "mcp"} presentation={presentation} />,
        `@${name}`,
      );
    } else if (token.type === "memberMention" || token.type === "channelMention") {
      const reference = chatTagReferences(token.raw)[0];
      const name = reference?.name ?? "";
      const prefix = token.type === "channelMention" ? "#" : "@";
      inlineView(
        <TagReferenceMention
          key={offset}
          prefix={prefix}
          name={name}
          channelId={reference?.kind === "channel" ? reference.id : undefined}
          presentation={presentation}
        />,
        `${prefix}${name}`,
      );
    } else if (token.type === "br") {
      text("\n");
    } else if (token.type === "checkbox") {
      // The list row draws the task mark.
    } else if (tokenIs(token, "inlineMath")) {
      // One view, so the formula is one character whether it draws or falls back to code.
      inlineView(
        <View key={offset} collapsable={false} className="flex-row flex-wrap">
          <ChatMath
            tex={token.text}
            display={token.display}
            block={false}
            textSize={textSize(presentation)}
            color={presentation.style.color}
            fallback={<CodeSpan text={token.raw} presentation={presentation} />}
          />
        </View>,
        token.raw,
      );
    } else if (tokenIs(token, "text")) {
      if (token.tokens) {
        nodes.push(...selectableInline(token.tokens, presentation, segments));
      } else {
        for (const part of plainMentionParts(token.text, presentation.agents)) {
          if (part.agent) {
            inlineView(
              <AgentMention key={`${offset}:${segments.length}`} agent={part.agent} presentation={presentation} />,
              `@${part.agent.name}`,
            );
          } else {
            text(part.text);
          }
        }
      }
    } else if (tokenIs(token, "escape")) {
      text(token.text);
    } else if (tokenIs(token, "codespan")) {
      if (isFileReference(token.text.trim())) {
        inlineView(<FileReference key={offset} text={token.text} presentation={presentation} />, token.text.trim());
      } else {
        const small = presentation.type === "body-sm";
        segments.push(
          { length: 1, text: "" },
          { length: token.text.length, text: token.text },
          { length: 1, text: "" },
        );
        nodes.push(
          <UITextView
            key={offset}
            style={{
              ...presentation.style,
              color: presentation.codeColor,
              backgroundColor: presentation.codeBackground,
              fontFamily: CODE_FONT,
              fontSize: small ? 12 : 14,
            }}
          >
            {`${NO_BREAK_SPACE}${token.text}${NO_BREAK_SPACE}`}
          </UITextView>,
        );
      }
    } else if (tokenIs(token, "strong") || tokenIs(token, "em") || tokenIs(token, "del")) {
      const style: TextStyle = {
        ...presentation.style,
        ...(token.type === "strong"
          ? { fontWeight: "700" }
          : token.type === "em"
            ? { fontStyle: "italic" }
            : { textDecorationLine: "line-through" }),
      };
      nodes.push(
        <UITextView key={offset} style={style}>
          {selectableInline(token.tokens, { ...presentation, style }, segments)}
        </UITextView>,
      );
    } else if (tokenIs(token, "link") || tokenIs(token, "image")) {
      const resolved = resolveMessageLink(token.href);
      const icon: ReactNode[] = [];
      const label: ReactNode[] = [];
      if (resolved && tokenIs(token, "link")) {
        segments.push({ length: 1, text: "" }, { length: 1, text: NO_BREAK_SPACE });
        icon.push(
          <ChatLinkIcon
            key="icon"
            url={resolved.url}
            favicon={presentation.linkFavicons && !resolved.workspaceTarget}
            color={presentation.style.color}
            compact={presentation.type === "body-sm"}
          />,
          NO_BREAK_SPACE,
        );
      }
      if (tokenIs(token, "image")) {
        const name = token.text || presentation.t("mobile.chat.markdown.image");
        segments.push({ length: name.length, text: name });
        label.push(name);
      } else {
        label.push(...selectableInline(token.tokens, { ...presentation, agents: [] }, segments));
      }
      if (!resolved) {
        nodes.push(...label);
      } else {
        const open = () => openMessageLink(resolved.url, presentation.openWorkspaceLink);
        nodes.push(
          <UITextView key={offset} style={presentation.style} onPress={open}>
            {icon}
            <UITextView key="label" style={{ ...presentation.style, textDecorationLine: "underline" }} onPress={open}>
              {label}
            </UITextView>
          </UITextView>,
        );
      }
    } else {
      // HTML remains inert text.
      text(token.raw);
    }
  }
  return nodes;
}

/**
 * A paragraph or a heading as a native iOS text view: a touch and hold selects the word under the
 * finger, the handles change the range, and the formatting stays as it is drawn.
 */
const SelectableParagraph = memo(function SelectableParagraph({
  tokens,
  presentation,
  style,
  heading = false,
}: {
  tokens: Token[];
  presentation: TextPresentation & { nativeSelection: NativeSelectionTarget };
  style: TextStyle;
  heading?: boolean;
}) {
  const paragraph = useId();
  const segments: SelectableSegment[] = [];
  const children = selectableInline(tokens, presentation, segments);
  const report = presentation.nativeSelection.report;
  return (
    <UITextView
      // A new generation draws the paragraph again, which ends a selection that is still in it.
      key={presentation.nativeSelection.generation}
      uiTextView
      selectable
      accessibilityRole={heading ? "header" : undefined}
      style={[NATIVE_TEXT_STYLES[presentation.type], style]}
      onSelectionChange={({ nativeEvent }) =>
        report(
          paragraph,
          nativeEvent.start === nativeEvent.end
            ? ""
            : selectedSegmentsText(segments, nativeEvent.start, nativeEvent.end),
        )
      }
    >
      {children}
    </UITextView>
  );
});

function MarkdownTable({ token, presentation }: { token: Tokens.Table; presentation: TextPresentation }) {
  const swipeGesture = useChatMessageSwipeGesture();
  const scrollMetrics = useRef({ viewport: 0, content: 0 });
  const [scrollable, setScrollable] = useState(false);
  const updateScrollable = useCallback(() => {
    const next = scrollMetrics.current.content > scrollMetrics.current.viewport + 1;
    setScrollable((current) => (current === next ? current : next));
  }, []);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      scrollMetrics.current.viewport = event.nativeEvent.layout.width;
      updateScrollable();
    },
    [updateScrollable],
  );
  const handleContentSizeChange = useCallback(
    (contentWidth: number) => {
      scrollMetrics.current.content = contentWidth;
      updateScrollable();
    },
    [updateScrollable],
  );
  const content = (
    <View>
      {sourceEntries([token.header, ...token.rows], (row) => row.map((cell) => cell.text).join("|")).map(
        ({ value: row, offset: rowOffset }) => (
          <View key={rowOffset} className="flex-row border-b border-separator">
            {sourceEntries(row, (cell) => cell.text).map(({ value: cell, offset: cellOffset }) => {
              const cellStyle: TextStyle = {
                ...textContainerStyle(cell.tokens, presentation),
                textAlign: cell.align ?? "left",
                fontWeight: cell.header ? "600" : "400",
              };
              const { nativeSelection } = presentation;
              return (
                <View key={cellOffset} className="w-44 px-2 py-2">
                  {nativeSelection ? (
                    <SelectableParagraph
                      tokens={cell.tokens}
                      presentation={{ ...presentation, nativeSelection }}
                      style={cellStyle}
                    />
                  ) : (
                    <Typography selectable={presentation.selectable} type={presentation.type} style={cellStyle}>
                      {inline(cell.tokens, presentation)}
                    </Typography>
                  )}
                </View>
              );
            })}
          </View>
        ),
      )}
    </View>
  );
  if (swipeGesture) {
    return (
      <GestureScrollView
        horizontal
        alwaysBounceHorizontal={false}
        nestedScrollEnabled
        disallowInterruption={scrollable}
        block={scrollable ? swipeGesture : undefined}
        onLayout={handleLayout}
        onContentSizeChange={handleContentSizeChange}
        style={{ flexGrow: 0, flexShrink: 0 }}
      >
        {content}
      </GestureScrollView>
    );
  }
  return (
    <ScrollView horizontal alwaysBounceHorizontal={false} nestedScrollEnabled style={{ flexGrow: 0, flexShrink: 0 }}>
      {content}
    </ScrollView>
  );
}

function MarkdownBlocks({ tokens, presentation }: { tokens: Token[]; presentation: TextPresentation }) {
  return (
    <View className="min-w-0 gap-3">
      {sourceEntries(tokens, (token) => token.raw).map(({ value: token, offset }) => (
        <MarkdownBlock key={offset} token={token} presentation={presentation} />
      ))}
    </View>
  );
}

const MarkdownBlock = memo(function MarkdownBlock({
  token,
  presentation,
}: {
  token: Token;
  presentation: TextPresentation;
}) {
  // Keep StreamingBlock mounted across the streaming -> finished transition so code, preview,
  // and math blocks keep their scroll positions, WebViews, and highlight state.
  const [mountedStreaming] = useState(() => !presentation.finished);
  // The list row draws the task mark, so the checkbox token adds nothing.
  if (token.type === "space" || token.type === "def" || token.type === "checkbox") return null;
  if (tokenIs(token, "paragraph") || tokenIs(token, "text")) {
    const inlineTokens = token.tokens ?? [{ type: "text", raw: token.text, text: token.text, escaped: false }];
    const containerStyle = textContainerStyle(inlineTokens, presentation);
    const { nativeSelection } = presentation;
    if (nativeSelection) {
      return (
        <SelectableParagraph
          tokens={inlineTokens}
          presentation={{ ...presentation, nativeSelection }}
          style={containerStyle}
        />
      );
    }
    return (
      <Typography selectable={presentation.selectable} type={presentation.type} style={containerStyle}>
        {token.tokens ? inline(token.tokens, presentation) : token.text}
      </Typography>
    );
  }
  if (tokenIs(token, "heading")) {
    const heading: TextPresentation = { ...presentation, type: token.depth <= 2 ? "h4" : "h5" };
    const containerStyle = textContainerStyle(token.tokens, presentation);
    const { nativeSelection } = heading;
    if (nativeSelection) {
      return (
        <SelectableParagraph
          heading
          tokens={token.tokens}
          presentation={{ ...heading, nativeSelection }}
          style={containerStyle}
        />
      );
    }
    return (
      <Typography.Heading
        selectable={presentation.selectable}
        type={heading.type === "h4" ? "h4" : "h5"}
        style={containerStyle}
      >
        {inline(token.tokens, heading)}
      </Typography.Heading>
    );
  }
  if (tokenIs(token, "blockMath") || (tokenIs(token, "code") && token.lang?.trim().toLowerCase() === "math")) {
    const content = (
      <ChatMath
        tex={token.text}
        display
        block
        textSize={textSize(presentation)}
        color={presentation.style.color}
        fallback={
          <ChatCodeBlock
            selectable={presentation.selectable || Boolean(presentation.nativeSelection)}
            text={token.text}
            language="latex"
            finished={presentation.finished}
          />
        }
      />
    );
    return mountedStreaming || !presentation.finished ? (
      <StreamingBlock enabled={presentation.animateTail}>{content}</StreamingBlock>
    ) : (
      content
    );
  }
  if (tokenIs(token, "code")) {
    const preview = chatPreviewKind(token.lang);
    const content = preview ? (
      <ChatCodePreview
        kind={preview}
        text={token.text}
        language={token.lang}
        streaming={presentation.streaming}
        remoteContent={presentation.remoteContent}
      />
    ) : (
      <ChatCodeBlock
        selectable={presentation.selectable || Boolean(presentation.nativeSelection)}
        text={token.text}
        language={token.lang}
        finished={presentation.finished}
      />
    );
    return mountedStreaming || !presentation.finished ? (
      <StreamingBlock enabled={presentation.animateTail}>{content}</StreamingBlock>
    ) : (
      content
    );
  }
  if (tokenIs(token, "blockquote")) {
    return (
      <View className="border-l-2 border-separator pl-3">
        <MarkdownBlocks tokens={token.tokens} presentation={presentation} />
      </View>
    );
  }
  if (tokenIs(token, "list")) {
    return (
      <View className="gap-2">
        {sourceEntries(token.items, (item) => item.raw).map(({ value: item, offset: itemOffset }, itemIndex) => (
          <View key={itemOffset} className="flex-row items-start gap-2">
            <Typography type={presentation.type} style={presentation.style}>
              {item.task ? (item.checked ? "☑" : "☐") : token.ordered ? `${Number(token.start) + itemIndex}.` : "•"}
            </Typography>
            <View className="min-w-0 shrink">
              <MarkdownBlocks tokens={item.tokens} presentation={presentation} />
            </View>
          </View>
        ))}
      </View>
    );
  }
  if (tokenIs(token, "table")) {
    return <MarkdownTable token={token} presentation={presentation} />;
  }
  if (token.type === "hr") return <View className="h-px bg-separator" />;
  const { nativeSelection } = presentation;
  if (nativeSelection) {
    return (
      <SelectableParagraph
        tokens={[{ type: "text", raw: token.raw, text: token.raw, escaped: false }]}
        presentation={{ ...presentation, nativeSelection }}
        style={presentation.style}
      />
    );
  }
  return (
    <Typography selectable={presentation.selectable} type={presentation.type} style={presentation.style}>
      {token.raw}
    </Typography>
  );
});

const NO_AGENTS: readonly MobileAgent[] = [];
const EMPTY_WORDS: string[] = [];

export const ChatMarkdown = memo(function ChatMarkdown({
  body,
  color,
  compact = false,
  streaming = false,
  animationEnabled = true,
  playback,
  selectable = true,
  agents = NO_AGENTS,
  serverId,
  agentId = null,
  nativeSelection,
  finished = false,
  linkFavicons = true,
  remoteContent = false,
}: {
  body: string;
  color: ColorValue | undefined;
  compact?: boolean;
  streaming?: boolean;
  /** The text will not change, so its parse is shared across mounts. */
  finished?: boolean;
  animationEnabled?: boolean;
  playback?: ReplyPlayback;
  selectable?: boolean;
  agents?: readonly MobileAgent[];
  /** Server owning this conversation, used for `#channel` navigation and opening referenced files. */
  serverId?: string;
  /** Agent whose message this is, used to resolve relative workspace file references. */
  agentId?: string | null;
  /**
   * Draws the text as native selectable text views, and reports the text selected in the message,
   * or an empty string when the selection ends. A new `generation` ends a selection from outside.
   */
  nativeSelection?: { generation: number; onSelect: (selected: string) => void };
  /**
   * False shows only the link symbol, so that no linked site is asked for its favicon. Use it for
   * text that another person wrote, such as the instructions of a marketplace skill.
   */
  linkFavicons?: boolean;
  /** Whether remote content (favicons, remote diagram images, HTML page scripts) may load automatically. */
  remoteContent?: boolean;
}) {
  const textReveal = useMotionPreference("textReveal");
  const { fontScale } = useWindowDimensions();
  const { t, format, errorMessage } = useText();
  const effectiveAgents = body.includes("@") ? agents : NO_AGENTS;
  const needsReveal = streaming || Boolean(playback?.enabled);
  const tokens = useMemo(
    () =>
      withChatChartTables(finished ? parseFinishedChatMarkdown(body) : parseStreamingChatMarkdown(body), format.number),
    [body, finished, format],
  );
  const reveal = useMemo(
    () =>
      needsReveal
        ? finished
          ? finishedReplyReveal(tokens)
          : createReplyReveal(tokens)
        : { words: EMPTY_WORDS, at: () => tokens },
    [tokens, finished, needsReveal],
  );
  const { tokens: visibleTokens, flushed } = useReplyPlayback(reveal, needsReveal ? playback : undefined);
  const [codeColor, codeBackground] = useThemeColor(["foreground", "default"]);
  const workspace = useMobileWorkspaceReader();
  const resolvedServerId = serverId ?? effectiveAgents[0]?.serverId ?? workspace().activeServer.id;
  const openWorkspaceLink = useCallback(
    (target: WorkspaceLocationTarget) => {
      const targetServerId = applyWorkspaceTargetContext(target, workspace());
      navigateToWorkspaceTarget(target, targetServerId, "in-app");
    },
    [workspace],
  );
  const openingFilesRef = useRef(new Set<string>());
  const openFileReference = useCallback(
    (path: string) => {
      if (!resolvedServerId || openingFilesRef.current.has(path)) return;
      openingFilesRef.current.add(path);
      void haptics.selection();
      void (async () => {
        try {
          const target = await hostFileCalls(() => workspace().teamApi(resolvedServerId)).openFileReference({
            agentId: agentId ?? null,
            path,
          });
          if (target.kind === "folder") {
            if (agentId) {
              pushGuarded({
                pathname: "/agent-info/[agentId]/files",
                params: { agentId, serverId: resolvedServerId },
              });
              return;
            }
            showFailureAlert(
              new Error(target.path),
              "turn",
              t("mobile.chat.attachment.openFailed"),
              t("mobile.chat.tryAgain"),
            );
            return;
          }
          const downloaded = await workspace().downloadAttachment(resolvedServerId, target.attachment.id);
          await shareLocalAttachment(downloaded);
        } catch (error: unknown) {
          void haptics.notification("error");
          showFailureAlert(
            error,
            "turn",
            t("mobile.chat.attachment.openFailed"),
            errorMessage(error, t("mobile.chat.tryAgain")),
          );
        } finally {
          openingFilesRef.current.delete(path);
        }
      })();
    },
    [agentId, errorMessage, resolvedServerId, t, workspace],
  );
  // A reply turns into native text views once it has stopped streaming and its words have all
  // shown, so the reveal keeps its fading words. The views then hold the same text in place.
  const revealed =
    !streaming &&
    (!playback?.enabled || (playback.complete && (playback.progress.get(playback.id) ?? 0) >= reveal.words.length));
  const generation = nativeSelection?.generation;
  const onSelect = nativeSelection?.onSelect;
  const selectionReport = useRef<{ paragraph: string | null; timer?: ReturnType<typeof setTimeout> }>({
    paragraph: null,
  });
  useEffect(() => () => clearTimeout(selectionReport.current.timer), []);
  const nativeTarget = useMemo<NativeSelectionTarget | undefined>(() => {
    if (generation === undefined || !onSelect) return undefined;
    return {
      generation,
      // One paragraph holds the selection at a time. Dragging a handle reports on each step, so
      // the text reaches the chat after a short pause; the end of a selection reaches it at once.
      report: (paragraph, selected) => {
        const state = selectionReport.current;
        clearTimeout(state.timer);
        if (selected) {
          state.paragraph = paragraph;
          state.timer = setTimeout(() => onSelect(selected), SELECTION_REPORT_DELAY_MS);
        } else if (state.paragraph === paragraph) {
          state.paragraph = null;
          onSelect("");
        }
      },
    };
  }, [generation, onSelect]);
  const animateTail = (streaming || (Boolean(playback?.enabled) && !flushed)) && animationEnabled && textReveal;
  const nativeSelectionTarget = revealed ? nativeTarget : undefined;
  // One object while its values stay, so each block keeps its memo when the message renders again.
  const presentation = useMemo<TextPresentation>(() => {
    const baseStyle: TextStyle = { color: color ?? codeColor };
    const mentionOffset = 4 * fontScale;
    return {
      selectable,
      type: compact ? "body-sm" : "body",
      style: baseStyle,
      offsetStyle: { ...baseStyle, paddingBottom: mentionOffset, overflow: "visible" },
      codeColor,
      codeBackground,
      agents: effectiveAgents,
      mentionOffset,
      fontScale,
      t,
      streaming,
      finished,
      animateTail,
      nativeSelection: nativeSelectionTarget,
      linkFavicons: linkFavicons && remoteContent,
      remoteContent,
      serverId: resolvedServerId,
      openWorkspaceLink,
      openFileReference,
    };
  }, [
    linkFavicons,
    remoteContent,
    resolvedServerId,
    openWorkspaceLink,
    openFileReference,
    selectable,
    compact,
    color,
    codeColor,
    codeBackground,
    effectiveAgents,
    fontScale,
    t,
    streaming,
    finished,
    animateTail,
    nativeSelectionTarget,
  ]);
  const [mountedWithReveal] = useState(() => needsReveal);
  const blocks = <MarkdownBlocks tokens={visibleTokens} presentation={presentation} />;
  return needsReveal || mountedWithReveal ? <StreamRevealProvider>{blocks}</StreamRevealProvider> : blocks;
});
