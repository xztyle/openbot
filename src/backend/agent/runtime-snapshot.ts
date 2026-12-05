import type { DatabaseSync } from "node:sqlite";
import { CHAT_VISUAL_ITEM_TYPE_PREFIX } from "@openbot/contracts/chat-visual";
import {
  AGENT_RUNTIME_PERMISSION_PATHS_LIMIT,
  AGENT_RUNTIME_QUESTION_DESCRIPTION_LIMIT,
  AGENT_RUNTIME_QUESTION_HEADER_LIMIT,
  AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT,
  AGENT_RUNTIME_TEXT_LIMIT,
  type AgentApproval,
  type AgentPromptQuestion,
  type AgentRuntimeSnapshot,
  type AgentSummary,
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationMessage,
  ROUTINE_QUIET_ANSWER_ITEM_TYPE,
} from "@openbot/contracts/ipc";
import {
  databaseRows,
  decodeConversationMessageJson,
  optionalStringColumn,
  requiredStringColumn,
} from "../database/database-rows";
import type { MailboxStore } from "../mailbox-store";
import type { OpenBotDatabase } from "../openbot-database";
import type { AttentionRegistry } from "./attention-registry";
import type { ConversationRuntime } from "./conversation-runtime";
import type { TurnLifecycle } from "./turn-lifecycle";
import type { UsageLimitGate } from "./usage-limit-gate";

export function compactRuntimeQuestion(
  question: AgentPromptQuestion,
): AgentRuntimeSnapshot["pendingPrompts"][number]["questions"][number] {
  return {
    id: question.id,
    header: question.header.slice(0, AGENT_RUNTIME_QUESTION_HEADER_LIMIT),
    question: question.question.slice(0, AGENT_RUNTIME_TEXT_LIMIT),
    isSecret: question.isSecret,
    options:
      question.options?.map((option) => ({
        label: option.label,
        description: option.description.slice(0, AGENT_RUNTIME_QUESTION_DESCRIPTION_LIMIT),
      })) ?? null,
    ...(question.multiSelect ? { multiSelect: true } : {}),
  };
}

export function compactRuntimeApproval(approval: AgentApproval): AgentRuntimeSnapshot["pendingApprovals"][number] {
  const pathTruncated = (path: string) => path.length > AGENT_RUNTIME_TEXT_LIMIT;
  return {
    ...approval,
    truncated:
      [approval.command, approval.cwd, approval.reason, approval.grantRoot].some(
        (value) => value !== null && value.length > AGENT_RUNTIME_TEXT_LIMIT,
      ) ||
      Boolean(
        approval.permissions &&
          (approval.permissions.fileSystem.read.length > AGENT_RUNTIME_PERMISSION_PATHS_LIMIT ||
            approval.permissions.fileSystem.write.length > AGENT_RUNTIME_PERMISSION_PATHS_LIMIT ||
            approval.permissions.fileSystem.read.some(pathTruncated) ||
            approval.permissions.fileSystem.write.some(pathTruncated)),
      ),
    command: approval.command?.slice(0, AGENT_RUNTIME_TEXT_LIMIT) ?? null,
    cwd: approval.cwd?.slice(0, AGENT_RUNTIME_TEXT_LIMIT) ?? null,
    reason: approval.reason?.slice(0, AGENT_RUNTIME_TEXT_LIMIT) ?? null,
    grantRoot: approval.grantRoot?.slice(0, AGENT_RUNTIME_TEXT_LIMIT) ?? null,
    permissions: approval.permissions
      ? {
          fileSystem: {
            read: approval.permissions.fileSystem.read
              .slice(0, AGENT_RUNTIME_PERMISSION_PATHS_LIMIT)
              .map((path) => path.slice(0, AGENT_RUNTIME_TEXT_LIMIT)),
            write: approval.permissions.fileSystem.write
              .slice(0, AGENT_RUNTIME_PERMISSION_PATHS_LIMIT)
              .map((path) => path.slice(0, AGENT_RUNTIME_TEXT_LIMIT)),
          },
          network: approval.permissions.network,
        }
      : null,
  };
}

