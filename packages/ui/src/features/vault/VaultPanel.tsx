import type {
  VaultCardBrand,
  VaultCardSummary,
  VaultContactFields,
  VaultContactSummary,
  VaultImportResult,
  VaultItemKind,
  VaultItemSummary,
  VaultSaveInput,
  VaultSecretField,
  VaultSecretRequest,
  VaultState,
} from "@openbot/contracts/ipc";
import { cardBrand, VAULT_NOTES_LIMIT, VAULT_PASSWORD_LIMIT, VAULT_TEXT_LIMIT } from "@openbot/contracts/ipc";
import { TWO_STEP_KEY_LIMIT } from "@openbot/contracts/two-step-code";
import type { AppTextKey } from "@openbot/i18n";
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Button,
  buttonVariants,
  ChevronDown,
  ConfirmDialog,
  Copy,
  CreditCard,
  DropdownMenu,
  Ellipsis,
  ErrorReference,
  Eye,
  EyeOff,
  Field,
  FormDialog,
  Globe2,
  IconButton,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  KeyRound,
  NativeSelect,
  Pencil,
  Search,
  SettingsSection,
  ShieldCheck,
  SlidingTabs,
  Text,
  Textarea,
  Trash2,
  Upload,
  UserRound,
  userInitials,
  X,
} from "@openbot/ui";
import type { UserErrorDetails } from "@openbot/user-errors";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createStore, For, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import { useText } from "../../text";

export interface VaultPanelProps {
  state: VaultState;
  /** Adds an item when `id` is null. A null secret keeps the saved value. */
  onSave: (input: VaultSaveInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** The saved password, card number or security code, for the edit dialog. */
  onReveal: (request: VaultSecretRequest) => Promise<string>;
  /** Puts the saved value on the clipboard. The value does not come to this window. */
  onCopy: (request: VaultSecretRequest) => Promise<void>;
  /** Optional host-backed clipboard clear callback invoked after copying a secret. */
  onClearClipboard?: (() => Promise<void> | void) | undefined;
  /** Puts a username or an address on the clipboard. */
  onCopyText: (value: string) => Promise<void>;
  /** Opens the file dialog. Null when the user closes it. */
  onImportCsv: () => Promise<VaultImportResult>;
  /** Deletes the Vault file that cannot be read, and starts again with no items. */
  onReset: () => Promise<void>;
  /** Where the menus open, so they stay inside the settings page. */
  menuMount?: HTMLElement | undefined;
  /** The spaces an item can belong to. With none, the "Belongs to" field is not shown. */
  spaces?: readonly VaultSpace[] | undefined;
}

/** A space as the "Belongs to" field lists it. */
export interface VaultSpace {
  id: string;
  name: string;
}

type Filter = VaultItemKind | "all";

const FILTERS = [
  { value: "all", label: "vault.filter.all", empty: "vault.empty" },
  { value: "login", label: "vault.filter.login", empty: "vault.emptyLogin" },
  { value: "card", label: "vault.filter.card", empty: "vault.emptyCard" },
  { value: "contact", label: "vault.filter.contact", empty: "vault.emptyContact" },
] as const satisfies readonly { value: Filter; label: AppTextKey; empty: AppTextKey }[];

const VAULT_CLIPBOARD_CLEAR_MS = 30_000;
const VAULT_SECRET_REVEAL_MS = 10_000;
let vaultClipboardClearTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleVaultClipboardClear(customClear?: () => Promise<void> | void): void {
  if (vaultClipboardClearTimer) clearTimeout(vaultClipboardClearTimer);
  vaultClipboardClearTimer = setTimeout(() => {
    vaultClipboardClearTimer = undefined;
    void Promise.resolve(
      customClear ? customClear() : typeof navigator !== "undefined" ? navigator.clipboard?.writeText?.("") : undefined,
    ).catch(() => undefined);
  }, VAULT_CLIPBOARD_CLEAR_MS);
}

const isFilter = (value: string): value is Filter => FILTERS.some((item) => item.value === value);

const KIND_LABEL = {
  login: "vault.kind.login",
  card: "vault.kind.card",
  contact: "vault.kind.contact",
} as const satisfies Record<VaultItemKind, AppTextKey>;

const NEW_TITLE = {
  login: "vault.newLogin",
  card: "vault.newCard",
  contact: "vault.newContact",
} as const satisfies Record<VaultItemKind, AppTextKey>;

/** Brand names are not translated. */
export const BRAND_NAME: Record<VaultCardBrand, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
};

/** The words in the Visa and Amex marks. They are artwork, so they are not translated. */
const BRAND_MARK = { visa: "VISA", amex: "AMEX" } as const;

const SECRET_TEXT = {
  password: { show: "vault.showPassword", hide: "vault.hidePassword", copy: "vault.copyPassword" },
  number: { show: "vault.showNumber", hide: "vault.hideNumber", copy: "vault.copyNumber" },
  securityCode: { show: "vault.showSecurityCode", hide: "vault.hideSecurityCode", copy: "vault.copySecurityCode" },
} as const satisfies Record<VaultSecretField, { show: AppTextKey; hide: AppTextKey; copy: AppTextKey }>;

const COUNTRY_CODES = [
  "AT",
  "AU",
  "BE",
  "CA",
  "CH",
  "DE",
  "DK",
  "ES",
  "FR",
  "GB",
  "IE",
  "IT",
  "JP",
  "NL",
  "PL",
  "SE",
  "US",
];

const digitsOf = (value: string) => value.replace(/\D/gu, "");

