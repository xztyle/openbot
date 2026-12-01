import { GlassView } from "expo-glass-effect";
import { Button, Typography } from "heroui-native";
import Bell from "lucide-react-native/icons/bell";
import Blocks from "lucide-react-native/icons/blocks";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import Sparkles from "lucide-react-native/icons/sparkles";
import { ScrollView, View, type ViewStyle } from "react-native";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { getBloubAvatarColor } from "@/features/agents/model/bloub-activity";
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

function memberInitials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const second = parts.length > 1 ? (parts[1]?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

export function ChatMentionPicker({
  items,
  liquidGlassAvailable,
  fallbackBackground,
  foreground,
  onSelect,
}: ChatMentionPickerProps) {
  const { t } = useText();
  if (items.length === 0) return null;

  const agents = items.filter((item): item is Extract<ComposerMentionItem, { kind: "agent" }> => item.kind === "agent");
  const members = items.filter(
    (item): item is Extract<ComposerMentionItem, { kind: "member" }> => item.kind === "member",
  );
  const broadcasts = items.filter(
    (item): item is Extract<ComposerMentionItem, { kind: "channel" | "here" }> =>
      item.kind === "channel" || item.kind === "here",
  );
  const skills = items.filter((item): item is Extract<ComposerMentionItem, { kind: "skill" }> => item.kind === "skill");
  const apps = items.filter((item): item is Extract<ComposerMentionItem, { kind: "mcp" }> => item.kind === "mcp");
  const channelLinks = items.filter(
    (item): item is Extract<ComposerMentionItem, { kind: "channel-link" }> => item.kind === "channel-link",
  );

  const groupCount = [agents, members, broadcasts, skills, apps, channelLinks].filter((g) => g.length > 0).length;
  const showHeaders = groupCount > 1;
  const iconColor = String(foreground);

  const pick = (item: ComposerMentionItem) => {
    void haptics.selection();
    onSelect(item);
  };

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
      <ScrollView keyboardShouldPersistTaps="always" style={{ flexGrow: 0 }}>
        {agents.length > 0 ? (
          <View>
            {showHeaders ? (
              <Typography type="body-xs" className="px-4 pt-2 pb-1 text-muted">
                {t("workspace.picker.agents")}
              </Typography>
            ) : null}
            {agents.map((item) => (
              <Button
                key={`agent:${item.agent.id}`}
                variant="ghost"
                className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
                accessibilityLabel={t("mobile.chat.composer.mention", { name: item.agent.name })}
                onPress={() => pick(item)}
              >
                <BloubAvatar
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
            ))}
          </View>
        ) : null}

        {members.length > 0 ? (
          <View>
            {showHeaders ? (
              <Typography type="body-xs" className="px-4 pt-2 pb-1 text-muted">
                {t("workspace.picker.people")}
              </Typography>
            ) : null}
            {members.map((item) => {
              const color = getBloubAvatarColor(item.member.id, null);
              return (
                <Button
                  key={`member:${item.member.id}`}
                  variant="ghost"
                  className="min-h-12 flex-row justify-start gap-3 rounded-none px-4"
                  accessibilityLabel={t("mobile.chat.composer.mention", { name: item.member.name })}
                  onPress={() => pick(item)}
                >
                  <View
                    className="size-7 items-center justify-center rounded-full"
                    style={{ backgroundColor: `${color}38` }}
                  >
                    <Typography type="body-xs" className="font-semibold" style={{ color }}>
                      {memberInitials(item.member.name)}
                    </Typography>
                  </View>
                  <Typography.Paragraph numberOfLines={1} className="flex-1">
                    {item.member.name}
                  </Typography.Paragraph>
                </Button>
              );
            })}
          </View>
        ) : null}

        {broadcasts.length > 0 ? (
          <View>
            {broadcasts.map((item) => {
              const token = item.kind === "here" ? "@here" : "@channel";
              return (
                <Button
                  key={`broadcast:${item.kind}`}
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
            })}
          </View>
        ) : null}

        {channelLinks.length > 0 ? (
          <View>
            {showHeaders ? (
              <Typography type="body-xs" className="px-4 pt-2 pb-1 text-muted">
                {t("workspace.sidebar.channels")}
              </Typography>
            ) : null}
            {channelLinks.map((item) => (
              <Button
                key={`channel:${item.channel.id}`}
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
            ))}
          </View>
        ) : null}

        {skills.length > 0 ? (
          <View>
            {showHeaders ? (
              <Typography type="body-xs" className="px-4 pt-2 pb-1 text-muted">
                {t("mobile.chat.composer.skills")}
              </Typography>
            ) : null}
            {skills.map((item) => (
              <Button
                key={`skill:${item.skill.id}`}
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
            ))}
          </View>
        ) : null}

        {apps.length > 0 ? (
          <View>
            {showHeaders ? (
              <Typography type="body-xs" className="px-4 pt-2 pb-1 text-muted">
                {t("mobile.chat.composer.apps")}
              </Typography>
            ) : null}
            {apps.map((item) => (
              <Button
                key={`mcp:${item.app.id}`}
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
            ))}
          </View>
        ) : null}
      </ScrollView>
    </GlassView>
  );
}
