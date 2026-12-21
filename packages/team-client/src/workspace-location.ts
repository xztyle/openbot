/*
 * Pure, framework-free workspace URL, web location, and deep-link parser and formatter.
 * Handles `/app/...` web paths, `#ws=...` legacy hashes, and `openbot://workspace/...` deep links.
 */

import {
  createWorkspaceLinkUrl as createNativeWorkspaceLinkUrl,
  isWorkspaceLinkId,
  parseWorkspaceLinkUrl,
  WORKSPACE_LINK_PREFIX,
} from "@openbot/contracts/workspace-links";

export const WEB_APP_PATH = "/app";

const SERVER_SEGMENT = "s";
const CHANNEL_SEGMENT = "c";
const THREAD_SEGMENT = "t";
const DM_SEGMENT = "dm";
const MESSAGE_SEGMENT = "m";
const PAGE_PARAM = "page";
const SECTION_PARAM = "section";
const QUERY_PARAM = "q";
const MAX_PART_LENGTH = 200;
const DEFAULT_SPACE_SLUG = "general";

export type WebLocationPageKind = "settings" | "server-settings" | "usage" | "schedule" | "tasks";

export type WorkspaceInboxView = "activity" | "threads" | "unreads" | "later" | "drafts";

export type WorkspaceMoreView =
  | "money"
  | "fleet"
  | "org"
  | "artifacts"
  | "agents"
  | "storage"
  | "routines"
  | "secrets"
  | "wallet"
  | "mail"
  | "reviews"
  | "portfolio"
  | "loops"
  | "insights"
  | "trust"
  | "knowledge"
  | "space-agents";

export const WORKSPACE_MORE_VIEW_SEGMENTS = {
  money: "money",
  fleet: "fleet",
  org: "org",
  artifacts: "artifacts",
  agents: "between-agents",
  storage: "storage",
  routines: "routines",
  secrets: "secrets",
  wallet: "wallet",
  mail: "mail",
  reviews: "reviews",
  portfolio: "portfolio",
  loops: "loops",
  insights: "insights",
  trust: "trust",
  knowledge: "knowledge",
  "space-agents": "agents",
} as const satisfies Record<WorkspaceMoreView, string>;

const MORE_VIEWS: readonly WorkspaceMoreView[] = [
  "money",
  "fleet",
  "org",
  "artifacts",
  "agents",
  "storage",
  "routines",
  "secrets",
  "wallet",
  "mail",
  "reviews",
  "portfolio",
  "loops",
  "insights",
  "trust",
  "knowledge",
  "space-agents",
];

const INBOX_VIEWS: readonly WorkspaceInboxView[] = ["activity", "threads", "unreads", "later", "drafts"];

const PAGES: readonly WebLocationPageKind[] = ["settings", "server-settings", "usage", "schedule", "tasks"];

export interface WorkspaceLocationContext {
  /** Server (host) id when named in the location. */
  hostId?: string | null | undefined;
  /** Space slug or id when named in the location. */
  space?: string | null | undefined;
  /** Focused message id within a channel, thread, DM, or agent chat. */
  messageId?: string | null | undefined;
}

/** Discriminated target for workspace navigation and link generation across web and mobile. */
export type WorkspaceLocationTarget =
  | (WorkspaceLocationContext & {
      kind: "channel";
      channelId: string;
      threadRootId?: string | null | undefined;
    })
  | (WorkspaceLocationContext & {
      kind: "thread";
      channelId: string;
      threadRootId: string;
    })
  | (WorkspaceLocationContext & {
      kind: "dm";
      channelId?: string | null | undefined;
      agentId?: string | null | undefined;
    })
  | (WorkspaceLocationContext & {
      kind: "agent";
      agentId: string;
    })
  | (WorkspaceLocationContext & {
      kind: "today";
    })
  | (WorkspaceLocationContext & {
      kind: "inbox";
      view?: WorkspaceInboxView | undefined;
    })
  | (WorkspaceLocationContext & {
      kind: "space";
      space: string;
    })
  | (WorkspaceLocationContext & {
      kind: "search";
      query?: string | null | undefined;
    })
  | (WorkspaceLocationContext & {
      kind: "settings";
      scope?: "account" | "server" | undefined;
      section?: string | null | undefined;
    })
  | (WorkspaceLocationContext & {
      kind: "more";
      view?: WorkspaceMoreView | undefined;
      agentId?: string | null | undefined;
      page?: Exclude<WebLocationPageKind, "settings" | "server-settings"> | undefined;
      section?: string | null | undefined;
    });

