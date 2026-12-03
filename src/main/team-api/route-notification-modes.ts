import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  decodeUpdateNotificationModesInput,
  NOTIFICATION_MODES_CAPABILITY,
  NOTIFICATION_MODES_ROUTES,
} from "@openbot/contracts/team-protocol/notification-modes-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { TeamApiNotificationModes } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: ReadonlySet<string> = new Set(Object.values(NOTIFICATION_MODES_ROUTES));

/**
 * Per-surface notification delivery modes (`notification-modes-v1`, under `fork-host-v1`).
 * Any authenticated member may read the active modes (with `keyHint` hidden for non-admins);
 * only owners and admins may update modes/keys or send a PushWard test alert.
 */
export async function routeNotificationModes(
  context: TeamApiRequestContext,
  notificationModes: TeamApiNotificationModes | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json, member } = context;
  if (method !== "POST" || !ROUTES.has(url.pathname)) return "unmatched";
  if (!notificationModes || !capabilities.has(NOTIFICATION_MODES_CAPABILITY)) {
    throw new HttpError(404, sourceText("error.team.routeNotFound"));
  }
  const body = await readJson(request);
  if (url.pathname === NOTIFICATION_MODES_ROUTES.get) {
    return json(200, notificationModes.getPublicSettings(canAdministerServer(member.role)));
  }
  if (url.pathname === NOTIFICATION_MODES_ROUTES.update) {
    requireAdmin(member);
    let input: ReturnType<typeof decodeUpdateNotificationModesInput>;
    try {
      input = decodeUpdateNotificationModesInput(body);
    } catch {
      throw new HttpError(400, sourceText("error.team.requestFailed"));
    }
    return json(200, notificationModes.update(input));
  }
  if (url.pathname === NOTIFICATION_MODES_ROUTES.testPushward) {
    requireAdmin(member);
    return json(200, await Effect.runPromise(notificationModes.testPushward()));
  }
  return "unmatched";
}
