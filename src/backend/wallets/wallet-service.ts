import {
  WALLET_LIMITS,
  type WalletActivityItemView,
  type WalletActivityView,
  type WalletAssetView,
  type WalletBalanceView,
  type WalletChain,
  type WalletNetwork,
  type WalletPortfolioView,
  type WalletRevealKind,
  type WalletUpdate,
  type WalletView,
  walletNetwork,
  walletNetworksOf,
} from "@openbot/contracts/wallets";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Schema, Semaphore } from "effect";
import { type ChainAdapter, type ChainContext, formatUnitsText, WalletChainError } from "./chain-types";
import { evmAdapter } from "./evm-chain";
import { solanaAdapter } from "./solana-chain";
import { WalletPrices } from "./wallet-prices";
import type { StoredWallet, WalletActivity, WalletStore } from "./wallet-store";

const logger = createOpenBotLogger("wallets");

export const WALLET_FAILURE_CODES = [
  "not-found",
  "bad-input",
  "secret-invalid",
  "exists",
  "agent-not-in-space",
  "unknown-space",
  "too-many",
  "storage",
] as const;

/** A refusal whose message is the owner's text (catalog text); a cause stays out of it. */
export class WalletFailure extends Schema.TaggedError<WalletFailure>()("WalletFailure", {
  code: Schema.Literals(WALLET_FAILURE_CODES),
  message: Schema.String,
}) {}

/** Runs a check that throws a `WalletFailure` as an Effect that fails with it. */
const guard = <A>(operation: () => A) =>
  Effect.try({
    try: operation,
    catch: (cause) => (cause instanceof WalletFailure ? cause : fail("storage", sourceText("error.wallets.storage"))),
  });

const fail = (code: (typeof WALLET_FAILURE_CODES)[number], message: string) => new WalletFailure({ code, message });

/** One line for the audit trail: a person changed a wallet, or opened its key. Never a key. */
export interface WalletAuditLine {
  category: "policy" | "secret";
  action: string;
  summary: string;
  spaceId: string;
}

export interface WalletServiceOptions {
  store: WalletStore;
  /** The space of an agent. */
  spaceOf: (agentId: string) => string;
  /** The agents of a space, hidden ones too. */
  agentsOf: (spaceId: string) => readonly string[];
  spaceExists: (spaceId: string) => boolean;
  /** One line of the audit trail for a change the owner made. */
  audit: (line: WalletAuditLine) => void;
  /** After each change that a reader can see. */
  onChanged?: () => void;
  prices?: WalletPrices;
}

export function adapterOf(chain: WalletChain): ChainAdapter {
  return chain === "evm" ? evmAdapter : solanaAdapter;
}

/** How long a read of the wallet view is kept, so two readers or a quick refresh do not hit the public nodes. */
const VIEW_TTL_MS = 30_000;
/** A read that is asked for fresh still waits this long after the last one. */
const VIEW_MIN_GAP_MS = 5_000;
const NATIVE_NAME: Readonly<Record<string, string>> = {
  ethereum: "Ether",
  base: "Ether",
  arbitrum: "Ether",
  solana: "Solana",
};
const ACTIVITY_PER_NETWORK = 25;
const ACTIVITY_SHOWN = 50;

const HTTPS_OR_LOOPBACK = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$))/iu;

/**
 * The wallets of the spaces: the owner's changes (make, import, name, networks, agents, limit, reveal,
 * remove) and what the agent tools need (the wallets an agent holds, their networks, the test run of
 * a send, the daily total). The keys stay in `WalletStore`; the chain adapters open one only to sign.
 */
export class WalletService {
  readonly #options: WalletServiceOptions;
  readonly prices: WalletPrices;
  readonly #portfolios = new Map<string, { at: number; value: Promise<WalletPortfolioView> }>();
  readonly #activities = new Map<string, { at: number; value: Promise<WalletActivityView> }>();
  /** One send at a time per wallet, so two sends never take the same account number. */
  readonly #sends = new Map<string, Semaphore.Semaphore>();

  constructor(options: WalletServiceOptions) {
    this.#options = options;
    this.prices = options.prices ?? new WalletPrices();
  }

