import { CHANNEL_GROUP_LIMIT, channelKind } from "@openbot/contracts/ipc";
import { workspacePersonName } from "@openbot/team-client/workspace-channel-model";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import * as Crypto from "expo-crypto";
import { useLocalSearchParams } from "expo-router";
import { Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import { createChannelReaderMatcher, isChannelReader } from "@/features/channels/model/channel-reader";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsNote, SettingsRow } from "@/features/settings/components/settings-content";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFlatList } from "@/shared/components/sheet-flat-list";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { openAgentChat, openChannelChat } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

const MAX_RECIPIENTS = CHANNEL_GROUP_LIMIT - 1;

interface SelectablePerson {
  id: string;
  name: string;
  role: "owner" | "admin" | "member";
}

type NewMessageListItem =
  | { kind: "section"; id: string; title: string; spaced: boolean }
  | { kind: "person"; id: string; person: SelectablePerson; isFirst: boolean; isLast: boolean }
  | { kind: "agent"; id: string; agent: MobileAgent; isFirst: boolean; isLast: boolean };

function groupedRowClass(isFirst: boolean, isLast: boolean) {
  if (isFirst && isLast) return "overflow-hidden rounded-grouped bg-grouped";
  if (isFirst) return "overflow-hidden rounded-t-grouped bg-grouped";
  if (isLast) return "overflow-hidden rounded-b-grouped bg-grouped";
  return "bg-grouped";
}

