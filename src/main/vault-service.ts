// The Vault of this computer: logins, payment cards and contact info that the user saves in Server
// settings. Agents fill logins through the `PasswordVault` port (`openbot:` IDs) and cards and contact
// info through `VaultItems`; neither port gives an agent a password, a card number or a security code.
// Agents can also add and change items through `VaultItems`, but cannot set a secret.

import { randomInt, randomUUID } from "node:crypto";
import {
  cardBrand,
  VAULT_FILL_SITE_LIMIT,
  VAULT_NOTES_LIMIT,
  VAULT_PASSWORD_LIMIT,
  VAULT_TEXT_LIMIT,
  type VaultContactFields,
  type VaultImportResult,
  type VaultItemSummary,
  type VaultSaveInput,
  type VaultSecretRequest,
  type VaultState,
  type VaultStatus,
} from "@openbot/contracts/ipc";
import { normalizeTwoStepKey, parseTwoStepKey, twoStepCode, twoStepKeySecret } from "@openbot/contracts/two-step-code";
import { type SourceMessages, sourceText } from "@openbot/i18n/source";
import { registerSecretValues } from "@openbot/logging";
import { Effect } from "effect";
import { type PasswordVault, PasswordVaultError, websiteMatchesOrigin, websiteUrl } from "../backend/password-vault";
import {
  type VaultAgentChange,
  type VaultAgentResult,
  type VaultCardSecret,
  type VaultItems,
  type VaultScope,
  type VaultTypedLogin,
  vaultItemVisible,
} from "../backend/vault-items";
import { parseLoginCsv } from "./vault-csv";
import { decodeVaultSaveInput, vaultWebsite } from "./vault-inputs";
import type { StoredCard, StoredContact, StoredLogin, VaultRecord, VaultStore } from "./vault-store";

type VaultErrorKey = Extract<keyof SourceMessages, `error.vault.${string}`>;

function vaultError(key: VaultErrorKey): PasswordVaultError {
  return new PasswordVaultError({ cause: new Error(sourceText(key)) });
}

/** For a change function: the store turns the thrown error into a `PasswordVaultError`. */
function refuse(key: VaultErrorKey): never {
  throw new Error(sourceText(key));
}

/**
 * Registers every secret of `record` for log redaction, in one pattern rebuild. A card number is
 * also redacted as the page may show it, in groups of four. The security code is not registered:
 * a three-digit pattern would remove numbers from every log line. It reaches only the page.
 */
function registerSecrets(record: VaultRecord): void {
  registerSecretValues(
    record.logins.map((login) => login.password),
    { allowShort: true },
  );
  registerSecretValues(
    record.logins.flatMap((login) => {
      const secret = login.twoStepKey ? twoStepKeySecret(login.twoStepKey) : null;
      return secret ? [secret] : [];
    }),
  );
  registerSecretValues(
    record.cards.flatMap(({ number }) => [
      number,
      number.replace(/(\d{4})(?=\d)/gu, "$1 "),
      number.replace(/(\d{4})(?=\d)/gu, "$1-"),
    ]),
  );
}

function loginTitle(website: string): string {
  return websiteUrl(website)?.hostname ?? website;
}

/** The host and port of a saved website. `www.example.com` is the same host as `example.com`. */
function loginHost(website: string): string | undefined {
  return websiteUrl(website)?.host.replace(/^www\./u, "");
}

/**
 * The agent that added an item and the space it is kept for, both kept when the user or another agent
 * changes it. A new item takes `newSpaceId`: the space of a separate space's agent, or none.
 */
function origin(
  existing: { addedBy?: string; spaceId?: string } | undefined,
  addedBy: string | undefined,
  newSpaceId?: string,
): { addedBy?: string; spaceId?: string } {
  const name = existing ? existing.addedBy : addedBy;
  const space = existing ? existing.spaceId : newSpaceId;
  return { ...(name === undefined ? {} : { addedBy: name }), ...(space === undefined ? {} : { spaceId: space }) };
}

