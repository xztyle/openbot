import type { MessagingConnection, MessagingPlatform } from "@openbot/contracts/ipc";
import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Film from "lucide-react-native/icons/film";
import Link2 from "lucide-react-native/icons/link-2";
import Mail from "lucide-react-native/icons/mail";
import { View } from "react-native";
import { ConnectorLogo } from "@/features/servers/components/connector-logo";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  attentionCount,
  bitwardenStatusKind,
  CONNECTOR_STATUS_KEYS,
  type ConnectorStatus,
  googleFlowStatusKey,
  googleFlowStatusKind,
  MESSAGING_TEXT,
  messagingStatus,
  SERVER_CONNECTOR_IDS,
  SERVER_CONNECTOR_TITLE_KEYS,
  type ServerConnectorId,
  telegramOrchestrator,
  workspaceOrchestrator,
} from "@/features/servers/model/connectors";
import { useServerConnectors } from "@/features/servers/model/use-server-connectors";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { type MobileText, useText } from "@/shared/lib/text";

/** What the list shows for one connector. A connector that the server cannot run has no row. */
interface ConnectorRow {
  id: ServerConnectorId;
  status: ConnectorStatus;
  statusLabel: string;
  summary: string;
}

function messagingSummary(
  { t }: MobileText,
  platform: MessagingPlatform,
  connections: readonly MessagingConnection[],
  agents: readonly MobileAgent[],
): string {
  const attention = attentionCount(platform, connections, agents);
  if (platform === "telegram") {
    const count = connections.length;
    if (attention > 0) return t("mobile.server.connectors.telegram.attention", { count: attention });
    if (count === 0) return t("mobile.server.connectors.telegram.summary");
    return telegramOrchestrator(connections, agents)
      ? t("mobile.server.connectors.telegram.connected", { count })
      : t("mobile.server.connectors.telegram.noAgent", { count });
  }
  const text = MESSAGING_TEXT[platform];
  if (attention > 0) return t(text.attention, { count: attention });
  const [connection, ...others] = connections;
  if (!connection) return t(text.summary);
  if (others.length > 0) return t(text.many, { count: connections.length });
  const workspace = connection.workspaceName;
  return workspaceOrchestrator(connection, agents) ? t(text.connected, { workspace }) : t(text.noAgent, { workspace });
}

function ConnectorRowTile({ id }: { id: ServerConnectorId }) {
  const foreground = useThemeColor("foreground");
  if (id === "google-flow")
    return (
      <View className="items-center justify-center bg-control" style={{ width: 32, height: 32, borderRadius: 9 }}>
        <Film size={18} color={String(foreground)} strokeWidth={1.75} />
      </View>
    );
  return <ConnectorLogo id={id} />;
}

/**
 * Server settings › Connectors: the connectors of a joined server, for an owner or admin. A row that
 * is set up sorts into the first section with its status; the others wait below.
 */
