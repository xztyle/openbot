import { hostWorkspaceSettingsCalls } from "@openbot/team-client/host-feature-clients";
import { useEffect } from "react";
import { type AtelierThemeId, setWorkspaceTheme } from "@/features/settings/model/appearance";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";

const cachedThemeByServer = new Map<string, AtelierThemeId | null>();
let activeSyncedServerId: string | null = null;

/**
 * Updates the cached workspace theme for a server and applies it immediately if that server is
 * currently active.
 */
export function notifyWorkspaceThemeChanged(serverId: string, theme: AtelierThemeId | null): void {
  cachedThemeByServer.set(serverId, theme);
  if (activeSyncedServerId === serverId) {
    setWorkspaceTheme(theme);
  }
}

/**
 * Synchronizes the native Uniwind theme with the active Atelier host's workspace appearance.
 * Classic (non-fork) hosts keep the default OpenBot light/dark theme.
 */
export function WorkspaceThemeSync() {
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((workspace) => workspace.activeServer);
  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  // Subscribe to spaces state so `isForkHost` re-evaluates as soon as server capabilities load.
  useServerSpaces(serverId);
  const forkHost = read().isForkHost(serverId);

  useEffect(() => {
    activeSyncedServerId = serverId;
    if (!forkHost) {
      setWorkspaceTheme(null);
      return;
    }

    if (cachedThemeByServer.has(serverId)) {
      setWorkspaceTheme(cachedThemeByServer.get(serverId) ?? null);
    }

    if (!online) return;

    let cancelled = false;
    void hostWorkspaceSettingsCalls(() => actions.teamApi(serverId))
      .getWorkspaceSettings()
      .then((settings) => {
        const theme = settings.appearance?.theme ?? null;
        cachedThemeByServer.set(serverId, theme);
        if (!cancelled && activeSyncedServerId === serverId) {
          setWorkspaceTheme(theme);
        }
      })
      .catch(() => {
        // Non-fatal: keep cached or default theme if workspace settings cannot be read.
      });

    return () => {
      cancelled = true;
    };
  }, [actions, forkHost, online, serverId]);

  useEffect(() => {
    return () => {
      activeSyncedServerId = null;
      setWorkspaceTheme(null);
    };
  }, []);

  return null;
}
