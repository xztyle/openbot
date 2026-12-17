import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { WALLETS_CAPABILITY, WALLETS_ROUTES } from "@openbot/contracts/team-protocol/wallets-v1";
import type { WalletUpdate } from "@openbot/contracts/wallets";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { WalletFailure, type WalletService } from "../../backend/wallets/wallet-service";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(WALLETS_ROUTES));

const STATUS: Record<WalletFailure["code"], number> = {
  "not-found": 404,
  "bad-input": 400,
  "secret-invalid": 400,
  exists: 409,
  "agent-not-in-space": 409,
  "unknown-space": 404,
  "too-many": 409,
  storage: 500,
};

/** A refusal of the service as the error the owner reads. A cause never goes out: it can hold a path. */
async function run<A>(effect: Effect.Effect<A, WalletFailure>): Promise<A> {
  try {
    return await Effect.runPromise(effect);
  } catch (error) {
    const failure = error instanceof WalletFailure ? error : null;
    if (failure) throw new HttpError(STATUS[failure.code], failure.message);
    throw new HttpError(500, sourceText("error.wallets.storage"));
  }
}

const text = (value: unknown, maximum: number): string | null =>
  isString(value) && value.length > 0 && value.length <= maximum ? value : null;

function decodeUpdate(body: DynamicRecord): WalletUpdate {
  const update: WalletUpdate = {};
  if (body.name !== undefined) {
    const name = text(body.name, 60);
    if (name === null) throw new HttpError(400, sourceText("error.wallets.nameInvalid"));
    update.name = name;
  }
  if (body.networkId !== undefined) {
    const id = text(body.networkId, 128);
    if (id === null) throw new HttpError(400, sourceText("error.wallets.networkUnknown"));
    update.networkId = id;
  }
  if (body.rpcUrls !== undefined) {
    if (!isDynamicRecord(body.rpcUrls)) throw new HttpError(400, sourceText("error.wallets.rpcInvalid"));
    const urls: Record<string, string> = {};
    for (const [id, url] of Object.entries(body.rpcUrls)) {
      if (!isString(url) || url.length > 300) throw new HttpError(400, sourceText("error.wallets.rpcInvalid"));
      urls[id] = url;
    }
    update.rpcUrls = urls;
  }
  if (body.agentIds !== undefined) {
    if (!Array.isArray(body.agentIds) || body.agentIds.length > 200 || !body.agentIds.every((id) => isString(id)))
      throw new HttpError(400, "Invalid wallet agents.");
    update.agentIds = body.agentIds.filter(isString);
  }
  if (body.dailyLimitUsd !== undefined) {
    const limit = body.dailyLimitUsd;
    if (limit !== null && (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0 || limit > 1e9))
      throw new HttpError(400, "Invalid wallet limit.");
    update.dailyLimitUsd = limit;
  }
  return update;
}

/**
 * The space wallet routes of this fork (`wallets-v1.ts`, under `fork-host-v1`). Only the owner calls them
 * (approvals tier 2: money). The engine is `src/backend/wallets/wallet-service.ts`. No answer holds a key
 * except the owner's one-time `reveal`; no body or answer is logged here.
 */
export async function routeWallets(
  context: TeamApiRequestContext,
  wallets: WalletService | null | undefined,
): Promise<RouteOutcome> {
  const { url } = context;
  if (context.method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  if (context.member.role !== "owner") throw new HttpError(403, sourceText("error.wallets.ownerOnly"));
  if (!wallets || !context.capabilities.has(WALLETS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.workspaceUnsupported"));
  const body = await readJson(context.request);
  if (!isDynamicRecord(body)) throw new HttpError(400, "Invalid wallet request.");
  const id = (key: string): string => {
    const value = text(body[key], 128);
    if (value === null) throw new HttpError(400, "Invalid wallet request.");
    return value;
  };
  const chain = () => {
    const value = body.chain;
    if (value !== "evm" && value !== "solana") throw new HttpError(400, "Invalid wallet request.");
    return value;
  };
  switch (url.pathname) {
    case WALLETS_ROUTES.list:
      return context.json(200, { wallets: wallets.list(id("spaceId")) });
    case WALLETS_ROUTES.create: {
      const networkId = body.networkId === undefined ? undefined : id("networkId");
      const wallet = await run(
        wallets.create({
          spaceId: id("spaceId"),
          name: text(body.name, 60) ?? "",
          chain: chain(),
          ...(networkId === undefined ? {} : { networkId }),
        }),
      );
      return context.json(200, { wallet });
    }
    case WALLETS_ROUTES.import: {
      const secret = text(body.secret, 2_000);
      if (secret === null) throw new HttpError(400, sourceText("error.wallets.secretInvalid"));
      const wallet = await run(
        wallets.importWallet({ spaceId: id("spaceId"), name: text(body.name, 60) ?? "", chain: chain(), secret }),
      );
      return context.json(200, { wallet });
    }
    case WALLETS_ROUTES.update:
      return context.json(200, { wallet: await run(wallets.update(id("walletId"), decodeUpdate(body))) });
    case WALLETS_ROUTES.balance: {
      const networkId = body.networkId === undefined ? undefined : id("networkId");
      return context.json(200, { balance: await run(wallets.balance(id("walletId"), networkId)) });
    }
    case WALLETS_ROUTES.portfolio:
      return context.json(200, {
        portfolio: await run(wallets.portfolio(id("walletId"), body.fresh === true)),
      });
    case WALLETS_ROUTES.activity:
      return context.json(200, { activity: await run(wallets.activity(id("walletId"), body.fresh === true)) });
    case WALLETS_ROUTES.reveal: {
      if (body.confirmed !== true) throw new HttpError(400, "A confirmation is needed.");
      return context.json(200, await run(wallets.reveal(id("walletId"))));
    }
    case WALLETS_ROUTES.remove: {
      if (body.confirmed !== true) throw new HttpError(400, "A confirmation is needed.");
      await run(wallets.remove(id("walletId")));
      return context.json(200, { removed: true });
    }
    default:
      return "unmatched";
  }
}
