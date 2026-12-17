import { type WalletNetwork, walletNetworksOf } from "@openbot/contracts/wallets";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Result } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import type { TrustAuditInput } from "../trust/trust-audit-log";
import { trustCardText } from "../trust/trust-tool-gate";
import { formatUnitsText, type PreparedTransaction, WalletChainError } from "./chain-types";
import { usdText } from "./wallet-prices";
import { adapterOf, type WalletService } from "./wallet-service";
import type { StoredWallet } from "./wallet-store";
import { balanceShape, callShape, historyShape, sendShape } from "./wallet-tool-schemas";

const logger = createOpenBotLogger("wallet-tools");

export type WalletDecision =
  | { answer: "accept"; byName?: string }
  | { answer: "decline"; byName?: string; note?: string }
  | { answer: "cancel" };

/** What an approver reads about one send. `command` and `reason` are the owner's card; `title` and `evidence` are for a manager. */
export interface WalletApprovalCard {
  walletId: string;
  spaceId: string;
  command: string;
  reason: string;
  title: string;
  evidence: string;
}

export type WalletAuditEntry = Pick<
  TrustAuditInput,
  "category" | "action" | "summary" | "outcome" | "amount" | "currency" | "answeredBy" | "answeredByKind"
>;

export interface WalletToolContext {
  agentId: string;
  agentName: string;
  service: WalletService;
  /** Asks the approver (the owner, or the space's top agent in a Hands-free space) and waits. */
  approve: (card: WalletApprovalCard) => Effect.Effect<WalletDecision>;
  /** Writes one line to the trust log for this agent, turn and space. */
  audit: (entry: WalletAuditEntry) => void;
}

function chainMessage(cause: unknown): string {
  return cause instanceof WalletChainError ? cause.message : "The network did not answer. Try again later.";
}

const parse = <S extends z.ZodRawShape>(shape: S, args: unknown) => z.strictObject(shape).safeParse(args ?? {});

function invalid(error: z.ZodError): ReturnType<typeof openBotToolFailure> {
  return openBotToolFailure(`${z.prettifyError(error)}\nCorrect the arguments and retry.`);
}

/** Finds the wallet and the network, or the failure that says what to correct. */
function target(ctx: WalletToolContext, wallet: string | undefined, network: string | undefined) {
  const found = ctx.service.resolve(ctx.agentId, wallet);
  if (typeof found === "string") return { failure: openBotToolFailure(found) } as const;
  const context = ctx.service.contextOf(found, network);
  if (!context)
    return {
      failure: openBotToolFailure(
        `This wallet uses ${walletNetworksOf(found.chain)
          .map((entry) => entry.id)
          .join(", ")}. Pick one of those.`,
      ),
    } as const;
  return { wallet: found, context } as const;
}

async function usdOf(
  ctx: WalletToolContext,
  network: WalletNetwork,
  prepared: PreparedTransaction,
): Promise<number | null> {
  let total = 0;
  let known = true;
  if (prepared.outflow) {
    const price = await ctx.service.prices.usd(network, prepared.outflow.symbol, prepared.outflow.token);
    if (price === null) known = false;
    else total += Number(prepared.outflow.amount) * price;
  }
  if (prepared.attached) {
    const price = await ctx.service.prices.usd(network, prepared.attached.symbol, null);
    if (price === null) known = false;
    else total += Number(prepared.attached.amount) * price;
  }
  return known ? Number(total.toFixed(2)) : null;
}

function amountLine(prepared: PreparedTransaction, usd: number | null): string {
  const coin = prepared.outflow ?? prepared.attached;
  if (!coin) return sourceText("status.wallets.card.amountNone");
  const usdShown = usdText(usd);
  return usdShown
    ? sourceText("status.wallets.card.amountUsd", { usd: usdShown, amount: coin.amount, symbol: coin.symbol })
    : sourceText("status.wallets.card.amountNoPrice", { amount: coin.amount, symbol: coin.symbol });
}

