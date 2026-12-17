import { z } from "zod";

// The wallet tools as the agent sees them (docs/wallets.md). Kept apart from `wallet-tools.ts` so the tool
// catalog can list them without loading the chain code.

export const WALLET_TOOL_NAMES: ReadonlySet<string> = new Set([
  "wallet_list",
  "wallet_balance",
  "wallet_send",
  "wallet_sign_and_send",
  "wallet_history",
]);

export const walletRef = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .optional()
  .describe("The wallet: its name, id or address. Leave it out when you hold only one wallet.");
const networkRef = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .optional()
  .describe(
    "The network: ethereum, base or arbitrum for an Ethereum-style wallet, solana for a Solana wallet. Leave it out for the wallet's default.",
  );
const purpose = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .describe(
    "One plain sentence for the owner, who knows nothing about crypto: why this money moves and what you expect to get back. No technical words.",
  );

export const balanceShape = {
  wallet: walletRef,
  network: networkRef,
  tokens: z
    .array(z.string().trim().min(1).max(64))
    .max(10)
    .optional()
    .describe(
      "Extra tokens to check, by symbol (USDC, USDT, DAI, WETH) or by contract (Ethereum) or mint (Solana) address. The common tokens are always checked.",
    ),
};
export const sendShape = {
  wallet: walletRef,
  network: networkRef,
  to: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .describe("The destination address. Check it twice: a sent transfer cannot be undone."),
  amount: z.string().trim().min(1).max(40).describe('A decimal amount of the coin or token, as text, such as "0.05".'),
  token: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Leave out to send the network's coin (ETH, SOL). Otherwise a symbol (USDC, USDT, DAI, WETH) or a contract or mint address.",
    ),
  purpose,
};
export const callShape = {
  wallet: walletRef,
  network: networkRef,
  purpose,
  to: z.string().trim().min(1).max(128).optional().describe("Ethereum-style wallets: the contract to call."),
  data: z
    .string()
    .trim()
    .min(1)
    .max(50_000)
    .optional()
    .describe("Ethereum-style wallets: the call data, 0x-prefixed hex."),
  value: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe('Ethereum-style wallets: the coin to send with the call, as a decimal text such as "0.01".'),
  transaction: z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .optional()
    .describe("Solana wallets: a serialized transaction in base64, built by you with this wallet as a signer."),
};
export const historyShape = {
  wallet: walletRef,
  network: networkRef,
  limit: z.number().int().min(1).max(50).optional().describe("How many entries, newest first. Default 15."),
};

export const WALLET_TOOL_DEFINITIONS: readonly { name: string; description: string; shape: z.ZodRawShape }[] = [
  {
    name: "wallet_list",
    description:
      "List the crypto wallets the owner gave you: name, address, chain, networks and native balance. You see only wallets assigned to you. Free and read-only.",
    shape: {},
  },
  {
    name: "wallet_balance",
    description:
      "Read a wallet's balance on one network: the native coin and the tokens it holds (ERC-20 or SPL), with a US dollar value when a public price is known. Free and read-only.",
    shape: balanceShape,
  },
  {
    name: "wallet_send",
    description:
      "Send the native coin or a token from one of your wallets to an address. Atelier first tests the transfer on the network and estimates the fee; then the owner approves it on a card (or, in a Hands-free space, the space's top agent decides). Money that is sent cannot be taken back. A refusal or an unanswered card sends nothing. Every send is recorded in the trust log.",
    shape: sendShape,
  },
  {
    name: "wallet_sign_and_send",
    description:
      "Sign and send a contract call (Ethereum-style: to + data, optionally value) or a serialized Solana transaction with one of your wallets. Atelier first tests it on the network and tells the approver in plain words what it does. It needs the same approval as wallet_send and is recorded in the trust log. Your private key never leaves the host.",
    shape: callShape,
  },
  {
    name: "wallet_history",
    description:
      "Recent transactions of a wallet on one network, newest first, from the chain or a public block explorer, plus what you sent through Atelier. Free and read-only.",
    shape: historyShape,
  },
];
