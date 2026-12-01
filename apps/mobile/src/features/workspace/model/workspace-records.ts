import { isAgentRole, isSleepingSince } from "@openbot/contracts/agent-efficiency";
import { isAgentFaceSeed, isAgentFaceSkin, isAgentFaceStyle } from "@openbot/contracts/agent-face";
import { isAgentManagerValue } from "@openbot/contracts/agent-org";
import {
  type AgentSummary,
  type ClientAgentSummary,
  type ForeignProviderId,
  foreignProvider,
  isAgentCreator,
  isAgentMarketplaceSource,
  isAgentModel,
  isAgentProvider,
  isAgentProviderRef,
  isAvatarHue,
  isKnownAgentProvider,
  isReasoningEffort,
  isSidebarLayoutSnapshot,
  type SidebarLayoutSnapshot,
  type UpdateAgentInput,
} from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { sourceText } from "@openbot/i18n/source";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";

export type RemoteAgent = Pick<
  AgentSummary,
  "id" | "name" | "title" | "description" | "preview" | "updatedAt" | "avatarSeed" | "avatarHue"
> &
  Partial<
    Pick<
      AgentSummary,
      | "provider"
      | "model"
      | "reasoningEffort"
      | "avatarUrl"
      | "notifications"
      | "workspacePath"
      | "marketplaceSource"
      | "threadId"
      | "faceStyle"
      | "faceSeed"
      | "faceSkin"
      | "background"
      | "reportsToAgentId"
      | "createdBy"
      | "modelPolicy"
      | "playbookRole"
      | "sleepingSince"
    >
  > & { foreignProvider?: ForeignProviderId | undefined };

export function projectAgent(serverId: string, agent: RemoteAgent): MobileAgent {
  return {
    id: agent.id,
    serverId,
    name: agent.name,
    title: agent.title,
    description: agent.description,
    preview: agent.preview,
    updatedLabel: formatUpdatedAt(agent.updatedAt),
    provider: agent.provider,
    foreignProvider: agent.foreignProvider,
    model: agent.model,
    reasoningEffort: agent.reasoningEffort,
    notifications: agent.notifications,
    workspacePath: agent.workspacePath,
    avatarUrl: agent.avatarUrl ?? null,
    avatarSeed: agent.avatarSeed,
    avatarHue: agent.avatarHue,
    ...(agent.threadId === undefined ? {} : { threadId: agent.threadId }),
    ...(agent.faceStyle === undefined ? {} : { faceStyle: agent.faceStyle }),
    ...(agent.faceSeed === undefined ? {} : { faceSeed: agent.faceSeed }),
    ...(agent.faceSkin === undefined ? {} : { faceSkin: agent.faceSkin }),
    ...(agent.background === undefined ? {} : { background: agent.background }),
    ...(agent.reportsToAgentId === undefined ? {} : { reportsToAgentId: agent.reportsToAgentId }),
    ...(agent.createdBy === undefined ? {} : { createdBy: agent.createdBy }),
    ...(agent.modelPolicy === undefined ? {} : { modelPolicy: agent.modelPolicy }),
    ...(agent.playbookRole === undefined ? {} : { playbookRole: agent.playbookRole }),
    ...(agent.sleepingSince === undefined ? {} : { sleepingSince: agent.sleepingSince }),
    marketplaceSource: agent.marketplaceSource
      ? { listingId: agent.marketplaceSource.listingId, version: agent.marketplaceSource.version }
      : undefined,
  };
}

/** An agent of a host event. A provider that this build does not know moves to `foreignProvider`. */
export function remoteAgentOf(agent: ClientAgentSummary): RemoteAgent {
  const { provider, ...rest } = agent;
  return isKnownAgentProvider(provider)
    ? { ...rest, provider }
    : { ...rest, provider: undefined, foreignProvider: foreignProvider(provider) };
}