export interface FormatWebLocationOptions {
  /** Include `/s/<hostId>` when `target.hostId` is set. Defaults to true if `hostId` is present. */
  includeHost?: boolean | undefined;
  /** Space slug used when a channel, thread, agent, or view target omits `space`. Defaults to `"general"`. */
  defaultSpace?: string | undefined;
}

function encodePart(value: string): string {
  return encodeURIComponent(value);
}

function decodePart(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const decoded = decodeURIComponent(value);
    return decoded && decoded.length <= MAX_PART_LENGTH && !decoded.includes("/") ? decoded : null;
  } catch {
    return null;
  }
}

function parseQueryParams(search: string): Map<string, string> {
  const params = new Map<string, string>();
  const trimmed = search.startsWith("?") ? search.slice(1) : search;
  if (!trimmed) return params;
  for (const pair of trimmed.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
    const rawValue = eq >= 0 ? pair.slice(eq + 1) : "";
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/gu, " "));
      const value = decodeURIComponent(rawValue.replace(/\+/gu, " "));
      if (!params.has(key)) params.set(key, value);
    } catch {
      // Ignore malformed URI-encoded query parameters.
    }
  }
  return params;
}

function formatQueryParams(pairs: readonly (readonly [string, string])[]): string {
  if (pairs.length === 0) return "";
  return `?${pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&")}`;
}

function pageKindOf(value: string | undefined): WebLocationPageKind | undefined {
  return value ? PAGES.find((page) => page === value) : undefined;
}

function inboxViewOf(segment: string): WorkspaceInboxView | undefined {
  return INBOX_VIEWS.find((view) => view === segment);
}

function moreViewOf(segment: string): WorkspaceMoreView | undefined {
  return MORE_VIEWS.find((view) => WORKSPACE_MORE_VIEW_SEGMENTS[view] === segment);
}

function safeSection(value: string | undefined): string | null {
  return value && value.length <= MAX_PART_LENGTH && /^[a-z0-9-]+$/u.test(value) ? value : null;
}

function contextFields(
  hostId: string | null,
  space: string | null,
  messageId: string | null = null,
): WorkspaceLocationContext {
  return {
    ...(hostId ? { hostId } : {}),
    ...(space ? { space } : {}),
    ...(messageId ? { messageId } : {}),
  };
}

/**
 * Parses a legacy `#ws=<server>/<channel>/<message>` hash fragment into a thread target,
 * or returns null if `hash` does not match.
 */
export function parseLegacyWebMessageHash(hash: string): WorkspaceLocationTarget | null {
  const match = /^#ws=([^/]+)\/([^/]+)\/([^/]+)$/u.exec(hash);
  if (!match) return null;
  const hostId = decodePart(match[1]);
  const channelId = decodePart(match[2]);
  const messageId = decodePart(match[3]);
  if (!hostId || !channelId || !messageId) return null;
  return {
    kind: "thread",
    hostId,
    channelId,
    threadRootId: messageId,
    messageId,
  };
}

function extractPathSearchHash(
  pathOrUrl: string,
  explicitSearch?: string,
): { pathname: string; search: string; hash: string } | null {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
      return {
        pathname: parsed.pathname,
        search: explicitSearch !== undefined ? explicitSearch : parsed.search,
        hash: parsed.hash,
      };
    } catch {
      return null;
    }
  }
  const hashIndex = trimmed.indexOf("#");
  const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
  const withoutHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const queryIndex = withoutHash.indexOf("?");
  const pathname = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const search = explicitSearch !== undefined ? explicitSearch : queryIndex >= 0 ? withoutHash.slice(queryIndex) : "";
  return { pathname, search, hash };
}

