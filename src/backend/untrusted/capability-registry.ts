import {
  type AgentCapability,
  CAPABILITY_DIRECTION,
  type CapabilityType,
  UNTRUSTED_LIMITS,
} from "@openbot/contracts/untrusted-agents";
import { z } from "zod";
import type { MetaComment, MetaGraph } from "./meta-comments";

/**
 * The registry of capability types that the host runs for an untrusted agent. A type is one entry:
 * its tool (what the agent may call, with the narrowest arguments), how an inbound type reads its
 * source, how an outbound type checks a proposal against its scope, and how the host carries the
 * approved action out. Nothing else knows a type: the policy engine (`untrusted-agents.ts`) routes
 * every proposal through the same approval chain and audit, whatever its type.
 */

/** One item an inbound type read: what the agent gets (`data`), and its stable key for the cursor. */
export interface InboundItem {
  key: string;
  data: { commentId: string; text: string; authorName?: string };
  /** Where it came from, for a reply: the post. */
  source: string;
  at: string;
}

/** What the agent read earlier, which an outbound proposal may refer to. */
export interface InboxItem extends InboundItem {
  capabilityId: string;
  receivedAt: string;
}

/** A proposal that passed its type's scope check. */
export interface ProposedAction {
  payload: { commentId?: string; source?: string; agentId?: string; text: string };
  /** The proposed text: what every approver reads. */
  text: string;
  /** The outside input that led to it, for the owner and for an approver with context. */
  context?: string;
  /** For the owner: who the action reaches, in plain words, such as the commenter's name. */
  target: string;
}

export interface CapabilityContext {
  agentId: string;
  capability: AgentCapability;
  meta: MetaGraph;
  /** The items this agent read, by key. */
  inbox(key: string): InboxItem | undefined;
  /** The agents of the host by id. */
  agent(agentId: string): { id: string; name: string } | undefined;
  /** Sends a message to an agent as a note from this untrusted agent. */
  sendToAgent(agentId: string, text: string, key: string): Promise<void>;
}

export interface CapabilityTool {
  name: string;
  description: string;
  shape: z.ZodRawShape;
}

export interface CapabilityHandler {
  type: CapabilityType;
  /** The tool of an outbound type, or of an inbound type that can be read again on request. */
  tool?: CapabilityTool;
  /** Inbound: reads the source. */
  poll?(context: CapabilityContext): Promise<InboundItem[]>;
  /** Outbound: checks the tool arguments against the capability's scope. A string is the refusal. */
  propose?(context: CapabilityContext, args: unknown): ProposedAction | string;
  /** Outbound: carries the approved action out. Answers a short note for the audit. */
  execute?(context: CapabilityContext, action: ProposedAction): Promise<string>;
}

const commentId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[0-9_]+$/u);
const replySchema = z.strictObject({
  commentId: commentId.describe("The commentId of a comment you received."),
  text: z
    .string()
    .trim()
    .min(1)
    .max(UNTRUSTED_LIMITS.maxLength)
    .describe("Your public reply, in the customer's language."),
});
const messageSchema = z.strictObject({
  agentId: z.string().min(1).max(200).describe("One of the agents you may write to."),
  text: z.string().trim().min(1).max(UNTRUSTED_LIMITS.maxLength),
});

function maxLength(capability: AgentCapability): number {
  return capability.config.maxLength ?? 2_000;
}

function commentItem(comment: MetaComment): InboundItem {
  return {
    key: comment.commentId,
    data: {
      commentId: comment.commentId,
      text: comment.text,
      ...(comment.authorName ? { authorName: comment.authorName } : {}),
    },
    source: comment.postId,
    at: comment.createdTime,
  };
}

const metaCommentsRead: CapabilityHandler = {
  type: "meta.comments.read",
  poll: async ({ capability, meta }) => {
    const items: InboundItem[] = [];
    for (const target of capability.config.targets ?? []) {
      const post = await meta.story(target);
      for (const comment of await meta.comments(post)) items.push(commentItem(comment));
    }
    return items;
  },
};

