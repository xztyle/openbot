import { LOCAL_SERVER_ID, type ServerSummary } from "@openbot/contracts/ipc";
import { BROWSER_PROFILES_CAPABILITY } from "@openbot/contracts/team-protocol/browser-profiles-v1";
import {
  EVENT_CHECK_API_CAPABILITY,
  EVENT_CHECK_DELIVERY_CAPABILITY,
} from "@openbot/contracts/team-protocol/event-check-api-v1";
import { EVENT_CHECKS_CAPABILITY } from "@openbot/contracts/team-protocol/event-checks-v1";
import { FORK_HOST_CAPABILITY } from "@openbot/contracts/team-protocol/fork-host-v1";
import { classifyFailure } from "@openbot/telemetry";
import { SETTINGS_PANEL_DEFAULT, SETTINGS_PANEL_MAX } from "@openbot/ui/components/SettingsPanel";
import type { AgentMessage } from "@openbot/ui/data";
import { BROWSER_NEW_TAB_URL } from "@openbot/ui/features/browser/browser-suggestions";
import { AgentTaskList, AgentTaskPanel } from "@openbot/ui/features/conversation/AgentTasks";
import { SidePanelHeader, SidePanelLauncher, type SidePanelPane } from "@openbot/ui/features/conversation/SidePanel";
import { SideQuestionPanel } from "@openbot/ui/features/conversation/SideQuestionPanel";
import { SubagentPanel } from "@openbot/ui/features/conversation/Subagents";
import { VoicePanel } from "@openbot/ui/features/conversation/VoicePanel";
import { McpSignInRelayDialog } from "@openbot/ui/features/settings/McpSignInPage";
import { useText } from "@openbot/ui/text";
import { actionToast } from "../../action-toast";
import { toAgentMessages } from "../../app-message-projection";
import { agentTemplatesPort } from "../agent-templates/agent-templates-port";
import { createPublishAgent } from "../agent-templates/PublishAgent";
import { desktopBrowserProfileCalls } from "../browser/browser-profiles-port";
import { type EfficiencyCalls, hostEfficiencyCalls } from "../efficiency/efficiency-port";
import type { AgentFilesOptions } from "../files/AgentFilesSettings";
import { canManageStorage, serverHasStorage } from "../files/storage-usage";
import { desktopForkRequest, serverHasForkOwnerRoutes } from "../servers/desktop-fork-request";
import { useRemoteChatContent } from "../servers/remote-chat-content";
import { serverCanAdminister, serverSupportsCapability } from "../servers/server-capabilities";
import type { AgentChannelDefaultsApi } from "./AgentChannelDefaults";
import { htmlAttachmentPageHtml, htmlAttachmentPageUrl } from "./chat-visual-url";
import { useConversationController } from "./conversation-controller-context";
import { conversationRuntime } from "./conversation-runtime";
import { useConversationViewScope } from "./conversation-scope";
import { agentSkillsMode } from "./installed-skills-source";
import { desktopChatEventRoutinesApi } from "./routine-webhooks-api";

const BROWSER_PANEL_DEFAULT_RATIO = 0.5;
const BROWSER_PANEL_MIN = 220;
const BROWSER_PANEL_MAX = 1600;
const CONVERSATION_PANEL_MIN = 96;
const loadAgentSettingsPanel = () => import("./AgentSettingsPanel");

import { Portal } from "@solidjs/web";
import { createEffect, createMemo, createProjection, For, Loading, lazy, onSettled, Show, untrack } from "solid-js";
import { usePlatform } from "../../platform";
import { hostMediaAllowanceCalls, type MediaAllowanceCalls } from "../media/media-allowance-port";
import { hostUntrustedCalls, type UntrustedCalls } from "../untrusted/untrusted-port";
import { conversationPort } from "./conversation-port";

