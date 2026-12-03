import { type ChannelSummary, channelKind, channelVisibility } from "@openbot/contracts/ipc";
import {
  type ChannelDirectory,
  channelMembers,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import Plus from "lucide-react-native/icons/plus";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { useUniwind } from "uniwind";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import {
  createChannelReaderMatcher,
  isChannelReader,
  resolveChannelReaderId,
} from "@/features/channels/model/channel-reader";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

type BrowseTypeFilter = "all" | "public" | "private";

const BROWSE_FILTERS: readonly BrowseTypeFilter[] = ["all", "public", "private"];

export function BrowseChannelsScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const { session } = useMobileSession();

  const serverId = params.serverId ?? activeServer.id;
  const server = servers.find((item) => item.id === serverId);
  const online = server?.state === "online";
  const spaces = useServerSpaces(serverId);
  const { activeMembers } = useServerMembers(serverId);
  const channelsState = useChannels(serverId);
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const iconColor = String(foreground);
  const mutedColor = String(muted);

  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<BrowseTypeFilter>("all");
  const [hideMine, setHideMine] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void channelsState.store.refresh(serverId);
  }, [channelsState.store, serverId]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const readerId = resolveChannelReaderId(server?.membershipId, session?.user.id, server?.memberId);
  const directory = useMemo<ChannelDirectory>(() => {
    const isReader = createChannelReaderMatcher(server?.membershipId, session?.user.id, server?.memberId);
    const people = (activeMembers ?? []).map((member) => ({
      id: member.membershipId,
      name: workspacePersonName({ name: member.name, email: member.email }),
      avatarUrl: member.avatarUrl ?? null,
      role: member.role,
    }));
    const readerName =
      workspacePersonName({ name: session?.user.name, email: session?.user.email }) ||
      people.find((person) => isReader(person.id))?.name ||
      "";
    return {
      agents: serverAgents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        avatarUrl: agent.avatarUrl ?? null,
        avatarSeed: agent.avatarSeed,
        avatarHue: agent.avatarHue,
        sleepingSince: agent.sleepingSince ?? null,
      })),
      people,
      isReader,
      reader: { id: readerId, name: readerName, avatarUrl: session?.user.avatarUrl ?? null },
    };
  }, [
    activeMembers,
    readerId,
    server?.memberId,
    server?.membershipId,
    serverAgents,
    session?.user.avatarUrl,
    session?.user.email,
    session?.user.id,
    session?.user.name,
  ]);

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const filteredChannels = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return channelsState.channels
      .filter((channel) => {
        if (channel.archived || channelKind(channel) !== "channel") return false;
        if (spaces.available && !membership.channelInCurrent(channel.id)) return false;
        const joined = isChannelReader(directory, server?.membershipId, session?.user.id, channel, server?.memberId);
        const visibility = channelVisibility(channel);
        if (visibility === "private" && !joined) return false;
        if (typeFilter !== "all" && visibility !== typeFilter) return false;
        if (hideMine && joined) return false;
        if (!normalized) return true;
        return (
          channel.name.toLocaleLowerCase().includes(normalized) ||
          (channel.topic ?? "").toLocaleLowerCase().includes(normalized) ||
          (channel.description ?? "").toLocaleLowerCase().includes(normalized)
        );
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [
    channelsState.channels,
    directory,
    hideMine,
    membership,
    query,
    server?.memberId,
    server?.membershipId,
    session?.user.id,
    spaces.available,
    typeFilter,
  ]);

  const runToggleMembership = useCallback(
    async (channelId: string, joined: boolean) => {
      if (busyId || !online) return;
      setBusyId(channelId);
      setError(null);
      try {
        await channelsState.store.command(serverId, {
          type: joined ? "leave" : "join",
          operationId: Crypto.randomUUID(),
          channelId,
        });
        void haptics.notification("success");
      } catch (cause) {
        void haptics.notification("error");
        setError(errorMessage(cause, t(joined ? "workspace.app.error.leave" : "workspace.app.error.join")));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, channelsState.store, errorMessage, online, serverId, t],
  );

  const handleToggleMembership = useCallback(
    (channel: ChannelSummary, joined: boolean) => {
      if (busyId || !online) return;
      if (joined && channelVisibility(channel) === "private") {
        const text = currentText();
        Alert.alert(
          text.t("workspace.confirm.leaveTitle", { name: `#${channel.name}` }),
          text.t("workspace.confirm.leaveDescription"),
          [
            { text: text.t("common.cancel"), style: "cancel" },
            {
              text: text.t("workspace.details.leaveButton"),
              style: "destructive",
              onPress: () => void runToggleMembership(channel.id, true),
            },
          ],
        );
        return;
      }
      void runToggleMembership(channel.id, joined);
    },
    [busyId, online, runToggleMembership],
  );

  const filterLabel = (filter: BrowseTypeFilter): string => {
    if (filter === "public") return t("workspace.browse.public");
    if (filter === "private") return t("workspace.browse.private");
    return t("workspace.browse.allChannels");
  };

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-4 px-4 pt-3 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <SheetFormField
        label={t("workspace.app.browse.search")}
        hideLabel
        placeholder={t("workspace.app.browse.search")}
        appearance="soft"
        value={query}
        onChangeText={setQuery}
        autoCapitalize="none"
        autoCorrect={false}
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="flex-row items-center gap-2"
      >
        {BROWSE_FILTERS.map((filter) => {
          const active = typeFilter === filter;
          return (
            <Pressable
              key={filter}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => {
                void haptics.selection();
                setTypeFilter(filter);
              }}
              className={active ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-control px-3.5 py-1.5"}
            >
              <Typography.Paragraph
                weight={active ? "semibold" : "medium"}
                className={active ? "text-accent-foreground" : "text-foreground"}
                style={typeScale.caption}
              >
                {filterLabel(filter)}
              </Typography.Paragraph>
            </Pressable>
          );
        })}
      </ScrollView>

      <SettingsSection>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            value={hideMine}
            disabled={false}
            dark={isDarkTheme(theme)}
            label={t("workspace.browse.hideMine")}
            onValueChange={setHideMine}
          />
        </SettingsRow>
        {channelsState.supported ? (
          <SettingsRow
            disclosure={false}
            leading={<Plus size={18} color={iconColor} strokeWidth={2} />}
            onPress={() => {
              router.replace({ pathname: "/add-channel", params: { serverId } });
            }}
          >
            <Typography.Paragraph>{t("workspace.app.browse.create")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      {filteredChannels.length === 0 ? (
        <SettingsNote>{t("workspace.app.browse.empty")}</SettingsNote>
      ) : (
        <SettingsSection>
          {filteredChannels.map((channel) => {
            const joined = isChannelReader(
              directory,
              server?.membershipId,
              session?.user.id,
              channel,
              server?.memberId,
            );
            const isPrivate = channelVisibility(channel) === "private";
            const count = channelMembers(directory, channel).length;
            const detailParts = [
              t("workspace.app.browse.members", { count }),
              ...(joined ? [t("workspace.browse.joined")] : []),
              ...(channel.topic ? [channel.topic] : []),
            ];
            const isRowBusy = busyId === channel.id;
            return (
              <SettingsRow
                key={channel.id}
                disclosure={false}
                leading={
                  <View className="size-9 items-center justify-center rounded-xl bg-control">
                    {isPrivate ? (
                      <Lock size={16} color={mutedColor} strokeWidth={2} />
                    ) : (
                      <Hash size={17} color={iconColor} strokeWidth={2} />
                    )}
                  </View>
                }
                supportingText={detailParts.join(" · ")}
                onPress={() => {
                  mobileWorkspaceFrecencyStore.record(channel.id);
                  workspace().spacesStore.followConversation(serverId, { channelId: channel.id });
                  router.replace({ pathname: "/channel/[channelId]", params: { channelId: channel.id, serverId } });
                }}
                trailing={
                  <Button
                    size="sm"
                    variant={joined ? "secondary" : "primary"}
                    isDisabled={!online || Boolean(busyId)}
                    onPress={() => handleToggleMembership(channel, joined)}
                  >
                    <Button.Label>
                      {isRowBusy
                        ? t("common.saving")
                        : t(joined ? "workspace.browse.leave" : "workspace.app.channel.join")}
                    </Button.Label>
                  </Button>
                }
              >
                <Typography.Paragraph weight="medium" numberOfLines={1}>
                  {channel.name}
                </Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      )}
    </SheetScrollView>
  );
}
