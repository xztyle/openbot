import { type SleepTarget, teamAgentIds } from "@openbot/contracts/agent-efficiency";
import { agentManagerRefusal, agentManagers } from "@openbot/contracts/agent-org";
import { canAdministerServer } from "@openbot/contracts/ipc";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { router, useLocalSearchParams } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { Button, Input, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Moon from "lucide-react-native/icons/moon";
import Network from "lucide-react-native/icons/network";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useContext, useMemo, useState } from "react";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { AgentWaitBadge, AgentWaitChip } from "@/features/agents/components/agent-wait-badge";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { agentSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useAgentActivity, useAgentWaitReason } from "@/features/workspace/components/use-agent-activity";
import { useAgentFailedTurn } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type SpaceScope = "space" | "all";

interface OrgTreeNode {
  agent: MobileAgent;
  depth: number;
  spaceId: string;
  spaceName: string | undefined;
  managerId: string | null;
  directReportCount: number;
  hasReports: boolean;
  collapsed: boolean;
  teamHasAwake: boolean;
  teamHasSleeping: boolean;
}

const MAX_VISUAL_DEPTH = 5;

function agentMatchesQuery(agent: MobileAgent, needle: string): boolean {
  if (!needle) return true;
  const hay = `${agent.name} ${agent.title} ${agent.playbookRole ?? ""}`.toLocaleLowerCase();
  return hay.includes(needle);
}

