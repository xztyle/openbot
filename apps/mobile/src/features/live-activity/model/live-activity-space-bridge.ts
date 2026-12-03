import type { AgentAttentionItem, WorkspaceAppearance } from "@openbot/contracts/ipc";
import type { DecisionItem } from "@openbot/team-client/decision-queue";
import {
  buildLiveActivitySpaceSummary,
  type LiveActivityRunningAgentInput,
  type LiveActivitySpaceActivitySource,
  type LiveActivitySpaceRef,
  type LiveActivitySpaceSummary,
  type LiveActivityWaitingAgentInput,
  type LiveActivityWaitingKind,
} from "@openbot/team-client/live-activity-space";
import type { MobileChannelStore } from "@/features/channels/model/channel-store";
import type { MobileConversationStore } from "@/features/workspace/model/conversation-store";
import type { LiveWorkspaceStore } from "@/features/workspace/model/live-workspace-store";
import type { MobileSidebarStore } from "@/features/workspace/model/workspace-sidebar-store";
import type { MobileSpacesStore } from "@/features/workspace/model/workspace-spaces-store";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";

export interface LiveActivityWorkspaceStores {
  spacesStore: MobileSpacesStore;
  sidebarStore: MobileSidebarStore;
  channelStore: MobileChannelStore;
  conversationStore: MobileConversationStore;
  readWorkspaceAppearance?: (serverId: string) => WorkspaceAppearance | null;
}

let registeredStores: LiveActivityWorkspaceStores | null = null;
const decisionsByServer = new Map<string, readonly DecisionItem[]>();
const decisionSignatureByServer = new Map<string, string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Reads the workspace appearance cached for `serverId` via the registered bridge reader. */
export function readLiveActivityWorkspaceAppearance(serverId: string): WorkspaceAppearance | null {
  return registeredStores?.readWorkspaceAppearance?.(serverId) ?? null;
}

/** Notifies Live Activity subscribers when workspace appearance defaults change. */
export function notifyLiveActivityAppearanceChanged(): void {
  notify();
}

