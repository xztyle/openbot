import type { ReminderQuietHours } from "@openbot/team-client/needs-you-reminders";

/**
 * Gives the native notification extension the owner's quiet hours, for the reminders it schedules
 * while the app does not run. Only iOS has such a file (`quiet-hours-file.ios.ts`).
 */
export function writeQuietHoursFile(_quietHours: ReminderQuietHours | null): void {}
