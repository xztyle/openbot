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
  canAdministerServer,
  channelKind,
  channelRouting,
  channelVisibility,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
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
import {
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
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

export function ChannelDetailsScreen({ serverId, channelId }: { serverId: string; channelId: string }) {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const dark = isDarkTheme(theme);
  const accent = String(useCSSVariable("--openbot-accent"));
  const muted = String(useThemeColor("muted"));
  const workspace = useMobileWorkspaceReader();
  const forkHost = useIsForkHost(serverId);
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

  // Members tab state: invite picker and per-agent focus drafts.
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteQuery, setInviteQuery] = useState("");
  const [invitePeopleIds, setInvitePeopleIds] = useState<string[]>([]);
  const [inviteAgentIds, setInviteAgentIds] = useState<string[]>([]);
  const [focusDrafts, setFocusDrafts] = useState<Record<string, string>>({});

  // Pins tab state.
  const [pins, setPins] = useState<WorkspacePin[] | null>(null);
  const [pinsLoading, setPinsLoading] = useState(false);
  const [pinsError, setPinsError] = useState<string | null>(null);

  // Integrations tab state (Discord bridge).
  const [discordGuilds, setDiscordGuilds] = useState<{ id: string; name: string }[] | null>(null);
  const [selectedGuildId, setSelectedGuildId] = useState("");
  const [discordChannelOptions, setDiscordChannelOptions] = useState<{ id: string; name: string }[]>([]);
  const [selectedDiscordChannelId, setSelectedDiscordChannelId] = useState("");
  const [discordError, setDiscordError] = useState<string | null>(null);

  // Decisions tab state.
  const [decisions, setDecisions] = useState<WorkspaceDecision[] | null>(null);
  const [decisionsLoading, setDecisionsLoading] = useState(false);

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
      if (!sheetStack) {
        if (threadRootId) {
          router.replace({
            pathname: "/channel-thread/[channelId]",
            params: { channelId, rootId: threadRootId, serverId, messageId },
          });
        } else {
          router.replace({
            pathname: "/channel/[channelId]",
            params: { channelId, serverId, messageId },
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
              { channelId, rootId: threadRootId, serverId, messageId },
              { merge: true },
            ),
          );
        } else {
          sheetStack.dispatch(
            StackActions.replace(CHANNEL_THREAD_ROUTE, { channelId, rootId: threadRootId, serverId, messageId }),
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
        sheetStack.dispatch(StackActions.popTo(CHANNEL_ROUTE, { channelId, serverId, messageId }, { merge: true }));
      } else {
        sheetStack.dispatch(StackActions.replace(CHANNEL_ROUTE, { channelId, serverId, messageId }));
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
          setPins([]);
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
    void workspace()
      .channelsApi(serverId)
      .workspaceDecisions({ channelId })
      .then((result) => {
        if (active) setDecisions(result.decisions);
      })
      .catch(() => {
        if (active) setDecisions([]);
      })
      .finally(() => {
        if (active) setDecisionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [channelId, kind, online, serverId, tab, workspace]);

  // Load Discord guilds when Integrations tab opens and channel is unlinked.
  const hasDiscordLink = Boolean(current?.discordLink);
  useEffect(() => {
    if (tab !== "integrations" || !online || !isAdmin || hasDiscordLink || discordGuilds !== null) return;
    let active = true;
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
      .catch(() => {
        if (active) setDiscordGuilds([]);
      });
    return () => {
      active = false;
    };
  }, [discordGuilds, hasDiscordLink, isAdmin, online, serverId, tab, workspace]);

  // Load Discord channels for the selected guild.
  useEffect(() => {
    if (!selectedGuildId || tab !== "integrations" || !online || !isAdmin || hasDiscordLink) return;
    let active = true;
    setDiscordError(null);
    setDiscordChannelOptions([]);
    setSelectedDiscordChannelId("");
    void runTeamEffect(discordChannels(workspace().teamApi(serverId), { workspaceId: selectedGuildId }))
      .then((list) => {
        if (!active) return;
        setDiscordChannelOptions(list.channels);
        if (list.channels[0]) setSelectedDiscordChannelId(list.channels[0].id);
      })
      .catch(() => {
        if (active) setDiscordError(t("workspace.app.discord.channelsFailed"));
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

  if (!current) {
    return (
      <SheetScrollView contentContainerClassName="gap-4 px-5 pt-5 pb-safe-offset-5">
        <Typography.Paragraph>
          {t(state.loading ? "mobile.channel.form.loading" : "mobile.channel.form.gone")}
        </Typography.Paragraph>
      </SheetScrollView>
    );
  }

  const displayName = kind === "channel" ? `#${current.name}` : conversationName(directory, current);
  const canEditAbout = joined && !archived && online;
  const canMoveSpace =
    spaces.available && isAdmin && spaces.data.spaces.length > 1 && !isSoleAgentDmChannel(current) && online;
  const handsOffEnabled = wsSettings?.handsOffChannelIds?.includes(channelId) ?? false;

  const answerModeOptions: { value: ChannelAnswerMode; label: string }[] = CHANNEL_ANSWER_MODES.map((mode) => ({
    value: mode,
    label:
      mode === "mention"
        ? t("workspace.answerMode.mention")
        : mode === "always"
          ? t("workspace.answerMode.always")
          : mode === "always-no-gate"
            ? t("workspace.answerMode.alwaysNoGate")
            : t("workspace.answerMode.lead"),
  }));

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

  const handleLeave = () => {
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

  const handleInviteSubmit = async () => {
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

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-5 px-4 pt-3 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: displayName }} />
      <SheetSaveAction
        dirty={tab === "about" && aboutDirty}
        canSave={aboutValid && canEditAbout && !busy}
        pending={busy}
        label={t("common.save")}
        onSave={() => void saveAbout()}
      />

      <ScrollView
        horizontal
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

      {tab === "members" ? (
        <View className="gap-5">
          {joined && !archived && kind !== "dm" && online ? (
            <View className="gap-3">
              <SettingsSection>
                <SettingsRow
                  disclosure={false}
                  expanded={inviteOpen}
                  leading={<Plus size={18} color={accent} strokeWidth={2} />}
                  onPress={() => setInviteOpen((open) => !open)}
                >
                  <Typography.Paragraph className="text-accent">
                    {t("workspace.details.addPeople")}
                  </Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>

              {inviteOpen ? (
                <View className="gap-3">
                  <SheetFormField
                    label={t("workspace.app.invite.label")}
                    hideLabel
                    placeholder={t("workspace.picker.placeholder")}
                    appearance="soft"
                    value={inviteQuery}
                    onChangeText={setInviteQuery}
                  />

                  {inviteCandidates.people.length > 0 ? (
                    <SettingsSection title={t("workspace.picker.people")}>
                      {inviteCandidates.people.map((person) => {
                        const selected = invitePeopleIds.includes(person.id);
                        return (
                          <SettingsRow
                            key={person.id}
                            disclosure={false}
                            checked={selected}
                            trailing={selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
                            onPress={() => {
                              setInvitePeopleIds((ids) =>
                                ids.includes(person.id) ? ids.filter((id) => id !== person.id) : [...ids, person.id],
                              );
                            }}
                          >
                            <Typography.Paragraph>{person.name}</Typography.Paragraph>
                          </SettingsRow>
                        );
                      })}
                    </SettingsSection>
                  ) : null}

                  {inviteCandidates.agents.length > 0 ? (
                    <SettingsSection title={t("workspace.picker.agents")}>
                      {inviteCandidates.agents.map((agent) => {
                        const selected = inviteAgentIds.includes(agent.id);
                        return (
                          <SettingsRow
                            key={agent.id}
                            disclosure={false}
                            checked={selected}
                            leading={
                              <BloubAvatarThumbnail
                                agentId={agent.id}
                                serverId={agent.serverId}
                                seed={agent.avatarSeed}
                                hue={agent.avatarHue}
                                size={30}
                              />
                            }
                            trailing={selected ? <Check size={18} color={accent} strokeWidth={2} /> : null}
                            onPress={() => {
                              setInviteAgentIds((ids) =>
                                ids.includes(agent.id) ? ids.filter((id) => id !== agent.id) : [...ids, agent.id],
                              );
                            }}
                          >
                            <Typography.Paragraph>{agent.name}</Typography.Paragraph>
                          </SettingsRow>
                        );
                      })}
                    </SettingsSection>
                  ) : null}

                  {inviteCandidates.people.length === 0 && inviteCandidates.agents.length === 0 ? (
                    <SettingsNote>
                      {inviteQuery.trim()
                        ? t("workspace.picker.noMatch", { query: inviteQuery.trim() })
                        : t("workspace.view.noMatch")}
                    </SettingsNote>
                  ) : null}

                  {invitePeopleIds.length > 0 || inviteAgentIds.length > 0 ? (
                    <Button variant="primary" isDisabled={busy} onPress={() => void handleInviteSubmit()}>
                      <Button.Label>{t("workspace.app.invite.add")}</Button.Label>
                    </Button>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {channelHumanIds.length > 0 ? (
            <SettingsSection title={t("workspace.details.people", { count: channelHumanIds.length })}>
              {channelHumanIds.map((memberId) => {
                const person = memberById(directory, memberId);
                const role = directory.people.find((candidate) => candidate.id === memberId)?.role;
                const roleLabel =
                  role === "owner"
                    ? t("workspace.role.owner")
                    : role === "admin"
                      ? t("workspace.role.admin")
                      : role === "member"
                        ? t("workspace.role.member")
                        : undefined;
                const canRemove = isAdmin && !archived && online && kind !== "dm";
                return (
                  <SettingsRow
                    key={memberId}
                    disclosure={false}
                    supportingText={roleLabel}
                    trailing={
                      canRemove ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("workspace.details.remove", { name: person.name })}
                          disabled={busy}
                          hitSlop={8}
                          onPress={() => {
                            if (directory.isReader(memberId)) {
                              handleLeave();
                              return;
                            }
                            const text = currentText();
                            Alert.alert(
                              text.t("workspace.confirm.removeTitle", { name: person.name, channel: displayName }),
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
                          }}
                          className="p-1.5"
                        >
                          <UserMinus size={18} color={muted} strokeWidth={1.8} />
                        </Pressable>
                      ) : null
                    }
                  >
                    <Typography.Paragraph>{person.name}</Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          ) : null}

          <SettingsSection title={t("workspace.details.agents", { count: current.members.length })}>
            {current.members.length === 0 ? (
              <SettingsRow disclosure={false}>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("mobile.channel.form.noAgents")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : (
              current.members.map((member) => {
                const agent = agentsById.get(member.agentId);
                const resolved = memberById(directory, member.agentId);
                const effectiveMode: ChannelAnswerMode =
                  member.answerMode ?? (current.leadAgentId === member.agentId ? "lead" : "mention");
                const savedFocus = member.focus ?? "";
                const draftFocus = focusDrafts[member.agentId] ?? savedFocus;
                const focusDirty = draftFocus.trim() !== savedFocus.trim();
                const canEditAgent = joined && !archived && online;
                return (
                  <View key={member.agentId} className="gap-2.5 px-4 py-3">
                    <View className="flex-row items-center gap-3">
                      <Pressable
                        accessibilityRole="link"
                        accessibilityLabel={t("mobile.chat.exchange.openChat", { name: resolved.name })}
                        onPress={() => {
                          void haptics.selection();
                          openAgentChat(member.agentId);
                        }}
                        className="min-w-0 flex-1 flex-row items-center gap-3"
                        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                      >
                        <BloubAvatarThumbnail
                          agentId={agent?.id ?? member.agentId}
                          serverId={agent?.serverId ?? serverId}
                          seed={agent?.avatarSeed ?? member.agentId}
                          hue={agent?.avatarHue ?? null}
                          size={32}
                        />
                        <View className="min-w-0 flex-1">
                          <Typography.Paragraph weight="medium" numberOfLines={1}>
                            {resolved.name}
                          </Typography.Paragraph>
                          <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                            {t("workspace.member.ai")}
                          </Typography.Paragraph>
                        </View>
                      </Pressable>
                      {isAdmin && !archived && online && kind !== "dm" ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("workspace.details.remove", { name: resolved.name })}
                          disabled={busy}
                          hitSlop={8}
                          onPress={() => {
                            const text = currentText();
                            Alert.alert(
                              text.t("workspace.confirm.removeTitle", { name: resolved.name, channel: displayName }),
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
                                        agentIds: [member.agentId],
                                      },
                                      text.t("workspace.app.error.remove"),
                                    );
                                  },
                                },
                              ],
                            );
                          }}
                          className="p-1.5"
                        >
                          <UserMinus size={18} color={muted} strokeWidth={1.8} />
                        </Pressable>
                      ) : null}
                    </View>

                    {canEditAgent && kind === "channel" ? (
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
                            label={t("workspace.details.answerMode", { name: resolved.name })}
                            onChange={(nextMode) => {
                              void runCommand(
                                {
                                  type: "set-member",
                                  operationId: Crypto.randomUUID(),
                                  channelId,
                                  agentId: member.agentId,
                                  answerMode: nextMode,
                                },
                                t("workspace.app.error.member"),
                              );
                            }}
                          />
                        </View>

                        <View className="gap-2">
                          <SheetFormField
                            label={t("workspace.details.focus", { name: resolved.name })}
                            hideLabel
                            placeholder={t("workspace.details.focusPlaceholder")}
                            appearance="soft"
                            value={draftFocus}
                            onChangeText={(value) => setFocusDrafts((prev) => ({ ...prev, [member.agentId]: value }))}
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
                                void runCommand(
                                  {
                                    type: "set-member",
                                    operationId: Crypto.randomUUID(),
                                    channelId,
                                    agentId: member.agentId,
                                    focus: trimmed.length > 0 ? trimmed : null,
                                  },
                                  t("workspace.app.error.member"),
                                ).then((ok) => {
                                  if (ok) {
                                    setFocusDrafts((prev) => {
                                      const next = { ...prev };
                                      delete next[member.agentId];
                                      return next;
                                    });
                                  }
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
                );
              })
            )}
          </SettingsSection>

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
      ) : null}

      {tab === "pins" ? (
        <View className="gap-3">
          {pinsError ? (
            <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
              {pinsError}
            </Typography.Paragraph>
          ) : null}
          {pinsLoading && pins === null ? (
            <View className="flex-row items-center gap-2 px-4 py-4">
              <Spinner size="sm" />
              <Typography.Paragraph className="text-grouped-secondary">
                {t("workspace.details.pinsLoading")}
              </Typography.Paragraph>
            </View>
          ) : !pins || pins.length === 0 ? (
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

            {!current.discordLink && isAdmin && !archived && online ? (
              discordGuilds === null ? (
                <SettingsRow disclosure={false}>
                  <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                    {t("workspace.app.discord.loading")}
                  </Typography.Paragraph>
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
                  {discordChannelOptions.length > 0 ? (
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
          {discordError ? (
            <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
              {discordError}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}

      {tab === "decisions" && kind === "channel" ? (
        <View className="gap-3">
          {decisionsLoading && decisions === null ? (
            <View className="flex-row items-center gap-2 px-4 py-4">
              <Spinner size="sm" />
              <Typography.Paragraph className="text-grouped-secondary">
                {t("workspace.details.decisionsLoading")}
              </Typography.Paragraph>
            </View>
          ) : !decisions || decisions.length === 0 ? (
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
    </SheetScrollView>
  );
}
