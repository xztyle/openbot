/**
 * The service events the main process relays to the renderer. They live here rather than in
 * the entry point because every one of them is the same three lines around a different channel, and
 * because they are the part of the entry point most likely to be edited by two agents at once.
 *
 * Every dependency is a **function**, never a nullable value. These are built at module scope, before
 * `app.whenReady()` has constructed anything, so `getHostService()` and `hostService` behave
 * differently at run time - and `() => HostService | null` and `HostService | null` both type-check
 * at every call site, so `tsc` cannot tell you which one you passed. A function-typed field makes
 * the wrong one an error. Each of them now reads one `ApplicationServices` handle rather than its
 * own module-scope `let`.
 *
 * `showMainWindow` is injected rather than imported so that this module stays reachable from a test
 * without pulling in `main-window.ts` and, through it, the whole window and menu surface.
 */

import { hostname } from "node:os";
import {
  type AgentEvent,
  type AgentInputEscalation,
  type BrowserDisplayState,
  type ChannelSummary,
  decodeChannelSummaries,
  decodeWorkspaceSidebar,
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
  latestTurnAnswer,
  type NotificationRules,
  type ServerNotificationLevel,
  type SpeechModelStatus,
  type VoiceModelStatus,
  type VoiceStreamTranscript,
  type WorkspaceNotifyLevel,
  type WorkspaceSidebarPrefs,
  workspaceNotifyLevel,
} from "@openbot/contracts/ipc";
import { OWNER_MESSAGE_ITEM_TYPE } from "@openbot/contracts/owner-conversation";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { TEAM_CHANNEL_ATTENTION_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import type { MachineAlertEvent } from "@openbot/contracts/team-protocol/machine-resources-v1";
import { NOTIFICATION_RULES_CAPABILITY } from "@openbot/contracts/team-protocol/notification-rules-v1";
import {
  WORKSPACE_SIDEBAR_CAPABILITY,
  WORKSPACE_SIDEBAR_ROUTES,
} from "@openbot/contracts/team-protocol/workspace-sidebar-v1";
import type { AppFormat, AppTranslate } from "@openbot/i18n";
import { redactText } from "@openbot/logging";
import {
  type AgentNotificationChannel,
  agentEventCanNotify,
  agentEventRequestThread,
  inputEscalationDelegator,
  notificationForAgentEvent,
  notificationForUsageLimit,
  notificationRequestKey,
} from "@openbot/team-client/agent-notifications";
import {
  channelForThread,
  channelReplyNotifications,
  newChannelReplies,
  recordSettledChannelReplies,
} from "@openbot/team-client/channel-notifications";
import { notificationRulesAllow } from "@openbot/team-client/notification-rules";
import { BrowserWindow, Notification } from "electron";
import { isNoUpdateAnswer } from "../backend/agent/routine-quiet-runs";
import type { AgentService } from "../backend/agent-service";
import { runCauseEffect } from "../backend/effect-boundary";
import type { WorkflowNotice } from "../backend/workflows/workflows";
import type { HostAnalytics } from "./analytics";
import {
  closeRetainedNotification,
  desktopRulesAgentEventLevel,
  desktopShowsAgentEvent,
  RETAINED_NOTIFICATION_LIMIT,
  showRetainedNotification,
} from "./desktop-notifications";
import type { HostService } from "./host-service";
import { withLocalHostSummary } from "./ipc/team-handlers";
import { decodeAgentSummaries } from "./remote-agent-decoding";
import type { RemoteServerManager } from "./remote-server-manager";
import { sendToRenderer } from "./renderer-ipc";
import type { WorkspaceSidebarStore } from "./workspace-sidebar-store";

export interface RendererForwarderDependencies {
  getMainWindow: () => BrowserWindow | null;
  /** Each chat window shows a live chat, so it gets the chat, server and provider events too. */
  getChatWindows: () => BrowserWindow[];
  getAgentService: () => Pick<AgentService, "listAgents" | "listHiddenAgents"> | null;
  getHostService: () => HostService | null;
  getHostAnalytics: () => HostAnalytics | null;
  getRemoteServerManager: () => Pick<
    RemoteServerManager,
    | "list"
    | "request"
    | "readAgentConversationPage"
    | "knownNotificationRules"
    | "notificationRules"
    | "supportsCapability"
  > | null;
  ownNotificationRules?: () => NotificationRules | null;
  showMainWindow: (window: BrowserWindow) => void;
  /** The language every desktop notification is written in, read at the moment one is raised. */
  getTranslate: () => AppTranslate;
  /** The dates and numbers of a desktop notification, in the same language. */
  getFormat: () => AppFormat;
  /** The Settings switch for every desktop notification, read at the moment one is raised. */
  desktopNotificationsEnabled: () => boolean;
  /** The Settings switch that lets a notification show the agent's words. */
  notificationPreviewEnabled: () => boolean;
  /** The workspace sidebars of this host's members, for the level of each conversation's bell. */
  getWorkspaceSidebar?: () => Pick<WorkspaceSidebarStore, "get"> | null;
}

/** The newest messages that a finished turn's answer is looked for in. */
const ANSWER_LOOKUP_LIMIT = 20;
/** The longest workflow text a notification shows. */
const WORKFLOW_NOTICE_LENGTH = 200;

/**
 * Returns the forwarders as an object so the entry point can destructure it and keep every
 * `service.on("event", forwardX)` registration exactly as it was.
 */
export function createRendererForwarders({
  getMainWindow,
  getChatWindows,
  getAgentService,
  getHostService,
  getHostAnalytics,
  getRemoteServerManager,
  showMainWindow,
  getTranslate,
  getFormat,
  desktopNotificationsEnabled,
  notificationPreviewEnabled,
  getWorkspaceSidebar,
  ownNotificationRules,
}: RendererForwarderDependencies) {
  // The user looks at the app when the main window or one of its chat windows has focus.
  /** The main window and each chat window (#2964). A chat window does not outlive the main window. */
  function appWindows(): BrowserWindow[] {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return [];
    return [window, ...getChatWindows()];
  }

  function appFocused(window: BrowserWindow): boolean {
    return window.isFocused() || getChatWindows().some((chatWindow) => chatWindow.isFocused());
  }

  /** The last escalation list of each server. It comes before the request event, so a request finds its delegator. */
  const inputEscalations = new Map<string, AgentInputEscalation[]>();

  function forwardAgentEvent(serverId: string, event: AgentEvent, bufferedLive = false): void {
    // The DMs of other people on this host stay with them, as the Team API keeps them.
    if (
      serverId === LOCAL_SERVER_ID &&
      (event.type === "channel-message" ||
        event.type === "channel-message-removed" ||
        event.type === "channel-typing") &&
      !getHostService()?.channelVisibleToHostUser(event.channelId)
    )
      return;
    // The sidebar of another member of this host is not this computer's.
    if (
      serverId === LOCAL_SERVER_ID &&
      (event.type === "workspace-sidebar-changed" ||
        event.type === "workspace-read-state-changed" ||
        event.type === "workspace-saved-changed") &&
      event.memberId !== getHostService()?.channelActor().id
    )
      return;
    if (event.type === "agent-input-escalations-changed") inputEscalations.set(serverId, event.escalations);
    if (serverId === LOCAL_SERVER_ID) getHostAnalytics()?.handleAgentEvent(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    const scoped = bufferedLive ? { serverId, event, bufferedLive } : { serverId, event };
    for (const target of appWindows()) sendToRenderer(target, IPC_ENDPOINTS.agent.scopedEvent, scoped);
    // Once for the app, not once for each window.
    void notifyAgentEvent(serverId, event).catch(() => undefined);
    if (event.type === "channels-changed") refreshChannels(serverId);
  }

  /**
   * The newest channel list of each server. It is the baseline of the next channel reply
   * notification, and it maps a remote prompt's thread to its channel. The list is read again on
   * each `channels-changed`, also while the window has focus, so the baseline stays current. The
   * first list of a server only sets the baseline. A reply streams before it completes, so its first
   * change sets the baseline and its completion notifies.
   */
  const channelLists = new Map<string, ChannelSummary[]>();
  /** The last settled agent reply signature seen per channel on each server, so silent task cycles do not re-notify. */
  const channelReplySignatures = new Map<string, Map<string, string>>();
  /** The servers whose channel list is being read. True when a change came in during the read. */
  const channelReads = new Map<string, boolean>();
  /** The shown reply notification of each channel. A newer reply replaces it. */
  const channelNotifications = new Map<string, Notification>();

  /** The notification level of a server's channel replies, or null when none can show. */
  function replyLevel(serverId: string) {
    const server = getRemoteServerManager()
      ?.list()
      .find((candidate) => candidate.id === serverId);
    if (!desktopNotificationsEnabled() || !server || server.notificationsMuted) return null;
    return server.notificationLevel;
  }

  function knownSavedRules(serverId: string): NotificationRules | null {
    if (serverId === LOCAL_SERVER_ID) return ownNotificationRules?.() ?? null;
    const known = getRemoteServerManager()?.knownNotificationRules(serverId);
    return known?.saved ? known : null;
  }

  function savedNotificationRules(serverId: string): NotificationRules | null | Promise<NotificationRules | null> {
    if (serverId === LOCAL_SERVER_ID) return ownNotificationRules?.() ?? null;
    const remoteManager = getRemoteServerManager();
    if (!remoteManager?.supportsCapability(serverId, NOTIFICATION_RULES_CAPABILITY)) return null;
    const known = remoteManager.knownNotificationRules(serverId);
    if (known) return known.saved ? known : null;
    return runCauseEffect(remoteManager.notificationRules(serverId)).then(
      (rules) => (rules.saved ? rules : null),
      () => null,
    );
  }

  /**
   * One read at a time for each server. A change during a read causes one more read after it. A
   * streaming reply changes the channels on each frame, so a server whose replies cannot notify is
   * not read: its baseline is dropped, and the next list sets a new one. A prompt reads its channel
   * on its own when the list has none.
   */
  function refreshChannels(serverId: string): void {
    const level = replyLevel(serverId);
    if (level !== "all" && (level === null || !knownSavedRules(serverId))) {
      channelLists.delete(serverId);
      channelReplySignatures.delete(serverId);
      if (level !== null) void Promise.resolve(savedNotificationRules(serverId)).catch(() => undefined);
      return;
    }
    if (channelReads.has(serverId)) {
      channelReads.set(serverId, true);
      return;
    }
    channelReads.set(serverId, false);
    void (async () => {
      do {
        channelReads.set(serverId, false);
        const next = await readChannels(serverId);
        if (next) await notifyChannelReplies(serverId, next);
      } while (channelReads.get(serverId));
    })()
      .catch(() => undefined)
      .finally(() => channelReads.delete(serverId));
  }

  /**
   * The channel list of a server, or null when it has none to read. A remote host without
   * channel-attention-v1 sends no author, status or threads, so its list cannot notify.
   */
  async function readChannels(serverId: string): Promise<ChannelSummary[] | null> {
    if (serverId === LOCAL_SERVER_ID) return getHostService()?.listChannels() ?? null;
    const remoteManager = getRemoteServerManager();
    const server = remoteManager?.list().find((candidate) => candidate.id === serverId);
    if (!remoteManager || !server?.compatibility?.capabilities.includes(TEAM_CHANNEL_ATTENTION_CAPABILITY)) return null;
    return runCauseEffect(remoteManager.request(serverId, CHANNEL_ROUTES.list, decodeChannelSummaries));
  }

  /**
   * The level the user set on each conversation's bell on a server, from their workspace sidebar:
   * this host's own value, or a joined server's over the Team API. Null when there is none to read.
   */
  async function conversationLevels(
    serverId: string,
  ): Promise<((channelId: string) => WorkspaceNotifyLevel | null) | null> {
    let prefs: WorkspaceSidebarPrefs | null = null;
    if (serverId === LOCAL_SERVER_ID) {
      const memberId = getHostService()?.channelActor().id;
      prefs = memberId ? (getWorkspaceSidebar?.()?.get(memberId) ?? null) : null;
    } else {
      const remoteManager = getRemoteServerManager();
      const server = remoteManager?.list().find((candidate) => candidate.id === serverId);
      if (!remoteManager || !server?.compatibility?.capabilities.includes(WORKSPACE_SIDEBAR_CAPABILITY)) return null;
      try {
        prefs = (
          await runCauseEffect(
            remoteManager.request(serverId, WORKSPACE_SIDEBAR_ROUTES.read, decodeWorkspaceSidebar, {
              method: "POST",
              body: {},
            }),
          )
        ).sidebar;
      } catch {
        return null;
      }
    }
    const current = prefs;
    return current ? (channelId) => workspaceNotifyLevel(current, channelId) : null;
  }

  async function notifyChannelReplies(serverId: string, next: ChannelSummary[]): Promise<void> {
    const previous = channelLists.get(serverId) ?? null;
    channelLists.set(serverId, next);
    let seen = channelReplySignatures.get(serverId);
    if (!seen || !previous) {
      seen = new Map();
      channelReplySignatures.set(serverId, seen);
    }
    if (!previous) {
      recordSettledChannelReplies(next, seen);
      return;
    }
    const beforeSeen = new Map(seen);
    recordSettledChannelReplies(next, seen);
    if (!Notification.isSupported()) return;
    const level = () => {
      const window = getMainWindow();
      if (!window || window.isDestroyed() || appFocused(window)) return null;
      return replyLevel(serverId);
    };
    // Only "all" notifies a reply: the server's level, or the level the user set on the conversation.
    // The lookups are skipped while a reply streams, when no reply is new.
    const fresh = newChannelReplies(previous, next, beforeSeen);
    if (!level() || fresh.length === 0) return;
    const rulesLookup = savedNotificationRules(serverId);
    const rules = rulesLookup instanceof Promise ? await rulesLookup : rulesLookup;
    const conversationLevel = await conversationLevels(serverId);
    if (!rules && !fresh.some(({ channel }) => (conversationLevel?.(channel.id) ?? level()) === "all")) return;
    const remoteManager = getRemoteServerManager();
    const agents =
      serverId === LOCAL_SERVER_ID
        ? (getAgentService()?.listAgents() ?? [])
        : remoteManager
          ? await runCauseEffect(remoteManager.request(serverId, TEAM_API_ROUTES.agents.all, decodeAgentSummaries))
          : [];
    // The settings are read again: the user can change them while the lookup runs.
    const current = level();
    if (!current) return;
    const now = Date.now();
    const replies = channelReplyNotifications(previous, next, {
      agents,
      translate: getTranslate(),
      level: rules ? "all" : current,
      ...(conversationLevel ? { conversationLevel } : {}),
      redact: notificationPreviewEnabled() ? redactText : null,
      notified: beforeSeen,
    }).filter(
      (reply) =>
        !rules ||
        notificationRulesAllow(
          rules,
          { kind: "channel", agentId: reply.agentId, channelId: reply.channelId },
          "computer",
          now,
        ),
    );
    for (const reply of replies) {
      const key = `${serverId}\n${reply.channelId}`;
      const notification = new Notification({ title: reply.title, body: reply.body });
      const shown = channelNotifications.get(key);
      if (shown) closeRetainedNotification(shown);
      channelNotifications.set(key, notification);
      const release = () => {
        if (channelNotifications.get(key) === notification) channelNotifications.delete(key);
      };
      notification.on("close", release);
      notification.on("failed", release);
      notification.on("click", () => {
        release();
        const window = getMainWindow();
        if (!window || window.isDestroyed()) return;
        showMainWindow(window);
        sendToRenderer(window, IPC_ENDPOINTS.notifications.opened, {
          serverId,
          agentId: reply.agentId,
          threadId: null,
          channelId: reply.channelId,
        });
      });
      showRetainedNotification(notification);
    }
  }

  /**
   * The channel of a prompt, an approval or a takeover, or null when its thread is no channel's. A
   * known channel comes back at once, so a local notification still shows before
   * `forwardAgentEvent` returns. Only a remote thread that is not in the list waits for a read.
   */
  function eventChannel(
    serverId: string,
    event: AgentEvent,
  ): AgentNotificationChannel | null | Promise<AgentNotificationChannel | null> {
    const threadId = agentEventRequestThread(event);
    if (threadId === null) return null;
    if (serverId === LOCAL_SERVER_ID) {
      const host = getHostService();
      return host?.channelForRequest(event) ?? host?.channelForThread(threadId) ?? null;
    }
    const cached = channelForThread(channelLists.get(serverId) ?? [], threadId);
    if (cached) return cached;
    // A new channel, or a member that joined after the last list: its thread is not in the list yet.
    return readChannels(serverId)
      .catch(() => null)
      .then((channels) => (channels ? channelForThread(channels, threadId) : null));
  }

  /**
   * The notifications that wait for an answer, by request. An answer on any device withdraws its
   * notification. A request whose notification is still being built has no notification yet, and an
   * answer that arrives then removes the entry, so the notification is not shown.
   */
  const requestNotifications = new Map<string, Notification | null>();

  function withdrawResolvedNotification(serverId: string, event: AgentEvent): void {
    if (event.type !== "agent-input-resolved" && event.type !== "browser-takeover-resolved") return;
    const key = notificationRequestKey(serverId, event);
    if (!key || !requestNotifications.has(key)) return;
    const notification = requestNotifications.get(key);
    requestNotifications.delete(key);
    if (notification) closeRetainedNotification(notification);
  }

  async function notifyAgentEvent(serverId: string, event: AgentEvent): Promise<void> {
    withdrawResolvedNotification(serverId, event);
    // Most events stream while an agent works. Only these can notify, so the others skip the server list.
    if (!agentEventCanNotify(event) && event.type !== "usage-limit-reached") return;
    const shownServer = () => {
      const window = getMainWindow();
      if (!window || window.isDestroyed() || appFocused(window)) return undefined;
      return getRemoteServerManager()
        ?.list()
        .find((candidate) => candidate.id === serverId);
    };
    if (!shownServer() || !desktopNotificationsEnabled() || !Notification.isSupported()) return;
    const rulesLookup = savedNotificationRules(serverId);
    const rules = rulesLookup instanceof Promise ? await rulesLookup : rulesLookup;
    // Like Discord, nothing pops up while the user is looking at the app. The level is read again
    // after the lookup, with the rest, because the user can change it while the lookup runs.
    const notifyLevel = (channelId: string | null = null): ServerNotificationLevel | null => {
      const server = shownServer();
      if (!server) return null;
      if (rules) {
        const hiddenAgentIds =
          serverId === LOCAL_SERVER_ID
            ? new Set(
                getAgentService()
                  ?.listHiddenAgents()
                  .agents.map((agent) => agent.agentId) ?? [],
              )
            : null;
        return desktopRulesAgentEventLevel(event, server, desktopNotificationsEnabled(), rules, {
          now: Date.now(),
          channelId,
          hiddenAgentIds,
        });
      }
      return desktopShowsAgentEvent(event, server, desktopNotificationsEnabled()) ? server.notificationLevel : null;
    };
    // The level also rules out an event before the remote agent lookup.
    if (!rules && !notifyLevel()) return;
    const requestKey = notificationRequestKey(serverId, event);
    if (!requestKey) return showAgentNotification(serverId, event, notifyLevel, null);
    // A shown notification of the same request stays until the new one replaces it.
    if (!requestNotifications.has(requestKey)) requestNotifications.set(requestKey, null);
    try {
      await showAgentNotification(serverId, event, notifyLevel, requestKey);
    } finally {
      // Nothing was shown, or the lookup failed.
      if (requestNotifications.get(requestKey) === null) requestNotifications.delete(requestKey);
    }
  }

  async function showAgentNotification(
    serverId: string,
    event: AgentEvent,
    notifyLevel: (channelId?: string | null) => ServerNotificationLevel | null,
    requestKey: string | null,
  ): Promise<void> {
    const remoteManager = getRemoteServerManager();
    const preview = notificationPreviewEnabled();
    const answer =
      preview && event.type === "turn-completed" && event.status === "completed"
        ? turnAnswer(serverId, event.agentId, event.turnId)
        : null;
    const agents =
      serverId === LOCAL_SERVER_ID
        ? (getAgentService()?.listAgents() ?? [])
        : remoteManager
          ? await runCauseEffect(remoteManager.request(serverId, TEAM_API_ROUTES.agents.all, decodeAgentSummaries))
          : [];
    const reply = answer ? await answer : null;
    const lookup = eventChannel(serverId, event);
    const channel = lookup instanceof Promise ? await lookup : lookup;
    const level = notifyLevel(channel?.id ?? null);
    const content = !level
      ? null
      : event.type === "usage-limit-reached"
        ? notificationForUsageLimit(event, agents, getTranslate(), getFormat(), level)
        : notificationForAgentEvent(
            event,
            agents,
            getTranslate(),
            level,
            // The switch is read again: the user can turn it off while the lookups run.
            preview && notificationPreviewEnabled() ? { reply, redact: redactText } : null,
            channel,
            channel ? null : inputEscalationDelegator(inputEscalations.get(serverId) ?? [], event),
          );
    // An answer from another device came in while the lookups ran.
    if (!content || (requestKey && !requestNotifications.has(requestKey))) return;
    const notification = new Notification({ title: content.title, body: content.body });
    if (requestKey) {
      // A provider can use a request id again, and a host can send a request again after a reconnect.
      // The newest notification replaces the one before it.
      const previous = requestNotifications.get(requestKey);
      if (previous) closeRetainedNotification(previous);
      requestNotifications.set(requestKey, notification);
      // A lost connection can drop the answer of a remote request, so the oldest entries go.
      for (const oldest of requestNotifications.keys()) {
        if (requestNotifications.size <= RETAINED_NOTIFICATION_LIMIT) break;
        requestNotifications.delete(oldest);
      }
      const release = () => {
        if (requestNotifications.get(requestKey) === notification) requestNotifications.delete(requestKey);
      };
      notification.on("click", release);
      notification.on("close", release);
      notification.on("failed", release);
    }
    notification.on("click", () => {
      // Re-read the window because it can change after the notification is shown.
      const current = getMainWindow();
      if (!current || current.isDestroyed()) return;
      showMainWindow(current);
      sendToRenderer(current, IPC_ENDPOINTS.notifications.opened, {
        serverId,
        agentId: content.agentId,
        threadId: content.threadId,
        ...(content.channelId ? { channelId: content.channelId } : {}),
      });
    });
    showRetainedNotification(notification);
  }

  /** The text of a finished turn's answer, or null when it cannot be read. The notification then shows a fixed text. */
  async function turnAnswer(serverId: string, agentId: string, turnId: string): Promise<string | null> {
    const page =
      serverId === LOCAL_SERVER_ID
        ? getHostService()?.readAgentConversationPage(agentId, { type: "latest" }, ANSWER_LOOKUP_LIMIT)
        : getRemoteServerManager()?.readAgentConversationPage(
            agentId,
            { type: "latest" },
            ANSWER_LOOKUP_LIMIT,
            serverId,
          );
    if (!page) return null;
    const loaded = await runCauseEffect(page).catch(() => null);
    // A message that the agent wrote to the owner on purpose is what the notice tells.
    const toOwner = loaded?.messages.findLast(
      (message) => message.turnId === turnId && message.itemType === OWNER_MESSAGE_ITEM_TYPE,
    );
    const answer = loaded && (toOwner ?? latestTurnAnswer(loaded.messages, turnId))?.text;
    // A routine Test run shows the no-update marker in the chat, but it is not news to show.
    return answer && !isNoUpdateAnswer(answer) ? answer : null;
  }

  /** A workflow step that waits for the user, or a workflow output. A click shows the main window. */
  function forwardWorkflowNotice(notice: WorkflowNotice): void {
    if (!desktopNotificationsEnabled()) return;
    const rules = ownNotificationRules?.() ?? null;
    const target = {
      kind: notice.kind === "approval" ? ("approval" as const) : ("workflow" as const),
      agentId: null,
      channelId: null,
    };
    if (rules && !notificationRulesAllow(rules, target, "computer", Date.now())) return;
    const translate = getTranslate();
    const preview = notificationPreviewEnabled() ? redactText(notice.text).trim() : "";
    const fallback =
      notice.kind === "approval"
        ? translate("notification.workflowApproval")
        : translate("notification.workflowOutput");
    const body =
      preview.length > WORKFLOW_NOTICE_LENGTH
        ? `${preview.slice(0, WORKFLOW_NOTICE_LENGTH - 1)}…`
        : preview || fallback;
    const notification = new Notification({ title: notice.workflowTitle, body });
    notification.on("click", () => {
      const current = getMainWindow();
      if (current && !current.isDestroyed()) showMainWindow(current);
    });
    showRetainedNotification(notification);
  }

  const shownMachineAlerts = new Set<string>();

  function forwardMachineAlert(serverId: string, event: MachineAlertEvent): void {
    const key = `${serverId}\n${event.alertId}`;
    if (shownMachineAlerts.has(key)) return;
    shownMachineAlerts.add(key);
    for (const oldest of shownMachineAlerts) {
      if (shownMachineAlerts.size <= RETAINED_NOTIFICATION_LIMIT) break;
      shownMachineAlerts.delete(oldest);
    }
    if (!desktopNotificationsEnabled() || !Notification.isSupported()) return;
    const remote = getRemoteServerManager()
      ?.list()
      .find((server) => server.id === serverId);
    if (remote?.notificationsMuted || remote?.notificationLevel === "nothing") return;
    const name =
      serverId === LOCAL_SERVER_ID
        ? (getHostService()?.getStatus().serverName ?? remote?.name ?? hostname())
        : remote?.name;
    if (!name) return;
    const translate = getTranslate();
    const { percent } = getFormat();
    const params = { server: name, percent: percent(event.percent / 100), level: percent(event.level / 100) };
    const title =
      event.metric === "disk"
        ? translate("notification.machineAlert.disk", params)
        : event.metric === "memory"
          ? translate("notification.machineAlert.memory", params)
          : translate("notification.machineAlert.cpu", params);
    const notification = new Notification({ title, body: translate("notification.machineAlert.body", params) });
    notification.on("click", () => {
      const current = getMainWindow();
      if (current && !current.isDestroyed()) showMainWindow(current);
    });
    showRetainedNotification(notification);
  }

  function forwardBrowserDisplayState(state: BrowserDisplayState): void {
    for (const window of BrowserWindow.getAllWindows()) {
      sendToRenderer(window, IPC_ENDPOINTS.browser.displayState, state);
    }
  }

  function forwardUpdateStatus(status: import("@openbot/contracts/ipc").UpdateStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.update.event, status);
  }

  function forwardUpdatePreference(preference: import("@openbot/contracts/ipc").UpdatePreference): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.update.preference, preference);
  }

  function forwardVoiceModelStatus(status: VoiceModelStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.modelStatus, status);
  }

  function forwardSpeechModelStatus(status: SpeechModelStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.speechModelStatus, status);
  }

  function forwardVoiceStreamTranscript(transcript: VoiceStreamTranscript): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.streamTranscript, transcript);
  }

  function forwardProviderRuntimeStatus(snapshot: import("@openbot/contracts/ipc").ProviderRuntimeSnapshot): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.providerRuntimes.event, snapshot);
  }

  function forwardGitHubConnectorStatus(status: import("@openbot/contracts/ipc").GitHubConnectorStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.githubConnector.changed, status);
  }

  function forwardOnePasswordConnectorStatus(
    status: import("@openbot/contracts/ipc").OnePasswordConnectorStatus,
  ): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.onePasswordConnector.changed, status);
  }

  function forwardBitwardenConnectorStatus(status: import("@openbot/contracts/ipc").BitwardenConnectorStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.bitwardenConnector.changed, status);
  }

  function forwardVaultState(state: import("@openbot/contracts/ipc").VaultState): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.vault.changed, state);
  }

  function forwardHostStatus(status: import("@openbot/contracts/ipc").HostStatus): void {
    const remoteServers = getRemoteServerManager();
    const servers = remoteServers ? withLocalHostSummary(remoteServers.list(), status) : null;
    for (const target of appWindows()) {
      sendToRenderer(target, IPC_ENDPOINTS.host.event, status);
      if (servers) sendToRenderer(target, IPC_ENDPOINTS.servers.event, servers);
    }
  }

  function forwardRemoteDesktopSessions(sessions: import("@openbot/contracts/ipc").RemoteDesktopSession[]): void {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    sendToRenderer(window, IPC_ENDPOINTS.remoteDesktop.event, sessions);
  }

  function forwardServers(servers: import("@openbot/contracts/ipc").ServerSummary[]): void {
    const host = getHostService();
    const summaries = host ? withLocalHostSummary(servers, host.getStatus()) : servers;
    for (const target of appWindows()) sendToRenderer(target, IPC_ENDPOINTS.servers.event, summaries);
  }

  function forwardTeamPresence(
    serverId: string,
    snapshot: import("@openbot/contracts/ipc").TeamPresenceSnapshot,
  ): void {
    for (const target of appWindows()) {
      sendToRenderer(target, IPC_ENDPOINTS.servers.scopedPresence, { serverId, snapshot });
    }
  }

  function forwardDirectMessage(
    serverId: string,
    event: import("@openbot/contracts/ipc").DirectMessageRealtimeEvent,
  ): void {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    sendToRenderer(window, IPC_ENDPOINTS.servers.scopedDirectMessage, { serverId, event });
  }

  function forwardDirectTyping(
    serverId: string,
    event: import("@openbot/contracts/ipc").DirectTypingRealtimeEvent,
  ): void {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    sendToRenderer(window, IPC_ENDPOINTS.servers.scopedDirectTyping, { serverId, event });
  }

  return {
    forwardAgentEvent,
    forwardWorkflowNotice,
    forwardMachineAlert,
    forwardBrowserDisplayState,
    forwardUpdateStatus,
    forwardUpdatePreference,
    forwardVoiceModelStatus,
    forwardVoiceStreamTranscript,
    forwardSpeechModelStatus,
    forwardProviderRuntimeStatus,
    forwardGitHubConnectorStatus,
    forwardOnePasswordConnectorStatus,
    forwardBitwardenConnectorStatus,
    forwardVaultState,
    forwardHostStatus,
    forwardRemoteDesktopSessions,
    forwardServers,
    forwardTeamPresence,
    forwardDirectMessage,
    forwardDirectTyping,
  };
}
