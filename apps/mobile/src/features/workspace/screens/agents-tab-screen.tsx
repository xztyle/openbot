import { LegendList } from "@legendapp/list/react-native";
import type { FaceState } from "@openbot/brand/faces";
import { canAdministerServer } from "@openbot/contracts/ipc";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Activity from "lucide-react-native/icons/activity";
import BookOpen from "lucide-react-native/icons/book-open";
import CircleDollarSign from "lucide-react-native/icons/circle-dollar-sign";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import FileStack from "lucide-react-native/icons/file-stack";
import Moon from "lucide-react-native/icons/moon";
import Network from "lucide-react-native/icons/network";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Search from "lucide-react-native/icons/search";
import Users from "lucide-react-native/icons/users";
import WifiOff from "lucide-react-native/icons/wifi-off";
import X from "lucide-react-native/icons/x";
import {
  type ComponentRef,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ActivityIndicator, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { AgentWaitBadge, AgentWaitChip } from "@/features/agents/components/agent-wait-badge";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import {
  useAgentActivity,
  useAgentWaitReason,
  useWaitingAgentIds,
} from "@/features/workspace/components/use-agent-activity";
import { selectLiveState, useAgentFailedTurn } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { serverStatusLabel, showsOnline } from "@/features/workspace/model/server-status";
import { markAgentDmOpened } from "@/features/workspace/screens/workspace-chat-tab-screen";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { openAgentChat, openBusinessScreen, pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type AgentStatusFilter = "all" | "working" | "waiting" | "idle" | "sleeping";
const AGENT_STATUS_FILTERS: readonly AgentStatusFilter[] = ["all", "working", "waiting", "idle", "sleeping"];

const AgentDirectoryRow = memo(function AgentDirectoryRow({
  agent,
  forkHost,
  online,
}: {
  agent: MobileAgent;
  forkHost: boolean;
  online: boolean;
}) {
  const { t } = useText();
  const { theme } = useUniwind();
  const workspace = useMobileWorkspaceReader();
  const muted = String(useThemeColor("muted"));
  const activity = useAgentActivity(agent.id);
  const waitReason = useAgentWaitReason(agent.id);
  const hasFailedTurn = Boolean(useAgentFailedTurn(agent.serverId, agent.id));
  const isWorking = activity?.phase === "working" || activity?.phase === "responding";
  const isSleeping = Boolean(agent.sleepingSince) && !isWorking && !waitReason;
  const faceState: FaceState = !online
    ? agent.sleepingSince
      ? "sleeping"
      : "idle"
    : waitReason
      ? "waiting"
      : activity?.phase === "responding"
        ? "talking"
        : isWorking
          ? "working"
          : isSleeping
            ? "sleeping"
            : hasFailedTurn
              ? "failed"
              : "idle";

  const menuActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [
      { id: "info", title: t("mobile.agent.menu.info"), image: "info.circle" },
      { id: "settings", title: t("workspace.fleet.settingsShort"), image: "gearshape" },
    ];
    if (forkHost) {
      actions.push({
        id: "between-agents",
        title: t("workspace.view.agents"),
        image: "arrow.left.arrow.right",
      });
    }
    actions.push({ id: "hide", title: t("mobile.agent.menu.hide"), image: "eye.slash" });
    return actions;
  }, [forkHost, t]);

  const handleMenuAction = (eventId: string) => {
    if (eventId === "info" || eventId === "settings") {
      void haptics.impact("soft");
      pushGuarded({ pathname: "/agent-info/[agentId]", params: { agentId: agent.id, serverId: agent.serverId } });
      return;
    }
    if (eventId === "between-agents") {
      void haptics.impact("soft");
      openBusinessScreen({
        pathname: "/business/between-agents",
        params: { serverId: agent.serverId, agentId: agent.id },
      });
      return;
    }
    if (eventId === "hide") {
      void haptics.impact("soft");
      workspace().hideAgent(agent.id);
    }
  };

  const handleOpenAgent = () => {
    void haptics.impact("soft");
    openAgentChat(agent.id);
    requestAnimationFrame(() => {
      workspace().sidebarStore.reopenDm(agent.serverId, agentDmConversationId(agent.id));
      markAgentDmOpened(agent.serverId, agent.id);
    });
  };

  return (
    <View className="flex-row items-center gap-2 px-4 py-3" style={{ opacity: isSleeping ? 0.72 : 1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={agent.name}
        onPress={handleOpenAgent}
        className="min-w-0 flex-1 flex-row items-center gap-3"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <View className="relative">
          <BloubAvatarThumbnail
            agentId={agent.id}
            serverId={agent.serverId}
            hue={agent.avatarHue}
            seed={agent.avatarSeed}
            faceState={faceState}
            size={48}
            disconnected={!online}
          />
          {waitReason ? <AgentWaitBadge reason={waitReason} /> : null}
        </View>

        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Typography.Paragraph className="min-w-0 shrink font-semibold" numberOfLines={1} style={typeScale.rowTitle}>
              {agent.name}
            </Typography.Paragraph>
            <View className="rounded bg-control px-1 py-0.5">
              <Typography.Paragraph weight="semibold" className="text-muted" style={{ fontSize: 10, lineHeight: 12 }}>
                {t("workspace.member.ai")}
              </Typography.Paragraph>
            </View>
            <View className="flex-1" />
            {waitReason ? (
              <AgentWaitChip reason={waitReason} />
            ) : hasFailedTurn ? (
              <View className="rounded-full bg-danger/15 px-2 py-0.5">
                <Typography.Paragraph className="text-danger-text" weight="medium" style={typeScale.small}>
                  {t("mobile.workspace.status.failedTurn")}
                </Typography.Paragraph>
              </View>
            ) : isWorking ? (
              <View className="flex-row items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5">
                <View className="size-1.5 rounded-full bg-accent" />
                <Typography.Paragraph className="text-accent-text" weight="medium" style={typeScale.small}>
                  {t("workspace.org.state.working")}
                </Typography.Paragraph>
              </View>
            ) : isSleeping ? (
              <View className="flex-row items-center gap-1 rounded-full bg-control px-2 py-0.5">
                <Moon size={11} color={muted} strokeWidth={2} />
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {t("efficiency.sleep.label")}
                </Typography.Paragraph>
              </View>
            ) : (
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("workspace.org.state.idle")}
              </Typography.Paragraph>
            )}
          </View>
          {agent.title.trim() ? (
            <Typography.Paragraph className="text-text-secondary" numberOfLines={1} style={typeScale.preview}>
              {agent.title.trim()}
            </Typography.Paragraph>
          ) : agent.playbookRole ? (
            <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.caption}>
              {agent.playbookRole}
            </Typography.Paragraph>
          ) : null}
        </View>
      </Pressable>

      <MenuView
        colorScheme={isDarkTheme(theme) ? "dark" : "light"}
        actions={menuActions}
        onPressAction={({ nativeEvent }) => handleMenuAction(nativeEvent.event)}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={t("workspace.fleet.settings", { name: agent.name })}
          className="size-9 items-center justify-center rounded-full"
        >
          <Ellipsis size={18} color={muted} strokeWidth={2} />
        </View>
      </MenuView>
    </View>
  );
});

