import { parseTrustApprovalCard, plainTrustAction } from "@openbot/contracts/agent-approvals";
import {
  type AgentAttentionItem,
  type AgentEvent,
  type AgentInputEscalation,
  type AgentSummary,
  agentAttentionKey,
  type ChannelSummary,
  channelKind,
  type LoopDecision,
  latestTurnAnswer,
  type WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import type { PushWardTestResult } from "@openbot/contracts/team-protocol/notification-modes-v1";
import { resolveLocale, translateFor } from "@openbot/i18n";
import { redactText, toLogValue } from "@openbot/logging";
import {
  type AgentNotificationChannel,
  agentEventAttentionChannel,
  agentEventCanNotify,
  agentEventRequestThread,
  inputEscalationDelegator,
  notificationForAgentEvent,
} from "@openbot/team-client/agent-notifications";
import { LIVE_ACTIVITY_LIST_URL } from "@openbot/team-client/live-activity-props";
import {
  formatCompactNameList,
  type LiveActivitySpaceSummary,
  liveActivityAgentUrl,
  liveActivityChannelUrl,
  liveActivityNeedsYouUrl,
} from "@openbot/team-client/live-activity-space";
import {
  type NeedsYouReminder,
  type NeedsYouReminderItem,
  planNeedsYouReminders,
} from "@openbot/team-client/needs-you-reminders";
import { Effect, Exit, Scope } from "effect";
import { isNoUpdateAnswer } from "../backend/agent/routine-quiet-runs";
import type { OwnerAwayService } from "../backend/owner-away";
import { buildHostLiveActivitySpaceSummary } from "./live-activity-space-summary";
import type { NotificationModesStore } from "./notification-modes-store";
import type {
  PushWardActivityPatch,
  PushWardActivitySpec,
  PushWardAlertContent,
  PushWardBoardContent,
  PushWardBoardTile,
  PushWardClient,
  PushWardNotificationLevel,
  PushWardNotificationPayload,
} from "./pushward-client";
import type { TeamApiAgents } from "./team-api/dependencies";
import type { WebPushOwnerNotice, WebPushWorkspace } from "./web-push";
import { isWebPushChannelMessage, WEB_PUSH_NEW_MESSAGE_MS, webPushChannelKind } from "./web-push-routing";

const LIVE_ACTIVITY_DEBOUNCE_MS = 600;
const ANSWER_PAGE_SIZE = 20;
const DECIDED_LIMIT = 5_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const FALLBACK_SERVER_ID = "local";

type PushWardAgents = Pick<
  TeamApiAgents,
  "on" | "off" | "listAgents" | "getRuntimeSnapshot" | "readConversationPageFor" | "attentionItems"
>;

export interface PushWardServiceOptions {
  store: NotificationModesStore;
  client: PushWardClient;
  agents: PushWardAgents;
  spaces?: () => WorkspaceSpaces | null;
  channels?: () => readonly ChannelSummary[];
  pendingDecisions?: () => readonly LoopDecision[];
  preferredSpaceId?: () => string | null;
  subscribeSidebar?: (listener: () => void) => () => void;
  workspace?: WebPushWorkspace;
  ownerAway?: Pick<OwnerAwayService, "state" | "allowPush" | "quietNow" | "activeNow" | "subscribe">;
  hostId: () => string | null;
  serverName: () => string;
  ownerMemberId: () => string | null;
  locale?: () => string;
  channelForThread?: (threadId: string) => AgentNotificationChannel | null;
  channelById?: (channelId: string) => AgentNotificationChannel | null;
  now?: () => number;
  logger?: { warn(message: string, ...values: unknown[]): void };
}

/**
 * Host-side PushWard delivery engine.
 *
 * Coordinates three features whenever PushWard is selected for mobile and a key is stored:
 *  A) Push Notifications for agent replies, questions, approvals, browser takeovers, failures,
 *     channel mentions/DMs/replies, Motion tickets, and owner-away digests/alerts.
 *  B) Periodic Needs-you reminders scheduled on the host using the same cadence and quiet-hours
 *     rules as native mobile (`planNeedsYouReminders`), automatically cancelled when items resolve.
 *  C) Two Live Activities (`board` workspace overview + `alert` waiting permissions) driven by the
 *     shared `buildLiveActivitySpaceSummary` snapshot with payload deduplication.
 */
export class PushWardService {
  readonly #options: PushWardServiceOptions;
  readonly #now: () => number;
  readonly #decidedChannelMessages = new Set<string>();
  readonly #sentReminderIds = new Set<string>();
  #escalations: AgentInputEscalation[] = [];
  #scope = Scope.makeUnsafe();
  #running = false;
  #unsubscribeStore: (() => void) | null = null;
  #unsubscribeAway: (() => void) | null = null;
  #unsubscribeSidebar: (() => void) | null = null;
  #liveActivityTimer: ReturnType<typeof setTimeout> | null = null;
  #reminderTimer: ReturnType<typeof setTimeout> | null = null;
  #workspaceActivityActive = false;
  #waitingActivityActive = false;
  #waitingFiredAt: number | null = null;
  #lastWorkspaceKey: string | null = null;
  #lastWaitingKey: string | null = null;
  #lastKnownApiKey: string | null = null;

  readonly #agentListener = (event: AgentEvent) => {
    if (!this.#running) return;
    if (event.type === "agent-input-escalations-changed") {
      this.#escalations = event.escalations;
      return;
    }
    if (event.type === "agent-attention-changed") {
      this.#rescheduleReminders();
      this.#scheduleLiveActivitySync();
      return;
    }
    if (
      event.type === "turn-started" ||
      event.type === "turn-completed" ||
      event.type === "turn-progress" ||
      event.type === "workspace-fleet-changed" ||
      event.type === "workspace-spaces-changed" ||
      event.type === "runtime-snapshot" ||
      event.type === "approval" ||
      event.type === "prompt" ||
      event.type === "agent-input-resolved" ||
      event.type === "browser-takeover-requested" ||
      event.type === "browser-takeover-resolved"
    ) {
      this.#scheduleLiveActivitySync();
    }
    if (event.type === "channel-message") {
      this.#scheduleLiveActivitySync();
      if (this.#options.store.isPushWardActiveFor("pushNotifications")) {
        Effect.runFork(this.#onChannelMessage(event).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
      }
      return;
    }
    if (this.#options.store.isPushWardActiveFor("pushNotifications")) {
      Effect.runFork(this.#onAgentEvent(event).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
    }
  };

  constructor(options: PushWardServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#lastKnownApiKey = this.#options.store.getPushWardApiKey();
    this.#options.agents.on("event", this.#agentListener);
    this.#unsubscribeStore = this.#options.store.onChange(() => this.#onSettingsChanged());
    this.#unsubscribeAway = this.#options.ownerAway?.subscribe(() => this.#rescheduleReminders()) ?? null;
    this.#unsubscribeSidebar = this.#options.subscribeSidebar?.(() => this.#scheduleLiveActivitySync()) ?? null;
    this.#rescheduleReminders();
    this.#scheduleLiveActivitySync();
  }

  readonly dispose = Effect.fn("PushWardService.dispose")(function* (this: PushWardService) {
    this.#running = false;
    this.#options.agents.off("event", this.#agentListener);
    this.#unsubscribeStore?.();
    this.#unsubscribeStore = null;
    this.#unsubscribeAway?.();
    this.#unsubscribeAway = null;
    this.#unsubscribeSidebar?.();
    this.#unsubscribeSidebar = null;
    this.#clearLiveActivityTimer();
    this.#clearReminderTimer();
    this.#sentReminderIds.clear();
    yield* Scope.close(this.#scope, Exit.void);
    this.#scope = Scope.makeUnsafe();
  }, Effect.uninterruptible);

  /** Tests the currently saved PushWard Integration Key by sending a test notification. */
  testConnection(): Effect.Effect<PushWardTestResult> {
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey) {
      return Effect.succeed({ ok: false, detail: "Add your PushWard integration key first." });
    }
    return this.#options.client.testConnection(apiKey, this.#serverName());
  }

  /** Sends an owner-away summary or urgent alert (money, outage, security, backup) via PushWard. */
  notifyOwner(notice: WebPushOwnerNotice): void {
    if (!this.#running || !this.#options.store.isPushWardActiveFor("pushNotifications")) return;
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey) return;
    const translate = this.#translate();
    const { title, body } = notice.text(translate);
    if (
      this.#options.ownerAway &&
      !this.#options.ownerAway.allowPush(`${notice.kind}\n${notice.agentId}\n${title}`, notice.urgent)
    ) {
      return;
    }
    const hostId = this.#hostId();
    const level: PushWardNotificationLevel =
      notice.kind === "alert" && notice.urgent ? "critical" : notice.urgent ? "time-sensitive" : "active";
    const payload: PushWardNotificationPayload = {
      title: clip(title, 80),
      body: clip(redactText(body), 240),
      subtitle: this.#serverName(),
      level,
      sound: level === "critical" ? "alert" : "chime",
      thread_id: notice.agentId ? `atelier-agent-${notice.agentId}` : "atelier-owner",
      url: notice.agentId ? liveActivityAgentUrl(hostId, notice.agentId) : liveActivityNeedsYouUrl(hostId),
    };
    this.#sendNotificationForked(apiKey, payload);
  }

  /** Sends a waiting Motion ticket notice via PushWard. */
  notifyTicket(input: { agentId: string; title: string; body: string }): void {
    if (!this.#running || !this.#options.store.isPushWardActiveFor("pushNotifications")) return;
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey) return;
    if (
      this.#options.ownerAway &&
      !this.#options.ownerAway.allowPush(`input\n${input.agentId}\n${input.title}`, false)
    ) {
      return;
    }
    const hostId = this.#hostId();
    const payload: PushWardNotificationPayload = {
      title: clip(input.title, 80),
      body: clip(redactText(input.body), 240),
      subtitle: this.#serverName(),
      level: "time-sensitive",
      sound: "chime",
      thread_id: `atelier-agent-${input.agentId}`,
      url: liveActivityAgentUrl(hostId, input.agentId),
    };
    this.#sendNotificationForked(apiKey, payload);
  }

  #onSettingsChanged(): void {
    const currentKey = this.#options.store.getPushWardApiKey();
    const keyToEndWith = currentKey ?? this.#lastKnownApiKey;
    if (currentKey) this.#lastKnownApiKey = currentKey;

    if (!this.#options.store.isPushWardActiveFor("reminders")) {
      this.#clearReminderTimer();
      this.#sentReminderIds.clear();
    } else {
      this.#rescheduleReminders();
    }

    if (!this.#options.store.isPushWardActiveFor("liveActivities")) {
      this.#clearLiveActivityTimer();
      if (keyToEndWith && (this.#workspaceActivityActive || this.#waitingActivityActive)) {
        Effect.runFork(
          this.#endActiveLiveActivities(keyToEndWith).pipe(Effect.forkIn(this.#scope, { startImmediately: true })),
        );
      }
      this.#workspaceActivityActive = false;
      this.#waitingActivityActive = false;
      this.#waitingFiredAt = null;
      this.#lastWorkspaceKey = null;
      this.#lastWaitingKey = null;
    } else {
      this.#scheduleLiveActivitySync();
    }
  }

  // -----------------------------------------------------------------------------------------------
  // A) Push Notifications via PushWard
  // -----------------------------------------------------------------------------------------------

  #onAgentEvent = Effect.fn("PushWardService.onAgentEvent")(function* (this: PushWardService, event: AgentEvent) {
    if (!agentEventCanNotify(event)) return;
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey || !this.#options.store.isPushWardActiveFor("pushNotifications")) return;

    const agents = this.#options.agents.listAgents();
    const workspace = this.#options.workspace;
    const requestThread = agentEventRequestThread(event) ?? (event.type === "turn-completed" ? event.threadId : null);
    const attentionChannelId = agentEventAttentionChannel(this.#options.agents.attentionItems(), event);
    const fullChannel = workspace
      ? ((attentionChannelId ? workspace.channel(attentionChannelId) : null) ??
        (requestThread ? workspace.channelForThread(requestThread) : null))
      : null;
    const channel: AgentNotificationChannel | null = fullChannel
      ? { id: fullChannel.id, name: fullChannel.name }
      : ((attentionChannelId ? (this.#options.channelById?.(attentionChannelId) ?? null) : null) ??
        (requestThread ? (this.#options.channelForThread?.(requestThread) ?? null) : null));
    const delegator = channel ? null : inputEscalationDelegator(this.#escalations, event);

    const translate = this.#translate();
    let answer: string | null = null;
    if (event.type === "turn-completed" && event.status === "completed") {
      answer = yield* this.#readTurnAnswer(event, agents);
    }

    const notice = notificationForAgentEvent(
      event,
      agents,
      translate,
      "all",
      { reply: answer, redact: redactText },
      channel,
      delegator,
    );
    if (!notice) return;

    const { level, urgent, bodyOverride } = classifyAgentEvent(event);
    const burstKey = `${event.type}\n${notice.channelId ?? notice.agentId}\n${notice.title}`;
    if (this.#options.ownerAway && !this.#options.ownerAway.allowPush(burstKey, urgent)) {
      return;
    }

    const hostId = this.#hostId();
    const url = notice.channelId
      ? liveActivityChannelUrl(hostId, notice.channelId)
      : liveActivityAgentUrl(hostId, notice.agentId);
    const threadId = notice.channelId ? `atelier-channel-${notice.channelId}` : `atelier-agent-${notice.agentId}`;

    const payload: PushWardNotificationPayload = {
      title: clip(notice.title, 80),
      body: clip(redactText(bodyOverride ?? notice.body), 240),
      subtitle: this.#serverName(),
      level,
      sound: level === "critical" ? "alert" : "chime",
      thread_id: threadId,
      url,
    };

    yield* this.#deliverNotification(apiKey, payload);
  });

  #onChannelMessage = Effect.fn("PushWardService.onChannelMessage")(function* (
    this: PushWardService,
    event: Extract<AgentEvent, { type: "channel-message" }>,
  ) {
    const workspace = this.#options.workspace;
    const { channelId, message } = event;
    if (!workspace || message.message.status === "streaming" || this.#decidedChannelMessages.has(message.id)) return;
    this.#decidedChannelMessages.add(message.id);
    if (this.#decidedChannelMessages.size > DECIDED_LIMIT) {
      const [oldest] = this.#decidedChannelMessages;
      if (oldest !== undefined) this.#decidedChannelMessages.delete(oldest);
    }
    const now = this.#now();
    const createdAt = Date.parse(message.message.createdAt);
    if (
      !isWebPushChannelMessage(message) ||
      message.editedAt !== undefined ||
      !(now - createdAt <= WEB_PUSH_NEW_MESSAGE_MS)
    ) {
      return;
    }
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey || !this.#options.store.isPushWardActiveFor("pushNotifications")) return;

    const channel = workspace.channel(channelId);
    if (!channel) return;
    const ownerId = this.#options.ownerMemberId();
    const viewer = ownerId ? workspace.viewer(ownerId) : null;
    if (!viewer) return;
    const kind = webPushChannelKind(message, channel, viewer, (rootId) => workspace.follows(channel, viewer, rootId));
    if (!kind) return;

    const author = message.externalAuthor?.name ?? message.author.name;
    const direct = channelKind(channel) === "dm" || channel.name.length === 0;
    const burstTitle = direct ? author : channel.name;
    if (this.#options.ownerAway && !this.#options.ownerAway.allowPush(`${kind}\n${channel.id}\n${burstTitle}`, false)) {
      return;
    }

    const translate = this.#translate();
    const title = direct ? author : translate("notification.conversationTitle", { author, conversation: channel.name });
    const body = translate(
      kind === "mention"
        ? "notification.mentionedYou"
        : kind === "reply"
          ? "notification.threadReply"
          : "notification.directMessage",
    );
    const hostId = this.#hostId();
    const payload: PushWardNotificationPayload = {
      title: clip(title, 80),
      body: clip(redactText(body), 240),
      subtitle: this.#serverName(),
      level: kind === "mention" ? "time-sensitive" : "active",
      sound: "chime",
      thread_id: `atelier-channel-${channel.id}`,
      url: liveActivityChannelUrl(hostId, channel.id),
    };
    yield* this.#deliverNotification(apiKey, payload);
  });

  #readTurnAnswer = Effect.fn("PushWardService.readTurnAnswer")(function* (
    this: PushWardService,
    event: Extract<AgentEvent, { type: "turn-completed" }>,
    agents: readonly AgentSummary[],
  ) {
    if (agents.find((agent) => agent.id === event.agentId)?.threadId !== event.threadId) return null;
    const ownerId = this.#options.ownerMemberId();
    if (!ownerId) return null;
    const page = yield* this.#options.agents
      .readConversationPageFor(event.agentId, ownerId, undefined, ANSWER_PAGE_SIZE)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    const text = page ? latestTurnAnswer(page.messages, event.turnId)?.text : undefined;
    return text && !isNoUpdateAnswer(text) ? text : null;
  });

  #sendNotificationForked(apiKey: string, payload: PushWardNotificationPayload): void {
    Effect.runFork(
      this.#deliverNotification(apiKey, payload).pipe(Effect.forkIn(this.#scope, { startImmediately: true })),
    );
  }

  #deliverNotification = Effect.fn("PushWardService.deliverNotification")(function* (
    this: PushWardService,
    apiKey: string,
    payload: PushWardNotificationPayload,
  ) {
    yield* this.#options.client.sendNotification(apiKey, payload).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          this.#options.logger?.warn("PushWard notification was not sent:", toLogValue(error.message));
        }),
      ),
    );
  });

  // -----------------------------------------------------------------------------------------------
  // B) Host-Side Needs-You Periodic Reminder Scheduler
  // -----------------------------------------------------------------------------------------------

  #rescheduleReminders(): void {
    this.#clearReminderTimer();
    if (!this.#running || !this.#options.store.isPushWardActiveFor("reminders")) {
      this.#sentReminderIds.clear();
      return;
    }
    const items = this.#collectReminderItems();
    const activeKeys = new Set(
      items.map((entry) => `${entry.serverId}:${entry.item.kind}:${String(entry.item.requestId)}`),
    );
    for (const id of [...this.#sentReminderIds]) {
      const lastColon = id.lastIndexOf(":");
      const withoutPrefix = id.startsWith("needs-you:") ? id.slice("needs-you:".length, lastColon) : "";
      if (!activeKeys.has(withoutPrefix)) this.#sentReminderIds.delete(id);
    }
    if (items.length === 0) {
      this.#sentReminderIds.clear();
      return;
    }

    const now = this.#now();
    const awayState = this.#options.ownerAway?.state();
    const plan = planNeedsYouReminders({
      items,
      now,
      quietHours: awayState?.settings.quietHours ?? null,
      focusUntil: awayState?.focusUntil ?? null,
      localTimeZone: awayState?.systemTimezone,
    }).filter((entry) => !this.#sentReminderIds.has(entry.id));

    const next = plan[0];
    if (!next) return;
    const delay = Math.min(Math.max(0, next.at - now), MAX_TIMER_DELAY_MS);
    this.#reminderTimer = setTimeout(() => {
      this.#reminderTimer = null;
      Effect.runFork(this.#fireDueReminders().pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
    }, delay);
    this.#reminderTimer.unref?.();
  }

  #fireDueReminders = Effect.fn("PushWardService.fireDueReminders")(function* (this: PushWardService) {
    if (!this.#running || !this.#options.store.isPushWardActiveFor("reminders")) {
      this.#sentReminderIds.clear();
      return;
    }
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey) return;

    const items = this.#collectReminderItems();
    if (items.length === 0) {
      this.#sentReminderIds.clear();
      return;
    }

    const now = this.#now();
    const awayState = this.#options.ownerAway?.state();
    // Plan from slightly before `now` so the minute-aligned reminder that just became due is included.
    const plan = planNeedsYouReminders({
      items,
      now: now - 65_000,
      quietHours: awayState?.settings.quietHours ?? null,
      focusUntil: awayState?.focusUntil ?? null,
      localTimeZone: awayState?.systemTimezone,
    }).filter((entry) => entry.at <= now && !this.#sentReminderIds.has(entry.id));

    if (plan.length > 0) {
      for (const due of plan) this.#sentReminderIds.add(due.id);
      const agentsById = new Map(this.#options.agents.listAgents().map((agent) => [agent.id, agent.name]));
      const names = items.map((entry) => agentsById.get(entry.item.agentId) ?? "Atelier");
      const anyUrgent = plan.some((entry) => entry.urgent);
      const payload = this.#buildReminderPayload(items.length, names, anyUrgent, plan);
      yield* this.#deliverNotification(apiKey, payload);
    }

    this.#rescheduleReminders();
  });

  #collectReminderItems(): NeedsYouReminderItem[] {
    const serverId = this.#hostId();
    const items: NeedsYouReminderItem[] = this.#options.agents.attentionItems().map((item) => ({
      serverId,
      item,
    }));
    const seen = new Set(items.map((entry) => agentAttentionKey(entry.item)));
    for (const decision of this.#options.pendingDecisions?.() ?? []) {
      if (decision.status !== "pending") continue;
      const agentId = decision.requestedBy ?? decision.spaceId;
      const synthetic: AgentAttentionItem = {
        kind: "form",
        requestId: `decision:${decision.id}`,
        agentId,
        threadId: decision.loopId,
        turnId: decision.itemId,
        createdAt: new Date(decision.createdAt).toISOString(),
        summary: decision.title,
        decision: true,
      };
      if (seen.has(agentAttentionKey(synthetic))) continue;
      items.push({ serverId, item: synthetic });
    }
    return items;
  }

  #buildReminderPayload(
    waitingCount: number,
    agentNames: readonly string[],
    urgent: boolean,
    due: readonly NeedsYouReminder[],
  ): PushWardNotificationPayload {
    const compactNames = formatCompactNameList(agentNames, 3);
    const title =
      waitingCount === 1
        ? `${compactNames || "An agent"} is still waiting on you`
        : `${waitingCount} requests are waiting on you`;
    const firstSummary = due[0]?.item.plain?.asks ?? due[0]?.item.summary;
    const body =
      waitingCount === 1 && firstSummary
        ? firstSummary
        : compactNames
          ? `Waiting for your response: ${compactNames}.`
          : "Open Atelier to review pending permissions and questions.";
    return {
      title: clip(title, 80),
      body: clip(redactText(body), 240),
      subtitle: this.#serverName(),
      level: urgent ? "time-sensitive" : "active",
      sound: urgent ? "alert" : "chime",
      thread_id: "atelier-needs-you",
      url: liveActivityNeedsYouUrl(this.#hostId()),
    };
  }

  #clearReminderTimer(): void {
    if (this.#reminderTimer) clearTimeout(this.#reminderTimer);
    this.#reminderTimer = null;
  }

  // -----------------------------------------------------------------------------------------------
  // C) Enhanced Live Activities via PushWard
  // -----------------------------------------------------------------------------------------------

  #scheduleLiveActivitySync(): void {
    if (!this.#running || !this.#options.store.isPushWardActiveFor("liveActivities")) return;
    if (this.#liveActivityTimer) return;
    this.#liveActivityTimer = setTimeout(() => {
      this.#liveActivityTimer = null;
      Effect.runFork(this.#syncLiveActivities().pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
    }, LIVE_ACTIVITY_DEBOUNCE_MS);
    this.#liveActivityTimer.unref?.();
  }

  #clearLiveActivityTimer(): void {
    if (this.#liveActivityTimer) clearTimeout(this.#liveActivityTimer);
    this.#liveActivityTimer = null;
  }

  #syncLiveActivities = Effect.fn("PushWardService.syncLiveActivities")(function* (this: PushWardService) {
    if (!this.#running || !this.#options.store.isPushWardActiveFor("liveActivities")) return;
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey) return;

    const hostId = this.#hostId();
    const summary = buildHostLiveActivitySpaceSummary({
      serverId: hostId,
      snapshot: this.#options.agents.getRuntimeSnapshot(),
      attentionItems: this.#options.agents.attentionItems(),
      pendingDecisions: this.#options.pendingDecisions?.(),
      spaces: this.#options.spaces?.() ?? null,
      channels: this.#options.channels?.(),
      preferredSpaceId: this.#options.preferredSpaceId?.() ?? null,
    });

    const shortId = shortSlugId(hostId);
    const serverName = this.#serverName();
    const workspaceSpec: PushWardActivitySpec = {
      slug: `atelier-space-${shortId}`,
      name: `${serverName} · Agents`,
      priority: 7,
      stale_ttl: 300,
      ended_ttl: 60,
      dismissal_ttl: 600,
    };
    const waitingSpec: PushWardActivitySpec = {
      slug: `atelier-waiting-${shortId}`,
      name: `${serverName} · Needs you`,
      priority: 9,
      stale_ttl: 600,
      ended_ttl: 60,
      dismissal_ttl: 300,
    };

    // 1. Workspace board activity
    if (summary.totalRunningCount > 0 || summary.waitingCount > 0) {
      const content = buildWorkspaceBoardContent(hostId, summary);
      const patch: PushWardActivityPatch = { state: "ongoing", content };
      const serialized = JSON.stringify(patch);
      if (serialized !== this.#lastWorkspaceKey) {
        const ok = yield* this.#ensureAndPatchActivity(apiKey, workspaceSpec, patch);
        if (ok) {
          this.#workspaceActivityActive = true;
          this.#lastWorkspaceKey = serialized;
        }
      }
    } else if (this.#workspaceActivityActive) {
      const endPatch: PushWardActivityPatch = { state: "ended" };
      const ok = yield* this.#patchActivityOnly(apiKey, workspaceSpec.slug, endPatch);
      if (ok) {
        this.#workspaceActivityActive = false;
        this.#lastWorkspaceKey = null;
      }
    }

    // 2. Permissions / Waiting alert activity
    if (summary.waitingCount > 0) {
      this.#waitingFiredAt ??= this.#now();
      const content = buildWaitingAlertContent(summary, this.#waitingFiredAt);
      const quiet = this.#options.ownerAway?.quietNow() !== null && this.#options.ownerAway !== undefined;
      const anyOwnerOnly = summary.waitingAgents.some((agent) => agent.ownerOnly);
      const patch: PushWardActivityPatch = {
        state: "ongoing",
        ...(!this.#waitingActivityActive && !quiet ? { sound: anyOwnerOnly ? "alert" : "chime" } : {}),
        content,
      };
      const serialized = JSON.stringify(content);
      if (serialized !== this.#lastWaitingKey) {
        const ok = yield* this.#ensureAndPatchActivity(apiKey, waitingSpec, patch);
        if (ok) {
          this.#waitingActivityActive = true;
          this.#lastWaitingKey = serialized;
        }
      }
    } else if (this.#waitingActivityActive) {
      const endPatch: PushWardActivityPatch = { state: "ended" };
      const ok = yield* this.#patchActivityOnly(apiKey, waitingSpec.slug, endPatch);
      if (ok) {
        this.#waitingActivityActive = false;
        this.#waitingFiredAt = null;
        this.#lastWaitingKey = null;
      }
    }
  });

  #endActiveLiveActivities = Effect.fn("PushWardService.endActiveLiveActivities")(function* (
    this: PushWardService,
    apiKey: string,
  ) {
    const shortId = shortSlugId(this.#hostId());
    if (this.#workspaceActivityActive) {
      yield* this.#patchActivityOnly(apiKey, `atelier-space-${shortId}`, { state: "ended" });
    }
    if (this.#waitingActivityActive) {
      yield* this.#patchActivityOnly(apiKey, `atelier-waiting-${shortId}`, { state: "ended" });
    }
  });

  #ensureAndPatchActivity = Effect.fn("PushWardService.ensureAndPatchActivity")(function* (
    this: PushWardService,
    apiKey: string,
    spec: PushWardActivitySpec,
    patch: PushWardActivityPatch,
  ): Effect.fn.Return<boolean> {
    return yield* Effect.gen({ self: this }, function* () {
      yield* this.#options.client.ensureActivity(apiKey, spec);
      yield* this.#options.client.patchActivity(apiKey, spec.slug, patch, spec);
      return true;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          this.#options.logger?.warn("PushWard Live Activity update failed:", toLogValue(error.message));
          return false;
        }),
      ),
    );
  });

  #patchActivityOnly = Effect.fn("PushWardService.patchActivityOnly")(function* (
    this: PushWardService,
    apiKey: string,
    slug: string,
    patch: PushWardActivityPatch,
  ): Effect.fn.Return<boolean> {
    return yield* this.#options.client.patchActivity(apiKey, slug, patch).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.sync(() => {
          this.#options.logger?.warn("PushWard Live Activity end failed:", toLogValue(error.message));
          return false;
        }),
      ),
    );
  });

  #hostId(): string {
    return this.#options.hostId()?.trim() || FALLBACK_SERVER_ID;
  }

  #serverName(): string {
    return this.#options.serverName().trim() || "Atelier";
  }

  #translate() {
    return translateFor(resolveLocale("system", this.#options.locale?.() ?? "en"));
  }
}

