import { GENERAL_SPACE_ID } from "@openbot/contracts/ipc";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCSSVariable } from "uniwind";
import { useChannels } from "@/features/channels/components/use-channels";
import { isSoleAgentDmChannel } from "@/features/channels/model/channel-reader";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SpaceBadge } from "@/features/spaces/components/space-badge";
import { agentSpaceFromSnapshot, channelSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

export function SpaceDeleteScreen() {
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

  const targetSpace = spaces.data.spaces.find((space) => space.id === spaceId);
  const otherSpaces = useMemo(
    () => spaces.data.spaces.filter((space) => space.id !== spaceId),
    [spaces.data.spaces, spaceId],
  );
  const [moveTo, setMoveTo] = useState<string>(() =>
    otherSpaces.some((space) => space.id === GENERAL_SPACE_ID)
      ? GENERAL_SPACE_ID
      : (otherSpaces[0]?.id ?? GENERAL_SPACE_ID),
  );
  const [deleting, setDeleting] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const agentCount = useMemo(
    () =>
      agents.filter((agent) => agent.serverId === serverId && agentSpaceFromSnapshot(spaces, agent.id) === spaceId)
        .length,
    [agents, serverId, spaceId, spaces],
  );
  const channelCount = useMemo(
    () =>
      channelsState.channels.filter(
        (channel) =>
          !channel.archived &&
          !isSoleAgentDmChannel(channel) &&
          channelSpaceFromSnapshot(spaces, channel.id) === spaceId,
      ).length,
    [channelsState.channels, spaceId, spaces],
  );

  useEffect(() => {
    if (finished) router.back();
  }, [finished]);

  async function confirmDelete() {
    if (!online || !targetSpace || pending.current || finished) return;
    pending.current = true;
    setDeleting(true);
    setError(null);
    try {
      await workspace().spacesStore.act(serverId, {
        kind: "delete",
        spaceId: targetSpace.id,
        ...(agentCount > 0 || channelCount > 0 ? { moveTo } : {}),
      });
      void haptics.notification("success");
      setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.spaces.deleteFailed")));
      pending.current = false;
      setDeleting(false);
    }
  }

  return (
    <SettingsContent>
      <Stack.Screen
        options={{
          title: targetSpace
            ? t("workspace.spaces.deleteTitle", { name: targetSpace.name })
            : t("workspace.spaces.delete"),
        }}
      />

      <Typography.Paragraph type="body-sm" className="px-4 text-grouped-secondary">
        {agentCount > 0 || channelCount > 0
          ? t("workspace.spaces.deleteMoves", { agents: agentCount, channels: channelCount })
          : t("workspace.spaces.deleteEmpty")}
      </Typography.Paragraph>

      {agentCount > 0 || channelCount > 0 ? (
        <SettingsSection title={t("workspace.spaces.moveTo")}>
          {otherSpaces.map((space) => {
            const checked = moveTo === space.id;
            return (
              <SettingsRow
                key={space.id}
                checked={checked}
                disclosure={false}
                disabled={deleting}
                onPress={() => {
                  void haptics.selection();
                  setMoveTo(space.id);
                }}
                leading={<SpaceBadge name={space.name} icon={space.icon} hue={space.hue} size={28} />}
                trailing={checked ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
              >
                <Typography.Paragraph numberOfLines={1}>{space.name}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}

      <SettingsSection>
        <SettingsRow
          disclosure={false}
          disabled={!online || deleting || !targetSpace}
          onPress={() => void confirmDelete()}
        >
          <Typography.Paragraph className="text-danger-text" weight="medium">
            {t(deleting ? "common.deleting" : "workspace.spaces.deleteButton")}
          </Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </SettingsContent>
  );
}
