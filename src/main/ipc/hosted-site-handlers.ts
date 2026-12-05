import { randomBytes } from "node:crypto";
import type { Effect } from "effect";
import type { RemoteWorkflowError } from "../remote-service-effects";
// Publishing a local directory to a hosted site, and the sites of one server.
//
// Publishing is local: agents publish from the computer that runs them. The list and the delete are
// server-scoped. A joined server answers through `hosted-sites-v1`: every member can list, and the host
// answers a delete only for an owner or admin.

import { parseHostedSiteList } from "@openbot/contracts/hosted-sites";
import type { HostedSiteList } from "@openbot/contracts/ipc";
import type { TeamCurrentCapability } from "@openbot/contracts/team-protocol/current";
import { HOSTED_SITES_CAPABILITY, HOSTED_SITES_ROUTES } from "@openbot/contracts/team-protocol/hosted-sites-v1";
import type { AppTranslate } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import { type BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { HostedSiteDesktopService } from "../hosted-site-service";
import { acceptEmpty, type ResponseDecoder } from "../remote-host-decoding";
import type { RemoteRequestInit } from "../remote-server-client";
import { parseDeleteHostedSite, parsePublishHostedSite, parseReplaceHostedSite } from "./app-inputs";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

function decodeRemoteSiteList(value: unknown): HostedSiteList {
  const list = parseHostedSiteList(value);
  if (!list) throw new Error("The host returned an invalid site list.");
  return list;
}

interface HostedSiteRemoteServers {
  supportsCapability(serverId: string, capability: TeamCurrentCapability): boolean;
  request<T>(
    serverId: string,
    path: string,
    decoder: ResponseDecoder<T>,
    init?: RemoteRequestInit,
  ): Effect.Effect<T, RemoteWorkflowError>;
}

export interface HostedSiteIpcDependencies {
  hostedSites: HostedSiteDesktopService;
  remoteServers: HostedSiteRemoteServers;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

const CHOSEN_DIRECTORY_TTL_MS = 10 * 60_000;
const MAX_CHOSEN_DIRECTORIES = 32;

export function hostedSiteIpcHandlers({
  hostedSites,
  remoteServers,
  getMainWindow,
  translate,
}: HostedSiteIpcDependencies): Pick<IpcGroupHandlers, "hostedSites"> {
  const chosenDirectories = new Map<string, { path: string; expiresAt: number }>();

  function pruneChosenDirectories(now: number): void {
    for (const [token, entry] of chosenDirectories) {
      if (entry.expiresAt <= now) chosenDirectories.delete(token);
    }
  }

  function registerChosenDirectory(directoryPath: string): string {
    const now = Date.now();
    pruneChosenDirectories(now);
    while (chosenDirectories.size >= MAX_CHOSEN_DIRECTORIES) {
      const oldest = chosenDirectories.keys().next().value;
      if (oldest === undefined) break;
      chosenDirectories.delete(oldest);
    }
    const token = `site-dir:${randomBytes(16).toString("base64url")}`;
    chosenDirectories.set(token, { path: directoryPath, expiresAt: now + CHOSEN_DIRECTORY_TTL_MS });
    return token;
  }

  function resolveChosenDirectory(token: string): string {
    const now = Date.now();
    pruneChosenDirectories(now);
    const entry = chosenDirectories.get(token);
    if (!entry) throw new Error("Choose a site directory before publishing.");
    return entry.path;
  }

  /** A host that predates the capability answers 404, so the reason is stated before the request. */
  function requireRemoteSupport(serverId: string): void {
    if (!remoteServers.supportsCapability(serverId, HOSTED_SITES_CAPABILITY))
      throw new Error(sourceText("error.team.hostedSitesUnsupported"));
  }

  return {
    hostedSites: {
      list: scopedQueryHandler({
        local: () => runCauseEffect(hostedSites.list()),
        remote: (serverId) => {
          requireRemoteSupport(serverId);
          return runCauseEffect(
            remoteServers.request(serverId, HOSTED_SITES_ROUTES.list, decodeRemoteSiteList, {
              method: "POST",
              body: {},
            }),
          );
        },
      }),
      chooseDirectory: handler(async () => {
        const mainWindow = getMainWindow();
        const options: OpenDialogOptions = {
          title: translate("dialog.chooseSiteDirectory"),
          properties: ["openDirectory"],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        const selected = result.canceled ? null : (result.filePaths[0] ?? null);
        return selected ? registerChosenDirectory(selected) : null;
      }),
      publish: payloadHandler(parsePublishHostedSite, (site) => {
        const sourcePath = resolveChosenDirectory(site.sourcePath);
        return runCauseEffect(hostedSites.publish({ ...site, sourcePath }, [sourcePath]));
      }),
      replace: payloadHandler(parseReplaceHostedSite, (site) => {
        const sourcePath = resolveChosenDirectory(site.sourcePath);
        return runCauseEffect(hostedSites.replace({ ...site, sourcePath }, [sourcePath]));
      }),
      delete: scopedHandler(parseDeleteHostedSite, {
        local: ({ siteId }) => runCauseEffect(hostedSites.delete(siteId)),
        remote: ({ siteId }, serverId) => {
          requireRemoteSupport(serverId);
          return runCauseEffect(
            remoteServers.request(serverId, HOSTED_SITES_ROUTES.remove, acceptEmpty, {
              method: "POST",
              body: { siteId },
            }),
          );
        },
      }),
    },
  };
}
