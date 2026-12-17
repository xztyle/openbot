import {
  type WalletBalanceView,
  type WalletChain,
  type WalletView,
  walletNetwork,
  walletNetworksOf,
} from "@openbot/contracts/wallets";
import { hostWalletCalls } from "@openbot/team-client/wallets-port";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useUniwind } from "uniwind";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { agentSpaceFromSnapshot } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";

const REVEAL_MS = 60_000;

function isMissingRoute(error: unknown): boolean {
  const reference = error instanceof Error && "reference" in error ? error.reference : undefined;
  return reference === "http/404";
}

interface Revealed {
  walletId: string;
  kind: "seed" | "key";
  secret: string;
}

/**
 * The wallets of one space. Only the owner sees it. A private key or recovery phrase that the owner
 * types is sent in one call and never kept: the field is cleared when the call ends. The one-time
 * reveal hides itself after a minute.
 */
export function SpaceWalletsScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const dark = isDarkTheme(theme);
  const params = useLocalSearchParams<{ serverId?: string; spaceId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const allAgents = useMobileWorkspaceSelector((state) => state.agents);
  const serverId = params.serverId || activeServer.id;
  const spaceId = params.spaceId ?? "";
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const isOwner = server.role === "owner";
  const spaces = useServerSpaces(serverId);
  const calls = useMemo(() => hostWalletCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const agents = useMemo(
    () =>
      allAgents.filter((agent) => agent.serverId === serverId && agentSpaceFromSnapshot(spaces, agent.id) === spaceId),
    [allAgents, serverId, spaceId, spaces],
  );

  const [wallets, setWallets] = useState<WalletView[] | null>(null);
  const [balances, setBalances] = useState<Record<string, WalletBalanceView | "loading">>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<"create" | "import" | null>(null);
  const [draft, setDraft] = useState<{ name: string; chain: WalletChain; secret: string }>({
    name: "",
    chain: "evm",
    secret: "",
  });
  const [edits, setEdits] = useState<Record<string, { name?: string; limit?: string; rpc?: string }>>({});
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const lock = useRef(false);

  const fail = useCallback(
    (failure: unknown, fallback: string) =>
      setError(isMissingRoute(failure) ? t("wallets.unsupported") : errorMessage(failure, fallback)),
    [errorMessage, t],
  );

  const readBalance = useCallback(
    (wallet: WalletView) => {
      setBalances((current) => ({ ...current, [wallet.id]: "loading" }));
      calls
        .balance(wallet.id)
        .then((balance) => setBalances((current) => ({ ...current, [wallet.id]: balance })))
        .catch(() =>
          setBalances((current) => {
            const { [wallet.id]: _gone, ...rest } = current;
            return rest;
          }),
        );
    },
    [calls],
  );

  useEffect(() => {
    if (!online || !spaceId || !isOwner) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    calls
      .list(spaceId)
      .then((list) => {
        if (cancelled) return;
        setWallets(list);
        for (const wallet of list) readBalance(wallet);
      })
      .catch((failure: unknown) => {
        if (!cancelled) fail(failure, t("wallets.loadFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [calls, fail, isOwner, online, readBalance, spaceId, t]);

  // The secret goes away after a minute, and when the screen closes.
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [revealed]);
  useEffect(() => () => setRevealed(null), []);

  const replace = (wallet: WalletView) =>
    setWallets((current) => (current ?? []).map((item) => (item.id === wallet.id ? wallet : item)));

  const run = useCallback(
    async <A,>(action: () => Promise<A>, fallback: string): Promise<A | undefined> => {
      if (lock.current) return undefined;
      lock.current = true;
      setBusy(true);
      setError(null);
      try {
        const result = await action();
        void haptics.notification("success");
        return result;
      } catch (failure) {
        void haptics.notification("error");
        fail(failure, fallback);
        return undefined;
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [fail],
  );

  const submitAdd = async () => {
    if (!adding) return;
    const name = draft.name.trim();
    const secret = draft.secret;
    const created = await run(
      () =>
        adding === "create"
          ? calls.create({ spaceId, name, chain: draft.chain })
          : calls.import({ spaceId, name, chain: draft.chain, secret }),
      t("wallets.createFailed"),
    );
    // The typed secret never stays in state.
    setDraft((current) => ({ ...current, secret: "" }));
    if (created) {
      setWallets((current) => [...(current ?? []), created]);
      readBalance(created);
      setDraft({ name: "", chain: "evm", secret: "" });
      setAdding(null);
    }
  };

  const saveEdit = async (wallet: WalletView) => {
    const edit = edits[wallet.id] ?? {};
    const change: Parameters<typeof calls.update>[1] = {};
    if (edit.name !== undefined && edit.name.trim() !== wallet.name) change.name = edit.name.trim();
    if (edit.limit !== undefined) {
      const text = edit.limit.trim();
      const value = text === "" ? null : Number(text.replace(",", "."));
      if (value !== null && (!Number.isFinite(value) || value <= 0)) return;
      if (value !== wallet.dailyLimitUsd) change.dailyLimitUsd = value;
    }
    if (edit.rpc !== undefined) change.rpcUrls = { [wallet.networkId]: edit.rpc.trim() };
    if (Object.keys(change).length === 0) return;
    const next = await run(() => calls.update(wallet.id, change), t("wallets.saveFailed"));
    if (next) {
      replace(next);
      setEdits((current) => {
        const { [wallet.id]: _done, ...rest } = current;
        return rest;
      });
    }
  };

  const update = async (wallet: WalletView, change: Parameters<typeof calls.update>[1], reread = false) => {
    const next = await run(() => calls.update(wallet.id, change), t("wallets.saveFailed"));
    if (next) {
      replace(next);
      if (reread) readBalance(next);
    }
  };

  const copy = (address: string) => {
    void Clipboard.setStringAsync(address).then(() => void haptics.notification("success"));
  };

  const confirmReveal = (wallet: WalletView) => {
    const text = currentText();
    Alert.alert(text.t("wallets.exportConfirmTitle"), text.t("wallets.exportConfirmBody"), [
      { text: text.t("common.cancel"), style: "cancel" },
      {
        text: text.t("wallets.exportConfirm"),
        style: "destructive",
        onPress: () =>
          void run(() => calls.reveal(wallet.id), text.t("wallets.exportFailed")).then((result) => {
            if (result) {
              setRevealed({ walletId: wallet.id, ...result });
              replace({ ...wallet, exported: true });
            }
          }),
      },
    ]);
  };

  const confirmRemove = (wallet: WalletView) => {
    const text = currentText();
    Alert.alert(
      text.t("wallets.removeConfirmTitle", { name: wallet.name }),
      [text.t("wallets.removeConfirmBody"), wallet.exported ? "" : text.t("wallets.removeNotSaved")]
        .filter(Boolean)
        .join("\n\n"),
      [
        { text: text.t("common.cancel"), style: "cancel" },
        {
          text: text.t("wallets.removeConfirm"),
          style: "destructive",
          onPress: () =>
            void run(() => calls.remove(wallet.id).then(() => true), text.t("wallets.removeFailed")).then((done) => {
              if (done) setWallets((current) => (current ?? []).filter((item) => item.id !== wallet.id));
            }),
        },
      ],
    );
  };

  const kindText = (chain: WalletChain) => (chain === "evm" ? t("wallets.chain.evm") : t("wallets.chain.solana"));
  const locked = busy;
  const addValid = draft.name.trim().length > 0 && (adding === "create" || draft.secret.trim().length > 0);

  if (!isOwner) {
    return (
      <SheetScrollView className="bg-sheet" contentContainerClassName="gap-6 px-4 pt-5 pb-safe-offset-5">
        <Typography.Paragraph type="body-xs" className="px-1 text-grouped-secondary">
          {t("wallets.ownerOnly")}
        </Typography.Paragraph>
      </SheetScrollView>
    );
  }

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-6 px-4 pt-5 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {loading ? <ActivityIndicator accessibilityRole="progressbar" /> : null}
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
      <Typography.Paragraph type="body-xs" className="px-1 text-grouped-secondary">
        {t("wallets.info")}
      </Typography.Paragraph>

      {wallets && wallets.length === 0 ? (
        <SettingsSection title={t("wallets.empty")} footer={t("wallets.emptyHint")}>
          {null}
        </SettingsSection>
      ) : null}

      {(wallets ?? []).map((wallet) => {
        const balance = balances[wallet.id];
        const edit = edits[wallet.id] ?? {};
        const networks = walletNetworksOf(wallet.chain);
        const network = walletNetwork(wallet.networkId);
        const shown = revealed?.walletId === wallet.id ? revealed : null;
        const balanceText =
          balance === "loading"
            ? t("wallets.balanceLoading")
            : !balance || balance.amount === null
              ? t("wallets.balanceUnknown")
              : [
                  `${balance.amount} ${balance.symbol}`,
                  balance.usd === null ? "" : t("wallets.balanceUsd", { usd: String(balance.usd) }),
                ]
                  .filter(Boolean)
                  .join(" · ");
        return (
          <View key={wallet.id} className="gap-3">
            <SettingsSection
              title={wallet.name}
              footer={`${kindText(wallet.chain)} · ${wallet.source === "generated" ? t("wallets.source.generated") : t("wallets.source.imported")}`}
            >
              <SettingsRow disclosure={false} supportingText={wallet.address} onPress={() => copy(wallet.address)}>
                <Typography.Paragraph>{t("wallets.copy")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow disclosure={false} supportingText={balanceText} onPress={() => readBalance(wallet)}>
                <Typography.Paragraph>{t("wallets.balance")}</Typography.Paragraph>
              </SettingsRow>
              {networks.length > 1 ? (
                <SettingsRow disclosure={false}>
                  <View className="flex-row items-center justify-between">
                    <Typography.Paragraph>{t("wallets.network")}</Typography.Paragraph>
                    <SettingsPicker
                      value={wallet.networkId}
                      label={t("wallets.network")}
                      enabled={!locked}
                      dark={dark}
                      options={networks.map((item) => ({ value: item.id, label: item.name }))}
                      onChange={(networkId) => void update(wallet, { networkId }, true)}
                    />
                  </View>
                </SettingsRow>
              ) : null}
            </SettingsSection>

            <SheetFormField
              label={t("wallets.name")}
              appearance="soft"
              value={edit.name ?? wallet.name}
              onChangeText={(name) => setEdits((current) => ({ ...current, [wallet.id]: { ...edit, name } }))}
            />
            <SheetFormField
              label={t("wallets.networkAddress", { network: network?.name ?? wallet.networkId })}
              appearance="soft"
              value={edit.rpc ?? wallet.rpcUrls[wallet.networkId] ?? ""}
              placeholder={network?.defaultRpcUrl ?? t("wallets.networkDefault")}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              onChangeText={(rpc) => setEdits((current) => ({ ...current, [wallet.id]: { ...edit, rpc } }))}
            />
            <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
              {t("wallets.networkAddressHint")}
            </Typography.Paragraph>
            <SheetFormField
              label={t("wallets.dailyLimit")}
              appearance="soft"
              value={edit.limit ?? (wallet.dailyLimitUsd === null ? "" : String(wallet.dailyLimitUsd))}
              keyboardType="decimal-pad"
              onChangeText={(limit) => setEdits((current) => ({ ...current, [wallet.id]: { ...edit, limit } }))}
            />
            <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
              {t("wallets.dailyLimitHint")}
            </Typography.Paragraph>
            {Object.keys(edit).length > 0 ? (
              <Button variant="primary" isDisabled={locked} onPress={() => void saveEdit(wallet)}>
                <Button.Label>{t("wallets.save")}</Button.Label>
              </Button>
            ) : null}

            <SettingsSection
              title={t("wallets.agents")}
              footer={
                agents.length === 0
                  ? t("wallets.agentsEmpty")
                  : wallet.agentIds.length === 0
                    ? t("wallets.agentsNone")
                    : undefined
              }
            >
              {agents.map((agent) => (
                <SettingsRow key={agent.id} disclosure={false}>
                  <SettingsSwitch
                    label={agent.name}
                    value={wallet.agentIds.includes(agent.id)}
                    disabled={locked}
                    dark={dark}
                    onValueChange={(on) =>
                      void update(wallet, {
                        agentIds: on
                          ? [...new Set([...wallet.agentIds, agent.id])]
                          : wallet.agentIds.filter((id) => id !== agent.id),
                      })
                    }
                  />
                </SettingsRow>
              ))}
            </SettingsSection>

            {shown ? (
              <View className="gap-2">
                <Typography.Paragraph className="px-1 font-semibold">
                  {shown.kind === "seed" ? t("wallets.exportSeed") : t("wallets.exportKey")}
                </Typography.Paragraph>
                <Typography.Paragraph selectable className="px-1">
                  {shown.secret}
                </Typography.Paragraph>
                <Typography.Paragraph type="body-xs" className="px-1 text-grouped-secondary">
                  {t("wallets.exportWarning")}
                </Typography.Paragraph>
                <Button variant="secondary" onPress={() => setRevealed(null)}>
                  <Button.Label>{t("wallets.exportHide")}</Button.Label>
                </Button>
              </View>
            ) : (
              <Button variant="secondary" isDisabled={locked} onPress={() => confirmReveal(wallet)}>
                <Button.Label>{t("wallets.export")}</Button.Label>
              </Button>
            )}
            <Button variant="danger-soft" isDisabled={locked} onPress={() => confirmRemove(wallet)}>
              <Button.Label>{t("wallets.remove")}</Button.Label>
            </Button>
          </View>
        );
      })}

      {adding ? (
        <View className="gap-3">
          <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
            {adding === "create" ? t("wallets.createHint") : t("wallets.importHint")}
          </Typography.Paragraph>
          <SheetFormField
            label={t("wallets.name")}
            appearance="soft"
            value={draft.name}
            placeholder={t("wallets.namePlaceholder")}
            onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
          />
          <SettingsSection title={t("wallets.chain")}>
            <SettingsRow disclosure={false}>
              <SettingsPicker
                value={draft.chain}
                label={t("wallets.chain")}
                enabled={!locked}
                dark={dark}
                options={[
                  { value: "evm", label: t("wallets.chain.evm") },
                  { value: "solana", label: t("wallets.chain.solana") },
                ]}
                onChange={(chain) => setDraft((current) => ({ ...current, chain }))}
              />
            </SettingsRow>
          </SettingsSection>
          {adding === "import" ? (
            <>
              <SheetFormField
                label={t("wallets.secret")}
                appearance="soft"
                value={draft.secret}
                secureTextEntry
                autoCorrect={false}
                autoCapitalize="none"
                onChangeText={(secret) => setDraft((current) => ({ ...current, secret }))}
              />
              <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
                {t("wallets.secretHint")}
              </Typography.Paragraph>
            </>
          ) : null}
          <View className="flex-row gap-2">
            <Button variant="primary" isDisabled={!addValid || locked} onPress={() => void submitAdd()}>
              <Button.Label>{adding === "create" ? t("wallets.createButton") : t("wallets.importButton")}</Button.Label>
            </Button>
            <Button
              variant="ghost"
              isDisabled={locked}
              onPress={() => {
                setAdding(null);
                setDraft({ name: "", chain: "evm", secret: "" });
              }}
            >
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
          </View>
        </View>
      ) : wallets ? (
        <View className="gap-2">
          <Button variant="secondary" isDisabled={locked} onPress={() => setAdding("create")}>
            <Button.Label>{t("wallets.create")}</Button.Label>
          </Button>
          <Button variant="secondary" isDisabled={locked} onPress={() => setAdding("import")}>
            <Button.Label>{t("wallets.import")}</Button.Label>
          </Button>
        </View>
      ) : null}
    </SheetScrollView>
  );
}
