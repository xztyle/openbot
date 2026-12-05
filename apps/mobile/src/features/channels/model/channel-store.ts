import {
  CHANNEL_CHATS_CAPABILITY,
  CHANNEL_DELETE_CAPABILITY,
  type ChannelCommand,
  type ChannelMessage,
  type ChannelPage,
  type ChannelSummary,
  type CreateChannelRoutineInput,
  decodeChannel,
  decodeChannelMemories,
  decodeChannelPage,
  decodeChannelRoutines,
  decodeChannelSummaries,
  isAttachmentSummary,
  isChannelThreadReply,
  isWorkspaceChannelCommand,
  type RespondToPromptInput,
  type UpdateChannelRoutineInput,
} from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { decodeTeamProtocolV2Json, type TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { WORKSPACE_CAPABILITY, WORKSPACE_ROUTES } from "@openbot/contracts/team-protocol/workspace-v1";
import { sourceText } from "@openbot/i18n/source";
import type { RemoteFileUpload } from "@openbot/team-client/remote-peer";
import {
  applyChannelMessageEvent,
  removeChannelMessageEvent,
  toggleReactionOptimistic,
} from "@openbot/team-client/workspace-channel-model";
import { replaceEqualDeep } from "@tanstack/react-query";
import { answeredPromptResolution } from "../../chat/model/question-prompt";

/** Debounce interval for list-only metadata refreshes triggered by live in-place message events. */
const SUMMARY_REFRESH_DEBOUNCE_MS = 1_200;

export type ChannelRequest = <T>(
  method: string,
  path: string,
  decode: (value: unknown) => T,
  body: TeamProtocolV2Json | undefined,
  serverId: string,
  upload?: RemoteFileUpload,
  onUploadProgress?: (fraction: number) => void,
) => Promise<T>;
export interface ChannelState {
  channels: ChannelSummary[];
  pages: ReadonlyMap<string, ChannelPage>;
  /** The open threads, by `threadKey`: the root first, then its replies. */
  threads: ReadonlyMap<string, ChannelPage>;
  supported: boolean;
  /** The host has threads, with the workspace (`workspace-v1`). */
  threadsSupported: boolean;
  canDelete: boolean;
  loading: boolean;
  /** The host list has loaded at least once, or the host has no channels to list. */
  listed: boolean;
  /** The last failure of the channel list. A screen renders it in the interface language. */
  error: { cause: unknown } | null;
  /** The last failure to read the history of each channel, by channel id. A read that works clears it. */
  pageErrors: ReadonlyMap<string, { cause: unknown }>;
  /** The last failure to read each open thread, by `threadKey`. A read that works clears it. */
  threadErrors: ReadonlyMap<string, { cause: unknown }>;
}
const EMPTY: ChannelState = {
  channels: [],
  pages: new Map(),
  threads: new Map(),
  supported: false,
  threadsSupported: false,
  canDelete: false,
  loading: false,
  listed: false,
  error: null,
  pageErrors: new Map(),
  threadErrors: new Map(),
};
export interface WorkChannelRef {
  readonly id: string;
  readonly name: string;
}

interface Entry {
  state: ChannelState;
  listeners: Set<() => void>;
  listListeners: Set<() => void>;
  threadChannelCache: Map<string, WorkChannelRef>;
  threadChannelSource: readonly ChannelSummary[] | null;
  observed: Map<string, number>;
  /** The threads that a screen shows, by `threadKey`, with how many screens show each. */
  observedThreads: Map<string, number>;
  pending: Promise<void> | null;
  dirty: boolean;
  readChannels: Set<string>;
  readThreads: Set<string>;
  valid: boolean;
  writes: number;
  historyWaiters: Map<string, Set<(success: boolean) => void>>;
  /** Highest revision applied in place from `channel-message` / `channel-message-removed` per channel. */
  appliedRevisions: Map<string, number>;
  /** Debounced list-only summary refresh timer after live message events. */
  summaryTimer: ReturnType<typeof setTimeout> | null;
  summaryPending: Promise<void> | null;
}

export class ChannelHistoryRefreshError extends Error {}

/** Channel events are invalidations. Keep one read in flight and one trailing read per host. */
export class MobileChannelStore {
  private entries = new Map<string, Entry>();
  private listeners = new Map<string, Set<() => void>>();
  private listListeners = new Map<string, Set<() => void>>();
  private active = true;
  setActive(active: boolean) {
    this.active = active;
  }
  retainServers(ids: string[]) {
    const available = new Set(ids);
    for (const id of this.entries.keys()) if (!available.has(id)) this.remove(id);
  }
  constructor(
    private request: ChannelRequest,
    private onList?: (serverId: string, channels: ChannelSummary[]) => void,
  ) {}

  private entry(serverId: string): Entry {
    let entry = this.entries.get(serverId);
    if (!entry) {
      const listeners = this.listeners.get(serverId) ?? new Set<() => void>();
      this.listeners.set(serverId, listeners);
      const listListeners = this.listListeners.get(serverId) ?? new Set<() => void>();
      this.listListeners.set(serverId, listListeners);
      entry = {
        state: EMPTY,
        listeners,
        listListeners,
        threadChannelCache: new Map(),
        threadChannelSource: null,
        observed: new Map(),
        observedThreads: new Map(),
        pending: null,
        dirty: false,
        readChannels: new Set(),
        readThreads: new Set(),
        valid: true,
        writes: 0,
        historyWaiters: new Map(),
        appliedRevisions: new Map(),
        summaryTimer: null,
        summaryPending: null,
      };
      this.entries.set(serverId, entry);
    }
    return entry;
  }
  get(serverId: string) {
    return this.entry(serverId).state;
  }
  /** Returns only the channel summary list for `serverId`. */
  getChannels(serverId: string): readonly ChannelSummary[] {
    return this.entry(serverId).state.channels;
  }
  /** Subscribes only to channel summary list changes for `serverId`, ignoring page/thread updates. */
  subscribeChannels(serverId: string, listener: () => void) {
    const entry = this.entry(serverId);
    entry.listListeners.add(listener);
    return () => {
      entry.listListeners.delete(listener);
    };
  }
  /**
   * Returns a referentially stable `{ id, name }` for the active channel owning `threadId`, or `undefined`.
   * Rebuilds the per-server index lazily only when the channel summary list changes.
   */
  workChannelForThread(serverId: string, threadId: string | null | undefined): WorkChannelRef | undefined {
    if (!threadId) return undefined;
    const entry = this.entry(serverId);
    const channels = entry.state.channels;
    if (entry.threadChannelSource !== channels) {
      const next = new Map<string, WorkChannelRef>();
      for (const channel of channels) {
        if (channel.archived || !channel.threads?.length) continue;
        for (const thread of channel.threads) {
          const previous = entry.threadChannelCache.get(thread.threadId);
          if (previous && previous.id === channel.id && previous.name === channel.name) {
            next.set(thread.threadId, previous);
          } else {
            next.set(thread.threadId, { id: channel.id, name: channel.name });
          }
        }
      }
      entry.threadChannelCache = next;
      entry.threadChannelSource = channels;
    }
    return entry.threadChannelCache.get(threadId);
  }
  /**
   * The state once the host list has loaded or failed, or after `timeoutMs` with what the phone has.
   * A notification tap at a cold start comes before the server connects.
   */
  whenListed(serverId: string, timeoutMs: number): Promise<ChannelState> {
    const entry = this.entry(serverId);
    if (entry.state.listed || entry.state.error) return Promise.resolve(entry.state);
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        unsubscribe();
        resolve(this.get(serverId));
      };
      const timer = setTimeout(finish, timeoutMs);
      const unsubscribe = this.subscribe(serverId, () => {
        const state = this.get(serverId);
        if (state.listed || state.error) finish();
      });
    });
  }
  subscribe(serverId: string, listener: () => void) {
    const entry = this.entry(serverId);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }
  private publish(entry: Entry, patch: Partial<ChannelState>) {
    if (!entry.valid) return;
    const next = { ...entry.state, ...patch };
    if (
      next.channels === entry.state.channels &&
      next.pages === entry.state.pages &&
      next.threads === entry.state.threads &&
      next.supported === entry.state.supported &&
      next.threadsSupported === entry.state.threadsSupported &&
      next.canDelete === entry.state.canDelete &&
      next.loading === entry.state.loading &&
      next.listed === entry.state.listed &&
      next.error === entry.state.error &&
      next.pageErrors === entry.state.pageErrors &&
      next.threadErrors === entry.state.threadErrors
    )
      return;
    const channelsChanged = next.channels !== entry.state.channels;
    entry.state = next;
    for (const listener of entry.listeners) listener();
    if (channelsChanged) {
      for (const listener of entry.listListeners) listener();
    }
  }
  configure(serverId: string, capabilities: string[]) {
    const entry = this.entry(serverId);
    const supported = capabilities.includes(CHANNEL_CHATS_CAPABILITY);
    this.publish(entry, {
      supported,
      threadsSupported: supported && capabilities.includes(WORKSPACE_CAPABILITY),
      canDelete: capabilities.includes(CHANNEL_DELETE_CAPABILITY),
      // A host without channels has its whole list already: none.
      ...(supported ? {} : { listed: true }),
    });
  }
  remove(serverId: string) {
    const entry = this.entries.get(serverId);
    if (!entry) {
      this.listeners.delete(serverId);
      this.listListeners.delete(serverId);
      return;
    }
    if (entry.summaryTimer) {
      clearTimeout(entry.summaryTimer);
      entry.summaryTimer = null;
    }
    this.publish(entry, EMPTY);
    entry.valid = false;
    for (const id of entry.historyWaiters.keys()) this.finishHistory(entry, id, false);
    this.entries.delete(serverId);
    this.listeners.delete(serverId);
    this.listListeners.delete(serverId);
  }
  dispose() {
    for (const id of [...this.entries.keys()]) this.remove(id);
    this.listeners.clear();
    this.listListeners.clear();
  }
  /** True while a screen shows a channel or a thread of this server. */
  isObserving(serverId: string) {
    const entry = this.entries.get(serverId);
    return Boolean(entry && (entry.observed.size > 0 || entry.observedThreads.size > 0));
  }
  /** The channel IDs currently displayed on screen for `serverId`. */
  observedChannelIds(serverId: string): string[] {
    const entry = this.entries.get(serverId);
    return entry ? [...entry.observed.keys()] : [];
  }
  /**
   * Shows the channel list of the local copy until the host list answers. It does nothing when the
   * phone already has a list. The list stays not `listed`, so a wait for the host list still waits.
   */
  seed(serverId: string, channels: ChannelSummary[]) {
    const entry = this.entry(serverId);
    if (entry.state.listed || entry.state.channels.length > 0) return;
    this.publish(entry, { channels });
  }
  /**
   * Shows cached channel message pages from the local copy until the host answers. Sets revision 0
   * and clears `olderCursor` so any live host page replaces the cached copy cleanly.
   */
  seedPages(serverId: string, pages: readonly ChannelPage[]) {
    if (pages.length === 0) return;
    const entry = this.entry(serverId);
    let nextPages: Map<string, ChannelPage> | null = null;
    for (const page of pages) {
      if (entry.state.pages.has(page.channel.id)) continue;
      nextPages ??= new Map(entry.state.pages);
      nextPages.set(page.channel.id, {
        ...page,
        channel: { ...page.channel, revision: 0 },
        olderCursor: null,
      });
    }
    if (nextPages) this.publish(entry, { pages: nextPages });
  }
  /** Up to `maxChannels` cached channel pages (observed first), trimmed to `maxMessages` each. */
  keptPages(serverId: string, maxChannels: number, maxMessages: number): ChannelPage[] {
    const entry = this.entries.get(serverId);
    if (!entry || entry.state.pages.size === 0) return [];
    const orderedIds = [...new Set([...entry.observed.keys(), ...[...entry.state.pages.keys()].reverse()])];
    const kept: ChannelPage[] = [];
    for (const id of orderedIds) {
      if (kept.length >= maxChannels) break;
      const page = entry.state.pages.get(id);
      if (!page) continue;
      kept.push({
        ...page,
        messages: page.messages.slice(-maxMessages),
        olderCursor: null,
      });
    }
    return kept;
  }
  /**
   * Loads one open channel page directly (used on reconnect to prioritize the visible channel ahead
   * of workspace metadata and background reads).
   */
  async loadOpenChannel(
    serverId: string,
    channelId: string,
    read: () => Promise<ChannelPage>,
    isCurrent: () => boolean,
  ): Promise<void> {
    const entry = this.entry(serverId);
    const writes = entry.writes;
    const page = await read();
    if (!entry.valid || !this.active || !isCurrent() || writes !== entry.writes) return;
    if (!entry.observed.has(channelId)) return;
    if (entry.state.pageErrors.has(channelId)) {
      const pageErrors = new Map(entry.state.pageErrors);
      pageErrors.delete(channelId);
      this.publish(entry, { pageErrors });
    }
    const current = entry.state.pages.get(channelId);
    if (current && page.channel.revision < current.channel.revision) {
      this.finishHistory(entry, channelId, true);
      return;
    }
    const merged = mergeLatestChannelPage(current, page);
    if (merged !== current) {
      const nextPages = new Map(entry.state.pages);
      nextPages.set(channelId, merged);
      this.publish(entry, { pages: nextPages });
    }
    this.finishHistory(entry, channelId, true);
  }
  observe(serverId: string, channelId: string) {
    const entry = this.entry(serverId);
    entry.observed.set(channelId, (entry.observed.get(channelId) ?? 0) + 1);
    if (entry.observed.get(channelId) === 1) void this.refresh(serverId);
    return () => {
      const count = (entry.observed.get(channelId) ?? 1) - 1;
      if (count) entry.observed.set(channelId, count);
      else {
        entry.observed.delete(channelId);
        // Match single chats: keep short windows for reopening while offline.
        if ((entry.state.pages.get(channelId)?.messages.length ?? 0) > 50) {
          const pages = new Map(entry.state.pages);
          const current = entry.state.pages.get(channelId);
          if (current) {
            const messages = current.messages.slice(-50);
            pages.set(channelId, { ...current, messages, olderCursor: messages[0]?.sequence ?? current.olderCursor });
          }
          this.publish(entry, { pages });
        }
      }
    };
  }
  /** Keeps one thread read with its channel while a screen shows it. */
  observeThread(serverId: string, channelId: string, rootId: string) {
    const entry = this.entry(serverId);
    const key = threadKey(channelId, rootId);
    entry.observedThreads.set(key, (entry.observedThreads.get(key) ?? 0) + 1);
    if (entry.observedThreads.get(key) === 1) void this.refresh(serverId, channelId);
    return () => {
      const count = (entry.observedThreads.get(key) ?? 1) - 1;
      if (count) entry.observedThreads.set(key, count);
      else {
        entry.observedThreads.delete(key);
        const threads = new Map(entry.state.threads);
        const removedThread = threads.delete(key);
        const threadErrors = new Map(entry.state.threadErrors);
        const removedError = threadErrors.delete(key);
        if (removedThread || removedError) {
          this.publish(entry, {
            ...(removedThread ? { threads } : {}),
            ...(removedError ? { threadErrors } : {}),
          });
        }
      }
    };
  }
  /**
   * Handles a `channels-changed` invalidation. When an in-place `channel-message` or
   * `channel-message-removed` event already advanced the channel to `revision`, only schedules a
   * debounced list-only summary refresh instead of re-reading the whole channel page.
   */
  handleChannelsChanged(serverId: string, channelId: string, revision: number) {
    const entry = this.entry(serverId);
    const applied = entry.appliedRevisions.get(channelId);
    if (applied !== undefined && revision <= applied) {
      this.scheduleSummaryRefresh(serverId);
      return;
    }
    void this.refresh(serverId, channelId);
  }

  /** Updates loaded channel pages and open threads in place for a live `channel-message` event. */
  applyMessageEvent(
    serverId: string,
    channelId: string,
    message: ChannelMessage,
    revision?: number,
    threadRootId?: string,
  ) {
    const entry = this.entry(serverId);
    if (!entry.valid) return;
    if (revision !== undefined) {
      const previousRevision = entry.appliedRevisions.get(channelId) ?? 0;
      if (revision > previousRevision) entry.appliedRevisions.set(channelId, revision);
    }
    let pages = entry.state.pages;
    const currentPage = pages.get(channelId);
    if (currentPage && !isChannelThreadReply(message)) {
      const nextMessages = applyChannelMessageEvent(currentPage.messages, message, {
        skipThreadReplies: true,
        hasOlder: currentPage.olderCursor !== null,
      });
      const nextThrough = Math.max(currentPage.throughSequence, message.sequence);
      const nextChannel =
        revision !== undefined && revision > currentPage.channel.revision
          ? { ...currentPage.channel, revision }
          : currentPage.channel;
      const nextPages = new Map(pages);
      nextPages.set(channelId, {
        ...currentPage,
        channel: nextChannel,
        messages: nextMessages,
        throughSequence: nextThrough,
      });
      pages = nextPages;
    }
    let threads = entry.state.threads;
    const targetRootId = threadRootId ?? message.threadRootId ?? message.id;
    const key = threadKey(channelId, targetRootId);
    const currentThread = threads.get(key);
    if (currentThread) {
      const nextMessages = applyChannelMessageEvent(currentThread.messages, message, {
        keepRootFirst: true,
        hasOlder: currentThread.olderCursor !== null,
      });
      const nextThrough = Math.max(currentThread.throughSequence, message.sequence);
      const nextChannel =
        revision !== undefined && revision > currentThread.channel.revision
          ? { ...currentThread.channel, revision }
          : currentThread.channel;
      const nextThreads = new Map(threads);
      nextThreads.set(key, {
        ...currentThread,
        channel: nextChannel,
        messages: nextMessages,
        throughSequence: nextThrough,
      });
      threads = nextThreads;
    }
    if (pages !== entry.state.pages || threads !== entry.state.threads) {
      this.publish(entry, { pages, threads });
    }
    this.scheduleSummaryRefresh(serverId);
  }

  /** Updates loaded channel pages and open threads in place for a live `channel-message-removed` event. */
  removeMessageEvent(serverId: string, channelId: string, messageId: string, revision?: number, threadRootId?: string) {
    const entry = this.entry(serverId);
    if (!entry.valid) return;
    if (revision !== undefined) {
      const previousRevision = entry.appliedRevisions.get(channelId) ?? 0;
      if (revision > previousRevision) entry.appliedRevisions.set(channelId, revision);
    }
    let pages = entry.state.pages;
    const currentPage = pages.get(channelId);
    if (currentPage) {
      const nextMessages = removeChannelMessageEvent(currentPage.messages, messageId);
      const nextChannel =
        revision !== undefined && revision > currentPage.channel.revision
          ? { ...currentPage.channel, revision }
          : currentPage.channel;
      const nextPages = new Map(pages);
      nextPages.set(channelId, { ...currentPage, channel: nextChannel, messages: nextMessages });
      pages = nextPages;
    }
    let mutableThreads: Map<string, ChannelPage> | null = null;
    for (const [key, thread] of entry.state.threads) {
      if (threadChannel(key) !== channelId) continue;
      if (threadRootId && threadRoot(key) !== threadRootId) continue;
      if (!thread.messages.some((item) => item.id === messageId)) continue;
      if (!mutableThreads) mutableThreads = new Map(entry.state.threads);
      mutableThreads.set(key, { ...thread, messages: removeChannelMessageEvent(thread.messages, messageId) });
    }
    const threads = mutableThreads ?? entry.state.threads;
    if (pages !== entry.state.pages || threads !== entry.state.threads) {
      this.publish(entry, { pages, threads });
    }
    this.scheduleSummaryRefresh(serverId);
  }

  /** Optimistically toggles the reader's reaction on a channel message and returns the action and revert callback. */
  applyOptimisticReaction(
    serverId: string,
    channelId: string,
    messageId: string,
    emoji: string,
    readerId: string,
    isReader: (id: string) => boolean,
    threadRootId?: string | null,
  ): { action: "add" | "remove"; revert: () => void } | null {
    const entry = this.entry(serverId);
    if (!entry.valid) return null;
    const targetKey = threadRootId ? threadKey(channelId, threadRootId) : null;
    const sourceMessage =
      (targetKey ? entry.state.threads.get(targetKey)?.messages.find((item) => item.id === messageId) : undefined) ??
      entry.state.pages.get(channelId)?.messages.find((item) => item.id === messageId);
    if (!sourceMessage) return null;
    const toggled = toggleReactionOptimistic(sourceMessage, emoji, readerId, isReader);
    const revert = this.replaceMessageInPlace(entry, channelId, messageId, toggled.message);
    return { action: toggled.action, revert };
  }

  /** Optimistically updates a message's body and `editedAt` in place, returning a revert callback. */
  applyOptimisticEdit(
    serverId: string,
    channelId: string,
    messageId: string,
    text: string,
    editedAt: string,
    threadRootId?: string | null,
  ): (() => void) | null {
    const entry = this.entry(serverId);
    if (!entry.valid) return null;
    const targetKey = threadRootId ? threadKey(channelId, threadRootId) : null;
    const sourceMessage =
      (targetKey ? entry.state.threads.get(targetKey)?.messages.find((item) => item.id === messageId) : undefined) ??
      entry.state.pages.get(channelId)?.messages.find((item) => item.id === messageId);
    if (!sourceMessage) return null;
    const updated: ChannelMessage = {
      ...sourceMessage,
      editedAt,
      message: { ...sourceMessage.message, text },
    };
    return this.replaceMessageInPlace(entry, channelId, messageId, updated);
  }

  /** Optimistically marks a message deleted (or removes it when it has no replies), returning a revert callback. */
  applyOptimisticDelete(
    serverId: string,
    channelId: string,
    messageId: string,
    deletedAt: string,
    threadRootId?: string | null,
  ): (() => void) | null {
    const entry = this.entry(serverId);
    if (!entry.valid) return null;
    const targetKey = threadRootId ? threadKey(channelId, threadRootId) : null;
    const sourceMessage =
      (targetKey ? entry.state.threads.get(targetKey)?.messages.find((item) => item.id === messageId) : undefined) ??
      entry.state.pages.get(channelId)?.messages.find((item) => item.id === messageId);
    if (!sourceMessage) return null;
    const keepPlaceholder = (sourceMessage.threadSummary?.replyCount ?? 0) > 0;
    if (keepPlaceholder) {
      return this.replaceMessageInPlace(entry, channelId, messageId, { ...sourceMessage, deletedAt });
    }
    const previousPages = entry.state.pages;
    const previousThreads = entry.state.threads;
    this.removeMessageEvent(serverId, channelId, messageId, undefined, threadRootId ?? undefined);
    return () => {
      if (!entry.valid) return;
      this.publish(entry, { pages: previousPages, threads: previousThreads });
    };
  }

  private replaceMessageInPlace(
    entry: Entry,
    channelId: string,
    messageId: string,
    replacement: ChannelMessage,
  ): () => void {
    const previousPages = entry.state.pages;
    const previousThreads = entry.state.threads;
    let pages = previousPages;
    const page = previousPages.get(channelId);
    if (page?.messages.some((item) => item.id === messageId)) {
      const nextPages = new Map(previousPages);
      nextPages.set(channelId, {
        ...page,
        messages: page.messages.map((item) => (item.id === messageId ? replacement : item)),
      });
      pages = nextPages;
    }
    let mutableThreads: Map<string, ChannelPage> | null = null;
    for (const [key, thread] of previousThreads) {
      if (threadChannel(key) !== channelId) continue;
      if (!thread.messages.some((item) => item.id === messageId)) continue;
      if (!mutableThreads) mutableThreads = new Map(previousThreads);
      mutableThreads.set(key, {
        ...thread,
        messages: thread.messages.map((item) => (item.id === messageId ? replacement : item)),
      });
    }
    const threads = mutableThreads ?? previousThreads;
    if (pages !== previousPages || threads !== previousThreads) {
      this.publish(entry, { pages, threads });
    }
    return () => {
      if (!entry.valid) return;
      this.publish(entry, { pages: previousPages, threads: previousThreads });
    };
  }

  private scheduleSummaryRefresh(serverId: string) {
    const entry = this.entry(serverId);
    if (!entry.valid || !this.active || !entry.state.supported) return;
    if (entry.summaryTimer) return;
    entry.summaryTimer = setTimeout(() => {
      entry.summaryTimer = null;
      void this.refreshSummaryList(serverId);
    }, SUMMARY_REFRESH_DEBOUNCE_MS);
  }

  private async refreshSummaryList(serverId: string): Promise<void> {
    const entry = this.entry(serverId);
    if (!entry.valid || !this.active || !entry.state.supported || entry.pending || entry.summaryPending) return;
    const run = async () => {
      try {
        const writes = entry.writes;
        const channels = await this.request("GET", CHANNEL_ROUTES.list, decodeChannelSummaries, undefined, serverId);
        if (!entry.valid || !this.active || writes !== entry.writes) return;
        const stableChannels = replaceEqualDeep(entry.state.channels, channels);
        this.onList?.(serverId, stableChannels);
        this.publish(entry, { channels: stableChannels, listed: true });
      } catch {
        // Summary list refresh is best-effort; full refresh will retry on reconnect.
      }
    };
    entry.summaryPending = run().finally(() => {
      entry.summaryPending = null;
    });
    return entry.summaryPending;
  }

  refresh(serverId: string, channelId?: string): Promise<void> {
    const entry = this.entry(serverId);
    if (!this.active || !entry.state.supported) return Promise.resolve();
    for (const id of entry.observed.keys()) {
      if (!channelId || channelId === id) entry.readChannels.add(id);
    }
    for (const key of entry.observedThreads.keys()) {
      if (!channelId || threadChannel(key) === channelId) entry.readThreads.add(key);
    }
    if (entry.pending) {
      entry.dirty = true;
      return entry.pending;
    }
    const run = async () => {
      do {
        entry.dirty = false;
        const readChannels = [...entry.readChannels];
        entry.readChannels.clear();
        const readThreads = [...entry.readThreads];
        entry.readThreads.clear();
        let nextThreadErrors = entry.state.threadErrors;
        if (readThreads.some((key) => nextThreadErrors.has(key))) {
          const cleared = new Map(nextThreadErrors);
          for (const key of readThreads) cleared.delete(key);
          nextThreadErrors = cleared;
        }
        this.publish(entry, {
          loading: entry.state.channels.length === 0 && entry.state.pages.size === 0,
          error: null,
          ...(nextThreadErrors !== entry.state.threadErrors ? { threadErrors: nextThreadErrors } : {}),
        });
        try {
          const writes = entry.writes;
          let listedIds: Set<string> | undefined;
          const list = async () => {
            const channels = await this.request(
              "GET",
              CHANNEL_ROUTES.list,
              decodeChannelSummaries,
              undefined,
              serverId,
            );
            if (!entry.valid || !this.active) return;
            if (writes !== entry.writes) {
              entry.dirty = true;
              return;
            }
            const stableChannels = replaceEqualDeep(entry.state.channels, channels);
            // A local deletion can already match this list while its saved pin still needs cleanup.
            this.onList?.(serverId, stableChannels);
            const ids = new Set(channels.map((channel) => channel.id));
            listedIds = ids;
            const pages = new Map(entry.state.pages);
            for (const id of pages.keys()) if (!ids.has(id)) pages.delete(id);
            this.publish(entry, {
              channels: stableChannels,
              pages: pages.size === entry.state.pages.size ? entry.state.pages : pages,
              listed: true,
            });
          };
          const read = async (id: string) => {
            const page = await this.request(
              "POST",
              CHANNEL_ROUTES.read,
              decodeChannelPage,
              { channelId: id },
              serverId,
            );
            if (!entry.valid || !this.active) return;
            if (writes !== entry.writes) {
              entry.dirty = true;
              return;
            }
            if (!entry.observed.has(id) || (listedIds && !listedIds.has(id))) return;
            if (entry.state.pageErrors.has(id)) {
              const pageErrors = new Map(entry.state.pageErrors);
              pageErrors.delete(id);
              this.publish(entry, { pageErrors });
            }
            const current = entry.state.pages.get(id);
            if (current && page.channel.revision < current.channel.revision) {
              this.finishHistory(entry, id, true);
              return;
            }
            const merged = mergeLatestChannelPage(current, page);
            if (merged !== current) {
              const nextPages = new Map(entry.state.pages);
              nextPages.set(id, merged);
              this.publish(entry, { pages: nextPages });
            }
            this.finishHistory(entry, id, true);
          };
          const readThread = async (key: string) => {
            const page = await this.request(
              "POST",
              WORKSPACE_ROUTES.thread,
              decodeChannelPage,
              { channelId: threadChannel(key), threadRootId: threadRoot(key) },
              serverId,
            );
            if (!entry.valid || !this.active) return;
            if (writes !== entry.writes) {
              entry.dirty = true;
              return;
            }
            if (!entry.observedThreads.has(key)) return;
            if (entry.state.threadErrors.has(key)) {
              const threadErrors = new Map(entry.state.threadErrors);
              threadErrors.delete(key);
              this.publish(entry, { threadErrors });
            }
            const current = entry.state.threads.get(key);
            if (current && page.channel.revision < current.channel.revision) return;
            const merged = mergeLatestChannelPage(current, page);
            if (merged === current) return;
            const threads = new Map(entry.state.threads);
            threads.set(key, merged);
            this.publish(entry, { threads });
          };
          // Publish history as soon as it arrives; a slow sidebar request must not block opening a chat.
          // A failed read marks its own channel or thread, so one failure does not mark the others.
          const results = await Promise.allSettled([
            list(),
            ...readThreads.map((key) =>
              readThread(key).catch((error: unknown) => {
                if (writes !== entry.writes || !entry.valid) return;
                this.publish(entry, { threadErrors: new Map(entry.state.threadErrors).set(key, { cause: error }) });
              }),
            ),
            ...readChannels.map((id) =>
              read(id).catch((error: unknown) => {
                if (writes !== entry.writes || !entry.valid) return;
                this.finishHistory(entry, id, false);
                this.publish(entry, { pageErrors: new Map(entry.state.pageErrors).set(id, { cause: error }) });
              }),
            ),
          ]);
          for (const result of results) if (result.status === "rejected") throw result.reason;
        } catch (error) {
          this.publish(entry, { error: { cause: error } });
        } finally {
          this.publish(entry, { loading: false });
        }
      } while (entry.valid && this.active && entry.dirty);
    };
    entry.pending = run().finally(() => {
      entry.pending = null;
    });
    return entry.pending;
  }
  private finishHistory(entry: Entry, channelId: string, success: boolean) {
    const waiters = entry.historyWaiters.get(channelId);
    if (!waiters) return;
    entry.historyWaiters.delete(channelId);
    for (const finish of waiters) finish(success);
  }
  refreshHistory(
    serverId: string,
    channelId: string,
    failureMessage = sourceText("error.remote.historyRefreshFailed"),
  ): Promise<void> {
    const entry = this.entry(serverId);
    return new Promise((resolve, reject) => {
      const finish = (success: boolean) => {
        const waiters = entry.historyWaiters.get(channelId);
        waiters?.delete(finish);
        if (!waiters?.size) entry.historyWaiters.delete(channelId);
        if (success) resolve();
        else reject(new ChannelHistoryRefreshError(failureMessage));
      };
      const waiters = entry.historyWaiters.get(channelId) ?? new Set();
      waiters.add(finish);
      entry.historyWaiters.set(channelId, waiters);
      // Only the required history read holds up a send, not the list or trailing event refreshes.
      void this.refresh(serverId, channelId).then(
        () => finish(false),
        () => finish(false),
      );
    });
  }
  async older(serverId: string, channelId: string) {
    const entry = this.entry(serverId);
    const current = entry.state.pages.get(channelId);
    if (current?.olderCursor == null) return;
    const page = await this.request(
      "POST",
      CHANNEL_ROUTES.read,
      decodeChannelPage,
      { channelId, beforeSequence: current.olderCursor },
      serverId,
    );
    const latest = entry.state.pages.get(channelId);
    if (!entry.valid || !latest || latest.olderCursor !== current.olderCursor) return;
    const pages = new Map(entry.state.pages);
    pages.set(channelId, { ...latest, messages: mergeMessages(page, latest), olderCursor: page.olderCursor });
    this.publish(entry, { pages });
  }
  async olderThread(serverId: string, channelId: string, rootId: string) {
    const entry = this.entry(serverId);
    const key = threadKey(channelId, rootId);
    const current = entry.state.threads.get(key);
    if (current?.olderCursor == null) return;
    const page = await this.request(
      "POST",
      WORKSPACE_ROUTES.thread,
      decodeChannelPage,
      { channelId, threadRootId: rootId, beforeSequence: current.olderCursor },
      serverId,
    );
    const latest = entry.state.threads.get(key);
    if (!entry.valid || !latest || latest.olderCursor !== current.olderCursor) return;
    const threads = new Map(entry.state.threads);
    threads.set(key, { ...latest, messages: mergeMessages(page, latest), olderCursor: page.olderCursor });
    this.publish(entry, { threads });
  }
  async respondToPrompt(serverId: string, channelId: string, agentId: string, input: RespondToPromptInput) {
    const entry = this.entry(serverId);
    const asks = (item: ChannelMessage) =>
      item.author.kind === "agent" &&
      item.author.id === agentId &&
      !item.superseded &&
      item.message.questionPrompt?.requestId === input.requestId &&
      !item.message.questionPrompt.resolution;
    const page = entry.state.pages.get(channelId);
    const message =
      page?.messages.find(asks) ??
      [...entry.state.threads.entries()]
        .filter(([key]) => threadChannel(key) === channelId)
        .flatMap(([, thread]) => thread.messages)
        .find(asks);
    const prompt = message?.message.questionPrompt;
    if (!message || !prompt || page?.channel.archived) throw new Error(sourceText("error.remote.formUnavailable"));
    await this.request(
      "POST",
      TEAM_API_ROUTES.respond.prompt,
      () => undefined,
      {
        requestId: input.requestId,
        answers: input.answers,
      },
      serverId,
    );
    // A successful answer stays resolved even if the history refresh loses connection.
    if (!entry.valid) return;
    const resolution = answeredPromptResolution(prompt.questions, input.answers);
    const answered = (current: ChannelPage): ChannelPage => ({
      ...current,
      messages: current.messages.map((item) =>
        item.id === message.id && item.message.questionPrompt && !item.message.questionPrompt.resolution
          ? { ...item, message: { ...item.message, questionPrompt: { ...item.message.questionPrompt, resolution } } }
          : item,
      ),
    });
    const pages = new Map(entry.state.pages);
    const current = pages.get(channelId);
    if (current) pages.set(channelId, answered(current));
    const threads = new Map(entry.state.threads);
    for (const [key, thread] of threads) if (threadChannel(key) === channelId) threads.set(key, answered(thread));
    entry.writes++;
    this.publish(entry, { pages, threads });
    void this.refresh(serverId, channelId);
  }
  async command(serverId: string, command: ChannelCommand, options?: { waitForRefresh: boolean }) {
    const entry = this.entry(serverId);
    if (!entry.state.supported) throw new Error(sourceText("error.remote.channelsUnsupported"));
    const unreadChannel =
      command.type === "read" ? entry.state.channels.find((channel) => channel.id === command.channelId) : undefined;
    const result = await this.request(
      "POST",
      // A thread reply and the commands of the workspace go to the workspace route (`workspace-v1`).
      isWorkspaceChannelCommand(command) ? WORKSPACE_ROUTES.command : CHANNEL_ROUTES.command,
      decodeChannel,
      decodeTeamProtocolV2Json(command),
      serverId,
    );
    if (entry.valid && command.type === "read") {
      // A read receipt changes unread state, not channel history or its revision.
      const channels = entry.state.channels.map((channel) =>
        channel === unreadChannel &&
        channel.unreadCount !== 0 &&
        command.throughSequence >= (entry.state.pages.get(channel.id)?.throughSequence ?? Infinity)
          ? { ...channel, unreadCount: 0 }
          : channel,
      );
      if (channels.some((channel, index) => channel !== entry.state.channels[index])) this.publish(entry, { channels });
      return result;
    }
    if (entry.valid) {
      entry.writes += 1;
      const previous = entry.state.channels.find((channel) => channel.id === result.id);
      if (!previous || result.revision >= previous.revision) {
        const summary: ChannelSummary = { unreadCount: 0, activeTasks: 0, lastMessage: null, ...previous, ...result };
        this.publish(entry, {
          channels: previous
            ? entry.state.channels.map((channel) => (channel.id === result.id ? summary : channel))
            : [...entry.state.channels, summary],
        });
      }
      // A send waits for the history of an open channel, so its row replaces the phone's own. A channel
      // that no screen shows reads its history when it opens.
      if (options?.waitForRefresh && command.type === "send" && entry.observed.has(result.id))
        await this.refreshHistory(serverId, result.id);
      else if (options?.waitForRefresh && (command.type === "resume" || command.type === "reassign"))
        await this.refreshHistory(serverId, result.id, sourceText("error.remote.taskHistoryRefreshFailed"));
      else {
        const refresh = this.refresh(serverId);
        if (options?.waitForRefresh) await refresh;
      }
    }
    return result;
  }
  /** Reads each unread channel's latest page for its boundary, since a summary has no sequence. */
  async markAllRead(serverId: string, operationId: () => string) {
    const entry = this.entry(serverId);
    if (!entry.state.supported) return;
    const unread = entry.state.channels.filter((channel) => channel.unreadCount > 0).map((channel) => channel.id);
    if (unread.length === 0) return;
    const results = await Promise.allSettled(
      unread.map(async (channelId) => {
        const page = await this.request("POST", CHANNEL_ROUTES.read, decodeChannelPage, { channelId }, serverId);
        await this.command(serverId, {
          type: "read",
          operationId: operationId(),
          channelId,
          throughSequence: page.throughSequence,
        });
      }),
    );
    // A receipt clears only a channel with loaded history, so the list gives the host's unread counts.
    await this.refresh(serverId);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  memories(serverId: string, channelId: string) {
    return this.request("POST", CHANNEL_ROUTES.memories, decodeChannelMemories, { channelId }, serverId);
  }
  routines(serverId: string, channelId: string) {
    return this.request("POST", CHANNEL_ROUTES.routines, decodeChannelRoutines, { channelId }, serverId);
  }
  async saveMemory(serverId: string, channelId: string, text: string, memoryId?: string) {
    await this.request(
      "POST",
      memoryId ? CHANNEL_ROUTES.memoryUpdate : CHANNEL_ROUTES.memoryCreate,
      () => undefined,
      { channelId, text, ...(memoryId ? { memoryId } : {}) },
      serverId,
    );
  }
  async deleteMemory(serverId: string, channelId: string, memoryId: string) {
    await this.request("POST", CHANNEL_ROUTES.memoryDelete, () => undefined, { channelId, memoryId }, serverId);
  }
  async createRoutine(serverId: string, input: CreateChannelRoutineInput) {
    await this.request(
      "POST",
      CHANNEL_ROUTES.routineCreate,
      () => undefined,
      decodeTeamProtocolV2Json(input),
      serverId,
    );
  }
  async updateRoutine(serverId: string, input: UpdateChannelRoutineInput) {
    await this.request(
      "POST",
      CHANNEL_ROUTES.routineUpdate,
      () => undefined,
      decodeTeamProtocolV2Json(input),
      serverId,
    );
  }
  async deleteRoutine(serverId: string, channelId: string, routineId: string) {
    await this.request("POST", CHANNEL_ROUTES.routineDelete, () => undefined, { channelId, routineId }, serverId);
  }
  async testRoutine(serverId: string, channelId: string, routineId: string) {
    await this.request("POST", CHANNEL_ROUTES.routineTest, () => undefined, { channelId, routineId }, serverId);
  }
  async upload(serverId: string, input: RemoteFileUpload, onProgress?: (fraction: number) => void) {
    const query = new URLSearchParams({ name: input.name, mime: input.mimeType });
    return this.request(
      "POST",
      `${TEAM_API_ROUTES.attachments}?${query}`,
      (value) => {
        if (!isAttachmentSummary(value)) throw new Error("The host returned an invalid attachment.");
        return value;
      },
      undefined,
      serverId,
      input,
      onProgress,
    );
  }
  async discard(serverId: string, attachmentId: string) {
    await this.request("DELETE", TEAM_API_ROUTES.attachment(attachmentId), () => undefined, undefined, serverId);
  }
  async delete(serverId: string, channelId: string) {
    const entry = this.entry(serverId);
    if (!entry.state.canDelete) throw new Error(sourceText("error.remote.channelDeleteUnsupported"));
    await this.request("POST", CHANNEL_ROUTES.delete, () => undefined, { channelId }, serverId);
    entry.writes += 1;
    const pages = new Map(entry.state.pages);
    pages.delete(channelId);
    this.publish(entry, { channels: entry.state.channels.filter((channel) => channel.id !== channelId), pages });
    void this.refresh(serverId);
  }
}