const metaCommentsReply: CapabilityHandler = {
  type: "meta.comments.reply",
  tool: {
    name: "reply_to_comment",
    description:
      "Propose a public reply to one Facebook comment you received. It is a draft: Atelier sends it only after approval, and tells you the result.",
    shape: replySchema.shape,
  },
  propose: (context, args) => {
    const parsed = replySchema.safeParse(args);
    if (!parsed.success) return "Give commentId (from a comment you received) and text.";
    const item = context.inbox(parsed.data.commentId);
    // Scope: only a comment that this agent's own read capability gave it.
    if (!item) return "You can reply only to a comment you received. That commentId is not one of them.";
    if (parsed.data.text.length > maxLength(context.capability))
      return `The reply is too long: at most ${maxLength(context.capability)} characters.`;
    return {
      payload: { commentId: item.data.commentId, source: item.source, text: parsed.data.text },
      text: parsed.data.text,
      context: item.data.text,
      target: item.data.authorName ?? "",
    };
  },
  execute: async ({ meta }, action) => {
    const { source, commentId: id, text } = action.payload;
    if (!source || !id) throw new Error("The reply has no comment.");
    const created = await meta.reply(source, id, text);
    return created ? `reply ${created}` : "reply sent";
  },
};

const agentMessage: CapabilityHandler = {
  type: "agent.message",
  tool: {
    name: "message_agent",
    description:
      "Propose a message to one of the agents you may write to. Atelier delivers it only after approval, and tells you the result.",
    shape: messageSchema.shape,
  },
  propose: (context, args) => {
    const parsed = messageSchema.safeParse(args);
    if (!parsed.success) return "Give agentId and text.";
    const allowed = context.capability.config.agentIds ?? [];
    const target = context.agent(parsed.data.agentId);
    if (!target || !allowed.includes(target.id) || target.id === context.agentId)
      return "You may not write to that agent.";
    if (parsed.data.text.length > maxLength(context.capability))
      return `The message is too long: at most ${maxLength(context.capability)} characters.`;
    return { payload: { agentId: target.id, text: parsed.data.text }, text: parsed.data.text, target: target.name };
  },
  execute: async (context, action) => {
    const target = action.payload.agentId;
    if (!target) throw new Error("The message has no agent.");
    await context.sendToAgent(target, action.payload.text, `untrusted-message:${context.agentId}:${Date.now()}`);
    return `message to ${target}`;
  },
};

export const CAPABILITY_HANDLERS: Readonly<Record<CapabilityType, CapabilityHandler>> = {
  "meta.comments.read": metaCommentsRead,
  "meta.comments.reply": metaCommentsReply,
  "agent.message": agentMessage,
};

export function capabilityDirection(type: CapabilityType): "inbound" | "outbound" {
  return CAPABILITY_DIRECTION[type];
}

export const answerSchema = z.strictObject({
  requestId: z.string().min(1).max(200),
  verdict: z.enum(["approve", "decline", "escalate"]),
  note: z.string().max(2_000).optional(),
});

export const SHEET_TOOL: CapabilityTool = {
  name: "read_sheet",
  description: "Read your sheet: the owner-approved facts you answer with. You cannot change it.",
  shape: {},
};
export const COMMENTS_TOOL: CapabilityTool = {
  name: "read_comments",
  description: "List the comments you received and have not answered yet, newest first (at most 50).",
  shape: {},
};
export const ANSWER_TOOL: CapabilityTool = {
  name: "answer_approval",
  description:
    'Answer an approval request that Atelier sent you. verdict "approve" lets the action go ahead, "decline" stops it (note says why), "escalate" passes it to the next approver when you cannot decide (note says why).',
  shape: answerSchema.shape,
};

/** Every tool an untrusted agent can have, by name: what a provider is given, filtered to the agent's own. */
export const UNTRUSTED_TOOL_DEFINITIONS: readonly CapabilityTool[] = [
  SHEET_TOOL,
  COMMENTS_TOOL,
  ...Object.values(CAPABILITY_HANDLERS).flatMap((handler) => (handler.tool ? [handler.tool] : [])),
  ANSWER_TOOL,
];
