import type { ReminderQuietHours } from "@openbot/team-client/needs-you-reminders";
import { File, Paths } from "expo-file-system";
import { APP_GROUP } from "@/shared/lib/app-identity";

/** `NotificationService.swift` reads this file (`QuietHours.load`). */
const QUIET_FILE = "needs-you-quiet.json";

let lastWrittenText: string | null = null;
let pendingText: string | null = null;
let writeChain: Promise<void> = Promise.resolve();

/**
 * Gives the Notification Service Extension the owner's quiet hours, so the reminders it schedules for a
 * push while the app does not run wait for their end, as the app's own reminders do.
 */
export function writeQuietHoursFile(quietHours: ReminderQuietHours | null): void {
  const text = JSON.stringify(quietHours ?? { enabled: false });
  if (text === (pendingText ?? lastWrittenText)) return;
  const directory = Paths.appleSharedContainers[APP_GROUP];
  if (!directory) return;
  pendingText = text;
  const file = new File(directory, QUIET_FILE);
  const tmp = new File(directory, `${QUIET_FILE}.tmp`);
  writeChain = writeChain.then(async () => {
    try {
      await tmp.write(text);
      await tmp.move(file, { overwrite: true });
      lastWrittenText = text;
    } catch {
      // Leave `lastWrittenText` unchanged so the next call retries.
    } finally {
      if (pendingText === text) pendingText = null;
    }
  });
}
