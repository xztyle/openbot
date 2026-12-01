import type { PartialTranslation } from "../../../../message";
import type { messages as source } from "../../../en/workspace/needsYou/ticket";

export const messages = {
  "workspace.needsYou.ticket.approve": "Aprobar",
  "workspace.needsYou.ticket.decline": "Rechazar",
  "workspace.needsYou.ticket.approved": "Aprobado.",
  "workspace.needsYou.ticket.declined": "Rechazado.",
  "workspace.needsYou.ticket.reply": "Responder",
  "workspace.needsYou.ticket.send": "Enviar",
  "workspace.needsYou.ticket.asked": "Le preguntaste algo · esperando respuesta",
  "workspace.needsYou.ticket.askedNote":
    "Una pregunta no decide: esto sigue aquí hasta que apruebes, rechaces o lo descartes.",
  "workspace.needsYou.ticket.askPlaceholder": "Tu pregunta: va al agente; la decisión sigue pendiente",
  "workspace.needsYou.ticket.replyPlaceholder": "Tu respuesta: va al agente y al ticket",
  "workspace.needsYou.ticket.message": "Sobre {ticket}: {answer}",
  "workspace.needsYou.ticket.acceptAsIs": "Aceptar así",
  "workspace.needsYou.ticket.acceptedAsIs": "Lo acepto así, sin más rondas de revisión: ciérralo.",
  "workspace.needsYou.ticket.sendBack": "Devolver con nota",
  "workspace.needsYou.ticket.sentBack": "Devuelto. Corrige esto: {note}",
  "workspace.needsYou.ticket.declinedNote": "Rechazado: {note}",
  "workspace.needsYou.ticket.signIn": "Iniciar sesión en {site}",
  "workspace.needsYou.ticket.signInNow":
    "Quiero iniciar sesión en {site} ahora. Abre la página de inicio de sesión ({page}) en tu navegador y pídeme que tome el control de la pestaña.",
} as const satisfies PartialTranslation<typeof source>;
