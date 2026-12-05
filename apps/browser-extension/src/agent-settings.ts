import {
  type AgentAdminSettings,
  type AgentStatus,
  type AvatarImageInput,
  type ClientAgentModelOption,
  isAgentStatus,
  isClientAgentModelOption,
  type UpdateAgentAdminSettingsInput,
  type UpdateAgentInput,
} from "@openbot/contracts/ipc";
import { guardedListDecoder } from "@openbot/contracts/ipc-decoding";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_ADMIN_CAPABILITY } from "@openbot/contracts/team-protocol/agent-admin-v1";
import { CONTEXT_RESET_CAPABILITY, CONTEXT_RESET_ROUTES } from "@openbot/contracts/team-protocol/context-reset-v1";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { runTeamEffect } from "@openbot/team-client";
import { bytesToBase64 } from "@openbot/team-client/base64";
import { getAgentAdminSettings, updateAgentAdminSettings } from "@openbot/team-client/team-admin-requests";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { currentText } from "@openbot/ui/text";

const decodeModels = guardedListDecoder(isClientAgentModelOption, "models");
const ignore = () => null;

export function createAgentSettingsApi(request: TeamApiRequest, capabilities: readonly string[]) {
  const has = (capability: string) => capabilities.includes(capability);
  const send = (method: string, path: string, body?: TeamProtocolV2Json) => request(method, path, ignore, body);

  return {
    async catalog(): Promise<{ models: ClientAgentModelOption[]; status: AgentStatus }> {
      const [models, status] = await Promise.all([
        request("GET", TEAM_API_ROUTES.agents.models, decodeModels),
        request("GET", TEAM_API_ROUTES.agents.status, (value) => {
          if (!isAgentStatus(value)) throw new Error(currentText().t("extension.connection.requestFailed"));
          return value;
        }),
      ]);
      return { models, status };
    },

    async updateAgent(input: UpdateAgentInput): Promise<void> {
      const {
        providerAccountId: _providerAccountId,
        backupModels: _backupModels,
        leaveUsageLimit: _leaveUsageLimit,
        ...profile
      } = input;
      await send("PATCH", TEAM_API_ROUTES.agent.one(input.agentId), { ...profile });
    },

    async setAvatar(agentId: string, image: AvatarImageInput | null): Promise<void> {
      if (!image) {
        await send("DELETE", TEAM_API_ROUTES.agent.avatar(agentId));
        return;
      }
      await request(
        "PUT",
        TEAM_API_ROUTES.agent.avatar(agentId),
        ignore,
        {},
        {
          name: "avatar",
          mimeType: image.mimeType,
          base64: bytesToBase64(image.bytes),
        },
      );
    },

    async adminSettings(agentId: string): Promise<AgentAdminSettings | null> {
      if (!has(AGENT_ADMIN_CAPABILITY)) return null;
      return runTeamEffect(getAgentAdminSettings(request, agentId)).catch(() => null);
    },
    async updatePermissions(input: UpdateAgentAdminSettingsInput): Promise<AgentAdminSettings> {
      return runTeamEffect(updateAgentAdminSettings(request, input));
    },

    startNewChat: has(CONTEXT_RESET_CAPABILITY)
      ? async (agentId: string) => {
          await send("POST", CONTEXT_RESET_ROUTES.clear, { agentId });
        }
      : null,
  };
}

export type AgentSettingsApi = ReturnType<typeof createAgentSettingsApi>;
