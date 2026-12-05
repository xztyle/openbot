import { type ConversationReaction, MESSAGE_REACTIONS } from "@openbot/contracts/ipc";
import * as Clipboard from "expo-clipboard";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import Copy from "lucide-react-native/icons/copy";
import SmilePlus from "lucide-react-native/icons/face-slightly-smiling-plus";
import Plus from "lucide-react-native/icons/plus";
import Reply from "lucide-react-native/icons/reply";
import Square from "lucide-react-native/icons/square";
import TextSelect from "lucide-react-native/icons/square-dashed-text";
import Volume2 from "lucide-react-native/icons/volume-2";
import { memo, type PropsWithChildren, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AccessibilityState, Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { canReadAloud, toggleReadAloud, useReadingAloud } from "@/features/voice/model/message-reading";
import type { MobileAgent } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { type MobileText, useText } from "@/shared/lib/text";
import { EmojiPickerModal } from "./emoji-picker-modal";
import { useHistoryShown } from "./use-history-shown";

const PICKER_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const PICKER_OUT = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
const ICON_SIZE = 18;
const PRESSED = { transform: [{ scale: 0.94 }] };
const COPIED_MS = 1_400;

/** Minute-bucket formatted time cache keyed by shared locale formatter so rows skip `Intl.DateTimeFormat`. */
const formattedTimesByFormatter = new WeakMap<MobileText["format"], Map<number, string>>();
const MAX_TIME_CACHE_PER_LOCALE = 512;

function formatShortTime(createdAt: string, format: MobileText["format"]): string | null {
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms)) return null;
  const minuteBucket = Math.floor(ms / 60_000);
  let cache = formattedTimesByFormatter.get(format);
  if (!cache) {
    cache = new Map();
    formattedTimesByFormatter.set(format, cache);
  }
  const cached = cache.get(minuteBucket);
  if (cached !== undefined) return cached;
  const formatted = format.date(new Date(ms), { timeStyle: "short" });
  if (cache.size >= MAX_TIME_CACHE_PER_LOCALE) cache.clear();
  cache.set(minuteBucket, formatted);
  return formatted;
}

/**
 * A button of the row under a message, with the size and look of a small ghost HeroUI `Button`. It
 * is a plain pressable: each message in the chat has four of these, and each HeroUI button mounts an
 * animated pressable with about nine shared values and four animated styles, which made the chat
 * lag while it scrolled. The press shows at once, without an animation.
 */
function ActionButton({
  accessibilityLabel,
  accessibilityState,
  onPress,
  selected = false,
  label = false,
  children,
}: PropsWithChildren<{
  accessibilityLabel: string;
  accessibilityState?: AccessibilityState;
  onPress: () => void;
  /** Drawn as a pressed HeroUI `secondary` button. */
  selected?: boolean;
  /** An emoji, not an icon: the button takes the width of its content. */
  label?: boolean;
}>) {
  // An icon draws only once the chat shows its history. The button keeps its size without it, so
  // the row does not move, and a chat that opens does not wait for the icons of every row.
  const historyShown = useHistoryShown();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      onPress={onPress}
      className={`h-10 items-center justify-center rounded-full active:bg-default-hover/30 ${label ? "px-2" : "w-10"} ${selected ? "bg-default" : ""}`}
      style={({ pressed }) => (pressed ? PRESSED : undefined)}
    >
      {historyShown || label ? children : null}
    </Pressable>
  );
}

/**
 * The row under a message: its reactions, Copy, React, Reply, Select text and the time. A phone has
 * no hover, so the row always shows, and each action takes one tap.
 */
