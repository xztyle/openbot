import {
  isHeld,
  shortWalletAddress,
  type WalletActivityItemView,
  type WalletActivityView,
  type WalletAssetView,
  type WalletNetworkFilter,
  type WalletPortfolioView,
  type WalletView as WalletRecord,
  walletActivityFor,
  walletAssetsFor,
  walletCoinFamily,
  walletCoinGlyph,
  walletNetwork,
  walletNetworksOf,
  walletTotalFor,
  walletTransactionUrl,
} from "@openbot/contracts/wallets";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { Badge } from "../../badge";
import { Button, CopyButton, IconButton } from "../../button";
import { FormDialog } from "../../form-dialog";
import { ArrowDownLeft, ArrowUpRight, Bot, ExternalLink, QrCodeIcon, RefreshCw, Settings, Wallet } from "../../icons";
import { QrCode } from "../../qr-code";
import { SlidingTabs } from "../../sliding-tabs";
import { SwitchField } from "../../switch";
import { useText } from "../../text";
import { cx } from "../../utils";
import { EmptyState, ErrorState, LoadingState } from "../../view-state";
import { WorkspacePaneHeader } from "../workspace/WorkspacePaneHeader";
import { WorkspaceSelect } from "../workspace/WorkspaceSelect";
import { useRecentTime } from "../workspace/workspace-format";

type WalletTab = "assets" | "activity";

export interface WalletViewProps {
  /** The wallets of the space, one or more. The viewer reads them; it changes nothing. */
  wallets: readonly WalletRecord[];
  walletId: string;
  onWalletChange: (walletId: string) => void;
  /** What the wallet holds on every network; null until the first read. */
  portfolio: WalletPortfolioView | null;
  /** The latest transactions; null until the first read. */
  activity: WalletActivityView | null;
  /** The first read is running. */
  loading?: boolean | undefined;
  /** A read is running again (a refresh), with the last answer still on screen. */
  refreshing?: boolean | undefined;
  /** The wallet could not be read at all, in the reader's language. */
  error?: string | null | undefined;
  /** The name of an agent of the space. */
  agentName: (agentId: string) => string;
  onRefresh: () => void;
  /** Opens the wallet dialog, where wallets are made, imported and given to agents. */
  onOpenSettings?: (() => void) | undefined;
  onBack?: (() => void) | undefined;
  class?: string;
}

/** The amount of a coin as a reader sees it: grouped, at most six decimals, never in scientific form. */
function useAmount(): (amount: string) => string {
  const { format } = useText();
  return (amount) => {
    const value = Number(amount);
    if (!Number.isFinite(value)) return amount;
    if (value === 0) return "0";
    const small = Math.abs(value) < 0.000001;
    return format.number(value, { maximumFractionDigits: small ? 8 : value >= 1000 ? 2 : 6 });
  };
}

/**
 * The wallet viewer, as a person reads a wallet app: the account and its address, the total in US
 * dollars, a network filter, the assets, and the latest transactions. It only reads: sending,
 * importing and giving a wallet to agents stay in the wallet dialog that `onOpenSettings` opens.
 */
