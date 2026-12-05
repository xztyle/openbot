import {
  type AvatarHue,
  type ChannelSummary,
  channelKind,
  channelVisibility,
  WORKSPACE_SEARCH_AUTHOR_LIMIT,
  type WorkspaceSearchHighlight,
  type WorkspaceSearchHit,
  type WorkspaceSearchSort,
} from "@openbot/contracts/ipc";
import {
  type ChannelDirectory,
  conversationName,
  readerJoined,
  workspacePersonName,
} from "@openbot/team-client/workspace-channel-model";
import {
  parseSearchQuery,
  resolveSearchInput,
  searchDateRange,
  searchInValue,
  withSearchModifier,
} from "@openbot/team-client/workspace-search-query";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import * as Crypto from "expo-crypto";
import { useLocalSearchParams } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Hash from "lucide-react-native/icons/hash";
import Lock from "lucide-react-native/icons/lock";
import MessageSquare from "lucide-react-native/icons/message-square";
import User from "lucide-react-native/icons/user";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import {
  createChannelReaderMatcher,
  localUserReaderId,
  resolveChannelReaderId,
} from "@/features/channels/model/channel-reader";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { SettingsNote, SettingsRow } from "@/features/settings/components/settings-content";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { markAgentDmOpened } from "@/features/workspace/screens/workspace-chat-tab-screen";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { SheetFlatList } from "@/shared/components/sheet-flat-list";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { openAgentChat, openChannelChat, openChannelThread } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

type SearchTab = "messages" | "channels" | "people";

const DATE_PRESETS = [
  { id: "today", labelKey: "workspace.search.today" },
  { id: "yesterday", labelKey: "workspace.search.yesterday" },
  { id: "week", labelKey: "workspace.search.thisWeek" },
  { id: "month", labelKey: "workspace.search.thisMonth" },
  { id: "year", labelKey: "workspace.search.thisYear" },
] as const;

type MatchedPersonEntry =
  | { kind: "person"; id: string; name: string; role?: "owner" | "admin" | "member" }
  | {
      kind: "agent";
      id: string;
      name: string;
      serverId: string;
      avatarSeed: string;
      avatarHue: AvatarHue | null;
    };

type SearchListItem =
  | {
      kind: "hit";
      key: string;
      hit: WorkspaceSearchHit;
      supportingText: string;
      segments: { offset: number; text: string; matched: boolean }[];
    }
  | {
      kind: "channel";
      key: string;
      channel: ChannelSummary;
      isPrivate: boolean;
      supportingText?: string;
    }
  | {
      kind: "agent";
      key: string;
      entry: Extract<MatchedPersonEntry, { kind: "agent" }>;
    }
  | {
      kind: "person";
      key: string;
      entry: Extract<MatchedPersonEntry, { kind: "person" }>;
      isReader: boolean;
    };

function groupedRowClass(isFirst: boolean, isLast: boolean) {
  if (isFirst && isLast) return "overflow-hidden rounded-grouped bg-grouped";
  if (isFirst) return "overflow-hidden rounded-t-grouped bg-grouped";
  if (isLast) return "overflow-hidden rounded-b-grouped bg-grouped";
  return "bg-grouped";
}

function highlightSegments(
  snippet: string,
  highlights: readonly WorkspaceSearchHighlight[],
): { offset: number; text: string; matched: boolean }[] {
  if (!highlights.length) return [{ offset: 0, text: snippet, matched: false }];
  const sorted = [...highlights].sort((left, right) => left.start - right.start);
  const parts: { offset: number; text: string; matched: boolean }[] = [];
  let cursor = 0;
  for (const range of sorted) {
    const start = Math.max(cursor, Math.min(range.start, snippet.length));
    const end = Math.max(start, Math.min(range.start + range.length, snippet.length));
    if (start > cursor) parts.push({ offset: cursor, text: snippet.slice(cursor, start), matched: false });
    if (end > start) parts.push({ offset: start, text: snippet.slice(start, end), matched: true });
    cursor = end;
  }
  if (cursor < snippet.length) parts.push({ offset: cursor, text: snippet.slice(cursor), matched: false });
  return parts;
}

