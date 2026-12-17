import type { WalletActivityView, WalletAssetView, WalletPortfolioView, WalletView } from "@openbot/contracts/wallets";

const NOW = Date.UTC(2026, 11, 17, 15, 0, 0);
const MINUTE = 60_000;

export const WALLETS: WalletView[] = [
  {
    id: "wallet-general",
    spaceId: "general",
    name: "General",
    chain: "evm",
    address: "0x4F1c8e6a9B2d7C03aE5f1D8b6C94a2E7d0B35c91",
    networkId: "ethereum",
    rpcUrls: {},
    agentIds: ["chief"],
    dailyLimitUsd: 500,
    source: "generated",
    createdAt: NOW - 20 * 86_400_000,
    exported: false,
  },
  {
    id: "wallet-treasury",
    spaceId: "general",
    name: "Treasury",
    chain: "evm",
    address: "0xA91d03bE7c52F8e4410b6D2a95C37e1f08Bd6e42",
    networkId: "base",
    rpcUrls: {},
    agentIds: [],
    dailyLimitUsd: null,
    source: "imported",
    createdAt: NOW - 8 * 86_400_000,
    exported: true,
  },
  {
    id: "wallet-sol",
    spaceId: "general",
    name: "Solana ops",
    chain: "solana",
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    networkId: "solana",
    rpcUrls: {},
    agentIds: [],
    dailyLimitUsd: null,
    source: "generated",
    createdAt: NOW - 3 * 86_400_000,
    exported: false,
  },
];

const asset = (
  networkId: string,
  symbol: string,
  name: string,
  token: string | null,
  amount: string,
  usd: number | null,
): WalletAssetView => ({ networkId, symbol, name, token, amount, usd });

export const PORTFOLIO: WalletPortfolioView = {
  walletId: "wallet-general",
  updatedAt: NOW - 20_000,
  totalUsd: 5_238.42,
  unpriced: 0,
  failed: [],
  assets: [
    asset("ethereum", "ETH", "Ether", null, "1.2406", 4_116.44),
    asset("ethereum", "USDC", "USD Coin", "0xa0b8", "612.55", 612.55),
    asset("ethereum", "USDT", "Tether USD", "0xdac1", "0", 0),
    asset("ethereum", "DAI", "Dai", "0x6b17", "0", 0),
    asset("ethereum", "WETH", "Wrapped Ether", "0xc02a", "0", 0),
    asset("ethereum", "WBTC", "Wrapped Bitcoin", "0x2260", "0", 0),
    asset("base", "ETH", "Ether", null, "0.0925", 306.89),
    asset("base", "USDC", "USD Coin", "0x8335", "148.5", 148.5),
    asset("base", "WETH", "Wrapped Ether", "0x4200", "0.01", 33.18),
    asset("base", "DAI", "Dai", "0x50c5", "0", 0),
    asset("arbitrum", "ETH", "Ether", null, "0.0031", 10.29),
    asset("arbitrum", "USDC", "USD Coin", "0xaf88", "10.57", 10.57),
    asset("arbitrum", "ARB", "Arbitrum", "0x912c", "0", 0),
  ],
};

export const PORTFOLIO_EMPTY: WalletPortfolioView = {
  walletId: "wallet-general",
  updatedAt: NOW - 20_000,
  totalUsd: 0,
  unpriced: 0,
  failed: [],
  assets: [
    asset("ethereum", "ETH", "Ether", null, "0", 0),
    asset("ethereum", "USDC", "USD Coin", "0xa0b8", "0", 0),
    asset("ethereum", "USDT", "Tether USD", "0xdac1", "0", 0),
    asset("base", "ETH", "Ether", null, "0", 0),
    asset("base", "USDC", "USD Coin", "0x8335", "0", 0),
    asset("arbitrum", "ETH", "Ether", null, "0", 0),
    asset("arbitrum", "USDC", "USD Coin", "0xaf88", "0", 0),
  ],
};

export const PORTFOLIO_SOLANA: WalletPortfolioView = {
  walletId: "wallet-sol",
  updatedAt: NOW - 20_000,
  totalUsd: 1_042.1,
  unpriced: 0,
  failed: [],
  assets: [
    asset("solana", "SOL", "Solana", null, "5.2", 842.1),
    asset("solana", "USDC", "USD Coin", "EPjF", "200", 200),
    asset("solana", "USDT", "Tether USD", "Es9v", "0", 0),
  ],
};

export const ACTIVITY: WalletActivityView = {
  walletId: "wallet-general",
  updatedAt: NOW - 20_000,
  failed: [],
  items: [
    {
      networkId: "base",
      hash: "0x91c4",
      at: NOW - 12 * MINUTE,
      direction: "out",
      symbol: "USDC",
      amount: "25",
      counterparty: "0xB7e2c1D4a09F63e8B15a2C7d90E4f3A6b81D5c20",
      status: "pending",
      agentId: "chief",
    },
    {
      networkId: "ethereum",
      hash: "0x77aa",
      at: NOW - 3 * 3_600_000,
      direction: "in",
      symbol: "ETH",
      amount: "0.25",
      counterparty: "0x0c9E5a3F71bD28e4A6d0C95f1B37a8e2D4f61A73",
      status: "confirmed",
      agentId: null,
    },
    {
      networkId: "ethereum",
      hash: "0x5b10",
      at: NOW - 26 * 3_600_000,
      direction: "out",
      symbol: "USDC",
      amount: "120",
      counterparty: "0xD41f7B2e90a3C586e1F4b0A7d29c8E3a5B6f1c02",
      status: "confirmed",
      agentId: "chief",
    },
    {
      networkId: "arbitrum",
      hash: "0x3e02",
      at: NOW - 2 * 86_400_000,
      direction: "in",
      symbol: "USDC",
      amount: "10.57",
      counterparty: "0x62F8a1c4E7b3D095a2E6c1B8f40D7a39e5C2b1d8",
      status: "confirmed",
      agentId: null,
    },
    {
      networkId: "base",
      hash: "0x2d9f",
      at: NOW - 3 * 86_400_000,
      direction: "out",
      symbol: null,
      amount: null,
      counterparty: "0x4200000000000000000000000000000000000006",
      status: "failed",
      agentId: "chief",
    },
    {
      networkId: "ethereum",
      hash: "0x18c7",
      at: NOW - 9 * 86_400_000,
      direction: "in",
      symbol: "USDC",
      amount: "732.55",
      counterparty: "0x91Ab3d5C0e7F4a28b6D1c93E8f07A2b4C5d6e1F0",
      status: "confirmed",
      agentId: null,
    },
  ],
};

export const ACTIVITY_EMPTY: WalletActivityView = { walletId: "wallet-general", updatedAt: NOW, items: [], failed: [] };

export const AGENT_NAMES: Record<string, string> = { chief: "Chief of Staff" };
