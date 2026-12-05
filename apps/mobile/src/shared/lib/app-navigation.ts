import { type Href, router } from "expo-router";

const DUPLICATE_TAP_WINDOW_MS = 450;

export const HOME_TAB_ROUTE = "/(app)/(tabs)/chat" as const;

export interface AppNavigationBridge {
  /** True when the `(app)` stack has only `(tabs)` (no pushed screens or sheets above it). */
  isAtTabs(): boolean;
  /** Number of routes on the `(app)` stack (1 = `(tabs)`, 2 = `(tabs)` + one screen/sheet, >2 = deeper). */
  stackDepth(): number;
  /** True when the active top route in the `(app)` stack is a `formSheet` modal. */
  isTopModal?(): boolean;
  /** Active top-level route key (e.g. `chat:<id>`, `channel:<server>:<id>`, `thread:<channel>:<root>`), or null. */
  activeTargetKey(): string | null;
  /** Schedules a navigation once `(tabs)` is focused after `dismissAll()`. */
  afterReturnToTabs(navigate: () => void): void;
  /** Closes the side drawer if open. */
  closeDrawer?(): void;
}

let bridge: AppNavigationBridge | null = null;
let lastTarget: { key: string; at: number; pendingDeferred?: boolean } | null = null;
let deferredNavigationSeq = 0;
let lastBackAt = 0;

/** Registers the `(app)` stack bridge so navigation helpers know stack depth and active route. */
export function registerAppNavigationBridge(next: AppNavigationBridge): () => void {
  bridge = next;
  return () => {
    if (bridge === next) bridge = null;
  };
}

/** Releases the duplicate-tap lock unconditionally for an internal no-op return on the same target. */
function releaseNavigationLock(key: string): void {
  if (lastTarget?.key === key) {
    lastTarget = null;
  }
}

/**
 * Clears the duplicate-tap lock after a stack transition finishes or cancels.
 * Keeps a pending `dismissAll()` + `afterReturnToTabs()` lock intact until the deferred push runs,
 * and avoids wiping a newly claimed target when an outgoing screen's `transitionEnd` fires first.
 */
export function clearAppNavigationLock(key?: string): void {
  if (!lastTarget) return;
  if (key !== undefined) {
    if (lastTarget.key === key) lastTarget = null;
    return;
  }
  if (lastTarget.pendingDeferred) return;
  const activeKey = bridge?.activeTargetKey() ?? null;
  if (activeKey !== null && activeKey !== lastTarget.key && Date.now() - lastTarget.at < DUPLICATE_TAP_WINDOW_MS) {
    return;
  }
  lastTarget = null;
}

function claimNavigation(key: string): boolean {
  const now = Date.now();
  if (lastTarget && lastTarget.key === key && now - lastTarget.at < DUPLICATE_TAP_WINDOW_MS) {
    return false;
  }
  deferredNavigationSeq += 1;
  lastTarget = { key, at: now };
  return true;
}

function stripAppGroup(pathname: string): string {
  return pathname.startsWith("/(app)/") ? pathname.slice("/(app)".length) : pathname;
}

function readHrefParam(href: Href, key: string): string | null {
  if (typeof href === "string") {
    const queryIndex = href.indexOf("?");
    if (queryIndex === -1) return null;
    for (const part of href.slice(queryIndex + 1).split("&")) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      if (part.slice(0, eq) !== key) continue;
      const raw = part.slice(eq + 1);
      if (!raw) return null;
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
    return null;
  }
  if (!href.params) return null;
  for (const [paramKey, value] of Object.entries(href.params)) {
    if (paramKey === key) return typeof value === "string" && value ? value : null;
  }
  return null;
}

/** Maps a route `Href` to the canonical `activeTargetKey()` format returned by `(app)/_layout.tsx`. */
function canonicalTargetKey(href: Href): string | null {
  const rawPath = typeof href === "string" ? (href.split("?")[0] ?? href) : href.pathname;
  const pathname = stripAppGroup(rawPath);
  if (pathname === "/needs-you") return "sheet:needs-you";
  if (pathname === "/share" || pathname.startsWith("/share/")) return "sheet:share";
  if (pathname === "/server-routines") {
    const serverId = readHrefParam(href, "serverId");
    return serverId ? `routines:${serverId}` : null;
  }
  if (pathname.startsWith("/business/")) {
    const leaf = pathname.slice("/business/".length).split("/")[0];
    return leaf ? `business:/business/${leaf}` : null;
  }
  if (pathname === "/chat/[agentId]") {
    const agentId = readHrefParam(href, "agentId");
    return agentId ? `chat:${agentId}` : null;
  }
  if (pathname.startsWith("/chat/")) {
    const agentId = pathname.slice("/chat/".length).split("/")[0];
    return agentId ? `chat:${agentId}` : null;
  }
  if (pathname === "/channel/[channelId]") {
    const channelId = readHrefParam(href, "channelId");
    return channelId ? `channel:${channelId}` : null;
  }
  if (pathname.startsWith("/channel/")) {
    const channelId = pathname.slice("/channel/".length).split("/")[0];
    return channelId ? `channel:${channelId}` : null;
  }
  if (pathname === "/channel-thread/[channelId]") {
    const channelId = readHrefParam(href, "channelId");
    const rootId = readHrefParam(href, "rootId");
    return channelId && rootId ? `thread:${channelId}:${rootId}` : null;
  }
  return null;
}

