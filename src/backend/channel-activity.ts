import {
  CHANNEL_ROUTING_EVENT_ITEM_TYPE_PREFIX,
  type Channel,
  type ChannelMention,
  type ChannelMessage,
  type ChannelReaction,
  type ChannelThreadSummary,
  channelKind,
  decodeChannel,
  isChannelMention,
  isChannelMessage,
  isChannelReaction,
  isChannelThreadSummary,
  WORKSPACE_ACTIVITY_PREVIEW_LIMIT,
  WORKSPACE_ACTIVITY_THREAD_LIMIT,
  type WorkspaceActivity,
  type WorkspaceActivityActor,
  type WorkspaceActivityInput,
  type WorkspaceActivityItem,
  type WorkspaceThreadActivity,
  workspaceActivityLimit,
} from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { type ChannelReadState, type ChannelThreadKey, threadKey } from "./channel-read-state";
import { ACTIVITY_ITEM_TYPES, type ChannelStore, channelPreviewText } from "./channel-store";
import { type ChannelViewer, canSeeChannel, isChannelPerson } from "./channel-visibility";
import {
  databaseRows,
  optionalNumberColumn,
  optionalStringColumn,
  placeholders,
  requiredNumberColumn,
  requiredStringColumn,
} from "./database/database-rows";

/** The newest messages of each channel that the activity looks at. */
const ACTIVITY_WINDOW_MESSAGES = 300;
/** Older messages are not activity. */
const ACTIVITY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The fields of a stored message that the activity reads. SQLite extracts them, so the text of up to
 * 300 messages per channel is not parsed; only the messages that become items are read in full.
 */
const ACTIVITY_COLUMNS = `message_id, sequence,
  json_extract(message_json, '$.author.kind') AS author_kind,
  json_extract(message_json, '$.author.id') AS author_id,
  json_extract(message_json, '$.author.name') AS author_name,
  json_extract(message_json, '$.externalAuthor.id') AS external_id,
  json_extract(message_json, '$.externalAuthor.name') AS external_name,
  json_extract(message_json, '$.threadRootId') AS thread_root_id,
  json_extract(message_json, '$.alsoInChannel') AS also_in_channel,
  json_extract(message_json, '$.deletedAt') AS deleted_at,
  json_extract(message_json, '$.mentions') AS mentions,
  json_extract(message_json, '$.reactions') AS reactions,
  json_extract(message_json, '$.threadSummary') AS thread_summary,
  json_extract(message_json, '$.message.itemType') AS item_type,
  json_extract(message_json, '$.message.status') AS status,
  json_extract(message_json, '$.message.createdAt') AS created_at`;

interface ActivityRow {
  id: string;
  sequence: number;
  author: ChannelMessage["author"];
  external: { id: string; name: string } | null;
  threadRootId: string | null;
  alsoInChannel: boolean;
  deleted: boolean;
  mentions: ChannelMention[];
  reactions: ChannelReaction[];
  threadSummary: ChannelThreadSummary | null;
  /** Thinking, narration, plans, routing events and a streaming part are not activity. */
  noise: boolean;
  createdAt: string;
  time: number;
}

interface ItemCandidate {
  item: Omit<WorkspaceActivityItem, "preview">;
  sequence: number;
  time: number;
}

/**
 * Owns the cross-channel read of the workspace for one reader: the mentions, thread replies, direct
 * messages and reactions of the Activity view, and the threads of the Threads view. It only reads.
 * It holds the store and reads `.connection` at each use; it never imports the database facade.
 */
export class ChannelActivity {
  constructor(
    readonly store: ChannelStore,
    readonly readState: ChannelReadState,
  ) {}

