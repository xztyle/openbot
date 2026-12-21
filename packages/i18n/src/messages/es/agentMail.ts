import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/agentMail";

export const messages = {
  "agentMail.title": "Correo",
  "agentMail.mailbox": "Buzón",
  "agentMail.search": "Buscar en el correo",
  "agentMail.refresh": "Actualizar",
  "agentMail.threads": "Conversaciones",
  "agentMail.empty": "Aún no hay correo",
  "agentMail.emptyHint": "Los correos enviados a esta dirección aparecen aquí.",
  "agentMail.noMatch": "Ningún correo coincide",
  "agentMail.noMatchHint": "Prueba con otras palabras o borra la búsqueda.",
  "agentMail.loadFailed": "No se pudo cargar el correo. Inténtalo en un momento.",
  "agentMail.threadFailed": "No se pudo abrir esta conversación.",
  "agentMail.pick": "Elige una conversación para leerla",
  "agentMail.pickHint": "Solo estás mirando: nada de aquí cambia el correo ni lo marca como leído para el agente.",
  "agentMail.back": "Volver a la lista",
  "agentMail.noSubject": "(sin asunto)",
  "agentMail.noText": "(sin texto)",
  "agentMail.count": {
    one: "{count} mensaje",
    other: "{count} mensajes",
  },
  "agentMail.total": {
    one: "{count} conversación",
    other: "{count} conversaciones",
  },
  "agentMail.received": "Recibido",
  "agentMail.sent": "Enviado",
  "agentMail.outside": "De fuera",
  "agentMail.from": "De",
  "agentMail.to": "Para",
  "agentMail.unconfirmed": "Remitente no confirmado: este correo puede no venir de quien dice.",
  "agentMail.truncated": "Se cortó el resto de este mensaje.",
  "agentMail.attachments": "Adjuntos, no se guardan",
  "agentMail.olderDropped": "No se guardaron los mensajes más antiguos de esta conversación.",
  "agentMail.olderDroppedEmpty":
    "Esta conversación es anterior al historial de correo guardado, así que sus mensajes no se guardaron.",
  "agentMail.agent": "Lo atiende {agent}",
  "agentMail.openAgent": "Abrir a {agent}",
  "agentMail.links": "Los enlaces del correo se muestran como texto y nunca se abren solos. No se cargan imágenes.",
} as const satisfies PartialTranslation<typeof source>;
