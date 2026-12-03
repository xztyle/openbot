import {
  DEFAULT_WORKSPACE_APPEARANCE,
  WORKSPACE_FACE_DEFAULTS,
  WORKSPACE_SKIN_DEFAULTS,
  WORKSPACE_THEMES,
  type WorkspaceAppearance,
  workspaceAppearanceOf,
} from "@openbot/contracts/ipc";
import { hostWorkspaceSettingsCalls } from "@openbot/team-client/host-feature-clients";
import { File, Paths } from "expo-file-system";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { type AtelierThemeId, setWorkspaceTheme } from "@/features/settings/model/appearance";
import {
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";

const STORAGE_FILE = "openbot-workspace-appearance-v1.json";

const cachedAppearanceByServer = new Map<string, WorkspaceAppearance | null>();
const listeners = new Set<() => void>();
let hydrated = false;
let activeSyncedServerId: string | null = null;

function isKnownTheme(value: unknown): value is AtelierThemeId {
  return WORKSPACE_THEMES.some((candidate) => candidate === value);
}

function isKnownFace(value: unknown): boolean {
  return WORKSPACE_FACE_DEFAULTS.some((candidate) => candidate === value);
}

function isKnownSkin(value: unknown): boolean {
  return WORKSPACE_SKIN_DEFAULTS.some((candidate) => candidate === value);
}

function decodeAppearanceEntry(entry: unknown): WorkspaceAppearance | null {
  if (isKnownTheme(entry)) {
    return { ...DEFAULT_WORKSPACE_APPEARANCE, theme: entry };
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  let hasKnownField = false;
  for (const [key, value] of Object.entries(entry)) {
    if (
      (key === "theme" && isKnownTheme(value)) ||
      (key === "faces" && isKnownFace(value)) ||
      (key === "skin" && isKnownSkin(value))
    ) {
      hasKnownField = true;
      break;
    }
  }
  return hasKnownField ? workspaceAppearanceOf(entry) : null;
}

function decodePersistedRecord(raw: unknown): Map<string, WorkspaceAppearance> {
  const result = new Map<string, WorkspaceAppearance>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  for (const [serverId, entry] of Object.entries(raw)) {
    if (!serverId) continue;
    const decoded = decodeAppearanceEntry(entry);
    if (decoded) result.set(serverId, decoded);
  }
  return result;
}

function hydrateOnce(): void {
  if (hydrated) return;
  hydrated = true;
  try {
    const file = new File(Paths.document, STORAGE_FILE);
    if (!file.exists) return;
    const loaded = decodePersistedRecord(JSON.parse(file.textSync()));
    for (const [serverId, appearance] of loaded) {
      if (!cachedAppearanceByServer.has(serverId)) {
        cachedAppearanceByServer.set(serverId, appearance);
      }
    }
  } catch {
    // Non-fatal: fall back to fetching from the host when it connects.
  }
}

function persistCache(): void {
  try {
    const payload: Record<string, WorkspaceAppearance> = {};
    for (const [serverId, appearance] of cachedAppearanceByServer) {
      if (appearance !== null) payload[serverId] = appearance;
    }
    new File(Paths.document, STORAGE_FILE).writeSync(JSON.stringify(payload));
  } catch {
    // Non-fatal: in-memory cache still applies for the current session.
  }
}

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function sameAppearance(left: WorkspaceAppearance | null | undefined, right: WorkspaceAppearance | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.theme === right.theme && left.faces === right.faces && left.skin === right.skin;
}

function writeServerAppearance(serverId: string, appearance: WorkspaceAppearance | null): void {
  hydrateOnce();
  const previous = cachedAppearanceByServer.get(serverId);
  if (cachedAppearanceByServer.has(serverId) && sameAppearance(previous, appearance)) return;
  cachedAppearanceByServer.set(serverId, appearance);
  persistCache();
  notifyListeners();
}

/** Reads the cached Atelier workspace appearance (theme, face style default, skin tone default) for a server. */
export function getWorkspaceAppearance(serverId: string): WorkspaceAppearance | null {
  hydrateOnce();
  return cachedAppearanceByServer.get(serverId) ?? null;
}

/** Subscribes to the synced Atelier workspace appearance (theme, face style default, skin tone default). */
export function useWorkspaceAppearance(serverId: string | undefined): WorkspaceAppearance | null {
  const select = useCallback(() => (serverId ? getWorkspaceAppearance(serverId) : null), [serverId]);
  return useSyncExternalStore(subscribe, select);
}

/**
 * Updates the cached and persisted workspace appearance (theme, face style, skin tone) for a server
 * and applies its theme immediately if that server is currently active.
 */
export function notifyWorkspaceAppearanceChanged(serverId: string, appearance: WorkspaceAppearance | null): void {
  writeServerAppearance(serverId, appearance);
  if (activeSyncedServerId === serverId) {
    setWorkspaceTheme(appearance?.theme ?? null);
  }
}

/**
 * Updates the cached and persisted workspace theme for a server and applies it immediately if that
 * server is currently active. Preserves cached face/skin defaults when present.
 */
export function notifyWorkspaceThemeChanged(serverId: string, theme: AtelierThemeId | null): void {
  hydrateOnce();
  const previous = cachedAppearanceByServer.get(serverId);
  const next: WorkspaceAppearance | null =
    theme === null ? null : { ...(previous ?? DEFAULT_WORKSPACE_APPEARANCE), theme };
  notifyWorkspaceAppearanceChanged(serverId, next);
}

/**
 * Synchronizes the native Uniwind theme and workspace face/skin defaults with the active Atelier
 * host's workspace appearance. Persists per-server appearance locally so cold starts apply the
 * saved Atelier theme immediately before the host connects. Classic (non-fork) hosts keep the
 * default OpenBot light/dark theme once connected.
 */
export function WorkspaceThemeSync() {
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((workspace) => workspace.activeServer);
  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const live = useIsServerLive(serverId);
  const forkHost = useIsForkHost(serverId);

  useEffect(() => {
    hydrateOnce();
    activeSyncedServerId = serverId;
    const cached = cachedAppearanceByServer.get(serverId) ?? null;

    if (!forkHost) {
      if (online) {
        // Connected classic host: clear any stale persisted Atelier appearance and use default theme.
        if (cached !== null) writeServerAppearance(serverId, null);
        setWorkspaceTheme(null);
      } else {
        // Cold start or offline before capabilities arrive: apply persisted Atelier theme immediately.
        setWorkspaceTheme(cached?.theme ?? null);
      }
      return;
    }

    if (cachedAppearanceByServer.has(serverId)) {
      setWorkspaceTheme(cached?.theme ?? null);
    }

    if (!live) return;

    let cancelled = false;
    void hostWorkspaceSettingsCalls(() => actions.teamApi(serverId))
      .getWorkspaceSettings()
      .then((settings) => {
        const appearance = settings.appearance ? workspaceAppearanceOf(settings.appearance) : null;
        writeServerAppearance(serverId, appearance);
        if (!cancelled && activeSyncedServerId === serverId) {
          setWorkspaceTheme(appearance?.theme ?? null);
        }
      })
      .catch(() => {
        // Non-fatal: keep cached or default theme if workspace settings cannot be read.
      });

    return () => {
      cancelled = true;
    };
  }, [actions, forkHost, live, online, serverId]);

  useEffect(() => {
    return () => {
      activeSyncedServerId = null;
      setWorkspaceTheme(null);
    };
  }, []);

  return null;
}
