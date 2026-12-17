import type { WalletNetwork } from "@openbot/contracts/wallets";
import { z } from "zod";

// A public price source for the US dollar estimate on a card and for the daily limit. It is
// CoinGecko's free API with no key. When it does not answer, the estimate is absent and the card says
// so. Stable coins count as one dollar, so the limit still works with no price source.

const BASE = "https://api.coingecko.com/api/v3";
const TTL_MS = 120_000;
const STABLE = new Set(["USDC", "USDT", "DAI"]);
const NATIVE_ID: Readonly<Record<string, string>> = {
  ethereum: "ethereum",
  base: "ethereum",
  arbitrum: "ethereum",
  solana: "solana",
};
const PLATFORM: Readonly<Record<string, string>> = {
  ethereum: "ethereum",
  base: "base",
  arbitrum: "arbitrum-one",
  solana: "solana",
};

/** The price source's id of each token that the wallet view lists, by symbol. Stable coins are not here. */
const SYMBOL_ID: Readonly<Record<string, string>> = {
  ETH: "ethereum",
  SOL: "solana",
  WETH: "ethereum",
  WBTC: "wrapped-bitcoin",
  CBBTC: "coinbase-wrapped-btc",
  LINK: "chainlink",
  UNI: "uniswap",
  ARB: "arbitrum",
};

const prices = z.record(z.string(), z.object({ usd: z.number().finite().nonnegative().optional() }));

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<Pick<Response, "ok" | "json">>;

/** US dollar prices from a public source, kept for two minutes. */
export class WalletPrices {
  readonly #fetch: FetchLike;
  readonly #cache = new Map<string, { at: number; usd: number | null }>();

  constructor(fetcher: FetchLike = (url, init) => fetch(url, init)) {
    this.#fetch = fetcher;
  }

  async #read(key: string, url: string, pick: (body: unknown) => number | null): Promise<number | null> {
    const cached = this.#cache.get(key);
    if (cached && Date.now() - cached.at < TTL_MS) return cached.usd;
    let usd: number | null = null;
    try {
      const response = await this.#fetch(url, { signal: AbortSignal.timeout(8_000) });
      if (response.ok) usd = pick(await response.json());
    } catch {
      // No price source: the estimate is absent.
    }
    this.#cache.set(key, { at: Date.now(), usd });
    return usd;
  }

  /**
   * The prices of the coins and tokens of the wallet view, by symbol, in one request. Stable coins are
   * one dollar. A symbol with no price is null. The tokens are the known, official ones, so a symbol
   * is enough: no contract is looked up.
   */
  async bySymbol(symbols: readonly string[]): Promise<Record<string, number | null>> {
    const out: Record<string, number | null> = {};
    const wanted = new Set<string>();
    for (const symbol of symbols) {
      const upper = symbol.toUpperCase();
      if (STABLE.has(upper) || upper === "USDC.E") out[symbol] = 1;
      else if (SYMBOL_ID[upper]) wanted.add(SYMBOL_ID[upper]);
      else out[symbol] = null;
    }
    const stale = [...wanted].filter((id) => {
      const cached = this.#cache.get(`id:${id}`);
      return !cached || Date.now() - cached.at >= TTL_MS;
    });
    if (stale.length > 0) {
      let answer: z.infer<typeof prices> | null = null;
      try {
        const response = await this.#fetch(`${BASE}/simple/price?ids=${stale.join(",")}&vs_currencies=usd`, {
          signal: AbortSignal.timeout(8_000),
        });
        if (response.ok) {
          const parsed = prices.safeParse(await response.json());
          if (parsed.success) answer = parsed.data;
        }
      } catch {
        // No price source: the values are absent.
      }
      for (const id of stale) {
        const usd = answer?.[id]?.usd ?? null;
        // A failed read keeps the last price for the next try instead of caching an absence.
        if (answer) this.#cache.set(`id:${id}`, { at: Date.now(), usd });
      }
    }
    for (const symbol of symbols) {
      const id = SYMBOL_ID[symbol.toUpperCase()];
      if (id) out[symbol] = this.#cache.get(`id:${id}`)?.usd ?? null;
    }
    return out;
  }

  /** The price of one coin or token in US dollars. `token` is an address or mint; null is the native coin. */
  async usd(network: WalletNetwork, symbol: string, token: string | null): Promise<number | null> {
    if (STABLE.has(symbol.toUpperCase())) return 1;
    if (token === null) {
      const id = NATIVE_ID[network.id];
      if (!id) return null;
      return this.#read(`native:${id}`, `${BASE}/simple/price?ids=${id}&vs_currencies=usd`, (body) => {
        const parsed = prices.safeParse(body);
        return parsed.success ? (parsed.data[id]?.usd ?? null) : null;
      });
    }
    const platform = PLATFORM[network.id];
    if (!platform) return null;
    return this.#read(
      `token:${platform}:${token.toLowerCase()}`,
      `${BASE}/simple/token_price/${platform}?contract_addresses=${encodeURIComponent(token)}&vs_currencies=usd`,
      (body) => {
        const parsed = prices.safeParse(body);
        // CoinGecko answers with the address in lower case for Ethereum networks and as given for Solana.
        return parsed.success ? (parsed.data[token.toLowerCase()]?.usd ?? parsed.data[token]?.usd ?? null) : null;
      },
    );
  }
}

/** Dollars as text for a card: `about 160 USD`. Null when unknown. */
export function usdText(usd: number | null): string | null {
  if (usd === null) return null;
  if (usd >= 100) return Math.round(usd).toLocaleString("en-US");
  return usd >= 1 ? usd.toFixed(2) : usd.toFixed(4).replace(/0+$/u, "").replace(/\.$/u, "") || "0";
}
