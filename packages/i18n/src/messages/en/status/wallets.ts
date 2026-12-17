import { defineMessages } from "../../../message";

/** What a wallet card and the notes of a wallet send say, in plain words for the owner. */
export const messages = defineMessages("status.wallets", {
  "status.wallets.plain.sendCoins": "Sends {amount} {symbol} on {network} to {to}.",
  "status.wallets.plain.newTokenAccount": "The receiver gets a new token account, and about 0.002 SOL pays for it.",
  "status.wallets.plain.transfer": "Moves tokens out of this wallet to {to}.",
  "status.wallets.plain.approveAll":
    "Lets {spender} spend ALL of this token that this wallet holds, now and later, until you take the permission back.",
  "status.wallets.plain.approveSome": "Lets {spender} spend up to a set amount of this token from this wallet.",
  "status.wallets.plain.transferFrom": "Moves tokens from one account to another using a spending permission.",
  "status.wallets.plain.deposit": "Puts the coins sent with it into the contract {contract} on {network}.",
  "status.wallets.plain.withdraw": "Takes coins back out of the contract {contract} on {network}.",
  "status.wallets.plain.collectiblesAll": "Lets {operator} move ALL collectibles of this kind that this wallet holds.",
  "status.wallets.plain.collectiblesNone": "Takes back the permission of {operator} over these collectibles.",
  "status.wallets.plain.collectible": "Moves one collectible to another account.",
  "status.wallets.plain.unknownCall":
    "Runs an action on the contract {contract} on {network} that Atelier cannot describe in words. Only say yes if you know what it is for.",
  "status.wallets.plain.withCoins": "It sends {amount} {symbol} with it.",
  "status.wallets.plain.solTransfer": "Sends {amount} SOL to {to}.",
  "status.wallets.plain.tokenMove": "Moves tokens to the account {to}.",
  "status.wallets.plain.tokenApprove": "Lets {spender} spend tokens that this wallet holds.",
  "status.wallets.plain.openTokenAccount": "Opens a token account (a small deposit of SOL pays for it).",
  "status.wallets.plain.unknownProgram":
    "Runs an action of the program {program} that Atelier cannot describe in words. Only say yes if you know what it is for.",
  "status.wallets.plain.lookupTable": "It also uses addresses from a lookup table that Atelier cannot read.",
  "status.wallets.plain.noAction": "A transaction with no visible action.",
  "status.wallets.test.ok": "A test run says the network accepts it.",
  "status.wallets.test.failed": "A test run says it would fail.",
  "status.wallets.test.notEnough": "The wallet does not hold enough to pay for this and the network fee.",
  "status.wallets.test.heldOnly": "The wallet holds only {amount} {symbol}.",
  "status.wallets.card.send": '{agent} wants to send {amount} {symbol} from the wallet "{wallet}".',
  "status.wallets.card.call": '{agent} wants to run an action from the wallet "{wallet}".',
  "status.wallets.card.to": "To: {to}",
  "status.wallets.card.network": "Network: {network}",
  "status.wallets.card.fee": "Network fee: about {fee}.",
  "status.wallets.card.amountUsd": "about {usd} US dollars ({amount} {symbol})",
  "status.wallets.card.amountNoPrice": "{amount} {symbol} (no public price is known)",
  "status.wallets.card.amountNone": "no coins leave directly",
  "status.wallets.card.reasonSend":
    "This moves real money out of a crypto wallet. Yes sends it, and it cannot be undone. No sends nothing.",
  "status.wallets.card.reasonCall":
    "This runs an action from a crypto wallet that can move money. Yes sends it, and it cannot be undone. No sends nothing.",
  "status.wallets.card.details": "Wallet {address}",
  "status.wallets.card.limitLeft": "Today's limit of this wallet: {left} US dollars left of {limit}.",
});
