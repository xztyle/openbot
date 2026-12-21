import {
  createAgentTemplateShareUrl,
  OPENBOT_AGENT_TEMPLATE_PATH_PREFIX,
  parseAgentTemplateUrl,
} from "@openbot/contracts/agent-template-links";
import { parseInviteUrl, selfHostedApiOrigin } from "@openbot/contracts/invite-links";
import { parseMobileConnectUrl } from "@openbot/contracts/mobile-connect";
import { createPluginShareUrl, parsePluginUrl } from "@openbot/contracts/plugin-links";
import { parseWorkspaceDeepLink, type WorkspaceLocationTarget } from "@openbot/team-client/workspace-location";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { type Href, router } from "expo-router";
import {
  decodeDefaultServer,
  decodeServerOrder,
  defaultServerKey,
  serverOrderKey,
} from "@/features/workspace/model/server-order";
import type { MobileWorkspaceContextValue } from "@/features/workspace/model/workspace-types";
import {
  HOME_TAB_ROUTE,
  openAgentChat,
  openChannelChat,
  openChannelThread,
  pushGuarded,
} from "@/shared/lib/app-navigation";
import * as LockedKeychain from "@/shared/lib/locked-keychain";
import { mobileWorkspaceFrecencyStore } from "@/shared/lib/workspace-local-stores";

export type IncomingLink =
  | { kind: "invite"; url: string }
  | { kind: "pairing"; url: string }
  | { kind: "plugin"; url: string }
  | { kind: "template"; url: string; templateId: string }
  | { kind: "workspace"; target: WorkspaceLocationTarget; rawUrl: string }
  | { kind: "invalid" };

/** Normalizes `atelier://` links to the canonical `openbot://` scheme expected by contract parsers. */
function normalizeAppScheme(value: string): string {
  return /^atelier:\/\//iu.test(value) ? `openbot://${value.slice("atelier://".length)}` : value;
}

export function isWorkspaceIncomingLink(value: string): boolean {
  return parseWorkspaceDeepLink(normalizeAppScheme(value)) !== null;
}

function parseIncomingLink(value: string): IncomingLink {
  const normalized = normalizeAppScheme(value);
  // The other link kinds have separate parsers and cannot weaken invitation validation.
  if (isInviteLink(normalized)) return { kind: "invite", url: normalized };
  try {
    const templateId = parseAgentTemplateUrl(normalized);
    return { kind: "template", url: createAgentTemplateShareUrl(templateId), templateId };
  } catch {
    // Not an agent link.
  }
  try {
    const url = new URL(normalized);
    const pairing = parseMobileConnectUrl(normalized);
    if (pairing && url.username === "" && url.password === "" && url.port === "") {
      return { kind: "pairing", url: normalized };
    }
    return { kind: "plugin", url: createPluginShareUrl(parsePluginUrl(normalized)) };
  } catch {
    // Not a pairing or plugin URL; try workspace deep links next.
  }
  const workspaceTarget = parseWorkspaceDeepLink(normalized);
  if (workspaceTarget) return { kind: "workspace", target: workspaceTarget, rawUrl: value };
  return { kind: "invalid" };
}

/**
 * The session is not loaded when the system opens a link, so an `atelier://join` or `openbot://join`
 * link for any self-hosted account service counts as an invitation here. The add-server screen checks
 * it again with the service of the session, and refuses a link for another service.
 */
function isInviteLink(value: string): boolean {
  const normalized = normalizeAppScheme(value);
  try {
    parseInviteUrl(normalized);
    return true;
  } catch {
    // Not an invitation for our service.
  }
  try {
    const url = new URL(normalized);
    if (url.protocol !== "openbot:") return false;
    parseInviteUrl(normalized, { selfHostedApiOrigin: selfHostedApiOrigin(url.searchParams.get("api") ?? undefined) });
    return true;
  } catch {
    return false;
  }
}

