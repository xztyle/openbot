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

export interface WalletUpdate {
  name?: string;
  networkId?: string;
  /** An empty text puts the default address back. */
  rpcUrls?: Record<string, string>;
  agentIds?: string[];
  dailyLimitUsd?: number | null;
}

export type WalletRevealKind = "seed" | "key";
