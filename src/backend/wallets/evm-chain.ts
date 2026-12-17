import { sourceText } from "@openbot/i18n/source";
import { generateMnemonic as scureMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  erc20Abi,
  formatEther,
  getAddress,
  type Hex,
  http,
  isAddress,
  isHex,
  type PublicClient,
  parseAbi,
} from "viem";
import { type Account, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { arbitrum, base, type Chain, mainnet } from "viem/chains";
import { z } from "zod";
import {
  type CallInput,
  type ChainAdapter,
  type ChainContext,
  formatUnitsText,
  type HistoryRow,
  type PreparedTransaction,
  parseDecimal,
  type SendInput,
  safeMessage,
  type TokenBalance,
  WalletChainError,
} from "./chain-types";
import type { WalletSecret } from "./wallet-store";

const CHAINS: Readonly<Record<string, Chain>> = { ethereum: mainnet, base, arbitrum };

/** A token the wallet viewer and the agents know by name: its official contract on one network. */
export interface KnownEvmToken {
  address: string;
  decimals: number;
  /** The symbol as people write it, when it differs from the (upper case) key, such as `USDC.e`. */
  symbol?: string;
  name: string;
}

/**
 * Well-known tokens by network, so an agent can say `USDC` and the wallet view lists them. These are
 * the official contracts of each issuer on each network. Lower case here; checksummed on use. The key
 * is the upper-case symbol.
 */
export const KNOWN_EVM_TOKENS: Readonly<Record<string, Readonly<Record<string, KnownEvmToken>>>> = {
  ethereum: {
    USDC: { address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6, name: "USD Coin" },
    USDT: { address: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6, name: "Tether USD" },
    DAI: { address: "0x6b175474e89094c44da98b954eedeac495271d0f", decimals: 18, name: "Dai" },
    WETH: { address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", decimals: 18, name: "Wrapped Ether" },
    WBTC: { address: "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", decimals: 8, name: "Wrapped Bitcoin" },
    LINK: { address: "0x514910771af9ca656af840dff83e8264ecf986ca", decimals: 18, name: "Chainlink" },
    UNI: { address: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", decimals: 18, name: "Uniswap" },
  },
  base: {
    USDC: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6, name: "USD Coin" },
    USDT: { address: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", decimals: 6, name: "Tether USD" },
    DAI: { address: "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", decimals: 18, name: "Dai" },
    WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18, name: "Wrapped Ether" },
    CBBTC: {
      address: "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
      decimals: 8,
      symbol: "cbBTC",
      name: "Coinbase Wrapped BTC",
    },
  },
  arbitrum: {
    USDC: { address: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", decimals: 6, name: "USD Coin" },
    "USDC.E": {
      address: "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8",
      decimals: 6,
      symbol: "USDC.e",
      name: "Bridged USDC",
    },
    USDT: { address: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", decimals: 6, name: "Tether USD" },
    DAI: { address: "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1", decimals: 18, name: "Dai" },
    WETH: { address: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1", decimals: 18, name: "Wrapped Ether" },
    WBTC: { address: "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f", decimals: 8, name: "Wrapped Bitcoin" },
    ARB: { address: "0x912ce59144191c1204e64559fe8253a0e49e6548", decimals: 18, name: "Arbitrum" },
    LINK: { address: "0xf97f4df75117a78c1a5a0dbb814af92458539fb4", decimals: 18, name: "Chainlink" },
  },
};

const explorerAddress = z.looseObject({ hash: z.string() });
const explorerPage = z.looseObject({
  items: z.array(
    z.looseObject({
      hash: z.string(),
      timestamp: z.string().nullish(),
      value: z.string().nullish(),
      method: z.string().nullish(),
      status: z.string().nullish(),
      from: explorerAddress.nullish(),
      to: explorerAddress.nullish(),
    }),
  ),
});

const explorerTokenPage = z.looseObject({
  items: z.array(
    z.looseObject({
      transaction_hash: z.string().nullish(),
      tx_hash: z.string().nullish(),
      timestamp: z.string().nullish(),
      from: explorerAddress.nullish(),
      to: explorerAddress.nullish(),
      total: z.looseObject({ value: z.string().nullish() }).nullish(),
      token: z.looseObject({ address_hash: z.string().nullish(), address: z.string().nullish() }).nullish(),
    }),
  ),
});

const BLOCKSCOUT: Readonly<Record<string, string>> = {
  ethereum: "https://eth.blockscout.com",
  base: "https://base.blockscout.com",
  arbitrum: "https://arbitrum.blockscout.com",
};

/** The functions Atelier can explain in plain words. Anything else is described as an unknown action. */
const EXPLAINED_ABI = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transferFrom(address from, address to, uint256 amount) returns (bool)",
  "function deposit() payable",
  "function withdraw(uint256 amount)",
  "function setApprovalForAll(address operator, bool approved)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
]);

const UNLIMITED = 2n ** 255n;

function chainOf(context: ChainContext): Chain {
  const chain = CHAINS[context.network.id];
  if (!chain) throw new WalletChainError("This network is not supported.");
  return chain;
}

function publicClient(context: ChainContext): PublicClient {
  return createPublicClient({
    chain: chainOf(context),
    transport: http(context.rpcUrl, { timeout: 20_000, retryCount: 1 }),
  });
}

/** An address that was checked before, in its standard form. */
function addressOf(value: string): Address {
  return getAddress(value.toLowerCase());
}

function accountOf(secret: WalletSecret): Account {
  if (secret.kind === "seed") return mnemonicToAccount(secret.value);
  if (!isHex(secret.value)) throw new WalletChainError("The stored key is not readable.");
  return privateKeyToAccount(secret.value);
}

function shorten(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function failure(error: unknown, context: ChainContext, what: string): WalletChainError {
  if (error instanceof WalletChainError) return error;
  return new WalletChainError(`${what}: ${safeMessage(error, [context.rpcUrl])}`);
}

function tokenAddress(context: ChainContext, token: string): { address: Address; decimals: number | null } {
  const known = KNOWN_EVM_TOKENS[context.network.id]?.[token.trim().toUpperCase()];
  if (known) return { address: getAddress(known.address), decimals: known.decimals };
  if (isAddress(token.trim(), { strict: false }))
    return { address: getAddress(token.trim().toLowerCase()), decimals: null };
  throw new WalletChainError(
    `Unknown token "${token.slice(0, 40)}" on ${context.network.name}. Use a symbol (${Object.keys(KNOWN_EVM_TOKENS[context.network.id] ?? {}).join(", ")}) or the token's contract address.`,
  );
}

async function tokenMeta(client: PublicClient, address: Address, known: number | null) {
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20Abi, functionName: "symbol" }).catch(() => "TOKEN"),
    known !== null ? Promise.resolve(known) : client.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
  ]);
  return { symbol: String(symbol).slice(0, 12), decimals: Number(decimals) };
}

