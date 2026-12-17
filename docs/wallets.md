# Space wallets

The owner can give the agents of a space a crypto wallet, so that an agent can try to make money by
legal means. A wallet is Ethereum-style (Ethereum, Base and Arbitrum share one address) or Solana.
The code is in `src/backend/wallets/`. The owner manages wallets in the space menu, **Wallets**, on
desktop, the web client and the phone.

## What the owner can do

All of it is owner-only. An admin or a member gets a 403.

- **Create** a wallet. The host makes a 12-word recovery phrase and keeps it encrypted.
- **Import** a wallet by private key or recovery phrase, typed in a secret field. Ethereum accepts a
  64-digit hex key or a phrase (path `m/44'/60'/0'/0/0`). Solana accepts a base58 key, a Solana CLI key
  file (a list of 64 numbers) or a phrase (path `m/44'/501'/0'/0'`, the path of Phantom and Solflare).
- **Name** it and pick its default **network**. Every network has a public RPC address by default
  (`ethereum-rpc.publicnode.com`, `mainnet.base.org`, `arb1.arbitrum.io/rpc`,
  `api.mainnet-beta.solana.com`). The owner can replace each one per wallet with an `https://` address.
- See the **address** (with a copy button) and the **balance** (native coin, with a US dollar value
  when a public price is known).
- **Watch** the wallet in the **Wallet** view of the space (a row under More, for the owner, shown only
  when the space holds a wallet; on the phone, the More tab). It is read only: the total in US dollars
  across the networks (or one network), the **Assets** (the coin and the known tokens, zero balances
  behind "Show empty"), the **Activity** (coin and token transfers in and out, with the agent that sent
  each one through Atelier), and **Receive** (the address and its QR code). It reads again every minute.
  The host answers it with `POST /v1/wallets/portfolio` and `/v1/wallets/activity` (one call each for
  every network, tokens read with one Multicall3 request, kept for 30 seconds). "Wallet settings" opens
  this dialog.
- **Assign** the wallet to agents of the space. No assignment, no tools.
- Set an optional **daily limit** in US dollars. Empty means no limit.
- **Show the recovery phrase or private key**, behind a confirm step. It stays on screen for a minute,
  and the host writes one line in the trust log (never the value). A wallet made on the host keeps
  its phrase, so funds are never lost.
- **Remove** a wallet, behind a confirm step. It deletes the key for good. A space that holds a wallet
  cannot be deleted until its wallets are removed.

## Key custody

- The key is encrypted at rest with AES-256-GCM, in `<userData>/wallets/wallets.json`, under a random
  32-byte key in `<userData>/wallets/key` (both readable only by the user). It is the same scheme as
  the Vault ledger (`src/backend/secret-ledger.ts`). The folder is outside every workspace and outside
  the folders that the agent jail opens (`agent-api-keys`, the workspace), so no agent can read it.
- The key never enters an agent, a prompt, a tool argument or result, a log line, the trust log or an
  export. Every key (and the phrase, and the `0x` form) is registered for redaction when the host
  starts and when a wallet is added (`registerSecretValues`).
- The host opens a key only to sign, inside the call of an approved send. The only other reader is the
  owner's one-time reveal.
- A damaged `wallets/key` is never replaced while wallets exist: the host stops instead of losing funds.
- Cloud backups copy the user data folder like any other file, so wallets are in them, encrypted.

## Agent tools

They exist only for an agent that the owner assigned a wallet, in the same space. Other agents do not
see them in `tool_search`, and a call from one is refused. Call them through `openbot.tool_call`.

| Tool | What it does |
| --- | --- |
| `wallet_list` | Name, address, chain, networks and the native balance of each wallet of the agent. |
| `wallet_balance` | Native and token balances (ERC-20 or SPL) on one network, with a US dollar value when known. |
| `wallet_send` | Sends the native coin or a token. |
| `wallet_sign_and_send` | Signs and sends an Ethereum contract call (`to`, `data`, `value`) or a serialized Solana transaction (base64). |
| `wallet_history` | Recent transactions from the chain or a public explorer, and what the agents sent through Atelier. |

Before a send or a signature, the host **tests it on the network**: `estimateGas` and a call on
Ethereum, `simulateTransaction` on Solana. A test that fails sends nothing, and nobody is asked. The
host also decodes what the call does in plain words: a transfer, a spending permission (and whether it
is unlimited), a deposit or withdrawal, a collectible permission; an unknown function or program is
said to be unknown. Known tokens by symbol (the wallet view lists the same ones, from the issuers' official contracts):
Ethereum USDC, USDT, DAI, WETH, WBTC, LINK, UNI; Base USDC, USDT, DAI, WETH, cbBTC; Arbitrum USDC,
USDC.e, USDT, DAI, WETH, WBTC, ARB, LINK; Solana USDC and USDT. Any other token by contract or mint
address.

## Approval

A send or a signature is **tier 2**: money (see [approvals](approvals.md)). The owner gets a card with:

- the agent's reason, in the agent's words;
- the amount, the token, the US dollar estimate (CoinGecko's public price, or "no public price is
  known"; USDC, USDT and DAI count as one dollar);
- the destination, the network and the expected network fee;
- what a contract call does, in plain words, and the result of the test run;
- the technical details (token contract, call function) collapsed.

The card is owner-only: no manager and no full-access mode answers it. In a **Hands-free** space the
approval goes to the space's top agent, as every owner approval does there
(`AttentionRegistry.awaitToolApproval` and `HandsFreeApprovals`); the trust log says so. Without an
answer, nothing is sent.

The optional **daily limit** counts, per wallet, what the agents sent in the last 24 hours (coins and
tokens from `wallet_send`, and the coin attached to a call), in US dollars. A send over the limit, or
one that cannot be priced while a limit is set, is refused without a card. The limit does not cap what
an approved contract call can move; the card is that check.

## Trust log

Every send, and every one that was declined or refused, is a `spend` line: the agent, the amount, the
token (as the `currency`), the destination, the network, the estimated US dollars, who answered, and
the transaction hash. Platform `wallet`. Owner changes (create, import, change, remove) are `policy`
lines, and a reveal is a `secret` line. None holds a key.

## Libraries

`viem` 2.58.13 (MIT) for Ethereum, `@scure/bip39` 1.6.0 (MIT) for recovery phrases, and
`@noble/curves` 2.4.0 (MIT) with `@noble/hashes` (MIT) for Solana. The Solana transaction format and
JSON RPC are written out in `solana-chain.ts`: the official `@solana/web3.js` 1.x pulls in
`rpc-websockets`, which is LGPL-3.0, so it is not used. Network calls are in [PRIVACY.md](../PRIVACY.md).

## Limits

- Ethereum history comes from the public Blockscout explorer. Some explorers block automatic readers; the
  tool then answers with what the agents sent through Atelier, and says so.
- Public RPC addresses have rate limits. Put your own provider address in the wallet's network field.
- Only the first account of a recovery phrase is used.
