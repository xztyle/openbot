import type { ReminderQuietHours } from "@openbot/team-client/needs-you-reminders";
import { File, Paths } from "expo-file-system";
import { APP_GROUP } from "@/shared/lib/app-identity";

/** `NotificationService.swift` reads this file (`QuietHours.load`). */
const QUIET_FILE = "needs-you-quiet.json";

/**
 * Gives the Notification Service Extension the owner's quiet hours, so the reminders it schedules for a
 * push while the app does not run wait for their end, as the app's own reminders do.
 */
export function writeQuietHoursFile(quietHours: ReminderQuietHours | null): void {
  const directory = Paths.appleSharedContainers[APP_GROUP];
  if (!directory) return;
  const file = new File(directory, QUIET_FILE);
  const text = JSON.stringify(quietHours ?? { enabled: false });
  if (file.exists && file.textSync() === text) return;
  file.writeSync(text);
}