const OrgTreeRow = memo(function OrgTreeRow({
  node,
  showSpaceTag,
  canManage,
  busy,
  onToggleCollapse,
  onOpenManagerPicker,
  onSleepTarget,
}: {
  node: OrgTreeNode;
  showSpaceTag: boolean;
  canManage: boolean;
  busy: boolean;
  onToggleCollapse: (agentId: string) => void;
  onOpenManagerPicker: (agent: MobileAgent) => void;
  onSleepTarget: (target: SleepTarget, sleeping: boolean) => void;
}) {
  const { t } = useText();
  const { theme } = useUniwind();
  const muted = String(useThemeColor("muted"));
  const { agent, depth, hasReports, collapsed } = node;
  const activity = useAgentActivity(agent.id);
  const waitReason = useAgentWaitReason(agent.id);
  const hasFailedTurn = Boolean(useAgentFailedTurn(agent.serverId, agent.id));
  const isSleeping = Boolean(agent.sleepingSince);
  const isWorking = activity?.phase === "working";

  const menuActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [{ id: "open-chat", title: t("workspace.org.openChat") }];
    if (canManage) {
      items.push({ id: "change-manager", title: t("workspace.org.changeManager") });
      items.push({
        id: "toggle-sleep-agent",
        title: t("efficiency.sleep.label"),
        state: isSleeping ? "on" : "off",
      });
      if (hasReports) {
        if (node.teamHasAwake) {
          items.push({ id: "sleep-team", title: t("efficiency.sleep.team") });
        }
        if (node.teamHasSleeping) {
          items.push({ id: "wake-team", title: t("efficiency.sleep.teamWake") });
        }
      }
    }
    return items;
  }, [canManage, hasReports, isSleeping, node.teamHasAwake, node.teamHasSleeping, t]);

  const handleMenuAction = useCallback(
    (eventId: string) => {
      if (eventId === "open-chat") {
        void haptics.impact("soft");
        router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
        return;
      }
      if (eventId === "change-manager") {
        void haptics.selection();
        onOpenManagerPicker(agent);
        return;
      }
      if (eventId === "toggle-sleep-agent") {
        void haptics.selection();
        onSleepTarget({ kind: "agent", id: agent.id }, !isSleeping);
        return;
      }
      if (eventId === "sleep-team") {
        void haptics.selection();
        onSleepTarget({ kind: "team", id: agent.id }, true);
        return;
      }
      if (eventId === "wake-team") {
        void haptics.selection();
        onSleepTarget({ kind: "team", id: agent.id }, false);
      }
    },
    [agent, isSleeping, onOpenManagerPicker, onSleepTarget],
  );

  const indentPx = 12 + Math.min(depth, MAX_VISUAL_DEPTH) * 20;

  return (
    <View
      className="flex-row items-center pr-3"
      style={{ paddingLeft: indentPx, opacity: busy ? 0.55 : isSleeping ? 0.72 : 1 }}
    >
      {depth > 0 ? <View className="mr-2 h-full w-px self-stretch bg-grouped-border/70" /> : null}
      {hasReports ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(collapsed ? "workspace.org.expand" : "workspace.org.collapse", { name: agent.name })}
          accessibilityState={{ expanded: !collapsed }}
          hitSlop={8}
          onPress={() => {
            void haptics.selection();
            onToggleCollapse(agent.id);
          }}
          className="mr-1 size-7 items-center justify-center rounded-full"
          style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
        >
          <View style={{ transform: [{ rotate: collapsed ? "0deg" : "90deg" }] }}>
            <ChevronRight size={15} color={muted} strokeWidth={2.2} />
          </View>
        </Pressable>
      ) : (
        <View className="mr-1 size-7" />
      )}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={agent.name}
        onPress={() => {
          void haptics.impact("soft");
          router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
        }}
        className="min-w-0 flex-1 flex-row items-center gap-3 py-2.5"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <View className="relative">
          <BloubAvatar
            agentId={agent.id}
            serverId={agent.serverId}
            hue={agent.avatarHue}
            seed={agent.avatarSeed}
            size={40}
            animateIdle={false}
            rings
          />
          {waitReason ? <AgentWaitBadge reason={waitReason} /> : null}
        </View>

        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-2">
            <Typography.Paragraph className="min-w-0 flex-1 font-semibold" numberOfLines={1} style={typeScale.rowTitle}>
              {agent.name}
            </Typography.Paragraph>
            {isSleeping ? (
              <View className="flex-row items-center gap-1 rounded-full bg-control px-2 py-0.5">
                <Moon size={11} color={muted} strokeWidth={2} />
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {t("efficiency.sleep.label")}
                </Typography.Paragraph>
              </View>
            ) : waitReason ? (
              <AgentWaitChip reason={waitReason} />
            ) : hasFailedTurn ? (
              <View className="rounded-full bg-danger/15 px-2 py-0.5">
                <Typography.Paragraph className="text-danger-text" weight="medium" style={typeScale.small}>
                  {t("workspace.org.state.failed")}
                </Typography.Paragraph>
              </View>
            ) : isWorking ? (
              <View className="rounded-full bg-accent/15 px-2 py-0.5">
                <Typography.Paragraph className="text-accent-text" weight="medium" style={typeScale.small}>
                  {t("workspace.org.state.working")}
                </Typography.Paragraph>
              </View>
            ) : (
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("workspace.org.state.idle")}
              </Typography.Paragraph>
            )}
          </View>

          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            {agent.title.trim() ? (
              <Typography.Paragraph className="shrink text-text-secondary" numberOfLines={1} style={typeScale.preview}>
                {agent.title.trim()}
              </Typography.Paragraph>
            ) : agent.playbookRole ? (
              <Typography.Paragraph className="shrink text-muted" numberOfLines={1} style={typeScale.caption}>
                {agent.playbookRole}
              </Typography.Paragraph>
            ) : null}
            {hasReports ? (
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("workspace.org.reports", { count: node.directReportCount })}
              </Typography.Paragraph>
            ) : null}
            {showSpaceTag && node.spaceName ? (
              <View className="rounded-full bg-control/80 px-2 py-0.5">
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {node.spaceName}
                </Typography.Paragraph>
              </View>
            ) : null}
          </View>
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
          accessibilityLabel={t("workspace.sidebar.rowMenu", { name: agent.name })}
          className="ml-1 size-9 items-center justify-center rounded-full"
          hitSlop={6}
        >
          <Ellipsis size={18} color={muted} />
        </View>
      </MenuView>
    </View>
  );
});

/**
 * Indented org chart tree list for mobile: space-scoped or all-spaces reporting hierarchy with
 * cycle-safe manager reassignment and single-agent / whole-team sleep & wake controls.
 */
