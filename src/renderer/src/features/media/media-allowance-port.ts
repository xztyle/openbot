import {
  decodeMediaAllowanceView,
  type MediaAllowanceSettings,
  type MediaAllowanceView,
} from "@openbot/contracts/media-allowance";
import { MEDIA_ALLOWANCE_ROUTES } from "@openbot/contracts/team-protocol/media-allowance-v1";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";

/**
 * The media allowance calls of a host (`media-allowance-v1`, under `fork-host-v1`). The web client and
 * the desktop build them over the same request. Owners and admins read; only the owner saves.
 */
export interface MediaAllowanceCalls {
  get(agentId: string): Promise<MediaAllowanceView>;
  save(settings: MediaAllowanceSettings): Promise<MediaAllowanceView>;
}

export function hostMediaAllowanceCalls(request: () => TeamApiRequest): MediaAllowanceCalls {
  return {
    get: (agentId) => request()("POST", MEDIA_ALLOWANCE_ROUTES.get, decodeMediaAllowanceView, { agentId }),
    save: (settings) => request()("POST", MEDIA_ALLOWANCE_ROUTES.save, decodeMediaAllowanceView, { settings }),
  };
}
