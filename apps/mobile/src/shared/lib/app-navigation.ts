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
let lastTarget: { key: string; at: number } | null = null;
let lastBackAt = 0;

/** Registers the `(app)` stack bridge so navigation helpers know stack depth and active route. */
export function registerAppNavigationBridge(next: AppNavigationBridge): () => void {
  bridge = next;
  return () => {
    if (bridge === next) bridge = null;
  };
}

/** Clears the duplicate-tap lock after a stack transition finishes or cancels. */
export function clearAppNavigationLock(): void {
  lastTarget = null;
}

function claimNavigation(key: string): boolean {
  const now = Date.now();
  if (lastTarget && lastTarget.key === key && now - lastTarget.at < DUPLICATE_TAP_WINDOW_MS) {
    return false;
  }
  lastTarget = { key, at: now };
  return true;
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
    clearAppNavigationLock();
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

  if (router.canDismiss()) {
    router.dismissAll();
  }
  if (bridge) {
    bridge.afterReturnToTabs(() => {
      if (!options?.forcePushFromHome?.()) {
        router.push(href);
      }
    });
    return;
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
    clearAppNavigationLock();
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
  const pathname = typeof href === "string" ? (href.split("?")[0] ?? href) : href.pathname;
  const targetKey = key ?? `business:${pathname}`;
  openTopLevel(href, targetKey);
}

/**
 * Guarded push for Tier-2 drilldowns, sheets, and sub-pages.
 * Prevents duplicate pushes from rapid double/triple taps.
 */
export function pushGuarded(href: Href, key?: string): void {
  const targetKey = key ?? `push:${hrefKey(href)}`;
  if (!claimNavigation(targetKey)) return;
  if (bridge && bridge.activeTargetKey() === targetKey) {
    clearAppNavigationLock();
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