/** The space that a new item of an agent is kept for: its own space when that space is separate. */
function newItemSpace(scope: VaultScope): string | undefined {
  return scope.isolated ? scope.spaceId : undefined;
}

/** Whether the item `id` of any kind is in reach of `scope`. */
function itemInReach(record: VaultRecord, id: string, scope: VaultScope): boolean {
  const kept = [...record.logins, ...record.cards, ...record.contacts].find((item) => item.id === id);
  return kept !== undefined && vaultItemVisible(kept.spaceId, scope);
}

const PASSWORD_SETS = ["abcdefghijkmnopqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "!#$%&*+-=?@^_"];

/** 24 characters from a secure source, with at least one of each kind. */
export function generatePassword(length = 24): string {
  const all = PASSWORD_SETS.join("");
  const pick = (set: string) => set[randomInt(set.length)] ?? "";
  const chars = [...PASSWORD_SETS.map(pick), ...Array.from({ length: length - PASSWORD_SETS.length }, () => pick(all))];
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1);
    [chars[index], chars[other]] = [chars[other] ?? "", chars[index] ?? ""];
  }
  return chars.join("");
}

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

/** `saved` with each field that `given` has over it. */
function mergeContact(
  saved: VaultContactFields,
  given: Extract<VaultAgentChange, { kind: "contact" }>["fields"],
): VaultContactFields {
  return {
    label: given.label ?? saved.label,
    fullName: given.fullName ?? saved.fullName,
    address: given.address ?? saved.address,
    address2: given.address2 ?? saved.address2,
    city: given.city ?? saved.city,
    region: given.region ?? saved.region,
    postalCode: given.postalCode ?? saved.postalCode,
    country: given.country ?? saved.country,
    phone: given.phone ?? saved.phone,
    email: given.email ?? saved.email,
  };
}

/** The name that the user knows an item by. It holds no secret: a card shows its last four digits only. */
function itemName(record: VaultRecord, id: string): VaultAgentResult | null {
  const login = record.logins.find((item) => item.id === id);
  if (login) return { id, kind: "login", name: loginTitle(login.website) };
  const card = record.cards.find((item) => item.id === id);
  if (card) return { id, kind: "card", name: card.label || `•••• ${card.number.slice(-4)}` };
  const contact = record.contacts.find((item) => item.id === id);
  if (contact)
    return { id, kind: "contact", name: contact.label || contact.fullName || contact.email || contact.address };
  return null;
}

/**
 * The settings-page input for an agent's change: the saved values, with the fields the agent gave
 * over them. Secrets stay null, so the saved ones are kept. The same decoder then checks it.
 */
function agentSaveInput(record: VaultRecord, change: VaultAgentChange): VaultSaveInput {
  const find = <T extends { id: string }>(items: readonly T[], id: string): T =>
    items.find((item) => item.id === id) ?? refuse("error.vault.itemMissing");
  switch (change.kind) {
    case "contact": {
      const existing = change.id === undefined ? undefined : find(record.contacts, change.id);
      const fields = mergeContact(existing ?? EMPTY_CONTACT, change.fields);
      return decodeVaultSaveInput({ kind: "contact", id: existing?.id ?? null, ...fields });
    }
    case "login": {
      const existing = find(record.logins, change.id);
      return decodeVaultSaveInput({
        kind: "login",
        id: existing.id,
        website: existing.website,
        username: change.username ?? existing.username,
        notes: existing.notes,
        password: null,
      });
    }
    case "card": {
      const existing = find(record.cards, change.id);
      return decodeVaultSaveInput({
        kind: "card",
        id: existing.id,
        label: change.label ?? existing.label,
        nameOnCard: change.nameOnCard ?? existing.nameOnCard,
        expMonth: change.expMonth ?? existing.expMonth,
        expYear: change.expYear ?? existing.expYear,
        billingContactId: change.billingContactId === undefined ? existing.billingContactId : change.billingContactId,
        number: null,
        securityCode: null,
      });
    }
  }
}

