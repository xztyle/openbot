import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/handsFree";

export const messages = {
  "handsFree.section.title": "Privacidad",
  "handsFree.section.description": "Mantén este espacio aparte del resto y decide si puede funcionar sin ti.",
  "handsFree.open": "Privacidad",
  "handsFree.separate.title": "Mantener este espacio aparte",
  "handsFree.separate.description":
    "Los agentes de aquí solo usan de la Bóveda lo que pertenece a este espacio. Nada de tus otros espacios ni de tu Bóveda general les llega.",
  "handsFree.mode.title": "Sin intervención",
  "handsFree.mode.description":
    "Este espacio funciona sin ti. Sus agentes deciden por ti, incluso gastar dinero, sin límite. El agente principal responde cada aprobación que normalmente te llegaría a ti, y tú lees un breve resumen al día en tu bandeja. Lo único que aún puede llegarte es la contraseña de una cuenta que ya tienes.",
  "handsFree.mode.lead": "Agente principal: {name}",
  "handsFree.mode.noLead": "Este espacio aún no tiene agentes. Añade uno primero, para que alguien pueda decidir.",
  "handsFree.mode.on": "Sin intervención está activo. Los agentes de aquí no te piden aprobaciones.",
  "handsFree.confirm.title": "¿Activar Sin intervención?",
  "handsFree.confirm.body":
    "Los agentes gastarán dinero y tomarán decisiones sin preguntarte. No hay límite de gasto. Recibirás un resumen al día en tu bandeja y puedes desactivarlo cuando quieras.",
  "handsFree.confirm.action": "Activar",
  "handsFree.vault.link": "Elige qué puede usar este espacio en la Bóveda",
  "handsFree.saveFailed": "Atelier no pudo guardar esto. Inténtalo de nuevo.",
  "handsFree.ownerOnly": "Solo el dueño puede cambiar esto.",
  "handsFree.unsupported": "Este servidor es demasiado antiguo para estos ajustes.",
} as const satisfies PartialTranslation<typeof source>;
