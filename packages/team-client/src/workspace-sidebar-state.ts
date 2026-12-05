/*
 * Pure, framework-free workspace sidebar sections and synced revision/rebase state machine.
 * Shared across web, desktop, and mobile without SolidJS or browser globals.
 */

import {
  boundedWorkspaceSidebar,
  rebaseWorkspaceSidebar,
  type WorkspaceAgentNoise,
  type WorkspaceNotifyLevel,
  type WorkspaceSidebar,
  type WorkspaceSidebarGroupOptions,
  type WorkspaceSidebarPrefs,
  type WorkspaceSidebarSection,
  type WorkspaceSidebarShow,
  type WorkspaceSidebarSort,
  withWorkspaceAgentNoise,
  withWorkspaceNotifyLevel,
  workspaceAgentNoise,
  workspaceNotifyLevel,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { DeviceKeyValuePort, DeviceSeenStore } from "./device-storage-port";

export const STARRED_SECTION = "starred";
export const AGENT_DM_PREFIX = "agent:";

const BUILT_IN = new Set(["channels", "direct", STARRED_SECTION]);
const STARRED_MIGRATION_MARKER = "v1";

/** Formats an agent id as a synced sidebar conversation id (`agent:<agentId>`). */
export function agentDmConversationId(agentId: string): string {
  return agentId.startsWith(AGENT_DM_PREFIX) ? agentId : `${AGENT_DM_PREFIX}${agentId}`;
}

export type SidebarSort = WorkspaceSidebarSort;
export type SidebarShow = WorkspaceSidebarShow;

export interface SidebarChannelRow {
  id: string;
  name: string;
  unread?: boolean | undefined;
  mentionCount?: number | undefined;
  muted?: boolean | undefined;
  draft?: boolean | undefined;
  activityAt?: number | undefined;
  needsYou?: boolean | undefined;
}

export interface SidebarDirectRow {
  id: string;
  members: readonly { name: string }[];
  unread?: boolean | undefined;
  mentionCount?: number | undefined;
  muted?: boolean | undefined;
  draft?: boolean | undefined;
  activityAt?: number | undefined;
  needsYou?: boolean | undefined;
}

export type SidebarSectionItem<
  ChannelRow extends SidebarChannelRow = SidebarChannelRow,
  DirectRow extends SidebarDirectRow = SidebarDirectRow,
> = { type: "channel"; row: ChannelRow } | { type: "direct"; row: DirectRow };

export interface SidebarSectionView<
  ChannelRow extends SidebarChannelRow = SidebarChannelRow,
  DirectRow extends SidebarDirectRow = SidebarDirectRow,
> {
  id: string;
  kind: "starred" | "channels" | "direct" | "custom";
  name?: string | undefined;
  items: SidebarSectionItem<ChannelRow, DirectRow>[];
  sort: SidebarSort;
  show: SidebarShow;
}

export interface SidebarSectionOptions {
  sort?: SidebarSort;
  show?: SidebarShow;
}

export interface SidebarSectionsInput<
  ChannelRow extends SidebarChannelRow = SidebarChannelRow,
  DirectRow extends SidebarDirectRow = SidebarDirectRow,
> {
  /** The channel and DM rows of the space that shows, after the text filter, in their group order. */
  channels: readonly ChannelRow[];
  direct: readonly DirectRow[];
  prefs: WorkspaceSidebarPrefs;
  activeId: string | undefined;
  /** The conversations with a draft that is not sent. */
  draftIds: ReadonlySet<string>;
  /** A text filter is on: every match shows, whatever a section's Show says. */
  filtering: boolean;
}

/** The display label of a sidebar row, used for alphabetical sorting. */
export function sidebarSectionItemLabel<ChannelRow extends SidebarChannelRow, DirectRow extends SidebarDirectRow>(
  item: SidebarSectionItem<ChannelRow, DirectRow>,
): string {
  return item.type === "channel" ? item.row.name : item.row.members.map((member) => member.name).join(", ");
}

/** The sort and the filter of a section; a section with no entry sorts `custom` and shows `all`. */
export function sectionOptions(
  prefs: WorkspaceSidebarPrefs,
  sectionId: string,
): { sort: SidebarSort; show: SidebarShow } {
  const entry = prefs.groupOptions?.find((item) => item.id === sectionId);
  return { sort: entry?.sort ?? "custom", show: entry?.show ?? "all" };
}

const LABEL_COLLATOR = typeof Intl !== "undefined" && typeof Intl.Collator === "function" ? new Intl.Collator() : null;

function compareLabels(left: string, right: string): number {
  return LABEL_COLLATOR ? LABEL_COLLATOR.compare(left, right) : left.localeCompare(right);
}

interface RowAttention {
  unread: boolean;
  mentions: number;
}

function rowAttention(
  row: SidebarChannelRow | SidebarDirectRow,
  mutedSet: ReadonlySet<string>,
  nothingSet: ReadonlySet<string>,
  mentionsOnlySet: ReadonlySet<string>,
): RowAttention {
  if (row.muted === true || mutedSet.has(row.id) || nothingSet.has(row.id)) {
    return { unread: false, mentions: 0 };
  }
  const mentions =
    typeof row.mentionCount === "number" && Number.isFinite(row.mentionCount) ? Math.max(0, row.mentionCount) : 0;
  const mentionsOnly = mentionsOnlySet.has(row.id);
  const unread = mentions > 0 || (!mentionsOnly && row.unread === true);
  return { unread, mentions };
}

function sorted<ChannelRow extends SidebarChannelRow, DirectRow extends SidebarDirectRow>(
  items: SidebarSectionItem<ChannelRow, DirectRow>[],
  sort: SidebarSort,
  attentionById: ReadonlyMap<string, RowAttention>,
): SidebarSectionItem<ChannelRow, DirectRow>[] {
  if (sort === "custom") return items;
  // Priority: what waits for the reader first, then mentions, then unread conversations, then the newest.
  const decorated = items.map((item) => {
    const attention = attentionById.get(item.row.id);
    const mentions = attention?.mentions ?? 0;
    const unread = attention?.unread ?? false;
    return {
      item,
      label: sidebarSectionItemLabel(item).toLocaleLowerCase(),
      at: item.row.activityAt ?? 0,
      rank: item.row.needsYou ? 0 : mentions > 0 ? 1 : unread ? 2 : 3,
    };
  });
  const byName = (left: (typeof decorated)[number], right: (typeof decorated)[number]) =>
    compareLabels(left.label, right.label);
  const byRecent = (left: (typeof decorated)[number], right: (typeof decorated)[number]) =>
    right.at - left.at || byName(left, right);
  if (sort === "alpha") decorated.sort(byName);
  else if (sort === "recent") decorated.sort(byRecent);
  else decorated.sort((left, right) => left.rank - right.rank || byRecent(left, right));
  return decorated.map((entry) => entry.item);
}

function shown<ChannelRow extends SidebarChannelRow, DirectRow extends SidebarDirectRow>(
  items: SidebarSectionItem<ChannelRow, DirectRow>[],
  show: SidebarShow,
  activeId: string | undefined,
  attentionById: ReadonlyMap<string, RowAttention>,
): SidebarSectionItem<ChannelRow, DirectRow>[] {
  if (show === "all") return items;
  return items.filter((item) => {
    if (item.row.id === activeId || item.row.needsYou === true) return true;
    const attention = attentionById.get(item.row.id);
    return show === "mentions" ? (attention?.mentions ?? 0) > 0 : (attention?.unread ?? false);
  });
}

/**
 * The sections in the order they show: Starred (when it has rows), the reader's sections, Channels,
 * Direct messages. A conversation shows in one section only: Starred first, then the first of the
 * reader's sections that has it, else its own group.
 */
export function sidebarSections<ChannelRow extends SidebarChannelRow, DirectRow extends SidebarDirectRow>(
  input: SidebarSectionsInput<ChannelRow, DirectRow>,
): SidebarSectionView<ChannelRow, DirectRow>[] {
  const mutedSet = new Set(input.prefs.muted);
  const nothingSet = new Set(input.prefs.notifyNothing ?? []);
  const mentionsOnlySet = new Set(input.prefs.notifyMentions ?? []);
  const attentionById = new Map<string, RowAttention>();
  const items = new Map<string, SidebarSectionItem<ChannelRow, DirectRow>>();
  const withDraft = <Row extends { id: string; draft?: boolean | undefined }>(row: Row): Row =>
    input.draftIds.has(row.id) ? { ...row, draft: true } : row;
  for (const row of input.channels) {
    attentionById.set(row.id, rowAttention(row, mutedSet, nothingSet, mentionsOnlySet));
    items.set(row.id, { type: "channel", row: withDraft(row) });
  }
  for (const row of input.direct) {
    attentionById.set(row.id, rowAttention(row, mutedSet, nothingSet, mentionsOnlySet));
    items.set(row.id, { type: "direct", row: withDraft(row) });
  }
  const claimed = new Set<string>();
  const take = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const item = items.get(id);
      if (!item || claimed.has(id)) return [];
      claimed.add(id);
      return [item];
    });
  const build = (
    id: string,
    kind: SidebarSectionView<ChannelRow, DirectRow>["kind"],
    rows: SidebarSectionItem<ChannelRow, DirectRow>[],
    name?: string,
  ): SidebarSectionView<ChannelRow, DirectRow> => {
    const { sort, show } = sectionOptions(input.prefs, id);
    return {
      id,
      kind,
      ...(name === undefined ? {} : { name }),
      items: shown(sorted(rows, sort, attentionById), input.filtering ? "all" : show, input.activeId, attentionById),
      sort,
      show,
    };
  };
  const starred = take(input.prefs.starred ?? []);
  const custom = (input.prefs.sections ?? []).map((section) => ({ section, rows: take(section.ids) }));
  const rest = (rows: readonly { id: string }[]) =>
    rows.flatMap((row) => {
      const item = items.get(row.id);
      return item && !claimed.has(row.id) ? [item] : [];
    });
  const channels = rest(input.channels);
  const direct = rest(input.direct);
  return [
    ...(starred.length ? [build(STARRED_SECTION, "starred", starred)] : []),
    // A filter hides the reader's sections that have no match, as it hides rows.
    ...custom
      .filter((entry) => !input.filtering || entry.rows.length > 0)
      .map((entry) => build(entry.section.id, "custom", entry.rows, entry.section.name)),
    build("channels", "channels", channels),
    build("direct", "direct", direct),
  ];
}