export function WalletView(props: WalletViewProps): JSX.Element {
  const { t, format } = useText();
  const recent = useRecentTime();
  const [tab, setTab] = createSignal<WalletTab>("assets");
  const [filter, setFilter] = createSignal<WalletNetworkFilter>("all");
  const [showEmpty, setShowEmpty] = createSignal(false);
  const [receiving, setReceiving] = createSignal(false);
  const wallet = createMemo(() => props.wallets.find((entry) => entry.id === props.walletId) ?? props.wallets[0]);
  const networks = createMemo(() => walletNetworksOf(wallet()?.chain ?? "evm"));
  // A filter of another kind of wallet (Solana after Ethereum) falls back to every network.
  const network = createMemo((): WalletNetworkFilter => {
    const chosen = filter();
    return networks().some((entry) => entry.id === chosen) ? chosen : "all";
  });
  /** Names the network on each row when the list mixes several. */
  const showNetwork = () => network() === "all" && networks().length > 1;
  const networkName = (id: string) => walletNetwork(id)?.name ?? id;
  const total = createMemo(() => (props.portfolio ? walletTotalFor(props.portfolio, network()) : null));
  const assets = createMemo(() => (props.portfolio ? walletAssetsFor(props.portfolio, network(), showEmpty()) : []));
  const items = createMemo(() => (props.activity ? walletActivityFor(props.activity, network()) : []));
  // The networks that did not answer for the tab that shows: the assets tab names the balances, the
  // activity tab the history.
  const failedNetworks = createMemo(() =>
    ((tab() === "assets" ? props.portfolio?.failed : props.activity?.failed) ?? []).filter(
      (entry) => network() === "all" || entry.networkId === network(),
    ),
  );
  const usd = (value: number) => format.currencyUsd(value);

  return (
    <section class={cx("ws-view wallet-view", props.class)} aria-label={t("workspace.view.wallet")}>
      <WorkspacePaneHeader
        icon={<Wallet aria-hidden="true" />}
        title={t("workspace.view.wallet")}
        subtitle={wallet()?.name}
        onBack={props.onBack}
        actions={
          <>
            <IconButton
              variant="ghost"
              label={t("wallets.refresh")}
              disabled={props.refreshing || props.loading}
              onClick={() => props.onRefresh()}
            >
              <RefreshCw aria-hidden="true" class={props.refreshing ? "wallet-spin" : undefined} />
            </IconButton>
            <Show when={props.onOpenSettings}>
              {(open) => (
                <Button
                  size="xs"
                  variant="secondary"
                  class="wallet-settings"
                  aria-label={t("wallets.view.settings")}
                  onClick={() => open()()}
                >
                  <Settings aria-hidden="true" />
                  <span class="wallet-settings-label">{t("wallets.view.settings")}</span>
                </Button>
              )}
            </Show>
          </>
        }
      />
      <div class="ws-view-scroll wallet-scroll">
        <Show when={wallet()}>
          {(current) => (
            <div class="wallet-column">
              <div class="wallet-account">
                <Show when={props.wallets.length > 1}>
                  <WorkspaceSelect
                    class="wallet-picker"
                    value={current().id}
                    label={t("wallets.view.picker")}
                    options={props.wallets.map((entry) => ({ value: entry.id, label: entry.name }))}
                    onChange={(id) => props.onWalletChange(id)}
                  />
                </Show>
                <div class="wallet-address">
                  <span class="wallet-address-text" title={current().address}>
                    {shortWalletAddress(current().address)}
                  </span>
                  <CopyButton
                    class="wallet-address-copy"
                    variant="ghost"
                    size="icon-xs"
                    iconOnly
                    value={current().address}
                    label={t("wallets.copy")}
                  />
                </div>
                <Show when={networks().length > 1}>
                  <WorkspaceSelect
                    class="wallet-network"
                    value={network()}
                    label={t("wallets.network")}
                    options={[
                      { value: "all", label: t("wallets.view.allNetworks") },
                      ...networks().map((entry) => ({ value: entry.id, label: entry.name })),
                    ]}
                    onChange={(id) => setFilter(id)}
                  />
                </Show>
              </div>

              <div class="wallet-balance" aria-live="polite">
                <span class="wallet-balance-caption">
                  {network() === "all"
                    ? t("wallets.view.totalAll")
                    : t("wallets.view.totalOn", { network: networkName(network()) })}
                </span>
                <Show
                  when={total()}
                  fallback={
                    <span class="wallet-balance-amount" data-pending="" aria-busy="true">
                      {usd(0)}
                    </span>
                  }
                >
                  {(sum) => <span class="wallet-balance-amount">{usd(sum().usd)}</span>}
                </Show>
                <Show when={props.portfolio && (total()?.usd ?? 0) === 0 && (total()?.unpriced ?? 0) === 0}>
                  <span class="wallet-balance-note">{t("wallets.view.assetsEmptyHint")}</span>
                </Show>
                <Show when={(total()?.unpriced ?? 0) > 0}>
                  <span class="wallet-balance-note">
                    {t("wallets.view.unpriced", { count: total()?.unpriced ?? 0 })}
                  </span>
                </Show>
                <div class="wallet-actions">
                  <Button variant="secondary" size="sm" onClick={() => setReceiving(true)}>
                    <ArrowDownLeft aria-hidden="true" />
                    {t("wallets.view.receive")}
                  </Button>
                </div>
              </div>

              <For each={failedNetworks()} keyed={(entry) => entry.networkId}>
                {(entry) => (
                  <p class="wallet-note" role="status">
                    {tab() === "assets"
                      ? t("wallets.view.networkFailed", { network: networkName(entry().networkId) })
                      : t("wallets.view.activityFailed", { network: networkName(entry().networkId) })}
                  </p>
                )}
              </For>

              <div class="ws-view-tabs wallet-tabs">
                <SlidingTabs.Root
                  value={tab()}
                  onChange={(value) => {
                    if (value === "assets" || value === "activity") setTab(value);
                  }}
                >
                  <SlidingTabs.List aria-label={t("workspace.view.wallet")}>
                    <SlidingTabs.Trigger value="assets">{t("wallets.view.tab.assets")}</SlidingTabs.Trigger>
                    <SlidingTabs.Trigger value="activity">{t("wallets.view.tab.activity")}</SlidingTabs.Trigger>
                  </SlidingTabs.List>
                </SlidingTabs.Root>
                <Show when={tab() === "assets"}>
                  <SwitchField
                    class="wallet-empty-toggle"
                    size="sm"
                    label={t("wallets.view.showEmpty")}
                    checked={showEmpty()}
                    onChange={(checked) => setShowEmpty(checked)}
                  />
                </Show>
              </div>

              <Switch>
                <Match when={props.error && !props.portfolio}>
                  <ErrorState
                    title={t("wallets.view.loadFailed")}
                    description={props.error ?? undefined}
                    onRetry={() => props.onRefresh()}
                    retrying={props.refreshing}
                    size="compact"
                  />
                </Match>
                <Match when={tab() === "assets"}>
                  <Show
                    when={props.portfolio}
                    fallback={<LoadingState rows={4} label={t("common.loading")} class="wallet-loading" />}
                  >
                    <Show
                      when={assets().length > 0}
                      fallback={
                        <EmptyState
                          size="compact"
                          icon={<Wallet />}
                          title={t("wallets.view.assetsEmpty")}
                          description={t("wallets.view.assetsEmptyHint")}
                        />
                      }
                    >
                      <ul class="wallet-list" aria-label={t("wallets.view.tab.assets")}>
                        <For each={assets()} keyed={(asset) => `${asset.networkId}:${asset.token ?? "native"}`}>
                          {(asset) => <AssetRow asset={asset()} showNetwork={showNetwork()} />}
                        </For>
                      </ul>
                    </Show>
                  </Show>
                </Match>
                <Match when={tab() === "activity"}>
                  <Show
                    when={props.activity}
                    fallback={<LoadingState rows={4} label={t("common.loading")} class="wallet-loading" />}
                  >
                    <Show
                      when={items().length > 0}
                      fallback={
                        <EmptyState
                          size="compact"
                          icon={<ArrowUpRight />}
                          title={t("wallets.view.activityEmpty")}
                          description={t("wallets.view.activityEmptyHint")}
                        />
                      }
                    >
                      <ul class="wallet-list" aria-label={t("wallets.view.tab.activity")}>
                        <For each={items()} keyed={(item) => `${item.networkId}:${item.hash}:${item.symbol ?? ""}`}>
                          {(item) => (
                            <ActivityRow
                              item={item()}
                              showNetwork={showNetwork()}
                              agentName={props.agentName}
                              time={recent}
                            />
                          )}
                        </For>
                      </ul>
                    </Show>
                  </Show>
                </Match>
              </Switch>

              <Show when={(tab() === "assets" ? props.portfolio : props.activity)?.updatedAt}>
                {(at) => <p class="wallet-updated">{t("wallets.view.updated", { time: recent(at()) })}</p>}
              </Show>
            </div>
          )}
        </Show>
      </div>
      <Show when={wallet()}>
        {(current) => (
          <FormDialog
            open={receiving()}
            onOpenChange={setReceiving}
            size="sm"
            title={t("wallets.view.receive")}
            description={t("wallets.view.receiveHint", {
              networks: format.list(networks().map((entry) => entry.name)),
            })}
            submitLabel={t("common.done")}
            onSubmit={() => setReceiving(false)}
            hideSecondary
          >
            <div class="wallet-receive">
              <QrCode value={current().address} size={208} label={t("wallets.view.qrLabel")} />
              <code class="wallet-receive-address">{current().address}</code>
              <CopyButton variant="secondary" size="sm" value={current().address} label={t("wallets.copy")} />
            </div>
          </FormDialog>
        )}
      </Show>
    </section>
  );
}

