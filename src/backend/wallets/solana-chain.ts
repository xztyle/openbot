import { ed25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { sourceText } from "@openbot/i18n/source";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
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

// Solana without a heavy SDK: Ed25519 from @noble/curves, the wire format of a transaction written
// out here (it is small and fixed), and the JSON RPC over fetch. Only the pieces that wallets need:
// transfers of SOL and SPL tokens, a test run, signing and sending a transaction that is given.

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/** The default path of Phantom and Solflare for the first account. */
const DERIVATION = [44, 501, 0, 0] as const;

/** The official mints of the issuers (Circle and Tether). The wallet view lists these and the native SOL. */
export const KNOWN_SOLANA_TOKENS: Readonly<Record<string, { mint: string; decimals: number; name: string }>> = {
  USDC: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, name: "USD Coin" },
  USDT: { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, name: "Tether USD" },
};

// --- Encoding ------------------------------------------------------------------------------------

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const digits: number[] = [];
  for (let index = zeros; index < bytes.length; index += 1) {
    let carry = bytes[index] ?? 0;
    for (let position = 0; position < digits.length; position += 1) {
      carry += (digits[position] ?? 0) * 256;
      digits[position] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return (
    "1".repeat(zeros) +
    digits
      .reverse()
      .map((digit) => ALPHABET[digit])
      .join("")
  );
}

export function base58Decode(text: string): Uint8Array | null {
  if (text.length === 0 || text.length > 100) return null;
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros += 1;
  const bytes: number[] = [];
  for (let index = zeros; index < text.length; index += 1) {
    const value = ALPHABET.indexOf(text[index] ?? "");
    if (value < 0) return null;
    let carry = value;
    for (let position = 0; position < bytes.length; position += 1) {
      carry += (bytes[position] ?? 0) * 58;
      bytes[position] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes.reverse()]);
}

function compactU16(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  for (;;) {
    const byte = rest & 0x7f;
    rest >>= 7;
    if (rest === 0) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

function readCompact(bytes: Uint8Array, offset: number): [number, number] {
  let value = 0;
  for (let index = 0; index < 3; index += 1) {
    const byte = bytes[offset + index];
    if (byte === undefined) throw new WalletChainError("The transaction is cut short.");
    value |= (byte & 0x7f) << (7 * index);
    if ((byte & 0x80) === 0) return [value, offset + index + 1];
  }
  throw new WalletChainError("The transaction is not valid.");
}

function u64(value: bigint): number[] {
  const out: number[] = [];
  let rest = value;
  for (let index = 0; index < 8; index += 1) {
    out.push(Number(rest & 0xffn));
    rest >>= 8n;
  }
  return out;
}

function readU64(bytes: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let index = 7; index >= 0; index -= 1) value = (value << 8n) | BigInt(bytes[offset + index] ?? 0);
  return value;
}

function concat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function addressBytes(address: string): Uint8Array {
  const bytes = base58Decode(address);
  if (bytes?.length !== 32) throw new WalletChainError("That is not a valid Solana address.");
  return bytes;
}

function shorten(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

// --- Keys ----------------------------------------------------------------------------------------

/** SLIP-0010 for Ed25519: every step is hardened. */
function derive(seed: Uint8Array): Uint8Array {
  let node = hmac(sha512, new TextEncoder().encode("ed25519 seed"), seed);
  for (const index of DERIVATION) {
    const data = concat([0], node.slice(0, 32), [
      ((index | 0x80000000) >>> 24) & 0xff,
      (index >>> 16) & 0xff,
      (index >>> 8) & 0xff,
      index & 0xff,
    ]);
    node = hmac(sha512, node.slice(32), data);
  }
  return node.slice(0, 32);
}

/** The 32-byte secret of a stored secret. */
function seedOf(secret: WalletSecret): Uint8Array {
  if (secret.kind === "seed") return derive(mnemonicToSeedSync(secret.value));
  const bytes = base58Decode(secret.value);
  if (!bytes || (bytes.length !== 64 && bytes.length !== 32))
    throw new WalletChainError("The stored key is not readable.");
  return bytes.slice(0, 32);
}

function addressOfSeed(seed: Uint8Array): string {
  return base58Encode(ed25519.getPublicKey(seed));
}

function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const hash = sha256(concat(...seeds, [bump], programId, new TextEncoder().encode("ProgramDerivedAddress")));
    try {
      ed25519.Point.fromBytes(hash);
    } catch {
      return hash;
    }
  }
  throw new WalletChainError("No token account address was found.");
}

function ataOf(owner: string, mint: string, tokenProgram: string): string {
  return base58Encode(
    findProgramAddress(
      [addressBytes(owner), addressBytes(tokenProgram), addressBytes(mint)],
      addressBytes(ATA_PROGRAM),
    ),
  );
}

// --- Transactions --------------------------------------------------------------------------------

interface Meta {
  pubkey: string;
  signer: boolean;
  writable: boolean;
}

interface Instruction {
  programId: string;
  keys: Meta[];
  data: Uint8Array;
}

/** A legacy message: every account in the order the network needs, with the header counts. */
function compileMessage(payer: string, instructions: readonly Instruction[], blockhash: string): Uint8Array {
  const accounts = new Map<string, Meta>();
  const touch = (meta: Meta) => {
    const found = accounts.get(meta.pubkey);
    if (found) {
      found.signer ||= meta.signer;
      found.writable ||= meta.writable;
    } else accounts.set(meta.pubkey, { ...meta });
  };
  touch({ pubkey: payer, signer: true, writable: true });
  for (const instruction of instructions) {
    for (const key of instruction.keys) touch(key);
    touch({ pubkey: instruction.programId, signer: false, writable: false });
  }
  const all = [...accounts.values()];
  const group = (meta: Meta) => (meta.signer ? (meta.writable ? 0 : 1) : meta.writable ? 2 : 3);
  const ordered = all
    .map((meta, index) => ({ meta, index }))
    .sort((a, b) =>
      a.meta.pubkey === payer ? -1 : b.meta.pubkey === payer ? 1 : group(a.meta) - group(b.meta) || a.index - b.index,
    )
    .map((entry) => entry.meta);
  const signers = ordered.filter((meta) => meta.signer);
  const readonlySigned = signers.filter((meta) => !meta.writable).length;
  const readonlyUnsigned = ordered.filter((meta) => !meta.signer && !meta.writable).length;
  const indexOf = (pubkey: string) => ordered.findIndex((meta) => meta.pubkey === pubkey);
  const body: number[] = [];
  for (const instruction of instructions) {
    body.push(indexOf(instruction.programId), ...compactU16(instruction.keys.length));
    for (const key of instruction.keys) body.push(indexOf(key.pubkey));
    body.push(...compactU16(instruction.data.length), ...instruction.data);
  }
  return concat(
    [signers.length, readonlySigned, readonlyUnsigned],
    compactU16(ordered.length),
    ...ordered.map((meta) => addressBytes(meta.pubkey)),
    addressBytes(blockhash),
    compactU16(instructions.length),
    body,
  );
}

function withSignatures(message: Uint8Array, signatures: Uint8Array[]): Uint8Array {
  return concat(compactU16(signatures.length), ...signatures, message);
}

interface ParsedTransaction {
  signatureCount: number;
  messageStart: number;
  required: number;
  keys: string[];
  /** Account indexes at or above this belong to an address table. */
  lookups: boolean;
  instructions: { program: number; accounts: number[]; data: Uint8Array }[];
}

function parseTransaction(bytes: Uint8Array): ParsedTransaction {
  let offset = 0;
  const [signatureCount, afterCount] = readCompact(bytes, offset);
  offset = afterCount + 64 * signatureCount;
  const messageStart = offset;
  let versioned = false;
  if (((bytes[offset] ?? 0) & 0x80) !== 0) {
    if (((bytes[offset] ?? 0) & 0x7f) !== 0) throw new WalletChainError("This transaction version is not supported.");
    versioned = true;
    offset += 1;
  }
  const required = bytes[offset] ?? 0;
  offset += 3;
  let keyCount: number;
  [keyCount, offset] = readCompact(bytes, offset);
  const keys: string[] = [];
  for (let index = 0; index < keyCount; index += 1) {
    const key = bytes.slice(offset, offset + 32);
    if (key.length !== 32) throw new WalletChainError("The transaction is cut short.");
    keys.push(base58Encode(key));
    offset += 32;
  }
  offset += 32;
  let instructionCount: number;
  [instructionCount, offset] = readCompact(bytes, offset);
  const instructions: ParsedTransaction["instructions"] = [];
  for (let index = 0; index < instructionCount; index += 1) {
    const program = bytes[offset];
    if (program === undefined) throw new WalletChainError("The transaction is cut short.");
    offset += 1;
    let accountCount: number;
    [accountCount, offset] = readCompact(bytes, offset);
    const accounts = [...bytes.slice(offset, offset + accountCount)];
    offset += accountCount;
    let dataLength: number;
    [dataLength, offset] = readCompact(bytes, offset);
    instructions.push({ program, accounts, data: bytes.slice(offset, offset + dataLength) });
    offset += dataLength;
  }
  let lookups = false;
  if (versioned) {
    const [tables] = readCompact(bytes, offset);
    lookups = tables > 0;
  }
  return { signatureCount, messageStart, required, keys, lookups, instructions };
}

// --- RPC -----------------------------------------------------------------------------------------

const keyFile = z.array(z.number().int().min(0).max(255)).length(64);

const balanceAnswer = z.object({ value: z.number() });

const tokenAccounts = z.object({
  value: z.array(
    z.object({
      account: z.object({
        data: z.object({
          parsed: z.object({
            info: z.object({ mint: z.string(), tokenAmount: z.object({ amount: z.string(), decimals: z.number() }) }),
          }),
        }),
      }),
    }),
  ),
});

const rpcEnvelope = z.object({
  result: z.json().optional(),
  error: z.object({ message: z.string() }).optional(),
});

/** One JSON RPC call. The answer is checked against `schema`; a failure says nothing of the RPC address. */
async function rpc<S extends z.ZodType>(
  context: ChainContext,
  method: string,
  params: unknown[],
  schema: S,
): Promise<z.infer<S>> {
  let response: Response;
  try {
    response = await fetch(context.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new WalletChainError(`The Solana network did not answer: ${safeMessage(error, [context.rpcUrl])}`);
  }
  if (!response.ok) throw new WalletChainError(`The Solana network answered with an error (${response.status}).`);
  const envelope = rpcEnvelope.safeParse(await response.json().catch(() => null));
  if (!envelope.success) throw new WalletChainError("The Solana network gave an unreadable answer.");
  if (envelope.data.error)
    throw new WalletChainError(
      `The Solana network refused: ${safeMessage(new Error(envelope.data.error.message), [context.rpcUrl])}`,
    );
  const result = schema.safeParse(envelope.data.result);
  if (!result.success) throw new WalletChainError("The Solana network gave an answer that Atelier cannot read.");
  return result.data;
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

async function blockhash(context: ChainContext): Promise<string> {
  const latest = await rpc(
    context,
    "getLatestBlockhash",
    [{ commitment: "confirmed" }],
    z.object({ value: z.object({ blockhash: z.string() }) }),
  );
  return latest.value.blockhash;
}

async function simulate(
  context: ChainContext,
  transaction: Uint8Array,
): Promise<{ ok: boolean; note: string; detail?: string }> {
  try {
    const result = await rpc(
      context,
      "simulateTransaction",
      [
        base64(transaction),
        { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
      ],
      z.object({ value: z.object({ err: z.json().nullish() }) }),
    );
    const err = result.value.err;
    if (err === null || err === undefined) return { ok: true, note: sourceText("status.wallets.test.ok") };
    return { ok: false, note: sourceText("status.wallets.test.failed"), detail: JSON.stringify(err).slice(0, 160) };
  } catch (error) {
    return {
      ok: false,
      note: sourceText("status.wallets.test.failed"),
      detail: error instanceof WalletChainError ? error.message : "The test run could not be made.",
    };
  }
}

async function fee(context: ChainContext, message: Uint8Array): Promise<string | null> {
  try {
    const result = await rpc(
      context,
      "getFeeForMessage",
      [base64(message), { commitment: "confirmed" }],
      z.object({ value: z.number().nullable() }),
    );
    return result.value === null ? null : `${formatUnitsText(BigInt(result.value), 9)} SOL`;
  } catch {
    return null;
  }
}

const signatureStatuses = z.object({
  value: z.array(z.object({ err: z.json().nullish(), confirmationStatus: z.string().nullish() }).nullable()),
});

async function send(context: ChainContext, transaction: Uint8Array): Promise<string> {
  const signature = await rpc(
    context,
    "sendTransaction",
    [base64(transaction), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }],
    z.string(),
  );
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const status = (await rpc(context, "getSignatureStatuses", [[signature]], signatureStatuses)).value[0];
    if (status) {
      if (status.err) throw new WalletChainError("The network accepted the transaction but it failed.");
      if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") return signature;
    }
  }
  // Sent but not yet confirmed: the number is still right.
  return signature;
}

function signMessage(message: Uint8Array, seed: Uint8Array): Uint8Array {
  return ed25519.sign(message, seed);
}

const mintAccount = z.object({
  value: z
    .object({
      owner: z.string(),
      data: z.object({ parsed: z.object({ info: z.object({ decimals: z.number() }) }) }),
    })
    .nullable(),
});

async function mintInfo(context: ChainContext, mint: string): Promise<{ program: string; decimals: number }> {
  const info = await rpc(
    context,
    "getAccountInfo",
    [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
    mintAccount,
  ).catch(() => null);
  const account = info?.value;
  if (!account || (account.owner !== TOKEN_PROGRAM && account.owner !== TOKEN_2022_PROGRAM))
    throw new WalletChainError("That token address is not a token.");
  return { program: account.owner, decimals: account.data.parsed.info.decimals };
}

function resolveMint(token: string): { mint: string; decimals: number | null } {
  const known = KNOWN_SOLANA_TOKENS[token.trim().toUpperCase()];
  if (known) return { mint: known.mint, decimals: known.decimals };
  const clean = token.trim();
  addressBytes(clean);
  return { mint: clean, decimals: null };
}

function symbolOf(mint: string): string {
  for (const [symbol, known] of Object.entries(KNOWN_SOLANA_TOKENS)) if (known.mint === mint) return symbol;
  return shorten(mint);
}

/** Plain words for each instruction of a transaction that is given. */
function explain(
  parsed: ParsedTransaction,
  own: string,
): { plain: string[]; lamportsOut: bigint; technical: string[] } {
  const plain: string[] = [];
  const technical: string[] = [];
  let lamportsOut = 0n;
  for (const instruction of parsed.instructions) {
    const program = parsed.keys[instruction.program] ?? "an address from a table";
    const account = (position: number) =>
      parsed.keys[instruction.accounts[position] ?? -1] ?? "an address from a table";
    const data = instruction.data;
    if (program === COMPUTE_BUDGET_PROGRAM) continue;
    if (program === SYSTEM_PROGRAM && data.length >= 12 && (data[0] ?? 0) === 2) {
      const lamports = readU64(data, 4);
      if (account(0) === own) lamportsOut += lamports;
      plain.push(
        sourceText("status.wallets.plain.solTransfer", {
          amount: formatUnitsText(lamports, 9),
          to: shorten(account(1)),
        }),
      );
      technical.push(`system transfer ${lamports} lamports`);
    } else if ((program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) && (data[0] === 3 || data[0] === 12)) {
      plain.push(sourceText("status.wallets.plain.tokenMove", { to: shorten(account(data[0] === 12 ? 2 : 1)) }));
      technical.push(`token ${data[0] === 12 ? "transferChecked" : "transfer"} amount ${readU64(data, 1)}`);
    } else if ((program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) && (data[0] === 4 || data[0] === 13)) {
      plain.push(
        sourceText("status.wallets.plain.tokenApprove", { spender: shorten(account(data[0] === 13 ? 2 : 1)) }),
      );
      technical.push(`token approve amount ${readU64(data, 1)}`);
    } else if (program === ATA_PROGRAM) {
      plain.push(sourceText("status.wallets.plain.openTokenAccount"));
      technical.push("associated token account create");
    } else {
      plain.push(sourceText("status.wallets.plain.unknownProgram", { program: shorten(program) }));
      technical.push(`program ${program}`);
    }
  }
  if (parsed.lookups) plain.push(sourceText("status.wallets.plain.lookupTable"));
  return { plain, lamportsOut, technical };
}

export const solanaAdapter: ChainAdapter = {
  chain: "solana",

  generate() {
    const phrase = generateMnemonic(wordlist, 128);
    return { address: addressOfSeed(derive(mnemonicToSeedSync(phrase))), secret: { kind: "seed", value: phrase } };
  },

  fromSecret(text) {
    const clean = text.trim();
    if (clean.startsWith("[")) {
      try {
        const parsed = keyFile.safeParse(JSON.parse(clean));
        if (parsed.success) {
          const bytes = Uint8Array.from(parsed.data);
          const address = addressOfSeed(bytes.slice(0, 32));
          if (address !== base58Encode(bytes.slice(32)))
            throw new WalletChainError("That key file does not match its own address.");
          return { address, secret: { kind: "key", value: base58Encode(bytes) } };
        }
      } catch (error) {
        if (error instanceof WalletChainError) throw error;
      }
    }
    const decoded = base58Decode(clean);
    if (decoded && (decoded.length === 64 || decoded.length === 32)) {
      const seed = decoded.slice(0, 32);
      const address = addressOfSeed(seed);
      if (decoded.length === 64 && address !== base58Encode(decoded.slice(32)))
        throw new WalletChainError("That private key does not match its own address.");
      return { address, secret: { kind: "key", value: base58Encode(concat(seed, ed25519.getPublicKey(seed))) } };
    }
    const phrase = clean.toLowerCase().split(/\s+/u).join(" ");
    if (phrase.split(" ").length >= 12 && validateMnemonic(phrase, wordlist))
      return { address: addressOfSeed(derive(mnemonicToSeedSync(phrase))), secret: { kind: "seed", value: phrase } };
    throw new WalletChainError("That is not a valid private key or recovery phrase for Solana.");
  },

  normalizeAddress(address) {
    const bytes = base58Decode(address.trim());
    return bytes && bytes.length === 32 ? address.trim() : null;
  },

  async balances(context, address, tokens) {
    const native = (await rpc(context, "getBalance", [address, { commitment: "confirmed" }], balanceAnswer)).value;
    const rows: TokenBalance[] = [];
    for (const program of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      try {
        const owned = await rpc(
          context,
          "getTokenAccountsByOwner",
          [address, { programId: program }, { encoding: "jsonParsed", commitment: "confirmed" }],
          tokenAccounts,
        );
        for (const entry of owned.value) {
          const { mint, tokenAmount } = entry.account.data.parsed.info;
          if (BigInt(tokenAmount.amount) > 0n)
            rows.push({
              token: mint,
              symbol: symbolOf(mint),
              decimals: tokenAmount.decimals,
              raw: BigInt(tokenAmount.amount),
            });
        }
      } catch {
        // A program with no answer adds no tokens.
      }
    }
    const wanted = tokens.map((token) => resolveMint(token).mint);
    const shown = rows;
    for (const mint of wanted)
      if (!shown.some((row) => row.token === mint)) {
        const info = await mintInfo(context, mint).catch(() => null);
        if (info) shown.push({ token: mint, symbol: symbolOf(mint), decimals: info.decimals, raw: 0n });
      }
    return { symbol: "SOL", decimals: 9, native: BigInt(native), tokens: shown };
  },

  async portfolio(context, address) {
    const held = await solanaAdapter.balances(context, address, []);
    const tokens: TokenBalance[] = Object.entries(KNOWN_SOLANA_TOKENS).map(([symbol, known]) => ({
      token: known.mint,
      symbol,
      name: known.name,
      decimals: known.decimals,
      raw: held.tokens.filter((row) => row.token === known.mint).reduce((sum, row) => sum + row.raw, 0n),
    }));
    return { ...held, tokens };
  },

  async prepareSend(context, address, input: SendInput): Promise<PreparedTransaction> {
    const to = solanaAdapter.normalizeAddress(input.to);
    if (!to) throw new WalletChainError("The destination is not a valid Solana address.");
    const recent = await blockhash(context);
    if (input.token === null) {
      const lamports = parseDecimal(input.amount, 9);
      const data = concat([2, 0, 0, 0], u64(lamports));
      const message = compileMessage(
        address,
        [
          {
            programId: SYSTEM_PROGRAM,
            keys: [
              { pubkey: address, signer: true, writable: true },
              { pubkey: to, signer: false, writable: true },
            ],
            data,
          },
        ],
        recent,
      );
      const unsigned = withSignatures(message, [new Uint8Array(64)]);
      const [simulation, networkFee, balance] = await Promise.all([
        simulate(context, unsigned),
        fee(context, message),
        rpc(context, "getBalance", [address, { commitment: "confirmed" }], balanceAnswer).then(
          (answer) => answer.value,
        ),
      ]);
      const enough = BigInt(balance) >= lamports + 5000n;
      return {
        chain: "solana",
        networkId: context.network.id,
        outflow: { symbol: "SOL", amount: formatUnitsText(lamports, 9), decimals: 9, token: null },
        attached: null,
        destination: to,
        plain: sourceText("status.wallets.plain.sendCoins", {
          amount: formatUnitsText(lamports, 9),
          symbol: "SOL",
          network: "Solana",
          to,
        }),
        technical: [`lamports ${lamports}`],
        simulation: enough ? simulation : { ok: false, note: sourceText("status.wallets.test.notEnough") },
        fee: networkFee,
        broadcast: async (secret) => {
          const seed = seedOf(secret);
          return send(context, withSignatures(message, [signMessage(message, seed)]));
        },
      };
    }
    const { mint, decimals: known } = resolveMint(input.token);
    const info = await mintInfo(context, mint);
    const decimals = known ?? info.decimals;
    const units = parseDecimal(input.amount, decimals);
    const source = ataOf(address, mint, info.program);
    const target = ataOf(to, mint, info.program);
    const held = await rpc(
      context,
      "getTokenAccountBalance",
      [source, { commitment: "confirmed" }],
      z.object({ value: z.object({ amount: z.string() }) }),
    )
      .then((answer) => BigInt(answer.value.amount))
      .catch(() => 0n);
    const targetExists =
      (
        await rpc(
          context,
          "getAccountInfo",
          [target, { encoding: "base64", commitment: "confirmed" }],
          z.object({ value: z.looseObject({}).nullable() }),
        )
      ).value !== null;
    const instructions: Instruction[] = [];
    if (!targetExists)
      instructions.push({
        programId: ATA_PROGRAM,
        keys: [
          { pubkey: address, signer: true, writable: true },
          { pubkey: target, signer: false, writable: true },
          { pubkey: to, signer: false, writable: false },
          { pubkey: mint, signer: false, writable: false },
          { pubkey: SYSTEM_PROGRAM, signer: false, writable: false },
          { pubkey: info.program, signer: false, writable: false },
        ],
        data: Uint8Array.from([1]),
      });
    instructions.push({
      programId: info.program,
      keys: [
        { pubkey: source, signer: false, writable: true },
        { pubkey: mint, signer: false, writable: false },
        { pubkey: target, signer: false, writable: true },
        { pubkey: address, signer: true, writable: false },
      ],
      data: concat([12], u64(units), [decimals]),
    });
    const message = compileMessage(address, instructions, recent);
    const [simulation, networkFee] = await Promise.all([
      simulate(context, withSignatures(message, [new Uint8Array(64)])),
      fee(context, message),
    ]);
    const symbol = symbolOf(mint);
    return {
      chain: "solana",
      networkId: context.network.id,
      outflow: { symbol, amount: formatUnitsText(units, decimals), decimals, token: mint },
      attached: null,
      destination: to,
      plain: `${sourceText("status.wallets.plain.sendCoins", { amount: formatUnitsText(units, decimals), symbol, network: "Solana", to })}${targetExists ? "" : ` ${sourceText("status.wallets.plain.newTokenAccount")}`}`,
      technical: [`token ${mint}`, `from account ${source}`, `to account ${target}`],
      simulation:
        held < units
          ? {
              ok: false,
              note: sourceText("status.wallets.test.heldOnly", { amount: formatUnitsText(held, decimals), symbol }),
            }
          : simulation,
      fee: networkFee,
      broadcast: async (secret) => {
        const seed = seedOf(secret);
        return send(context, withSignatures(message, [signMessage(message, seed)]));
      },
    };
  },

  async prepareCall(context, address, input: CallInput): Promise<PreparedTransaction> {
    if (!input.transaction)
      throw new WalletChainError("A Solana call needs `transaction`, a serialized transaction in base64.");
    const bytes = Uint8Array.from(Buffer.from(input.transaction, "base64"));
    if (bytes.length < 100 || bytes.length > 1300)
      throw new WalletChainError("The transaction is not valid or is too large.");
    const parsed = parseTransaction(bytes);
    const position = parsed.keys.indexOf(address);
    if (position < 0 || position >= parsed.required)
      throw new WalletChainError("This transaction does not need this wallet's signature.");
    const message = bytes.slice(parsed.messageStart);
    const explained = explain(parsed, address);
    const simulation = await simulate(context, bytes);
    const networkFee = await fee(context, message);
    const programs = [...new Set(parsed.instructions.map((instruction) => parsed.keys[instruction.program] ?? "?"))];
    return {
      chain: "solana",
      networkId: context.network.id,
      outflow:
        explained.lamportsOut > 0n
          ? { symbol: "SOL", amount: formatUnitsText(explained.lamportsOut, 9), decimals: 9, token: null }
          : null,
      attached: null,
      destination: programs.map(shorten).join(", ") || "none",
      plain: explained.plain.length ? explained.plain.join(" ") : sourceText("status.wallets.plain.noAction"),
      technical: [...explained.technical, `programs ${programs.join(", ")}`],
      simulation,
      fee: networkFee,
      broadcast: async (secret) => {
        const seed = seedOf(secret);
        const signed = bytes.slice();
        const start = 1 + 64 * position;
        // The signature count is a one-byte compact number for any transaction that fits the size limit.
        signed.set(signMessage(message, seed), start);
        return send(context, signed);
      },
    };
  },

  async history(context, address, limit) {
    const list = await rpc(
      context,
      "getSignaturesForAddress",
      [address, { limit, commitment: "confirmed" }],
      z.array(z.object({ signature: z.string(), blockTime: z.number().nullish(), err: z.json().nullish() })),
    );
    return list.map(
      (entry): HistoryRow => ({
        at: typeof entry.blockTime === "number" ? new Date(entry.blockTime * 1000).toISOString() : null,
        hash: entry.signature,
        direction: "other",
        what: "transaction",
        counterparty: null,
        ok: entry.err === null || entry.err === undefined,
      }),
    );
  },

  tokenKey(_context, token) {
    try {
      return resolveMint(token).mint;
    } catch {
      return null;
    }
  },
};
