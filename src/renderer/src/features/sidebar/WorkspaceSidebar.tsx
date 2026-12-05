import type { AvatarMood } from "@openbot/brand/bloub-avatar-motion";
import type { ChatWindowTarget } from "@openbot/contracts/ipc";
import { AGENT_HIDDEN_CAPABILITY, TEAM_CONVERSATION_UNREAD_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { toast } from "@openbot/ui";
import { computeAgentAvatarMoods } from "@openbot/ui/features/agents/agent-avatar-mood";
import { Sidebar } from "@openbot/ui/features/sidebar/Sidebar";
import { SidebarCommunityCard } from "@openbot/ui/features/sidebar/SidebarCommunityCard";
import { SidebarMobileAppCard } from "@openbot/ui/features/sidebar/SidebarMobileAppCard";
import { SidebarStorageCard } from "@openbot/ui/features/sidebar/SidebarStorageCard";
import { computeSidebarAgentStates, sidebarChannelWaits } from "@openbot/ui/features/sidebar/sidebar-agent-states";
import type { SidebarAgentState } from "@openbot/ui/features/sidebar/sidebar-types";
import { teamMemberName } from "@openbot/ui/features/team/TeamPersonAvatar";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js";
import { appPort } from "../../app-port";
import { type ChatHistoryEntry, chatHistoryKeys } from "../../chat-history";
import { globalSearchShortcutLabel } from "../../global-search-shortcut";
import { useLayout } from "../../layout";
import { DirectConversation } from "../../lazy-views";
import { useNavigation } from "../../navigation";
import { usePlatform } from "../../platform";
import { currentDevicePlatform } from "../../send-shortcut-preference";
import { useTurns } from "../../turns";
import { useAgentActions } from "../agents/agent-actions";
import { agentThreadAttention } from "../agents/agent-thread-attention";
import { useAgents } from "../agents/agents-context";
import { withAttentionItems } from "../agents/needs-you";
import { useChannels } from "../channels/channels-context";
import { useConversation } from "../conversation/conversation-context";
import { useDirectMessages } from "../conversation/direct-messages-context";
import { withTeammateAttention } from "../conversation/teammate-requests";
import { useServerActions } from "../servers/server-actions";
import { serverRoleCanAdminister } from "../servers/server-capabilities";
import { useServerSettings } from "../servers/server-settings";
import { serverUpdateBadge, showServerUpdate } from "../servers/server-update-flow";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { usePresence } from "../team/team-context";
import { SidebarUpdateIsland } from "../updates/SidebarUpdateIsland";
import { useWindowPage } from "../window/window-page-context";
import { createCommunityCardVisibility } from "./community-card";
import { useSidebar } from "./sidebar-context";
import { createStorageCard } from "./storage-card";

/** Dismissing the mobile app card is a choice of this computer, like the sidebar width. The key is
 * new with the Android release, so a computer that dismissed the iPhone-only card sees it once more. */
const MOBILE_APP_DISMISSED_STORAGE_KEY = "openbot:mobile-app-card-dismissed";

function readMobileAppDismissed(): boolean {
  try {
    return window.localStorage.getItem(MOBILE_APP_DISMISSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writeMobileAppDismissed(): void {
  try {
    window.localStorage.setItem(MOBILE_APP_DISMISSED_STORAGE_KEY, "true");
  } catch {
    // Blocked storage must not prevent dismissing the card for this session.
  }
}

function sameSidebarAgentState(left: SidebarAgentState | undefined, right: SidebarAgentState | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;
  switch (left.kind) {
    case "waiting":
      return right.kind === "waiting" && left.reason === right.reason && left.detail === right.detail;
    case "unread":
      return right.kind === "unread" && left.count === right.count;
    case "routine":
      return right.kind === "routine" && left.phase === right.phase && left.count === right.count;
    case "limited":
      return right.kind === "limited" && left.resetsAt === right.resetsAt;
    case "working":
    case "responded":
      return true;
  }
}

function reconcileAgentStates(
  previous: Record<string, SidebarAgentState> | undefined,
  next: Record<string, SidebarAgentState>,
): Record<string, SidebarAgentState> {
  if (!previous) return next;
  const nextKeys = Object.keys(next);
  let changed = nextKeys.length !== Object.keys(previous).length;
  const merged: Record<string, SidebarAgentState> = {};
  for (const key of nextKeys) {
    const prevValue = previous[key];
    const nextValue = next[key];
    if (!nextValue) continue;
    if (prevValue && sameSidebarAgentState(prevValue, nextValue)) {
      merged[key] = prevValue;
    } else {
      merged[key] = nextValue;
      changed = true;
    }
  }
  return changed ? merged : previous;
}

function reconcileAgentMoods(
  previous: Record<string, AvatarMood> | undefined,
  next: Record<string, AvatarMood>,
): Record<string, AvatarMood> {
  if (!previous) return next;
  const nextKeys = Object.keys(next);
  if (nextKeys.length !== Object.keys(previous).length) return next;
  for (const key of nextKeys) {
    if (previous[key] !== next[key]) return next;
  }
  return previous;
}

/**
 * The list of Agents and people. It reads the most domains of any pane, and every
 * one of them for the same reason: a sidebar row shows who exists, who is
 * working, who has replied and who is pinned, which is four domains before any
 * of the actions on the row context menu.
 *
 * `peopleEnabled` arrives as a prop because the shell already computes it to
 * decide which pane renders. Deriving it a second time here would let the two
 * answers disagree for a frame.
 */
export function WorkspaceSidebar(props: { peopleEnabled: boolean }) {
  const { t, errorMessage } = useText();
  const layout = useLayout();
  const windowPage = useWindowPage();
  /** The Tasks page shows beside the list. No row is open, so a click on a row opens its chat. */
  const tasksOpen = () => windowPage.page() === "tasks";
  const platform = usePlatform();
  const channels = useChannels();
  const { servers, activeServer, activeServerId, activeServerSupportsCapability } = useServers();
  // The chats that main shows in a window of their own. Main sends the list on each change.
  const [chatWindows, setChatWindows] = createSignal<ChatWindowTarget[]>([]);
  onSettled(() => {
    const unsubscribe = appPort().onChatWindows(setChatWindows);
    void appPort()
      .getChatWindows()
      .then(setChatWindows)
      .catch(() => undefined);
    return unsubscribe;
  });
  const windowAgentIds = createMemo(
    () => new Set(chatWindows().flatMap((target) => (target.serverId === activeServerId() ? [target.agentId] : []))),
  );
  const { openServerSettings, serverSettingsOpen } = useServerSettings();
  const serverActions = useServerActions();
  const { openAppSettings, setSkillsMarketplaceOpen } = useSettings();
  const {
    agentList,
    agentListConnecting,
    agentListSettled,
    activeAgent,
    agentSetupDraft,
    duplicatingAgentIds,
    openAgentSetup,
    userHiddenAgents,
    userHiddenAgentIds,
  } = useAgents();
  const { editAgent, duplicateAgent, duplicateSection, duplicatingSectionIds, deleteAgent, setAgentHiddenByUser } =
    useAgentActions();
  // The host refuses a member: a hidden agent stops for every member, as a deleted one does.
  const hideAllowed = () =>
    activeServerSupportsCapability(AGENT_HIDDEN_CAPABILITY) && serverRoleCanAdminister(activeServer());
  const {
    activeTurns,
    queues,
    failedTurns,
    usageLimits,
    pendingPrompts,
    pendingApprovals,
    approvals,
    inputEscalations,
    attentionItems,
  } = useTurns();
  const { unreadReplies, recentReplies, markAllAgentMessagesRead, markAgentMessagesUnread } = useConversation();
  const { directPeople } = usePresence();
  const { activeDirectMember, activeDirectMemberId, directThreads } = useDirectMessages();
  const { selectAgent, selectDirectMember, setGlobalSearchVisibility, chatHistory } = useNavigation();
  const agentNameById = createMemo(() => new Map(agentList().map((agent) => [agent.id, agent.name])));
  const channelNameById = createMemo(
    () => new Map(channels.state.channels.map((channel) => [channel.id, channel.name])),
  );
  const personNameById = createMemo(() => new Map(directPeople().map((person) => [person.id, teamMemberName(person)])));
  /** The name of a chat as its sidebar row shows it. */
  const chatName = (entry: ChatHistoryEntry | undefined): { name: string } | null => {
    if (!entry) return null;
    if (entry.kind === "agent") return { name: agentNameById().get(entry.id) ?? "" };
    if (entry.kind === "channel") return { name: channelNameById().get(entry.id) ?? "" };
    return { name: personNameById().get(entry.id) ?? "" };
  };
  const {
    sidebarLayout,
    collapsedSidebarSectionIds,
    mutateSidebarLayout,
    toggleSidebarSection,
    pinnedSidebarItems,
    sidebarPeopleOrder,
    pinSidebarItem,
    unpinSidebarItem,
    reorderPinnedSidebarItems,
    reorderSidebarPeople,
  } = useSidebar();
  const [mobileAppDismissed, setMobileAppDismissed] = createSignal(readMobileAppDismissed());
  const communityCard = createCommunityCardVisibility();
  const storageCard = createStorageCard(activeServer);
  // A clear in Server settings frees space, so the card reads the disk again when settings close.
  createEffect(serverSettingsOpen, (open, wasOpen) => {
    if (!open && wasOpen) storageCard.refresh();
  });

  /* Channels reach the sidebar as data, not as a list of their own: they sit in the layout's
   * sections beside the agents, so the sidebar has to be able to order and group them. The Routines
   * view lists only agents: a channel has no routine canvas. */
  const channelsListed = () => channels.supported() && layout.sidebarView() !== "routines";
  const visibleChannels = createMemo(() =>
    channelsListed() ? channels.state.channels.filter((channel) => !channel.archived) : [],
  );
  const deletedChannels = createMemo(() =>
    channelsListed() ? channels.state.channels.filter((channel) => channel.archived) : [],
  );
  const hasUnread = createMemo(() => {
    if (channels.hasUnread()) return true;
    const hidden = userHiddenAgentIds();
    const unread = unreadReplies();
    for (const agent of agentList()) {
      if (!hidden.has(agent.id) && (unread[agent.id] ?? 0) > 0) return true;
    }
    return false;
  });
  const historyKeys = createMemo(() => chatHistoryKeys(platform.appInfo()?.platform === "darwin"));
  const sidebarChatHistory = createMemo(() => ({
    back: chatName(chatHistory.previous()),
    forward: chatName(chatHistory.next()),
    keys: historyKeys(),
    onBack: chatHistory.goBack,
    onForward: chatHistory.goForward,
  }));
  const serverUpdate = createMemo(() => {
    const server = activeServer();
    const badge = server ? serverUpdateBadge(server.id) : null;
    return server && badge ? { ...badge, onOpen: () => void showServerUpdate(server.id) } : undefined;
  });
  /* A channel can open while the Routines view is on: from search, a notification, or a selection
   * restored at start. Its row must be in the list, so the list goes back to the agents view. */
  createEffect(
    () => layout.sidebarView() === "routines" && channels.state.selectedId !== null,
    (channelOpenInRoutines) => {
      if (channelOpenInRoutines) layout.setSidebarView("agents");
    },
  );

  const agentIds = createMemo(() => agentList().map((agent) => agent.id), {
    equals: (before, after) =>
      before.length === after.length && before.every((agentId, index) => agentId === after[index]),
  });
  const promptEvents = createMemo(() => {
    const values = Object.values(pendingPrompts());
    return {
      prompts: values.flatMap((event) => (event?.type === "prompt" ? [event] : [])),
      takeovers: values.flatMap((event) => (event?.type === "browser-takeover-requested" ? [event.request] : [])),
    };
  });
  /* Separate attention indexing from volatile turn/queue/unread updates so single-agent ticks do
   * not re-index escalations, approvals, and teammate requests across the whole fleet. */
  const sidebarAttention = createMemo(() => {
    const agents = agentList();
    const currentApprovals = approvals();
    const events = promptEvents();
    return withTeammateAttention(
      withAttentionItems(
        agentThreadAttention({ agents, pendingPrompts: pendingPrompts(), approvals: currentApprovals }),
        attentionItems() ?? [],
        agents,
        t,
      ),
      {
        escalations: inputEscalations(),
        agents,
        prompts: events.prompts,
        approvals: currentApprovals,
        takeovers: events.takeovers,
      },
    );
  });

  /* The agent conversation shows only the waits of the agent's own thread. A wait in a channel
   * thread stays out of "Needs you", because selecting the row cannot answer it. */
  const sidebarAgentStates = createMemo<Record<string, SidebarAgentState>>((previous) =>
    reconcileAgentStates(
      previous,
      computeSidebarAgentStates({
        agentIds: agentIds(),
        activeTurns: activeTurns(),
        queues: queues(),
        unreadReplies: unreadReplies(),
        recentReplies: recentReplies(),
        // A teammate's request waits in the chat of the agent that gave it the work too, so that agent
        // goes to "Needs you": the user seldom opens the teammate's chat.
        ...sidebarAttention(),
        failedTurns: failedTurns(),
        usageLimits: usageLimits(),
      }),
    ),
  );

  /* A wait in a channel thread goes to the channel instead. Selecting the channel opens the view
   * that answers it. */
  const channelWaits = createMemo(() => {
    const events = promptEvents();
    return sidebarChannelWaits({
      channels: visibleChannels(),
      prompts: events.prompts,
      takeovers: events.takeovers,
      approvals: approvals(),
    });
  });

  /* The badge says what an agent is doing; the face says how it is going. `isAgentWorking` is
   * shared, and a routine mark only replaces the badge for that same agent. */
  const agentMoods = createMemo<Record<string, AvatarMood>>((previous) =>
    reconcileAgentMoods(
      previous,
      computeAgentAvatarMoods({
        agentIds: agentIds(),
        activeTurns: activeTurns(),
        queues: queues(),
        failedTurns: failedTurns(),
        pendingPrompts: pendingPrompts(),
        pendingApprovals: pendingApprovals(),
        recentReplies: recentReplies(),
      }),
    ),
  );

  return (
    <Sidebar
      channels={visibleChannels()}
      deletedChannels={deletedChannels()}
      activeChannelId={tasksOpen() ? null : channels.state.selectedId}
      onSelectChannel={(id) => void channels.open(id)}
      onEditChannel={(id) => void channels.editChannel(id)}
      onDeleteChannel={channels.deletionSupported() ? channels.remove : undefined}
      onRestoreChannel={channels.deletionSupported() ? channels.restore : undefined}
      showingArchivedChannels={channelsListed() && channels.state.archived}
      onToggleArchivedChannels={channelsListed() ? channels.toggleArchived : undefined}
      onCreateChannel={channelsListed() ? channels.create : undefined}
      onMarkAllRead={() => {
        void markAllAgentMessagesRead();
        void channels.markAllRead();
      }}
      hasUnread={hasUnread()}
      view={layout.sidebarView()}
      serverName={activeServer()?.name ?? t("sidebar.topbar.localServer")}
      onOpenServerSettings={(trigger) => {
        const server = activeServer();
        if (server) openServerSettings(server.id, trigger);
      }}
      chatHistory={sidebarChatHistory()}
      serverUpdate={serverUpdate()}
      serverMenu={platform.appInfo() ? { servers: servers(), ...serverActions.callbacks } : undefined}
      agents={agentList()}
      activeAgentId={tasksOpen() || activeDirectMember() || channels.state.selectedId ? "" : (activeAgent()?.id ?? "")}
      showPeople={props.peopleEnabled}
      people={directPeople()}
      directThreads={directThreads()}
      activeDirectMemberId={tasksOpen() ? null : activeDirectMemberId()}
      agentStates={sidebarAgentStates()}
      channelWaits={channelWaits()}
      agentMoods={agentMoods()}
      layout={sidebarLayout()}
      layoutMutable={activeServerSupportsCapability("sidebar-layout")}
      collapsedSectionIds={collapsedSidebarSectionIds()}
      onMutateLayout={async (action) => {
        try {
          await mutateSidebarLayout(action);
        } catch (error) {
          if (action.type === "create" || action.type === "rename" || action.type === "delete") throw error;
          toast.error(errorMessage(error, t("sidebar.section.saveFailed")), {
            report: { operation: "other", source: "action", cause_code: "unknown" },
          });
        }
      }}
      sectionDuplicateSupported={
        activeServerSupportsCapability("agent-duplication") && activeServerSupportsCapability("sidebar-layout")
      }
      duplicatingSectionIds={duplicatingSectionIds()}
      onDuplicateSection={duplicateSection}
      onToggleSection={toggleSidebarSection}
      pinnedItems={pinnedSidebarItems()}
      peopleOrder={sidebarPeopleOrder()}
      onPin={pinSidebarItem}
      onUnpin={unpinSidebarItem}
      onReorderPinned={reorderPinnedSidebarItems}
      onReorderPeople={reorderSidebarPeople}
      onSelectAgent={selectAgent}
      onSelectPerson={(memberId) => void selectDirectMember(memberId)}
      onPreloadDirectConversation={props.peopleEnabled ? () => void DirectConversation.preload() : undefined}
      onCreateAgent={() => {
        channels.close();
        openAgentSetup();
      }}
      onEditAgent={editAgent}
      onMarkAgentUnread={
        activeServer()?.kind !== "remote" || activeServerSupportsCapability(TEAM_CONVERSATION_UNREAD_CAPABILITY)
          ? (agentId) => {
              void markAgentMessagesUnread(agentId).catch(() =>
                toast.error(t("sidebar.agentMenu.markUnreadFailed"), {
                  report: { operation: "other", source: "action", cause_code: "unknown" },
                }),
              );
            }
          : undefined
      }
      duplicateSupported={activeServerSupportsCapability("agent-duplication")}
      duplicatingAgentIds={duplicatingAgentIds()}
      onDuplicateAgent={duplicateAgent}
      onDeleteAgent={deleteAgent}
      userHiddenAgents={userHiddenAgents()}
      onHideAgent={hideAllowed() ? (agentId) => void setAgentHiddenByUser(agentId, true) : undefined}
      onRestoreAgent={hideAllowed() ? (agentId) => void setAgentHiddenByUser(agentId, false) : undefined}
      onOpenAgentWindow={
        platform.landingPreview
          ? undefined
          : (agentId) => void appPort().openChatWindow({ serverId: activeServerId(), agentId })
      }
      windowAgentIds={windowAgentIds()}
      compact={layout.leftPanelCompact()}
      onExpand={layout.expandSidebar}
      onOpenSearch={() => setGlobalSearchVisibility(true)}
      searchShortcut={globalSearchShortcutLabel(platform.appInfo()?.platform ?? currentDevicePlatform())}
      footer={
        <>
          {/* One card at a time. A disk that is almost full comes first; the community card waits
           * until the mobile app card is dismissed. */}
          <Show when={storageCard.card()}>
            {(card) => (
              <SidebarStorageCard
                level={card().level}
                serverName={activeServer()?.name ?? ""}
                freeBytes={card().freeBytes}
                totalBytes={card().totalBytes}
                onFreeUpSpace={() => openServerSettings(card().serverId, null, "storage")}
                onDismiss={() => storageCard.dismiss(card().serverId)}
              />
            )}
          </Show>
          <Show when={!platform.landingPreview && !storageCard.card() && !mobileAppDismissed()}>
            <SidebarMobileAppCard
              onOpenInstall={() => openAppSettings(null, "mobile-connect")}
              onDismiss={() => {
                setMobileAppDismissed(true);
                writeMobileAppDismissed();
              }}
            />
          </Show>
          <Show
            when={!platform.landingPreview && !storageCard.card() && mobileAppDismissed() && !communityCard.dismissed()}
          >
            <SidebarCommunityCard
              onJoinDiscord={() => void appPort().openExternal("discord")}
              onFollowX={() => void appPort().openExternal("x")}
              onDismiss={communityCard.dismiss}
            />
          </Show>
          <SidebarUpdateIsland />
        </>
      }
      onOpenMarketplace={() => setSkillsMarketplaceOpen(true)}
      agentsConnecting={agentListConnecting()}
      emptyAction={
        agentList().length === 0 && agentListSettled()
          ? {
              label: t("sidebar.empty.firstAgent"),
              avatarSeed: agentSetupDraft().avatarSeed,
              avatarHue: agentSetupDraft().avatarHue,
              onSelect: () => {
                channels.close();
                openAgentSetup();
              },
            }
          : undefined
      }
    />
  );
}