/** The section that a conversation is in now: `starred`, a section id, or null for its own group. */
export function sectionOf(prefs: WorkspaceSidebarPrefs, conversationId: string): string | null {
  if (prefs.starred?.includes(conversationId)) return STARRED_SECTION;
  return prefs.sections?.find((section) => section.ids.includes(conversationId))?.id ?? null;
}

/**
 * The preferences with the conversation in `target`: `starred`, a section id, or `channels` or
 * `direct` (null too) for its own group. `beforeId` places it above that row; null puts it last.
 */
export function withConversationIn(
  prefs: WorkspaceSidebarPrefs,
  conversationId: string,
  target: string | null,
  beforeId: string | null = null,
): WorkspaceSidebarPrefs {
  const place = (ids: readonly string[]) => {
    const others = ids.filter((id) => id !== conversationId);
    const at = beforeId ? others.indexOf(beforeId) : -1;
    return at < 0 ? [...others, conversationId] : [...others.slice(0, at), conversationId, ...others.slice(at)];
  };
  const without = (ids: readonly string[] | undefined) => (ids ?? []).filter((id) => id !== conversationId);
  const home = target === null || target === "channels" || target === "direct";
  const next: WorkspaceSidebarPrefs = {
    ...prefs,
    ...(target === STARRED_SECTION
      ? { starred: place(prefs.starred ?? []) }
      : prefs.starred === undefined
        ? {}
        : { starred: without(prefs.starred) }),
    ...(prefs.sections === undefined
      ? {}
      : {
          sections: prefs.sections.map((section) => ({
            ...section,
            ids: section.id === target ? place(section.ids) : without(section.ids),
          })),
        }),
  };
  // Back in its group, a drop above a row places it there in the group's own order.
  if (home && target && beforeId) {
    const group = target === "channels" ? "channels" : "direct";
    next.order = { ...prefs.order, [group]: place(prefs.order[group]) };
  }
  return next;
}

