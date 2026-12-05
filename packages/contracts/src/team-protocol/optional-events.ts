import { type AgentAccessEvent, agentAccessEvent } from "./agent-access-v1";
import { type AgentHiddenEvent, agentHiddenEvent } from "./agent-hidden-v1";
import { type AgentRosterEvent, agentRosterEvent, decodeAgentRoster } from "./agent-roster-v1";
import { type AgentSessionSettingsEvent, agentSessionSettingsEvent } from "./agent-session-settings-v1";
import { type AgentTasksEvent, agentTasksEvent } from "./agent-tasks-v1";
import { type AttentionItemsEvent, attentionItemsEvent } from "./attention-items-v1";
import { type BrowserPageStateEvent, browserPageStateEvent } from "./browser-page-state-v1";
import { type BrowserUserControlEvent, browserUserControlEvent } from "./browser-user-control-v1";
// Events that optional capabilities add outside the frozen base event vocabularies. The base event
// adapters reject them, so each transport asks here first and sends or decodes them as they are.
import { type ChannelEvent, channelEvent } from "./channels-v1";
import { type ClientBrowserCommandEvent, clientBrowserCommandEvent } from "./client-browser-v1";
import { type DashboardEvent, dashboardEvent } from "./dashboard-v1";
import {
  type EmailEvent,
  type EmailSyncEvent,
  type EmailTemplatesEvent,
  emailEvent,
  emailSyncEvent,
  emailTemplatesEvent,
} from "./email-v1";
import { type HostRestartEvent, hostRestartEvent } from "./host-update-v1";
import { type InputEscalationsEvent, inputEscalationsEvent } from "./input-escalations-v1";
import { type LiveVoiceEvent, liveVoiceEvent } from "./live-voice-v1";
import { type MachineAlertEvent, machineAlertEvent } from "./machine-resources-v1";
import { type NotificationRulesEvent, notificationRulesEvent } from "./notification-rules-v1";
import { type ProviderAccountsEvent, providerAccountsEvent } from "./provider-accounts-events-v1";
import { type QuietTurnCompletedEvent, quietTurnEvent } from "./quiet-turn-v1";
import { type RemoteChatContentEvent, remoteChatContentEvent } from "./remote-chat-content-v1";
import { type RoutineFlowsEvent, routineFlowsEvent } from "./routine-flows-v1";
import { type SkillsEvent, skillsEvent } from "./skills-events-v1";
import { type WorkflowsEvent, workflowsEvent } from "./workflows-v1";
import { type WorkspaceFleetChangedEvent, workspaceFleetEvent } from "./workspace-fleet-v1";
import { type WorkspaceReadStateChangedEvent, workspaceReadStateEvent } from "./workspace-read-state-v1";
import { type WorkspaceSavedChangedEvent, workspaceSavedEvent } from "./workspace-saved-v1";
import { type WorkspaceSidebarChangedEvent, workspaceSidebarEvent } from "./workspace-sidebar-v1";
import { type WorkspaceSpacesChangedEvent, workspaceSpacesEvent } from "./workspace-spaces-v1";
import { type WorkspaceChannelEvent, workspaceChannelEvent } from "./workspace-v1";

export type OptionalTeamEvent =
  | AgentAccessEvent
  | AttentionItemsEvent
  | AgentHiddenEvent
  | AgentRosterEvent
  | AgentSessionSettingsEvent
  | BrowserPageStateEvent
  | BrowserUserControlEvent
  | AgentTasksEvent
  | ChannelEvent
  | ClientBrowserCommandEvent
  | DashboardEvent
  | EmailEvent
  | EmailSyncEvent
  | EmailTemplatesEvent
  | HostRestartEvent
  | InputEscalationsEvent
  | LiveVoiceEvent
  | MachineAlertEvent
  | NotificationRulesEvent
  | ProviderAccountsEvent
  | SkillsEvent
  | QuietTurnCompletedEvent
  | RemoteChatContentEvent
  | RoutineFlowsEvent
  | WorkflowsEvent
  | WorkspaceChannelEvent
  | WorkspaceFleetChangedEvent
  | WorkspaceReadStateChangedEvent
  | WorkspaceSavedChangedEvent
  | WorkspaceSidebarChangedEvent
  | WorkspaceSpacesChangedEvent;

/** The optional event in `value`, or null for any other event. A malformed optional event throws. */
export function optionalTeamEvent(value: unknown): OptionalTeamEvent | null {
  return (
    agentAccessEvent(value) ??
    attentionItemsEvent(value) ??
    agentHiddenEvent(value) ??
    agentRosterEvent(value) ??
    agentSessionSettingsEvent(value) ??
    browserPageStateEvent(value) ??
    browserUserControlEvent(value) ??
    agentTasksEvent(value) ??
    channelEvent(value) ??
    clientBrowserCommandEvent(value) ??
    dashboardEvent(value) ??
    emailEvent(value) ??
    emailSyncEvent(value) ??
    emailTemplatesEvent(value) ??
    hostRestartEvent(value) ??
    inputEscalationsEvent(value) ??
    liveVoiceEvent(value) ??
    machineAlertEvent(value) ??
    notificationRulesEvent(value) ??
    providerAccountsEvent(value) ??
    skillsEvent(value) ??
    quietTurnEvent(value) ??
    remoteChatContentEvent(value) ??
    routineFlowsEvent(value) ??
    workflowsEvent(value) ??
    workspaceChannelEvent(value) ??
    workspaceFleetEvent(value) ??
    workspaceReadStateEvent(value) ??
    workspaceSavedEvent(value) ??
    workspaceSidebarEvent(value) ??
    workspaceSpacesEvent(value)
  );
}

/**
 * `optionalTeamEvent` for a client's event stream: a malformed optional event, such as a value of a
 * newer host, is `"malformed"`. The client acknowledges and skips it, and keeps the stream. Ending
 * the stream would not help: the host sends an unacknowledged event again after the reconnect.
 */
export function readOptionalTeamEvent(value: unknown): OptionalTeamEvent | "malformed" | null {
  try {
    return optionalTeamEvent(value);
  } catch {
    return "malformed";
  }
}

/** The `type` of an event payload for a log: a short name, never its content. */
export function teamEventTypeName(value: unknown): string {
  const type = typeof value === "object" && value !== null && "type" in value ? value.type : undefined;
  return typeof type === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(type) ? type : "unknown";
}

/** Translate the optional wire event at each native transport boundary. */
export function optionalTeamEventToCurrent(event: OptionalTeamEvent) {
  if (event.type === "agent-roster-changed")
    return { type: "agents-changed" as const, agents: decodeAgentRoster(event.agents) };
  return event.type === "quiet-turn-completed"
    ? { ...event, type: "turn-completed" as const, quiet: true as const }
    : event;
}
