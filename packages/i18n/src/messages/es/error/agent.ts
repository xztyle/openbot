import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/agent";

export const messages = {
  "error.agent.historyUnavailable":
    "El historial no está disponible para esta solicitud. Vuelve a leer el historial reciente o usa channel_history para el trabajo en canales.",
  "error.agent.toolRequestInvalid":
    "Los argumentos de descubrimiento de herramientas no son válidos. Usa el esquema declarado y un nombre de herramienta cualificado original.",
  "error.agent.approvalWhileDeleting": "No se puede conceder la aprobación mientras se elimina el agente.",
  "error.agent.accessLocalOnly": "El acceso del agente solo se puede cambiar en el equipo que lo ejecuta.",
  "error.agent.duplicateCleanupFailed": "No se pudo duplicar el agente ni eliminar la copia incompleta.",
  "error.agent.commitEffectsFailed": "La transacción se confirmó, pero fallaron sus efectos guardados.",
  "error.agent.toolFailed": "Falló la herramienta {tool}: {reason}",
  "error.agent.settingsLocalOnly": "Los ajustes del agente solo se pueden cambiar en el equipo que lo ejecuta.",
  "error.agent.skillsLocalOnly": "Las habilidades solo se pueden cambiar en el equipo que ejecuta el agente.",
  "error.agent.addLocalOnly": "Los agentes solo se pueden agregar en el equipo que los ejecuta.",
  "error.agent.joinedServerUpdate": "No se puede actualizar desde aquí un agente de un servidor al que te has unido.",
  "error.agent.searchQueryRequired": "Se requiere una consulta de búsqueda.",
  "error.agent.messageTooLong": "El mensaje es demasiado largo.",
  "error.agent.messageOrAttachmentRequired": "Se requiere un mensaje o un archivo adjunto.",
  "error.agent.promptAnswersTooLong": "Las respuestas a las preguntas son demasiado largas.",
  "error.agent.gone": "Este agente ya no existe.",
  "error.agent.profileGenerationBusy": "La generación de perfiles está ocupada. Inténtalo de nuevo en breve.",
  "error.agent.initialMessageRequired": "Se requiere un mensaje inicial.",
  "error.agent.initialMessageTooLong": "El mensaje inicial es demasiado largo.",
  "error.agent.setupCleanupFailed": "No se pudo configurar el agente ni eliminar el agente incompleto.",
  "error.agent.modelUnavailable": "El modelo de agente seleccionado no está disponible.",
  "error.agent.modelProviderNotConnected":
    "El modelo de agente seleccionado «{model}» no está disponible: {provider} no está conectado.",
  "error.agent.modelListEmpty":
    "El modelo de agente seleccionado «{model}» no está disponible: {provider} no mostró ningún modelo. Último error: {detail}",
  "error.agent.modelListEmptyNoError":
    "El modelo de agente seleccionado «{model}» no está disponible: {provider} no mostró ningún modelo.",
  "error.agent.modelNotInProviderList":
    "El modelo de agente seleccionado «{model}» no está disponible: {provider} no lo incluye en su lista.",
  "error.agent.modelProviderMismatch": "El modelo seleccionado no pertenece a ese proveedor.",
  "error.agent.modelNotListed": "El modelo «{model}» no está disponible. Modelos disponibles: {models}.",
  "error.agent.providerNotListed":
    "No hay ningún modelo de {provider} disponible ahora. Llama a list_models para ver los modelos disponibles.",
  "error.agent.reasoningEffortUnsupported":
    "El modelo «{model}» no admite el nivel de razonamiento «{effort}». Niveles admitidos: {efforts}.",
  "error.agent.noStartingModelInSettings":
    "{provider} no tiene ningún modelo disponible, y ningún otro proveedor conectado tiene uno. Inicia sesión en un proveedor o cambia el proveedor predeterminado en Ajustes del servidor → Proveedores.",
  "error.agent.noStartingModel":
    "{provider} no tiene ningún modelo disponible, ni tampoco los demás proveedores con sesión iniciada. Inicia sesión en un proveedor o cambia el proveedor predeterminado en Proveedores y permisos.",
  "error.agent.waitBeforeProviderChange":
    "Espera a que terminen el turno activo y la cola antes de cambiar de proveedor.",
  "error.agent.waitForTasksBeforeProviderChange":
    "Hay tareas de este agente en ejecución. Espera a que terminen o detenlas antes de cambiar de proveedor.",
  "error.agent.waitBeforeClearContext":
    "Espera a que terminen el turno activo y la cola antes de iniciar un nuevo chat.",
  "error.agent.waitBeforeCompactContext":
    "Espera a que terminen el turno activo y la cola antes de compactar el contexto.",
  "error.agent.compactContextUnavailable": "Este agente no puede compactar su contexto ahora.",
  "error.agent.unknown": "Agente desconocido: {id}",
  "error.agent.onlyUserWidensSettings":
    "Solo el usuario puede dar acceso completo a un agente o activar el uso del equipo. Pide al usuario que lo cambie en los ajustes del agente.",
  "error.agent.queuedMessageCreateFailed": "No se pudo crear el mensaje en cola.",
  "error.agent.messageUnavailable": "El mensaje ya no está disponible.",
  "error.agent.hostLimit": "Un host puede tener hasta {limit} agentes.",
  "error.agent.managerSelf": "Un agente no puede reportarse a sí mismo.",
  "error.agent.managerUnknown": "Ese responsable ya no existe.",
  "error.agent.managerOtherSpace": "Un agente solo puede reportar a un agente del mismo espacio.",
  "error.agent.managerLoop": "Ese cambio crearía un bucle: el nuevo responsable ya reporta a este agente.",
  "error.agent.messageRateLimit":
    "Enviaste {sent} mensajes a {name} en los últimos {minutes} minutos. El límite es {limit}. Deja de enviarle mensajes a este agente ahora y pregúntale al usuario cómo seguir.",
  "error.agent.creationLimit":
    "Los agentes ya crearon {made} agentes en las últimas {hours} horas. El límite es {limit}. No crees otro agente. Pregúntale al usuario cómo seguir.",
  "error.agent.changedWhileDuplicating": "El agente cambió mientras se duplicaba. Inténtalo de nuevo.",
  "error.agent.duplicatedAgentGone": "El agente duplicado ya no existe.",
  "error.agent.stateCorrupt":
    "El estado del agente está dañado o pertenece a una versión más reciente de Atelier; no se sobrescribirá.",
  "error.agent.oldRoleField":
    "Los perfiles de agente guardados usan el antiguo campo role; actualiza los datos antes de iniciar Atelier.",
  "error.agent.duplicateIds":
    "El estado del agente contiene identificadores de agente duplicados; no se sobrescribirá.",
  "error.agent.copyNameFailed": "Atelier no pudo crear un nombre único para la copia del agente.",
  "error.agent.endpointRemoved": "Se eliminó el endpoint que usaba este agente. Elige otro modelo para él.",
  "error.agent.turnStalled":
    "{provider} dejó de responder, así que Atelier terminó este turno. Envía el mensaje de nuevo o elige otro modelo.",
  "error.agent.selectedGone": "El agente seleccionado ya no existe.",
  "error.agent.profileEndpointsChanged":
    "Los endpoints personalizados cambiaron durante la generación. Inténtalo de nuevo.",
  "error.agent.profileInvalid": "El proveedor devolvió un perfil no válido. Prueba a modificar tus instrucciones.",
  "error.agent.profileSectionUnavailable":
    "La sección generada no está disponible. Inténtalo de nuevo o elige una sección manualmente.",
  "error.agent.profileTimedOut": "Se agotó el tiempo de generación del perfil. Inténtalo de nuevo.",
  "error.agent.profileDisconnected": "El proveedor se desconectó durante la generación del perfil.",
  "error.agent.profileToolUse": "El proveedor intentó usar una herramienta. Prueba a modificar tus instrucciones.",
  "error.agent.profileFailed": "El proveedor no pudo generar un perfil. Inténtalo de nuevo.",
  "error.agent.profileTooLarge": "El perfil generado es demasiado grande. Prueba con instrucciones más cortas.",
  "error.agent.profileNotStarted": "El proveedor no pudo iniciar la generación del perfil.",
  "error.agent.deletionBusy": "La eliminación del agente ya está en curso.",
  "error.agent.stopBeforeDelete": "Detén el agente y cancela sus mensajes en cola antes de eliminarlo.",
  "error.agent.deleteIncomplete": "No se pudieron eliminar todos los datos del agente. Intenta eliminarlo de nuevo.",
  "error.agent.duplicationBusy": "Este agente ya se está duplicando.",
  "error.agent.waitBeforeDuplicate": "Espera a que el agente termine y vacía su cola antes de duplicarlo.",
  "error.agent.saveOtherAgent": "Este guardado pertenece a otro agente.",
  "error.agent.savedGone": "El agente guardado ya no existe.",
  "error.agent.storedProfileUnreadable":
    "Un perfil de agente guardado tiene un valor «{field}» ilegible; actualiza los datos antes de iniciar Atelier.",
  "error.agent.storedProfileUnreadableId":
    "El perfil de agente guardado {id} tiene un valor «{field}» ilegible; actualiza los datos antes de iniciar Atelier.",
  "error.agent.queueEditRejected": "Edición de la cola rechazada: {reason}",
  "error.agent.computerUseLocalOnly": "El uso del equipo solo se puede cambiar en el equipo que ejecuta el agente.",
  "error.agent.automationLocalOnly": "Los scripts locales solo se pueden permitir en el equipo que ejecuta el agente.",
  "error.agent.newChatLocalOnly": "Solo el equipo que ejecuta el agente puede permitirle iniciar chats nuevos.",
  "error.agent.quickAcknowledgementLocalOnly": "Solo el equipo que ejecuta el agente puede cambiar este ajuste.",
  "error.agent.sideQuestionBusy": "Hay demasiadas preguntas aparte en curso. Inténtalo de nuevo en breve.",
  "error.agent.sideQuestionFailed": "El agente no pudo responder la pregunta aparte. Inténtalo de nuevo.",
  "error.agent.busyMessageModeLocalOnly":
    "El comportamiento de los mensajes mientras trabaja el agente solo se puede configurar en el equipo que lo ejecuta.",
  "error.agent.backupModelsLocalOnly":
    "Los modelos de respaldo solo se pueden configurar en el equipo que ejecuta el agente.",
  "error.agent.taskLimitLocalOnly": "El límite de tareas solo se puede configurar en el equipo que ejecuta el agente.",
  "error.agent.localScriptsOff": "Este agente no permite scripts locales.",
  "error.agent.localScriptsRateLimited":
    "Los scripts locales enviaron {limit} solicitudes de mensajes o rutinas a este agente en la última hora. Inténtalo más tarde.",
  "error.agent.automationOff": "Este agente no permite que los scripts locales ejecuten sus rutinas.",
  "error.agent.automationPayloadTooLong": "El contenido supera los {limit} caracteres.",
  "error.agent.automationRateLimited":
    "Los scripts locales ejecutaron las rutinas de este agente {limit} veces en la última hora. Inténtalo más tarde.",
  "error.agent.workspaceOnlyMacOnly":
    "Con este proveedor, «Solo espacio de trabajo» únicamente está disponible en macOS. Elige Acceso completo en los ajustes del agente.",
  "error.agent.jailUnavailable":
    "Este agente no puede arrancar: el servidor no puede mantenerlo separado de forma segura de tus otros agentes y tus datos. Tus datos no corren peligro. Pide a quien administra tu servidor que lo solucione.",
  "error.agent.lowMemory":
    "Este servidor tiene poca memoria disponible. Tu mensaje espera en la cola y se iniciará cuando se libere memoria. Un plan superior proporciona más memoria al servidor.",
  "error.agent.lowMemoryServer":
    "Este servidor tiene poca memoria disponible. Tu mensaje espera en la cola y se iniciará cuando se libere memoria.",
  "error.agent.workspaceOnlyToolMissing":
    "Solo espacio de trabajo requiere {tool}, que Atelier no encontró. Instálalo o elige Acceso completo en los ajustes del agente.",
  "error.agent.screenCaptureOff":
    "La captura de pantalla está desactivada para este agente. El usuario puede activar el uso del equipo en los ajustes del agente.",
  "error.agent.screenCaptureUnavailable": "La captura de pantalla no está disponible en este equipo.",
  "error.agent.screenCaptureShared":
    "La captura de pantalla no funciona en una conversación de Slack, Discord o Telegram, porque otras personas reciben sus archivos.",
  "error.agent.screenCaptureDeclined": "El usuario no permitió esta captura de pantalla. No se capturó nada.",
  "error.agent.mcpServerDeclined": "El usuario no permitió este cambio del servidor MCP. No cambió nada.",
  "error.agent.mcpServerNotSaved": "El servidor MCP no respondió, así que no se guardó. {error}",
  "error.agent.mcpServerKeysMove":
    "El servidor MCP {name} guarda claves para su servidor actual. Pídele al usuario que cambie su dirección, comando, argumentos o transporte en Ajustes del servidor, MCP.",
  "error.agent.mcpServerUnknown":
    "No hay ningún servidor MCP llamado {name}. Llama a list_mcp_servers para ver los nombres.",
  "error.agent.screenCaptureWindowMissing":
    "Esa ventana no está abierta ahora. Llama a list_capture_sources para obtener los ID de ventana actuales.",
  "error.agent.screenCaptureDisplayMissing":
    "Esa pantalla no está conectada ahora. Llama a list_capture_sources para obtener los ID de pantalla actuales.",
  "error.agent.screenCaptureRegionOutside":
    "La región no está dentro de una sola pantalla. Usa puntos del escritorio dentro de los límites de una pantalla de list_capture_sources.",
  "error.agent.screenCapturePermissionMissing":
    "Atelier no tiene el permiso de grabación de pantalla. Pide al usuario que abra Ajustes del Sistema > Privacidad y seguridad > Grabación de pantalla y audio del sistema, active Atelier y después cierre Atelier y vuelva a abrirlo.",
  "error.agent.screenCaptureEmptyWindows":
    "Windows devolvió una imagen vacía. Pide al usuario que desbloquee el equipo y cierre el contenido protegido. Una directiva de la organización también puede impedir la captura de pantalla.",
  "error.agent.screenCaptureFailed": "La captura de pantalla falló. Inténtalo de nuevo.",
  "error.agent.compactionLoopStopped":
    "{provider} compactó el contexto una y otra vez, y cada vez quedó demasiado lleno para continuar, así que Atelier detuvo este turno. Desactiva los servidores MCP o el uso del computador que este agente no necesita y luego envía un mensaje. Si tú o el agente cambiasteis cuándo compacta {provider}, deshaz ese cambio.",
  "error.agent.compactionConnectionLost":
    "La conexión se detuvo mientras el agente compactaba su contexto, así que la tarea se detuvo. Comprueba tu conexión a internet y envía un mensaje para continuar.",
  "error.agent.untrustedProvider":
    "Un agente con acceso restringido solo funciona con Claude o Codex. Elige uno de ellos en sus ajustes.",
  "error.agent.untrustedNeedsJail":
    "Un agente con acceso restringido solo funciona en un servidor que aísla a sus agentes.",
  "error.agent.mediaAllowanceOwnerOnly":
    "Solo el propietario puede dejar que un agente cree imágenes, vídeo y audio sin preguntar.",
  "error.agent.untrustedOwnerOnly": "Solo el propietario puede cambiar la confianza de un agente y lo que puede hacer.",
  "error.agent.untrustedApprover":
    "Un agente que aprueba por un agente restringido también debe tener acceso restringido.",
  "error.agent.untrustedApproverInUse":
    "Este agente aprueba por un agente restringido. Quítalo antes de los aprobadores de ese agente.",
  "error.agent.terminalNoAgent": "La carpeta de este agente no está en este equipo.",
  "error.agent.terminalFailed": "No se pudo iniciar la terminal.",
} as const satisfies PartialTranslation<typeof source>;
