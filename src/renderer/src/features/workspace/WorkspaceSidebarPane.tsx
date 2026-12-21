import {
  Archive,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Bell,
  BellOff,
  Button,
  CheckCheck,
  EyeOff,
  FolderInput,
  FolderPlus,
  Hash,
  Info,
  Input,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Settings,
  SquarePen,
  Star,
  StarOff,
  Undo2,
  Workflow,
  X,
} from "@openbot/ui";
import { SidebarSectionDialog } from "@openbot/ui/features/workspace/SidebarSectionDialog";
import { WorkspaceSidebar } from "@openbot/ui/features/workspace/WorkspaceSidebar";
import type { WorkspaceMenuItem } from "@openbot/ui/features/workspace/workspace-types";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { WorkspaceSpaceRail } from "./WorkspaceSpaceRail";
import { useWorkspace } from "./workspace-context";
import { useDecisionQueue } from "./workspace-decisions";
import { AGENT_DM_PREFIX } from "./workspace-model";
import { shortcutLabel } from "./workspace-shortcuts";
import {
  isCustomSection,
  newSectionId,
  STARRED_SECTION,
  sectionOf,
  withConversationIn,
  withNewSection,
  withoutSection,
  withSectionName,
  withSectionOptions,
} from "./workspace-sidebar-sections";

/** How many of the reader's sections a row menu offers by name; New section covers the rest. */
const MOVE_TARGET_LIMIT = 8;

/**
 * The section dialog that shows: a new section, with the conversation that asked for it, or the
 * rename of one. Null: none.
 */
type SectionDialog = { kind: "create"; conversationId?: string } | { kind: "rename"; sectionId: string } | null;

/** The dialog of the sidebar sections, opened from a section header, a row menu or the workspace menu. */
const [sectionDialog, setSectionDialog] = createSignal<SectionDialog>(null);

/** The workspace's own actions: the server menu, and the right-click menu where nothing nearer has one. */
export function useWorkspaceMenu(): () => WorkspaceMenuItem[] {
  const { t } = useText();
  const ws = useWorkspace();
  return createMemo((): WorkspaceMenuItem[] => [
    {
      id: "create-channel",
      label: t("workspace.app.menu.createChannel"),
      icon: <Plus aria-hidden="true" />,
      onSelect: () => ws.openDialog({ kind: "create-channel" }),
    },
    {
      id: "browse-channels",
      label: t("workspace.app.menu.browseChannels"),
      icon: <Hash aria-hidden="true" />,
      onSelect: () => ws.openDialog({ kind: "browse" }),
    },
    {
      id: "new-message",
      label: t("workspace.sidebar.newMessage"),
      icon: <SquarePen aria-hidden="true" />,
      onSelect: () => ws.openDialog({ kind: "new-message" }),
    },
    {
      id: "new-section",
      label: t("workspace.sidebar.section.new"),
      icon: <FolderPlus aria-hidden="true" />,
      onSelect: () => setSectionDialog({ kind: "create" }),
    },
    ...(ws.env.routines?.available()
      ? [
          {
            id: "routines",
            label: t("workspace.app.menu.routines"),
            icon: <Workflow aria-hidden="true" />,
            onSelect: () => ws.openView("routines"),
          },
        ]
      : []),
    ...(ws.channels.state.listed
      ? [
          {
            id: "toggle-archived-channels",
            label: t(ws.showingArchivedChannels() ? "sidebar.deletedChannels.hide" : "sidebar.deletedChannels.title"),
            icon: <Archive aria-hidden="true" />,
            onSelect: () => ws.toggleArchivedChannels(),
          },
        ]
      : []),
    ...ws.env.menu(),
  ]);
}

/**
 * The actions of one conversation, wherever its row shows (the sidebar, the DMs list): open, its
 * details or its agent's settings, Mark as read while it has unread messages, mute, then `extra`,
 * then close (a DM) or leave (a channel), as Slack's row menu.
 */
