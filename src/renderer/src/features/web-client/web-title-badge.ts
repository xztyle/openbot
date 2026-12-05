import { isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import type { TextValue } from "@openbot/ui/text";
import { createEffect, createMemo, onCleanup } from "solid-js";

/** What the tab tells: a count of things for the user, or only that something is unread. */
export interface WebTitleBadge {
  /** Mentions, DM messages and agents that wait for the user, as the badges of the sidebar count them. */
  count: number;
  /** Something is unread that the count leaves out, such as a new message in a channel. */
  unread: boolean;
}

/** The icon of the web app. The badge draws on it, so the tab keeps the app mark. */
const BASE_ICON = "/app-favicon-32x32.png";
const ICON_SIZE = 64;
/** The count shows up to this number; above it the badge reads "9+". */
const MAX_SHOWN = 9;
/** Shared localStorage key holding each live tab's app-badge count so tabs do not wipe each other. */
const APP_BADGE_STORAGE_KEY = "openbot.web.app-badge-tabs";
const APP_BADGE_TTL_MS = 60_000;
const ICON_CACHE_LIMIT = 48;

const COUNT_LABELS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
type BadgeVisualState = "none" | "dot" | (typeof COUNT_LABELS)[number] | "9+";

function badgeVisualState(badge: WebTitleBadge): BadgeVisualState {
  if (badge.count > MAX_SHOWN) return "9+";
  if (badge.count > 0) return COUNT_LABELS[Math.floor(badge.count) - 1] ?? "9+";
  return badge.unread ? "dot" : "none";
}

let baseImage: Promise<HTMLImageElement | null> | null = null;
let sharedCanvas: HTMLCanvasElement | null = null;
const renderedIcons = new Map<string, string>();

function loadBaseImage(): Promise<HTMLImageElement | null> {
  if (baseImage) return baseImage;
  const loading = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image));
    // Reset on error so a transient load failure does not stick forever.
    image.addEventListener("error", () => {
      if (baseImage === loading) baseImage = null;
      resolve(null);
    });
    image.src = BASE_ICON;
  });
  baseImage = loading;
  return loading;
}

/**
 * The colours of the badge, from the design tokens of the page. They are read once per theme: a read
 * of the computed style lays out the styles of the whole page, and the badge changes with each new
 * message while the tab is in the background.
 */
let cachedColors: { key: string; colors: { fill: string; text: string; ring: string } } | undefined;
function badgeTheme(): { key: string; colors: { fill: string; text: string; ring: string } } {
  const root = document.documentElement;
  const dark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
  const key = `${root.className}|${root.getAttribute("style") ?? ""}|${JSON.stringify(root.dataset)}|${dark}`;
  if (cachedColors?.key === key) return cachedColors;
  const colors = readBadgeColors();
  cachedColors = { key, colors };
  return cachedColors;
}
function readBadgeColors(): { fill: string; text: string; ring: string } {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    fill: read("--openbot-danger") || read("--openbot-accent"),
    text: read("--openbot-text-on-status") || read("--openbot-text-primary"),
    ring: read("--openbot-bg-canvas"),
  };
}