// Bearer tokens never enter navigation params, persisted state, or analytics.
// The bounded memory store also keeps an invitation through the QR sign-in flow.
const requests = new Map<string, IncomingLink>();
let sequence = 0;
function incomingLinkKey(link: Exclude<IncomingLink, { kind: "invalid" }>): string {
  return link.kind === "workspace" ? link.rawUrl : link.url;
}

export function rememberIncomingLink(link: IncomingLink): string {
  if (link.kind !== "invalid") {
    const key = incomingLinkKey(link);
    for (const [id, pending] of requests) {
      if (pending.kind === link.kind && incomingLinkKey(pending) === key) return id;
    }
  }
  const id = String(++sequence);
  requests.set(id, link);
  if (requests.size > 8) {
    const oldest = requests.keys().next().value;
    if (oldest) requests.delete(oldest);
  }
  return id;
}

export function readIncomingLink(id: string | undefined): IncomingLink {
  return (id && requests.get(id)) || { kind: "invalid" };
}

export function forgetIncomingLink(id: string | undefined): void {
  if (id) requests.delete(id);
}

/** The newest invitation, agent, or workspace link, which the screen opens again after sign-in. */
export function pendingSignInLinkId(): string | undefined {
  return [...requests]
    .reverse()
    .find(([, link]) => link.kind === "invite" || link.kind === "template" || link.kind === "workspace")?.[0];
}

/**
 * The bare address of the app in either of its schemes (`app.json` `scheme`). iOS opens the app with
 * the first one, `atelier://`, on a cold start; `openbot://` stays for released links.
 */
const APP_ROOT = /^(?:atelier|openbot):(?:\/\/\/?)?$/u;