function summary(record: VaultRecord): VaultItemSummary[] {
  return [
    ...record.logins.map(
      (login): VaultItemSummary => ({
        id: login.id,
        ...origin(login, undefined),
        kind: "login",
        website: login.website,
        username: login.username,
        notes: login.notes,
        hasPassword: login.password.length > 0,
        hasTwoStepKey: Boolean(login.twoStepKey),
      }),
    ),
    ...record.cards.map(
      (card): VaultItemSummary => ({
        id: card.id,
        ...origin(card, undefined),
        kind: "card",
        label: card.label,
        nameOnCard: card.nameOnCard,
        brand: cardBrand(card.number),
        last4: card.number.slice(-4),
        expMonth: card.expMonth,
        expYear: card.expYear,
        billingContactId: card.billingContactId,
        fillSites: (card.fillSites ?? []).map(({ page }) => page),
      }),
    ),
    ...record.contacts.map((contact): VaultItemSummary => ({ ...contact, kind: "contact" })),
  ];
}

function replaceOrAdd<T extends { id: string }>(items: readonly T[], item: T): T[] {
  return items.some(({ id }) => id === item.id)
    ? items.map((current) => (current.id === item.id ? item : current))
    : [...items, item];
}

/** The CSV file that `importCsv` reads, in bytes. A password export of thousands of logins fits. */
export const VAULT_CSV_LIMIT = 4 * 1024 * 1024;

export interface VaultServiceOptions {
  store: VaultStore;
  /** False on Linux without a keyring: nothing can be encrypted, so nothing is saved. */
  canPersist: () => boolean;
}

export class VaultService {
  readonly #store: VaultStore;
  readonly #canPersist: () => boolean;
  #status: VaultStatus = "ready";
  readonly #listeners = new Set<(state: VaultState) => void>();

  constructor(options: VaultServiceOptions) {
    this.#store = options.store;
    this.#canPersist = options.canPersist;
  }