export function ServerConnectorsScreen() {
  const text = useText();
  const { t, format } = text;
  const muted = String(useThemeColor("muted"));
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const {
    server,
    agents,
    connectors,
    onePasswordAvailable,
    bitwardenAvailable,
    googleFlowAvailable,
    forkAdminAvailable,
    messaging,
    github,
    onePassword,
    bitwarden,
    googleFlow,
  } = useServerConnectors(serverId, "all");
  const anyAvailable =
    connectors || onePasswordAvailable || bitwardenAvailable || googleFlowAvailable || forkAdminAvailable;
  if (!server || !anyAvailable)
    return (
      <SettingsContent>
        <SettingsNote>{t(server ? "mobile.server.connectors.unavailable" : "mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );

  const unknown = (id: ServerConnectorId): ConnectorRow => ({
    id,
    status: "unknown",
    statusLabel: t(CONNECTOR_STATUS_KEYS.unknown),
    summary: t("mobile.server.connectors.readFailed"),
  });
  const row = (id: ServerConnectorId): ConnectorRow[] => {
    if (id === "bitwarden") {
      if (!bitwardenAvailable) return [];
      const status = bitwarden.data;
      if (!status) return bitwarden.isError ? [unknown(id)] : [];
      const state = bitwardenStatusKind(status);
      return [
        {
          id,
          status: state,
          statusLabel: t(
            status.connecting
              ? "connector.bitwarden.connecting"
              : status.connected
                ? "connector.bitwarden.connected"
                : "connector.bitwarden.disconnected",
          ),
          summary:
            status.connected && status.serverUrl
              ? t("connector.bitwarden.connectedServer", { server: status.serverUrl })
              : t("connector.bitwarden.descriptionHost", { host: server.name }),
        },
      ];
    }
    if (id === "google-flow") {
      if (!googleFlowAvailable) return [];
      const status = googleFlow.data;
      if (!status) return googleFlow.isError ? [unknown(id)] : [];
      const state = googleFlowStatusKind(status);
      const summary =
        status.state === "connected" && status.credits !== null
          ? t("connector.googleFlow.summaryConnected", {
              account: status.account ?? t("connector.googleFlow.accountUnknown"),
              credits: format.number(status.credits),
            })
          : status.state === "connected" && status.account
            ? status.account
            : t("connector.googleFlow.descriptionHost", { host: server.name });
      return [
        {
          id,
          status: state,
          statusLabel: t(googleFlowStatusKey(status)),
          summary,
        },
      ];
    }
    if (id === "github") {
      if (!connectors) return [];
      const status = github.data;
      if (!status) return github.isError ? [unknown(id)] : [];
      // A host with no GitHub App cannot connect GitHub. The desktop hides it too.
      if (!status.available) return [];
      const state: ConnectorStatus =
        status.state === "connected"
          ? "connected"
          : status.state === "pending"
            ? "connecting"
            : status.state === "expired"
              ? "attention"
              : "idle";
      return [
        {
          id,
          status: state,
          statusLabel: t(
            status.state === "expired" ? "mobile.server.connectors.statusExpired" : CONNECTOR_STATUS_KEYS[state],
          ),
          summary:
            status.state === "connected"
              ? `@${status.login ?? ""}`
              : status.state === "expired"
                ? t("mobile.server.connectors.github.expired")
                : t("mobile.server.connectors.github.summary"),
        },
      ];
    }
    if (id === "onepassword") {
      if (!onePasswordAvailable) return [];
      const status = onePassword.data;
      if (!status) return onePassword.isError ? [unknown(id)] : [];
      const state: ConnectorStatus =
        status.state === "connected" ? "connected" : status.state === "disconnected" ? "idle" : "connecting";
      return [
        {
          id,
          status: state,
          statusLabel: t(CONNECTOR_STATUS_KEYS[state]),
          summary:
            status.state === "connected" && status.loginCount !== null
              ? t("mobile.server.connectors.onePassword.loginCount", { count: status.loginCount })
              : t("mobile.server.connectors.onePassword.summary"),
        },
      ];
    }
    if (!connectors) return [];
    const query = messaging[id];
    const connections = query.data?.connections;
    if (!connections) return query.isError ? [unknown(id)] : [];
    const state = messagingStatus(id, connections, agents);
    return [
      {
        id,
        status: state,
        statusLabel: t(CONNECTOR_STATUS_KEYS[state]),
        summary: messagingSummary(text, id, connections, agents),
      },
    ];
  };
  const rows = SERVER_CONNECTOR_IDS.flatMap(row);
  const waits = (item: ConnectorRow) => item.status === "idle" || item.status === "unavailable";
  const active = rows.filter((item) => !waits(item));
  const idle = rows.filter(waits);
  const loading = [
    messaging.slack,
    messaging.discord,
    messaging.telegram,
    github,
    onePassword,
    bitwarden,
    googleFlow,
  ].some((query) => query.isLoading);
  const item = (entry: ConnectorRow) => (
    <SettingsRow
      key={entry.id}
      leading={<ConnectorRowTile id={entry.id} />}
      supportingText={entry.summary}
      disclosure
      trailing={
        entry.status === "idle" ? undefined : (
          <TrailingValue
            value={entry.statusLabel}
            tone={entry.status === "attention" || entry.status === "unknown" ? "warning" : undefined}
          />
        )
      }
      onPress={() => router.push({ pathname: "/server-settings/connector", params: { serverId, id: entry.id } })}
    >
      <Typography.Paragraph>{t(SERVER_CONNECTOR_TITLE_KEYS[entry.id])}</Typography.Paragraph>
    </SettingsRow>
  );
  return (
    <SettingsContent>
      {loading ? <SettingsNote>{t("mobile.server.connectors.loading")}</SettingsNote> : null}
      {active.length > 0 ? (
        <SettingsSection title={t("mobile.server.connectors.onServer", { name: server.name })}>
          {active.map(item)}
        </SettingsSection>
      ) : null}
      {!loading && idle.length > 0 ? (
        <SettingsSection
          title={t(active.length > 0 ? "mobile.server.connectors.notSetUp" : "mobile.server.connectors.available")}
        >
          {idle.map(item)}
        </SettingsSection>
      ) : null}
      {forkAdminAvailable ? (
        <SettingsSection>
          <SettingsRow
            leading={<Link2 size={19} color={muted} strokeWidth={1.8} />}
            supportingText={t("workspace.connections.chatDescription")}
            onPress={() => router.push({ pathname: "/server-settings/connector-access", params: { serverId } })}
          >
            <Typography.Paragraph>{t("workspace.connections.chatTitle")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            leading={<Mail size={19} color={muted} strokeWidth={1.8} />}
            supportingText={t("workspace.mailboxes.description")}
            onPress={() => router.push({ pathname: "/server-settings/mailboxes", params: { serverId } })}
          >
            <Typography.Paragraph>{t("workspace.mailboxes.title")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}
