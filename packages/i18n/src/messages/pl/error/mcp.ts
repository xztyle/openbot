import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/mcp";

export const messages = {
  "error.mcp.redirectByName": "Ten adres nie jest osiągalny po nazwie.",
  "error.mcp.redirectGetOnly": "Ten adres odpowiada tylko na GET.",
  "error.mcp.redirectNotSignIn": "Ten adres nie jest częścią logowania.",
  "error.mcp.redirectRefused": "Logowanie zostało odrzucone. Wróć do Atelier i spróbuj ponownie.",
  "error.mcp.redirectNoSignIn": "Żadne logowanie nie czeka na ten adres. Mogło się już zakończyć.",
  "error.mcp.redirectSignedIn": "Atelier jest zalogowany. Możesz zamknąć to okno.",
  "error.mcp.signInFileUnreadable": "Nie można odczytać pliku logowania MCP.",
  "error.mcp.signInFileTooLarge": "Plik logowania MCP jest za duży.",
  "error.mcp.unsupported": "Ten serwer nie obsługuje serwerów MCP.",
  "error.mcp.signInOnHost": "Logowanie do serwera MCP działa tylko w Atelier na komputerze hosta.",
  "error.mcp.signInAppUnsupported": "Ten serwer nie obsługuje aplikacji logowania. Zaktualizuj Atelier na hoście.",
  "error.mcp.redirectRelayed": "Atelier wysłał logowanie do serwera. Możesz zamknąć to okno.",
  "error.mcp.relayEnded": "To logowanie się zakończyło. Rozpocznij je ponownie.",
  "error.mcp.relayNoState":
    "Strona logowania serwera nie chroni swojego adresu powrotu, więc Atelier nie otworzy jej na tym komputerze.",
  "error.mcp.relayAddressInvalid": "To nie jest adres z końca tego logowania. Skopiuj pełny adres z przeglądarki.",
  "error.mcp.redirectNotWaiting":
    "Atelier na tym komputerze nie czeka na to logowanie. Jeśli rozpoczęto je w aplikacji webowej Atelier, w aplikacji na telefon lub na innym komputerze, skopiuj pełny adres tej strony z paska adresu i wklej go tam w oknie logowania. Jeśli rozpoczęto je na tym komputerze, wróć do Atelier i rozpocznij logowanie ponownie.",
  "error.mcp.redirectNotSaved": "Logowanie nie zostało zakończone. Wróć do Atelier, aby zobaczyć powód.",
} as const satisfies PartialTranslation<typeof source>;
