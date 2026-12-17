import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/space";

export const messages = {
  "error.space.handsFreeOwnerOnly": "Solo el dueño puede cambiar la privacidad de un espacio.",
} as const satisfies PartialTranslation<typeof source>;
