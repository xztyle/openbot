import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import BellRing from "lucide-react-native/icons/bell-ring";
import { Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { useAttentionItems } from "@/features/workspace/components/use-live-workspace";
import { useIsForkHost } from "@/features/workspace/context/mobile-workspace-context";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

/**
 * The row at the top of the chat list while something waits for the owner: on fork hosts it mirrors
 * the unified Today decision queue count and opens Today; on legacy hosts it counts Needs you items
 * and opens `/needs-you`.
 */
export function NeedsYouEntry({ serverId }: { serverId: string }) {
  const { t, format } = useText();
  const forkHost = useIsForkHost(serverId);
  const attentionCount = useAttentionItems(serverId).length;
  const decisionCount = useDecisionQueue(serverId, { poll: false }).all.length;
  const count = forkHost ? decisionCount : attentionCount;
  const [background] = useThemeColor(["background"]);
  const [warning, warningSoft] = useCSSVariable(["--openbot-warning", "--openbot-warning-soft"]);
  if (count === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("mobile.workspace.needsYou.entry", { count })}
      onPress={() => {
        void haptics.impact("soft");
        if (forkHost) router.navigate("/(app)/(tabs)/today");
        else pushGuarded("/needs-you", "sheet:needs-you");
      }}
      className="mx-4 mt-2 mb-1 flex-row items-center gap-3 rounded-2xl px-4 py-3"
      style={({ pressed }) => ({ backgroundColor: String(warningSoft), opacity: pressed ? 0.7 : 1 })}
    >
      <BellRing color={String(warning)} size={18} strokeWidth={2.4} />
      <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={{ color: String(warning) }}>
        {t("mobile.workspace.needsYou.entryTitle")}
      </Typography.Paragraph>
      <View
        className="h-6 min-w-6 items-center justify-center rounded-full px-2"
        style={{ backgroundColor: String(warning) }}
      >
        <Typography.Paragraph className="font-semibold" style={[typeScale.small, { color: String(background) }]}>
          {format.number(count)}
        </Typography.Paragraph>
      </View>
    </Pressable>
  );
}
