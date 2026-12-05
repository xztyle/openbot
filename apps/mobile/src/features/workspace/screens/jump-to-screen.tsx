import {
  type AvatarHue,
  type ChannelSummary,
  channelKind,
  channelVisibility,
  slugChannelName,
} from "@openbot/contracts/ipc";
import {
  type ChannelDirectory,
  conversationName,
  readerJoined,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
import { jumpMatch } from "@openbot/team-client/workspace-frecency";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { ChannelAvatar } from "@/features/channels/components/channel-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { createChannelReaderMatcher, resolveChannelReaderId } from "@/features/channels/model/channel-reader";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SpaceBadge } from "@/features/spaces/components/space-badge";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { markAgentDmOpened } from "@/features/workspace/screens/workspace-chat-tab-screen";
import { SheetFlatList } from "@/shared/components/sheet-flat-list";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { backGuarded, openAgentChat, openChannelChat, replaceGuarded } from "@/shared/lib/app-navigation";
import { useText } from "@/shared/lib/text";
import { hydrateWorkspaceLocalStores, mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

type JumpCandidate =
  | {
      kind: "channel";
      id: string;
      label: string;
      subtitle?: string;
      channel: ChannelSummary;
      isPrivate: boolean;
      unread: boolean;
    }
  | {
      kind: "dm";
      id: string;
      label: string;
      subtitle?: string;
      channel: ChannelSummary;
      unread: boolean;
    }
  | {
      kind: "agent";
      id: string;
      label: string;
      subtitle?: string;
      agent: MobileAgent;
    }
  | {
      kind: "space";
      id: string;
      spaceId: string;
      label: string;
      icon: string | null;
      hue: AvatarHue | null;
    };

export function JumpToScreen() {
  const { t } = useText();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const iconColor = String(foreground);
  const mutedColor = String(muted);

  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const { session } = useMobileSession();

  const serverId = params.serverId ?? activeServer.id;
  const server = servers.find((item) => item.id === serverId);
  const forkHost = useIsForkHost(serverId);
  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);
  const { activeMembers } = useServerMembers(serverId);

  const [query, setQuery] = useState("");
  const [frecencyVersion, setFrecencyVersion] = useState(0);

  useEffect(() => {
    void hydrateWorkspaceLocalStores().then(() => setFrecencyVersion((version) => version + 1));
    return mobileWorkspaceFrecencyStore.subscribe(() => setFrecencyVersion((version) => version + 1));
  }, []);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsMap = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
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

  const spaceNameById = useMemo(
    () => new Map(spaces.data.spaces.map((space) => [space.id, space.name])),
    [spaces.data.spaces],
  );

  const candidates = useMemo<JumpCandidate[]>(() => {
    // Recompute space subtitles when host space assignments or optimistic placements change.
    void spaces.data.agents;
    void spaces.data.channels;
    void spaces.placed;
    const controller = spaces.available ? workspace().spacesStore.controller(serverId) : null;
    const list: JumpCandidate[] = [];

    for (const channel of channelsState.channels) {
      if (channel.archived) continue;
      const kind = channelKind(channel);
      const visibility = channelVisibility(channel);
      if (kind === "channel" && visibility === "private" && !readerJoined(directory, channel)) continue;
      const spaceName = controller ? spaceNameById.get(controller.channelSpace(channel.id)) : undefined;
      if (kind === "channel") {
        list.push({
          kind: "channel",
          id: channel.id,
          label: channel.name,
          subtitle: [spaceName, channel.topic].filter(Boolean).join(" · ") || undefined,
          channel,
          isPrivate: visibility === "private",
          unread: channel.unreadCount > 0,
        });
      } else {
        list.push({
          kind: "dm",
          id: channel.id,
          label: conversationName(directory, channel),
          subtitle: spaceName,
          channel,
          unread: channel.unreadCount > 0,
        });
      }
    }

    const dmAgents = activeAgents.filter((agent) => agent.serverId === serverId);
    for (const agent of dmAgents) {
      const spaceName = controller ? spaceNameById.get(controller.agentSpace(agent.id)) : undefined;
      list.push({
        kind: "agent",
        id: agentDmConversationId(agent.id),
        label: agent.name,
        subtitle: [t("workspace.member.ai"), spaceName].filter(Boolean).join(" · "),
        agent,
      });
    }

    if (spaces.available && spaces.data.spaces.length > 1) {
      for (const space of spaces.data.spaces) {
        list.push({
          kind: "space",
          id: `space:${space.id}`,
          spaceId: space.id,
          label: space.name,
          icon: space.icon,
          hue: space.hue,
        });
      }
    }

    return list;
  }, [
    activeAgents,
    channelsState.channels,
    directory,
    serverId,
    spaceNameById,
    spaces.available,
    spaces.data.agents,
    spaces.data.channels,
    spaces.data.spaces,
    spaces.placed,
    t,
    workspace,
  ]);

  const ranked = useMemo(() => {
    // Depend on frecencyVersion so list refreshes when visits hydrate or update.
    void frecencyVersion;
    const nowMs = Date.now();
    const trimmed = query.trim();
    if (!trimmed) {
      return [...candidates]
        .sort((left, right) => {
          const scoreDiff =
            mobileWorkspaceFrecencyStore.score(right.id, nowMs) - mobileWorkspaceFrecencyStore.score(left.id, nowMs);
          if (scoreDiff !== 0) return scoreDiff;
          const unreadDiff =
            Number(right.kind === "channel" || right.kind === "dm" ? right.unread : false) -
            Number(left.kind === "channel" || left.kind === "dm" ? left.unread : false);
          if (unreadDiff !== 0) return unreadDiff;
          return left.label.localeCompare(right.label);
        })
        .slice(0, 30);
    }

    const scored: { candidate: JumpCandidate; match: number; frecency: number }[] = [];
    for (const candidate of candidates) {
      const primary = jumpMatch(trimmed, candidate.label);
      const secondary = candidate.kind !== "space" && candidate.subtitle ? jumpMatch(trimmed, candidate.subtitle) : 0;
      const match = primary > 0 ? primary : Math.floor(secondary * 0.5);
      if (match > 0) {
        scored.push({ candidate, match, frecency: mobileWorkspaceFrecencyStore.score(candidate.id, nowMs) });
      }
    }
    scored.sort((left, right) => {
      if (right.match !== left.match) return right.match - left.match;
      if (right.frecency !== left.frecency) return right.frecency - left.frecency;
      return left.candidate.label.localeCompare(right.candidate.label);
    });
    return scored.slice(0, 30).map((item) => item.candidate);
  }, [candidates, frecencyVersion, query]);

  const trimmedQuery = query.trim();
  const createSlug = slugChannelName(trimmedQuery);
  const canQuickCreate =
    Boolean(createSlug) &&
    channelsState.supported &&
    !channelsState.channels.some(
      (channel) => !channel.archived && channelKind(channel) === "channel" && channel.name.toLowerCase() === createSlug,
    );

  const handleSelect = (candidate: JumpCandidate) => {
    const ws = workspace();
    mobileWorkspaceFrecencyStore.record(candidate.id);
    if (candidate.kind === "space") {
      ws.spacesStore.selectSpace(serverId, candidate.spaceId);
      backGuarded();
      return;
    }
    if (candidate.kind === "agent") {
      ws.spacesStore.followConversation(serverId, { agentId: candidate.agent.id });
      ws.sidebarStore.reopenDm(serverId, candidate.id);
      markAgentDmOpened(serverId, candidate.agent.id);
      openAgentChat(candidate.agent.id);
      return;
    }
    ws.spacesStore.followConversation(serverId, { channelId: candidate.channel.id });
    if (candidate.kind === "dm") ws.sidebarStore.reopenDm(serverId, candidate.channel.id);
    openChannelChat(candidate.channel.id, serverId);
  };

  const handleSubmit = () => {
    const first = ranked[0];
    if (first) {
      handleSelect(first);
      return;
    }
    if (trimmedQuery && forkHost) {
      replaceGuarded({ pathname: "/workspace-search", params: { serverId, query: trimmedQuery } });
      return;
    }
    Keyboard.dismiss();
  };

  const renderEmptyRow = useCallback(() => null, []);

  return (
    <SheetFlatList<never>
      data={[]}
      renderItem={renderEmptyRow}
      className="bg-sheet"
      contentContainerClassName="gap-4 px-4 pt-3 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <View className="gap-4">
          <SheetFormField
            label={t("workspace.app.switcher.title")}
            hideLabel
            placeholder={t("workspace.app.switcher.placeholder")}
            appearance="soft"
            value={query}
            onChangeText={setQuery}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={handleSubmit}
            trailing={
              <View
                pointerEvents={trimmedQuery ? "auto" : "none"}
                accessibilityElementsHidden={!trimmedQuery}
                importantForAccessibility={trimmedQuery ? "yes" : "no-hide-descendants"}
                style={{ opacity: trimmedQuery ? 1 : 0 }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.search.clear")}
                  disabled={!trimmedQuery}
                  hitSlop={8}
                  onPress={() => setQuery("")}
                  className="pr-3"
                >
                  <X size={16} color={mutedColor} strokeWidth={2.2} />
                </Pressable>
              </View>
            }
          />

          {ranked.length === 0 ? (
            <SettingsNote>{t("workspace.app.switcher.empty")}</SettingsNote>
          ) : (
            <SettingsSection title={t("workspace.app.switcher.results")}>
              {ranked.map((candidate) => {
                if (candidate.kind === "space") {
                  return (
                    <SettingsRow
                      key={candidate.id}
                      leading={
                        <SpaceBadge name={candidate.label} icon={candidate.icon} hue={candidate.hue} size={32} />
                      }
                      supportingText={t("workspace.spaces.space")}
                      onPress={() => handleSelect(candidate)}
                    >
                      <Typography.Paragraph weight="medium" numberOfLines={1}>
                        {candidate.label}
                      </Typography.Paragraph>
                    </SettingsRow>
                  );
                }
                if (candidate.kind === "agent") {
                  return (
                    <SettingsRow
                      key={candidate.id}
                      leading={
                        <BloubAvatarThumbnail
                          agentId={candidate.agent.id}
                          serverId={candidate.agent.serverId}
                          seed={candidate.agent.avatarSeed}
                          hue={candidate.agent.avatarHue}
                          size={32}
                        />
                      }
                      supportingText={candidate.subtitle}
                      onPress={() => handleSelect(candidate)}
                    >
                      <Typography.Paragraph weight="medium" numberOfLines={1}>
                        {candidate.label}
                      </Typography.Paragraph>
                    </SettingsRow>
                  );
                }
                if (candidate.kind === "dm") {
                  return (
                    <SettingsRow
                      key={candidate.id}
                      leading={<ChannelAvatar channel={candidate.channel} agents={agentsMap} size={32} />}
                      supportingText={candidate.subtitle}
                      onPress={() => handleSelect(candidate)}
                    >
                      <Typography.Paragraph weight={candidate.unread ? "semibold" : "medium"} numberOfLines={1}>
                        {candidate.label}
                      </Typography.Paragraph>
                    </SettingsRow>
                  );
                }
                return (
                  <SettingsRow
                    key={candidate.id}
                    leading={
                      <View className="size-8 items-center justify-center rounded-xl bg-control">
                        {candidate.isPrivate ? (
                          <Lock size={15} color={mutedColor} strokeWidth={2} />
                        ) : (
                          <Hash size={16} color={iconColor} strokeWidth={2} />
                        )}
                      </View>
                    }
                    supportingText={candidate.subtitle}
                    onPress={() => handleSelect(candidate)}
                  >
                    <Typography.Paragraph weight={candidate.unread ? "semibold" : "medium"} numberOfLines={1}>
                      {candidate.label}
                    </Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          )}

          {trimmedQuery && (forkHost || canQuickCreate) ? (
            <SettingsSection>
              {forkHost ? (
                <SettingsRow
                  leading={<Search size={17} color={mutedColor} strokeWidth={2} />}
                  onPress={() => {
                    replaceGuarded({ pathname: "/workspace-search", params: { serverId, query: trimmedQuery } });
                  }}
                >
                  <Typography.Paragraph numberOfLines={1}>
                    {t("workspace.jump.searchMessages", { query: trimmedQuery })}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : null}
              {canQuickCreate ? (
                <SettingsRow
                  leading={<Plus size={17} color={iconColor} strokeWidth={2} />}
                  onPress={() => {
                    replaceGuarded({ pathname: "/add-channel", params: { serverId, initialName: createSlug } });
                  }}
                >
                  <Typography.Paragraph numberOfLines={1}>
                    {t("workspace.jump.create", { name: createSlug })}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          ) : null}
        </View>
      }
    />
  );
}