  get store(): WalletStore {
    return this.#options.store;
  }

  // --- The owner's side ----------------------------------------------------------------------------

  /** The wallets of a space. An agent that is gone or moved out of the space is left out of each list. */
  list(spaceId: string): WalletView[] {
    const members = new Set(this.#options.agentsOf(spaceId));
    return this.#options.store
      .list()
      .filter((wallet) => wallet.spaceId === spaceId)
      .map((wallet) => {
        const view = this.#options.store.view(wallet);
        return { ...view, agentIds: view.agentIds.filter((id) => members.has(id)) };
      });
  }

  /** How many wallets a space holds. A space that holds some cannot be deleted. */
  countIn(spaceId: string): number {
    return this.#options.store.list().filter((wallet) => wallet.spaceId === spaceId).length;
  }

  #checkName(spaceId: string, name: string, except?: string): string {
    const clean = name.trim();
    if (clean.length === 0 || clean.length > WALLET_LIMITS.name)
      throw fail("bad-input", sourceText("error.wallets.nameInvalid"));
    const taken = this.#options.store
      .list()
      .some(
        (wallet) =>
          wallet.spaceId === spaceId && wallet.id !== except && wallet.name.toLowerCase() === clean.toLowerCase(),
      );
    if (taken) throw fail("exists", sourceText("error.wallets.nameTaken"));
    return clean;
  }

  #checkSpace(spaceId: string): void {
    if (!this.#options.spaceExists(spaceId)) throw fail("unknown-space", sourceText("error.wallets.unknownSpace"));
    if (this.countIn(spaceId) >= WALLET_LIMITS.wallets) throw fail("too-many", sourceText("error.wallets.tooMany"));
  }