/** The site icon with a count or a dot at its top right corner, as a data address. Null without a canvas. */
async function drawIcon(visual: Exclude<BadgeVisualState, "none">): Promise<string | null> {
  const image = await loadBaseImage();
  const { key: themeKey, colors } = badgeTheme();
  const cacheKey = `${themeKey}|${visual}|${image ? 1 : 0}`;
  const cached = renderedIcons.get(cacheKey);
  if (cached) return cached;
  sharedCanvas ??= document.createElement("canvas");
  sharedCanvas.width = ICON_SIZE;
  sharedCanvas.height = ICON_SIZE;
  const context = sharedCanvas.getContext("2d");
  if (!context) return null;
  context.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
  if (image) context.drawImage(image, 0, 0, ICON_SIZE, ICON_SIZE);
  const counted = visual !== "dot";
  const radius = counted ? ICON_SIZE * 0.3 : ICON_SIZE * 0.18;
  const x = ICON_SIZE - radius;
  const y = radius;
  context.beginPath();
  context.arc(x, y, radius + ICON_SIZE * 0.04, 0, Math.PI * 2);
  context.fillStyle = colors.ring;
  context.fill();
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fillStyle = colors.fill;
  context.fill();
  if (counted) {
    context.fillStyle = colors.text;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `bold ${Math.round(radius * (visual.length > 1 ? 1.15 : 1.5))}px system-ui, sans-serif`;
    context.fillText(visual, x, y + radius * 0.08);
  }
  try {
    const url = sharedCanvas.toDataURL("image/png");
    if (renderedIcons.size >= ICON_CACHE_LIMIT) {
      const oldest = renderedIcons.keys().next().value;
      if (oldest !== undefined) renderedIcons.delete(oldest);
    }
    renderedIcons.set(cacheKey, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * The count on the icon of the installed app (the Home Screen app of an iPhone, a desktop PWA), as
 * Slack's: the same count as the tab title. A dot alone is not shown there, since a count of nothing
 * new for the user would stay on the Home Screen. A browser without the Badging API, or one that
 * refuses it (iOS before notifications are allowed), shows none.
 */
function setAppIconBadge(count: number): void {
  if (typeof navigator === "undefined" || !("setAppBadge" in navigator) || !("clearAppBadge" in navigator)) return;
  try {
    void (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => undefined);
  } catch {
    // As above: no badge.
  }
}

interface StoredTabBadge {
  count: number;
  until: number;
}

function readLiveTabBadges(now: number): Record<string, StoredTabBadge> | null {
  try {
    const raw = window.localStorage.getItem(APP_BADGE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!isDynamicRecord(parsed)) return {};
    const live: Record<string, StoredTabBadge> = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (!isDynamicRecord(entry) || !isNumber(entry.count) || !isNumber(entry.until)) continue;
      if (entry.until > now) live[id] = { count: Math.max(0, Math.floor(entry.count)), until: entry.until };
    }
    return live;
  } catch {
    return null;
  }
}

function writeAndApplyAppBadge(tabId: string, count: number | null): void {
  const now = Date.now();
  const live = readLiveTabBadges(now);
  if (!live) {
    setAppIconBadge(count ?? 0);
    return;
  }
  if (count === null) delete live[tabId];
  else live[tabId] = { count: Math.max(0, Math.floor(count)), until: now + APP_BADGE_TTL_MS };
  try {
    if (Object.keys(live).length === 0) window.localStorage.removeItem(APP_BADGE_STORAGE_KEY);
    else window.localStorage.setItem(APP_BADGE_STORAGE_KEY, JSON.stringify(live));
  } catch {
    setAppIconBadge(count ?? 0);
    return;
  }
  let aggregated = 0;
  for (const entry of Object.values(live)) if (entry.count > aggregated) aggregated = entry.count;
  setAppIconBadge(aggregated);
}

interface SavedIconLink {
  link: HTMLLinkElement;
  added: boolean;
  href: string;
  type: string | null;
}

/**
 * The browser tab tells what waits for the user, as Slack's does: the title starts with the count of
 * mentions, DM messages and waiting agents, and the icon gets a badge with that count. Unread messages
 * that the count leaves out give the icon a dot only. The same numbers show on the space rail and the
 * sidebar rows, so the tab, the rail and the rows agree. The installed app's icon shows the count too.
 */
export function createWebTitleBadge(options: {
  badge: () => WebTitleBadge;
  t: TextValue["t"];
  /**
   * The place on screen and its space or server, for Slack's tab title: "#general - Market - Atelier".
   * Null keeps the page's own title.
   */
  place?: (() => { place: string; workspace: string } | null) | undefined;
}): void {
  const baseTitle = document.title;
  const tabId = crypto.randomUUID();
  let lastCount = 0;
  /** Every icon link in `<head>` that this module updated (or the one it added), with its original attributes. */
  let icons: SavedIconLink[] | null = null;
  /** The drawing that the newest badge asked for; an older one that ends later is dropped. */
  let drawing = 0;

  function iconLinks(): SavedIconLink[] {
    if (icons) return icons;
    const existing = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));
    if (existing.length > 0) {
      icons = existing.map((link) => ({
        link,
        added: false,
        href: link.getAttribute("href") ?? link.href,
        type: link.getAttribute("type"),
      }));
    } else {
      const link = document.createElement("link");
      link.rel = "icon";
      link.type = "image/png";
      document.head.append(link);
      icons = [{ link, added: true, href: BASE_ICON, type: "image/png" }];
    }
    return icons;
  }

  function applyIcon(href: string): void {
    for (const entry of iconLinks()) {
      entry.link.type = "image/png";
      entry.link.href = href;
    }
  }

  function restoreIcon(): void {
    if (!icons) return;
    for (const entry of icons) {
      if (entry.added) entry.link.remove();
      else {
        entry.link.href = entry.href;
        if (entry.type === null) entry.link.removeAttribute("type");
        else entry.link.type = entry.type;
      }
    }
    icons = null;
  }

  // Memos in front of the effects: an effect runs again each time its source runs, also with the same
  // value, and the badge is read again with each message.
  const title = createMemo(() => {
    const place = options.place?.() ?? null;
    const title = place ? options.t("webClient.title.place", place) : baseTitle;
    const count = options.badge().count;
    return count > 0 ? options.t("webClient.title.attention", { count, title }) : title;
  });
  createEffect(title, (title) => {
    document.title = title;
  });
  const badgeCount = createMemo(() => Math.max(0, Math.floor(options.badge().count)));
  createEffect(badgeCount, (count) => {
    lastCount = count;
    writeAndApplyAppBadge(tabId, count);
  });
  // Normalize to the rendered visual state so counts above 9 ("9+") or unread toggles while counted do not redraw.
  const visualState = createMemo(() => badgeVisualState(options.badge()));
  createEffect(visualState, (visual) => {
    const current = ++drawing;
    if (visual === "none") {
      restoreIcon();
      return;
    }
    void drawIcon(visual).then((href) => {
      if (current !== drawing || !href) return;
      applyIcon(href);
    });
  });

  const onPageHide = () => writeAndApplyAppBadge(tabId, null);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== APP_BADGE_STORAGE_KEY) return;
    writeAndApplyAppBadge(tabId, lastCount);
  };
  const renewal = setInterval(() => writeAndApplyAppBadge(tabId, lastCount), APP_BADGE_TTL_MS / 2);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("storage", onStorage);
  onCleanup(() => {
    clearInterval(renewal);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("storage", onStorage);
    drawing++;
    document.title = baseTitle;
    restoreIcon();
    writeAndApplyAppBadge(tabId, null);
  });
}
