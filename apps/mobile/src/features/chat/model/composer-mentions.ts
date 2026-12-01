import {
  activeMentionTrigger,
  editMentionDraft,
  filterMentionCandidates,
  insertMentionTrigger,
  parseMentionDraft,
  type WorkspaceMentionChannelCandidate,
  type WorkspaceMentionInsert,
  type WorkspaceMentionMemberCandidate,
  type WorkspaceMentionTrigger,
  type WorkspaceTriggerQuery,
} from "@openbot/team-client/workspace-mention-draft";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";

export type { WorkspaceMentionTrigger, WorkspaceTriggerQuery };
export { activeMentionTrigger, editMentionDraft, parseMentionDraft };

/**
 * A skill or a connected app that the composer can name, as `@[name](skill:id)` or `@[name](mcp:id)`,
 * the references the desktop composer writes.
 */
export interface MentionSkill {
  kind: "skill" | "mcp";
  id: string;
  name: string;
  description: string;
}

export interface MentionMember extends WorkspaceMentionMemberCandidate {
  avatarUrl?: string | null;
  online?: boolean;
}

export interface MentionChannel extends WorkspaceMentionChannelCandidate {}

export type ComposerMentionItem =
  | { kind: "agent"; agent: MobileAgent }
  | { kind: "member"; member: MentionMember }
  | { kind: "channel"; broadcast: "channel" }
  | { kind: "here"; broadcast: "here" }
  | { kind: "skill"; skill: MentionSkill }
  | { kind: "mcp"; app: MentionSkill }
  | { kind: "channel-link"; channel: MentionChannel };

export interface ComposerMentionSources {
  agents: readonly MobileAgent[];
  members?: readonly MentionMember[];
  channels?: readonly MentionChannel[];
  skills?: readonly MentionSkill[];
  /** Offer `@channel` and `@here` under `@`. True in channels, false in single-agent chats. */
  broadcasts?: boolean;
  /** When triggered from "Use skill or app" in the plus menu, offer only skills and apps. */
  skillsOnly?: boolean;
}

const MAX_AGENTS = 8;
const MAX_MEMBERS = 6;
const MAX_CHANNELS = 8;
const MAX_TOOLS = 8;

/** Computes grouped mention and `#channel` candidates for the active composer trigger. */
export function composerMentionItems(
  query: WorkspaceTriggerQuery | null,
  sources: ComposerMentionSources,
): ComposerMentionItem[] {
  if (!query) return [];
  const agentsById = new Map(sources.agents.map((agent) => [agent.id, agent]));
  const membersById = new Map((sources.members ?? []).map((member) => [member.id, member]));
  const channelsById = new Map((sources.channels ?? []).map((channel) => [channel.id, channel]));
  const skillsById = new Map(
    (sources.skills ?? []).filter((item) => item.kind === "skill").map((item) => [item.id, item]),
  );
  const mcpsById = new Map((sources.skills ?? []).filter((item) => item.kind === "mcp").map((item) => [item.id, item]));

  const skillsOnly = Boolean(sources.skillsOnly) && query.trigger === "@";
  const candidates = filterMentionCandidates(query.trigger, query.query, {
    agents: skillsOnly
      ? []
      : sources.agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          title: agent.title,
          description: agent.description ?? "",
          background: agent.background,
        })),
    members: skillsOnly ? [] : sources.members,
    channels: sources.channels,
    skills: (sources.skills ?? [])
      .filter((item) => item.kind === "skill")
      .map((item) => ({
        skillId: item.id,
        name: item.name,
        slug: item.id,
        description: item.description,
      })),
    mcpServers: (sources.skills ?? [])
      .filter((item) => item.kind === "mcp")
      .map((item) => ({
        id: item.id,
        name: item.name,
      })),
    broadcasts: !skillsOnly && sources.broadcasts === true,
  });

  const items: ComposerMentionItem[] = [];
  let agentCount = 0;
  let memberCount = 0;
  let channelCount = 0;
  let toolCount = 0;

  for (const candidate of candidates) {
    switch (candidate.kind) {
      case "agent": {
        if (agentCount >= MAX_AGENTS) break;
        const agent = agentsById.get(candidate.item.id);
        if (agent) {
          items.push({ kind: "agent", agent });
          agentCount += 1;
        }
        break;
      }
      case "member": {
        if (memberCount >= MAX_MEMBERS) break;
        const member = membersById.get(candidate.item.id);
        if (member) {
          items.push({ kind: "member", member });
          memberCount += 1;
        }
        break;
      }
      case "channel":
        items.push({ kind: "channel", broadcast: "channel" });
        break;
      case "here":
        items.push({ kind: "here", broadcast: "here" });
        break;
      case "skill": {
        if (toolCount >= MAX_TOOLS) break;
        const skill = skillsById.get(candidate.item.skillId);
        if (skill) {
          items.push({ kind: "skill", skill });
          toolCount += 1;
        }
        break;
      }
      case "mcp": {
        if (toolCount >= MAX_TOOLS) break;
        const app = mcpsById.get(candidate.item.id);
        if (app) {
          items.push({ kind: "mcp", app });
          toolCount += 1;
        }
        break;
      }
      case "channel-link": {
        if (channelCount >= MAX_CHANNELS) break;
        const channel = channelsById.get(candidate.item.id);
        if (channel) {
          items.push({ kind: "channel-link", channel });
          channelCount += 1;
        }
        break;
      }
    }
  }
  return items;
}

/** Inserts the chosen mention, broadcast, tool, or `#channel` link into the wire draft. */
export function insertComposerMention(
  source: string,
  range: { start: number; end: number },
  item: ComposerMentionItem,
): { value: string; displayCursor: number } {
  let selection: WorkspaceMentionInsert;
  switch (item.kind) {
    case "agent":
      selection = { kind: "agent", id: item.agent.id, name: item.agent.name };
      break;
    case "member":
      selection = { kind: "member", id: item.member.id, name: item.member.name };
      break;
    case "channel":
      selection = { kind: "channel" };
      break;
    case "here":
      selection = { kind: "here" };
      break;
    case "skill":
      selection = { kind: "skill", id: item.skill.id, name: item.skill.name };
      break;
    case "mcp":
      selection = { kind: "mcp", id: item.app.id, name: item.app.name };
      break;
    case "channel-link":
      selection = { kind: "channel-link", id: item.channel.id, name: item.channel.name };
      break;
  }
  return insertMentionTrigger(source, range, selection);
}
