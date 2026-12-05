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
  type NotificationRules,
  type WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import type { PushWardTestResult } from "@openbot/contracts/team-protocol/notification-modes-v1";
import { type AppTranslate, resolveLocale, translateFor } from "@openbot/i18n";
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
  type LiveActivityUrgency,
  type LiveActivityWaitingAgent,
  liveActivityAgentUrl,
  liveActivityChannelUrl,
  liveActivityHueColor,
  liveActivityNeedsYouUrl,
  liveActivityWaitingUrgency,
} from "@openbot/team-client/live-activity-space";
import {
  type NeedsYouReminder,
  type NeedsYouReminderItem,
  planNeedsYouReminders,
} from "@openbot/team-client/needs-you-reminders";
import {
  notificationRulesAllow,
  notificationRulesAwayAfterMs,
  notificationTargetForAgentEvent,
} from "@openbot/team-client/notification-rules";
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
  PushWardQuota,
} from "./pushward-client";
import type { TeamApiAgents } from "./team-api/dependencies";
import type { WebPushOwnerNotice, WebPushWorkspace } from "./web-push";
import { isWebPushChannelMessage, WEB_PUSH_NEW_MESSAGE_MS, webPushChannelKind } from "./web-push-routing";

const LIVE_ACTIVITY_DEBOUNCE_MS = 1_500;
const LIVE_ACTIVITY_TICK_MS = 30_000;
/** Agents must be at work this long before the "Working" card starts, so short runs never show. */
const WORK_START_AFTER_MS = 60_000;
/** The "Working" card ends after this long with nobody at work, so back-to-back turns share a card. */
const WORK_END_AFTER_MS = 45_000;
const WORK_COUNT_UPDATE_MS = 3 * 60_000;
const WORK_DETAIL_UPDATE_MS = 15 * 60_000;
const NEEDS_UPDATE_MS = 60_000;
/** Updates kept back from "Working" so a "Needs you" card can still start and end. */
const WORK_HEADROOM = 2;
const QUOTA_REFRESH_MS = 15 * 60_000;
/** Updates allowed ahead of an even monthly pace. */
const QUOTA_BURST = 6;
const FREE_UPDATE_LIMIT = 250;
/** Ended cards are kept (not recreated) for a week: creating a card spends an update too. */
const KEEP_ENDED_SECONDS = 7 * 24 * 60 * 60;
const WORK_SLUG_PREFIX = "atelier-work-";
const NEEDS_SLUG_PREFIX = "atelier-needs-";
const LEGACY_SLUG_PREFIXES = ["atelier-space-", "atelier-waiting-"] as const;
/** Atelier's accent (the dark-theme terracotta, readable on light and dark Lock Screens). */
const BRAND_ACCENT = "#EC8358";
const DONE_COLOR = "#34C759";
const SEVERITY_COLOR: Readonly<Record<LiveActivityUrgency, string>> = {
  info: BRAND_ACCENT,
  warning: "#FF9500",
  critical: "#FF3B30",
};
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
  ownerRules?: () => NotificationRules | null;
  awayAfterMs?: number;
  atComputer?: (awayAfterMs: number, event?: AgentEvent | null) => boolean;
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
  #liveActivityTick: ReturnType<typeof setTimeout> | null = null;
  #work: LiveCard = idleCard();
  #needs: LiveCard = idleCard();
  #needsFiredAt: number | null = null;
  #workRunningSince: number | null = null;
  #workIdleSince: number | null = null;
  #workStartedAt: number | null = null;
  #workCount = 0;
  readonly #workAgentIds = new Set<string>();
  #quota: PushWardQuota | null = null;
  #quotaKey: string | null = null;
  #quotaReadAt = 0;
  #reconciledKey: string | null = null;
  #syncing = false;
  #syncAgain = false;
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
    return this.#options.client.testConnection(apiKey, this.#serverName(), liveActivityNeedsYouUrl(this.#hostId()));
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
      if (keyToEndWith && this.#activeCards() > 0) {
        Effect.runFork(
          this.#endActiveLiveActivities(keyToEndWith).pipe(Effect.forkIn(this.#scope, { startImmediately: true })),
        );
      }
      this.#work = idleCard();
      this.#needs = idleCard();
      this.#needsFiredAt = null;
      this.#workRunningSince = null;
      this.#workIdleSince = null;
      this.#workStartedAt = null;
      this.#workAgentIds.clear();
      this.#reconciledKey = null;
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

    const now = this.#now();
    const rules = this.#options.ownerRules?.() ?? null;
    if (rules) {
      const target = notificationTargetForAgentEvent(event, notice.agentId);
      if (!target || !notificationRulesAllow(rules, { ...target, channelId: notice.channelId ?? null }, "phone", now)) {
        return;
      }
    }
    const awayAfterMs = rules ? notificationRulesAwayAfterMs(rules) : (this.#options.awayAfterMs ?? 0);
    if (awayAfterMs !== null && awayAfterMs > 0 && this.#options.atComputer?.(awayAfterMs, event)) {
      return;
    }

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

    const rules = this.#options.ownerRules?.() ?? null;
    if (
      rules &&
      !notificationRulesAllow(
        rules,
        {
          kind: "channel",
          agentId: message.author.kind === "member" ? null : message.author.id,
          channelId: channel.id,
        },
        "phone",
        now,
      )
    ) {
      return;
    }
    const awayAfterMs = rules ? notificationRulesAwayAfterMs(rules) : (this.#options.awayAfterMs ?? 0);
    if (awayAfterMs !== null && awayAfterMs > 0 && this.#options.atComputer?.(awayAfterMs, event)) {
      return;
    }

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
      thread_id: "atelier-needs-you",
      url: liveActivityNeedsYouUrl(this.#hostId()),
    };
  }

  #clearReminderTimer(): void {
    if (this.#reminderTimer) clearTimeout(this.#reminderTimer);
    this.#reminderTimer = null;
  }

  // -----------------------------------------------------------------------------------------------
  // C) Live Activities via PushWard
  //
  // At most two cards: "Working" (a board of the agents at work) and "Needs you" (an alert for the
  // requests waiting on the owner). Every write to PushWard spends one of the account's monthly Live
  // Activity updates (250 on the free plan), so updates follow an even monthly pace with a small
  // burst, short runs never start a card, and cosmetic changes wait. Ends always go out.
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
    if (this.#liveActivityTick) clearTimeout(this.#liveActivityTick);
    this.#liveActivityTick = null;
  }

  /** Looks again later while a card is up or about to start: start delays, ends, rising urgency, pacing. */
  #scheduleLiveActivityTick(): void {
    if (this.#liveActivityTick) return;
    if (!this.#work.active && !this.#needs.active && this.#workRunningSince === null) return;
    this.#liveActivityTick = setTimeout(() => {
      this.#liveActivityTick = null;
      this.#scheduleLiveActivitySync();
    }, LIVE_ACTIVITY_TICK_MS);
    this.#liveActivityTick.unref?.();
  }

  #syncLiveActivities = Effect.fn("PushWardService.syncLiveActivities")(function* (this: PushWardService) {
    if (!this.#running || !this.#options.store.isPushWardActiveFor("liveActivities")) return;
    const apiKey = this.#options.store.getPushWardApiKey();
    if (!apiKey) return;
    if (this.#syncing) {
      this.#syncAgain = true;
      return;
    }
    this.#syncing = true;
    yield* this.#syncLiveActivitiesOnce(apiKey).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          this.#syncing = false;
          if (this.#syncAgain) {
            this.#syncAgain = false;
            this.#scheduleLiveActivitySync();
          }
          this.#scheduleLiveActivityTick();
        }),
      ),
    );
  });

  #syncLiveActivitiesOnce = Effect.fn("PushWardService.syncLiveActivitiesOnce")(function* (
    this: PushWardService,
    apiKey: string,
  ) {
    const hostId = this.#hostId();
    const shortId = shortSlugId(hostId);
    yield* this.#reconcileLiveActivities(apiKey, shortId);
    yield* this.#refreshQuota(apiKey);

    const now = this.#now();
    const summary = buildHostLiveActivitySpaceSummary({
      serverId: hostId,
      snapshot: this.#options.agents.getRuntimeSnapshot(),
      attentionItems: this.#options.agents.attentionItems(),
      pendingDecisions: this.#options.pendingDecisions?.(),
      spaces: this.#options.spaces?.() ?? null,
      channels: this.#options.channels?.(),
      preferredSpaceId: this.#options.preferredSpaceId?.() ?? null,
    });
    const translate = this.#translate();
    const quiet = this.#options.ownerAway !== undefined && this.#options.ownerAway.quietNow() !== null;
    yield* this.#syncNeedsCard(apiKey, hostId, shortId, summary, now, quiet, translate);
    yield* this.#syncWorkCard(apiKey, shortId, summary, now, quiet, translate);
  });

  #syncNeedsCard = Effect.fn("PushWardService.syncNeedsCard")(function* (
    this: PushWardService,
    apiKey: string,
    hostId: string,
    shortId: string,
    summary: LiveActivitySpaceSummary,
    now: number,
    quiet: boolean,
    translate: AppTranslate,
  ) {
    const card = this.#needs;
    const slug = `${NEEDS_SLUG_PREFIX}${shortId}`;
    if (summary.waitingCount === 0) {
      this.#needsFiredAt = null;
      if (!card.active) return;
      const done = buildNeedsDoneContent(hostId, translate, card.firedAt ?? now);
      if (yield* this.#patchActivityOnly(apiKey, slug, { state: "ended", content: done })) {
        this.#spent();
        this.#needs = idleCard();
      }
      return;
    }
    this.#needsFiredAt ??= now;
    const firedAt = summary.oldestWaitingAt ?? this.#needsFiredAt;
    const urgency = liveActivityWaitingUrgency(summary, now);
    const content = buildNeedsContent(hostId, summary, urgency, firedAt, translate);
    const key = JSON.stringify(content);
    if (!card.active) {
      if (!this.#canSpend(now, 1 + this.#activeCards())) return;
      const anyOwnerOnly = summary.waitingAgents.some((agent) => agent.ownerOnly);
      const patch: PushWardActivityPatch = {
        state: "ongoing",
        ...(quiet ? {} : { sound: anyOwnerOnly ? "alert" : "chime" }),
        content,
      };
      if (yield* this.#ensureAndPatchActivity(apiKey, needsSpec(slug, translate), patch)) {
        this.#spent();
        this.#needs = { active: true, key, lastWriteAt: now, firedAt };
      }
      return;
    }
    if (key === card.key || now - card.lastWriteAt < NEEDS_UPDATE_MS) return;
    if (!this.#canSpend(now, this.#activeCards())) return;
    if (yield* this.#ensureAndPatchActivity(apiKey, needsSpec(slug, translate), { state: "ongoing", content })) {
      this.#spent();
      this.#needs = { active: true, key, lastWriteAt: now, firedAt };
    }
  });

  #syncWorkCard = Effect.fn("PushWardService.syncWorkCard")(function* (
    this: PushWardService,
    apiKey: string,
    shortId: string,
    summary: LiveActivitySpaceSummary,
    now: number,
    quiet: boolean,
    translate: AppTranslate,
  ) {
    const card = this.#work;
    const slug = `${WORK_SLUG_PREFIX}${shortId}`;
    if (summary.totalRunningCount === 0) {
      this.#workRunningSince = null;
      if (!card.active) {
        this.#workAgentIds.clear();
        this.#workStartedAt = null;
        return;
      }
      this.#workIdleSince ??= now;
      if (now - this.#workIdleSince < WORK_END_AFTER_MS) return;
      const startedAt = this.#workStartedAt ?? this.#workIdleSince;
      const done = buildWorkDoneContent(this.#workAgentIds.size, this.#workIdleSince - startedAt, translate);
      if (yield* this.#patchActivityOnly(apiKey, slug, { state: "ended", content: done })) {
        this.#spent();
        this.#work = idleCard();
        this.#workIdleSince = null;
        this.#workStartedAt = null;
        this.#workAgentIds.clear();
      }
      return;
    }
    this.#workIdleSince = null;
    this.#workRunningSince ??= now;
    for (const agent of summary.allRunningAgents) this.#workAgentIds.add(agent.agentId);
    const content = buildWorkContent(summary, translate);
    const key = JSON.stringify(content);
    if (!card.active) {
      // Short runs never start a card, and a night of routines does not light up the Lock Screen.
      if (now - this.#workRunningSince < WORK_START_AFTER_MS || quiet) return;
      if (!this.#canSpend(now, 1 + this.#activeCards() + WORK_HEADROOM)) return;
      if (yield* this.#ensureAndPatchActivity(apiKey, workSpec(slug, translate), { state: "ongoing", content })) {
        this.#spent();
        this.#workStartedAt ??= this.#workRunningSince;
        this.#work = { active: true, key, lastWriteAt: now, firedAt: null };
        this.#workCount = summary.totalRunningCount;
      }
      return;
    }
    if (key === card.key) return;
    const wait = summary.totalRunningCount !== this.#workCount ? WORK_COUNT_UPDATE_MS : WORK_DETAIL_UPDATE_MS;
    if (now - card.lastWriteAt < wait || !this.#canSpend(now, this.#activeCards() + WORK_HEADROOM)) return;
    if (yield* this.#ensureAndPatchActivity(apiKey, workSpec(slug, translate), { state: "ongoing", content })) {
      this.#spent();
      this.#workStartedAt ??= now;
      this.#work = { active: true, key, lastWriteAt: now, firedAt: null };
      this.#workCount = summary.totalRunningCount;
    }
  });

  /**
   * Once per key, finds the cards a previous run left on the phone: ours are taken over (and ended
   * if nothing is happening), and the old per-space and per-permission cards are ended.
   */
  #reconcileLiveActivities = Effect.fn("PushWardService.reconcileLiveActivities")(function* (
    this: PushWardService,
    apiKey: string,
    shortId: string,
  ) {
    if (this.#reconciledKey === apiKey) return;
    const ongoing = yield* this.#options.client.listOngoingActivities(apiKey).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          this.#options.logger?.warn("PushWard Live Activity list failed:", toLogValue(error.message));
          return null;
        }),
      ),
    );
    if (ongoing === null) return;
    this.#reconciledKey = apiKey;
    for (const activity of ongoing) {
      if (activity.slug === `${WORK_SLUG_PREFIX}${shortId}`) {
        this.#work = { active: true, key: null, lastWriteAt: 0, firedAt: null };
        this.#workStartedAt ??= this.#now();
      } else if (activity.slug === `${NEEDS_SLUG_PREFIX}${shortId}`) {
        this.#needs = { active: true, key: null, lastWriteAt: 0, firedAt: null };
      } else if (LEGACY_SLUG_PREFIXES.some((prefix) => activity.slug === `${prefix}${shortId}`)) {
        if (yield* this.#patchActivityOnly(apiKey, activity.slug, { state: "ended", dismissal_ttl: 0 })) this.#spent();
      }
    }
  });

  /** Reads the monthly update allowance every 15 minutes; free-plan pacing when PushWard does not say. */
  #refreshQuota = Effect.fn("PushWardService.refreshQuota")(function* (this: PushWardService, apiKey: string) {
    const now = this.#now();
    const fresh = this.#quota !== null && this.#quotaKey === apiKey && now - this.#quotaReadAt < QUOTA_REFRESH_MS;
    if (fresh && this.#quota !== null && now < this.#quota.resetsAt) return;
    this.#quotaReadAt = now;
    this.#quotaKey = apiKey;
    const quota = yield* this.#options.client.readQuota(apiKey).pipe(Effect.catch(() => Effect.succeed(null)));
    if (quota) {
      this.#quota = quota;
    } else if (this.#quota === null || now >= this.#quota.resetsAt) {
      this.#quota = { used: 0, limit: FREE_UPDATE_LIMIT, resetsAt: nextMonthStartUtc(now) };
    }
  });

  /**
   * True when spending one more update keeps the month on pace: the updates used so far, plus this
   * one and `reserve` more (the ends still owed), stay under an even share of the monthly allowance
   * for the time gone, plus a small burst.
   */
  #canSpend(now: number, reserve: number): boolean {
    const quota = this.#quota;
    if (!quota) return true;
    const periodEnd = quota.resetsAt;
    const periodStart = monthBeforeUtc(periodEnd);
    const elapsed = Math.min(1, Math.max(0, (now - periodStart) / Math.max(1, periodEnd - periodStart)));
    const allowed = Math.min(quota.limit, quota.limit * elapsed + QUOTA_BURST);
    return quota.used + 1 + reserve <= allowed;
  }

  #spent(): void {
    if (this.#quota) this.#quota.used += 1;
  }

  #activeCards(): number {
    return Number(this.#work.active) + Number(this.#needs.active);
  }

  #endActiveLiveActivities = Effect.fn("PushWardService.endActiveLiveActivities")(function* (
    this: PushWardService,
    apiKey: string,
  ) {
    const shortId = shortSlugId(this.#hostId());
    if (this.#work.active) {
      yield* this.#patchActivityOnly(apiKey, `${WORK_SLUG_PREFIX}${shortId}`, { state: "ended", dismissal_ttl: 0 });
    }
    if (this.#needs.active) {
      yield* this.#patchActivityOnly(apiKey, `${NEEDS_SLUG_PREFIX}${shortId}`, { state: "ended", dismissal_ttl: 0 });
    }
  });

  /** Patches a card, creating it first only when PushWard answers 404 (a create spends an update too). */
  #ensureAndPatchActivity = Effect.fn("PushWardService.ensureAndPatchActivity")(function* (
    this: PushWardService,
    apiKey: string,
    spec: PushWardActivitySpec,
    patch: PushWardActivityPatch,
  ): Effect.fn.Return<boolean> {
    return yield* this.#options.client.patchActivity(apiKey, spec.slug, patch, spec).pipe(
      Effect.as(true),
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
          // The card is already gone on PushWard's side: nothing is left on the phone to end.
          if (error.status === 404) return true;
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

interface LiveCard {
  active: boolean;
  /** The content last sent, to skip writes that change nothing. */
  key: string | null;
  lastWriteAt: number;
  firedAt: number | null;
}

function idleCard(): LiveCard {
  return { active: false, key: null, lastWriteAt: 0, firedAt: null };
}

function workSpec(slug: string, translate: AppTranslate): PushWardActivitySpec {
  return {
    slug,
    name: translate("notification.liveActivity.work.name"),
    priority: 6,
    stale_ttl: 4 * 60 * 60,
    ended_ttl: KEEP_ENDED_SECONDS,
    dismissal_ttl: 120,
  };
}

function needsSpec(slug: string, translate: AppTranslate): PushWardActivitySpec {
  return {
    slug,
    name: translate("notification.liveActivity.needs.name"),
    priority: 9,
    stale_ttl: 8 * 60 * 60,
    ended_ttl: KEEP_ENDED_SECONDS,
    dismissal_ttl: 60,
  };
}

/**
 * The "Working" board: the agent count, then up to three agents at work, each tile tinted with the
 * agent's color and opening its chat. The Dynamic Island shows the sparkles and the count.
 */
function buildWorkContent(summary: LiveActivitySpaceSummary, translate: AppTranslate): PushWardBoardContent {
  const agents = summary.allRunningAgents;
  const count = summary.totalRunningCount;
  const spaceCount = new Set(agents.map((agent) => agent.spaceId)).size;
  const state =
    spaceCount <= 1
      ? translate("notification.liveActivity.work.inSpace", { space: agents[0]?.spaceName ?? summary.latestSpaceName })
      : translate("notification.liveActivity.work.inSpaces", { count: spaceCount });
  const tiles: PushWardBoardTile[] = [
    {
      label: translate("notification.liveActivity.work.agents"),
      value: String(count),
      icon: "bolt.fill",
      color: BRAND_ACCENT,
      url_action: { url: LIVE_ACTIVITY_LIST_URL },
    },
  ];
  for (const agent of agents.slice(0, 3)) {
    tiles.push({
      label: clip(redactText(agent.task) || agent.spaceName, 32),
      value: clip(agent.name, 16),
      icon: "person.fill",
      color: liveActivityHueColor(agent.avatarHue),
      url_action: { url: agent.url },
    });
  }
  const only = count === 1 ? agents[0] : undefined;
  return {
    template: "board",
    state: clip(state, 60),
    subtitle: null,
    icon: "sparkles",
    accent_color: BRAND_ACCENT,
    compact_label: null,
    compact_trailing_label: clip(String(count), 4),
    compact_trailing_icon: null,
    url_action: null,
    tap_action: { url: only ? only.url : LIVE_ACTIVITY_LIST_URL },
    tiles,
  };
}

/** The last frame of the "Working" board, left briefly on the Lock Screen: how many agents and how long. */
function buildWorkDoneContent(agentCount: number, durationMs: number, translate: AppTranslate): PushWardBoardContent {
  return {
    template: "board",
    state: translate("notification.liveActivity.work.done"),
    subtitle: null,
    icon: "checkmark.circle.fill",
    accent_color: DONE_COLOR,
    compact_label: null,
    compact_trailing_label: null,
    compact_trailing_icon: "checkmark",
    url_action: null,
    tap_action: { url: LIVE_ACTIVITY_LIST_URL },
    tiles: [
      {
        label: translate("notification.liveActivity.work.agents"),
        value: String(Math.max(1, agentCount)),
        icon: "person.2.fill",
        color: DONE_COLOR,
      },
      {
        label: translate("notification.liveActivity.work.took"),
        value: clip(formatDuration(durationMs, translate), 16),
        icon: "clock.fill",
        color: DONE_COLOR,
      },
    ],
  };
}

/**
 * The "Needs you" alert: the badge counts the requests, the main line is the most important one,
 * the band and the Dynamic Island count the time since the oldest, and the color rises from the
 * brand color to amber after 15 minutes and red after an hour (red at once for money or keys).
 */
function buildNeedsContent(
  hostId: string,
  summary: LiveActivitySpaceSummary,
  urgency: LiveActivityUrgency,
  firedAt: number,
  translate: AppTranslate,
): PushWardAlertContent {
  const first = summary.waitingAgents[0];
  const count = summary.waitingCount;
  const title = first ? redactText(first.title || first.detail) : "";
  const state = first
    ? translate("notification.liveActivity.needs.item", { name: first.name, title })
    : translate("notification.liveActivity.needs.pending", { count });
  const others = formatCompactNameList(
    summary.waitingAgents.slice(1).map((agent) => agent.name),
    3,
  );
  const detail = first ? redactText(first.detail) : "";
  const subtitle =
    count > 1
      ? translate("notification.liveActivity.needs.more", { count: count - 1, names: others })
      : detail && detail !== title
        ? detail
        : (first?.spaceName ?? "");
  const needsYouUrl = liveActivityNeedsYouUrl(hostId);
  return {
    template: "alert",
    severity: urgency,
    severity_label: clip(translate("notification.liveActivity.needs.pending", { count }), 40),
    progress: 0,
    state: clip(state, 90),
    subtitle: subtitle ? clip(subtitle, 90) : null,
    icon: needsIcon(first),
    accent_color: SEVERITY_COLOR[urgency],
    fired_at: Math.floor(firedAt / 1000),
    compact_label: null,
    compact_trailing_label: null,
    compact_trailing_icon: null,
    tap_action: { url: count === 1 && first ? first.url : needsYouUrl },
    url_action: {
      url: needsYouUrl,
      title: translate("notification.liveActivity.needs.review"),
      icon: "checkmark.circle",
    },
  };
}

function buildNeedsDoneContent(hostId: string, translate: AppTranslate, firedAt: number): PushWardAlertContent {
  return {
    template: "alert",
    severity: "info",
    severity_label: translate("notification.liveActivity.needs.doneBadge"),
    progress: 1,
    state: translate("notification.liveActivity.needs.done"),
    subtitle: null,
    icon: "checkmark.circle.fill",
    accent_color: DONE_COLOR,
    fired_at: Math.floor(firedAt / 1000),
    compact_label: null,
    compact_trailing_label: null,
    compact_trailing_icon: "checkmark",
    tap_action: { url: liveActivityNeedsYouUrl(hostId) },
    url_action: null,
  };
}

function needsIcon(first: LiveActivityWaitingAgent | undefined) {
  if (!first) return "bell.badge.fill";
  if (first.ownerOnly) return "exclamationmark.shield.fill";
  if (first.kind === "approval") return "checkmark.shield.fill";
  if (first.kind === "takeover") return "hand.raised.fill";
  if (first.kind === "decision") return "arrow.triangle.branch";
  return "questionmark.bubble.fill";
}

function formatDuration(durationMs: number, translate: AppTranslate): string {
  const minutes = Math.max(1, Math.round(durationMs / 60_000));
  if (minutes < 60) return translate("notification.liveActivity.minutes", { count: minutes });
  return translate("notification.liveActivity.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

function nextMonthStartUtc(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

function monthBeforeUtc(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, date.getUTCDate(), date.getUTCHours());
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