export function useConversationMenu(): (id: string, extra?: readonly WorkspaceMenuItem[]) => WorkspaceMenuItem[] {
  const { t } = useText();
  const ws = useWorkspace();
  return (id, extra = []) => {
    const muted = ws.isMuted(id);
    const direct = id.startsWith(AGENT_DM_PREFIX) || ws.sidebarDirectMessages().some((row) => row.id === id);
    const agentId = id.startsWith(AGENT_DM_PREFIX) ? id.slice(AGENT_DM_PREFIX.length) : null;
    const channel = agentId ? undefined : ws.summary(id);
    return [
      {
        id: "open",
        label: t("common.open"),
        icon: <MessageSquare aria-hidden="true" />,
        onSelect: () => ws.openConversation(id),
      },
      ...(agentId
        ? [
            {
              id: "agent-settings",
              label: t("workspace.profile.settings"),
              icon: <Settings aria-hidden="true" />,
              onSelect: () => ws.openAgentSettings(agentId),
            },
            {
              id: "agent-talk",
              label: t("workspace.agentTalk.open"),
              icon: <ArrowLeftRight aria-hidden="true" />,
              onSelect: () => ws.openAgentTalk(agentId),
            },
          ]
        : [
            {
              id: "details",
              label: t(direct ? "workspace.details.titleDirect" : "workspace.details.title"),
              icon: <Info aria-hidden="true" />,
              onSelect: () => {
                ws.openConversation(id);
                ws.openDetails(id, "about");
              },
            },
          ]),
      // A channel's read position is on the host. The owner's chat with an agent is read when it opens.
      ...(channel && channel.unreadCount > 0
        ? [
            {
              id: "mark-read",
              label: t("workspace.app.channel.markRead"),
              icon: <CheckCheck aria-hidden="true" />,
              onSelect: () =>
                // The channels controller reports a failure as `false`, not as a throw.
                void ws.channels.markAllRead([id]).then((done) => {
                  if (done) void ws.refreshActivity();
                  else actionToast.error(t("workspace.unreads.markFailed"));
                }),
            },
          ]
        : []),
      {
        id: "mute",
        label: t(muted ? "workspace.sidebar.unmute" : "workspace.sidebar.mute"),
        icon: muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />,
        onSelect: () => ws.setMuted(id, !muted),
      },
      ...extra,
      ...(agentId && ws.env.hideAgent
        ? [
            {
              id: "hide-agent",
              label: t("sidebar.agentMenu.hide"),
              icon: <EyeOff aria-hidden="true" />,
              onSelect: () => ws.env.hideAgent?.(agentId),
            },
          ]
        : []),
      ...(direct
        ? [
            {
              id: "close",
              label: t("workspace.sidebar.close"),
              icon: <X aria-hidden="true" />,
              onSelect: () => ws.closeConversation(id),
            },
          ]
        : []),
      ...(!direct && channel && !channel.archived
        ? [
            {
              id: "leave",
              label: t("workspace.details.leave"),
              icon: <LogOut aria-hidden="true" />,
              danger: true,
              onSelect: () => ws.requestLeave(id),
            },
          ]
        : []),
    ];
  };
}

