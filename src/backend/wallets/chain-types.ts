import type { WalletChain, WalletNetwork } from "@openbot/contracts/wallets";
import type { WalletSecret } from "./wallet-store";

/** A failure whose message is safe to show to an agent and the owner: it holds no key and no RPC address. */
export class WalletChainError extends Error {}

/** The network a call runs on, with the RPC address the owner chose. */
export interface ChainContext {
  network: WalletNetwork;
  rpcUrl: string;
}

export interface TokenBalance {
  /** The contract (EVM) or mint (Solana). */
  token: string;
  symbol: string;
  /** The proper name of a known token, such as `USD Coin`. */
  name?: string;
  decimals: number;
  raw: bigint;
}

export interface ChainBalances {
  symbol: string;
  decimals: number;
  native: bigint;
  tokens: TokenBalance[];
}

/** A key pair made or read on the host. `address` is public. */
export interface WalletIdentity {
  address: string;
  secret: WalletSecret;
}

/**
 * A transaction that is ready to send and has been tried first (simulated or estimated). Nothing is
 * sent until the owner, or the space's top agent, said yes. `broadcast` opens the secret only then.
 */
export interface PreparedTransaction {
  chain: WalletChain;
  networkId: string;
  /** The coin or token that leaves the wallet, as `0.05 ETH`. Null: no coin leaves (a call). */
  outflow: { symbol: string; amount: string; decimals: number; token: string | null } | null;
  /** The native coin the call attaches (a contract call may send some). Null when none. */
  attached: { symbol: string; amount: string } | null;
  destination: string;
  /** What it does, in plain words for a person who knows no technical terms (catalog text). */
  plain: string;
  /** Technical lines for the collapsed details of a card. Never a key. */
  technical: string[];
  /** The test run: whether the network would accept it, and a plain note. */
  simulation: { ok: boolean; note: string; detail?: string };
  /** The expected network fee as text, or null. */
  fee: string | null;
  broadcast(secret: WalletSecret): Promise<string>;
}

export interface HistoryRow {
  at: string | null;
  hash: string;
  direction: "in" | "out" | "other";
  what: string;
  /** The coin or token that moved, and how much as a decimal text. Null: no coin moved, or not known. */
  symbol?: string | null;
  amount?: string | null;
  counterparty: string | null;
  ok: boolean | null;
}

export interface SendInput {
  to: string;
  /** A decimal text, such as `0.05`. */
  amount: string;
  /** A symbol of the known tokens, a contract or mint address, or null for the native coin. */
  token: string | null;
}

export interface CallInput {
  /** EVM: the contract. */
  to?: string;
  /** EVM: 0x data. */
  data?: string;
  /** EVM: the native coin to attach, a decimal text. */
  value?: string;
  /** Solana: a serialized transaction, base64. */
  transaction?: string;
}

/** What a network family does. Each method may throw `WalletChainError`. */
export interface ChainAdapter {
  chain: WalletChain;
  generate(): WalletIdentity;
  /** A private key or a recovery phrase. */
  fromSecret(text: string): WalletIdentity;
  /** The address in its standard form, or null when it is not an address of this family. */
  normalizeAddress(address: string): string | null;
  balances(context: ChainContext, address: string, tokens: readonly string[]): Promise<ChainBalances>;
  /** The native coin and every known token of the network, zero balances included (for the wallet view). */
  portfolio(context: ChainContext, address: string): Promise<ChainBalances>;
  prepareSend(context: ChainContext, address: string, input: SendInput): Promise<PreparedTransaction>;
  prepareCall(context: ChainContext, address: string, input: CallInput): Promise<PreparedTransaction>;
  history(context: ChainContext, address: string, limit: number): Promise<HistoryRow[]>;
  /** A token the address names or a symbol of the known ones, as the price source names it. */
  tokenKey(context: ChainContext, token: string): string | null;
}

/** Splits a decimal text into units: `1.5` and 6 decimals is 1500000. Throws on a wrong text. */
export function parseDecimal(text: string, decimals: number): bigint {
  const clean = text.trim();
  const match = /^(\d{1,30})(?:\.(\d{1,40}))?$/u.exec(clean);
  if (!match) throw new WalletChainError("The amount must be a plain decimal number such as 0.05.");
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals)
    throw new WalletChainError(`This token has at most ${decimals} decimals; the amount has more.`);
  const units = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (units <= 0n) throw new WalletChainError("The amount must be more than zero.");
  return units;
}

export function formatUnitsText(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/u, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** An error message with the RPC addresses and anything key-shaped cut out, at most 240 characters. */
export function safeMessage(error: unknown, rpcUrls: readonly string[]): string {
  let text =
    error instanceof Error
      ? "shortMessage" in error && typeof error.shortMessage === "string"
        ? error.shortMessage
        : error.message
      : "failed";
  for (const url of rpcUrls) {
    if (!url) continue;
    text = text.split(url).join("[RPC]");
    try {
      const parsed = new URL(url);
      for (const part of [parsed.pathname, parsed.search, parsed.password, parsed.username])
        if (part.length > 3) text = text.split(part).join("[RPC]");
    } catch {
      // Not a URL: the whole text was removed above.
    }
  }
  text = text
    .replace(/https?:\/\/[^\s"')]+/giu, "[address]")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > 240 ? `${text.slice(0, 239)}…` : text || "failed";
}
