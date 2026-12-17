import {
  isHeld,
  shortWalletAddress,
  type WalletActivityItemView,
  type WalletActivityView,
  type WalletAssetView,
  type WalletNetworkFilter,
  type WalletPortfolioView,
  walletActivityFor,
  walletAssetsFor,
  walletCoinGlyph,
  walletNetwork,
  walletNetworksOf,
  walletTotalFor,
  walletTransactionUrl,
} from "@openbot/contracts/wallets";
import { hostWalletCalls } from "@openbot/team-client/wallets-port";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ExternalLink from "lucide-react-native/icons/external-link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, Linking, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useSpaceWallets } from "@/features/spaces/model/use-space-wallets";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { QrCodeSvg } from "@/shared/components/qr-code-svg";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

/** How often the open screen reads the chains again. The host keeps an answer for 30 seconds. */
const REFRESH_MS = 60_000;

type Tab = "assets" | "activity";

/**
 * The wallet viewer of the space: the account, the total in US dollars, a network filter, the
 * assets and the latest transactions. It only reads; wallets are made, imported and given to agents
 * in Wallet settings (the space's wallet screen). Only the owner sees it.
 */
export function WalletScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const dark = isDarkTheme(theme);
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const allAgents = useMobileWorkspaceSelector((state) => state.agents);
  const serverId = params.serverId || activeServer.id;
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const isOwner = server.role === "owner";
  const spaces = useServerSpaces(serverId);
  const spaceId = spaces.available ? spaces.currentSpaceId : null;
  const wallets = useSpaceWallets(serverId, spaceId, online && isOwner);
  const calls = useMemo(() => hostWalletCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const muted = String(useThemeColor("muted"));

  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("assets");
  const [filter, setFilter] = useState<WalletNetworkFilter>("all");
  const [showEmpty, setShowEmpty] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [portfolio, setPortfolio] = useState<WalletPortfolioView | null>(null);
  const [activity, setActivity] = useState<WalletActivityView | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  const wallet = wallets?.find((item) => item.id === picked) ?? wallets?.[0];
  const walletId = wallet?.id ?? null;
  const networks = walletNetworksOf(wallet?.chain ?? "evm");
  const network: WalletNetworkFilter = networks.some((item) => item.id === filter) ? filter : "all";

  const load = useCallback(
    async (fresh: boolean) => {
      if (!walletId) return;
      const mine = ++run.current;
      setRefreshing(true);
      const [coins, moves] = await Promise.allSettled([
        calls.portfolio(walletId, fresh),
        calls.activity(walletId, fresh),
      ]);
      if (mine !== run.current) return;
      if (coins.status === "fulfilled") setPortfolio(coins.value);
      if (moves.status === "fulfilled") setActivity(moves.value);
      const failure = coins.status === "rejected" ? coins.reason : moves.status === "rejected" ? moves.reason : null;
      setError(failure === null ? null : errorMessage(failure, t("wallets.view.loadFailed")));
      setRefreshing(false);
    },
    [calls, errorMessage, t, walletId],
  );

  // Another wallet starts from nothing, so the last one's numbers are never read as this one's.
  useEffect(() => {
    setPortfolio(null);
    setActivity(null);
    setError(null);
    void load(false);
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void load(false);
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
      run.current += 1;
    };
  }, [load]);

  const total = portfolio ? walletTotalFor(portfolio, network) : null;
  const assets = portfolio ? walletAssetsFor(portfolio, network, showEmpty) : [];
  const items = activity ? walletActivityFor(activity, network) : [];
  const agentName = (agentId: string) => allAgents.find((agent) => agent.id === agentId)?.name ?? agentId;
  const networkName = (id: string) => walletNetwork(id)?.name ?? id;
  const amountText = (amount: string) => {
    const value = Number(amount);
    if (!Number.isFinite(value)) return amount;
    return value === 0 ? "0" : format.number(value, { maximumFractionDigits: value >= 1000 ? 2 : 6 });
  };

  if (!isOwner || !online || (wallets !== null && wallets.length === 0) || !wallet) {
    return (
      <View className="flex-1 items-center justify-center bg-background px-8">
        {wallets === null && online && isOwner ? (
          <ActivityIndicator />
        ) : (
          <Typography.Paragraph align="center" className="text-muted">
            {isOwner ? t("wallets.view.assetsEmpty") : t("wallets.ownerOnly")}
          </Typography.Paragraph>
        )}
      </View>
    );
  }

  const copy = () => void Clipboard.setStringAsync(wallet.address).then(() => void haptics.notification("success"));

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-5 px-4 pt-4"
      contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
    >
      <SettingsSection>
        {wallets && wallets.length > 1 ? (
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker
                value={wallet.id}
                label={t("wallets.view.picker")}
                enabled
                dark={dark}
                options={wallets.map((item) => ({ value: item.id, label: item.name }))}
                onChange={setPicked}
              />
            }
          >
            <Typography.Paragraph>{t("wallets.view.picker")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        <SettingsRow value={shortWalletAddress(wallet.address)} onPress={copy} disclosure={false}>
          <Typography.Paragraph>{wallet.name}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker
              value={network}
              label={t("wallets.network")}
              enabled
              dark={dark}
              options={[
                { value: "all", label: t("wallets.view.allNetworks") },
                ...networks.map((item) => ({ value: item.id, label: item.name })),
              ]}
              onChange={setFilter}
            />
          }
        >
          <Typography.Paragraph>{t("wallets.network")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      <View className="items-center gap-1 py-2">
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {network === "all"
            ? t("wallets.view.totalAll")
            : t("wallets.view.totalOn", { network: networkName(network) })}
        </Typography.Paragraph>
        <Typography.Paragraph weight="bold" accessibilityLiveRegion="polite" style={{ fontSize: 40, lineHeight: 48 }}>
          {format.currencyUsd(total?.usd ?? 0)}
        </Typography.Paragraph>
        {total && total.unpriced > 0 ? (
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {t("wallets.view.unpriced", { count: total.unpriced })}
          </Typography.Paragraph>
        ) : null}
        <Button className="mt-3" variant="secondary" size="sm" onPress={() => setReceiving((open) => !open)}>
          <Button.Label>{t("wallets.view.receive")}</Button.Label>
        </Button>
      </View>

      {receiving ? (
        <View className="items-center gap-3 rounded-grouped bg-grouped p-5" style={{ borderCurve: "continuous" }}>
          <QrCodeSvg value={wallet.address} size={200} label={t("wallets.view.qrLabel")} />
          <Typography.Paragraph selectable align="center" style={typeScale.caption}>
            {wallet.address}
          </Typography.Paragraph>
          <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
            {t("wallets.view.receiveHint", { networks: format.list(networks.map((item) => item.name)) })}
          </Typography.Paragraph>
          <Button variant="secondary" size="sm" onPress={copy}>
            <Button.Label>{t("wallets.copy")}</Button.Label>
          </Button>
        </View>
      ) : null}

      {(tab === "assets" ? portfolio?.failed : activity?.failed)?.map((entry) => (
        <Typography.Paragraph
          key={entry.networkId}
          accessibilityRole="alert"
          className="text-warning-text"
          style={typeScale.small}
        >
          {tab === "assets"
            ? t("wallets.view.networkFailed", { network: networkName(entry.networkId) })
            : t("wallets.view.activityFailed", { network: networkName(entry.networkId) })}
        </Typography.Paragraph>
      ))}

      <UsageSegments
        value={tab}
        accessibilityLabel={t("workspace.view.wallet")}
        options={[
          { value: "assets", label: t("wallets.view.tab.assets") },
          { value: "activity", label: t("wallets.view.tab.activity") },
        ]}
        onChange={setTab}
      />

      {error && !portfolio ? (
        <View className="items-center gap-3 py-6">
          <Typography.Paragraph accessibilityRole="alert" align="center" className="text-danger-text">
            {t("wallets.view.loadFailed")}
          </Typography.Paragraph>
          <Button variant="secondary" size="sm" onPress={() => void load(true)}>
            <Button.Label>{t("common.retry")}</Button.Label>
          </Button>
        </View>
      ) : tab === "assets" ? (
        <>
          <SettingsSection>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                value={showEmpty}
                disabled={false}
                dark={dark}
                label={t("wallets.view.showEmpty")}
                onValueChange={setShowEmpty}
              />
            </SettingsRow>
          </SettingsSection>
          {!portfolio ? (
            <ActivityIndicator />
          ) : assets.length === 0 ? (
            <EmptyText title={t("wallets.view.assetsEmpty")} hint={t("wallets.view.assetsEmptyHint")} />
          ) : (
            <SettingsSection>
              {assets.map((asset) => (
                <AssetRow
                  key={`${asset.networkId}:${asset.token ?? "native"}`}
                  asset={asset}
                  network={network === "all" ? networkName(asset.networkId) : null}
                  amount={amountText(asset.amount)}
                  value={asset.usd === null ? "–" : format.currencyUsd(asset.usd)}
                />
              ))}
            </SettingsSection>
          )}
        </>
      ) : !activity ? (
        <ActivityIndicator />
      ) : items.length === 0 ? (
        <EmptyText title={t("wallets.view.activityEmpty")} hint={t("wallets.view.activityEmptyHint")} />
      ) : (
        <SettingsSection>
          {items.map((item) => (
            <ActivityRowView
              key={`${item.networkId}:${item.hash}:${item.symbol ?? ""}`}
              item={item}
              network={network === "all" ? networkName(item.networkId) : null}
              amount={item.amount === null ? "–" : amountText(item.amount)}
              agent={item.agentId ? agentName(item.agentId) : null}
              time={
                item.at === null
                  ? ""
                  : format.date(item.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
              }
              iconColor={muted}
            />
          ))}
        </SettingsSection>
      )}

      <SettingsSection>
        <SettingsRow
          onPress={() => spaceId && pushGuarded({ pathname: "/space-switcher/wallets", params: { serverId, spaceId } })}
        >
          <Typography.Paragraph>{t("wallets.view.settings")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    </ScrollView>
  );
}

function EmptyText({ title, hint }: { title: string; hint: string }) {
  return (
    <View className="items-center gap-1 px-6 py-8">
      <Typography.Paragraph weight="semibold" align="center">
        {title}
      </Typography.Paragraph>
      <Typography.Paragraph align="center" className="text-muted" style={typeScale.caption}>
        {hint}
      </Typography.Paragraph>
    </View>
  );
}

function CoinMark({ symbol }: { symbol: string }) {
  return (
    <View className="size-10 items-center justify-center rounded-full bg-default">
      <Typography.Paragraph weight="bold">{walletCoinGlyph(symbol)}</Typography.Paragraph>
    </View>
  );
}

function AssetRow({
  asset,
  network,
  amount,
  value,
}: {
  asset: WalletAssetView;
  network: string | null;
  amount: string;
  value: string;
}) {
  return (
    <SettingsRow
      disclosure={false}
      leading={<CoinMark symbol={asset.symbol} />}
      supportingText={network ? `${asset.name} · ${network}` : asset.name}
      trailing={
        <View className="items-end gap-0.5">
          <Typography.Paragraph weight="medium" className={isHeld(asset) ? undefined : "text-muted"}>
            {value}
          </Typography.Paragraph>
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {amount} {asset.symbol}
          </Typography.Paragraph>
        </View>
      }
    >
      <Typography.Paragraph weight="semibold" className={isHeld(asset) ? undefined : "text-muted"}>
        {asset.symbol}
      </Typography.Paragraph>
    </SettingsRow>
  );
}

function ActivityRowView({
  item,
  network,
  amount,
  agent,
  time,
  iconColor,
}: {
  item: WalletActivityItemView;
  network: string | null;
  amount: string;
  agent: string | null;
  time: string;
  iconColor: string;
}) {
  const { t } = useText();
  const title =
    item.symbol === null
      ? item.direction === "other"
        ? t("wallets.view.transaction")
        : t("wallets.view.contractCall")
      : item.direction === "in"
        ? t("wallets.view.received", { symbol: item.symbol })
        : t("wallets.view.sent", { symbol: item.symbol });
  const who = item.counterparty
    ? item.direction === "in"
      ? t("wallets.view.from", { address: shortWalletAddress(item.counterparty) })
      : t("wallets.view.to", { address: shortWalletAddress(item.counterparty) })
    : null;
  const url = walletTransactionUrl(item.networkId, item.hash);
  const status =
    item.status === "failed"
      ? t("wallets.view.status.failed")
      : item.status === "pending"
        ? t("wallets.view.status.pending")
        : null;
  const lines = [network ? `${who ?? ""} · ${network}` : who, agent ? t("wallets.view.byAgent", { agent }) : null]
    .filter((line): line is string => Boolean(line))
    .join("\n");
  return (
    <SettingsRow
      disclosure={false}
      accessibilityLabel={t("wallets.view.explorer")}
      leading={<CoinMark symbol={item.symbol ?? ""} />}
      supportingText={lines || undefined}
      onPress={url ? () => void Linking.openURL(url) : undefined}
      trailing={
        <View className="flex-row items-center gap-2">
          <View className="items-end gap-0.5">
            <Typography.Paragraph weight="medium" className={item.direction === "in" ? "text-success-text" : undefined}>
              {item.symbol === null
                ? amount
                : `${item.direction === "in" ? "+" : item.direction === "out" ? "−" : ""}${amount} ${item.symbol}`}
            </Typography.Paragraph>
            <Typography.Paragraph
              className={item.status === "failed" ? "text-danger-text" : "text-muted"}
              style={typeScale.small}
            >
              {[status, time].filter(Boolean).join(" · ")}
            </Typography.Paragraph>
          </View>
          {url ? <ExternalLink size={16} color={iconColor} strokeWidth={1.8} /> : null}
        </View>
      }
    >
      <Typography.Paragraph weight="semibold">{title}</Typography.Paragraph>
    </SettingsRow>
  );
}
