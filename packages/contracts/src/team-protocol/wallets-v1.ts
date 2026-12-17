// Optional space wallets wire contract of this fork, under `fork-host-v1`.
//
// What it adds, recorded here because freezing it makes it permanent. Every route is for the owner
// only (403 for any other member). No request or answer holds a private key or a recovery phrase,
// except `import` (the owner's request) and `reveal` (the one-time answer to the owner):
//
// - `POST /v1/wallets/list` `{ spaceId }` answers `{ wallets }`: `WalletView` of `wallets.ts`.
// - `POST /v1/wallets/create` `{ spaceId, name, chain, networkId? }` makes a wallet on the host and
//   answers `{ wallet }`. `chain` is `evm` or `solana`.
// - `POST /v1/wallets/import` `{ spaceId, name, chain, secret }` imports a private key or a recovery
//   phrase and answers `{ wallet }`.
// - `POST /v1/wallets/update` `{ walletId, name?, networkId?, rpcUrls?, agentIds?, dailyLimitUsd? }`
//   answers `{ wallet }`. `dailyLimitUsd: null` removes the limit; an `rpcUrls` value of `""` puts the
//   default address back. An agent that is not in the space of the wallet is refused (409).
// - `POST /v1/wallets/balance` `{ walletId, networkId? }` answers `{ balance }`: `WalletBalanceView`.
// - `POST /v1/wallets/reveal` `{ walletId, confirmed: true }` answers `{ kind, secret }`: the recovery
//   phrase (`seed`) or the private key (`key`). The host writes one line in the audit trail.
// - `POST /v1/wallets/remove` `{ walletId, confirmed: true }` removes the wallet and its key for
//   good, and answers `{ removed: true }`.
//
// A fork host built before these routes answers 404, so a client hides the section there. A present
// malformed value fails closed. The bounds are written out: this file must not move with an IPC limit.

import { type DynamicRecord, isDynamicRecord } from "../runtime-values";
import type { WalletBalanceView, WalletRevealKind, WalletView } from "../wallets";
import {
  type AdminDecoder,
  adminRoute,
  boolean as bool,
  count,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";
import { FORK_HOST_CAPABILITY } from "./fork-host-v1";

export const WALLETS_CAPABILITY = FORK_HOST_CAPABILITY;

export const WALLETS_ROUTES = {
  list: "/v1/wallets/list",
  create: "/v1/wallets/create",
  import: "/v1/wallets/import",
  update: "/v1/wallets/update",
  balance: "/v1/wallets/balance",
  reveal: "/v1/wallets/reveal",
  remove: "/v1/wallets/remove",
} as const;

const money: AdminDecoder = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1e9)
    throw new Error("Invalid wallet limit.");
  return value;
};

/** A value in US dollars, such as a balance. An empty wallet is worth $0. */
const usdValue: AdminDecoder = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid wallet value.");
  return value;
};

const name: AdminDecoder = (value) => {
  const text = string(60)(value);
  if (typeof text !== "string" || text.trim().length === 0) throw new Error("Invalid wallet name.");
  return text;
};

const urlMap: AdminDecoder = (value) => {
  if (!isDynamicRecord(value)) throw new Error("Invalid wallet addresses.");
  const entries = Object.entries(value);
  if (entries.length > 8) throw new Error("Invalid wallet addresses.");
  return Object.fromEntries(entries.map(([key, entry]) => [String(identifier(key)), string(300)(entry)]));
};

const chain = oneOf("evm", "solana");

const wallet = fields({
  id: identifier,
  spaceId: identifier,
  name: string(60),
  chain,
  address: string(128),
  networkId: identifier,
  rpcUrls: urlMap,
  agentIds: list(identifier, 200),
  dailyLimitUsd: nullable(money),
  source: oneOf("generated", "imported"),
  createdAt: count,
  exported: bool,
});

const confirmed: AdminDecoder = (value) => {
  if (value !== true) throw new Error("A confirmation is needed.");
  return true;
};

const walletAnswer = fields({ wallet });