export const ChatMessageActions = memo(function ChatMessageActions({
  align,
  copyText,
  hasCopyText,
  getCopyText,
  readAloudId,
  createdAt,
  reactions,
  agentsById,
  onReact,
  onReply,
  onSelectText,
  selecting = false,
}: {
  align: "start" | "end";
  /** The text that Copy puts on the clipboard. Empty for a message of files only. */
  copyText?: string;
  /** Whether Copy should be shown when using lazy `getCopyText`. */
  hasCopyText?: boolean;
  /** Lazy copy-text resolver so rows skip expansion work until Copy is tapped. */
  getCopyText?: () => string;
  /** Stable identifier for read-aloud toggling; absent hides the Read Aloud action. */
  readAloudId?: string;
  createdAt?: string;
  reactions?: readonly ConversationReaction[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  /** Unset where a reaction cannot be saved. `null` removes the reader's reaction. */
  onReact?: (emoji: string | null) => Promise<void>;
  onReply?: () => void;
  /** Starts the selection of the text in the bubble, or ends it while `selecting`. */
  onSelectText?: () => void;
  selecting?: boolean;
}) {
  const { t, format } = useText();
  const [mutedColor, foregroundColor] = useThemeColor(["muted", "foreground"]);
  const muted = String(mutedColor);
  const [copied, setCopied] = useState(false);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyResetTimer.current), []);
  const copy = useCallback(async () => {
    const resolved = getCopyText ? getCopyText() : (copyText ?? "");
    if (!resolved) return;
    try {
      await Clipboard.setStringAsync(resolved);
      setCopied(true);
      clearTimeout(copyResetTimer.current);
      copyResetTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
      void haptics.notification("success");
    } catch (error) {
      void haptics.notification("error");
      showFailureAlert(error, "turn", t("mobile.chat.message.copyFailed"), t("mobile.chat.copyFailedMessage"));
    }
  }, [copyText, getCopyText, t]);
  const showCopy = hasCopyText ?? Boolean(copyText);
  const reading = useReadingAloud(readAloudId ?? "");
  const readAloud = useCallback(() => {
    if (!readAloudId) return;
    const resolved = getCopyText ? getCopyText() : (copyText ?? "");
    if (!resolved) return;
    void haptics.selection();
    toggleReadAloud(readAloudId, resolved);
  }, [copyText, getCopyText, readAloudId]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [fullPickerOpen, setFullPickerOpen] = useState(false);
  // The reader's reaction shows at once. The host sends the saved list after it, and that list wins.
  const [pending, setPending] = useState<{
    emoji: string | null;
    over: readonly ConversationReaction[] | undefined;
  } | null>(null);
  const shown =
    pending && pending.over === reactions
      ? [
          ...(pending.emoji ? [{ emoji: pending.emoji, actor: { kind: "user" as const } }] : []),
          ...(reactions ?? []).filter((reaction) => reaction.actor.kind !== "user"),
        ]
      : (reactions ?? []);
  const own = shown.find((reaction) => reaction.actor.kind === "user")?.emoji ?? null;
  const ownSet = useMemo(() => (own ? new Set([own]) : undefined), [own]);

  const react = (emoji: string | null) => {
    if (!onReact) return;
    setPickerOpen(false);
    setFullPickerOpen(false);
    setPending({ emoji, over: reactions });
    void haptics.selection();
    onReact(emoji).catch((error: unknown) => {
      setPending(null);
      void haptics.notification("error");
      showFailureAlert(error, "turn", t("mobile.chat.message.reactionFailed"), t("mobile.chat.copyFailedMessage"));
    });
  };
  const time = useMemo(() => (createdAt ? formatShortTime(createdAt, format) : null), [createdAt, format]);

  return (
    // The space under the row sets each message apart from the next one. Markers and activity rows
    // have no action row, so they keep the list's own smaller gap.
    <View className={`gap-1 pb-2 ${align === "end" ? "items-end self-end" : "items-start self-start"}`}>
      <View
        accessibilityRole="toolbar"
        accessibilityLabel={t("mobile.chat.message.actions")}
        className="flex-row items-center"
      >
        {shown.map((reaction) =>
          reaction.actor.kind === "user" && onReact ? (
            <ActionButton
              key="user"
              label
              accessibilityLabel={t("mobile.chat.message.removeReaction", { emoji: reaction.emoji })}
              onPress={() => react(null)}
            >
              <Typography>{reaction.emoji}</Typography>
            </ActionButton>
          ) : (
            <View
              key={reaction.actor.kind === "agent" ? `agent:${reaction.actor.agentId}` : "user"}
              accessible
              accessibilityRole="image"
              accessibilityLabel={
                reaction.actor.kind === "agent"
                  ? t("mobile.chat.message.agentReaction", {
                      name: agentsById.get(reaction.actor.agentId)?.name ?? "",
                      emoji: reaction.emoji,
                    })
                  : reaction.emoji
              }
              className="px-2"
            >
              <Typography>{reaction.emoji}</Typography>
            </View>
          ),
        )}
        {showCopy ? (
          <ActionButton
            accessibilityLabel={copied ? t("mobile.chat.message.copied") : t("mobile.chat.message.copy")}
            onPress={() => void copy()}
          >
            {copied ? <Check size={ICON_SIZE} color={muted} /> : <Copy size={ICON_SIZE} color={muted} />}
          </ActionButton>
        ) : null}
        {showCopy && readAloudId && canReadAloud ? (
          <ActionButton
            selected={reading}
            accessibilityLabel={t(reading ? "mobile.chat.message.stopReading" : "mobile.chat.message.readAloud")}
            accessibilityState={{ selected: reading }}
            onPress={readAloud}
          >
            {reading ? (
              <Square size={ICON_SIZE - 4} color={String(foregroundColor)} fill={String(foregroundColor)} />
            ) : (
              <Volume2 size={ICON_SIZE} color={muted} />
            )}
          </ActionButton>
        ) : null}
        {onReact ? (
          <ActionButton
            accessibilityLabel={t("mobile.chat.message.addReaction")}
            accessibilityState={{ expanded: pickerOpen }}
            onPress={() => {
              void haptics.selection();
              setPickerOpen((open) => !open);
            }}
          >
            <SmilePlus size={ICON_SIZE} color={muted} />
          </ActionButton>
        ) : null}
        {onReply ? (
          <ActionButton
            accessibilityLabel={t("mobile.chat.message.reply")}
            onPress={() => {
              void haptics.selection();
              onReply();
            }}
          >
            <Reply size={ICON_SIZE} color={muted} />
          </ActionButton>
        ) : null}
        {onSelectText ? (
          <ActionButton
            // Drawn as pressed while the text is selected: a second tap ends the selection.
            selected={selecting}
            accessibilityLabel={t("mobile.chat.message.selectText")}
            accessibilityState={{ selected: selecting }}
            onPress={() => {
              void haptics.selection();
              onSelectText();
            }}
          >
            <TextSelect size={ICON_SIZE} color={selecting ? String(foregroundColor) : muted} />
          </ActionButton>
        ) : null}
        {time ? (
          <Typography.Paragraph type="body-xs" className="px-1 text-muted">
            {time}
          </Typography.Paragraph>
        ) : null}
      </View>
      {pickerOpen ? (
        <Animated.View
          entering={PICKER_IN}
          exiting={PICKER_OUT}
          accessibilityLabel={t("mobile.chat.message.addReaction")}
          className="flex-row flex-wrap items-center rounded-3xl bg-control/60 px-1 py-0.5"
          style={{ borderCurve: "continuous" }}
        >
          {MESSAGE_REACTIONS.map((emoji) => {
            const selected = emoji === own;
            return (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={t("mobile.chat.message.react", { emoji })}
                accessibilityState={{ selected }}
                onPress={() => react(selected ? null : emoji)}
                className={`size-10 items-center justify-center rounded-full active:bg-default-hover/30 ${selected ? "bg-default" : ""}`}
                style={({ pressed }) => (pressed ? PRESSED : undefined)}
              >
                <Typography className="text-xl">{emoji}</Typography>
              </Pressable>
            );
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.chat.message.moreEmoji")}
            onPress={() => {
              void haptics.selection();
              setPickerOpen(false);
              setFullPickerOpen(true);
            }}
            className="size-10 items-center justify-center rounded-full active:bg-default-hover/30"
            style={({ pressed }) => (pressed ? PRESSED : undefined)}
          >
            <Plus size={ICON_SIZE} color={muted} />
          </Pressable>
        </Animated.View>
      ) : null}
      {fullPickerOpen && onReact ? (
        <EmojiPickerModal
          visible
          selectedEmojis={ownSet}
          onSelect={(emoji) => react(emoji === own ? null : emoji)}
          onClose={() => setFullPickerOpen(false)}
        />
      ) : null}
    </View>
  );
});
