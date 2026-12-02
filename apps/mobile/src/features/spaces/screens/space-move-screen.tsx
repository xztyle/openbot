import { router, Stack, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import Hash from "lucide-react-native/icons/hash";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { isSoleAgentDmChannel } from "@/features/channels/model/channel-reader";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { agentSpaceFromSnapshot, channelSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

export function SpaceMoveScreen() {
  const { t, errorMessage } = useText();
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

  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [selectedChannels, setSelectedChannels] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const dirty = selectedAgents.length > 0 || selectedChannels.length > 0;
  const available = online && Boolean(targetSpace);

  useEffect(() => {
    if (finished) router.back();
  }, [finished]);

  const toggleAgent = (id: string) => {
    void haptics.selection();
    setSelectedAgents((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  const toggleChannel = (id: string) => {
    void haptics.selection();
    setSelectedChannels((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  async function save() {
    if (!available || !dirty || pending.current || finished) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await workspace().spacesStore.act(serverId, {
        kind: "move",
        spaceId,
        ...(selectedAgents.length > 0 ? { agentIds: selectedAgents } : {}),
        ...(selectedChannels.length > 0 ? { channelIds: selectedChannels } : {}),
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

  const spaceName = (id: string) => spaces.data.spaces.find((item) => item.id === id)?.name ?? id;

  return (
    <SettingsContent>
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

      <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
        {t("workspace.spaces.moveDescription")}
      </Typography.Paragraph>

      {movableAgents.length > 0 ? (
        <SettingsSection title={t("mobile.workspace.section.agents")}>
          {movableAgents.map((agent) => {
            const checked = selectedAgents.includes(agent.id);
            return (
              <SettingsRow
                key={agent.id}
                checked={checked}
                disclosure={false}
                disabled={saving}
                onPress={() => toggleAgent(agent.id)}
                leading={
                  <BloubAvatarThumbnail
                    agentId={agent.id}
                    serverId={agent.serverId}
                    seed={agent.avatarSeed}
                    hue={agent.avatarHue}
                    size={30}
                  />
                }
                supportingText={spaceName(agentSpaceFromSnapshot(spaces, agent.id))}
                trailing={checked ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
              >
                <Typography.Paragraph numberOfLines={1}>{agent.name}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}

      {movableChannels.length > 0 ? (
        <SettingsSection title={t("workspace.sidebar.channels")}>
          {movableChannels.map((channel) => {
            const checked = selectedChannels.includes(channel.id);
            return (
              <SettingsRow
                key={channel.id}
                checked={checked}
                disclosure={false}
                disabled={saving}
                onPress={() => toggleChannel(channel.id)}
                leading={<Hash size={18} color={muted} strokeWidth={2} />}
                supportingText={spaceName(channelSpaceFromSnapshot(spaces, channel.id))}
                trailing={checked ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
              >
                <Typography.Paragraph numberOfLines={1}>{channel.name}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}

      {movableAgents.length === 0 && movableChannels.length === 0 ? (
        <Typography.Paragraph className="px-4 text-grouped-secondary">
          {t("workspace.spaces.noAgents")}
        </Typography.Paragraph>
      ) : null}

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </SettingsContent>
  );
}