/** The workspace sidebar: the server's name and menu, the jump field, the views, channels and DMs. */
export function WorkspaceSidebarPane(props: { searchShortcut: string }) {
  const { t } = useText();
  const ws = useWorkspace();
  const queue = useDecisionQueue();
  const menu = useWorkspaceMenu();
  /** Star, the reader's sections, and back to the conversation's own group. */
  const sectionItems = (id: string, section: string): WorkspaceMenuItem[] => {
    const prefs = ws.state.sidebar;
    const starred = section === STARRED_SECTION;
    const current = sectionOf(prefs, id);
    const targets = (prefs.sections ?? []).filter((entry) => entry.id !== current).slice(0, MOVE_TARGET_LIMIT);
    return [
      {
        id: "star",
        label: t(starred ? "workspace.sidebar.unstar" : "workspace.sidebar.star"),
        icon: starred ? <StarOff aria-hidden="true" /> : <Star aria-hidden="true" />,
        onSelect: () =>
          ws.updateSidebarPrefs((value) => withConversationIn(value, id, starred ? null : STARRED_SECTION)),
      },
      ...targets.map((entry) => ({
        id: `move-section-${entry.id}`,
        label: t("workspace.sidebar.section.moveTo", { name: entry.name }),
        icon: <FolderInput aria-hidden="true" />,
        onSelect: () => ws.updateSidebarPrefs((value) => withConversationIn(value, id, entry.id)),
      })),
      {
        id: "move-section-new",
        label: t("workspace.sidebar.section.moveToNew"),
        icon: <FolderPlus aria-hidden="true" />,
        onSelect: () => setSectionDialog({ kind: "create", conversationId: id }),
      },
      ...(current && current !== STARRED_SECTION
        ? [
            {
              id: "move-section-home",
              label: t("workspace.sidebar.section.removeFrom", {
                name: prefs.sections?.find((entry) => entry.id === current)?.name ?? "",
              }),
              icon: <Undo2 aria-hidden="true" />,
              onSelect: () => ws.updateSidebarPrefs((value) => withConversationIn(value, id, null)),
            },
          ]
        : []),
    ];
  };
  const conversationMenu = useConversationMenu();
  /** The conversation's actions, with the reader's sections and the keyboard's way to move a row. */
  const rowMenu = (id: string, section: string): WorkspaceMenuItem[] => {
    const agentId = id.startsWith(AGENT_DM_PREFIX) ? id.slice(AGENT_DM_PREFIX.length) : null;
    const channel = agentId ? undefined : ws.summary(id);
    return conversationMenu(id, [
      ...sectionItems(id, section),
      {
        id: "move-up",
        label: t("workspace.sidebar.moveUp"),
        icon: <ArrowUp aria-hidden="true" />,
        onSelect: () => ws.moveSidebarRow(section, id, -1),
      },
      {
        id: "move-down",
        label: t("workspace.sidebar.moveDown"),
        icon: <ArrowDown aria-hidden="true" />,
        onSelect: () => ws.moveSidebarRow(section, id, 1),
      },
      // Only the owner and the admins change spaces. A DM with one agent follows that agent.
      ...(ws.isAdmin() && ws.spaces.available() && (agentId || (channel && !ws.soleAgent(channel)))
        ? [
            {
              id: "move-space",
              label: t("workspace.spaces.moveToSpace"),
              icon: <FolderInput aria-hidden="true" />,
              onSelect: () =>
                ws.openDialog({
                  kind: "space-move",
                  agentIds: agentId ? [agentId] : [],
                  channelIds: agentId ? [] : [id],
                }),
            },
          ]
        : []),
    ]);
  };
  /** Deletes a section at once; its conversations go back to their groups, and Undo puts it back. */
  const deleteSection = (sectionId: string) => {
    const before = ws.state.sidebar.sections ?? [];
    const index = before.findIndex((entry) => entry.id === sectionId);
    const removed = before[index];
    if (!removed) return;
    const options = ws.state.sidebar.groupOptions?.find((entry) => entry.id === sectionId);
    ws.updateSidebarPrefs((value) => withoutSection(value, sectionId));
    actionToast.success(t("workspace.sidebar.section.deleted", { name: removed.name }), {
      action: {
        label: t("common.undo"),
        onClick: () =>
          ws.updateSidebarPrefs((value) => {
            // Its conversations come back to it, unless the reader moved them meanwhile.
            const sections = [...(value.sections ?? [])];
            const ids = removed.ids.filter((conversationId) => !sectionOf(value, conversationId));
            sections.splice(Math.min(index, sections.length), 0, { ...removed, ids });
            const next = { ...value, sections };
            return options ? withSectionOptions(next, sectionId, options) : next;
          }),
      },
    });
  };
  const view = () => {
    // The welcome of a new workspace is no view of the list.
    if (ws.workspaceEmpty() && ws.state.view === null) return undefined;
    const route = ws.route();
    return route.kind === "view" ? route.view : undefined;
  };
  return (
    <div class="ws-spaces-layout">
      <Show when={ws.spaces.available()}>
        <WorkspaceSpaceRail />
      </Show>
      <WorkspaceSidebar
        workspaceName={
          ws.spaces.available()
            ? (ws.spaces.space(ws.spaces.current())?.name ?? ws.env.serverName())
            : ws.env.serverName()
        }
        workspaceMenu={menu()}
        onNewMessage={() => ws.openDialog({ kind: "new-message" })}
        newMessageShortcut={shortcutLabel(["mod"], "N")}
        // A computer with the top bar's search has one search there (and ⌘K for the command bar): the
        // sidebar does not add a second and a third field.
        search={
          ws.env.phone() || !ws.search.supported() ? (
            <>
              <Button variant="ghost" class="ws-jump" onClick={() => ws.openDialog({ kind: "switcher" })}>
                <Search aria-hidden="true" />
                <span class="ws-jump-label">{t("workspace.app.switcher.jump")}</span>
                <kbd class="ws-jump-key">{props.searchShortcut}</kbd>
              </Button>
              <Input
                type="search"
                size="sm"
                class="ws-sidebar-filter"
                value={ws.state.sidebarFilter}
                placeholder={t("workspace.sidebar.filter")}
                aria-label={t("workspace.sidebar.filter")}
                onValueChange={(text: string) => ws.setSidebarFilter(text)}
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.key === "Escape" && ws.state.sidebarFilter) {
                    event.preventDefault();
                    event.stopPropagation();
                    ws.setSidebarFilter("");
                  }
                }}
              />
            </>
          ) : undefined
        }
        filtering={ws.state.sidebarFilter.trim().length > 0}
        collapsedGroups={ws.state.sidebar.collapsed ?? []}
        onCollapsedChange={(group, collapsed) => ws.setGroupCollapsed(group, collapsed)}
        sections={ws.sidebarSections()}
        onReorder={(section, ids) => ws.reorderSidebar(section, ids)}
        onMoveToSection={(conversationId, section, beforeId) =>
          ws.updateSidebarPrefs((value) => withConversationIn(value, conversationId, section, beforeId))
        }
        onSectionOptions={(section, options) =>
          ws.updateSidebarPrefs((value) => withSectionOptions(value, section, options))
        }
        onCreateSection={() => setSectionDialog({ kind: "create" })}
        onRenameSection={(sectionId) => setSectionDialog({ kind: "rename", sectionId })}
        onDeleteSection={deleteSection}
        draftCount={ws.draftCount()}
        rowMenu={rowMenu}
        activeView={view()}
        activeConversationId={ws.activeConversationId()}
        onSelectView={(next) => ws.openView(next)}
        onSelectConversation={(id) => ws.openConversation(id)}
        activityCount={ws.activityCount()}
        // What waits for the reader, from every space: Today lists it with its answers.
        todayCount={queue.here().length}
        threadsUnread={ws.threadsUnread()}
        unreadsUnread={ws.unreads.hasUnread()}
        showLater={ws.later.supported()}
        laterCount={ws.later.count()}
        workingAgentCount={
          ws.fleet
            .agents()
            .filter((agent) => agent.status.state === "working" && ws.spaces.agentInCurrent(agent.member.id)).length
        }
        showSpaceAgents={ws.spaces.available()}
        showStorage={Boolean(ws.env.storageHygiene?.())}
        showSecrets={ws.env.secrets?.() === true && Boolean(ws.channels.port().agent.workspaceSecrets)}
        showWallet={ws.viewAvailable("wallet")}
        showMail={ws.viewAvailable("mail")}
        showReviews={ws.viewAvailable("reviews")}
        showPortfolio={ws.viewAvailable("portfolio")}
        showInsights={ws.viewAvailable("insights")}
        showTrust={ws.viewAvailable("trust")}
        showKnowledge={ws.viewAvailable("knowledge")}
        onOpenApps={ws.env.openApps}
        channels={ws.sidebarChannels()}
        directMessages={ws.sidebarDirectMessages()}
        onAddChannel={() => ws.openDialog({ kind: "browse" })}
        onAddAgent={ws.env.createAgent}
        onAddTeammate={ws.env.inviteTeammates}
        archivedChannels={ws.archivedChannels()}
        showingArchivedChannels={ws.showingArchivedChannels()}
        onToggleArchivedChannels={ws.channels.state.listed ? ws.toggleArchivedChannels : undefined}
        onRestoreChannel={ws.channels.deletionSupported() ? (id) => void ws.restoreChannel(id) : undefined}
        hiddenAgents={ws.hiddenAgents()}
        onSelectHiddenAgent={(agentId) => ws.openAgent(agentId)}
        onRestoreAgent={ws.env.restoreAgent}
      />
      <SidebarSectionDialogs />
    </div>
  );
}

/** Makes a section, with the conversation that asked for one, or renames a section. */
function SidebarSectionDialogs() {
  const ws = useWorkspace();
  const sections = () => ws.state.sidebar.sections ?? [];
  const renamed = () => {
    const current = sectionDialog();
    return current?.kind === "rename" ? sections().find((entry) => entry.id === current.sectionId) : undefined;
  };
  return (
    <SidebarSectionDialog
      open={sectionDialog() !== null}
      initialName={renamed()?.name ?? null}
      takenNames={sections()
        .filter((entry) => entry.id !== renamed()?.id)
        .map((entry) => entry.name)}
      onOpenChange={(open) => {
        if (!open) setSectionDialog(null);
      }}
      onSave={(name) => {
        const current = sectionDialog();
        if (!current) return;
        if (current.kind === "rename") {
          if (isCustomSection(ws.state.sidebar, current.sectionId))
            ws.updateSidebarPrefs((value) => withSectionName(value, current.sectionId, name));
          return;
        }
        const id = newSectionId();
        ws.updateSidebarPrefs((value) => withNewSection(value, id, name, current.conversationId));
      }}
    />
  );
}