function hrefKey(href: Href): string {
  if (typeof href === "string") return href;
  const params = href.params
    ? Object.entries(href.params)
        .filter(([, value]) => value !== undefined && value !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${String(v)}`)
        .join("&")
    : "";
  return params ? `${href.pathname}?${params}` : href.pathname;
}

/**
 * Opens a Tier-1 destination directly above `(tabs)` so one back swipe returns to the main tabs:
 * - Already on the same destination: updates `messageId` param if provided, otherwise no-ops.
 * - At `(tabs)` (depth 1): pushes cleanly.
 * - On another Tier-1 screen or single sheet (depth 2): replaces atomically so stack stays depth 2.
 * - Deeper than depth 2 (e.g. sheet over chat, or thread): dismisses to `(tabs)` then pushes cleanly.
 */
export function openTopLevel(
  href: Href,
  targetKey: string,
  options?: { messageId?: string; forcePushFromHome?: () => boolean },
): void {
  if (!claimNavigation(targetKey)) return;
  bridge?.closeDrawer?.();

  if (bridge && bridge.activeTargetKey() === targetKey) {
    if (options?.messageId) {
      router.setParams({ messageId: options.messageId });
    }
    releaseNavigationLock(targetKey);
    return;
  }

  const depth = bridge?.stackDepth() ?? (router.canDismiss() ? 2 : 1);
  if (depth <= 1) {
    if (!options?.forcePushFromHome?.()) {
      router.push(href);
    }
    return;
  }

  if (depth === 2) {
    router.replace(href);
    return;
  }

  if (bridge) {
    const token = deferredNavigationSeq;
    lastTarget = { key: targetKey, at: Date.now(), pendingDeferred: true };
    if (router.canDismiss()) {
      router.dismissAll();
    }
    bridge.afterReturnToTabs(() => {
      if (deferredNavigationSeq !== token) return;
      lastTarget = { key: targetKey, at: Date.now() };
      if (!options?.forcePushFromHome?.()) {
        router.push(href);
      }
    });
    return;
  }
  if (router.canDismiss()) {
    router.dismissAll();
  }
  router.replace(href);
}

/** Opens an agent DM as a Tier-1 destination above `(tabs)`. */
export function openAgentChat(
  agentId: string,
  options?: { messageId?: string; forcePushFromHome?: () => boolean },
): void {
  const href: Href = options?.messageId
    ? { pathname: "/chat/[agentId]", params: { agentId, messageId: options.messageId } }
    : { pathname: "/chat/[agentId]", params: { agentId } };
  openTopLevel(href, `chat:${agentId}`, options);
}

/** Opens a channel as a Tier-1 destination above `(tabs)`. */
export function openChannelChat(channelId: string, serverId?: string, options?: { messageId?: string }): void {
  const href: Href = {
    pathname: "/channel/[channelId]",
    params: {
      channelId,
      ...(serverId ? { serverId } : {}),
      ...(options?.messageId ? { messageId: options.messageId } : {}),
    },
  };
  openTopLevel(href, `channel:${channelId}`, options);
}

/** Opens a channel thread as a Tier-2 child screen (back returns to the parent channel). */
export function openChannelThread(
  channelId: string,
  rootId: string,
  serverId?: string,
  options?: { messageId?: string },
): void {
  const targetKey = `thread:${channelId}:${rootId}`;
  if (!claimNavigation(targetKey)) return;
  if (bridge && bridge.activeTargetKey() === targetKey) {
    if (options?.messageId) router.setParams({ messageId: options.messageId });
    releaseNavigationLock(targetKey);
    return;
  }
  const href: Href = {
    pathname: "/channel-thread/[channelId]",
    params: {
      channelId,
      rootId,
      ...(serverId ? { serverId } : {}),
      ...(options?.messageId ? { messageId: options.messageId } : {}),
    },
  };
  if (bridge?.isTopModal?.()) {
    router.replace(href);
    return;
  }
  router.push(href);
}

/** Opens a Business screen as a Tier-1 destination above `(tabs)`. */
export function openBusinessScreen(href: Href, key?: string): void {
  const rawPath = typeof href === "string" ? (href.split("?")[0] ?? href) : href.pathname;
  const pathname = stripAppGroup(rawPath);
  const targetKey = key ?? canonicalTargetKey(href) ?? `business:${pathname}`;
  openTopLevel(href, targetKey);
}

/**
 * Guarded push for Tier-2 drilldowns, sheets, and sub-pages.
 * Prevents duplicate pushes from rapid double/triple taps.
 */
export function pushGuarded(href: Href, key?: string): void {
  const targetKey = key ?? canonicalTargetKey(href) ?? `push:${hrefKey(href)}`;
  if (!claimNavigation(targetKey)) return;
  if (bridge && bridge.activeTargetKey() === targetKey) {
    releaseNavigationLock(targetKey);
    return;
  }
  router.push(href);
}

/** Guarded replace for in-place sheet/redirect transitions. */
export function replaceGuarded(href: Href, key?: string): void {
  const targetKey = key ?? `replace:${hrefKey(href)}`;
  if (!claimNavigation(targetKey)) return;
  router.replace(href);
}

/** Guarded back action so rapid double-taps never dismiss two screens. */
export function backGuarded(fallback: Href = HOME_TAB_ROUTE): void {
  const now = Date.now();
  if (now - lastBackAt < DUPLICATE_TAP_WINDOW_MS) return;
  lastBackAt = now;
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}