/**
 * A new section id: short, and unlike every built-in group.
 * Accepts an optional UUID generator for runtimes without Web Crypto (such as Hermes).
 */
export function newSectionId(randomUuid?: () => string): string {
  const raw =
    randomUuid?.() ??
    (typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
  return `section-${raw.replaceAll("-", "").slice(0, 8)}`;
}

/** The preferences with a new section after the others, holding `conversationId` when one is given. */
export function withNewSection(
  prefs: WorkspaceSidebarPrefs,
  id: string,
  name: string,
  conversationId?: string,
): WorkspaceSidebarPrefs {
  const created: WorkspaceSidebarSection = { id, name: name.trim(), ids: [] };
  const next = { ...prefs, sections: [...(prefs.sections ?? []), created] };
  return conversationId ? withConversationIn(next, conversationId, id) : next;
}

export function withSectionName(prefs: WorkspaceSidebarPrefs, id: string, name: string): WorkspaceSidebarPrefs {
  return {
    ...prefs,
    sections: (prefs.sections ?? []).map((section) =>
      section.id === id ? { ...section, name: name.trim() } : section,
    ),
  };
}

/** The preferences without the section. Its conversations go back to their own groups. */
export function withoutSection(prefs: WorkspaceSidebarPrefs, id: string): WorkspaceSidebarPrefs {
  return {
    ...prefs,
    sections: (prefs.sections ?? []).filter((section) => section.id !== id),
    groupOptions: (prefs.groupOptions ?? []).filter((entry) => entry.id !== id),
    collapsed: (prefs.collapsed ?? []).filter((entry) => entry !== id),
  };
}

/** The preferences with a section's sort or filter changed. */
export function withSectionOptions(
  prefs: WorkspaceSidebarPrefs,
  id: string,
  change: SidebarSectionOptions,
): WorkspaceSidebarPrefs {
  const current = prefs.groupOptions?.find((entry) => entry.id === id);
  const merged: WorkspaceSidebarGroupOptions = {
    id,
    ...((change.sort ?? current?.sort) ? { sort: change.sort ?? current?.sort } : {}),
    ...((change.show ?? current?.show) ? { show: change.show ?? current?.show } : {}),
  };
  const others = (prefs.groupOptions ?? []).filter((entry) => entry.id !== id);
  const plain = (merged.sort ?? "custom") === "custom" && (merged.show ?? "all") === "all";
  return { ...prefs, groupOptions: plain ? others : [...others, merged] };
}

/**
 * The preferences after the reader dragged the rows of a section into a new order. The section then
 * sorts in that order (`custom`), as a drag in Slack does.
 */
export function withSectionOrder(prefs: WorkspaceSidebarPrefs, id: string, ids: string[]): WorkspaceSidebarPrefs {
  const custom = withSectionOptions(prefs, id, { sort: "custom" });
  if (id === "channels" || id === "direct") return { ...custom, order: { ...custom.order, [id]: ids } };
  const idSet = new Set(ids);
  if (id === STARRED_SECTION) {
    // Rows of another space keep their places after the ones that show.
    const rest = (prefs.starred ?? []).filter((item) => !idSet.has(item));
    return { ...custom, starred: [...ids, ...rest] };
  }
  return {
    ...custom,
    sections: (custom.sections ?? []).map((section) =>
      section.id === id ? { ...section, ids: [...ids, ...section.ids.filter((item) => !idSet.has(item))] } : section,
    ),
  };
}

/** Whether `id` names a section that the reader made. */
export function isCustomSection(prefs: WorkspaceSidebarPrefs, id: string): boolean {
  return !BUILT_IN.has(id) && (prefs.sections ?? []).some((section) => section.id === id);
}

/**
 * The sections, Starred and the group options in a value that this device kept: what is valid, with
 * the rest left out. The host's decoder is strict; a copy on this device only has to be safe.
 */
export function localSectionPrefs(
  value: DynamicRecord,
): Pick<WorkspaceSidebarPrefs, "starred" | "sections" | "groupOptions"> {
  const ids = (list: unknown): string[] =>
    Array.isArray(list)
      ? list.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 500)
      : [];
  const sections = Array.isArray(value.sections)
    ? value.sections.flatMap((section): WorkspaceSidebarSection[] =>
        isDynamicRecord(section) &&
        typeof section.id === "string" &&
        typeof section.name === "string" &&
        section.name.trim()
          ? [{ id: section.id, name: section.name.slice(0, 80), ids: ids(section.ids) }]
          : [],
      )
    : undefined;
  const sorts: readonly SidebarSort[] = ["custom", "alpha", "recent", "priority"];
  const shows: readonly SidebarShow[] = ["all", "unreads", "mentions"];
  const groupOptions = Array.isArray(value.groupOptions)
    ? value.groupOptions.flatMap((entry): WorkspaceSidebarGroupOptions[] => {
        if (!isDynamicRecord(entry) || typeof entry.id !== "string") return [];
        const sort = sorts.find((item) => item === entry.sort);
        const show = shows.find((item) => item === entry.show);
        return [{ id: entry.id, ...(sort ? { sort } : {}), ...(show ? { show } : {}) }];
      })
    : undefined;
  return {
    ...(Array.isArray(value.starred) ? { starred: ids(value.starred) } : {}),
    ...(sections ? { sections: sections.slice(0, 50) } : {}),
    ...(groupOptions ? { groupOptions: groupOptions.slice(0, 60) } : {}),
  };
}

