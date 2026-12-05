import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import type { AgentProviderRef } from "@openbot/contracts/agent-providers";
import type {
  AgentAccess,
  AgentExchangeSummary,
  AgentModelId,
  AgentReasoningEffort,
  AttachmentSummary,
  AvatarHue,
  ChannelRoutingConversationEvent,
  ClientAgentSummary,
  ConversationMemoryChange,
  ConversationMessageSender,
  ConversationPlan,
  ConversationQuestionPrompt,
  ConversationReaction,
  ConversationSubagent,
  ConversationTurnTrace,
  HostedSiteConversationEvent,
  ImageGenerationInfo,
  InstalledSkill,
  McpServerConfig,
  MessageReaction,
  ModelSwitchReason,
  QueueDeliveryStatus,
  RoutineConversationEvent,
  RoutineRunConversationEvent,
  SkillConversationEvent,
  SystemNoticeKind,
} from "@openbot/contracts/ipc";
import type { AgentActivitySource } from "@openbot/contracts/owner-conversation";
import type { ConversationUiBlock } from "@openbot/contracts/ui-blocks";

/**
 * `error` is a message the renderer wrote itself, not one the provider sent: an action of the
 * user failed, and `status` names which one.
 */
export type MessageKind =
  | "text"
  | "thinking"
  | "exchange"
  | "question"
  | "action-marker"
  | "plan"
  | "subagents"
  | "memory-changes"
  | "agent-turns"
  | "error";

/**
 * A burst of the agent's own activity in its chat (`backgroundTurns`: turns that a Motion event, a
 * teammate, a note from Atelier or a routine run started), drawn as one "Agent activity" row. The row
 * opens to show the rows of those turns under it. The stored messages stay unchanged.
 */
export interface AgentTurnsFold {
  /** The key of the open state: the id of the first message in the row. */
  key: string;
  /** What woke the agent in the row, in the order it came: teammates, Motion, Atelier, mail, routines. */
  sources: AgentActivitySource[];
  /** The ids of the messages in the row, so a search or a focus request finds the row. */
  messageIds: string[];
  /** The number of updates in the row: one for each wake. */
  count: number;
  /** The time of the newest message in the row. */
  timestamp: string | undefined;
  /** The time of the first message in the row, where the row sorts. */
  startTimestamp?: string | undefined;
  /** A turn of the row still runs. */
  working: boolean;
  expanded: boolean;
}

/** The plan of one turn. `stopped` is true when the turn was stopped or failed before it ended. */
export interface AgentMessagePlan extends ConversationPlan {
  stopped: boolean;
}

export type ChatActionMarkerStatus =
  | "queued"
  | "in-progress"
  | "needs-attention"
  | "completed"
  | "partial"
  | "failed"
  | "interrupted"
  | "cancelled"
  | "unavailable";

export type AgentDeliveryMarkerStatus = Exclude<ChatActionMarkerStatus, "needs-attention">;

export interface RoutineRunMarkerTransition {
  status: "queued" | RoutineRunConversationEvent["status"];
  timestamp: string;
}

export interface AgentMessageMarkerModel {
  kind: "agent-message";
  direction: "incoming" | "outgoing";
  sourceAgentId: string;
  targetDeliveries: Array<{ agentId: string; status: QueueDeliveryStatus }>;
  status: AgentDeliveryMarkerStatus;
  timestamp: string;
  messageId: string;
  replyToMessageId: string | null;
  /** The sender asked for no answer, so the marker names it as information rather than a request. */
  expectsReply: boolean;
  /** Set when the chat has the text of the message: whether the text shows under the marker. */
  expanded?: boolean;
}

export interface RoutineRunMarkerModel {
  kind: "routine-run";
  sourceAgentId: string | null;
  routineId: string;
  runId: string;
  routineName: string;
  status: "queued" | RoutineRunConversationEvent["status"];
  timestamp: string;
  previousTransitions?: RoutineRunMarkerTransition[];
  /** Set when the run has messages in the chat: whether they show under the run. */
  expanded?: boolean;
}

