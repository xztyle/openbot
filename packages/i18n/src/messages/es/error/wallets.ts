import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/wallets";

export const messages = {
  "error.wallets.notFound": "Esta billetera ya no está aquí.",
  "error.wallets.nameInvalid": "Ponle a la billetera un nombre de 1 a 60 caracteres.",
  "error.wallets.nameTaken": "Otra billetera de este espacio ya tiene ese nombre.",
  "error.wallets.unknownSpace": "Este espacio ya no está, así que no se puede añadir la billetera.",
  "error.wallets.tooMany": "Este espacio ya tiene el máximo de billeteras que puede guardar.",
  "error.wallets.networkUnknown": "Esta billetera no puede usar esa red.",
  "error.wallets.rpcInvalid": "La dirección de la red debe empezar por https://.",
  "error.wallets.secretInvalid":
    "Esa no es una clave privada ni una frase de recuperación válida para este tipo de billetera.",
  "error.wallets.addressExists": "Esta billetera ya está en el espacio como {name}.",
  "error.wallets.agentNotInSpace": "Solo los agentes de este espacio pueden usar sus billeteras.",
  "error.wallets.balanceFailed": "No se pudo leer el saldo ahora. Inténtalo más tarde.",
  "error.wallets.storage": "No se pudo guardar la billetera. No cambió nada.",
  "error.wallets.ownerOnly": "Solo el dueño puede gestionar las billeteras.",
  "error.wallets.spaceHasWallets":
    "Este espacio tiene billeteras. Saca su dinero y quítalas primero, para no perderlo.",
} as const satisfies PartialTranslation<typeof source>;
