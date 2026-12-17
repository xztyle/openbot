import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/handsFree";

export const messages = {
  "handsFree.section.title": "Privacidad e independencia",
  "handsFree.section.description": "Decide qué puede usar este espacio y si puede funcionar sin ti.",
  "handsFree.open": "Privacidad e independencia",
  "handsFree.separate.title": "Mantener este espacio aparte",
  "handsFree.separate.description":
    "Los agentes de aquí solo ven lo que configuras para este espacio: sus propias contraseñas, claves, tarjetas y conexiones. Nada de tus otros espacios ni de tu Bóveda general les llega.",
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
  "handsFree.shared.title": "Qué puede usar este espacio",
  "handsFree.shared.description":
    "Nada tuyo se comparte con este espacio hasta que lo marques aquí. Los agentes de aquí solo pueden usar lo que marques.",
  "handsFree.shared.keys": "Claves compartidas",
  "handsFree.shared.connections": "Conexiones",
  "handsFree.shared.none": "Aún no tienes nada de este tipo para compartir.",
  "handsFree.vault.title": "Bóveda de este espacio",
  "handsFree.vault.description":
    "Contraseñas, tarjetas y claves guardadas solo para este espacio. Solo los agentes de aquí pueden usarlas.",
  "handsFree.vault.empty": "Aún no hay nada guardado para este espacio.",
  "handsFree.vault.unavailable":
    "Este servidor no puede guardar tarjetas de forma segura, así que no se puede añadir ninguna.",
  "handsFree.vault.kind.login": "Contraseña",
  "handsFree.vault.kind.card": "Tarjeta",
  "handsFree.vault.kind.contact": "Contacto",
  "handsFree.vault.kind.key": "Clave",
  "handsFree.vault.remove": "Quitar",
  "handsFree.vault.addCard": "Añadir una tarjeta",
  "handsFree.vault.cardNote":
    "El número y el código van directo a la Bóveda. Los agentes nunca los ven y solo pueden usar esta tarjeta en este espacio.",
  "handsFree.card.label": "Nombre de la tarjeta",
  "handsFree.card.nameOnCard": "Nombre en la tarjeta",
  "handsFree.card.number": "Número de tarjeta",
  "handsFree.card.securityCode": "Código de seguridad",
  "handsFree.card.month": "Mes",
  "handsFree.card.year": "Año",
  "handsFree.card.save": "Guardar tarjeta",
  "handsFree.card.invalid": "Revisa el número de la tarjeta, el mes y el año.",
  "handsFree.saveFailed": "Atelier no pudo guardar esto. Inténtalo de nuevo.",
  "handsFree.ownerOnly": "Solo el dueño puede cambiar esto.",
  "handsFree.unsupported": "Este servidor es demasiado antiguo para estos ajustes.",
} as const satisfies PartialTranslation<typeof source>;