/**
 * Parses a web client `/app/...` pathname or full `https://.../app/...` URL into a `WorkspaceLocationTarget`.
 * Returns null when the path is not under `/app`.
 */
export function parseWebLocation(pathOrUrl: string, search?: string): WorkspaceLocationTarget | null {
  const extracted = extractPathSearchHash(pathOrUrl, search);
  if (!extracted) return null;
  const { pathname, hash } = extracted;
  if (pathname !== WEB_APP_PATH && !pathname.startsWith(`${WEB_APP_PATH}/`)) return null;

  const params = parseQueryParams(extracted.search);
  const page = pageKindOf(params.get(PAGE_PARAM));
  const section = safeSection(params.get(SECTION_PARAM));

  const segments = pathname.slice(WEB_APP_PATH.length).split("/").filter(Boolean);
  let index = 0;
  let hostId: string | null = null;
  let space: string | null = null;

  if (segments[0] === SERVER_SEGMENT) {
    hostId = decodePart(segments[1]);
    if (!hostId) {
      return page ? pageTarget(page, section, null, null) : { kind: "today" };
    }
    index = 2;
  }

  const spaceSegment = decodePart(segments[index]);
  if (spaceSegment) {
    space = spaceSegment;
    index += 1;
  }

  if (page) return pageTarget(page, section, hostId, space);

  if (!space) {
    if (hash) {
      const legacy = parseLegacyWebMessageHash(hash);
      if (legacy) return legacy;
    }
    return { kind: "today", ...contextFields(hostId, null) };
  }

  const kind = segments[index];
  if (kind === undefined) {
    return { kind: "space", space, ...(hostId ? { hostId } : {}) };
  }

  if (kind === CHANNEL_SEGMENT) {
    const channelId = decodePart(segments[index + 1]);
    if (!channelId) return { kind: "space", space, ...(hostId ? { hostId } : {}) };
    index += 2;
    let threadRootId: string | null = null;
    if (segments[index] === THREAD_SEGMENT) {
      threadRootId = decodePart(segments[index + 1]);
      index += 2;
    }
    const messageId = segments[index] === MESSAGE_SEGMENT ? decodePart(segments[index + 1]) : null;
    if (threadRootId) {
      return {
        kind: "thread",
        channelId,
        threadRootId,
        ...contextFields(hostId, space, messageId),
      };
    }
    return {
      kind: "channel",
      channelId,
      threadRootId: null,
      ...contextFields(hostId, space, messageId),
    };
  }

  if (kind === DM_SEGMENT) {
    const agentId = decodePart(segments[index + 1]);
    if (!agentId) return { kind: "space", space, ...(hostId ? { hostId } : {}) };
    index += 2;
    const messageId = segments[index] === MESSAGE_SEGMENT ? decodePart(segments[index + 1]) : null;
    return {
      kind: "agent",
      agentId,
      ...contextFields(hostId, space, messageId),
    };
  }

  if (kind === "today") return { kind: "today", ...contextFields(hostId, space) };
  if (kind === "dms") return { kind: "dm", ...contextFields(hostId, space) };
  if (kind === "search") {
    const query = params.get(QUERY_PARAM) ?? null;
    return { kind: "search", ...(query ? { query } : {}), ...contextFields(hostId, space) };
  }
  if (kind === "inbox") return { kind: "inbox", view: "activity", ...contextFields(hostId, space) };
  if (kind === "settings") return { kind: "settings", scope: "account", section, ...contextFields(hostId, space) };
  if (kind === "more") return { kind: "more", ...contextFields(hostId, space) };

  const inboxView = inboxViewOf(kind);
  if (inboxView) return { kind: "inbox", view: inboxView, ...contextFields(hostId, space) };

  const moreView = moreViewOf(kind);
  if (moreView) {
    index += 1;
    let agentId: string | null = null;
    if (moreView === "agents" && segments[index] !== undefined && segments[index] !== MESSAGE_SEGMENT) {
      agentId = decodePart(segments[index]);
    }
    return {
      kind: "more",
      view: moreView,
      ...(agentId ? { agentId } : {}),
      ...contextFields(hostId, space),
    };
  }

  return { kind: "space", space, ...(hostId ? { hostId } : {}) };
}

