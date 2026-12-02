import { createForegroundPoller } from "@openbot/team-client/foreground-poller";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { supportLog } from "@/features/support/model/support-log";
import { useAppForeground } from "./use-app-foreground";
import { useScreenFocusedWhile } from "./use-screen-focused-while";

/** Standard polling intervals from Plan 010 (1.6) for host views without push events. */
export const POLL_INTERVALS_MS = {
  loops: 30_000,
  decisions: 60_000,
  insight: 120_000,
  alerts: 600_000,
} as const;

/**
 * Runs `run` immediately when the app is foregrounded and the screen is focused, then repeats
 * every `intervalMs` without overlapping calls. Changing `key` (such as a server or space id)
 * resets staleness and triggers a fresh poll immediately while active.
 */
export function useForegroundPoll({
  enabled,
  intervalMs,
  run,
  tag,
  key,
  requireFocus = true,
}: {
  enabled: boolean;
  intervalMs: number;
  run: () => Promise<void> | void;
  tag: string;
  key?: string;
  requireFocus?: boolean;
}): { trigger: () => Promise<void> } {
  const foreground = useAppForeground();
  const focused = useScreenFocusedWhile(requireFocus && enabled);
  const active = enabled && foreground && (requireFocus ? focused : true);

  const runRef = useRef(run);
  runRef.current = run;

  const pollerRef = useRef<ReturnType<typeof createForegroundPoller> | null>(null);

  useEffect(() => {
    void key;
    const poller = createForegroundPoller({
      intervalMs,
      run: () => runRef.current(),
      onError: (error) => {
        supportLog.add(
          "warn",
          "connection",
          `poll.${tag} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    });
    pollerRef.current = poller;
    return () => {
      poller.dispose();
      if (pollerRef.current === poller) pollerRef.current = null;
    };
  }, [intervalMs, key, tag]);

  useEffect(() => {
    void intervalMs;
    void key;
    void tag;
    pollerRef.current?.setActive(active);
  }, [active, intervalMs, key, tag]);

  const trigger = useCallback(() => pollerRef.current?.trigger() ?? Promise.resolve(), []);

  return useMemo(() => ({ trigger }), [trigger]);
}
