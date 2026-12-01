import { canAdministerServer, type MessagingPlatform } from "@openbot/contracts/ipc";
import { BITWARDEN_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/bitwarden-connector-v1";
import { GOOGLE_FLOW_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/google-flow-connector-v1";
import { bitwardenConnectorRequest, googleFlowConnectorRequest } from "@openbot/team-client/team-admin-requests";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useRef } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import type { ServerConnectorId } from "@/features/servers/model/connectors";
import { useMobileWorkspace, useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { runTeamRequest } from "@/features/workspace/model/team-request";
import { haptics } from "@/shared/lib/haptics";

/**
 * How often a page reads the connections while it shows. A host sends no event for a connection, and
 * a connect ends in the browser or in Telegram, as on the desktop.
 */
const POLL_MS = 3_000;

/**
 * The connectors of one joined server, as Server settings › Connectors and each connector page show
 * them. The pages use the same queries, so a change on one page shows on the others. Only the page
 * on screen reads them again.
 */
export function useServerConnectors(serverId: string, poll: ServerConnectorId | "all" | null) {
  const { servers, agents, canManageConnectors, canManageOnePasswordConnector } = useMobileWorkspace();
  const {
    githubConnector,
    loadOnePasswordConnector,
    loadMessagingConnections,
    teamApi,
    hasServerCapability,
    isForkHost,
  } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const focused = useIsFocused();
  const server = servers.find((candidate) => candidate.id === serverId);
  const canAdmin = Boolean(server && showsOnline(server) && canAdministerServer(server.role));
  const connectors = canManageConnectors(serverId);
  const onePasswordAvailable = canManageOnePasswordConnector(serverId);
  const bitwardenAvailable = canAdmin && hasServerCapability(serverId, BITWARDEN_CONNECTOR_CAPABILITY);
  const googleFlowAvailable = canAdmin && hasServerCapability(serverId, GOOGLE_FLOW_CONNECTOR_CAPABILITY);
  const forkAdminAvailable = canAdmin && isForkHost(serverId);
  /** Only the connector that the page on screen shows is read again. */
  const refetchInterval = (id: ServerConnectorId): number | false =>
    focused && (poll === "all" || poll === id) ? POLL_MS : false;
  const messaging = (platform: MessagingPlatform) => ({
    queryKey: queryKeys.serverConnector(queryScope, serverId, platform),
    enabled: connectors,
    retry: false,
    refetchInterval: refetchInterval(platform),
    queryFn: () => loadMessagingConnections(platform, serverId),
  });
  const slack = useQuery(messaging("slack"));
  const discord = useQuery(messaging("discord"));
  const telegram = useQuery(messaging("telegram"));
  const github = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "github"),
    enabled: connectors,
    retry: false,
    refetchInterval: refetchInterval("github"),
    queryFn: () => githubConnector("githubStatus", serverId),
  });
  const onePassword = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "onepassword"),
    enabled: onePasswordAvailable,
    retry: false,
    refetchInterval: refetchInterval("onepassword"),
    queryFn: () => loadOnePasswordConnector(serverId),
  });
  const bitwarden = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "bitwarden"),
    enabled: bitwardenAvailable,
    retry: false,
    refetchInterval: refetchInterval("bitwarden"),
    queryFn: () => runTeamRequest(bitwardenConnectorRequest(teamApi(serverId), "status")),
  });
  const googleFlow = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "google-flow"),
    enabled: googleFlowAvailable,
    retry: false,
    refetchInterval: refetchInterval("google-flow"),
    queryFn: () => runTeamRequest(googleFlowConnectorRequest(teamApi(serverId), "status")),
  });
  return {
    server,
    /** The agents of this server, to find each orchestrator. */
    agents: agents.filter((agent) => agent.serverId === serverId),
    connectors,
    onePasswordAvailable,
    bitwardenAvailable,
    googleFlowAvailable,
    forkAdminAvailable,
    messaging: { slack, discord, telegram },
    github,
    onePassword,
    bitwarden,
    googleFlow,
  };
}

/**
 * Runs one change of a connector at a time and reads `refetch` again when it ends, also after a
 * failure: the host can have changed part of it.
 */
export function useConnectorAction(refetch: () => unknown) {
  const locked = useRef(false);
  const action = useMutation({
    mutationFn: (operation: () => Promise<void>) => operation(),
    onSuccess: () => {
      void haptics.notification("success");
    },
    onError: () => {
      void haptics.notification("error");
    },
    onSettled: () => {
      locked.current = false;
      void refetch();
    },
  });
  return {
    busy: action.isPending,
    error: action.error,
    reset: action.reset,
    /** Resolves true when the change succeeds. */
    perform(operation: () => Promise<void>): Promise<boolean> {
      if (locked.current) return Promise.resolve(false);
      locked.current = true;
      return action.mutateAsync(operation).then(
        () => true,
        () => false,
      );
    },
  };
}

/**
 * The repositories where the host's GitHub App is installed. The GitHub page and its Repositories page
 * read one query. GitHub limits its API, so the list is read when a page opens and after a change,
 * not on each poll.
 */
export function useGitHubRepositories(serverId: string, connected: boolean) {
  const { loadGitHubRepositories } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  return useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "github-repositories"),
    enabled: connected,
    retry: false,
    queryFn: () => loadGitHubRepositories(serverId),
  });
}