function classifyAgentEvent(event: AgentEvent): {
  level: PushWardNotificationLevel;
  urgent: boolean;
  bodyOverride: string | null;
} {
  if (event.type === "approval") {
    const trustCard = parseTrustApprovalCard(event.approval.command);
    const isMoneyOrPermissions = Boolean(trustCard?.amount) || event.approval.kind === "permissions";
    const bodyOverride = trustCard?.purpose
      ? trustCard.amount
        ? `${trustCard.purpose} (${trustCard.amount})`
        : trustCard.purpose
      : trustCard && trustCard.action.length > 0
        ? plainTrustAction(trustCard.action[0] ?? "").shown
        : (event.approval.reason ?? "Needs your permission to continue.");
    return {
      level: isMoneyOrPermissions ? "critical" : "time-sensitive",
      urgent: isMoneyOrPermissions,
      bodyOverride,
    };
  }
  if (event.type === "prompt") {
    const firstQuestion = event.questions[0];
    return {
      level: "time-sensitive",
      urgent: false,
      bodyOverride: firstQuestion && !firstQuestion.isSecret ? firstQuestion.question : "Has a question for you.",
    };
  }
  if (event.type === "browser-takeover-requested") {
    return {
      level: "time-sensitive",
      urgent: false,
      bodyOverride: event.request.reason || "Needs your help in the browser.",
    };
  }
  if (event.type === "error" || (event.type === "turn-completed" && event.status !== "completed")) {
    return {
      level: "time-sensitive",
      urgent: false,
      bodyOverride: null,
    };
  }
  return {
    level: "active",
    urgent: false,
    bodyOverride: null,
  };
}

