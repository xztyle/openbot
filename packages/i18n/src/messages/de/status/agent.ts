import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/status/agent";

export const messages = {
  "status.agent.claudeWriteOutside":
    "In {path} schreiben, außerhalb des Agentenarbeitsbereichs, des geteilten Ordners und der temporären Ordner.",
  "status.agent.contextCleared": "Kontext geleert. Hier beginnt ein neuer Chat.",
  "status.agent.modelSwitchedForLimit": "Nutzungslimit erreicht. Zu {model} gewechselt.",
  "status.agent.modelReturnedAfterLimit": "Nutzungslimit beendet. Zurück zu {model} gewechselt.",
  "status.agent.modelSwitchedForError": "Anbieterfehler. Zu {model} gewechselt.",
  "status.agent.modelReturnedAfterError": "Nach dem Anbieterfehler zurück zu {model} gewechselt.",
  "status.agent.marketplaceSuggested": "Eine Marketplace-App wurde vorgeschlagen: {app}.",
  "status.agent.channelMemberAdded": "{agent} hat {member} zum Kanal hinzugefügt. {person} hat darum gebeten.",
  "status.agent.channelMemberRemoved": "{agent} hat {member} aus dem Kanal entfernt. {person} hat darum gebeten.",
  "status.agent.channelInstructionsChanged":
    "{agent} hat die Anweisungen des Kanals geändert. {person} hat darum gebeten.",
  "status.agent.channelRoutineCreated": "{agent} hat die Routine {routine} erstellt. {person} hat darum gebeten.",
  "status.agent.channelRoutineUpdated": "{agent} hat die Routine {routine} geändert. {person} hat darum gebeten.",
  "status.agent.channelRoutineDeleted": "{agent} hat die Routine {routine} gelöscht. {person} hat darum gebeten.",
  "status.agent.screenCaptureScreen": "Den Hauptbildschirm aufnehmen und das Bild an das Modell des Agenten senden.",
  "status.agent.screenCaptureChannel":
    "Das Bild erscheint im Kanal {channel}, und jedes Mitglied dieses Servers, das den Kanal liest, kann es sehen.",
  "status.agent.screenCaptureDisplay": "Den Bildschirm {name} aufnehmen und das Bild an das Modell des Agenten senden.",
  "status.agent.screenCaptureWindow": "Das Fenster {name} aufnehmen und das Bild an das Modell des Agenten senden.",
  "status.agent.screenCaptureRegion":
    "Den Bildschirmbereich bei {x}, {y}, {width} × {height} Punkten aufnehmen und das Bild an das Modell des Agenten senden.",
  "status.agent.screenCaptureProgress": "Bildschirmaufnahme wird angefragt…",
  "status.agent.screenCaptureReviewing": "Bildschirmaufnahme wird geprüft…",
  "status.agent.memoriesSearching": "Erinnerungen werden durchsucht…",
  "status.agent.memoriesSearched": {
    one: "Erinnerungen durchsucht: {count} gefunden",
    other: "Erinnerungen durchsucht: {count} gefunden",
  },
  "status.agent.memoriesUpdating": "Erinnerungen werden aktualisiert…",
  "status.agent.skillUsing": "Fähigkeit {name} wird verwendet…",
  "status.agent.skillReading": "Fähigkeit wird gelesen…",
  "status.agent.memoryChanges": "Erinnerungen: {saved} gespeichert, {updated} aktualisiert, {forgotten} vergessen.",
  "status.agent.moneyApprovalExpires": "Sie läuft nach {hours} h ohne Antwort ab, und die Aktion läuft nicht.",
  "status.agent.trustAskAfterUntrusted":
    "{agent} hat in diesem Schritt externe Inhalte gelesen (eine Webseite, eine E-Mail oder einen Webhook), und die Sicherheitsprüfung konnte diese Zahlung nicht freigeben. Du entscheidest.",
  "status.agent.mailFirstRecipient":
    "Erste Mail an {address}. Gib sie frei, damit sie rausgeht; spätere Mails an diese Person brauchen kein OK.",
  "status.agent.mailOwnerApprovesEverySend":
    "{from} möchte diese E-Mail an {address} senden. Jede E-Mail von dieser Adresse wartet auf dein OK: Ohne deine Zustimmung geht nichts raus.",
  "status.agent.nextStepContinues":
    "Der Agent hat vor dem nächsten Schritt angehalten. Er macht weiter ({current} von {limit}).",
  "status.agent.planContinues": "Der Plan hat offene Schritte. Der Agent macht weiter ({current} von {limit}).",
  "status.agent.planStopped":
    "Der Agent hat mit offenen Schritten im Plan aufgehört. Sende eine Nachricht, damit er weitermacht.",
  "status.agent.continuationLimitReached":
    "Der Agent hat aufgehört, bevor die Anfrage fertig war. Er kann nicht noch einmal selbst weitermachen. Sende eine Nachricht, damit er weitermacht.",
  "status.agent.compactionContinues":
    "Die Verbindung brach ab, während der Agent seinen Kontext komprimierte. Der Agent macht weiter.",
  "status.agent.providerExitContinues":
    "Der Agent hat aufgehört, bevor seine Antwort fertig war. Der Agent macht weiter.",
  "status.agent.dashboardUpdating": "Dashboard wird aktualisiert…",
} as const satisfies PartialTranslation<typeof source>;
