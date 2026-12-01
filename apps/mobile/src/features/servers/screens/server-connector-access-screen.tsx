import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  CONNECTOR_INBOX_SCHEMES,
  CONNECTOR_INBOX_SECRET_LIMIT,
  CONNECTOR_TOKEN_LABEL_LIMIT,
  type ConnectorInbox,
  type ConnectorInboxScheme,
  type CreatedConnectorToken,
} from "@openbot/contracts/team-protocol/connector-access-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostConnectorAccessCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Stack, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useMemo, useState } from "react";
import { Alert, View } from "react-native";
import { useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspace, useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const SCHEME_LABEL = {
  openbot: "workspace.connections.scheme.openbot",
  stripe: "workspace.connections.scheme.stripe",
  hotmart: "workspace.connections.scheme.hotmart",
  youtube: "workspace.connections.scheme.youtube",
} as const satisfies Record<ConnectorInboxScheme, MobileTextKey>;

const SCHEME_HINT = {
  openbot: "workspace.connections.hint.openbot",
  stripe: "workspace.connections.hint.stripe",
  hotmart: "workspace.connections.hint.hotmart",
  youtube: "workspace.connections.hint.youtube",
} as const satisfies Record<ConnectorInboxScheme, MobileTextKey>;

/**
 * Server settings › Connectors › Chat apps & webhooks (`connector-access-v1`):
 * MCP access links, webhook senders, and connector gateway status.
 */
export function ServerConnectorAccessScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { servers } = useMobileWorkspace();
  const { teamApi, isForkHost } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const server = servers.find((candidate) => candidate.id === serverId);
  const available = Boolean(server && showsOnline(server) && canAdministerServer(server.role) && isForkHost(serverId));
  const calls = useMemo(() => hostConnectorAccessCalls(() => teamApi(serverId)), [teamApi, serverId]);
  const queryKey = queryKeys.serverConnector(queryScope, serverId, "connector-access");
  const accessQuery = useQuery({
    queryKey,
    enabled: available,
    retry: false,
    queryFn: () => calls.state(),
  });

  const [showTechnical, setShowTechnical] = useState(false);
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState<CreatedConnectorToken | null>(null);
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [scheme, setScheme] = useState<ConnectorInboxScheme>("openbot");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedNote, setCopiedNote] = useState<string | null>(null);

  if (!server || !available)
    return (
      <SettingsContent>
        <Stack.Screen options={{ title: t("workspace.connections.chatTitle") }} />
        <SettingsNote>{t(server ? "mobile.server.connectors.unavailable" : "mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );

  const state = accessQuery.data;
  if (!state)
    return (
      <SettingsContent>
        <Stack.Screen options={{ title: t("workspace.connections.chatTitle") }} />
        <SettingsNote>
          {accessQuery.isError
            ? errorMessage(accessQuery.error, t("workspace.connections.failed"))
            : t("mobile.server.connectors.loading")}
        </SettingsNote>
      </SettingsContent>
    );

  const gatewayReady = state.gateway.listening && Boolean(state.gateway.publicUrl);
  const when = (time: number) => format.date(new Date(time), { dateStyle: "medium", timeStyle: "short" });
  const hookUrl = (inbox: ConnectorInbox) =>
    state.gateway.publicUrl ? `${state.gateway.publicUrl}/hooks/${inbox.routeId}` : null;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setCopiedNote(null);
    try {
      await action();
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("workspace.connections.failed")));
      void haptics.notification("error");
    } finally {
      setBusy(false);
    }
  }

  const copyValue = (value: string) =>
    void Clipboard.setStringAsync(value).then(
      () => {
        setCopiedNote(t("workspace.connections.copied"));
        void haptics.notification("success");
      },
      () => undefined,
    );

  const createLink = () => {
    const trimmed = label.trim();
    if (!trimmed || !gatewayReady) return;
    void run(async () => {
      const result = await calls.createToken(trimmed);
      queryClient.setQueryData(queryKey, result.state);
      setCreated(result);
      setLabel("");
    });
  };

  const confirmRevoke = (id: string) =>
    Alert.alert(t("workspace.connections.revokeTitle"), t("workspace.connections.revokeDescription"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("workspace.connections.revoke"),
        style: "destructive",
        onPress: () =>
          void run(async () => {
            const next = await calls.revokeToken(id);
            queryClient.setQueryData(queryKey, next);
          }),
      },
    ]);

  const startEditInbox = (inbox: ConnectorInbox) => {
    if (editingRouteId === inbox.routeId) {
      setEditingRouteId(null);
      setSecret("");
      setError(null);
      return;
    }
    setEditingRouteId(inbox.routeId);
    setScheme(inbox.scheme);
    setSecret("");
    setError(null);
  };

  const editingInbox = state.inboxes.find((inbox) => inbox.routeId === editingRouteId) ?? null;
  const secretNeeded =
    editingInbox !== null &&
    scheme !== "openbot" &&
    !(editingInbox.scheme === scheme && editingInbox.hasSecret) &&
    secret.trim() === "";

  const saveSender = () => {
    if (!editingInbox || secretNeeded) return;
    void run(async () => {
      const next = await calls.setSender({
        routeId: editingInbox.routeId,
        scheme,
        ...(secret.trim() ? { secret: secret.trim() } : {}),
      });
      queryClient.setQueryData(queryKey, next);
      setEditingRouteId(null);
      setSecret("");
    });
  };

  const schemeOptions = CONNECTOR_INBOX_SCHEMES.map((value) => ({
    value,
    label: t(SCHEME_LABEL[value]),
  }));

  return (
    <SettingsContent>
      <Stack.Screen options={{ title: t("workspace.connections.chatTitle") }} />
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
      {copiedNote ? (
        <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
          {copiedNote}
        </Typography.Paragraph>
      ) : null}

      <SettingsSection
        title={t("workspace.connections.gatewayStatus")}
        footer={gatewayReady ? (state.gateway.publicUrl ?? undefined) : t("workspace.connections.gatewayOff")}
      >
        <SettingsRow
          disclosure={false}
          trailing={
            <TrailingValue
              value={t(gatewayReady ? "workspace.mailboxes.statusOn" : "workspace.connections.statusOff")}
              tone={gatewayReady ? undefined : "warning"}
            />
          }
        >
          <Typography.Paragraph>{t("workspace.connections.gatewayStatus")}</Typography.Paragraph>
        </SettingsRow>
        {!gatewayReady ? (
          <SettingsRow
            disclosure={false}
            expanded={showTechnical}
            supportingText={showTechnical ? t("workspace.connections.gatewayOffDetails") : undefined}
            onPress={() => setShowTechnical((current) => !current)}
          >
            <Typography.Paragraph className="text-accent">{t("workspace.connections.technical")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>

      {created ? (
        <SettingsSection
          title={t("workspace.connections.createdTitle")}
          footer={t("workspace.connections.createdDescription")}
        >
          <SettingsRow
            disclosure={false}
            supportingText={t(created.url ? "workspace.connections.link" : "workspace.connections.token")}
            trailing={
              <Typography.Paragraph className="text-accent">{t("workspace.connections.copyLink")}</Typography.Paragraph>
            }
            onPress={() => copyValue(created.url ?? created.token)}
          >
            <Typography.Paragraph selectable numberOfLines={3}>
              {created.url ?? created.token}
            </Typography.Paragraph>
          </SettingsRow>
          <SettingsRow disclosure={false} onPress={() => setCreated(null)}>
            <Typography.Paragraph className="text-grouped-secondary">{t("common.close")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("workspace.connections.chatTitle")} footer={t("workspace.connections.chatDescription")}>
        {state.tokens.length === 0 ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("workspace.connections.noLinks")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : (
          state.tokens.map((token) => (
            <SettingsRow
              key={token.id}
              disclosure={false}
              disabled={busy}
              supportingText={
                token.lastUsedAt === null
                  ? t("workspace.connections.neverUsed", { time: when(token.createdAt) })
                  : t("workspace.connections.lastUsed", { time: when(token.lastUsedAt) })
              }
              trailing={
                <Typography.Paragraph className="text-danger-text">
                  {t("workspace.connections.revoke")}
                </Typography.Paragraph>
              }
              onPress={() => confirmRevoke(token.id)}
            >
              <Typography.Paragraph numberOfLines={1}>{token.label}</Typography.Paragraph>
            </SettingsRow>
          ))
        )}
      </SettingsSection>

      {gatewayReady ? (
        <View className="gap-4">
          <SheetFormField
            label={t("workspace.connections.newLink")}
            placeholder={t("workspace.connections.labelPlaceholder")}
            hint={t("workspace.connections.newLinkDescription")}
            maxLength={CONNECTOR_TOKEN_LABEL_LIMIT}
            editable={!busy}
            value={label}
            onChangeText={setLabel}
          />
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={busy || !label.trim()} onPress={createLink}>
              <Typography.Paragraph className="text-accent">{t("workspace.connections.create")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </View>
      ) : null}

      <SettingsSection
        title={t("workspace.connections.hooksTitle")}
        footer={t("workspace.connections.hooksDescription")}
      >
        {state.inboxes.length === 0 ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("workspace.connections.hooksEmpty")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : (
          state.inboxes.map((inbox) => {
            const url = hookUrl(inbox);
            const editing = editingRouteId === inbox.routeId;
            const summary = t("workspace.connections.inboxLine", {
              owner: inbox.ownerName,
              sender: t(SCHEME_LABEL[inbox.scheme]),
            });
            const lastEvent =
              inbox.lastEventAt !== null
                ? t("workspace.connections.lastEvent", {
                    time: when(inbox.lastEventAt),
                    status: String(inbox.lastStatus ?? ""),
                  })
                : null;
            return (
              <View key={inbox.routeId}>
                <SettingsRow
                  disclosure={false}
                  expanded={editing}
                  supportingText={lastEvent ? `${summary} · ${lastEvent}` : summary}
                  trailing={
                    <Typography.Paragraph className="text-accent">
                      {t(editing ? "common.cancel" : "workspace.connections.sender")}
                    </Typography.Paragraph>
                  }
                  onPress={() => startEditInbox(inbox)}
                >
                  <Typography.Paragraph numberOfLines={1}>{inbox.routineName}</Typography.Paragraph>
                </SettingsRow>
                {url ? (
                  <SettingsRow disclosure={false} onPress={() => copyValue(url)}>
                    <Typography.Paragraph className="text-accent">
                      {t("workspace.connections.copyUrl")}
                    </Typography.Paragraph>
                  </SettingsRow>
                ) : null}
              </View>
            );
          })
        )}
      </SettingsSection>

      {editingInbox ? (
        <View className="gap-4">
          <SettingsSection title={editingInbox.routineName} footer={t(SCHEME_HINT[scheme])}>
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker<ConnectorInboxScheme>
                  value={scheme}
                  options={schemeOptions}
                  enabled={!busy}
                  dark={isDarkTheme(theme)}
                  label={t("workspace.connections.sender")}
                  onChange={setScheme}
                />
              }
            >
              <Typography.Paragraph>{t("workspace.connections.sender")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
          {scheme !== "openbot" ? (
            <SheetFormField
              label={t("workspace.connections.secret")}
              placeholder={editingInbox.hasSecret ? t("workspace.connections.secretKept") : undefined}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              maxLength={CONNECTOR_INBOX_SECRET_LIMIT}
              editable={!busy}
              value={secret}
              onChangeText={setSecret}
            />
          ) : null}
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={busy || secretNeeded} onPress={saveSender}>
              <Typography.Paragraph className="text-accent">{t("workspace.connections.save")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </View>
      ) : null}
    </SettingsContent>
  );
}