function CoinMark(props: { symbol: string; network?: string | undefined; icon?: JSX.Element }): JSX.Element {
  return (
    <span class="wallet-mark" data-tone={walletCoinFamily(props.symbol)} aria-hidden="true">
      {props.icon ?? walletCoinGlyph(props.symbol)}
      <Show when={props.network}>{(network) => <span class="wallet-mark-network" data-network={network()} />}</Show>
    </span>
  );
}

function AssetRow(props: { asset: WalletAssetView; showNetwork: boolean }): JSX.Element {
  const { format } = useText();
  const amount = useAmount();
  const held = () => isHeld(props.asset);
  return (
    <li class="wallet-row" data-empty={held() ? undefined : ""}>
      <CoinMark symbol={props.asset.symbol} network={props.showNetwork ? props.asset.networkId : undefined} />
      <span class="wallet-row-main">
        <span class="wallet-row-title">
          <span class="wallet-row-symbol">{props.asset.symbol}</span>
          <Show when={props.showNetwork}>
            <Badge variant="secondary">{walletNetwork(props.asset.networkId)?.name ?? props.asset.networkId}</Badge>
          </Show>
        </span>
        <span class="wallet-row-sub">{props.asset.name}</span>
      </span>
      <span class="wallet-row-end">
        <span class="wallet-row-value">{props.asset.usd === null ? "–" : format.currencyUsd(props.asset.usd)}</span>
        <span class="wallet-row-sub">
          {amount(props.asset.amount)} {props.asset.symbol}
        </span>
      </span>
    </li>
  );
}