/** Plain words for the call data, and the technical line. */
function explainCall(context: ChainContext, to: string, data: Hex): { plain: string; technical: string } {
  const contract = shorten(to);
  const network = context.network.name;
  try {
    const decoded = decodeFunctionData({ abi: EXPLAINED_ABI, data });
    const technical = `${decoded.functionName}(${(decoded.args ?? []).map(String).join(", ")})`;
    switch (decoded.functionName) {
      case "transfer":
        return { plain: sourceText("status.wallets.plain.transfer", { to: shorten(decoded.args[0]) }), technical };
      case "approve": {
        const [spender, amount] = decoded.args;
        return {
          plain: sourceText(
            amount >= UNLIMITED ? "status.wallets.plain.approveAll" : "status.wallets.plain.approveSome",
            {
              spender: shorten(spender),
            },
          ),
          technical,
        };
      }
      case "transferFrom":
        return { plain: sourceText("status.wallets.plain.transferFrom"), technical };
      case "deposit":
        return { plain: sourceText("status.wallets.plain.deposit", { contract, network }), technical };
      case "withdraw":
        return { plain: sourceText("status.wallets.plain.withdraw", { contract, network }), technical };
      case "setApprovalForAll":
        return {
          plain: sourceText(
            decoded.args[1] ? "status.wallets.plain.collectiblesAll" : "status.wallets.plain.collectiblesNone",
            { operator: shorten(decoded.args[0]) },
          ),
          technical,
        };
      case "safeTransferFrom":
        return { plain: sourceText("status.wallets.plain.collectible"), technical };
    }
  } catch {
    // Not a function that Atelier can explain.
  }
  return {
    plain: sourceText("status.wallets.plain.unknownCall", { contract, network }),
    technical: `unknown function ${data.slice(0, 10)}`,
  };
}

