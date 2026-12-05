import type {
  AgentEvent,
  ChannelSummary,
  ClientAgentSummary,
  NotificationRules,
  ServerNotificationLevel,
  WorkspaceNotifyLevel,
} from "@openbot/contracts/ipc";
import {
  type AgentNotificationChannel,
  agentEventAgentId,
  agentEventRequestThread,
  inputEscalationDelegator,
  notificationRequestKey,
} from "@openbot/team-client/agent-notifications";
import { channelReplyNotifications, recordSettledChannelReplies } from "@openbot/team-client/channel-notifications";
import {
  notificationAllowed,
  notificationRulesAllow,
  notificationTargetForAgentEvent,
} from "@openbot/team-client/notification-rules";
import type { TextValue } from "@openbot/ui/text";
import { onCleanup, untrack } from "solid-js";
import { startActionSounds } from "../../action-sounds";
import { actionToast } from "../../action-toast";
import { playAttentionSoundForAgentEvent } from "../../attention-sound";
import { playCompletionSoundForAgentEvent, unlockCompletionSound } from "../../completion-sound";
import { createAgentEventSounds } from "../agents/agent-event-sounds";
import type { WebWorkspace } from "./web-client-context";
import { isWebHostNotice } from "./web-host-connections";
import type { createWebServerNotifications } from "./web-notification-preferences";
import {
  claimWebNotificationSound,
  requestWebNotificationPermission,
  showWebAgentNotification,
  showWebChannelNotifications,
  watchWebTabFocus,
  withdrawWebAgentNotification,
} from "./web-notifications";

const RULES_CACHE_MS = 30_000;

/**
 * The browser notifications and sounds of host events. As on desktop, mute and the notification level
 * (or saved `notification-rules-v1` rules) decide what a host's event says; the sound follows them too.
 */
