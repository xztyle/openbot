import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/status/agent";

export const messages = {
  "status.agent.claudeWriteOutside":
    "Zapis {path} poza obszarem roboczym agenta, folderem współdzielonym i folderami tymczasowymi.",
  "status.agent.contextCleared": "Kontekst wyczyszczony. Tutaj zaczyna się nowy czat.",
  "status.agent.modelSwitchedForLimit": "Osiągnięto limit użycia. Przełączono na {model}.",
  "status.agent.modelReturnedAfterLimit": "Limit użycia już nie obowiązuje. Przełączono z powrotem na {model}.",
  "status.agent.modelSwitchedForError": "Błąd dostawcy. Przełączono na {model}.",
  "status.agent.modelReturnedAfterError": "Po błędzie dostawcy przełączono z powrotem na {model}.",
  "status.agent.marketplaceSuggested": "Zaproponowano aplikację z Marketplace: {app}.",
  "status.agent.channelMemberAdded": "Agent {agent} dodał {member} do kanału. Prośba od: {person}.",
  "status.agent.channelMemberRemoved": "Agent {agent} usunął {member} z kanału. Prośba od: {person}.",
  "status.agent.channelInstructionsChanged": "Agent {agent} zmienił instrukcje kanału. Prośba od: {person}.",
  "status.agent.channelRoutineCreated": "Agent {agent} utworzył rutynę {routine}. Prośba od: {person}.",
  "status.agent.channelRoutineUpdated": "Agent {agent} zmienił rutynę {routine}. Prośba od: {person}.",
  "status.agent.channelRoutineDeleted": "Agent {agent} usunął rutynę {routine}. Prośba od: {person}.",
  "status.agent.screenCaptureScreen": "Przechwyć główny ekran i wyślij obraz do modelu agenta.",
  "status.agent.screenCaptureChannel":
    "Obraz pojawi się na kanale {channel} i każdy członek tego serwera, który czyta kanał, może go zobaczyć.",
  "status.agent.screenCaptureDisplay": "Przechwyć wyświetlacz {name} i wyślij obraz do modelu agenta.",
  "status.agent.screenCaptureWindow": "Przechwyć okno {name} i wyślij obraz do modelu agenta.",
  "status.agent.screenCaptureRegion":
    "Przechwyć obszar ekranu w punkcie {x}, {y} o rozmiarze {width} × {height} punktów i wyślij obraz do modelu agenta.",
  "status.agent.screenCaptureProgress": "Prośba o przechwycenie ekranu…",
  "status.agent.screenCaptureReviewing": "Sprawdzanie przechwyconego ekranu…",
  "status.agent.memoriesSearching": "Przeszukiwanie wspomnień…",
  "status.agent.memoriesSearched": {
    one: "Przeszukano wspomnienia, znalezione: {count}",
    few: "Przeszukano wspomnienia, znalezione: {count}",
    many: "Przeszukano wspomnienia, znalezione: {count}",
    other: "Przeszukano wspomnienia, znalezione: {count}",
  },
  "status.agent.memoriesUpdating": "Aktualizowanie wspomnień…",
  "status.agent.skillUsing": "Używanie umiejętności {name}…",
  "status.agent.skillReading": "Czytanie umiejętności…",
  "status.agent.memoryChanges": "Wspomnienia: zapisane {saved}, zaktualizowane {updated}, zapomniane {forgotten}.",
  "status.agent.moneyApprovalExpires": "Wygasa po {hours} h bez odpowiedzi, a działanie się nie wykona.",
  "status.agent.trustAskAfterUntrusted":
    "{agent} przeczytał w tej turze treść z zewnątrz (stronę, e-mail lub webhook), a kontrola bezpieczeństwa nie mogła zatwierdzić tej płatności. Ty decydujesz.",
  "status.agent.mailFirstRecipient":
    "Pierwszy e-mail do {address}. Zatwierdź, aby go wysłać; kolejne do tej osoby nie wymagają zgody.",
  "status.agent.mailOwnerApprovesEverySend":
    "{from} chce wysłać ten e-mail do {address}. Każdy e-mail z tego adresu czeka na Twoją zgodę: bez niej nic nie wychodzi.",
  "status.agent.nextStepContinues": "Agent zatrzymał się przed następnym krokiem. Kontynuuje ({current} z {limit}).",
  "status.agent.planContinues": "Plan ma otwarte kroki. Agent kontynuuje ({current} z {limit}).",
  "status.agent.planStopped": "Agent zatrzymał się z otwartymi krokami w planie. Wyślij wiadomość, aby kontynuować.",
  "status.agent.continuationLimitReached":
    "Agent zatrzymał się przed ukończeniem prośby. Nie może ponownie kontynuować sam. Wyślij wiadomość, aby kontynuować.",
  "status.agent.compactionContinues": "Połączenie przerwało się, gdy agent kompaktował kontekst. Agent kontynuuje.",
  "status.agent.providerExitContinues": "Agent zatrzymał się, zanim skończył odpowiedź. Agent kontynuuje.",
  "status.agent.dashboardUpdating": "Aktualizowanie Pulpitu…",
} as const satisfies PartialTranslation<typeof source>;
