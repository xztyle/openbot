import {
  type AgentBrowserProfile,
  type BrowserProfileList,
  type BrowserProfileSummary,
  type BrowserTabProfile,
  type ClearBrowserDataInput,
  decodeAgentBrowserProfile,
  decodeBrowserProfileList,
  decodeBrowserProfileSummary,
  decodeHostBrowserTabProfiles,
  type UpdateAgentBrowserProfileInput,
  type UpdateBrowserProfileInput,
} from "@openbot/contracts/ipc";
import { BROWSER_PROFILES_ROUTES } from "@openbot/contracts/team-protocol/browser-profiles-v1";
import type { TeamApiRequest } from "./team-api-requests";

/**
 * The browser profiles of one server, and the profile of each of its agents. Desktop reaches them
 * through main for this computer and for a joined server; web and mobile ask the host directly.
 */
export interface BrowserProfileCalls {
  list(): Promise<BrowserProfileList>;
  create(name: string): Promise<BrowserProfileSummary>;
  update(input: UpdateBrowserProfileInput): Promise<BrowserProfileSummary>;
  clear(input: ClearBrowserDataInput): Promise<void>;
  remove(profileId: string): Promise<void>;
  readAgent(agentId: string): Promise<AgentBrowserProfile>;
  updateAgent(input: UpdateAgentBrowserProfileInput): Promise<AgentBrowserProfile>;
  /** The profile of each open tab that is not in the shared session. */
  tabProfiles(): Promise<BrowserTabProfile[]>;
}

const ignoreResponse = (): void => {};

/** The `browser-profiles-v1` routes of the connected host. Only the tab route answers a member. */
export function hostBrowserProfileCalls(request: () => TeamApiRequest): BrowserProfileCalls {
  const post = <T>(path: string, decode: (value: unknown) => T, body: Parameters<TeamApiRequest>[3] = {}) =>
    request()("POST", path, decode, body);
  return {
    list: () => post(BROWSER_PROFILES_ROUTES.list, decodeBrowserProfileList),
    create: (name) => post(BROWSER_PROFILES_ROUTES.create, decodeBrowserProfileSummary, { name }),
    update: (input) => post(BROWSER_PROFILES_ROUTES.update, decodeBrowserProfileSummary, { ...input }),
    clear: (input) => post(BROWSER_PROFILES_ROUTES.clear, ignoreResponse, { ...input }),
    remove: (profileId) => post(BROWSER_PROFILES_ROUTES.delete, ignoreResponse, { profileId }),
    readAgent: (agentId) => post(BROWSER_PROFILES_ROUTES.agent, decodeAgentBrowserProfile, { agentId }),
    updateAgent: (input) =>
      post(BROWSER_PROFILES_ROUTES.updateAgent, decodeAgentBrowserProfile, {
        agentId: input.agentId,
        profile: { ...input.profile },
      }),
    tabProfiles: () => post(BROWSER_PROFILES_ROUTES.tabs, decodeHostBrowserTabProfiles),
  };
}
