/*
 * Pure, framework-free teammate request derivation for delegated agent chains.
 * Shared across desktop, web, and mobile without browser globals, SolidJS, or UI imports.
 */

import {
  type AgentApproval,
  type AgentEvent,
  type AgentInputEscalation,
  type AgentPromptQuestion,
  type BrowserTakeoverRequest,
  inputEscalationsForDelegator,
} from "@openbot/contracts/ipc";

export type TeammatePromptEvent = Extract<AgentEvent, { type: "prompt" }>;

export type TeammateRequestKind = "prompt" | "approval" | "browser-takeover";

export interface TeammateAgentRef {
  id: string;
}

/** A request of a teammate that waits for the user, found for the chat of an agent in its chain. */
export type TeammateRequestSource<TAgent extends TeammateAgentRef = TeammateAgentRef> =
  | { kind: "prompt"; key: string; agentId: string; agent: TAgent | undefined; prompt: TeammatePromptEvent }
  | { kind: "approval"; key: string; agentId: string; agent: TAgent | undefined; approval: AgentApproval }
  | {
      kind: "browser-takeover";
      key: string;
      agentId: string;
      agent: TAgent | undefined;
      request: BrowserTakeoverRequest;
    };

export interface TeammateRequestInput<TAgent extends TeammateAgentRef = TeammateAgentRef> {
  escalations: readonly AgentInputEscalation[];
  agents: readonly TAgent[];
  prompts: readonly TeammatePromptEvent[];
  approvals: readonly AgentApproval[];
  takeovers: readonly BrowserTakeoverRequest[];
}

/** A teammate's question or browser takeover, as a delegator's entry of the sidebar attention. */
export type TeammateMirroredPrompt =
  | TeammatePromptEvent
  | { type: "browser-takeover-requested"; request: BrowserTakeoverRequest };

export interface TeammateRequestActions<TAgent extends TeammateAgentRef = TeammateAgentRef> {
  /** The teammate's name, or a fallback for an agent that the list no longer has. */
  name(agent: TAgent | undefined): string;
  answer(agentId: string, requestId: string | number, answers: Record<string, string[]>): Promise<boolean>;
  respondToApproval(agentId: string, requestId: string | number, decision: "accept" | "decline"): Promise<boolean>;
  open(agentId: string): void;
}

/** A teammate's request view in this chat. Without the answer actions, only its own chat can answer it. */
export interface TeammateRequestView<TAgent extends TeammateAgentRef = TeammateAgentRef> {
  key: string;
  agentId: string;
  name: string;
  agent: TAgent | undefined;
  kind: TeammateRequestKind;
  /** The questions, when they can be answered here. */
  questions?: AgentPromptQuestion[] | undefined;
  onAnswer?: ((answers: Record<string, string[]>) => Promise<boolean>) | undefined;
  approval?: AgentApproval | undefined;
  onApprove?: (() => Promise<boolean>) | undefined;
  onReject?: (() => Promise<boolean>) | undefined;
  onOpen: () => void;
}

const same = (a: string | number, b: string | number) => String(a) === String(b);

function findRequest<TAgent extends TeammateAgentRef>(
  escalation: AgentInputEscalation,
  input: TeammateRequestInput<TAgent>,
): TeammateRequestSource<TAgent> | null {
  const { agentId, requestId } = escalation;
  const agent = input.agents.find((candidate) => candidate.id === agentId);
  const key = `${escalation.kind}\n${agentId}\n${String(requestId)}`;
  if (escalation.kind === "prompt") {
    const prompt = input.prompts.find((item) => item.agentId === agentId && same(item.requestId, requestId));
    return prompt ? { kind: "prompt", key, agentId, agent, prompt } : null;
  }
  if (escalation.kind === "approval") {
    const approval = input.approvals.find((item) => item.agentId === agentId && same(item.requestId, requestId));
    return approval ? { kind: "approval", key, agentId, agent, approval } : null;
  }
  const request = input.takeovers.find((item) => item.agentId === agentId && same(item.requestId, requestId));
  return request ? { kind: "browser-takeover", key, agentId, agent, request } : null;
}