function pageTarget(
  page: WebLocationPageKind,
  section: string | null,
  hostId: string | null,
  space: string | null,
): WorkspaceLocationTarget {
  if (page === "settings" || page === "server-settings") {
    return {
      kind: "settings",
      scope: page === "server-settings" ? "server" : "account",
      ...(section ? { section } : {}),
      ...contextFields(hostId, space),
    };
  }
  return {
    kind: "more",
    page,
    ...(section ? { section } : {}),
    ...contextFields(hostId, space),
  };
}

/**
 * Formats a `WorkspaceLocationTarget` into a canonical web client `/app/...` path.
 */
export function formatWebLocation(target: WorkspaceLocationTarget, options: FormatWebLocationOptions = {}): string {
  const defaultSpace = options.defaultSpace ?? DEFAULT_SPACE_SLUG;
  const hostId = target.hostId ?? null;
  const explicitSpace = target.space ?? null;
  const includeHost = options.includeHost ?? Boolean(hostId);

  const needsSpace =
    target.kind === "channel" ||
    target.kind === "thread" ||
    target.kind === "dm" ||
    target.kind === "agent" ||
    target.kind === "inbox" ||
    target.kind === "search" ||
    target.kind === "space" ||
    (target.kind === "more" && target.view !== undefined);
  const space = explicitSpace ?? (needsSpace ? defaultSpace : null);

  const parts: string[] = [];
  if (hostId && (includeHost || space === SERVER_SEGMENT || !space)) {
    parts.push(SERVER_SEGMENT, encodePart(hostId));
  }
  // Percent-encode an unprefixed leading `"s"` space so `parseWebLocation` does not read it as `SERVER_SEGMENT`.
  if (space) parts.push(parts.length === 0 && space === SERVER_SEGMENT ? "%73" : encodePart(space));

  const queryPairs: [string, string][] = [];

  switch (target.kind) {
    case "channel":
      parts.push(CHANNEL_SEGMENT, encodePart(target.channelId));
      if (target.threadRootId) parts.push(THREAD_SEGMENT, encodePart(target.threadRootId));
      if (target.messageId) parts.push(MESSAGE_SEGMENT, encodePart(target.messageId));
      break;
    case "thread":
      parts.push(CHANNEL_SEGMENT, encodePart(target.channelId), THREAD_SEGMENT, encodePart(target.threadRootId));
      if (target.messageId) parts.push(MESSAGE_SEGMENT, encodePart(target.messageId));
      break;
    case "agent":
      parts.push(DM_SEGMENT, encodePart(target.agentId));
      if (target.messageId) parts.push(MESSAGE_SEGMENT, encodePart(target.messageId));
      break;
    case "dm":
      if (target.channelId) {
        parts.push(CHANNEL_SEGMENT, encodePart(target.channelId));
        if (target.messageId) parts.push(MESSAGE_SEGMENT, encodePart(target.messageId));
      } else if (target.agentId) {
        parts.push(DM_SEGMENT, encodePart(target.agentId));
        if (target.messageId) parts.push(MESSAGE_SEGMENT, encodePart(target.messageId));
      } else {
        parts.push("dms");
      }
      break;
    case "today":
      if (space) parts.push("today");
      break;
    case "inbox":
      parts.push(target.view ?? "activity");
      break;
    case "space":
      break;
    case "search":
      parts.push("search");
      if (target.query) queryPairs.push([QUERY_PARAM, target.query]);
      break;
    case "settings":
      queryPairs.push([PAGE_PARAM, target.scope === "server" ? "server-settings" : "settings"]);
      if (target.section) queryPairs.push([SECTION_PARAM, target.section]);
      break;
    case "more":
      if (target.page) {
        queryPairs.push([PAGE_PARAM, target.page]);
        if (target.section) queryPairs.push([SECTION_PARAM, target.section]);
      } else if (target.view) {
        parts.push(WORKSPACE_MORE_VIEW_SEGMENTS[target.view]);
        if (target.view === "agents" && target.agentId) parts.push(encodePart(target.agentId));
      }
      break;
  }

  const path = parts.length > 0 ? `${WEB_APP_PATH}/${parts.join("/")}` : WEB_APP_PATH;
  return `${path}${formatQueryParams(queryPairs)}`;
}

