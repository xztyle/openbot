import type { AppTextKey } from "@openbot/i18n";
import { Button, Input, Search } from "@openbot/ui";
import { createSignal, For, flush, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { usePlatform } from "../../platform";
import { useProviders } from "../../providers";
import { useServerSettings } from "../servers/server-settings";
import { availableServerSettingsSections } from "../servers/server-settings-sections";
import type { ServerSettingsSection } from "../servers/server-settings-target";
import { useServers } from "../servers/servers-context";
import { SettingsNav } from "../settings/SettingsNav";
import { useSettings } from "../settings/settings-context";
import { SERVER_NAV_ITEMS, settingsNavItems } from "../settings/settings-nav";
import {
  dynamicIslandSettingsShown,
  navItem,
  navItems,
  type SettingsTab,
  settingsTabShown,
} from "../settings/settings-tabs";
import { SettingsPageFrame } from "./SettingsPageFrame";
import { useWindowPage } from "./window-page-context";

/**
 * A search entry: a tab, a row of a tab, or a section of the active server. A row has an anchor; a
 * tab or a server section has none and opens at the top.
 */
type SearchRow =
  | { tab: SettingsTab; server?: undefined; titleKey: AppTextKey; descriptionKey?: AppTextKey; anchor?: AppTextKey }
  | {
      tab?: undefined;
      server: ServerSettingsSection;
      titleKey: AppTextKey;
      descriptionKey?: undefined;
      anchor?: undefined;
    };

/** Each personal tab, then its rows, in the order of the tab list. */
const SEARCH_ROWS: ReadonlyArray<Extract<SearchRow, { tab: SettingsTab }>> = navItems.flatMap((item) => [
  { tab: item.value, titleKey: item.titleKey, descriptionKey: item.descriptionKey },
  ...item.rows.map((row) => ({ tab: item.value, ...row, anchor: row.titleKey })),
]);

/** A broad query shows a short list, not every row. */
const SEARCH_LIMIT = 12;

/**
 * The rows whose title or description holds the query. A title match comes first. `shown` tells
 * which tabs the settings panel shows on this computer; `serverSections` are the active server's.
 */
function rankRows(
  query: string,
  text: (key: AppTextKey) => string,
  shown: (tab: SettingsTab) => boolean,
  serverSections: readonly ServerSettingsSection[],
): SearchRow[] {
  const needle = query.toLocaleLowerCase();
  const score = (row: SearchRow) => {
    const title = text(row.titleKey).toLocaleLowerCase();
    if (title.startsWith(needle)) return 0;
    if (title.includes(needle)) return 1;
    return row.descriptionKey && text(row.descriptionKey).toLocaleLowerCase().includes(needle) ? 2 : 3;
  };
  const serverRows: SearchRow[] = SERVER_NAV_ITEMS.filter((item) => serverSections.includes(item.id)).map((item) => ({
    server: item.id,
    titleKey: item.titleKey,
  }));
  return [...SEARCH_ROWS.filter((row) => shown(row.tab)), ...serverRows]
    .map((row) => ({ row, rank: score(row) }))
    .filter((entry) => entry.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, SEARCH_LIMIT)
    .map((entry) => entry.row);
}

/**
 * The one Settings page of the window: the user's settings and the settings of the active server in
 * one list, grouped by what each setting affects. The settings panels show their content in the
 * mount of this page; the page draws the section list itself. The search above the list replaces
 * it with matching rows. A result opens its tab and moves to its row.
 */
export function SettingsPage() {
  const i18n = useI18n();
  const windowPage = useWindowPage();
  const settings = useSettings();
  const serverSettings = useServerSettings();
  const { activeServer } = useServers();
  const { providerAdminServerId } = useProviders();
  const platform = usePlatform();
  const [query, setQuery] = createSignal("");
  const tabShown = (tab: SettingsTab) =>
    settingsTabShown(tab, dynamicIslandSettingsShown(platform.appInfo()?.platform, platform.chatWindow !== null));
  /** The sections of the active server, as the one list shows them. */
  const serverSections = (): ServerSettingsSection[] => {
    const server = activeServer();
    return server
      ? availableServerSettingsSections(server, {
          platform: platform.appInfo()?.platform,
          providers: server.kind === "local" || server.id === providerAdminServerId(),
        })
      : [];
  };
  const results = () =>
    query().trim() ? rankRows(query().trim(), (key) => i18n.t(key), tabShown, serverSections()) : null;
  /** What a screen reader hears while the user types a query. */
  const resultStatus = () => {
    const rows = results();
    if (!rows) return "";
    return rows.length > 0
      ? i18n.t("app.settingsPage.resultCount", { count: rows.length })
      : i18n.t("app.settingsPage.noResults");
  };
  let content: HTMLElement | undefined;

  /** The items of the list: the user's tabs this computer shows, and the sections of the active server. */
  const items = () => {
    const server = activeServer();
    return settingsNavItems({
      personal: navItems.map((item) => item.value).filter(tabShown),
      server: server ? serverSections() : [],
      actions: [],
    });
  };
  /** The item whose panel shows. */
  const active = () =>
    windowPage.page() === "server-settings"
      ? ({ kind: "server", id: serverSettings.serverSettingsSection() ?? "general" } as const)
      : ({ kind: "personal", id: settings.appSettingsTab() ?? "general" } as const);

  /** Opens the tab of the result. For a row, it then scrolls to the row, marks it and puts the focus on its control. */
  const openResult = (row: SearchRow) => {
    setQuery("");
    if (row.server) {
      const server = activeServer();
      if (server) serverSettings.openServerSettings(server.id, null, row.server);
      return;
    }
    // The modal applies a tab when the requested tab changes, so clear it first: a repeated tab opens again.
    settings.openAppSettings(null, undefined);
    flush();
    settings.openAppSettings(null, row.tab);
    flush();
    if (!content) return;
    for (const marked of content.querySelectorAll("[data-search-match]")) marked.removeAttribute("data-search-match");
    if (!row.anchor) return;
    // A row that the current state does not show has no anchor in the page; then only the tab opens.
    const tab: string = row.tab;
    const anchorKey: string = row.anchor;
    const anchor = content.querySelector(
      `.settings-modal-tab-panel[data-tab="${tab}"] [data-settings-row="${anchorKey}"]`,
    );
    // A switch row puts the anchor on its switch, so the search marks the whole row of the card.
    const target = anchor?.closest(".settings-modal-card > *") ?? anchor;
    if (!(target instanceof HTMLElement)) return;
    target.setAttribute("data-search-match", "");
    target.scrollIntoView({ block: "center" });
    target.querySelector<HTMLElement>("button, input, select, [tabindex]")?.focus({ preventScroll: true });
  };

  return (
    <SettingsPageFrame
      heading={
        <h1 class="settings-page-title" tabindex={-1}>
          {i18n.t("app.settingsPage.title")}
        </h1>
      }
      nav={
        <SettingsNav
          items={items()}
          active={active()}
          serverName={activeServer()?.name}
          onSelect={(item) => {
            if (item.kind === "personal") {
              const tab = navItems.find((candidate) => candidate.value === item.id)?.value;
              if (tab) settings.openAppSettings(null, tab);
            } else if (item.kind === "server") {
              const server = activeServer();
              if (server) serverSettings.openServerSettings(server.id, null, item.id);
            }
          }}
        />
      }
      sectionsHidden={results() !== null}
      onMounts={(mounts) => {
        content = mounts?.content;
        windowPage.setSettingsMounts(mounts);
      }}
      section={
        windowPage.page() === "server-settings" ? serverSettings.serverSettingsSection() : settings.appSettingsTab()
      }
      // Escape clears the search, or else closes the page.
      onEscape={() => {
        if (query()) setQuery("");
        else windowPage.showAgents();
      }}
    >
      <label class="search-field settings-page-search">
        <Search aria-hidden="true" />
        <Input
          type="search"
          aria-label={i18n.t("app.settingsPage.search")}
          placeholder={i18n.t("app.settingsPage.searchPlaceholder")}
          spellcheck={false}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            const top = results()?.[0];
            if (event.key === "Enter" && top) {
              event.preventDefault();
              openResult(top);
            }
          }}
        />
      </label>
      {/* Always in the page, so a screen reader announces each change of the count. */}
      <span class="sr-only" role="status">
        {resultStatus()}
      </span>
      <Show when={results()}>
        {(rows) => (
          <Show
            when={rows().length > 0}
            fallback={<p class="settings-page-empty">{i18n.t("app.settingsPage.noResults")}</p>}
          >
            <ul class="settings-page-results" aria-label={i18n.t("app.settingsPage.results")}>
              <For each={rows()}>
                {(row) => {
                  // A server section shows its own name, then the server's; a tab result shows the
                  // tab, then the row or the tab description, as the title is already on the line above.
                  const item = row.server
                    ? SERVER_NAV_ITEMS.find((candidate) => candidate.id === row.server)
                    : navItem(row.tab);
                  const RowIcon = item?.icon ?? navItem("general").icon;
                  const section = row.server ? i18n.t(row.titleKey) : i18n.t(navItem(row.tab).titleKey);
                  const detail = row.server
                    ? (activeServer()?.name ?? "")
                    : i18n.t(row.anchor ? row.titleKey : navItem(row.tab).descriptionKey);
                  return (
                    <li>
                      <Button
                        variant="ghost"
                        type="button"
                        class="settings-page-result"
                        onClick={() => openResult(row)}
                      >
                        <span class="settings-page-result-section">
                          <RowIcon aria-hidden="true" />
                          {section}
                        </span>
                        <span class="settings-page-result-title">{detail}</span>
                      </Button>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </SettingsPageFrame>
  );
}
