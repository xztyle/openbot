import { router } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Moon from "lucide-react-native/icons/moon";
import Users from "lucide-react-native/icons/users";
import { memo, useCallback, useMemo } from "react";
import { FlatList, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AgentWaitBadge, AgentWaitChip } from "@/features/agents/components/agent-wait-badge";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useAgentActivity, useAgentWaitReason } from "@/features/workspace/components/use-agent-activity";
import { useAgentFailedTurn } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import { type MobileAgent, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const AgentDirectoryRow = memo(function AgentDirectoryRow({ agent }: { agent: MobileAgent }) {
  const { t } = useText();
  const muted = String(useThemeColor("muted"));
  const activity = useAgentActivity(agent.id);
  const waitReason = useAgentWaitReason(agent.id);
  const hasFailedTurn = Boolean(useAgentFailedTurn(agent.serverId, agent.id));
  const isSleeping = Boolean(agent.sleepingSince);
  const isWorking = activity?.phase === "working";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={agent.name}
      onPress={() => {
        void haptics.impact("soft");
        router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
      }}
      className="flex-row items-center gap-3 px-4 py-3"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : isSleeping ? 0.72 : 1 })}
    >
      <View className="relative">
        <BloubAvatar
          agentId={agent.id}
          serverId={agent.serverId}
          hue={agent.avatarHue}
          seed={agent.avatarSeed}
          size={48}
          animateIdle={false}
          rings
        />
        {waitReason ? <AgentWaitBadge reason={waitReason} /> : null}
      </View>

      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Typography.Paragraph className="min-w-0 flex-1 font-semibold" numberOfLines={1} style={typeScale.rowTitle}>
            {agent.name}
          </Typography.Paragraph>
          {waitReason ? (
            <AgentWaitChip reason={waitReason} />
          ) : hasFailedTurn ? (
            <View className="rounded-full bg-danger/15 px-2 py-0.5">
              <Typography.Paragraph className="text-danger-text" weight="medium" style={typeScale.small}>
                {t("mobile.workspace.status.failedTurn")}
              </Typography.Paragraph>
            </View>
          ) : isSleeping ? (
            <View className="flex-row items-center gap-1 rounded-full bg-control px-2 py-0.5">
              <Moon size={11} color={muted} strokeWidth={2} />
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("efficiency.sleep.label")}
              </Typography.Paragraph>
            </View>
          ) : isWorking ? (
            <View className="rounded-full bg-accent/15 px-2 py-0.5">
              <Typography.Paragraph className="text-accent-text" weight="medium" style={typeScale.small}>
                {t("workspace.org.state.working")}
              </Typography.Paragraph>
            </View>
          ) : (
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.org.state.idle")}
            </Typography.Paragraph>
          )}
        </View>
        {agent.title.trim() ? (
          <Typography.Paragraph className="text-text-secondary" numberOfLines={1} style={typeScale.preview}>
            {agent.title.trim()}
          </Typography.Paragraph>
        ) : agent.playbookRole ? (
          <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.caption}>
            {agent.playbookRole}
          </Typography.Paragraph>
        ) : null}
      </View>
    </Pressable>
  );
});

/**
 * Agents tab: space-scoped list of agents with sleeping, failed-turn, waiting, and working badges.
 */
export function AgentsTabScreen() {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const muted = String(useThemeColor("muted"));
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const spaces = useServerSpaces(activeServer.id);

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const spaceAgents = useMemo(
    () => activeAgents.filter((agent) => membership.agentInCurrent(agent.id)),
    [activeAgents, membership],
  );

  const openAddAgent = useCallback(() => {
    router.push("/add-agent");
  }, []);

  const renderItem = useCallback(({ item }: { item: MobileAgent }) => <AgentDirectoryRow agent={item} />, []);

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar onAdd={openAddAgent} addAccessibilityLabel={t("workspace.fleet.addAgent")} />

      <FlatList
        data={spaceAgents}
        keyExtractor={(agent) => agent.id}
        renderItem={renderItem}
        contentContainerStyle={{
          paddingTop: 8,
          paddingBottom: insets.bottom + 32,
          ...(spaceAgents.length === 0 ? { flexGrow: 1 } : undefined),
        }}
        ListHeaderComponent={
          spaceAgents.length > 0 ? (
            <View className="flex-row items-baseline justify-between px-4 pb-2">
              <Typography.Heading type="h3">{t("workspace.phone.agents")}</Typography.Heading>
              <Typography.Paragraph type="body-xs" className="text-muted">
                {t("workspace.spaces.agentCount", { count: spaceAgents.length })}
              </Typography.Paragraph>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
            <View className="size-16 items-center justify-center rounded-3xl bg-control">
              <Users size={28} color={muted} strokeWidth={1.6} />
            </View>
            <View className="items-center gap-1.5">
              <Typography.Heading type="h4" align="center">
                {t("workspace.fleet.noAgents")}
              </Typography.Heading>
              <Typography.Paragraph align="center" className="text-text-secondary">
                {t("workspace.fleet.noAgentsHint")}
              </Typography.Paragraph>
            </View>
            <Button variant="secondary" onPress={openAddAgent}>
              <Button.Label>{t("workspace.fleet.addAgent")}</Button.Label>
            </Button>
          </View>
        }
      />
    </View>
  );
}
