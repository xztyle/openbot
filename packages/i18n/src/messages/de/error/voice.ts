import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/voice";

export const messages = {
  "error.voice.downloadFailed": "Das Sprachmodell konnte nicht heruntergeladen werden. Versuche es erneut.",
  "error.voice.downloadStopped": "Der Download des Sprachmodells wurde gestoppt.",
  "error.voice.removeBusy": "Warte, bis die Sprachtranskription endet, und entferne das Modell dann.",
  "error.voice.removeFailed": "Das Sprachmodell konnte nicht entfernt werden. Versuche es erneut.",
  "error.voice.runtimeUnavailable": "Lokale Sprachtranskription ist auf dieser Plattform nicht verfügbar.",
  "error.voice.busy": "Eine Sprachtranskription läuft bereits.",
  "error.voice.modelUnavailable": "Das Sprachmodell ist nicht verfügbar.",
  "error.voice.transcriptionTimedOut": "Die Zeit für die Sprachtranskription ist abgelaufen.",
  "error.voice.prepareRequired":
    "Lokale Sprachtranskription ist nicht verfügbar. Führe `bun run voice:prepare` aus und starte Atelier neu.",
  "error.voice.transcriptionFailed": "Atelier konnte diese Aufnahme nicht transkribieren.",
  "error.voice.cloud.keyRequired": "Füge deinen ElevenLabs-API-Schlüssel unter Einstellungen → Diktat hinzu.",
  "error.voice.cloud.keyRejected":
    "ElevenLabs hat den API-Schlüssel nicht akzeptiert. Prüfe den Schlüssel unter Einstellungen → Diktat.",
  "error.voice.cloud.quotaExceeded": "Dein ElevenLabs-Kontingent ist aufgebraucht.",
  "error.voice.cloud.rateLimited": "ElevenLabs ist ausgelastet. Versuche es gleich noch einmal.",
  "error.voice.cloud.termsRequired":
    "Akzeptiere die Bedingungen von ElevenLabs in deinem ElevenLabs-Konto und versuche es dann erneut.",
  "error.voice.cloud.streamEnded": "Die Diktat-Übertragung wurde beendet. Nimm erneut auf.",
  "error.voice.cloud.tooLong": "Die Aufnahme ist zu lang.",
  "error.voice.cloud.keySaveFailed": "Der ElevenLabs-API-Schlüssel konnte nicht gespeichert werden.",
  "error.voice.speech.runtimeUnavailable": "Lokale Sprachausgabe ist auf dieser Plattform nicht verfügbar.",
  "error.voice.speech.modelRequired": "Lade das Sprachausgabemodell unter Einstellungen → Diktat herunter.",
  "error.voice.speech.timedOut": "Das Vorlesen der Antwort hat zu lange gedauert.",
  "error.voice.speech.failed": "Atelier konnte die Antwort nicht vorlesen.",
  "error.voice.recordingNotKept": "Atelier konnte die Sprachaufnahme nicht speichern.",
  "error.voice.videoModelMissing":
    "Unter Einstellungen → Diktat ist kein Spracherkennungsmodell für Aufnahmen eingerichtet.",
  "error.voice.videoModelMissingServer":
    "Auf diesem Server ist kein Spracherkennungsmodell eingerichtet. Ein Owner oder Admin kann in den Servereinstellungen unter Spracherkennung ein Modell einrichten.",
  "error.voice.speech.providerFailed": "{provider} hat kein Audio gesendet. Versuche es erneut.",
  "error.voice.speech.providerRefused": "{provider} hat die Audioausgabe abgelehnt: {reason}",
  "error.voice.speech.providerUnreachable": "Verbindung zu {provider} fehlgeschlagen. Prüfe die Verbindung.",
  "error.voice.live.timedOut": "Codex-Live-Sprache ist nicht rechtzeitig gestartet. Versuche es erneut.",
  "error.voice.live.failed": "Live-Sprache wurde beendet: {reason}",
  "error.voice.live.disconnected": "Live-Sprache wurde getrennt.",
  "error.voice.live.connectionLost":
    "Live-Sprache hat die Verbindung verloren. Hebe die Stummschaltung des Mikrofons auf, um sie neu zu starten.",
  "error.voice.live.startFailed":
    "Live-Sprache konnte nicht starten. Versuche es später erneut, oder schalte die Live-Sprache in den Einstellungen aus, um per Sprache zu sprechen. Grund: {reason}",
  "error.voice.live.hostFailed":
    "Der Server konnte Live-Sprache nicht starten. Wenn er eine ältere Atelier-Version nutzt, bitte den Eigentümer, Atelier auf diesem Computer zu aktualisieren, und versuche es dann noch einmal. Oder schalte die Live-Sprache in den Einstellungen aus, um per Sprache zu sprechen.",
  "error.voice.live.signIn": "Melde dich mit deinem ChatGPT-Konto bei Codex an, um Live-Sprache zu nutzen.",
  "error.voice.live.chooseAccount":
    "Dieses ChatGPT-Konto kann Live-Sprache nicht nutzen. Wähle in Einstellungen → Sprache ein Konto, dessen Abo Sprache enthält.",
  "error.voice.live.unavailable":
    "OpenAI konnte die Live-Sprache nicht starten. Das Problem liegt bei OpenAI. Versuche es später erneut.",
  "error.voice.live.refused":
    "OpenAI hat den Start der Live-Sprache abgelehnt. Versuche es später erneut, oder schalte die Live-Sprache in den Einstellungen aus, um per Sprache zu sprechen.",
  "error.voice.live.off": "Codex-Live-Sprache ist aus. Schalte sie unter Einstellungen → Diktat ein.",
  "error.voice.server.routeOff": "Der Sprachserver ist dafür nicht eingerichtet. Prüfe Einstellungen → Sprache.",
  "error.voice.server.keyRefused": "{host} hat den API-Schlüssel abgelehnt.",
  "error.voice.server.invalidAnswer": "{host} hat keine OpenAI-kompatible Antwort gesendet.",
  "error.voice.server.invalidAudio":
    "{host} hat Audio gesendet, das Atelier nicht abspielen kann. Verwende einen Server, der WAV sendet.",
  "error.voice.server.tooLarge": "Die Antwort von {host} ist zu groß.",
  "error.voice.server.modelUnsupported":
    "{host} kann mit {model} nicht transkribieren. Wähle in den Einstellungen ein anderes Diktatmodell für den Sprachserver.",
  "error.voice.host.preparing":
    "Der Server lädt sein Spracherkennungsmodell herunter. Versuche es in ein paar Minuten erneut.",
  "error.voice.host.notSetUp":
    "Die Spracherkennung ist auf diesem Server nicht eingerichtet. Bitte den Eigentümer, sie unter Einstellungen → Sprache einzurichten.",
  "error.voice.host.invalidRecording": "Die Aufnahme ist ungültig. Nimm erneut auf.",
  "error.voice.host.tooLong": "Die Aufnahme ist zu lang. Sprich höchstens 2 Minuten.",
} as const satisfies PartialTranslation<typeof source>;
