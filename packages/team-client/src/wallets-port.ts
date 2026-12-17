import {
  decodeWalletActivity,
  decodeWalletAnswer,
  decodeWalletBalance,
  decodeWalletList,
  decodeWalletPortfolio,
  decodeWalletRemoved,
  decodeWalletReveal,
  WALLETS_ROUTES,
} from "@openbot/contracts/team-protocol/wallets-v1";
import type {
  WalletActivityView,
  WalletBalanceView,
  WalletChain,
  WalletPortfolioView,
  WalletRevealKind,
  WalletUpdate,
  WalletView,
} from "@openbot/contracts/wallets";
import type { TeamApiRequest } from "./team-api-requests";

/**
 * The space wallet calls of a host (`wallets-v1`, under `fork-host-v1`). The web client, mobile and
 * desktop build them over the same request. Only the owner may call them.
 */
export interface WalletCalls {
  list(spaceId: string): Promise<WalletView[]>;
  create(input: { spaceId: string; name: string; chain: WalletChain; networkId?: string }): Promise<WalletView>;
  /** `secret` is a private key or a recovery phrase, read from a secret input. */
  import(input: { spaceId: string; name: string; chain: WalletChain; secret: string }): Promise<WalletView>;
  update(walletId: string, change: WalletUpdate): Promise<WalletView>;
  balance(walletId: string, networkId?: string): Promise<WalletBalanceView>;
  /** Every coin and known token of the wallet on every network, with its value. Read only. */
  portfolio(walletId: string, fresh?: boolean): Promise<WalletPortfolioView>;
  /** The latest transactions in and out, with the agent that sent each one. Read only. */
  activity(walletId: string, fresh?: boolean): Promise<WalletActivityView>;
  reveal(walletId: string): Promise<{ kind: WalletRevealKind; secret: string }>;
  remove(walletId: string): Promise<void>;
}

export function hostWalletCalls(request: () => TeamApiRequest): WalletCalls {
  return {
    list: (spaceId) => request()("POST", WALLETS_ROUTES.list, decodeWalletList, { spaceId }),
    create: (input) => request()("POST", WALLETS_ROUTES.create, decodeWalletAnswer, { ...input }),
    import: (input) => request()("POST", WALLETS_ROUTES.import, decodeWalletAnswer, { ...input }),
    update: (walletId, change) =>
      request()("POST", WALLETS_ROUTES.update, decodeWalletAnswer, { walletId, ...JSON.parse(JSON.stringify(change)) }),
    balance: (walletId, networkId) =>
      request()("POST", WALLETS_ROUTES.balance, decodeWalletBalance, {
        walletId,
        ...(networkId ? { networkId } : {}),
      }),
    portfolio: (walletId, fresh) =>
      request()("POST", WALLETS_ROUTES.portfolio, decodeWalletPortfolio, { walletId, ...(fresh ? { fresh } : {}) }),
    activity: (walletId, fresh) =>
      request()("POST", WALLETS_ROUTES.activity, decodeWalletActivity, { walletId, ...(fresh ? { fresh } : {}) }),
    reveal: (walletId) => request()("POST", WALLETS_ROUTES.reveal, decodeWalletReveal, { walletId, confirmed: true }),
    remove: (walletId) => request()("POST", WALLETS_ROUTES.remove, decodeWalletRemoved, { walletId, confirmed: true }),
  };
}