/**
 * Agents tab: space-scoped list of agents with inline search, status filter pills,
 * fork-host business shortcuts, live working counts, and status badges.
 */
export function AgentsTabScreen() {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const textColor = String(foreground);
  const mutedColor = String(muted);
  const accentForegroundColor = String(accentForeground);
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);
  const hasSelectedServer = useMobileWorkspaceSelector((current) => current.servers.length > 0);
  const serverDirectoryState = useMobileWorkspaceSelector((current) => current.serverDirectoryState);
  const serverDirectoryError = useMobileWorkspaceSelector((current) => current.serverDirectoryError);
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const spaces = useServerSpaces(activeServer.id);
  const waitingAgentIds = useWaitingAgentIds();

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const directoryError = serverDirectoryState === "error" && !hasSelectedServer;
  const forkHost = useIsForkHost(serverId);
  const isAdmin = canAdministerServer(activeServer.role);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<AgentStatusFilter>("all");
  const searchInputRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    void serverId;
    void spaces.currentSpaceId;
    setSearchQuery("");
    setStatusFilter("all");
  }, [serverId, spaces.currentSpaceId]);

  // Primitive working-agent key so unrelated activity field updates do not re-render the list.
  const subscribeWorkingKey = useCallback(
    (listener: () => void) => liveState.subscribeServerKey("activityByServer", serverId, listener),
    [liveState, serverId],
  );
  const selectWorkingKey = useCallback((): string => {
    if (!online) return "";
    const activities = liveState.get().activityByServer[serverId];
    if (!activities) return "";
    const ids: string[] = [];
    for (const [agentId, activity] of Object.entries(activities)) {
      if (activity?.phase === "working" || activity?.phase === "responding") ids.push(agentId);
    }
    return ids.length > 0 ? ids.sort().join("\n") : "";
  }, [liveState, online, serverId]);
  const workingKey = useSyncExternalStore(subscribeWorkingKey, selectWorkingKey);
  const workingAgentIds = useMemo(() => new Set(workingKey ? workingKey.split("\n") : []), [workingKey]);

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const spaceAgents = useMemo(
    () => activeAgents.filter((agent) => membership.agentInCurrent(agent.id)),
    [activeAgents, membership],
  );

  const agentCounts = useMemo(() => {
    let working = 0;
    let waiting = 0;
    let sleeping = 0;
    let idle = 0;
    for (const agent of spaceAgents) {
      if (waitingAgentIds.has(agent.id)) {
        waiting += 1;
      } else if (workingAgentIds.has(agent.id)) {
        working += 1;
      } else if (agent.sleepingSince) {
        sleeping += 1;
      } else {
        idle += 1;
      }
    }
    return { all: spaceAgents.length, working, waiting, idle, sleeping };
  }, [spaceAgents, waitingAgentIds, workingAgentIds]);

  const effectiveStatusFilter: AgentStatusFilter =
    statusFilter !== "all" && agentCounts[statusFilter] === 0 ? "all" : statusFilter;

  useEffect(() => {
    if (statusFilter !== "all" && agentCounts[statusFilter] === 0) {
      setStatusFilter("all");
    }
  }, [agentCounts, statusFilter]);

  const visibleStatusFilters = useMemo(
    () => AGENT_STATUS_FILTERS.filter((filter) => filter === "all" || agentCounts[filter] > 0),
    [agentCounts],
  );

  const filteredAgents = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return spaceAgents.filter((agent) => {
      if (effectiveStatusFilter !== "all") {
        const isWaiting = waitingAgentIds.has(agent.id);
        const isWorking = !isWaiting && workingAgentIds.has(agent.id);
        const isSleeping = !isWaiting && !isWorking && Boolean(agent.sleepingSince);
        if (effectiveStatusFilter === "waiting" && !isWaiting) return false;
        if (effectiveStatusFilter === "working" && !isWorking) return false;
        if (effectiveStatusFilter === "sleeping" && !isSleeping) return false;
        if (effectiveStatusFilter === "idle" && (isWaiting || isWorking || isSleeping)) return false;
      }
      if (!query) return true;
      return (
        agent.name.toLocaleLowerCase().includes(query) ||
        agent.title.toLocaleLowerCase().includes(query) ||
        (agent.playbookRole?.toLocaleLowerCase().includes(query) ?? false)
      );
    });
  }, [effectiveStatusFilter, searchQuery, spaceAgents, waitingAgentIds, workingAgentIds]);

  const openAddAgent = useCallback(() => {
    pushGuarded("/add-agent");
  }, []);

  const focusSearch = useCallback(() => {
    searchInputRef.current?.focus();
  }, []);

  const filterLabel = (filter: AgentStatusFilter): string => {
    if (filter === "working") return t("workspace.fleet.working", { count: agentCounts.working });
    if (filter === "waiting") return t("workspace.fleet.waiting", { count: agentCounts.waiting });
    if (filter === "idle") return t("workspace.fleet.idle", { count: agentCounts.idle });
    if (filter === "sleeping") return `${t("efficiency.sleep.label")} ${format.number(agentCounts.sleeping)}`;
    return t("workspace.fleet.all", { count: agentCounts.all });
  };

  const renderItem = useCallback(
    ({ item }: { item: MobileAgent }) => <AgentDirectoryRow agent={item} forkHost={forkHost} online={online} />,
    [forkHost, online],
  );

  const hasFilters = effectiveStatusFilter !== "all" || searchQuery.trim().length > 0;

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar
        onSearch={spaceAgents.length > 0 ? focusSearch : undefined}
        onAdd={openAddAgent}
        addAccessibilityLabel={t("workspace.fleet.addAgent")}
      />

      {forkHost ? (
        <View className="border-b border-grouped-border/40 py-2">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="flex-row items-center gap-2 px-4"
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void haptics.impact("soft");
                openBusinessScreen({ pathname: "/business/fleet", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Activity size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.view.fleet")}
              </Typography.Paragraph>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void haptics.impact("soft");
                openBusinessScreen({ pathname: "/business/loops", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <RefreshCw size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.view.loops")}
              </Typography.Paragraph>
            </Pressable>
            {isAdmin ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void haptics.impact("soft");
                  openBusinessScreen({ pathname: "/business/money", params: { serverId } });
                }}
                className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <CircleDollarSign size={14} color={mutedColor} strokeWidth={2} />
                <Typography.Paragraph weight="medium" style={typeScale.caption}>
                  {t("workspace.view.money")}
                </Typography.Paragraph>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void haptics.impact("soft");
                openBusinessScreen({ pathname: "/business/org", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <Network size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.view.org")}
              </Typography.Paragraph>
            </Pressable>
            {isAdmin ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void haptics.impact("soft");
                  openBusinessScreen({ pathname: "/business/knowledge", params: { serverId } });
                }}
                className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <BookOpen size={14} color={mutedColor} strokeWidth={2} />
                <Typography.Paragraph weight="medium" style={typeScale.caption}>
                  {t("workspace.knowledge.title")}
                </Typography.Paragraph>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void haptics.impact("soft");
                openBusinessScreen({ pathname: "/business/artifacts", params: { serverId } });
              }}
              className="flex-row items-center gap-1.5 rounded-full bg-control px-3 py-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
            >
              <FileStack size={14} color={mutedColor} strokeWidth={2} />
              <Typography.Paragraph weight="medium" style={typeScale.caption}>
                {t("workspace.view.artifacts")}
              </Typography.Paragraph>
            </Pressable>
          </ScrollView>
        </View>
      ) : null}

      {spaceAgents.length > 0 ? (
        <View className="gap-2 border-b border-grouped-border/40 pt-2.5 pb-2">
          <View className="mx-4 flex-row items-center gap-2 rounded-xl bg-control px-3 py-2">
            <Search size={16} color={mutedColor} strokeWidth={2} />
            <TextInput
              ref={searchInputRef}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={t("workspace.fleet.search")}
              placeholderTextColor={mutedColor}
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              style={{ flex: 1, color: textColor, fontSize: 15, paddingVertical: 0 }}
            />
            {searchQuery.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("common.close")}
                hitSlop={8}
                onPress={() => setSearchQuery("")}
              >
                <X size={15} color={mutedColor} strokeWidth={2} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="flex-row items-center gap-2 px-4"
          >
            {visibleStatusFilters.map((filter) => {
              const active = effectiveStatusFilter === filter;
              return (
                <Pressable
                  key={filter}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void haptics.selection();
                    setStatusFilter(filter);
                  }}
                  className={active ? "rounded-full bg-accent px-3 py-1" : "rounded-full bg-control/80 px-3 py-1"}
                >
                  <Typography.Paragraph
                    weight={active ? "semibold" : "medium"}
                    style={{ ...typeScale.caption, ...(active ? { color: accentForegroundColor } : undefined) }}
                  >
                    {filterLabel(filter)}
                  </Typography.Paragraph>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <LegendList
        data={filteredAgents}
        keyExtractor={(agent) => agent.id}
        renderItem={renderItem}
        estimatedItemSize={72}
        recycleItems
        style={{ flex: 1 }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: 8,
          paddingBottom: insets.bottom + 32,
          ...(filteredAgents.length === 0 ? { flexGrow: 1 } : undefined),
        }}
        ListHeaderComponent={
          filteredAgents.length > 0 ? (
            <View className="flex-row items-center justify-between px-4 pb-2">
              <Typography.Heading type="h3">{t("workspace.phone.agents")}</Typography.Heading>
              <View className="flex-row items-center gap-2">
                {agentCounts.working > 0 ? (
                  <View className="flex-row items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5">
                    <View className="size-1.5 rounded-full bg-accent" />
                    <Typography.Paragraph className="text-accent-text" weight="medium" style={typeScale.small}>
                      {t("workspace.sidebar.workingCount", { count: agentCounts.working })}
                    </Typography.Paragraph>
                  </View>
                ) : null}
                <Typography.Paragraph type="body-xs" className="text-muted">
                  {t("workspace.spaces.agentCount", { count: filteredAgents.length })}
                </Typography.Paragraph>
              </View>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          hasFilters && spaceAgents.length > 0 ? (
            <View className="flex-1 items-center justify-center gap-3 px-8 py-16">
              <Typography.Heading type="h4" align="center">
                {t("workspace.org.noMatch")}
              </Typography.Heading>
              <Typography.Paragraph align="center" className="text-text-secondary">
                {t("workspace.view.noMatchHint")}
              </Typography.Paragraph>
              <Button
                variant="secondary"
                onPress={() => {
                  setSearchQuery("");
                  setStatusFilter("all");
                }}
              >
                <Button.Label>{t("workspace.view.clearFilters")}</Button.Label>
              </Button>
            </View>
          ) : activeServer.initialConnectionPending && !directoryError ? (
            <View className="flex-1 items-center justify-center gap-3 px-8 py-16">
              <ActivityIndicator size="small" color={mutedColor} />
              <Typography.Paragraph align="center" className="text-text-secondary">
                {t("mobile.agent.home.connecting")}
              </Typography.Paragraph>
            </View>
          ) : directoryError || (!online && activeAgents.length === 0) ? (
            <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
              <View className="size-16 items-center justify-center rounded-3xl bg-control">
                <WifiOff size={28} color={mutedColor} strokeWidth={1.6} />
              </View>
              <View className="items-center gap-1.5">
                <Typography.Heading type="h4" align="center">
                  {directoryError ? t("mobile.workspace.status.offline") : serverStatusLabel(activeServer, t)}
                </Typography.Heading>
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {directoryError && serverDirectoryError ? serverDirectoryError : t("mobile.browser.status.offline")}
                </Typography.Paragraph>
              </View>
              <Button
                variant="secondary"
                onPress={() => {
                  void haptics.impact("soft");
                  if (hasSelectedServer) {
                    void workspace()
                      .refreshServer(serverId)
                      .catch(() => undefined);
                  } else {
                    void workspace()
                      .refreshServers()
                      .catch(() => undefined);
                  }
                }}
              >
                <Button.Label>{t("common.tryAgain")}</Button.Label>
              </Button>
            </View>
          ) : (
            <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
              <View className="size-16 items-center justify-center rounded-3xl bg-control">
                <Users size={28} color={mutedColor} strokeWidth={1.6} />
              </View>
              <View className="items-center gap-1.5">
                <Typography.Heading type="h4" align="center">
                  {t("workspace.fleet.noAgents")}
                </Typography.Heading>
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {t("workspace.fleet.noAgentsHint")}
                </Typography.Paragraph>
              </View>
              <Button variant="secondary" onPress={openAddAgent}>
                <Button.Label>{t("workspace.fleet.addAgent")}</Button.Label>
              </Button>
            </View>
          )
        }
      />
    </View>
  );
}