  #defaultNetwork(chain: WalletChain, requested?: string): string {
    const networks = walletNetworksOf(chain);
    const found = requested ? networks.find((network) => network.id === requested) : undefined;
    if (requested && !found) throw fail("bad-input", sourceText("error.wallets.networkUnknown"));
    return (found ?? networks[0])?.id ?? "";
  }

  /** Makes a wallet on the host. Its recovery phrase is kept encrypted; the owner may open it later. */
  readonly create = Effect.fn("WalletService.create")(function* (
    this: WalletService,
    input: { spaceId: string; name: string; chain: WalletChain; networkId?: string },
  ) {
    yield* guard(() => this.#checkSpace(input.spaceId));
    const name = yield* guard(() => this.#checkName(input.spaceId, input.name));
    const networkId = yield* guard(() => this.#defaultNetwork(input.chain, input.networkId));
    const identity = adapterOf(input.chain).generate();
    const row = yield* this.#options.store
      .add({
        spaceId: input.spaceId,
        name,
        chain: input.chain,
        address: identity.address,
        networkId,
        source: "generated",
        secret: identity.secret,
      })
      .pipe(Effect.mapError(() => fail("storage", sourceText("error.wallets.storage"))));
    this.#options.audit({
      category: "policy",
      action: "wallet.create",
      summary: `Made the ${input.chain === "evm" ? "Ethereum" : "Solana"} wallet "${name}" (${identity.address})`,
      spaceId: input.spaceId,
    });
    this.#options.onChanged?.();
    return this.#options.store.view(row);
  });

  /** Imports a private key or a recovery phrase that the owner typed into the secret input. */
  readonly importWallet = Effect.fn("WalletService.import")(function* (
    this: WalletService,
    input: { spaceId: string; name: string; chain: WalletChain; secret: string },
  ) {
    yield* guard(() => this.#checkSpace(input.spaceId));
    const name = yield* guard(() => this.#checkName(input.spaceId, input.name));
    if (input.secret.length === 0 || input.secret.length > WALLET_LIMITS.secret)
      return yield* fail("secret-invalid", sourceText("error.wallets.secretInvalid"));
    let identity: ReturnType<ChainAdapter["fromSecret"]>;
    try {
      identity = adapterOf(input.chain).fromSecret(input.secret);
    } catch {
      // The reason can quote nothing of the secret; the owner gets one fixed text either way.
      return yield* fail("secret-invalid", sourceText("error.wallets.secretInvalid"));
    }
    const held = this.#options.store
      .list()
      .find((wallet) => wallet.spaceId === input.spaceId && wallet.address === identity.address);
    if (held) return yield* fail("exists", sourceText("error.wallets.addressExists", { name: held.name }));
    const row = yield* this.#options.store
      .add({
        spaceId: input.spaceId,
        name,
        chain: input.chain,
        address: identity.address,
        networkId: yield* guard(() => this.#defaultNetwork(input.chain)),
        source: "imported",
        secret: identity.secret,
      })
      .pipe(Effect.mapError(() => fail("storage", sourceText("error.wallets.storage"))));
    this.#options.audit({
      category: "policy",
      action: "wallet.import",
      summary: `Imported the ${input.chain === "evm" ? "Ethereum" : "Solana"} wallet "${name}" (${identity.address})`,
      spaceId: input.spaceId,
    });
    this.#options.onChanged?.();
    return this.#options.store.view(row);
  });

  readonly update = Effect.fn("WalletService.update")(function* (
    this: WalletService,
    walletId: string,
    change: WalletUpdate,
  ) {
    const wallet = this.#options.store.get(walletId);
    if (!wallet) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    const next: Parameters<WalletStore["update"]>[1] = {};
    const notes: string[] = [];
    const requestedName = change.name;
    if (requestedName !== undefined) {
      next.name = yield* guard(() => this.#checkName(wallet.spaceId, requestedName, wallet.id));
      notes.push(`name "${next.name}"`);
    }
    if (change.networkId !== undefined) {
      if (!walletNetworksOf(wallet.chain).some((network) => network.id === change.networkId))
        return yield* fail("bad-input", sourceText("error.wallets.networkUnknown"));
      next.networkId = change.networkId;
      notes.push(`network ${change.networkId}`);
    }
    if (change.rpcUrls !== undefined) {
      const rpcUrls = { ...wallet.rpcUrls };
      for (const [id, url] of Object.entries(change.rpcUrls)) {
        if (!walletNetworksOf(wallet.chain).some((network) => network.id === id))
          return yield* fail("bad-input", sourceText("error.wallets.networkUnknown"));
        const clean = url.trim();
        if (clean === "") delete rpcUrls[id];
        else if (clean.length > WALLET_LIMITS.url || !HTTPS_OR_LOOPBACK.test(clean) || !URL.canParse(clean))
          return yield* fail("bad-input", sourceText("error.wallets.rpcInvalid"));
        else rpcUrls[id] = clean;
      }
      next.rpcUrls = rpcUrls;
      // The address itself can hold a key: the line says only that it changed.
      notes.push("network addresses");
    }
    if (change.agentIds !== undefined) {
      const members = new Set(this.#options.agentsOf(wallet.spaceId));
      const ids = [...new Set(change.agentIds)];
      if (ids.some((id) => !members.has(id)))
        return yield* fail("agent-not-in-space", sourceText("error.wallets.agentNotInSpace"));
      next.agentIds = ids;
      notes.push(`${ids.length} agent(s)`);
    }
    if (change.dailyLimitUsd !== undefined) {
      next.dailyLimitUsd = change.dailyLimitUsd;
      notes.push(change.dailyLimitUsd === null ? "no daily limit" : `daily limit ${change.dailyLimitUsd} USD`);
    }
    const row = yield* this.#options.store
      .update(walletId, next)
      .pipe(Effect.mapError(() => fail("storage", sourceText("error.wallets.storage"))));
    if (!row) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    this.#options.audit({
      category: "policy",
      action: "wallet.update",
      summary: `Changed the wallet "${row.name}": ${notes.join(", ") || "nothing"}`,
      spaceId: row.spaceId,
    });
    this.#options.onChanged?.();
    return this.#options.store.view(row);
  });

  /** The wallet's native balance and its value, for the owner's list. */
  readonly balance = Effect.fn("WalletService.balance")(function* (
    this: WalletService,
    walletId: string,
    networkId?: string,
  ) {
    const wallet = this.#options.store.get(walletId);
    if (!wallet) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    const context = this.contextOf(wallet, networkId ?? wallet.networkId);
    if (!context) return yield* fail("bad-input", sourceText("error.wallets.networkUnknown"));
    const empty: WalletBalanceView = {
      walletId,
      networkId: context.network.id,
      symbol: context.network.symbol,
      amount: null,
      usd: null,
      error: null,
    };
    return yield* Effect.tryPromise({
      try: async (): Promise<WalletBalanceView> => {
        const balances = await adapterOf(wallet.chain).balances(context, wallet.address, []);
        const amount = formatUnitsText(balances.native, balances.decimals);
        const price = await this.prices.usd(context.network, balances.symbol, null);
        return { ...empty, amount, usd: price === null ? null : Number((Number(amount) * price).toFixed(2)) };
      },
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) => {
        logger.warn("A wallet balance could not be read.", {
          walletId,
          network: context.network.id,
          wallet: cause instanceof WalletChainError ? "chain" : "other",
        });
        return Effect.succeed({ ...empty, error: sourceText("error.wallets.balanceFailed") });
      }),
    );
  });

  /** A read kept for a short while; a fresh ask replaces it once it is a few seconds old. */
  #kept<A>(
    cache: Map<string, { at: number; value: Promise<A> }>,
    walletId: string,
    fresh: boolean,
    read: () => Promise<A>,
  ): Promise<A> {
    const held = cache.get(walletId);
    const age = held ? Date.now() - held.at : Number.POSITIVE_INFINITY;
    if (held && age < (fresh ? VIEW_MIN_GAP_MS : VIEW_TTL_MS)) return held.value;
    const value = read();
    cache.set(walletId, { at: Date.now(), value });
    return value;
  }

  /**
   * Everything the wallet holds on each network of its kind: the coin and the known tokens, with the
   * value in US dollars. Read only. A network that does not answer is named and left out, so the rest
   * still shows. The answer is kept for 30 seconds.
   */
  readonly portfolio = Effect.fn("WalletService.portfolio")(function* (
    this: WalletService,
    walletId: string,
    fresh = false,
  ) {
    const wallet = this.#options.store.get(walletId);
    if (!wallet) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    return yield* Effect.promise(() =>
      this.#kept(this.#portfolios, walletId, fresh, () => this.#readPortfolio(wallet)),
    );
  });

  async #readPortfolio(wallet: StoredWallet): Promise<WalletPortfolioView> {
    const adapter = adapterOf(wallet.chain);
    const failed: WalletPortfolioView["failed"] = [];
    const read = await Promise.all(
      walletNetworksOf(wallet.chain).map(async (network) => {
        const context = this.contextOf(wallet, network.id);
        if (!context) return null;
        try {
          return { network, balances: await adapter.portfolio(context, wallet.address) };
        } catch (cause) {
          logger.warn("A wallet view could not be read.", {
            walletId: wallet.id,
            network: network.id,
            wallet: cause instanceof WalletChainError ? "chain" : "other",
          });
          failed.push({ networkId: network.id, error: sourceText("error.wallets.balanceFailed") });
          return null;
        }
      }),
    );
    const symbols = new Set<string>();
    const rows: { network: WalletNetwork; asset: Omit<WalletAssetView, "usd">; decimals: number }[] = [];
    for (const entry of read) {
      if (!entry) continue;
      const { network, balances } = entry;
      symbols.add(balances.symbol);
      rows.push({
        network,
        decimals: balances.decimals,
        asset: {
          networkId: network.id,
          symbol: balances.symbol,
          name: NATIVE_NAME[network.id] ?? balances.symbol,
          token: null,
          amount: formatUnitsText(balances.native, balances.decimals),
        },
      });
      for (const token of balances.tokens) {
        symbols.add(token.symbol);
        rows.push({
          network,
          decimals: token.decimals,
          asset: {
            networkId: network.id,
            symbol: token.symbol,
            name: token.name ?? token.symbol,
            token: token.token,
            amount: formatUnitsText(token.raw, token.decimals),
          },
        });
      }
    }
    const held = new Set(rows.filter((row) => Number(row.asset.amount) > 0).map((row) => row.asset.symbol));
    const price = held.size > 0 ? await this.prices.bySymbol([...held]) : {};
    let totalUsd = 0;
    let unpriced = 0;
    const assets = rows.map(({ asset }): WalletAssetView => {
      const amount = Number(asset.amount);
      if (!(amount > 0)) return { ...asset, usd: 0 };
      const each = price[asset.symbol] ?? null;
      if (each === null) {
        unpriced += 1;
        return { ...asset, usd: null };
      }
      totalUsd += amount * each;
      return { ...asset, usd: Number((amount * each).toFixed(2)) };
    });
    return {
      walletId: wallet.id,
      updatedAt: Date.now(),
      totalUsd: Number(totalUsd.toFixed(2)),
      unpriced,
      assets,
      failed,
    };
  }

  /**
   * The latest transactions in and out of the wallet on every network of its kind, with the ones that
   * an agent sent through Atelier tagged by the agent. Read only; kept for 30 seconds.
   */
  readonly activity = Effect.fn("WalletService.activity")(function* (
    this: WalletService,
    walletId: string,
    fresh = false,
  ) {
    const wallet = this.#options.store.get(walletId);
    if (!wallet) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    return yield* Effect.promise(() => this.#kept(this.#activities, walletId, fresh, () => this.#readActivity(wallet)));
  });

  async #readActivity(wallet: StoredWallet): Promise<WalletActivityView> {
    const adapter = adapterOf(wallet.chain);
    const failed: WalletActivityView["failed"] = [];
    const items: WalletActivityItemView[] = [];
    await Promise.all(
      walletNetworksOf(wallet.chain).map(async (network) => {
        const context = this.contextOf(wallet, network.id);
        if (!context) return;
        try {
          for (const row of await adapter.history(context, wallet.address, ACTIVITY_PER_NETWORK)) {
            const at = row.at ? Date.parse(row.at) : Number.NaN;
            items.push({
              networkId: network.id,
              hash: row.hash,
              at: Number.isFinite(at) ? at : null,
              direction: row.direction,
              symbol: row.symbol ?? null,
              amount: row.amount ?? null,
              counterparty: row.counterparty,
              status: row.ok === true ? "confirmed" : row.ok === false ? "failed" : "pending",
              agentId: null,
            });
          }
        } catch (cause) {
          logger.warn("A wallet history could not be read.", {
            walletId: wallet.id,
            network: network.id,
            wallet: cause instanceof WalletChainError ? "chain" : "other",
          });
          failed.push({ networkId: network.id, error: sourceText("error.wallets.balanceFailed") });
        }
      }),
    );
    // What the agents sent: tag the row the chain also shows, or add it when the chain has not caught up.
    for (const sent of wallet.activity) {
      const same = items.find(
        (item) => item.networkId === sent.networkId && item.hash.toLowerCase() === sent.hash.toLowerCase(),
      );
      if (same) {
        same.agentId = sent.agentId;
        continue;
      }
      const match = /^([\d.]+) (\S+)/u.exec(sent.what);
      items.push({
        networkId: sent.networkId,
        hash: sent.hash,
        at: sent.at,
        direction: "out",
        symbol: match?.[2] ?? null,
        amount: match?.[1] ?? null,
        counterparty: sent.to,
        // Recorded after the network took it: a few minutes old is likely still confirming.
        status: Date.now() - sent.at < 10 * 60_000 ? "pending" : "confirmed",
        agentId: sent.agentId,
      });
    }
    items.sort((first, second) => (second.at ?? 0) - (first.at ?? 0));
    return { walletId: wallet.id, updatedAt: Date.now(), items: items.slice(0, ACTIVITY_SHOWN), failed };
  }

  /** The recovery phrase or private key, for the owner who asked and confirmed. One audit line, no value. */
  readonly reveal = Effect.fn("WalletService.reveal")(function* (this: WalletService, walletId: string) {
    const wallet = this.#options.store.get(walletId);
    if (!wallet) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    let secret: { kind: WalletRevealKind; value: string } | undefined;
    try {
      secret = this.#options.store.secretOf(walletId);
    } catch {
      return yield* fail("storage", sourceText("error.wallets.storage"));
    }
    if (!secret) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    yield* this.#options.store.markExported(walletId).pipe(Effect.ignore);
    this.#options.audit({
      category: "secret",
      action: "wallet.reveal",
      summary: `The owner opened the ${secret.kind === "seed" ? "recovery phrase" : "private key"} of the wallet "${wallet.name}"`,
      spaceId: wallet.spaceId,
    });
    this.#options.onChanged?.();
    return { kind: secret.kind, secret: secret.value };
  });

  /** Removes the wallet and its key for good. */
  readonly remove = Effect.fn("WalletService.remove")(function* (this: WalletService, walletId: string) {
    const wallet = this.#options.store.get(walletId);
    if (!wallet) return yield* fail("not-found", sourceText("error.wallets.notFound"));
    yield* this.#options.store
      .remove(walletId)
      .pipe(Effect.mapError(() => fail("storage", sourceText("error.wallets.storage"))));
    this.#sends.delete(walletId);
    this.#options.audit({
      category: "policy",
      action: "wallet.remove",
      summary: `Removed the wallet "${wallet.name}" (${wallet.address})`,
      spaceId: wallet.spaceId,
    });
    this.#options.onChanged?.();
  });

  // --- The agents' side ----------------------------------------------------------------------------

  /** The wallets this agent may use: assigned to it, in its own space. */
  forAgent(agentId: string): StoredWallet[] {
    const space = this.#options.spaceOf(agentId);
    return this.#options.store.list().filter((wallet) => wallet.spaceId === space && wallet.agentIds.includes(agentId));
  }

  hasWallets(agentId: string): boolean {
    return this.forAgent(agentId).length > 0;
  }

  /** The wallet an agent names by id, name or address, or the only one it holds. */
  resolve(agentId: string, reference: string | undefined): StoredWallet | string {
    const held = this.forAgent(agentId);
    if (held.length === 0) return "No wallet is assigned to you.";
    if (!reference) {
      const only = held.length === 1 ? held[0] : undefined;
      return (
        only ??
        `You hold ${held.length} wallets. Name one with \`wallet\`: ${held.map((wallet) => `"${wallet.name}"`).join(", ")}.`
      );
    }
    const wanted = reference.trim().toLowerCase();
    const found = held.find(
      (wallet) =>
        wallet.id === reference || wallet.name.toLowerCase() === wanted || wallet.address.toLowerCase() === wanted,
    );
    return found ?? `No wallet of yours is called "${reference.slice(0, 60)}". Call wallet_list.`;
  }

  /** The network and RPC address of a call, or null for a network that this wallet's chain does not have. */
  contextOf(wallet: StoredWallet, networkId: string | undefined): ChainContext | null {
    const network: WalletNetwork | undefined = walletNetwork(networkId ?? wallet.networkId);
    if (!network || network.chain !== wallet.chain) return null;
    return { network, rpcUrl: wallet.rpcUrls[network.id] ?? network.defaultRpcUrl };
  }

  /** Runs `use` while holding the wallet's send lock. */
  withSendLock<A, E>(walletId: string, use: Effect.Effect<A, E>): Effect.Effect<A, E> {
    let lock = this.#sends.get(walletId);
    if (!lock) {
      lock = Semaphore.makeUnsafe(1);
      this.#sends.set(walletId, lock);
    }
    return lock.withPermits(1)(use);
  }

  /** What the agents sent from this wallet in the last 24 hours, in US dollars, and whether a send had no price. */
  sentToday(wallet: StoredWallet, now = Date.now()): { usd: number; unpriced: number } {
    const since = now - 24 * 3_600_000;
    let usd = 0;
    let unpriced = 0;
    for (const row of wallet.activity) {
      if (row.at < since) continue;
      if (row.usd === null) unpriced += 1;
      else usd += row.usd;
    }
    return { usd, unpriced };
  }

  readonly addActivity = (walletId: string, row: WalletActivity) => this.#options.store.addActivity(walletId, row);

  /** The secret, opened for one signature. It never goes further than the adapter. */
  secretFor(walletId: string): { kind: WalletRevealKind; value: string } {
    const secret = this.#options.store.secretOf(walletId);
    if (!secret) throw new WalletChainError("The wallet is gone.");
    return secret;
  }
}
