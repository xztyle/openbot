import { Effect } from "effect";
import type { PasswordVault, VaultLogin } from "./password-vault";
import type { VaultScope } from "./vault-items";

/** One source of logins. Its ids get `prefix`; the first source keeps an empty prefix. */
export interface PasswordVaultSource {
  prefix: string;
  vault: PasswordVault;
  /**
   * False for the Vault of this host, which keeps items per space. Any other source is one of the
   * owner's own accounts (1Password, Bitwarden), which the agents of a separate space never read.
   */
  ownerAccounts?: boolean;
}

/**
 * Lists the logins of every source and fills from the one that a login id names. Only new sources get
 * a prefix: existing 1Password item ids keep their meaning, and Bitwarden ids keep `bitwarden:`.
 */
export function passwordVaultRouter(sources: ReadonlyArray<PasswordVaultSource>): PasswordVault {
  // The longest prefix first, so the empty prefix matches only an id that no other source names.
  const byPrefix = [...sources].sort((a, b) => b.prefix.length - a.prefix.length);
  return {
    connected: () => sources.some(({ vault }) => vault.connected()),
    loginsFor: Effect.fn("PasswordVaultRouter.loginsFor")(function* (origin: string, scope: VaultScope) {
      const found: VaultLogin[] = [];
      let any = false;
      for (const { prefix, vault, ownerAccounts } of sources) {
        // The owner's 1Password and Bitwarden accounts are general: a separate space never reads them.
        if (scope.isolated && ownerAccounts !== false) continue;
        const list = yield* vault.loginsFor(origin, scope);
        if (list === null) continue;
        any = true;
        found.push(...list.map((login) => ({ ...login, id: `${prefix}${login.id}` })));
      }
      return any ? found : null;
    }),
    secretFor: Effect.fn("PasswordVaultRouter.secretFor")(function* (id, origin, kind, scope) {
      const source = byPrefix.find(({ prefix }) => id.startsWith(prefix));
      if (source && !(scope.isolated && source.ownerAccounts !== false)) {
        const found = yield* source.vault.secretFor(id.slice(source.prefix.length), origin, kind, scope);
        if (found !== null || source.prefix !== "") return found;
      }
      // `save_generated_login` and `list_vault_items` give the id of this host's Vault without its
      // prefix. An id that no prefix names and the owner's accounts do not know belongs to the Vault.
      if (byPrefix.some(({ prefix }) => prefix !== "" && id.startsWith(prefix))) return null;
      const own = sources.find(({ ownerAccounts }) => ownerAccounts === false);
      return own ? yield* own.vault.secretFor(id, origin, kind, scope) : null;
    }),
  };
}