export function decodeAgent(value: unknown): RemoteAgent {
  if (
    !isDynamicRecord(value) ||
    !isString(value.id) ||
    !isString(value.name) ||
    !isString(value.title) ||
    !isString(value.description) ||
    !isString(value.preview) ||
    (value.updatedAt !== null && !isString(value.updatedAt)) ||
    !isString(value.avatarSeed) ||
    (value.avatarHue !== null && !isAvatarHue(value.avatarHue))
  ) {
    throw new Error(sourceText("error.remote.invalidAgent"));
  }
  return {
    id: value.id,
    name: value.name,
    title: value.title,
    description: value.description,
    preview: value.preview,
    updatedAt: value.updatedAt,
    provider: isAgentProvider(value.provider) ? value.provider : undefined,
    // A provider of a newer host stays on the agent: the host still runs it.
    foreignProvider: isAgentProviderRef(value.provider) ? foreignProvider(value.provider) : undefined,
    // A model id of a newer host stays: the phone shows it and never sends it back unchanged.
    model: isAgentModel(value.model) || (isString(value.model) && value.model.length <= 300) ? value.model : undefined,
    reasoningEffort: isReasoningEffort(value.reasoningEffort) ? value.reasoningEffort : undefined,
    notifications: isBoolean(value.notifications) ? value.notifications : undefined,
    workspacePath: isString(value.workspacePath) && value.workspacePath ? value.workspacePath : undefined,
    avatarUrl: isString(value.avatarUrl) ? value.avatarUrl : null,
    avatarSeed: value.avatarSeed,
    avatarHue: value.avatarHue,
    threadId: isString(value.threadId) ? value.threadId : value.threadId === null ? null : undefined,
    // Fork side-fields: drop unknown future values rather than failing the agent list.
    faceStyle: isAgentFaceStyle(value.faceStyle) ? value.faceStyle : undefined,
    faceSeed: isAgentFaceSeed(value.faceSeed) ? value.faceSeed : undefined,
    faceSkin: isAgentFaceSkin(value.faceSkin) ? value.faceSkin : undefined,
    background: isBoolean(value.background) ? value.background : undefined,
    reportsToAgentId: isAgentManagerValue(value.reportsToAgentId) ? value.reportsToAgentId : undefined,
    createdBy: isAgentCreator(value.createdBy) ? value.createdBy : undefined,
    modelPolicy: value.modelPolicy === "auto" ? "auto" : undefined,
    playbookRole: isAgentRole(value.playbookRole) ? value.playbookRole : undefined,
    sleepingSince: isSleepingSince(value.sleepingSince) ? value.sleepingSince : undefined,
    // An older host sends no listing; a malformed one is left out rather than failing the agent list.
    marketplaceSource: isAgentMarketplaceSource(value.marketplaceSource) ? value.marketplaceSource : undefined,
  };
}

/**
 * The agents of a host. An agent that this build cannot read is left out, so one agent of a newer
 * host does not keep the phone from loading the others. `onSkipped` counts the ones left out.
 */
export function decodeAgentSummaries(value: unknown, onSkipped?: (count: number) => void): RemoteAgent[] {
  if (!Array.isArray(value)) throw new Error(sourceText("error.remote.invalidAgentList"));
  const agents = value.flatMap((item) => {
    try {
      return [decodeAgent(item)];
    } catch {
      return [];
    }
  });
  if (agents.length < value.length) onSkipped?.(value.length - agents.length);
  return agents;
}

export function decodeConversationReads(value: unknown): Record<string, { unreadCount: number }> {
  if (!isDynamicRecord(value)) throw new Error(sourceText("error.remote.invalidReadStates"));
  const reads: Record<string, { unreadCount: number }> = {};
  for (const [agentId, readState] of Object.entries(value)) {
    if (
      !isDynamicRecord(readState) ||
      !isNumber(readState.unreadCount) ||
      !Number.isSafeInteger(readState.unreadCount) ||
      readState.unreadCount < 0
    ) {
      throw new Error(sourceText("error.remote.invalidReadState"));
    }
    reads[agentId] = { unreadCount: readState.unreadCount };
  }
  return reads;
}

export function ignoreResponse(): void {}

export function updateAgentPayload(input: UpdateAgentInput): TeamProtocolV2Json {
  return {
    agentId: input.agentId,
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.notifications === undefined ? {} : { notifications: input.notifications }),
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    ...(input.avatarSeed === undefined ? {} : { avatarSeed: input.avatarSeed }),
    ...(input.avatarHue === undefined ? {} : { avatarHue: input.avatarHue }),
    ...(input.background === undefined ? {} : { background: input.background }),
    ...(input.reportsToAgentId === undefined ? {} : { reportsToAgentId: input.reportsToAgentId }),
    ...(input.faceStyle === undefined ? {} : { faceStyle: input.faceStyle }),
    ...(input.faceSeed === undefined ? {} : { faceSeed: input.faceSeed }),
    ...(input.faceSkin === undefined ? {} : { faceSkin: input.faceSkin }),
    ...(input.modelPolicy === undefined ? {} : { modelPolicy: input.modelPolicy }),
    ...(input.playbookRole === undefined ? {} : { playbookRole: input.playbookRole }),
  };
}

export function decodeSidebarLayout(value: unknown): SidebarLayoutSnapshot {
  if (!isSidebarLayoutSnapshot(value)) throw new Error(sourceText("error.remote.invalidSectionLayout"));
  return value;
}
