import type { BrowserControlSession, BrowserTab, BrowserTabAgent, BrowserTabProfile } from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import type { AgentProfile } from "@openbot/ui/data";
import type { JSX } from "@solidjs/web";
import type { BrowserViewRuntime } from "./BrowserLiveView";
import type { BrowserHistoryEntry } from "./browser-suggestions";
import type { BrowserShortcutPlatform } from "./browser-view-shortcuts";

export interface BrowserFullViewProps {
  open: boolean;
  /** Every tab, in the order of the top row. */
  tabs: readonly BrowserTab[];
  activeTab: BrowserTab | undefined;
  /** The pages of this session, the most recent first, for the address suggestions. */
  history: readonly BrowserHistoryEntry[];
  /** Whether a closed tab can open again. */
  canReopen: boolean;
  controlForTab: (tab: BrowserTab) => BrowserControlSession | undefined;
  /** The agent that controls the tab now. */
  controllerForTab: (tab: BrowserTab) => BrowserTabAgent | AgentProfile | undefined;
  /** The agent that opened the tab, or undefined for a tab of the user. */
  ownerForTab: (tab: BrowserTab) => BrowserTabAgent | AgentProfile | undefined;
  /** The browser profile of the tab. Undefined for a tab in the shared profile, which shows no label. */
  profileForTab?: ((tab: BrowserTab) => BrowserTabProfile | undefined) | undefined;
  onActivateTab: (tabId: string) => void;
  onCloseTabs: (tabIds: readonly string[]) => void;
  /** Opens a new tab after `afterId`, or at the end. The address field gets the focus when it resolves. */
  onNewTab: (afterId?: string) => Promise<unknown>;
  onDuplicateTab: (tabId: string) => void;
  /** Moves the tab so that it ends at `index`. */
  onMoveTab: (tabId: string, index: number) => void;
  onReopenTab: () => void;
  onReload: (tabId: string) => void;
  onStop: (tabId: string) => void;
  onNavigate: (tabId: string, direction: "back" | "forward") => void;
  /** Opens the address in the tab, or in a new tab when there is none. */
  onOpenAddress: (url: string, tabId: string | undefined) => void;
  onSurface: (element: HTMLDivElement | undefined) => void;
  /** The tab to draw here, for a host whose browser is not a view on this screen. Local: `null`. */
  liveViewTabId: string | null;
  liveViewRuntime: BrowserViewRuntime;
  /** Whether the host pastes and copies for the live view. */
  liveViewClipboard: boolean;
  /** False while the connection to the host is down: the live view waits and starts again. */
  liveViewOnline?: boolean | undefined;
  /** An agent acts on the tab now: the live view holds the input and says so. */
  liveViewLocked?: boolean | undefined;
  /** The person takes the tab from the agent, and the input works at once. */
  onLiveViewTakeOver?: (() => void) | undefined;
  canCloseTabs?: boolean;
  /**
   * The row shows the tabs of all agents, not only the tabs of this agent. Absent: the view has no
   * such choice, and `tabs` is the full list.
   */
  showAllTabs?: boolean | undefined;
  onShowAllTabs?: ((show: boolean) => void) | undefined;
  /** Closes the tabs of this agent that nobody uses now. Absent when there is no such tab. */
  onCloseInactiveTabs?: (() => void) | undefined;
  /** False where the page cannot leave the window, such as the web app. */
  canEnterPip?: boolean;
  /** True where the browser can open in its own detached window. */
  canOpenWindow?: boolean;
  /** True when rendered inside the detached browser window. */
  detached?: boolean;
  onBack: () => void;
  onEnterPip: () => void;
  onOpenWindow?: (() => void) | undefined;
  /**
   * Opens a sign-in for the tab on this computer, for a server whose address a site refuses. Absent where
   * the host cannot take one, or where this app cannot open a window.
   */
  onSignInLocally?: ((tabId: string) => void) | undefined;
  /**
   * Whether the window draws the macOS traffic lights over this view. The view is portaled to
   * `document.body`, so it cannot read the platform class of `.app-frame`.
   */
  macWindowControls?: boolean;
  /**
   * The keys of other browsers work in the view, as on this platform. The web client leaves them to the
   * user's browser, so it gives no platform.
   */
  shortcuts?: BrowserShortcutPlatform | undefined;
  /** The island, the queue and the composer of the tab's agent, over the page. */
  dock?: JSX.Element;
  /**
   * Dialogs of the view, such as a sign-in on this computer. They render in the view, so that a dialog
   * portal finds the owner of its clicks when the view itself is in a portal.
   */
  dialogs?: JSX.Element;
}

/** Only a host that reports the history state can stop a load, so an older host keeps Reload. */
export function browserTabStoppable(tab: BrowserTab | undefined): boolean {
  return tab?.loading === true && tab.canGoBack !== undefined;
}

/** How the address bar marks the connection of a page: secure, not secure, or neither (a new tab, `about:`). */
export function browserConnection(url: string | undefined): "secure" | "insecure" | "none" {
  if (!url) return "none";
  if (url.startsWith("https:")) return "secure";
  if (url.startsWith("http:")) return "insecure";
  return "none";
}

/**
 * The parts of an address as the bar shows it when nobody edits it: the host is strong, the rest is
 * dim, and `https://` and `www.` are not shown. Null for an address that is not a web page.
 */
export function browserAddressParts(url: string | undefined): { host: string; rest: string } | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.host.replace(/^www\./u, "");
    const rest = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
    return { host: parsed.protocol === "http:" ? `http://${host}` : host, rest };
  } catch {
    return null;
  }
}

/** The label of a tab's browser profile. The session of one agent has no name. */
export function browserTabProfileLabel(t: AppTranslate, profile: BrowserTabProfile): string {
  return profile.name === null
    ? t("browser.profiles.agentTabLabel")
    : t("browser.profiles.tabLabel", { name: profile.name });
}
