import { decodeTeamProtocolSupportProviderAware } from "./provider-aware-codec";

/**
 * Frozen optional capability-lists-v1 contract: capability lists longer than 128 entries.
 *
 * Protocols 7 and 8 bound every capability list at 128 entries. A released client refuses a
 * `GET /v1/compatibility` body that lists more, and a released host ignores an
 * `OpenBot-Capabilities` header, or refuses a WebRTC `http.request` payload, that lists more.
 *
 * A peer that lists this capability accepts lists of up to `WIDE_CAPABILITY_LIMIT` entries, and a
 * header of up to `WIDE_CAPABILITY_HEADER_LIMIT` characters. Each side widens only for the other:
 *
 * - The host sends its whole list only to a client whose request lists this capability. Every other
 *   client gets only the `CLASSIC_CAPABILITIES` the host has, which a released client reads.
 * - A client sends its whole list only to a host that lists this capability. Every other host is a
 *   release from before it, so the client sends it only the `CLASSIC_CAPABILITIES`; such a host
 *   knows no other one.
 *
 * Both sides keep the classic bound while they do not know the other's list, so the first request
 * stays readable by every released peer.
 */
export const CAPABILITY_LISTS_CAPABILITY = "capability-lists-v1";

export const CLASSIC_CAPABILITY_LIMIT = 128;
export const WIDE_CAPABILITY_LIMIT = 256;
export const CLASSIC_CAPABILITY_HEADER_LIMIT = 4_096;
/** Under the 8 KB header line of a default nginx. Names average 19 characters: 256 of them are about 5 KB. */
export const WIDE_CAPABILITY_HEADER_LIMIT = 8_192;

/** Every capability a peer released before `capability-lists-v1` can know. Never add to it. */
export const CLASSIC_CAPABILITIES: ReadonlySet<string> = new Set([
  "browser-secret-handoff",
  "agent-runtime-snapshots",
  "browser-control",
  "conversation-pagination",
  "direct-messages",
  "hosted-site-event-markers",
  "remote-desktop",
  "routine-event-markers",
  "routine-run-event-markers",
  "sidebar-layout",
  "agent-duplication",
  "opencode",
  "local-providers",
  "local-providers-v2",
  "local-providers-v3",
  "open-providers-v1",
  "remote-desktop-setup",
  "queue-edit-v1",
  "browser-navigation",
  "browser-view",
  "browser-view-frame-point",
  "browser-view-cursor",
  "browser-view-clipboard",
  "browser-view-viewport",
  "browser-view-context-menu",
  "agent-profile-generation",
  "agent-analytics",
  "host-analytics",
  "installed-skills",
  "agent-activity",
  "conversation-unread",
  "model-scoped-usage",
  "agent-create-model",
  "eml-attachments",
  "media-attachments",
  "zip-attachments",
  "channel-chats-v1",
  "channel-delete-v1",
  "mcp-servers-v1",
  "storage-v1",
  "event-checks-v1",
  "fork-host-v1",
  "agent-admin-v1",
  "agent-memories-v1",
  "agent-session-settings-v1",
  "acp-registry-v1",
  "skills-admin-v1",
  "skills-events-v1",
  "shared-tables-v1",
  "agent-install-v1",
  "providers-v1",
  "providers-v2",
  "providers-v3",
  "providers-v4",
  "providers-v5",
  "providers-v8",
  "host-admin-v1",
  "agent-update-v1",
  "member-leave-v1",
  "context-reset-v1",
  "events-v1",
  "host-update-v1",
  "host-release-v1",
  "quiet-turn-v1",
  "host-member-update-v1",
  "agent-import-v1",
  "instance-transfer-v1",
  "agent-publish-v1",
  "live-activity-push-v1",
  "hosted-sites-v1",
  "message-client-id-v1",
  "workspace-directory-v1",
  "agent-host-settings-v1",
  "mcp-sign-in-v1",
  "provider-host-sign-in-v1",
  "mcp-sign-in-app-v1",
  "sign-in-relay-v1",
  "connectors-v1",
  "conversation-file-search-v1",
  "routine-flows-v1",
  "history-extent-v1",
  "push-notifications-v1",
  "push-notifications-android-v1",
  "provider-accounts-v1",
  "onepassword-connector-v1",
  "host-timezone-v1",
  "routine-recovery-v1",
  "focus-use-v1",
  "agent-hidden-v1",
  "queue-window-v1",
  "ui-blocks-v1",
  "agent-tasks-v1",
  "browser-user-control",
  "browser-page-state",
  "browser-sign-in",
  "agent-memory-limit-v1",
  "discord-access-v1",
  "side-question-v1",
  "subagents-v1",
  "agent-access-v1",
  "prompt-multi-select-v1",
  "channel-attention-v1",
  "agent-backup-models-v1",
  "routine-results-v1",
  "webhook-tests-v1",
  "provider-usage-reset-v1",
  "bitwarden-connector-v1",
  "agent-task-limit-v1",
  "browser-profiles-v1",
  "provider-account-relay-v1",
  "storage-disk-v1",
  "prompt-cache-ttl-v1",
  "claude-context-v1",
  "claude-api-key-v1",
  "workflows-v1",
  "host-turn-limits-v1",
  "provider-account-pool-v1",
  "provider-environment-v1",
  "workspace-typing-states-v1",
  "google-flow-connector-v1",
  CAPABILITY_LISTS_CAPABILITY,
]);

export function hasWideCapabilityLists(capabilities: Iterable<string> | null | undefined): boolean {
  if (!capabilities) return false;
  for (const capability of capabilities) if (capability === CAPABILITY_LISTS_CAPABILITY) return true;
  return false;
}

/** The longest capability list a peer that sent `capabilities` accepts. */
export function capabilityListLimit(
  capabilities: Iterable<string>,
): typeof WIDE_CAPABILITY_LIMIT | typeof CLASSIC_CAPABILITY_LIMIT {
  return hasWideCapabilityLists(capabilities) ? WIDE_CAPABILITY_LIMIT : CLASSIC_CAPABILITY_LIMIT;
}

/** `capabilities` cut for a peer: whole when the peer lists `capability-lists-v1`, else only the classic ones. */
export function capabilitiesForPeer<Capability extends string>(
  capabilities: readonly Capability[],
  peer: Iterable<string> | null | undefined,
): Capability[] {
  if (hasWideCapabilityLists(peer)) return [...capabilities];
  return capabilities.filter((capability) => CLASSIC_CAPABILITIES.has(capability));
}

/** Decodes a host's `GET /v1/compatibility` body, up to the wide limit. */
export const decodeTeamProtocolSupportWide = (value: unknown) =>
  decodeTeamProtocolSupportProviderAware(value, WIDE_CAPABILITY_LIMIT);
