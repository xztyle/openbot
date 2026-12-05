import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/voice";

export const messages = {
  "error.voice.downloadFailed": "Nie udało się pobrać modelu głosowego. Spróbuj ponownie.",
  "error.voice.downloadStopped": "Pobieranie modelu głosowego zostało zatrzymane.",
  "error.voice.removeBusy": "Poczekaj na koniec transkrypcji głosu, a potem usuń model.",
  "error.voice.removeFailed": "Nie udało się usunąć modelu głosowego. Spróbuj ponownie.",
  "error.voice.runtimeUnavailable": "Lokalna transkrypcja głosu nie jest dostępna na tej platformie.",
  "error.voice.busy": "Transkrypcja głosu już trwa.",
  "error.voice.modelUnavailable": "Model głosowy jest niedostępny.",
  "error.voice.transcriptionTimedOut": "Przekroczono limit czasu transkrypcji głosu.",
  "error.voice.prepareRequired":
    "Lokalna transkrypcja głosu jest niedostępna. Uruchom `bun run voice:prepare` i uruchom ponownie Atelier.",
  "error.voice.transcriptionFailed": "Nie udało się przetranskrybować tego nagrania.",
  "error.voice.cloud.keyRequired": "Dodaj klucz API ElevenLabs w sekcji Ustawienia → Głos.",
  "error.voice.cloud.keyRejected": "ElevenLabs nie zaakceptował klucza API. Sprawdź klucz w sekcji Ustawienia → Głos.",
  "error.voice.cloud.quotaExceeded": "Limit ElevenLabs został wyczerpany.",
  "error.voice.cloud.rateLimited": "ElevenLabs jest zajęty. Spróbuj ponownie za chwilę.",
  "error.voice.cloud.termsRequired": "Zaakceptuj warunki ElevenLabs na swoim koncie ElevenLabs i spróbuj ponownie.",
  "error.voice.cloud.streamEnded": "Przesyłanie dyktowania zostało przerwane. Nagraj ponownie.",
  "error.voice.cloud.tooLong": "Nagranie jest za długie.",
  "error.voice.cloud.keySaveFailed": "Nie udało się zapisać klucza API ElevenLabs.",
  "error.voice.speech.runtimeUnavailable": "Lokalna synteza mowy nie jest dostępna na tej platformie.",
  "error.voice.speech.modelRequired": "Pobierz model syntezy mowy w Ustawienia → Głos.",
  "error.voice.speech.timedOut": "Czytanie odpowiedzi na głos trwało zbyt długo.",
  "error.voice.speech.failed": "Atelier nie mógł przeczytać odpowiedzi na głos.",
  "error.voice.recordingNotKept": "Atelier nie mógł zachować nagrania głosowego.",
  "error.voice.videoModelMissing":
    "W sekcji Ustawienia → Głos nie skonfigurowano modelu rozpoznawania mowy dla nagrań.",
  "error.voice.videoModelMissingServer":
    "Na tym serwerze nie skonfigurowano modelu rozpoznawania mowy. Właściciel lub administrator może skonfigurować model w ustawieniach serwera, w sekcji Rozpoznawanie mowy.",
  "error.voice.speech.providerFailed": "{provider} nie wysłał dźwięku. Spróbuj ponownie.",
  "error.voice.speech.providerRefused": "{provider} odmówił utworzenia dźwięku: {reason}",
  "error.voice.speech.providerUnreachable": "Nie można połączyć się z {provider}. Sprawdź połączenie.",
  "error.voice.live.timedOut": "Głos na żywo Codex nie uruchomił się na czas. Spróbuj ponownie.",
  "error.voice.live.failed": "Głos na żywo zatrzymał się: {reason}",
  "error.voice.live.disconnected": "Głos na żywo został rozłączony.",
  "error.voice.live.connectionLost":
    "Głos na żywo utracił połączenie. Wyłącz wyciszenie mikrofonu, aby uruchomić go ponownie.",
  "error.voice.live.startFailed":
    "Nie udało się uruchomić głosu na żywo. Spróbuj ponownie później albo wyłącz głos na żywo w Ustawieniach, aby rozmawiać głosem. Powód: {reason}",
  "error.voice.live.hostFailed":
    "Serwer nie mógł uruchomić głosu na żywo. Jeśli działa na starszej wersji Atelier, poproś właściciela, aby zaktualizował Atelier na tym komputerze, a potem spróbuj ponownie. Albo wyłącz głos na żywo w Ustawieniach, aby rozmawiać głosem.",
  "error.voice.live.signIn": "Zaloguj się do Codex kontem ChatGPT, aby używać głosu na żywo.",
  "error.voice.live.chooseAccount":
    "To konto ChatGPT nie może używać głosu na żywo. W Ustawienia → Głos wybierz konto, którego plan obejmuje głos.",
  "error.voice.live.unavailable":
    "OpenAI nie mogło uruchomić głosu na żywo. Problem leży po stronie OpenAI. Spróbuj ponownie później.",
  "error.voice.live.refused":
    "OpenAI odmówiło uruchomienia głosu na żywo. Spróbuj ponownie później albo wyłącz głos na żywo w Ustawieniach, aby rozmawiać głosem.",
  "error.voice.live.off": "Głos na żywo Codex jest wyłączony. Włącz go w Ustawienia → Głos.",
  "error.voice.server.routeOff": "Serwer głosowy nie jest do tego skonfigurowany. Sprawdź Ustawienia → Głos.",
  "error.voice.server.keyRefused": "{host} odrzucił klucz API.",
  "error.voice.server.invalidAnswer": "{host} nie wysłał odpowiedzi zgodnej z OpenAI.",
  "error.voice.server.invalidAudio":
    "{host} wysłał dźwięk, którego Atelier nie może odtworzyć. Użyj serwera wysyłającego WAV.",
  "error.voice.server.tooLarge": "Odpowiedź z {host} jest za duża.",
  "error.voice.server.modelUnsupported":
    "{host} nie może transkrybować za pomocą {model}. W Ustawienia → Głos wybierz inny model dyktowania dla serwera głosowego.",
  "error.voice.host.preparing": "Serwer pobiera model rozpoznawania mowy. Spróbuj ponownie za kilka minut.",
  "error.voice.host.notSetUp":
    "Rozpoznawanie mowy nie jest skonfigurowane na tym serwerze. Poproś właściciela o skonfigurowanie go w Ustawienia → Głos.",
  "error.voice.host.invalidRecording": "Nagranie jest nieprawidłowe. Nagraj ponownie.",
  "error.voice.host.tooLong": "Nagranie jest za długie. Mów przez 2 minuty lub krócej.",
} as const satisfies PartialTranslation<typeof source>;