function fitRuntimeSnapshot(snapshot: AgentRuntimeSnapshot): AgentRuntimeSnapshot {
  if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;

  // Local-only context goes first, so it never costs Team clients a field they had before.
  if (snapshot.contextStates?.length) {
    snapshot.contextStates = [];
    if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;
  }
  // The whole attention list also comes in its own event, `agent-attention-changed`.
  if (snapshot.attentionItems?.length) {
    delete snapshot.attentionItems;
    if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;
  }

  snapshot.agents = snapshot.agents.map((agent) => ({ ...agent, preview: "", avatarUrl: null }));
  if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;

  snapshot.work = [];
  if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;

  snapshot.latestMessages = snapshot.latestMessages.map((message) => ({ ...message, text: "" }));
  if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;

  snapshot.pendingPrompts = snapshot.pendingPrompts.map((prompt) => ({
    ...prompt,
    questions: prompt.questions.map((question) => ({
      ...question,
      header: question.header.slice(0, 40),
      question: question.question.slice(0, 80),
      options: question.options?.map((option) => ({ label: option.label, description: "" })) ?? null,
    })),
  }));
  snapshot.pendingApprovals = snapshot.pendingApprovals.map((approval) => ({
    ...approval,
    truncated: true,
    command: approval.command?.slice(0, 80) ?? null,
    cwd: approval.cwd?.slice(0, 80) ?? null,
    reason: approval.reason?.slice(0, 80) ?? null,
    grantRoot: approval.grantRoot?.slice(0, 80) ?? null,
    permissions: approval.permissions
      ? { fileSystem: { read: [], write: [] }, network: approval.permissions.network }
      : null,
  }));
  if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;

  while (
    runtimeSnapshotBytes(snapshot) > AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT &&
    snapshot.pendingPrompts.length + snapshot.pendingApprovals.length + snapshot.pendingBrowserTakeovers.length > 0
  ) {
    snapshot.attentionComplete = false;
    if (snapshot.pendingBrowserTakeovers.length > 0) snapshot.pendingBrowserTakeovers.pop();
    else if (snapshot.pendingApprovals.length > 0) snapshot.pendingApprovals.pop();
    else snapshot.pendingPrompts.pop();
  }
  if (runtimeSnapshotBytes(snapshot) <= AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT) return snapshot;

  snapshot.agents = snapshot.agents.map((agent) => ({
    ...agent,
    name: agent.name.slice(0, 40),
    preview: "",
    avatarSeed: agent.id,
    avatarUrl: null,
  }));
  return snapshot;
}

function runtimeSnapshotBytes(snapshot: AgentRuntimeSnapshot): number {
  return Buffer.byteLength(JSON.stringify({ type: "runtime-snapshot", snapshot }));
}

type RuntimeLatestMessage = Pick<ConversationMessage, "id" | "text" | "createdAt">;

const BATCH_RUNTIME_CACHE_LIMIT = 500;
const SQLITE_IN_CHUNK_SIZE = 400;

const batchedRuntimeCache = new WeakMap<
  DatabaseSync,
  Map<string, { version: string; latestMessage: RuntimeLatestMessage | null }>
>();

function isReplyMessage(message: ConversationMessage): boolean {
  return (
    (message.author === "assistant" || message.author === "agent") &&
    // A message that another agent sent to this one is not a reply to the user.
    !message.senderAgentId &&
    message.itemType !== "commentary" &&
    message.itemType !== "question_prompt" &&
    message.itemType !== "agent_attachment" &&
    !message.itemType?.startsWith(CHAT_VISUAL_ITEM_TYPE_PREFIX) &&
    message.itemType !== CONVERSATION_PLAN_ITEM_TYPE &&
    message.itemType !== CONVERSATION_SUBAGENTS_ITEM_TYPE &&
    message.itemType !== ROUTINE_QUIET_ANSWER_ITEM_TYPE
  );
}

function findLatestLiveMessage(messages: readonly ConversationMessage[] | undefined): ConversationMessage | undefined {
  if (!messages) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && isReplyMessage(message)) return message;
  }
  return undefined;
}

