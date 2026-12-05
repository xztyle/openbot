import type {
  AvatarImageInput,
  InviteSummary,
  McpServerConfig,
  McpSignInAppState,
  McpSignInRelayPage,
  McpSignInState,
  McpTestResult,
  SaveMcpSignInAppInput,
  ServerSummary,
  TeamInviteSummary,
  TeamPresenceMember,
  TeamPresenceSnapshot,
  UpdateTeamMemberInput,
  WorkspaceSettings,
} from "@openbot/contracts/ipc";
import { decodeWorkspaceSettings } from "@openbot/contracts/ipc";
import { WORKSPACE_ROUTES } from "@openbot/contracts/team-protocol/workspace-v1";
import { runTeamEffect } from "@openbot/team-client";
import {
  cancelMcpSignIn as cancelMcpSignInRequest,
  listMcpServers,
  listMcpSignIns as listMcpSignInsRequest,
  mcpSignInApp as mcpSignInAppRequest,
  mcpSignInStatus,
  removeMcpServer as removeMcpServerRequest,
  removeMcpSignInApp as removeMcpSignInAppRequest,
  saveMcpServer as saveMcpServerRequest,
  saveMcpSignInApp as saveMcpSignInAppRequest,
  setMcpServerEnabled as setMcpServerEnabledRequest,
  signOutMcpServer as signOutMcpServerRequest,
  startMcpSignIn,
  testMcpServer as testMcpServerRequest,
  updateHostIdentity,
} from "@openbot/team-client/team-admin-requests";
import { currentText } from "@openbot/ui/text";
import { Effect } from "effect";
import { createEffect, createStore, untrack } from "solid-js";
import { mcpSignInRecord } from "../servers/mcp-servers";
import type { WorkspaceSettingsCalls } from "../servers/ServerWorkspaceSection";
import { serverCanAdminister, serverRoleCanAdminister } from "../servers/server-capabilities";
import { webMcpRelay } from "./web-mcp-relay";
import type { WebAdminRuntime } from "./web-runtime";

interface WebServerSettingsState {
  open: boolean;
  members: TeamPresenceMember[];
  invites: TeamInviteSummary[];
  loading: boolean;
  error: string | null;
  mcp: McpServerConfig[];
  mcpError: string | null;
  /** Which http rows the host holds a sign-in for, by id. Empty for a host without `mcp-sign-in-v1`. */
  mcpSignIns: Record<string, McpSignInState>;
  /** The host tab of each sign-in page, by the address it signs in to, while the sign-in waits. */
  mcpSignInPages: Record<string, string>;
  /** The relayed sign-in page of each sign-in that waits in this browser (`sign-in-relay-v1`). */
  mcpSignInRelays: Record<string, McpSignInRelayPage>;
}

/**
 * The settings dialog of the connected host, as the desktop `server-settings.tsx` shows it for a
 * remote server. The web connects to one host at a time, so the dialog is for that host only.
 *
 * Every mutation ends in a new read rather than a patch of the lists: the account service and the
 * host are the authority, and a failed write must not leave a row that they did not accept.
 */
/** How often a sign-in asks the host whether it ended. */
const MCP_SIGN_IN_POLL_MS = 1_000;

