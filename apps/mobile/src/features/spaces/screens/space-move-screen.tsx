import type { ChannelSummary } from "@openbot/contracts/ipc";
import { Stack, useLocalSearchParams } from "expo-router";
import { HeaderHeightContext, HeaderShownContext } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import Hash from "lucide-react-native/icons/hash";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { isSoleAgentDmChannel } from "@/features/channels/model/channel-reader";
import { SettingsRow } from "@/features/settings/components/settings-content";
import { agentSpaceFromSnapshot, channelSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollEdgeEffect } from "@/shared/components/sheet-scroll-edge-effect";
import { backGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

type MoveListItem =
  | { kind: "section"; id: string; title: string; spaced: boolean }
  | { kind: "agent"; id: string; agent: MobileAgent; spaceLabel: string; isFirst: boolean; isLast: boolean }
  | { kind: "channel"; id: string; channel: ChannelSummary; spaceLabel: string; isFirst: boolean; isLast: boolean };

function groupedRowClass(isFirst: boolean, isLast: boolean) {
  if (isFirst && isLast) return "overflow-hidden rounded-grouped bg-grouped";
  if (isFirst) return "overflow-hidden rounded-t-grouped bg-grouped";
  if (isLast) return "overflow-hidden rounded-b-grouped bg-grouped";
  return "bg-grouped";
}

const SpaceMoveAgentRow = memo(function SpaceMoveAgentRow({
  agent,
  spaceLabel,
  checked,
  disabled,
  accent,
  isFirst,
  isLast,
  onToggle,
}: {
  agent: MobileAgent;
  spaceLabel: string;
  checked: boolean;
  disabled: boolean;
  accent: string;
  isFirst: boolean;
  isLast: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        checked={checked}
        disclosure={false}
        disabled={disabled}
        onPress={() => onToggle(agent.id)}
        leading={
          <BloubAvatarThumbnail
            agentId={agent.id}
            serverId={agent.serverId}
            seed={agent.avatarSeed}
            hue={agent.avatarHue}
            size={30}
          />
        }
        supportingText={spaceLabel}
        trailing={checked ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
      >
        <Typography.Paragraph numberOfLines={1}>{agent.name}</Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

const SpaceMoveChannelRow = memo(function SpaceMoveChannelRow({
  channel,
  spaceLabel,
  checked,
  disabled,
  accent,
  muted,
  isFirst,
  isLast,
  onToggle,
}: {
  channel: ChannelSummary;
  spaceLabel: string;
  checked: boolean;
  disabled: boolean;
  accent: string;
  muted: string;
  isFirst: boolean;
  isLast: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        checked={checked}
        disclosure={false}
        disabled={disabled}
        onPress={() => onToggle(channel.id)}
        leading={<Hash size={18} color={muted} strokeWidth={2} />}
        supportingText={spaceLabel}
        trailing={checked ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
      >
        <Typography.Paragraph numberOfLines={1}>{channel.name}</Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

export function SpaceMoveScreen() {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const headerShown = useContext(HeaderShownContext);
  const params = useLocalSearchParams<{ serverId?: string; spaceId?: string }>();
  const workspace = useMobileWorkspaceReader();
  const [serverId] = useState(() => params.serverId ?? workspace().activeServer.id);
  const spaceId = params.spaceId ?? "";
  const spaces = useServerSpaces(serverId);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const online = useMobileWorkspaceSelector((current) =>
    current.servers.some((server) => server.id === serverId && showsOnline(server)),
  );
  const channelsState = useChannels(serverId);
  const accent = String(useCSSVariable("--openbot-accent"));
  const muted = String(useCSSVariable("--openbot-text-grouped-secondary"));

  const targetSpace = spaces.data.spaces.find((space) => space.id === spaceId);
  const spaceNameById = useMemo(
    () => new Map(spaces.data.spaces.map((item) => [item.id, item.name])),
    [spaces.data.spaces],
  );

  const movableAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId && agentSpaceFromSnapshot(spaces, agent.id) !== spaceId),
    [agents, serverId, spaceId, spaces],
  );
  const movableChannels = useMemo(
    () =>
      channelsState.channels.filter(
        (channel) =>
          !channel.archived &&
          !isSoleAgentDmChannel(channel) &&
          channelSpaceFromSnapshot(spaces, channel.id) !== spaceId,
      ),
    [channelsState.channels, spaceId, spaces],
  );

  const [selectedAgents, setSelectedAgents] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedChannels, setSelectedChannels] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const dirty = selectedAgents.size > 0 || selectedChannels.size > 0;
  const available = online && Boolean(targetSpace);

  useEffect(() => {
    if (finished) backGuarded();
  }, [finished]);

  const toggleAgent = useCallback((id: string) => {
    void haptics.selection();
    setSelectedAgents((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleChannel = useCallback((id: string) => {
    void haptics.selection();
    setSelectedChannels((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  async function save() {
    if (!available || !dirty || pending.current || finished) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await workspace().spacesStore.act(serverId, {
        kind: "move",
        spaceId,
        ...(selectedAgents.size > 0 ? { agentIds: [...selectedAgents] } : {}),
        ...(selectedChannels.size > 0 ? { channelIds: [...selectedChannels] } : {}),
      });
      void haptics.notification("success");
      setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.spaces.moveFailed")));
      pending.current = false;
      setSaving(false);
    }
  }

  const rows = useMemo<MoveListItem[]>(() => {
    const out: MoveListItem[] = [];
    if (movableAgents.length > 0) {
      out.push({ kind: "section", id: "sec:agents", title: t("mobile.workspace.section.agents"), spaced: false });
      const lastIndex = movableAgents.length - 1;
      for (let i = 0; i < movableAgents.length; i += 1) {
        const agent = movableAgents[i];
        if (!agent) continue;
        const currentSpaceId = agentSpaceFromSnapshot(spaces, agent.id);
        out.push({
          kind: "agent",
          id: `agent:${agent.id}`,
          agent,
          spaceLabel: spaceNameById.get(currentSpaceId) ?? currentSpaceId,
          isFirst: i === 0,
          isLast: i === lastIndex,
        });
      }
    }
    if (movableChannels.length > 0) {
      out.push({
        kind: "section",
        id: "sec:channels",
        title: t("workspace.sidebar.channels"),
        spaced: movableAgents.length > 0,
      });
      const lastIndex = movableChannels.length - 1;
      for (let i = 0; i < movableChannels.length; i += 1) {
        const channel = movableChannels[i];
        if (!channel) continue;
        const currentSpaceId = channelSpaceFromSnapshot(spaces, channel.id);
        out.push({
          kind: "channel",
          id: `channel:${channel.id}`,
          channel,
          spaceLabel: spaceNameById.get(currentSpaceId) ?? currentSpaceId,
          isFirst: i === 0,
          isLast: i === lastIndex,
        });
      }
    }
    return out;
  }, [movableAgents, movableChannels, spaceNameById, spaces, t]);

  const renderItem = useCallback(
    ({ item }: { item: MoveListItem }) => {
      if (item.kind === "section") {
        return (
          <View className={item.spaced ? "px-4 pt-7 pb-2" : "px-4 pt-5 pb-2"}>
            <Typography type="body-xs" className="text-grouped-secondary">
              {item.title}
            </Typography>
          </View>
        );
      }
      if (item.kind === "agent") {
        return (
          <SpaceMoveAgentRow
            agent={item.agent}
            spaceLabel={item.spaceLabel}
            checked={selectedAgents.has(item.agent.id)}
            disabled={saving}
            accent={accent}
            isFirst={item.isFirst}
            isLast={item.isLast}
            onToggle={toggleAgent}
          />
        );
      }
      return (
        <SpaceMoveChannelRow
          channel={item.channel}
          spaceLabel={item.spaceLabel}
          checked={selectedChannels.has(item.channel.id)}
          disabled={saving}
          accent={accent}
          muted={muted}
          isFirst={item.isFirst}
          isLast={item.isLast}
          onToggle={toggleChannel}
        />
      );
    },
    [accent, muted, saving, selectedAgents, selectedChannels, toggleAgent, toggleChannel],
  );

  const listHeader = (
    <View className="pt-5">
      <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
        {t("workspace.spaces.moveDescription")}
      </Typography.Paragraph>
    </View>
  );

  const listFooter = error ? (
    <Typography.Paragraph accessibilityRole="alert" className="px-4 pt-4 text-danger-text">
      {error}
    </Typography.Paragraph>
  ) : null;

  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen
        options={{
          title: targetSpace
            ? t("workspace.spaces.moveTitle", { name: targetSpace.name })
            : t("workspace.spaces.moveToSpace"),
        }}
      />
      <SheetSaveAction
        dirty={dirty}
        canSave={available && dirty && !finished}
        pending={saving}
        label={t("workspace.spaces.moveButton")}
        onSave={() => void save()}
      />

      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 20 }}
        contentInsetAdjustmentBehavior="automatic"
        alwaysBounceVertical={false}
        overScrollMode="auto"
        nestedScrollEnabled={isAndroid}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        windowSize={7}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          <Typography.Paragraph className="px-4 pt-7 text-grouped-secondary">
            {t("workspace.spaces.noAgents")}
          </Typography.Paragraph>
        }
        ListFooterComponent={listFooter ?? undefined}
      />

      {isIOS && headerShown ? (
        <SheetScrollEdgeEffect
          surface="sheet"
          style={{ position: "absolute", top: 0, left: 0, right: 0, height: headerHeight + 48 }}
        />
      ) : null}
    </View>
  );
}