export const evmAdapter: ChainAdapter = {
  chain: "evm",

  generate() {
    const phrase = scureMnemonic(wordlist, 128);
    return { address: mnemonicToAccount(phrase).address, secret: { kind: "seed", value: phrase } };
  },

  fromSecret(text) {
    const clean = text.trim();
    const hex = clean.startsWith("0x") ? clean : `0x${clean}`;
    if (/^0x[0-9a-fA-F]{64}$/u.test(hex)) {
      const value = hex.toLowerCase();
      if (isHex(value)) return { address: privateKeyToAccount(value).address, secret: { kind: "key", value } };
    }
    const phrase = clean.toLowerCase().split(/\s+/u).join(" ");
    if (phrase.split(" ").length >= 12 && validateMnemonic(phrase, wordlist))
      return { address: mnemonicToAccount(phrase).address, secret: { kind: "seed", value: phrase } };
    throw new WalletChainError("That is not a valid private key or recovery phrase for Ethereum.");
  },

  normalizeAddress(address) {
    const clean = address.trim();
    if (!isAddress(clean, { strict: false })) return null;
    try {
      return getAddress(clean.toLowerCase());
    } catch {
      return null;
    }
  },

  async balances(context, address, tokens) {
    const client = publicClient(context);
    try {
      const native = await client.getBalance({ address: addressOf(address) });
      const wanted = new Map<string, { address: Address; decimals: number | null }>();
      for (const [, known] of Object.entries(KNOWN_EVM_TOKENS[context.network.id] ?? {}))
        wanted.set(known.address, { address: getAddress(known.address), decimals: known.decimals });
      for (const token of tokens) {
        const found = tokenAddress(context, token);
        wanted.set(found.address.toLowerCase(), found);
      }
      const rows: TokenBalance[] = [];
      await Promise.all(
        [...wanted.values()].map(async (entry) => {
          try {
            const raw = await client.readContract({
              address: entry.address,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [addressOf(address)],
            });
            if (raw === 0n && !tokens.some((t) => t.toLowerCase() === entry.address.toLowerCase())) return;
            const meta = await tokenMeta(client, entry.address, entry.decimals);
            rows.push({ token: entry.address, symbol: meta.symbol, decimals: meta.decimals, raw });
          } catch {
            // A token that does not answer is left out.
          }
        }),
      );
      return { symbol: context.network.symbol, decimals: 18, native, tokens: rows };
    } catch (error) {
      throw failure(error, context, "The balance could not be read");
    }
  },

  async portfolio(context, address) {
    const client = publicClient(context);
    const owner = addressOf(address);
    const known = Object.entries(KNOWN_EVM_TOKENS[context.network.id] ?? {});
    const contracts = known.map(([, token]) => ({
      address: getAddress(token.address),
      abi: erc20Abi,
      functionName: "balanceOf" as const,
      args: [owner] as const,
    }));
    try {
      const [native, raws] = await Promise.all([
        client.getBalance({ address: owner }),
        // One call for every token (Multicall3). A node that has no Multicall3 is asked one token at a time.
        client.multicall({ contracts, allowFailure: true }).then(
          (results) => results.map((result) => (result.status === "success" ? result.result : null)),
          () =>
            Promise.all(
              contracts.map((contract) =>
                client.readContract(contract).then(
                  (raw) => raw,
                  () => null,
                ),
              ),
            ),
        ),
      ]);
      const tokens: TokenBalance[] = [];
      known.forEach(([key, token], index) => {
        const raw = raws[index];
        // A token that did not answer is left out, not shown as empty.
        if (raw === null || raw === undefined) return;
        tokens.push({
          token: token.address,
          symbol: token.symbol ?? key,
          name: token.name,
          decimals: token.decimals,
          raw,
        });
      });
      return { symbol: context.network.symbol, decimals: 18, native, tokens };
    } catch (error) {
      throw failure(error, context, "The balance could not be read");
    }
  },

  async prepareSend(context, address, input: SendInput): Promise<PreparedTransaction> {
    const client = publicClient(context);
    const chain = chainOf(context);
    const to = evmAdapter.normalizeAddress(input.to);
    if (!to) throw new WalletChainError("The destination is not a valid Ethereum address.");
    const target = addressOf(to);
    const from = addressOf(address);
    try {
      if (input.token === null) {
        const value = parseDecimal(input.amount, 18);
        const [gas, fees, balance] = await Promise.all([
          client.estimateGas({ account: from, to: target, value }).catch((error) => {
            throw new WalletChainError(`The network would refuse this: ${safeMessage(error, [context.rpcUrl])}`);
          }),
          client.estimateFeesPerGas(),
          client.getBalance({ address: from }),
        ]);
        const fee = gas * (fees.maxFeePerGas ?? fees.gasPrice ?? 0n);
        const enough = balance >= value + fee;
        return {
          chain: "evm",
          networkId: context.network.id,
          outflow: { symbol: context.network.symbol, amount: formatUnitsText(value, 18), decimals: 18, token: null },
          attached: null,
          destination: to,
          plain: sourceText("status.wallets.plain.sendCoins", {
            amount: formatUnitsText(value, 18),
            symbol: context.network.symbol,
            network: context.network.name,
            to,
          }),
          technical: [`gas ${gas}`, `network ${context.network.name} (chain ${chain.id})`],
          simulation: enough
            ? { ok: true, note: sourceText("status.wallets.test.ok") }
            : { ok: false, note: sourceText("status.wallets.test.notEnough") },
          fee: `${formatEther(fee)} ${context.network.symbol}`,
          broadcast: async (secret) => {
            const walletClient = createWalletClient({
              account: accountOf(secret),
              chain,
              transport: http(context.rpcUrl, { timeout: 30_000, retryCount: 0 }),
            });
            try {
              return await walletClient.sendTransaction({ to: target, value });
            } catch (error) {
              throw failure(error, context, "The network refused the transfer");
            }
          },
        };
      }
      const found = tokenAddress(context, input.token);
      const meta = await tokenMeta(client, found.address, found.decimals);
      const units = parseDecimal(input.amount, meta.decimals);
      const held = await client.readContract({
        address: found.address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [from],
      });
      const simulated = await client
        .simulateContract({
          address: found.address,
          abi: erc20Abi,
          functionName: "transfer",
          args: [target, units],
          account: from,
        })
        .then((result) => ({ ok: true as const, request: result.request }))
        .catch((error) => ({ ok: false as const, note: safeMessage(error, [context.rpcUrl]) }));
      const [fees] = await Promise.all([client.estimateFeesPerGas()]);
      const gas = simulated.ok
        ? await client
            .estimateContractGas({
              address: found.address,
              abi: erc20Abi,
              functionName: "transfer",
              args: [target, units],
              account: from,
            })
            .catch(() => null)
        : null;
      const fee = gas === null ? null : gas * (fees.maxFeePerGas ?? fees.gasPrice ?? 0n);
      const enough = held >= units;
      return {
        chain: "evm",
        networkId: context.network.id,
        outflow: {
          symbol: meta.symbol,
          amount: formatUnitsText(units, meta.decimals),
          decimals: meta.decimals,
          token: found.address,
        },
        attached: null,
        destination: to,
        plain: sourceText("status.wallets.plain.sendCoins", {
          amount: formatUnitsText(units, meta.decimals),
          symbol: meta.symbol,
          network: context.network.name,
          to,
        }),
        technical: [`token contract ${found.address}`, `network ${context.network.name} (chain ${chain.id})`],
        simulation: !enough
          ? {
              ok: false,
              note: sourceText("status.wallets.test.heldOnly", {
                amount: formatUnitsText(held, meta.decimals),
                symbol: meta.symbol,
              }),
            }
          : simulated.ok
            ? { ok: true, note: sourceText("status.wallets.test.ok") }
            : { ok: false, note: sourceText("status.wallets.test.failed"), detail: simulated.note },
        fee: fee === null ? null : `${formatEther(fee)} ${context.network.symbol}`,
        broadcast: async (secret) => {
          const walletClient = createWalletClient({
            account: accountOf(secret),
            chain,
            transport: http(context.rpcUrl, { timeout: 30_000, retryCount: 0 }),
          });
          try {
            return await walletClient.writeContract({
              address: found.address,
              abi: erc20Abi,
              functionName: "transfer",
              args: [target, units],
              chain,
            });
          } catch (error) {
            throw failure(error, context, "The network refused the transfer");
          }
        },
      };
    } catch (error) {
      throw failure(error, context, "The transfer could not be prepared");
    }
  },

  async prepareCall(context, address, input: CallInput): Promise<PreparedTransaction> {
    const client = publicClient(context);
    const chain = chainOf(context);
    if (!input.to) throw new WalletChainError("An Ethereum call needs `to` (the contract) and `data`.");
    const to = evmAdapter.normalizeAddress(input.to);
    if (!to) throw new WalletChainError("The contract address is not valid.");
    const target = addressOf(to);
    const data = input.data ?? "0x";
    if (!isHex(data) || data.length % 2 !== 0 || data.length > 2 + 2 * 24_000)
      throw new WalletChainError("`data` must be 0x-prefixed hex.");
    const value = input.value ? parseDecimal(input.value, 18) : 0n;
    const from = addressOf(address);
    try {
      const [gas, fees, called] = await Promise.all([
        client.estimateGas({ account: from, to: target, data, value }).catch(() => null),
        client.estimateFeesPerGas(),
        client
          .call({ account: from, to: target, data, value })
          .then(() => ({ ok: true as const }))
          .catch((error) => ({ ok: false as const, note: safeMessage(error, [context.rpcUrl]) })),
      ]);
      const explained = explainCall(context, to, data);
      const fee = gas === null ? null : gas * (fees.maxFeePerGas ?? fees.gasPrice ?? 0n);
      return {
        chain: "evm",
        networkId: context.network.id,
        outflow: null,
        attached: value > 0n ? { symbol: context.network.symbol, amount: formatUnitsText(value, 18) } : null,
        destination: to,
        plain:
          value > 0n
            ? `${explained.plain} ${sourceText("status.wallets.plain.withCoins", { amount: formatUnitsText(value, 18), symbol: context.network.symbol })}`
            : explained.plain,
        technical: [explained.technical, `contract ${to}`, `network ${context.network.name} (chain ${chain.id})`],
        simulation:
          called.ok && gas !== null
            ? { ok: true, note: sourceText("status.wallets.test.ok") }
            : {
                ok: false,
                note: sourceText("status.wallets.test.failed"),
                ...(called.ok ? {} : { detail: called.note }),
              },
        fee: fee === null ? null : `${formatEther(fee)} ${context.network.symbol}`,
        broadcast: async (secret) => {
          const walletClient = createWalletClient({
            account: accountOf(secret),
            chain,
            transport: http(context.rpcUrl, { timeout: 30_000, retryCount: 0 }),
          });
          try {
            return await walletClient.sendTransaction({ to: target, data, value });
          } catch (error) {
            throw failure(error, context, "The network refused the call");
          }
        },
      };
    } catch (error) {
      throw failure(error, context, "The call could not be prepared");
    }
  },

  async history(context, address, limit) {
    const base = BLOCKSCOUT[context.network.id];
    if (!base) return [];
    const get = async (path: string) => {
      const response = await fetch(`${base}/api/v2/addresses/${address}/${path}`, {
        signal: AbortSignal.timeout(15_000),
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new WalletChainError("The public block explorer did not answer.");
      return response.json().catch(() => null);
    };
    // The coin transactions are the history; the token transfers add what moved inside them. A
    // failed token list leaves the coin history alone.
    const [coin, tokenMoves] = await Promise.all([
      get("transactions"),
      get("token-transfers?type=ERC-20").catch(() => null),
    ]);
    const page = explorerPage.safeParse(coin);
    if (!page.success) return [];
    const own = address.toLowerCase();
    const known = new Map(
      Object.entries(KNOWN_EVM_TOKENS[context.network.id] ?? {}).map(([key, token]) => [
        token.address,
        { symbol: token.symbol ?? key, decimals: token.decimals },
      ]),
    );
    const rows: HistoryRow[] = [];
    const moved = new Set<string>();
    const moves = explorerTokenPage.safeParse(tokenMoves);
    const statusOf = new Map(page.data.items.map((item) => [item.hash, item.status === "error"]));
    for (const move of moves.success ? moves.data.items : []) {
      const contract = (move.token?.address_hash ?? move.token?.address ?? "").toLowerCase();
      const token = known.get(contract);
      const hash = move.transaction_hash ?? move.tx_hash;
      // Only the tokens the wallet view lists: an airdropped look-alike token is not shown as money.
      if (!token || !hash) continue;
      const from = move.from?.hash ?? null;
      const to = move.to?.hash ?? null;
      const out = from?.toLowerCase() === own;
      let amount: string | null = null;
      try {
        amount = formatUnitsText(BigInt(move.total?.value ?? "0"), token.decimals);
      } catch {
        // An amount that is not a number is not shown.
      }
      moved.add(hash);
      rows.push({
        at: move.timestamp ?? null,
        hash,
        direction: out ? "out" : to?.toLowerCase() === own ? "in" : "other",
        what: `${amount ?? "?"} ${token.symbol}`,
        symbol: token.symbol,
        amount,
        counterparty: out ? to : from,
        ok: statusOf.get(hash) !== true,
      });
    }
    for (const item of page.data.items) {
      let value = 0n;
      try {
        value = BigInt(item.value ?? "0");
      } catch {
        // A value that is not a number is shown as zero.
      }
      // The coin side of a token transfer carries no coin: the transfer row already shows it.
      if (value === 0n && moved.has(item.hash)) continue;
      const from = item.from?.hash ?? null;
      const to = item.to?.hash ?? null;
      const out = from?.toLowerCase() === own;
      const amount = formatEther(value);
      rows.push({
        at: item.timestamp ?? null,
        hash: item.hash,
        direction: out ? "out" : to?.toLowerCase() === own ? "in" : "other",
        what: `${amount} ${context.network.symbol}${item.method ? ` (${item.method.slice(0, 30)})` : ""}`,
        symbol: value === 0n ? null : context.network.symbol,
        amount: value === 0n ? null : amount,
        counterparty: out ? to : from,
        ok: item.status === "ok" ? true : item.status === "error" ? false : null,
      });
    }
    const time = (row: HistoryRow) => (row.at ? Date.parse(row.at) || 0 : 0);
    return rows.sort((first, second) => time(second) - time(first)).slice(0, limit);
  },

  tokenKey(context, token) {
    try {
      return tokenAddress(context, token).address.toLowerCase();
    } catch {
      return null;
    }
  },
};