export function createWebServerSettings(options: {
  server: () => ServerSummary | undefined;
  admin: () => WebAdminRuntime | undefined;
  presence: () => TeamPresenceSnapshot | null;
  refreshHosts: () => Promise<void>;
  /** Whether the host relays sign-ins (`sign-in-relay-v1`), so the page opens in this browser. */
  relaySupported: () => boolean;
}) {
  const [state, setState] = createStore<WebServerSettingsState>({
    open: false,
    members: [],
    invites: [],
    loading: false,
    error: null,
    mcp: [],
    mcpError: null,
    mcpSignIns: {},
    mcpSignInPages: {},
    mcpSignInRelays: {},
  });
  const relay = webMcpRelay((url, page) =>
    setState((draft) => {
      if (page) draft.mcpSignInRelays[url] = page;
      else delete draft.mcpSignInRelays[url];
    }),
  );
  /** Bumped by every open and refresh, so a slower earlier load cannot paint over a newer one. */
  let request = 0;
  /** The same guard for the MCP list. It loads from a different event, so it has its own counter. */
  let mcpRequest = 0;
  /** The same guard for MCP sign-in badges, cleared on host switch. */
  let mcpSignInsRequest = 0;
  let restoreTarget: HTMLElement | null = null;
  let previousPresence = "";
  let previousState: ServerSummary["state"] | undefined;

  // Switching hosts drops any sign-in badges and active sign-in flows from the previous host.
  let previousServerId = untrack(() => options.server()?.id);
  createEffect(
    () => options.server()?.id,
    (serverId) => {
      if (serverId === previousServerId) return;
      previousServerId = serverId;
      request += 1;
      mcpRequest += 1;
      mcpSignInsRequest += 1;
      previousPresence = "";
      previousState = undefined;
      for (const url of Object.keys(untrack(() => state.mcpSignInRelays))) relay.cancel(url);
      setState((draft) => {
        draft.members = [];
        draft.invites = [];
        draft.mcp = [];
        draft.mcpError = null;
        draft.error = null;
        draft.mcpSignIns = {};
        draft.mcpSignInPages = {};
        draft.mcpSignInRelays = {};
      });
    },
  );

  function requireAdmin(): { server: ServerSummary; admin: WebAdminRuntime } {
    const server = options.server();
    const admin = options.admin();
    if (!server || !admin || server.state !== "online")
      throw new Error(currentText().t("webClient.error.connectServerFirst"));
    return { server, admin };
  }

  function presenceSignature(presence: TeamPresenceSnapshot | null): string {
    return presence
      ? JSON.stringify(presence.members.map((member) => [member.id, member.role, member.disabled, member.online]))
      : "";
  }

  // Typing updates do not read the account service again. Membership and online changes are enough
  // to show an accepted invitation.
  createEffect(
    () => (state.open ? options.presence() : null),
    (presence) => {
      if (!presence) return;
      const signature = untrack(() => presenceSignature(presence));
      if (signature === previousPresence) return;
      previousPresence = signature;
      void untrack(refresh);
    },
  );

  // A member change revokes every session on the host, this one too. Load again after it reconnects.
  createEffect(
    () => (state.open ? options.server()?.state : undefined),
    (serverState) => {
      const reconnected = serverState === "online" && previousState !== undefined && previousState !== "online";
      previousState = serverState;
      if (reconnected) void untrack(refresh);
    },
  );

  async function refresh(): Promise<void> {
    const current = ++request;
    setState((draft) => {
      draft.loading = true;
      draft.error = null;
    });
    try {
      const { server, admin } = requireAdmin();
      const canManage = serverRoleCanAdminister(server);
      const [presence, members, invites] = await Promise.all([
        admin.team.getPresence(),
        canManage ? admin.team.listMembers() : Promise.resolve(null),
        canManage ? admin.team.listInvites() : Promise.resolve([]),
      ]);
      if (current !== request) return;
      const presenceById = new Map(presence.members.map((member) => [member.id, member]));
      setState((draft) => {
        draft.members = (members ?? presence.members).map((member) => ({
          ...member,
          online: presenceById.get(member.id)?.online ?? false,
          typingAgentId: presenceById.get(member.id)?.typingAgentId ?? null,
        }));
        draft.invites = invites;
      });
    } catch (error) {
      if (current === request)
        setState((draft) => {
          draft.error = currentText().errorMessage(error, currentText().t("server.settings.loadFailed"));
        });
    } finally {
      if (current === request)
        setState((draft) => {
          draft.loading = false;
        });
    }
  }

  function open(trigger: HTMLElement | null): void {
    request += 1;
    mcpRequest += 1;
    restoreTarget = trigger;
    previousPresence = presenceSignature(untrack(options.presence));
    previousState = untrack(() => options.server()?.state);
    setState((draft) => {
      draft.open = true;
      draft.members = [];
      draft.invites = [];
      draft.mcp = [];
      draft.mcpError = null;
      draft.error = null;
    });
    void refresh();
  }

  function setOpen(value: boolean): void {
    setState((draft) => {
      draft.open = value;
    });
  }

  async function saveIdentity(input: { serverName: string; logo?: AvatarImageInput | null }): Promise<void> {
    const { server, admin } = requireAdmin();
    if (!serverCanAdminister(server, "host-admin-v1"))
      throw new Error(currentText().t("server.settings.identityLocalOnly"));
    await runTeamEffect(updateHostIdentity(admin.request, input).pipe(Effect.mapError((error) => error.cause)));
    await options.refreshHosts();
    await refresh();
  }

  async function mutateTeam<T>(mutate: (admin: WebAdminRuntime) => Promise<T>): Promise<T> {
    const result = await mutate(requireAdmin().admin);
    await refresh();
    return result;
  }

  async function refreshMcp(): Promise<void> {
    const current = ++mcpRequest;
    try {
      const configs = await runTeamEffect(
        listMcpServers(requireAdmin().admin.request).pipe(Effect.mapError((error) => error.cause)),
      );
      if (current !== mcpRequest) return;
      setState((draft) => {
        draft.mcp = configs;
        draft.mcpError = null;
      });
    } catch (error) {
      // Shown in the panel: nothing waits for this promise when a section opens.
      if (current === mcpRequest)
        setState((draft) => {
          draft.mcpError = currentText().errorMessage(error, currentText().t("mcp.server.loadFailed"));
        });
    }
  }

  /** A badge beside the list, not the list: a failed read shows no badge. Only for a host with `mcp-sign-in-v1`. */
  async function refreshMcpSignIns(): Promise<void> {
    const { admin } = requireAdmin();
    const current = ++mcpSignInsRequest;
    const states = await runTeamEffect(
      listMcpSignInsRequest(admin.request).pipe(Effect.mapError((error) => error.cause)),
    ).catch(() => []);
    if (current !== mcpSignInsRequest) return;
    setState((draft) => {
      draft.mcpSignIns = mcpSignInRecord(states);
    });
  }

  function setMcpSignInPage(url: string, tabId: string | null): void {
    setState((draft) => {
      if (tabId) draft.mcpSignInPages[url] = tabId;
      else delete draft.mcpSignInPages[url];
    });
  }

  /**
   * The host runs the sign-in and opens the page in its own browser. One request cannot wait for a
   * person to sign in, so the status is read until the sign-in ends; the page shows meanwhile.
   */
  async function signInMcpServer(config: McpServerConfig): Promise<McpTestResult> {
    const { server, admin } = requireAdmin();
    const hostId = server.id;
    const url = config.url;
    const run = <T>(effect: Effect.Effect<T, { cause: unknown }>) =>
      runTeamEffect(effect.pipe(Effect.mapError((error) => error.cause)));
    if (options.relaySupported()) return signInRelayed(admin, config, hostId);
    await run(startMcpSignIn(admin.request, { config }));
    try {
      while (true) {
        if (options.server()?.id !== hostId) {
          void run(cancelMcpSignInRequest(admin.request, { url })).catch(() => undefined);
          throw new Error(currentText().t("webClient.error.connectServerFirst"));
        }
        const status = await run(mcpSignInStatus(admin.request, { url }));
        if (status.result) return status.result;
        if (options.server()?.id === hostId) setMcpSignInPage(url, status.tabId);
        await new Promise((resolve) => setTimeout(resolve, MCP_SIGN_IN_POLL_MS));
      }
    } catch (error) {
      // Nobody watches the page any more, so it must not stay open on the host for the full timeout.
      void run(cancelMcpSignInRequest(admin.request, { url })).catch(() => undefined);
      throw error;
    } finally {
      if (options.server()?.id === hostId) {
        setMcpSignInPage(url, null);
        void refreshMcpSignIns().catch(() => undefined);
      }
    }
  }

  /** A relayed sign-in waits in this browser: see `webMcpRelay`. */
  async function signInRelayed(
    admin: WebAdminRuntime,
    config: McpServerConfig,
    hostId: string,
  ): Promise<McpTestResult> {
    try {
      return await relay.signIn(admin.request, config);
    } finally {
      if (options.server()?.id === hostId) void refreshMcpSignIns().catch(() => undefined);
    }
  }

  /** The host answers each change with the whole list. A read still in flight has the old list. */
  async function mutateMcp(mutate: (admin: WebAdminRuntime) => Promise<McpServerConfig[]>): Promise<void> {
    const configs = await mutate(requireAdmin().admin);
    mcpRequest += 1;
    setState((draft) => {
      draft.mcp = configs;
      draft.mcpError = null;
    });
  }

  /** A changed or removed app drops the sign-in that the old client held, so the badges are read again. */
  async function changeMcpSignInApp(
    change: (admin: WebAdminRuntime) => Effect.Effect<McpSignInAppState, { cause: unknown }>,
  ): Promise<McpSignInAppState> {
    const result = await runTeamEffect(change(requireAdmin().admin).pipe(Effect.mapError((error) => error.cause)));
    void refreshMcpSignIns().catch(() => undefined);
    return result;
  }

  /**
   * The workspace settings of the connected host (`fork-host-v1`). The host answers only an owner or admin.
   * Async, so a server that is not connected rejects the call: a sync throw in the section's load effect
   * halted the whole client.
   */
  const workspaceSettings: WorkspaceSettingsCalls = {
    getWorkspaceSettings: async () =>
      requireAdmin().admin.request("POST", WORKSPACE_ROUTES.settings, decodeWorkspaceSettings, {}),
    setWorkspaceSettings: async (settings) =>
      requireAdmin().admin.request(
        "POST",
        WORKSPACE_ROUTES.settingsUpdate,
        decodeWorkspaceSettings,
        workspaceSettingsBody(settings),
      ),
  };

  return {
    state,
    restoreTarget: () => restoreTarget,
    workspaceSettings,
    open,
    setOpen,
    refresh,
    saveIdentity,
    createInvite: (input: { role: "admin" | "member"; email?: string; permanent?: boolean }): Promise<InviteSummary> =>
      mutateTeam((admin) => admin.team.createInvite(input)),
    updateMember: async (input: UpdateTeamMemberInput): Promise<void> => {
      await mutateTeam((admin) => admin.team.updateMember(input));
    },
    removeMember: (memberId: string): Promise<void> => mutateTeam((admin) => admin.team.removeMember(memberId)),
    revokeInvite: (inviteId: string): Promise<void> => mutateTeam((admin) => admin.team.revokeInvite(inviteId)),
    refreshMcp,
    saveMcpServer: (config: McpServerConfig) =>
      mutateMcp((admin) =>
        runTeamEffect(saveMcpServerRequest(admin.request, { config }).pipe(Effect.mapError((error) => error.cause))),
      ),
    removeMcpServer: (mcpServerId: string) =>
      mutateMcp((admin) =>
        runTeamEffect(
          removeMcpServerRequest(admin.request, { mcpServerId }).pipe(Effect.mapError((error) => error.cause)),
        ),
      ),
    setMcpServerEnabled: (mcpServerId: string, enabled: boolean) =>
      mutateMcp((admin) =>
        runTeamEffect(
          setMcpServerEnabledRequest(admin.request, { mcpServerId, enabled }).pipe(
            Effect.mapError((error) => error.cause),
          ),
        ),
      ),
    refreshMcpSignIns,
    signInMcpServer,
    pasteMcpSignInRelay: relay.paste,
    openMcpSignInRelay: relay.open,
    cancelMcpSignIn: async (url: string): Promise<void> => {
      await runTeamEffect(
        cancelMcpSignInRequest(requireAdmin().admin.request, { url }).pipe(Effect.mapError((error) => error.cause)),
      );
    },
    signOutMcpServer: async (mcpServerId: string): Promise<void> => {
      const { server, admin } = requireAdmin();
      const hostId = server.id;
      const current = ++mcpSignInsRequest;
      const states = await runTeamEffect(
        signOutMcpServerRequest(admin.request, { mcpServerId }).pipe(Effect.mapError((error) => error.cause)),
      );
      if (options.server()?.id !== hostId || current !== mcpSignInsRequest) return;
      setState((draft) => {
        draft.mcpSignIns = mcpSignInRecord(states);
      });
    },
    mcpSignInApp: async (mcpServerId: string): Promise<McpSignInAppState> =>
      runTeamEffect(
        mcpSignInAppRequest(requireAdmin().admin.request, { mcpServerId }).pipe(
          Effect.mapError((error) => error.cause),
        ),
      ),
    saveMcpSignInApp: (input: SaveMcpSignInAppInput) =>
      changeMcpSignInApp((admin) => saveMcpSignInAppRequest(admin.request, input)),
    removeMcpSignInApp: (mcpServerId: string) =>
      changeMcpSignInApp((admin) => removeMcpSignInAppRequest(admin.request, { mcpServerId })),
    testMcpServer: async (config: McpServerConfig): Promise<McpTestResult> =>
      runTeamEffect(
        testMcpServerRequest(requireAdmin().admin.request, { config }).pipe(Effect.mapError((error) => error.cause)),
      ),
  };
}

/** The request body: only the known fields, so the wire never carries more than the codec reads. */
export function workspaceSettingsBody(settings: WorkspaceSettings) {
  return {
    gate: {
      provider: settings.gate.provider,
      model: settings.gate.model,
      ...(settings.gate.effort === undefined ? {} : { effort: settings.gate.effort }),
      timeoutMs: settings.gate.timeoutMs,
    },
    defaults: {
      agentAnswerMode: settings.defaults.agentAnswerMode,
      ...(settings.defaults.agents === undefined
        ? {}
        : {
            agents: Object.fromEntries(
              Object.entries(settings.defaults.agents).map(([agentId, entry]) => [
                agentId,
                {
                  ...(entry.answerMode === undefined ? {} : { answerMode: entry.answerMode }),
                  ...(entry.focus === undefined ? {} : { focus: entry.focus }),
                },
              ]),
            ),
          }),
    },
    ...(settings.handsOffChannelIds === undefined ? {} : { handsOffChannelIds: [...settings.handsOffChannelIds] }),
    ...(settings.learning === undefined ? {} : { learning: { ...settings.learning } }),
    ...(settings.appearance === undefined ? {} : { appearance: { ...settings.appearance } }),
  };
}