const twoDigits = (value: number) => String(value).padStart(2, "0");
export const expiryText = (month: number, year: number) => `${twoDigits(month)}/${twoDigits(year % 100)}`;

/** `MM/YY` or `MM/YYYY`, or null when the text is not a date. */
function parseExpiry(text: string): { month: number; year: number } | null {
  const match = /^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/u.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const month = Number(match[1]);
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2]);
  return month >= 1 && month <= 12 ? { month, year } : null;
}

type LoginDraft = {
  kind: "login";
  website: string;
  username: string;
  notes: string;
  password: string;
  /** A new two-step setup key. Empty keeps the saved one. */
  twoStepKey: string;
  /** The user removed the saved two-step key. */
  removeTwoStepKey: boolean;
  spaceId: string;
};
type CardDraft = {
  kind: "card";
  label: string;
  nameOnCard: string;
  number: string;
  expiry: string;
  securityCode: string;
  billingContactId: string;
  /** The sites where agents can fill the card with no approval. The user can only remove one. */
  fillSites: string[];
  spaceId: string;
};
type ContactDraft = { kind: "contact"; spaceId: string } & VaultContactFields;
type Draft = LoginDraft | CardDraft | ContactDraft;

const EMPTY_CONTACT: VaultContactFields = {
  label: "",
  fullName: "",
  address: "",
  address2: "",
  city: "",
  region: "",
  postalCode: "",
  country: "",
  phone: "",
  email: "",
};

/** The secret fields of a saved item start empty: the user reveals or replaces them. */
function draftOf(kind: VaultItemKind, item: VaultItemSummary | null): Draft {
  const spaceId = item?.spaceId ?? "";
  if (kind === "login")
    return item?.kind === "login"
      ? {
          kind,
          website: item.website,
          username: item.username,
          notes: item.notes,
          password: "",
          twoStepKey: "",
          removeTwoStepKey: false,
          spaceId,
        }
      : {
          kind,
          website: "",
          username: "",
          notes: "",
          password: "",
          twoStepKey: "",
          removeTwoStepKey: false,
          spaceId,
        };
  if (kind === "card")
    return item?.kind === "card"
      ? {
          kind,
          label: item.label,
          nameOnCard: item.nameOnCard,
          number: "",
          expiry: expiryText(item.expMonth, item.expYear),
          securityCode: "",
          billingContactId: item.billingContactId ?? "",
          fillSites: item.fillSites,
          spaceId,
        }
      : {
          kind,
          label: "",
          nameOnCard: "",
          number: "",
          expiry: "",
          securityCode: "",
          billingContactId: "",
          fillSites: [],
          spaceId,
        };
  if (item?.kind === "contact") {
    const { id: _id, kind: _kind, addedBy: _by, spaceId: _space, ...fields } = item;
    return { kind, spaceId, ...fields };
  }
  return { kind, spaceId, ...EMPTY_CONTACT };
}

/** Whether a draft has the fields that the item needs. A saved secret counts as present. */
function draftReady(draft: Draft, saved: VaultItemSummary | null): boolean {
  if (draft.kind === "login")
    return Boolean(draft.website.trim() && (draft.password || (saved?.kind === "login" && saved.hasPassword)));
  if (draft.kind === "card") {
    const digits = digitsOf(draft.number);
    const numberReady = digits.length >= 12 || (digits.length === 0 && saved?.kind === "card");
    const codeReady = draft.securityCode === "" || /^\d{3,4}$/u.test(draft.securityCode.trim());
    return numberReady && codeReady && parseExpiry(draft.expiry) !== null;
  }
  // The same rule as main: a label alone is not contact info.
  return [draft.fullName, draft.address, draft.phone, draft.email].some((field) => field.trim() !== "");
}

/** An empty secret field keeps the saved value. */
function saveInput(draft: Draft, id: string | null): VaultSaveInput {
  // "" is the owner's general item: no space in particular.
  const spaceId = draft.spaceId === "" ? null : draft.spaceId;
  if (draft.kind === "login")
    return {
      kind: "login",
      id,
      spaceId,
      website: draft.website.trim(),
      username: draft.username.trim(),
      notes: draft.notes,
      password: draft.password === "" ? null : draft.password,
      // Omitted keeps the saved key, and "" removes it.
      ...(draft.removeTwoStepKey
        ? { twoStepKey: "" }
        : draft.twoStepKey.trim()
          ? { twoStepKey: draft.twoStepKey.trim() }
          : {}),
    };
  if (draft.kind === "card") {
    const expiry = parseExpiry(draft.expiry) ?? { month: 0, year: 0 };
    const number = digitsOf(draft.number);
    const securityCode = draft.securityCode.trim();
    return {
      kind: "card",
      id,
      spaceId,
      label: draft.label.trim(),
      nameOnCard: draft.nameOnCard.trim(),
      expMonth: expiry.month,
      expYear: expiry.year,
      billingContactId: draft.billingContactId || null,
      number: number === "" ? null : number,
      securityCode: securityCode === "" ? null : securityCode,
      fillSites: draft.fillSites,
    };
  }
  const { kind: _kind, spaceId: _space, ...fields } = draft;
  return { kind: "contact", id, spaceId, ...fields };
}

function itemMatches(item: VaultItemSummary, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const text =
    item.kind === "login"
      ? [item.website, item.username, item.notes]
      : item.kind === "card"
        ? [item.label, item.nameOnCard, item.last4, item.brand ? BRAND_NAME[item.brand] : ""]
        : [item.label, item.fullName, item.address, item.city, item.email, item.phone];
  return text.some((value) => value.toLowerCase().includes(needle));
}