  /**
   * A reaction carries no name of its actor: an agent takes its name from `agentName`, a person the
   * name of a message they wrote in the read messages, else the id.
   */
  read(
    input: WorkspaceActivityInput,
    viewer: ChannelViewer,
    agentName: (agentId: string) => string | undefined,
  ): WorkspaceActivity {
    const limit = workspaceActivityLimit(input);
    const since = Date.now() - ACTIVITY_WINDOW_MS;
    const reads = this.#readPositions(viewer);
    const threadReads = this.readState.positions(viewer);
    const channels = this.#visibleChannels(viewer);
    const followed = this.readState.followedSet(channels, viewer);
    const own = (row: ActivityRow) => row.author.kind === "member" && !row.external && viewer.ids.has(row.author.id);
    const { allByKey: recentByKey, inWindowByChannel } = this.#recentRows(
      channels.map((channel) => channel.id),
      since,
    );
    const followedThreadKeys = this.readState.followedThreads(channels, viewer, WORKSPACE_ACTIVITY_THREAD_LIMIT);
    const missingRootKeys: ChannelThreadKey[] = [];
    const missingRootSet = new Set<string>();
    const needRoot = (channelId: string, rootId: string) => {
      const key = threadKey(channelId, rootId);
      if (recentByKey.has(key) || missingRootSet.has(key)) return;
      missingRootSet.add(key);
      missingRootKeys.push({ channelId, rootId });
    };
    for (const channel of channels) {
      for (const row of inWindowByChannel.get(channel.id) ?? []) {
        if (row.noise || row.deleted || own(row)) continue;
        if (row.threadRootId !== null && followed(channel.id, row.threadRootId)) needRoot(channel.id, row.threadRootId);
      }
    }
    for (const { channelId, rootId } of followedThreadKeys) needRoot(channelId, rootId);
    const loadedRoots = this.#rowsByKeys(missingRootKeys);
    const rootRow = (channelId: string, rootId: string): ActivityRow | null => {
      const key = threadKey(channelId, rootId);
      return recentByKey.get(key) ?? loadedRoots.get(key) ?? null;
    };
    const memberNames = new Map<string, string>();
    const candidates: ItemCandidate[] = [];
    for (const channel of channels) {
      const through = reads.get(channel.id) ?? 0;
      // A thread reply is read in its thread; one that was also sent to the channel, in both.
      const unread = (row: ActivityRow) =>
        row.threadRootId === null
          ? row.sequence > through
          : row.sequence > (threadReads.get(threadKey(channel.id, row.threadRootId)) ?? 0) &&
            (!row.alsoInChannel || row.sequence > through);
      const rows = inWindowByChannel.get(channel.id) ?? [];
      const person = isChannelPerson(channel, viewer);
      const direct = channelKind(channel) !== "channel";
      /**
       * The first reply of the reader in each thread, in the read messages. A reader who follows a
       * thread only because they replied there gets the replies after their own, not the ones before.
       */
      const firstOwnReply = new Map<string, number>();
      for (const row of rows)
        if (row.threadRootId && own(row) && !firstOwnReply.has(row.threadRootId))
          firstOwnReply.set(row.threadRootId, row.sequence);
      for (const row of rows) {
        if (row.author.kind === "member" && !row.external) memberNames.set(row.author.id, row.author.name);
        if (row.noise || row.deleted) continue;
        if (own(row)) {
          for (const reaction of row.reactions)
            for (const actor of reaction.actors) {
              if (actor.kind === "member" && viewer.ids.has(actor.id)) continue;
              candidates.push({
                item: {
                  id: `reaction:${row.id}:${reaction.emoji}:${actor.kind}:${actor.id}`,
                  kind: "reaction",
                  channelId: channel.id,
                  messageId: row.id,
                  ...(row.threadRootId ? { threadRootId: row.threadRootId } : {}),
                  actor: { kind: actor.kind, id: actor.id, name: "" },
                  emoji: reaction.emoji,
                  at: row.createdAt,
                  unread: unread(row),
                },
                sequence: row.sequence,
                time: row.time,
              });
            }
          continue;
        }
        const mentioned = row.mentions.some((mention) =>
          mention.kind === "member"
            ? mention.id !== undefined && viewer.ids.has(mention.id)
            : (mention.kind === "channel" || mention.kind === "here") && person,
        );
        const threadRoot =
          row.threadRootId !== null && followed(channel.id, row.threadRootId)
            ? rootRow(channel.id, row.threadRootId)
            : null;
        const firstOwn = row.threadRootId ? firstOwnReply.get(row.threadRootId) : undefined;
        const reply =
          row.threadRootId !== null &&
          followed(channel.id, row.threadRootId) &&
          ((threadRoot !== null && own(threadRoot)) || firstOwn === undefined || row.sequence > firstOwn);
        const shown = row.threadRootId === null || row.alsoInChannel;
        const kind = mentioned ? "mention" : reply ? "reply" : direct && shown ? "dm" : null;
        if (!kind) continue;
        candidates.push({
          item: {
            id: `${kind}:${row.id}`,
            kind,
            channelId: channel.id,
            messageId: row.id,
            ...(row.threadRootId ? { threadRootId: row.threadRootId } : {}),
            actor: activityActor(row),
            at: row.createdAt,
            unread: unread(row),
          },
          sequence: row.sequence,
          time: row.time,
        });
      }
    }
    const newest = (left: ItemCandidate, right: ItemCandidate) =>
      right.time - left.time || right.sequence - left.sequence || left.item.id.localeCompare(right.item.id);
    const selectedCandidates = candidates.sort(newest).slice(0, limit);
    const byChannel = new Map(channels.map((channel) => [channel.id, channel]));
    const validThreads: { channel: Channel; root: ActivityRow; summary: ChannelThreadSummary; through: number }[] = [];
    for (const { channelId, rootId } of followedThreadKeys) {
      const channel = byChannel.get(channelId);
      const root = rootRow(channelId, rootId);
      const summary = root?.threadSummary;
      if (!channel || !root || root.noise || !summary || summary.replyCount === 0) continue;
      validThreads.push({
        channel,
        root,
        summary,
        through: threadReads.get(threadKey(channelId, rootId)) ?? 0,
      });
    }
    const previewKeys: { channelId: string; messageId: string }[] = [];
    const previewKeySet = new Set<string>();
    const needPreview = (channelId: string, messageId: string) => {
      const key = threadKey(channelId, messageId);
      if (previewKeySet.has(key)) return;
      previewKeySet.add(key);
      previewKeys.push({ channelId, messageId });
    };
    for (const { item } of selectedCandidates) needPreview(item.channelId, item.messageId);
    for (const { channel, root } of validThreads) if (!root.deleted) needPreview(channel.id, root.id);
    const texts = this.#previews(previewKeys);
    const preview = (channelId: string, messageId: string) => texts.get(threadKey(channelId, messageId)) ?? "";
    const actorName = (actor: WorkspaceActivityActor) =>
      actor.name || (actor.kind === "agent" ? agentName(actor.id) : memberNames.get(actor.id)) || actor.id;
    const items = selectedCandidates.map(({ item }) => ({
      ...item,
      actor: { ...item.actor, name: actorName(item.actor) },
      preview: preview(item.channelId, item.messageId),
    }));
    const unreadCounts = this.readState.unreadRepliesBatch(
      validThreads.map(({ channel, root, through }) => ({ channel, rootId: root.id, through })),
      viewer,
    );
    const threadItems: WorkspaceThreadActivity[] = validThreads.map(({ channel, root, summary }) => ({
      channelId: channel.id,
      rootId: root.id,
      rootAuthor: { kind: root.author.kind, id: root.author.id, name: root.external?.name ?? root.author.name },
      rootText: root.deleted ? "" : preview(channel.id, root.id),
      replyCount: summary.replyCount,
      lastReplyAt: summary.lastReplyAt,
      participantIds: summary.participantIds,
      unreadCount: unreadCounts.get(threadKey(channel.id, root.id)) ?? 0,
    }));
    return { items, threads: threadItems };
  }

  #visibleChannels(viewer: ChannelViewer): Channel[] {
    return databaseRows(
      this.store.database.connection
        .prepare(
          "SELECT channel_json FROM projection_channels WHERE COALESCE(json_extract(channel_json, '$.archived'), 0) = 0 ORDER BY rowid",
        )
        .all(),
    )
      .map((row) => decodeChannel(JSON.parse(requiredStringColumn(row, "channel_json"))))
      .filter((channel) => canSeeChannel(channel, viewer));
  }

  /** The read position of the reader in each channel, under any id that names them. */
  #readPositions(viewer: ChannelViewer): Map<string, number> {
    const ids = [...viewer.ids];
    const rows = databaseRows(
      this.store.database.connection
        .prepare(
          `SELECT channel_id, MAX(through_sequence) AS through FROM projection_channel_reads
            WHERE member_id IN (${placeholders(ids)}) GROUP BY channel_id`,
        )
        .all(...ids),
    );
    return new Map(rows.map((row) => [requiredStringColumn(row, "channel_id"), requiredNumberColumn(row, "through")]));
  }

  /**
   * The newest `ACTIVITY_WINDOW_MESSAGES` messages of each channel, oldest first, in one batched
   * query. `allByKey` holds every loaded row (for root lookups without re-querying);
   * `inWindowByChannel` holds only rows with `time >= since`.
   */
  #recentRows(
    channelIds: readonly string[],
    since: number,
  ): { allByKey: Map<string, ActivityRow>; inWindowByChannel: Map<string, ActivityRow[]> } {
    const allByKey = new Map<string, ActivityRow>();
    const inWindowByChannel = new Map<string, ActivityRow[]>();
    if (!channelIds.length) return { allByKey, inWindowByChannel };
    const rows = databaseRows(
      this.store.database.connection
        .prepare(
          `WITH cutoffs AS MATERIALIZED (
             SELECT c.value AS channel_id,
                    (SELECT json_array(m.sequence, m.message_id) FROM projection_channel_messages AS m
                      WHERE m.channel_id = c.value
                      ORDER BY m.sequence DESC, m.message_id DESC
                      LIMIT 1 OFFSET ?) AS cutoff
               FROM json_each(?) AS c
           )
           SELECT m.channel_id, ${ACTIVITY_COLUMNS}
             FROM cutoffs AS c
             JOIN projection_channel_messages AS m
               ON m.channel_id = c.channel_id
              AND m.sequence >= COALESCE(json_extract(c.cutoff, '$[0]'), -9223372036854775808)
            WHERE c.cutoff IS NULL
               OR m.sequence > json_extract(c.cutoff, '$[0]')
               OR m.message_id >= json_extract(c.cutoff, '$[1]')
            ORDER BY m.channel_id, m.sequence ASC, m.message_id ASC`,
        )
        .all(ACTIVITY_WINDOW_MESSAGES - 1, JSON.stringify(channelIds)),
    );
    for (const row of rows) {
      const parsed = activityRow(row);
      if (!parsed) continue;
      const channelId = requiredStringColumn(row, "channel_id");
      allByKey.set(threadKey(channelId, parsed.id), parsed);
      if (parsed.time < since) continue;
      const list = inWindowByChannel.get(channelId);
      if (list) list.push(parsed);
      else inWindowByChannel.set(channelId, [parsed]);
    }
    return { allByKey, inWindowByChannel };
  }

  /** Batched primary-key lookup of activity rows by `(channelId, rootId)`. */
  #rowsByKeys(keys: readonly ChannelThreadKey[]): Map<string, ActivityRow> {
    const byKey = new Map<string, ActivityRow>();
    if (!keys.length) return byKey;
    const rows = databaseRows(
      this.store.database.connection
        .prepare(
          `SELECT m.channel_id, ${ACTIVITY_COLUMNS}
             FROM json_each(?) AS k
             JOIN projection_channel_messages AS m
               ON m.channel_id = json_extract(k.value, '$[0]')
              AND m.message_id = json_extract(k.value, '$[1]')`,
        )
        .all(JSON.stringify(keys.map(({ channelId, rootId }) => [channelId, rootId]))),
    );
    for (const row of rows) {
      const parsed = activityRow(row);
      if (!parsed) continue;
      byKey.set(threadKey(requiredStringColumn(row, "channel_id"), parsed.id), parsed);
    }
    return byKey;
  }

  /** Batched primary-key lookup of preview texts by `(channelId, messageId)`. */
  #previews(keys: readonly { channelId: string; messageId: string }[]): Map<string, string> {
    const texts = new Map<string, string>();
    if (!keys.length) return texts;
    const rows = databaseRows(
      this.store.database.connection
        .prepare(
          `SELECT m.channel_id, m.message_id, m.message_json
             FROM json_each(?) AS k
             JOIN projection_channel_messages AS m
               ON m.channel_id = json_extract(k.value, '$[0]')
              AND m.message_id = json_extract(k.value, '$[1]')`,
        )
        .all(JSON.stringify(keys.map(({ channelId, messageId }) => [channelId, messageId]))),
    );
    for (const row of rows) {
      const message = JSON.parse(requiredStringColumn(row, "message_json"));
      if (!isChannelMessage(message) || message.deletedAt !== undefined) continue;
      texts.set(
        threadKey(requiredStringColumn(row, "channel_id"), requiredStringColumn(row, "message_id")),
        channelPreviewText(message).replace(/\s+/gu, " ").trim().slice(0, WORKSPACE_ACTIVITY_PREVIEW_LIMIT),
      );
    }
    return texts;
  }
}