export const WALLETS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [WALLETS_ROUTES.list, adminRoute(fields({ spaceId: identifier }), fields({ wallets: list(wallet, 50) }))],
  [
    WALLETS_ROUTES.create,
    adminRoute(fields({ spaceId: identifier, name, chain }, { networkId: identifier }), walletAnswer),
  ],
  [
    WALLETS_ROUTES.import,
    adminRoute(fields({ spaceId: identifier, name, chain, secret: string(2_000) }), walletAnswer),
  ],
  [
    WALLETS_ROUTES.update,
    adminRoute(
      fields(
        { walletId: identifier },
        {
          name,
          networkId: identifier,
          rpcUrls: urlMap,
          agentIds: list(identifier, 200),
          dailyLimitUsd: nullable(money),
        },
      ),
      walletAnswer,
    ),
  ],
  [
    WALLETS_ROUTES.balance,
    adminRoute(
      fields({ walletId: identifier }, { networkId: identifier }),
      fields({
        balance: fields({
          walletId: identifier,
          networkId: identifier,
          symbol: string(20),
          amount: nullable(string(80)),
          usd: nullable(usdValue),
          error: nullable(string(400)),
        }),
      }),
    ),
  ],
  [
    WALLETS_ROUTES.reveal,
    adminRoute(
      fields({ walletId: identifier, confirmed }),
      fields({ kind: oneOf("seed", "key"), secret: string(2_000) }),
    ),
  ],
  [WALLETS_ROUTES.remove, adminRoute(fields({ walletId: identifier, confirmed }), fields({ removed: confirmed }))],
]);

function codecResponse(route: string, value: unknown): DynamicRecord {
  const decoded = WALLETS_CODECS.get(route)?.response(200, value);
  if (!isDynamicRecord(decoded)) throw new Error("Invalid wallet answer.");
  return decoded;
}

function readWallet(value: unknown): WalletView {
  if (!isDynamicRecord(value)) throw new Error("Invalid wallet.");
  const rpcUrls: Record<string, string> = {};
  if (isDynamicRecord(value.rpcUrls))
    for (const [key, entry] of Object.entries(value.rpcUrls)) if (typeof entry === "string") rpcUrls[key] = entry;
  return {
    id: String(value.id),
    spaceId: String(value.spaceId),
    name: String(value.name),
    chain: value.chain === "solana" ? "solana" : "evm",
    address: String(value.address),
    networkId: String(value.networkId),
    rpcUrls,
    agentIds: Array.isArray(value.agentIds) ? value.agentIds.map(String) : [],
    dailyLimitUsd: typeof value.dailyLimitUsd === "number" ? value.dailyLimitUsd : null,
    source: value.source === "imported" ? "imported" : "generated",
    createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
    exported: value.exported === true,
  };
}

/** The wallets of an answer to `list`, checked. */
export function decodeWalletList(value: unknown): WalletView[] {
  const answer = codecResponse(WALLETS_ROUTES.list, value);
  return Array.isArray(answer.wallets) ? answer.wallets.map(readWallet) : [];
}

/** The wallet of an answer to `create`, `import` or `update`, checked. */
export function decodeWalletAnswer(value: unknown): WalletView {
  return readWallet(codecResponse(WALLETS_ROUTES.update, value).wallet);
}

export function decodeWalletBalance(value: unknown): WalletBalanceView {
  const balance = codecResponse(WALLETS_ROUTES.balance, value).balance;
  if (!isDynamicRecord(balance)) throw new Error("Invalid wallet balance.");
  return {
    walletId: String(balance.walletId),
    networkId: String(balance.networkId),
    symbol: String(balance.symbol),
    amount: typeof balance.amount === "string" ? balance.amount : null,
    usd: typeof balance.usd === "number" ? balance.usd : null,
    error: typeof balance.error === "string" ? balance.error : null,
  };
}

export function decodeWalletReveal(value: unknown): { kind: WalletRevealKind; secret: string } {
  const answer = codecResponse(WALLETS_ROUTES.reveal, value);
  return { kind: answer.kind === "seed" ? "seed" : "key", secret: String(answer.secret) };
}

export function decodeWalletRemoved(value: unknown): void {
  codecResponse(WALLETS_ROUTES.remove, value);
}
