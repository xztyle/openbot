// `isAgentEvent` is the one guard that reaches across every domain in this package: an agent event
// is a union over the payloads the other modules own. It imports their guards rather than restating
// their rules, which is what lets each guard live beside the type it validates.

import { type AgentProviderId, isAgentProvider } from "./agent-providers";
import { INPUT_LIMITS } from "./input-limits";
import { type AgentRuntimeSnapshot, isAgentRuntimeSnapshot } from "./ipc-agent-runtime";
import type { AccountUsage, AgentStatus } from "./ipc-agent-status";
import { type AgentTasksSnapshot, isAgentTasksSnapshot } from "./ipc-agent-tasks";
import { type AgentWaitsSnapshot, isAgentWaitsSnapshot } from "./ipc-agent-waits";
import { type ClientAgentSummary, isClientAgentSummary } from "./ipc-agents";
import {
  type AgentApproval,
  type BrowserTakeoverRequest,
  isAgentApproval,
  isBrowserTakeoverRequest,
} from "./ipc-approvals";
import { type AgentAttentionItem, isAgentAttentionItemList } from "./ipc-attention-items";
import { isIdentifier } from "./ipc-bounded-values";
import type { BrowserControlState, BrowserTab } from "./ipc-browser";
import {
  type ChannelMessage,
  type ChannelTypingEntry,
  isChannelMessage,
  isChannelTypingList,
} from "./ipc-chat-channels";
import { type AgentPromptQuestion, isAgentPromptQuestion, isConversationMessage } from "./ipc-conversation-messages";
import {
  type ConversationPage,
  type ConversationSnapshot,
  isConversationReadState,
  isConversationSnapshot,
} from "./ipc-conversations";
import { type EmailSyncStatus, isEmailSyncStatusList } from "./ipc-email";
import { type HiddenAgent, isHiddenAgentsSnapshot } from "./ipc-hidden-agents";
import { type AgentInputEscalation, isAgentInputEscalationList } from "./ipc-input-escalations";
import { isNotificationRules, type NotificationRules } from "./ipc-notification-rules";
import { isQueueSnapshot, type QueueSnapshot } from "./ipc-queue";
import { isSidebarLayoutSnapshot, type SidebarLayoutSnapshot } from "./ipc-sidebar-layout";
import { isWorkspaceFleetChange } from "./ipc-workspace-fleet";
import { isBoolean, isDynamicRecord, isNumber, isString } from "./runtime-values";
import { isProviderAccountsReload, type ProviderAccountsReload } from "./team-protocol/provider-accounts-events-v1";

export type AgentTurnOrigin = "user" | "routine" | "agent" | "unknown";

function isAgentTurnOrigin(value: unknown): value is AgentTurnOrigin {
  return value === "user" || value === "routine" || value === "agent" || value === "unknown";
}