function safeIdList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 500)
    : [];
}

function emptySidebarPrefs(): WorkspaceSidebarPrefs {
  return {
    order: { channels: [], direct: [] },
    muted: [],
    notifyMentions: [],
    notifyNothing: [],
  };
}

/** Reads the cached per-device sidebar preferences from `DeviceKeyValuePort`, tolerating corrupt entries. */
export function readLocalWorkspaceSidebar(storage: DeviceKeyValuePort, storageKey: string): WorkspaceSidebarPrefs {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return emptySidebarPrefs();
    const value = JSON.parse(raw);
    if (!isDynamicRecord(value)) return emptySidebarPrefs();
    const order = isDynamicRecord(value.order) ? value.order : {};
    return {
      order: { channels: safeIdList(order.channels), direct: safeIdList(order.direct) },
      muted: safeIdList(value.muted),
      ...(Array.isArray(value.closed) ? { closed: safeIdList(value.closed) } : {}),
      ...(typeof value.space === "string" && value.space ? { space: value.space } : {}),
      ...(Array.isArray(value.collapsed) ? { collapsed: safeIdList(value.collapsed) } : {}),
      notifyMentions: safeIdList(value.notifyMentions),
      notifyNothing: safeIdList(value.notifyNothing),
      ...(Array.isArray(value.agentNoiseImportant)
        ? { agentNoiseImportant: safeIdList(value.agentNoiseImportant) }
        : {}),
      ...(Array.isArray(value.agentNoiseDigest) ? { agentNoiseDigest: safeIdList(value.agentNoiseDigest) } : {}),
      ...localSectionPrefs(value),
    };
  } catch {
    return emptySidebarPrefs();
  }
}

