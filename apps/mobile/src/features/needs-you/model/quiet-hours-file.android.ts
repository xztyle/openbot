import type { ReminderQuietHours } from "@openbot/team-client/needs-you-reminders";
import { File, Paths } from "expo-file-system";

/** `QuietHours.kt` reads this file in the files folder of the app (`Paths.document`). */
const QUIET_FILE = "needs-you-quiet.json";

/**
 * Gives the Android messaging service the owner's quiet hours, so the reminders it schedules for a
 * push while the app does not run wait for their end, as the app's own reminders do.
 */
export function writeQuietHoursFile(quietHours: ReminderQuietHours | null): void {
  const file = new File(Paths.document, QUIET_FILE);
  const text = JSON.stringify(quietHours ?? { enabled: false });
  if (file.exists && file.textSync() === text) return;
  file.writeSync(text);
}
