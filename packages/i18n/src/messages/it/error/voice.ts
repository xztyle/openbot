import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/voice";

export const messages = {
  "error.voice.downloadFailed": "Impossibile scaricare il modello vocale. Riprova.",
  "error.voice.downloadStopped": "Il download del modello vocale è stato interrotto.",
  "error.voice.removeBusy": "Attendi la fine della trascrizione vocale, poi rimuovi il modello.",
  "error.voice.removeFailed": "Impossibile rimuovere il modello vocale. Riprova.",
  "error.voice.runtimeUnavailable": "La trascrizione vocale locale non è disponibile su questa piattaforma.",
  "error.voice.busy": "Una trascrizione vocale è già in corso.",
  "error.voice.modelUnavailable": "Il modello vocale non è disponibile.",
  "error.voice.transcriptionTimedOut": "La trascrizione vocale è scaduta.",
  "error.voice.prepareRequired":
    "La trascrizione vocale locale non è disponibile. Esegui `bun run voice:prepare` e riavvia Atelier.",
  "error.voice.transcriptionFailed": "Atelier non è riuscito a trascrivere questa registrazione.",
  "error.voice.cloud.keyRequired": "Aggiungi la tua chiave API di ElevenLabs in Impostazioni → Voce.",
  "error.voice.cloud.keyRejected":
    "ElevenLabs non ha accettato la chiave API. Controlla la chiave in Impostazioni → Voce.",
  "error.voice.cloud.quotaExceeded": "La tua quota di ElevenLabs è esaurita.",
  "error.voice.cloud.rateLimited": "ElevenLabs è occupato. Riprova tra poco.",
  "error.voice.cloud.termsRequired": "Accetta i termini di ElevenLabs nel tuo account ElevenLabs, poi riprova.",
  "error.voice.cloud.streamEnded": "Lo stream della dettatura è terminato. Registra di nuovo.",
  "error.voice.cloud.tooLong": "La registrazione è troppo lunga.",
  "error.voice.cloud.keySaveFailed": "Impossibile salvare la chiave API di ElevenLabs.",
  "error.voice.speech.runtimeUnavailable": "La sintesi vocale locale non è disponibile su questa piattaforma.",
  "error.voice.speech.modelRequired": "Scarica il modello di sintesi vocale in Impostazioni → Voce.",
  "error.voice.speech.timedOut": "La lettura ad alta voce della risposta è scaduta.",
  "error.voice.speech.failed": "Atelier non è riuscito a leggere la risposta ad alta voce.",
  "error.voice.recordingNotKept": "Atelier non è riuscito a conservare la registrazione vocale.",
  "error.voice.videoModelMissing":
    "Nessun modello di riconoscimento vocale per le registrazioni è configurato in Impostazioni → Voce.",
  "error.voice.videoModelMissingServer":
    "Su questo server non è configurato nessun modello di riconoscimento vocale. Un proprietario o un amministratore può configurare un modello nelle impostazioni del server, in Riconoscimento vocale.",
  "error.voice.speech.providerFailed": "{provider} non ha inviato l’audio. Riprova.",
  "error.voice.speech.providerRefused": "{provider} ha rifiutato di creare l’audio: {reason}",
  "error.voice.speech.providerUnreachable": "Impossibile connettersi a {provider}. Controlla la connessione.",
  "error.voice.live.timedOut": "La voce dal vivo di Codex non si è avviata in tempo. Riprova.",
  "error.voice.live.failed": "La voce dal vivo si è interrotta: {reason}",
  "error.voice.live.disconnected": "La voce dal vivo si è disconnessa.",
  "error.voice.live.connectionLost":
    "La voce dal vivo ha perso la connessione. Riattiva il microfono per avviarla di nuovo.",
  "error.voice.live.startFailed":
    "Non è stato possibile avviare la voce dal vivo. Riprova più tardi, oppure disattiva la voce dal vivo in Impostazioni per parlare a voce. Motivo: {reason}",
  "error.voice.live.hostFailed":
    "Il server non è riuscito ad avviare la voce dal vivo. Se usa una versione precedente di Atelier, chiedi al proprietario di aggiornare Atelier su quel computer, poi riprova. Oppure disattiva la voce dal vivo in Impostazioni per parlare a voce.",
  "error.voice.live.signIn": "Accedi a Codex con il tuo account ChatGPT per usare la voce dal vivo.",
  "error.voice.live.chooseAccount":
    "Questo account ChatGPT non può usare la voce dal vivo. In Impostazioni → Voce, scegli un account il cui piano include la voce.",
  "error.voice.live.unavailable":
    "OpenAI non è riuscita ad avviare la voce dal vivo. Il problema è di OpenAI. Riprova più tardi.",
  "error.voice.live.refused":
    "OpenAI ha rifiutato di avviare la voce dal vivo. Riprova più tardi, oppure disattiva la voce dal vivo in Impostazioni per parlare a voce.",
  "error.voice.live.off": "La voce dal vivo di Codex è disattivata. Attivala in Impostazioni → Voce.",
  "error.voice.server.routeOff": "Il server vocale non è configurato per questo. Controlla Impostazioni → Voce.",
  "error.voice.server.keyRefused": "{host} ha rifiutato la chiave API.",
  "error.voice.server.invalidAnswer": "{host} non ha inviato una risposta compatibile con OpenAI.",
  "error.voice.server.invalidAudio":
    "{host} ha inviato un audio che Atelier non può riprodurre. Usa un server che invii WAV.",
  "error.voice.server.tooLarge": "La risposta da {host} è troppo grande.",
  "error.voice.server.modelUnsupported":
    "{host} non può trascrivere con {model}. In Impostazioni → Voce, scegli un altro modello di dettatura per il server vocale.",
  "error.voice.host.preparing":
    "Il server sta scaricando il modello di riconoscimento vocale. Riprova tra qualche minuto.",
  "error.voice.host.notSetUp":
    "Il riconoscimento vocale non è configurato su questo server. Chiedi al proprietario di configurarlo in Impostazioni → Voce.",
  "error.voice.host.invalidRecording": "La registrazione non è valida. Registra di nuovo.",
  "error.voice.host.tooLong": "La registrazione è troppo lunga. Parla per 2 minuti o meno.",
} as const satisfies PartialTranslation<typeof source>;
