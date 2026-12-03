import { GlassView } from "expo-glass-effect";
import { Button, Typography } from "heroui-native";
import Bell from "lucide-react-native/icons/bell";
import Blocks from "lucide-react-native/icons/blocks";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import Sparkles from "lucide-react-native/icons/sparkles";
import { memo, useCallback, useMemo } from "react";
import { FlatList, type ListRenderItemInfo, View, type ViewStyle } from "react-native";
import { useUniwind } from "uniwind";
import { resolveAtelierAgentHue } from "@/features/agents/components/atelier-face";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import type { ComposerMentionItem } from "../model/composer-mentions";

interface ChatMentionPickerProps {
  items: readonly ComposerMentionItem[];
  liquidGlassAvailable: boolean;
  fallbackBackground: ViewStyle["backgroundColor"];
  foreground: ViewStyle["backgroundColor"];
  onSelect: (item: ComposerMentionItem) => void;
}

type MentionRow =
  | { kind: "header"; key: string; title: string }
  | { kind: "item"; key: string; item: ComposerMentionItem };

function memberInitials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const second = parts.length > 1 ? (parts[1]?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

const keyExtractor = (row: MentionRow) => row.key;

export const ChatMentionPicker = memo(function ChatMentionPicker({
  items,
  liquidGlassAvailable,
  fallbackBackground,
  foreground,
  onSelect,
}: ChatMentionPickerProps) {
  const { t } = useText();
  const { theme: uniwindTheme } = useUniwind();
  const iconColor = String(foreground);

  const pick = useCallback(
    (item: ComposerMentionItem) => {
      void haptics.selection();
      onSelect(item);
    },
    [onSelect],
  );

  const rows = useMemo<MentionRow[]>(() => {
    if (items.length === 0) return [];
    const agents: Extract<ComposerMentionItem, { kind: "agent" }>[] = [];
    const members: Extract<ComposerMentionItem, { kind: "member" }>[] = [];
    const broadcasts: Extract<ComposerMentionItem, { kind: "channel" | "here" }>[] = [];
    const channelLinks: Extract<ComposerMentionItem, { kind: "channel-link" }>[] = [];
    const skills: Extract<ComposerMentionItem, { kind: "skill" }>[] = [];
    const apps: Extract<ComposerMentionItem, { kind: "mcp" }>[] = [];

    for (const item of items) {
      switch (item.kind) {
        case "agent":
          agents.push(item);
          break;
        case "member":
          members.push(item);
          break;
        case "channel":
        case "here":
          broadcasts.push(item);
          break;
        case "channel-link":
          channelLinks.push(item);
          break;
        case "skill":
          skills.push(item);
          break;
        case "mcp":
          apps.push(item);
          break;
      }
    }

    const groupCount = [agents, members, broadcasts, skills, apps, channelLinks].filter((g) => g.length > 0).length;
    const showHeaders = groupCount > 1;
    const next: MentionRow[] = [];

    if (agents.length > 0) {
      if (showHeaders) next.push({ kind: "header", key: "header:agents", title: t("workspace.picker.agents") });
      for (const item of agents) next.push({ kind: "item", key: `agent:${item.agent.id}`, item });
    }
    if (members.length > 0) {
      if (showHeaders) next.push({ kind: "header", key: "header:members", title: t("workspace.picker.people") });
      for (const item of members) next.push({ kind: "item", key: `member:${item.member.id}`, item });
    }
    if (broadcasts.length > 0) {
      for (const item of broadcasts) next.push({ kind: "item", key: `broadcast:${item.kind}`, item });
    }
    if (channelLinks.length > 0) {
      if (showHeaders) next.push({ kind: "header", key: "header:channels", title: t("workspace.sidebar.channels") });
      for (const item of channelLinks) next.push({ kind: "item", key: `channel:${item.channel.id}`, item });
    }
    if (skills.length > 0) {
      if (showHeaders) next.push({ kind: "header", key: "header:skills", title: t("mobile.chat.composer.skills") });
      for (const item of skills) next.push({ kind: "item", key: `skill:${item.skill.id}`, item });
    }
    if (apps.length > 0) {
      if (showHeaders) next.push({ kind: "header", key: "header:apps", title: t("mobile.chat.composer.apps") });
      for (const item of apps) next.push({ kind: "item", key: `mcp:${item.app.id}`, item });
    }
    return next;
  }, [items, t]);

  const renderItem = useCallback(
    ({ item: row }: ListRenderItemInfo<MentionRow>) => {
      if (row.kind === "header") {
        return (
          <Typography type="body-xs" className="px-4 pt-2 pb-1 text-muted">
            {row.title}
          </Typography>
        );
      }

      const { item } = row;
      switch (item.kind) {
        case "agent":
          return (
            <Button
              variant="ghost"
              className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
              accessibilityLabel={t("mobile.chat.composer.mention", { name: item.agent.name })}
              onPress={() => pick(item)}
            >
              <BloubAvatarThumbnail
                agentId={item.agent.id}
                serverId={item.agent.serverId}
                hue={item.agent.avatarHue}
                seed={item.agent.avatarSeed}
                size={28}
              />
              <Typography.Paragraph numberOfLines={1} className="flex-1">
                {item.agent.name}
              </Typography.Paragraph>
            </Button>
          );
        case "member": {
          const hue = resolveAtelierAgentHue(item.member.id, uniwindTheme);
          return (
            <Button
              variant="ghost"
              className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
              accessibilityLabel={t("mobile.chat.composer.mention", { name: item.member.name })}
              onPress={() => pick(item)}
            >
              <View className="size-7 items-center justify-center rounded-full" style={{ backgroundColor: hue.tint }}>
                <Typography type="body-xs" className="font-semibold" style={{ color: hue.text }}>
                  {memberInitials(item.member.name)}
                </Typography>
              </View>
              <Typography.Paragraph numberOfLines={1} className="flex-1">
                {item.member.name}
              </Typography.Paragraph>
            </Button>
          );
        }
        case "channel":
        case "here": {
          const token = item.kind === "here" ? "@here" : "@channel";
          return (
            <Button
              variant="ghost"
              className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
              accessibilityLabel={t("mobile.chat.composer.mention", { name: token })}
              onPress={() => pick(item)}
            >
              <View className="size-7 items-center justify-center rounded-lg bg-control">
                <Bell color={iconColor} size={16} strokeWidth={1.9} />
              </View>
              <Typography.Paragraph numberOfLines={1} className="flex-1 font-medium">
                {token}
              </Typography.Paragraph>
            </Button>
          );
        }
        case "channel-link":
          return (
            <Button
              variant="ghost"
              className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
              accessibilityLabel={t(
                item.channel.private ? "workspace.sidebar.privateChannel" : "workspace.sidebar.publicChannel",
                { name: item.channel.name },
              )}
              onPress={() => pick(item)}
            >
              <View className="size-7 items-center justify-center rounded-lg bg-control">
                {item.channel.private ? (
                  <Lock color={iconColor} size={15} strokeWidth={1.9} />
                ) : (
                  <Hash color={iconColor} size={16} strokeWidth={1.9} />
                )}
              </View>
              <Typography.Paragraph numberOfLines={1} className="flex-1">
                {item.channel.name}
              </Typography.Paragraph>
            </Button>
          );
        case "skill":
          return (
            <Button
              variant="ghost"
              className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
              accessibilityLabel={t("mobile.chat.composer.useSkill", { name: item.skill.name })}
              onPress={() => pick(item)}
            >
              <View className="size-7 items-center justify-center rounded-lg bg-control">
                <Sparkles color={iconColor} size={16} strokeWidth={1.9} />
              </View>
              <Typography.Paragraph numberOfLines={1} className="flex-1">
                {item.skill.name}
              </Typography.Paragraph>
            </Button>
          );
        case "mcp":
          return (
            <Button
              variant="ghost"
              className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
              accessibilityLabel={t("mobile.chat.composer.useApp", { name: item.app.name })}
              onPress={() => pick(item)}
            >
              <View className="size-7 items-center justify-center rounded-lg bg-control">
                <Blocks color={iconColor} size={16} strokeWidth={1.9} />
              </View>
              <Typography.Paragraph numberOfLines={1} className="flex-1">
                {item.app.name}
              </Typography.Paragraph>
            </Button>
          );
      }
    },
    [iconColor, pick, t, uniwindTheme],
  );

  if (rows.length === 0) return null;

  return (
    <GlassView
      glassEffectStyle={liquidGlassAvailable ? "regular" : "none"}
      style={{
        marginHorizontal: 16,
        flexGrow: 0,
        maxHeight: 260,
        borderRadius: 24,
        borderCurve: "continuous",
        overflow: "hidden",
        backgroundColor: liquidGlassAvailable ? "transparent" : fallbackBackground,
      }}
    >
      <FlatList
        data={rows}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        keyboardShouldPersistTaps="always"
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={5}
        style={{ flexGrow: 0 }}
      />
    </GlassView>
  );
});
