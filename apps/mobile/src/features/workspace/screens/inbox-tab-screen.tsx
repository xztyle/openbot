import {
  channelKind,
  type WorkspaceActivity,
  type WorkspaceActivityItem,
  type WorkspaceSavedItem,
  type WorkspaceThreadActivity,
} from "@openbot/contracts/ipc";
import { router } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Bookmark from "lucide-react-native/icons/bookmark";
import Hash from "lucide-react-native/icons/hash";
import Inbox from "lucide-react-native/icons/inbox";
import MessageSquare from "lucide-react-native/icons/message-square";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { AgentDecisionsSection } from "@/features/needs-you/components/agent-decisions-section";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useUnreadAgentIds } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type InboxSection = "activity" | "unreads" | "threads" | "later" | "dms";

const INBOX_SECTIONS: readonly InboxSection[] = ["activity", "unreads", "threads", "later", "dms"];

interface InboxListEntry {
  id: string;
  title: string;
  subtitle?: string;
  preview: string;
  timeLabel: string;
  unread: boolean;
  onPress: () => void;
  agentAvatar?: { id: string; serverId: string; seed: string; hue: Parameters<typeof BloubAvatarThumbnail>[0]["hue"] };
  kind: "activity" | "thread" | "saved" | "channel" | "agent";
}

/**
 * Inbox tab: unified entry screen for Activity, Unreads, Threads, Later, and DMs backed by `channelsApi`.
 * Ready for Phase 4 full interactive expansion.
 */