export type ChatActionMarkerModel =
  | { kind: "event-check"; name: string; checkId: string; timestamp: string }
  | (SkillConversationEvent & {
      kind: "skill-lifecycle";
      timestamp: string;
      /**
       * Set when the timeline joined several installs of one skill into this row: the agents it went
       * to, oldest first. `timestamp` is the time of the newest install.
       */
      agentIds?: string[];
    })
  | AgentMessageMarkerModel
  /**
   * Consecutive agent messages, oldest first, drawn as one row. Only the timeline joins them: each
   * stored message keeps its own marker. `timestamp` is the time of the newest message.
   */
  | {
      kind: "agent-message-group";
      messages: Array<{ id: string; marker: AgentMessageMarkerModel }>;
      timestamp: string;
    }
  | {
      kind: "routine-lifecycle";
      action: RoutineConversationEvent["action"];
      sourceAgentId: string | null;
      routineId: string;
      routineName: string;
      status: "completed";
      timestamp: string;
    }
  | RoutineRunMarkerModel
  /**
   * Consecutive completed runs of one routine, oldest first, drawn as one row. Only the timeline
   * joins them: each stored run keeps its own marker. `routineName` is the name of the newest run,
   * and `timestamp` is the time of the newest run.
   */
  | {
      kind: "routine-run-group";
      routineId: string;
      routineName: string;
      runs: Array<{ id: string; marker: RoutineRunMarkerModel }>;
      timestamp: string;
      /** Set when the timeline shows the runs as rows under the group: whether they show. */
      expanded?: boolean;
    }
  | {
      kind: "hosted-site";
      sourceAgentId: string | null;
      action: HostedSiteConversationEvent["action"];
      status: HostedSiteConversationEvent["status"];
      operationId: string;
      siteId: string | null;
      title: string;
      hostname: string | null;
      url: string | null;
      timestamp: string;
    }
  | (ChannelRoutingConversationEvent & { kind: "channel-routing"; timestamp: string })
  /** The agent suggested a Marketplace app. The chat shows a card to connect it. */
  | { kind: "marketplace-suggestion"; appId: string; timestamp: string }
  /** The agent saved an MCP server that needs a sign-in. The chat shows a card to sign in. */
  | { kind: "mcp-sign-in"; mcpServerId: string; timestamp: string }
  /** The user started a new chat: the agent does not see the messages above this marker. */
  | { kind: "context-reset"; timestamp: string }
  /**
   * OpenBot itself, not a person, sent the agent a note: after a restart cut off its turn, or from an
   * operator of the server. `agentId` is the agent of the chat.
   */
  | { kind: "system-notice"; notice: SystemNoticeKind; agentId: string | null; timestamp: string }
  /** The agent left its model for a usage limit, or went back to it. `text` is the host's note. */
  | { kind: "model-switch"; reason: ModelSwitchReason; text: string; timestamp: string }
  /** A member agent changed the channel at a person's request. `text` is the host's note. */
  | { kind: "channel-change"; text: string; timestamp: string }
  | { kind: "vault-change"; text: string; timestamp: string }
  | { kind: "plan-continuation"; text: string; stopped: boolean; timestamp: string }
  | {
      kind: "unavailable";
      label: string;
      timestamp: string;
    };

/**
 * The event check whose wake-up a message answers, drawn as a small chip on the top edge of its
 * bubble. `start` is the first agent message of the interaction and an `end` chip follows it, `end`
 * is the last one, and `only` is the single chip of an interaction. The projection computes it from
 * the ordered conversation; the stored marker message itself draws no row.
 */
export interface MessageEventCheckOrigin {
  name: string;
  checkId: string;
  timestamp: string;
  position: "start" | "end" | "only";
}

export interface MessageCitation {
  number: number;
  label: string;
  url: string;
  host?: string;
}

export interface MessageReactionSummary {
  emojis: MessageReaction[];
  overflowCount?: number;
}

export interface AgentMessage {
  id: string;
  turnId?: string | undefined;
  author: "you" | "agent";
  body: string;
  time: string;
  createdAt?: string;
  streaming?: boolean;
  animate?: boolean | undefined;
  itemType?: string | undefined;
  kind?: MessageKind;
  status?: string | undefined;
  senderAgentId?: string | undefined;
  /** The person who wrote a `you` message. Absent on the reader's own older messages. */
  senderMember?: ConversationMessageSender | undefined;
  replyToMessageId?: string | null | undefined;
  /**
   * The person cancelled this message while it waited in the queue, so the agent never read it. The
   * chat keeps it, marked, as the record of what was said.
   */
  cancelled?: true | undefined;
  attachments?: AttachmentSummary[] | undefined;
  /** The user's own recording of a spoken message. It stays on this computer; the agent gets the text. */
  voiceRecording?: AttachmentSummary | undefined;
  imageGeneration?: ImageGenerationInfo | undefined;
  questionPrompt?: ConversationQuestionPrompt | undefined;
  /** The interactive block an agent drew. A blocking block sits beside `questionPrompt`. */
  uiBlock?: ConversationUiBlock;
  citations?: MessageCitation[];
  exchange?: AgentExchangeSummary | undefined;
  reaction?: MessageReaction | null | undefined;
  reactions?: ConversationReaction[];
  reactionSummary?: MessageReactionSummary;
  routine?:
    | {
        routineId: string;
        runId: string;
        name: string;
        scheduledFor: string;
      }
    | undefined;
  actionMarker?: ChatActionMarkerModel | undefined;
  items?: string[];
  itemIds?: string[];
  /** When the host wrote each of `items`, to place them between a turn's progress lines. */
  itemCreatedAt?: string[];
  plan?: AgentMessagePlan | undefined;
  /** The subagents that the agent started in this turn, on a `subagents` message. */
  subagents?: ConversationSubagent[] | undefined;
  /**
   * The memory changes that the turn committed, on a `memory-changes` message. Absent from a host
   * that sends only the text, such as a Team API host.
   */
  memoryChanges?: ConversationMemoryChange[] | undefined;
  /**
   * The real times of the turn's steps, with its tokens and cost, on the one message of a finished
   * turn that holds them. Absent on an older turn and from a Team API host.
   */
  trace?: ConversationTurnTrace | undefined;
  /** A burst of the agent's own activity, on an `agent-turns` row. */
  agentTurns?: AgentTurnsFold | undefined;
  /**
   * The agent's own text of an answer that the host condensed; `body` is the short text. Absent on
   * every other message.
   */
  condensedOriginal?: string | undefined;
}