/**
 * The Vault of the computer that runs the agents, in its server settings: filter tabs with counts,
 * one list, and a dialog to add or edit an item. A list item never carries a password, a card number
 * or a security code; the edit dialog asks for one only when the user shows it.
 */
export function VaultPanel(props: VaultPanelProps) {
  const { t, errorDetails, locale } = useText();
  const [filter, setFilter] = createSignal<Filter>("all");
  const [query, setQuery] = createSignal("");
  const [ui, setUi] = createStore<{
    editing: { kind: VaultItemKind; item: VaultItemSummary | null } | null;
    deleting: VaultItemSummary | null;
    importing: boolean;
    resetting: boolean;
    failure: UserErrorDetails | null;
    notice: string | null;
  }>({ editing: null, deleting: null, importing: false, resetting: false, failure: null, notice: null });

  const regionNames = createMemo(() => new Intl.DisplayNames([locale()], { type: "region" }));
  const countryName = (code: string) => (code ? (regionNames().of(code) ?? code) : "");
  const countries = createMemo(() =>
    COUNTRY_CODES.map((code) => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name)),
  );
  const contactLine = (contact: VaultContactFields) =>
    [contact.address, contact.city, contact.postalCode, countryName(contact.country)].filter(Boolean).join(", ");
  const maskedCard = (card: Pick<VaultCardSummary, "brand" | "last4">) =>
    t("vault.maskedCard", { brand: card.brand ? BRAND_NAME[card.brand] : t("vault.kind.card"), last4: card.last4 });

  const itemTitle = (item: VaultItemSummary) => {
    if (item.kind === "login") return item.website || t("vault.untitledLogin");
    if (item.kind === "card") return item.label || maskedCard(item);
    return item.label || item.fullName || t("vault.untitledContact");
  };
  const itemDetail = (item: VaultItemSummary) => {
    if (item.kind === "login") return item.username || t("vault.noUsername");
    if (item.kind === "card")
      return t("vault.cardSummary", { last4: item.last4, expiry: expiryText(item.expMonth, item.expYear) });
    return contactLine(item) || item.email || item.phone;
  };
  // An item that an agent added names the agent, so the user can find what agents saved.
  const spaceName = (item: VaultItemSummary) => props.spaces?.find((space) => space.id === item.spaceId)?.name;
  const itemSummary = (item: VaultItemSummary) =>
    [
      itemDetail(item),
      spaceName(item) ? t("vault.belongsToSpace", { space: spaceName(item) ?? "" }) : "",
      item.addedBy ? t("vault.addedBy", { agent: item.addedBy }) : "",
    ]
      .filter(Boolean)
      .join(" · ");

  const ready = () => props.state.status === "ready";
  const contacts = () => props.state.items.filter((item): item is VaultContactSummary => item.kind === "contact");
  const count = (kind: Filter) => props.state.items.filter((item) => kind === "all" || item.kind === kind).length;
  const visible = (kind: Filter) =>
    props.state.items.filter((item) => (kind === "all" || item.kind === kind) && itemMatches(item, query()));
  const empty = () => props.state.items.length === 0;

  /** Runs one change of a confirm dialog. A failure stays in the dialog. */
  async function run(action: () => Promise<void>, fallback: AppTextKey = "vault.failed"): Promise<boolean> {
    setUi((draft) => {
      draft.failure = null;
      draft.notice = null;
    });
    try {
      await action();
      return true;
    } catch (error) {
      setUi((draft) => {
        draft.failure = errorDetails(error, t(fallback));
      });
      return false;
    }
  }

  const closeDialogs = () =>
    setUi((draft) => {
      draft.editing = null;
      draft.deleting = null;
      draft.importing = false;
      draft.resetting = false;
      draft.failure = null;
    });

  async function importCsv(): Promise<void> {
    let result: VaultImportResult = null;
    const done = await run(async () => {
      result = await props.onImportCsv();
    });
    const imported: VaultImportResult = result;
    if (!done || imported === null) return;
    const { imported: added, skipped } = imported;
    closeDialogs();
    setUi((draft) => {
      draft.notice = t("vault.importDone", { imported: String(added), skipped: String(skipped) });
    });
  }

  const editingTitle = (editing: { kind: VaultItemKind; item: VaultItemSummary | null }) =>
    editing.item ? itemTitle(editing.item) : t(NEW_TITLE[editing.kind]);

  const openEdit = (kind: VaultItemKind, item: VaultItemSummary | null) =>
    setUi((draft) => {
      draft.failure = null;
      draft.notice = null;
      draft.editing = { kind, item };
    });

  return (
    <div class="vault-panel">
      <Switch>
        <Match when={props.state.status === "unavailable"}>
          <Alert tone="warning" report={false}>
            <AlertIcon>
              <ShieldCheck />
            </AlertIcon>
            <AlertContent>
              <AlertTitle>{t("vault.unavailableTitle")}</AlertTitle>
              <AlertDescription>{t("vault.unavailableDescription")}</AlertDescription>
            </AlertContent>
          </Alert>
        </Match>
        <Match when={props.state.status === "unreadable"}>
          <Alert tone="warning" report={false}>
            <AlertIcon>
              <ShieldCheck />
            </AlertIcon>
            <AlertContent>
              <AlertTitle>{t("vault.unreadableTitle")}</AlertTitle>
              <AlertDescription>{t("vault.unreadableDescription")}</AlertDescription>
            </AlertContent>
            <AlertActions>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setUi((draft) => {
                    draft.failure = null;
                    draft.resetting = true;
                  })
                }
              >
                {t("vault.reset")}
              </Button>
            </AlertActions>
          </Alert>
        </Match>
      </Switch>
      <Show when={ready()}>
        <SlidingTabs.Root value={filter()} onChange={(value) => isFilter(value) && setFilter(value)}>
          <SettingsSection
            title={t("vault.items.title")}
            description={t("vault.items.description")}
            actions={
              <NewItemMenu
                mount={props.menuMount}
                onNew={(kind) => openEdit(kind, null)}
                onImport={() =>
                  setUi((draft) => {
                    draft.failure = null;
                    draft.notice = null;
                    draft.importing = true;
                  })
                }
              />
            }
          >
            <div class="vault-toolbar">
              <SlidingTabs.List aria-label={t("vault.filter.label")}>
                <For each={FILTERS}>
                  {(item) => (
                    <SlidingTabs.Trigger value={item.value}>
                      {t(item.label)} <span class="vault-count">{count(item.value)}</span>
                    </SlidingTabs.Trigger>
                  )}
                </For>
              </SlidingTabs.List>
              <Show when={!empty()}>
                <label class="server-settings-search">
                  <Search aria-hidden="true" />
                  <span class="sr-only">{t("vault.search")}</span>
                  <Input
                    size="sm"
                    type="search"
                    placeholder={t("vault.search")}
                    value={query()}
                    onValueChange={setQuery}
                  />
                </label>
              </Show>
            </div>
            <Show when={ui.notice}>
              {(notice) => (
                <Text variant="caption" tone="muted" role="status">
                  {notice()}
                </Text>
              )}
            </Show>
            <Show when={!ui.editing && !ui.deleting && !ui.importing && ui.failure}>
              {(failure) => (
                <Text tone="danger" variant="caption" role="alert">
                  {failure().message}
                  <ErrorReference reference={failure().reference} />
                </Text>
              )}
            </Show>
            <SlidingTabs.ContentSlot>
              <For each={FILTERS}>
                {(tab) => (
                  <SlidingTabs.Content value={tab.value}>
                    <ItemGroup class="settings-modal-card" surface="subtle" aria-label={t(tab.label)}>
                      <Show
                        when={visible(tab.value).length > 0}
                        fallback={
                          <Item class="server-settings-empty-row">
                            <ItemContent>
                              <ItemDescription>
                                {empty()
                                  ? t("vault.empty")
                                  : query()
                                    ? t("vault.noMatch", { query: query() })
                                    : t(tab.empty)}
                              </ItemDescription>
                            </ItemContent>
                          </Item>
                        }
                      >
                        <For each={visible(tab.value)}>
                          {(item) => (
                            <Item class="settings-modal-row integrations-hub-row">
                              <Button
                                type="button"
                                variant="ghost"
                                class="integrations-hub-hitarea"
                                aria-label={t("vault.edit", { name: itemTitle(item) })}
                                onClick={() => openEdit(item.kind, item)}
                              />
                              <ItemMedia>
                                <ItemLogo item={item} />
                              </ItemMedia>
                              <ItemContent>
                                <ItemTitle class="vault-truncate">{itemTitle(item)}</ItemTitle>
                                <ItemDescription class="vault-truncate">{itemSummary(item)}</ItemDescription>
                              </ItemContent>
                              <ItemActions class="integrations-hub-actions">
                                <ItemMenu
                                  item={item}
                                  title={itemTitle(item)}
                                  address={item.kind === "contact" ? contactLine(item) : ""}
                                  mount={props.menuMount}
                                  onEdit={() => openEdit(item.kind, item)}
                                  onDelete={() =>
                                    setUi((draft) => {
                                      draft.failure = null;
                                      draft.notice = null;
                                      draft.deleting = item;
                                    })
                                  }
                                  onCopySecret={(field) =>
                                    void run(async () => {
                                      await props.onCopy({ id: item.id, field });
                                      scheduleVaultClipboardClear(props.onClearClipboard);
                                    }, "vault.copyFailed")
                                  }
                                  onCopyText={(value) => void run(() => props.onCopyText(value), "vault.copyFailed")}
                                />
                              </ItemActions>
                            </Item>
                          )}
                        </For>
                      </Show>
                    </ItemGroup>
                  </SlidingTabs.Content>
                )}
              </For>
            </SlidingTabs.ContentSlot>
          </SettingsSection>
        </SlidingTabs.Root>
      </Show>
      <Show when={ui.editing}>
        {(editing) => (
          <VaultItemDialog
            kind={editing().kind}
            item={editing().item}
            contacts={contacts()}
            countries={countries()}
            contactLine={contactLine}
            spaces={props.spaces ?? []}
            title={editingTitle(editing())}
            onSave={(input) => props.onSave(input)}
            onReveal={props.onReveal}
            onClose={closeDialogs}
          />
        )}
      </Show>
      <ConfirmDialog
        open={ui.deleting !== null}
        title={t("vault.deleteTitle", { name: ui.deleting ? itemTitle(ui.deleting) : "" })}
        description={t("vault.deleteDescription")}
        confirmLabel={t("common.delete")}
        error={ui.deleting && ui.failure ? <FailureText failure={ui.failure} /> : undefined}
        onCancel={closeDialogs}
        onConfirm={async () => {
          const item = ui.deleting;
          if (item && (await run(() => props.onDelete(item.id)))) closeDialogs();
        }}
      />
      <ConfirmDialog
        open={ui.importing}
        tone="default"
        icon={<Upload />}
        title={t("vault.importTitle")}
        description={t("vault.importDescription")}
        confirmLabel={t("vault.importChoose")}
        error={ui.importing && ui.failure ? <FailureText failure={ui.failure} /> : undefined}
        onCancel={closeDialogs}
        onConfirm={importCsv}
      />
      <ConfirmDialog
        open={ui.resetting}
        title={t("vault.resetTitle")}
        description={t("vault.resetDescription")}
        confirmLabel={t("vault.reset")}
        error={ui.resetting && ui.failure ? <FailureText failure={ui.failure} /> : undefined}
        onCancel={closeDialogs}
        onConfirm={async () => {
          if (await run(() => props.onReset())) closeDialogs();
        }}
      />
    </div>
  );
}

