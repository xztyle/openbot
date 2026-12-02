import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type McpKeyValue,
  type McpServerConfig,
  type McpTestResult,
  type McpTransport,
  relayCallbackQuery,
} from "@openbot/contracts/ipc";
import { MCP_SIGN_IN_APP_CAPABILITY } from "@openbot/contracts/team-protocol/mcp-sign-in-app-v1";
import { matchingSourceKeys } from "@openbot/i18n/source";
import { mcpSignInApp, removeMcpSignInApp, saveMcpSignInApp } from "@openbot/team-client/team-admin-requests";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import X from "lucide-react-native/icons/x";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Alert, Linking, type TextInputProps, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  type McpServerDraft,
  mcpServerConfig,
  mcpServerDraft,
  mcpServerDraftChanged,
  mcpServerDraftErrors,
} from "@/features/servers/model/mcp-server-draft";
import { relayPage } from "@/features/servers/model/provider-admin";
import { useServerMcp } from "@/features/servers/model/use-server-mcp";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { runTeamRequest } from "@/features/workspace/model/team-request";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

/** The host answers that the server wants a sign-in. */
const SIGN_IN_ERRORS = new Set([
  "error.backend.mcpSignInRequired",
  "error.backend.mcpSignInOnHost",
  "error.backend.mcpSignInTimedOut",
  "error.mcp.signInOnHost",
]);

const RELAY_POLL_MS = 1_000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, RELAY_POLL_MS));

// Code, paths and addresses, the same in each language. The desktop form shows the same examples.
const COMMAND_PLACEHOLDER = "openai-dev-mcp";
const WORKING_DIRECTORY_PLACEHOLDER = "~/code";
const URL_PLACEHOLDER = "https://mcp.example.com/mcp";

type TestState = { status: "testing" } | { status: "done"; result: McpTestResult };
type RelayPurpose = "signIn" | "test" | "save";
type RelayState =
  | { phase: "idle" }
  | { phase: "starting"; purpose: RelayPurpose }
  | { phase: "waiting"; flowId: string; purpose: RelayPurpose }
  | { phase: "signIn"; flowId: string; purpose: RelayPurpose; url: string; state: string | null; paste: boolean };

function isSignInError(error: string | undefined): boolean {
  if (!error) return false;
  const key = matchingSourceKeys(error)[0];
  return Boolean(key && SIGN_IN_ERRORS.has(key));
}

function headersChanged(left: readonly McpKeyValue[], right: readonly McpKeyValue[]): boolean {
  if (left.length !== right.length) return true;
  return left.some((item, index) => item.key !== right[index]?.key || item.value !== right[index]?.value);
}

/**
 * Server sheet > MCP servers > one server, or a new one without `mcpServerId`. The header action
 * saves it. A saved server turns on and off at once, and can be tested, signed in/out and removed.
 */
export function ServerMcpServerScreen() {
  const { t } = useText();
  const { serverId, mcpServerId, startSignIn } = useLocalSearchParams<{
    serverId: string;
    mcpServerId?: string;
    startSignIn?: string;
  }>();
  const mcp = useServerMcp(serverId);
  const saved = mcpServerId ? mcp.list.data?.find((config) => config.id === mcpServerId) : undefined;
  if (!mcp.server || !mcp.canManage || (mcpServerId && !saved))
    return (
      <SettingsContent>
        <SettingsNote>
          {!mcp.server
            ? t("mobile.server.unavailable")
            : !mcp.canManage
              ? t("mobile.server.mcp.unavailable")
              : mcp.list.isPending && !mcp.list.isError
                ? t("mobile.server.mcp.loading")
                : t("mobile.server.mcp.gone")}
        </SettingsNote>
      </SettingsContent>
    );
  return (
    <McpServerForm
      key={saved?.id ?? "new"}
      serverId={serverId}
      saved={saved}
      mcp={mcp}
      autoStartSignIn={startSignIn === "1"}
    />
  );
}

