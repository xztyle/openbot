import { CHANNEL_GROUP_LIMIT, channelKind } from "@openbot/contracts/ipc";
import { workspacePersonName } from "@openbot/team-client/workspace-channel-model";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView } from "react-native";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import { createChannelReaderMatcher, isChannelReader } from "@/features/channels/model/channel-reader";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

const MAX_RECIPIENTS = CHANNEL_GROUP_LIMIT - 1;

export function NewMessageScreen() {
  const { t, errorMessage } = useText();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const accent = String(useCSSVariable("--openbot-accent"));
  const muted = String(useThemeColor("muted"));
  const workspace = useMobileWorkspaceReader();
  const { session } = useMobileSession();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const servers = useMobileWorkspaceSelector((current) => current.servers);

  const serverId = params.serverId ?? activeServer.id;
  const hiddenAgents = useMobileWorkspaceSelector((current) =>
    current.activeServer.id === serverId ? current.hiddenAgents : null,
  );
  const server = servers.find((item) => item.id === serverId);
  const online = server?.state === "online";
  const forkHost = workspace().isForkHost(serverId);
  const isReader = useMemo(
    () => createChannelReaderMatcher(server?.membershipId, session?.user.id),
    [server?.membershipId, session?.user.id],
  );
  const hiddenAgentSet = useMemo(() => new Set((hiddenAgents ?? []).map((agent) => agent.id)), [hiddenAgents]);

  const spaces = useServerSpaces(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const channelsState = useChannels(serverId);
  const { activeMembers } = useServerMembers(serverId);

  const [query, setQuery] = useState("");
  const [selectedPeopleIds, setSelectedPeopleIds] = useState<string[]>([]);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [dmAgentIds, setDmAgentIds] = useState<string[] | null>(null);
  const [mainChatAgentIds, setMainChatAgentIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lockRef = useRef(false);

  // Read agents that this member may DM on fork hosts.
  useEffect(() => {
    if (!forkHost || !online) return;
    let active = true;
    void workspace()
      .channelsApi(serverId)
      .workspaceDmAgents()
      .then((result) => {
        if (!active) return;
        setDmAgentIds(result.agentIds);
        setMainChatAgentIds(result.mainChatAgentIds ?? []);
      })
      .catch(() => {
        if (active) setDmAgentIds(null);
      });
    return () => {
      active = false;
    };
  }, [forkHost, online, serverId, workspace]);

  const people = useMemo(
    () =>
      (activeMembers ?? [])
        .filter((member) => !isReader(member.membershipId))
        .map((member) => ({
          id: member.membershipId,
          name: workspacePersonName({ name: member.name, email: member.email }),
          role: member.role,
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    [activeMembers, isReader],
  );

  const selectableAgents = useMemo(() => {
    const visibleServerAgents =
      activeServer.id === serverId
        ? activeAgents
        : agents.filter((agent) => agent.serverId === serverId && !hiddenAgentSet.has(agent.id));
    const allowedSet = dmAgentIds ? new Set(dmAgentIds) : null;
    const base = visibleServerAgents.filter(
      (agent) =>
        !hiddenAgentSet.has(agent.id) &&
        (!allowedSet || allowedSet.has(agent.id)) &&
        (!spaces.available || membership.agentInCurrent(agent.id)),
    );
    return [...base].sort((left, right) => left.name.localeCompare(right.name));
  }, [activeAgents, activeServer.id, agents, dmAgentIds, hiddenAgentSet, membership, serverId, spaces.available]);

  const filteredPeople = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return people;
    return people.filter((person) => person.name.toLocaleLowerCase().includes(normalized));
  }, [people, query]);

  const filteredAgents = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return selectableAgents;
    return selectableAgents.filter((agent) => agent.name.toLocaleLowerCase().includes(normalized));
  }, [query, selectableAgents]);

  const selectedCount = selectedPeopleIds.length + selectedAgentIds.length;
  const full = selectedCount >= MAX_RECIPIENTS;
  const mainChatSet = useMemo(() => new Set(mainChatAgentIds), [mainChatAgentIds]);

  const selectedChips = useMemo(() => {
    const personMap = new Map(people.map((person) => [person.id, person.name]));
    const agentMap = new Map(selectableAgents.map((agent) => [agent.id, agent.name]));
    return [
      ...selectedPeopleIds.map((id) => ({ kind: "person" as const, id, name: personMap.get(id) ?? id })),
      ...selectedAgentIds.map((id) => ({ kind: "agent" as const, id, name: agentMap.get(id) ?? id })),
    ];
  }, [people, selectableAgents, selectedAgentIds, selectedPeopleIds]);

  const togglePerson = useCallback(
    (id: string) => {
      void haptics.selection();
      setError(null);
      setSelectedPeopleIds((prev) => {
        if (prev.includes(id)) return prev.filter((item) => item !== id);
        if (prev.length + selectedAgentIds.length >= MAX_RECIPIENTS) return prev;
        return [...prev, id];
      });
    },
    [selectedAgentIds.length],
  );

  const toggleAgent = useCallback(
    (id: string) => {
      void haptics.selection();
      setError(null);
      setSelectedAgentIds((prev) => {
        if (prev.includes(id)) return prev.filter((item) => item !== id);
        if (prev.length + selectedPeopleIds.length >= MAX_RECIPIENTS) return prev;
        return [...prev, id];
      });
    },
    [selectedPeopleIds.length],
  );

  const handleStart = useCallback(async () => {
    if (lockRef.current || selectedCount === 0 || !online) return;
    lockRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const ws = workspace();
      // A direct 1-on-1 DM with an agent whose main chat is the DM (or on an owner/legacy host) opens `/chat/[agentId]`.
      const soleAgentId =
        selectedPeopleIds.length === 0 && selectedAgentIds.length === 1 ? selectedAgentIds[0] : undefined;
      if (soleAgentId && (!forkHost || server?.role === "owner" || mainChatSet.has(soleAgentId))) {
        const conversationId = agentDmConversationId(soleAgentId);
        mobileWorkspaceFrecencyStore.record(conversationId);
        ws.spacesStore.followConversation(serverId, { agentId: soleAgentId });
        ws.sidebarStore.reopenDm(serverId, conversationId);
        void haptics.notification("success");
        router.replace({ pathname: "/chat/[agentId]", params: { agentId: soleAgentId } });
        return;
      }

      // Check for an existing matching DM/group channel first.
      const desiredOtherPeople = new Set(selectedPeopleIds);
      const desiredAgents = new Set(selectedAgentIds);
      const existing = channelsState.channels.find((channel) => {
        if (channel.archived || channelKind(channel) === "channel") return false;
        if (!isChannelReader(null, server?.membershipId, session?.user.id, channel)) return false;
        const otherPeopleIds = (channel.humanMemberIds ?? []).filter((id) => !isReader(id));
        const agentIds = channel.members.map((member) => member.agentId);
        return (
          otherPeopleIds.length === desiredOtherPeople.size &&
          agentIds.length === desiredAgents.size &&
          otherPeopleIds.every((id) => desiredOtherPeople.has(id)) &&
          agentIds.every((id) => desiredAgents.has(id))
        );
      });
      if (existing) {
        mobileWorkspaceFrecencyStore.record(existing.id);
        ws.spacesStore.followConversation(serverId, { channelId: existing.id });
        ws.sidebarStore.reopenDm(serverId, existing.id);
        void haptics.notification("success");
        router.replace({ pathname: "/channel/[channelId]", params: { channelId: existing.id, serverId } });
        return;
      }

      const channelId = `channel-${Crypto.randomUUID()}`;
      if (spaces.available && (selectedPeopleIds.length > 0 || selectedAgentIds.length !== 1)) {
        const currentSpaceId = spaces.currentSpaceId;
        ws.spacesStore.notePlacedChannel(serverId, channelId, currentSpaceId);
        await ws.spacesStore.act(serverId, { kind: "place-channel", spaceId: currentSpaceId, channelId });
      }
      const opened = await channelsState.store.command(serverId, {
        type: "open-dm",
        operationId: Crypto.randomUUID(),
        channelId,
        memberIds: selectedPeopleIds,
        agentIds: selectedAgentIds,
      });
      mobileWorkspaceFrecencyStore.record(opened.id);
      ws.spacesStore.followConversation(serverId, { channelId: opened.id });
      ws.sidebarStore.reopenDm(serverId, opened.id);
      void haptics.notification("success");
      router.replace({ pathname: "/channel/[channelId]", params: { channelId: opened.id, serverId } });
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.newMessage.failed")));
    } finally {
      lockRef.current = false;
      setSubmitting(false);
    }
  }, [
    channelsState.channels,
    channelsState.store,
    errorMessage,
    forkHost,
    isReader,
    mainChatSet,
    online,
    selectedAgentIds,
    selectedCount,
    selectedPeopleIds,
    server?.membershipId,
    server?.role,
    serverId,
    session?.user.id,
    spaces.available,
    spaces.currentSpaceId,
    t,
    workspace,
  ]);

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-4 px-4 pt-3 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <SheetSaveAction
        dirty={selectedCount > 0}
        canSave={selectedCount > 0 && online && !submitting}
        pending={submitting}
        label={t(selectedCount > 1 ? "workspace.newMessage.startGroup" : "workspace.newMessage.start")}
        onSave={() => void handleStart()}
      />

      <SettingsNote>{t("workspace.newMessage.description")}</SettingsNote>

      <SheetFormField
        label={t("workspace.newMessage.to")}
        placeholder={t("workspace.picker.placeholder")}
        appearance="soft"
        value={query}
        onChangeText={setQuery}
        autoFocus
      />

      {selectedChips.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row items-center gap-2"
        >
          {selectedChips.map((chip) => (
            <Pressable
              key={`${chip.kind}:${chip.id}`}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.picker.remove", { name: chip.name })}
              onPress={() => {
                if (chip.kind === "person") togglePerson(chip.id);
                else toggleAgent(chip.id);
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
            >
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {chip.name}
              </Typography.Paragraph>
              <X size={13} color={muted} strokeWidth={2.2} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {full ? <SettingsNote>{t("workspace.picker.full", { count: MAX_RECIPIENTS })}</SettingsNote> : null}

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      {forkHost && filteredPeople.length > 0 ? (
        <SettingsSection title={t("workspace.picker.people")}>
          {filteredPeople.map((person) => {
            const selected = selectedPeopleIds.includes(person.id);
            const disabled = submitting || (!selected && full);
            return (
              <SettingsRow
                key={person.id}
                disclosure={false}
                checked={selected}
                disabled={disabled}
                trailing={selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
                onPress={() => togglePerson(person.id)}
              >
                <Typography.Paragraph>{person.name}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}

      {filteredAgents.length > 0 ? (
        <SettingsSection title={t("workspace.picker.agents")}>
          {filteredAgents.map((agent) => {
            const selected = selectedAgentIds.includes(agent.id);
            const disabled = submitting || (!selected && full);
            return (
              <SettingsRow
                key={agent.id}
                disclosure={false}
                checked={selected}
                disabled={disabled}
                leading={
                  <BloubAvatarThumbnail
                    agentId={agent.id}
                    serverId={agent.serverId}
                    seed={agent.avatarSeed}
                    hue={agent.avatarHue}
                    size={32}
                  />
                }
                trailing={selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
                onPress={() => toggleAgent(agent.id)}
              >
                <Typography.Paragraph>{agent.name}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}

      {filteredPeople.length === 0 && filteredAgents.length === 0 ? (
        <SettingsNote>
          {query.trim() ? t("workspace.picker.noMatch", { query: query.trim() }) : t("workspace.view.noMatch")}
        </SettingsNote>
      ) : null}
    </SheetScrollView>
  );
}