function buildWorkspaceBoardContent(hostId: string, summary: LiveActivitySpaceSummary): PushWardBoardContent {
  const displayRunning = summary.spaceRunningCount > 0 ? summary.spaceRunningAgents : summary.allRunningAgents;
  const firstRunning = displayRunning[0];
  const runningValue = summary.spaceRunningCount > 0 ? summary.spaceRunningCount : summary.totalRunningCount;
  const activeNames = formatCompactNameList(
    displayRunning.map((agent) => agent.name),
    2,
  );
  const tiles: PushWardBoardTile[] = [
    {
      label: clip(summary.latestSpaceName, 24),
      value: String(runningValue),
      unit: "running",
      icon: "cpu",
      color: "#B4441F",
    },
    {
      label: "Waiting",
      value: String(summary.waitingCount),
      icon: "checkmark.shield",
      color: summary.waitingCount > 0 ? "#D97706" : "#2F7A47",
    },
    {
      label: "Active",
      value: activeNames || "Idle",
      icon: "person.2",
    },
  ];
  if (summary.waitingCount > 0) {
    tiles.push({
      label: "Needs you",
      value: formatCompactNameList(
        summary.waitingAgents.map((agent) => agent.name),
        2,
      ),
      color: "#D97706",
    });
  } else if (firstRunning) {
    tiles.push({
      label: clip(firstRunning.name, 20),
      value: clip(firstRunning.task || "Working", 24),
    });
  }
  return {
    template: "board",
    accent_color: "#B4441F",
    icon: "sparkles",
    tap_action: {
      type: "open_url",
      url: summary.waitingCount > 0 ? liveActivityNeedsYouUrl(hostId) : (firstRunning?.url ?? LIVE_ACTIVITY_LIST_URL),
    },
    tiles,
  };
}