/** The key of one thread of one channel. Ids never hold a line feed. */
export function threadKey(channelId: string, rootId: string): string {
  return `${channelId}\n${rootId}`;
}

function threadChannel(key: string): string {
  return key.slice(0, key.indexOf("\n"));
}

function threadRoot(key: string): string {
  return key.slice(key.indexOf("\n") + 1);
}

/** An older page joined with the loaded one, in sequence order. The loaded copy of a message wins. */
function mergeMessages(older: ChannelPage, latest: ChannelPage): ChannelMessage[] {
  const messages = new Map(older.messages.map((message) => [message.id, message]));
  for (const message of latest.messages) messages.set(message.id, message);
  return [...messages.values()].sort((a, b) => a.sequence - b.sequence);
}

/**
 * The latest page joined with the older messages already loaded, when nothing can be missing between
 * them: the loaded messages reach into the latest page. Sequence numbers alone cannot tell, because
 * a thread reply takes one and the channel page leaves it out.
 *
 * For a thread page (`threadRootId` set), index 0 is always the thread root and replies start at
 * index 1, so older loaded replies are compared against the first reply of the latest page rather
 * than the root message.
 */
function mergeLatestChannelPage(current: ChannelPage | undefined, page: ChannelPage): ChannelPage {
  if (!current) return page;
  const root = page.messages[0];
  if (page.threadRootId && root && root.id === page.threadRootId) {
    const latestReplies = page.messages.slice(1);
    const firstReply = latestReplies[0]?.sequence;
    if (firstReply === undefined || page.olderCursor === null) return replaceEqualDeep(current, page);
    const currentReplies = current.messages.filter((message) => message.id !== root.id);
    const olderReplies = currentReplies.filter((message) => message.sequence < firstReply);
    const joined =
      currentReplies.some((message) => message.sequence >= firstReply) ||
      (olderReplies.at(-1)?.sequence ?? 0) + 1 >= firstReply;
    const merged =
      !olderReplies.length || !joined
        ? page
        : { ...page, messages: [root, ...olderReplies, ...latestReplies], olderCursor: current.olderCursor };
    return replaceEqualDeep(current, merged);
  }
  const first = page.messages[0]?.sequence ?? 0;
  const older = current.messages.filter((message) => message.sequence < first);
  const joined =
    current.messages.some((message) => message.sequence >= first) || (older.at(-1)?.sequence ?? 0) + 1 >= first;
  const merged =
    !older.length || !joined
      ? page
      : { ...page, messages: [...older, ...page.messages], olderCursor: current.olderCursor };
  return replaceEqualDeep(current, merged);
}