/**
 * Parses any workspace deep link into a `WorkspaceLocationTarget`:
 * - `openbot://workspace/<server>/<channel>/<message>` (desktop & mobile native link)
 * - `openbot://workspace/<server>/<channel>` (native channel link)
 * - `https://.../app/...` or `/app/...` (web workspace location)
 * - `#ws=<server>/<channel>/<message>` or `https://...#ws=...` (legacy hash link)
 */
export function parseWorkspaceDeepLink(url: string): WorkspaceLocationTarget | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("#ws=")) return parseLegacyWebMessageHash(trimmed);

  if (trimmed.startsWith(WORKSPACE_LINK_PREFIX)) {
    const messageLink = parseWorkspaceLinkUrl(trimmed);
    if (messageLink) {
      return {
        kind: "thread",
        hostId: messageLink.hostId,
        channelId: messageLink.channelId,
        threadRootId: messageLink.messageId,
        messageId: messageLink.messageId,
      };
    }
    // Also support two-segment channel deep links `openbot://workspace/<hostId>/<channelId>`.
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.protocol === "openbot:" &&
        parsed.hostname === "workspace" &&
        !parsed.username &&
        !parsed.password &&
        !parsed.port &&
        !parsed.search &&
        !parsed.hash
      ) {
        const parts = parsed.pathname.split("/").slice(1);
        if (parts.length === 2) {
          const hostId = decodePart(parts[0]);
          const channelId = decodePart(parts[1]);
          if (hostId && channelId && isWorkspaceLinkId(hostId) && isWorkspaceLinkId(channelId)) {
            return { kind: "channel", hostId, channelId, threadRootId: null };
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  const webTarget = parseWebLocation(trimmed);
  if (webTarget) return webTarget;

  const hashIndex = trimmed.indexOf("#ws=");
  if (hashIndex >= 0) return parseLegacyWebMessageHash(trimmed.slice(hashIndex));

  return null;
}

/**
 * Builds a shareable "Copy link" URL for a workspace channel, thread, message, or view.
 * When `baseUrl` uses `openbot://workspace` and the target identifies a host, channel, and message,
 * returns the canonical native link; otherwise joins the web origin with `formatWebLocation(target)`.
 */
export function createWorkspaceLinkUrl(
  baseUrl: string,
  target: WorkspaceLocationTarget,
  options: FormatWebLocationOptions = {},
): string {
  const trimmedBase = baseUrl.trim().replace(/\/+$/u, "");
  const path = formatWebLocation(target, {
    includeHost: options.includeHost ?? Boolean(target.hostId),
    defaultSpace: options.defaultSpace,
  });
  if (trimmedBase === "openbot://workspace") {
    if (
      (target.kind === "thread" || target.kind === "channel") &&
      target.hostId &&
      isWorkspaceLinkId(target.hostId) &&
      isWorkspaceLinkId(target.channelId)
    ) {
      const linkedMessageId = target.messageId ?? (target.kind === "thread" ? target.threadRootId : null);
      if (linkedMessageId && isWorkspaceLinkId(linkedMessageId)) {
        return createNativeWorkspaceLinkUrl({
          hostId: target.hostId,
          channelId: target.channelId,
          messageId: linkedMessageId,
        });
      }
      return `${WORKSPACE_LINK_PREFIX}${encodePart(target.hostId)}/${encodePart(target.channelId)}`;
    }
    return `${trimmedBase}${path}`;
  }
  if (!trimmedBase) return path;
  try {
    const parsed = new URL(trimmedBase);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${path}`;
    }
  } catch {
    // Non-URL base strings fall through to direct prefix joining.
  }
  return `${trimmedBase}${path}`;
}
