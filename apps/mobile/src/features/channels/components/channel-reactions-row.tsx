import { MESSAGE_REACTIONS } from "@openbot/contracts/ipc";
import type { ChannelReactionView } from "@openbot/team-client/workspace-channel-model";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import SmilePlus from "lucide-react-native/icons/face-slightly-smiling-plus";
import Plus from "lucide-react-native/icons/plus";
import { memo, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { EmojiPickerModal } from "@/features/chat/components/emoji-picker-modal";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const PICKER_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const PICKER_OUT = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
const PRESSED = { transform: [{ scale: 0.94 }] };

interface ChannelReactionsRowProps {
  reactions: readonly ChannelReactionView[];
  align: "start" | "end";
  disabled?: boolean;
  showAddButton?: boolean;
  onToggleReaction?: (emoji: string) => void;
}

/** Reaction pills and quick emoji picker for channel messages. */
export const ChannelReactionsRow = memo(function ChannelReactionsRow({
  reactions,
  align,
  disabled = false,
  showAddButton = false,
  onToggleReaction,
}: ChannelReactionsRowProps) {
  const { t, format } = useText();
  const [mutedColor, accentColor] = useThemeColor(["muted", "accent"]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [fullPickerOpen, setFullPickerOpen] = useState(false);
  const reactedSet = useMemo(
    () => new Set(reactions.filter((item) => item.reacted).map((item) => item.emoji)),
    [reactions],
  );

  if (reactions.length === 0 && !showAddButton) return null;

  const muted = String(mutedColor);
  const accent = String(accentColor);

  const toggle = (emoji: string) => {
    if (disabled || !onToggleReaction) return;
    void haptics.selection();
    setPickerOpen(false);
    setFullPickerOpen(false);
    onToggleReaction(emoji);
  };

  return (
    <View className={`gap-1 ${align === "end" ? "items-end self-end" : "items-start self-start"}`}>
      <View className={`flex-row flex-wrap items-center gap-1.5 ${align === "end" ? "justify-end" : "justify-start"}`}>
        {reactions.map((reaction) => {
          const label = reaction.actors.length
            ? t("workspace.reaction.by", { names: format.list([...reaction.actors]), emoji: reaction.emoji })
            : t("workspace.reaction.count", { count: reaction.count, emoji: reaction.emoji });
          return (
            <Pressable
              key={reaction.emoji}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: reaction.reacted, disabled: disabled || !onToggleReaction }}
              disabled={disabled || !onToggleReaction}
              onPress={() => toggle(reaction.emoji)}
              className="flex-row items-center gap-1 rounded-full border px-2.5 py-1"
              style={({ pressed }) => ({
                borderColor: reaction.reacted ? accent : "transparent",
                backgroundColor: reaction.reacted ? `${accent}22` : "rgba(128,128,128,0.12)",
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Typography type="body-sm">{reaction.emoji}</Typography>
              <Typography
                type="body-xs"
                className={reaction.reacted ? "font-semibold" : "text-muted"}
                style={[{ fontVariant: ["tabular-nums"] }, reaction.reacted ? { color: accent } : undefined]}
              >
                {format.number(reaction.count)}
              </Typography>
            </Pressable>
          );
        })}
        {showAddButton && onToggleReaction && !disabled ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("workspace.message.react")}
            accessibilityState={{ expanded: pickerOpen }}
            onPress={() => {
              void haptics.selection();
              setPickerOpen((open) => !open);
            }}
            className="size-8 items-center justify-center rounded-full"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <SmilePlus size={17} color={muted} />
          </Pressable>
        ) : null}
      </View>

      {pickerOpen && onToggleReaction ? (
        <Animated.View
          entering={PICKER_IN}
          exiting={PICKER_OUT}
          accessibilityLabel={t("workspace.message.react")}
          className="flex-row flex-wrap items-center rounded-3xl bg-control/60 px-1 py-0.5"
          style={{ borderCurve: "continuous" }}
        >
          {MESSAGE_REACTIONS.map((emoji) => {
            const active = reactedSet.has(emoji);
            return (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={t("workspace.reaction.add", { emoji })}
                accessibilityState={{ selected: active }}
                onPress={() => toggle(emoji)}
                className={`size-10 items-center justify-center rounded-full active:bg-default-hover/30 ${active ? "bg-default" : ""}`}
                style={({ pressed }) => (pressed ? PRESSED : undefined)}
              >
                <Typography className="text-xl">{emoji}</Typography>
              </Pressable>
            );
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("workspace.reaction.more")}
            onPress={() => {
              void haptics.selection();
              setPickerOpen(false);
              setFullPickerOpen(true);
            }}
            className="size-10 items-center justify-center rounded-full active:bg-default-hover/30"
            style={({ pressed }) => (pressed ? PRESSED : undefined)}
          >
            <Plus size={18} color={muted} />
          </Pressable>
        </Animated.View>
      ) : null}

      {fullPickerOpen && onToggleReaction ? (
        <EmojiPickerModal
          visible
          selectedEmojis={reactedSet}
          onSelect={toggle}
          onClose={() => setFullPickerOpen(false)}
        />
      ) : null}
    </View>
  );
});
