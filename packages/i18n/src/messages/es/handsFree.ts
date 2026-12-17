import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/handsFree";

export const messages = {
  "handsFree.section.title": "Privacidad",
  "handsFree.open": "Privacidad",
  "handsFree.separate.title": "Mantener este espacio aparte",
  "handsFree.separate.description":
    "Los agentes de aquí solo usan de la Bóveda lo que pertenece a este espacio. Nada de tus otros espacios ni de tu Bóveda general les llega.",
  "handsFree.mode.title": "Sin intervención",
  "handsFree.mode.description": "Los agentes deciden y gastan sin preguntarte. Recibes un breve resumen al día.",
  "handsFree.check.title": "Revisar los movimientos de dinero basados en investigación externa",
  "handsFree.check.description":
    "Cuando un agente va a gastar dinero o hacer algo que no se puede deshacer justo después de leer el informe de un ayudante que navegó por la web, un segundo agente lo revisa antes. También se aplica si Sin intervención está activo.",
  "handsFree.mode.lead": "Agente principal: {name}.",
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