export function InboxTabScreen() {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const muted = String(useThemeColor("muted"));
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const spaces = useServerSpaces(activeServer.id);
  const channelsState = useChannels(activeServer.id);
  const unreadAgentIds = useUnreadAgentIds();

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const forkHost = workspace().isForkHost(serverId);

  const [section, setSection] = useState<InboxSection>("activity");
  const [activity, setActivity] = useState<WorkspaceActivity | null>(null);
  const [savedItems, setSavedItems] = useState<WorkspaceSavedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const channelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel])),
    [channelsState.channels],
  );
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const unreadAgentSet = useMemo(() => new Set(unreadAgentIds), [unreadAgentIds]);

  const loadRemote = useCallback(async () => {
    if (!online || !forkHost) return;
    setLoading(true);
    setError(null);
    try {
      const api = workspace().channelsApi(serverId);
      const [activityResult, savedResult] = await Promise.allSettled([
        api.workspaceActivity({ limit: 50 }),
        api.workspaceSaved({ state: "saved", limit: 50 }),
      ]);
      if (activityResult.status === "fulfilled") setActivity(activityResult.value);
      if (savedResult.status === "fulfilled") setSavedItems(savedResult.value.items);
      if (activityResult.status === "rejected" && section === "activity") {
        setError(errorMessage(activityResult.reason, t("workspace.activity.loadFailed")));
      }
    } finally {
      setLoading(false);
    }
  }, [errorMessage, forkHost, online, section, serverId, t, workspace]);

  useEffect(() => {
    void loadRemote();
  }, [loadRemote]);

  const sectionLabel = (key: InboxSection): string => {
    switch (key) {
      case "activity":
        return t("workspace.view.activity");
      case "unreads":
        return t("workspace.view.unreads");
      case "threads":
        return t("workspace.view.threads");
      case "later":
        return t("workspace.view.later");
      case "dms":
        return t("workspace.view.dms");
    }
  };

  const activityTitle = useCallback(
    (item: WorkspaceActivityItem): string => {
      if (item.kind === "mention") return t("workspace.activity.mention", { name: item.actor.name });
      if (item.kind === "reply") return t("workspace.activity.reply", { name: item.actor.name });
      if (item.kind === "reaction")
        return t("workspace.activity.reaction", { name: item.actor.name, emoji: item.emoji ?? "" });
      return t("workspace.activity.dm", { name: item.actor.name });
    },
    [t],
  );

  const entries = useMemo<InboxListEntry[]>(() => {
    if (section === "activity") {
      return (activity?.items ?? [])
        .filter((item) => membership.channelInCurrent(item.channelId))
        .map((item) => {
          const channel = channelsById.get(item.channelId);
          return {
            id: item.id,
            title: activityTitle(item),
            subtitle: channel
              ? channelKind(channel) === "channel"
                ? t("workspace.activity.in", { channel: channel.name })
                : t("workspace.activity.directMessage")
              : undefined,
            preview: item.preview,
            timeLabel: formatUpdatedAt(item.at, format),
            unread: item.unread,
            kind: "activity",
            onPress: () => {
              void haptics.impact("soft");
              if (item.threadRootId) {
                router.push({
                  pathname: "/channel-thread/[channelId]",
                  params: { channelId: item.channelId, rootId: item.threadRootId, serverId },
                });
              } else {
                router.push({ pathname: "/channel/[channelId]", params: { channelId: item.channelId, serverId } });
              }
            },
          };
        });
    }

    if (section === "threads") {
      return (activity?.threads ?? [])
        .filter((thread: WorkspaceThreadActivity) => membership.channelInCurrent(thread.channelId))
        .map((thread) => {
          const channel = channelsById.get(thread.channelId);
          return {
            id: `${thread.channelId}:${thread.rootId}`,
            title: channel ? `#${channel.name}` : thread.rootAuthor.name,
            subtitle: t("workspace.thread.replies", { count: thread.replyCount }),
            preview: thread.rootText,
            timeLabel: formatUpdatedAt(thread.lastReplyAt, format),
            unread: thread.unreadCount > 0,
            kind: "thread",
            onPress: () => {
              void haptics.impact("soft");
              router.push({
                pathname: "/channel-thread/[channelId]",
                params: { channelId: thread.channelId, rootId: thread.rootId, serverId },
              });
            },
          };
        });
    }

    if (section === "later") {
      return savedItems
        .filter((item) => membership.channelInCurrent(item.channelId))
        .map((item) => {
          const channel = channelsById.get(item.channelId);
          return {
            id: `${item.channelId}:${item.messageId}`,
            title: item.author.name,
            subtitle: channel ? `#${channel.name}` : undefined,
            preview: item.deleted ? t("workspace.message.deleted") : item.preview,
            timeLabel: formatUpdatedAt(item.savedAt, format),
            unread: false,
            kind: "saved",
            onPress: () => {
              void haptics.impact("soft");
              if (item.threadRootId) {
                router.push({
                  pathname: "/channel-thread/[channelId]",
                  params: { channelId: item.channelId, rootId: item.threadRootId, serverId },
                });
              } else {
                router.push({ pathname: "/channel/[channelId]", params: { channelId: item.channelId, serverId } });
              }
            },
          };
        });
    }

    if (section === "unreads") {
      const unreadChannels: InboxListEntry[] = channelsState.channels
        .filter((channel) => !channel.archived && channel.unreadCount > 0 && membership.channelInCurrent(channel.id))
        .map((channel) => ({
          id: `ch:${channel.id}`,
          title: channelKind(channel) === "channel" ? `#${channel.name}` : channel.name,
          subtitle: t("workspace.unreads.count", { count: channel.unreadCount }),
          preview: channel.lastMessage?.text ?? t("mobile.channel.list.noMessages"),
          timeLabel: formatUpdatedAt(channel.lastMessage?.at ?? channel.createdAt, format),
          unread: true,
          kind: "channel",
          onPress: () => {
            void haptics.impact("soft");
            router.push({ pathname: "/channel/[channelId]", params: { channelId: channel.id, serverId } });
          },
        }));
      const unreadAgents: InboxListEntry[] = activeAgents
        .filter((agent) => unreadAgentSet.has(agent.id) && membership.agentInCurrent(agent.id))
        .map((agent) => ({
          id: `ag:${agent.id}`,
          title: agent.name,
          preview: agent.preview,
          timeLabel: agent.updatedLabel,
          unread: true,
          kind: "agent",
          agentAvatar: { id: agent.id, serverId: agent.serverId, seed: agent.avatarSeed, hue: agent.avatarHue },
          onPress: () => {
            void haptics.impact("soft");
            router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
          },
        }));
      return [...unreadAgents, ...unreadChannels];
    }

    // DMs
    const dmChannels: InboxListEntry[] = channelsState.channels
      .filter(
        (channel) => !channel.archived && channelKind(channel) !== "channel" && membership.channelInCurrent(channel.id),
      )
      .map((channel) => ({
        id: `dm:${channel.id}`,
        title: channel.name,
        preview: channel.lastMessage?.text ?? t("mobile.channel.list.noMessages"),
        timeLabel: formatUpdatedAt(channel.lastMessage?.at ?? channel.createdAt, format),
        unread: channel.unreadCount > 0,
        kind: "channel",
        onPress: () => {
          void haptics.impact("soft");
          router.push({ pathname: "/channel/[channelId]", params: { channelId: channel.id, serverId } });
        },
      }));
    const agentDms: InboxListEntry[] = activeAgents
      .filter((agent) => membership.agentInCurrent(agent.id))
      .map((agent) => ({
        id: `agent-dm:${agent.id}`,
        title: agent.name,
        preview: agent.preview,
        timeLabel: agent.updatedLabel,
        unread: unreadAgentSet.has(agent.id),
        kind: "agent",
        agentAvatar: { id: agent.id, serverId: agent.serverId, seed: agent.avatarSeed, hue: agent.avatarHue },
        onPress: () => {
          void haptics.impact("soft");
          router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
        },
      }));
    return [...agentDms, ...dmChannels];
  }, [
    activeAgents,
    activity?.items,
    activity?.threads,
    activityTitle,
    channelsById,
    channelsState.channels,
    format,
    membership,
    savedItems,
    section,
    serverId,
    t,
    unreadAgentSet,
  ]);

  const emptyCopy = (): { title: string; body: string } => {
    if (section === "unreads") return { title: t("workspace.unreads.emptyTitle"), body: t("workspace.unreads.empty") };
    if (section === "threads") return { title: t("workspace.threads.emptyTitle"), body: t("workspace.threads.empty") };
    return { title: t("workspace.activity.empty"), body: t("workspace.activity.emptyHint") };
  };

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar />

      <View className="border-b border-grouped-border/40 py-2.5">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row items-center gap-2 px-4"
        >
          {INBOX_SECTIONS.map((item) => {
            const active = section === item;
            return (
              <Pressable
                key={item}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void haptics.selection();
                  setSection(item);
                }}
                className={active ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-control px-3.5 py-1.5"}
              >
                <Typography.Paragraph
                  weight={active ? "semibold" : "medium"}
                  style={{ ...typeScale.caption, ...(active ? { color: "#ffffff" } : undefined) }}
                >
                  {sectionLabel(item)}
                </Typography.Paragraph>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <FlatList
        data={entries}
        keyExtractor={(entry) => entry.id}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => {
              setRefreshToken((token) => token + 1);
              void loadRemote();
            }}
          />
        }
        ListHeaderComponent={
          section === "activity" && forkHost ? (
            <AgentDecisionsSection serverId={serverId} refreshToken={refreshToken} />
          ) : undefined
        }
        contentContainerStyle={{
          paddingBottom: insets.bottom + 32,
          ...(entries.length === 0 ? { flexGrow: 1 } : undefined),
        }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={item.onPress}
            className="flex-row items-center gap-3 px-4 py-3"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            {item.agentAvatar ? (
              <BloubAvatarThumbnail
                agentId={item.agentAvatar.id}
                serverId={item.agentAvatar.serverId}
                seed={item.agentAvatar.seed}
                hue={item.agentAvatar.hue}
                size={38}
              />
            ) : (
              <View className="size-10 items-center justify-center rounded-xl bg-control">
                {item.kind === "saved" ? (
                  <Bookmark size={18} color={muted} strokeWidth={2} />
                ) : item.kind === "thread" ? (
                  <MessageSquare size={18} color={muted} strokeWidth={2} />
                ) : (
                  <Hash size={18} color={muted} strokeWidth={2} />
                )}
              </View>
            )}
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-1.5">
                {item.unread ? <View className="size-2 rounded-full bg-accent" /> : null}
                <Typography.Paragraph
                  className="min-w-0 flex-1"
                  weight={item.unread ? "semibold" : "medium"}
                  numberOfLines={1}
                  style={typeScale.body}
                >
                  {item.title}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {item.timeLabel}
                </Typography.Paragraph>
              </View>
              {item.subtitle ? (
                <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.small}>
                  {item.subtitle}
                </Typography.Paragraph>
              ) : null}
              <Typography.Paragraph className="text-text-secondary" numberOfLines={2} style={typeScale.preview}>
                {item.preview}
              </Typography.Paragraph>
            </View>
          </Pressable>
        )}
        ListEmptyComponent={
          <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
            <View className="size-16 items-center justify-center rounded-3xl bg-control">
              <Inbox size={28} color={muted} strokeWidth={1.6} />
            </View>
            {error ? (
              <>
                <Typography.Paragraph align="center" className="text-danger-text">
                  {error}
                </Typography.Paragraph>
                <Button variant="secondary" onPress={() => void loadRemote()}>
                  <Button.Label>{t("common.tryAgain")}</Button.Label>
                </Button>
              </>
            ) : (
              <View className="items-center gap-1.5">
                <Typography.Heading type="h4" align="center">
                  {emptyCopy().title}
                </Typography.Heading>
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {emptyCopy().body}
                </Typography.Paragraph>
              </View>
            )}
          </View>
        }
      />
    </View>
  );
}