export type AgentEvent =
  | { type: "channels-changed"; channelId: string; revision: number }
  /**
   * A message of a channel was added or changed (text, reactions, thread summary, edit, delete), so a
   * client can show it without reading the page again. `revision` is the channel revision after it.
   */
  | { type: "channel-message"; channelId: string; message: ChannelMessage; revision: number }
  /** A message left the channel transcript, as a deleted message with no replies does. */
  | { type: "channel-message-removed"; channelId: string; messageId: string; revision: number }
  /**
   * Who types, thinks or works in a channel now: the whole list, which replaces the last one. People
   * type; the answer gate considers agents (`thinking`); agents run tasks (`working`).
   */
  | { type: "channel-typing"; channelId: string; typing: ChannelTypingEntry[] }
  /**
   * What an agent does changed: a turn started, ended, took a step or waits for a person, or the
   * queue changed. At most one each `WORKSPACE_FLEET_EVENT_INTERVAL_MS`. A fleet view reads
   * `workspaceFleet` again.
   */
  | { type: "workspace-fleet-changed"; revision: number }
  /**
   * A member's own sidebar order and mutes changed on the host. `memberId` stays on the host: a
   * client receives the event only for its own member, without it, and reads the sidebar again.
   */
  | { type: "workspace-sidebar-changed"; memberId?: string }
  /**
   * A member's read position or follows changed in a channel, or in one thread of it
   * (`threadRootId`). `memberId` stays on the host, as for the sidebar: a client receives the event
   * only for its own member, without it, and reads the thread states or the activity again.
   */
  | { type: "workspace-read-state-changed"; memberId?: string; channelId: string; threadRootId?: string }
  /** A member's saved items changed. `memberId` stays on the host, as for the sidebar. */
  | { type: "workspace-saved-changed"; memberId?: string }
  /** The spaces, or the space of an agent or a channel, changed. A client reads `workspaceSpaces` again. */
  | { type: "workspace-spaces-changed" }
  | { type: "status"; status: AgentStatus }
  | { type: "usage-changed"; usage: AccountUsage }
  | { type: "agents-changed"; agents: ClientAgentSummary[] }
  | { type: "provider-accounts-changed"; parts: ProviderAccountsReload }
  | { type: "dashboard-changed"; cards: number }
  | { type: "memories-changed"; agentId: string }
  | { type: "routines-changed"; agentId: string }
  | { type: "skills-changed"; agentId: string }
  /** The routine canvas of this agent changed, so the views showing it read it again. */
  | { type: "routine-flows-changed"; agentId: string }
  /** A workflow of this server changed: its graph, its title, a run or a step. Views showing it read it again. */
  | { type: "workflows-changed"; workflowId: string }
  | { type: "email-changed" }
  | { type: "email-templates-changed" }
  | { type: "email-sync-changed"; accounts: EmailSyncStatus[] }
  | { type: "agent-session-settings-changed"; agentId: string }
  | { type: "channel-memories-changed"; channelId: string }
  | { type: "channel-routines-changed"; channelId: string }
  | { type: "sidebar-layout-changed"; layout: SidebarLayoutSnapshot }
  /** The whole hidden list, in the `agent-hidden-v1` wire shape, so the Team API sends it as it is. */
  | { type: "hidden-agents-changed"; agents: HiddenAgent[] }
  | { type: "notification-rules-changed"; rules: NotificationRules }
  /** The roles changed. A client reads `/v1/agent-access` again for its own levels. */
  | { type: "agent-access-changed"; revision: number }
  | { type: "conversation"; snapshot: ConversationSnapshot }
  | { type: "conversation-invalidated"; agentId: string; revision: number }
  | { type: "conversation-page"; page: ConversationPage }
  | {
      type: "conversation-delta";
      agentId: string;
      threadId: string;
      turnId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    }
  | { type: "queue-invalidated"; agentId: string }
  | { type: "queue-changed"; snapshot: QueueSnapshot }
  /** Local only: the Team API has no wait events, so a remote server never sends one. */
  | { type: "waits-changed"; snapshot: AgentWaitsSnapshot }
  /** The Team API sends the three task events below only to a peer with `agent-tasks-v1`, in this shape. */
  | { type: "agent-tasks-changed"; snapshot: AgentTasksSnapshot }
  /** The conversation of one task. Its turns never reach the agent's own chat events. */
  | { type: "agent-task-conversation"; taskId: string; snapshot: ConversationSnapshot }
  | {
      type: "agent-task-conversation-delta";
      taskId: string;
      agentId: string;
      threadId: string;
      turnId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    }
  | { type: "turn-progress"; agentId: string; threadId: string; turnId: string; detail: string }
  | { type: "turn-started"; agentId: string; threadId: string; turnId: string; origin?: AgentTurnOrigin }
  | {
      type: "turn-completed";
      agentId: string;
      threadId: string;
      turnId: string;
      status: string;
      origin?: AgentTurnOrigin;
      /**
       * A routine run that had nothing to report and posted no message. It is not news, so it shows
       * no notification. The Team API carries it through the optional `quiet-turn-v1` capability.
       * Peers without that capability receive the released completion event.
       */
      quiet?: true;
      /**
       * The agent still has queued work or waits for a teammate's reply, so it is not idle yet and a
       * "Finished" notification waits for the turn after which it is. The Team API carries it on
       * protocol 6 beside the frozen projection, like `quiet`.
       */
      moreWork?: true;
      /**
       * A turn of the agent's own activity (`backgroundTurns` in `owner-conversation.ts`): a Motion
       * event, a teammate's message, a note from Atelier or a routine run started it, no person wrote in
       * it, and the agent wrote nothing to the owner in it. The chat folds it and does not count it as
       * unread, so it shows no "Finished" or "Failed" notification. The turn in which an agent reports a
       * teammate's answer back to the person who asked is not one. The name stays for the wire: the
       * Team API carries it under `fork-host-v1`.
       */
      agentTalk?: true;
    }
  | {
      type: "prompt";
      requestId: string | number;
      agentId: string;
      threadId: string;
      turnId: string;
      questions: AgentPromptQuestion[];
    }
  | {
      type: "agent-input-resolved";
      kind: "prompt" | "approval";
      requestId: string | number;
      agentId: string;
    }
  | { type: "browser-takeover-requested"; request: BrowserTakeoverRequest }
  | { type: "browser-takeover-resolved"; requestId: string | number; agentId: string }
  /**
   * The whole list of requests that wait for the user in a turn that another agent asked for. The
   * chats of the agents in each chain show them. Sent before the request event, so a client knows
   * where the request belongs when it arrives.
   */
  | { type: "agent-input-escalations-changed"; escalations: AgentInputEscalation[] }
  /**
   * The whole list of requests of every agent that wait for the user, at each change. The runtime
   * snapshot holds only four of them.
   */
  | { type: "agent-attention-changed"; items: AgentAttentionItem[] }
  | { type: "approval"; approval: AgentApproval }
  | { type: "runtime-snapshot"; snapshot: AgentRuntimeSnapshot }
  | { type: "browser-changed"; tabs: BrowserTab[]; activeTabId: string | null }
  | { type: "browser-control-changed"; state: BrowserControlState }
  /** The whole list of tabs that a person controls, in the `browser-user-control` wire shape. */
  | { type: "browser-user-control-changed"; tabIds: string[] }
  /** The history state of every tab, in the `browser-page-state` wire shape. */
  | {
      type: "browser-page-state-changed";
      tabs: { tabId: string; canGoBack: boolean; canGoForward: boolean }[];
    }
  /**
   * `provider` and `model` name the run that failed, for the banner. Local only: the Team API event
   * projection drops them.
   */
  | { type: "error"; agentId?: string; code: string; message: string; provider?: AgentProviderId; model?: string }
  /**
   * A provider plan refused a turn, once per limit. The queues of its agents wait for the reset.
   * Local only: the released Team API event adapters do not carry it. `resetsAt` is in epoch seconds.
   */
  | {
      type: "usage-limit-reached";
      agentId: string;
      provider: AgentProviderId;
      resetsAt: number | null;
      agentCount: number;
    };

