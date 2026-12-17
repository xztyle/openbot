// Space wallets: crypto wallets (Ethereum-style and Solana) that the owner gives to the agents of a
// space. The private key stays on the host: nothing here carries one, except the one-time reveal
// answer and the import request, which the owner starts. See docs/wallets.md.

export const WALLET_CHAINS = ["evm", "solana"] as const;
export type WalletChain = (typeof WALLET_CHAINS)[number];

export const WALLET_LIMITS = {
  name: 60,
  address: 128,
  secret: 2_000,
  url: 300,
  agents: 200,
  wallets: 50,
} as const;

/** A network a wallet can use: the owner may replace its public RPC address per wallet. */
export interface WalletNetwork {
  id: string;
  chain: WalletChain;
  /** The proper name, such as `Ethereum`. A name of a product, not translated. */
  name: string;
  /** The native coin. */
  symbol: string;
  defaultRpcUrl: string;
  explorerUrl: string;
}

export const WALLET_NETWORKS: readonly WalletNetwork[] = [
  {
    id: "ethereum",
    chain: "evm",
    name: "Ethereum",
    symbol: "ETH",
    defaultRpcUrl: "https://ethereum-rpc.publicnode.com",
    explorerUrl: "https://etherscan.io",
  },
  {
    id: "base",
    chain: "evm",
    name: "Base",
    symbol: "ETH",
    defaultRpcUrl: "https://mainnet.base.org",
    explorerUrl: "https://basescan.org",
  },
  {
    id: "arbitrum",
    chain: "evm",
    name: "Arbitrum",
    symbol: "ETH",
    defaultRpcUrl: "https://arb1.arbitrum.io/rpc",
    explorerUrl: "https://arbiscan.io",
  },
  {
    id: "solana",
    chain: "solana",
    name: "Solana",
    symbol: "SOL",
    defaultRpcUrl: "https://api.mainnet-beta.solana.com",
    explorerUrl: "https://solscan.io",
  },
];

export function walletNetworksOf(chain: WalletChain): readonly WalletNetwork[] {
  return WALLET_NETWORKS.filter((network) => network.chain === chain);
}

export function walletNetwork(id: string): WalletNetwork | undefined {
  return WALLET_NETWORKS.find((network) => network.id === id);
}

/** One wallet as the owner sees it. It never holds a key. */
export interface WalletView {
  id: string;
  spaceId: string;
  name: string;
  chain: WalletChain;
  address: string;
  /** The network that a tool call uses when the agent names none. */
  networkId: string;
  /** The RPC addresses the owner changed, by network id. A network that is absent uses its default. */
  rpcUrls: Record<string, string>;
  /** The agents of the space that may use this wallet. */
  agentIds: string[];
  /** The most the agents may send in one day, in US dollars. Null: no limit. */
  dailyLimitUsd: number | null;
  source: "generated" | "imported";
  createdAt: number;
  /** The owner opened the recovery phrase or private key at least once. */
  exported: boolean;
}

export interface WalletBalanceView {
  walletId: string;
  networkId: string;
  symbol: string;
  /** The native balance as a decimal text, or null when the network did not answer. */
  amount: string | null;
  /** The value in US dollars, or null when no public price is known. */
  usd: number | null;
  /** Plain words, or null. */
  error: string | null;
}

/** One coin or token that a wallet holds, or may hold, on one network. */
export interface WalletAssetView {
  networkId: string;
  symbol: string;
  /** The proper name, such as `USD Coin`. */
  name: string;
  /** The contract (EVM) or mint (Solana). Null: the native coin of the network. */
  token: string | null;
  /** The balance as a decimal text. `0` for a token the wallet does not hold. */
  amount: string;
  /** The value in US dollars, or null when no public price is known. */
  usd: number | null;
}

/** Everything a wallet holds on every network of its kind, from one call. */
export interface WalletPortfolioView {
  walletId: string;
  /** When the host read the chains, in ms. */
  updatedAt: number;
  /** The sum of the priced assets in US dollars. */
  totalUsd: number;
  /** How many assets that are held have no known price, so the total leaves them out. */
  unpriced: number;
  assets: WalletAssetView[];
  /** The networks that did not answer, with a plain reason. Their assets are absent. */
  failed: { networkId: string; error: string }[];
}

/** One transaction of a wallet, in or out. */
export interface WalletActivityItemView {
  networkId: string;
  hash: string;
  /** In ms. Null when the network gave no time. */
  at: number | null;
  direction: "in" | "out" | "other";
  /** The coin or token that moved. Null: a call that moved none, or unknown. */
  symbol: string | null;
  amount: string | null;
  /** The other address. */
  counterparty: string | null;
  status: "confirmed" | "failed" | "pending";
  /** The agent of the space that sent it through Atelier. Null: it did not come from an agent. */
  agentId: string | null;
}

