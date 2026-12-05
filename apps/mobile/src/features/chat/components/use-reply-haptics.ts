import { useEffect, useMemo, useRef } from "react";
import { haptics } from "@/shared/lib/haptics";
import { replyWordFeedback } from "../model/reply-reveal";

/** A strong knock, a pause, a light knock, then a strong knock, for the rest of a reply that shows at once. */
const FLUSH_KNOCKS = [
  { style: "heavy", at: 0 },
  { style: "light", at: 240 },
  { style: "heavy", at: 360 },
] as const;

/** Feedback follows local playback, never network chunks or row layout events. */
export function useReplyHaptics(enabled: boolean) {
  const flushTimers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const clear = () => {
      for (const timer of flushTimers.current) clearTimeout(timer);
      flushTimers.current.clear();
    };
    if (!enabled) clear();
    return clear;
  }, [enabled]);

  return useMemo(
    () => ({
      onWord(word: string, index: number) {
        if (!enabled) return;
        const feedback = replyWordFeedback(word, index);
        if (feedback === "selection") void haptics.selection();
        else void haptics.impact(feedback);
      },
      onFlush() {
        if (!enabled) return;
        for (const timer of flushTimers.current) clearTimeout(timer);
        flushTimers.current.clear();
        for (const { style, at } of FLUSH_KNOCKS) {
          const timer = setTimeout(() => {
            flushTimers.current.delete(timer);
            void haptics.impact(style);
          }, at);
          flushTimers.current.add(timer);
        }
      },
      onComplete() {
        if (enabled) void haptics.notification("success");
      },
    }),
    [enabled],
  );
}