function buildWaitingAlertContent(summary: LiveActivitySpaceSummary, firedAt: number): PushWardAlertContent {
  const firstWaiting = summary.waitingAgents[0];
  const anyOwnerOnly = summary.waitingAgents.some((agent) => agent.ownerOnly);
  const names = formatCompactNameList(
    summary.waitingAgents.map((agent) => agent.name),
    3,
  );
  const state = names ? `${summary.waitingCount} waiting: ${names}` : `${summary.waitingCount} waiting`;
  const subtitle = firstWaiting
    ? clip(firstWaiting.title || firstWaiting.detail || "Needs your response", 80)
    : "Needs your response";
  return {
    template: "alert",
    severity: anyOwnerOnly ? "critical" : "warning",
    state: clip(state, 80),
    subtitle,
    icon: "checkmark.shield.fill",
    accent_color: "#D97706",
    fired_at: new Date(firedAt).toISOString(),
    tap_action: {
      type: "open_url",
      url: firstWaiting?.url ?? liveActivityNeedsYouUrl(),
    },
  };
}

function shortSlugId(hostId: string): string {
  const cleaned = hostId
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, "")
    .slice(0, 12);
  return cleaned || "local";
}

function clip(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  const characters = Array.from(normalized);
  return characters.length > maxLength ? `${characters.slice(0, maxLength - 1).join("")}…` : normalized;
}