export interface AgentProfile {
  id: string;
  name: string;
  title: string;
  description: string;
  notifications: boolean;
  provider: AgentProviderRef;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  /** The provider account after the first. Absent for the provider's own sign-in. */
  providerAccountId?: string | undefined;
  /** Absent for an agent on a remote host, which does not share it; the host then decides. */
  access?: AgentAccess | undefined;
  /** Absent means on. Absent for an agent on a remote host too, which does not share it. */
  computerUse?: boolean | undefined;
  /** Absent means off. Absent for an agent on a remote host too, which does not share it. */
  allowAutomation?: boolean | undefined;
  /** Absent means off. Absent for an agent on a remote host too, which does not share it. */
  allowNewChat?: boolean | undefined;
  /** Absent means off. Absent for an agent on a remote host too, which does not share it. */
  quickAcknowledgement?: boolean | undefined;
  /** Absent means off. Absent for an agent on a remote host too, which does not share it. */
  ownBrowserSession?: boolean | undefined;
  /** The named browser profile of the agent's tabs. Absent for the shared or the agent's own session. */
  browserProfileId?: string | undefined;
  /** Absent means off. Absent for an agent on a remote host too, which does not share it. */
  fastMode?: boolean | undefined;
  /** Absent means the app default. Absent for an agent on a remote host too, which does not share it. */
  busyMessageMode?: ClientAgentSummary["busyMessageMode"];
  /** A background teammate: the sidebar lists it in its own collapsed group. Absent means false. */
  background?: boolean | undefined;
  /** Absent means the default task limit. Absent for an agent on a remote host too, which runs no tasks. */
  taskLimit?: ClientAgentSummary["taskLimit"];
  /** Absent means ask before a switch at a usage limit. Absent for an agent on a remote host too. */
  backupModels?: ClientAgentSummary["backupModels"];
  /** Set while the agent works on a backup model for a usage limit: the model it goes back to. */
  usageLimitReturn?: ClientAgentSummary["usageLimitReturn"];
  /** Set while a turn or task still runs on the previous provider. The next turn uses this runtime. */
  pendingRuntime?: ClientAgentSummary["pendingRuntime"];
  /** The manager in the org chart: an agent id, or null for the top level. Absent: the creator. */
  reportsToAgentId?: string | null | undefined;
  /** The agent that created this one, which it reports to when it names no manager. */
  createdBy?: { agentId: string } | undefined;
  /** The agent's own face family. Absent: the workspace default. */
  faceStyle?: AgentFaceStyle | undefined;
  /** A re-rolled face. Absent: the face of `avatarSeed`. */
  faceSeed?: string | undefined;
  /** The agent's own skin tone. Absent: the workspace default. */
  faceSkin?: AgentFaceSkin | undefined;
  /** `auto`: each turn takes the model its work needs. Absent: a fixed model. */
  modelPolicy?: "auto" | undefined;
  /** The agent's role for the playbooks. Absent: its name and title count. */
  playbookRole?: string | undefined;
  /** When the agent went to sleep. Absent: it is awake. */
  sleepingSince?: string | undefined;
  threadId: string | null;
  /** The agent's working directory. Absent for profiles built before it was tracked. */
  workspacePath?: string;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatarUrl: string | null;
  marketplaceSource?: NonNullable<ClientAgentSummary["marketplaceSource"]>;
  updatedAt?: string | null;
  time: string;
  preview: string;
}

/** The agent fields that the composer, the queue, rich text and the browser dock read. */
export type ComposerAgent = Pick<
  AgentProfile,
  "id" | "name" | "title" | "description" | "avatarSeed" | "avatarHue" | "avatarUrl"
> &
  Partial<Pick<AgentProfile, "background">>;

/** The skill fields that the composer, the queue and rich text read. */
export type ComposerSkill = Pick<
  InstalledSkill,
  "skillId" | "slug" | "name" | "state" | "enabled" | "origin" | "description"
>;

/** The MCP server fields that the composer reads. It never reads the environment or the headers. */
export type ComposerMcpServer = Pick<
  McpServerConfig,
  "id" | "name" | "enabled" | "transport" | "command" | "args" | "url"
>;
