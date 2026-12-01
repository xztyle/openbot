import type {
  BitwardenConnectorStatus,
  GoogleFlowConnectorKeysInput,
  GoogleFlowConnectorStatus,
} from "@openbot/contracts/ipc";
import {
  BITWARDEN_CONNECTOR_KEY_LIMIT,
  BITWARDEN_CONNECTOR_PASSWORD_LIMIT,
  BITWARDEN_CONNECTOR_URL_LIMIT,
} from "@openbot/contracts/team-protocol/bitwarden-connector-v1";
import { bitwardenConnectorRequest, googleFlowConnectorRequest } from "@openbot/team-client/team-admin-requests";
import type { UseQueryResult } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";
import { Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Film from "lucide-react-native/icons/film";
import { useState } from "react";
import { Alert, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { ConnectorError, ConnectorHeader } from "@/features/servers/components/connector-header";
import { GitHubConnectorPage } from "@/features/servers/components/github-connector-page";
import { MessagingConnectorPage } from "@/features/servers/components/messaging-connector-page";
import { OnePasswordConnectorPage } from "@/features/servers/components/onepassword-connector-page";
import {
  googleFlowStatusKey,
  googleFlowStatusKind,
  isServerConnectorId,
  SERVER_CONNECTOR_TITLE_KEYS,
} from "@/features/servers/model/connectors";
import { useConnectorAction, useServerConnectors } from "@/features/servers/model/use-server-connectors";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { runTeamRequest } from "@/features/workspace/model/team-request";
import type { MobileServer } from "@/features/workspace/model/workspace-types";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { useText } from "@/shared/lib/text";

const DEFAULT_BITWARDEN_SERVER_URL = "https://vault.bitwarden.com";

/** Server settings › Connectors › one connector of a joined server, for an owner or admin. */
export function ServerConnectorScreen() {
  const { t } = useText();
  const { serverId, id } = useLocalSearchParams<{ serverId: string; id: string }>();
  const {
    server,
    agents,
    connectors,
    onePasswordAvailable,
    bitwardenAvailable,
    googleFlowAvailable,
    messaging,
    github,
    onePassword,
    bitwarden,
    googleFlow,
  } = useServerConnectors(serverId, isServerConnectorId(id) ? id : null);
  const reachable =
    isServerConnectorId(id) &&
    (id === "onepassword"
      ? onePasswordAvailable
      : id === "bitwarden"
        ? bitwardenAvailable
        : id === "google-flow"
          ? googleFlowAvailable
          : connectors);
  if (!server || !reachable)
    return (
      <SettingsContent>
        <SettingsNote>{t(server ? "mobile.server.connectors.unavailable" : "mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  return (
    <>
      <Stack.Screen options={{ title: t(SERVER_CONNECTOR_TITLE_KEYS[id]) }} />
      {id === "github" ? (
        <GitHubConnectorPage server={server} query={github} />
      ) : id === "onepassword" ? (
        <OnePasswordConnectorPage server={server} query={onePassword} />
      ) : id === "bitwarden" ? (
        <BitwardenConnectorPage server={server} query={bitwarden} />
      ) : id === "google-flow" ? (
        <GoogleFlowConnectorPage server={server} query={googleFlow} />
      ) : (
        <MessagingConnectorPage server={server} platform={id} query={messaging[id]} agents={agents} />
      )}
    </>
  );
}

/**
 * Server settings › Connectors › Bitwarden of a joined server (`bitwarden-connector-v1`).
 * Credentials go once to the host; the phone keeps no copy.
 */
function BitwardenConnectorPage({
  server,
  query,
}: {
  server: MobileServer;
  query: UseQueryResult<BitwardenConnectorStatus>;
}) {
  const { t, sourceText, errorMessage } = useText();
  const { teamApi } = useMobileWorkspaceActions();
  const accent = String(useCSSVariable("--openbot-accent"));
  const action = useConnectorAction(query.refetch);
  const [serverUrl, setServerUrl] = useState(DEFAULT_BITWARDEN_SERVER_URL);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [masterPassword, setMasterPassword] = useState("");
  const status = query.data;
  const host = server.name;
  if (!status)
    return (
      <SettingsContent>
        <SettingsNote>
          {query.isError
            ? errorMessage(query.error, t("mobile.server.connectors.readFailed"))
            : t("mobile.server.connectors.loading")}
        </SettingsNote>
      </SettingsContent>
    );

  const statusLabel = t(
    status.connecting
      ? "connector.bitwarden.connecting"
      : status.connected
        ? "connector.bitwarden.connected"
        : "connector.bitwarden.disconnected",
  );
  const failure = action.error
    ? errorMessage(action.error, t("connector.bitwarden.actionFailed"))
    : status.error
      ? sourceText(status.error)
      : query.isError
        ? errorMessage(query.error, t("mobile.server.connectors.readFailed"))
        : null;
  const ready = Boolean(serverUrl.trim() && clientId.trim() && clientSecret.trim() && masterPassword);

  const connect = () => {
    if (!ready || action.busy || status.connecting) return;
    const input = {
      serverUrl: serverUrl.trim(),
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
      masterPassword,
    };
    setClientSecret("");
    setMasterPassword("");
    void action.perform(async () => {
      await runTeamRequest(bitwardenConnectorRequest(teamApi(server.id), "connect", input));
    });
  };

  const disconnectNow = () =>
    void action.perform(async () => {
      await runTeamRequest(bitwardenConnectorRequest(teamApi(server.id), "disconnect"));
    });

  const confirmDisconnect = () =>
    Alert.alert(t("connector.bitwarden.disconnectTitle"), t("connector.bitwarden.disconnectSummary"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("connector.bitwarden.disconnect"), style: "destructive", onPress: disconnectNow },
    ]);

  return (
    <SettingsContent>
      <ConnectorHeader
        id="bitwarden"
        status={statusLabel}
        description={t("connector.bitwarden.descriptionHost", { host })}
      />
      <ConnectorError message={failure} />
      {status.connected ? (
        <>
          <SettingsSection
            title={t("connector.bitwarden.title")}
            footer={`${t("connector.bitwarden.scopeHost", { host })}\n\n${t("connector.bitwarden.sessionHost", { host })}`}
          >
            {status.serverUrl ? (
              <SettingsRow disclosure={false}>
                <Typography.Paragraph>
                  {t("connector.bitwarden.connectedServer", { server: status.serverUrl })}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow
              disclosure={false}
              disabled={action.busy || query.isFetching}
              onPress={() => void query.refetch()}
            >
              <Typography.Paragraph className="text-accent">
                {t("connector.googleFlow.checkAgain")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={action.busy} onPress={confirmDisconnect}>
              <Typography.Paragraph className="text-danger-text">
                {t("connector.bitwarden.disconnect")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </>
      ) : status.connecting ? (
        <SettingsSection footer={t("connector.bitwarden.sessionHost", { host })}>
          <SettingsRow disclosure={false} trailing={<Spinner size="sm" color={accent} />}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("connector.bitwarden.connecting")}
            </Typography.Paragraph>
          </SettingsRow>
          <SettingsRow disclosure={false} disabled={action.busy} onPress={disconnectNow}>
            <Typography.Paragraph className="text-danger-text">{t("common.cancel")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : (
        <>
          <SettingsNote>{t("connector.bitwarden.setupHost", { host })}</SettingsNote>
          <View className="gap-4">
            <SheetFormField
              label={t("connector.bitwarden.serverUrl")}
              placeholder={DEFAULT_BITWARDEN_SERVER_URL}
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="url"
              maxLength={BITWARDEN_CONNECTOR_URL_LIMIT}
              value={serverUrl}
              editable={!action.busy}
              onChangeText={(value) => {
                setServerUrl(value);
                action.reset();
              }}
            />
            <SheetFormField
              label={t("connector.bitwarden.clientId")}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={BITWARDEN_CONNECTOR_KEY_LIMIT}
              value={clientId}
              editable={!action.busy}
              onChangeText={(value) => {
                setClientId(value);
                action.reset();
              }}
            />
            <SheetFormField
              label={t("connector.bitwarden.clientSecret")}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              maxLength={BITWARDEN_CONNECTOR_KEY_LIMIT}
              value={clientSecret}
              editable={!action.busy}
              onChangeText={(value) => {
                setClientSecret(value);
                action.reset();
              }}
            />
            <SheetFormField
              label={t("connector.bitwarden.masterPassword")}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              maxLength={BITWARDEN_CONNECTOR_PASSWORD_LIMIT}
              value={masterPassword}
              editable={!action.busy}
              hint={`${t("connector.bitwarden.scopeHost", { host })} ${t("connector.bitwarden.sessionHost", { host })}`}
              onChangeText={(value) => {
                setMasterPassword(value);
                action.reset();
              }}
            />
          </View>
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={action.busy || !ready} onPress={connect}>
              <Typography.Paragraph className="text-accent">
                {action.busy ? t("connector.bitwarden.connecting") : t("connector.bitwarden.connect")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </>
      )}
    </SettingsContent>
  );
}

/**
 * Server settings › Connectors › Google Flow of a joined server (`google-flow-connector-v1`).
 */
function GoogleFlowConnectorPage({
  server,
  query,
}: {
  server: MobileServer;
  query: UseQueryResult<GoogleFlowConnectorStatus>;
}) {
  const { t, format, sourceText, errorMessage } = useText();
  const { teamApi } = useMobileWorkspaceActions();
  const foreground = useThemeColor("foreground");
  const accent = String(useCSSVariable("--openbot-accent"));
  const action = useConnectorAction(query.refetch);
  const [voiceKey, setVoiceKey] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [transcribeKey, setTranscribeKey] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const status = query.data;
  const host = server.name;
  if (!status)
    return (
      <SettingsContent>
        <SettingsNote>
          {query.isError
            ? errorMessage(query.error, t("mobile.server.connectors.readFailed"))
            : t("mobile.server.connectors.loading")}
        </SettingsNote>
      </SettingsContent>
    );

  const kind = googleFlowStatusKind(status);
  const connected = status.state === "connected";
  const canSignIn = status.state === "not-connected" || status.state === "expired" || status.state === "error";
  const signingIn = status.state === "signing-in";
  const saving = status.state === "saving";
  const manage = status.canManage;
  const addressValue = address ?? status.keys.transcribeUrl ?? "";
  const modelValue = model ?? status.keys.transcribeModel ?? "";
  const extrasDirty =
    Boolean(voiceKey.trim()) ||
    Boolean(transcribeKey.trim()) ||
    (address !== null && address !== (status.keys.transcribeUrl ?? "")) ||
    (model !== null && model !== (status.keys.transcribeModel ?? ""));

  const failure = action.error
    ? errorMessage(action.error, t("connector.googleFlow.actionFailed"))
    : status.error
      ? sourceText(status.error)
      : query.isError
        ? errorMessage(query.error, t("mobile.server.connectors.readFailed"))
        : null;

  const call = (
    route: "refresh" | "signIn" | "cancelSignIn" | "renew" | "signOut" | "saveKeys",
    body?: GoogleFlowConnectorKeysInput,
  ) =>
    void action.perform(async () => {
      await runTeamRequest(googleFlowConnectorRequest(teamApi(server.id), route, body));
    });

  const saveExtras = () => {
    if (!extrasDirty || action.busy || !manage) return;
    const input: GoogleFlowConnectorKeysInput = {};
    if (voiceKey.trim()) input.geminiTts = voiceKey.trim();
    if (transcribeKey.trim()) input.transcribeKey = transcribeKey.trim();
    if (address !== null) input.transcribeUrl = address;
    if (model !== null) input.transcribeModel = model;
    setVoiceKey("");
    setTranscribeKey("");
    setAddress(null);
    setModel(null);
    call("saveKeys", input);
  };

  const confirmSignOut = () =>
    Alert.alert(t("connector.googleFlow.signOutTitle"), t("connector.googleFlow.signOutSummary"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("connector.googleFlow.signOut"), style: "destructive", onPress: () => call("signOut") },
    ]);

  return (
    <SettingsContent>
      <View className="items-center gap-2 px-4">
        <View className="items-center justify-center bg-control" style={{ width: 64, height: 64, borderRadius: 18 }}>
          <Film size={35} color={String(foreground)} strokeWidth={1.75} />
        </View>
        <Typography.Heading type="h4" align="center" className="mt-1">
          {t("connector.googleFlow.title")}
        </Typography.Heading>
        <Typography.Paragraph
          type="body-xs"
          align="center"
          className={kind === "attention" ? "text-warning-text" : "text-grouped-secondary"}
        >
          {t(googleFlowStatusKey(status))}
        </Typography.Paragraph>
        <Typography.Paragraph type="body-sm" align="center" className="text-grouped-secondary">
          {t("connector.googleFlow.descriptionHost", { host })}
        </Typography.Paragraph>
      </View>
      <ConnectorError message={failure} />
      {status.state === "unavailable" ? (
        <SettingsNote>{t("connector.googleFlow.notInstalled")}</SettingsNote>
      ) : (
        <>
          <SettingsSection
            title={t("connector.googleFlow.accountTitle")}
            footer={manage ? t("connector.googleFlow.accountDescription") : t("connector.googleFlow.ownerOnly")}
          >
            <SettingsRow
              disclosure={false}
              trailing={
                <Typography.Paragraph numberOfLines={1} className="shrink text-grouped-secondary">
                  {status.account ??
                    t(
                      connected
                        ? "connector.googleFlow.accountUnknown"
                        : status.state === "checking"
                          ? "connector.googleFlow.checking"
                          : signingIn || saving
                            ? "connector.googleFlow.signingIn"
                            : "connector.googleFlow.disconnected",
                    )}
                </Typography.Paragraph>
              }
            >
              <Typography.Paragraph>{t("connector.googleFlow.account")}</Typography.Paragraph>
            </SettingsRow>
            {connected ? (
              <SettingsRow
                disclosure={false}
                trailing={
                  <Typography.Paragraph className="text-grouped-secondary">
                    {status.credits === null
                      ? t("connector.googleFlow.creditsUnknown")
                      : t("connector.googleFlow.creditsValue", { credits: format.number(status.credits) })}
                  </Typography.Paragraph>
                }
              >
                <Typography.Paragraph>{t("connector.googleFlow.credits")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
            {connected ? (
              <SettingsRow disclosure={false} disabled={action.busy} onPress={() => call("refresh")}>
                <Typography.Paragraph className="text-accent">
                  {t("connector.googleFlow.checkAgain")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            {manage && canSignIn ? (
              <SettingsRow disclosure={false} disabled={action.busy} onPress={() => call("signIn")}>
                <Typography.Paragraph className="text-accent">
                  {t(
                    status.state === "not-connected"
                      ? "connector.googleFlow.signIn"
                      : "connector.googleFlow.signInAgain",
                  )}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            {manage && (connected || status.state === "expired") ? (
              <SettingsRow disclosure={false} disabled={action.busy} onPress={() => call("renew")}>
                <Typography.Paragraph className="text-accent">{t("connector.googleFlow.renew")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
          {signingIn || saving ? (
            <SettingsSection
              title={t("connector.googleFlow.signInTitle")}
              footer={t(saving ? "connector.googleFlow.savingHelp" : "connector.googleFlow.signInNoView")}
            >
              <SettingsRow disclosure={false} trailing={<Spinner size="sm" color={accent} />}>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("connector.googleFlow.signingIn")}
                </Typography.Paragraph>
              </SettingsRow>
              {manage && signingIn ? (
                <SettingsRow disclosure={false} disabled={action.busy} onPress={() => call("cancelSignIn")}>
                  <Typography.Paragraph className="text-danger-text">{t("common.cancel")}</Typography.Paragraph>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          ) : null}
          <SettingsSection
            title={t("connector.googleFlow.extrasTitle")}
            footer={t("connector.googleFlow.extrasDescription")}
          >
            <SettingsRow
              disclosure={false}
              trailing={
                <Typography.Paragraph className="text-grouped-secondary">
                  {t(status.keys.geminiTts ? "connector.googleFlow.keySaved" : "connector.googleFlow.keyNotSet")}
                </Typography.Paragraph>
              }
            >
              <Typography.Paragraph>{t("connector.googleFlow.geminiKey")}</Typography.Paragraph>
            </SettingsRow>
            {manage && status.keys.geminiTts ? (
              <SettingsRow
                disclosure={false}
                disabled={action.busy}
                onPress={() => call("saveKeys", { geminiTts: "" })}
              >
                <Typography.Paragraph className="text-danger-text">
                  {t("connector.googleFlow.remove")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow
              disclosure={false}
              trailing={
                <Typography.Paragraph className="text-grouped-secondary">
                  {t(status.keys.transcribeKey ? "connector.googleFlow.keySaved" : "connector.googleFlow.keyNotSet")}
                </Typography.Paragraph>
              }
            >
              <Typography.Paragraph>{t("connector.googleFlow.transcribeKey")}</Typography.Paragraph>
            </SettingsRow>
            {manage && status.keys.transcribeKey ? (
              <SettingsRow
                disclosure={false}
                disabled={action.busy}
                onPress={() => call("saveKeys", { transcribeKey: "" })}
              >
                <Typography.Paragraph className="text-danger-text">
                  {t("connector.googleFlow.remove")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
          {manage ? (
            <>
              <View className="gap-4">
                <SheetFormField
                  label={t("connector.googleFlow.geminiKey")}
                  hint={t("connector.googleFlow.voicesDescription")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  maxLength={512}
                  editable={!action.busy}
                  value={voiceKey}
                  onChangeText={setVoiceKey}
                />
                <SheetFormField
                  label={t("connector.googleFlow.transcribeUrl")}
                  hint={t("connector.googleFlow.transcribeDescription")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  inputMode="url"
                  maxLength={2_048}
                  editable={!action.busy}
                  value={addressValue}
                  onChangeText={setAddress}
                />
                <SheetFormField
                  label={t("connector.googleFlow.transcribeKey")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  maxLength={512}
                  editable={!action.busy}
                  value={transcribeKey}
                  onChangeText={setTranscribeKey}
                />
                <SheetFormField
                  label={t("connector.googleFlow.transcribeModel")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={512}
                  editable={!action.busy}
                  value={modelValue}
                  onChangeText={setModel}
                />
              </View>
              <SettingsSection>
                <SettingsRow disclosure={false} disabled={action.busy || !extrasDirty} onPress={saveExtras}>
                  <Typography.Paragraph className="text-accent">{t("connector.googleFlow.save")}</Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>
            </>
          ) : null}
          <SettingsNote>{`${t("connector.googleFlow.privacy")}\n\n${t("connector.googleFlow.unofficial")}`}</SettingsNote>
          {manage && (connected || status.state === "expired") ? (
            <SettingsSection>
              <SettingsRow disclosure={false} disabled={action.busy} onPress={confirmSignOut}>
                <Typography.Paragraph className="text-danger-text">
                  {t("connector.googleFlow.signOut")}
                </Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}
        </>
      )}
    </SettingsContent>
  );
}
