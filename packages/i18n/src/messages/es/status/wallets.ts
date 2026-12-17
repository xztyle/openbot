import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/status/wallets";

export const messages = {
  "status.wallets.plain.sendCoins": "Envía {amount} {symbol} en {network} a {to}.",
  "status.wallets.plain.newTokenAccount": "Quien recibe estrena una cuenta de tokens, y unos 0,002 SOL la pagan.",
  "status.wallets.plain.transfer": "Saca tokens de esta billetera hacia {to}.",
  "status.wallets.plain.approveAll":
    "Deja que {spender} gaste TODO este token que tiene esta billetera, ahora y después, hasta que le quites el permiso.",
  "status.wallets.plain.approveSome":
    "Deja que {spender} gaste hasta una cantidad fija de este token de esta billetera.",
  "status.wallets.plain.transferFrom": "Mueve tokens de una cuenta a otra con un permiso de gasto.",
  "status.wallets.plain.deposit": "Pone en el contrato {contract} de {network} las monedas que envía con ella.",
  "status.wallets.plain.withdraw": "Saca monedas del contrato {contract} de {network}.",
  "status.wallets.plain.collectiblesAll":
    "Deja que {operator} mueva TODOS los coleccionables de este tipo que tiene esta billetera.",
  "status.wallets.plain.collectiblesNone": "Quita el permiso de {operator} sobre estos coleccionables.",
  "status.wallets.plain.collectible": "Mueve un coleccionable a otra cuenta.",
  "status.wallets.plain.unknownCall":
    "Ejecuta una acción en el contrato {contract} de {network} que Atelier no sabe describir con palabras. Di que sí solo si sabes para qué sirve.",
  "status.wallets.plain.withCoins": "Envía {amount} {symbol} con ella.",
  "status.wallets.plain.solTransfer": "Envía {amount} SOL a {to}.",
  "status.wallets.plain.tokenMove": "Mueve tokens a la cuenta {to}.",
  "status.wallets.plain.tokenApprove": "Deja que {spender} gaste tokens de esta billetera.",
  "status.wallets.plain.openTokenAccount": "Abre una cuenta de tokens (un pequeño depósito de SOL la paga).",
  "status.wallets.plain.unknownProgram":
    "Ejecuta una acción del programa {program} que Atelier no sabe describir con palabras. Di que sí solo si sabes para qué sirve.",
  "status.wallets.plain.lookupTable": "También usa direcciones de una tabla de consulta que Atelier no puede leer.",
  "status.wallets.plain.noAction": "Una transacción sin ninguna acción visible.",
  "status.wallets.test.ok": "Una prueba dice que la red la acepta.",
  "status.wallets.test.failed": "Una prueba dice que fallaría.",
  "status.wallets.test.notEnough": "La billetera no tiene bastante para pagar esto y la comisión de la red.",
  "status.wallets.test.heldOnly": "La billetera solo tiene {amount} {symbol}.",
  "status.wallets.card.send": '{agent} quiere enviar {amount} {symbol} desde la billetera "{wallet}".',
  "status.wallets.card.call": '{agent} quiere ejecutar una acción desde la billetera "{wallet}".',
  "status.wallets.card.to": "Para: {to}",
  "status.wallets.card.network": "Red: {network}",
  "status.wallets.card.fee": "Comisión de la red: unos {fee}.",
  "status.wallets.card.amountUsd": "unos {usd} dólares ({amount} {symbol})",
  "status.wallets.card.amountNoPrice": "{amount} {symbol} (no se conoce un precio público)",
  "status.wallets.card.amountNone": "no sale ninguna moneda directamente",
  "status.wallets.card.reasonSend":
    "Esto saca dinero real de una billetera cripto. Sí lo envía y no se puede deshacer. No no envía nada.",
  "status.wallets.card.reasonCall":
    "Esto ejecuta una acción desde una billetera cripto que puede mover dinero. Sí la envía y no se puede deshacer. No no envía nada.",
  "status.wallets.card.details": "Billetera {address}",
  "status.wallets.card.limitLeft": "Límite de hoy de esta billetera: quedan {left} dólares de {limit}.",
} as const satisfies PartialTranslation<typeof source>;
