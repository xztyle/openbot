import { canAdministerServer } from "@openbot/contracts/ipc";
import type { OwnerAwaySettings, OwnerAwayState } from "@openbot/contracts/team-protocol/owner-away-v1";
import { hostOwnerAwayCalls } from "@openbot/team-client/host-feature-clients";
import {
  createOwnerAwayController,
  nextClockTime,
  OWNER_AWAY_READ_INTERVAL_MS,
  type OwnerAwayController,
  type OwnerAwayHeldAnswerInput,
  type OwnerAwaySnapshot,
  ownerAwayQuietNow,
  ownerAwayWelcomeParts,
} from "@openbot/team-client/owner-away";
import { replaceEqualDeep } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { writeQuietHoursFile } from "@/features/needs-you/model/quiet-hours-file";
import { supportLog } from "@/features/support/model/support-log";
import {
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

type OwnerAwayCalls = ReturnType<typeof hostOwnerAwayCalls>;

interface SharedOwnerAwayEntry {
  controller: OwnerAwayController;
  providers: Map<symbol, OwnerAwayCalls>;
  pollers: Set<symbol>;
  timer: ReturnType<typeof setInterval> | null;
  snapshot: OwnerAwaySnapshot;
  snapshotListeners: Set<() => void>;
  welcome: NonNullable<OwnerAwayState["welcome"]> | null;
  welcomeListeners: Set<() => void>;
}

const entriesByServer = new Map<string, SharedOwnerAwayEntry>();

function syncQuietHoursFile(state: OwnerAwayState | null): void {
  try {
    const quiet = state?.settings.quietHours;
    writeQuietHoursFile(quiet ? { ...quiet, timeZone: quiet.timeZone ?? state?.systemTimezone ?? null } : null);
  } catch {
    // Without the file, background notification reminders do not read quiet hours; foreground ones still do.
  }
}

function getEntry(serverId: string): SharedOwnerAwayEntry {
  const existing = entriesByServer.get(serverId);
  if (existing) return existing;

  const welcomeListeners = new Set<() => void>();
  const snapshotListeners = new Set<() => void>();
  const providers = new Map<symbol, OwnerAwayCalls>();
  const controller = createOwnerAwayController({
    calls: () => providers.values().next().value,
    onWelcome: (welcome) => {
      if (welcome.held === 0 && welcome.suppressed === 0) return;
      entry.welcome = welcome;
      for (const listener of entry.welcomeListeners) listener();
    },
  });
  const entry: SharedOwnerAwayEntry = {
    providers,
    pollers: new Set<symbol>(),
    timer: null,
    snapshot: controller.snapshot(),
    snapshotListeners,
    welcome: null,
    welcomeListeners,
    controller,
  };
  // Deduplicate structurally equal polled snapshots so 60s polls do not re-render consumers when unchanged.
  controller.subscribe(() => {
    const raw = controller.snapshot();
    const next = replaceEqualDeep(entry.snapshot, raw);
    if (next === entry.snapshot) return;
    entry.snapshot = next;
    for (const listener of entry.snapshotListeners) listener();
  });
  entriesByServer.set(serverId, entry);
  return entry;
}

/**
 * Runs one foreground tick for `entry`: notifies the host with `active` when due (every 4 min)
 * and otherwise reads `state`, so `active` and `state` never overlap on the same tick.
 */
function tickOwnerAway(entry: SharedOwnerAwayEntry): void {
  if (entry.pollers.size === 0 || entry.controller.unsupported || entry.providers.size === 0) return;
  void entry.controller
    .pingActive()
    .then((pinged) => {
      if (pinged !== null || entry.pollers.size === 0 || entry.controller.unsupported || entry.providers.size === 0) {
        return;
      }
      return entry.controller.refresh().catch((error: unknown) => {
        supportLog.add(
          "warn",
          "connection",
          `owner-away.state failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    })
    .catch((error: unknown) => {
      if (entry.controller.unsupported && entry.timer !== null) {
        clearInterval(entry.timer);
        entry.timer = null;
      }
      supportLog.add(
        "warn",
        "connection",
        `owner-away.active failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

function startPolling(entry: SharedOwnerAwayEntry, token: symbol): void {
  const wasEmpty = entry.pollers.size === 0;
  entry.pollers.add(token);
  if (wasEmpty && entry.timer === null) {
    tickOwnerAway(entry);
    entry.timer = setInterval(() => {
      tickOwnerAway(entry);
    }, OWNER_AWAY_READ_INTERVAL_MS);
  }
}

function stopPolling(entry: SharedOwnerAwayEntry, token: symbol): void {
  entry.pollers.delete(token);
  if (entry.pollers.size === 0 && entry.timer !== null) {
    clearInterval(entry.timer);
    entry.timer = null;
  }
}

export interface UseOwnerAwayOptions {
  /** Whether this consumer runs the active ping and 60 s poll. Defaults to `true`. */
  poll?: boolean;
}

export interface OwnerAwayHandle {
  state: OwnerAwayState | null;
  supported: boolean;
  unsupported: boolean;
  quietNow: boolean;
  welcome: NonNullable<OwnerAwayState["welcome"]> | null;
  welcomeText: string | null;
  dismissWelcome: () => void;
  refresh: () => Promise<OwnerAwayState | null>;
  focusForMinutes: (minutes: number) => Promise<OwnerAwayState>;
  focusUntilTomorrow: () => Promise<OwnerAwayState>;
  endFocus: () => Promise<OwnerAwayState>;
  saveSettings: (settings: OwnerAwaySettings) => Promise<OwnerAwayState>;
  answerHeld: (itemId: string, answer: OwnerAwayHeldAnswerInput) => Promise<OwnerAwayState>;
}

/**
 * Shared hook wrapping `createOwnerAwayController` (`owner-away-v1`) for one server:
 * runs a single ref-counted 60-second foreground timer per server (sending `active` every
 * 4 minutes and `state` on the intervening ticks), writes native quiet-hours state when loaded
 * or saved, and surfaces the one-shot welcome-back summary.
 */
export function useOwnerAway(serverId: string, options: UseOwnerAwayOptions = {}): OwnerAwayHandle {
  const { poll = true } = options;
  const { t } = useText();
  const actions = useMobileWorkspaceActions();
  const foreground = useAppForeground();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );
  const forkHost = useIsForkHost(serverId);
  const live = useIsServerLive(serverId);

  const online = Boolean(server && showsOnline(server));
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const enabled = online && forkHost && isAdmin;

  const entry = getEntry(serverId);
  const token = useMemo(() => Symbol("owner-away-consumer"), []);
  const calls = useMemo(
    () => (enabled ? hostOwnerAwayCalls(() => actions.teamApi(serverId)) : undefined),
    [actions, enabled, serverId],
  );

  // Register calls only for enabled consumers so disabled consumers never clear an active server's calls.
  useEffect(() => {
    if (!calls) return;
    entry.providers.set(token, calls);
    return () => {
      entry.providers.delete(token);
    };
  }, [calls, entry, token]);

  const subscribeSnapshot = useCallback(
    (listener: () => void) => {
      entry.snapshotListeners.add(listener);
      return () => {
        entry.snapshotListeners.delete(listener);
      };
    },
    [entry],
  );
  const selectSnapshot = useCallback((): OwnerAwaySnapshot => {
    const raw = entry.controller.snapshot();
    const next = replaceEqualDeep(entry.snapshot, raw);
    if (next !== entry.snapshot) entry.snapshot = next;
    return entry.snapshot;
  }, [entry]);
  const snapshot = useSyncExternalStore(subscribeSnapshot, selectSnapshot);

  const subscribeWelcome = useCallback(
    (listener: () => void) => {
      entry.welcomeListeners.add(listener);
      return () => {
        entry.welcomeListeners.delete(listener);
      };
    },
    [entry],
  );
  const selectWelcome = useCallback(() => entry.welcome, [entry]);
  const welcome = useSyncExternalStore(subscribeWelcome, selectWelcome);

  // Keep the native quiet-hours file in step with the active server's settings.
  useEffect(() => {
    if (serverId !== activeServerId || !snapshot.state) return;
    syncQuietHoursFile(snapshot.state);
  }, [activeServerId, serverId, snapshot.state]);

  // Run one ref-counted 60-second foreground timer per server across all hook callers once live.
  useEffect(() => {
    if (!poll || !enabled || !live || !foreground || snapshot.unsupported) return;
    startPolling(entry, token);
    return () => {
      stopPolling(entry, token);
    };
  }, [enabled, entry, foreground, live, poll, snapshot.unsupported, token]);

  const dismissWelcome = useCallback(() => {
    if (entry.welcome === null) return;
    entry.welcome = null;
    for (const listener of entry.welcomeListeners) listener();
  }, [entry]);

  const refresh = useCallback(async () => {
    const next = await entry.controller.refresh();
    if (next && serverId === activeServerId) syncQuietHoursFile(next);
    return next;
  }, [activeServerId, entry, serverId]);

  const focusForMinutes = useCallback(
    async (minutes: number) => {
      const next = await entry.controller.setFocus(Date.now() + minutes * 60_000);
      if (serverId === activeServerId) syncQuietHoursFile(next);
      return next;
    },
    [activeServerId, entry, serverId],
  );

  const focusUntilTomorrow = useCallback(async () => {
    const current = entry.controller.state;
    const endClock = current?.settings.quietHours.end ?? "08:00";
    const zone = current?.settings.quietHours.timeZone ?? current?.systemTimezone;
    const until = nextClockTime(endClock, Date.now(), zone);
    const next = await entry.controller.setFocus(until);
    if (serverId === activeServerId) syncQuietHoursFile(next);
    return next;
  }, [activeServerId, entry, serverId]);

  const endFocus = useCallback(async () => {
    const next = await entry.controller.setFocus(null);
    if (serverId === activeServerId) syncQuietHoursFile(next);
    return next;
  }, [activeServerId, entry, serverId]);

  const saveSettings = useCallback(
    async (settings: OwnerAwaySettings) => {
      const next = await entry.controller.saveSettings(settings);
      if (serverId === activeServerId) syncQuietHoursFile(next);
      return next;
    },
    [activeServerId, entry, serverId],
  );

  const answerHeld = useCallback(
    async (itemId: string, answer: OwnerAwayHeldAnswerInput) => {
      return entry.controller.answer(itemId, answer);
    },
    [entry],
  );

  const welcomeText = useMemo(() => {
    if (!welcome) return null;
    const parts = ownerAwayWelcomeParts(welcome, t);
    return parts ? t("workspace.away.welcome", { what: parts }) : null;
  }, [t, welcome]);

  const supported = enabled && !snapshot.unsupported && snapshot.state !== null;
  const quietNow = ownerAwayQuietNow(snapshot.state);

  return useMemo(
    () => ({
      state: snapshot.state,
      supported,
      unsupported: snapshot.unsupported,
      quietNow,
      welcome,
      welcomeText,
      dismissWelcome,
      refresh,
      focusForMinutes,
      focusUntilTomorrow,
      endFocus,
      saveSettings,
      answerHeld,
    }),
    [
      answerHeld,
      dismissWelcome,
      endFocus,
      focusForMinutes,
      focusUntilTomorrow,
      quietNow,
      refresh,
      saveSettings,
      snapshot.state,
      snapshot.unsupported,
      supported,
      welcome,
      welcomeText,
    ],
  );
}