/** The owner's card for one send: what, how much, to whom, and what a contract call does in plain words. */
function buildCard(
  ctx: WalletToolContext,
  wallet: StoredWallet,
  network: WalletNetwork,
  prepared: PreparedTransaction,
  usd: number | null,
  purposeText: string,
  call: boolean,
  limitLine: string | null,
): WalletApprovalCard {
  const headline = prepared.outflow
    ? sourceText("status.wallets.card.send", {
        agent: ctx.agentName,
        amount: prepared.outflow.amount,
        symbol: prepared.outflow.symbol,
        wallet: wallet.name,
      })
    : sourceText("status.wallets.card.call", { agent: ctx.agentName, wallet: wallet.name });
  const actions = [
    headline,
    prepared.plain,
    sourceText("status.wallets.card.to", { to: prepared.destination }),
    sourceText("status.wallets.card.network", { network: network.name }),
    ...(prepared.fee ? [sourceText("status.wallets.card.fee", { fee: prepared.fee })] : []),
    prepared.simulation.note,
  ];
  const amount = amountLine(prepared, usd);
  const command = trustCardText({
    purpose: { text: purposeText, by: "agent" },
    action: actions,
    amount,
    details: [sourceText("status.wallets.card.details", { address: wallet.address }), ...prepared.technical].join("\n"),
  });
  const reason = [sourceText(call ? "status.wallets.card.reasonCall" : "status.wallets.card.reasonSend"), limitLine]
    .filter(Boolean)
    .join("\n");
  return {
    walletId: wallet.id,
    spaceId: wallet.spaceId,
    command,
    reason,
    title:
      `${ctx.agentName}: ${prepared.outflow ? `${prepared.outflow.amount} ${prepared.outflow.symbol}` : "wallet action"}`.slice(
        0,
        200,
      ),
    evidence: `${purposeText}\n${actions.join("\n")}\nAmount: ${amount}`.slice(0, 1500),
  };
}

