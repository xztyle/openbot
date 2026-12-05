import {
  type AgentProviderId,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  type HostProviderAccounts,
  isAgentProvider,
  isAgentProviderRef,
  MAX_PROVIDER_ACCOUNTS,
  PROVIDER_ACCOUNT_LABEL_MAX_LENGTH,
  type ProviderAccountStatus,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
  relayCallbackQuery,
} from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Stack, useLocalSearchParams } from "expo-router";
import { Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { useEffect, useRef, useState } from "react";
import { Alert, Linking, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  type ProviderAdmin,
  providerRuntimeBusy,
  relayPage,
  supportsAccountRelay,
} from "@/features/servers/model/provider-admin";
import { useServerProviders } from "@/features/servers/model/use-server-providers";
import { providerStatusLabel } from "@/features/servers/screens/server-providers-screen";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspace, useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { currentText, type MobileText, useText } from "@/shared/lib/text";

/** How often the host is asked how a relayed sign-in is, as on the web. */
const RELAY_POLL_MS = 1000;
/** Shared secret name read by the host's MiniMax driver and media tools. */
const MINIMAX_KEY_NAME = "MINIMAX_API_KEY";

/** A sign-in that runs on the host while this page shows it. */
type SignIn =
  | { kind: "starting" }
  /** A device code that the user types on the provider's page. */
  | { kind: "code"; userCode: string; url: string }
  /** The provider's page shows a code that the user pastes back here. */
  | { kind: "paste"; url: string }
  /** The provider sees the sign-in on the page by itself. */
  | { kind: "link"; url: string }
  /** `sign-in-relay-v1`, `provider-sign-in-relay-v2`, or `provider-account-relay-v1`: the host waits for its page. */
  | {
      kind: "relay";
      flowId: string;
      accountFlow: boolean;
      page: { url: string; state: string | null; paste: boolean } | null;
    };

/**
 * Server settings > Providers > one provider of the host: its status, sign-in, accounts, pool,
 * usage reset, CLI runtime, and API key (including MiniMax key saved in Keys and passwords).
 * Provider power tools (environment variables, Claude context, prompt cache) stay off phone.
 */
export function ServerProviderScreen() {
  const text = useText();
  const { t, sourceText, errorMessage } = text;
  const params = useLocalSearchParams<{ serverId: string; provider: string }>();
  const serverId = params.serverId;
  const providerRef = isAgentProviderRef(params.provider) ? params.provider : null;
  const knownProvider = providerRef && isAgentProvider(providerRef) ? providerRef : null;
  const { isForkHost } = useMobileWorkspaceActions();
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const providers = useServerProviders(serverId, { watchStatus: signIn !== null && signIn.kind !== "relay" });
  const { available, admin, status, accounts, rows, applyStatus, applyRuntimes, refreshStatus, refreshAccounts } =
    providers;
  const row = rows.find((candidate) => candidate.id === providerRef);
  const locked = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  /** The last check found no update, so the page says the provider is up to date. */
  const [checked, setChecked] = useState(false);

  async function run(key: string, operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(key);
    setError(null);
    try {
      await operation();
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("mobile.server.providers.actionFailed")));
      void haptics.notification("error");
    } finally {
      locked.current = false;
      setPending(null);
    }
  }

  // A sign-in ends on the provider's page. The host then reports the provider connected. A Reconnect
  // starts while the provider is connected, so it ends only after the host reported the sign-in as
  // running: the host marks the provider `connecting` until the sign-in ends.
  const state = row?.status?.state;
  const connecting = row?.status?.connectionState === "connecting";
  const runtimeBusy = row ? providerRuntimeBusy(row) : false;
  const runtimePhase = row?.runtime?.phase;
  const prevRuntimeBusy = useRef(runtimeBusy);
  const prevRuntimePhase = useRef(runtimePhase);
  // Refresh provider status immediately when a runtime download or update settles so status never stays stale.
  useEffect(() => {
    const finished =
      (prevRuntimeBusy.current && !runtimeBusy) ||
      (prevRuntimePhase.current !== undefined && prevRuntimePhase.current !== "ready" && runtimePhase === "ready");
    prevRuntimeBusy.current = runtimeBusy;
    prevRuntimePhase.current = runtimePhase;
    if (!finished) return;
    void refreshStatus();
    void refreshAccounts();
  }, [runtimeBusy, runtimePhase, refreshStatus, refreshAccounts]);
  const [reconnecting, setReconnecting] = useState(false);
  const [sawConnecting, setSawConnecting] = useState(false);
  useEffect(() => {
    if (signIn !== null && connecting) setSawConnecting(true);
  }, [signIn, connecting]);
  useEffect(() => {
    if (state !== "available" || signIn === null || signIn.kind === "relay" || signIn.kind === "starting") return;
    if (reconnecting && (connecting || !sawConnecting)) return;
    setSignIn(null);
    setCode("");
    void refreshAccounts();
    void haptics.notification("success");
  }, [state, connecting, signIn, reconnecting, sawConnecting, refreshAccounts]);

  // The host keeps a sign-in open until it ends or is cancelled, so leaving the page cancels it.
  const active = useRef<{ admin: ProviderAdmin; signIn: SignIn; provider: AgentProviderId } | null>(null);
  useEffect(() => {
    active.current =
      admin && knownProvider && signIn && signIn.kind !== "starting"
        ? { admin, signIn, provider: knownProvider }
        : null;
  }, [admin, knownProvider, signIn]);
  // A start that answers after the page closed is cancelled where it resolves, in `startSignIn`.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = active.current;
      if (current) void cancelSignIn(current.admin, current.provider, current.signIn).catch(() => undefined);
    };
  }, []);

  const relayFlow = signIn?.kind === "relay" ? signIn.flowId : null;
  const relayAccountFlow = signIn?.kind === "relay" ? signIn.accountFlow : false;
  const relayReady = signIn?.kind === "relay" && signIn.page !== null;
  useEffect(() => {
    if (!admin || !relayFlow) return;
    let current = true;
    const timer = setInterval(() => {
      admin.relayStatus(relayFlow).then(
        (relay) => {
          if (!current) return;
          if (relay.result) {
            setSignIn(null);
            setAddress("");
            if (relay.result.error) {
              setError(sourceText(relay.result.error));
              void haptics.notification("error");
            } else void haptics.notification("success");
            void refreshStatus();
            void refreshAccounts();
            return;
          }
          if (!relay.authorizeUrl || relayReady) return;
          const page = relayPage(relay.authorizeUrl);
          if ("error" in page) {
            setSignIn(null);
            setError(currentText().t(page.error));
            void admin.cancelRelay(relayFlow).then(applyStatus, () => undefined);
            return;
          }
          setSignIn({ kind: "relay", flowId: relayFlow, accountFlow: relayAccountFlow, page });
          // The user asked for the sign-in with Connect, so the page opens without a second tap.
          void Linking.openURL(page.url).catch(() => setError(currentText().t("mobile.server.providers.openFailed")));
        },
        // The host forgets a flow that expired or that a restart ended, and refuses its status.
        (cause: unknown) => {
          if (!current) return;
          setSignIn(null);
          setAddress("");
          setError(currentText().errorMessage(cause, currentText().t("mobile.server.providers.actionFailed")));
          void haptics.notification("error");
        },
      );
    }, RELAY_POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [admin, relayFlow, relayAccountFlow, relayReady, sourceText, applyStatus, refreshStatus, refreshAccounts]);

  if (!available || !admin || !providerRef || !row)
    return (
      <SettingsContent>
        <SettingsNote>
          {!available || !providerRef
            ? t("mobile.server.providers.unavailable")
            : status.isError
              ? errorMessage(status.error, t("mobile.server.providers.loadFailed"))
              : t("mobile.server.providers.loading")}
        </SettingsNote>
      </SettingsContent>
    );

  function startSignIn(method: "code" | "relay") {
    if (!admin || !knownProvider || locked.current) return;
    setReconnecting(state === "available");
    setSawConnecting(false);
    setSignIn({ kind: "starting" });
    void run("sign-in", async () => {
      try {
        if (method === "relay") {
          const flowId = await admin.startRelay(knownProvider);
          if (!mounted.current) {
            void admin.cancelRelay(flowId).catch(() => undefined);
            return;
          }
          setSignIn({ kind: "relay", flowId, accountFlow: false, page: null });
          return;
        }
        const started = await admin.startCodeSignIn(knownProvider);
        if (!mounted.current) {
          if (started.kind !== "connected") void admin.cancelCodeSignIn(knownProvider).catch(() => undefined);
          return;
        }
        if (started.kind === "connected") {
          setSignIn(null);
          await applyStatus(await admin.readStatus());
          await refreshAccounts();
          return;
        }
        if (started.kind === "code") {
          setSignIn({
            kind: "code",
            userCode: started.userCode,
            url: started.verificationUrlComplete ?? started.verificationUrl,
          });
          return;
        }
        setSignIn({ kind: started.kind, url: started.verificationUrl });
      } catch (cause) {
        setSignIn(null);
        throw cause;
      }
    });
  }

  function startAccountRelaySignIn(accountId: string | null) {
    if (!admin || !knownProvider || locked.current) return;
    setSignIn({ kind: "starting" });
    void run("account-sign-in", async () => {
      try {
        const flowId = await admin.startAccountRelay({ provider: knownProvider, accountId });
        if (!mounted.current) {
          void admin.cancelRelay(flowId).catch(() => undefined);
          return;
        }
        setSignIn({ kind: "relay", flowId, accountFlow: true, page: null });
      } catch (cause) {
        setSignIn(null);
        throw cause;
      }
    });
  }

  function openPage(url: string) {
    void Linking.openURL(url).catch(() => setError(t("mobile.server.providers.openFailed")));
  }

  const busy = pending !== null;
  const runtime = row.runtime;
  const runtimeAction =
    runtime?.phase === "downloading"
      ? "cancel"
      : !runtime || providerRuntimeBusy(row)
        ? null
        : row.updatable
          ? "update"
          : runtime.phase === "download-error"
            ? "retry"
            : runtime.phase === "not-downloaded"
              ? "download"
              : "check";
  const connectable = (!runtime || runtime.phase === "ready") && signIn === null;
  const connect = row.signIn;
  const version = runtime?.version ?? row.status?.version ?? null;
  const message = row.status?.message ?? row.status?.checkError ?? null;
  const providerAccountsEntry = knownProvider
    ? accounts.data?.providers.find((entry) => entry.provider === knownProvider)
    : undefined;
  const forkHost = isForkHost(serverId);
  const showsApiKey = row.apiKey && knownProvider !== null && signIn === null;
  const showsMiniMaxKey = row.secretKey && forkHost && signIn === null;

  return (
    <SettingsContent>
      <Stack.Screen options={{ title: row.name }} />
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
      <SettingsSection footer={message ? sourceText(message) : t("mobile.server.providers.onHost")}>
        <SettingsRow
          disclosure={false}
          trailing={
            <Typography.Paragraph className="text-grouped-secondary">
              {providerStatusLabel(row, text)}
            </Typography.Paragraph>
          }
        >
          <Typography.Paragraph>{t("mobile.server.providers.statusLabel")}</Typography.Paragraph>
        </SettingsRow>
        {row.status?.email ? (
          <SettingsRow
            disclosure={false}
            trailing={
              <Typography.Paragraph numberOfLines={1} className="shrink text-grouped-secondary">
                {row.status.email}
              </Typography.Paragraph>
            }
          >
            <Typography.Paragraph>{t("mobile.server.providers.account")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {version ? (
          <SettingsRow
            disclosure={false}
            trailing={<Typography.Paragraph className="text-grouped-secondary">{version}</Typography.Paragraph>}
          >
            <Typography.Paragraph>{t("mobile.server.providers.version")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {connectable && connect && knownProvider ? (
        <SettingsSection
          footer={
            connect === "relay" ? t("mobile.server.providers.relayHint") : t("mobile.server.providers.connectHint")
          }
        >
          <SettingsRow disclosure={false} disabled={busy} onPress={() => startSignIn(connect)}>
            <Typography.Paragraph className="text-accent">
              {t(state === "available" ? "mobile.server.providers.reconnect" : "mobile.server.providers.connect")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : connectable && state !== "available" && !showsApiKey && !showsMiniMaxKey ? (
        <SettingsNote>{t("mobile.server.providers.connectOnComputer")}</SettingsNote>
      ) : null}
      {signIn && knownProvider ? (
        <SignInSection
          signIn={signIn}
          busy={busy}
          code={code}
          address={address}
          onCode={setCode}
          onAddress={setAddress}
          onOpen={openPage}
          onCopy={(value) =>
            void Clipboard.setStringAsync(value).then(
              () => haptics.notification("success"),
              () => setError(t("mobile.server.providers.copyFailed")),
            )
          }
          onSubmitCode={() =>
            void run("submit", async () => {
              await applyStatus(await admin.submitCode(knownProvider, code.trim()));
              setCode("");
            })
          }
          onSubmitAddress={() =>
            void run("submit", async () => {
              if (signIn.kind !== "relay" || !signIn.page) return;
              const query = relayCallbackQuery(address, signIn.page.state);
              if (query === null) throw new Error(currentText().t("mobile.server.providers.relayAddressInvalid"));
              const relay = await admin.completeRelay(signIn.flowId, query);
              if (relay.result?.error) throw new Error(sourceText(relay.result.error));
              if (relay.result) {
                setSignIn(null);
                setAddress("");
                await refreshStatus();
                await refreshAccounts();
              }
            })
          }
          onCancel={() =>
            void run("cancel", async () => {
              const current = signIn;
              setSignIn(null);
              setCode("");
              setAddress("");
              await applyStatus(await cancelSignIn(admin, knownProvider, current));
              await refreshAccounts();
            })
          }
        />
      ) : null}
      {knownProvider && signIn === null && admin.supports.accounts && providerAccountsEntry ? (
        <ProviderAccountsSection
          serverId={serverId}
          provider={knownProvider}
          providerName={row.name}
          admin={admin}
          hostAccounts={accounts.data}
          accounts={providerAccountsEntry.accounts}
          onStartRelay={startAccountRelaySignIn}
          onChanged={async () => {
            await Promise.all([refreshAccounts(), refreshStatus()]);
          }}
        />
      ) : null}
      {knownProvider && signIn === null && admin.supports.usageReset && state === "available" ? (
        <ProviderUsageResetSection
          serverId={serverId}
          provider={knownProvider}
          providerName={row.name}
          admin={admin}
          accounts={providerAccountsEntry?.accounts ?? []}
          onReset={async () => {
            await Promise.all([refreshStatus(), refreshAccounts()]);
          }}
        />
      ) : null}
      {runtime && runtimeAction ? (
        <SettingsSection
          footer={
            runtime.phase === "download-error" && runtime.message
              ? sourceText(runtime.message)
              : row.updatable && runtime.availableVersion
                ? t("mobile.server.providers.updateHint", { version: runtime.availableVersion })
                : checked
                  ? t("mobile.server.providers.upToDate", { name: row.name })
                  : undefined
          }
        >
          <SettingsRow
            disclosure={false}
            disabled={busy}
            onPress={() =>
              void run("runtime", async () => {
                const nextSnapshot = await (runtimeAction === "cancel"
                  ? admin.cancelDownload(runtime.provider)
                  : runtimeAction === "check"
                    ? admin.checkUpdates()
                    : admin.download(runtime.provider));
                await applyRuntimes(nextSnapshot);
                setChecked(runtimeAction === "check");
                const nextPhase = nextSnapshot.providers[runtime.provider]?.phase;
                if (runtimeAction !== "check" && nextPhase !== "downloading" && nextPhase !== "finishing") {
                  await refreshStatus();
                  await refreshAccounts();
                }
              })
            }
          >
            <Typography.Paragraph className={runtimeAction === "cancel" ? "text-danger-text" : "text-accent"}>
              {t(
                runtimeAction === "cancel"
                  ? "mobile.server.providers.cancelDownload"
                  : runtimeAction === "check"
                    ? pending === "runtime"
                      ? "mobile.server.providers.checking"
                      : "mobile.server.providers.checkUpdates"
                    : runtimeAction === "update"
                      ? "mobile.server.providers.update"
                      : runtimeAction === "retry"
                        ? "mobile.server.providers.retry"
                        : "mobile.server.providers.download",
              )}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {/* One save action at a time in the header: the sign-in's pasted value, or the key. */}
      {showsApiKey && knownProvider ? (
        <ProviderKeySection
          serverId={serverId}
          admin={admin}
          provider={knownProvider}
          onStatus={async (nextStatus) => {
            await applyStatus(nextStatus);
            await refreshAccounts();
          }}
        />
      ) : null}
      {showsMiniMaxKey ? <MiniMaxKeySection serverId={serverId} onChanged={() => void refreshStatus()} /> : null}
    </SettingsContent>
  );
}

/** Asks the host to end a sign-in. It answers with its status after it. */
function cancelSignIn(admin: ProviderAdmin, provider: AgentProviderId, signIn: SignIn) {
  if (signIn.kind === "relay") return admin.cancelRelay(signIn.flowId);
  return admin.cancelCodeSignIn(provider);
}

function accountTitle(
  account: ProviderAccountStatus,
  index: number,
  providerName: string,
  { t }: Pick<MobileText, "t">,
): string {
  if (account.id === CLAUDE_API_KEY_ACCOUNT_ID) return t("provider.account.apiKey");
  return (
    account.label ||
    account.email ||
    (index === 0 ? providerName : t("provider.account.numbered", { number: index + 1 }))
  );
}

/** Multi-account management (add, rename, remove) and subscription account pooling. */
function ProviderAccountsSection({
  serverId,
  provider,
  providerName,
  admin,
  hostAccounts,
  accounts,
  onStartRelay,
  onChanged,
}: {
  serverId: string;
  provider: AgentProviderId;
  providerName: string;
  admin: ProviderAdmin;
  hostAccounts: HostProviderAccounts | undefined;
  accounts: readonly ProviderAccountStatus[];
  onStartRelay: (accountId: string | null) => void;
  onChanged: () => Promise<void>;
}) {
  const text = useText();
  const { t, format, errorMessage } = text;
  const { theme } = useUniwind();
  const muted = String(useThemeColor("muted"));
  const { agents } = useMobileWorkspace();
  const serverAgents = agents.filter((agent) => agent.serverId === serverId);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const poolEntry = hostAccounts?.pools?.find((entry) => entry.provider === provider) ?? null;
  const pool = poolEntry?.pool ?? null;
  const poolEnabled = pool !== null;
  const leftOut: string[] = [...(pool?.leftOut ?? [])];
  const canRelayAccount = supportsAccountRelay(provider, (capability) => admin.capabilities.includes(capability));
  const poolableAccounts = accounts.filter((account) => account.id !== CLAUDE_API_KEY_ACCOUNT_ID);
  const showPoolToggle = admin.supports.accountPools && poolableAccounts.length > 1;
  const canAddAccount = accounts.length < MAX_PROVIDER_ACCOUNTS && canRelayAccount;

  const agentsOnAccount = (accountId: string): string[] => {
    const bound = new Map((hostAccounts?.agents ?? []).map((entry) => [entry.agentId, entry.accountId]));
    return serverAgents
      .filter((agent) => {
        if (agent.provider !== provider) return false;
        const assigned = bound.get(agent.id) ?? DEFAULT_PROVIDER_ACCOUNT_ID;
        return assigned === accountId;
      })
      .map((agent) => agent.name);
  };

  async function runAction(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await operation();
      await onChanged();
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("provider.account.actionFailed", { name: providerName })));
      void haptics.notification("error");
    } finally {
      setBusy(false);
    }
  }

  const togglePool = (enabled: boolean) => void runAction(() => admin.setAccountPool({ provider, enabled, leftOut }));

  const toggleAccountInPool = (accountId: string) => {
    const nextLeftOut = leftOut.includes(accountId)
      ? leftOut.filter((id) => id !== accountId)
      : [...leftOut, accountId];
    void runAction(() => admin.setAccountPool({ provider, enabled: true, leftOut: nextLeftOut }));
  };

  const confirmRemove = (account: ProviderAccountStatus, name: string) => {
    const usedBy = agentsOnAccount(account.id);
    const defaultName = accounts[0] ? accountTitle(accounts[0], 0, providerName, text) : providerName;
    const detail =
      usedBy.length > 0
        ? t("provider.settings.removeMoves", { agents: format.list(usedBy), name: defaultName })
        : t("provider.settings.removeUnused");
    Alert.alert(
      t("provider.settings.removeTitle", { name }),
      `${detail}\n\n${t("provider.settings.removeCredentials")}`,
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("provider.account.remove"),
          style: "destructive",
          onPress: () => void runAction(() => admin.removeAccount({ provider, accountId: account.id })),
        },
      ],
    );
  };

  const saveRename = () => {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    const targetId = renamingId;
    void runAction(async () => {
      await admin.renameAccount({ provider, accountId: targetId, label: trimmed ? trimmed : null });
      setRenamingId(null);
      setRenameDraft("");
    });
  };

  const description = poolEnabled
    ? t("provider.settings.accountsPooledDescription", {
        count: format.number(accounts.length),
        max: format.number(MAX_PROVIDER_ACCOUNTS),
      })
    : t("provider.settings.accountsDescription", {
        count: format.number(accounts.length),
        max: format.number(MAX_PROVIDER_ACCOUNTS),
      });

  return (
    <View className="gap-4">
      <SettingsSection title={t("provider.settings.accounts")} footer={error ?? description}>
        {accounts.map((account, index) => {
          const name = accountTitle(account, index, providerName, text);
          const isApiKey = account.id === CLAUDE_API_KEY_ACCOUNT_ID;
          const isDefault = account.id === DEFAULT_PROVIDER_ACCOUNT_ID;
          const isInUse = poolEnabled && pool?.inUse === account.id;
          const isLeftOut = poolEnabled && leftOut.includes(account.id);
          const usedBy = agentsOnAccount(account.id);
          const metaParts: string[] = [];
          if (account.email && account.email !== name) metaParts.push(account.email);
          if (isInUse) metaParts.push(t("provider.account.inUse"));
          else if (isLeftOut) metaParts.push(t("provider.account.notInPool"));
          if (account.state === "error") metaParts.push(t("provider.account.failed"));
          else if (account.state === "signed-out") metaParts.push(t("provider.settings.status.needsSignIn"));
          if (usedBy.length > 0) metaParts.push(t("provider.account.usedBy", { agents: format.list(usedBy) }));

          const menuActions: MenuAction[] = [];
          if (!isApiKey) {
            menuActions.push({ id: "rename", title: t("provider.account.renameLabel", { name }) });
          }
          if (!isApiKey && canRelayAccount) {
            menuActions.push({ id: "sign-in", title: t("provider.account.signInAgain") });
          }
          if (!isApiKey && poolEnabled && admin.supports.accountPools) {
            menuActions.push({
              id: "pool-member",
              title: t(isLeftOut ? "provider.account.putBackInPool" : "provider.account.leaveOutOfPool"),
            });
          }
          if (!isDefault && !isApiKey) {
            menuActions.push({
              id: "remove",
              title: t("provider.account.remove"),
              attributes: { destructive: true },
            });
          }

          return (
            <SettingsRow
              key={account.id}
              disclosure={false}
              supportingText={metaParts.length > 0 ? metaParts.join(" · ") : undefined}
              trailing={
                menuActions.length > 0 ? (
                  <MenuView
                    colorScheme={isDarkTheme(theme) ? "dark" : "light"}
                    actions={menuActions}
                    onPressAction={({ nativeEvent }) => {
                      if (busy) return;
                      if (nativeEvent.event === "rename") {
                        setRenamingId(account.id);
                        setRenameDraft(account.label ?? "");
                        setError(null);
                      } else if (nativeEvent.event === "sign-in") {
                        onStartRelay(account.id);
                      } else if (nativeEvent.event === "pool-member") {
                        toggleAccountInPool(account.id);
                      } else if (nativeEvent.event === "remove") {
                        confirmRemove(account, name);
                      }
                    }}
                  >
                    <View
                      accessibilityRole="button"
                      accessibilityLabel={t("provider.account.moreActions", { name })}
                      className="p-2"
                    >
                      <Ellipsis size={18} color={muted} strokeWidth={1.8} />
                    </View>
                  </MenuView>
                ) : undefined
              }
            >
              <Typography.Paragraph numberOfLines={1}>{name}</Typography.Paragraph>
            </SettingsRow>
          );
        })}
        {showPoolToggle ? (
          <SettingsRow supportingText={t("provider.account.poolDescription")}>
            <SettingsSwitch
              value={poolEnabled}
              disabled={busy}
              label={t("provider.account.pool")}
              dark={isDarkTheme(theme)}
              onValueChange={togglePool}
            />
          </SettingsRow>
        ) : null}
        {canAddAccount ? (
          <SettingsRow
            disclosure={false}
            disabled={busy}
            accessibilityLabel={t("provider.account.addLabel", { name: providerName })}
            onPress={() => onStartRelay(null)}
          >
            <Typography.Paragraph className="text-accent">{t("provider.account.add")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {renamingId ? (
        <View className="gap-4">
          <SheetFormField
            label={t("provider.account.renameLabel", { name: providerName })}
            maxLength={PROVIDER_ACCOUNT_LABEL_MAX_LENGTH}
            editable={!busy}
            value={renameDraft}
            onChangeText={setRenameDraft}
          />
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={busy} onPress={saveRename}>
              <Typography.Paragraph className="text-accent">{t("common.save")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              disclosure={false}
              disabled={busy}
              onPress={() => {
                setRenamingId(null);
                setRenameDraft("");
              }}
            >
              <Typography.Paragraph className="text-grouped-secondary">{t("common.cancel")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </View>
      ) : null}
    </View>
  );
}

/** Usage reset credits for a provider's connected accounts (`provider-usage-reset-v1`). */
function ProviderUsageResetSection({
  serverId,
  provider,
  providerName,
  admin,
  accounts,
  onReset,
}: {
  serverId: string;
  provider: AgentProviderId;
  providerName: string;
  admin: ProviderAdmin;
  accounts: readonly ProviderAccountStatus[];
  onReset: () => Promise<void>;
}) {
  const text = useText();
  const { t, format, errorMessage } = text;
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.serverConnector(queryScope, serverId, `provider-usage-resets:${provider}`);
  const resetsQuery = useQuery({
    queryKey,
    retry: false,
    staleTime: 0,
    queryFn: () => admin.usageResets(provider),
  });
  const [resetting, setResetting] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const availableResets = (resetsQuery.data ?? []).filter((entry) => entry.available > 0);
  if (availableResets.length === 0 && !feedback && !error) return null;

  const labelFor = (entry: ProviderUsageResets): string => {
    const index = accounts.findIndex((candidate) => candidate.id === entry.accountId);
    const match = index >= 0 ? accounts[index] : undefined;
    return match ? accountTitle(match, index, providerName, text) : providerName;
  };

  const outcomeMessage = (outcome: ProviderUsageResetOutcome, name: string): string => {
    switch (outcome) {
      case "reset":
        return t("provider.account.resetUsageDone", { name });
      case "nothingToReset":
        return t("provider.account.resetUsageNothing", { name });
      case "noCredit":
        return t("provider.account.resetUsageNoCredit", { name });
      case "alreadyRedeemed":
        return t("provider.account.resetUsageAlreadyRedeemed", { name });
    }
  };

  const confirmReset = (entry: ProviderUsageResets) => {
    const name = labelFor(entry);
    Alert.alert(
      t("provider.account.resetUsageTitle", { name }),
      t("provider.account.resetUsageDescription", { count: entry.available }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("provider.account.resetUsage"),
          onPress: () => {
            if (resetting !== null) return;
            setResetting(entry.accountId);
            setError(null);
            setFeedback(null);
            admin
              .resetUsage({ provider, accountId: entry.accountId })
              .then(async (outcome) => {
                setFeedback(outcomeMessage(outcome, name));
                await queryClient.invalidateQueries({ queryKey, exact: true });
                await onReset();
                void haptics.notification(outcome === "reset" ? "success" : "warning");
              })
              .catch((cause: unknown) => {
                setError(errorMessage(cause, t("provider.account.resetUsageFailed", { name })));
                void haptics.notification("error");
              })
              .finally(() => setResetting(null));
          },
        },
      ],
    );
  };

  return (
    <SettingsSection title={t("provider.account.resetUsage")} footer={error ?? feedback ?? undefined}>
      {availableResets.map((entry) => {
        const name = labelFor(entry);
        const busy = resetting === entry.accountId;
        return (
          <SettingsRow
            key={entry.accountId}
            disclosure={false}
            disabled={resetting !== null}
            supportingText={availableResets.length > 1 ? name : undefined}
            trailing={
              <Typography.Paragraph className="text-grouped-secondary">
                {format.number(entry.available)}
              </Typography.Paragraph>
            }
            onPress={() => confirmReset(entry)}
          >
            <Typography.Paragraph className="text-accent">
              {t(busy ? "provider.account.resetUsagePending" : "provider.account.resetUsage")}
            </Typography.Paragraph>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

function SignInSection({
  signIn,
  busy,
  code,
  address,
  onCode,
  onAddress,
  onOpen,
  onCopy,
  onSubmitCode,
  onSubmitAddress,
  onCancel,
}: {
  signIn: SignIn;
  busy: boolean;
  code: string;
  address: string;
  onCode: (value: string) => void;
  onAddress: (value: string) => void;
  onOpen: (url: string) => void;
  onCopy: (value: string) => void;
  onSubmitCode: () => void;
  onSubmitAddress: () => void;
  onCancel: () => void;
}) {
  const { t } = useText();
  const accent = String(useCSSVariable("--openbot-accent"));
  const waiting =
    signIn.kind === "starting"
      ? t("mobile.server.providers.starting")
      : signIn.kind === "relay" && !signIn.page
        ? t("mobile.server.providers.relayWaiting")
        : null;
  const url = signIn.kind === "starting" ? null : signIn.kind === "relay" ? (signIn.page?.url ?? null) : signIn.url;
  const footer =
    signIn.kind === "starting"
      ? undefined
      : signIn.kind === "code"
        ? t("mobile.server.providers.codeHint")
        : signIn.kind === "paste"
          ? t("mobile.server.providers.pasteHint")
          : signIn.kind === "link"
            ? t("mobile.server.providers.linkHint")
            : !signIn.page
              ? undefined
              : signIn.page.paste
                ? t("mobile.server.providers.relayPasteHint")
                : t("mobile.server.providers.linkHint");
  return (
    <>
      <SettingsSection title={t("mobile.server.providers.signIn")} footer={footer}>
        {waiting ? (
          <SettingsRow disclosure={false} trailing={<Spinner size="sm" color={accent} />}>
            <Typography.Paragraph className="text-grouped-secondary">{waiting}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {signIn.kind === "code" ? (
          <SettingsRow
            disclosure={false}
            accessibilityLabel={t("mobile.server.providers.copyCode")}
            trailing={
              <Typography.Paragraph className="text-accent">{t("mobile.server.providers.copy")}</Typography.Paragraph>
            }
            onPress={() => onCopy(signIn.userCode)}
          >
            <Typography.Heading type="h4" selectable>
              {signIn.userCode}
            </Typography.Heading>
          </SettingsRow>
        ) : null}
        {url ? (
          <SettingsRow disclosure={false} onPress={() => onOpen(url)}>
            <Typography.Paragraph className="text-accent">{t("mobile.server.providers.openPage")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {signIn.kind === "starting" ? null : (
          <SettingsRow disclosure={false} disabled={busy} onPress={onCancel}>
            <Typography.Paragraph className="text-danger-text">{t("common.cancel")}</Typography.Paragraph>
          </SettingsRow>
        )}
      </SettingsSection>
      {signIn.kind === "paste" ? (
        <PastedValue
          label={t("mobile.server.providers.code")}
          value={code}
          busy={busy}
          onChange={onCode}
          onSubmit={onSubmitCode}
        />
      ) : null}
      {signIn.kind === "relay" && signIn.page?.paste ? (
        <PastedValue
          label={t("mobile.server.providers.address")}
          value={address}
          busy={busy}
          onChange={onAddress}
          onSubmit={onSubmitAddress}
        />
      ) : null}
    </>
  );
}

/** A code or an address that the user pastes back from the provider's page. */
function PastedValue({
  label,
  value,
  busy,
  onChange,
  onSubmit,
}: {
  label: string;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useText();
  return (
    <>
      <SheetFormField
        label={label}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        value={value}
        returnKeyType="done"
        onChangeText={onChange}
        onSubmitEditing={() => {
          if (value.trim()) onSubmit();
        }}
      />
      <SheetSaveAction
        dirty={value.trim().length > 0}
        canSave
        pending={busy}
        label={t("mobile.server.providers.finish")}
        pendingLabel={t("mobile.server.providers.finishing")}
        onSave={onSubmit}
      />
    </>
  );
}

/** The provider's API key on the host. Only its state comes back; the input is cleared after a save. */
function ProviderKeySection({
  serverId,
  admin,
  provider,
  onStatus,
}: {
  serverId: string;
  admin: ProviderAdmin;
  provider: AgentProviderId;
  onStatus: (status: Awaited<ReturnType<ProviderAdmin["setKey"]>>) => Promise<void>;
}) {
  const { t, errorMessage } = useText();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.providerKey(queryScope, serverId, provider);
  const keyState = useQuery({
    queryKey,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: () => admin.keyState(provider),
  });
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);

  async function change(operation: () => Promise<Awaited<ReturnType<ProviderAdmin["setKey"]>>>) {
    if (locked.current) return;
    locked.current = true;
    setSaving(true);
    setError(null);
    try {
      await onStatus(await operation());
      setDraft("");
      await queryClient.invalidateQueries({ queryKey, exact: true });
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("mobile.server.providers.keyFailed")));
      void haptics.notification("error");
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }

  const saved = keyState.data === "saved";
  const providerHint =
    provider === "claude"
      ? t("provider.settings.claudeKeyInUse")
      : provider === "antigravity"
        ? t("provider.settings.geminiKeyInUse")
        : t("mobile.server.providers.keyHint");
  return (
    <>
      <SettingsSection
        title={t("mobile.server.providers.apiKey")}
        footer={
          error ??
          (keyState.isError
            ? errorMessage(keyState.error, t("mobile.server.providers.keyLoadFailed"))
            : keyState.data === "unreadable"
              ? t("mobile.server.providers.keyUnreadable")
              : providerHint)
        }
      >
        <SettingsRow
          disclosure={false}
          trailing={
            keyState.data ? (
              <Typography.Paragraph className="text-grouped-secondary">
                {t(saved ? "mobile.server.providers.keySaved" : "mobile.server.providers.keyMissing")}
              </Typography.Paragraph>
            ) : null
          }
        >
          <Typography.Paragraph>{t("mobile.server.providers.keyState")}</Typography.Paragraph>
        </SettingsRow>
        {saved ? (
          <SettingsRow
            disclosure={false}
            disabled={saving}
            onPress={() =>
              Alert.alert(currentText().t("mobile.server.providers.removeKeyTitle"), undefined, [
                { text: currentText().t("common.cancel"), style: "cancel" },
                {
                  text: currentText().t("mobile.server.providers.removeKey"),
                  style: "destructive",
                  onPress: () => void change(() => admin.clearKey(provider)),
                },
              ])
            }
          >
            <Typography.Paragraph className="text-danger-text">
              {t("mobile.server.providers.removeKey")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      <SheetFormField
        label={t(saved ? "mobile.server.providers.replaceKey" : "mobile.server.providers.newKey")}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        editable={!saving}
        maxLength={512}
        value={draft}
        onChangeText={(value) => {
          setDraft(value);
          setError(null);
        }}
      />
      <SheetSaveAction
        dirty={draft.trim().length > 0}
        canSave
        pending={saving}
        label={t("mobile.server.providers.saveKey")}
        onSave={() => void change(() => admin.setKey(provider, draft.trim()))}
      />
    </>
  );
}

/**
 * MiniMax M Plan API key entry saved in the host's shared secrets vault (`MINIMAX_API_KEY`).
 * The host watches the shared secrets ledger and refreshes MiniMax availability automatically.
 */
function MiniMaxKeySection({ serverId, onChanged }: { serverId: string; onChanged: () => void }) {
  const { t, errorMessage } = useText();
  const { channelsApi } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.providerKey(queryScope, serverId, "minimax-secret");
  const secretQuery = useQuery({
    queryKey,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async () => {
      const result = await channelsApi(serverId).workspaceSecrets();
      return result.secrets.some((item) => item.scope === "shared" && item.name === MINIMAX_KEY_NAME);
    },
  });
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);

  async function mutate(operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setSaving(true);
    setError(null);
    try {
      await operation();
      setDraft("");
      await queryClient.invalidateQueries({ queryKey, exact: true });
      onChanged();
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("mobile.server.providers.keyFailed")));
      void haptics.notification("error");
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }

  const saved = secretQuery.data === true;
  return (
    <>
      <SettingsSection
        title={t("mobile.server.providers.apiKey")}
        footer={
          error ??
          (secretQuery.isError
            ? errorMessage(secretQuery.error, t("mobile.server.providers.keyLoadFailed"))
            : t("mobile.server.providers.keyHint"))
        }
      >
        <SettingsRow
          disclosure={false}
          trailing={
            secretQuery.data !== undefined ? (
              <Typography.Paragraph className="text-grouped-secondary">
                {t(saved ? "mobile.server.providers.keySaved" : "mobile.server.providers.keyMissing")}
              </Typography.Paragraph>
            ) : null
          }
        >
          <Typography.Paragraph>{t("mobile.server.providers.keyState")}</Typography.Paragraph>
        </SettingsRow>
        {saved ? (
          <SettingsRow
            disclosure={false}
            disabled={saving}
            onPress={() =>
              Alert.alert(currentText().t("mobile.server.providers.removeKeyTitle"), undefined, [
                { text: currentText().t("common.cancel"), style: "cancel" },
                {
                  text: currentText().t("mobile.server.providers.removeKey"),
                  style: "destructive",
                  onPress: () =>
                    void mutate(() =>
                      channelsApi(serverId).workspaceSecretRemove({ scope: "shared", name: MINIMAX_KEY_NAME }),
                    ),
                },
              ])
            }
          >
            <Typography.Paragraph className="text-danger-text">
              {t("mobile.server.providers.removeKey")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      <SheetFormField
        label={t(saved ? "mobile.server.providers.replaceKey" : "mobile.server.providers.newKey")}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        editable={!saving}
        maxLength={512}
        value={draft}
        onChangeText={(value) => {
          setDraft(value);
          setError(null);
        }}
      />
      <SheetSaveAction
        dirty={draft.trim().length > 0}
        canSave
        pending={saving}
        label={t("mobile.server.providers.saveKey")}
        onSave={() =>
          void mutate(() =>
            channelsApi(serverId).workspaceSecretSave({
              scope: "shared",
              name: MINIMAX_KEY_NAME,
              value: draft.trim(),
            }),
          )
        }
      />
    </>
  );
}
