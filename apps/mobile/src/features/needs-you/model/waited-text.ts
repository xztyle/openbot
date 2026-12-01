import type { MobileText } from "@/shared/lib/text";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** How long a Needs you item has waited, in plain words: "Waiting for 5 min", "Waiting for 2 h". */
export function waitedText(waitedMs: number, { t, format }: Pick<MobileText, "t" | "format">): string {
  if (waitedMs < HOUR) {
    return t("mobile.workspace.needsYou.waitedMinutes", {
      count: format.number(Math.max(1, Math.round(waitedMs / MINUTE))),
    });
  }
  return t("mobile.workspace.needsYou.waitedHours", { count: format.number(Math.round(waitedMs / HOUR)) });
}