export function createWebNotificationRouting(options: {
  workspace: Pick<WebWorkspace, "state" | "onHostEvent" | "onHostNotice">;
  notifications: ReturnType<typeof createWebServerNotifications>;
  t: TextValue["t"];
  /** Opens the agent of a notification that the user clicked. */
  onOpen: (hostId: string, agentId: string) => void;
  /** Opens the channel of a notification that the user clicked. */
  onOpenChannel: (hostId: string, channelId: string) => void;
  /** The channel of a thread on the open host, from its channel list, or null. */
  channelForThread: (hostId: string, threadId: string) => AgentNotificationChannel | null;
  /** Reads the host's unified notification rules, or null when the host does not support them. */
  readRules?: ((hostId: string) => Promise<NotificationRules | null>) | undefined;
  /** Agents hidden by the user on the given host. */
  hiddenAgentIds?: ((hostId: string) => ReadonlySet<string>) | undefined;
  /** True when the host sends push notifications to this browser for the host. The page then shows none of its own. */
  pushes?: (hostId: string) => boolean;
  /**
   * Whether the reader set a conversation of the open host to Just mentions or Nothing, or muted it: a
   * channel id, or `agent:<id>` for the DM with an agent. Such a conversation tells no new reply; a
   * question or an approval still tells.
   */
  conversationQuiet?: (hostId: string, conversationId: string) => boolean;
  /**
   * Whether the owner's quiet hours or focus are on for the host (`owner-away-v1`). As the host holds
   * its push messages then, the page shows no notification and plays no cue of its own.
   */
  ownerQuiet?: (hostId: string) => boolean;
}) {
  const ownerQuiet = (hostId: string) => untrack(() => options.ownerQuiet?.(hostId) ?? false);
  const quietConversation = (hostId: string, conversationId: string) =>
    options.conversationQuiet?.(hostId, conversationId) ?? false;
  const { workspace, notifications } = options;

  const waitingRequests = new Set<string>();
  const savedRules = new Map<string, NotificationRules>();
  const rulesApplied = new Map<string, number>();
  const rulesReadAt = new Map<string, number>();

  function applyRules(hostId: string, rules: NotificationRules | null): void {
    rulesApplied.set(hostId, (rulesApplied.get(hostId) ?? 0) + 1);
    if (rules?.saved) savedRules.set(hostId, rules);
    else savedRules.delete(hostId);
  }

  async function rulesOf(hostId: string, fresh = false): Promise<NotificationRules | undefined> {
    const read = options.readRules;
    const readAt = rulesReadAt.get(hostId);
    if (read && (fresh || readAt === undefined || Date.now() - readAt > RULES_CACHE_MS)) {
      rulesReadAt.set(hostId, Date.now());
      const before = rulesApplied.get(hostId) ?? 0;
      try {
        const rules = await read(hostId);
        if ((rulesApplied.get(hostId) ?? 0) === before) applyRules(hostId, rules);
      } catch {
        rulesReadAt.delete(hostId);
      }
    }
    return savedRules.get(hostId);
  }

  function refreshRules(hostId: string): void {
    void rulesOf(hostId, true);
  }

  function rulesDecision(
    hostId: string,
    rules: NotificationRules | undefined,
    event: AgentEvent,
    agentId: string | null,
    hidden: boolean,
  ): boolean | null {
    if (!rules) return null;
    const target = notificationTargetForAgentEvent(event, agentId);
    if (!target) return null;
    const threadId = agentEventRequestThread(event);
    const channelId = threadId === null ? null : (options.channelForThread(hostId, threadId)?.id ?? null);
    return notificationRulesAllow(rules, { ...target, channelId }, "computer", Date.now(), hidden);
  }

  function show(hostId: string, event: AgentEvent, agents: ClientAgentSummary[], level: ServerNotificationLevel): void {
    if (level === "nothing" || ownerQuiet(hostId)) return;
    // A reply in a conversation set to Just mentions, Nothing or mute is quiet, as in Slack. The channel of
    // the agent's thread is unknown for a reply, so the DM's level decides.
    if (event.type === "turn-completed" && quietConversation(hostId, `agent:${event.agentId}`)) return;
    if (claimWebNotificationSound(hostId, event)) {
      if (event.type === "turn-completed" && level === "all") playCompletionSoundForAgentEvent(event, agents);
      // A card that needs the owner has its own cue, also on a phone where the page shows no notification.
      playAttentionSoundForAgentEvent(event, agents);
    }
    // The push message already tells the user, also on a phone where a page cannot show a notification.
    if (options.pushes?.(hostId)) return;
    const threadId = agentEventRequestThread(event);
    showWebAgentNotification({
      hostId,
      event,
      agents,
      level,
      translate: options.t,
      channel: threadId === null ? null : options.channelForThread(hostId, threadId),
      delegatorAgentId: inputEscalationDelegator(
        untrack(() => workspace.state.inputEscalations),
        event,
      ),
      onOpen: (agentId, channelId) =>
        channelId ? options.onOpenChannel(hostId, channelId) : options.onOpen(hostId, agentId),
    });
  }

  function notify(hostId: string, event: AgentEvent, agents: ClientAgentSummary[]): void {
    withdrawWebAgentNotification(hostId, event);
    const requestKey = notificationRequestKey(hostId, event);
    if (event.type === "agent-input-resolved" || event.type === "browser-takeover-resolved") {
      if (requestKey) waitingRequests.delete(requestKey);
      return;
    }
    const { muted, level } = untrack(() => notifications.state(hostId));
    if (muted || ownerQuiet(hostId)) return;
    const agentId = agentEventAgentId(event);
    if (agentId === null) {
      const allowed = rulesDecision(hostId, savedRules.get(hostId), event, null, false);
      if (allowed === null) show(hostId, event, agents, level);
      else if (allowed) show(hostId, event, agents, "all");
      return;
    }
    const readAt = rulesReadAt.get(hostId);
    const needsRead = options.readRules !== undefined && (readAt === undefined || Date.now() - readAt > RULES_CACHE_MS);
    if (!needsRead) {
      const hidden = untrack(() => options.hiddenAgentIds?.(hostId))?.has(agentId) ?? false;
      const allowed = rulesDecision(hostId, savedRules.get(hostId), event, agentId, hidden);
      if (allowed === null) show(hostId, event, agents, level);
      else if (allowed) show(hostId, event, agents, "all");
      return;
    }
    if (requestKey) waitingRequests.add(requestKey);
    void rulesOf(hostId).then((rules) => {
      if (requestKey && !waitingRequests.delete(requestKey)) return;
      const current = untrack(() => notifications.state(hostId));
      if (current.muted || ownerQuiet(hostId)) return;
      const hidden = untrack(() => options.hiddenAgentIds?.(hostId))?.has(agentId) ?? false;
      const allowed = rulesDecision(hostId, rules, event, agentId, hidden);
      if (allowed === null) show(hostId, event, agents, current.level);
      else if (allowed) show(hostId, event, agents, "all");
    });
  }

  /** The last settled agent reply signature seen per channel on each host, so silent task cycles do not re-notify. */
  const channelReplySignatures = new Map<string, Map<string, string>>();
  /**
   * The replies that a new channel list of the open host shows. The first list is the baseline.
   * `conversationLevel` is the level the reader set on a conversation's bell, which wins over the host's.
   */
  function notifyChannelReplies(
    hostId: string,
    previous: ChannelSummary[] | null,
    next: ChannelSummary[],
    conversationLevel?: (channelId: string) => WorkspaceNotifyLevel | null,
  ): void {
    let seen = channelReplySignatures.get(hostId);
    if (!seen || previous === null) {
      seen = new Map();
      channelReplySignatures.set(hostId, seen);
    }
    if (previous === null) {
      recordSettledChannelReplies(next, seen);
      return;
    }
    const beforeSeen = new Map(seen);
    recordSettledChannelReplies(next, seen);
    const { muted, level } = untrack(() => notifications.state(hostId));
    // The host's push message tells a channel reply with the same levels, as it tells an agent event.
    if (muted || options.pushes?.(hostId) || ownerQuiet(hostId)) return;
    const rules = savedRules.get(hostId);
    const replies = channelReplyNotifications(previous, next, {
      agents: untrack(() => workspace.state.agents),
      translate: options.t,
      level: rules ? "all" : level,
      conversationLevel,
      // As for an agent reply, the web client shows no preview.
      redact: null,
      notified: beforeSeen,
    }).filter(
      (reply) =>
        !rules ||
        notificationAllowed(
          rules,
          { kind: "channel", agentId: reply.agentId, channelId: reply.channelId },
          "computer",
          Date.now(),
        ),
    );
    showWebChannelNotifications({ hostId, replies, onOpen: (channelId) => options.onOpenChannel(hostId, channelId) });
  }
  function notifyPermissionDenied(): void {
    actionToast.warning(options.t("webClient.settings.notifications.title"), {
      description: options.t("webClient.push.denied"),
    });
  }
  function requestPermissionWithFeedback(): void {
    const permission = requestWebNotificationPermission(true, (result) => {
      if (result === "denied") notifyPermissionDenied();
    });
    if (permission === "denied") notifyPermissionDenied();
  }
  function setMuted(hostId: string, muted: boolean, durationMs?: number) {
    if (!muted) requestPermissionWithFeedback();
    notifications.setMuted(hostId, muted, durationMs);
  }
  function setNotificationLevel(hostId: string, level: ServerNotificationLevel) {
    if (level !== "nothing") requestPermissionWithFeedback();
    notifications.setLevel(hostId, level);
  }
  // Safari starts audio only from a user action, and can stop it again, so each action starts it.
  window.addEventListener("pointerdown", unlockCompletionSound, true);
  window.addEventListener("keydown", unlockCompletionSound, true);
  onCleanup(() => {
    window.removeEventListener("pointerdown", unlockCompletionSound, true);
    window.removeEventListener("keydown", unlockCompletionSound, true);
  });
  startActionSounds();
  // As with `notify`: a muted server, a server set to nothing, or a muted agent plays no cue.
  const playAgentEventSound = createAgentEventSounds((agentId) => {
    const hostId = workspace.state.host?.hostId;
    if (!hostId) return false;
    const { muted, level } = untrack(() => notifications.state(hostId));
    const rules = savedRules.get(hostId);
    const allowed = rules
      ? notificationAllowed(rules, { kind: "reply", agentId, channelId: null }, "computer", Date.now())
      : level !== "nothing";
    return (
      !muted &&
      allowed &&
      !ownerQuiet(hostId) &&
      untrack(() => workspace.state.agents).some((agent) => agent.id === agentId && agent.notifications)
    );
  });
  onCleanup(watchWebTabFocus());
  onCleanup(workspace.onHostNotice(notify));
  onCleanup(
    workspace.onHostEvent((event) => {
      const hostId = workspace.state.host?.hostId;
      if (hostId && isWebHostNotice(event)) notify(hostId, event, workspace.state.agents);
      if (hostId && claimWebNotificationSound(hostId, event)) playAgentEventSound(event);
    }),
  );
  return { setMuted, setNotificationLevel, notifyChannelReplies, applyRules, refreshRules };
}
