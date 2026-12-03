import { parseTrustApprovalCard, plainTrustAction } from "@openbot/contracts/agent-approvals";
import type {
  AgentAttentionItem,
  AgentRuntimeSnapshot,
  ChannelSummary,
  LoopDecision,
  WorkspaceSpaces,
} from "@openbot/contracts/ipc";
import { visibleAttentionItems } from "@openbot/contracts/team-protocol/attention-items-v1";
import {
  buildLiveActivitySpaceSummary,
  type LiveActivityRunningAgentInput,
  type LiveActivitySpaceActivitySource,
  type LiveActivitySpaceRef,
  type LiveActivitySpaceSummary,
  type LiveActivityWaitingAgentInput,
  type LiveActivityWaitingKind,
} from "@openbot/team-client/live-activity-space";

export interface HostLiveActivitySpaceSummaryInput {
  serverId: string;
  snapshot: AgentRuntimeSnapshot;
  attentionItems: readonly AgentAttentionItem[];
  pendingDecisions?: readonly LoopDecision[];
  spaces?: WorkspaceSpaces | null;
  channels?: readonly ChannelSummary[];
  preferredSpaceId?: string | null;
  hiddenAgentIds?: ReadonlySet<string>;
}

/**
 * Builds the host-side `LiveActivitySpaceSummary` shared by Native iOS background Live Activities
 * and PushWard Live Activities: latest messaged space, uncapped running agents in that space and
 * across the server, and uncapped waiting-on-permissions/questions/takeovers/decisions items.
 */
export function buildHostLiveActivitySpaceSummary(input: HostLiveActivitySpaceSummaryInput): LiveActivitySpaceSummary {
  const hidden = input.hiddenAgentIds ?? new Set<string>();
  const roster = input.snapshot.agents.filter((agent) => !hidden.has(agent.id));
  const agentById = new Map(roster.map((agent) => [agent.id, agent]));

  const spaceRefs: LiveActivitySpaceRef[] = [];
  const agentSpaceById = new Map<string, string>();
  const channelSpaceById = new Map<string, string>();
  if (input.spaces) {
    const agentsBySpace = new Map<string, string[]>();
    for (const entry of input.spaces.agents) {
      if (hidden.has(entry.id)) continue;
      agentSpaceById.set(entry.id, entry.spaceId);
      const list = agentsBySpace.get(entry.spaceId) ?? [];
      list.push(entry.id);
      agentsBySpace.set(entry.spaceId, list);
    }
    const channelsBySpace = new Map<string, string[]>();
    for (const entry of input.spaces.channels) {
      channelSpaceById.set(entry.id, entry.spaceId);
      const list = channelsBySpace.get(entry.spaceId) ?? [];
      list.push(entry.id);
      channelsBySpace.set(entry.spaceId, list);
    }
    for (const space of input.spaces.spaces) {
      spaceRefs.push({
        id: space.id,
        name: space.name,
        agentIds: agentsBySpace.get(space.id) ?? [],
        channelIds: channelsBySpace.get(space.id) ?? [],
      });
    }
  }

  const latestMessageAtByAgent = new Map<string, number>();
  for (const message of input.snapshot.latestMessages) {
    if (hidden.has(message.agentId)) continue;
    const at = Date.parse(message.createdAt);
    if (!Number.isFinite(at)) continue;
    const current = latestMessageAtByAgent.get(message.agentId) ?? 0;
    if (at > current) latestMessageAtByAgent.set(message.agentId, at);
  }

  const agentSources: LiveActivitySpaceActivitySource[] = roster.map((agent) => {
    const messageAt = latestMessageAtByAgent.get(agent.id) ?? null;
    const updatedAt = agent.updatedAt ? Date.parse(agent.updatedAt) : Number.NaN;
    const lastMessageAt = messageAt ?? (Number.isFinite(updatedAt) ? updatedAt : null);
    return {
      id: agent.id,
      spaceId: agentSpaceById.get(agent.id) ?? null,
      lastMessageAt,
    };
  });

  const channelSources: LiveActivitySpaceActivitySource[] = (input.channels ?? []).map((channel) => {
    const at = channel.lastMessage ? Date.parse(channel.lastMessage.at) : Number.NaN;
    return {
      id: channel.id,
      spaceId: channelSpaceById.get(channel.id) ?? null,
      lastMessageAt: Number.isFinite(at) ? at : null,
    };
  });

  const taskByAgent = new Map<string, string>();
  for (const work of input.snapshot.work) {
    if (work.status === "failed" || hidden.has(work.agentId)) continue;
    if (!taskByAgent.has(work.agentId) && work.text.trim()) {
      taskByAgent.set(work.agentId, work.text.trim());
    }
  }

  const running: LiveActivityRunningAgentInput[] = [];
  for (const turn of input.snapshot.activeTurns) {
    if (hidden.has(turn.agentId)) continue;
    const agent = agentById.get(turn.agentId);
    if (!agent) continue;
    running.push({
      agentId: agent.id,
      name: agent.name,
      task: taskByAgent.get(agent.id) ?? "",
      spaceId: agentSpaceById.get(agent.id) ?? null,
      avatarSeed: agent.avatarSeed,
      avatarHue: agent.avatarHue,
    });
  }

  const approvalByKey = new Map(
    input.snapshot.pendingApprovals.map((approval) => [`${approval.agentId}\n${String(approval.requestId)}`, approval]),
  );

  const waiting: LiveActivityWaitingAgentInput[] = [];
  const visibleAttention = visibleAttentionItems(input.attentionItems, hidden);
  for (const item of visibleAttention) {
    const agent = agentById.get(item.agentId);
    const approval = approvalByKey.get(`${item.agentId}\n${String(item.requestId)}`);
    const trustCard = approval?.command ? parseTrustApprovalCard(approval.command) : null;
    const kind = waitingKindOf(item);
    const ownerOnly = isOwnerOnlyWaiting(item, approval?.kind, trustCard?.amount ?? null);
    const title = plainWaitingTitle(item, trustCard);
    const detail = plainWaitingDetail(item, approval?.reason ?? null, trustCard);
    const createdAt = Date.parse(item.createdAt);
    waiting.push({
      agentId: item.agentId,
      name: agent?.name ?? "Agent",
      kind,
      title,
      detail,
      spaceId: agentSpaceById.get(item.agentId) ?? null,
      avatarSeed: agent?.avatarSeed ?? item.agentId,
      avatarHue: agent?.avatarHue ?? null,
      ownerOnly,
      ...(Number.isFinite(createdAt) ? { createdAt } : {}),
    });
  }

  for (const decision of input.pendingDecisions ?? []) {
    if (decision.status !== "pending") continue;
    const agentId = decision.requestedBy ?? "";
    if (agentId && hidden.has(agentId)) continue;
    const agent = agentId ? agentById.get(agentId) : undefined;
    waiting.push({
      agentId: agent?.id ?? agentId ?? decision.id,
      name: agent?.name ?? "Atelier",
      kind: "decision",
      title: decision.title,
      detail: decision.detail ?? null,
      spaceId: decision.spaceId,
      avatarSeed: agent?.avatarSeed ?? decision.spaceId,
      avatarHue: agent?.avatarHue ?? null,
      ownerOnly: (decision.amountUsd ?? 0) > 0 || decision.kind === "money",
      createdAt: decision.createdAt,
    });
  }

  return buildLiveActivitySpaceSummary({
    serverId: input.serverId,
    spaces: spaceRefs,
    agents: agentSources,
    channels: channelSources,
    preferredSpaceId: input.preferredSpaceId ?? null,
    running,
    waiting,
  });
}