/** Subscribes to space, sidebar, channel, or decision queue updates relevant to Live Activities. */
export function subscribeLiveActivitySpaceBridge(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registers the workspace stores owned by `MobileWorkspaceProvider` so `useLiveActivity` can build
 * space-aware Live Activity summaries without coupling to the workspace context hook.
 */
export function registerLiveActivityStores(stores: LiveActivityWorkspaceStores): () => void {
  registeredStores = stores;
  const unsubSpaces = stores.spacesStore.subscribeAll(notify);
  const unsubSidebar = stores.sidebarStore.subscribeAll(notify);
  notify();
  return () => {
    unsubSpaces();
    unsubSidebar();
    if (registeredStores === stores) {
      registeredStores = null;
      decisionsByServer.clear();
      decisionSignatureByServer.clear();
    }
  };
}

/** Notifies Live Activity subscribers when channel summaries change on a server. */
export function notifyLiveActivityChannelsChanged(): void {
  notify();
}

/** Updates the latest unified decision queue snapshot for `serverId`. */
export function setLiveActivityDecisions(serverId: string, items: readonly DecisionItem[]): void {
  const signature = items.map((item) => `${item.key}:${item.kind}:${item.action}`).join("\n");
  if (decisionSignatureByServer.get(serverId) === signature) return;
  decisionSignatureByServer.set(serverId, signature);
  decisionsByServer.set(serverId, items);
  notify();
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function attentionWaitingKind(kind: AgentAttentionItem["kind"]): "approval" | "question" | "takeover" {
  if (kind === "approval") return "approval";
  if (kind === "browser-takeover" || kind === "sign-in" || kind === "secret") return "takeover";
  return "question";
}

function decisionWaitingKind(kind: DecisionItem["kind"]): LiveActivityWaitingKind {
  if (kind === "approval") return "approval";
  if (kind === "browser-takeover" || kind === "sign-in" || kind === "secret") return "takeover";
  if (kind === "question" || kind === "form" || kind === "api-key") return "question";
  return "decision";
}

/**
 * Builds an uncapped `LiveActivitySpaceSummary` for `serverId`, combining spaces, channels,
 * active running agents, and waiting permissions/questions/takeovers/decisions.
 */
export function buildMobileLiveActivitySpaceSummary({
  serverId,
  agents,
  liveState,
  mutedAgentIds,
  workingFallback,
}: {
  serverId: string;
  agents: readonly MobileAgent[];
  liveState: LiveWorkspaceStore;
  mutedAgentIds: ReadonlySet<string>;
  workingFallback: string;
}): LiveActivitySpaceSummary {
  const stores = registeredStores;
  const serverAgents = agents.filter((agent) => agent.serverId === serverId);
  const agentById = new Map(serverAgents.map((agent) => [agent.id, agent]));

  const spacesSnapshot = stores?.spacesStore.get(serverId);
  const sidebarSnapshot = stores?.sidebarStore.get(serverId);
  const channelsSnapshot = stores?.channelStore.get(serverId);

  const agentIdsBySpace = new Map<string, string[]>();
  const agentSpaceById = new Map<string, string>();
  for (const item of spacesSnapshot?.data.agents ?? []) {
    agentSpaceById.set(item.id, item.spaceId);
    const list = agentIdsBySpace.get(item.spaceId) ?? [];
    list.push(item.id);
    agentIdsBySpace.set(item.spaceId, list);
  }

  const channelIdsBySpace = new Map<string, string[]>();
  const channelSpaceById = new Map<string, string>();
  for (const item of spacesSnapshot?.data.channels ?? []) {
    channelSpaceById.set(item.id, item.spaceId);
    const list = channelIdsBySpace.get(item.spaceId) ?? [];
    list.push(item.id);
    channelIdsBySpace.set(item.spaceId, list);
  }

  const spaces: LiveActivitySpaceRef[] = (spacesSnapshot?.data.spaces ?? []).map((space) => ({
    id: space.id,
    name: space.name,
    agentIds: agentIdsBySpace.get(space.id) ?? [],
    channelIds: channelIdsBySpace.get(space.id) ?? [],
  }));

  const agentSources: LiveActivitySpaceActivitySource[] = serverAgents.map((agent) => {
    const conversation = stores?.conversationStore.get(agent.id);
    const lastMessage = conversation?.messages.at(-1);
    return {
      id: agent.id,
      spaceId: agentSpaceById.get(agent.id) ?? null,
      lastMessageAt: parseTimestamp(lastMessage?.createdAt),
    };
  });

  const channelSources: LiveActivitySpaceActivitySource[] = (channelsSnapshot?.channels ?? [])
    .filter((channel) => !channel.archived)
    .map((channel) => ({
      id: channel.id,
      spaceId: channelSpaceById.get(channel.id) ?? null,
      lastMessageAt: parseTimestamp(channel.lastMessage?.at),
    }));

  const live = liveState.get();
  const activities = live.activityByServer[serverId] ?? {};
  const running: LiveActivityRunningAgentInput[] = [];
  for (const [agentId, activity] of Object.entries(activities)) {
    if (!activity || activity.phase === "waiting" || mutedAgentIds.has(agentId)) continue;
    const agent = agentById.get(agentId);
    if (!agent) continue;
    running.push({
      agentId: agent.id,
      name: agent.name,
      task: activity.detail?.trim() || workingFallback,
      spaceId: agentSpaceById.get(agent.id) ?? null,
      avatarSeed: agent.avatarSeed,
      avatarHue: agent.avatarHue,
    });
  }

  const waiting: LiveActivityWaitingAgentInput[] = [];
  const seenWaitingKeys = new Set<string>();

  const pushWaiting = (key: string, entry: LiveActivityWaitingAgentInput) => {
    if (seenWaitingKeys.has(key) || mutedAgentIds.has(entry.agentId)) return;
    seenWaitingKeys.add(key);
    waiting.push(entry);
  };

  for (const item of live.attentionItems[serverId] ?? []) {
    const agent = agentById.get(item.agentId);
    pushWaiting(`req:${item.agentId}:${String(item.requestId)}`, {
      agentId: item.agentId,
      name: agent?.name ?? item.agentId,
      kind: attentionWaitingKind(item.kind),
      title: item.summary?.trim() || item.kind,
      detail: item.summary ?? null,
      spaceId: agentSpaceById.get(item.agentId) ?? null,
      avatarSeed: agent?.avatarSeed ?? item.agentId,
      avatarHue: agent?.avatarHue ?? null,
      createdAt: parseTimestamp(item.createdAt) ?? undefined,
    });
  }

  for (const approval of live.approvalRequests[serverId] ?? []) {
    const agent = agentById.get(approval.agentId);
    pushWaiting(`req:${approval.agentId}:${String(approval.requestId)}`, {
      agentId: approval.agentId,
      name: agent?.name ?? approval.agentId,
      kind: "approval",
      title: approval.reason?.trim() || approval.command?.trim() || approval.kind,
      detail: approval.command ?? approval.reason ?? null,
      spaceId: agentSpaceById.get(approval.agentId) ?? null,
      avatarSeed: agent?.avatarSeed ?? approval.agentId,
      avatarHue: agent?.avatarHue ?? null,
    });
  }

  for (const takeover of live.browserRequests[serverId] ?? []) {
    const agent = agentById.get(takeover.agentId);
    pushWaiting(`req:${takeover.agentId}:${String(takeover.requestId)}`, {
      agentId: takeover.agentId,
      name: agent?.name ?? takeover.agentId,
      kind: "takeover",
      title: takeover.reason?.trim() || takeover.secret?.origin || "Browser step",
      detail: takeover.secret?.origin ?? takeover.reason?.trim() ?? null,
      spaceId: agentSpaceById.get(takeover.agentId) ?? null,
      avatarSeed: agent?.avatarSeed ?? takeover.agentId,
      avatarHue: agent?.avatarHue ?? null,
    });
  }

  for (const decision of decisionsByServer.get(serverId) ?? []) {
    if (decision.source.kind === "attention") {
      const reqKey = `req:${decision.source.item.agentId}:${String(decision.source.item.requestId)}`;
      if (seenWaitingKeys.has(reqKey)) continue;
    }
    const targetAgentId = decision.agentId ?? decision.actor.id;
    const agent = agentById.get(targetAgentId);
    pushWaiting(`decision:${decision.key}`, {
      agentId: targetAgentId,
      name: agent?.name ?? decision.actor.name,
      kind: decisionWaitingKind(decision.kind),
      title: decision.action,
      detail: decision.summary ?? decision.detail ?? null,
      spaceId: decision.spaceId ?? agentSpaceById.get(targetAgentId) ?? null,
      avatarSeed: agent?.avatarSeed ?? decision.actor.avatarSeed,
      avatarHue: agent?.avatarHue ?? null,
      ownerOnly: decision.amountUsd !== undefined,
      createdAt: decision.at,
    });
  }

  const preferredSpaceId = sidebarSnapshot?.prefs.space ?? spacesSnapshot?.currentSpaceId ?? null;

  return buildLiveActivitySpaceSummary({
    serverId,
    spaces,
    agents: agentSources,
    channels: channelSources,
    preferredSpaceId,
    running,
    waiting,
  });
}