function FailureText(props: { failure: UserErrorDetails }) {
  return (
    <>
      {props.failure.message}
      <ErrorReference reference={props.failure.reference} />
    </>
  );
}

function KindIcon(props: { kind: VaultItemKind }) {
  return (
    <span class="vault-icon" aria-hidden="true">
      <Switch>
        <Match when={props.kind === "login"}>
          <KeyRound />
        </Match>
        <Match when={props.kind === "card"}>
          <CreditCard />
        </Match>
        <Match when={props.kind === "contact"}>
          <UserRound />
        </Match>
      </Switch>
    </span>
  );
}

/** The first letter of a site. No icon is fetched: the page would learn which sites are saved. */
const siteLetter = (website: string) =>
  website
    .trim()
    .replace(/^[a-z]+:\/\//iu, "")
    .replace(/^www\./iu, "")
    .charAt(0)
    .toUpperCase();

function SiteLogo(props: { website: string }) {
  return (
    <span class="vault-logo integration-logo-tile" aria-hidden="true">
      <Show when={siteLetter(props.website)} fallback={<KeyRound />}>
        {(letter) => (/\d/u.test(letter()) ? <Globe2 /> : <span class="vault-letter">{letter()}</span>)}
      </Show>
    </span>
  );
}

/**
 * The card brand on a small card. Lucide has no payment brands, so the marks are drawn here in the
 * brands' fixed colours. An unknown brand shows the generic card icon.
 */
function CardLogo(props: { brand: VaultCardBrand | null }) {
  return (
    <span class="vault-logo vault-card-logo" aria-hidden="true">
      <Switch fallback={<CreditCard />}>
        <Match when={props.brand === "visa"}>
          <svg aria-hidden="true" viewBox="0 0 40 14">
            <text
              x="20"
              y="11.5"
              fill="#1a1f71"
              font-family="Arial, Helvetica, sans-serif"
              font-size="13"
              font-style="italic"
              font-weight="800"
              text-anchor="middle"
            >
              {BRAND_MARK.visa}
            </text>
          </svg>
        </Match>
        <Match when={props.brand === "mastercard"}>
          <svg aria-hidden="true" viewBox="0 0 24 16">
            <circle cx="9" cy="8" r="6" fill="#eb001b" />
            <circle cx="15" cy="8" r="6" fill="#f79e1b" />
            <path d="M12 2.8A6 6 0 0 1 12 13.2 6 6 0 0 1 12 2.8Z" fill="#ff5f00" />
          </svg>
        </Match>
        <Match when={props.brand === "amex"}>
          <svg aria-hidden="true" viewBox="0 0 40 14">
            <rect width="40" height="14" rx="2" fill="#2e77bc" />
            <text
              x="20"
              y="10.5"
              fill="#ffffff"
              font-family="Arial, Helvetica, sans-serif"
              font-size="9"
              font-weight="800"
              text-anchor="middle"
            >
              {BRAND_MARK.amex}
            </text>
          </svg>
        </Match>
      </Switch>
    </span>
  );
}

/** The initials of the person, in the same style as an account avatar. */
function ContactLogo(props: { name: string }) {
  const initials = () => (props.name.trim() ? userInitials({ name: props.name.trim(), email: "" }) : "");
  return (
    <span class="vault-logo vault-avatar" aria-hidden="true">
      <Show when={initials()} fallback={<UserRound />}>
        {initials()}
      </Show>
    </span>
  );
}

function ItemLogo(props: { item: VaultItemSummary }) {
  return (
    <Switch>
      <Match when={props.item.kind === "login" ? props.item : undefined}>
        {(login) => <SiteLogo website={login().website} />}
      </Match>
      <Match when={props.item.kind === "card" ? props.item : undefined}>
        {(card) => <CardLogo brand={card().brand} />}
      </Match>
      <Match when={props.item.kind === "contact" ? props.item : undefined}>
        {(contact) => <ContactLogo name={contact().fullName || contact().label} />}
      </Match>
    </Switch>
  );
}

function DraftLogo(props: { draft: Draft; saved: VaultItemSummary | null }) {
  const draftBrand = (draft: CardDraft) =>
    draft.number ? cardBrand(digitsOf(draft.number)) : props.saved?.kind === "card" ? props.saved.brand : null;
  return (
    <Switch>
      <Match when={props.draft.kind === "login" ? props.draft : undefined}>
        {(login) => <SiteLogo website={login().website} />}
      </Match>
      <Match when={props.draft.kind === "card" ? props.draft : undefined}>
        {(card) => <CardLogo brand={draftBrand(card())} />}
      </Match>
      <Match when={props.draft.kind === "contact" ? props.draft : undefined}>
        {(contact) => <ContactLogo name={contact().fullName || contact().label} />}
      </Match>
    </Switch>
  );
}

/** The ⋯ menu of a row: edit, copy, delete. A secret goes to the clipboard from main. */
function ItemMenu(props: {
  item: VaultItemSummary;
  title: string;
  address: string;
  mount: HTMLElement | undefined;
  onEdit: () => void;
  onDelete: () => void;
  onCopySecret: (field: VaultSecretField) => void;
  onCopyText: (value: string) => void;
}) {
  const { t } = useText();
  const secrets = (): VaultSecretField[] => {
    const item = props.item;
    if (item.kind === "login") return item.hasPassword ? ["password"] : [];
    return item.kind === "card" ? ["number", "securityCode"] : [];
  };
  const username = () => (props.item.kind === "login" ? props.item.username : "");
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4} modal={false}>
      <DropdownMenu.Trigger
        class={`${buttonVariants({ variant: "ghost", size: "icon-sm" })} ui-icon-button`}
        aria-label={t("vault.actionsFor", { name: props.title })}
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal mount={props.mount ?? document.body}>
        <DropdownMenu.Content>
          <DropdownMenu.Item onSelect={() => props.onEdit()}>
            <Pencil aria-hidden="true" />
            {t("common.edit")}
          </DropdownMenu.Item>
          <Show when={username()}>
            {(value) => (
              <DropdownMenu.Item onSelect={() => props.onCopyText(value())}>
                <Copy aria-hidden="true" />
                {t("vault.copyUsername")}
              </DropdownMenu.Item>
            )}
          </Show>
          <For each={secrets()}>
            {(field) => (
              <DropdownMenu.Item onSelect={() => props.onCopySecret(field)}>
                <Copy aria-hidden="true" />
                {t(SECRET_TEXT[field].copy)}
              </DropdownMenu.Item>
            )}
          </For>
          <Show when={props.address}>
            {(address) => (
              <DropdownMenu.Item onSelect={() => props.onCopyText(address())}>
                <Copy aria-hidden="true" />
                {t("vault.copyAddress")}
              </DropdownMenu.Item>
            )}
          </Show>
          <DropdownMenu.Separator />
          <DropdownMenu.Item class="ui-action-menu-danger" onSelect={() => props.onDelete()}>
            <Trash2 aria-hidden="true" />
            {t("common.delete")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** "New item" with the three kinds and the import. */
function NewItemMenu(props: {
  mount: HTMLElement | undefined;
  onNew: (kind: VaultItemKind) => void;
  onImport: () => void;
}) {
  const { t } = useText();
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4}>
      <DropdownMenu.Trigger class={buttonVariants({ variant: "default", size: "sm" })}>
        {t("vault.newItem")}
        <ChevronDown aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal mount={props.mount ?? document.body}>
        <DropdownMenu.Content>
          <For each={["login", "card", "contact"] as const}>
            {(kind) => (
              <DropdownMenu.Item onSelect={() => props.onNew(kind)}>
                <KindIcon kind={kind} />
                {t(KIND_LABEL[kind])}
              </DropdownMenu.Item>
            )}
          </For>
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => props.onImport()}>
            <Upload aria-hidden="true" />
            {t("vault.importMenu")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * A secret field: hidden until the user shows it. For a saved item it starts empty, and the eye
 * button asks for the saved value; an empty field keeps it.
 */
function SecretInput(props: {
  field: VaultSecretField;
  value: string;
  saved: boolean;
  /** False where the saved value cannot be shown (the web client and the phone): the field only replaces it. */
  canReveal: boolean;
  maxlength: number;
  inputMode?: "numeric";
  placeholder?: string;
  onChange: (value: string) => void;
  onReveal: () => Promise<string>;
  onRevealFailed: (error: unknown) => void;
}) {
  const { t } = useText();
  const [shown, setShown] = createSignal(false);
  const [revealing, setRevealing] = createSignal(false);
  const [revealed, setRevealed] = createSignal<string | null>(null);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function hide(): void {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = undefined;
    setShown(false);
    setRevealed(null);
  }

  onCleanup(hide);

  function scheduleAutoHide(): void {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, VAULT_SECRET_REVEAL_MS);
  }

  async function toggle(): Promise<void> {
    if (shown()) {
      hide();
      return;
    }
    if (props.canReveal && props.saved && props.value === "") {
      setRevealing(true);
      try {
        setRevealed(await props.onReveal());
      } catch (error) {
        props.onRevealFailed(error);
        return;
      } finally {
        setRevealing(false);
      }
    }
    setShown(true);
    scheduleAutoHide();
  }
  return (
    <div class="vault-secret">
      <Input
        type={shown() ? "text" : "password"}
        autocomplete="off"
        spellcheck={false}
        inputmode={props.inputMode}
        maxlength={props.maxlength}
        placeholder={props.saved ? t("vault.placeholder.saved") : props.placeholder}
        value={props.value !== "" ? props.value : (revealed() ?? "")}
        onValueChange={(next) => {
          setRevealed(null);
          props.onChange(next);
        }}
      />
      <Show when={props.canReveal || props.value !== ""}>
        <IconButton
          label={t(shown() ? SECRET_TEXT[props.field].hide : SECRET_TEXT[props.field].show)}
          variant="ghost"
          disabled={revealing()}
          onClick={() => void toggle()}
        >
          <Show when={shown()} fallback={<Eye />}>
            <EyeOff />
          </Show>
        </IconButton>
      </Show>
    </div>
  );
}

/**
 * The one field that decides which space an item belongs to: every kind of item has it. "All spaces" is
 * the owner's general item. A space kept separate reads only the items that belong to it.
 */
function BelongsToField(props: { value: string; spaces: readonly VaultSpace[]; onChange: (spaceId: string) => void }) {
  const { t } = useText();
  return (
    <Field label={t("vault.field.belongsTo")} description={t("vault.belongsToHint")} class="vault-wide">
      <NativeSelect value={props.value} onChange={(event) => props.onChange(event.currentTarget.value)}>
        <option value="">{t("vault.belongsToAll")}</option>
        <For each={props.spaces}>{(space) => <option value={space.id}>{space.name}</option>}</For>
      </NativeSelect>
    </Field>
  );
}

/**
 * Add or edit one item in a dialog. The keys screen of the web client and the phone reuses it for cards,
 * with no `onReveal`: a saved number is then never shown, only replaced.
 */
export function VaultItemDialog(props: {
  kind: VaultItemKind;
  item: VaultItemSummary | null;
  title: string;
  contacts: readonly VaultContactSummary[];
  countries: readonly { code: string; name: string }[];
  contactLine: (contact: VaultContactFields) => string;
  spaces: readonly VaultSpace[];
  onSave: (input: VaultSaveInput) => Promise<void>;
  onReveal?: ((request: VaultSecretRequest) => Promise<string>) | undefined;
  onClose: () => void;
}) {
  const { t, errorDetails } = useText();
  const [draft, setDraft] = createSignal<Draft>(untrack(() => draftOf(props.kind, props.item)));
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<UserErrorDetails | null>(null);
  const failureView = () => {
    const current = failure();
    return current ? <FailureText failure={current} /> : null;
  };
  const set = <T extends Draft>(current: T, patch: Partial<T>) => setDraft((): Draft => ({ ...current, ...patch }));
  const loginDraft = () => {
    const current = draft();
    return current.kind === "login" ? current : undefined;
  };
  const cardDraft = () => {
    const current = draft();
    return current.kind === "card" ? current : undefined;
  };
  const contactDraft = () => {
    const current = draft();
    return current.kind === "contact" ? current : undefined;
  };
  const saved = (field: VaultSecretField) => {
    const item = props.item;
    if (field === "password") return item?.kind === "login" && item.hasPassword;
    return item?.kind === "card";
  };
  const savedTwoStepKey = () => props.item?.kind === "login" && props.item.hasTwoStepKey === true;
  const secretProps = (field: VaultSecretField) => ({
    field,
    saved: saved(field),
    onReveal: () => {
      const item = props.item;
      const reveal = props.onReveal;
      return item && reveal ? reveal({ id: item.id, field }) : Promise.resolve("");
    },
    canReveal: props.onReveal !== undefined,
    onRevealFailed: (error: unknown) => setFailure(errorDetails(error, t("vault.revealFailed"))),
  });

  async function submit(): Promise<void> {
    if (saving() || !draftReady(draft(), props.item)) return;
    setSaving(true);
    setFailure(null);
    try {
      await props.onSave(saveInput(draft(), props.item?.id ?? null));
      props.onClose();
    } catch (error) {
      setFailure(errorDetails(error, t("vault.failed")));
    } finally {
      setSaving(false);
    }
  }

  const fields = (): JSX.Element => (
    <Switch>
      <Match when={loginDraft()}>
        {(login) => (
          <div class="vault-fields">
            <Field label={t("vault.field.website")} class="vault-wide">
              <Input
                placeholder={t("vault.placeholder.website")}
                maxlength={VAULT_TEXT_LIMIT}
                value={login().website}
                onValueChange={(website) => set(login(), { website })}
              />
            </Field>
            <Field label={t("vault.field.username")} class="vault-wide">
              <Input
                placeholder={t("vault.placeholder.username")}
                autocomplete="off"
                maxlength={VAULT_TEXT_LIMIT}
                value={login().username}
                onValueChange={(username) => set(login(), { username })}
              />
            </Field>
            <Field label={t("vault.field.password")} class="vault-wide">
              <SecretInput
                {...secretProps("password")}
                maxlength={VAULT_PASSWORD_LIMIT}
                value={login().password}
                onChange={(password) => set(login(), { password })}
              />
            </Field>
            <Field label={t("vault.field.twoStepKey")} description={t("vault.twoStepKeyHint")} class="vault-wide">
              <div class="vault-secret">
                <Input
                  type="password"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={TWO_STEP_KEY_LIMIT}
                  placeholder={
                    savedTwoStepKey() && !login().removeTwoStepKey
                      ? t("vault.placeholder.saved")
                      : t("vault.placeholder.twoStepKey")
                  }
                  value={login().twoStepKey}
                  onValueChange={(twoStepKey) => set(login(), { twoStepKey })}
                />
                <Show when={savedTwoStepKey() && !login().removeTwoStepKey}>
                  <IconButton
                    label={t("vault.removeTwoStepKey")}
                    variant="ghost"
                    onClick={() => set(login(), { twoStepKey: "", removeTwoStepKey: true })}
                  >
                    <Trash2 />
                  </IconButton>
                </Show>
              </div>
            </Field>
            <Field label={t("vault.field.notes")} class="vault-wide">
              <Textarea
                rows={2}
                maxlength={VAULT_NOTES_LIMIT}
                value={login().notes}
                onInput={(event) => set(login(), { notes: event.currentTarget.value })}
              />
            </Field>
          </div>
        )}
      </Match>
      <Match when={cardDraft()}>
        {(card) => (
          <div class="vault-fields">
            <Field label={t("vault.field.label")} class="vault-wide">
              <Input
                placeholder={t("vault.placeholder.cardLabel")}
                maxlength={VAULT_TEXT_LIMIT}
                value={card().label}
                onValueChange={(label) => set(card(), { label })}
              />
            </Field>
            <Field label={t("vault.field.nameOnCard")} class="vault-wide">
              <Input
                autocomplete="off"
                maxlength={VAULT_TEXT_LIMIT}
                value={card().nameOnCard}
                onValueChange={(nameOnCard) => set(card(), { nameOnCard })}
              />
            </Field>
            <Field label={t("vault.field.number")} class="vault-wide">
              <SecretInput
                {...secretProps("number")}
                inputMode="numeric"
                maxlength={23}
                placeholder="1234 5678 9012 3456"
                value={card().number}
                onChange={(number) => set(card(), { number })}
              />
            </Field>
            <Field label={t("vault.field.expiry")}>
              <Input
                inputmode="numeric"
                maxlength={7}
                placeholder={t("vault.placeholder.expiry")}
                value={card().expiry}
                onValueChange={(expiry) => set(card(), { expiry })}
              />
            </Field>
            <Field label={t("vault.field.securityCode")}>
              <SecretInput
                {...secretProps("securityCode")}
                inputMode="numeric"
                maxlength={4}
                value={card().securityCode}
                onChange={(securityCode) => set(card(), { securityCode })}
              />
            </Field>
            <Show when={props.contacts.length > 0}>
              <Field label={t("vault.field.billing")} class="vault-wide">
                <NativeSelect
                  value={card().billingContactId}
                  onChange={(event) => set(card(), { billingContactId: event.currentTarget.value })}
                >
                  <option value="">{t("vault.billingNone")}</option>
                  <For each={props.contacts}>
                    {(contact) => (
                      <option value={contact.id}>
                        {[contact.label || contact.fullName, props.contactLine(contact)].filter(Boolean).join(" · ")}
                      </option>
                    )}
                  </For>
                </NativeSelect>
              </Field>
            </Show>
            <Show when={card().fillSites.length > 0}>
              <fieldset class="vault-wide vault-fill-sites">
                <legend class="ui-label">{t("vault.field.fillSites")}</legend>
                <ul class="vault-sites">
                  <For each={card().fillSites}>
                    {(site) => (
                      <li class="vault-site">
                        <span class="vault-truncate">{site}</span>
                        <IconButton
                          label={t("vault.removeSite", { site })}
                          variant="ghost"
                          onClick={() => set(card(), { fillSites: card().fillSites.filter((kept) => kept !== site) })}
                        >
                          <X />
                        </IconButton>
                      </li>
                    )}
                  </For>
                </ul>
              </fieldset>
            </Show>
          </div>
        )}
      </Match>
      <Match when={contactDraft()}>
        {(contact) => (
          <div class="vault-fields">
            <Field label={t("vault.field.label")}>
              <Input
                placeholder={t("vault.placeholder.contactLabel")}
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().label}
                onValueChange={(label) => set(contact(), { label })}
              />
            </Field>
            <Field label={t("vault.field.fullName")}>
              <Input
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().fullName}
                onValueChange={(fullName) => set(contact(), { fullName })}
              />
            </Field>
            <Field label={t("vault.field.address")} class="vault-wide">
              <Input
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().address}
                onValueChange={(address) => set(contact(), { address })}
              />
            </Field>
            <Field label={t("vault.field.address2")} class="vault-wide">
              <Input
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().address2}
                onValueChange={(address2) => set(contact(), { address2 })}
              />
            </Field>
            <Field label={t("vault.field.city")}>
              <Input
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().city}
                onValueChange={(city) => set(contact(), { city })}
              />
            </Field>
            <Field label={t("vault.field.region")}>
              <Input
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().region}
                onValueChange={(region) => set(contact(), { region })}
              />
            </Field>
            <Field label={t("vault.field.postalCode")}>
              <Input
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().postalCode}
                onValueChange={(postalCode) => set(contact(), { postalCode })}
              />
            </Field>
            <Field label={t("vault.field.country")}>
              <NativeSelect
                value={contact().country}
                onChange={(event) => set(contact(), { country: event.currentTarget.value })}
              >
                <option value="">{t("vault.chooseCountry")}</option>
                <For each={props.countries}>{(country) => <option value={country.code}>{country.name}</option>}</For>
              </NativeSelect>
            </Field>
            <Field label={t("vault.field.phone")}>
              <Input
                type="tel"
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().phone}
                onValueChange={(phone) => set(contact(), { phone })}
              />
            </Field>
            <Field label={t("vault.field.email")}>
              <Input
                type="email"
                maxlength={VAULT_TEXT_LIMIT}
                value={contact().email}
                onValueChange={(email) => set(contact(), { email })}
              />
            </Field>
          </div>
        )}
      </Match>
    </Switch>
  );

  return (
    <FormDialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      class="vault-dialog"
      title={
        <span class="vault-dialog-heading">
          <DraftLogo draft={draft()} saved={props.item} />
          {props.title}
        </span>
      }
      error={failureView()}
      busy={saving()}
      submitLabel={t("common.save")}
      submitDisabled={!draftReady(draft(), props.item)}
      onSubmit={() => void submit()}
    >
      {fields()}
      <Show when={props.spaces.length > 0}>
        <div class="vault-fields">
          <BelongsToField
            value={draft().spaceId}
            spaces={props.spaces}
            onChange={(spaceId) => setDraft((current): Draft => ({ ...current, spaceId }))}
          />
        </div>
      </Show>
    </FormDialog>
  );
}