export function isAgentEvent(value: unknown): value is AgentEvent {
  if (!isDynamicRecord(value) || !isString(value.type)) return false;
  switch (value.type) {
    case "channels-changed":
      return (
        isIdentifier(value.channelId) &&
        typeof value.revision === "number" &&
        Number.isSafeInteger(value.revision) &&
        value.revision >= 0
      );
    case "channel-message":
      return (
        isIdentifier(value.channelId) &&
        isChannelMessage(value.message) &&
        value.message.channelId === value.channelId &&
        isNumber(value.revision) &&
        Number.isSafeInteger(value.revision) &&
        value.revision >= 0
      );
    case "channel-message-removed":
      return (
        isIdentifier(value.channelId) &&
        isIdentifier(value.messageId) &&
        isNumber(value.revision) &&
        Number.isSafeInteger(value.revision) &&
        value.revision >= 0
      );
    case "channel-typing":
      return isIdentifier(value.channelId) && isChannelTypingList(value.typing);
    case "workspace-fleet-changed":
      return isWorkspaceFleetChange(value);
    case "workspace-sidebar-changed":
      return value.memberId === undefined || isIdentifier(value.memberId);
    case "workspace-saved-changed":
      return value.memberId === undefined || isIdentifier(value.memberId);
    case "workspace-read-state-changed":
      return (
        (value.memberId === undefined || isIdentifier(value.memberId)) &&
        isIdentifier(value.channelId) &&
        (value.threadRootId === undefined || isIdentifier(value.threadRootId))
      );
    case "workspace-spaces-changed":
      return true;
    case "provider-accounts-changed":
      return isProviderAccountsReload(value.parts);
    case "dashboard-changed":
      return isNumber(value.cards) && Number.isSafeInteger(value.cards) && value.cards >= 0;
    case "status":
      return isDynamicRecord(value.status);
    case "usage-changed":
      return isDynamicRecord(value.usage);
    case "agents-changed":
      return (
        Array.isArray(value.agents) &&
        value.agents.length <= INPUT_LIMITS.agents &&
        value.agents.every(isClientAgentSummary)
      );
    case "memories-changed":
      return isString(value.agentId) && value.agentId.length > 0 && value.agentId.length <= INPUT_LIMITS.identifier;
    case "routines-changed":
      return isString(value.agentId) && value.agentId.length > 0 && value.agentId.length <= INPUT_LIMITS.identifier;
    case "agent-session-settings-changed":
    case "skills-changed":
    case "routine-flows-changed":
      return isIdentifier(value.agentId);
    case "workflows-changed":
      return isIdentifier(value.workflowId);
    case "email-sync-changed":
      return isEmailSyncStatusList(value.accounts);
    case "email-changed":
    case "email-templates-changed":
      return true;
    case "channel-memories-changed":
    case "channel-routines-changed":
      return isIdentifier(value.channelId);
    case "sidebar-layout-changed":
      return isSidebarLayoutSnapshot(value.layout);
    case "hidden-agents-changed":
      return isHiddenAgentsSnapshot({ agents: value.agents });
    case "notification-rules-changed":
      return isNotificationRules(value.rules);
    case "agent-access-changed":
      return isNumber(value.revision) && Number.isSafeInteger(value.revision) && value.revision >= 0;
    case "conversation":
      return isConversationSnapshot(value.snapshot);
    case "conversation-invalidated":
      return (
        isIdentifier(value.agentId) &&
        isNumber(value.revision) &&
        Number.isInteger(value.revision) &&
        value.revision >= 0
      );
    case "conversation-page": {
      const page = value.page;
      if (!isDynamicRecord(page)) return false;
      const references = page.references;
      const pageInfo = page.pageInfo;
      const readState = page.readState;
      return (
        isConversationSnapshot(page) &&
        page.messages.length <= 100 &&
        isDynamicRecord(references) &&
        Object.values(references).every(isConversationMessage) &&
        isDynamicRecord(pageInfo) &&
        isBoolean(pageInfo.hasOlder) &&
        (pageInfo.olderCursor === null || isString(pageInfo.olderCursor)) &&
        (readState === undefined || isConversationReadState(readState))
      );
    }
    case "conversation-delta":
      return (
        isString(value.agentId) &&
        isString(value.threadId) &&
        isString(value.turnId) &&
        isString(value.messageId) &&
        isString(value.delta) &&
        isString(value.createdAt) &&
        isNumber(value.revision)
      );
    case "queue-invalidated":
      return isIdentifier(value.agentId);
    case "queue-changed":
      return isQueueSnapshot(value.snapshot);
    case "waits-changed":
      return isAgentWaitsSnapshot(value.snapshot);
    case "agent-tasks-changed":
      return isAgentTasksSnapshot(value.snapshot);
    case "agent-task-conversation":
      return isIdentifier(value.taskId) && isConversationSnapshot(value.snapshot);
    case "agent-task-conversation-delta":
      return (
        isIdentifier(value.taskId) &&
        isString(value.agentId) &&
        isString(value.threadId) &&
        isString(value.turnId) &&
        isString(value.messageId) &&
        isString(value.delta) &&
        isString(value.createdAt) &&
        isNumber(value.revision)
      );
    case "turn-progress":
      return (
        isIdentifier(value.agentId) &&
        isIdentifier(value.threadId) &&
        isIdentifier(value.turnId) &&
        isString(value.detail) &&
        value.detail.length > 0 &&
        value.detail.length <= INPUT_LIMITS.promptQuestion
      );
    case "turn-started":
    case "turn-completed":
      return (
        isString(value.agentId) &&
        isString(value.threadId) &&
        isString(value.turnId) &&
        (value.origin === undefined || isAgentTurnOrigin(value.origin)) &&
        (value.quiet === undefined || value.quiet === true) &&
        (value.moreWork === undefined || value.moreWork === true) &&
        (value.agentTalk === undefined || value.agentTalk === true)
      );
    case "prompt":
      return (
        (isString(value.requestId) || isNumber(value.requestId)) &&
        isString(value.agentId) &&
        isString(value.threadId) &&
        isString(value.turnId) &&
        Array.isArray(value.questions) &&
        value.questions.length <= INPUT_LIMITS.promptQuestions &&
        value.questions.every(isAgentPromptQuestion)
      );
    case "agent-input-resolved":
      return (
        (value.kind === "prompt" || value.kind === "approval") &&
        (isString(value.requestId) || isNumber(value.requestId)) &&
        isString(value.agentId)
      );
    case "browser-takeover-requested":
      return isBrowserTakeoverRequest(value.request);
    case "browser-takeover-resolved":
      return (isString(value.requestId) || isNumber(value.requestId)) && isString(value.agentId);
    case "approval":
      return isAgentApproval(value.approval);
    case "runtime-snapshot":
      return isAgentRuntimeSnapshot(value.snapshot);
    case "browser-changed":
      return Array.isArray(value.tabs) && (value.activeTabId === null || isString(value.activeTabId));
    case "browser-control-changed":
      return isDynamicRecord(value.state);
    case "browser-user-control-changed":
      return Array.isArray(value.tabIds) && value.tabIds.every(isString);
    case "agent-input-escalations-changed":
      return isAgentInputEscalationList(value.escalations);
    case "agent-attention-changed":
      return isAgentAttentionItemList(value.items);
    case "browser-page-state-changed":
      return (
        Array.isArray(value.tabs) &&
        value.tabs.every(
          (tab) =>
            isDynamicRecord(tab) && isString(tab.tabId) && isBoolean(tab.canGoBack) && isBoolean(tab.canGoForward),
        )
      );
    case "error":
      return (
        isString(value.code) &&
        isString(value.message) &&
        (value.provider === undefined || isAgentProvider(value.provider)) &&
        (value.model === undefined || isString(value.model))
      );
    case "usage-limit-reached":
      return (
        isIdentifier(value.agentId) &&
        isAgentProvider(value.provider) &&
        (value.resetsAt === null || (isNumber(value.resetsAt) && Number.isFinite(value.resetsAt))) &&
        isNumber(value.agentCount) &&
        Number.isSafeInteger(value.agentCount) &&
        value.agentCount >= 0
      );
    default:
      return false;
  }
}

export interface ScopedAgentEvent {
  serverId: string;
  event: AgentEvent;
  bufferedLive?: boolean;
}

export interface AgentIpcRequest<T = unknown> {
  serverId: string;
  payload: T;
}
