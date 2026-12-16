import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/status/agent";

export const messages = {
  "status.agent.claudeWriteOutside":
    "Escribir en {path}, fuera del espacio de trabajo del agente, la carpeta compartida y las carpetas temporales.",
  "status.agent.contextCleared": "Contexto borrado. Aquí empieza un nuevo chat.",
  "status.agent.modelSwitchedForLimit": "Límite de uso alcanzado. Se cambió a {model}.",
  "status.agent.modelReturnedAfterLimit": "El límite de uso terminó. Se volvió a {model}.",
  "status.agent.modelSwitchedForError": "Error del proveedor. Se cambió a {model}.",
  "status.agent.modelReturnedAfterError": "Se volvió a {model} tras el error del proveedor.",
  "status.agent.staleNotesClosed":
    "Avisos antiguos cerrados: {count} mensaje(s) solo informativos que llegaron hace más de 3 días y nunca se leyeron. No se borró nada.",
  "status.agent.staleNotesClosedReason": "Mensaje solo informativo de hace más de 3 días, cerrado sin leerse.",
  "status.agent.marketplaceSuggested": "Se sugirió una aplicación de Marketplace: {app}.",
  "status.agent.messageDuplicate":
    "Un mensaje idéntico para este agente todavía está en cola o en curso. Atelier no lo volvió a enviar.",
  "status.agent.messageHeld":
    "Enviado como fyi: no despierta a los destinatarios, que lo leen en su siguiente turno. Si alguien debe actuar ya, envíalo de nuevo sin fyi.",
  "status.agent.toolFailed": "Falló un paso de herramienta: {tool}. {reason}",
  "status.agent.toolFailedNoReason": "Falló un paso de herramienta ({tool}). Decidiendo qué intentar ahora…",
  "status.agent.channelMemberAdded": "{agent} agregó a {member} al canal. {person} lo pidió.",
  "status.agent.channelMemberRemoved": "{agent} quitó a {member} del canal. {person} lo pidió.",
  "status.agent.channelInstructionsChanged": "{agent} cambió las instrucciones del canal. {person} lo pidió.",
  "status.agent.channelRoutineCreated": "{agent} creó la rutina {routine}. {person} lo pidió.",
  "status.agent.channelRoutineUpdated": "{agent} cambió la rutina {routine}. {person} lo pidió.",
  "status.agent.channelRoutineDeleted": "{agent} eliminó la rutina {routine}. {person} lo pidió.",
  "status.agent.channelCreatedByAgent": "{agent} creó este canal.",
  "status.agent.channelSettingsChangedByAgent": "{agent} cambió la configuración del canal.",
  "status.agent.channelArchivedByAgent": "{agent} archivó este canal.",
  "status.agent.channelRestoredByAgent": "{agent} restauró este canal.",
  "status.agent.channelMembersAddedByAgent": "{agent} agregó a {members} al canal.",
  "status.agent.channelMembersRemovedByAgent": "{agent} quitó a {members} del canal.",
  "status.agent.channelMembersChangedByAgent": "{agent} cambió cómo responden {members} en el canal.",
  "status.agent.screenCaptureScreen": "Capturar la pantalla principal y enviar la imagen al modelo del agente.",
  "status.agent.screenCaptureChannel":
    "La imagen aparece en el canal {channel}, y cada miembro de este servidor que lee el canal puede verla.",
  "status.agent.screenCaptureDisplay": "Capturar la pantalla {name} y enviar la imagen al modelo del agente.",
  "status.agent.screenCaptureWindow": "Capturar la ventana {name} y enviar la imagen al modelo del agente.",
  "status.agent.screenCaptureRegion":
    "Capturar el área de la pantalla en {x}, {y}, de {width} × {height} puntos, y enviar la imagen al modelo del agente.",
  "status.agent.vaultCardFill":
    "Llenar la tarjeta guardada {card} en {site}. Si lo apruebas, los agentes podrán llenar esta tarjeta en este sitio sin aprobación. Quita el sitio en Ajustes del servidor > Bóveda.",
  "status.agent.vaultCardFillFrames": "Los campos de la tarjeta están en marcos de {origins}.",
  "status.agent.secretKeyFill":
    "Llenar la clave guardada {name} en el campo de contraseña de {site}. Si lo apruebas, los agentes podrán llenar esta clave en este sitio sin aprobación. Quita la clave en Secretos para retirar la aprobación.",
  "status.agent.secretKeyCodeFill":
    "Llenar un código de verificación en dos pasos de la clave guardada {name} en el campo de código de {site}. Si lo apruebas, los agentes podrán llenar códigos de esta clave en este sitio sin aprobación. Elimina la clave en Secretos para quitar la aprobación.",
  "status.agent.screenCaptureProgress": "Pidiendo permiso para capturar la pantalla…",
  "status.agent.screenCaptureReviewing": "Revisando la captura de pantalla…",
  "status.agent.memoriesSearching": "Buscando en sus recuerdos…",
  "status.agent.memoriesSearched": {
    one: "Buscó en sus recuerdos: {count} encontrado",
    other: "Buscó en sus recuerdos: {count} encontrados",
  },
  "status.agent.memoriesUpdating": "Actualizando sus recuerdos…",
  "status.agent.skillUsing": "Usando la habilidad {name}…",
  "status.agent.skillReading": "Leyendo una habilidad…",
  "status.agent.memoryChanges": "Recuerdos: {saved} guardados, {updated} actualizados, {forgotten} olvidados.",
  "status.agent.mcpServerAdd":
    "Agregar el servidor MCP {name}: {target}. Todos los agentes de este servidor reciben sus herramientas. Atelier se conecta para probarlo.",
  "status.agent.mcpServerChange":
    "Cambiar el servidor MCP {name} a {target}. Todos los agentes de este servidor reciben sus herramientas. Atelier se conecta para probarlo.",
  "status.agent.mcpServerEnable": "Activar el servidor MCP {name} para todos los agentes de este servidor.",
  "status.agent.mcpServerDisable": "Desactivar el servidor MCP {name} para todos los agentes de este servidor.",
  "status.agent.mcpServerRemove":
    "Quitar el servidor MCP {name} y su inicio de sesión de todos los agentes de este servidor.",
  "status.agent.mcpSignInRequested":
    "El servidor MCP {name} necesita que inicies sesión. Hazlo en Ajustes del servidor, MCP.",
  "status.agent.vaultAdded": "Guardado en la Bóveda: {name}",
  "status.agent.vaultUpdated": "Cambiado en la Bóveda: {name}",
  "status.agent.vaultDeleted": "Borrado de la Bóveda: {name}",
  "status.agent.trustAsk.pay": "{agent} quiere hacer un pago. La política de confianza te pregunta primero.",
  "status.agent.trustAsk.launchAds":
    "{agent} quiere lanzar o financiar anuncios. La política de confianza te pregunta primero.",
  "status.agent.trustAsk.publish": "{agent} quiere publicar. La política de confianza te pregunta primero.",
  "status.agent.trustAsk.email":
    "{agent} quiere enviar correos a personas. La política de confianza te pregunta primero.",
  "status.agent.trustAsk.createAgent": "{agent} quiere crear un agente. La política de confianza te pregunta primero.",
  "status.agent.trustAsk.delete": "{agent} quiere borrar algo. La política de confianza te pregunta primero.",
  "status.agent.trustAskSurface":
    "{agent} quiere actuar en {site}, donde un clic puede gastar dinero o publicar. Si lo permites, {agent} puede actuar allí durante {minutes} minutos.",
  "status.agent.trustAskDaily":
    "{agent} quiere gastar {amount} en {platform}. Supera el presupuesto diario: {spent} de {limit} gastados hoy.",
  "status.agent.trustAskTotal":
    "{agent} quiere gastar {amount} en {platform}. Supera el presupuesto total: {spent} de {limit} gastados.",
  "status.agent.trustAskUnknown":
    "{agent} quiere gastar en {platform} y no se sabe el importe. Un presupuesto cubre {platform}.",
  "status.agent.trustAskCheckout":
    "{agent} quiere actuar en una página de pago ({site}): {what}. La política de confianza te pregunta primero.",
  "status.agent.trustAskCheckoutSurface":
    "{agent} quiere actuar en una página de pago ({site}): {what}. Si lo permites, no te volverá a preguntar en ese sitio durante {minutes} minutos, mientras sigue con esta tarea.",
  "status.agent.moneyCard.checkout": "Actúa en una página de pago ({site}), monto desconocido: {what}",
  "status.agent.moneyCard.checkoutAmount": "Paga {amount} en una página de pago ({site}): {what}",
  "status.agent.moneyCard.payUnknown": "{platform} · pagar un monto desconocido",
  "status.agent.moneyCard.payByHand": "Después de aprobar: paga {amount} a mano en {where}.",
  "status.agent.moneyCard.payByHandUnknown": "Después de aprobar: paga a mano en {where}. Monto desconocido.",
  "status.agent.moneyApprovalExpires": "Caduca en {hours} h si nadie responde, y la acción no se ejecuta.",
  "status.agent.approvalCard.purpose": "Para qué: {purpose}",
  "status.agent.approvalCard.summary": "Resumen de Atelier: {purpose}",
  "status.agent.approvalCard.action": "Acción: {action}",
  "status.agent.approvalCard.amount": "Monto: {amount}",
  "status.agent.approvalCard.details": "Detalles técnicos:",
  "status.agent.mediaCard.image": {
    one: "Crear {count} imagen con MiniMax",
    other: "Crear {count} imágenes con MiniMax",
  },
  "status.agent.mediaCard.video": { one: "Crear {count} vídeo con MiniMax", other: "Crear {count} vídeos con MiniMax" },
  "status.agent.mediaCard.speech": {
    one: "Crear {count} grabación de voz con MiniMax",
    other: "Crear {count} grabaciones de voz con MiniMax",
  },
  "status.agent.mediaCard.cost": "unos {usd} USD de tu plan MiniMax, mientras le quede cupo",
  "status.agent.mediaCard.costShare":
    "unos {usd} USD, más o menos el {share}% del cupo semanal de MiniMax, mientras le quede cupo",
  "status.agent.mediaCard.reason":
    "Crear imágenes, vídeos o voz cuesta dinero de tu plan MiniMax. No lo pediste en tu mensaje, así que el agente pregunta antes. Sí: los crea ahora. No: no crea nada.",
  "status.agent.mediaCard.reasonOverBudget":
    "Dejaste que este agente cree imágenes, vídeos y voz sin preguntarte, hasta un límite de MiniMax. Ese límite ya se ha usado, así que pregunta antes. Sí: los crea ahora. No: no crea nada.",
  "status.agent.mediaCard.setRest":
    "Un Sí cubre además las {count} siguientes de este conjunto durante 3 horas, sin otra tarjeta.",
  "status.agent.mediaCard.noteStanding": "Permitido por el permiso permanente del dueño para este agente",
  "status.agent.mediaCard.noteChain": 'Cubierto por la petición del dueño "{request}", pasada por {agents}',
  "status.agent.flowCard.reasonOverBudget":
    "Dejaste que este agente cree imágenes y vídeos sin preguntarte, hasta un límite diario de créditos de Flow. Ese límite ya se ha usado por hoy, así que pregunta antes. Sí: los crea ahora. No: no crea nada.",
  "status.agent.flowCard.image": {
    one: "Crear {count} imagen con Google Flow",
    other: "Crear {count} imágenes con Google Flow",
  },
  "status.agent.flowCard.video": {
    one: "Crear {count} vídeo con Google Flow",
    other: "Crear {count} vídeos con Google Flow",
  },
  "status.agent.flowCard.extend": {
    one: "Alargar {count} vídeo con Google Flow",
    other: "Alargar {count} vídeos con Google Flow",
  },
  "status.agent.flowCard.upscale": {
    one: "Pasar {count} vídeo a más calidad con Google Flow",
    other: "Pasar {count} vídeos a más calidad con Google Flow",
  },
  "status.agent.flowCard.credits": "como mucho {credits} créditos de Flow de tu cuenta de Google",
  "status.agent.flowCard.creditsAbout": "unos {credits} créditos de Flow de tu cuenta de Google",
  "status.agent.flowCard.allowance": "sin créditos de Flow: usa el cupo diario de imágenes de tu cuenta de Google",
  "status.agent.flowCard.free": "sin créditos de Flow",
  "status.agent.flowCard.reason":
    "Las imágenes y los vídeos de Google Flow usan los créditos de Flow de tu cuenta de Google o su cupo diario. No lo pediste en tu mensaje, así que el agente pregunta antes. Sí: los crea ahora. No: no crea nada.",
  "status.agent.trustAskAfterUntrusted":
    "{agent} leyó contenido externo (una web, un email o un webhook) en este turno y el control de seguridad no pudo validar este pago. Decides tú.",
  "status.agent.escalatedBy": "{by} te lo pasa a ti: {reason}",
  "status.agent.unansweredByManagers": "Ningún agente de arriba respondió a tiempo, así que te llega a ti.",
  "status.agent.decisionCard.perDay": "{amount} al día",
  "status.agent.mailFirstRecipient":
    "Primer correo a {address}. Apruébalo para enviarlo; los siguientes a esta persona no necesitan tu OK.",
  "status.agent.mailOwnerApprovesEverySend":
    "{from} quiere enviar este correo a {address}. Cada correo de esta dirección espera tu OK: no sale nada sin tu aprobación.",
  "status.agent.untrusted.card.titleReply": "¿Publicar esta respuesta a un comentario en Facebook?",
  "status.agent.untrusted.card.titleMessage": "¿Entregar este mensaje a {agent}?",
  "status.agent.untrusted.card.commentFrom": "Comentario de {name}:",
  "status.agent.untrusted.card.comment": "El comentario del cliente:",
  "status.agent.untrusted.card.proposedReply": "Respuesta propuesta:",
  "status.agent.untrusted.card.proposedMessage": "Mensaje propuesto:",
  "status.agent.untrusted.card.reviewApproved": "{name} lo revisó y está de acuerdo: {note}",
  "status.agent.untrusted.card.reviewDeclined": "{name} lo revisó y no lo recomienda: {note}",
  "status.agent.untrusted.card.reviewEscalated": "{name} no pudo decidir: {note}",
  "status.agent.untrusted.card.reviewBlind":
    "El revisor solo vio la respuesta y los datos del curso, no el comentario del cliente.",
  "status.agent.untrusted.card.draftOnly": "Modo borrador: nada sale sin tu OK.",
  "status.agent.untrusted.card.approveReply": "Publicar la respuesta",
  "status.agent.untrusted.card.approveReplyConsequence":
    "La respuesta aparece bajo el comentario, a nombre de tu página.",
  "status.agent.untrusted.card.approveMessage": "Entregarlo",
  "status.agent.untrusted.card.approveMessageConsequence": "El otro agente recibe el mensaje.",
  "status.agent.untrusted.card.titleRead": "¿Dejar que lea esto en la web?",
  "status.agent.untrusted.card.proposedRead": "Lo que quiere buscar o leer:",
  "status.agent.untrusted.card.approveRead": "Dejar que lo lea",
  "status.agent.untrusted.card.approveReadConsequence":
    "Atelier lo busca o lo lee y le da el resultado al agente. No se envía nada tuyo.",
  "status.agent.untrusted.notice.restricted": "{by} marcó a {agent} como agente restringido",
  "status.agent.untrusted.notice.capabilities": "{by} le dio más permisos a {agent}, un agente restringido",
  "status.agent.untrusted.notice.canNow":
    "No tiene acceso a archivos, claves, tus cuentas ni otros agentes. Ahora puede: {abilities}. Lo que envíe espera tu OK.",
  "status.agent.untrusted.notice.nothingYet":
    "No tiene acceso a archivos, claves, tus cuentas ni otros agentes, y todavía no puede hacer nada.",
  "status.agent.untrusted.notice.webRead": "buscar en la web y leer páginas públicas",
  "status.agent.untrusted.notice.message": "escribir a {agents}",
  "status.agent.untrusted.card.decline": "No enviar",
  "status.agent.untrusted.card.declineConsequence":
    "No sale nada. El agente recibe tu motivo y puede escribir otra mejor.",
  "status.agent.nextStepContinues": "El agente se detuvo antes del siguiente paso. Continúa ({current} de {limit}).",
  "status.agent.planContinues": "El plan tiene pasos pendientes. El agente continúa ({current} de {limit}).",
  "status.agent.planStopped": "El agente se detuvo con pasos pendientes en su plan. Envía un mensaje para continuar.",
  "status.agent.continuationLimitReached":
    "El agente se detuvo antes de terminar la solicitud. No puede continuar solo otra vez. Envía un mensaje para continuar.",
  "status.agent.compactionContinues":
    "La conexión se detuvo mientras el agente compactaba su contexto. El agente continúa.",
  "status.agent.providerExitContinues": "El agente se detuvo antes de terminar su respuesta. El agente continúa.",
  "status.agent.dashboardUpdating": "Actualizando el Panel…",
} as const satisfies PartialTranslation<typeof source>;