const SearchHitRow = memo(function SearchHitRow({
  hit,
  supportingText,
  segments,
  mutedColor,
  isFirst,
  isLast,
  onPress,
}: {
  hit: WorkspaceSearchHit;
  supportingText: string;
  segments: { offset: number; text: string; matched: boolean }[];
  mutedColor: string;
  isFirst: boolean;
  isLast: boolean;
  onPress: (hit: WorkspaceSearchHit) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        leading={<MessageSquare size={16} color={mutedColor} strokeWidth={2} />}
        supportingText={supportingText}
        onPress={() => onPress(hit)}
      >
        <Typography.Paragraph weight="semibold" numberOfLines={1}>
          {hit.author.name}
        </Typography.Paragraph>
        <Typography.Paragraph type="body-xs" className="text-text-secondary" numberOfLines={3}>
          {segments.map((segment) => (
            <Typography.Paragraph
              key={`${segment.offset}:${segment.matched ? "m" : "p"}`}
              type="body-xs"
              weight={segment.matched ? "semibold" : undefined}
              className={segment.matched ? "text-foreground" : "text-text-secondary"}
            >
              {segment.text}
            </Typography.Paragraph>
          ))}
        </Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

const SearchChannelRow = memo(function SearchChannelRow({
  channel,
  isPrivate,
  supportingText,
  iconColor,
  mutedColor,
  isFirst,
  isLast,
  onPress,
}: {
  channel: ChannelSummary;
  isPrivate: boolean;
  supportingText?: string;
  iconColor: string;
  mutedColor: string;
  isFirst: boolean;
  isLast: boolean;
  onPress: (channel: ChannelSummary) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        leading={
          <View className="size-9 items-center justify-center rounded-xl bg-control">
            {isPrivate ? (
              <Lock size={16} color={mutedColor} strokeWidth={2} />
            ) : (
              <Hash size={17} color={iconColor} strokeWidth={2} />
            )}
          </View>
        }
        supportingText={supportingText}
        onPress={() => onPress(channel)}
      >
        <Typography.Paragraph weight="medium" numberOfLines={1}>
          {channel.name}
        </Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

const SearchAgentRow = memo(function SearchAgentRow({
  entry,
  supportingText,
  isFirst,
  isLast,
  onPress,
}: {
  entry: Extract<MatchedPersonEntry, { kind: "agent" }>;
  supportingText: string;
  isFirst: boolean;
  isLast: boolean;
  onPress: (agentId: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        leading={
          <BloubAvatarThumbnail
            agentId={entry.id}
            serverId={entry.serverId}
            seed={entry.avatarSeed}
            hue={entry.avatarHue}
            size={32}
          />
        }
        supportingText={supportingText}
        onPress={() => onPress(entry.id)}
      >
        <Typography.Paragraph weight="medium" numberOfLines={1}>
          {entry.name}
        </Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

const SearchPersonRow = memo(function SearchPersonRow({
  entry,
  isReader,
  disabled,
  supportingText,
  mutedColor,
  isFirst,
  isLast,
  onPress,
}: {
  entry: Extract<MatchedPersonEntry, { kind: "person" }>;
  isReader: boolean;
  disabled: boolean;
  supportingText: string;
  mutedColor: string;
  isFirst: boolean;
  isLast: boolean;
  onPress: (personId: string) => void;
}) {
  return (
    <View className={groupedRowClass(isFirst, isLast)}>
      {!isFirst ? <View className="ml-4 h-px bg-grouped-border" /> : null}
      <SettingsRow
        disabled={disabled}
        leading={
          <View className="size-8 items-center justify-center rounded-full bg-control">
            <User size={16} color={mutedColor} strokeWidth={2} />
          </View>
        }
        supportingText={supportingText}
        onPress={isReader ? undefined : () => onPress(entry.id)}
      >
        <Typography.Paragraph weight="medium" numberOfLines={1}>
          {entry.name}
        </Typography.Paragraph>
      </SettingsRow>
    </View>
  );
});

export function WorkspaceSearchScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string; query?: string; q?: string }>();
  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const iconColor = String(foreground);
  const mutedColor = String(muted);
  const accentForegroundColor = String(accentForeground);

  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const { session } = useMobileSession();

  const serverId = params.serverId ?? activeServer.id;
  const server = servers.find((item) => item.id === serverId);
  const online = showsOnline(server);
  const forkHost = useIsForkHost(serverId);
  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);
  const { activeMembers } = useServerMembers(serverId);

  const paramQuery = params.query ?? params.q;
  const [query, setQuery] = useState(paramQuery ?? "");
  const prevParamQueryRef = useRef(paramQuery);
  useEffect(() => {
    if (paramQuery === prevParamQueryRef.current) return;
    prevParamQueryRef.current = paramQuery;
    if (paramQuery !== undefined) {
      setQuery(paramQuery);
    }
  }, [paramQuery]);
  const [tab, setTab] = useState<SearchTab>("messages");
  const [everywhere, setEverywhere] = useState(false);
  const [sort, setSort] = useState<WorkspaceSearchSort>("relevance");
  const [hits, setHits] = useState<WorkspaceSearchHit[]>([]);
  const [totalHits, setTotalHits] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [openingPersonId, setOpeningPersonId] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const readerId = resolveChannelReaderId(server?.membershipId, session?.user.id, server?.memberId);
  const readerAuthorAliases = useMemo(() => {
    const aliases = new Set<string>();
    if (server?.memberId) aliases.add(server.memberId);
    if (server?.membershipId) aliases.add(server.membershipId);
    const localId = localUserReaderId(session?.user.id);
    if (localId) aliases.add(localId);
    if (readerId) aliases.add(readerId);
    return [...aliases];
  }, [readerId, server?.memberId, server?.membershipId, session?.user.id]);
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

  const openChannels = useMemo(
    () => channelsState.channels.filter((channel) => !channel.archived),
    [channelsState.channels],
  );
  const allChannelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel])),
    [channelsState.channels],
  );
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const parsed = useMemo(() => parseSearchQuery(query), [query]);
  const dateRange = useMemo(() => searchDateRange(parsed), [parsed]);
  const resolved = useMemo(() => {
    const base = resolveSearchInput(parsed, {
      directory,
      channels: channelsState.channels,
      spaceId: spaces.available ? spaces.currentSpaceId : undefined,
      everywhere,
      sort,
    });
    const authorIds = base.input?.authorIds;
    if (!base.input || !authorIds?.length || readerAuthorAliases.length <= 1) return base;
    if (!authorIds.some((id) => directory.isReader(id))) return base;
    const expanded = [...new Set([...authorIds, ...readerAuthorAliases])].slice(0, WORKSPACE_SEARCH_AUTHOR_LIMIT);
    return {
      ...base,
      input: { ...base.input, authorIds: expanded },
    };
  }, [
    channelsState.channels,
    directory,
    everywhere,
    parsed,
    readerAuthorAliases,
    sort,
    spaces.available,
    spaces.currentSpaceId,
  ]);

  // Key message search by serialized input so live channel/agent events do not wipe or reset results.
  const searchInputKey = useMemo(() => (resolved.input ? JSON.stringify(resolved.input) : null), [resolved.input]);
  const resolvedInputRef = useRef(resolved.input);
  resolvedInputRef.current = resolved.input;
  const hasTrimmedQuery = query.trim().length > 0;

  // Execute workspace message search with a brief debounce.
  useEffect(() => {
    const seq = ++requestSeq.current;
    setLoadingMore(false);
    const input = resolvedInputRef.current;
    if (!hasTrimmedQuery || !searchInputKey || !input || resolved.noTerms || !forkHost || !online) {
      setHits([]);
      setTotalHits(0);
      setNextCursor(null);
      setLoading(false);
      setSearchError(null);
      return;
    }
    setHits([]);
    setTotalHits(0);
    setNextCursor(null);
    setLoading(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      void workspace()
        .channelsApi(serverId)
        .workspaceSearch(input)
        .then((page) => {
          if (seq !== requestSeq.current) return;
          setHits(page.hits);
          setTotalHits(page.total);
          setNextCursor(page.nextCursor);
        })
        .catch((cause: unknown) => {
          if (seq !== requestSeq.current) return;
          setHits([]);
          setTotalHits(0);
          setNextCursor(null);
          setSearchError(errorMessage(cause, t("workspace.search.failed")));
        })
        .finally(() => {
          if (seq === requestSeq.current) setLoading(false);
        });
    }, 220);
    return () => {
      clearTimeout(timer);
    };
  }, [errorMessage, forkHost, hasTrimmedQuery, online, resolved.noTerms, searchInputKey, serverId, t, workspace]);

  const handleLoadMore = useCallback(async () => {
    const input = resolvedInputRef.current;
    if (!nextCursor || !input || loadingMore || !online) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const page = await workspace()
        .channelsApi(serverId)
        .workspaceSearch({ ...input, cursor: nextCursor });
      if (seq !== requestSeq.current) return;
      setHits((prev) => [...prev, ...page.hits]);
      setTotalHits(page.total);
      setNextCursor(page.nextCursor);
    } catch (cause) {
      if (seq === requestSeq.current) setSearchError(errorMessage(cause, t("workspace.search.failed")));
    } finally {
      if (seq === requestSeq.current) setLoadingMore(false);
    }
  }, [errorMessage, loadingMore, nextCursor, online, serverId, t, workspace]);

  // Local channel matches for Channels tab.
  const matchedChannels = useMemo(() => {
    const term = parsed.text.trim().toLocaleLowerCase();
    return openChannels
      .filter((channel) => {
        if (channelKind(channel) !== "channel") return false;
        if (spaces.available && !everywhere && !membership.channelInCurrent(channel.id)) return false;
        const visibility = channelVisibility(channel);
        if (visibility === "private" && !readerJoined(directory, channel)) return false;
        if (!term) return Boolean(query.trim());
        return (
          channel.name.toLocaleLowerCase().includes(term) ||
          (channel.topic ?? "").toLocaleLowerCase().includes(term) ||
          (channel.description ?? "").toLocaleLowerCase().includes(term)
        );
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [directory, everywhere, membership, openChannels, parsed.text, query, spaces.available]);

  // Local people & agents matches for People tab.
  const matchedPeople = useMemo<MatchedPersonEntry[]>(() => {
    const term = parsed.text.trim().toLocaleLowerCase();
    const list: MatchedPersonEntry[] = [];
    for (const person of directory.people) {
      if (!term && !query.trim()) continue;
      if (!term || person.name.toLocaleLowerCase().includes(term)) {
        list.push({ kind: "person", id: person.id, name: person.name, role: person.role });
      }
    }
    for (const agent of serverAgents) {
      if (!term && !query.trim()) continue;
      if (spaces.available && !everywhere && !membership.agentInCurrent(agent.id)) continue;
      if (!term || agent.name.toLocaleLowerCase().includes(term)) {
        list.push({
          kind: "agent",
          id: agent.id,
          name: agent.name,
          serverId: agent.serverId,
          avatarSeed: agent.avatarSeed,
          avatarHue: agent.avatarHue,
        });
      }
    }
    return list.sort((left, right) => left.name.localeCompare(right.name));
  }, [directory.people, everywhere, membership, parsed.text, query, serverAgents, spaces.available]);

  const inActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [
      {
        id: "in:__any__",
        title: t("workspace.search.anyConversation"),
        state: parsed.in.length === 0 ? "on" : "off",
      },
    ];
    for (const channel of openChannels.filter((candidate) => readerJoined(directory, candidate)).slice(0, 25)) {
      const value = searchInValue(directory, channel);
      actions.push({
        id: `in:${value}`,
        title: channelKind(channel) === "channel" ? `#${channel.name}` : conversationName(directory, channel),
        state: parsed.in.includes(value) ? "on" : "off",
      });
    }
    return actions;
  }, [directory, openChannels, parsed.in, t]);

  const fromActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [
      {
        id: "from:__any__",
        title: t("workspace.search.anyone"),
        state: parsed.from.length === 0 ? "on" : "off",
      },
      {
        id: "from:me",
        title: t("workspace.search.me"),
        state: parsed.from.includes("me") ? "on" : "off",
      },
    ];
    for (const person of directory.people.slice(0, 15)) {
      if (directory.isReader(person.id)) continue;
      actions.push({
        id: `from:${person.name}`,
        title: person.name,
        state: parsed.from.includes(person.name) ? "on" : "off",
      });
    }
    for (const agent of serverAgents.slice(0, 15)) {
      actions.push({
        id: `from:${agent.name}`,
        title: agent.name,
        state: parsed.from.includes(agent.name) ? "on" : "off",
      });
    }
    return actions;
  }, [directory, parsed.from, serverAgents, t]);

  const dateActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [
      {
        id: "during:__any__",
        title: t("workspace.search.anyTime"),
        state: !parsed.during && !parsed.on && !parsed.before && !parsed.after ? "on" : "off",
      },
    ];
    for (const preset of DATE_PRESETS) {
      actions.push({
        id: `during:${preset.id}`,
        title: t(preset.labelKey),
        state: parsed.during === preset.id ? "on" : "off",
      });
    }
    return actions;
  }, [parsed.after, parsed.before, parsed.during, parsed.on, t]);

  const handleOpenHit = useCallback(
    (hit: WorkspaceSearchHit) => {
      mobileWorkspaceFrecencyStore.record(hit.channelId);
      if (hit.spaceId) workspace().spacesStore.selectSpace(serverId, hit.spaceId);
      else workspace().spacesStore.followConversation(serverId, { channelId: hit.channelId });
      if (hit.threadRootId) {
        openChannelThread(hit.channelId, hit.threadRootId, serverId, { messageId: hit.messageId });
      } else {
        openChannelChat(hit.channelId, serverId, { messageId: hit.messageId });
      }
    },
    [serverId, workspace],
  );

  const handleOpenChannel = useCallback(
    (channel: ChannelSummary) => {
      mobileWorkspaceFrecencyStore.record(channel.id);
      workspace().spacesStore.followConversation(serverId, { channelId: channel.id });
      openChannelChat(channel.id, serverId);
    },
    [serverId, workspace],
  );

  const handleOpenAgent = useCallback(
    (agentId: string) => {
      const convId = agentDmConversationId(agentId);
      mobileWorkspaceFrecencyStore.record(convId);
      workspace().spacesStore.followConversation(serverId, { agentId });
      workspace().sidebarStore.reopenDm(serverId, convId);
      markAgentDmOpened(serverId, agentId);
      openAgentChat(agentId);
    },
    [serverId, workspace],
  );

  const handleOpenPerson = useCallback(
    async (personId: string) => {
      if (openingPersonId || !online || !forkHost) return;
      if (directory.isReader(personId)) return;
      setOpeningPersonId(personId);
      try {
        const ws = workspace();
        const channelId = `channel-${Crypto.randomUUID()}`;
        const opened = await channelsState.store.command(serverId, {
          type: "open-dm",
          operationId: Crypto.randomUUID(),
          channelId,
          memberIds: [personId],
          agentIds: [],
        });
        mobileWorkspaceFrecencyStore.record(opened.id);
        ws.spacesStore.followConversation(serverId, { channelId: opened.id });
        ws.sidebarStore.reopenDm(serverId, opened.id);
        openChannelChat(opened.id, serverId);
      } catch (cause) {
        setSearchError(errorMessage(cause, t("workspace.app.error.openDm")));
      } finally {
        setOpeningPersonId(null);
      }
    },
    [channelsState.store, directory, errorMessage, forkHost, online, openingPersonId, serverId, t, workspace],
  );

  const hasQuery = query.trim().length > 0;
  const activeDatePreset = DATE_PRESETS.find((preset) => preset.id === parsed.during);
  const dateChipLabel = activeDatePreset
    ? `${t("workspace.search.date")}: ${t(activeDatePreset.labelKey)}`
    : dateRange.after || dateRange.before
      ? `${t("workspace.search.date")}: ${parsed.during ?? parsed.on ?? parsed.after ?? parsed.before ?? ""}`
      : t("workspace.search.date");

  const listItems = useMemo<SearchListItem[]>(() => {
    if (!hasQuery) return [];
    if (tab === "messages") {
      if (!online || resolved.unknown.length > 0 || resolved.invalid.length > 0 || resolved.noTerms || loading) {
        return [];
      }
      return hits.map((hit) => {
        const channel = allChannelsById.get(hit.channelId);
        const channelTitle = channel
          ? channelKind(channel) === "channel"
            ? `#${channel.name}`
            : conversationName(directory, channel)
          : "";
        const whereLabel = hit.threadRootId
          ? channelTitle
            ? t("workspace.search.inThread", { where: channelTitle })
            : ""
          : channelTitle;
        return {
          kind: "hit",
          key: `hit:${hit.channelId}:${hit.messageId}`,
          hit,
          supportingText: [whereLabel, formatUpdatedAt(hit.at, format)].filter(Boolean).join(" · "),
          segments: highlightSegments(hit.snippet, hit.highlights),
        };
      });
    }
    if (tab === "channels") {
      return matchedChannels.map((channel) => ({
        kind: "channel",
        key: `ch:${channel.id}`,
        channel,
        isPrivate: channelVisibility(channel) === "private",
        supportingText: channel.topic || channel.description || undefined,
      }));
    }
    return matchedPeople.map((entry) =>
      entry.kind === "agent"
        ? { kind: "agent", key: `agent:${entry.id}`, entry }
        : { kind: "person", key: `person:${entry.id}`, entry, isReader: directory.isReader(entry.id) },
    );
  }, [
    allChannelsById,
    directory,
    format,
    hasQuery,
    hits,
    loading,
    matchedChannels,
    matchedPeople,
    online,
    resolved.invalid.length,
    resolved.noTerms,
    resolved.unknown.length,
    t,
    tab,
  ]);

  const lastItemIndex = listItems.length - 1;
  const renderSearchItem = useCallback(
    ({ item, index }: { item: SearchListItem; index: number }) => {
      const isFirst = index === 0;
      const isLast = index === lastItemIndex;
      if (item.kind === "hit") {
        return (
          <SearchHitRow
            hit={item.hit}
            supportingText={item.supportingText}
            segments={item.segments}
            mutedColor={mutedColor}
            isFirst={isFirst}
            isLast={isLast}
            onPress={handleOpenHit}
          />
        );
      }
      if (item.kind === "channel") {
        return (
          <SearchChannelRow
            channel={item.channel}
            isPrivate={item.isPrivate}
            supportingText={item.supportingText}
            iconColor={iconColor}
            mutedColor={mutedColor}
            isFirst={isFirst}
            isLast={isLast}
            onPress={handleOpenChannel}
          />
        );
      }
      if (item.kind === "agent") {
        return (
          <SearchAgentRow
            entry={item.entry}
            supportingText={t("workspace.search.agent")}
            isFirst={isFirst}
            isLast={isLast}
            onPress={handleOpenAgent}
          />
        );
      }
      return (
        <SearchPersonRow
          entry={item.entry}
          isReader={item.isReader}
          disabled={openingPersonId === item.entry.id || item.isReader}
          supportingText={
            item.entry.role === "owner" || item.entry.role === "admin"
              ? t("workspace.search.admin")
              : t("workspace.search.person")
          }
          mutedColor={mutedColor}
          isFirst={isFirst}
          isLast={isLast}
          onPress={(personId) => void handleOpenPerson(personId)}
        />
      );
    },
    [
      handleOpenAgent,
      handleOpenChannel,
      handleOpenHit,
      handleOpenPerson,
      iconColor,
      lastItemIndex,
      mutedColor,
      openingPersonId,
      t,
    ],
  );

  const listHeader = (
    <View className="gap-4 pt-3 pb-4">
      <SheetFormField
        label={t("workspace.search.placeholder")}
        hideLabel
        placeholder={t("workspace.search.placeholder")}
        appearance="soft"
        value={query}
        onChangeText={setQuery}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        trailing={
          <View
            pointerEvents={hasQuery ? "auto" : "none"}
            accessibilityElementsHidden={!hasQuery}
            importantForAccessibility={hasQuery ? "yes" : "no-hide-descendants"}
            style={{ opacity: hasQuery ? 1 : 0 }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.search.clear")}
              disabled={!hasQuery}
              hitSlop={8}
              onPress={() => setQuery("")}
              className="pr-3"
            >
              <X size={16} color={mutedColor} strokeWidth={2.2} />
            </Pressable>
          </View>
        }
      />

      {/* Modifier chips: in:, from:, is:thread, date presets, space scope, sort */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="flex-row items-center gap-2"
      >
        <MenuView
          colorScheme={isDarkTheme(theme) ? "dark" : "light"}
          actions={inActions}
          onPressAction={({ nativeEvent }) => {
            void haptics.selection();
            const val = nativeEvent.event.slice(3);
            setQuery((prev) => withSearchModifier(prev, "in", val === "__any__" ? null : val));
          }}
        >
          <View
            accessible
            accessibilityRole="button"
            className={
              parsed.in.length > 0 ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"
            }
          >
            <Typography.Paragraph
              weight="medium"
              style={{ ...typeScale.caption, ...(parsed.in.length > 0 ? { color: accentForegroundColor } : undefined) }}
            >
              {parsed.in.length > 0 ? `${t("workspace.search.in")}: ${parsed.in[0]}` : `${t("workspace.search.in")}:`}
            </Typography.Paragraph>
          </View>
        </MenuView>

        <MenuView
          colorScheme={isDarkTheme(theme) ? "dark" : "light"}
          actions={fromActions}
          onPressAction={({ nativeEvent }) => {
            void haptics.selection();
            const val = nativeEvent.event.slice(5);
            setQuery((prev) => withSearchModifier(prev, "from", val === "__any__" ? null : val));
          }}
        >
          <View
            accessible
            accessibilityRole="button"
            className={
              parsed.from.length > 0 ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"
            }
          >
            <Typography.Paragraph
              weight="medium"
              style={{
                ...typeScale.caption,
                ...(parsed.from.length > 0 ? { color: accentForegroundColor } : undefined),
              }}
            >
              {parsed.from.length > 0
                ? `${t("workspace.search.from")}: ${parsed.from[0]}`
                : `${t("workspace.search.from")}:`}
            </Typography.Paragraph>
          </View>
        </MenuView>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: parsed.threads }}
          onPress={() => {
            void haptics.selection();
            setQuery((prev) => withSearchModifier(prev, "is", parsed.threads ? null : "thread"));
          }}
          className={parsed.threads ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"}
        >
          <Typography.Paragraph
            weight="medium"
            style={{ ...typeScale.caption, ...(parsed.threads ? { color: accentForegroundColor } : undefined) }}
          >
            {t("workspace.search.threadsOnly")}
          </Typography.Paragraph>
        </Pressable>

        <MenuView
          colorScheme={isDarkTheme(theme) ? "dark" : "light"}
          actions={dateActions}
          onPressAction={({ nativeEvent }) => {
            void haptics.selection();
            const val = nativeEvent.event.slice(7);
            setQuery((prev) => {
              const cleared = withSearchModifier(
                withSearchModifier(
                  withSearchModifier(withSearchModifier(prev, "during", null), "on", null),
                  "before",
                  null,
                ),
                "after",
                null,
              );
              return val === "__any__" ? cleared : withSearchModifier(cleared, "during", val);
            });
          }}
        >
          <View
            accessible
            accessibilityRole="button"
            className={
              dateRange.after || dateRange.before
                ? "rounded-full bg-accent px-3 py-1.5"
                : "rounded-full bg-control px-3 py-1.5"
            }
          >
            <Typography.Paragraph
              weight="medium"
              style={{
                ...typeScale.caption,
                ...(dateRange.after || dateRange.before ? { color: accentForegroundColor } : undefined),
              }}
            >
              {dateChipLabel}
            </Typography.Paragraph>
          </View>
        </MenuView>

        {spaces.available && spaces.data.spaces.length > 1 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void haptics.selection();
              setEverywhere((prev) => !prev);
            }}
            className={everywhere ? "rounded-full bg-accent px-3 py-1.5" : "rounded-full bg-control px-3 py-1.5"}
          >
            <Typography.Paragraph
              weight="medium"
              style={{ ...typeScale.caption, ...(everywhere ? { color: accentForegroundColor } : undefined) }}
            >
              {t(everywhere ? "workspace.search.allSpaces" : "workspace.search.thisSpace")}
            </Typography.Paragraph>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void haptics.selection();
            setSort((prev) => (prev === "relevance" ? "recent" : "relevance"));
          }}
          className="rounded-full bg-control px-3 py-1.5"
        >
          <Typography.Paragraph weight="medium" style={typeScale.caption}>
            {t(sort === "relevance" ? "workspace.search.relevance" : "workspace.search.newest")}
          </Typography.Paragraph>
        </Pressable>
      </ScrollView>

      {/* Result type tabs */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="flex-row items-center gap-2"
      >
        {(
          [
            { id: "messages", label: t("workspace.search.messages", { count: totalHits }) },
            { id: "channels", label: t("workspace.search.channels", { count: matchedChannels.length }) },
            { id: "people", label: t("workspace.search.people", { count: matchedPeople.length }) },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => {
                void haptics.selection();
                setTab(item.id);
              }}
              className={active ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-control px-3.5 py-1.5"}
            >
              <Typography.Paragraph
                weight={active ? "semibold" : "medium"}
                style={{ ...typeScale.caption, ...(active ? { color: accentForegroundColor } : undefined) }}
              >
                {item.label}
              </Typography.Paragraph>
            </Pressable>
          );
        })}
      </ScrollView>

      {searchError ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-2 text-danger-text">
          {searchError}
        </Typography.Paragraph>
      ) : null}
    </View>
  );

  const listEmpty = !hasQuery ? (
    <View className="gap-1.5 px-2 pt-2">
      <Typography.Paragraph weight="semibold">{t("workspace.search.startTitle")}</Typography.Paragraph>
      <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
        {t("workspace.search.startHint")}
      </Typography.Paragraph>
      <Typography.Paragraph type="body-xs" className="text-muted">
        {t("workspace.search.tips")}
      </Typography.Paragraph>
    </View>
  ) : tab === "messages" ? (
    !online ? (
      <View className="gap-1 px-2">
        <Typography.Paragraph weight="semibold">{t("mobile.workspace.status.offline")}</Typography.Paragraph>
        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
          {t("mobile.browser.status.offline")}
        </Typography.Paragraph>
      </View>
    ) : resolved.unknown.length > 0 || resolved.invalid.length > 0 ? (
      <View className="gap-1 px-2">
        <Typography.Paragraph weight="semibold">{t("workspace.search.unknownTitle")}</Typography.Paragraph>
        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
          {t("workspace.search.unknown", { names: [...resolved.unknown, ...resolved.invalid].join(", ") })}
        </Typography.Paragraph>
      </View>
    ) : resolved.noTerms ? (
      <View className="gap-1 px-2">
        <Typography.Paragraph weight="semibold">{t("workspace.search.noTermsTitle")}</Typography.Paragraph>
        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
          {t("workspace.search.noTerms")}
        </Typography.Paragraph>
      </View>
    ) : loading ? (
      <View className="flex-row items-center gap-2 px-4 py-4">
        <Spinner size="sm" />
        <Typography.Paragraph className="text-grouped-secondary">{t("mobile.search.loading")}</Typography.Paragraph>
      </View>
    ) : searchError ? null : (
      <View className="gap-1 px-2">
        <Typography.Paragraph weight="semibold">{t("workspace.search.noResultsTitle")}</Typography.Paragraph>
        <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
          {t("workspace.search.noResults", { query })}
        </Typography.Paragraph>
      </View>
    )
  ) : tab === "channels" ? (
    <SettingsNote>{t("workspace.search.noChannels")}</SettingsNote>
  ) : (
    <SettingsNote>{t("workspace.search.noPeople")}</SettingsNote>
  );

  const listFooter =
    hasQuery && tab === "messages" && nextCursor && listItems.length > 0 ? (
      <View className="pt-3">
        <Button variant="secondary" isDisabled={loadingMore} onPress={() => void handleLoadMore()}>
          <Button.Label>{t(loadingMore ? "mobile.search.loading" : "workspace.view.showMore")}</Button.Label>
        </Button>
      </View>
    ) : null;

  return (
    <SheetFlatList
      data={listItems}
      keyExtractor={(item) => item.key}
      renderItem={renderSearchItem}
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 20 }}
      windowSize={7}
      ListHeaderComponent={listHeader}
      ListEmptyComponent={listEmpty ?? undefined}
      ListFooterComponent={listFooter ?? undefined}
    />
  );
}