function clonePrefs(value: WorkspaceSidebarPrefs): WorkspaceSidebarPrefs {
  return {
    order: {
      channels: [...value.order.channels],
      direct: [...value.order.direct],
    },
    muted: [...value.muted],
    ...(value.closed === undefined ? {} : { closed: [...value.closed] }),
    ...(value.space === undefined ? {} : { space: value.space }),
    ...(value.collapsed === undefined ? {} : { collapsed: [...value.collapsed] }),
    ...(value.notifyMentions === undefined ? {} : { notifyMentions: [...value.notifyMentions] }),
    ...(value.notifyNothing === undefined ? {} : { notifyNothing: [...value.notifyNothing] }),
    ...(value.agentNoiseImportant === undefined ? {} : { agentNoiseImportant: [...value.agentNoiseImportant] }),
    ...(value.agentNoiseDigest === undefined ? {} : { agentNoiseDigest: [...value.agentNoiseDigest] }),
    ...(value.starred === undefined ? {} : { starred: [...value.starred] }),
    ...(value.sections === undefined
      ? {}
      : {
          sections: value.sections.map((section) => ({
            id: section.id,
            name: section.name,
            ids: [...section.ids],
          })),
        }),
    ...(value.groupOptions === undefined ? {} : { groupOptions: value.groupOptions.map((entry) => ({ ...entry })) }),
  };
}

function hasAnyLocalSidebarData(local: WorkspaceSidebarPrefs): boolean {
  return Boolean(
    local.order.channels.length ||
      local.order.direct.length ||
      local.muted.length ||
      local.closed?.length ||
      local.space ||
      local.collapsed?.length ||
      local.starred?.length ||
      local.sections?.length ||
      local.groupOptions?.length ||
      local.notifyMentions?.length ||
      local.notifyNothing?.length ||
      local.agentNoiseImportant?.length ||
      local.agentNoiseDigest?.length,
  );
}

function mergeHostSidebar(local: WorkspaceSidebarPrefs, hosted: WorkspaceSidebarPrefs): WorkspaceSidebarPrefs {
  // The space is this device's own: a save from another device does not pull this device away.
  // A device with no saved space yet adopts the host's space.
  const space = local.space ?? hosted.space;
  const collapsed = hosted.collapsed ?? local.collapsed;
  const { baseRevision: _base, ...kept } = hosted;
  const starred = hosted.starred ?? local.starred;
  const sections = hosted.sections ?? local.sections;
  const groupOptions = hosted.groupOptions ?? local.groupOptions;
  const agentNoiseImportant = hosted.agentNoiseImportant ?? local.agentNoiseImportant;
  const agentNoiseDigest = hosted.agentNoiseDigest ?? local.agentNoiseDigest;
  return {
    ...kept,
    ...(space ? { space } : {}),
    ...(collapsed ? { collapsed } : {}),
    ...(starred ? { starred } : {}),
    ...(sections ? { sections } : {}),
    ...(groupOptions ? { groupOptions } : {}),
    notifyMentions: hosted.notifyMentions ?? local.notifyMentions ?? [],
    notifyNothing: hosted.notifyNothing ?? local.notifyNothing ?? [],
    ...(agentNoiseImportant ? { agentNoiseImportant } : {}),
    ...(agentNoiseDigest ? { agentNoiseDigest } : {}),
  };
}

function readerIncludes(readerIds: ReadonlySet<string> | readonly string[], memberId: string): boolean {
  return "has" in readerIds ? readerIds.has(memberId) : readerIds.includes(memberId);
}

/**
 * Where the sidebar lives for this reader and server.
 * - `pending`: the host value has not been read yet.
 * - `host`: the host keeps it per member, so it follows the account.
 * - `local`: the host has no sidebar route (an older host) or could not answer; kept locally.
 */
export type WorkspaceSidebarHome = "pending" | "host" | "local";

export interface WorkspaceSidebarSnapshot {
  readonly prefs: WorkspaceSidebarPrefs;
  readonly home: WorkspaceSidebarHome;
  readonly revision: number | undefined;
  readonly notifyLevelsSupported: boolean;
  readonly agentNoiseSupported: boolean;
}

export interface WorkspaceSidebarControllerOptions {
  /** Per-device key-value storage port (replaces `localStorage`). */
  storage: DeviceKeyValuePort;
  /** Storage key for this server/reader scope. */
  storageKey: string;
  /** Reads the host's synced sidebar prefs. Omit when unsupported. */
  read: (() => Promise<WorkspaceSidebar>) | undefined;
  /** Saves synced sidebar prefs to the host. Omit when unsupported. */
  write: ((prefs: WorkspaceSidebarPrefs) => Promise<WorkspaceSidebar>) | undefined;
  /** Optional readiness check; when it returns false, `readFromHost()` is a no-op. */
  isReady?: () => boolean;
}