  readonly load = Effect.fn("VaultService.load")(function* (this: VaultService) {
    if (!this.#canPersist()) {
      this.#status = "unavailable";
      return;
    }
    const readable = yield* this.#store.load();
    this.#status = readable ? "ready" : "unreadable";
    registerSecrets(this.#store.read());
  });

  state(): VaultState {
    return { status: this.#status, items: this.#status === "ready" ? summary(this.#store.read()) : [] };
  }

  onChanged(listener: (state: VaultState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly save = Effect.fn("VaultService.save")(function* (this: VaultService, input: VaultSaveInput) {
    yield* this.#change((record) => {
      const next = this.#put(record, input, undefined);
      // The owner's "Belongs to": omitted keeps the saved space, null makes the item general.
      return input.spaceId === undefined ? next.record : this.#belongTo(next.record, next.id, input.spaceId);
    });
    return this.state();
  });

  readonly delete = Effect.fn("VaultService.delete")(function* (this: VaultService, id: string) {
    yield* this.#change((record) =>
      itemName(record, id) ? this.#without(record, id) : refuse("error.vault.itemMissing"),
    );
    return this.state();
  });

  /** A saved password, card number or security code, for the user who asked to see or copy it. */
  reveal({ id, field }: VaultSecretRequest): string {
    this.#requireReady();
    const record = this.#store.read();
    if (field === "password") {
      const login = record.logins.find((item) => item.id === id);
      if (login) return login.password;
    } else {
      const card = record.cards.find((item) => item.id === id);
      if (card) return field === "number" ? card.number : card.securityCode;
    }
    return refuse("error.vault.itemMissing");
  }

  /**
   * Adds the logins of a CSV export. A row is skipped when its website is not HTTPS, it has no
   * password, or the same login is already saved.
   */
  readonly importCsv = Effect.fn("VaultService.importCsv")(function* (this: VaultService, source: string) {
    const parsed = yield* Effect.try({
      try: () => parseLoginCsv(source),
      catch: (cause) => new PasswordVaultError({ cause }),
    });
    let imported = 0;
    let skipped = parsed.otherRows;
    yield* this.#change((record) => {
      const logins = [...record.logins];
      imported = 0;
      skipped = parsed.otherRows;
      for (const row of parsed.logins) {
        const website = vaultWebsite(row.website);
        const valid =
          website !== null &&
          row.password.trim().length > 0 &&
          website.length <= VAULT_TEXT_LIMIT &&
          row.username.length <= VAULT_TEXT_LIMIT &&
          row.password.length <= VAULT_PASSWORD_LIMIT;
        // A key that is not a TOTP setup key, such as a Steam code, is left out; the login still imports.
        const twoStepKey = row.twoStepKey && normalizeTwoStepKey(row.twoStepKey);
        const duplicateIndex = valid
          ? logins.findIndex(
              (login) =>
                loginTitle(login.website) === loginTitle(website) &&
                login.username === row.username &&
                login.password === row.password,
            )
          : -1;
        const duplicate = duplicateIndex >= 0 ? logins[duplicateIndex] : undefined;
        // A login imported before this file had two-step keys gets the key of the same row.
        if (duplicate && twoStepKey && !duplicate.twoStepKey) {
          logins[duplicateIndex] = { ...duplicate, twoStepKey };
          imported += 1;
          continue;
        }
        if (!valid || duplicate) {
          skipped += 1;
          continue;
        }
        logins.push({
          id: randomUUID(),
          website,
          username: row.username,
          password: row.password,
          notes: row.notes.slice(0, VAULT_NOTES_LIMIT),
          ...(twoStepKey ? { twoStepKey } : {}),
        });
        imported += 1;
      }
      return imported > 0 ? { ...record, logins } : record;
    });
    const result: VaultImportResult = { imported, skipped, state: this.state() };
    return result;
  });

  /** Removes the Vault file and every item. The only way out of `unreadable`. */
  readonly reset = Effect.fn("VaultService.reset")(function* (this: VaultService) {
    if (!this.#canPersist()) {
      this.#status = "unavailable";
      return this.state();
    }
    yield* this.#store.clear();
    this.#status = "ready";
    this.#emit();
    return this.state();
  });

  /** The built-in logins, for the password vault router under the `openbot:` prefix. */
  readonly logins: PasswordVault = {
    connected: () => this.#status === "ready" && this.#store.read().logins.length > 0,
    loginsFor: (origin, scope) =>
      Effect.sync(() => {
        if (this.#status !== "ready") return null;
        return this.#store
          .read()
          .logins.filter((login) => vaultItemVisible(login.spaceId, scope))
          .filter((login) => websiteMatchesOrigin({ url: login.website, autofill: "anywhere" }, origin))
          .map((login) => ({
            id: login.id,
            title: loginTitle(login.website),
            username: login.username || null,
            hasOneTimePassword: Boolean(login.twoStepKey),
          }));
      }),
    secretFor: (loginId, origin, kind, scope) =>
      Effect.gen({ self: this }, function* () {
        if (this.#status !== "ready") return null;
        const login = this.#store.read().logins.find((item) => item.id === loginId);
        if (!login || !vaultItemVisible(login.spaceId, scope)) return null;
        if (!websiteMatchesOrigin({ url: login.website, autofill: "anywhere" }, origin)) return null;
        if (kind === "password") return login.password || null;
        // The current code of the saved two-step key. It goes to the page only.
        const key = login.twoStepKey ? parseTwoStepKey(login.twoStepKey) : null;
        if (!key) return null;
        return yield* Effect.tryPromise({
          try: () => twoStepCode(key, Date.now()),
          catch: (cause) => new PasswordVaultError({ cause }),
        });
      }),
  };

  readonly #agentSave = Effect.fn("VaultService.agentSave")(function* (
    this: VaultService,
    change: VaultAgentChange,
    addedBy: string | undefined,
    scope: VaultScope,
  ) {
    // The change runs inside the store's write, so the result is kept here.
    const outcome: { saved: (VaultAgentResult & { created: boolean }) | null } = { saved: null };
    yield* this.#change((record) => {
      // An item out of reach of the agent's scope is an item that does not exist for it.
      if (change.id !== undefined && !itemInReach(record, change.id, scope)) return refuse("error.vault.itemMissing");
      const input = agentSaveInput(record, change);
      const next = this.#put(record, input, addedBy, newItemSpace(scope));
      const named = itemName(next.record, next.id);
      outcome.saved = named && { ...named, created: input.id === null };
      return next.record;
    });
    return outcome.saved ?? (yield* vaultError("error.vault.itemMissing"));
  });

  readonly #agentDelete = Effect.fn("VaultService.agentDelete")(function* (
    this: VaultService,
    id: string,
    scope: VaultScope,
  ) {
    const outcome: { deleted: VaultAgentResult | null } = { deleted: null };
    yield* this.#change((record) => {
      outcome.deleted = itemInReach(record, id, scope) ? itemName(record, id) : null;
      return outcome.deleted ? this.#without(record, id) : record;
    });
    return outcome.deleted;
  });

  /** Lets agents fill `cardId` on `page` into fields in `frames`, next to what the owner approved before. */
  readonly #approveCardFill = Effect.fn("VaultService.approveCardFill")(function* (
    this: VaultService,
    cardId: string,
    page: string,
    frames: readonly string[],
    scope: VaultScope,
  ) {
    yield* this.#change((record) => {
      const card = this.#find(record.cards, cardId);
      if (!vaultItemVisible(card.spaceId, scope)) return refuse("error.vault.itemMissing");
      const sites = card.fillSites ?? [];
      const known = sites.find((entry) => entry.page === page)?.frames ?? [];
      const site = { page, frames: [...new Set([...known, ...frames])] };
      // The newest approval goes last, so the limit drops the oldest one.
      const fillSites = [...sites.filter((entry) => entry.page !== page), site].slice(-VAULT_FILL_SITE_LIMIT);
      return { ...record, cards: replaceOrAdd(record.cards, { ...card, fillSites }) };
    });
  });

  readonly #saveTypedLogin = Effect.fn("VaultService.saveTypedLogin")(function* (
    this: VaultService,
    login: VaultTypedLogin,
    addedBy: string | undefined,
    scope: VaultScope,
  ) {
    const website = vaultWebsite(login.origin);
    if (!website || login.username.length > VAULT_TEXT_LIMIT) return yield* vaultError("error.vault.websiteInvalid");
    if (!login.password.trim() || login.password.length > VAULT_PASSWORD_LIMIT)
      return yield* vaultError("error.vault.passwordRequired");
    const username = login.username.trim();
    const outcome: { saved: (VaultAgentResult & { created: boolean; changed: boolean }) | null } = { saved: null };
    yield* this.#change((record) => {
      const matches = record.logins.filter(
        (item) =>
          vaultItemVisible(item.spaceId, scope) &&
          item.username === username &&
          websiteMatchesOrigin({ url: item.website, autofill: "anywhere" }, website),
      );
      // Only a login for this host gets the new password. A login for another host of the site, such as
      // status.example.com for billing.example.com, can be another account: it stays, and this login
      // is added. When that login has this password, it already fills here, and nothing is added.
      const existing =
        matches.find((item) => loginHost(item.website) === loginHost(website)) ??
        matches.find((item) => item.password === login.password);
      if (existing?.password === login.password) {
        outcome.saved = {
          id: existing.id,
          kind: "login",
          name: loginTitle(existing.website),
          created: false,
          changed: false,
        };
        return record;
      }
      // The host alone, as the user types a website in the Vault page.
      const host = websiteUrl(website)?.host ?? website;
      const stored: StoredLogin = existing
        ? { ...existing, password: login.password }
        : {
            id: randomUUID(),
            website: host,
            username,
            password: login.password,
            notes: "",
            ...origin(undefined, addedBy, newItemSpace(scope)),
          };
      outcome.saved = {
        id: stored.id,
        kind: "login",
        name: loginTitle(stored.website),
        created: !existing,
        changed: true,
      };
      return { ...record, logins: replaceOrAdd(record.logins, stored) };
    });
    return outcome.saved ?? (yield* vaultError("error.vault.itemMissing"));
  });

  /** The cards and contact info, for the browser tools. */
  readonly items: VaultItems = {
    ready: () => this.#status === "ready",
    hasCards: (scope) =>
      this.#status === "ready" && this.#store.read().cards.some((card) => vaultItemVisible(card.spaceId, scope)),
    hasContacts: (scope) =>
      this.#status === "ready" &&
      this.#store.read().contacts.some((contact) => vaultItemVisible(contact.spaceId, scope)),
    listForAgent: (scope) => {
      if (this.#status !== "ready") return { logins: [], cards: [], contacts: [] };
      const record = this.#store.read();
      return {
        logins: record.logins
          .filter((login) => vaultItemVisible(login.spaceId, scope))
          .map((login) => ({
            id: login.id,
            website: login.website,
            username: login.username,
            hasTwoStepKey: Boolean(login.twoStepKey),
            ...(login.addedBy === undefined ? {} : { addedBy: login.addedBy }),
          })),
        cards: record.cards
          .filter((card) => vaultItemVisible(card.spaceId, scope))
          .map((card) => ({
            id: card.id,
            label: card.label,
            nameOnCard: card.nameOnCard,
            brand: cardBrand(card.number),
            last4: card.number.slice(-4),
            expiry: `${String(card.expMonth).padStart(2, "0")}/${card.expYear}`,
            hasSecurityCode: card.securityCode !== "",
            billingContactId: card.billingContactId,
            ...(card.addedBy === undefined ? {} : { addedBy: card.addedBy }),
          })),
        contacts: record.contacts
          .filter((contact) => vaultItemVisible(contact.spaceId, scope))
          .map(({ spaceId: _space, ...contact }) => ({ ...contact })),
      };
    },
    cardSecret: (cardId, scope): VaultCardSecret | null => {
      if (this.#status !== "ready") return null;
      const card = this.#store.read().cards.find((item) => item.id === cardId);
      return card && vaultItemVisible(card.spaceId, scope)
        ? {
            number: card.number,
            securityCode: card.securityCode,
            expMonth: card.expMonth,
            expYear: card.expYear,
            nameOnCard: card.nameOnCard,
          }
        : null;
    },
    cardFillApproved: (cardId, page, frames, scope) => {
      if (this.#status !== "ready") return false;
      const card = this.#store.read().cards.find((item) => item.id === cardId);
      if (!card || !vaultItemVisible(card.spaceId, scope)) return false;
      const site = card.fillSites?.find((entry) => entry.page === page);
      return site !== undefined && frames.every((frame) => site.frames.includes(frame));
    },
    approveCardFill: (cardId, page, frames, scope) => this.#approveCardFill(cardId, page, frames, scope),
    save: (change, addedBy, scope) => this.#agentSave(change, addedBy, scope),
    delete: (id, scope) => this.#agentDelete(id, scope),
    saveLogin: (login, addedBy, scope) => this.#saveTypedLogin(login, addedBy, scope),
    saveGenerated: (login, addedBy, scope) => this.#saveGenerated(login, addedBy, scope),
    saveTwoStepKey: (loginId, key, scope) => this.#saveTwoStepKey(loginId, key, scope),
  };

  /**
   * Keeps the two-step setup key that a page showed on the login `loginId`, which the agent made or may
   * see. The key is checked as a TOTP key and never goes back to the agent: the browser types the
   * current code from the Vault (`submit_secret` with method=authenticator and this login).
   */
  readonly #saveTwoStepKey = Effect.fn("VaultService.saveTwoStepKey")(function* (
    this: VaultService,
    loginId: string,
    key: string,
    scope: VaultScope,
  ) {
    const normalized = normalizeTwoStepKey(key);
    if (!normalized) return yield* vaultError("error.vault.twoStepKeyInvalid");
    registerSecretValues([key, normalized]);
    const outcome: { saved: (VaultAgentResult & { created: boolean }) | null } = { saved: null };
    yield* this.#change((record) => {
      const existing = record.logins.find((item) => item.id === loginId && vaultItemVisible(item.spaceId, scope));
      // A login of the owner that already has a key keeps it: an agent may add a key to its own logins or
      // to one with none, never swap the key that guards the owner's account.
      if (!existing || (existing.twoStepKey && existing.addedBy === undefined)) return record;
      outcome.saved = { id: existing.id, kind: "login", name: loginTitle(existing.website), created: false };
      return { ...record, logins: replaceOrAdd(record.logins, { ...existing, twoStepKey: normalized }) };
    });
    return outcome.saved ?? (yield* vaultError("error.vault.itemMissing"));
  });

  /**
   * A new login with a password that the host makes (24 characters from a secure source, with every
   * kind of character). The agent never reads it: the browser types it from the Vault. A login that
   * already exists for the site and username is left as it is, and the agent is told so.
   */
  readonly #saveGenerated = Effect.fn("VaultService.saveGenerated")(function* (
    this: VaultService,
    login: { origin: string; username: string },
    addedBy: string | undefined,
    scope: VaultScope,
  ) {
    const website = vaultWebsite(login.origin);
    const username = login.username.trim();
    if (!website || username.length > VAULT_TEXT_LIMIT) return yield* vaultError("error.vault.websiteInvalid");
    const password = generatePassword();
    registerSecretValues([password]);
    const outcome: { saved: (VaultAgentResult & { created: boolean }) | null } = { saved: null };
    yield* this.#change((record) => {
      const existing = record.logins.find(
        (item) =>
          vaultItemVisible(item.spaceId, scope) &&
          item.username === username &&
          websiteMatchesOrigin({ url: item.website, autofill: "anywhere" }, website),
      );
      if (existing) {
        outcome.saved = { id: existing.id, kind: "login", name: loginTitle(existing.website), created: false };
        return record;
      }
      const host = websiteUrl(website)?.host ?? website;
      const stored: StoredLogin = {
        id: randomUUID(),
        website: host,
        username,
        password,
        notes: "",
        ...origin(undefined, addedBy, newItemSpace(scope)),
      };
      outcome.saved = { id: stored.id, kind: "login", name: loginTitle(stored.website), created: true };
      return { ...record, logins: replaceOrAdd(record.logins, stored) };
    });
    return outcome.saved ?? (yield* vaultError("error.vault.itemMissing"));
  });

  /** A space that was deleted takes the items kept for it. */
  readonly removeSpaceItems = Effect.fn("VaultService.removeSpaceItems")(function* (
    this: VaultService,
    spaceId: string,
  ) {
    if (this.#status !== "ready") return;
    yield* this.#change((record) => ({
      logins: record.logins.filter((item) => item.spaceId !== spaceId),
      cards: record.cards.filter((item) => item.spaceId !== spaceId),
      contacts: record.contacts.filter((item) => item.spaceId !== spaceId),
    }));
  });

  /** `record` with `input` added or changed, and the id of that item. */
  #put(
    record: VaultRecord,
    input: VaultSaveInput,
    addedBy: string | undefined,
    newSpaceId?: string,
  ): { record: VaultRecord; id: string } {
    switch (input.kind) {
      case "login": {
        const login = this.#login(record, input, addedBy, newSpaceId);
        return { record: { ...record, logins: replaceOrAdd(record.logins, login) }, id: login.id };
      }
      case "card": {
        const card = this.#card(record, input, addedBy, newSpaceId);
        return { record: { ...record, cards: replaceOrAdd(record.cards, card) }, id: card.id };
      }
      case "contact": {
        const { kind: _kind, id, spaceId: _space, ...fields } = input;
        const existing = id === null ? undefined : this.#find(record.contacts, id);
        const contact: StoredContact = {
          ...fields,
          id: existing?.id ?? randomUUID(),
          ...origin(existing, addedBy, newSpaceId),
        };
        return { record: { ...record, contacts: replaceOrAdd(record.contacts, contact) }, id: contact.id };
      }
    }
  }

  /** `record` with the item `id` kept for `spaceId`, or for nobody in particular when it is null. */
  #belongTo(record: VaultRecord, id: string, spaceId: string | null): VaultRecord {
    const move = <T extends { id: string; spaceId?: string }>(items: readonly T[]): T[] =>
      items.map((item) => {
        if (item.id !== id) return item;
        const moved = { ...item };
        if (spaceId === null) delete moved.spaceId;
        else Object.assign(moved, { spaceId });
        return moved;
      });
    return { logins: move(record.logins), cards: move(record.cards), contacts: move(record.contacts) };
  }

  #without(record: VaultRecord, id: string): VaultRecord {
    return {
      logins: record.logins.filter((login) => login.id !== id),
      // A card that names the removed contact as its billing address keeps no reference to it.
      cards: record.cards
        .filter((card) => card.id !== id)
        .map((card) => (card.billingContactId === id ? { ...card, billingContactId: null } : card)),
      contacts: record.contacts.filter((contact) => contact.id !== id),
    };
  }

  #login(
    record: VaultRecord,
    input: Extract<VaultSaveInput, { kind: "login" }>,
    addedBy: string | undefined,
    newSpaceId?: string,
  ): StoredLogin {
    const existing = input.id === null ? undefined : this.#find(record.logins, input.id);
    const password = input.password ?? existing?.password;
    if (!password) return refuse("error.vault.passwordRequired");
    // Omitted keeps the saved key, and "" removes it.
    const twoStepKey = input.twoStepKey === undefined ? existing?.twoStepKey : input.twoStepKey;
    return {
      id: existing?.id ?? randomUUID(),
      website: input.website,
      username: input.username,
      notes: input.notes,
      password,
      ...(twoStepKey ? { twoStepKey } : {}),
      ...origin(existing, addedBy, newSpaceId),
    };
  }

  #card(
    record: VaultRecord,
    input: Extract<VaultSaveInput, { kind: "card" }>,
    addedBy: string | undefined,
    newSpaceId?: string,
  ): StoredCard {
    const existing = input.id === null ? undefined : this.#find(record.cards, input.id);
    const number = input.number ?? existing?.number;
    if (!number) return refuse("error.vault.cardNumberInvalid");
    if (input.billingContactId !== null && !record.contacts.some(({ id }) => id === input.billingContactId))
      return refuse("error.vault.contactMissing");
    // The page can only remove an approved site. A new one comes from the owner's approval card.
    const kept = input.fillSites;
    const fillSites = (existing?.fillSites ?? []).filter(({ page }) => kept === undefined || kept.includes(page));
    return {
      id: existing?.id ?? randomUUID(),
      label: input.label,
      nameOnCard: input.nameOnCard,
      number,
      expMonth: input.expMonth,
      expYear: input.expYear,
      securityCode: input.securityCode ?? existing?.securityCode ?? "",
      billingContactId: input.billingContactId,
      ...(fillSites.length > 0 ? { fillSites } : {}),
      ...origin(existing, addedBy, newSpaceId),
    };
  }

  /** An edit of an item that another window removed fails, so it does not come back as a new item. */
  #find<T extends { id: string }>(items: readonly T[], id: string): T {
    const item = items.find((current) => current.id === id);
    return item ?? refuse("error.vault.itemMissing");
  }

  #requireReady(): void {
    if (this.#status === "unavailable") refuse("error.vault.unavailable");
    if (this.#status === "unreadable") refuse("error.vault.unreadable");
  }

  readonly #change = Effect.fn("VaultService.change")(function* (
    this: VaultService,
    change: (record: VaultRecord) => VaultRecord,
  ) {
    if (this.#status === "unavailable") return yield* vaultError("error.vault.unavailable");
    if (this.#status === "unreadable") return yield* vaultError("error.vault.unreadable");
    const before = this.#store.read();
    const next = yield* this.#store.update(change);
    if (next === before) return;
    registerSecrets(next);
    this.#emit();
  });

  #emit(): void {
    const state = this.state();
    for (const listener of this.#listeners) listener(state);
  }
}
