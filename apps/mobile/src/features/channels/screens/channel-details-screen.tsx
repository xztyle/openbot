import type { AgentFaceStyle } from "@openbot/contracts/agent-face";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  CHANNEL_ANSWER_MODES,
  CHANNEL_DESCRIPTION_LIMIT,
  CHANNEL_FOCUS_LIMIT,
  CHANNEL_TOPIC_LIMIT,
  type ChannelAnswerMode,
  type ChannelCommand,
  type ChannelGateDecision,
  type ChannelGateFallback,
  type ChannelMember,
  canAdministerServer,
  channelKind,
  channelRouting,
  channelVisibility,
  type WorkspaceAppearance,
  type WorkspaceDecision,
  type WorkspacePin,
  type WorkspaceSettings,
} from "@openbot/contracts/ipc";
import { runTeamEffect } from "@openbot/team-client";
import { hostWorkspaceSettingsCalls } from "@openbot/team-client/host-feature-clients";
import { discordChannels } from "@openbot/team-client/team-admin-requests";
import {
  type ChannelDirectory,
  conversationName,
  humanIds,
  memberById,
  previewText,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
import * as Crypto from "expo-crypto";
import { router, Stack, useNavigation } from "expo-router";
import { StackActions, usePreventRemove } from "expo-router/react-navigation";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import Pin from "lucide-react-native/icons/pin";
import Plug from "lucide-react-native/icons/plug";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import UserMinus from "lucide-react-native/icons/user-minus";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { AtelierFaceThumbnail } from "@/features/agents/components/atelier-face";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import {
  createChannelReaderMatcher,
  isChannelReader,
  isSoleAgentDmChannel,
  resolveChannelReaderId,
} from "@/features/channels/model/channel-reader";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { agentSpaceFromSnapshot, channelSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import { useWorkspaceAppearance } from "@/features/workspace/components/workspace-theme-sync";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { SheetFlatList } from "@/shared/components/sheet-flat-list";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { openAgentChat, openBusinessScreen } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type DetailsTab = "about" | "members" | "pins" | "integrations" | "decisions" | "settings";

const CHANNEL_ROUTE = "channel/[channelId]";
const CHANNEL_THREAD_ROUTE = "channel-thread/[channelId]";

const GATE_FALLBACK_KEY = {
  timeout: "workspace.app.gate.timeout",
  error: "workspace.app.gate.error",
  invalid: "workspace.app.gate.invalid",
  interrupted: "workspace.app.gate.interrupted",
} as const satisfies Record<
  ChannelGateFallback,
  | "workspace.app.gate.timeout"
  | "workspace.app.gate.error"
  | "workspace.app.gate.invalid"
  | "workspace.app.gate.interrupted"
>;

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

const InvitePersonRow = memo(function InvitePersonRow({
  id,
  name,
  selected,
  accent,
  isFirst,
  isLast,
  onToggle,
}: {
  id: string;
  name: string;
  selected: boolean;
  accent: string;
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
        accessibilityState={{ checked: selected }}
        onPress={() => {
          void haptics.selection();
          onToggle(id);
        }}
        className="min-h-12 flex-row items-center gap-3 px-4 py-3"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Typography.Paragraph className="flex-1" numberOfLines={1}>
          {name}
        </Typography.Paragraph>
        {selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
      </Pressable>
    </View>
  );
});

const InviteAgentRow = memo(function InviteAgentRow({
  agent,
  selected,
  accent,
  defaultFaceStyle,
  defaultFaceSkin,
  isFirst,
  isLast,
  onToggle,
}: {
  agent: MobileAgent;
  selected: boolean;
  accent: string;
  defaultFaceStyle: AgentFaceStyle | "auto" | undefined;
  defaultFaceSkin: WorkspaceAppearance["skin"] | undefined;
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
        accessibilityState={{ checked: selected }}
        onPress={() => {
          void haptics.selection();
          onToggle(agent.id);
        }}
        className="min-h-12 flex-row items-center gap-3 px-4 py-3"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        {agent.avatarUrl ? (
          <BloubAvatarThumbnail
            agentId={agent.id}
            serverId={agent.serverId}
            seed={agent.avatarSeed}
            hue={agent.avatarHue}
            size={30}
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
            size={30}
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

const ChannelPersonMemberRow = memo(function ChannelPersonMemberRow({
  memberId,
  name,
  roleLabel,
  canRemove,
  busy,
  muted,
  isFirst,
  isLast,
  onRemove,
}: {
  memberId: string;
  name: string;
  roleLabel: string | undefined;
  canRemove: boolean;
  busy: boolean;
  muted: string;
  isFirst: boolean;
  isLast: boolean;
  onRemove: (memberId: string, name: string) => void;
}) {
  const { t } = useText();
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        disclosure={false}
        supportingText={roleLabel}
        trailing={
          canRemove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.details.remove", { name })}
              disabled={busy}
              hitSlop={8}
              onPress={() => onRemove(memberId, name)}
              className="p-1.5"
            >
              <UserMinus size={18} color={muted} strokeWidth={1.8} />
            </Pressable>
          ) : null
        }
      >
        <Typography.Paragraph>{name}</Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

const ChannelAgentMemberRow = memo(function ChannelAgentMemberRow({
  member,
  agent,
  resolvedName,
  effectiveMode,
  canEditAgent,
  canRemove,
  busy,
  dark,
  muted,
  answerModeOptions,
  defaultFaceStyle,
  defaultFaceSkin,
  isFirst,
  isLast,
  onChangeAnswerMode,
  onSaveFocus,
  onRemove,
}: {
  member: ChannelMember;
  agent: MobileAgent | undefined;
  resolvedName: string;
  effectiveMode: ChannelAnswerMode;
  canEditAgent: boolean;
  canRemove: boolean;
  busy: boolean;
  dark: boolean;
  muted: string;
  answerModeOptions: { value: ChannelAnswerMode; label: string }[];
  defaultFaceStyle: AgentFaceStyle | "auto" | undefined;
  defaultFaceSkin: WorkspaceAppearance["skin"] | undefined;
  isFirst: boolean;
  isLast: boolean;
  onChangeAnswerMode: (agentId: string, nextMode: ChannelAnswerMode) => void;
  onSaveFocus: (agentId: string, trimmedFocus: string) => Promise<boolean>;
  onRemove: (agentId: string, name: string) => void;
}) {
  const { t } = useText();
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const savedFocus = member.focus ?? "";
  const draftFocus = focusDraft ?? savedFocus;
  const focusDirty = draftFocus.trim() !== savedFocus.trim();

  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <View className="gap-2.5 px-4 py-3">
        <View className="flex-row items-center gap-3">
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={t("mobile.chat.exchange.openChat", { name: resolvedName })}
            onPress={() => {
              void haptics.selection();
              openAgentChat(member.agentId);
            }}
            className="min-w-0 flex-1 flex-row items-center gap-3"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            {agent?.avatarUrl ? (
              <BloubAvatarThumbnail
                agentId={agent.id}
                serverId={agent.serverId}
                seed={agent.avatarSeed}
                hue={agent.avatarHue}
                size={32}
              />
            ) : (
              <AtelierFaceThumbnail
                id={agent?.avatarSeed ?? member.agentId}
                name={agent?.name ?? resolvedName}
                title={agent?.title}
                style={agent?.faceStyle ?? defaultFaceStyle}
                faceSeed={agent?.faceSeed}
                skin={agent?.faceSkin ?? defaultFaceSkin}
                state={agent?.sleepingSince ? "sleeping" : "idle"}
                size={32}
              />
            )}
            <View className="min-w-0 flex-1">
              <Typography.Paragraph weight="medium" numberOfLines={1}>
                {resolvedName}
              </Typography.Paragraph>
              <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                {t("workspace.member.ai")}
              </Typography.Paragraph>
            </View>
          </Pressable>
          {canRemove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.details.remove", { name: resolvedName })}
              disabled={busy}
              hitSlop={8}
              onPress={() => onRemove(member.agentId, resolvedName)}
              className="p-1.5"
            >
              <UserMinus size={18} color={muted} strokeWidth={1.8} />
            </Pressable>
          ) : null}
        </View>

        {canEditAgent ? (
          <>
            <View className="flex-row items-center justify-between gap-2">
              <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                {t("workspace.details.answers")}
              </Typography.Paragraph>
              <SettingsPicker
                value={effectiveMode}
                options={answerModeOptions}
                enabled={!busy}
                dark={dark}
                label={t("workspace.details.answerMode", { name: resolvedName })}
                onChange={(nextMode) => onChangeAnswerMode(member.agentId, nextMode)}
              />
            </View>

            <View className="gap-2">
              <SheetFormField
                label={t("workspace.details.focus", { name: resolvedName })}
                hideLabel
                placeholder={t("workspace.details.focusPlaceholder")}
                appearance="soft"
                value={draftFocus}
                onChangeText={setFocusDraft}
                editable={!busy}
                maxLength={CHANNEL_FOCUS_LIMIT}
              />
              {focusDirty ? (
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={busy}
                  onPress={() => {
                    const trimmed = draftFocus.trim();
                    void onSaveFocus(member.agentId, trimmed).then((ok) => {
                      if (ok) setFocusDraft(null);
                    });
                  }}
                >
                  <Button.Label>{t("common.save")}</Button.Label>
                </Button>
              ) : null}
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
});

type MemberTabRow =
  | { kind: "section"; id: string; title: string; spaced: boolean }
  | { kind: "invite-person"; id: string; person: { id: string; name: string }; isFirst: boolean; isLast: boolean }
  | { kind: "invite-agent"; id: string; agent: MobileAgent; isFirst: boolean; isLast: boolean }
  | { kind: "invite-empty"; id: string; message: string }
  | { kind: "invite-submit"; id: string }
  | {
      kind: "person";
      id: string;
      memberId: string;
      name: string;
      roleLabel: string | undefined;
      isFirst: boolean;
      isLast: boolean;
    }
  | { kind: "agent"; id: string; member: ChannelMember; isFirst: boolean; isLast: boolean }
  | { kind: "no-agents"; id: string };

const EMPTY_MEMBER_ROWS: readonly MemberTabRow[] = [];

export function ChannelDetailsScreen({ serverId, channelId }: { serverId: string; channelId: string }) {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const dark = isDarkTheme(theme);
  const accent = String(useCSSVariable("--openbot-accent"));
  const muted = String(useThemeColor("muted"));
  const workspace = useMobileWorkspaceReader();
  const forkHost = useIsForkHost(serverId);
  const appearance = useWorkspaceAppearance(serverId);
  const defaultFaceStyle = workspaceDefaultFaceStyle(appearance);
  const defaultFaceSkin = appearance?.skin;
  const sheetStack = useNavigation().getParent();
  const { session } = useMobileSession();
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const hiddenAgents = useMobileWorkspaceSelector((current) =>
    current.activeServer.id === serverId ? current.hiddenAgents : null,
  );
  const server = useMobileWorkspaceSelector((current) => current.servers.find((item) => item.id === serverId));
  const spaces = useServerSpaces(serverId);
  const { activeMembers } = useServerMembers(serverId);
  const state = useChannels(serverId, channelId);

  const summary = state.channels.find((item) => item.id === channelId);
  const page = state.pages.get(channelId);
  const channel = summary ?? page?.channel;
  const lastChannel = useRef(channel);
  if (channel) lastChannel.current = channel;
  const current = channel ?? lastChannel.current;

  const online = server?.state === "online";
  const isAdmin = canAdministerServer(server?.role);
  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const hiddenAgentSet = useMemo(() => new Set((hiddenAgents ?? []).map((agent) => agent.id)), [hiddenAgents]);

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

  const [tab, setTab] = useState<DetailsTab>("about");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // About tab draft fields.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [topicDraft, setTopicDraft] = useState<string | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);

  // Members tab state: invite picker. Per-agent focus drafts live inside each memoized member row.
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteQuery, setInviteQuery] = useState("");
  const [invitePeopleIds, setInvitePeopleIds] = useState<string[]>([]);
  const [inviteAgentIds, setInviteAgentIds] = useState<string[]>([]);

  // Pins tab state.
  const [pins, setPins] = useState<WorkspacePin[] | null>(null);
  const [pinsLoading, setPinsLoading] = useState(false);
  const [pinsError, setPinsError] = useState<string | null>(null);

  // Integrations tab state (Discord bridge).
  const [discordGuilds, setDiscordGuilds] = useState<{ id: string; name: string }[] | null>(null);
  const [discordGuildsError, setDiscordGuildsError] = useState<string | null>(null);
  const [selectedGuildId, setSelectedGuildId] = useState("");
  const [discordChannelOptions, setDiscordChannelOptions] = useState<{ id: string; name: string }[]>([]);
  const [discordChannelsLoading, setDiscordChannelsLoading] = useState(false);
  const [selectedDiscordChannelId, setSelectedDiscordChannelId] = useState("");
  const [discordError, setDiscordError] = useState<string | null>(null);

  // Decisions tab state.
  const [decisions, setDecisions] = useState<WorkspaceDecision[] | null>(null);
  const [decisionsLoading, setDecisionsLoading] = useState(false);
  const [decisionsError, setDecisionsError] = useState<string | null>(null);

  // Settings tab state (hands-off mode from workspace settings).
  const [wsSettings, setWsSettings] = useState<WorkspaceSettings | null>(null);

  const kind = current ? channelKind(current) : "channel";
  const visibility = current ? channelVisibility(current) : "public";
  const routing = current ? channelRouting(current) : "responders";
  const joined = isChannelReader(directory, server?.membershipId, session?.user.id, current, server?.memberId);
  const archived = Boolean(current?.archived);

  const nameValue = nameDraft ?? current?.name ?? "";
  const topicValue = topicDraft ?? current?.topic ?? "";
  const descriptionValue = descriptionDraft ?? current?.description ?? "";

  const aboutDirty = Boolean(
    current &&
      ((kind === "channel" && nameDraft !== null && nameDraft.trim() !== current.name) ||
        (topicDraft !== null && topicDraft !== (current.topic ?? "")) ||
        (descriptionDraft !== null && descriptionDraft !== (current.description ?? ""))),
  );
  const aboutValid = kind !== "channel" || nameValue.trim().length > 0;

  const [discarding, setDiscarding] = useState(false);
  const [finished, setFinished] = useState(false);
  usePreventRemove(!discarding && !finished && (aboutDirty || busy), ({ repeat }) => {
    if (busy) return;
    void haptics.notification("warning");
    const text = currentText();
    Alert.alert(text.t("common.unsaved.title"), text.t("common.unsaved.description"), [
      { text: text.t("common.unsaved.keepEditing"), style: "cancel" },
      {
        text: text.t("common.unsaved.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  // Navigate after `finished` commits so `usePreventRemove` is disabled, closing both this details
  // sheet and any underlying channel/thread route for the left or archived channel.
  useEffect(() => {
    if (!finished) return;
    if (!sheetStack) {
      router.back();
      return;
    }
    const navState = sheetStack.getState();
    const below = navState?.routes[navState.index - 1];
    const params = below?.params;
    const belowIsThisChannel =
      below &&
      (below.name === CHANNEL_ROUTE || below.name === CHANNEL_THREAD_ROUTE) &&
      params &&
      "channelId" in params &&
      params.channelId === channelId;
    if (belowIsThisChannel) {
      let popCount = 2;
      const twoBelow = navState.routes[navState.index - 2];
      const twoParams = twoBelow?.params;
      if (
        below.name === CHANNEL_THREAD_ROUTE &&
        twoBelow?.name === CHANNEL_ROUTE &&
        twoParams &&
        "channelId" in twoParams &&
        twoParams.channelId === channelId
      ) {
        popCount = 3;
      }
      sheetStack.dispatch(StackActions.pop(popCount));
    } else {
      sheetStack.goBack();
    }
  }, [channelId, finished, sheetStack]);

  const jumpToMessage = useCallback(
    (messageId: string, threadRootId?: string | null) => {
      void haptics.selection();
      const focusNonce = Crypto.randomUUID();
      if (!sheetStack) {
        if (threadRootId) {
          router.replace({
            pathname: "/channel-thread/[channelId]",
            params: { channelId, rootId: threadRootId, serverId, messageId, focusNonce },
          });
        } else {
          router.replace({
            pathname: "/channel/[channelId]",
            params: { channelId, serverId, messageId, focusNonce },
          });
        }
        return;
      }
      const navState = sheetStack.getState();
      const below = navState?.routes[navState.index - 1];
      const params = below?.params;
      if (threadRootId) {
        const sameThreadBelow =
          below?.name === CHANNEL_THREAD_ROUTE &&
          params &&
          "channelId" in params &&
          params.channelId === channelId &&
          "rootId" in params &&
          params.rootId === threadRootId;
        if (sameThreadBelow) {
          sheetStack.dispatch(
            StackActions.popTo(
              CHANNEL_THREAD_ROUTE,
              { channelId, rootId: threadRootId, serverId, messageId, focusNonce },
              { merge: true },
            ),
          );
        } else {
          sheetStack.dispatch(
            StackActions.replace(CHANNEL_THREAD_ROUTE, {
              channelId,
              rootId: threadRootId,
              serverId,
              messageId,
              focusNonce,
            }),
          );
        }
        return;
      }
      const sameChannelInStack = navState?.routes
        .slice(0, navState.index)
        .some(
          (route) =>
            route.name === CHANNEL_ROUTE &&
            route.params &&
            "channelId" in route.params &&
            route.params.channelId === channelId,
        );
      if (sameChannelInStack) {
        sheetStack.dispatch(
          StackActions.popTo(CHANNEL_ROUTE, { channelId, serverId, messageId, focusNonce }, { merge: true }),
        );
      } else {
        sheetStack.dispatch(StackActions.replace(CHANNEL_ROUTE, { channelId, serverId, messageId, focusNonce }));
      }
    },
    [channelId, serverId, sheetStack],
  );

  const runCommand = useCallback(
    async (command: ChannelCommand, fallbackMessage: string): Promise<boolean> => {
      if (busy) return false;
      setBusy(true);
      setError(null);
      try {
        await state.store.command(serverId, command);
        void haptics.notification("success");
        return true;
      } catch (cause) {
        void haptics.notification("error");
        setError(errorMessage(cause, fallbackMessage));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, errorMessage, serverId, state.store],
  );

  // Load pins when Pins tab opens.
  useEffect(() => {
    if (tab !== "pins" || !online) return;
    let active = true;
    setPinsLoading(true);
    setPinsError(null);
    void workspace()
      .channelsApi(serverId)
      .workspacePins({ channelId })
      .then((result) => {
        if (active) setPins(result.pins);
      })
      .catch((cause: unknown) => {
        if (active) {
          setPinsError(errorMessage(cause, t("workspace.message.actionFailed")));
        }
      })
      .finally(() => {
        if (active) setPinsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [channelId, errorMessage, online, serverId, t, tab, workspace]);

  // Load decisions when Decisions tab opens.
  useEffect(() => {
    if (tab !== "decisions" || !online || kind !== "channel") return;
    let active = true;
    setDecisionsLoading(true);
    setDecisionsError(null);
    void workspace()
      .channelsApi(serverId)
      .workspaceDecisions({ channelId })
      .then((result) => {
        if (active) setDecisions(result.decisions);
      })
      .catch((cause: unknown) => {
        if (active) {
          setDecisionsError(errorMessage(cause, t("mobile.channel.records.loadFailed")));
        }
      })
      .finally(() => {
        if (active) setDecisionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [channelId, errorMessage, kind, online, serverId, t, tab, workspace]);

  // Load Discord guilds when Integrations tab opens and channel is unlinked.
  const hasDiscordLink = Boolean(current?.discordLink);
  useEffect(() => {
    if (tab !== "integrations" || !online || !isAdmin || hasDiscordLink || discordGuilds !== null) return;
    let active = true;
    setDiscordGuildsError(null);
    void workspace()
      .loadMessagingConnections("discord", serverId)
      .then((overview) => {
        if (!active) return;
        const guilds = overview.connections
          .filter((connection) => connection.platform === "discord")
          .map((connection) => ({ id: connection.workspaceId, name: connection.workspaceName }));
        setDiscordGuilds(guilds);
        if (guilds[0]) setSelectedGuildId(guilds[0].id);
      })
      .catch((cause: unknown) => {
        if (active) {
          setDiscordGuildsError(errorMessage(cause, t("workspace.app.discord.channelsFailed")));
        }
      });
    return () => {
      active = false;
    };
  }, [discordGuilds, errorMessage, hasDiscordLink, isAdmin, online, serverId, t, tab, workspace]);

  // Load Discord channels for the selected guild.
  useEffect(() => {
    if (!selectedGuildId || tab !== "integrations" || !online || !isAdmin || hasDiscordLink) return;
    let active = true;
    setDiscordError(null);
    setDiscordChannelOptions([]);
    setSelectedDiscordChannelId("");
    setDiscordChannelsLoading(true);
    void runTeamEffect(discordChannels(workspace().teamApi(serverId), { workspaceId: selectedGuildId }))
      .then((list) => {
        if (!active) return;
        setDiscordChannelOptions(list.channels);
        if (list.channels[0]) setSelectedDiscordChannelId(list.channels[0].id);
      })
      .catch(() => {
        if (active) setDiscordError(t("workspace.app.discord.channelsFailed"));
      })
      .finally(() => {
        if (active) setDiscordChannelsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hasDiscordLink, isAdmin, online, selectedGuildId, serverId, t, tab, workspace]);

  // Load workspace settings for Hands-off mode when Settings tab opens.
  useEffect(() => {
    if (tab !== "settings" || !online || !isAdmin || kind !== "channel" || wsSettings !== null) return;
    let active = true;
    void hostWorkspaceSettingsCalls(() => workspace().teamApi(serverId))
      .getWorkspaceSettings()
      .then((loaded) => {
        if (active) setWsSettings(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAdmin, kind, online, serverId, tab, workspace, wsSettings]);

  const saveAbout = useCallback(async () => {
    if (!current || !aboutDirty || !aboutValid) return;
    const trimmedName = nameValue.trim();
    const ok = await runCommand(
      {
        type: "set-meta",
        operationId: Crypto.randomUUID(),
        channelId,
        ...(kind === "channel" && nameDraft !== null && trimmedName !== current.name ? { name: trimmedName } : {}),
        ...(topicDraft !== null && topicDraft !== (current.topic ?? "") ? { topic: topicDraft } : {}),
        ...(descriptionDraft !== null && descriptionDraft !== (current.description ?? "")
          ? { description: descriptionDraft }
          : {}),
      },
      t("workspace.app.error.meta"),
    );
    if (ok) {
      setNameDraft(null);
      setTopicDraft(null);
      setDescriptionDraft(null);
    }
  }, [
    aboutDirty,
    aboutValid,
    channelId,
    current,
    descriptionDraft,
    kind,
    nameDraft,
    nameValue,
    runCommand,
    t,
    topicDraft,
  ]);

  const channelHumanIds = useMemo(() => (current ? humanIds(current) : []), [current]);
  const channelHumanSet = useMemo(() => new Set(channelHumanIds), [channelHumanIds]);
  const channelAgentSet = useMemo(
    () => new Set((current?.members ?? []).map((member) => member.agentId)),
    [current?.members],
  );

  const totalMembers = channelHumanIds.length + (current?.members.length ?? 0);

  const visibleTabs = useMemo<DetailsTab[]>(() => {
    const list: DetailsTab[] = ["about", "members", "pins"];
    if (kind === "channel") list.push("integrations", "decisions");
    list.push("settings");
    return list;
  }, [kind]);

  const tabLabel = (key: DetailsTab): string => {
    switch (key) {
      case "about":
        return t("workspace.details.about");
      case "members":
        return t("workspace.details.membersTab", { count: totalMembers });
      case "pins":
        return t("workspace.details.pins");
      case "integrations":
        return t("workspace.details.integrations");
      case "decisions":
        return t("workspace.details.decisions");
      case "settings":
        return t("workspace.details.settings");
    }
  };

  const answerLogEntries = useMemo(() => {
    if (!isAdmin || !page) return [];
    const items: { key: string; decision: ChannelGateDecision; text: string; at: number }[] = [];
    for (const entry of [...page.messages].reverse()) {
      for (const decision of entry.gateDecisions ?? []) {
        items.push({
          key: `${entry.id}:${decision.agentId}:${decision.round ?? 1}`,
          decision,
          text: previewText(entry.message.text, 80),
          at: Date.parse(entry.message.createdAt),
        });
      }
      if (items.length >= 12) break;
    }
    return items.slice(0, 12);
  }, [isAdmin, page]);

  const currentSpaceId = spaces.available ? channelSpaceFromSnapshot(spaces, channelId) : null;

  const inviteCandidates = useMemo(() => {
    const q = inviteQuery.trim().toLocaleLowerCase();
    const availablePeople = directory.people.filter(
      (person) => !channelHumanSet.has(person.id) && (!q || person.name.toLocaleLowerCase().includes(q)),
    );
    const availableAgents = serverAgents.filter(
      (agent) =>
        !channelAgentSet.has(agent.id) &&
        !hiddenAgentSet.has(agent.id) &&
        (!spaces.available || agentSpaceFromSnapshot(spaces, agent.id) === currentSpaceId) &&
        (!q || agent.name.toLocaleLowerCase().includes(q)),
    );
    return { people: availablePeople, agents: availableAgents };
  }, [
    channelAgentSet,
    channelHumanSet,
    currentSpaceId,
    directory.people,
    hiddenAgentSet,
    inviteQuery,
    serverAgents,
    spaces,
  ]);

  const displayName = current ? (kind === "channel" ? `#${current.name}` : conversationName(directory, current)) : "";

  const answerModeOptions = useMemo<{ value: ChannelAnswerMode; label: string }[]>(
    () =>
      CHANNEL_ANSWER_MODES.map((mode) => ({
        value: mode,
        label:
          mode === "mention"
            ? t("workspace.answerMode.mention")
            : mode === "always"
              ? t("workspace.answerMode.always")
              : mode === "always-no-gate"
                ? t("workspace.answerMode.alwaysNoGate")
                : t("workspace.answerMode.lead"),
      })),
    [t],
  );

  const invitePeopleSet = useMemo(() => new Set(invitePeopleIds), [invitePeopleIds]);
  const inviteAgentSet = useMemo(() => new Set(inviteAgentIds), [inviteAgentIds]);

  const toggleInvitePerson = useCallback((id: string) => {
    setInvitePeopleIds((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  }, []);

  const toggleInviteAgent = useCallback((id: string) => {
    setInviteAgentIds((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  }, []);

  const handleLeave = useCallback(() => {
    const text = currentText();
    Alert.alert(
      text.t("workspace.confirm.leaveTitle", { name: displayName }),
      visibility === "private" ? text.t("workspace.confirm.leaveDescription") : text.t("workspace.details.leaveHint"),
      [
        { text: text.t("common.cancel"), style: "cancel" },
        {
          text: text.t("workspace.details.leaveButton"),
          style: "destructive",
          onPress: () => {
            void runCommand(
              { type: "leave", operationId: Crypto.randomUUID(), channelId },
              text.t("workspace.app.error.leave"),
            ).then((ok) => {
              if (ok) setFinished(true);
            });
          },
        },
      ],
    );
  }, [channelId, displayName, runCommand, visibility]);

  const handleRemovePerson = useCallback(
    (memberId: string, name: string) => {
      if (directory.isReader(memberId)) {
        handleLeave();
        return;
      }
      const text = currentText();
      Alert.alert(
        text.t("workspace.confirm.removeTitle", { name, channel: displayName }),
        text.t("workspace.confirm.removeDescription"),
        [
          { text: text.t("common.cancel"), style: "cancel" },
          {
            text: text.t("common.remove"),
            style: "destructive",
            onPress: () => {
              void runCommand(
                {
                  type: "remove",
                  operationId: Crypto.randomUUID(),
                  channelId,
                  humanMemberIds: [memberId],
                  agentIds: [],
                },
                text.t("workspace.app.error.remove"),
              );
            },
          },
        ],
      );
    },
    [channelId, directory, displayName, handleLeave, runCommand],
  );

  const handleRemoveAgent = useCallback(
    (agentId: string, name: string) => {
      const text = currentText();
      Alert.alert(
        text.t("workspace.confirm.removeTitle", { name, channel: displayName }),
        text.t("workspace.confirm.removeDescription"),
        [
          { text: text.t("common.cancel"), style: "cancel" },
          {
            text: text.t("common.remove"),
            style: "destructive",
            onPress: () => {
              void runCommand(
                {
                  type: "remove",
                  operationId: Crypto.randomUUID(),
                  channelId,
                  humanMemberIds: [],
                  agentIds: [agentId],
                },
                text.t("workspace.app.error.remove"),
              );
            },
          },
        ],
      );
    },
    [channelId, displayName, runCommand],
  );

  const handleChangeAnswerMode = useCallback(
    (agentId: string, nextMode: ChannelAnswerMode) => {
      void runCommand(
        {
          type: "set-member",
          operationId: Crypto.randomUUID(),
          channelId,
          agentId,
          answerMode: nextMode,
        },
        t("workspace.app.error.member"),
      );
    },
    [channelId, runCommand, t],
  );

  const handleSaveFocus = useCallback(
    (agentId: string, trimmedFocus: string) =>
      runCommand(
        {
          type: "set-member",
          operationId: Crypto.randomUUID(),
          channelId,
          agentId,
          focus: trimmedFocus.length > 0 ? trimmedFocus : null,
        },
        t("workspace.app.error.member"),
      ),
    [channelId, runCommand, t],
  );

  const handleInviteSubmit = useCallback(async () => {
    if (invitePeopleIds.length === 0 && inviteAgentIds.length === 0) return;
    const ok = await runCommand(
      {
        type: "invite",
        operationId: Crypto.randomUUID(),
        channelId,
        humanMemberIds: invitePeopleIds,
        members: inviteAgentIds.map((agentId) => ({ agentId })),
      },
      t("workspace.app.error.invite"),
    );
    if (ok) {
      setInvitePeopleIds([]);
      setInviteAgentIds([]);
      setInviteQuery("");
      setInviteOpen(false);
    }
  }, [channelId, inviteAgentIds, invitePeopleIds, runCommand, t]);

  const canInviteMembers = joined && !archived && kind !== "dm" && online;
  const canRemoveMember = isAdmin && !archived && online && kind !== "dm";
  const canEditAgent = joined && !archived && online && kind === "channel";
  const memberList = current?.members ?? [];

  const memberRows = useMemo<readonly MemberTabRow[]>(() => {
    if (tab !== "members" || !current) return EMPTY_MEMBER_ROWS;
    const out: MemberTabRow[] = [];
    if (canInviteMembers && inviteOpen) {
      if (inviteCandidates.people.length > 0) {
        out.push({ kind: "section", id: "sec:invite-people", title: t("workspace.picker.people"), spaced: false });
        const lastIndex = inviteCandidates.people.length - 1;
        for (let i = 0; i < inviteCandidates.people.length; i += 1) {
          const person = inviteCandidates.people[i];
          if (!person) continue;
          out.push({
            kind: "invite-person",
            id: `invite-person:${person.id}`,
            person: { id: person.id, name: person.name },
            isFirst: i === 0,
            isLast: i === lastIndex,
          });
        }
      }
      if (inviteCandidates.agents.length > 0) {
        out.push({
          kind: "section",
          id: "sec:invite-agents",
          title: t("workspace.picker.agents"),
          spaced: inviteCandidates.people.length > 0,
        });
        const lastIndex = inviteCandidates.agents.length - 1;
        for (let i = 0; i < inviteCandidates.agents.length; i += 1) {
          const agent = inviteCandidates.agents[i];
          if (!agent) continue;
          out.push({
            kind: "invite-agent",
            id: `invite-agent:${agent.id}`,
            agent,
            isFirst: i === 0,
            isLast: i === lastIndex,
          });
        }
      }
      if (inviteCandidates.people.length === 0 && inviteCandidates.agents.length === 0) {
        out.push({
          kind: "invite-empty",
          id: "invite-empty",
          message: inviteQuery.trim()
            ? t("workspace.picker.noMatch", { query: inviteQuery.trim() })
            : t("workspace.view.noMatch"),
        });
      }
      if (invitePeopleIds.length > 0 || inviteAgentIds.length > 0) {
        out.push({ kind: "invite-submit", id: "invite-submit" });
      }
    }

    if (channelHumanIds.length > 0) {
      const rolesById = new Map(directory.people.map((candidate) => [candidate.id, candidate.role]));
      out.push({
        kind: "section",
        id: "sec:people",
        title: t("workspace.details.people", { count: channelHumanIds.length }),
        spaced: out.length > 0,
      });
      const lastIndex = channelHumanIds.length - 1;
      for (let i = 0; i < channelHumanIds.length; i += 1) {
        const memberId = channelHumanIds[i];
        if (!memberId) continue;
        const person = memberById(directory, memberId);
        const role = rolesById.get(memberId);
        const roleLabel =
          role === "owner"
            ? t("workspace.role.owner")
            : role === "admin"
              ? t("workspace.role.admin")
              : role === "member"
                ? t("workspace.role.member")
                : undefined;
        out.push({
          kind: "person",
          id: `person:${memberId}`,
          memberId,
          name: person.name,
          roleLabel,
          isFirst: i === 0,
          isLast: i === lastIndex,
        });
      }
    }

    out.push({
      kind: "section",
      id: "sec:agents",
      title: t("workspace.details.agents", { count: memberList.length }),
      spaced: out.length > 0,
    });
    if (memberList.length === 0) {
      out.push({ kind: "no-agents", id: "no-agents" });
    } else {
      const lastIndex = memberList.length - 1;
      for (let i = 0; i < memberList.length; i += 1) {
        const member = memberList[i];
        if (!member) continue;
        out.push({
          kind: "agent",
          id: `agent:${member.agentId}`,
          member,
          isFirst: i === 0,
          isLast: i === lastIndex,
        });
      }
    }
    return out;
  }, [
    canInviteMembers,
    channelHumanIds,
    current,
    directory,
    inviteAgentIds.length,
    inviteCandidates.agents,
    inviteCandidates.people,
    inviteOpen,
    invitePeopleIds.length,
    inviteQuery,
    memberList,
    t,
    tab,
  ]);

  const currentLeadAgentId = current?.leadAgentId ?? null;
  const renderMemberRow = useCallback(
    ({ item }: { item: MemberTabRow }) => {
      switch (item.kind) {
        case "section":
          return (
            <View className={item.spaced ? "px-4 pt-5 pb-2" : "px-4 pb-2"}>
              <Typography type="body-xs" className="text-grouped-secondary">
                {item.title}
              </Typography>
            </View>
          );
        case "invite-person":
          return (
            <InvitePersonRow
              id={item.person.id}
              name={item.person.name}
              selected={invitePeopleSet.has(item.person.id)}
              accent={accent}
              isFirst={item.isFirst}
              isLast={item.isLast}
              onToggle={toggleInvitePerson}
            />
          );
        case "invite-agent":
          return (
            <InviteAgentRow
              agent={item.agent}
              selected={inviteAgentSet.has(item.agent.id)}
              accent={accent}
              defaultFaceStyle={defaultFaceStyle}
              defaultFaceSkin={defaultFaceSkin}
              isFirst={item.isFirst}
              isLast={item.isLast}
              onToggle={toggleInviteAgent}
            />
          );
        case "invite-empty":
          return (
            <View className="pt-2">
              <SettingsNote>{item.message}</SettingsNote>
            </View>
          );
        case "invite-submit":
          return (
            <View className="pt-3">
              <Button variant="primary" isDisabled={busy} onPress={() => void handleInviteSubmit()}>
                <Button.Label>{t("workspace.app.invite.add")}</Button.Label>
              </Button>
            </View>
          );
        case "person":
          return (
            <ChannelPersonMemberRow
              memberId={item.memberId}
              name={item.name}
              roleLabel={item.roleLabel}
              canRemove={canRemoveMember}
              busy={busy}
              muted={muted}
              isFirst={item.isFirst}
              isLast={item.isLast}
              onRemove={handleRemovePerson}
            />
          );
        case "no-agents":
          return (
            <View className="overflow-hidden rounded-grouped bg-grouped">
              <SettingsRow disclosure={false}>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("mobile.channel.form.noAgents")}
                </Typography.Paragraph>
              </SettingsRow>
            </View>
          );
        case "agent": {
          const agent = agentsById.get(item.member.agentId);
          const resolved = memberById(directory, item.member.agentId);
          const effectiveMode: ChannelAnswerMode =
            item.member.answerMode ?? (currentLeadAgentId === item.member.agentId ? "lead" : "mention");
          return (
            <ChannelAgentMemberRow
              member={item.member}
              agent={agent}
              resolvedName={resolved.name}
              effectiveMode={effectiveMode}
              canEditAgent={canEditAgent}
              canRemove={canRemoveMember}
              busy={busy}
              dark={dark}
              muted={muted}
              answerModeOptions={answerModeOptions}
              defaultFaceStyle={defaultFaceStyle}
              defaultFaceSkin={defaultFaceSkin}
              isFirst={item.isFirst}
              isLast={item.isLast}
              onChangeAnswerMode={handleChangeAnswerMode}
              onSaveFocus={handleSaveFocus}
              onRemove={handleRemoveAgent}
            />
          );
        }
      }
    },
    [
      accent,
      agentsById,
      answerModeOptions,
      busy,
      canEditAgent,
      canRemoveMember,
      currentLeadAgentId,
      dark,
      defaultFaceSkin,
      defaultFaceStyle,
      directory,
      handleChangeAnswerMode,
      handleInviteSubmit,
      handleRemoveAgent,
      handleRemovePerson,
      handleSaveFocus,
      inviteAgentSet,
      invitePeopleSet,
      muted,
      t,
      toggleInviteAgent,
      toggleInvitePerson,
    ],
  );

  if (!current) {
    return (
      <SheetScrollView contentContainerClassName="gap-4 px-5 pt-5 pb-safe-offset-5">
        <Typography.Paragraph>
          {t(state.loading ? "mobile.channel.form.loading" : "mobile.channel.form.gone")}
        </Typography.Paragraph>
      </SheetScrollView>
    );
  }

  const canEditAbout = joined && !archived && online;
  const canMoveSpace =
    spaces.available && isAdmin && spaces.data.spaces.length > 1 && !isSoleAgentDmChannel(current) && online;
  const handsOffEnabled = wsSettings?.handsOffChannelIds?.includes(channelId) ?? false;

  const handleToggleHandsOff = async (next: boolean) => {
    if (!wsSettings || busy) return;
    setBusy(true);
    setError(null);
    try {
      const existing = wsSettings.handsOffChannelIds ?? [];
      const nextIds = next ? [...new Set([...existing, channelId])] : existing.filter((id) => id !== channelId);
      const updated = await hostWorkspaceSettingsCalls(() => workspace().teamApi(serverId)).setWorkspaceSettings({
        ...wsSettings,
        handsOffChannelIds: nextIds,
      });
      setWsSettings(updated);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.app.handsOff.failed")));
    } finally {
      setBusy(false);
    }
  };

  const handleUnpin = async (messageId: string) => {
    if (busy) return;
    setBusy(true);
    setPinsError(null);
    try {
      const updated = await workspace().channelsApi(serverId).workspaceSetPinned({
        operationId: Crypto.randomUUID(),
        channelId,
        messageId,
        pinned: false,
      });
      setPins(updated.pins);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setPinsError(errorMessage(cause, t("workspace.message.actionFailed")));
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = () => {
    const text = currentText();
    Alert.alert(text.t("mobile.channel.form.deleteTitle"), text.t("mobile.channel.form.deleteBody"), [
      { text: text.t("common.cancel"), style: "cancel" },
      {
        text: text.t("workspace.details.archiveButton"),
        style: "destructive",
        onPress: () => {
          void runCommand(
            { type: "archive", operationId: Crypto.randomUUID(), channelId },
            text.t("workspace.app.error.archive"),
          ).then((ok) => {
            if (ok) setFinished(true);
          });
        },
      },
    ]);
  };

  const handleMoveSpace = async (nextSpaceId: string) => {
    if (busy || nextSpaceId === currentSpaceId) return;
    setBusy(true);
    setError(null);
    try {
      await workspace().spacesStore.act(serverId, { kind: "move", spaceId: nextSpaceId, channelIds: [channelId] });
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("workspace.spaces.moveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const gateOutcome = (decision: ChannelGateDecision): string => {
    if (decision.fallback) return t(GATE_FALLBACK_KEY[decision.fallback]);
    if (decision.limited) return t("workspace.app.gate.limited");
    return decision.answer ? t("workspace.app.gate.answered") : t("workspace.app.gate.quiet");
  };

  const createdAtMs = Date.parse(current.createdAt);
  const createdByName = current.createdBy ? memberById(directory, current.createdBy.id).name : null;

  const integrationsAlert = discordGuildsError ?? discordError;

  const listHeader = (
    <View className={tab === "members" ? "gap-5 pb-4" : "gap-5"}>
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="flex-row items-center gap-2 py-1"
      >
        {visibleTabs.map((item) => {
          const active = tab === item;
          return (
            <Pressable
              key={item}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => {
                void haptics.selection();
                setTab(item);
                setError(null);
              }}
              className={active ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-control px-3.5 py-1.5"}
            >
              <Typography.Paragraph
                weight={active ? "semibold" : "medium"}
                className={active ? "text-accent-foreground" : "text-foreground"}
                style={typeScale.caption}
              >
                {tabLabel(item)}
              </Typography.Paragraph>
            </Pressable>
          );
        })}
      </ScrollView>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      {tab === "about" ? (
        <View className="gap-4">
          {kind === "channel" ? (
            <SheetFormField
              label={t("mobile.channel.form.name")}
              placeholder={t("workspace.create.namePlaceholder")}
              appearance="soft"
              value={nameValue}
              onChangeText={setNameDraft}
              editable={canEditAbout && !busy}
              maxLength={INPUT_LIMITS.agentName}
            />
          ) : null}

          <SheetFormField
            label={t("workspace.details.topic")}
            placeholder={t("workspace.details.noTopic")}
            appearance="soft"
            value={topicValue}
            onChangeText={setTopicDraft}
            editable={canEditAbout && !busy}
            maxLength={CHANNEL_TOPIC_LIMIT}
          />

          <SheetFormField
            label={t("workspace.details.description")}
            placeholder={t("workspace.details.noDescription")}
            appearance="soft"
            multiline
            value={descriptionValue}
            onChangeText={setDescriptionDraft}
            editable={canEditAbout && !busy}
            maxLength={CHANNEL_DESCRIPTION_LIMIT}
            hint={t("workspace.details.aboutDescription")}
          />

          {createdByName || !Number.isNaN(createdAtMs) ? (
            <SettingsSection title={t("workspace.details.created")}>
              <SettingsRow disclosure={false}>
                <Typography.Paragraph className="text-grouped-secondary">
                  {createdByName && !Number.isNaN(createdAtMs)
                    ? t("workspace.details.createdByOn", {
                        name: createdByName,
                        date: format.date(createdAtMs, { dateStyle: "medium" }),
                      })
                    : createdByName
                      ? t("workspace.details.createdBy", { name: createdByName })
                      : format.date(createdAtMs, { dateStyle: "medium" })}
                </Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}
        </View>
      ) : null}

      {tab === "members" && canInviteMembers ? (
        <View className="gap-3">
          <SettingsSection>
            <SettingsRow
              disclosure={false}
              expanded={inviteOpen}
              leading={<Plus size={18} color={accent} strokeWidth={2} />}
              onPress={() => setInviteOpen((open) => !open)}
            >
              <Typography.Paragraph className="text-accent">{t("workspace.details.addPeople")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          {inviteOpen ? (
            <SheetFormField
              label={t("workspace.app.invite.label")}
              hideLabel
              placeholder={t("workspace.picker.placeholder")}
              appearance="soft"
              value={inviteQuery}
              onChangeText={setInviteQuery}
            />
          ) : null}
        </View>
      ) : null}

      {tab === "pins" ? (
        <View className="gap-3">
          {pinsError ? (
            <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
              {pinsError}
            </Typography.Paragraph>
          ) : null}
          {!online && pins === null ? (
            <SettingsNote>{t("mobile.workspace.status.offline")}</SettingsNote>
          ) : pinsLoading && pins === null ? (
            <View className="flex-row items-center gap-2 px-4 py-4">
              <Spinner size="sm" />
              <Typography.Paragraph className="text-grouped-secondary">
                {t("workspace.details.pinsLoading")}
              </Typography.Paragraph>
            </View>
          ) : pinsError && (!pins || pins.length === 0) ? null : !pins || pins.length === 0 ? (
            <SettingsNote>{t("workspace.details.pinsEmpty")}</SettingsNote>
          ) : (
            <SettingsSection title={t("workspace.details.pins")}>
              {pins.map((pin) => {
                const pinnedByName = memberById(directory, pin.pinnedBy.id).name;
                return (
                  <SettingsRow
                    key={pin.messageId}
                    disclosure={false}
                    leading={<Pin size={16} color={muted} strokeWidth={2} />}
                    supportingText={`${t("workspace.details.pinnedBy", { name: pinnedByName })} · ${formatUpdatedAt(pin.at, format)}`}
                    onPress={() => jumpToMessage(pin.messageId, pin.threadRootId)}
                    trailing={
                      joined && !archived && online ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            kind === "channel"
                              ? t("workspace.message.unpinChannel")
                              : t("workspace.message.unpinConversation")
                          }
                          disabled={busy}
                          hitSlop={8}
                          onPress={() => void handleUnpin(pin.messageId)}
                          className="p-1.5"
                        >
                          <Trash2 size={17} color={muted} strokeWidth={1.8} />
                        </Pressable>
                      ) : null
                    }
                  >
                    <Typography.Paragraph weight="medium" numberOfLines={1}>
                      {pin.author.name}
                    </Typography.Paragraph>
                    <Typography.Paragraph type="body-xs" className="text-text-secondary" numberOfLines={3}>
                      {pin.preview}
                    </Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          )}
        </View>
      ) : null}

      {tab === "integrations" && kind === "channel" ? (
        <View className="gap-4">
          <SettingsSection title={t("workspace.app.discord.title")}>
            <SettingsRow
              disclosure={false}
              leading={<Plug size={18} color={muted} strokeWidth={2} />}
              supportingText={
                current.discordLink
                  ? t(
                      current.discordLink.webhook
                        ? "workspace.app.discord.linkedWebhook"
                        : "workspace.app.discord.linkedBot",
                      { name: current.discordLink.channelName },
                    )
                  : t("workspace.app.discord.notLinked")
              }
              trailing={
                current.discordLink && isAdmin && !archived && online ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={busy}
                    onPress={() => {
                      void runCommand(
                        { type: "unlink-discord", operationId: Crypto.randomUUID(), channelId },
                        t("workspace.app.error.discord"),
                      );
                    }}
                  >
                    <Button.Label>{t("workspace.app.discord.unlink")}</Button.Label>
                  </Button>
                ) : null
              }
            >
              <Typography.Paragraph weight="medium">{t("workspace.app.discord.title")}</Typography.Paragraph>
            </SettingsRow>

            {!current.discordLink && isAdmin && !archived ? (
              !online ? (
                <SettingsRow disclosure={false}>
                  <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                    {t("mobile.workspace.status.offline")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : discordGuildsError ? null : discordGuilds === null ? (
                <SettingsRow disclosure={false}>
                  <View className="flex-row items-center gap-2">
                    <Spinner size="sm" />
                    <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                      {t("workspace.app.discord.loading")}
                    </Typography.Paragraph>
                  </View>
                </SettingsRow>
              ) : discordGuilds.length === 0 ? (
                <SettingsRow disclosure={false}>
                  <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                    {t("workspace.app.discord.noServers")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : (
                <>
                  <SettingsRow
                    disclosure={false}
                    trailing={
                      <SettingsPicker
                        value={selectedGuildId}
                        options={discordGuilds.map((guild) => ({ value: guild.id, label: guild.name }))}
                        enabled={!busy}
                        dark={dark}
                        label={t("workspace.app.discord.server")}
                        onChange={setSelectedGuildId}
                      />
                    }
                  >
                    <Typography.Paragraph>{t("workspace.app.discord.server")}</Typography.Paragraph>
                  </SettingsRow>
                  {discordChannelsLoading ? (
                    <SettingsRow disclosure={false}>
                      <View className="flex-row items-center gap-2">
                        <Spinner size="sm" />
                        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                          {t("common.loading")}
                        </Typography.Paragraph>
                      </View>
                    </SettingsRow>
                  ) : discordChannelOptions.length > 0 ? (
                    <SettingsRow
                      disclosure={false}
                      trailing={
                        <SettingsPicker
                          value={selectedDiscordChannelId}
                          options={discordChannelOptions.map((item) => ({ value: item.id, label: `#${item.name}` }))}
                          enabled={!busy}
                          dark={dark}
                          label={t("workspace.app.discord.channel")}
                          onChange={setSelectedDiscordChannelId}
                        />
                      }
                    >
                      <Typography.Paragraph>{t("workspace.app.discord.channel")}</Typography.Paragraph>
                    </SettingsRow>
                  ) : !discordError ? (
                    <SettingsRow disclosure={false}>
                      <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                        {t("workspace.app.browse.empty")}
                      </Typography.Paragraph>
                    </SettingsRow>
                  ) : null}
                  <View className="px-4 py-3">
                    <Button
                      variant="primary"
                      isDisabled={!selectedGuildId || !selectedDiscordChannelId || busy}
                      onPress={() => {
                        void runCommand(
                          {
                            type: "link-discord",
                            operationId: Crypto.randomUUID(),
                            channelId,
                            connectionId: selectedGuildId,
                            discordChannelId: selectedDiscordChannelId,
                          },
                          t("workspace.app.error.discord"),
                        );
                      }}
                    >
                      <Button.Label>{t("workspace.app.discord.link")}</Button.Label>
                    </Button>
                  </View>
                </>
              )
            ) : null}
          </SettingsSection>
          {integrationsAlert ? (
            <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
              {integrationsAlert}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}

      {tab === "decisions" && kind === "channel" ? (
        <View className="gap-3">
          {decisionsError ? (
            <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
              {decisionsError}
            </Typography.Paragraph>
          ) : null}
          {!online && decisions === null ? (
            <SettingsNote>{t("mobile.workspace.status.offline")}</SettingsNote>
          ) : decisionsLoading && decisions === null ? (
            <View className="flex-row items-center gap-2 px-4 py-4">
              <Spinner size="sm" />
              <Typography.Paragraph className="text-grouped-secondary">
                {t("workspace.details.decisionsLoading")}
              </Typography.Paragraph>
            </View>
          ) : decisionsError && (!decisions || decisions.length === 0) ? null : !decisions || decisions.length === 0 ? (
            <SettingsNote>{t("workspace.details.decisionsEmpty")}</SettingsNote>
          ) : (
            <SettingsSection title={t("workspace.details.decisions")}>
              {decisions.map((decision) => {
                const agent = agentsById.get(decision.agentId);
                const resolved = memberById(directory, decision.agentId);
                return (
                  <SettingsRow
                    key={decision.id}
                    leading={
                      <BloubAvatarThumbnail
                        agentId={agent?.id ?? decision.agentId}
                        serverId={agent?.serverId ?? serverId}
                        seed={agent?.avatarSeed ?? decision.agentId}
                        hue={agent?.avatarHue ?? null}
                        size={30}
                      />
                    }
                    supportingText={format.date(decision.createdAt, { dateStyle: "medium", timeStyle: "short" })}
                    onPress={() => jumpToMessage(decision.id, decision.threadRootId)}
                  >
                    <Typography.Paragraph weight="medium" numberOfLines={1}>
                      {resolved.name}
                    </Typography.Paragraph>
                    <Typography.Paragraph type="body-xs" className="text-text-secondary" numberOfLines={4}>
                      {decision.text}
                    </Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          )}
        </View>
      ) : null}

      {tab === "settings" ? (
        <View className="gap-5">
          {spaces.available && currentSpaceId ? (
            <SettingsSection title={t("workspace.spaces.space")} footer={t("workspace.spaces.spaceHint")}>
              <SettingsRow
                disclosure={false}
                trailing={
                  canMoveSpace ? (
                    <SettingsPicker
                      value={currentSpaceId}
                      options={spaces.data.spaces.map((space) => ({ value: space.id, label: space.name }))}
                      enabled={!busy}
                      dark={dark}
                      label={t("workspace.spaces.space")}
                      onChange={(nextSpaceId) => void handleMoveSpace(nextSpaceId)}
                    />
                  ) : (
                    <Typography.Paragraph className="text-grouped-secondary">
                      {spaces.data.spaces.find((space) => space.id === currentSpaceId)?.name ?? currentSpaceId}
                    </Typography.Paragraph>
                  )
                }
              >
                <Typography.Paragraph>{t("workspace.spaces.space")}</Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}

          {isAdmin && kind === "channel" && !archived && online ? (
            <SettingsSection footer={t("workspace.details.privateHint")}>
              <SettingsRow disclosure={false}>
                <SettingsSwitch
                  value={visibility === "private"}
                  disabled={busy}
                  dark={dark}
                  label={t("workspace.details.private")}
                  onValueChange={(isPrivate) => {
                    void runCommand(
                      {
                        type: "set-visibility",
                        operationId: Crypto.randomUUID(),
                        channelId,
                        visibility: isPrivate ? "private" : "public",
                      },
                      t("workspace.app.error.visibility"),
                    );
                  }}
                />
              </SettingsRow>
            </SettingsSection>
          ) : null}

          {isAdmin && kind === "channel" && !archived && online && wsSettings ? (
            <SettingsSection footer={t("workspace.details.handsOffHint")}>
              <SettingsRow disclosure={false}>
                <SettingsSwitch
                  value={handsOffEnabled}
                  disabled={busy}
                  dark={dark}
                  label={t("workspace.details.handsOff")}
                  onValueChange={(enabled) => void handleToggleHandsOff(enabled)}
                />
              </SettingsRow>
            </SettingsSection>
          ) : null}

          {!archived ? (
            <SettingsSection>
              <SettingsRow
                disabled={busy}
                onPress={() =>
                  router.push({ pathname: "/channel-info/[channelId]/memories", params: { channelId, serverId } })
                }
              >
                <Typography.Paragraph>{t("mobile.channel.form.memories")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow
                disabled={busy}
                onPress={() =>
                  router.push({ pathname: "/channel-info/[channelId]/routines", params: { channelId, serverId } })
                }
              >
                <Typography.Paragraph>{t("mobile.channel.form.routines")}</Typography.Paragraph>
              </SettingsRow>
              {forkHost ? (
                <SettingsRow
                  disabled={busy}
                  onPress={() =>
                    openBusinessScreen({ pathname: "/business/artifacts", params: { serverId, channelId: current.id } })
                  }
                >
                  <Typography.Paragraph>{t("workspace.view.artifacts")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          ) : null}

          {(joined && kind !== "dm" && channelHumanIds.length > 0 && online) ||
          (isAdmin && kind === "channel" && online) ? (
            <SettingsSection title={t("workspace.details.dangerSection")}>
              {joined && channelHumanIds.length > 0 && online ? (
                <SettingsRow
                  disabled={busy}
                  disclosure={false}
                  supportingText={t("workspace.details.leaveHint")}
                  onPress={handleLeave}
                >
                  <Typography.Paragraph className="text-danger-text">
                    {t("workspace.details.leave")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : null}

              {isAdmin && kind === "channel" && online && !archived ? (
                <SettingsRow
                  disabled={busy}
                  disclosure={false}
                  supportingText={t("workspace.details.archiveHint")}
                  onPress={handleArchive}
                >
                  <Typography.Paragraph className="text-danger-text">
                    {t("workspace.details.archive")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : null}

              {isAdmin && kind === "channel" && online && archived ? (
                <SettingsRow
                  disabled={busy}
                  disclosure={false}
                  onPress={() => {
                    void runCommand(
                      { type: "restore", operationId: Crypto.randomUUID(), channelId },
                      t("mobile.channel.deleted.restoreFailedBody"),
                    );
                  }}
                >
                  <Typography.Paragraph className="text-accent">
                    {t("mobile.channel.deleted.restore")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  const membersFooter =
    tab === "members" &&
    ((isAdmin && kind === "channel" && !archived && current.members.length > 0 && online) || isAdmin) ? (
      <View className="gap-5 pt-5">
        {isAdmin && kind === "channel" && !archived && current.members.length > 0 && online ? (
          <SettingsSection
            title={t("workspace.details.accessSection")}
            footer={
              routing === "coordinator" ? t("workspace.details.leadHint") : t("workspace.details.coordinatorHint")
            }
          >
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={routing === "coordinator"}
                disabled={busy}
                dark={dark}
                label={t("workspace.details.coordinator")}
                onValueChange={(enabled) => {
                  const fallbackLead = current.leadAgentId ?? current.members[0]?.agentId;
                  void runCommand(
                    {
                      type: "set-routing",
                      operationId: Crypto.randomUUID(),
                      channelId,
                      routing: enabled ? "coordinator" : "responders",
                      ...(enabled && fallbackLead ? { leadAgentId: fallbackLead } : {}),
                    },
                    t("workspace.app.error.routing"),
                  );
                }}
              />
            </SettingsRow>
            {routing === "coordinator" ? (
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={current.leadAgentId ?? current.members[0]?.agentId ?? ""}
                    options={current.members.map((member) => ({
                      value: member.agentId,
                      label: memberById(directory, member.agentId).name,
                    }))}
                    enabled={!busy}
                    dark={dark}
                    label={t("workspace.details.lead")}
                    onChange={(leadAgentId) => {
                      void runCommand(
                        {
                          type: "set-routing",
                          operationId: Crypto.randomUUID(),
                          channelId,
                          routing,
                          leadAgentId,
                        },
                        t("workspace.app.error.routing"),
                      );
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("workspace.details.lead")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
        ) : null}

        {isAdmin ? (
          <SettingsSection title={t("workspace.app.gate.title")}>
            {answerLogEntries.length === 0 ? (
              <SettingsRow disclosure={false}>
                <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                  {t("workspace.app.gate.empty")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : (
              answerLogEntries.map((item) => {
                const agent = agentsById.get(item.decision.agentId);
                const resolved = memberById(directory, item.decision.agentId);
                return (
                  <View key={item.key} className="flex-row items-start gap-2.5 px-4 py-3">
                    <BloubAvatarThumbnail
                      agentId={agent?.id ?? item.decision.agentId}
                      serverId={agent?.serverId ?? serverId}
                      seed={agent?.avatarSeed ?? item.decision.agentId}
                      hue={agent?.avatarHue ?? null}
                      size={26}
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Typography.Paragraph type="body-xs">
                        {resolved.name} {gateOutcome(item.decision)}
                        {item.decision.round === 2 ? ` · ${t("workspace.app.gate.round2")}` : ""}
                        {!Number.isNaN(item.at)
                          ? ` · ${format.date(item.at, { hour: "numeric", minute: "2-digit" })}`
                          : ""}
                      </Typography.Paragraph>
                      {item.decision.reason ? (
                        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                          {item.decision.reason}
                        </Typography.Paragraph>
                      ) : null}
                      {item.text ? (
                        <Typography.Paragraph type="body-xs" className="text-muted" numberOfLines={2}>
                          {item.text}
                        </Typography.Paragraph>
                      ) : null}
                    </View>
                  </View>
                );
              })
            )}
          </SettingsSection>
        ) : null}
      </View>
    ) : null;

  return (
    <>
      <Stack.Screen options={{ title: displayName }} />
      <SheetSaveAction
        dirty={tab === "about" && aboutDirty}
        canSave={aboutValid && canEditAbout && !busy}
        pending={busy}
        label={t("common.save")}
        onSave={() => void saveAbout()}
      />
      <SheetFlatList
        data={memberRows}
        keyExtractor={(item) => item.id}
        renderItem={renderMemberRow}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 20 }}
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        ListHeaderComponent={listHeader}
        ListFooterComponent={membersFooter ?? undefined}
      />
    </>
  );
}
