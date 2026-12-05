import {
  type AgentAttentionItem,
  type AgentEvent,
  type AgentInputEscalation,
  type AgentSummary,
  agentAttentionKey,
  channelKind,
  latestTurnAnswer,
  type NotificationRules,
} from "@openbot/contracts/ipc";
import type { LiveActivityRelayPush } from "@openbot/contracts/live-activity-relay";
import {
  type AndroidNotificationRelayPush,
  NOTIFICATION_SEALED_LIMIT,
  type NotificationRelayPush,
  type NotificationSound,
} from "@openbot/contracts/notification-relay";
import {
  PUSH_SILENT_CLEAR_CAPABILITY,
  TEAM_CHANNEL_ATTENTION_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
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
import {
  decodeLiveActivityBytes,
  LIVE_ACTIVITY_NONCE_BYTES,
  LIVE_ACTIVITY_SECRET_BYTES,
} from "@openbot/team-client/live-activity-seal";
import { notificationKindForAgentEvent, notificationRulesAllow } from "@openbot/team-client/notification-rules";
import {
  type PushNotificationContent,
  type PushNotificationKeys,
  type PushNotificationKind,
  pushNotificationKeys,
  sealPushNotification,
} from "@openbot/team-client/push-notification-seal";
import { Effect, Exit, Fiber, Schema, Scope } from "effect";
import { isNoUpdateAnswer } from "../backend/agent/routine-quiet-runs";
import { canSeeChannel } from "../backend/channel-visibility";
import { LONGEST_AWAY_MS, notificationRulesAwayAfterMs } from "./notification-rule-filters";
import type { PushNotificationStore, PushTarget, StoredPushRegistration } from "./push-notification-store";
import type { TeamApiAgents } from "./team-api/dependencies";
import { type WebPushAway, type WebPushOwnerNotice, type WebPushWorkspace, webPushKind } from "./web-push";
import {
  isWebPushChannelMessage,
  WEB_PUSH_NEW_MESSAGE_MS,
  webPushAgentConversation,
  webPushAllowed,
  webPushChannelKind,
} from "./web-push-routing";

/** The answer of a turn is among the last messages of the conversation. */
const ANSWER_PAGE_SIZE = 20;
/**
 * A member who did something in a desktop or web app this recently is at that app, which shows the
 * event itself, so the phone stays quiet. This includes the events that wait for the member: the
 * desktop app asks for them. The computer of this host counts the same idle time. It is short: a task
 * can end at any time after the member leaves the computer.
 */
export const DESKTOP_USE_MS = 30 * 1000;
/** Updates of agents set to Digest wait this long after the first one, then go as one summary. */
const DIGEST_MS = 60 * 60 * 1000;
/** Channel messages whose notice is decided, so a later edit or reaction does not push again. */
const DECIDED_LIMIT = 5_000;

/** One notification for the relay route of its platform. */
export type NotificationRelayRequest =
  | { platform: "ios"; push: NotificationRelayPush }
  | { platform: "android"; push: AndroidNotificationRelayPush };

type PushNotificationAgents = Pick<TeamApiAgents, "on" | "off" | "listAgents" | "readConversationPageFor"> &
  Partial<Pick<TeamApiAgents, "attentionItems">>;

interface PushNotificationOptions {
  agents: PushNotificationAgents;
  store: Pick<PushNotificationStore, "list" | "replace">;
  /** Sends one notification through the account service. `gone` means the phone gets no more. */
  send(request: NotificationRelayRequest): Effect.Effect<"sent" | "gone", PushNotificationSendFailure>;
  /** The agents that the member's phone with this protocol and these capabilities cannot see. */
  hiddenAgentIds(protocol: number, capabilities: ReadonlySet<string>, memberId: string): ReadonlySet<string>;
  /** Whether the member is still a member and not disabled. A removed member gets no more notifications. */
  memberActive(memberId: string): boolean;
  /** The last send, answer or typing of the member in a session other than this phone, or `null`. */
  lastUseElsewhere(memberId: string, sessionId: string): number | null;
  /** Default idle window (ms) before phone notifications send while desktop is active. Defaults to `0` (off). */
  awayAfterMs?: number;
  /** Saved unified notification rules for `memberId`, or `null` when none are saved yet. */
  memberRules?(memberId: string): NotificationRules | null;
  /** Whether the member is at the computer of this host, where the desktop app shows the event. */
  atHostComputer(memberId: string, event: AgentEvent, awayAfterMs: number): boolean;
  /**
   * Whether the session's phone shows a Live Activity of this host, which then shows the event in
   * place of a notification. With `alert`, the activity lights up the screen and plays the sound.
   * `startedAt` is the start of the activity that the phone gives, in milliseconds, or `null`.
   */
  liveActivityShows(sessionId: string, alert: LiveActivityRelayPush["alert"], startedAt: number | null): boolean;
  /** The channel whose execution thread `threadId` is, or `null` for an agent's own thread. */
  channelForThread?(threadId: string): AgentNotificationChannel | null;
  /** The channel with this id, or `null`: the channel that a teammate's delegated request belongs to. */
  channelById?(channelId: string): AgentNotificationChannel | null;
  /** Channels, follows, bells, and agent noise settings of the host workspace. */
  workspace?: WebPushWorkspace;
  /** Quiet hours and focus mode of the owner. */
  away?: WebPushAway;
  /** When true (e.g., PushWard handles mobile notifications), skip Native APNs/FCM delivery. */
  suppressNativeMobile?: () => boolean;
  /** Wait time for agent noise digests. Scripts make it short. */
  digestMs?: number;
  randomBytes(size: number): Uint8Array;
  now?: () => number;
  logger?: { warn(message: string, ...values: unknown[]): void };
}

/** What the phone of a member can see. */
interface PushNotificationViewer {
  memberId: string;
  protocol: number;
  capabilities: ReadonlySet<string>;
}

interface Registration {
  stored: StoredPushRegistration;
  capabilities: ReadonlySet<string>;
  keys: PushNotificationKeys;
  /** `false` after the connection of the session closed, as when iOS suspends the app. */
  connected: boolean;
}

/** Agent updates queued for one session's hourly digest push. */
interface Digest {
  count: number;
  agents: string[];
  timer: ReturnType<typeof setTimeout>;
}

/** One active Needs you attention item tracked for answered-elsewhere silent clears. */
interface TrackedAttention {
  agentId: string;
  requestId: string;
  threadId: string | null;
}

/**
 * Sends a notification to a member's iPhone or Android phone when an agent that the member can see
 * finishes, fails, cannot start a message, or waits for input, an approval or a browser step, or
 * when someone mentions the member, writes a DM, or replies in a followed thread, while the app is
 * not on screen.
 * It decides as the desktop and Web Push do (`notificationForAgentEvent`, `webPushAllowed`,
 * `agentNoise`, quiet hours and focus): the member's level, the conversation bell, the agent's own
 * switch, and no notification for a quiet routine run. It sends nothing while the member uses a
 * desktop app, and no answer to a message while an iPhone shows the Live Activity, which shows the
 * answer. The agent name and the text are sealed for the phone, so the account service, Apple and
 * Google see the token, the time, and sealed bytes only.
 *
 * The phones are kept in a file, so they get notifications after this computer restarts, also when
 * they do not connect again. The account service sends nothing for a session that has ended.
 */
export class PushNotificationService {
  readonly #options: PushNotificationOptions;
  readonly #now: () => number;
  readonly #registrations = new Map<string, Registration>();
  readonly #computerInput = new Map<string, { memberId: string; at: number }>();
  readonly #awayAfterMs: number;
  readonly #digests = new Map<string, Digest>();
  readonly #decided = new Set<string>();
  readonly #activeAttention = new Map<string, TrackedAttention>();
  #escalations: AgentInputEscalation[] = [];
  readonly #listener = (event: AgentEvent) => {
    if (event.type === "agent-input-escalations-changed") {
      this.#escalations = event.escalations;
      return;
    }
    if (event.type === "agent-attention-changed") {
      Effect.runFork(
        this.#onAttentionChanged(event.items).pipe(Effect.forkIn(this.#scope, { startImmediately: true })),
      );
      return;
    }
    if (event.type === "channel-message") {
      Effect.runFork(this.#onChannelMessage(event).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
      return;
    }
    Effect.runFork(this.#deliver(event).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
  };
  #scope = Scope.makeUnsafe();
  #listening = false;
  /** Between `start` and `dispose`. A request that comes later must not save a list without the other phones. */
  #running = false;
  /** Saves finish before `dispose` returns, so the file has the last list. */
  readonly #saves = new Set<Fiber.Fiber<void>>();

  constructor(options: PushNotificationOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#awayAfterMs = options.awayAfterMs ?? 0;
  }

  /** Records desktop idle time reported by a remote desktop client (`computer-activity-v1`). */
  computerInput(sessionId: string, memberId: string, idleSeconds: number): boolean {
    const now = this.#now();
    const kept = Math.max(this.#awayAfterMs, LONGEST_AWAY_MS);
    for (const [other, input] of this.#computerInput) {
      if (now - input.at >= kept) this.#computerInput.delete(other);
    }
    const at = now - idleSeconds * 1_000;
    if (now - at < kept) this.#computerInput.set(sessionId, { memberId, at });
    else this.#computerInput.delete(sessionId);
    return [...this.#registrations.values()].some((registration) => registration.stored.memberId === memberId);
  }

  /** Last desktop activity timestamp reported for `memberId` across connected desktop clients, or `null`. */
  lastComputerInput(memberId: string): number | null {
    let last: number | null = null;
    for (const input of this.#computerInput.values()) {
      if (input.memberId === memberId && (last === null || input.at > last)) last = input.at;
    }
    return last;
  }

  #lastUseElsewhere(memberId: string, sessionId: string): number | null {
    let last = this.#options.lastUseElsewhere(memberId, sessionId);
    for (const [other, input] of this.#computerInput) {
      if (other !== sessionId && input.memberId === memberId && (last === null || input.at > last)) last = input.at;
    }
    return last;
  }

  /** Whether device handoff allows a phone push right now (`true` when handoff is off or user is away). */
  #reachesPhoneAwayCheck(memberId: string, sessionId: string, event: AgentEvent, now: number): boolean {
    const rules = this.#options.memberRules?.(memberId) ?? null;
    const awayAfterMs = rules ? notificationRulesAwayAfterMs(rules) : this.#awayAfterMs;
    if (awayAfterMs === null || awayAfterMs <= 0) return true;
    const used = this.#lastUseElsewhere(memberId, sessionId);
    return !((used !== null && now - used < awayAfterMs) || this.#options.atHostComputer(memberId, event, awayAfterMs));
  }

  /** Reads the saved phones when the host starts. They count as away until they connect again. */
  start(): void {
    this.#running = true;
    this.#seedAttention(this.#options.agents.attentionItems?.() ?? []);
    for (const stored of this.#options.store.list()) {
      if (!this.#registrations.has(stored.sessionId)) this.#add(stored, false);
    }
    this.#listen();
  }

  register(sessionId: string, viewer: PushNotificationViewer, target: PushTarget): void {
    // The phone registers again when it connects to the next runtime.
    if (!this.#running) return;
    const { memberId, protocol, capabilities } = viewer;
    // The request came over the connection of this session, so it is open.
    if (!this.#add({ sessionId, memberId, protocol, capabilities: [...capabilities], ...target }, true)) {
      throw new Error("The notification secret is not valid.");
    }
    // A phone that signs in again gets a new session. The old one would notify it a second time.
    const token = target.value.token;
    for (const [other, registration] of this.#registrations) {
      if (other !== sessionId && token !== null && registration.stored.value.token === token) {
        this.#clearDigest(other);
        this.#registrations.delete(other);
      }
    }
    this.#listen();
    this.#save();
  }

  /** The connection of the session closed. The phone can still come back on the same session. */
  disconnected(sessionId: string): void {
    const registration = this.#registrations.get(sessionId);
    if (registration) registration.connected = false;
  }

  /** The phone turned notifications off, signed out, or the session ended. */
  remove(sessionId: string): void {
    this.#computerInput.delete(sessionId);
    this.#clearDigest(sessionId);
    if (this.#running && this.#registrations.delete(sessionId)) this.#save();
  }

  /** Sends a waiting Motion ticket to registered phones of owners and admins. */
  notifyTicket(input: { agentId: string; title: string; body: string }): void {
    if (!this.#running) return;
    Effect.runFork(this.#deliverTicket(input).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
  }

  /** Sends an away summary or an urgent alert to the owner's registered phones. */
  notifyOwner(notice: WebPushOwnerNotice): void {
    if (!this.#running) return;
    Effect.runFork(this.#deliverOwner(notice).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
  }

  /** The saved phones stay in the file for the next start. */
  readonly dispose = Effect.fn("PushNotifications.dispose")(function* (this: PushNotificationService) {
    this.#running = false;
    if (this.#listening) this.#options.agents.off("event", this.#listener);
    this.#listening = false;
    for (const digest of this.#digests.values()) clearTimeout(digest.timer);
    this.#digests.clear();
    this.#activeAttention.clear();
    this.#registrations.clear();
    this.#computerInput.clear();
    yield* Fiber.awaitAll([...this.#saves]);
    yield* Scope.close(this.#scope, Exit.void);
    this.#scope = Scope.makeUnsafe();
  }, Effect.uninterruptible);

  #add(stored: StoredPushRegistration, connected: boolean): boolean {
    const secret = decodeLiveActivityBytes(stored.value.secret);
    if (secret?.length !== LIVE_ACTIVITY_SECRET_BYTES) return false;
    this.#registrations.set(stored.sessionId, {
      stored,
      capabilities: new Set(stored.capabilities),
      keys: pushNotificationKeys(secret),
      connected,
    });
    return true;
  }

  #seedAttention(items: readonly AgentAttentionItem[]): void {
    this.#activeAttention.clear();
    for (const item of items) {
      this.#activeAttention.set(agentAttentionKey(item), {
        agentId: item.agentId,
        requestId: String(item.requestId),
        threadId: item.threadId || null,
      });
    }
  }

  #clearDigest(sessionId: string): void {
    const digest = this.#digests.get(sessionId);
    if (!digest) return;
    clearTimeout(digest.timer);
    this.#digests.delete(sessionId);
  }

  #addToDigest(sessionId: string, agent: string): void {
    const digest = this.#digests.get(sessionId);
    if (digest) {
      digest.count += 1;
      if (!digest.agents.includes(agent)) digest.agents.push(agent);
      return;
    }
    const timer = setTimeout(() => {
      Effect.runFork(this.#sendDigest(sessionId).pipe(Effect.forkIn(this.#scope, { startImmediately: true })));
    }, this.#options.digestMs ?? DIGEST_MS);
    timer.unref?.();
    this.#digests.set(sessionId, { count: 1, agents: [agent], timer });
  }

  #sendDigest = Effect.fn("PushNotifications.sendDigest")(function* (this: PushNotificationService, sessionId: string) {
    const digest = this.#digests.get(sessionId);
    this.#digests.delete(sessionId);
    if (!digest || !this.#running || this.#options.suppressNativeMobile?.()) return;
    const registration = this.#registrations.get(sessionId);
    if (!registration) return;
    const { stored } = registration;
    const { value, memberId } = stored;
    const now = this.#now();
    if (!value.away && registration.connected) return;
    if (value.mutedUntil !== null && value.mutedUntil * 1_000 > now) return;
    if (!this.#options.memberActive(memberId)) {
      this.remove(sessionId);
      return;
    }
    if (stored.platform !== "android" && stored.value.token === null) return;
    const translate = translateFor(resolveLocale("system", value.locale));
    const [first, ...others] = digest.agents;
    const title = translate("notification.digest.title", { count: digest.count });
    const body =
      others.length === 0
        ? translate("notification.digest.fromOne", { agent: first ?? "" })
        : translate("notification.digest.fromMany", { agent: first ?? "", count: others.length });
    const away = this.#options.away;
    if (away?.appliesTo(memberId) && !away.allowPush(`summary\ndigest\n${title}`, false)) return;
    const content: PushNotificationContent = {
      serverId: value.serverId,
      agentId: "",
      threadId: null,
      kind: "summary",
      title,
      body,
    };
    yield* this.#send(registration, content, body);
  });

  #onAttentionChanged = Effect.fn("PushNotifications.onAttentionChanged")(function* (
    this: PushNotificationService,
    items: readonly AgentAttentionItem[],
  ) {
    const next = new Map<string, TrackedAttention>();
    for (const item of items) {
      next.set(agentAttentionKey(item), {
        agentId: item.agentId,
        requestId: String(item.requestId),
        threadId: item.threadId || null,
      });
    }
    const removed: TrackedAttention[] = [];
    for (const [key, tracked] of this.#activeAttention) {
      if (!next.has(key)) removed.push(tracked);
    }
    this.#activeAttention.clear();
    for (const [key, tracked] of next) this.#activeAttention.set(key, tracked);
    if (removed.length === 0 || this.#options.suppressNativeMobile?.()) return;
    for (const registration of [...this.#registrations.values()]) {
      const { stored, capabilities } = registration;
      const { value, memberId, protocol, sessionId } = stored;
      if (!value.away && registration.connected) continue;
      if (!capabilities.has(PUSH_SILENT_CLEAR_CAPABILITY)) continue;
      if (!this.#options.memberActive(memberId)) {
        this.remove(sessionId);
        continue;
      }
      if (stored.platform !== "android" && stored.value.token === null) continue;
      const hidden = this.#options.hiddenAgentIds(protocol, capabilities, memberId);
      for (const item of removed) {
        if (hidden.has(item.agentId)) continue;
        const content: PushNotificationContent = {
          serverId: value.serverId,
          agentId: item.agentId,
          threadId: item.threadId,
          kind: "resolved",
          title: "",
          body: "",
          requestId: item.requestId,
        };
        yield* this.#send(registration, content, "", true);
      }
    }
  });

  #onChannelMessage = Effect.fn("PushNotifications.onChannelMessage")(function* (
    this: PushNotificationService,
    event: Extract<AgentEvent, { type: "channel-message" }>,
  ) {
    if (this.#options.suppressNativeMobile?.()) return;
    const { workspace } = this.#options;
    const { channelId, message } = event;
    if (!workspace || message.message.status === "streaming" || this.#decided.has(message.id)) return;
    this.#decided.add(message.id);
    if (this.#decided.size > DECIDED_LIMIT) {
      const [oldest] = this.#decided;
      if (oldest !== undefined) this.#decided.delete(oldest);
    }
    const now = this.#now();
    const createdAt = Date.parse(message.message.createdAt);
    if (
      !isWebPushChannelMessage(message) ||
      message.editedAt !== undefined ||
      !(now - createdAt <= WEB_PUSH_NEW_MESSAGE_MS)
    )
      return;
    const channel = workspace.channel(channelId);
    if (!channel) return;
    const targets = [...this.#registrations.values()].filter((registration) => {
      const { stored } = registration;
      const { value, memberId, sessionId } = stored;
      if (!value.away && registration.connected) return false;
      if (value.mutedUntil !== null && value.mutedUntil * 1_000 > now) return false;
      if (!this.#options.memberActive(memberId)) {
        this.remove(sessionId);
        return false;
      }
      if (stored.platform !== "android" && stored.value.token === null) return false;
      return this.#reachesPhoneAwayCheck(memberId, sessionId, event, now);
    });
    if (!targets.length) return;
    const author = message.externalAuthor?.name ?? message.author.name;
    const direct = channelKind(channel) === "dm" || channel.name.length === 0;
    const burstTitle = direct ? author : channel.name;
    for (const registration of targets) {
      const { stored, capabilities } = registration;
      const { value, memberId, protocol, sessionId } = stored;
      const viewer = workspace.viewer(memberId);
      if (!viewer) continue;
      const kind = webPushChannelKind(message, channel, viewer, (rootId) => workspace.follows(channel, viewer, rootId));
      if (!kind) continue;
      if (
        message.author.kind !== "member" &&
        this.#options.hiddenAgentIds(protocol, capabilities, memberId).has(message.author.id)
      )
        continue;
      const rules = this.#options.memberRules?.(memberId) ?? null;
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
      )
        continue;
      if (!webPushAllowed(kind, rules ? "all" : value.level, workspace.notifyLevel(memberId, channel.id))) continue;
      // An agent's update that does not name the reader follows the agent's noise: Important only drops
      // it, Digest counts it for one later notice. A mention always goes.
      if (message.author.kind !== "member" && kind !== "mention") {
        const noise = workspace.agentNoise?.(memberId, message.author.id) ?? "all";
        if (noise === "digest") this.#addToDigest(sessionId, author);
        if (noise !== "all") continue;
      }
      const away = this.#options.away;
      if (away?.appliesTo(memberId) && !away.allowPush(`${kind}\n${channel.id}\n${burstTitle}`, false)) continue;
      const translate = translateFor(resolveLocale("system", value.locale));
      const title = direct
        ? author
        : translate("notification.conversationTitle", { author, conversation: channel.name });
      const body = translate(
        kind === "mention"
          ? "notification.mentionedYou"
          : kind === "reply"
            ? "notification.threadReply"
            : "notification.directMessage",
      );
      const content: PushNotificationContent = {
        serverId: value.serverId,
        agentId: message.author.kind === "member" ? "" : message.author.id,
        threadId: message.threadRootId ?? null,
        kind,
        title,
        body,
        channelId: channel.id,
        messageId: message.id,
      };
      yield* this.#send(registration, content, body);
    }
  });

  #deliverTicket = Effect.fn("PushNotifications.deliverTicket")(function* (
    this: PushNotificationService,
    input: { agentId: string; title: string; body: string },
  ) {
    if (this.#options.suppressNativeMobile?.()) return;
    const now = this.#now();
    const { workspace, away } = this.#options;
    const conversation = webPushAgentConversation(input.agentId);
    for (const registration of [...this.#registrations.values()]) {
      const { stored, capabilities } = registration;
      const { value, memberId, protocol, sessionId } = stored;
      if (!value.away && registration.connected) continue;
      if (value.mutedUntil !== null && value.mutedUntil * 1_000 > now) continue;
      if (!this.#options.memberActive(memberId)) {
        this.remove(sessionId);
        continue;
      }
      if (stored.platform !== "android" && stored.value.token === null) continue;
      if (this.#options.hiddenAgentIds(protocol, capabilities, memberId).has(input.agentId)) continue;
      const role = workspace?.viewer(memberId)?.role;
      if (role !== undefined && role !== "owner" && role !== "admin") continue;
      const rules = this.#options.memberRules?.(memberId) ?? null;
      if (
        rules &&
        !notificationRulesAllow(rules, { kind: "input", agentId: input.agentId, channelId: null }, "phone", now)
      )
        continue;
      if (
        !webPushAllowed(
          "needs-input",
          rules ? "all" : value.level,
          workspace?.notifyLevel(memberId, conversation) ?? null,
        )
      )
        continue;
      if (away?.appliesTo(memberId) && !away.allowPush(`input\n${input.agentId}\n${input.title}`, false)) continue;
      const content: PushNotificationContent = {
        serverId: value.serverId,
        agentId: input.agentId,
        threadId: null,
        kind: "input",
        title: input.title,
        body: input.body,
      };
      yield* this.#send(registration, content, input.body);
    }
  });

  #deliverOwner = Effect.fn("PushNotifications.deliverOwner")(function* (
    this: PushNotificationService,
    notice: WebPushOwnerNotice,
  ) {
    if (this.#options.suppressNativeMobile?.()) return;
    const now = this.#now();
    const { away } = this.#options;
    for (const registration of [...this.#registrations.values()]) {
      const { stored, capabilities } = registration;
      const { value, memberId, protocol, sessionId } = stored;
      if (!value.away && registration.connected) continue;
      if (value.mutedUntil !== null && value.mutedUntil * 1_000 > now) continue;
      if (!this.#options.memberActive(memberId)) {
        this.remove(sessionId);
        continue;
      }
      if (stored.platform !== "android" && stored.value.token === null) continue;
      if (away && !away.appliesTo(memberId)) continue;
      if (notice.agentId && this.#options.hiddenAgentIds(protocol, capabilities, memberId).has(notice.agentId))
        continue;
      const translate = translateFor(resolveLocale("system", value.locale));
      const { title, body } = notice.text(translate);
      if (away?.appliesTo(memberId) && !away.allowPush(`${notice.kind}\n${notice.agentId}\n${title}`, notice.urgent))
        continue;
      const content: PushNotificationContent = {
        serverId: value.serverId,
        agentId: notice.agentId,
        threadId: null,
        kind: notice.kind,
        title,
        body,
      };
      yield* this.#send(registration, content, body);
    }
  });

  #deliver = Effect.fn("PushNotifications.deliver")(function* (this: PushNotificationService, event: AgentEvent) {
    if (this.#options.suppressNativeMobile?.()) return;
    const subject = eventSubject(event);
    if (!subject) return;
    const now = this.#now();
    const targets = [...this.#registrations.values()].filter((registration) => {
      const { value, memberId, protocol, sessionId } = registration.stored;
      // While the app is on screen, it shows the event itself.
      if (!value.away && registration.connected) return false;
      if (value.mutedUntil !== null && value.mutedUntil * 1_000 > now) return false;
      if (!this.#options.memberActive(memberId)) {
        this.remove(sessionId);
        return false;
      }
      if (this.#options.hiddenAgentIds(protocol, registration.capabilities, memberId).has(subject.agentId))
        return false;
      return this.#reachesPhoneAwayCheck(memberId, sessionId, event, now);
    });
    if (!targets.length) return;
    const agents = this.#options.agents.listAgents();
    const { workspace, away } = this.#options;
    // A prompt, an approval or a takeover on a channel thread names the channel, as on desktop.
    const requestThread = agentEventRequestThread(event) ?? (event.type === "turn-completed" ? event.threadId : null);
    // A teammate's delegated work can ask in its own thread for work of a channel: the channel shows it.
    const attentionChannelId = agentEventAttentionChannel(this.#options.agents.attentionItems?.() ?? [], event);
    const fullChannel = workspace
      ? ((attentionChannelId ? workspace.channel(attentionChannelId) : null) ??
        (requestThread ? workspace.channelForThread(requestThread) : null))
      : null;
    const channel: AgentNotificationChannel | null = fullChannel
      ? { id: fullChannel.id, name: fullChannel.name }
      : ((attentionChannelId ? (this.#options.channelById?.(attentionChannelId) ?? null) : null) ??
        (requestThread ? (this.#options.channelForThread?.(requestThread) ?? null) : null));
    const delegator = channel ? null : inputEscalationDelegator(this.#escalations, event);
    const pushKind = webPushKind(event);
    const requestId = eventRequestId(event);
    let answer: { id: string; text: string; createdAt: string } | null | undefined;
    for (const registration of targets) {
      const { stored, capabilities } = registration;
      const { value, memberId, protocol, sessionId } = stored;
      const translate = translateFor(resolveLocale("system", value.locale));
      const rules = this.#options.memberRules?.(memberId) ?? null;
      const ruleKind = notificationKindForAgentEvent(event);
      if (
        rules &&
        (!ruleKind ||
          !notificationRulesAllow(
            rules,
            { kind: ruleKind, agentId: subject.agentId, channelId: channel?.id ?? null },
            "phone",
            now,
          ))
      )
        continue;
      const effectiveLevel = rules ? "all" : value.level;
      // A phone from before channel-attention-v1 has no channel view, so its title names the agent only.
      const eventChannel = capabilities.has(TEAM_CHANNEL_ATTENTION_CAPABILITY) ? channel : null;
      // The fixed text, as the desktop shows it without a preview.
      const fixed = notificationForAgentEvent(event, agents, translate, effectiveLevel, null, eventChannel, delegator);
      if (!fixed) continue;
      if (
        fixed.agentId !== subject.agentId &&
        this.#options.hiddenAgentIds(protocol, capabilities, memberId).has(fixed.agentId)
      )
        continue;
      const inChannel = fullChannel !== null && fixed.channelId === fullChannel.id;
      if (inChannel && workspace) {
        const viewer = workspace.viewer(memberId);
        if (!viewer || !canSeeChannel(fullChannel, viewer)) continue;
      }
      const conversation = fixed.channelId ?? webPushAgentConversation(fixed.agentId);
      const bell = workspace?.notifyLevel(memberId, conversation) ?? null;
      if (pushKind && !webPushAllowed(pushKind, effectiveLevel, bell)) continue;
      // Check quiet hours and focus BEFORE Live Activity alerts so the Live Activity sound stays quiet too.
      if (
        away?.appliesTo(memberId) &&
        !away.allowPush(`${subject.kind}\n${fixed.channelId ?? fixed.agentId}\n${fixed.title}`, false)
      )
        continue;
      // The Live Activity of an iPhone shows the event, and a notification would repeat it. With a
      // sound, the activity also lights up the screen and plays it; without one, it updates silently.
      // A message that did not start has no turn, so the activity does not show it.
      if (stored.platform !== "android") {
        const sound = soundOf(stored.value);
        const startedAt =
          stored.value.liveActivityStartedAt === null ? null : stored.value.liveActivityStartedAt * 1_000;
        if (event.type !== "error" && this.#options.liveActivityShows(sessionId, sound ? { sound } : null, startedAt))
          continue;
        // An iPhone with notifications off registers for the sound of the Live Activity only.
        if (stored.value.token === null) continue;
      }
      if (value.preview && subject.kind === "reply" && event.type === "turn-completed" && answer === undefined) {
        answer = yield* this.#answer(event, memberId, agents);
      }
      // The desktop builds the same preview: the answer, the question, or the action to approve,
      // with its secrets redacted.
      const notice = value.preview
        ? (notificationForAgentEvent(
            event,
            agents,
            translate,
            effectiveLevel,
            { reply: answer?.text ?? null, redact: redactText },
            eventChannel,
            delegator,
          ) ?? fixed)
        : fixed;
      const preview =
        stored.platform !== "android" && value.preview && subject.kind === "reply" && !notice.channelId && answer
          ? trimPushPreviewText(redactText(answer.text))
          : undefined;
      const content: PushNotificationContent = {
        serverId: value.serverId,
        agentId: notice.agentId,
        threadId: notice.threadId,
        kind: subject.kind,
        title: notice.title,
        body: notice.body,
        ...(notice.channelId ? { channelId: notice.channelId } : {}),
        ...(requestId ? { requestId } : {}),
        ...(preview && answer
          ? {
              messageId: answer.id,
              createdAt: answer.createdAt,
              previewText: preview.text,
              ...(preview.truncated ? { previewTruncated: true } : {}),
            }
          : {}),
      };
      yield* this.#send(registration, content, fixed.body);
    }
  });

  /** The answer of a turn in the agent's own chat, or `null` when it has none. */
  #answer = Effect.fn("PushNotifications.answer")(function* (
    this: PushNotificationService,
    event: Extract<AgentEvent, { type: "turn-completed" }>,
    memberId: string,
    agents: readonly AgentSummary[],
  ) {
    if (agents.find((agent) => agent.id === event.agentId)?.threadId !== event.threadId) return null;
    const page = yield* this.#options.agents
      .readConversationPageFor(event.agentId, memberId, undefined, ANSWER_PAGE_SIZE)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    const message = page ? latestTurnAnswer(page.messages, event.turnId) : undefined;
    // A routine Test run shows the no-update marker in the chat, but it is not news.
    return message?.text && !isNoUpdateAnswer(message.text)
      ? { id: message.id, text: message.text, createdAt: message.createdAt }
      : null;
  });

  #send = Effect.fn("PushNotifications.send")(function* (
    this: PushNotificationService,
    registration: Registration,
    content: PushNotificationContent,
    shortBody: string,
    silent = false,
  ) {
    const { stored, keys } = registration;
    const seal = (payload: PushNotificationContent) =>
      sealPushNotification(payload, keys, this.#options.randomBytes(LIVE_ACTIVITY_NONCE_BYTES));
    const {
      messageId: _messageId,
      createdAt: _createdAt,
      previewText: _previewText,
      previewTruncated: _previewTruncated,
      ...withoutPreview
    } = content;
    let sealed = seal(content);
    if (sealed.length > NOTIFICATION_SEALED_LIMIT && content.previewText !== undefined) {
      sealed = fitPushPreviewText(content, seal) ?? seal(withoutPreview);
    }
    // A long agent name and a preview of wide characters can pass the 4 KB limit of Apple and Google.
    if (sealed.length > NOTIFICATION_SEALED_LIMIT) {
      const fallbackBase = content.previewText !== undefined ? withoutPreview : content;
      sealed = seal({ ...fallbackBase, title: fallbackBase.title.slice(0, 64), body: shortBody });
    }
    const request = relayRequest(stored, sealed, Math.floor(this.#now() / 1_000), silent);
    if (!request) return;
    yield* this.#options.send(request).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          // The session ended, the app was removed, or Apple or Google refused the token.
          if (result === "gone" && this.#registrations.get(stored.sessionId) === registration) {
            this.remove(stored.sessionId);
          }
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => this.#options.logger?.warn("Push notification was not sent:", toLogValue(error.cause))),
      ),
    );
  });

  #save(): void {
    const registrations = [...this.#registrations.values()].map((registration) => registration.stored);
    const save = Effect.runFork(
      this.#options.store
        .replace(registrations)
        .pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              this.#options.logger?.warn("Push notification phones were not saved:", toLogValue(error.cause)),
            ),
          ),
        ),
    );
    this.#saves.add(save);
    save.addObserver(() => this.#saves.delete(save));
  }

  #listen(): void {
    if (this.#listening) return;
    this.#options.agents.on("event", this.#listener);
    this.#listening = true;
  }
}

function soundOf(value: StoredPushRegistration["value"]): NotificationSound | null {
  return value.sound === "none" ? null : value.sound;
}

/** The relay request of the platform of the phone, or `null` for an iPhone without a token. */
function relayRequest(
  stored: StoredPushRegistration,
  sealed: string,
  timestamp: number,
  silent: boolean,
): NotificationRelayRequest | null {
  const { sessionId, value } = stored;
  const sound = silent ? null : soundOf(value);
  if (stored.platform === "android") {
    return {
      platform: "android",
      push: { token: stored.value.token, sessionId, sealed, sound, timestamp, ...(silent ? { silent: true } : {}) },
    };
  }
  const { token, environment } = stored.value;
  return token === null
    ? null
    : {
        platform: "ios",
        push: { token, environment, sessionId, sealed, sound, timestamp, ...(silent ? { silent: true } : {}) },
      };
}

/** The request id of a prompt, approval or takeover event, or `null` for any other event. */
function eventRequestId(event: AgentEvent): string | null {
  if (event.type === "prompt") return String(event.requestId);
  if (event.type === "approval") return String(event.approval.requestId);
  if (event.type === "browser-takeover-requested") return String(event.request.requestId);
  return null;
}

/** The agent and the kind of an event that can notify. `notificationForAgentEvent` decides the rest. */
function eventSubject(event: AgentEvent): { agentId: string; kind: PushNotificationKind } | null {
  if (!agentEventCanNotify(event)) return null;
  switch (event.type) {
    case "turn-completed":
      return { agentId: event.agentId, kind: event.status === "completed" ? "reply" : "failed" };
    case "prompt":
      return { agentId: event.agentId, kind: "input" };
    case "approval":
      return { agentId: event.approval.agentId, kind: "approval" };
    case "browser-takeover-requested":
      return { agentId: event.request.agentId, kind: "browser" };
    // A message or a routine run that did not start failed as a turn does.
    case "error":
      return event.agentId ? { agentId: event.agentId, kind: "failed" } : null;
    default:
      return null;
  }
}

const PUSH_PREVIEW_TEXT_LIMIT = 1_500;

function trimPushPreviewText(text: string): { text: string; truncated: boolean } | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const characters = Array.from(trimmed);
  if (characters.length <= PUSH_PREVIEW_TEXT_LIMIT) return { text: trimmed, truncated: false };
  return {
    text: `${characters
      .slice(0, PUSH_PREVIEW_TEXT_LIMIT - 1)
      .join("")
      .trimEnd()}…`,
    truncated: true,
  };
}

function fitPushPreviewText(
  content: PushNotificationContent,
  seal: (payload: PushNotificationContent) => string,
): string | null {
  if (!content.previewText) return null;
  const characters = Array.from(content.previewText);
  let low = 1;
  let high = characters.length - 1;
  let best: string | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = `${characters.slice(0, mid).join("").trimEnd()}…`;
    const sealed = seal({ ...content, previewText: candidate, previewTruncated: true });
    if (sealed.length <= NOTIFICATION_SEALED_LIMIT) {
      best = sealed;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

export class PushNotificationSendFailure extends Schema.TaggedError<PushNotificationSendFailure>()(
  "PushNotificationSendFailure",
  { cause: Schema.Defect() },
) {}
