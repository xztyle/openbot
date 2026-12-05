import type { ServerSummary } from "@openbot/contracts/ipc";
import { BITWARDEN_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/bitwarden-connector-v1";
import { GOOGLE_FLOW_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/google-flow-connector-v1";
import { ONEPASSWORD_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/onepassword-connector-v1";
import { createMemo, createRoot, onCleanup } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { resolveCreationModel } from "../agents/agent-creation-model";
import { useAgents } from "../agents/agents-context";
import { conversationPort } from "../conversation/conversation-port";
import { useCustomAgents } from "../custom-agents/custom-agents-context";
import { useCustomProviders } from "../custom-providers/custom-providers-context";
import { useSetup } from "../onboarding/onboarding-context";
import { remoteAdminServer, serverSupportsCapability } from "../servers/server-capabilities";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { useSidebar } from "../sidebar/sidebar-context";
import { hostBitwardenConnectorPort } from "./bitwarden-connector-port";
import {
  type ConnectorRegistry,
  createConnectorRegistry,
  createConnectorSet,
  LOCAL_CONNECTOR_TRANSPORTS,
} from "./connector-registry";
import { githubConnectorPort, hostGitHubConnectorPort } from "./github-connector-port";
import { hostGoogleFlowConnectorPort } from "./google-flow-connector-port";
import { hostMessagingApi } from "./host-messaging-port";
import { localMessagingApi, type MessagingConnectorOptions } from "./messaging-connector";
import { hostOnePasswordConnectorPort } from "./onepassword-connector-port";

const context = createSimpleContext({
  name: "ConnectorsProvider",
  init: () => {
    const { servers, activeServer } = useServers();
    const { serverSettingsTarget } = useServerSettings();
    const { agentList, agentStatus, modelOptions, serverSetupChoice, developmentCreation } = useAgents();
    const { setupState } = useSetup();
    const endpoints = useCustomProviders();
    const localAgents = useCustomAgents();
    const { collapseSidebarSection } = useSidebar();
    // The Slack, Discord and Telegram Orchestrators of this computer run here, so their pickers list
    // this computer's models: none while a joined server is on screen, and then they start on a new
    // agent's default.
    const models = () => {
      const options = modelOptions();
      if (activeServer()?.kind !== "local" || options.length === 0) return undefined;
      return {
        modelOptions: options,
        agentStatus: agentStatus(),
        initial: resolveCreationModel(
          serverSetupChoice() ?? setupState(),
          options,
          agentStatus(),
          developmentCreation(),
        ),
        customProviders: endpoints.customProviders(),
        customAgents: localAgents.customAgents(),
      };
    };
    // This computer's Google Flow, when gflow-cli is installed here; its sign-in page opens in this
    // computer's own browser, which the live view shows like any local tab.
    const localServerId = () => {
      const active = activeServer();
      if (active?.kind === "local") return active.id;
      const settingsServer = serverSettingsTarget();
      if (settingsServer?.kind === "local") return settingsServer.id;
      return servers().find((item) => item.kind === "local")?.id;
    };
    const localGoogleFlow = hostGoogleFlowConnectorPort(localServerId);
    const computer = createConnectorSet(
      {
        github: githubConnectorPort,
        ...LOCAL_CONNECTOR_TRANSPORTS,
        messaging: localMessagingApi(),
        googleFlow: {
          port: () => localGoogleFlow,
          liveView: () => ({ runtime: conversationPort().browser, clipboard: true }),
        },
      },
      {
        agents: agentList,
        models,
        // The Integrations section starts collapsed: the orchestrator is not an agent people chat
        // with every day. The collapse belongs to the local server, the one on screen when it connects.
        onOrchestratorSection: (sectionId) => {
          if (activeServer()?.kind === "local") collapseSidebarSection(sectionId);
        },
      },
    );
    /**
     * The connectors of the joined server that `server` names, which an owner or admin manages from
     * here. Their pages open in this computer's browser; main sends the result on to the host. The
     * host's orchestrators start on its default provider and model.
     */
    const registry = (server: () => ServerSummary | undefined): ConnectorRegistry => {
      const remoteServerId = createMemo(() => {
        const current = server();
        return current?.kind === "remote" ? current.id : undefined;
      });
      // Each joined server gets its own owned ConnectorSet so switching servers disposes the
      // previous server's controllers, poll timers, and in-flight reads instead of leaking state.
      const hostSet = createMemo((): ReturnType<typeof createConnectorSet> => {
        const id = remoteServerId();
        if (!id) return {};
        let disposeRoot: (() => void) | undefined;
        const set = createRoot((dispose) => {
          disposeRoot = dispose;
          const forServer = () => {
            const current = server();
            return current?.kind === "remote" && current.id === id ? current : undefined;
          };
          const target = createMemo(() => remoteAdminServer(forServer(), "connectors-v1"));
          // A separate capability: a host that serves `connectors-v1` can be older than the 1Password routes.
          const onePasswordTarget = createMemo(() => remoteAdminServer(forServer(), ONEPASSWORD_CONNECTOR_CAPABILITY));
          const bitwardenTarget = createMemo(() => remoteAdminServer(forServer(), BITWARDEN_CONNECTOR_CAPABILITY));
          const googleFlowTarget = createMemo(() => remoteAdminServer(forServer(), GOOGLE_FLOW_CONNECTOR_CAPABILITY));
          const options: MessagingConnectorOptions = {
            agents: agentList,
            hostName: () => (target() ?? onePasswordTarget() ?? bitwardenTarget() ?? googleFlowTarget())?.name,
            serverId: () => target()?.id,
          };
          const github = hostGitHubConnectorPort(() => target()?.id);
          const onePassword = hostOnePasswordConnectorPort(() => onePasswordTarget()?.id);
          const bitwarden = hostBitwardenConnectorPort(() => bitwardenTarget()?.id);
          const googleFlow = hostGoogleFlowConnectorPort(() => googleFlowTarget()?.id);
          return createConnectorSet(
            {
              github: () => github,
              onePassword: () => onePassword,
              bitwarden: () => bitwarden,
              messaging: hostMessagingApi(() => target()?.id),
              googleFlow: {
                port: () => googleFlow,
                // The live view streams the server on screen only.
                liveView: () => {
                  const shown = googleFlowTarget();
                  return shown && shown.id === activeServer()?.id
                    ? {
                        runtime: conversationPort().browser,
                        clipboard: serverSupportsCapability(shown, "browser-view-clipboard"),
                      }
                    : undefined;
                },
              },
            },
            options,
          );
        });
        if (disposeRoot) onCleanup(disposeRoot);
        return set;
      });
      const host: ReturnType<typeof createConnectorSet> = {
        get github() {
          return hostSet().github;
        },
        get onepassword() {
          return hostSet().onepassword;
        },
        get bitwarden() {
          return hostSet().bitwarden;
        },
        get "google-flow"() {
          return hostSet()["google-flow"];
        },
        get slack() {
          return hostSet().slack;
        },
        get discord() {
          return hostSet().discord;
        },
        get telegram() {
          return hostSet().telegram;
        },
      };
      return createConnectorRegistry(server, { computer, server: host });
    };
    return {
      /** The connectors of the server on screen: the Marketplace and the chat cards. */
      active: registry(activeServer),
      /** The connectors of the server whose settings are open, which can be another one. */
      settings: registry(serverSettingsTarget),
    };
  },
});
export const ConnectorsProvider = context.provider;
export const useConnectors = context.use;
