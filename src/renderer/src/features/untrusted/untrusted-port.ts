import {
  decodeUntrustedAgentsAnswer,
  UNTRUSTED_AGENTS_ROUTES,
} from "@openbot/contracts/team-protocol/untrusted-agents-v1";
import type { AgentTrustSettings, UntrustedAgentsView } from "@openbot/contracts/untrusted-agents";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";

/**
 * The trust settings calls of a host (`untrusted-agents-v1`, under `fork-host-v1`). The web client and
 * the desktop build them over the same request: the web client's own, and main's fork route for a
 * joined server. Owners and admins read; only the owner saves (the host checks).
 */
export interface UntrustedCalls {
  get(agentId: string): Promise<UntrustedAgentsView>;
  save(settings: AgentTrustSettings): Promise<UntrustedAgentsView>;
}

export function hostUntrustedCalls(request: () => TeamApiRequest): UntrustedCalls {
  return {
    get: (agentId) => request()("POST", UNTRUSTED_AGENTS_ROUTES.get, decodeUntrustedAgentsAnswer, { agentId }),
    save: (settings) =>
      request()("POST", UNTRUSTED_AGENTS_ROUTES.save, decodeUntrustedAgentsAnswer, {
        settings: JSON.parse(JSON.stringify(settings)),
      }),
  };
}