const sendOrCall = Effect.fn("wallets.sendOrCall")(function* (
  ctx: WalletToolContext,
  args: {
    wallet?: string | undefined;
    network?: string | undefined;
    purpose: string;
    send?: { to: string; amount: string; token: string | undefined };
    call?: {
      to?: string | undefined;
      data?: string | undefined;
      value?: string | undefined;
      transaction?: string | undefined;
    };
  },
) {
  const picked = target(ctx, args.wallet, args.network);
  if ("failure" in picked) return picked.failure;
  const { wallet, context } = picked;
  const adapter = adapterOf(wallet.chain);
  const call = args.call !== undefined;
  const prepared = yield* Effect.tryPromise({
    try: () =>
      args.send
        ? adapter.prepareSend(context, wallet.address, { ...args.send, token: args.send.token ?? null })
        : adapter.prepareCall(context, wallet.address, args.call ?? {}),
    catch: (cause) => cause,
  }).pipe(Effect.result);
  if (Result.isFailure(prepared)) return openBotToolFailure(chainMessage(prepared.failure));
  const ready = prepared.success;
  if (!ready.simulation.ok)
    return openBotToolFailure(
      `The network test failed, so nothing was sent and the owner was not asked: ${ready.simulation.note}${ready.simulation.detail ? ` (${ready.simulation.detail})` : ""}`,
    );
  const usd = yield* Effect.promise(() => usdOf(ctx, context.network, ready).catch(() => null));
  const summary = `${ready.outflow ? `${ready.outflow.amount} ${ready.outflow.symbol}` : "a wallet action"}${usd === null ? "" : ` (about ${usdText(usd)} USD)`} from "${wallet.name}" to ${ready.destination} on ${context.network.name}`;

  // The optional daily limit of the wallet, in US dollars. A send it cannot price is refused, not guessed.
  let limitLine: string | null = null;
  if (wallet.dailyLimitUsd !== null && (ready.outflow || ready.attached)) {
    const sent = ctx.service.sentToday(wallet);
    const left = Math.max(0, wallet.dailyLimitUsd - sent.usd);
    if (usd === null) {
      ctx.audit({
        category: "spend",
        action: "wallet.send",
        summary: `Refused: no price for ${summary}`,
        outcome: "refused",
      });
      return openBotToolFailure(
        "This wallet has a daily limit, and Atelier cannot price this transfer, so it was refused. Send a coin or token with a public price, or ask the owner to change the limit.",
      );
    }
    if (usd > left) {
      ctx.audit({
        category: "spend",
        action: "wallet.send",
        summary: `Refused over the daily limit: ${summary}`,
        outcome: "refused",
      });
      return openBotToolFailure(
        `This would pass the daily limit of this wallet (${wallet.dailyLimitUsd} US dollars; about ${left.toFixed(2)} left in the last 24 hours). Send less, wait, or ask the owner to raise the limit.`,
      );
    }
    limitLine = sourceText("status.wallets.card.limitLeft", {
      left: left.toFixed(2),
      limit: String(wallet.dailyLimitUsd),
    });
  }

  const card = buildCard(ctx, wallet, context.network, ready, usd, args.purpose, call, limitLine);
  const decision = yield* ctx.approve(card);
  if (decision.answer !== "accept") {
    ctx.audit({
      category: "spend",
      action: call ? "wallet.sign_and_send" : "wallet.send",
      summary: `Not approved: ${summary}`,
      outcome: "declined",
      ...(decision.answer === "decline" && decision.byName ? { answeredBy: decision.byName } : {}),
    });
    return openBotToolFailure(
      decision.answer === "cancel"
        ? "The request was cancelled and nothing was sent."
        : `The approver said no and nothing was sent.${decision.answer === "decline" && decision.note ? ` Their note: ${decision.note.slice(0, 400)}` : ""} Do not ask again unless the owner asks.`,
    );
  }

  // Sign and send together with the record, and never half way: a sent transfer is always recorded.
  const sent = yield* ctx.service
    .withSendLock(
      wallet.id,
      Effect.uninterruptible(
        Effect.gen(function* () {
          const hash = yield* Effect.tryPromise({
            try: async () => ready.broadcast(ctx.service.secretFor(wallet.id)),
            catch: (cause) => cause,
          });
          yield* ctx.service
            .addActivity(wallet.id, {
              at: Date.now(),
              networkId: context.network.id,
              agentId: ctx.agentId,
              what: ready.outflow ? `${ready.outflow.amount} ${ready.outflow.symbol}` : "contract call",
              to: ready.destination,
              hash,
              usd,
            })
            .pipe(Effect.ignore);
          return hash;
        }),
      ),
    )
    .pipe(Effect.result);
  if (Result.isFailure(sent)) {
    ctx.audit({
      category: "spend",
      action: call ? "wallet.sign_and_send" : "wallet.send",
      summary: `Failed: ${summary}`,
      outcome: "refused",
    });
    logger.warn("A wallet send failed.", { walletId: wallet.id, network: context.network.id });
    return openBotToolFailure(`The network did not take it, so nothing was sent: ${chainMessage(sent.failure)}`);
  }
  const hash = sent.success;
  const explorer = `${context.network.explorerUrl}/tx/${hash}`;
  ctx.audit({
    category: "spend",
    action: call ? "wallet.sign_and_send" : "wallet.send",
    summary: `Sent ${summary} · tx ${hash}`,
    outcome: "approved",
    ...(ready.outflow
      ? { amount: Number(ready.outflow.amount), currency: ready.outflow.symbol.slice(0, 12) }
      : ready.attached
        ? { amount: Number(ready.attached.amount), currency: ready.attached.symbol.slice(0, 12) }
        : {}),
    ...(decision.byName
      ? { answeredBy: decision.byName, answeredByKind: "agent" as const }
      : { answeredBy: "owner", answeredByKind: "owner" as const }),
  });
  return openBotToolResult({
    status: "sent",
    transaction: hash,
    explorer,
    network: context.network.name,
    ...(usd === null ? {} : { usdEstimate: usd }),
    note: "The network may need a few moments to confirm. Check wallet_history before you tell the owner it arrived.",
  });
});