export interface WorkspaceSidebarController {
  /** Referentially stable snapshot for `useSyncExternalStore` consumers. */
  snapshot(): WorkspaceSidebarSnapshot;
  prefs(): WorkspaceSidebarPrefs;
  home(): WorkspaceSidebarHome;
  revision(): number | undefined;
  notifyLevelsSupported(): boolean;
  agentNoiseSupported(): boolean;
  /** Reads the host value and applies or rebases it with local state. */
  readFromHost(): Promise<void>;
  /** Applies an update locally, persists to `DeviceKeyValuePort`, and serializes host writes with `baseRevision`. */
  save(updater: (prefs: WorkspaceSidebarPrefs) => WorkspaceSidebarPrefs): void;
  /** Handles a `workspace-sidebar-changed` host event, reloading if it applies to this reader. */
  applyHostEvent(
    memberId: string | undefined,
    readerIds: ReadonlySet<string> | readonly string[],
  ): Promise<void> | void;
  toggleCollapsed(sectionId: string, collapsed?: boolean): void;
  toggleStarred(conversationId: string, starred?: boolean): void;
  toggleMuted(conversationId: string, muted?: boolean): void;
  setNotifyLevel(conversationId: string, level: WorkspaceNotifyLevel | null): void;
  setAgentNoise(agentId: string, noise: WorkspaceAgentNoise): void;
  closeDm(conversationId: string): void;
  reopenDm(conversationId: string): void;
  setSpace(spaceId: string): void;
  /**
   * Migrates legacy per-device pinned agents and channels into synced `prefs.starred` once per server,
   * using the `"starred-migrated"` bucket in `DeviceSeenStore`.
   * Returns true if any ids were added to `starred`.
   */
  migrateLocalPinsOnce(
    seenStore: DeviceSeenStore,
    serverId: string,
    pinnedAgentIds: readonly string[],
    pinnedChannelIds: readonly string[],
  ): boolean;
  notifyLevel(conversationId: string): WorkspaceNotifyLevel | null;
  chosenNotifyLevel(conversationId: string): WorkspaceNotifyLevel | null;
  agentNoise(agentId: string): WorkspaceAgentNoise;
  isCollapsed(sectionId: string): boolean;
  isStarred(conversationId: string): boolean;
  isMuted(conversationId: string): boolean;
  isClosed(conversationId: string): boolean;
  /** Resets host sync state and reloads cached local preferences from `storage`. */
  reset(): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Pure, framework-free state machine for synced workspace sidebar preferences.
 * Handles local caching via `DeviceKeyValuePort`, serialized host saves with `baseRevision`,
 * and three-way rebase via `rebaseWorkspaceSidebar` when concurrent edits occur.
 */
export function createWorkspaceSidebarController(
  options: WorkspaceSidebarControllerOptions,
): WorkspaceSidebarController {
  let prefs: WorkspaceSidebarPrefs = readLocalWorkspaceSidebar(options.storage, options.storageKey);
  /** Local baseline before any edits in this session, used if edits precede the first host read. */
  let initialLocalPrefs: WorkspaceSidebarPrefs = clonePrefs(prefs);
  let home: WorkspaceSidebarHome = "pending";
  let revision: number | undefined;
  let notifyLevelsSupported = false;
  let agentNoiseSupported = false;
  /** Last host snapshot applied or observed, used as the rebase base for pending local edits. */
  let lastHostPrefs: WorkspaceSidebarPrefs | null = null;

  let unsent = false;
  let keyRun = 0;
  let readRun = 0;
  let sendingRun = -1;
  let edits = 0;
  let sentEdits = 0;

  const listeners = new Set<() => void>();

  function buildSnapshot(): WorkspaceSidebarSnapshot {
    return {
      prefs,
      home,
      revision,
      notifyLevelsSupported,
      agentNoiseSupported,
    };
  }

  let currentSnapshot: WorkspaceSidebarSnapshot = buildSnapshot();

  function publish(): void {
    currentSnapshot = buildSnapshot();
    for (const listener of listeners) listener();
  }

  function writeLocal(value: WorkspaceSidebarPrefs): void {
    try {
      options.storage.setItem(options.storageKey, JSON.stringify(value));
    } catch {
      // Keep the in-memory value for this session if storage is temporarily unavailable.
    }
  }

  function applyHostSidebar(hosted: WorkspaceSidebarPrefs, nextRevision: number | undefined): void {
    const merged = mergeHostSidebar(prefs, hosted);
    prefs = merged;
    lastHostPrefs = clonePrefs(hosted);
    revision = nextRevision;
    writeLocal(merged);
    publish();
  }

  function rebaseLocalOntoHost(hosted: WorkspaceSidebarPrefs, nextRevision: number | undefined): void {
    const localSpace = prefs.space;
    const base = lastHostPrefs ?? initialLocalPrefs;
    try {
      const mergedHost = mergeHostSidebar(prefs, hosted);
      const rebased = rebaseWorkspaceSidebar(
        boundedWorkspaceSidebar(base),
        boundedWorkspaceSidebar(prefs),
        boundedWorkspaceSidebar(mergedHost),
      );
      prefs = {
        ...rebased,
        ...(localSpace ? { space: localSpace } : {}),
        notifyMentions: rebased.notifyMentions ?? [],
        notifyNothing: rebased.notifyNothing ?? [],
      };
    } catch {
      // Keep local prefs as-is; the next serialized write will send them.
    }
    lastHostPrefs = clonePrefs(hosted);
    revision = nextRevision;
    writeLocal(prefs);
    publish();
  }

  async function send(): Promise<void> {
    const write = options.write;
    const run = keyRun;
    if (!write || home !== "host" || sendingRun === run) return;
    sendingRun = run;
    try {
      while (unsent && run === keyRun) {
        unsent = false;
        sentEdits = edits;
        const payload = boundedWorkspaceSidebar({
          ...clonePrefs(prefs),
          closed: prefs.closed ?? [],
          ...(revision === undefined ? {} : { baseRevision: revision }),
        });
        let answer: WorkspaceSidebar;
        try {
          answer = await write(payload);
        } catch {
          // Keep the change locally; the next read from the host will retry.
          if (run === keyRun) unsent = true;
          return;
        }
        if (run !== keyRun) return;
        const nextNotify = answer.notifyLevels === true;
        const nextNoise = answer.agentNoise === true;
        if (nextNotify) notifyLevelsSupported = true;
        if (nextNoise) agentNoiseSupported = true;
        if (answer.sidebar) {
          if (edits === sentEdits) {
            applyHostSidebar(answer.sidebar, answer.revision);
          } else {
            // The reader edited again while this write was in flight: rebase pending edits onto the host's answer.
            rebaseLocalOntoHost(answer.sidebar, answer.revision);
          }
        }
      }
    } finally {
      if (sendingRun === run) sendingRun = -1;
    }
  }

  async function readFromHost(): Promise<void> {
    if (options.isReady && !options.isReady()) return;
    const read = options.read;
    if (!read) {
      if (home !== "local") {
        home = "local";
        publish();
      }
      return;
    }
    const currentKeyRun = keyRun;
    const currentReadRun = ++readRun;
    const editsAtStart = edits;
    let hosted: WorkspaceSidebarPrefs | null;
    let nextRevision: number | undefined;
    let nextNotifyLevels = notifyLevelsSupported;
    let nextAgentNoise = agentNoiseSupported;
    try {
      const answer = await read();
      hosted = answer.sidebar;
      nextRevision = answer.revision;
      nextNotifyLevels = answer.notifyLevels === true;
      nextAgentNoise = answer.agentNoise === true;
    } catch {
      if (currentKeyRun === keyRun && currentReadRun === readRun && home !== "local") {
        home = "local";
        publish();
      }
      return;
    }
    if (currentKeyRun !== keyRun || currentReadRun !== readRun) return;

    const flagsChanged =
      home !== "host" || notifyLevelsSupported !== nextNotifyLevels || agentNoiseSupported !== nextAgentNoise;
    home = "host";
    notifyLevelsSupported = nextNotifyLevels;
    agentNoiseSupported = nextAgentNoise;

    if (nextRevision !== undefined && revision !== undefined && nextRevision < revision) {
      if (flagsChanged) publish();
      return;
    }

    if (hosted) {
      if (edits !== editsAtStart || unsent || sendingRun === currentKeyRun) {
        rebaseLocalOntoHost(hosted, nextRevision);
        if (sentEdits !== edits || unsent) {
          unsent = true;
          void send();
        }
        return;
      }
      applyHostSidebar(hosted, nextRevision);
      return;
    }

    if (flagsChanged) publish();
    if (!hasAnyLocalSidebarData(prefs)) return;
    unsent = true;
    void send();
  }

  function save(updater: (current: WorkspaceSidebarPrefs) => WorkspaceSidebarPrefs): void {
    const prevSerialized = JSON.stringify(prefs);
    const next = updater(clonePrefs(prefs));
    const nextSerialized = JSON.stringify(next);
    if (nextSerialized === prevSerialized) return;
    prefs = next;
    edits += 1;
    writeLocal(next);
    unsent = true;
    publish();
    void send();
  }

  function applyHostEvent(
    memberId: string | undefined,
    readerIds: ReadonlySet<string> | readonly string[],
  ): Promise<void> | void {
    if (!memberId || readerIncludes(readerIds, memberId)) {
      return readFromHost();
    }
    return undefined;
  }

  function toggleCollapsed(sectionId: string, collapsed?: boolean): void {
    save((current) => {
      const list = current.collapsed ?? [];
      const isCurrentlyCollapsed = list.includes(sectionId);
      const nextCollapsed = collapsed ?? !isCurrentlyCollapsed;
      if (nextCollapsed === isCurrentlyCollapsed) return current;
      return {
        ...current,
        collapsed: nextCollapsed ? [...list, sectionId] : list.filter((entry) => entry !== sectionId),
      };
    });
  }

  function toggleStarred(conversationId: string, starred?: boolean): void {
    save((current) => {
      const isCurrentlyStarred = (current.starred ?? []).includes(conversationId);
      const nextStarred = starred ?? !isCurrentlyStarred;
      if (nextStarred === isCurrentlyStarred) return current;
      return withConversationIn(current, conversationId, nextStarred ? STARRED_SECTION : null);
    });
  }

  function toggleMuted(conversationId: string, muted?: boolean): void {
    save((current) => {
      const isCurrentlyMuted = current.muted.includes(conversationId);
      const nextMuted = muted ?? !isCurrentlyMuted;
      if (nextMuted === isCurrentlyMuted) return current;
      return {
        ...current,
        muted: nextMuted
          ? [...current.muted, conversationId]
          : current.muted.filter((entry) => entry !== conversationId),
      };
    });
  }

  function setNotifyLevel(conversationId: string, level: WorkspaceNotifyLevel | null): void {
    save((current) => {
      const next = withWorkspaceNotifyLevel(current, conversationId, level);
      return {
        ...next,
        // "All" or "Mentions" is not muted: turning notifications back on clears mute.
        muted: level !== "nothing" ? next.muted.filter((item) => item !== conversationId) : next.muted,
      };
    });
  }

  function setAgentNoise(agentId: string, noise: WorkspaceAgentNoise): void {
    save((current) => {
      const next = withWorkspaceAgentNoise(current, agentId, noise);
      return {
        ...next,
        agentNoiseImportant: next.agentNoiseImportant ?? [],
        agentNoiseDigest: next.agentNoiseDigest ?? [],
      };
    });
  }

  function closeDm(conversationId: string): void {
    save((current) => {
      const others = (current.closed ?? []).filter((item) => item !== conversationId);
      return { ...current, closed: [...others, conversationId] };
    });
  }

  function reopenDm(conversationId: string): void {
    if (!(prefs.closed ?? []).includes(conversationId)) return;
    save((current) => ({
      ...current,
      closed: (current.closed ?? []).filter((item) => item !== conversationId),
    }));
  }

  function setSpace(spaceId: string): void {
    if (prefs.space === spaceId) return;
    save((current) => ({ ...current, space: spaceId }));
  }

  function migrateLocalPinsOnce(
    seenStore: DeviceSeenStore,
    serverId: string,
    pinnedAgentIds: readonly string[],
    pinnedChannelIds: readonly string[],
  ): boolean {
    if (seenStore.has("starred-migrated", serverId, STARRED_MIGRATION_MARKER)) return false;

    const candidates: string[] = [];
    for (const agentId of pinnedAgentIds) {
      if (agentId) candidates.push(agentDmConversationId(agentId));
    }
    for (const channelId of pinnedChannelIds) {
      if (channelId) candidates.push(channelId);
    }

    const assigned = new Set<string>(prefs.starred ?? []);
    for (const section of prefs.sections ?? []) {
      for (const id of section.ids) assigned.add(id);
    }

    const toAdd: string[] = [];
    const seenCandidates = new Set<string>();
    for (const id of candidates) {
      if (seenCandidates.has(id)) continue;
      seenCandidates.add(id);
      // Do not duplicate already-starred items or pull items out of a synced custom section.
      if (assigned.has(id)) continue;
      toAdd.push(id);
    }

    if (toAdd.length > 0) {
      save((current) => {
        const existing = current.starred ?? [];
        const existingSet = new Set(existing);
        const merged = [...existing, ...toAdd.filter((id) => !existingSet.has(id))];
        return { ...current, starred: merged };
      });
    }

    seenStore.add("starred-migrated", serverId, STARRED_MIGRATION_MARKER);
    return toAdd.length > 0;
  }

  function reset(): void {
    keyRun += 1;
    unsent = false;
    home = "pending";
    revision = undefined;
    notifyLevelsSupported = false;
    agentNoiseSupported = false;
    lastHostPrefs = null;
    prefs = readLocalWorkspaceSidebar(options.storage, options.storageKey);
    initialLocalPrefs = clonePrefs(prefs);
    publish();
  }

  return {
    snapshot: () => currentSnapshot,
    prefs: () => currentSnapshot.prefs,
    home: () => currentSnapshot.home,
    revision: () => currentSnapshot.revision,
    notifyLevelsSupported: () => currentSnapshot.notifyLevelsSupported,
    agentNoiseSupported: () => currentSnapshot.agentNoiseSupported,
    readFromHost,
    save,
    applyHostEvent,
    toggleCollapsed,
    toggleStarred,
    toggleMuted,
    setNotifyLevel,
    setAgentNoise,
    closeDm,
    reopenDm,
    setSpace,
    migrateLocalPinsOnce,
    notifyLevel: (conversationId) => workspaceNotifyLevel(currentSnapshot.prefs, conversationId),
    chosenNotifyLevel: (conversationId) =>
      workspaceNotifyLevel(
        {
          muted: [],
          notifyMentions: currentSnapshot.prefs.notifyMentions,
          notifyNothing: currentSnapshot.prefs.notifyNothing,
        },
        conversationId,
      ),
    agentNoise: (agentId) => workspaceAgentNoise(currentSnapshot.prefs, agentId),
    isCollapsed: (sectionId) => (currentSnapshot.prefs.collapsed ?? []).includes(sectionId),
    isStarred: (conversationId) => (currentSnapshot.prefs.starred ?? []).includes(conversationId),
    isMuted: (conversationId) => currentSnapshot.prefs.muted.includes(conversationId),
    isClosed: (conversationId) => (currentSnapshot.prefs.closed ?? []).includes(conversationId),
    reset,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