/** The voice conversation with the agent that is open when the pane opens. */
function VoiceConversationPane() {
  const { props, startVoiceConversation, closeSidePanelPane } = useConversationViewScope();
  const agentId = untrack(() => props.agent?.id);
  if (!agentId) return null;
  const conversation = startVoiceConversation(agentId);
  return (
    <Show when={props.agent}>
      {(agent) => (
        <VoicePanel
          agent={agent()}
          phase={conversation.phase()}
          muted={conversation.muted()}
          heard={conversation.heard()}
          said={conversation.said()}
          levels={conversation.levels()}
          error={conversation.error()}
          onToggleMute={conversation.toggleMute}
          onInterrupt={conversation.interrupt}
          onEnd={() => closeSidePanelPane("voice")}
        />
      )}
    </Show>
  );
}

/** @internal Stable HMR boundary for conversation panels. */
export function ConversationPanels(panelProps: { onOpenUsage?: ((trigger: HTMLButtonElement) => void) | undefined }) {
  const controller = useConversationController();
  const {
    agentReady,
    activateBrowserTab,
    activeBrowserTab,
    agentActivity,
    browserSidebarOpen,
    browserExpandedOpen,
    browserWindowShown,
    hideBrowserPanel,
    browserTabs,
    closeSidebarFilePreview,
    closeBrowserTab,
    downloadSidebarFile,
    revealSidebarFile,
    conversationPanelElement,
    filePreviewOpen,
    filesOpen,
    openBrowserAddress,
    openExternalMessageUrl,
    openRoutineRunMessage,
    openSharedFile,
    previewAttachment,
    openSidebarFileExternally,
    openWorkspaceFolder,
    openWorkspaceFolderEntry,
    previewQuoteId,
    previewWorkspaceAgentId,
    sidebarFileBack,
    openSidebarFileBack,
    props,
    setActiveRightPanel,
    setBrowserPanelWidth,
    setSettingsPanelWidth,
    handleRoutineSettingsRequest,
    sidebarFilePreview,
    settingsOpen,
    skillSettingsRequest,
    routineSettingsRequest,
    settingsModel,
    settingsProvider,
    settingsReasoning,
    updateRuntimeSettings,
    messageLinkRelay,
    openMessageLinkRelay,
    pasteMessageLinkRelay,
    cancelMessageLinkRelay,
    attachmentAction,
    taskPanelOpen,
    taskPanelTaskId,
    taskListOpen,
    openTaskPanel,
    showTaskList,
    activeRightPanel,
    sidePanel,
    sidePanelOpen,
    setSidePanelMaximized,
    openSidePanelPane,
    toggleSidePanel,
    closeSidePanelPane,
    sideQuestion,
    setSideQuestionDraft,
    askSideQuestion,
    voiceConversationAvailable,
    panelSubagentId,
    channel,
  } = useConversationViewScope();
  const { t, errorMessage } = useText();
  const platform = usePlatform();
  const remoteChatContent = useRemoteChatContent();
  const publishAgent = createPublishAgent(
    (url) => void conversationRuntime(props).openUrl(url),
    () => props.runtime?.admin?.agentTemplates ?? agentTemplatesPort().agentTemplates,
  );
  // This computer reads the skills of its own agents from the workspace. A joined host publishes its
  // own agents, for an owner or admin, when it serves `agent-publish-v1`.
  // A remote agent's host resolves its settings, so the account defaults of this computer do not apply.
  const localAgentDefaults = () => (props.server?.kind === "local" ? props.agentDefaults : undefined);
  const canPublish = () =>
    props.runtime
      ? props.runtime.admin !== undefined && serverCanAdminister(props.server, "agent-publish-v1")
      : props.server?.kind === "local";
  // The web client asks the host directly; desktop goes through main for this computer and for a joined server.
  // The calls follow the server id, so a new summary of the same server keeps the loaded profiles.
  const browserProfileServerId = createMemo(() =>
    props.server && serverSupportsCapability(props.server, BROWSER_PROFILES_CAPABILITY) ? props.server.id : undefined,
  );
  const browserProfileCalls = createMemo(() => {
    if (props.runtime) return props.runtime.browserProfiles;
    const serverId = browserProfileServerId();
    return serverId === undefined ? undefined : desktopBrowserProfileCalls(serverId);
  });
  /** The workspace settings of the server that runs the agent, for an owner or admin of a fork host. */
  const channelDefaults = createMemo((): AgentChannelDefaultsApi | undefined => {
    const server = props.server;
    if (!serverCanAdminister(server, FORK_HOST_CAPABILITY)) return undefined;
    if (props.runtime) return props.runtime.admin?.workspaceSettings;
    const serverId = server.id;
    return {
      read: () => window.openbot.hostAdmin.getWorkspaceSettings(serverId),
      write: (settings) => window.openbot.hostAdmin.setWorkspaceSettings(settings, serverId),
    };
  });
  /**
   * The sleep and review calls of the host. The web client asks the host; desktop sends them through
   * main to a joined fork host, and shows the policy only for this computer's own host.
   */
  const efficiency = createMemo((): EfficiencyCalls | undefined => {
    if (!serverCanAdminister(props.server, FORK_HOST_CAPABILITY)) return undefined;
    if (props.runtime) return props.runtime.admin?.efficiency;
    const server = props.server;
    if (!serverHasForkOwnerRoutes(server)) return undefined;
    const serverId = server.id;
    return hostEfficiencyCalls(() => desktopForkRequest(() => serverId));
  });
  /**
   * The trust settings calls of the host: the web client's own, or main's fork route to a joined
   * server, over the same calls (`hostUntrustedCalls`). Owners and admins see the section; only the
   * owner changes it.
   */
  const trust = createMemo((): { calls: UntrustedCalls; owner: boolean } | undefined => {
    if (!serverCanAdminister(props.server, FORK_HOST_CAPABILITY)) return undefined;
    const owner = props.server.kind === "local" || props.server.role === "owner";
    if (props.runtime) {
      const calls = props.runtime.admin?.untrusted;
      return calls ? { calls, owner } : undefined;
    }
    const server = props.server;
    if (!serverHasForkOwnerRoutes(server)) return undefined;
    const serverId = server.id;
    return { calls: hostUntrustedCalls(() => desktopForkRequest(() => serverId)), owner };
  });
  /** The media allowance calls of the host, over the same request as the trust settings. */
  const media = createMemo((): { calls: MediaAllowanceCalls; owner: boolean } | undefined => {
    if (!serverCanAdminister(props.server, FORK_HOST_CAPABILITY)) return undefined;
    const owner = props.server.kind === "local" || props.server.role === "owner";
    if (props.runtime) {
      const calls = props.runtime.admin?.mediaAllowance;
      return calls ? { calls, owner } : undefined;
    }
    const server = props.server;
    if (!serverHasForkOwnerRoutes(server)) return undefined;
    const serverId = server.id;
    return { calls: hostMediaAllowanceCalls(() => desktopForkRequest(() => serverId)), owner };
  });
  let browserPreviewTrigger: HTMLButtonElement | undefined;
  const localTerminal = () =>
    props.agent && !channel && props.server?.kind === "local" && !props.runtime && !platform.chatWindow
      ? conversationRuntime(props).terminal
      : undefined;
  const terminalAvailable = () => localTerminal() !== undefined;
  /** The panes this chat can open. The web client has no Files or Terminal pane, and a chat without a thread has no files. */
  const sidePanelPanes = createMemo((): SidePanelPane[] => [
    // A channel turn's takeover still shows as a card; the pane belongs to one agent's browser.
    ...(props.browserEnabled !== false && !channel ? (["browser"] as const) : []),
    ...(!props.runtime && props.agent?.threadId && serverHasStorage(props.server) ? (["files"] as const) : []),
    ...(props.tasks ? (["tasks"] as const) : []),
    ...(terminalAvailable() ? (["terminal"] as const) : []),
    ...(props.agent || channel ? (["settings"] as const) : []),
    ...(props.agent && voiceConversationAvailable() ? (["voice"] as const) : []),
  ]);
  /** The subagent in the Subagent pane, from the newest turn that has it. */
  const panelSubagent = createMemo(() => {
    const subagentId = panelSubagentId();
    if (!subagentId) return undefined;
    for (let index = props.messages.length - 1; index >= 0; index -= 1) {
      const found = props.messages[index]?.subagents?.find((subagent) => subagent.id === subagentId);
      if (found) return found;
    }
    return undefined;
  });
  const panelTask = createMemo(() => {
    const taskId = taskPanelTaskId();
    return taskId ? (props.tasks?.snapshot?.tasks.find((task) => task.id === taskId) ?? null) : null;
  });
  const panelApproval = () => {
    const task = panelTask();
    return task ? props.tasks?.approval(task) : undefined;
  };
  /** Reconciled by id, so a stream chunk redraws only the message that changed. */
  const panelTaskMessages = createProjection<AgentMessage[]>(
    () => {
      const taskId = taskPanelTaskId();
      const conversation = taskId ? props.tasks?.conversation(taskId) : undefined;
      return conversation ? toAgentMessages(conversation.messages, props.agent?.id) : [];
    },
    [],
    { key: "id" },
  );
  /** A message in a task steers or continues it. In a new task, the first message starts it. */
  async function sendToTaskPanel(text: string): Promise<boolean> {
    const tasks = props.tasks;
    if (!tasks) return false;
    const task = panelTask();
    if (task) return tasks.onSend(task.id, text);
    const created = await tasks.onStart(text);
    if (!created) return false;
    if (taskPanelOpen() && taskPanelTaskId() === null) openTaskPanel(created.id);
    return true;
  }
  const settingsMaxWidth = () =>
    Math.min(
      SETTINGS_PANEL_MAX,
      Math.max(
        SETTINGS_PANEL_DEFAULT,
        (conversationPanelElement()?.clientWidth || window.innerWidth) - CONVERSATION_PANEL_MIN,
      ),
    );
  // A named function, not a ternary in the prop: the compiler wraps a ternary prop in a memo, and
  // the tabs read the value in an effect callback, where a new memo halts the reactive system. The
  // Delete key on the last tab did that, and no control of the chat worked after it.
  const selectedSidePanelPane = () => (activeRightPanel() === "side-panel" ? null : sidePanel().selected);
  /** Agent settings > Files. */
  const agentFiles = (server: ServerSummary | undefined, agentId: string): AgentFilesOptions | undefined => {
    // The web client shows host files in Server settings > Storage; its agent settings have no Files.
    if (props.runtime || !serverHasStorage(server)) return undefined;
    return {
      serverId: server.id,
      canManage: canManageStorage(server),
      onOpenWorkspace:
        server.kind === "local"
          ? () =>
              void conversationPort()
                .storage.openLocation({ agentId })
                .catch((error) =>
                  actionToast.error(t("conversation.panels.openWorkspaceFailed"), {
                    ...{
                      description: errorMessage(error, t("conversation.panels.tryAgain")),
                    },
                    report: { operation: "turn", source: "action", cause_code: classifyFailure(error) },
                  }),
                )
          : undefined,
      onPreviewFile: (file) => void previewAttachment(file),
      onShowMessage: (messageId) => openRoutineRunMessage(messageId),
      // The agent's chat is behind the settings, so closing them opens it.
      onOpenConversation: () => setActiveRightPanel("none"),
    };
  };
  createEffect(
    () => ({ expanded: browserExpandedOpen(), suspended: props.globalOverlayOpen || props.remoteDesktopVisible }),
    ({ expanded, suspended }) => {
      if (!expanded || suspended) return;
      const frame = conversationPanelElement()?.closest<HTMLElement>(".app-frame");
      if (!frame) return;
      const wasInert = frame.inert;
      frame.inert = true;
      return () => {
        frame.inert = wasInert;
      };
    },
  );
  createEffect(browserSidebarOpen, (open, previous) => {
    if (open && previous === false) onSettled(() => browserPreviewTrigger?.focus());
  });
  return (
    <>
      <Show when={sidePanelOpen()}>
        <SidePanelHeader
          panes={sidePanel().panes}
          selected={selectedSidePanelPane()}
          available={sidePanelPanes()}
          maximized={sidePanel().maximized}
          settingsLabel={channel ? t("channel.settings.title") : undefined}
          onSelect={openSidePanelPane}
          onClose={closeSidePanelPane}
          onToggleMaximized={() => setSidePanelMaximized(!sidePanel().maximized)}
          onCollapse={toggleSidePanel}
        />
      </Show>

      <Show when={activeRightPanel() === "side-panel"}>
        <aside class="browser-panel side-panel-empty" aria-label={t("conversation.sidePanel.label")}>
          <SidePanelLauncher
            available={sidePanelPanes()}
            settingsLabel={channel ? t("channel.settings.title") : undefined}
            onOpen={openSidePanelPane}
          />
        </aside>
      </Show>

      <Show when={filePreviewOpen() && sidebarFilePreview()}>
        {(file) => {
          const attached = () => {
            const source = file().source;
            return source.kind === "attachment" ? source.attachment : null;
          };
          return (
            <Loading>
              <FilePreviewPanel
                allowExternalOpen={!props.runtime}
                preview={file().preview}
                directory={file().directory ?? null}
                agents={props.agents}
                defaultWidth={() =>
                  (conversationPanelElement()?.clientWidth || window.innerWidth) * BROWSER_PANEL_DEFAULT_RATIO
                }
                maxWidth={() =>
                  Math.min(
                    BROWSER_PANEL_MAX,
                    Math.max(
                      BROWSER_PANEL_MIN,
                      (conversationPanelElement()?.clientWidth || window.innerWidth) - CONVERSATION_PANEL_MIN,
                    ),
                  )
                }
                onWidthChange={setBrowserPanelWidth}
                onOpenLink={(url) => void openExternalMessageUrl(url)}
                onOpenSharedFile={openSharedFile}
                onOpenWorkspaceFile={previewWorkspaceAgentId() ? openWorkspaceFolderEntry : undefined}
                onOpenWorkspaceFolder={openWorkspaceFolder}
                onBack={sidebarFileBack() === null ? undefined : openSidebarFileBack}
                sourceUrl={attached()?.previewUrl ?? null}
                pageUrl={htmlAttachmentPageUrl(attached()) ?? file().preview?.pageUrl}
                pageHtml={props.runtime?.visualPage ? htmlAttachmentPageHtml(attached(), file().preview) : undefined}
                selectionQuoteId={previewQuoteId()}
                onOpenExternally={openSidebarFileExternally}
                onDownload={downloadSidebarFile}
                /* A browser cannot show a file in the file manager. */
                onReveal={props.runtime ? undefined : revealSidebarFile}
                onClose={closeSidebarFilePreview}
                remoteContent={remoteChatContent.enabled(props.server?.id ?? LOCAL_SERVER_ID)}
              />
            </Loading>
          );
        }}
      </Show>

      <Show when={filesOpen() && !props.runtime && serverHasStorage(props.server) && props.server}>
        {(server) => (
          <Show when={props.agent?.threadId}>
            {(threadId) => (
              <Loading>
                <ChatFilesPanel
                  serverId={server().id}
                  conversationId={threadId()}
                  conversationTitle={props.agent?.name ?? "this chat"}
                  canManage={canManageStorage(server())}
                  onClose={() => closeSidePanelPane("files")}
                  onPreviewFile={(file) => void previewAttachment(file)}
                  onShowMessage={(messageId) => void props.onOpenSearchMessage?.(messageId)}
                />
              </Loading>
            )}
          </Show>
        )}
      </Show>

      <Show when={taskListOpen() && props.tasks}>
        {(tasks) => (
          <AgentTaskList
            tasks={tasks().snapshot?.tasks ?? []}
            onNew={() => openTaskPanel(null)}
            onOpen={openTaskPanel}
            onClosePanel={() => closeSidePanelPane("tasks")}
            waitsForApproval={(task) => props.tasks?.approval(task) !== undefined}
          />
        )}
      </Show>

      <Show when={taskPanelOpen() && !taskListOpen() && props.tasks && props.agent}>
        {(agent) => (
          <AgentTaskPanel
            task={panelTask()}
            limit={props.tasks?.snapshot?.limit ?? 1}
            agent={agent()}
            agents={props.agents}
            messages={panelTaskMessages}
            onSend={sendToTaskPanel}
            onStop={() => {
              const task = panelTask();
              if (task) props.tasks?.onStop(task.id);
            }}
            onCloseTask={() => {
              const task = panelTask();
              if (task) props.tasks?.onClose(task.id);
            }}
            onReopen={() => {
              const task = panelTask();
              if (task) props.tasks?.onReopen(task.id);
            }}
            onClosePanel={() => closeSidePanelPane("tasks")}
            onBack={showTaskList}
            onOpenLink={(url) => void openExternalMessageUrl(url)}
            onPreview={(attachment) => void previewAttachment(attachment)}
            onAttachmentAction={attachmentAction}
            approval={panelApproval()}
            onRespondApproval={async (decision) => {
              const approval = panelApproval();
              return approval && props.tasks ? props.tasks.onRespondApproval(approval, decision) : false;
            }}
          />
        )}
      </Show>

      <Show when={activeRightPanel() === "question" && props.agent}>
        {(agent) => (
          <SideQuestionPanel
            agent={agent()}
            agents={props.agents}
            exchanges={sideQuestion().exchanges}
            error={sideQuestion().error}
            draft={sideQuestion().draft}
            focusRequest={sideQuestion().focusRequest}
            onDraftChange={setSideQuestionDraft}
            onAsk={askSideQuestion}
            onClosePanel={() => closeSidePanelPane("question")}
            onOpenLink={(url) => void openExternalMessageUrl(url)}
            remoteContent={remoteChatContent.enabled(props.server?.id ?? LOCAL_SERVER_ID)}
          />
        )}
      </Show>

      {/* Keyed, so another agent or server gets its own conversation; closing the pane ends it. */}
      <Show
        when={
          activeRightPanel() === "voice" &&
          voiceConversationAvailable() &&
          props.agent &&
          `${props.server?.id ?? "local"}:${props.agent.id}`
        }
        keyed
      >
        <VoiceConversationPane />
      </Show>

      <Show when={activeRightPanel() === "subagent"}>
        <SubagentPanel
          subagent={panelSubagent()}
          agentName={props.agent?.name ?? ""}
          onClosePanel={() => closeSidePanelPane("subagent")}
        />
      </Show>

      <Show when={activeRightPanel() === "terminal"}>
        <For each={terminalAvailable() && props.agent?.id ? [props.agent.id] : []}>
          {(agentId) => {
            const port = localTerminal();
            if (!port) return null;
            return (
              <Loading>
                <AgentTerminalPane
                  agentId={agentId}
                  terminal={port}
                  onClosePanel={() => closeSidePanelPane("terminal")}
                />
              </Loading>
            );
          }}
        </For>
      </Show>

      <Show when={browserSidebarOpen() || browserExpandedOpen()}>
        <BrowserPreviewSidebar
          tabs={browserTabs()}
          hidden={browserExpandedOpen()}
          suspended={props.browserVisibilitySuspended || props.globalOverlayOpen || props.remoteDesktopVisible}
          contextKey={`${props.server?.id ?? "local"}:${props.agent?.id ?? ""}`}
          defaultWidth={() => 320}
          maxWidth={() =>
            Math.min(
              BROWSER_PANEL_MAX,
              Math.max(
                BROWSER_PANEL_MIN,
                (conversationPanelElement()?.clientWidth || window.innerWidth) - CONVERSATION_PANEL_MIN,
              ),
            )
          }
          onWidthChange={setBrowserPanelWidth}
          capturePreview={props.runtime?.browser.capturePreview}
          onOpenTab={(tabId, trigger) => {
            browserPreviewTrigger = trigger;
            if (activeBrowserTab()?.id !== tabId) activateBrowserTab(tabId);
            setActiveRightPanel("browser-expanded");
          }}
          onCloseTab={(tabId) => void closeBrowserTab(tabId)}
          onNewTab={() => void openBrowserAddress(BROWSER_NEW_TAB_URL, true)}
          onCollapse={hideBrowserPanel}
        />
      </Show>

      <Show when={browserSidebarOpen() || browserExpandedOpen()}>
        <Portal>
          <div class="ui-dialog-overlay browser-expanded-backdrop" hidden={!browserExpandedOpen()} aria-hidden="true" />
          <BrowserFullViewAdapter />
        </Portal>
      </Show>

      <Show when={browserWindowShown()}>
        <Loading>
          <BrowserWindowBridge />
        </Loading>
      </Show>

      {channel ? (
        <Show when={settingsOpen()}>
          <channel.SettingsPane
            maxWidth={settingsMaxWidth}
            onWidthChange={setSettingsPanelWidth}
            onClose={() => closeSidePanelPane("settings")}
          />
        </Show>
      ) : null}
      <Show when={settingsOpen() && props.agent}>
        {(agent) => (
          <Loading>
            <AgentSettingsPanel
              remoteClient={Boolean(props.runtime)}
              localHost={props.server?.kind === "local"}
              sessionSettingsEditable={serverCanAdminister(props.server, "agent-session-settings-v1")}
              adminCalls={props.runtime?.admin}
              skillsMarketplaceOpen={props.skillsMarketplaceOpen}
              workspaceCovered={props.workspaceCovered}
              onAddFromMarketplace={
                serverCanAdminister(props.server, "skills-admin-v1") ? props.onOpenMarketplace : undefined
              }
              skillsMode={agentSkillsMode(props.server, props.runtime)}
              skillsServerId={props.server?.id}
              previewWorkspaceFile={(path) =>
                conversationRuntime(props).agent.previewWorkspaceFile({ agentId: agent().id, path })
              }
              tablesVisible={
                (!props.runtime || props.runtime.admin !== undefined) &&
                serverCanAdminister(props.server, "shared-tables-v1")
              }
              autoApprove={props.agentAutoApproves}
              onUpdatePermissions={props.onUpdateAgentPermissions}
              computerUseEditable={props.server?.kind === "local"}
              automationEditable={
                props.server?.kind === "local" ||
                (serverCanAdminister(props.server, "agent-host-settings-v1") && agent().allowAutomation !== undefined)
              }
              busyMessageModeEditable={props.server?.kind === "local"}
              backgroundEditable={serverSupportsCapability(props.server, "fork-host-v1")}
              newChatEditable={props.server?.kind === "local"}
              quickAcknowledgementEditable={props.server?.kind === "local"}
              taskLimitEditable={props.server?.kind === "local" || props.remoteTaskLimitLoaded === true}
              backupModelsEditable={props.server?.kind === "local" || props.remoteBackupModelsLoaded === true}
              usageLimited={props.usageLimited}
              defaultBusyMessageMode={props.defaultBusyMessageMode}
              agentDefaults={localAgentDefaults()}
              memoryLimit={props.server?.kind === "local" ? props.agentMemoryLimit : undefined}
              agents={props.agents}
              onStartNewChat={props.onClearAgentContext}
              onCreateSkill={
                serverCanAdminister(props.server, "skills-admin-v1") &&
                agentReady() &&
                !controller.submitting() &&
                controller.voicePhase() === "idle" &&
                !controller.editingDeliveryId()
                  ? () => {
                      if (!props.agent || !props.server) return;
                      controller.startSkillCreation({ serverId: props.server.id, agentId: props.agent.id });
                      setActiveRightPanel("none");
                    }
                  : undefined
              }
              onOpenUrl={openExternalMessageUrl}
              onTrySkill={
                serverCanAdminister(props.server, "skills-admin-v1") &&
                agentReady() &&
                !controller.submitting() &&
                controller.voicePhase() === "idle" &&
                !controller.editingDeliveryId()
                  ? (skill) => {
                      if (!props.agent || !props.server) return;
                      controller.appendSkillExample({ serverId: props.server.id, agentId: props.agent.id }, skill);
                      setActiveRightPanel("none");
                    }
                  : undefined
              }
              onOpenUsage={panelProps.onOpenUsage}
              onPublish={canPublish() ? () => publishAgent.open(agent().id) : undefined}
              agent={agent()}
              runtimeSettings={{
                provider: settingsProvider(),
                model: settingsModel(),
                reasoningEffort: settingsReasoning(),
              }}
              agentStatus={props.agentStatus}
              providerRuntimeStatuses={props.providerRuntimeStatuses}
              customProviders={props.customProviders}
              customAgents={props.customAgents}
              onDownloadProvider={props.onDownloadProvider}
              onCancelProviderDownload={props.onCancelProviderDownload}
              onConnectProvider={props.onConnectProvider}
              canConnectProvider={props.canConnectProvider}
              onManageProviders={props.onManageProviders}
              browserProfileCalls={
                serverCanAdminister(props.server, BROWSER_PROFILES_CAPABILITY) ? browserProfileCalls() : undefined
              }
              onManageBrowserProfiles={props.onManageBrowserProfiles}
              modelOptions={props.modelOptions}
              working={agentActivity() === "Working"}
              maxWidth={settingsMaxWidth}
              onClose={() => closeSidePanelPane("settings")}
              onWidthChange={setSettingsPanelWidth}
              onUpdateAgent={props.onUpdateAgent}
              onUpdateRuntimeSettings={updateRuntimeSettings}
              onSetAgentAvatar={props.onSetAgentAvatar}
              skillSelectionRequest={skillSettingsRequest()?.agentId === agent().id ? skillSettingsRequest() : null}
              pageRequest={props.settingsRequest?.agentId === agent().id ? props.settingsRequest : null}
              routineSelectionRequest={
                routineSettingsRequest()?.agentId === agent().id ? routineSettingsRequest() : null
              }
              onRoutineSelectionRequestHandled={handleRoutineSettingsRequest}
              onOpenRoutineRun={props.onOpenSearchMessage ? openRoutineRunMessage : undefined}
              files={agentFiles(props.server, agent().id)}
              apiEventChecksAvailable={
                Boolean(props.runtime?.admin?.eventChecks?.environment) ||
                serverCanAdminister(props.server, EVENT_CHECK_API_CAPABILITY)
              }
              eventCheckDeliveryAvailable={serverCanAdminister(props.server, EVENT_CHECK_DELIVERY_CAPABILITY)}
              eventChecksAvailable={
                Boolean(props.runtime?.admin?.eventChecks) || serverCanAdminister(props.server, EVENT_CHECKS_CAPABILITY)
              }
              eventRoutines={desktopChatEventRoutinesApi(props.server, props.runtime)}
              routines={props.runtime?.routines}
              channelDefaults={channelDefaults()}
              efficiency={efficiency()}
              trust={trust()}
              media={media()}
            />
          </Loading>
        )}
      </Show>

      {publishAgent.dialog()}
      {/* A sign-in link of the host's agent, when this computer cannot take its callback: the user pastes
          the address that the browser shows. */}
      <Show when={messageLinkRelay()} keyed>
        {(relay) => (
          <McpSignInRelayDialog
            name={relay.page.authorizeHost}
            hostName={props.server?.name ?? ""}
            page={relay.page}
            onOpen={openMessageLinkRelay}
            onPaste={pasteMessageLinkRelay}
            onCancel={cancelMessageLinkRelay}
          />
        )}
      </Show>
    </>
  );
}

const AgentSettingsPanel = lazy(loadAgentSettingsPanel);
const BrowserFullViewAdapter = lazy(() => import("./BrowserFullViewAdapter"));
const BrowserWindowBridge = lazy(() => import("./BrowserWindowBridge"));
const FilePreviewPanel = lazy(() => import("./FilePreviewPanel"));
const ChatFilesPanel = lazy(() => import("../files/ChatFilesPanel"));
const AgentTerminalPane = lazy(() => import("../terminal/AgentTerminalPane"));

const BrowserPreviewSidebar = lazy(() => import("./BrowserPreviewSidebar"));