function waitingKindOf(item: AgentAttentionItem): LiveActivityWaitingKind {
  if (item.kind === "approval") return "approval";
  if (item.kind === "browser-takeover" || item.kind === "sign-in" || item.kind === "secret") return "takeover";
  if (item.decision) return "decision";
  return "question";
}

function isOwnerOnlyWaiting(
  item: AgentAttentionItem,
  approvalKind: string | undefined,
  trustAmount: string | null,
): boolean {
  if (item.kind === "api-key" || item.kind === "secret" || item.kind === "sign-in") return true;
  if (trustAmount !== null) return true;
  if (approvalKind === "permissions") return true;
  return item.escalatedBy !== undefined;
}

function plainWaitingTitle(item: AgentAttentionItem, trustCard: ReturnType<typeof parseTrustApprovalCard>): string {
  if (item.plain?.asks) return item.plain.asks;
  if (trustCard?.purpose) return trustCard.purpose;
  if (trustCard && trustCard.action.length > 0) {
    const first = trustCard.action[0];
    if (first) return plainTrustAction(first).shown;
  }
  if (item.kind === "approval") return "Waiting for approval";
  if (item.kind === "sign-in") return item.signIn?.site ? `Sign in to ${item.signIn.site}` : "Sign-in needed";
  if (item.kind === "secret") return item.origin ? `Password or code for ${item.origin}` : "Password or code needed";
  if (item.kind === "browser-takeover") return item.summary || "Browser step needs you";
  if (item.kind === "api-key") return item.summary ? `Access key needed: ${item.summary}` : "Access key needed";
  return item.summary || "Waiting for your answer";
}

function plainWaitingDetail(
  item: AgentAttentionItem,
  approvalReason: string | null,
  trustCard: ReturnType<typeof parseTrustApprovalCard>,
): string {
  if (item.plain?.why) return item.plain.why;
  if (trustCard?.amount) return `Amount: ${trustCard.amount}`;
  if (approvalReason) return approvalReason;
  return item.origin ?? "";
}
