import type { WalletActivityView, WalletPortfolioView } from "@openbot/contracts/wallets";
import { EmptyState } from "@openbot/ui";
import { WalletView } from "@openbot/ui/features/wallet/WalletView";
import { WorkspacePaneHeader } from "@openbot/ui/features/workspace/WorkspacePaneHeader";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";
import { useWorkspace } from "./workspace-context";

/** How often the open view reads the chains again. The host keeps an answer for 30 seconds. */
const REFRESH_MS = 60_000;

/**
 * The Wallet view of the space: reads the wallets of the space and their balances and transactions
 * through the host's wallet calls, and reads again every minute while it is open. It only reads: the
 * wallet dialog (Wallet settings) makes, imports and gives out wallets.
 */
export function WorkspaceWalletView() {
  const { t, errorMessage } = useText();
  const ws = useWorkspace();
  const [picked, setPicked] = createSignal<string | null>(null);
  const [portfolio, setPortfolio] = createSignal<WalletPortfolioView | null>(null);
  const [activity, setActivity] = createSignal<WalletActivityView | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [refreshing, setRefreshing] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let token = 0;

  const walletId = (): string | null => {
    const wallets = ws.wallets.list();
    return wallets.find((wallet) => wallet.id === picked())?.id ?? wallets[0]?.id ?? null;
  };

  async function load(fresh: boolean): Promise<void> {
    const calls = ws.env.wallets?.();
    const id = walletId();
    if (!calls || !id) return;
    const mine = ++token;
    setRefreshing(true);
    const [coins, moves] = await Promise.allSettled([calls.portfolio(id, fresh), calls.activity(id, fresh)]);
    // A newer read, or another wallet, took over while this one ran.
    if (mine !== token) return;
    if (coins.status === "fulfilled") setPortfolio(coins.value);
    if (moves.status === "fulfilled") setActivity(moves.value);
    const failure = coins.status === "rejected" ? coins.reason : moves.status === "rejected" ? moves.reason : null;
    setError(failure === null ? null : errorMessage(failure, t("wallets.view.loadFailed")));
    setLoading(false);
    setRefreshing(false);
  }

  // Another wallet starts from nothing, so the last one's numbers are never read as this one's.
  createEffect(walletId, () => {
    setPortfolio(null);
    setActivity(null);
    setError(null);
    setLoading(true);
    void load(false);
  });

  onSettled(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(false);
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  });
  onCleanup(() => {
    token += 1;
  });

  return (
    <Show
      when={walletId()}
      fallback={
        <section class="ws-view" aria-label={t("workspace.view.wallet")}>
          <WorkspacePaneHeader title={t("workspace.view.wallet")} onBack={() => ws.back()} />
          <EmptyState title={t("wallets.view.assetsEmpty")} description={t("wallets.view.assetsEmptyHint")} />
        </section>
      }
    >
      {(id) => (
        <WalletView
          wallets={ws.wallets.list()}
          walletId={id()}
          onWalletChange={setPicked}
          portfolio={portfolio()}
          activity={activity()}
          loading={loading()}
          refreshing={refreshing()}
          error={error()}
          agentName={(agentId) => ws.env.agents().find((agent) => agent.id === agentId)?.name ?? agentId}
          onRefresh={() => void load(true)}
          onOpenSettings={() => {
            const spaceId = ws.spaces.current();
            if (spaceId) ws.openDialog({ kind: "space-wallets", spaceId });
          }}
          onBack={() => ws.back()}
        />
      )}
    </Show>
  );
}
