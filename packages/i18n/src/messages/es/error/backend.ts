import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/backend";

export const messages = {
  "error.backend.eventCheckProgram":
    "Elige un programa .mjs, .js, .py o .sh existente dentro de la carpeta Watchers del directorio compartido de tu espacio.",
  "error.backend.eventCheckMissingVariable":
    "Agrega la variable privada obligatoria en los ajustes Variables privadas (.env) de esta comprobación de eventos antes de activarla.",
  "error.backend.eventCheckProgramChanged":
    "El programa o los ajustes de dirección de esta comprobación de eventos cambiaron después de aprobar sus variables privadas. La comprobación está en pausa y sus variables no se usan. Revisa el programa y apruébalo en los ajustes Variables privadas (.env) de esta comprobación.",
  "error.backend.eventCheckApprovalNeeded":
    "Esta comprobación de eventos no se puede activar hasta que el usuario apruebe su programa. Pídele al usuario que la abra en los ajustes del agente y la apruebe en Variables privadas (.env).",
  "error.backend.eventCheckCredentialField":
    "El campo «{field}» parece una credencial, así que no se guardó. Quítalo. Las credenciales van solo en los ajustes Variables privadas (.env) de esta comprobación de eventos.",
  "error.backend.eventCheckFieldName": "nombre",
  "error.backend.eventCheckFieldInstruction": "instrucción",
  "error.backend.eventCheckFieldArguments": "argumentos",
  "error.backend.eventCheckFieldAccount": "etiqueta de la cuenta",
  "error.backend.eventCheckWorkspaceOnly":
    "Este agente tiene acceso Solo espacio de trabajo, así que no puede crear, cambiar, probar, ejecutar ni activar comprobaciones de eventos. Pídele al usuario que lo haga o que le dé acceso completo al agente.",
  "error.backend.eventCheckDelivery":
    "Se encontró un evento. La entrega está en espera y se reintentará; el evento guardado sigue en este host.",
  "error.backend.eventCheckSelfEvents":
    "Para omitir los eventos propios, define los ID de usuario de la cuenta conectada y la ruta real del autor del cambio. Si la app no indica autores de cambios, deja la comprobación en pausa.",
  "error.backend.eventCheckSchedule":
    "Las comprobaciones de eventos deben tener al menos 30 segundos entre sí. Usa una zona horaria y un horario válidos.",
  "error.backend.eventCheckBusy": "Esta comprobación de eventos ya se está ejecutando.",
  "error.backend.eventCheckFailed":
    "Falló la comprobación de la app. Revisa la cuenta elegida, la herramienta de lectura, las rutas del resultado, la paginación, los autores de cambios y el acceso. No se cambió la línea base.",
  "error.backend.eventCheckAuth":
    "La app no aceptó las credenciales guardadas. Define un valor nuevo en los ajustes Variables privadas (.env) de esta comprobación de eventos.",
  "error.backend.eventCheckRateLimited": "La app limitó las solicitudes. La comprobación espera y vuelve a intentar.",
  "error.backend.eventCheckConfig":
    "La app no aceptó los ajustes de esta comprobación. Corrígelos y vuelve a probarla.",
  "error.backend.eventCheckUpstream":
    "No se pudo contactar la app o envió un error. La comprobación lo intentará más tarde.",
  "error.backend.eventCheckStreak":
    "La comprobación de eventos «{name}» falló {count} veces seguidas. Último error: {reason}",
  "error.backend.eventCheckDeliveryFailed":
    "La comprobación de eventos «{name}» encontró un evento pero no pudo entregárselo al agente. El evento está guardado. El host lo vuelve a intentar.",
  "error.backend.eventCheckTurnFailed": "Un turno de comprobación de eventos se detuvo con un error: {reason}",
  "error.backend.eventCheckTurnUnknown": "El agente no dio ningún motivo.",
  "error.backend.routineRunMerged": "Esta ejecución por evento se combinó con otros eventos en una sola ejecución.",
  "error.backend.eventCheckUnsupported": "Este host no admite comprobaciones de eventos.",
  "error.backend.eventCheckTemplateUnknown": "Este host no tiene esa plantilla de comprobación de eventos.",
  "error.backend.eventCheckTemplateField":
    "Completa el ajuste obligatorio «{name}» antes de instalar esta comprobación de eventos.",
  "error.backend.eventCheckTemplateWrite":
    "Atelier no pudo escribir el programa de la plantilla en OpenBot/Shared/Watchers. Revisa que la carpeta exista y tenga espacio y permisos.",
  "error.backend.eventCheckTemplateBoolean": "«{name}» debe ser true o false.",
  "error.backend.eventCheckTemplateProgram":
    "El programa de esta plantilla no coincide con la versión revisada. No se instaló nada.",
  "error.backend.eventCheckTemplatePicker":
    "«{name}» tiene una opción que este ajuste no puede usar. Vuelve a elegir las conversaciones.",
  "error.backend.eventCheckDiscoverUnsupported":
    "Esta comprobación de eventos no puede listar opciones. Actualízala a la última versión de su plantilla y deja su programa como está.",
  "error.backend.eventCheckTemplateCurrent": "Esta comprobación de eventos ya usa la última versión de su plantilla.",
  "error.backend.eventCheckTemplateNotLinked": "Esta comprobación de eventos no viene de una plantilla.",
  "error.backend.eventsUnavailable": "Los eventos no están disponibles en este host.",
  "error.backend.databaseIntegrity": "La base de datos de Atelier no superó la comprobación de integridad.",
  "error.backend.webhookRouteLimit": "Un host puede tener un máximo de {limit} rutinas de webhook.",
  "error.backend.webhookSettingsInvalid": "Comprueba los ajustes del webhook e inténtalo de nuevo.",
  "error.backend.webhookRouteUnavailable":
    "La ruta pública del webhook no está lista. Comprueba la conexión del host e inténtalo de nuevo.",
  "error.backend.webhookTestUnavailable":
    "El host no puede recibir el evento de prueba ahora. Revisa que tenga la sesión iniciada e intenta de nuevo.",
  "error.backend.webhookTestFailed": "El evento de prueba no llegó a la rutina. Intenta de nuevo.",
  "error.backend.browserViewRemoteOnly": "La vista del navegador en vivo solo está disponible para un host remoto.",
  "error.backend.browserViewUnsupported": "Este host remoto no admite una vista del navegador en vivo.",
  "error.backend.browserViewLimit": "Hay demasiadas vistas del navegador abiertas en este host.",
  "error.backend.browserViewEnded": "La vista en vivo de esta página terminó.",
  "error.backend.browserViewFailed": "La vista en vivo de esta página falló.",
  "error.backend.windowTemporarilyUnavailable": "La ventana de Atelier no está disponible temporalmente.",
  "error.backend.windowUnavailable": "La ventana de Atelier no está disponible.",
  "error.backend.sunshineApiHttp": "La API de Sunshine falló con HTTP {status}.",
  "error.backend.sunshinePortsUnavailable":
    "No se pudo reservar una familia de puertos libre de Sunshine para el escritorio remoto.",
  "error.backend.moonlightPortsUnavailable":
    "No se pudo reservar un rango de puertos libre de Moonlight WebRTC para el escritorio remoto.",
  "error.backend.iceServerNoPort": "El servidor ICE del escritorio remoto no recibió un puerto.",
  "error.backend.remoteDesktopStoppedWhileStarting":
    "El entorno de ejecución del escritorio remoto se detuvo mientras se iniciaba.",
  "error.backend.sunshineNotStarted": "Sunshine no se inició en una familia de puertos reservada.",
  "error.backend.moonlightNoHost": "Moonlight no tiene ningún host local vinculado.",
  "error.backend.sunshineNoDesktop": "Sunshine no publicó la aplicación Desktop.",
  "error.backend.sunshineAmbiguousPairing": "Sunshine devolvió solicitudes de vinculación local ambiguas.",
  "error.backend.sunshineNoPairingRequest": "Sunshine no recibió la solicitud de vinculación local esperada.",
  "error.backend.moonlightPairingHttp": "La vinculación de Moonlight falló con HTTP {status}.",
  "error.backend.moonlightRejectedPairing": "Moonlight rechazó la vinculación con Sunshine.",
  "error.backend.moonlightNoPin": "Moonlight no devolvió un PIN de vinculación.",
  "error.backend.moonlightPairingIncomplete": "La vinculación de Moonlight no se completó.",
  "error.backend.moonlightWebNotEmbedded": "Moonlight Web no es una compilación integrada de Atelier.",
  "error.backend.moonlightEmptyResponse": "Moonlight devolvió una respuesta vacía.",
  "error.backend.remoteDesktopTimeout": "Se agotó el tiempo de la solicitud de escritorio remoto.",
  "error.backend.moonlightApiHttp": "La API de Moonlight falló con HTTP {status}.",
  "error.backend.sunshineExited": "Sunshine se cerró antes de que su API HTTPS en el puerto {port} estuviera lista.",
  "error.backend.sunshineNoAnswer": "Sunshine no respondió.",
  "error.backend.sunshineTlsUnexpected": "Sunshine devolvió un certificado TLS inesperado.",
  "error.backend.moonlightWebExited": "Moonlight Web se cerró antes de que {url} estuviera lista.",
  "error.backend.moonlightWebNotReady": "Moonlight Web no llegó a estar listo.",
  "error.backend.channelDeleteUnsupported": "Este servidor no admite la eliminación de canales.",
  "error.backend.browserNavigateUnsupported":
    "Este host remoto no admite navegar con la barra de direcciones en una pestaña existente.",
  "error.backend.browserUserControlBusy":
    "Esta pestaña del navegador espera un secreto. Responde primero a la solicitud del secreto.",
  "error.backend.browserUserControlUnsupported":
    "Este host remoto no admite tomar el control de una pestaña del navegador.",
  "error.backend.browserSignInUnsupported": "Este host remoto no puede recibir un inicio de sesión de este equipo.",
  "error.backend.browserSignInOpenFailed": "Atelier no pudo abrir la ventana de inicio de sesión.",
  "error.backend.browserSignInReadFailed": "Atelier no pudo leer el inicio de sesión de la ventana.",
  "error.backend.browserStopUnsupported": "Este host remoto no puede detener la carga de una página.",
  "error.backend.sharedDataLocalOnly": "Los datos compartidos se gestionan en el equipo que ejecuta estos agentes.",
  "error.backend.browserUrlProtocol": "Solo se permiten URL HTTP(S) en el navegador.",
  "error.backend.sunshineNotReady": "Sunshine no llegó a estar listo.",
  "error.backend.sunshineNotReadyReason": "Sunshine no llegó a estar listo. {reason}",
  "error.backend.channelLeadModelUnavailable": "El modelo del coordinador del canal no está disponible.",
  "error.backend.sharedDataUnavailable": "Los datos compartidos no están disponibles.",
  "error.backend.shuttingDown": "Atelier se está cerrando.",
  "error.backend.channelUnconfirmedStart":
    "El canal tiene un inicio de tarea sin confirmar. Comprueba el resultado antes de eliminarlo.",
  "error.backend.channelNotFound": "No se encontró el canal.",
  "error.backend.channelMemberUnavailable": "Un miembro del canal no está disponible.",
  "error.backend.channelTaskMemberRemoved": "Se quitó al miembro asignado.",
  "error.backend.channelParentChanged": "La solicitud principal cambió.",
  "error.backend.channelTaskMemberUnavailable": "El miembro asignado no está disponible. Reasigna esta tarea.",
  "error.backend.channelQueueFailed": "No se pudo poner en cola esta asignación. Reanuda para volver a intentarlo.",
  "error.backend.channelTurnUnconfirmed":
    "El proveedor no ha confirmado este turno. El trabajo no se repetirá mientras no se sepa su resultado.",
  "error.backend.channelPreviousTurnUnconfirmed":
    "El turno anterior no tiene un resultado confirmado. Revisa su trabajo antes de reanudar.",
  "error.backend.channelAssignmentLimit":
    "Se alcanzó el límite de asignaciones automáticas. Continúa o reasigna esta tarea.",
  "error.backend.channelCorrectionUnconfirmed":
    "El proveedor no ha confirmado la corrección. Revisa su resultado antes de reanudar.",
  "error.backend.channelStartFailed": "El proveedor no pudo iniciar esta asignación. Reanuda para volver a intentarlo.",
  "error.backend.channelArchived": "Restaura este canal antes de enviar mensajes o cambiar tareas.",
  "error.backend.channelReferenceUnavailable": "El mensaje del canal al que se hace referencia no está disponible.",
  "error.backend.channelTaskNotFound": "No se encontró la tarea del canal.",
  "error.backend.channelTaskComplete": "Esta tarea ya está completada.",
  "error.backend.channelSelectAgent": "Selecciona un agente.",
  "error.backend.channelLeadRequired": "Elige un coordinador de canal disponible o asigna esta tarea a un miembro.",
  "error.backend.channelRoutingTooLong":
    "Esta solicitud supera el límite de contexto de asignación. Selecciona un miembro o envía una solicitud más corta.",
  "error.backend.channelTaskMemberRequired": "Elige un miembro para esta tarea.",
  "error.backend.channelRoutingFailed": "La asignación falló. Elige un miembro o inténtalo de nuevo.",
  "error.backend.channelLeadTimedOut":
    "El coordinador del canal no respondió a tiempo. Elige un miembro o inténtalo de nuevo.",
  "error.backend.channelLeadFailed":
    "El coordinador del canal no pudo asignar este mensaje. Elige un miembro o inténtalo de nuevo.",
  "error.backend.channelRequestMemberRequired": "Elige un miembro para esta solicitud.",
  "error.backend.channelDeliveryNotCreated": "No se creó la entrega del canal.",
  "error.backend.channelAssignmentStopped": "Esta asignación del canal se detuvo o se reemplazó.",
  "error.backend.channelAssigneeUnavailable": "El agente asignado no está disponible.",
  "error.backend.channelAssignmentChanged": "Esta asignación del canal cambió.",
  "error.backend.channelMemberRequired": "Selecciona un miembro disponible de este canal.",
  "error.backend.channelExists": "Ya existe un canal con este id.",
  "error.backend.channelThreadNotFound": "Este hilo no está disponible.",
  "error.backend.channelPinLimit": "Este canal tiene 100 mensajes fijados. Desfija uno primero.",
  "error.backend.channelDiscordAdmin": "Solo los propietarios y administradores pueden conectar un canal con Discord.",
  "error.backend.channelDiscordKind": "Solo un canal se puede conectar con Discord, no un mensaje directo ni un grupo.",
  "error.backend.channelDiscordUnavailable":
    "El servidor de Discord no está conectado o no está activo. Conéctalo en Ajustes del servidor > Conectores > Discord e inténtalo de nuevo.",
  "error.backend.channelDiscordTaken": "Este canal de Discord ya está conectado con otro canal.",
  "error.backend.channelDiscordChannelMissing":
    "Atelier no puede publicar en este canal de Discord. Elige un canal de texto que Atelier vea.",
  "error.backend.channelMessageNotFound": "Este mensaje no está disponible.",
  "error.backend.channelPersonUnavailable": "Una persona que elegiste no es un miembro activo de este servidor.",
  "error.backend.channelDirectParticipants": "Un mensaje directo tiene 2 participantes, y un grupo de 3 a 9.",
  "error.backend.channelDirectFixed": "Las personas de un mensaje directo no pueden cambiar.",
  "error.backend.channelJoinPrivate": "Pide a una persona de este canal privado que te agregue.",
  "error.backend.channelManageRequired": "Solo las personas de este canal pueden cambiarlo.",
  "error.backend.channelRemovePeople":
    "Solo un propietario, un administrador o quien creó el canal puede quitar a otras personas.",
  "error.backend.channelEditOwnOnly": "Solo puedes editar tus propios mensajes.",
  "error.backend.channelDeleteOwnOnly": "Solo puedes eliminar tus propios mensajes.",
  "error.backend.channelEditEmpty": "Un mensaje sin archivos necesita texto.",
  "error.backend.channelVisibilityAdmin":
    "Solo los propietarios y los administradores pueden hacer un canal público o privado.",
  "error.backend.channelVisibilityKind":
    "Solo un canal puede ser público o privado, no un mensaje directo ni un grupo.",
  "error.backend.channelRoutingAdmin":
    "Solo los propietarios y administradores pueden cambiar cómo un canal enruta los mensajes.",
  "error.backend.channelRoutingKind":
    "Solo un canal puede usar el enrutamiento por coordinador, no un mensaje directo ni un grupo.",
  "error.backend.channelAgentChatRequired":
    "Solo puedes abrir un mensaje directo con un agente con el que puedes chatear.",
  "error.backend.memoryEssentialBudget":
    "Los recuerdos esenciales superan el límite del prompt. Configura una entrada para buscarla cuando sea necesario e inténtalo de nuevo.",
  "error.backend.memorySelectionConflict": "El recuerdo cambió. Vuelve a cargarlo e inténtalo de nuevo.",
  "error.backend.memorySelectionUserControlled":
    "El usuario controla la selección de este recuerdo. Respeta la elección del usuario.",
  "error.backend.memorySearchQuery": "Escribe una o más palabras de búsqueda, hasta 256 caracteres.",
  "error.backend.memoryOperationFailed": "Falló la operación de memoria. Inténtalo de nuevo.",
  "error.backend.memoryGone": "Este recuerdo ya no existe.",
  "error.backend.routineGone": "Esta rutina ya no existe.",
  "error.backend.turnNotStarted": "El proveedor no inició este turno.",
  "error.backend.routineResultConnectionOff":
    "Esta conexión de mensajería está desactivada o eliminada. Elige otro lugar.",
  "error.backend.routineResultNoDelivery": "Esta ejecución no tiene una respuesta para enviar de nuevo.",
  "error.backend.channelMemoryLimit": "Un canal puede tener hasta {limit} recuerdos.",
  "error.backend.channelRoutineLimit": "Un canal puede tener un máximo de {limit} rutinas.",
  "error.backend.agentRoutineLimit": "Un agente puede tener un máximo de {limit} rutinas.",
  "error.backend.agentMemoryLimit": "Un agente puede tener hasta {limit} recuerdos.",
  "error.backend.agentMemoryLimitReached":
    "Tienes {saved} de {limit} recuerdos. Para hacer sitio, actualiza un recuerdo por su memoryId con el texto combinado de dos recuerdos relacionados y olvida el otro, u olvida un recuerdo que ya no sea cierto. Luego vuelve a intentarlo.",
  "error.backend.agentMemoryLimitExceeded":
    "Tienes {saved} recuerdos y el límite es {limit}. El usuario fijó el límite por debajo del número de recuerdos guardados. No olvides recuerdos para hacer sitio. Dile al usuario que este recuerdo no se guardó.",
  "error.backend.channelHistoryArriving": "Aún se está recibiendo un mensaje compartido. Reanuda cuando esté completo.",
  "error.backend.channelHistoryInvalid": "El resumen del historial no es válido. Reanuda para intentarlo de nuevo.",
  "error.backend.channelContextTooLong":
    "Esta asignación supera el límite de contexto compartido. Envía una solicitud más corta o vuelve a asignarla.",
  "error.backend.draftAttachmentLimit": "Mantén un máximo de {limit} archivos adjuntos en borrador.",
  "error.backend.recipientRequired": "Se requiere al menos un destinatario.",
  "error.backend.recipientLimit": "Un mensaje puede tener un máximo de {limit} destinatarios.",
  "error.backend.attachmentDraftGone": "El borrador del archivo adjunto ya no existe: {id}",
  "error.backend.attachmentInQueueEdit": "Un archivo adjunto pertenece a una edición de la cola.",
  "error.backend.messageEmpty": "El mensaje no puede estar vacío.",
  "error.backend.attachLimit": "Adjunta un máximo de {limit} archivos.",
  "error.backend.queuedMessageNotFound": "No se encontró el mensaje en cola.",
  "error.backend.cancelQueuedOnly": "Solo se pueden cancelar mensajes en cola.",
  "error.backend.messageBeingEdited": "Este mensaje se está editando. Primero guarda o cancela la edición.",
  "error.backend.queuedMessageUnavailable": "Este mensaje en cola ya no está disponible.",
  "error.backend.editedOnOtherDevice": "Este mensaje se está editando en otro dispositivo.",
  "error.backend.editUnavailable": "Esta edición ya no está disponible.",
  "error.backend.attachmentInOtherEdit": "Un archivo adjunto pertenece a otra edición.",
  "error.backend.messageBeingSaved": "Este mensaje se está guardando. Inténtalo de nuevo cuando termine.",
  "error.backend.editQueuedOnly": "Solo se pueden editar mensajes en cola.",
  "error.backend.attachmentNotInMessage": "Un archivo adjunto no pertenece al mensaje en cola.",
  "error.backend.queueOrderStale": "El orden de la cola está desactualizado. Actualiza la cola e inténtalo de nuevo.",
  "error.backend.fileGone": "El archivo no existe o ya se ha eliminado.",
  "error.backend.managedAttachmentChanged": "El archivo adjunto gestionado falta o ha cambiado: {name}",
  "error.backend.mailboxStateCorrupt":
    "El estado del buzón está dañado o pertenece a una versión más reciente de Atelier; no se sobrescribirá.",
  "error.backend.recipientDeleting":
    "El destinatario se está eliminando. Inténtalo de nuevo cuando termine la eliminación.",
  "error.backend.queueNotOwn":
    "Solo quien lo envió puede cambiar este mensaje en cola: viene de Motion, de otro agente o de Atelier.",
  "error.backend.recipientHidden": "Este agente está oculto. Restáuralo para enviarle mensajes.",
  "error.backend.attachBetween": "Adjunta entre 1 y {limit} archivos.",
  "error.backend.attachmentNotFile": "El adjunto no es un archivo: {path}",
  "error.backend.generatedImageTooLarge": "La imagen generada supera el límite de 100 MB.",
  "error.backend.attachmentNotRegularFile": "Solo se pueden adjuntar archivos normales: {name}",
  "error.backend.attachmentCopyFailed": "Atelier no pudo copiar {name}.",
  "error.backend.routineNameRequired": "Se requiere un nombre para la rutina.",
  "error.backend.routineNameTooLong": "El nombre de la rutina es demasiado largo.",
  "error.backend.routineInstructionRequired": "Se requiere una instrucción para la rutina.",
  "error.backend.routineInstructionTooLong": "La instrucción de la rutina es demasiado larga.",
  "error.backend.routineScheduleInvalid": "La programación de la rutina no es válida.",
  "error.backend.routineIntervalTooShort":
    "Los intervalos de las rutinas deben ser de al menos {minutes} minutos. Usa {minutes} minutos o más, o una programación diaria, semanal o cron.",
  "error.backend.routineIntervalTooShortFixed":
    "Los intervalos de las rutinas deben ser de al menos {minutes} minutos. Usa {minutes} minutos o más, o una hora fija.",
  "error.backend.routineCronTooOften":
    "Las programaciones personalizadas no deben ejecutarse con más frecuencia que cada {minutes} minutos.",
  "error.backend.routineAnchorInvalid": "El punto de inicio del intervalo de la rutina no es válido.",
  "error.backend.routineNoOccurrence": "La programación no tiene ninguna ejecución en los próximos cinco años.",
  "error.backend.routineOncePassed": "La hora de esta rutina única ya pasó. Elige una fecha u hora posterior.",
  "error.backend.routineTimezoneInvalid": "La zona horaria de la rutina no es válida.",
  "error.backend.routineCronFields": "Las programaciones personalizadas deben usar cinco campos cron.",
  "error.backend.routineCronValueInvalid": "El valor cron {field} no es válido.",
  "error.backend.routineCronFieldEmpty": "El campo cron {field} está vacío.",
  "error.backend.routineDeletionBusy": "Ya se está eliminando otra rutina de este agente.",
  "error.backend.routineWaitForAgent": "Espera a que termine la operación del agente antes de ejecutar una rutina.",
  "error.backend.routineRunStarting":
    "Esta ejecución de la rutina aún se está iniciando. Inténtalo de nuevo cuando empiece su turno.",
  "error.backend.routineRunNoSession":
    "Atelier no puede interrumpir la ejecución activa de la rutina porque su sesión del proveedor no está disponible.",
  "error.backend.interruptSelf": "Un agente no puede interrumpirse a sí mismo.",
  "error.backend.interruptOtherWork":
    "Este agente trabaja en una tarea que no inició tu mensaje. Solo el usuario o quien envió esa tarea puede detenerlo.",
  "error.backend.interruptStarting":
    "Este agente aún está iniciando un turno. Inténtalo de nuevo cuando empiece el turno.",
  "error.backend.interruptNoSession":
    "Atelier no puede interrumpir este agente porque su sesión del proveedor no está disponible.",
  "error.backend.memoryTextRequired": "Se requiere el texto del recuerdo.",
  "error.backend.memoryTextTooLong": "El texto del recuerdo es demasiado largo.",
  "error.backend.mcpServerGone": "Este servidor MCP ya no existe.",
  "error.backend.routineFlowLinkGone": "Esta conexión ya no existe.",
  "error.backend.routineFlowSameAgent": "Un agente no puede pasarse trabajo a sí mismo.",
  "error.backend.routineFlowIntoOwner":
    "La rutina empieza con su propio agente, por lo que ese agente no puede recibir trabajo de otro.",
  "error.backend.routineFlowNotOnPath": "Este agente aún no forma parte de la rutina. Primero conéctalo a la rutina.",
  "error.backend.routineFlowDuplicate": "Estos agentes ya están conectados en esta rutina.",
  "error.backend.routineFlowCycle": "Esta conexión crearía un bucle.",
  "error.backend.routineFlowLinkLimit": "Una rutina puede tener un máximo de {limit} conexiones.",
  "error.backend.agentWaitLimit":
    "Este agente ya tiene {count} esperas abiertas. Cierra una espera con openbot.close_wait antes de abrir otra.",
  "error.backend.agentWaitGone": "Esta espera no está abierta. El agente la cerró o alguien la canceló.",
  "error.backend.agentWaitNoRequest":
    "Una espera necesita un mensaje para continuar. Este turno no tiene ningún mensaje.",
  "error.backend.agentWaitOwnChatOnly":
    "Abre una espera solo en tu propio chat. Una tarea de canal o de mensajería no puede esperar.",
  "error.backend.agentWaitNoteRequired": "Escribe una nota breve que diga para qué es la espera.",
  "error.backend.agentWaitRoutineGone": "Este agente no tiene ninguna rutina con este id.",
  "error.backend.agentWaitNoRoutine":
    "Solo una ejecución de una de tus rutinas despierta una espera, y no tienes ninguna rutina. Crea una con openbot.create_routine y luego abre la espera.",
  "error.backend.agentWaitRemoteUnsupported":
    "Las esperas abiertas solo están disponibles para agentes en este equipo.",
  "error.backend.routineFlowHandoffFailed": "La rutina no pudo pasar el trabajo a este agente.",
  "error.backend.mcpServerLimit": "Atelier mantiene hasta {limit} servidores MCP.",
  "error.backend.mcpServerNameTaken": "Ya existe un servidor MCP llamado {name}.",
  "error.backend.contextCompactionIneffective":
    "La compactación no reduce este chat: tras dos compactaciones aún usa el {percent}% de la ventana de contexto del modelo, así que Atelier deja de compactarlo. Las herramientas y las instrucciones usan la mayor parte de la ventana. Desactiva los servidores MCP o el uso del computador que este agente no necesita, o elige un modelo con una ventana mayor. Después, inicia un chat nuevo.",
  "error.backend.contextCompactionStopped":
    "Dos compactaciones seguidas de este chat fallaron, así que Atelier deja de compactarlo automáticamente. Cada intento envía todo el chat al modelo y consume el límite de tu plan. Selecciona «Compactar ahora» para intentarlo de nuevo o inicia un chat nuevo.",
  "error.backend.mcpServerInvalid": "Atelier no puede guardar esta configuración del servidor MCP.",
  "error.backend.mcpServerNoAnswer": "El servidor no respondió en {seconds} segundos.",
  "error.backend.mcpSignInNotAccepted": "El servidor no aceptó ese inicio de sesión.",
  "error.backend.mcpCommandNotFound": "No se encontró el comando: {command}",
  "error.backend.mcpRegistrationRefused":
    "El servidor de inicio de sesión aún no acepta Atelier como aplicación. Tu cuenta no es la causa. Usa otra forma de conexión, como un servidor MCP local.",
  "error.backend.mcpSignInAbandonedGeneric": "Se abandonó el inicio de sesión.",
  "error.backend.mcpSignInForgotten": "Se olvidó el inicio de sesión de MCP mientras estaba en curso.",
  "error.backend.mcpSignInAbandoned": "Se abandonó el inicio de sesión de MCP.",
  "error.backend.mcpSignInNoBrowser": "Este inicio de sesión de MCP no puede abrir un navegador.",
  "error.backend.mcpSignInNotWebPage": "La dirección de inicio de sesión no es una página web.",
  "error.backend.mcpSignInRequired":
    "Este servidor pide que inicies sesión. Elige Iniciar sesión para continuar en tu navegador.",
  "error.backend.mcpSignInOnHost":
    "Este servidor pide un inicio de sesión. Inicia sesión en él desde Atelier en el equipo host.",
  "error.backend.mcpSignInNeedsHttps":
    "Este servidor pide un inicio de sesión, y Atelier solo inicia sesión por https. Cambia la URL a {url}.",
  "error.backend.mcpSignInCancelled": "Se canceló el inicio de sesión.",
  "error.backend.mcpSignInTimedOut": "El inicio de sesión no se completó en el navegador.",
  "error.backend.mcpSignInResponseTimedOut": "La respuesta del inicio de sesión no llegó a tiempo.",
  "error.backend.mcpSignInMetadataUnreadable":
    "Atelier no pudo leer la información de inicio de sesión de este servidor. Revisa la dirección del servidor y vuelve a intentarlo.",
  "error.backend.mcpServerExited":
    "El servidor se detuvo antes de responder. Ejecuta el comando en una terminal para ver su error.",
  "error.backend.mcpOAuthProxyUnavailable":
    "Atelier no pudo iniciar su conexión local de inicio de sesión para este servidor. Reinicia Atelier y vuelve a intentarlo.",
  "error.backend.mcpOAuthSignInNeeded":
    "El inicio de sesión en este servidor MCP ha terminado. El usuario debe volver a iniciar sesión en Atelier.",
  "error.backend.mcpServerUnreachable": "Atelier no pudo conectar con el servidor. Revisa la URL y tu red.",
  "error.backend.mcpLocalServerOff":
    "Ningún servidor responde en {address} en este equipo. Inicia el servidor o actívalo en la app que lo ejecuta y vuelve a intentarlo.",
  "error.backend.mcpServerBlocked":
    "Este equipo bloqueó la conexión con el servidor. Revisa tu cortafuegos o software de seguridad y vuelve a intentarlo.",
  "error.backend.mcpServerIncompatible":
    "Algo respondió en esta dirección, pero no como un servidor MCP por Streamable HTTP. Revisa la URL y actualiza la app que ejecuta el servidor.",
  "error.backend.mcpRemoteBridge":
    "{reason} Este comando ejecuta el puente mcp-remote. Elige Streamable HTTP con la URL {url} y Atelier iniciará tu sesión.",
  "error.backend.oauthNotHttps": "El endpoint OAuth {origin} no usa https, por lo que no se enviaron las credenciales.",
  "error.backend.oauthTooManyRedirects": "El endpoint OAuth redirigió demasiadas veces.",
  "error.backend.oauthRedirectOrigin":
    "El endpoint OAuth redirigió a {origin}, por lo que no se reenviaron las credenciales.",
  "error.backend.oauthTimedOut": "El endpoint OAuth {origin} no respondió a tiempo.",
  "error.backend.oauthResponseTooLarge": "El endpoint OAuth {origin} envió una respuesta demasiado grande.",
  "error.backend.oauthResponseUnreadable": "No se pudo leer la respuesta del endpoint OAuth {origin}.",
  "error.backend.mcpOAuthPrivateEndpoint":
    "El endpoint OAuth {origin} está en una red privada, pero el servidor MCP es público, por lo que no se enviaron las credenciales.",
  "error.backend.sidebarSectionLimit": "Un servidor puede tener hasta {limit} secciones en la barra lateral.",
  "error.backend.sectionNameRequired": "Se requiere un nombre para la sección.",
  "error.backend.sectionNameTooLong": "El nombre de la sección es demasiado largo.",
  "error.backend.sectionNameDuplicate": "Los nombres de las secciones deben ser únicos.",
  "error.backend.directMessageRequired": "Escribe un mensaje primero.",
  "error.backend.directMessageTooLong": "Un mensaje directo puede tener hasta {limit} caracteres.",
  "error.backend.directMessageSelf": "No puedes enviarte un mensaje directo a ti mismo.",
  "error.backend.readBoundaryUnavailable": "El punto de lectura ya no está disponible.",
  "error.backend.sharedFileOutside": "El archivo compartido debe estar dentro del directorio compartido.",
  "error.backend.sharedPathIsFolder": "La ruta compartida es una carpeta, no un archivo.",
  "error.backend.sharedPathNotFile": "La ruta compartida no es un archivo.",
  "error.backend.workspaceFileOutside":
    "El archivo del espacio de trabajo debe estar dentro del espacio de trabajo del agente.",
  "error.backend.workspacePathNotFile": "La ruta del espacio de trabajo no es un archivo.",
  "error.backend.workspacePathNotDirectory": "La ruta del espacio de trabajo no es una carpeta.",
  "error.backend.workspacePathMissing": "No existe nada en {path} dentro del espacio de trabajo del agente {root}.",
  "error.backend.fileReferenceUnavailable":
    "Este archivo no se puede abrir aquí. Puede que se haya movido o que no esté en una carpeta que puedas ver.",
  "error.backend.fileReferenceTooLarge":
    "Este archivo es demasiado grande para abrirlo aquí. Pide al agente que te lo envíe adjunto.",
  "error.backend.workspacePathMissingForMember": "No existe nada en {path} dentro del espacio de trabajo del agente.",
  "error.backend.useChannelTaskControls": "Usa los controles de tareas del canal para esta asignación.",
  "error.backend.editFinished": "Esta edición ya terminó.",
  "error.backend.editCancelled": "Esta edición se canceló, por lo que el mensaje conserva su texto original.",
  "error.backend.editSaved": "Esta edición ya se guardó.",
  "error.backend.editSavedDifferent": "Esta edición ya se guardó con otro contenido. Tus cambios no se guardaron.",
  "error.backend.useChannelTaskControlsWork": "Usa los controles de tareas del canal para el trabajo del canal.",
  "error.backend.steerTurnChanged": "El turno activo cambió antes de que se pudiera orientar con este mensaje.",
  "error.backend.steerUnsupported": "Este proveedor no puede orientar un turno en curso. Tu mensaje sigue en la cola.",
  "error.backend.steerRoutineRun":
    "Ahora se ejecuta una rutina. Tu mensaje sigue en la cola y empieza después de la rutina.",
  "error.backend.steerQueuedOnly": "Solo se puede orientar con mensajes en cola.",
  "error.backend.promptInactive": "Esta pregunta ya no está activa.",
  "error.backend.promptAnswerMismatch": "Una respuesta no coincide con ninguna pregunta activa.",
  "error.backend.uiBlockAnswerInvalid": "Esta respuesta no encaja con el bloque del agente.",
  "error.backend.uiBlockActionNotAllowed": "Solo el dueño del servidor o un administrador pueden elegir esta acción.",
  "error.backend.approvalInactive": "Esta aprobación ya no está activa.",
  "error.backend.approvalOwnerOnly": "Solo el dueño del servidor puede aprobar esta acción.",
  "error.backend.takeoverInactive": "Esta toma de control del navegador ya no está activa.",
  "error.backend.authSubmitting": "Ya se están enviando los datos de autenticación.",
  "error.backend.secretVaultPassphrase": "Esa frase no abre este archivo. Revísala e inténtalo de nuevo.",
  "error.backend.secretVaultBundle": "Este archivo no es un archivo de claves exportado desde Atelier.",
  "error.backend.secretVaultExists": "Ya hay una clave con ese nombre. Cámbiale el nombre o elimínala primero.",
  "error.backend.secretVaultAgentGone": "El agente de esta clave fue eliminado, así que no se puede recuperar.",
  "error.backend.secretVaultMissing": "Esa clave o versión ya no está. Actualiza la lista.",
  "error.backend.secretVaultOwnerOnly": "Solo el propietario de este servidor puede hacer esto.",
  "error.backend.apiKeySaveFailed": "Atelier no pudo guardar la clave de API. Inténtalo de nuevo.",
  "error.backend.apiKeyNotAllowed":
    "Solo el propietario del servidor o un administrador puede ingresar una clave de API.",
  "error.backend.apiKeySaving": "La clave de API ya se está guardando.",
  "error.backend.authRequestInactive": "Esta solicitud de autenticación segura ya no está activa.",
  "error.backend.secureAuthUnavailable": "La autenticación segura no está disponible.",
  "error.backend.browserUrlRequired": "Se requiere una URL para el navegador.",
  "error.backend.browserUrlTooLong": "La URL del navegador es demasiado larga.",
  "error.backend.browserTabLimit": "El navegador puede tener hasta {limit} pestañas abiertas.",
  "error.backend.browserProfileMissing":
    "El perfil de navegador de este agente ya no existe. Elige otro perfil en los ajustes del agente.",
  "error.backend.browserProfileNotFound": "Este perfil de navegador ya no existe.",
  "error.backend.browserProfileNameTaken": "Ya existe un perfil de navegador con este nombre.",
  "error.backend.browserSessionInUse": "Una pestaña todavía usa esta sesión del navegador. Inténtalo de nuevo.",
  "error.backend.browserProfileLimit": "Puedes tener hasta {limit} perfiles de navegador.",
  "error.backend.browserLowMemory":
    "Este servidor tiene poca memoria disponible, por lo que el navegador no puede abrir otra pestaña. Cierra una pestaña o espera a que terminen otros agentes.",
  "error.backend.browserOpenFailed": "No se pudo abrir {url}: {reason}",
  "error.backend.popupSecureInput":
    "Las ventanas emergentes están bloqueadas durante la entrada segura. Termina o cancela la entrada segura y vuelve a intentarlo desde la página.",
  "error.backend.popupUnsupportedType":
    "Este tipo de ventana emergente no se admite. Usa un enlace normal o un botón de inicio de sesión en la página.",
  "error.backend.popupUnsupportedAddress":
    "Esta ventana emergente usa una dirección no admitida. Usa una opción de inicio de sesión HTTP o HTTPS en la página.",
  "error.backend.popupTabLimit":
    "Se alcanzó el límite de pestañas del navegador. Cierra una pestaña y vuelve a intentarlo desde la página.",
  "error.backend.popupLoadFailed":
    "No se pudo cargar la ventana emergente. Intenta iniciar sesión de nuevo desde la página original.",
  "error.backend.browserTabNotFound": "No se encontró la pestaña del navegador.",
  "error.backend.authActive": "La autenticación ya está activa.",
  "error.backend.authHttpsRequired": "La autenticación segura requiere HTTPS.",
  "error.backend.authDigitsRange": "Los códigos de autenticación requieren entre 4 y 12 dígitos.",
  "error.backend.authExpired": "La solicitud de autenticación caducó.",
  "error.backend.authDigitsRequired": "Ingresa el número de dígitos solicitado.",
  "error.backend.browserViewProtected": "La vista del navegador está protegida durante la autenticación.",
  "error.backend.browserPreviewPageChanged":
    "La página del navegador cambió durante la vista previa. Inténtalo de nuevo.",
  "error.backend.browserInputProtected": "La entrada del navegador está protegida durante la autenticación.",
  "error.backend.mcpServerHttpCredentials":
    "El servidor respondió {status}. Comprueba la clave de API u otras credenciales.",
  "error.backend.mcpServerHttpUrl":
    "El servidor respondió {status}. Comprueba la URL. El enlace puede ser incorrecto, haber caducado o haberse eliminado.",
  "error.backend.mcpSecretMissing":
    "Falta una clave de Secretos que usa esta conexión. Agrega la clave en Secretos y vuelve a intentarlo.",
  "error.backend.mcpSignInAppUrl": "La app de inicio de sesión necesita una URL de servidor válida.",
  "error.backend.mcpSignInAppClientId": "Ingresa el ID de cliente de la app de inicio de sesión.",
  "error.backend.mcpSignInAppIssuerChanged":
    "El servidor de inicio de sesión de este servidor MCP cambió, así que Atelier no le envió la app de inicio de sesión. Si el cambio es correcto, quita la app de inicio de sesión y agrégala de nuevo.",
  "error.backend.mcpSignInAppNoServer":
    "Guarda este servidor MCP como servidor de URL antes de agregar una app de inicio de sesión.",
  "error.backend.mcpSignInAppUnavailable": "Este equipo no puede guardar una app de inicio de sesión.",
  "error.backend.taskMoveRefused": "Solo un mensaje que enviaste únicamente a este agente puede ejecutarse como tarea.",
  "error.backend.taskNotFound": "Esta tarea no está disponible.",
  "error.backend.taskClosed": "Esta tarea está cerrada. Vuelve a abrirla para enviar un mensaje.",
  "error.backend.taskStillRunning": "Esta tarea sigue en ejecución. Espera a que se detenga y después ciérrala.",
  "error.backend.taskTitleRequired": "Dale a la tarea un título corto.",
  "error.backend.taskToolInvalid":
    "Dale a la tarea un título de 120 caracteres como máximo y una descripción que diga qué hay que hacer.",
  "error.backend.taskOwnChatOnly":
    "Inicia una tarea solo desde tu propio chat. Un canal, una conversación de mensajería u otra tarea no pueden iniciarla.",
  "error.backend.taskOpenLimit":
    "Este agente ya tiene {count} tareas abiertas. Espera a que el usuario cierre una antes de iniciar otra tarea.",
  "error.backend.taskOpenLimitReached":
    "Este agente tiene {count} tareas abiertas. Cierra una tarea y después inicia o abre otra.",
  "error.backend.taskRemoteUnsupported": "Las tareas solo están disponibles para los agentes de este equipo.",
  "error.backend.taskStartFailed": "Atelier no pudo iniciar la tarea. Haz el trabajo en este turno.",
  "error.backend.spaceNotFound": "Este espacio ya no existe.",
  "error.backend.spaceNameTaken": "Ya existe un espacio con este nombre.",
  "error.backend.spaceLimit": "Atelier puede tener como máximo {limit} espacios.",
  "error.backend.spaceNotEmpty": "Mueve los agentes y canales de este espacio a otro espacio antes de eliminarlo.",
  "error.backend.spaceGeneralKept":
    "El espacio General no se puede eliminar. Contiene todos los agentes y canales que no están en otro espacio.",
  "error.backend.spaceOrderInvalid": "Nombra cada espacio una vez para cambiar su orden.",
  "error.backend.spaceDmFollowsAgent":
    "Un mensaje directo con un agente está en el espacio de ese agente. Mueve el agente.",
  "error.backend.spaceUnknownItem": "Atelier no tiene ningún agente ni canal con el id {id}.",
  "error.backend.spaceOtherAgent":
    "{agent} está en otro espacio. Solo puedes ver y contactar a los agentes de tu propio espacio.",
  "error.backend.spaceOtherChannel":
    "Este canal está en otro espacio. Solo puedes ver y usar los canales de tu propio espacio.",
  "error.backend.spaceOtherSection":
    "Esta sección de la barra lateral contiene agentes o canales de otro espacio. Solo puedes cambiar las secciones de tu propio espacio.",
  "error.backend.spaceTableAmbiguous":
    "Varios espacios tienen una tabla con este nombre. Elimínala en la app de escritorio o pide a un agente de ese espacio que la quite.",
  "error.backend.spaceChannelMember":
    "{agent} está en un espacio distinto al de este canal. Un canal solo puede tener agentes de su propio espacio.",
  "error.backend.dashboardCardLimit": "El Panel solo puede tener {limit} tarjetas.",
  "error.backend.dashboardCardGone": "La tarjeta no existe o ya se quitó.",
  "error.backend.dashboardCardSize": "La tarjeta no puede tener este tamaño.",
  "error.backend.dashboardChart": "El gráfico de la tarjeta no es válido.",
  "error.backend.dashboardContent": "El título o el contenido de la tarjeta está vacío o es demasiado largo.",
  "error.backend.dashboardRefresh":
    "La actualización automática necesita un comando y un intervalo de 10 segundos a 1 día.",
} as const satisfies PartialTranslation<typeof source>;
