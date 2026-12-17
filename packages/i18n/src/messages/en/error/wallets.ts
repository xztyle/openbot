import { defineMessages } from "../../../message";

/** What the owner reads when a wallet change is refused. */
export const messages = defineMessages("error.wallets", {
  "error.wallets.notFound": "This wallet is no longer here.",
  "error.wallets.nameInvalid": "Give the wallet a name of 1 to 60 characters.",
  "error.wallets.nameTaken": "Another wallet in this space already has that name.",
  "error.wallets.unknownSpace": "This space is gone, so the wallet cannot be added.",
  "error.wallets.tooMany": "This space already has the most wallets it can hold.",
  "error.wallets.networkUnknown": "This wallet cannot use that network.",
  "error.wallets.rpcInvalid": "The network address must start with https://.",
  "error.wallets.secretInvalid": "That is not a valid private key or recovery phrase for this kind of wallet.",
  "error.wallets.addressExists": "This wallet is already in the space as {name}.",
  "error.wallets.agentNotInSpace": "Only agents of this space can use its wallets.",
  "error.wallets.balanceFailed": "The balance could not be read now. Try again later.",
  "error.wallets.storage": "The wallet could not be saved. Nothing changed.",
  "error.wallets.ownerOnly": "Only the owner can manage wallets.",
  "error.wallets.spaceHasWallets":
    "This space has wallets. Move their money out and remove them first, so no money is lost.",
});