const NewMessagePersonRow = memo(function NewMessagePersonRow({
  person,
  selected,
  disabled,
  accent,
  isFirst,
  isLast,
  onToggle,
}: {
  person: SelectablePerson;
  selected: boolean;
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
        disclosure={false}
        checked={selected}
        disabled={disabled}
        trailing={selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
        onPress={() => onToggle(person.id)}
      >
        <Typography.Paragraph>{person.name}</Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

const NewMessageAgentRow = memo(function NewMessageAgentRow({
  agent,
  selected,
  disabled,
  accent,
  isFirst,
  isLast,
  onToggle,
}: {
  agent: MobileAgent;
  selected: boolean;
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
        onPress={() => onToggle(agent.id)}
      >
        <Typography.Paragraph>{agent.name}</Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

export function NewMessageScreen() {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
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
  const online = showsOnline(server);
  const forkHost = useIsForkHost(serverId);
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
  const [dmAgentsLoading, setDmAgentsLoading] = useState(() => forkHost && online);
  const [dmAgentsError, setDmAgentsError] = useState<string | null>(null);
  const [mainChatAgentIds, setMainChatAgentIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lockRef = useRef(false);

  // Read agents that this member may DM on fork hosts.
  useEffect(() => {
    if (!forkHost) {
      setDmAgentIds(null);
      setMainChatAgentIds([]);
      setDmAgentsLoading(false);
      setDmAgentsError(null);
      return;
    }
    if (!online) {
      setDmAgentIds(null);
      setDmAgentsLoading(false);
      setDmAgentsError(null);
      return;
    }
    let active = true;
    setDmAgentIds(null);
    setDmAgentsLoading(true);
    setDmAgentsError(null);
    void workspace()
      .channelsApi(serverId)
      .workspaceDmAgents()
      .then((result) => {
        if (!active) return;
        setDmAgentIds(result.agentIds);
        setMainChatAgentIds(result.mainChatAgentIds ?? []);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setDmAgentIds(null);
        setDmAgentsError(errorMessage(cause, t("workspace.newMessage.failed")));
      })
      .finally(() => {
        if (active) setDmAgentsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [errorMessage, forkHost, online, serverId, t, workspace]);

  const people = useMemo<SelectablePerson[]>(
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
    // Wait for `workspaceDmAgents()` on fork hosts so restricted agents never appear selectable.
    if (forkHost && dmAgentIds === null) return [];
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
  }, [
    activeAgents,
    activeServer.id,
    agents,
    dmAgentIds,
    forkHost,
    hiddenAgentSet,
    membership,
    serverId,
    spaces.available,
  ]);

  // Prune any selected IDs that are no longer selectable (e.g. after DM permissions or space filter updates).
  useEffect(() => {
    const allowed = new Set(selectableAgents.map((agent) => agent.id));
    setSelectedAgentIds((prev) => {
      const next = prev.filter((id) => allowed.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [selectableAgents]);

  useEffect(() => {
    const allowed = new Set(people.map((person) => person.id));
    setSelectedPeopleIds((prev) => {
      const next = prev.filter((id) => allowed.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [people]);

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

  const selectedPeopleSet = useMemo(() => new Set(selectedPeopleIds), [selectedPeopleIds]);
  const selectedAgentSet = useMemo(() => new Set(selectedAgentIds), [selectedAgentIds]);
  const selectedCount = selectedPeopleIds.length + selectedAgentIds.length;
  const full = selectedCount >= MAX_RECIPIENTS;
  const mainChatSet = useMemo(() => new Set(mainChatAgentIds), [mainChatAgentIds]);

  const selectedChips = useMemo(() => {
    const personMap = new Map(people.map((person) => [person.id, person.name]));
    const agentMap = new Map(selectableAgents.map((agent) => [agent.id, agent.name]));
    return [
      ...selectedPeopleIds.flatMap((id) => {
        const name = personMap.get(id);
        return name ? [{ kind: "person" as const, id, name }] : [];
      }),
      ...selectedAgentIds.flatMap((id) => {
        const name = agentMap.get(id);
        return name ? [{ kind: "agent" as const, id, name }] : [];
      }),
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
        openAgentChat(soleAgentId);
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
        openChannelChat(existing.id, serverId);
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
      openChannelChat(opened.id, serverId);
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

  const rows = useMemo<NewMessageListItem[]>(() => {
    const out: NewMessageListItem[] = [];
    const showPeople = forkHost && filteredPeople.length > 0;
    if (showPeople) {
      out.push({ kind: "section", id: "sec:people", title: t("workspace.picker.people"), spaced: false });
      const lastIndex = filteredPeople.length - 1;
      for (let i = 0; i < filteredPeople.length; i += 1) {
        const person = filteredPeople[i];
        if (!person) continue;
        out.push({
          kind: "person",
          id: `person:${person.id}`,
          person,
          isFirst: i === 0,
          isLast: i === lastIndex,
        });
      }
    }
    if (filteredAgents.length > 0) {
      out.push({ kind: "section", id: "sec:agents", title: t("workspace.picker.agents"), spaced: showPeople });
      const lastIndex = filteredAgents.length - 1;
      for (let i = 0; i < filteredAgents.length; i += 1) {
        const agent = filteredAgents[i];
        if (!agent) continue;
        out.push({
          kind: "agent",
          id: `agent:${agent.id}`,
          agent,
          isFirst: i === 0,
          isLast: i === lastIndex,
        });
      }
    }
    return out;
  }, [filteredAgents, filteredPeople, forkHost, t]);

  const renderItem = useCallback(
    ({ item }: { item: NewMessageListItem }) => {
      if (item.kind === "section") {
        return (
          <View className={item.spaced ? "px-4 pt-4 pb-2" : "px-4 pb-2"}>
            <Typography type="body-xs" className="text-grouped-secondary">
              {item.title}
            </Typography>
          </View>
        );
      }
      if (item.kind === "person") {
        const selected = selectedPeopleSet.has(item.person.id);
        return (
          <NewMessagePersonRow
            person={item.person}
            selected={selected}
            disabled={submitting || (!selected && full)}
            accent={accent}
            isFirst={item.isFirst}
            isLast={item.isLast}
            onToggle={togglePerson}
          />
        );
      }
      const selected = selectedAgentSet.has(item.agent.id);
      return (
        <NewMessageAgentRow
          agent={item.agent}
          selected={selected}
          disabled={submitting || (!selected && full)}
          accent={accent}
          isFirst={item.isFirst}
          isLast={item.isLast}
          onToggle={toggleAgent}
        />
      );
    },
    [accent, full, selectedAgentSet, selectedPeopleSet, submitting, toggleAgent, togglePerson],
  );

  const listHeader = (
    <View className="gap-4 pt-3 pb-4">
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
          keyboardShouldPersistTaps="handled"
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

      {error || dmAgentsError ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
          {error ?? dmAgentsError}
        </Typography.Paragraph>
      ) : null}
    </View>
  );

  const listFooter =
    forkHost && dmAgentsLoading && rows.length > 0 ? (
      <View className="flex-row items-center gap-2 px-4 py-4">
        <Spinner size="sm" />
        <Typography.Paragraph className="text-grouped-secondary">{t("common.loading")}</Typography.Paragraph>
      </View>
    ) : null;

  const listEmpty =
    forkHost && dmAgentsLoading ? (
      <View className="flex-row items-center gap-2 px-4 py-4">
        <Spinner size="sm" />
        <Typography.Paragraph className="text-grouped-secondary">{t("common.loading")}</Typography.Paragraph>
      </View>
    ) : forkHost && dmAgentsError ? null : forkHost && !online ? (
      <SettingsNote>{t("mobile.workspace.status.offline")}</SettingsNote>
    ) : (
      <SettingsNote>
        {query.trim() ? t("workspace.picker.noMatch", { query: query.trim() }) : t("workspace.view.noMatch")}
      </SettingsNote>
    );

  return (
    <>
      <SheetSaveAction
        dirty={selectedCount > 0}
        canSave={selectedCount > 0 && online && !submitting}
        pending={submitting}
        label={t(selectedCount > 1 ? "workspace.newMessage.startGroup" : "workspace.newMessage.start")}
        onSave={() => void handleStart()}
      />

      <SheetFlatList
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 20 }}
        windowSize={7}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter ?? undefined}
        ListEmptyComponent={listEmpty ?? undefined}
      />
    </>
  );
}