function activityActor(row: ActivityRow): WorkspaceActivityActor {
  return row.external
    ? { kind: "external", id: row.external.id, name: row.external.name }
    : { kind: row.author.kind, id: row.author.id, name: row.author.name };
}

function jsonList<T>(value: string | null, guard: (entry: unknown) => entry is T): T[] {
  if (!value) return [];
  const parsed = JSON.parse(value);
  return Array.isArray(parsed) ? parsed.filter(guard) : [];
}

/** A row that has no valid author or time is not activity: the read leaves it out. */
function activityRow(row: DynamicRecord): ActivityRow | null {
  const kind = optionalStringColumn(row, "author_kind");
  const authorId = optionalStringColumn(row, "author_id");
  const createdAt = optionalStringColumn(row, "created_at");
  const time = createdAt ? Date.parse(createdAt) : Number.NaN;
  if (
    (kind !== "member" && kind !== "agent" && kind !== "coordinator") ||
    !authorId ||
    !createdAt ||
    Number.isNaN(time)
  )
    return null;
  const externalId = optionalStringColumn(row, "external_id");
  const itemType = optionalStringColumn(row, "item_type") ?? "";
  const summaryJson = optionalStringColumn(row, "thread_summary");
  const summary = summaryJson ? JSON.parse(summaryJson) : null;
  return {
    id: requiredStringColumn(row, "message_id"),
    sequence: requiredNumberColumn(row, "sequence"),
    author: { kind, id: authorId, name: optionalStringColumn(row, "author_name") ?? "" },
    external: externalId ? { id: externalId, name: optionalStringColumn(row, "external_name") ?? externalId } : null,
    threadRootId: optionalStringColumn(row, "thread_root_id"),
    alsoInChannel: optionalNumberColumn(row, "also_in_channel") === 1,
    deleted: optionalStringColumn(row, "deleted_at") !== null,
    mentions: jsonList(optionalStringColumn(row, "mentions"), isChannelMention),
    reactions: jsonList(optionalStringColumn(row, "reactions"), isChannelReaction),
    threadSummary: isChannelThreadSummary(summary) ? summary : null,
    noise:
      optionalStringColumn(row, "status") === "streaming" ||
      ACTIVITY_ITEM_TYPES.includes(itemType) ||
      itemType.startsWith(CHANNEL_ROUTING_EVENT_ITEM_TYPE_PREFIX),
    createdAt,
    time,
  };
}
