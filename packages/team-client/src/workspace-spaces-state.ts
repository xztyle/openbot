import {
  GENERAL_SPACE_ID,
  type WorkspaceSidebarPrefs,
  type WorkspaceSpace,
  type WorkspaceSpaceAction,
  type WorkspaceSpaceActionResult,
  type WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";

export { GENERAL_SPACE_ID };

export interface WorkspaceSpacesControllerOptions {
  /** Reads the host's spaces and agent/channel assignments. Omit when unsupported. */
  read: (() => Promise<WorkspaceSpaces>) | undefined;
  /** Sends a space mutation to the host. Omit when unsupported. */
  act: ((action: WorkspaceSpaceAction) => Promise<WorkspaceSpaceActionResult>) | undefined;
  /** The space that the reader looked at last, from their synced sidebar. */
  getSavedSpaceId: () => string | undefined;
  /** Keeps the space that the reader looks at in their synced sidebar. */
  saveSpaceId: (spaceId: string) => void;
  /** Optional localized name for the synthetic General space when the host has no spaces. */
  generalName?: () => string;
  /** Optional readiness check; when it returns false, `load()` is a no-op. */
  isReady?: () => boolean;
}

export interface WorkspaceSpacesSnapshot {
  /** The host's spaces and assignments, or a synthetic General space when unavailable. */
  readonly data: WorkspaceSpaces;
  /** False until the host answered, and on a host without spaces: then only General shows. */
  readonly available: boolean;
  /** The first read ended, or the host has no spaces to read. */
  readonly settled: boolean;
  /** Channels this client put in a space before it made them, until the host's answer names them. */
  readonly placed: Readonly<Record<string, string>>;
  /** The active space id, resolved against `data.spaces` (or `GENERAL_SPACE_ID` when unavailable). */
  readonly currentSpaceId: string;
}

export interface FollowConversationTarget {
  readonly agentId?: string | undefined;
  readonly channelId?: string | undefined;
}

export interface WorkspaceSpacesController {
  readonly data: WorkspaceSpaces;
  readonly available: boolean;
  readonly settled: boolean;
  readonly placed: Readonly<Record<string, string>>;
  /** Referentially stable snapshot for `useSyncExternalStore` consumers. */
  snapshot(): WorkspaceSpacesSnapshot;
  /** The spaces of the host, or the synthetic General space. */
  list(): readonly WorkspaceSpace[];
  space(spaceId: string): WorkspaceSpace | undefined;
  /** The space of a slug, else of an id. */
  find(slugOrId: string): WorkspaceSpace | undefined;
  /** The space that shows. A space that is gone, or a host without spaces, shows General. */
  currentSpaceId(): string;
  agentSpace(agentId: string): string;
  channelSpace(channelId: string): string;
  /** Whether the host named the space of the item, so a move to it is not a guess. */
  knowsAgent(agentId: string): boolean;
  knowsChannel(channelId: string): boolean;
  /** Whether an agent or a channel shows in the space that the reader looks at. */
  agentInCurrent(agentId: string): boolean;
  channelInCurrent(channelId: string): boolean;
  selectSpace(spaceId: string): void;
  /** Re-evaluates `currentSpaceId` when the backing saved space changed externally (e.g. sidebar sync). */
  syncSavedSpace(): void;
  /**
   * Moves the active space to match an opened conversation when the host knows its space.
   * Returns true if the active space changed.
   */
  followConversation(target: FollowConversationTarget): boolean;
  /** Records a client-placed channel before the host's next spaces snapshot includes it. */
  notePlacedChannel(channelId: string, spaceId: string): void;
  /**
   * Triggers one refresh when newly seen agent or channel ids are absent from the last host response.
   * Each unknown id triggers a re-read at most once per controller lifecycle / reset.
   */
  noteKnownIds(agentIds: readonly string[], channelIds: readonly string[]): void;
  /** Serialized host read; coalesces concurrent calls into one trailing re-run. */
  load(): Promise<void>;
  /**
   * Shows the spaces of the device's local copy before the host answers. It does nothing after a
   * host answer. The next `load` replaces the copy.
   */
  seed(data: WorkspaceSpaces): void;
  /** Sends a space mutation, applies the answer, and follows with a serialized refresh. */
  act(action: WorkspaceSpaceAction): Promise<WorkspaceSpaceActionResult>;
  /** Clears host state back to the initial unsettled synthetic General snapshot. */
  reset(): void;
  subscribe(listener: () => void): () => void;
}

/** Synthetic single-space structure used before the host answers or on hosts without spaces. */
export function syntheticGeneralSpaces(name = "General"): WorkspaceSpaces {
  return {
    spaces: [
      {
        id: GENERAL_SPACE_ID,
        name,
        slug: GENERAL_SPACE_ID,
        icon: null,
        hue: null,
        position: 0,
      },
    ],
    agents: [],
    channels: [],
  };
}

/**
 * Pure, framework-free state machine for workspace spaces.
 * Tracks the host's spaces, agent/channel assignments, optimistic channel placement,
 * and serialized loads with transient-error preservation.
 */
export function createWorkspaceSpacesController(options: WorkspaceSpacesControllerOptions): WorkspaceSpacesController {
  const generalName = () => options.generalName?.() ?? "General";

  let hostData: WorkspaceSpaces | null = null;
  let available = false;
  let settled = false;
  let placed: Record<string, string> = {};
  let agentSpaces = new Map<string, string>();
  let channelSpaces = new Map<string, string>();
  const askedFor = new Set<string>();

  let run = 0;
  let loading = false;
  let again = false;

  const listeners = new Set<() => void>();

  function resolveData(): WorkspaceSpaces {
    if (hostData && hostData.spaces.length > 0) return hostData;
    const fallback = syntheticGeneralSpaces(generalName());
    if (!hostData) return fallback;
    return {
      spaces: fallback.spaces,
      agents: hostData.agents,
      channels: hostData.channels,
    };
  }

  function known(spaceId: string | undefined, spaces: readonly WorkspaceSpace[]): string {
    return spaceId !== undefined && spaces.some((space) => space.id === spaceId) ? spaceId : GENERAL_SPACE_ID;
  }

  function buildSnapshot(): WorkspaceSpacesSnapshot {
    const data = resolveData();
    const currentSpaceId = available ? known(options.getSavedSpaceId(), data.spaces) : GENERAL_SPACE_ID;
    return {
      data,
      available,
      settled,
      placed,
      currentSpaceId,
    };
  }

  let currentSnapshot: WorkspaceSpacesSnapshot = buildSnapshot();

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function publish(): void {
    currentSnapshot = buildSnapshot();
    notify();
  }

  function rebuildMaps(): void {
    agentSpaces = new Map((hostData?.agents ?? []).map((item) => [item.id, item.spaceId]));
    channelSpaces = new Map((hostData?.channels ?? []).map((item) => [item.id, item.spaceId]));
    // Drop optimistic placements once the host names the channel.
    let pruned = false;
    const nextPlaced: Record<string, string> = {};
    for (const [channelId, spaceId] of Object.entries(placed)) {
      if (channelSpaces.has(channelId)) {
        pruned = true;
      } else {
        nextPlaced[channelId] = spaceId;
      }
    }
    if (pruned) placed = nextPlaced;
  }

  async function load(): Promise<void> {
    if (options.isReady && !options.isReady()) return;
    const read = options.read;
    if (!read) {
      if (!settled || available) {
        available = false;
        settled = true;
        publish();
      }
      return;
    }
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    const current = ++run;
    try {
      const next = await read();
      if (current === run) {
        hostData = next;
        available = true;
        settled = true;
        rebuildMaps();
        publish();
      }
    } catch {
      // A host without spaces (404 / non-fork): everything is in General (`available = false`).
      // A host that already answered once keeps its last good data across transient errors.
      if (current === run) {
        const changed = (!hostData && available) || !settled;
        if (!hostData) available = false;
        settled = true;
        if (changed) publish();
      }
    } finally {
      if (current === run && !settled) {
        settled = true;
        publish();
      }
      loading = false;
      if (again) {
        again = false;
        void load();
      }
    }
  }

  function seed(data: WorkspaceSpaces): void {
    if (hostData || settled) return;
    hostData = data;
    available = data.spaces.length > 0;
    rebuildMaps();
    publish();
  }

  async function act(action: WorkspaceSpaceAction): Promise<WorkspaceSpaceActionResult> {
    const send = options.act;
    if (!send) throw new Error(sourceText("error.team.workspaceUnsupported"));
    run += 1;
    const result = await send(action);
    run += 1;
    hostData = result;
    available = true;
    settled = true;
    if (action.kind === "place-channel") {
      placed = { ...placed, [action.channelId]: action.spaceId };
    }
    rebuildMaps();
    publish();
    void load();
    return result;
  }

  function currentSpaceId(): string {
    if (!available) return GENERAL_SPACE_ID;
    return known(options.getSavedSpaceId(), currentSnapshot.data.spaces);
  }

  function agentSpace(agentId: string): string {
    return known(agentSpaces.get(agentId), currentSnapshot.data.spaces);
  }

  function channelSpace(channelId: string): string {
    return known(channelSpaces.get(channelId) ?? placed[channelId], currentSnapshot.data.spaces);
  }

  function knowsAgent(agentId: string): boolean {
    return agentSpaces.has(agentId);
  }

  function knowsChannel(channelId: string): boolean {
    return channelSpaces.has(channelId) || channelId in placed;
  }

  function syncSavedSpace(): void {
    const nextSpaceId = currentSpaceId();
    if (nextSpaceId === currentSnapshot.currentSpaceId) return;
    publish();
  }

  function selectSpace(spaceId: string): void {
    options.saveSpaceId(spaceId);
    syncSavedSpace();
  }

  function followConversation(target: FollowConversationTarget): boolean {
    if (!available) return false;
    if (target.agentId !== undefined) {
      if (!knowsAgent(target.agentId)) return false;
      const spaceId = agentSpace(target.agentId);
      if (spaceId === currentSpaceId()) return false;
      selectSpace(spaceId);
      return true;
    }
    if (target.channelId !== undefined) {
      if (!knowsChannel(target.channelId)) return false;
      const spaceId = channelSpace(target.channelId);
      if (spaceId === currentSpaceId()) return false;
      selectSpace(spaceId);
      return true;
    }
    return false;
  }

  function notePlacedChannel(channelId: string, spaceId: string): void {
    if (!channelId || !spaceId || placed[channelId] === spaceId) return;
    placed = { ...placed, [channelId]: spaceId };
    publish();
  }

  function noteKnownIds(agentIds: readonly string[], channelIds: readonly string[]): void {
    if (!available) return;
    const fresh: string[] = [];
    for (const id of agentIds) {
      if (!agentSpaces.has(id) && !askedFor.has(id)) fresh.push(id);
    }
    for (const id of channelIds) {
      if (!channelSpaces.has(id) && !askedFor.has(id)) fresh.push(id);
    }
    if (fresh.length === 0) return;
    for (const id of fresh) askedFor.add(id);
    void load();
  }

  function reset(): void {
    run += 1;
    again = false;
    hostData = null;
    available = false;
    settled = false;
    placed = {};
    agentSpaces = new Map();
    channelSpaces = new Map();
    askedFor.clear();
    publish();
  }

  return {
    get data() {
      return currentSnapshot.data;
    },
    get available() {
      return currentSnapshot.available;
    },
    get settled() {
      return currentSnapshot.settled;
    },
    get placed() {
      return currentSnapshot.placed;
    },
    snapshot: () => currentSnapshot,
    list: () => currentSnapshot.data.spaces,
    space: (spaceId) => currentSnapshot.data.spaces.find((item) => item.id === spaceId),
    find: (slugOrId) =>
      currentSnapshot.data.spaces.find((item) => item.slug === slugOrId) ??
      currentSnapshot.data.spaces.find((item) => item.id === slugOrId),
    currentSpaceId,
    agentSpace,
    channelSpace,
    knowsAgent,
    knowsChannel,
    agentInCurrent: (agentId) => agentSpace(agentId) === currentSpaceId(),
    channelInCurrent: (channelId) => channelSpace(channelId) === currentSpaceId(),
    selectSpace,
    syncSavedSpace,
    followConversation,
    notePlacedChannel,
    noteKnownIds,
    load,
    seed,
    act,
    reset,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface SpaceUnreadRow {
  /** Conversation id (channel id, or `agent:<agentId>` for an agent DM). */
  readonly id: string;
  /** Space id this row belongs to. */
  readonly spaceId: string;
  /** Whether the row has unread messages. */
  readonly unread?: boolean | undefined;
  /** Unread mention count for this row. */
  readonly mentionCount?: number | undefined;
  /** True when the row is explicitly muted (in addition to `prefs.muted`). */
  readonly muted?: boolean | undefined;
}

export interface SpaceUnreadSummary {
  readonly unread: boolean;
  readonly mentions: number;
}

export interface SpaceUnreadCountsInput {
  readonly rows: readonly SpaceUnreadRow[];
  readonly currentSpaceId: string;
  /** Optional sidebar prefs used to exclude muted/notifyNothing rows and restrict notifyMentions rows to mentions. */
  readonly prefs?: Pick<WorkspaceSidebarPrefs, "muted" | "notifyMentions" | "notifyNothing"> | undefined;
}

export interface SpaceUnreadCountsResult {
  readonly bySpace: Readonly<Record<string, SpaceUnreadSummary>>;
  readonly elsewhereUnread: boolean;
  readonly elsewhereMentions: number;
}

/**
 * Computes per-space unread and mention totals, plus aggregate "elsewhere" indicators for spaces
 * other than `currentSpaceId`. Excludes muted and `notifyNothing` rows, and counts only mentions
 * for `notifyMentions` rows.
 */
export function computeSpaceUnreadCounts(input: SpaceUnreadCountsInput): SpaceUnreadCountsResult {
  const mutedSet = new Set(input.prefs?.muted ?? []);
  const nothingSet = new Set(input.prefs?.notifyNothing ?? []);
  const mentionsOnlySet = new Set(input.prefs?.notifyMentions ?? []);

  const bySpace: Record<string, SpaceUnreadSummary> = {};

  for (const row of input.rows) {
    if (row.muted === true || mutedSet.has(row.id) || nothingSet.has(row.id)) continue;
    const mentions =
      typeof row.mentionCount === "number" && Number.isFinite(row.mentionCount) ? Math.max(0, row.mentionCount) : 0;
    const mentionsOnly = mentionsOnlySet.has(row.id);
    const rowUnread = mentions > 0 || (!mentionsOnly && row.unread === true);
    if (!rowUnread && mentions === 0) continue;
    const existing = bySpace[row.spaceId];
    if (existing) {
      bySpace[row.spaceId] = {
        unread: existing.unread || rowUnread,
        mentions: existing.mentions + mentions,
      };
    } else {
      bySpace[row.spaceId] = { unread: rowUnread, mentions };
    }
  }

  let elsewhereUnread = false;
  let elsewhereMentions = 0;
  for (const [spaceId, summary] of Object.entries(bySpace)) {
    if (spaceId === input.currentSpaceId) continue;
    elsewhereUnread ||= summary.unread;
    elsewhereMentions += summary.mentions;
  }

  return { bySpace, elsewhereUnread, elsewhereMentions };
}