export function OrgChartScreen() {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const muted = String(useThemeColor("muted"));
  const accent = String(useThemeColor("accent"));
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const allAgents = useMobileWorkspaceSelector((current) => current.agents);
  const activeAgents = useMobileWorkspaceSelector((current) => current.activeAgents);

  const serverId = (Array.isArray(params.serverId) ? params.serverId[0] : params.serverId) ?? activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId) ?? activeServer;
  const spaces = useServerSpaces(serverId);
  const online = showsOnline(server);
  const forkHost = useIsForkHost(serverId);
  const canManage = online && forkHost && canAdministerServer(server.role);

  const [scope, setScope] = useState<SpaceScope>("space");
  const [search, setSearch] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pickerAgent, setPickerAgent] = useState<MobileAgent | null>(null);
  const [managerSearch, setManagerSearch] = useState("");
  const [savingManager, setSavingManager] = useState(false);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const serverAgents = useMemo(
    () => (serverId === activeServer.id ? activeAgents : allAgents.filter((agent) => agent.serverId === serverId)),
    [activeAgents, activeServer.id, allAgents, serverId],
  );

  const spaceNameById = useMemo(
    () => new Map(spaces.data.spaces.map((space) => [space.id, space.name])),
    [spaces.data.spaces],
  );

  // Compute reporting maps strictly per space so cross-space links never occur.
  const orgData = useMemo(() => {
    const bySpace = new Map<string, MobileAgent[]>();
    for (const agent of serverAgents) {
      const spaceId = agentSpaceFromSnapshot(spaces, agent.id);
      if (scope === "space" && spaces.available && spaceId !== spaces.currentSpaceId) continue;
      const list = bySpace.get(spaceId);
      if (list) list.push(agent);
      else bySpace.set(spaceId, [agent]);
    }

    const managers = new Map<string, string | null>();
    const childrenByManager = new Map<string | null, MobileAgent[]>();
    const agentById = new Map<string, MobileAgent>();
    const agentSpaceById = new Map<string, string>();
    const teamByAgent = new Map<string, string[]>();

    for (const [spaceId, list] of bySpace) {
      const sorted = [...list].sort((left, right) => left.name.localeCompare(right.name));
      const spaceManagers = agentManagers(sorted);
      const spaceIds = sorted.map((agent) => agent.id);
      const managerOf = (id: string) => spaceManagers.get(id) ?? null;

      for (const agent of sorted) {
        agentById.set(agent.id, agent);
        agentSpaceById.set(agent.id, spaceId);
        const managerId = managerOf(agent.id);
        managers.set(agent.id, managerId);
        const siblings = childrenByManager.get(managerId);
        if (siblings) siblings.push(agent);
        else childrenByManager.set(managerId, [agent]);
        teamByAgent.set(agent.id, teamAgentIds(agent.id, spaceIds, managerOf));
      }
    }

    for (const siblings of childrenByManager.values()) {
      siblings.sort((left, right) => left.name.localeCompare(right.name));
    }

    return { managers, childrenByManager, agentById, agentSpaceById, teamByAgent, totalCount: agentById.size };
  }, [scope, serverAgents, spaces]);

  const managerIdsWithReports = useMemo(() => {
    const ids: string[] = [];
    for (const [managerId, children] of orgData.childrenByManager) {
      if (managerId !== null && children.length > 0) ids.push(managerId);
    }
    return ids;
  }, [orgData.childrenByManager]);

  const visibleNodes = useMemo<OrgTreeNode[]>(() => {
    const needle = search.trim().toLocaleLowerCase();
    const matchedIds = new Set<string>();
    if (needle) {
      for (const agent of orgData.agentById.values()) {
        if (!agentMatchesQuery(agent, needle)) continue;
        matchedIds.add(agent.id);
        let ancestor = orgData.managers.get(agent.id) ?? null;
        while (ancestor) {
          matchedIds.add(ancestor);
          ancestor = orgData.managers.get(ancestor) ?? null;
        }
      }
    }

    const result: OrgTreeNode[] = [];
    const visit = (agent: MobileAgent, depth: number) => {
      if (needle && !matchedIds.has(agent.id)) return;
      const children = orgData.childrenByManager.get(agent.id) ?? [];
      const teamIds = orgData.teamByAgent.get(agent.id) ?? [agent.id];
      let teamHasAwake = false;
      let teamHasSleeping = false;
      for (const id of teamIds) {
        const member = orgData.agentById.get(id);
        if (!member) continue;
        if (member.sleepingSince) teamHasSleeping = true;
        else teamHasAwake = true;
      }
      const spaceId = orgData.agentSpaceById.get(agent.id) ?? spaces.currentSpaceId;
      const isCollapsed = !needle && collapsedIds.has(agent.id);

      result.push({
        agent,
        depth,
        spaceId,
        spaceName: spaceNameById.get(spaceId),
        managerId: orgData.managers.get(agent.id) ?? null,
        directReportCount: children.length,
        hasReports: children.length > 0,
        collapsed: isCollapsed,
        teamHasAwake,
        teamHasSleeping,
      });

      if (!isCollapsed) {
        for (const child of children) {
          visit(child, depth + 1);
        }
      }
    };

    const roots = orgData.childrenByManager.get(null) ?? [];
    for (const root of roots) {
      visit(root, 0);
    }
    return result;
  }, [collapsedIds, orgData, search, spaceNameById, spaces.currentSpaceId]);

  const handleToggleCollapse = useCallback((agentId: string) => {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  }, []);

  const allCollapsed = managerIdsWithReports.length > 0 && managerIdsWithReports.every((id) => collapsedIds.has(id));

  const handleToggleAll = useCallback(() => {
    void haptics.selection();
    setCollapsedIds(allCollapsed ? new Set() : new Set(managerIdsWithReports));
  }, [allCollapsed, managerIdsWithReports]);

  const handleOpenManagerPicker = useCallback((agent: MobileAgent) => {
    setManagerSearch("");
    setPickerAgent(agent);
  }, []);

  const pickerCandidates = useMemo<{ currentManagerId: string | null; validManagers: MobileAgent[] }>(() => {
    if (!pickerAgent) return { currentManagerId: null, validManagers: [] };
    const targetSpaceId = agentSpaceFromSnapshot(spaces, pickerAgent.id);
    const sameSpaceAgents = serverAgents.filter((agent) => agentSpaceFromSnapshot(spaces, agent.id) === targetSpaceId);
    const resolvedManagers = agentManagers(sameSpaceAgents);
    const currentManagerId = resolvedManagers.get(pickerAgent.id) ?? null;
    const needle = managerSearch.trim().toLocaleLowerCase();
    const validManagers = sameSpaceAgents
      .filter(
        (candidate) =>
          agentManagerRefusal(sameSpaceAgents, pickerAgent.id, candidate.id, () => true) === null &&
          agentMatchesQuery(candidate, needle),
      )
      .sort((left, right) => left.name.localeCompare(right.name));
    return { currentManagerId, validManagers };
  }, [managerSearch, pickerAgent, serverAgents, spaces]);

  const handleSelectManager = useCallback(
    async (managerId: string | null) => {
      if (!pickerAgent || savingManager) return;
      if (managerId === pickerCandidates.currentManagerId) {
        setPickerAgent(null);
        return;
      }
      setSavingManager(true);
      try {
        await actions.updateAgent({ agentId: pickerAgent.id, reportsToAgentId: managerId }, pickerAgent.serverId);
        void haptics.notification("success");
        const managerName = managerId ? serverAgents.find((a) => a.id === managerId)?.name : undefined;
        setStatusMessage(
          managerName
            ? t("workspace.org.moved", { name: pickerAgent.name, manager: managerName })
            : t("workspace.org.movedTop", { name: pickerAgent.name }),
        );
        setPickerAgent(null);
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("workspace.org.moveFailed"), errorMessage(cause, t("workspace.org.moveFailed")));
      } finally {
        setSavingManager(false);
      }
    },
    [actions, errorMessage, pickerAgent, pickerCandidates.currentManagerId, savingManager, serverAgents, t],
  );

  const handleSleepTarget = useCallback(
    async (target: SleepTarget, sleeping: boolean) => {
      if (busyAgentId) return;
      setBusyAgentId(target.id);
      try {
        const result = await hostEfficiencyCalls(() => actions.teamApi(serverId)).sleep(target, sleeping);
        void haptics.notification("success");
        const count = result.changedAgentIds.length;
        setStatusMessage(sleeping ? t("efficiency.sleep.done", { count }) : t("efficiency.sleep.woke", { count }));
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("efficiency.sleep.failed"), errorMessage(cause, t("efficiency.sleep.failed")));
      } finally {
        setBusyAgentId(null);
      }
    },
    [actions, busyAgentId, errorMessage, serverId, t],
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await actions.refreshServer(serverId);
    } finally {
      setRefreshing(false);
    }
  }, [actions, serverId]);

  const renderItem = useCallback(
    ({ item }: { item: OrgTreeNode }) => (
      <OrgTreeRow
        node={item}
        showSpaceTag={scope === "all" && spaces.available}
        canManage={canManage}
        busy={busyAgentId === item.agent.id}
        onToggleCollapse={handleToggleCollapse}
        onOpenManagerPicker={handleOpenManagerPicker}
        onSleepTarget={(target, sleeping) => void handleSleepTarget(target, sleeping)}
      />
    ),
    [busyAgentId, canManage, handleOpenManagerPicker, handleSleepTarget, handleToggleCollapse, scope, spaces.available],
  );

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: isIOS ? headerHeight : 0 }}>
      <View className="gap-2.5 border-b border-grouped-border/40 px-4 pt-2 pb-3">
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <Input
              value={search}
              onChangeText={setSearch}
              placeholder={t("workspace.org.search")}
              accessibilityLabel={t("workspace.org.search")}
              returnKeyType="search"
              className="min-h-10 rounded-xl bg-grouped px-3 font-sans text-body"
            />
          </View>
          {search.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.view.clearFilters")}
              onPress={() => setSearch("")}
              className="size-9 items-center justify-center rounded-full bg-control"
            >
              <X size={16} color={muted} />
            </Pressable>
          ) : null}
        </View>

        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <View className="flex-row items-center gap-2">
            {spaces.available ? (
              <>
                <Pressable
                  accessibilityRole="tab"
                  accessibilityState={{ selected: scope === "space" }}
                  onPress={() => {
                    void haptics.selection();
                    setScope("space");
                  }}
                  className={
                    scope === "space" ? "rounded-full bg-accent px-3 py-1" : "rounded-full bg-control px-3 py-1"
                  }
                >
                  <Typography.Paragraph
                    weight={scope === "space" ? "semibold" : "medium"}
                    className={scope === "space" ? "text-accent-foreground" : "text-foreground"}
                    style={typeScale.caption}
                  >
                    {t("workspace.search.thisSpace")}
                  </Typography.Paragraph>
                </Pressable>
                <Pressable
                  accessibilityRole="tab"
                  accessibilityState={{ selected: scope === "all" }}
                  onPress={() => {
                    void haptics.selection();
                    setScope("all");
                  }}
                  className={scope === "all" ? "rounded-full bg-accent px-3 py-1" : "rounded-full bg-control px-3 py-1"}
                >
                  <Typography.Paragraph
                    weight={scope === "all" ? "semibold" : "medium"}
                    className={scope === "all" ? "text-accent-foreground" : "text-foreground"}
                    style={typeScale.caption}
                  >
                    {t("workspace.search.allSpaces")}
                  </Typography.Paragraph>
                </Pressable>
              </>
            ) : null}
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.org.agents", { count: orgData.totalCount })}
            </Typography.Paragraph>
          </View>

          {managerIdsWithReports.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleToggleAll}
              className="rounded-full bg-control px-3 py-1"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <Typography.Paragraph weight="medium" style={{ ...typeScale.caption, color: accent }}>
                {t(allCollapsed ? "workspace.org.expandAll" : "workspace.org.collapseAll")}
              </Typography.Paragraph>
            </Pressable>
          ) : null}
        </View>

        {statusMessage ? (
          <View className="flex-row items-center justify-between rounded-xl bg-grouped px-3 py-2">
            <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.caption}>
              {statusMessage}
            </Typography.Paragraph>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              hitSlop={8}
              onPress={() => setStatusMessage(null)}
            >
              <X size={14} color={muted} />
            </Pressable>
          </View>
        ) : null}
      </View>

      <FlatList
        data={visibleNodes}
        keyExtractor={(node) => node.agent.id}
        renderItem={renderItem}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />}
        contentContainerStyle={{
          paddingTop: 8,
          paddingBottom: insets.bottom + 32,
          ...(visibleNodes.length === 0 ? { flexGrow: 1 } : undefined),
        }}
        ListEmptyComponent={
          <View className="flex-1 items-center justify-center gap-4 px-8 py-16">
            <View className="size-16 items-center justify-center rounded-3xl bg-control">
              <Network size={28} color={muted} strokeWidth={1.6} />
            </View>
            <View className="items-center gap-1.5">
              <Typography.Heading type="h4" align="center">
                {t(search.trim() ? "workspace.org.noMatch" : "workspace.org.empty")}
              </Typography.Heading>
              <Typography.Paragraph align="center" className="text-text-secondary">
                {t(search.trim() ? "workspace.view.noMatchHint" : "workspace.org.emptyHint")}
              </Typography.Paragraph>
            </View>
          </View>
        }
      />

      <Modal
        visible={pickerAgent !== null}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={() => {
          if (!savingManager) setPickerAgent(null);
        }}
      >
        <KeyboardAvoidingView
          behavior={isIOS ? "padding" : "height"}
          className="flex-1 bg-sheet"
          style={{ paddingTop: isIOS ? 12 : insets.top + 8 }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border/50 px-4 py-3">
            <Typography.Heading type="h4">{t("workspace.org.changeManager")}</Typography.Heading>
            <Button variant="ghost" size="sm" isDisabled={savingManager} onPress={() => setPickerAgent(null)}>
              <Button.Label>{t("common.close")}</Button.Label>
            </Button>
          </View>

          {pickerAgent ? (
            <View className="flex-1 gap-3 px-4 pt-3">
              <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                {t("workspace.org.managerPickerHint", { name: pickerAgent.name })}
              </Typography.Paragraph>
              <Input
                value={managerSearch}
                onChangeText={setManagerSearch}
                editable={!savingManager}
                placeholder={t("workspace.org.managerSearch")}
                accessibilityLabel={t("workspace.org.managerSearch")}
                className="min-h-10 rounded-xl bg-grouped px-3 font-sans text-body"
              />

              {savingManager ? (
                <View className="flex-row items-center gap-2 py-2">
                  <Spinner size="sm" />
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("common.saving")}
                  </Typography.Paragraph>
                </View>
              ) : null}

              <ScrollView
                className="flex-1"
                contentContainerStyle={{ paddingBottom: insets.bottom + 24, gap: 4 }}
                keyboardShouldPersistTaps="handled"
              >
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: pickerCandidates.currentManagerId === null, disabled: savingManager }}
                  disabled={savingManager}
                  onPress={() => void handleSelectManager(null)}
                  className="flex-row items-center justify-between rounded-2xl bg-grouped px-4 py-3.5"
                  style={({ pressed }) => ({ opacity: pressed || savingManager ? 0.6 : 1 })}
                >
                  <Typography.Paragraph weight="medium">{t("workspace.org.topLevel")}</Typography.Paragraph>
                  {pickerCandidates.currentManagerId === null ? (
                    <Check size={18} color={accent} strokeWidth={2.2} />
                  ) : null}
                </Pressable>

                {pickerCandidates.validManagers.map((candidate) => {
                  const selected = pickerCandidates.currentManagerId === candidate.id;
                  return (
                    <Pressable
                      key={candidate.id}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected, disabled: savingManager }}
                      disabled={savingManager}
                      onPress={() => void handleSelectManager(candidate.id)}
                      className="flex-row items-center gap-3 rounded-2xl bg-grouped px-4 py-3"
                      style={({ pressed }) => ({ opacity: pressed || savingManager ? 0.6 : 1 })}
                    >
                      <BloubAvatar
                        agentId={candidate.id}
                        serverId={candidate.serverId}
                        hue={candidate.avatarHue}
                        seed={candidate.avatarSeed}
                        size={36}
                        animateIdle={false}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Typography.Paragraph weight="semibold" numberOfLines={1}>
                          {candidate.name}
                        </Typography.Paragraph>
                        {candidate.title.trim() ? (
                          <Typography.Paragraph
                            className="text-text-secondary"
                            numberOfLines={1}
                            style={typeScale.caption}
                          >
                            {candidate.title.trim()}
                          </Typography.Paragraph>
                        ) : null}
                      </View>
                      {selected ? <Check size={18} color={accent} strokeWidth={2.2} /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}
