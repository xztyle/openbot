import type { ServerSummary } from "@openbot/contracts/ipc";
import { STORAGE_HYGIENE_CAPABILITY } from "@openbot/contracts/team-protocol/storage-hygiene-v1";
import type { StorageHygieneCalls } from "@openbot/team-client/storage-hygiene-port";
import { serverCanAdminister } from "../servers/server-capabilities";

export { hostStorageHygieneCalls, type StorageHygieneCalls } from "@openbot/team-client/storage-hygiene-port";

/** Only an owner or an admin, of this computer or of a fork host that serves the routes. */
export function serverHasStorageHygiene(server: ServerSummary | undefined): server is ServerSummary {
  return serverCanAdminister(server, STORAGE_HYGIENE_CAPABILITY);
}

/** Read on each call: tests and stories replace `window.openbot` per case. */
export function desktopStorageHygieneCalls(serverId: () => string): StorageHygieneCalls {
  return {
    getState: (input) => window.openbot.storageHygiene.getState(input, serverId()),
    apply: (input) => window.openbot.storageHygiene.apply(input, serverId()),
    getSettings: () => window.openbot.storageHygiene.getSettings(serverId()),
    setSettings: (settings) => window.openbot.storageHygiene.setSettings(settings, serverId()),
  };
}