/** Answers an `openbot` wallet tool. The caller has already checked that the tool name is a wallet tool. */
export const handleWalletTool = Effect.fn("wallets.handle")(function* (
  tool: string,
  rawArguments: unknown,
  ctx: WalletToolContext,
) {
  if (tool === "wallet_list") {
    const held = ctx.service.forAgent(ctx.agentId);
    const wallets = yield* Effect.promise(() =>
      Promise.all(
        held.map(async (wallet) => {
          const context = ctx.service.contextOf(wallet, undefined);
          let balance: { symbol: string; amount: string; usd: number | null } | null = null;
          if (context) {
            try {
              const read = await adapterOf(wallet.chain).balances(context, wallet.address, []);
              const amount = formatUnitsText(read.native, read.decimals);
              const price = await ctx.service.prices.usd(context.network, read.symbol, null);
              balance = {
                symbol: read.symbol,
                amount,
                usd: price === null ? null : Number((Number(amount) * price).toFixed(2)),
              };
            } catch {
              balance = null;
            }
          }
          const sent = ctx.service.sentToday(wallet);
          return {
            name: wallet.name,
            address: wallet.address,
            chain: wallet.chain === "evm" ? "ethereum-style" : "solana",
            defaultNetwork: wallet.networkId,
            networks: walletNetworksOf(wallet.chain).map((network) => network.id),
            balance,
            ...(wallet.dailyLimitUsd === null
              ? {}
              : { dailyLimitUsd: wallet.dailyLimitUsd, sentLast24hUsd: Number(sent.usd.toFixed(2)) }),
          };
        }),
      ),
    );
    return openBotToolResult({ wallets });
  }
  if (tool === "wallet_balance") {
    const parsed = parse(balanceShape, rawArguments);
    if (!parsed.success) return invalid(parsed.error);
    const picked = target(ctx, parsed.data.wallet, parsed.data.network);
    if ("failure" in picked) return picked.failure;
    const { wallet, context } = picked;
    const read = yield* Effect.tryPromise({
      try: () => adapterOf(wallet.chain).balances(context, wallet.address, parsed.data.tokens ?? []),
      catch: (cause) => cause,
    }).pipe(Effect.result);
    if (Result.isFailure(read)) return openBotToolFailure(chainMessage(read.failure));
    const balances = read.success;
    const native = formatUnitsText(balances.native, balances.decimals);
    const nativePrice = yield* Effect.promise(() => ctx.service.prices.usd(context.network, balances.symbol, null));
    const tokens = yield* Effect.promise(() =>
      Promise.all(
        balances.tokens.slice(0, 40).map(async (token, index) => {
          const amount = formatUnitsText(token.raw, token.decimals);
          const price = index < 8 ? await ctx.service.prices.usd(context.network, token.symbol, token.token) : null;
          return {
            symbol: token.symbol,
            token: token.token,
            amount,
            ...(price === null ? {} : { usd: Number((Number(amount) * price).toFixed(2)) }),
          };
        }),
      ),
    );
    return openBotToolResult({
      wallet: wallet.name,
      address: wallet.address,
      network: context.network.name,
      native: {
        symbol: balances.symbol,
        amount: native,
        ...(nativePrice === null ? {} : { usd: Number((Number(native) * nativePrice).toFixed(2)) }),
      },
      tokens,
    });
  }
  if (tool === "wallet_send") {
    const parsed = parse(sendShape, rawArguments);
    if (!parsed.success) return invalid(parsed.error);
    const { to, amount, token, ...rest } = parsed.data;
    return yield* sendOrCall(ctx, { ...rest, send: { to, amount, token } });
  }
  if (tool === "wallet_sign_and_send") {
    const parsed = parse(callShape, rawArguments);
    if (!parsed.success) return invalid(parsed.error);
    const { to, data, value, transaction, ...rest } = parsed.data;
    return yield* sendOrCall(ctx, { ...rest, call: { to, data, value, transaction } });
  }
  if (tool === "wallet_history") {
    const parsed = parse(historyShape, rawArguments);
    if (!parsed.success) return invalid(parsed.error);
    const picked = target(ctx, parsed.data.wallet, parsed.data.network);
    if ("failure" in picked) return picked.failure;
    const { wallet, context } = picked;
    const chain = yield* Effect.tryPromise({
      try: () => adapterOf(wallet.chain).history(context, wallet.address, parsed.data.limit ?? 15),
      catch: (cause) => cause,
    }).pipe(Effect.result);
    const sent = wallet.activity
      .filter((row) => row.networkId === context.network.id)
      .slice(-(parsed.data.limit ?? 15))
      .reverse()
      .map((row) => ({
        at: new Date(row.at).toISOString(),
        sentBy: row.agentId,
        what: row.what,
        to: row.to,
        transaction: row.hash,
      }));
    return openBotToolResult({
      wallet: wallet.name,
      network: context.network.name,
      transactions: Result.isSuccess(chain) ? chain.success : [],
      ...(Result.isFailure(chain)
        ? { note: `The chain history is not available now (${chainMessage(chain.failure)}).` }
        : {}),
      sentThroughAtelier: sent,
    });
  }
  return null;
});
