import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/mcp";

export const messages = {
  "error.mcp.redirectByName": "Diese Adresse ist nicht über ihren Namen erreichbar.",
  "error.mcp.redirectGetOnly": "Diese Adresse beantwortet nur GET.",
  "error.mcp.redirectNotSignIn": "Diese Adresse gehört nicht zu einer Anmeldung.",
  "error.mcp.redirectRefused": "Die Anmeldung wurde abgelehnt. Kehre zu Atelier zurück und versuche es erneut.",
  "error.mcp.redirectNoSignIn": "Keine Anmeldung wartet darauf. Sie wurde möglicherweise bereits beendet.",
  "error.mcp.redirectSignedIn": "Atelier ist angemeldet. Du kannst dieses Fenster schließen.",
  "error.mcp.signInFileUnreadable": "Die MCP-Anmeldedatei ist nicht lesbar.",
  "error.mcp.signInFileTooLarge": "Die MCP-Anmeldedatei ist zu groß.",
  "error.mcp.unsupported": "Dieser Server unterstützt keine MCP-Server.",
  "error.mcp.signInOnHost": "Die Anmeldung bei einem MCP-Server funktioniert nur in Atelier auf dem Host-Computer.",
  "error.mcp.signInAppUnsupported": "Dieser Server unterstützt keine Anmelde-Apps. Aktualisiere Atelier auf dem Host.",
  "error.mcp.redirectRelayed": "Atelier hat die Anmeldung an den Server gesendet. Du kannst dieses Fenster schließen.",
  "error.mcp.relayEnded": "Diese Anmeldung ist beendet. Starte sie erneut.",
  "error.mcp.relayNoState":
    "Die Anmeldeseite des Servers schützt ihre Rückkehradresse nicht, darum öffnet Atelier sie nicht auf diesem Computer.",
  "error.mcp.relayAddressInvalid":
    "Das ist nicht die Adresse am Ende dieser Anmeldung. Kopiere die vollständige Adresse aus dem Browser.",
  "error.mcp.redirectNotWaiting":
    "Atelier auf diesem Computer wartet nicht auf diese Anmeldung. Wenn du sie in der Atelier-Web-App, in der Handy-App oder auf einem anderen Computer gestartet hast, kopiere die vollständige Adresse dieser Seite aus der Adressleiste und füge sie dort im Anmeldefenster ein. Wenn du sie auf diesem Computer gestartet hast, geh zurück zu Atelier und starte die Anmeldung erneut.",
  "error.mcp.redirectNotSaved":
    "Die Anmeldung wurde nicht abgeschlossen. Gehe zurück zu Atelier, um den Grund zu sehen.",
} as const satisfies PartialTranslation<typeof source>;
