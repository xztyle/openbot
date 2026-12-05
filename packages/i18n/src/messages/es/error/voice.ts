import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/voice";

export const messages = {
  "error.voice.downloadFailed": "No se pudo descargar el modelo de voz. Inténtalo de nuevo.",
  "error.voice.downloadStopped": "Se detuvo la descarga del modelo de voz.",
  "error.voice.removeBusy": "Espera a que termine la transcripción de voz y luego quita el modelo.",
  "error.voice.removeFailed": "No se pudo quitar el modelo de voz. Inténtalo de nuevo.",
  "error.voice.runtimeUnavailable": "La transcripción de voz local no está disponible en esta plataforma.",
  "error.voice.busy": "Ya hay una transcripción de voz en curso.",
  "error.voice.modelUnavailable": "El modelo de voz no está disponible.",
  "error.voice.transcriptionTimedOut": "Se agotó el tiempo de la transcripción de voz.",
  "error.voice.prepareRequired":
    "La transcripción de voz local no está disponible. Ejecuta `bun run voice:prepare` y reinicia Atelier.",
  "error.voice.transcriptionFailed": "Atelier no pudo transcribir esta grabación.",
  "error.voice.cloud.keyRequired": "Agrega tu clave de API de ElevenLabs en Ajustes → Voz.",
  "error.voice.cloud.keyRejected": "ElevenLabs no aceptó la clave de API. Revisa la clave en Ajustes → Voz.",
  "error.voice.cloud.quotaExceeded": "Tu cuota de ElevenLabs se ha agotado.",
  "error.voice.cloud.rateLimited": "ElevenLabs está ocupado. Inténtalo de nuevo en un momento.",
  "error.voice.cloud.termsRequired":
    "Acepta los términos de ElevenLabs en tu cuenta de ElevenLabs y vuelve a intentarlo.",
  "error.voice.cloud.streamEnded": "La transmisión del dictado terminó. Graba de nuevo.",
  "error.voice.cloud.tooLong": "La grabación es demasiado larga.",
  "error.voice.cloud.keySaveFailed": "No se pudo guardar la clave de API de ElevenLabs.",
  "error.voice.speech.runtimeUnavailable": "La voz local no está disponible en esta plataforma.",
  "error.voice.speech.modelRequired": "Descarga el modelo de voz en Ajustes → Voz.",
  "error.voice.speech.timedOut": "Se agotó el tiempo al leer la respuesta en voz alta.",
  "error.voice.speech.failed": "Atelier no pudo leer la respuesta en voz alta.",
  "error.voice.recordingNotKept": "Atelier no pudo guardar la grabación de voz.",
  "error.voice.videoModelMissing":
    "No hay ningún modelo de reconocimiento de voz para grabaciones configurado en Ajustes → Voz.",
  "error.voice.videoModelMissingServer":
    "No hay ningún modelo de reconocimiento de voz configurado en este servidor. Un propietario o un administrador puede configurar un modelo en los ajustes del servidor, en Reconocimiento de voz.",
  "error.voice.speech.providerFailed": "{provider} no envió el audio. Inténtalo de nuevo.",
  "error.voice.speech.providerRefused": "{provider} se negó a crear el audio: {reason}",
  "error.voice.speech.providerUnreachable": "No se pudo conectar con {provider}. Revisa la conexión.",
  "error.voice.live.timedOut": "La voz en directo de Codex no se inició a tiempo. Inténtalo de nuevo.",
  "error.voice.live.failed": "La voz en directo se detuvo: {reason}",
  "error.voice.live.disconnected": "La voz en directo se desconectó.",
  "error.voice.live.connectionLost":
    "La voz en directo perdió la conexión. Activa el micrófono para iniciarla de nuevo.",
  "error.voice.live.startFailed":
    "La voz en directo no pudo iniciarse. Inténtalo de nuevo más tarde o desactiva la voz en directo en Ajustes para hablar por voz. Motivo: {reason}",
  "error.voice.live.hostFailed":
    "El servidor no pudo iniciar la voz en directo. Si usa una versión antigua de Atelier, pide a su propietario que actualice Atelier en ese ordenador y vuelve a intentarlo. O desactiva la voz en directo en Ajustes para hablar por voz.",
  "error.voice.live.signIn": "Inicia sesión en Codex con tu cuenta de ChatGPT para usar la voz en directo.",
  "error.voice.live.chooseAccount":
    "Esta cuenta de ChatGPT no puede usar la voz en directo. En Ajustes → Voz, elige una cuenta cuyo plan incluya voz.",
  "error.voice.live.unavailable":
    "OpenAI no pudo iniciar la voz en directo. El problema es de OpenAI. Inténtalo de nuevo más tarde.",
  "error.voice.live.refused":
    "OpenAI rechazó iniciar la voz en directo. Inténtalo de nuevo más tarde o desactiva la voz en directo en Ajustes para hablar por voz.",
  "error.voice.live.off": "La voz en directo de Codex está desactivada. Actívala en Ajustes → Voz.",
  "error.voice.server.routeOff": "El servidor de voz no está configurado para esto. Revisa Ajustes → Voz.",
  "error.voice.server.keyRefused": "{host} rechazó la clave de API.",
  "error.voice.server.invalidAnswer": "{host} no envió una respuesta compatible con OpenAI.",
  "error.voice.server.invalidAudio":
    "{host} envió un audio que Atelier no puede reproducir. Usa un servidor que envíe WAV.",
  "error.voice.server.tooLarge": "La respuesta de {host} es demasiado grande.",
  "error.voice.server.modelUnsupported":
    "{host} no puede transcribir con {model}. En Ajustes → Voz, elige otro modelo de dictado para el servidor de voz.",
  "error.voice.host.preparing":
    "El servidor está descargando su modelo de reconocimiento de voz. Inténtalo de nuevo en unos minutos.",
  "error.voice.host.notSetUp":
    "El reconocimiento de voz no está configurado en este servidor. Pídele a su propietario que lo configure en Ajustes → Voz.",
  "error.voice.host.invalidRecording": "La grabación no es válida. Graba de nuevo.",
  "error.voice.host.tooLong": "La grabación es demasiado larga. Habla durante 2 minutos o menos.",
} as const satisfies PartialTranslation<typeof source>;
