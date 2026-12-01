import { canAdministerServer } from "@openbot/contracts/ipc";
import type { OwnerAwaySettings, OwnerAwayState } from "@openbot/contracts/team-protocol/owner-away-v1";
import { hostOwnerAwayCalls } from "@openbot/team-client/host-feature-clients";
import {
  createOwnerAwayController,
  nextClockTime,
  OWNER_AWAY_ACTIVE_INTERVAL_MS,
  OWNER_AWAY_READ_INTERVAL_MS,
  type OwnerAwayController,
  type OwnerAwayHeldAnswerInput,
  type OwnerAwaySnapshot,
  ownerAwayQuietNow,
  ownerAwayWelcomeParts,
} from "@openbot/team-client/owner-away";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { writeQuietHoursFile } from "@/features/needs-you/model/quiet-hours-file";
import { supportLog } from "@/features/support/model/support-log";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

interface SharedOwnerAwayEntry {
  controller: OwnerAwayController;
  getCalls: () => ReturnType<typeof hostOwnerAwayCalls> | undefined;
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
  const entry: SharedOwnerAwayEntry = {
    getCalls: () => undefined,
    welcome: null,
    welcomeListeners,
    controller: createOwnerAwayController({
      calls: () => entry.getCalls(),
      onWelcome: (welcome) => {
        if (welcome.held === 0 && welcome.suppressed === 0) return;
        entry.welcome = welcome;
        for (const listener of entry.welcomeListeners) listener();
      },
    }),
  };
  entriesByServer.set(serverId, entry);
  return entry;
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
 * pings active every 4 minutes and polls every 60 seconds while foregrounded, writes native
 * quiet-hours state when loaded or saved, and surfaces the one-shot welcome-back summary.
 */
export function useOwnerAway(serverId: string, options: UseOwnerAwayOptions = {}): OwnerAwayHandle {
  const { poll = true } = options;
  const { t } = useText();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const foreground = useAppForeground();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  const server = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.find((candidate) => candidate.id === serverId),
  );

  const online = Boolean(server && showsOnline(server));
  const forkHost = read().isForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const enabled = online && forkHost && isAdmin;

  const entry = getEntry(serverId);
  const callsRef = useRef<ReturnType<typeof hostOwnerAwayCalls> | undefined>(undefined);
  callsRef.current = enabled ? hostOwnerAwayCalls(() => actions.teamApi(serverId)) : undefined;
  entry.getCalls = () => callsRef.current;

  const selectSnapshot = useCallback((): OwnerAwaySnapshot => entry.controller.snapshot(), [entry]);
  const snapshot = useSyncExternalStore(entry.controller.subscribe, selectSnapshot);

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

  // Ping active every 4 minutes and poll state every 60 seconds while foregrounded.
  useEffect(() => {
    if (!poll || !enabled || !foreground || snapshot.unsupported) return;
    let active = true;

    const ping = () => {
      void entry.controller.pingActive().catch((error: unknown) => {
        if (!active) return;
        supportLog.add(
          "warn",
          "connection",
          `owner-away.active failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    };

    const readState = () => {
      void entry.controller.refresh().catch((error: unknown) => {
        if (!active) return;
        supportLog.add(
          "warn",
          "connection",
          `owner-away.state failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    };

    ping();
    const readHandle = setInterval(readState, OWNER_AWAY_READ_INTERVAL_MS);
    const activeHandle = setInterval(ping, OWNER_AWAY_ACTIVE_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(readHandle);
      clearInterval(activeHandle);
    };
  }, [enabled, entry, foreground, poll, snapshot.unsupported]);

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

  return {
    state: snapshot.state,
    supported: snapshot.supported,
    unsupported: snapshot.unsupported,
    quietNow: ownerAwayQuietNow(snapshot.state),
    welcome,
    welcomeText,
    dismissWelcome,
    refresh,
    focusForMinutes,
    focusUntilTomorrow,
    endFocus,
    saveSettings,
    answerHeld,
  };
}
