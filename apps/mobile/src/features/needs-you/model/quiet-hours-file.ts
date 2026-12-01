import type { ReminderQuietHours } from "@openbot/team-client/needs-you-reminders";

/**
 * Gives the native notification service the owner's quiet hours, for the reminders it schedules
 * while the app does not run (`quiet-hours-file.ios.ts` and `quiet-hours-file.android.ts`).
 */
export function writeQuietHoursFile(_quietHours: ReminderQuietHours | null): void {}