export interface WalletActivityView {
  walletId: string;
  updatedAt: number;
  items: WalletActivityItemView[];
  failed: { networkId: string; error: string }[];
}

export interface WalletUpdate {
  name?: string;
  networkId?: string;
  /** An empty text puts the default address back. */
  rpcUrls?: Record<string, string>;
  agentIds?: string[];
  dailyLimitUsd?: number | null;
}

export type WalletRevealKind = "seed" | "key";

// --- The wallet view: what the owner reads, shared by the desktop, the web client and the phone ---

/** `all` shows every network of the wallet; otherwise the id of one network. */
export type WalletNetworkFilter = "all" | (string & {});

/** An address as a person reads it in a list: `0x1234…abcd`. */
export function shortWalletAddress(address: string): string {
  return address.length <= 13 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** The block explorer page of a transaction, or null when the network is not known. */
export function walletTransactionUrl(networkId: string, hash: string): string | null {
  const network = walletNetwork(networkId);
  return network ? `${network.explorerUrl}/tx/${encodeURIComponent(hash)}` : null;
}

/** The block explorer page of an address, or null when the network is not known. */
export function walletAddressUrl(networkId: string, address: string): string | null {
  const network = walletNetwork(networkId);
  return network ? `${network.explorerUrl}/address/${encodeURIComponent(address)}` : null;
}

/** The assets of a wallet's portfolio for one network or all, richest first, the coin before a token at a tie. */
export function walletAssetsFor(
  portfolio: WalletPortfolioView,
  filter: WalletNetworkFilter,
  showEmpty: boolean,
): WalletAssetView[] {
  return (
    portfolio.assets
      // The coin of each network shows even at zero; a token shows when held, or when the reader asks.
      .filter(
        (asset) => (filter === "all" || asset.networkId === filter) && (showEmpty || isHeld(asset) || !asset.token),
      )
      .sort(
        (first, second) =>
          (second.usd ?? -1) - (first.usd ?? -1) ||
          Number(isHeld(second)) - Number(isHeld(first)) ||
          Number(first.token !== null) - Number(second.token !== null) ||
          networkOrder(first.networkId) - networkOrder(second.networkId) ||
          first.symbol.localeCompare(second.symbol),
      )
  );
}

/** The place of a network in the list of networks, so equal assets keep Ethereum, Base, Arbitrum order. */
function networkOrder(id: string): number {
  const at = WALLET_NETWORKS.findIndex((network) => network.id === id);
  return at === -1 ? WALLET_NETWORKS.length : at;
}

/** Whether the wallet holds some of the asset. */
export function isHeld(asset: WalletAssetView): boolean {
  return Number(asset.amount) > 0;
}

/** The value of the priced assets of one network or all, and how many held assets have no price. */
export function walletTotalFor(
  portfolio: WalletPortfolioView,
  filter: WalletNetworkFilter,
): { usd: number; unpriced: number } {
  let usd = 0;
  let unpriced = 0;
  for (const asset of portfolio.assets) {
    if (filter !== "all" && asset.networkId !== filter) continue;
    if (!isHeld(asset)) continue;
    if (asset.usd === null) unpriced += 1;
    else usd += asset.usd;
  }
  return { usd, unpriced };
}

/** The transactions of one network or all. */
export function walletActivityFor(activity: WalletActivityView, filter: WalletNetworkFilter): WalletActivityItemView[] {
  return activity.items.filter((item) => filter === "all" || item.networkId === filter);
}

/** The family a coin belongs to, so a view can tint USDC and ETH differently. */
export function walletCoinFamily(symbol: string): "stable" | "eth" | "btc" | "sol" | "other" {
  const key = symbol.toUpperCase();
  if (key.startsWith("USD") || key === "DAI") return "stable";
  if (key.includes("ETH")) return "eth";
  if (key.includes("BTC")) return "btc";
  if (key === "SOL") return "sol";
  return "other";
}

/** The glyph a coin's round mark shows: the sign of its family, or its first letter. */
export function walletCoinGlyph(symbol: string): string {
  switch (walletCoinFamily(symbol)) {
    case "stable":
      return "$";
    case "eth":
      return "Ξ";
    case "btc":
      return "₿";
    case "sol":
      return "◎";
    default:
      return symbol
        .replace(/[^a-z0-9]/giu, "")
        .charAt(0)
        .toUpperCase();
  }
}
