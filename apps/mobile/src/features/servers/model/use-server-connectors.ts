import {
  type BitwardenConnectorStatus,
  canAdministerServer,
  type GoogleFlowConnectorStatus,
  type HostGitHubConnectorStatus,
  type MessagingOverview,
  type MessagingPlatform,
  type OnePasswordConnectorStatus,
} from "@openbot/contracts/ipc";
import { BITWARDEN_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/bitwarden-connector-v1";
import { GOOGLE_FLOW_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/google-flow-connector-v1";
import { bitwardenConnectorRequest, googleFlowConnectorRequest } from "@openbot/team-client/team-admin-requests";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useEffect, useRef } from "react";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { connectionKind, googleFlowStatusKind, type ServerConnectorId } from "@/features/servers/model/connectors";
import {
  useIsServerLive,
  useMobileWorkspace,
  useMobileWorkspaceActions,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { runTeamRequest } from "@/features/workspace/model/team-request";
import { haptics } from "@/shared/lib/haptics";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

/**
 * How often a transitional connector is polled while its page is focused and in the foreground.
 * Settled connectors do not poll; returning from an external browser or Telegram triggers a single
 * refresh instead.
 */
const POLL_MS = 3_000;

function isMessagingTransitional(data: MessagingOverview | undefined): boolean {
  return Boolean(data?.connections.some((connection) => connectionKind(connection) === "setup"));
}

function isGitHubTransitional(data: HostGitHubConnectorStatus | undefined): boolean {
  return data?.state === "pending";
}

function isOnePasswordTransitional(data: OnePasswordConnectorStatus | undefined): boolean {
  return data?.state === "connecting" || data?.state === "choose-account";
}

function isBitwardenTransitional(data: BitwardenConnectorStatus | undefined): boolean {
  return Boolean(data?.connecting);
}

function isGoogleFlowTransitional(data: GoogleFlowConnectorStatus | undefined): boolean {
  return data !== undefined && googleFlowStatusKind(data) === "connecting";
}

/**
 * The connectors of one joined server, as Server settings › Connectors and each connector page show
 * them. The pages use the same queries, so a change on one page shows on the others. Only a
 * connector that is actively transitioning polls while focused in the foreground.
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
  const foreground = useAppForeground();
  const live = useIsServerLive(serverId);
  const server = servers.find((candidate) => candidate.id === serverId);
  const canAdmin = Boolean(server && showsOnline(server) && canAdministerServer(server.role));
  const connectors = canManageConnectors(serverId);
  const onePasswordAvailable = canManageOnePasswordConnector(serverId);
  const bitwardenAvailable = canAdmin && hasServerCapability(serverId, BITWARDEN_CONNECTOR_CAPABILITY);
  const googleFlowAvailable = canAdmin && hasServerCapability(serverId, GOOGLE_FLOW_CONNECTOR_CAPABILITY);
  const forkAdminAvailable = canAdmin && isForkHost(serverId);
  /** Only poll at 3s when focused, foregrounded, live, and the connector is actively transitioning. */
  const pollWhile =
    <T>(id: ServerConnectorId, isTransitional: (data: T | undefined) => boolean) =>
    (query: { state: { data: T | undefined } }): number | false =>
      focused && foreground && live && (poll === "all" || poll === id) && isTransitional(query.state.data)
        ? POLL_MS
        : false;
  const messaging = (platform: MessagingPlatform) => ({
    queryKey: queryKeys.serverConnector(queryScope, serverId, platform),
    enabled: connectors,
    retry: false,
    refetchInterval: pollWhile<MessagingOverview>(platform, isMessagingTransitional),
    queryFn: () => loadMessagingConnections(platform, serverId),
  });
  const slack = useQuery(messaging("slack"));
  const discord = useQuery(messaging("discord"));
  const telegram = useQuery(messaging("telegram"));
  const github = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "github"),
    enabled: connectors,
    retry: false,
    refetchInterval: pollWhile<HostGitHubConnectorStatus>("github", isGitHubTransitional),
    queryFn: () => githubConnector("githubStatus", serverId),
  });
  const onePassword = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "onepassword"),
    enabled: onePasswordAvailable,
    retry: false,
    refetchInterval: pollWhile<OnePasswordConnectorStatus>("onepassword", isOnePasswordTransitional),
    queryFn: () => loadOnePasswordConnector(serverId),
  });
  const bitwarden = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "bitwarden"),
    enabled: bitwardenAvailable,
    retry: false,
    refetchInterval: pollWhile<BitwardenConnectorStatus>("bitwarden", isBitwardenTransitional),
    queryFn: () => runTeamRequest(bitwardenConnectorRequest(teamApi(serverId), "status")),
  });
  const googleFlow = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, "google-flow"),
    enabled: googleFlowAvailable,
    retry: false,
    refetchInterval: pollWhile<GoogleFlowConnectorStatus>("google-flow", isGoogleFlowTransitional),
    queryFn: () => runTeamRequest(googleFlowConnectorRequest(teamApi(serverId), "status")),
  });
  const pendingReturnRefetch = useRef(false);
  const refetchOnReturn = useRef(() => {});
  refetchOnReturn.current = () => {
    if (!focused || poll === null) return;
    if ((poll === "all" || poll === "slack") && connectors) void slack.refetch();
    if ((poll === "all" || poll === "discord") && connectors) void discord.refetch();
    if ((poll === "all" || poll === "telegram") && connectors) void telegram.refetch();
    if ((poll === "all" || poll === "github") && connectors) void github.refetch();
    if ((poll === "all" || poll === "onepassword") && onePasswordAvailable) void onePassword.refetch();
    if ((poll === "all" || poll === "bitwarden") && bitwardenAvailable) void bitwarden.refetch();
    if ((poll === "all" || poll === "google-flow") && googleFlowAvailable) void googleFlow.refetch();
  };
  useEffect(() => {
    if (!foreground) {
      pendingReturnRefetch.current = true;
      return;
    }
    if (pendingReturnRefetch.current && live) {
      pendingReturnRefetch.current = false;
      refetchOnReturn.current();
    }
  }, [foreground, live]);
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
