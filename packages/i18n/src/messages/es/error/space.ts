import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/space";

export const messages = {
  "error.space.handsFreeOwnerOnly": "Solo el dueño puede cambiar la privacidad de un espacio.",
  "error.space.handsFreeCardFailed": "Atelier no pudo guardar la tarjeta. Revisa los números e inténtalo de nuevo.",
} as const satisfies PartialTranslation<typeof source>;
