import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/status/handsFree";

export const messages = {
  "status.handsFree.decisions": "Decisiones tomadas por ti: {count} ({approved} sí, {declined} no).{examples}",
  "status.handsFree.decisionsNone": "No hizo falta tomar ninguna decisión.",
  "status.handsFree.examples": " Por ejemplo: {list}.",
  "status.handsFree.money": "Dinero gastado: {total}.{list}",
  "status.handsFree.moneyNone": "No se gastó dinero.",
  "status.handsFree.accounts": "Cuentas nuevas creadas: {list}.",
  "status.handsFree.accountsNone": "No se creó ninguna cuenta nueva.",
  "status.handsFree.deletions": "Borrado: {list}.",
  "status.handsFree.deletionsNone": "No se borró nada.",
} as const satisfies PartialTranslation<typeof source>;
