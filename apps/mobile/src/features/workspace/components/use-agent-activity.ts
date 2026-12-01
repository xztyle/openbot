import type { AgentAttentionItem } from "@openbot/contracts/ipc";
import { type TeammatePromptEvent, withTeammateAttention } from "@openbot/team-client/teammate-requests";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import type { MobileAgentWaitReason } from "@/features/workspace/model/agent-activity";
import type { LiveWorkspaceState } from "@/features/workspace/model/live-workspace-store";
import { showsOnline } from "@/features/workspace/model/server-status";
import { selectLiveState } from "./use-live-workspace";

const WAIT_RANK: Record<MobileAgentWaitReason, number> = {
  approval: 0,
  takeover: 1,
  question: 2,
};

function mergeWaitReason(
  current: MobileAgentWaitReason | undefined,
  next: MobileAgentWaitReason,
): MobileAgentWaitReason {
  if (!current) return next;
  return WAIT_RANK[next] > WAIT_RANK[current] ? next : current;
}

function attentionWaitReason(item: AgentAttentionItem): MobileAgentWaitReason {
  if (item.kind === "approval") return "approval";
  if (item.kind === "browser-takeover" || item.kind === "sign-in" || item.kind === "secret") return "takeover";
  return "question";
}

/**
 * Computes the effective wait reason per agent on `serverId`, combining live turn activity,
 * host-only attention items (including Motion tickets), and escalated teammate requests.
 */
function serverWaitReasons(
  state: LiveWorkspaceState,
  serverId: string,
  agentRefs: readonly { id: string }[],
): Map<string, MobileAgentWaitReason> {
  const waits = new Map<string, MobileAgentWaitReason>();

  const activities = state.activityByServer[serverId] ?? {};
  for (const [agentId, activity] of Object.entries(activities)) {
    if (activity?.phase === "waiting" && activity.reason) {
      waits.set(agentId, mergeWaitReason(waits.get(agentId), activity.reason));
    }
  }

  const attention = state.attentionItems[serverId] ?? [];
  for (const item of attention) {
    waits.set(item.agentId, mergeWaitReason(waits.get(item.agentId), attentionWaitReason(item)));
  }

  const escalations = state.inputEscalationsByServer[serverId] ?? [];
  if (escalations.length > 0) {
    const prompts: TeammatePromptEvent[] = attention
      .filter((item) => item.kind === "question" || item.kind === "form" || item.kind === "api-key")
      .map((item) => ({
        type: "prompt",
        agentId: item.agentId,
        threadId: item.threadId,
        turnId: item.turnId,
        requestId: item.requestId,
        questions: item.summary ? [{ id: "q", header: "", question: item.summary, isSecret: false, options: [] }] : [],
      }));
    const mirrored = withTeammateAttention(
      { pendingPrompts: {}, pendingApprovals: {} },
      {
        escalations,
        agents: agentRefs,
        prompts,
        approvals: state.approvalRequests[serverId] ?? [],
        takeovers: state.browserRequests[serverId] ?? [],
      },
    );
    for (const [delegatorId, prompt] of Object.entries(mirrored.pendingPrompts)) {
      if (!prompt) continue;
      const reason: MobileAgentWaitReason = prompt.type === "browser-takeover-requested" ? "takeover" : "question";
      waits.set(delegatorId, mergeWaitReason(waits.get(delegatorId), reason));
    }
    for (const [delegatorId, approval] of Object.entries(mirrored.pendingApprovals)) {
      if (!approval) continue;
      waits.set(delegatorId, mergeWaitReason(waits.get(delegatorId), "approval"));
    }
  }

  return waits;
}

export function useAgentActivity(agentId: string) {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const online = useMobileWorkspaceSelector((workspace) => showsOnline(workspace.activeServer));
  const serverId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const select = useCallback(
    () => (online ? liveState.get().activityByServer[serverId]?.[agentId] : undefined),
    [liveState, online, serverId, agentId],
  );
  return useSyncExternalStore(liveState.subscribe, select);
}

/** What this agent waits on from the user (including Motion tickets and delegated requests), or undefined. */
export function useAgentWaitReason(agentId: string): MobileAgentWaitReason | undefined {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const online = useMobileWorkspaceSelector((workspace) => showsOnline(workspace.activeServer));
  const serverId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const agents = useMobileWorkspaceSelector((workspace) => workspace.activeAgents);
  const select = useCallback(() => {
    if (!online || !agentId) return undefined;
    return serverWaitReasons(liveState.get(), serverId, agents).get(agentId);
  }, [agents, agentId, liveState, online, serverId]);
  return useSyncExternalStore(liveState.subscribe, select);
}

/**
 * The agents of the active server that wait for the user, including host-only attention items
 * (Motion tickets) and delegators waiting on teammate requests. Returns a sorted key so unrelated
 * activity does not re-render consumers.
 */
export function useWaitingAgentIds(): ReadonlySet<string> {
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const online = useMobileWorkspaceSelector((workspace) => showsOnline(workspace.activeServer));
  const serverId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const agents = useMobileWorkspaceSelector((workspace) => workspace.activeAgents);
  const select = useCallback(() => {
    if (!online) return "";
    const waits = serverWaitReasons(liveState.get(), serverId, agents);
    return [...waits.keys()].sort().join("\n");
  }, [agents, liveState, online, serverId]);
  const key = useSyncExternalStore(liveState.subscribe, select);
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}