/**
 * The requests that the chat of `delegatorId` shows for its teammates. Each comes from the client's
 * own pending requests, so a request that is answered or cancelled anywhere leaves the list with it.
 */
export function teammateRequestsFor<TAgent extends TeammateAgentRef>(
  delegatorId: string | undefined,
  input: TeammateRequestInput<TAgent>,
): TeammateRequestSource<TAgent>[] {
  if (!delegatorId) return [];
  const requests: TeammateRequestSource<TAgent>[] = [];
  for (const escalation of inputEscalationsForDelegator(input.escalations, delegatorId)) {
    const found = findRequest(escalation, input);
    if (found) requests.push(found);
  }
  return requests;
}

/** Whether the user can answer the question in another chat: a private answer stays in the teammate's chat. */
export function promptAnswersElsewhere(prompt: TeammatePromptEvent): boolean {
  return !prompt.questions.some((question) => question.isSecret);
}

/**
 * The sidebar attention with each delegator marked as waiting for its teammates' requests, where it
 * has no wait of its own. So "Needs you" shows the agent that the user talks to. A private question
 * gives no question text.
 */
export function withTeammateAttention<P = never, A = never, TAgent extends TeammateAgentRef = TeammateAgentRef>(
  attention: {
    pendingPrompts: Record<string, P | TeammateMirroredPrompt | undefined>;
    pendingApprovals: Record<string, A | AgentApproval | undefined>;
  },
  input: TeammateRequestInput<TAgent>,
): {
  pendingPrompts: Record<string, P | TeammateMirroredPrompt | undefined>;
  pendingApprovals: Record<string, A | AgentApproval | undefined>;
} {
  if (input.escalations.length === 0) return attention;
  const pendingPrompts = { ...attention.pendingPrompts };
  const pendingApprovals = { ...attention.pendingApprovals };
  for (const escalation of input.escalations) {
    const found = findRequest(escalation, input);
    if (!found) continue;
    for (const delegatorId of escalation.delegatorAgentIds) {
      if (pendingPrompts[delegatorId] || pendingApprovals[delegatorId]) continue;
      if (found.kind === "prompt")
        pendingPrompts[delegatorId] = promptAnswersElsewhere(found.prompt)
          ? found.prompt
          : { ...found.prompt, questions: [] };
      else if (found.kind === "browser-takeover")
        pendingPrompts[delegatorId] = { type: "browser-takeover-requested", request: found.request };
      else pendingApprovals[delegatorId] = found.approval;
    }
  }
  return { pendingPrompts, pendingApprovals };
}

/** The cards of the requests, with the same answer paths as the teammate's own chat. */
export function teammateRequestViews<TAgent extends TeammateAgentRef>(
  sources: readonly TeammateRequestSource<TAgent>[],
  actions: TeammateRequestActions<TAgent>,
): TeammateRequestView<TAgent>[] {
  return sources.map((source) => {
    const base: TeammateRequestView<TAgent> = {
      key: source.key,
      agentId: source.agentId,
      name: actions.name(source.agent),
      agent: source.agent,
      kind: source.kind,
      onOpen: () => actions.open(source.agentId),
    };
    if (source.kind === "prompt") {
      const { requestId, questions } = source.prompt;
      return promptAnswersElsewhere(source.prompt)
        ? {
            ...base,
            questions,
            onAnswer: (answers: Record<string, string[]>) => actions.answer(source.agentId, requestId, answers),
          }
        : base;
    }
    if (source.kind === "approval") {
      const { requestId } = source.approval;
      return {
        ...base,
        approval: source.approval,
        onApprove: () => actions.respondToApproval(source.agentId, requestId, "accept"),
        onReject: () => actions.respondToApproval(source.agentId, requestId, "decline"),
      };
    }
    return base;
  });
}
