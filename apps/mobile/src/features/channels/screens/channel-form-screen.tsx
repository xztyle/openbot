import type { AgentFaceStyle } from "@openbot/contracts/agent-face";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  CHANNEL_DESCRIPTION_LIMIT,
  type ChannelDraft,
  type ChannelSummary,
  channelKind,
  isChannelDraft,
  slugChannelName,
  type WorkspaceAppearance,
} from "@openbot/contracts/ipc";
import { workspacePersonName } from "@openbot/team-client/workspace-channel-model";
import * as Crypto from "expo-crypto";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { AtelierFaceThumbnail } from "@/features/agents/components/atelier-face";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { ChannelDetailsScreen } from "@/features/channels/screens/channel-details-screen";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import { useWorkspaceAppearance } from "@/features/workspace/components/workspace-theme-sync";
import {
  type MobileAgent,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { AndroidHeaderButton } from "@/shared/components/android-header-button";
import { SheetFlatList } from "@/shared/components/sheet-flat-list";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";
import { toggleChannelMember } from "../model/channel-draft";
import type { MobileChannelStore } from "../model/channel-store";

const EMPTY_DRAFT: ChannelDraft = { name: "", title: "", instructions: "", members: [], leadAgentId: null };

function groupedRowClass(isFirst: boolean, isLast: boolean) {
  if (isFirst && isLast) return "overflow-hidden rounded-grouped bg-grouped";
  if (isFirst) return "overflow-hidden rounded-t-grouped bg-grouped";
  if (isLast) return "overflow-hidden rounded-b-grouped bg-grouped";
  return "bg-grouped";
}

function workspaceDefaultFaceStyle(appearance: WorkspaceAppearance | null): AgentFaceStyle | "auto" | undefined {
  if (!appearance) return undefined;
  return appearance.faces === "mixed" ? "auto" : appearance.faces;
}

// No workspace/activity subscriptions, theme hooks, or animation frames in picker rows.
const MemberChoice = memo(function MemberChoice({
  agent,
  accent,
  defaultFaceStyle,
  defaultFaceSkin,
  selected,
  disabled,
  isFirst,
  isLast,
  onToggle,
}: {
  agent: MobileAgent;
  accent: string;
  defaultFaceStyle: AgentFaceStyle | "auto" | undefined;
  defaultFaceSkin: WorkspaceAppearance["skin"] | undefined;
  selected: boolean;
  disabled: boolean;
  isFirst: boolean;
  isLast: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={agent.name}
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onPress={() => {
          void haptics.selection();
          onToggle(agent.id);
        }}
        className="min-h-12 flex-row items-center gap-3 px-4 py-3"
        style={({ pressed }) => ({ opacity: disabled ? 0.45 : pressed ? 0.6 : 1 })}
      >
        {agent.avatarUrl ? (
          <BloubAvatarThumbnail
            agentId={agent.id}
            serverId={agent.serverId}
            seed={agent.avatarSeed}
            hue={agent.avatarHue}
            size={32}
          />
        ) : (
          <AtelierFaceThumbnail
            id={agent.avatarSeed}
            name={agent.name}
            title={agent.title}
            style={agent.faceStyle ?? defaultFaceStyle}
            faceSeed={agent.faceSeed}
            skin={agent.faceSkin ?? defaultFaceSkin}
            state={agent.sleepingSince ? "sleeping" : "idle"}
            size={32}
          />
        )}
        <Typography.Paragraph className="flex-1" numberOfLines={1}>
          {agent.name}
        </Typography.Paragraph>
        {selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
      </Pressable>
    </View>
  );
});

const PersonChoice = memo(function PersonChoice({
  id,
  name,
  accent,
  selected,
  disabled,
  isFirst,
  isLast,
  onToggle,
}: {
  id: string;
  name: string;
  accent: string;
  selected: boolean;
  disabled: boolean;
  isFirst: boolean;
  isLast: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={name}
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onPress={() => {
          void haptics.selection();
          onToggle(id);
        }}
        className="min-h-12 flex-row items-center gap-3 px-4 py-3"
        style={({ pressed }) => ({ opacity: disabled ? 0.45 : pressed ? 0.6 : 1 })}
      >
        <Typography.Paragraph className="flex-1" numberOfLines={1}>
          {name}
        </Typography.Paragraph>
        {selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
      </Pressable>
    </View>
  );
});

const LeadChoice = memo(function LeadChoice({
  id,
  name,
  accent,
  selected,
  disabled,
  isFirst,
  isLast,
  onSelect,
}: {
  id: string;
  name: string;
  accent: string;
  selected: boolean;
  disabled: boolean;
  isFirst: boolean;
  isLast: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={name}
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onPress={() => {
          void haptics.selection();
          onSelect(id);
        }}
        className="min-h-12 flex-row items-center gap-3 px-4 py-3"
        style={({ pressed }) => ({ opacity: disabled ? 0.45 : pressed ? 0.6 : 1 })}
      >
        <Typography.Paragraph className="flex-1" numberOfLines={1}>
          {name}
        </Typography.Paragraph>
        {selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
      </Pressable>
    </View>
  );
});

type WorkspaceCreateRow =
  | { kind: "section"; id: string; title: string; spaced: boolean }
  | { kind: "person"; id: string; person: { id: string; name: string }; isFirst: boolean; isLast: boolean }
  | { kind: "agent"; id: string; agent: MobileAgent; isFirst: boolean; isLast: boolean }
  | { kind: "empty"; id: string; message: string };

type LegacyFormRow =
  | { kind: "section"; id: string; title: string; spaced: boolean }
  | { kind: "agent"; id: string; agent: MobileAgent; isFirst: boolean; isLast: boolean }
  | { kind: "unavailable"; id: string; agentId: string; isFirst: boolean; isLast: boolean }
  | { kind: "empty"; id: string; message: string }
  | { kind: "lead"; id: string; agent: MobileAgent; isFirst: boolean; isLast: boolean };

export function ChannelFormScreen({ create = false }: { create?: boolean }) {
  const { t } = useText();
  const params = useLocalSearchParams<{ serverId?: string; channelId?: string; initialName?: string }>();
  const workspace = useMobileWorkspaceReader();
  const [serverId] = useState(params.serverId ?? workspace().activeServer.id);
  const [channelId] = useState(() => (create ? `channel-${Crypto.randomUUID()}` : (params.channelId ?? "")));
  const forkHost = workspace().isForkHost(serverId);
  const state = useChannels(serverId);
  const current = state.channels.find((channel) => channel.id === channelId);
  const last = useRef(current);
  if (current) last.current = current;
  const online = useMobileWorkspaceSelector((current) =>
    current.servers.some((server) => server.id === serverId && server.state === "online"),
  );
  if (!create && forkHost) {
    return <ChannelDetailsScreen serverId={serverId} channelId={channelId} />;
  }
  const available = state.supported && online && (create || Boolean(current));
  if (create && forkHost) {
    return (
      <WorkspaceChannelCreateForm
        key={`${serverId}:${channelId}`}
        serverId={serverId}
        channelId={channelId}
        initialName={params.initialName ?? ""}
        available={available}
        channels={state.channels}
        store={state.store}
      />
    );
  }
  if (!create && !last.current)
    return (
      <SheetScrollView>
        <Typography.Paragraph>
          {t(state.loading ? "mobile.channel.form.loading" : "mobile.channel.form.gone")}
        </Typography.Paragraph>
      </SheetScrollView>
    );
  return (
    <ChannelForm
      key={`${serverId}:${channelId}`}
      create={create}
      serverId={serverId}
      channelId={channelId}
      channel={create ? undefined : (current ?? last.current)}
      available={available}
      store={state.store}
    />
  );
}

function WorkspaceChannelCreateForm({
  serverId,
  channelId,
  initialName,
  available,
  channels,
  store,
}: {
  serverId: string;
  channelId: string;
  initialName: string;
  available: boolean;
  channels: readonly ChannelSummary[];
  store: MobileChannelStore;
}) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const accent = String(useCSSVariable("--openbot-accent"));
  const workspace = useMobileWorkspaceReader();
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const server = useMobileWorkspaceSelector((current) => current.servers.find((item) => item.id === serverId));
  const appearance = useWorkspaceAppearance(serverId);
  const defaultFaceStyle = workspaceDefaultFaceStyle(appearance);
  const defaultFaceSkin = appearance?.skin;
  const spaces = useServerSpaces(serverId);
  const { activeMembers } = useServerMembers(serverId);

  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [spaceId, setSpaceId] = useState(() => spaces.currentSpaceId);
  const [memberQuery, setMemberQuery] = useState("");
  const [selectedPeopleIds, setSelectedPeopleIds] = useState<string[]>([]);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const operation = useRef<{ signature: string; id: string } | null>(null);

  const effectiveSpaceId = spaces.data.spaces.some((space) => space.id === spaceId) ? spaceId : spaces.currentSpaceId;

  const slug = slugChannelName(name);
  const nameTaken = useMemo(() => {
    if (!slug) return false;
    return channels.some(
      (channel) => !channel.archived && channelKind(channel) === "channel" && channel.name.toLowerCase() === slug,
    );
  }, [channels, slug]);

  const readerId = server?.membershipId ?? null;
  const people = useMemo(
    () =>
      (activeMembers ?? [])
        .filter((member) => member.membershipId !== readerId)
        .map((member) => ({
          id: member.membershipId,
          name: workspacePersonName({ name: member.name, email: member.email }),
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    [activeMembers, readerId],
  );

  const serverAgents = useMemo(() => {
    const controller = workspace().spacesStore.controller(serverId);
    return agents
      .filter((agent) => agent.serverId === serverId)
      .filter((agent) => !spaces.available || controller.agentSpace(agent.id) === effectiveSpaceId)
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [agents, effectiveSpaceId, serverId, spaces.available, workspace]);

  // Drop selected agents that do not belong to the newly chosen space.
  useEffect(() => {
    if (!spaces.available) return;
    const allowed = new Set(serverAgents.map((agent) => agent.id));
    setSelectedAgentIds((prev) => {
      const next = prev.filter((id) => allowed.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [serverAgents, spaces.available]);

  const dirty =
    name.trim().length > 0 ||
    description.trim().length > 0 ||
    isPrivate ||
    selectedPeopleIds.length > 0 ||
    selectedAgentIds.length > 0;
  const valid = slug.length > 0 && !nameTaken;
  const disabled = saving || !available || finished;

  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && !finished && (dirty || saving), ({ repeat }) => {
    if (lock.current) return;
    void haptics.notification("warning");
    const text = currentText();
    Alert.alert(text.t("mobile.channel.discard.title"), text.t("mobile.channel.discard.body"), [
      { text: text.t("mobile.channel.discard.keepEditing"), style: "cancel" },
      {
        text: text.t("mobile.channel.discard.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  useEffect(() => {
    if (!finished) return;
    router.replace({ pathname: "/channel/[channelId]", params: { channelId, serverId } });
  }, [finished, channelId, serverId]);

  const togglePerson = useCallback((id: string) => {
    setSelectedPeopleIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }, []);

  const toggleAgent = useCallback((id: string) => {
    setSelectedAgentIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }, []);

  function submit() {
    if (lock.current || disabled || !valid) return;
    const signature = JSON.stringify({
      slug,
      description: description.trim(),
      isPrivate,
      effectiveSpaceId,
      selectedPeopleIds,
      selectedAgentIds,
    });
    if (operation.current?.signature !== signature) operation.current = { signature, id: Crypto.randomUUID() };
    const operationId = operation.current.id;
    lock.current = true;
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        const ws = workspace();
        if (spaces.available) {
          ws.spacesStore.notePlacedChannel(serverId, channelId, effectiveSpaceId);
          await ws.spacesStore.act(serverId, { kind: "place-channel", spaceId: effectiveSpaceId, channelId });
        }
        await store.command(serverId, {
          type: "create",
          operationId,
          channelId,
          kind: "channel",
          visibility: isPrivate ? "private" : "public",
          name: slug,
          ...(description.trim() ? { description: description.trim() } : {}),
          humanMemberIds: selectedPeopleIds,
          members: selectedAgentIds.map((agentId) => ({ agentId })),
          leadAgentId: selectedAgentIds[0] ?? null,
        });
        if (spaces.available && effectiveSpaceId !== spaces.currentSpaceId) {
          ws.spacesStore.selectSpace(serverId, effectiveSpaceId);
        }
        mobileWorkspaceFrecencyStore.record(channelId);
        void haptics.notification("success");
        operation.current = null;
        setFinished(true);
      } catch (cause) {
        void haptics.notification("error");
        setError(errorMessage(cause, t("workspace.create.failed")));
      } finally {
        lock.current = false;
        setSaving(false);
      }
    })();
  }

  const selectedPeopleSet = useMemo(() => new Set(selectedPeopleIds), [selectedPeopleIds]);
  const selectedAgentSet = useMemo(() => new Set(selectedAgentIds), [selectedAgentIds]);

  const filteredPeople = useMemo(() => {
    const normalized = memberQuery.trim().toLocaleLowerCase();
    if (!normalized) return people;
    return people.filter((person) => person.name.toLocaleLowerCase().includes(normalized));
  }, [memberQuery, people]);

  const filteredAgents = useMemo(() => {
    const normalized = memberQuery.trim().toLocaleLowerCase();
    if (!normalized) return serverAgents;
    return serverAgents.filter((agent) => agent.name.toLocaleLowerCase().includes(normalized));
  }, [memberQuery, serverAgents]);

  const rows = useMemo<WorkspaceCreateRow[]>(() => {
    const out: WorkspaceCreateRow[] = [];
    if (filteredPeople.length > 0) {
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
    out.push({
      kind: "section",
      id: "sec:agents",
      title: t("workspace.picker.agents"),
      spaced: filteredPeople.length > 0,
    });
    if (filteredAgents.length === 0) {
      out.push({
        kind: "empty",
        id: "empty:agents",
        message: memberQuery.trim()
          ? t("workspace.picker.noMatch", { query: memberQuery.trim() })
          : t("mobile.channel.form.noAgents"),
      });
    } else {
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
  }, [filteredAgents, filteredPeople, memberQuery, t]);

  const renderItem = useCallback(
    ({ item }: { item: WorkspaceCreateRow }) => {
      if (item.kind === "section") {
        return (
          <View className={item.spaced ? "px-4 pt-5 pb-2" : "px-4 pb-2"}>
            <Typography type="body-xs" className="text-grouped-secondary">
              {item.title}
            </Typography>
          </View>
        );
      }
      if (item.kind === "empty") {
        return (
          <View className="overflow-hidden rounded-grouped bg-grouped">
            <SettingsRow disclosure={false}>
              <Typography.Paragraph className="text-grouped-secondary">{item.message}</Typography.Paragraph>
            </SettingsRow>
          </View>
        );
      }
      if (item.kind === "person") {
        return (
          <PersonChoice
            id={item.person.id}
            name={item.person.name}
            accent={accent}
            selected={selectedPeopleSet.has(item.person.id)}
            disabled={disabled}
            isFirst={item.isFirst}
            isLast={item.isLast}
            onToggle={togglePerson}
          />
        );
      }
      return (
        <MemberChoice
          agent={item.agent}
          accent={accent}
          defaultFaceStyle={defaultFaceStyle}
          defaultFaceSkin={defaultFaceSkin}
          selected={selectedAgentSet.has(item.agent.id)}
          disabled={disabled}
          isFirst={item.isFirst}
          isLast={item.isLast}
          onToggle={toggleAgent}
        />
      );
    },
    [
      accent,
      defaultFaceSkin,
      defaultFaceStyle,
      disabled,
      selectedAgentSet,
      selectedPeopleSet,
      toggleAgent,
      togglePerson,
    ],
  );

  const spaceOptions = useMemo(
    () => spaces.data.spaces.map((space) => ({ value: space.id, label: space.name })),
    [spaces.data.spaces],
  );

  const listHeader = (
    <View className="gap-5 pb-4">
      <SheetFormField
        label={t("workspace.create.name")}
        placeholder={t("workspace.create.namePlaceholder")}
        hint={nameTaken ? t("workspace.create.nameTaken", { name: slug }) : t("workspace.create.nameHint")}
        appearance="soft"
        value={name}
        onChangeText={(value) => {
          setName(value);
          setError(null);
        }}
        editable={!disabled}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={INPUT_LIMITS.agentName}
      />

      <SheetFormField
        label={t("workspace.create.descriptionLabel")}
        placeholder={t("workspace.create.descriptionPlaceholder")}
        appearance="soft"
        multiline
        value={description}
        onChangeText={setDescription}
        editable={!disabled}
        maxLength={CHANNEL_DESCRIPTION_LIMIT}
      />

      <SettingsSection footer={t("workspace.create.privateHint")}>
        <SettingsRow disclosure={false}>
          <SettingsSwitch
            value={isPrivate}
            disabled={disabled}
            dark={isDarkTheme(theme)}
            label={t("workspace.create.private")}
            onValueChange={setIsPrivate}
          />
        </SettingsRow>
      </SettingsSection>

      {spaces.available && spaces.data.spaces.length > 1 ? (
        <SettingsSection title={t("workspace.spaces.space")} footer={t("workspace.spaces.spaceHint")}>
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker
                value={effectiveSpaceId}
                options={spaceOptions}
                enabled={!disabled}
                dark={isDarkTheme(theme)}
                label={t("workspace.spaces.space")}
                onChange={setSpaceId}
              />
            }
          >
            <Typography.Paragraph>{t("workspace.spaces.space")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      {people.length > 0 || serverAgents.length > 0 ? (
        <SheetFormField
          label={t("workspace.picker.placeholder")}
          hideLabel
          placeholder={t("workspace.picker.placeholder")}
          appearance="soft"
          value={memberQuery}
          onChangeText={setMemberQuery}
          editable={!disabled}
        />
      ) : null}
    </View>
  );

  const listFooter =
    !available || error ? (
      <View className="gap-3 pt-4">
        {!available ? <Typography.Paragraph>{t("mobile.channel.form.unavailable")}</Typography.Paragraph> : null}
        {error ? (
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
            {error}
          </Typography.Paragraph>
        ) : null}
      </View>
    ) : null;

  return (
    <>
      {isAndroid ? (
        <AndroidHeaderButton
          placement="left"
          icon={X}
          accessibilityLabel={t("common.close")}
          disabled={saving}
          onPress={() => {
            void haptics.impact("soft");
            router.back();
          }}
        />
      ) : (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon="xmark"
            accessibilityLabel={t("common.close")}
            disabled={saving}
            onPress={() => {
              void haptics.impact("soft");
              router.back();
            }}
          >
            {t("common.close")}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      )}
      <SheetSaveAction
        dirty={dirty}
        canSave={valid && !disabled}
        pending={saving}
        label={t("workspace.create.create")}
        onSave={submit}
      />

      <SheetFlatList
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: insets.bottom + 20 }}
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter ?? undefined}
      />
    </>
  );
}

function ChannelForm({
  create,
  serverId,
  channelId,
  channel,
  available,
  store,
}: {
  create: boolean;
  serverId: string;
  channelId: string;
  channel?: ChannelSummary;
  available: boolean;
  store: MobileChannelStore;
}) {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const workspace = useMobileWorkspaceReader();
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const canManage = useMobileWorkspaceSelector(
    (current) => current.servers.find((server) => server.id === serverId)?.role !== "member",
  );
  const appearance = useWorkspaceAppearance(serverId);
  const defaultFaceStyle = workspaceDefaultFaceStyle(appearance);
  const defaultFaceSkin = appearance?.skin;
  const accent = String(useCSSVariable("--openbot-accent"));
  const [edits, setEdits] = useState<Partial<ChannelDraft>>({});
  const [agentQuery, setAgentQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const operation = useRef<{ signature: string; id: string } | null>(null);
  const base = channel ?? EMPTY_DRAFT;
  const draft: ChannelDraft = {
    name: base.name,
    title: base.title,
    instructions: base.instructions,
    members: base.members,
    leadAgentId: base.leadAgentId,
    ...edits,
  };
  if (!draft.members.some((member) => member.agentId === draft.leadAgentId))
    draft.leadAgentId = draft.members[0]?.agentId ?? null;
  const dirty = (["name", "title", "instructions", "members", "leadAgentId"] as const).some(
    (key) => JSON.stringify(draft[key]) !== JSON.stringify(base[key]),
  );
  const valid = isChannelDraft(draft);
  const choices = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const availableIds = useMemo(() => new Set(choices.map((agent) => agent.id)), [choices]);
  const selectedIds = useMemo(() => new Set(draft.members.map((member) => member.agentId)), [draft.members]);
  const disabled = saving || !available || finished || Boolean(channel?.archived);
  // Discard turns prevention off before it repeats the action, so the hook does not warn.
  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && !finished && (dirty || saving), ({ repeat }) => {
    if (lock.current) return;
    void haptics.notification("warning");
    const text = currentText();
    Alert.alert(text.t("mobile.channel.discard.title"), text.t("mobile.channel.discard.body"), [
      { text: text.t("mobile.channel.discard.keepEditing"), style: "cancel" },
      {
        text: text.t("mobile.channel.discard.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });
  useEffect(() => {
    if (!finished) return;
    if (create) router.replace({ pathname: "/channel/[channelId]", params: { channelId, serverId } });
    else router.back();
  }, [finished, create, channelId, serverId]);
  async function run(action: () => Promise<unknown>, close: boolean) {
    if (lock.current || disabled) return;
    lock.current = true;
    setSaving(true);
    setError(null);
    try {
      await action();
      void haptics.notification("success");
      operation.current = null;
      setEdits({});
      if (close) setFinished(true);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("mobile.channel.form.saveFailed")));
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  function save() {
    if (!valid || !dirty) return;
    const signature = JSON.stringify(draft);
    if (operation.current?.signature !== signature) operation.current = { signature, id: Crypto.randomUUID() };
    const operationId = operation.current.id;
    void run(async () => {
      if (create) {
        const spacesStore = workspace().spacesStore;
        const spacesSnapshot = spacesStore.get(serverId);
        if (spacesSnapshot.available) {
          const currentSpaceId = spacesSnapshot.currentSpaceId;
          spacesStore.notePlacedChannel(serverId, channelId, currentSpaceId);
          await spacesStore.act(serverId, { kind: "place-channel", spaceId: currentSpaceId, channelId });
        }
      }
      return store.command(serverId, {
        type: "save",
        operationId,
        channelId,
        draft: { ...draft, name: draft.name.trim() },
        ...(!create ? { update: true } : {}),
      });
    }, create);
  }
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const toggle = useCallback((id: string) => {
    setEdits((current) => {
      const next = toggleChannelMember({ ...draftRef.current, ...current }, id);
      return { ...current, members: next.members, leadAgentId: next.leadAgentId };
    });
  }, []);
  const selectLead = useCallback((leadAgentId: string) => {
    setEdits((current) => ({ ...current, leadAgentId }));
  }, []);

  const filteredChoices = useMemo(() => {
    const normalized = agentQuery.trim().toLocaleLowerCase();
    if (!normalized) return choices;
    return choices.filter((agent) => agent.name.toLocaleLowerCase().includes(normalized));
  }, [agentQuery, choices]);

  const unavailableMembers = useMemo(
    () => draft.members.filter((member) => !availableIds.has(member.agentId)),
    [availableIds, draft.members],
  );

  const selectedChoices = useMemo(() => choices.filter((agent) => selectedIds.has(agent.id)), [choices, selectedIds]);

  const rows = useMemo<LegacyFormRow[]>(() => {
    const out: LegacyFormRow[] = [
      { kind: "section", id: "sec:agents", title: t("mobile.channel.form.agents"), spaced: false },
    ];
    const agentGroupCount = filteredChoices.length + unavailableMembers.length;
    if (agentGroupCount === 0) {
      out.push({
        kind: "empty",
        id: "empty:agents",
        message: agentQuery.trim()
          ? t("workspace.picker.noMatch", { query: agentQuery.trim() })
          : t("mobile.channel.form.noAgents"),
      });
    } else {
      let groupIndex = 0;
      const lastGroupIndex = agentGroupCount - 1;
      for (const agent of filteredChoices) {
        out.push({
          kind: "agent",
          id: `agent:${agent.id}`,
          agent,
          isFirst: groupIndex === 0,
          isLast: groupIndex === lastGroupIndex,
        });
        groupIndex += 1;
      }
      for (const member of unavailableMembers) {
        out.push({
          kind: "unavailable",
          id: `unavailable:${member.agentId}`,
          agentId: member.agentId,
          isFirst: groupIndex === 0,
          isLast: groupIndex === lastGroupIndex,
        });
        groupIndex += 1;
      }
    }
    if (selectedChoices.length > 0) {
      out.push({ kind: "section", id: "sec:lead", title: t("mobile.channel.form.lead"), spaced: true });
      const lastLeadIndex = selectedChoices.length - 1;
      for (let i = 0; i < selectedChoices.length; i += 1) {
        const agent = selectedChoices[i];
        if (!agent) continue;
        out.push({
          kind: "lead",
          id: `lead:${agent.id}`,
          agent,
          isFirst: i === 0,
          isLast: i === lastLeadIndex,
        });
      }
    }
    return out;
  }, [agentQuery, filteredChoices, selectedChoices, t, unavailableMembers]);

  const renderItem = useCallback(
    ({ item }: { item: LegacyFormRow }) => {
      if (item.kind === "section") {
        return (
          <View className={item.spaced ? "px-4 pt-5 pb-2" : "px-4 pb-2"}>
            <Typography type="body-xs" className="text-grouped-secondary">
              {item.title}
            </Typography>
          </View>
        );
      }
      if (item.kind === "empty") {
        return (
          <View className="overflow-hidden rounded-grouped bg-grouped">
            <SettingsRow disclosure={false}>
              <Typography.Paragraph className="text-grouped-secondary">{item.message}</Typography.Paragraph>
            </SettingsRow>
          </View>
        );
      }
      if (item.kind === "unavailable") {
        return (
          <View className={groupedRowClass(item.isFirst, item.isLast)}>
            {!item.isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
            <SettingsRow disabled={disabled} onPress={() => toggle(item.agentId)} disclosure={false}>
              <Typography.Paragraph>{t("mobile.channel.form.removeUnavailable")}</Typography.Paragraph>
            </SettingsRow>
          </View>
        );
      }
      if (item.kind === "lead") {
        return (
          <LeadChoice
            id={item.agent.id}
            name={item.agent.name}
            accent={accent}
            selected={draft.leadAgentId === item.agent.id}
            disabled={disabled}
            isFirst={item.isFirst}
            isLast={item.isLast}
            onSelect={selectLead}
          />
        );
      }
      return (
        <MemberChoice
          agent={item.agent}
          accent={accent}
          defaultFaceStyle={defaultFaceStyle}
          defaultFaceSkin={defaultFaceSkin}
          selected={selectedIds.has(item.agent.id)}
          disabled={disabled}
          isFirst={item.isFirst}
          isLast={item.isLast}
          onToggle={toggle}
        />
      );
    },
    [accent, defaultFaceSkin, defaultFaceStyle, disabled, draft.leadAgentId, selectLead, selectedIds, t, toggle],
  );

  const listHeader = (
    <View className="gap-5 pb-4">
      <SheetFormField
        label={t("mobile.channel.form.name")}
        placeholder={t("mobile.channel.form.namePlaceholder")}
        appearance="soft"
        value={draft.name}
        onChangeText={(name) => setEdits((current) => ({ ...current, name }))}
        editable={!disabled}
        maxLength={INPUT_LIMITS.agentName}
      />
      {!create ? (
        <>
          <SheetFormField
            label={t("mobile.channel.form.title")}
            appearance="soft"
            placeholder={t("mobile.channel.form.titlePlaceholder")}
            value={draft.title}
            onChangeText={(title) => setEdits((current) => ({ ...current, title }))}
            editable={!disabled}
            maxLength={INPUT_LIMITS.agentTitle}
          />
          <SheetFormField
            label={t("mobile.channel.form.instructions")}
            appearance="soft"
            placeholder={t("mobile.channel.form.instructionsPlaceholder")}
            multiline
            value={draft.instructions}
            onChangeText={(instructions) => setEdits((current) => ({ ...current, instructions }))}
            editable={!disabled}
            maxLength={INPUT_LIMITS.agentDescription}
          />
        </>
      ) : null}
      {choices.length > 0 ? (
        <SheetFormField
          label={t("workspace.picker.placeholder")}
          hideLabel
          placeholder={t("workspace.picker.placeholder")}
          appearance="soft"
          value={agentQuery}
          onChangeText={setAgentQuery}
          editable={!disabled}
        />
      ) : null}
    </View>
  );

  const listFooter = (
    <View className="gap-5 pt-5">
      {!create && !channel?.archived ? (
        <SettingsSection>
          <SettingsRow
            disabled={saving}
            onPress={() =>
              router.push({ pathname: "/channel-info/[channelId]/memories", params: { channelId, serverId } })
            }
          >
            <Typography.Paragraph>{t("mobile.channel.form.memories")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            disabled={saving}
            onPress={() =>
              router.push({ pathname: "/channel-info/[channelId]/routines", params: { channelId, serverId } })
            }
          >
            <Typography.Paragraph>{t("mobile.channel.form.routines")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {!create && !channel?.archived ? (
        <SettingsSection>
          {canManage ? (
            <SettingsRow
              disabled={disabled || dirty}
              disclosure={false}
              onPress={() => {
                const text = currentText();
                Alert.alert(text.t("mobile.channel.form.deleteTitle"), text.t("mobile.channel.form.deleteBody"), [
                  { text: text.t("common.cancel"), style: "cancel" },
                  {
                    text: text.t("common.delete"),
                    style: "destructive",
                    onPress: () =>
                      void run(
                        () => store.command(serverId, { type: "archive", operationId: Crypto.randomUUID(), channelId }),
                        true,
                      ),
                  },
                ]);
              }}
            >
              <Typography.Paragraph className="text-danger-text">
                {t("mobile.channel.form.delete")}
              </Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}
      {!available ? <Typography.Paragraph>{t("mobile.channel.form.unavailable")}</Typography.Paragraph> : null}
      {dirty && !valid ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
          {t("mobile.channel.form.invalidName")}
        </Typography.Paragraph>
      ) : null}
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </View>
  );

  return (
    <>
      {create && isAndroid ? (
        <AndroidHeaderButton
          placement="left"
          icon={X}
          accessibilityLabel={t("common.close")}
          disabled={saving}
          onPress={() => {
            void haptics.impact("soft");
            router.back();
          }}
        />
      ) : create ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon="xmark"
            accessibilityLabel={t("common.close")}
            disabled={saving}
            onPress={() => {
              void haptics.impact("soft");
              router.back();
            }}
          >
            {t("common.close")}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <SheetSaveAction
        dirty={dirty}
        canSave={valid && !disabled}
        pending={saving}
        label={t(create ? "mobile.channel.form.create" : "mobile.channel.form.save")}
        onSave={save}
      />
      <SheetFlatList
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: insets.bottom + 20 }}
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter ?? undefined}
      />
    </>
  );
}