export function redirectIncomingLink(path: string): string {
  if (APP_ROOT.test(path)) return "/";
  // Expo Go and ordinary internal routes retain Expo Router's normal behavior.
  if (/^exps?:\/\//u.test(path)) return path;
  if (path.startsWith("#ws=")) {
    return `/incoming-link?request=${rememberIncomingLink(parseIncomingLink(path))}`;
  }
  if (path.startsWith("/") && !path.startsWith("//")) {
    const isWorkspace = isWorkspaceIncomingLink(path);
    const url = new URL(path, "https://openbot.run");
    if (
      !isWorkspace &&
      url.pathname !== "/join" &&
      !url.pathname.startsWith("/plugins/") &&
      !url.pathname.startsWith(OPENBOT_AGENT_TEMPLATE_PATH_PREFIX)
    )
      return path;
    if (!isWorkspace) path = url.toString();
  }
  return `/incoming-link?request=${rememberIncomingLink(parseIncomingLink(path))}`;
}

export type PendingIncomingLinkAction =
  | { kind: "push"; href: Href }
  | { kind: "workspace"; target: WorkspaceLocationTarget };

type IncomingLinkOpener = (action: PendingIncomingLinkAction) => void;

let incomingLinkOpener: IncomingLinkOpener | null = null;
let pendingIncomingLinkAction: PendingIncomingLinkAction | null = null;
let warmStartTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Dismisses root `/incoming-link` to the chat tab and runs `action` inside the mounted `(app)` stack.
 * - Cold start (`(app)` not mounted yet): queues `action` until `(app)/_layout.tsx` registers its opener.
 * - Warm start (`(app)` already mounted): defers to the next tick after `dismissTo(HOME_TAB_ROUTE)`
 *   so the push never races dismissal or mounts a second `(app)` workspace on the root stack.
 */
export function openIncomingLinkInApp(action: PendingIncomingLinkAction): void {
  if (warmStartTimer !== null) {
    clearTimeout(warmStartTimer);
    warmStartTimer = null;
  }
  pendingIncomingLinkAction = null;
  if (incomingLinkOpener) {
    router.dismissTo(HOME_TAB_ROUTE);
    warmStartTimer = setTimeout(() => {
      warmStartTimer = null;
      if (incomingLinkOpener) {
        incomingLinkOpener(action);
      } else {
        pendingIncomingLinkAction = action;
      }
    }, 0);
    return;
  }
  pendingIncomingLinkAction = action;
  router.dismissTo(HOME_TAB_ROUTE);
}

/** Registers the mounted `(app)` stack handler for incoming links and drains any cold-start action. */
export function setIncomingLinkOpener(next: IncomingLinkOpener): () => void {
  incomingLinkOpener = next;
  const queued = pendingIncomingLinkAction;
  if (queued) {
    pendingIncomingLinkAction = null;
    next(queued);
  }
  return () => {
    if (incomingLinkOpener === next) incomingLinkOpener = null;
  };
}

/**
 * Live workspace reader registered by mounted `(app)` screens so root-level `/incoming-link`
 * can switch servers and spaces before navigating into the authenticated stack.
 */
const workspaceLinkBridges: Array<() => MobileWorkspaceContextValue> = [];

export function registerWorkspaceLinkBridge(reader: () => MobileWorkspaceContextValue): () => void {
  workspaceLinkBridges.push(reader);
  return () => {
    const index = workspaceLinkBridges.lastIndexOf(reader);
    if (index >= 0) workspaceLinkBridges.splice(index, 1);
  };
}

export function readWorkspaceLinkBridge(): MobileWorkspaceContextValue | null {
  const reader = workspaceLinkBridges.at(-1);
  return reader ? reader() : null;
}

/** Selects the target server and space in `workspace`, returning the resolved `serverId`. */
export function applyWorkspaceTargetContext(
  target: WorkspaceLocationTarget,
  workspace: MobileWorkspaceContextValue,
): string {
  const serverId =
    target.hostId && workspace.servers.some((server) => server.id === target.hostId)
      ? target.hostId
      : workspace.activeServer.id;
  if (target.hostId && serverId === target.hostId && serverId !== workspace.activeServer.id) {
    workspace.selectServer(serverId);
  }
  const spacesController = workspace.spacesStore.controller(serverId);
  let followed = false;
  if ((target.kind === "channel" || target.kind === "thread") && spacesController.knowsChannel(target.channelId)) {
    workspace.spacesStore.followConversation(serverId, { channelId: target.channelId });
    followed = true;
  } else if (target.kind === "agent" && spacesController.knowsAgent(target.agentId)) {
    workspace.spacesStore.followConversation(serverId, { agentId: target.agentId });
    followed = true;
  } else if (target.kind === "dm") {
    if (target.channelId && spacesController.knowsChannel(target.channelId)) {
      workspace.spacesStore.followConversation(serverId, { channelId: target.channelId });
      followed = true;
    } else if (target.agentId && spacesController.knowsAgent(target.agentId)) {
      workspace.spacesStore.followConversation(serverId, { agentId: target.agentId });
      followed = true;
    }
  }
  if (!followed && target.space) {
    const matched = spacesController.find(target.space);
    if (matched) workspace.spacesStore.selectSpace(serverId, matched.id);
  }
  if (target.kind === "agent") {
    workspace.sidebarStore.reopenDm(serverId, agentDmConversationId(target.agentId));
  } else if (target.kind === "dm") {
    if (target.channelId) workspace.sidebarStore.reopenDm(serverId, target.channelId);
    else if (target.agentId) workspace.sidebarStore.reopenDm(serverId, agentDmConversationId(target.agentId));
  }
  return serverId;
}

/** Resolves a best-effort `serverId` on cold start before `MobileWorkspaceProvider` has mounted. */
export function fallbackWorkspaceServerId(
  target: WorkspaceLocationTarget,
  session: { apiUrl: string; user: { id: string }; host?: { hostId: string } | null } | null,
): string | undefined {
  if (target.hostId) return target.hostId;
  if (!session) return undefined;
  try {
    const savedDefault = decodeDefaultServer(
      LockedKeychain.getItem(defaultServerKey(session.apiUrl, session.user.id)),
      session.host?.hostId,
    );
    if (savedDefault) return savedDefault;
  } catch {
    // Fall through to saved server order.
  }
  try {
    const order = decodeServerOrder(LockedKeychain.getItem(serverOrderKey(session.apiUrl, session.user.id)));
    if (order[0]) return order[0];
  } catch {
    // Fall through to paired host.
  }
  return session.host?.hostId ?? undefined;
}

function recordTargetFrecency(target: WorkspaceLocationTarget): void {
  if (target.kind === "channel" || target.kind === "thread") {
    mobileWorkspaceFrecencyStore.record(target.channelId);
  } else if (target.kind === "agent") {
    mobileWorkspaceFrecencyStore.record(agentDmConversationId(target.agentId));
  } else if (target.kind === "dm") {
    if (target.channelId) mobileWorkspaceFrecencyStore.record(target.channelId);
    else if (target.agentId) mobileWorkspaceFrecencyStore.record(agentDmConversationId(target.agentId));
  }
}

/**
 * Navigates to the native screen for a parsed `WorkspaceLocationTarget`.
 * - `"incoming"`: called from the mounted `(app)` opener after `/incoming-link` has dismissed to `HOME_TAB_ROUTE`.
 * - `"in-app"`: called from inside `(app)` (e.g. markdown links); pushes stack screens so Back returns to the chat.
 */
export function navigateToWorkspaceTarget(
  target: WorkspaceLocationTarget,
  serverId: string | undefined,
  mode: "incoming" | "in-app",
): void {
  recordTargetFrecency(target);

  const openTab = (href: Parameters<typeof router.navigate>[0]) => {
    router.navigate(href);
  };

  const openStack = (href: Parameters<typeof router.push>[0]) => {
    if (mode === "incoming") {
      router.push(href);
      return;
    }
    pushGuarded(href);
  };

  switch (target.kind) {
    case "channel":
      if (target.threadRootId) {
        if (mode === "in-app") {
          openChannelThread(target.channelId, target.threadRootId, serverId, {
            ...(target.messageId ? { messageId: target.messageId } : {}),
          });
          return;
        }
        openStack({
          pathname: "/(app)/channel-thread/[channelId]",
          params: {
            channelId: target.channelId,
            rootId: target.threadRootId,
            ...(serverId ? { serverId } : {}),
            ...(target.messageId ? { messageId: target.messageId } : {}),
          },
        });
      } else {
        if (mode === "in-app") {
          openChannelChat(target.channelId, serverId, {
            ...(target.messageId ? { messageId: target.messageId } : {}),
          });
          return;
        }
        openStack({
          pathname: "/(app)/channel/[channelId]",
          params: {
            channelId: target.channelId,
            ...(serverId ? { serverId } : {}),
            ...(target.messageId ? { messageId: target.messageId } : {}),
          },
        });
      }
      return;
    case "thread":
      if (mode === "in-app") {
        openChannelThread(target.channelId, target.threadRootId, serverId, {
          ...(target.messageId ? { messageId: target.messageId } : {}),
        });
        return;
      }
      openStack({
        pathname: "/(app)/channel-thread/[channelId]",
        params: {
          channelId: target.channelId,
          rootId: target.threadRootId,
          ...(serverId ? { serverId } : {}),
          ...(target.messageId ? { messageId: target.messageId } : {}),
        },
      });
      return;
    case "agent":
      if (mode === "in-app") {
        openAgentChat(target.agentId, { ...(target.messageId ? { messageId: target.messageId } : {}) });
        return;
      }
      openStack({
        pathname: "/(app)/chat/[agentId]",
        params: {
          agentId: target.agentId,
          ...(target.messageId ? { messageId: target.messageId } : {}),
        },
      });
      return;
    case "dm":
      if (target.channelId) {
        if (mode === "in-app") {
          openChannelChat(target.channelId, serverId, {
            ...(target.messageId ? { messageId: target.messageId } : {}),
          });
          return;
        }
        openStack({
          pathname: "/(app)/channel/[channelId]",
          params: {
            channelId: target.channelId,
            ...(serverId ? { serverId } : {}),
            ...(target.messageId ? { messageId: target.messageId } : {}),
          },
        });
      } else if (target.agentId) {
        if (mode === "in-app") {
          openAgentChat(target.agentId, { ...(target.messageId ? { messageId: target.messageId } : {}) });
          return;
        }
        openStack({
          pathname: "/(app)/chat/[agentId]",
          params: {
            agentId: target.agentId,
            ...(target.messageId ? { messageId: target.messageId } : {}),
          },
        });
      } else {
        openTab({ pathname: "/(app)/(tabs)/inbox", params: { section: "dms" } });
      }
      return;
    case "today":
      openTab("/(app)/(tabs)/today");
      return;
    case "inbox":
      openTab(
        target.view ? { pathname: "/(app)/(tabs)/inbox", params: { section: target.view } } : "/(app)/(tabs)/inbox",
      );
      return;
    case "search":
      openStack({
        pathname: "/(app)/workspace-search",
        params: {
          ...(serverId ? { serverId } : {}),
          ...(target.query ? { q: target.query } : {}),
        },
      });
      return;
    case "settings": {
      const serverParams = serverId ? { serverId } : undefined;
      if (target.scope === "server") {
        switch (target.section) {
          case "members":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/members", params: serverParams }
                : "/(app)/server-settings/members",
            );
            return;
          case "roles":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/roles", params: serverParams }
                : "/(app)/server-settings/roles",
            );
            return;
          case "workspace":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/workspace-settings", params: serverParams }
                : "/(app)/server-settings/workspace-settings",
            );
            return;
          case "mcp":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/mcp", params: serverParams }
                : "/(app)/server-settings/mcp",
            );
            return;
          case "storage":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/storage", params: serverParams }
                : "/(app)/server-settings/storage",
            );
            return;
          case "sites":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/sites", params: serverParams }
                : "/(app)/server-settings/sites",
            );
            return;
          case "providers":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/providers", params: serverParams }
                : "/(app)/server-settings/providers",
            );
            return;
          case "updates":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/updates", params: serverParams }
                : "/(app)/server-settings/updates",
            );
            return;
          case "backups":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/backups", params: serverParams }
                : "/(app)/server-settings/backups",
            );
            return;
          case "browser-profiles":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/browser-profiles", params: serverParams }
                : "/(app)/server-settings/browser-profiles",
            );
            return;
          case "connectors":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/connectors", params: serverParams }
                : "/(app)/server-settings/connectors",
            );
            return;
          case "mailboxes":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/mailboxes", params: serverParams }
                : "/(app)/server-settings/mailboxes",
            );
            return;
          case "billing":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/billing", params: serverParams }
                : "/(app)/server-settings/billing",
            );
            return;
          case "timezone":
            openStack(
              serverParams
                ? { pathname: "/(app)/server-settings/timezone", params: serverParams }
                : "/(app)/server-settings/timezone",
            );
            return;
          case "routines":
            openStack(
              serverParams ? { pathname: "/(app)/server-routines", params: serverParams } : "/(app)/server-routines",
            );
            return;
          case "vault":
          case "secrets":
            openStack(
              serverParams ? { pathname: "/(app)/business/secrets", params: serverParams } : "/(app)/business/secrets",
            );
            return;
          default:
            openStack(
              serverParams ? { pathname: "/(app)/server-settings", params: serverParams } : "/(app)/server-settings",
            );
            return;
        }
      }
      switch (target.section) {
        case "profile":
          openStack("/(app)/settings/profile");
          return;
        case "appearance":
          openStack("/(app)/settings/appearance");
          return;
        case "notifications":
          openStack("/(app)/settings/notifications");
          return;
        case "privacy":
          openStack("/(app)/settings/privacy");
          return;
        case "language":
          openStack("/(app)/settings/language");
          return;
        case "animations":
          openStack("/(app)/settings/animations");
          return;
        case "haptics":
          openStack("/(app)/settings/haptics");
          return;
        case "app-lock":
          openStack("/(app)/settings/app-lock");
          return;
        case "sessions":
          openStack("/(app)/settings/sessions");
          return;
        case "about":
          openStack("/(app)/settings/about");
          return;
        case "support":
          openStack("/(app)/settings/support");
          return;
        case "hidden-chats":
          openStack("/(app)/settings/hidden-chats");
          return;
        default:
          openStack("/(app)/settings");
          return;
      }
    }
    case "space":
      openTab("/(app)/(tabs)/chat");
      return;
    case "more": {
      const params = serverId ? { serverId } : undefined;
      if (target.page === "usage") {
        openStack(params ? { pathname: "/(app)/server-usage", params } : "/(app)/server-usage");
        return;
      }
      if (target.page === "schedule") {
        openStack(params ? { pathname: "/(app)/server-routines", params } : "/(app)/server-routines");
        return;
      }
      if (target.page === "tasks") {
        openStack(params ? { pathname: "/(app)/server-tasks", params } : "/(app)/server-tasks");
        return;
      }
      switch (target.view) {
        case "money":
        case "insights":
          openStack(params ? { pathname: "/(app)/business/money", params } : "/(app)/business/money");
          return;
        case "loops":
          openStack(params ? { pathname: "/(app)/business/loops", params } : "/(app)/business/loops");
          return;
        case "fleet":
          openStack(params ? { pathname: "/(app)/business/fleet", params } : "/(app)/business/fleet");
          return;
        case "org":
          openStack(params ? { pathname: "/(app)/business/org", params } : "/(app)/business/org");
          return;
        case "reviews":
          openStack(params ? { pathname: "/(app)/business/reviews", params } : "/(app)/business/reviews");
          return;
        case "knowledge":
          openStack(params ? { pathname: "/(app)/business/knowledge", params } : "/(app)/business/knowledge");
          return;
        case "artifacts":
          openStack(params ? { pathname: "/(app)/business/artifacts", params } : "/(app)/business/artifacts");
          return;
        case "agents": {
          const betweenParams = {
            ...(serverId ? { serverId } : {}),
            ...(target.agentId ? { agentId: target.agentId } : {}),
          };
          openStack(
            Object.keys(betweenParams).length > 0
              ? { pathname: "/(app)/business/between-agents", params: betweenParams }
              : "/(app)/business/between-agents",
          );
          return;
        }
        case "space-agents":
          openTab("/(app)/(tabs)/agents");
          return;
        case "mail":
          openStack(params ? { pathname: "/(app)/business/mail", params } : "/(app)/business/mail");
          return;
        case "wallet":
          openStack(params ? { pathname: "/(app)/business/wallet", params } : "/(app)/business/wallet");
          return;
        case "portfolio":
          openStack(params ? { pathname: "/(app)/business/portfolio", params } : "/(app)/business/portfolio");
          return;
        case "trust":
          openStack(params ? { pathname: "/(app)/business/trust", params } : "/(app)/business/trust");
          return;
        case "routines":
          openStack(params ? { pathname: "/(app)/server-routines", params } : "/(app)/server-routines");
          return;
        case "secrets":
          openStack(params ? { pathname: "/(app)/business/secrets", params } : "/(app)/business/secrets");
          return;
        case "storage":
          openStack(params ? { pathname: "/(app)/server-settings/storage", params } : "/(app)/server-settings/storage");
          return;
        default:
          openTab("/(app)/(tabs)/more");
          return;
      }
    }
  }
}