function ActivityRow(props: {
  item: WalletActivityItemView;
  showNetwork: boolean;
  agentName: (agentId: string) => string;
  time: (at: number) => string;
}): JSX.Element {
  const { t } = useText();
  const amount = useAmount();
  const url = () => walletTransactionUrl(props.item.networkId, props.item.hash);
  const title = () =>
    props.item.symbol === null
      ? props.item.direction === "other"
        ? t("wallets.view.transaction")
        : t("wallets.view.contractCall")
      : props.item.direction === "in"
        ? t("wallets.view.received", { symbol: props.item.symbol })
        : t("wallets.view.sent", { symbol: props.item.symbol });
  const who = () =>
    props.item.counterparty
      ? props.item.direction === "in"
        ? t("wallets.view.from", { address: shortWalletAddress(props.item.counterparty) })
        : t("wallets.view.to", { address: shortWalletAddress(props.item.counterparty) })
      : null;
  return (
    <li class="wallet-row" data-direction={props.item.direction} data-status={props.item.status}>
      <CoinMark
        symbol={props.item.symbol ?? ""}
        icon={
          props.item.direction === "in" ? (
            <ArrowDownLeft />
          ) : props.item.direction === "out" ? (
            <ArrowUpRight />
          ) : (
            <QrCodeIcon />
          )
        }
      />
      <span class="wallet-row-main">
        <span class="wallet-row-title">
          <span class="wallet-row-symbol">{title()}</span>
        </span>
        <span class="wallet-row-sub">
          <Show when={props.showNetwork}>
            <Badge variant="secondary">{walletNetwork(props.item.networkId)?.name ?? props.item.networkId}</Badge>
          </Show>
          <Show when={who()}>{(text) => <span>{text()}</span>}</Show>
          <Show when={props.item.agentId}>
            {(agentId) => (
              <span class="wallet-agent">
                <Bot aria-hidden="true" />
                {t("wallets.view.byAgent", { agent: props.agentName(agentId()) })}
              </span>
            )}
          </Show>
        </span>
      </span>
      <span class="wallet-row-end">
        <span class="wallet-row-value" data-direction={props.item.direction}>
          <Show when={props.item.amount !== null && props.item.symbol !== null} fallback="–">
            {props.item.direction === "in" ? "+" : props.item.direction === "out" ? "−" : ""}
            {amount(props.item.amount ?? "0")} {props.item.symbol}
          </Show>
        </span>
        <span class="wallet-row-sub">
          <Show when={props.item.status !== "confirmed"}>
            <span class="wallet-status" data-status={props.item.status}>
              {props.item.status === "failed" ? t("wallets.view.status.failed") : t("wallets.view.status.pending")}
            </span>
          </Show>
          <Show when={props.item.at}>{(at) => <span>{props.time(at())}</span>}</Show>
        </span>
      </span>
      <Show when={url()}>
        {(href) => (
          <a
            class="wallet-row-link"
            href={href()}
            target="_blank"
            rel="noreferrer"
            aria-label={`${title()}. ${t("wallets.view.explorer")}`}
            title={t("wallets.view.explorer")}
          >
            <ExternalLink aria-hidden="true" />
          </a>
        )}
      </Show>
    </li>
  );
}
