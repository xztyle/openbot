import type { McpChatGrant, McpChatTarget } from "@openbot/contracts/team-protocol/mcp-chat-v1";
import { hostMcpChatCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Link2 from "lucide-react-native/icons/link-2";
import Plus from "lucide-react-native/icons/plus";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import { mcpServerDetail } from "@/features/servers/model/mcp-server-draft";
import { useServerMcp } from "@/features/servers/model/use-server-mcp";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useMobileWorkspace,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { AndroidHeaderButton } from "@/shared/components/android-header-button";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

type GrantMode = McpChatGrant["mode"] | "off";

/**
 * Server sheet > MCP servers: the MCP servers that the host gives its agents. An owner or admin
 * opens a server to change, test or remove it, and adds one with the header "+".
 */
export function ServerMcpScreen() {
  const { t, errorMessage } = useText();
  const muted = String(useThemeColor("muted"));
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { isForkHost } = useMobileWorkspaceActions();
  const canRelay = useMobileWorkspaceSelector((workspace) => workspace.canRelayMcpSignIn(serverId));
  const { server, canManage, list, signIns } = useServerMcp(serverId);
  if (!server || !canManage)
    return (
      <SettingsContent>
        <SettingsNote>{t(server ? "mobile.server.mcp.unavailable" : "mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  const signInById = new Map((signIns.data ?? []).map((state) => [state.mcpServerId, state]));
  const needsSignInServers = (list.data ?? []).filter(
    (config) => config.transport === "http" && Boolean(signInById.get(config.id)?.needsSignIn),
  );
  const forkHost = isForkHost(serverId);
  return (
    <SettingsContent>
      <AddAction onPress={() => router.push({ pathname: "/server-settings/mcp-server", params: { serverId } })} />
      {needsSignInServers.length > 0 ? (
        <SettingsSection
          title={t("mcp.status.signInNeeded")}
          footer={canRelay ? t("mobile.marketplace.app.signInIntro") : t("mobile.server.mcp.signInOnComputer")}
        >
          {needsSignInServers.map((config) => (
            <SettingsRow
              key={config.id}
              supportingText={mcpServerDetail(config)}
              trailing={<TrailingValue value={t("mcp.panel.signIn")} tone="warning" />}
              accessibilityLabel={t("mcp.panel.signInTo", { name: config.name })}
              onPress={() =>
                router.push({
                  pathname: "/server-settings/mcp-server",
                  params: { serverId, mcpServerId: config.id, ...(canRelay ? { startSignIn: "1" } : {}) },
                })
              }
            >
              <Typography.Paragraph numberOfLines={1} className="text-accent">
                {t("mcp.panel.signInTo", { name: config.name })}
              </Typography.Paragraph>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection
        footer={
          list.isError
            ? errorMessage(list.error, t("mobile.server.mcp.loadFailed"))
            : t("mobile.server.mcp.description")
        }
      >
        {list.isPending && !list.isError ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.mcp.loading")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {list.data?.map((config) => {
          const signInState = signInById.get(config.id);
          const needsSignIn = config.transport === "http" && Boolean(signInState?.needsSignIn);
          const isSignedIn = config.transport === "http" && Boolean(signInState?.signedIn) && !needsSignIn;
          const status = needsSignIn
            ? t("mcp.status.signInNeeded")
            : isSignedIn
              ? t("mobile.server.mcp.signedIn")
              : t(config.enabled ? "mobile.server.mcp.enabled" : "mobile.server.mcp.disabled");
          return (
            <SettingsRow
              key={config.id}
              supportingText={mcpServerDetail(config)}
              trailing={<TrailingValue value={status} tone={needsSignIn ? "warning" : undefined} />}
              accessibilityLabel={t("mobile.server.mcp.rowLabel", { name: config.name, status })}
              onPress={() =>
                router.push({ pathname: "/server-settings/mcp-server", params: { serverId, mcpServerId: config.id } })
              }
            >
              <Typography.Paragraph numberOfLines={1}>{config.name}</Typography.Paragraph>
            </SettingsRow>
          );
        })}
        {list.data?.length === 0 ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.mcp.empty")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {list.isError ? (
          <SettingsRow disclosure={false} disabled={list.isFetching} onPress={() => void list.refetch()}>
            <Typography.Paragraph className="text-accent">{t("mobile.server.mcp.retry")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {forkHost ? <McpChatGrantsSection serverId={serverId} /> : null}
      {forkHost ? (
        <SettingsSection>
          <SettingsRow
            leading={<Link2 size={19} color={muted} strokeWidth={1.8} />}
            supportingText={t("workspace.connections.chatDescription")}
            onPress={() => router.push({ pathname: "/server-settings/connector-access", params: { serverId } })}
          >
            <Typography.Paragraph>{t("workspace.connections.chatTitle")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}

/** Per-agent and per-channel MCP chat grants (`mcp-chat-v1`). */
function McpChatGrantsSection({ serverId }: { serverId: string }) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const { agents } = useMobileWorkspace();
  const { teamApi, channelStore } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const channelState = useSyncExternalStore(
    (listener) => channelStore.subscribe(serverId, listener),
    () => channelStore.get(serverId),
  );
  const targets = useMemo(() => {
    const serverAgents = agents
      .filter((agent) => agent.serverId === serverId)
      .map((agent) => ({
        key: `agent:${agent.id}`,
        label: agent.name,
        target: { kind: "agent", id: agent.id } satisfies McpChatTarget,
      }));
    const serverChannels = channelState.channels
      .filter((channel) => !channel.archived && channel.kind !== "dm" && channel.kind !== "group")
      .map((channel) => ({
        key: `channel:${channel.id}`,
        label: `#${channel.name}`,
        target: { kind: "channel", id: channel.id } satisfies McpChatTarget,
      }));
    return [...serverAgents, ...serverChannels];
  }, [agents, channelState.channels, serverId]);

  const [selectedKey, setSelectedKey] = useState<string>("");
  const currentTarget = targets.find((entry) => entry.key === selectedKey) ?? targets[0] ?? null;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const calls = useMemo(() => hostMcpChatCalls(() => teamApi(serverId)), [teamApi, serverId]);
  const queryKey = queryKeys.serverConnector(
    queryScope,
    serverId,
    `mcp-chat:${currentTarget ? currentTarget.key : "none"}`,
  );
  const snapshot = useQuery({
    queryKey,
    enabled: currentTarget !== null,
    retry: false,
    queryFn: () => {
      if (!currentTarget) return Promise.resolve({ grants: [], connections: [] });
      return calls.get(currentTarget.target);
    },
  });

  if (targets.length === 0) return null;

  const setGrantMode = async (connectionId: string, mode: GrantMode) => {
    if (!currentTarget || !snapshot.data || saving) return;
    setSaving(true);
    setSaveError(null);
    const others = snapshot.data.grants.filter((grant) => grant.connectionId !== connectionId);
    const nextGrants: McpChatGrant[] = mode === "off" ? others : [...others, { connectionId, mode }];
    try {
      const updated = await calls.save(currentTarget.target, nextGrants);
      queryClient.setQueryData(queryKey, updated);
      void haptics.selection();
    } catch (cause) {
      setSaveError(errorMessage(cause, t("mcp.chat.failed")));
      void haptics.notification("error");
    } finally {
      setSaving(false);
    }
  };

  const modeOptions: { value: GrantMode; label: string }[] = [
    { value: "off", label: t("mcp.chat.off") },
    { value: "read", label: t("mcp.chat.read") },
    { value: "write", label: t("mcp.chat.write") },
  ];

  return (
    <SettingsSection
      title={t("mcp.chat.title")}
      footer={
        saveError ??
        (snapshot.isError
          ? errorMessage(snapshot.error, t("mcp.chat.failed"))
          : `${t("mcp.chat.description")} ${t("mcp.chat.readHint")} ${t("mcp.chat.limit")}`)
      }
    >
      {currentTarget ? (
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker<string>
              value={currentTarget.key}
              options={targets.map((entry) => ({ value: entry.key, label: entry.label }))}
              enabled={!saving}
              dark={isDarkTheme(theme)}
              label={t("mcp.chat.title")}
              onChange={(key) => {
                setSelectedKey(key);
                setSaveError(null);
              }}
            />
          }
        >
          <Typography.Paragraph>{t("workspace.routines.agent")}</Typography.Paragraph>
        </SettingsRow>
      ) : null}
      {snapshot.isPending && !snapshot.isError ? (
        <SettingsRow disclosure={false}>
          <Typography.Paragraph className="text-grouped-secondary">
            {t("mobile.server.mcp.loading")}
          </Typography.Paragraph>
        </SettingsRow>
      ) : snapshot.data && snapshot.data.connections.length === 0 ? (
        <SettingsRow disclosure={false}>
          <Typography.Paragraph className="text-grouped-secondary">{t("mcp.chat.empty")}</Typography.Paragraph>
        </SettingsRow>
      ) : (
        snapshot.data?.connections.map((connection) => {
          const mode: GrantMode =
            snapshot.data.grants.find((grant) => grant.connectionId === connection.id)?.mode ?? "off";
          return (
            <SettingsRow
              key={connection.id}
              disclosure={false}
              trailing={
                <SettingsPicker<GrantMode>
                  value={mode}
                  options={modeOptions}
                  enabled={!saving}
                  dark={isDarkTheme(theme)}
                  label={connection.name}
                  onChange={(next) => void setGrantMode(connection.id, next)}
                />
              }
            >
              <Typography.Paragraph numberOfLines={1}>{connection.name}</Typography.Paragraph>
            </SettingsRow>
          );
        })
      )}
    </SettingsSection>
  );
}

/** The "+" of the header: the native toolbar on iOS. */
function AddAction({ onPress }: { onPress: () => void }) {
  const { t } = useText();
  const press = () => {
    void haptics.impact("light");
    onPress();
  };
  if (isAndroid)
    return (
      <AndroidHeaderButton
        placement="right"
        icon={Plus}
        accessibilityLabel={t("mobile.server.mcp.add")}
        onPress={press}
      />
    );
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button
        icon={isIOS ? "plus" : undefined}
        accessibilityLabel={t("mobile.server.mcp.add")}
        onPress={press}
      >
        {isIOS ? undefined : "+"}
      </Stack.Toolbar.Button>
    </Stack.Toolbar>
  );
}
