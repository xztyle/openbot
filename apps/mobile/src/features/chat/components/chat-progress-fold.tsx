import { previewText } from "@openbot/team-client/workspace-channel-model";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import type { ChatBubbleMessage } from "../model/chat-messages";

/** Persists expanded fold IDs across channel revisits during the session. */
const expandedFoldIds = new Set<string>();

interface ChatProgressFoldProps {
  head: ChatBubbleMessage;
  entries: readonly { id: string; text: string; createdAt?: string }[];
  speakerAgent?: MobileAgent;
}

/** Expandable row for folded runs of consecutive short agent progress updates (`foldProgressRows`). */
export function ChatProgressFold({ head, entries, speakerAgent }: ChatProgressFoldProps) {
  const { t, format } = useText();
  const mutedColor = useThemeColor("muted");
  const foldId = head.id;
  const [expanded, setExpanded] = useState(() => expandedFoldIds.has(foldId));

  const muted = String(mutedColor);
  const toggleLabel = expanded
    ? t("workspace.progress.hide", { count: entries.length })
    : t("workspace.progress.more", { count: entries.length });

  const speakerRow = head.speaker ? (
    head.speaker.kind === "agent" ? (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={t("mobile.chat.exchange.openChat", { name: head.speaker.name })}
        hitSlop={6}
        onPress={() => {
          void haptics.selection();
          const agentId = speakerAgent?.id ?? head.speaker?.id;
          if (agentId) router.push({ pathname: "/chat/[agentId]", params: { agentId } });
        }}
        className="flex-row items-center gap-1 self-start px-1"
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        <BloubAvatarThumbnail
          agentId={speakerAgent?.id}
          serverId={speakerAgent?.serverId}
          seed={speakerAgent?.avatarSeed ?? head.speaker.id}
          hue={speakerAgent?.avatarHue ?? null}
          size={20}
        />
        <Typography.Paragraph type="body-xs" numberOfLines={1} className="shrink text-muted">
          {head.speaker.name}
        </Typography.Paragraph>
      </Pressable>
    ) : (
      <View className="flex-row items-center gap-1 px-1">
        <Typography.Paragraph type="body-xs" numberOfLines={1} className="shrink text-muted">
          {head.speaker.name}
        </Typography.Paragraph>
      </View>
    )
  ) : null;

  return (
    <View className="max-w-full self-start gap-1.5">
      {speakerRow}

      <View
        className="max-w-full gap-1.5 rounded-[22px] bg-control/50 px-4 py-2.5"
        style={{ borderCurve: "continuous" }}
      >
        <Typography.Paragraph type="body-sm" className="text-foreground">
          {previewText(head.body, 400)}
        </Typography.Paragraph>

        {expanded ? (
          <View className="gap-1.5 border-l border-border pl-2.5 pt-0.5">
            {entries.map((entry) => {
              const time = entry.createdAt ? format.date(new Date(entry.createdAt), { timeStyle: "short" }) : null;
              return (
                <View key={entry.id} className="gap-0.5">
                  <Typography.Paragraph type="body-sm" className="text-text-secondary">
                    {previewText(entry.text, 400)}
                  </Typography.Paragraph>
                  {time ? (
                    <Typography.Paragraph type="body-xs" className="text-muted">
                      {time}
                    </Typography.Paragraph>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={toggleLabel}
          onPress={() => {
            void haptics.selection();
            setExpanded((value) => {
              const next = !value;
              if (next) expandedFoldIds.add(foldId);
              else expandedFoldIds.delete(foldId);
              return next;
            });
          }}
          className="flex-row items-center gap-1 self-start pt-0.5"
          style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
        >
          {expanded ? <ChevronDown size={14} color={muted} /> : <ChevronRight size={14} color={muted} />}
          <Typography.Paragraph type="body-xs" className="font-medium text-muted">
            {toggleLabel}
          </Typography.Paragraph>
        </Pressable>
      </View>
    </View>
  );
}