function McpServerForm({
  serverId,
  saved,
  mcp,
  autoStartSignIn,
}: {
  serverId: string;
  saved: McpServerConfig | undefined;
  mcp: ReturnType<typeof useServerMcp>;
  autoStartSignIn: boolean;
}) {
  const { t, sourceText, errorMessage } = useText();
  const { theme } = useUniwind();
  const accent = String(useCSSVariable("--openbot-accent"));
  const canRelay = useMobileWorkspaceSelector((workspace) => workspace.canRelayMcpSignIn(serverId));
  const {
    saveMcpServer,
    removeMcpServer,
    setMcpServerEnabled,
    testMcpServer,
    signOutMcpServer,
    mcpSignInRelay,
    hasServerCapability,
  } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const signInAppSupported = hasServerCapability(serverId, MCP_SIGN_IN_APP_CAPABILITY);
  const { action, perform, setList, setSignIns } = mcp;
  const [draft, setDraft] = useState<McpServerDraft>(() => mcpServerDraft(saved));
  // A new server keeps its switch in the draft. A saved one turns on and off at once.
  const [newEnabled, setNewEnabled] = useState(true);
  const [test, setTest] = useState<TestState | null>(null);
  const [relayState, setRelayState] = useState<RelayState>({ phase: "idle" });
  const [pasteAddress, setPasteAddress] = useState("");
  const [submittingPaste, setSubmittingPaste] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);
  // Each test and each edit makes the result of an older test stale.
  const testRun = useRef(0);
  const activeFlow = useRef<string | null>(null);
  const relayBusyRef = useRef(false);
  const cancelledStartRef = useRef(false);
  const pasteBusyRef = useRef(false);
  const autoStartedRef = useRef(false);
  const mounted = useRef(true);
  // Navigation runs a render later, once the guard below reads `leaving`.
  const [leaving, setLeaving] = useState(false);
  // The list without a removed server. It is shown after this page goes, so the page does not say "gone".
  const removedList = useRef<McpServerConfig[] | null>(null);
  const showList = useRef(setList);
  showList.current = setList;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const flowId = activeFlow.current;
      activeFlow.current = null;
      if (flowId)
        void mcpSignInRelay(serverId)
          .cancel(flowId)
          .catch(() => undefined);
    };
  }, [mcpSignInRelay, serverId]);
  useEffect(() => {
    if (!leaving) return;
    router.back();
    const list = removedList.current;
    removedList.current = null;
    if (list) void showList.current(list);
  }, [leaving]);
  const enabled = saved?.enabled ?? newEnabled;
  const config = mcpServerConfig(draft, saved?.id ?? "", enabled);
  const errors = mcpServerDraftErrors(config);
  const valid = !errors.name && !errors.command && !errors.url;
  const dirty = mcpServerDraftChanged(draft, saved);
  const signInState = saved ? mcp.signIns.data?.find((state) => state.mcpServerId === saved.id) : undefined;
  const needsSignIn = saved?.transport === "http" && Boolean(signInState?.needsSignIn);
  const signedIn = saved?.transport === "http" && Boolean(signInState?.signedIn) && !needsSignIn;
  const canRelayConfig = canRelay && draft.transport === "http";
  const relayActive = relayState.phase !== "idle";
  const busy = action.isPending || test?.status === "testing" || relayActive;

  // Discard turns prevention off before it repeats the action, so the hook does not warn.
  const [discarding, setDiscarding] = useState(false);
  usePreventRemove(!discarding && (dirty || action.isPending) && !leaving, ({ repeat }) => {
    if (action.isPending) return;
    void haptics.notification("warning");
    Alert.alert(t("mobile.agent.discard.title"), t("mobile.agent.discard.body"), [
      { text: t("mobile.agent.discard.keepEditing"), style: "cancel" },
      {
        text: t("mobile.agent.discard.discard"),
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  function edit(change: Partial<McpServerDraft>) {
    setDraft((current) => ({ ...current, ...change }));
    // A result describes the settings that were tested.
    testRun.current += 1;
    setTest(null);
    setRelayError(null);
    if (action.error) action.reset();
  }

  async function startRelaySignIn(target: McpServerConfig, purpose: RelayPurpose) {
    if (relayBusyRef.current || activeFlow.current !== null || relayState.phase !== "idle") return;
    relayBusyRef.current = true;
    cancelledStartRef.current = false;
    setRelayError(null);
    setPasteAddress("");
    setRelayState({ phase: "starting", purpose });
    void haptics.selection();
    const relay = mcpSignInRelay(serverId);
    let flowId: string;
    try {
      flowId = await relay.start(target);
    } catch (cause) {
      relayBusyRef.current = false;
      if (!mounted.current) return;
      void haptics.notification("error");
      setRelayState({ phase: "idle" });
      setRelayError(errorMessage(cause, t("mobile.chat.mcpSignIn.signInFailed")));
      return;
    }
    relayBusyRef.current = false;
    if (!mounted.current || cancelledStartRef.current) {
      if (mounted.current) setRelayState({ phase: "idle" });
      await relay.cancel(flowId).catch(() => undefined);
      return;
    }
    activeFlow.current = flowId;
    setRelayState({ phase: "waiting", flowId, purpose });
    try {
      let opened = false;
      while (mounted.current && activeFlow.current === flowId) {
        const status = await relay.status(flowId);
        if (!mounted.current || activeFlow.current !== flowId) return;
        if (status.result) {
          activeFlow.current = null;
          setRelayState({ phase: "idle" });
          setPasteAddress("");
          if (status.result.error) {
            void haptics.notification("error");
            setRelayError(sourceText(status.result.error));
            setTest({ status: "done", result: status.result });
            return;
          }
          setTest({ status: "done", result: status.result });
          void queryClient.invalidateQueries({ queryKey: queryKeys.mcpSignIns(queryScope, serverId) });
          void mcp.signIns.refetch();
          if (purpose === "save") {
            const stored = await perform(async () => {
              await setList(await saveMcpServer(target, serverId));
            });
            if (stored && mounted.current) setLeaving(true);
            return;
          }
          void haptics.notification("success");
          return;
        }
        if (!opened && status.authorizeUrl) {
          const page = relayPage(status.authorizeUrl);
          if ("error" in page) throw new Error(t(page.error));
          opened = true;
          setRelayState({ phase: "signIn", flowId, purpose, url: page.url, state: page.state, paste: page.paste });
          await Linking.openURL(page.url).catch(() => setRelayError(t("mobile.marketplace.app.openFailed")));
        }
        await pause();
      }
    } catch (cause) {
      if (activeFlow.current === flowId) {
        activeFlow.current = null;
        await relay.cancel(flowId).catch(() => undefined);
      }
      if (!mounted.current) return;
      void haptics.notification("error");
      setRelayState({ phase: "idle" });
      setRelayError(errorMessage(cause, t("mobile.chat.mcpSignIn.signInFailed")));
    }
  }

  async function cancelRelaySignIn() {
    cancelledStartRef.current = true;
    const flowId = activeFlow.current;
    activeFlow.current = null;
    setRelayState({ phase: "idle" });
    setPasteAddress("");
    setRelayError(null);
    void haptics.selection();
    if (flowId)
      await mcpSignInRelay(serverId)
        .cancel(flowId)
        .catch(() => undefined);
  }

  async function submitRelayPaste() {
    if (pasteBusyRef.current || relayState.phase !== "signIn") return;
    const query = relayCallbackQuery(pasteAddress, relayState.state);
    if (query === null) {
      setRelayError(t("mobile.marketplace.app.pasteInvalid"));
      return;
    }
    pasteBusyRef.current = true;
    setSubmittingPaste(true);
    setRelayError(null);
    void haptics.selection();
    try {
      await mcpSignInRelay(serverId).complete(relayState.flowId, query);
    } catch (cause: unknown) {
      void haptics.notification("error");
      if (mounted.current) setRelayError(errorMessage(cause, t("mobile.chat.mcpSignIn.signInFailed")));
    } finally {
      pasteBusyRef.current = false;
      if (mounted.current) setSubmittingPaste(false);
    }
  }

  // Trigger sign-in once when navigated from a "Sign in to ..." shortcut on ServerMcpScreen.
  const startRelayRef = useRef(startRelaySignIn);
  startRelayRef.current = startRelaySignIn;
  useEffect(() => {
    if (!autoStartSignIn || autoStartedRef.current || !saved || !canRelayConfig || signedIn || !valid) return;
    autoStartedRef.current = true;
    void startRelayRef.current(config, "signIn");
  }, [autoStartSignIn, saved, canRelayConfig, signedIn, valid, config]);

  function save() {
    const endpointChanged =
      !saved ||
      saved.transport !== config.transport ||
      saved.url !== config.url ||
      headersChanged(saved.headers, config.headers);
    if (canRelayConfig && (endpointChanged || needsSignIn)) {
      if (test?.status === "done" && isSignInError(test.result.error ?? undefined)) {
        void startRelaySignIn(config, "save");
        return;
      }
      if (test?.status !== "done" || test.result.error) {
        const run = ++testRun.current;
        setTest({ status: "testing" });
        setRelayError(null);
        void testMcpServer(config, serverId)
          .then((result) => {
            if (run !== testRun.current || !mounted.current) return;
            setTest({ status: "done", result });
            if (isSignInError(result.error ?? undefined)) {
              void startRelaySignIn(config, "save");
              return;
            }
            void perform(async () => {
              await setList(await saveMcpServer(config, serverId));
            }).then((done) => {
              if (done && mounted.current) setLeaving(true);
            });
          })
          .catch(() => {
            if (run !== testRun.current || !mounted.current) return;
            setTest(null);
            // Save even if a temporarily unreachable server failed the preflight test, matching desktop.
            void perform(async () => {
              await setList(await saveMcpServer(config, serverId));
            }).then((done) => {
              if (done && mounted.current) setLeaving(true);
            });
          });
        return;
      }
    }
    void perform(async () => {
      await setList(await saveMcpServer(config, serverId));
    }).then((done) => {
      if (done) setLeaving(true);
    });
  }

  function runTest() {
    if (busy || !valid) return;
    const run = ++testRun.current;
    setTest({ status: "testing" });
    setRelayError(null);
    testMcpServer(config, serverId)
      .then((result) => {
        if (run !== testRun.current || !mounted.current) return;
        if (isSignInError(result.error ?? undefined) && canRelayConfig) {
          setTest({ status: "done", result });
          void startRelaySignIn(config, "test");
          return;
        }
        void haptics.notification(result.error ? "error" : "success");
        setTest({ status: "done", result });
      })
      .catch((cause: unknown) => {
        if (run !== testRun.current || !mounted.current) return;
        void haptics.notification("error");
        setTest({
          status: "done",
          result: { toolCount: 0, error: errorMessage(cause, t("mobile.server.mcp.testFailed")) },
        });
      });
  }

  function testMessage(state: TestState): string {
    if (state.status === "testing") return t("mobile.server.mcp.testing");
    const { error, toolCount } = state.result;
    if (!error) return t("mobile.server.mcp.connected", { count: toolCount });
    if (isSignInError(error)) {
      return canRelayConfig ? sourceText(error) : t("mobile.server.mcp.signInOnComputer");
    }
    return sourceText(error);
  }

  const locked = action.isPending || relayActive;
  const relaySection =
    relayState.phase === "starting" || relayState.phase === "waiting" ? (
      <SettingsSection title={t("mcp.panel.signIn")} footer={relayError ?? t("mobile.marketplace.app.signInIntro")}>
        <SettingsRow disclosure={false} trailing={<Spinner size="sm" color={accent} />}>
          <Typography.Paragraph className="text-grouped-secondary">
            {t("mobile.marketplace.app.waiting")}
          </Typography.Paragraph>
        </SettingsRow>
        <SettingsRow disclosure={false} onPress={() => void cancelRelaySignIn()}>
          <Typography.Paragraph className="text-danger-text">{t("mcp.panel.cancelSignIn")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    ) : relayState.phase === "signIn" ? (
      <View className="gap-4">
        <SettingsSection
          title={t("mcp.panel.signIn")}
          footer={
            relayError ??
            (relayState.paste ? t("mobile.marketplace.app.pasteHint") : t("mobile.marketplace.app.signInIntro"))
          }
        >
          <SettingsRow
            disclosure={false}
            onPress={() => {
              void haptics.selection();
              void Linking.openURL(relayState.url).catch(() => setRelayError(t("mobile.marketplace.app.openFailed")));
            }}
          >
            <Typography.Paragraph className="text-accent">{t("mobile.marketplace.app.openAgain")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow disclosure={false} onPress={() => void cancelRelaySignIn()}>
            <Typography.Paragraph className="text-danger-text">{t("mcp.panel.cancelSignIn")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
        {relayState.paste ? (
          <View className="gap-4">
            <SheetFormField
              label={t("mcp.signIn.relayAddress")}
              placeholder={t("mobile.marketplace.app.pasteLabel")}
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="url"
              editable={!submittingPaste}
              value={pasteAddress}
              returnKeyType="done"
              onChangeText={(value) => {
                setPasteAddress(value);
                setRelayError(null);
              }}
              onSubmitEditing={() => {
                if (pasteAddress.trim()) void submitRelayPaste();
              }}
            />
            <SettingsSection>
              <SettingsRow
                disclosure={false}
                disabled={submittingPaste || !pasteAddress.trim()}
                onPress={() => void submitRelayPaste()}
              >
                <Typography.Paragraph className="text-accent">
                  {t(submittingPaste ? "common.sending" : "mobile.marketplace.app.finishSignIn")}
                </Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          </View>
        ) : null}
      </View>
    ) : canRelayConfig && (!signedIn || needsSignIn) ? (
      <SettingsSection
        title={needsSignIn ? t("mcp.status.signInNeeded") : undefined}
        footer={relayError ?? t("mobile.marketplace.app.signInIntro")}
      >
        <SettingsRow
          disclosure={false}
          disabled={busy || !valid}
          onPress={() => void startRelaySignIn(config, "signIn")}
        >
          <Typography.Paragraph className="text-accent">{t("mcp.panel.signIn")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    ) : null;

  return (
    <SettingsContent>
      <Stack.Screen options={{ title: saved ? saved.name : t("mobile.server.mcp.addTitle") }} />
      <SheetSaveAction
        dirty={dirty}
        canSave={valid && !busy}
        pending={action.isPending && dirty}
        label={saved ? undefined : t("mobile.server.mcp.addConfirm")}
        onSave={save}
      />
      {(needsSignIn || relayActive) && relaySection ? relaySection : null}
      <View className="gap-5">
        <SheetFormField
          label={t("mobile.server.mcp.name")}
          isRequired
          placeholder={t("mobile.server.mcp.namePlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={INPUT_LIMITS.mcpServerName}
          editable={!locked}
          value={draft.name}
          hint={
            draft.name.trim() && errors.name
              ? t("mobile.server.mcp.nameReserved", { name: draft.name.trim() })
              : undefined
          }
          onChangeText={(name) => edit({ name })}
        />
        <SettingsSection
          footer={
            draft.transport === "http"
              ? t("mobile.server.mcp.httpDescription")
              : config.workingDirectory
                ? t("mobile.server.mcp.providerLimit")
                : t("mobile.server.mcp.stdioDescription")
          }
        >
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker<McpTransport>
                value={draft.transport}
                options={[
                  { value: "stdio", label: t("mobile.server.mcp.stdio") },
                  { value: "http", label: t("mobile.server.mcp.http") },
                ]}
                enabled={!locked}
                dark={isDarkTheme(theme)}
                label={t("mobile.server.mcp.transport")}
                onChange={(transport) => {
                  if (transport === draft.transport) return;
                  void haptics.selection();
                  edit({ transport });
                }}
              />
            }
          >
            <Typography.Paragraph>{t("mobile.server.mcp.transport")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      </View>
      {draft.transport === "stdio" ? (
        <View className="gap-5">
          <SheetFormField
            label={t("mobile.server.mcp.command")}
            isRequired
            placeholder={COMMAND_PLACEHOLDER}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={INPUT_LIMITS.mcpCommand}
            editable={!locked}
            value={draft.command}
            hint={t("mobile.server.mcp.commandHint")}
            onChangeText={(command) => edit({ command })}
          />
          <McpListField
            title={t("mobile.server.mcp.arguments")}
            footer={t("mobile.server.mcp.argumentsHint")}
            items={draft.args}
            maxItems={INPUT_LIMITS.mcpArgs}
            maxLength={INPUT_LIMITS.mcpArgValue}
            addLabel={t("mobile.server.mcp.addArgument")}
            itemLabel={(position) => t("mobile.server.mcp.argument", { position })}
            removeLabel={(position) => t("mobile.server.mcp.removeArgument", { position })}
            disabled={locked}
            onChange={(args) => edit({ args })}
          />
          <McpPairField
            title={t("mobile.server.mcp.environment")}
            footer={t("mobile.server.mcp.environmentHint")}
            items={draft.env}
            maxItems={INPUT_LIMITS.mcpEnvVariables}
            maxKeyLength={INPUT_LIMITS.mcpEnvName}
            maxValueLength={INPUT_LIMITS.mcpEnvValue}
            addLabel={t("mobile.server.mcp.addVariable")}
            keyLabel={(position) => t("mobile.server.mcp.variableKey", { position })}
            valueLabel={(position) => t("mobile.server.mcp.variableValue", { position })}
            removeLabel={(position) => t("mobile.server.mcp.removeVariable", { position })}
            disabled={locked}
            onChange={(env) => edit({ env })}
          />
          <McpListField
            title={t("mobile.server.mcp.passthrough")}
            footer={t("mobile.server.mcp.passthroughHint", { server: mcp.server?.name ?? "" })}
            items={draft.envPassthrough}
            maxItems={INPUT_LIMITS.mcpEnvVariables}
            maxLength={INPUT_LIMITS.mcpEnvName}
            autoCapitalize="characters"
            addLabel={t("mobile.server.mcp.addPassthrough")}
            itemLabel={(position) => t("mobile.server.mcp.passthroughVariable", { position })}
            removeLabel={(position) => t("mobile.server.mcp.removePassthrough", { position })}
            disabled={locked}
            onChange={(envPassthrough) => edit({ envPassthrough })}
          />
          <SheetFormField
            label={t("mobile.server.mcp.workingDirectory")}
            placeholder={WORKING_DIRECTORY_PLACEHOLDER}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={INPUT_LIMITS.mcpCommand}
            editable={!locked}
            value={draft.workingDirectory}
            hint={t("mobile.server.mcp.workingDirectoryHint")}
            onChangeText={(workingDirectory) => edit({ workingDirectory })}
          />
        </View>
      ) : (
        <View className="gap-5">
          <SheetFormField
            label={t("mobile.server.mcp.url")}
            isRequired
            placeholder={URL_PLACEHOLDER}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="url"
            maxLength={INPUT_LIMITS.mcpUrl}
            editable={!locked}
            value={draft.url}
            hint={draft.url.trim() && errors.url ? t("mobile.server.mcp.urlInvalid") : undefined}
            onChangeText={(url) => edit({ url })}
          />
          <McpPairField
            title={t("mobile.server.mcp.headers")}
            footer={t("mobile.server.mcp.headersHint")}
            items={draft.headers}
            maxItems={INPUT_LIMITS.mcpHeaders}
            maxKeyLength={INPUT_LIMITS.mcpEnvName}
            maxValueLength={INPUT_LIMITS.mcpHeaderValue}
            addLabel={t("mobile.server.mcp.addHeader")}
            keyLabel={(position) => t("mobile.server.mcp.headerName", { position })}
            valueLabel={(position) => t("mobile.server.mcp.headerValue", { position })}
            removeLabel={(position) => t("mobile.server.mcp.removeHeader", { position })}
            disabled={locked}
            onChange={(headers) => edit({ headers })}
          />
        </View>
      )}
      <SettingsSection footer={t("mobile.server.mcp.enabledDescription")}>
        <SettingsRow>
          <SettingsSwitch
            value={enabled}
            disabled={locked}
            label={t("mobile.server.mcp.enabledLabel")}
            dark={isDarkTheme(theme)}
            onValueChange={(next) => {
              if (!saved) {
                setNewEnabled(next);
                return;
              }
              void perform(async () => {
                await setList(await setMcpServerEnabled(saved.id, next, serverId));
              });
            }}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection footer={test ? testMessage(test) : t("mobile.server.mcp.testDescription")}>
        <SettingsRow disclosure={false} disabled={busy || !valid} onPress={runTest}>
          <Typography.Paragraph className="text-accent">
            {test?.status === "testing" ? t("mobile.server.mcp.testing") : t("mobile.server.mcp.test")}
          </Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      {!needsSignIn && !relayActive && relaySection ? relaySection : null}
      {saved && (signedIn || signInState?.signedIn) ? (
        <SettingsSection footer={t("mobile.server.mcp.signedInDescription", { server: mcp.server?.name ?? "" })}>
          <SettingsRow
            disclosure={false}
            disabled={busy}
            onPress={() =>
              void perform(async () => {
                setSignIns(await signOutMcpServer(saved.id, serverId));
              })
            }
          >
            <Typography.Paragraph className="text-accent">{t("mobile.server.mcp.signOut")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {draft.transport === "http" && signInAppSupported ? (
        <McpSignInAppSection
          serverId={serverId}
          serverName={mcp.server?.name ?? ""}
          saved={saved}
          urlChanged={Boolean(saved && saved.url !== config.url)}
        />
      ) : null}
      {action.error ? (
        <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="-mt-4 px-4 text-danger-text">
          {errorMessage(action.error, t("mobile.server.mcp.saveFailed"))}
        </Typography.Paragraph>
      ) : null}
      {saved ? (
        <SettingsSection>
          <SettingsRow
            disclosure={false}
            disabled={busy}
            onPress={() =>
              Alert.alert(t("mobile.server.mcp.removeTitle", { name: saved.name }), t("mobile.server.mcp.removeBody"), [
                { text: t("common.cancel"), style: "cancel" },
                {
                  text: t("mobile.server.mcp.remove"),
                  style: "destructive",
                  onPress: () =>
                    void perform(async () => {
                      removedList.current = await removeMcpServer(saved.id, serverId);
                    }).then((removed) => {
                      if (removed) setLeaving(true);
                    }),
                },
              ])
            }
          >
            <Typography.Paragraph className="text-danger-text">{t("mobile.server.mcp.remove")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}

/**
 * The row keys of a list that the user edits. The list changes only through its field, so the keys
 * follow each add and remove, and a field keeps its focus when a row above it goes.
 */
function useRowKeys(count: number) {
  const next = useRef(count);
  const [keys, setKeys] = useState(() => Array.from({ length: count }, (_, index) => index));
  return {
    keys,
    add: () => setKeys((current) => [...current, next.current++]),
    remove: (index: number) => setKeys((current) => current.filter((_, position) => position !== index)),
  };
}

/** One item of a list field: its inputs and the remove button. */
function McpListRow({
  removeLabel,
  disabled,
  onRemove,
  children,
}: {
  removeLabel: string;
  disabled: boolean;
  onRemove: () => void;
  children: ReactNode;
}) {
  const muted = useThemeColor("muted");
  return (
    <View className="flex-row items-center pr-2">
      <View className="min-w-0 flex-1 flex-row items-center">{children}</View>
      <Button
        isIconOnly
        variant="ghost"
        size="sm"
        isDisabled={disabled}
        accessibilityLabel={removeLabel}
        onPress={() => {
          void haptics.selection();
          onRemove();
        }}
      >
        <X color={String(muted)} size={18} />
      </Button>
    </View>
  );
}

/** The last row of a list field. */
function McpAddRow({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <SettingsRow disclosure={false} disabled={disabled} onPress={onPress}>
      <Typography.Paragraph className="text-accent">{label}</Typography.Paragraph>
    </SettingsRow>
  );
}

/** A list of single values, as the desktop form has: one field for each item. */
function McpListField({
  title,
  footer,
  items,
  maxItems,
  maxLength,
  autoCapitalize = "none",
  addLabel,
  itemLabel,
  removeLabel,
  disabled,
  onChange,
}: {
  title: string;
  footer: string;
  items: string[];
  maxItems: number;
  maxLength: number;
  autoCapitalize?: TextInputProps["autoCapitalize"];
  addLabel: string;
  itemLabel: (position: number) => string;
  removeLabel: (position: number) => string;
  disabled: boolean;
  onChange: (items: string[]) => void;
}) {
  const rows = useRowKeys(items.length);
  return (
    <SettingsSection title={title} footer={footer}>
      {items.map((value, index) => (
        <McpListRow
          key={rows.keys[index]}
          removeLabel={removeLabel(index + 1)}
          disabled={disabled}
          onRemove={() => {
            rows.remove(index);
            onChange(items.filter((_, position) => position !== index));
          }}
        >
          <View className="min-w-0 flex-1">
            <SheetFormField
              hideLabel
              appearance="soft"
              label={itemLabel(index + 1)}
              placeholder={itemLabel(index + 1)}
              autoCapitalize={autoCapitalize}
              autoCorrect={false}
              maxLength={maxLength}
              editable={!disabled}
              value={value}
              onChangeText={(next) => onChange(items.map((item, position) => (position === index ? next : item)))}
            />
          </View>
        </McpListRow>
      ))}
      <McpAddRow
        label={addLabel}
        disabled={disabled || items.length >= maxItems}
        onPress={() => {
          rows.add();
          onChange([...items, ""]);
        }}
      />
    </SettingsSection>
  );
}

/** A list of name and value pairs, as the desktop form has: two fields for each item. */
function McpPairField({
  title,
  footer,
  items,
  maxItems,
  maxKeyLength,
  maxValueLength,
  addLabel,
  keyLabel,
  valueLabel,
  removeLabel,
  disabled,
  onChange,
}: {
  title: string;
  footer: string;
  items: McpKeyValue[];
  maxItems: number;
  maxKeyLength: number;
  maxValueLength: number;
  addLabel: string;
  keyLabel: (position: number) => string;
  valueLabel: (position: number) => string;
  removeLabel: (position: number) => string;
  disabled: boolean;
  onChange: (items: McpKeyValue[]) => void;
}) {
  const { t } = useText();
  const rows = useRowKeys(items.length);
  const change = (index: number, part: Partial<McpKeyValue>) =>
    onChange(items.map((item, position) => (position === index ? { ...item, ...part } : item)));
  return (
    <SettingsSection title={title} footer={footer}>
      {items.map((pair, index) => (
        <McpListRow
          key={rows.keys[index]}
          removeLabel={removeLabel(index + 1)}
          disabled={disabled}
          onRemove={() => {
            rows.remove(index);
            onChange(items.filter((_, position) => position !== index));
          }}
        >
          <View className="min-w-0 flex-1">
            <SheetFormField
              hideLabel
              appearance="soft"
              label={keyLabel(index + 1)}
              placeholder={t("mobile.server.mcp.key")}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={maxKeyLength}
              editable={!disabled}
              value={pair.key}
              onChangeText={(key) => change(index, { key })}
            />
          </View>
          <View className="h-6 w-px bg-grouped-border" />
          <View className="min-w-0 flex-1">
            <SheetFormField
              hideLabel
              appearance="soft"
              label={valueLabel(index + 1)}
              placeholder={t("mobile.server.mcp.value")}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={maxValueLength}
              editable={!disabled}
              value={pair.value}
              onChangeText={(value) => change(index, { value })}
            />
          </View>
        </McpListRow>
      ))}
      <McpAddRow
        label={addLabel}
        disabled={disabled || items.length >= maxItems}
        onPress={() => {
          rows.add();
          onChange([...items, { key: "", value: "" }]);
        }}
      />
    </SettingsSection>
  );
}

/** Own OAuth sign-in app credentials for one HTTP MCP server (`mcp-sign-in-app-v1`). */
function McpSignInAppSection({
  serverId,
  serverName,
  saved,
  urlChanged,
}: {
  serverId: string;
  serverName: string;
  saved: McpServerConfig | undefined;
  urlChanged: boolean;
}) {
  const { t, errorMessage } = useText();
  const { teamApi } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.serverConnector(queryScope, serverId, `mcp-sign-in-app:${saved?.id ?? "new"}`);
  const appQuery = useQuery({
    queryKey,
    enabled: Boolean(saved && !urlChanged),
    retry: false,
    queryFn: () => {
      if (!saved) return Promise.resolve({ redirectUrl: null, app: null });
      return runTeamRequest(mcpSignInApp(teamApi(serverId), { mcpServerId: saved.id }));
    },
  });
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [scope, setScope] = useState("");
  const [seeded, setSeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!appQuery.data || seeded) return;
    setClientId(appQuery.data.app?.clientId ?? "");
    setScope(appQuery.data.app?.scope ?? "");
    setClearSecret(false);
    setClientSecret("");
    setSeeded(true);
  }, [appQuery.data, seeded]);

  if (!saved)
    return (
      <SettingsSection title={t("mcp.panel.appTitle")} footer={t("mcp.panel.appDescription")}>
        <SettingsRow disclosure={false}>
          <Typography.Paragraph className="text-grouped-secondary">{t("mcp.panel.appSaveFirst")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    );

  if (urlChanged)
    return (
      <SettingsSection title={t("mcp.panel.appTitle")} footer={t("mcp.panel.appDescription")}>
        <SettingsRow disclosure={false}>
          <Typography.Paragraph className="text-grouped-secondary">{t("mcp.panel.appUrlChanged")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    );

  const data = appQuery.data;
  const app = data?.app ?? null;
  const trimmedId = clientId.trim();
  const trimmedScope = scope.trim();
  const trimmedSecret = clientSecret.trim();

  const saveApp = async () => {
    if (!trimmedId || busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const nextSecret = clearSecret ? "" : trimmedSecret ? trimmedSecret : null;
      const updated = await runTeamRequest(
        saveMcpSignInApp(teamApi(serverId), {
          mcpServerId: saved.id,
          clientId: trimmedId,
          clientSecret: nextSecret,
          scope: trimmedScope,
        }),
      );
      queryClient.setQueryData(queryKey, updated);
      setClientSecret("");
      setClearSecret(false);
      setNote(t("mcp.panel.appSaved"));
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("mcp.panel.saveFailed")));
      void haptics.notification("error");
    } finally {
      setBusy(false);
    }
  };

  const removeApp = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const updated = await runTeamRequest(removeMcpSignInApp(teamApi(serverId), { mcpServerId: saved.id }));
      queryClient.setQueryData(queryKey, updated);
      setClientId("");
      setClientSecret("");
      setScope("");
      setClearSecret(false);
      setNote(t("mcp.panel.appRemoved"));
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("mcp.panel.saveFailed")));
      void haptics.notification("error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="gap-4">
      <SettingsSection
        title={t("mcp.panel.appTitle")}
        footer={
          error ??
          note ??
          (appQuery.isError
            ? errorMessage(appQuery.error, t("mcp.panel.appLoadFailed"))
            : t("mcp.panel.appDescription"))
        }
      >
        {data?.redirectUrl ? (
          <SettingsRow
            disclosure={false}
            supportingText={t("mcp.panel.callbackUrlOnHost", { host: serverName })}
            trailing={
              <Typography.Paragraph className="text-accent">{t("workspace.connections.copyLink")}</Typography.Paragraph>
            }
            accessibilityLabel={t("mcp.panel.copyCallbackUrl")}
            onPress={() => {
              const url = data.redirectUrl;
              if (!url) return;
              void Clipboard.setStringAsync(url).then(
                () => {
                  setNote(t("workspace.connections.copied"));
                  void haptics.notification("success");
                },
                () => undefined,
              );
            }}
          >
            <Typography.Paragraph numberOfLines={2}>{data.redirectUrl}</Typography.Paragraph>
          </SettingsRow>
        ) : !appQuery.isPending ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mcp.panel.callbackUrlUnavailable")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {data ? (
        <>
          <SheetFormField
            label={t("mcp.panel.clientId")}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={1_024}
            editable={!busy}
            value={clientId}
            onChangeText={(value) => {
              setClientId(value);
              setError(null);
              setNote(null);
            }}
          />
          <SheetFormField
            label={t("mcp.panel.clientSecret")}
            placeholder={app?.secretSaved && !clearSecret ? t("mcp.panel.clientSecretSaved") : undefined}
            hint={
              clearSecret
                ? t("mcp.panel.clientSecretRemoved")
                : app?.secretSaved
                  ? t("mcp.panel.clientSecretSaved")
                  : t("mcp.panel.clientSecretDescription")
            }
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            maxLength={4_096}
            editable={!busy}
            value={clientSecret}
            onChangeText={(value) => {
              setClientSecret(value);
              if (value) setClearSecret(false);
              setError(null);
              setNote(null);
            }}
          />
          <SheetFormField
            label={t("mcp.panel.scopes")}
            hint={t("mcp.panel.scopesDescription")}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={2_048}
            editable={!busy}
            value={scope}
            onChangeText={(value) => {
              setScope(value);
              setError(null);
              setNote(null);
            }}
          />
          <SettingsSection>
            {app?.secretSaved && !clearSecret ? (
              <SettingsRow
                disclosure={false}
                disabled={busy}
                onPress={() => {
                  setClearSecret(true);
                  setClientSecret("");
                  setNote(null);
                }}
              >
                <Typography.Paragraph className="text-danger-text">
                  {t("mcp.panel.removeClientSecret")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow disclosure={false} disabled={busy || !trimmedId} onPress={() => void saveApp()}>
              <Typography.Paragraph className="text-accent">{t("mcp.panel.saveApp")}</Typography.Paragraph>
            </SettingsRow>
            {app ? (
              <SettingsRow disclosure={false} disabled={busy} onPress={() => void removeApp()}>
                <Typography.Paragraph className="text-danger-text">{t("mcp.panel.removeApp")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
        </>
      ) : null}
    </View>
  );
}