function batchReadConversationRuntime(
  connection: DatabaseSync,
  requests: readonly { agentId: string; threadId: string; needLatest: boolean }[],
): Map<string, { activeTurnId: string | null; latestMessage: RuntimeLatestMessage | null }> {
  const results = new Map<string, { activeTurnId: string | null; latestMessage: RuntimeLatestMessage | null }>();
  if (requests.length === 0) return results;

  let cache = batchedRuntimeCache.get(connection);
  if (!cache) {
    cache = new Map();
    batchedRuntimeCache.set(connection, cache);
  }
  const canCache = !connection.isTransaction;

  const byKey = new Map<string, { agentId: string; threadId: string; needLatest: boolean }>();
  const uniqueThreadIds: string[] = [];
  const seenThreads = new Set<string>();
  for (const request of requests) {
    byKey.set(`${request.threadId}\u0000${request.agentId}`, request);
    if (!seenThreads.has(request.threadId)) {
      seenThreads.add(request.threadId);
      uniqueThreadIds.push(request.threadId);
    }
  }

  const misses: { key: string; agentId: string; threadId: string; version: string }[] = [];
  for (let start = 0; start < uniqueThreadIds.length; start += SQLITE_IN_CHUNK_SIZE) {
    const chunk = uniqueThreadIds.slice(start, start + SQLITE_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = databaseRows(
      connection
        .prepare(
          `SELECT thread_id, agent_id, active_turn_id, last_event_sequence, updated_at
           FROM projection_threads
           WHERE thread_id IN (${placeholders})`,
        )
        .all(...chunk),
    );
    for (const row of rows) {
      const threadId = requiredStringColumn(row, "thread_id");
      const agentId = requiredStringColumn(row, "agent_id");
      const key = `${threadId}\u0000${agentId}`;
      const request = byKey.get(key);
      if (!request) continue;
      const activeTurnId = optionalStringColumn(row, "active_turn_id");
      const version = `${String(row.last_event_sequence)}\u0000${String(row.updated_at)}`;
      if (!request.needLatest) {
        results.set(agentId, { activeTurnId, latestMessage: null });
        continue;
      }
      const cached = canCache ? cache.get(key) : undefined;
      if (cached && cached.version === version) {
        results.set(agentId, { activeTurnId, latestMessage: cached.latestMessage });
      } else {
        results.set(agentId, { activeTurnId, latestMessage: null });
        misses.push({ key, agentId, threadId, version });
      }
    }
  }

  if (misses.length === 0) return results;

  const missByKey = new Map(misses.map((miss) => [miss.key, miss]));
  const missThreadIds = [...new Set(misses.map((miss) => miss.threadId))];
  for (let start = 0; start < missThreadIds.length; start += SQLITE_IN_CHUNK_SIZE) {
    const chunk = missThreadIds.slice(start, start + SQLITE_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = databaseRows(
      connection
        .prepare(
          `SELECT thread.thread_id,
                  thread.agent_id,
                  (SELECT message.message_json
                   FROM projection_thread_messages message
                   WHERE message.thread_id = thread.thread_id
                     AND json_extract(message.message_json, '$.author') IN ('assistant', 'agent')
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') != 'commentary'
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') != 'question_prompt'
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') != 'agent_attachment'
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') NOT LIKE '${CHAT_VISUAL_ITEM_TYPE_PREFIX}%'
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') != 'plan'
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') != 'subagents'
                     AND COALESCE(json_extract(message.message_json, '$.itemType'), '') != '${ROUTINE_QUIET_ANSWER_ITEM_TYPE}'
                     AND json_extract(message.message_json, '$.senderAgentId') IS NULL
                   ORDER BY message.created_at DESC, message.ordinal DESC, message.message_id DESC
                   LIMIT 1) AS latest_message_json
           FROM projection_threads thread
           WHERE thread.thread_id IN (${placeholders})`,
        )
        .all(...chunk),
    );
    for (const row of rows) {
      const threadId = requiredStringColumn(row, "thread_id");
      const agentId = requiredStringColumn(row, "agent_id");
      const miss = missByKey.get(`${threadId}\u0000${agentId}`);
      if (!miss) continue;
      const rawMessage = optionalStringColumn(row, "latest_message_json");
      const decoded = rawMessage ? decodeConversationMessageJson(rawMessage) : null;
      const latestMessage: RuntimeLatestMessage | null = decoded
        ? { id: decoded.id, text: decoded.text, createdAt: decoded.createdAt }
        : null;
      const existing = results.get(miss.agentId);
      if (existing) existing.latestMessage = latestMessage;
      if (canCache) {
        cache.set(miss.key, { version: miss.version, latestMessage });
        if (cache.size > BATCH_RUNTIME_CACHE_LIMIT) {
          const oldest = cache.keys().next();
          if (!oldest.done) cache.delete(oldest.value);
        }
      }
    }
  }
  return results;
}

export interface RuntimeSnapshotSources {
  contextStates?: AgentRuntimeSnapshot["contextStates"];
  agents: AgentSummary[];
  conversation: Pick<ConversationRuntime, "loadedSnapshot">;
  database: Pick<OpenBotDatabase, "readConversationRuntime"> & Partial<Pick<OpenBotDatabase, "connection">>;
  mailbox: Pick<MailboxStore, "listRuntimeWork">;
  turn: Pick<TurnLifecycle, "failedTurns">;
  attention: Pick<AttentionRegistry, "runtimeAttention">;
  usageLimits: Pick<UsageLimitGate, "limitedAgents" | "limitedModels">;
  inputEscalations?: AgentRuntimeSnapshot["inputEscalations"];
  attentionItems?: AgentRuntimeSnapshot["attentionItems"];
}

/** The runtime view of every agent: active turns, queued work, latest messages and attention. */
export function buildRuntimeSnapshot({
  contextStates,
  agents,
  conversation,
  database,
  mailbox,
  turn,
  attention,
  usageLimits,
  inputEscalations,
  attentionItems,
}: RuntimeSnapshotSources): AgentRuntimeSnapshot {
  const runtimeAgents: AgentRuntimeSnapshot["agents"] = agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    notifications: agent.notifications,
    preview: agent.preview.slice(0, AGENT_RUNTIME_TEXT_LIMIT),
    updatedAt: agent.updatedAt,
    avatarSeed: agent.avatarSeed,
    avatarHue: agent.avatarHue,
    avatarUrl: agent.avatarUrl,
  }));
  const activeTurns: AgentRuntimeSnapshot["activeTurns"] = [];
  const latestMessages: AgentRuntimeSnapshot["latestMessages"] = [];
  const liveByAgent = new Map<
    string,
    {
      live: ReturnType<RuntimeSnapshotSources["conversation"]["loadedSnapshot"]>;
      liveLatest: ConversationMessage | undefined;
    }
  >();
  const neededPersisted: { agentId: string; threadId: string; needLatest: boolean }[] = [];
  for (const agent of agents) {
    const live = conversation.loadedSnapshot(agent.id);
    const liveLatest = findLatestLiveMessage(live?.messages);
    liveByAgent.set(agent.id, { live, liveLatest });
    if ((!live || !liveLatest) && agent.threadId) {
      neededPersisted.push({ agentId: agent.id, threadId: agent.threadId, needLatest: !liveLatest });
    }
  }
  const batchedPersisted =
    neededPersisted.length > 0 && database.connection
      ? batchReadConversationRuntime(database.connection, neededPersisted)
      : null;
  for (const agent of agents) {
    const entry = liveByAgent.get(agent.id);
    const live = entry?.live ?? null;
    const liveLatest = entry?.liveLatest;
    const persisted =
      !live || !liveLatest
        ? batchedPersisted
          ? (batchedPersisted.get(agent.id) ?? { activeTurnId: null, latestMessage: null })
          : database.readConversationRuntime(agent.id, agent.threadId)
        : { activeTurnId: null, latestMessage: null };
    const activeTurnId = live ? live.activeTurnId : persisted.activeTurnId;
    if (activeTurnId && agent.threadId) {
      activeTurns.push({ agentId: agent.id, threadId: agent.threadId, turnId: activeTurnId });
    }
    const latest = liveLatest ?? persisted.latestMessage;
    if (latest) {
      latestMessages.push({
        agentId: agent.id,
        id: latest.id,
        text: latest.text.slice(0, AGENT_RUNTIME_TEXT_LIMIT),
        createdAt: latest.createdAt,
      });
    }
  }
  return fitRuntimeSnapshot({
    agents: runtimeAgents,
    activeTurns,
    work: mailbox.listRuntimeWork(
      agents.map((agent) => agent.id),
      turn.failedTurns(),
    ),
    latestMessages,
    ...attention.runtimeAttention(),
    failedTurns: [...turn.failedTurns()].map(([agentId, turnId]) => ({ agentId, turnId })),
    usageLimits: usageLimits.limitedAgents(),
    usageLimitedModels: usageLimits.limitedModels(),
    ...(contextStates ? { contextStates } : {}),
    ...(inputEscalations ? { inputEscalations } : {}),
    ...(attentionItems ? { attentionItems } : {}),
  });
}
