import type { WalletBalanceView, WalletView } from "@openbot/contracts/wallets";
import type { WalletCalls } from "@openbot/team-client/wallets-port";
import { toast } from "@openbot/ui";
import { SpaceWalletsDialog } from "@openbot/ui/features/spaces/SpaceWalletsDialog";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createStore } from "solid-js";
import { useWorkspace } from "./workspace-context";

interface WalletsState {
  wallets: WalletView[] | null;
  balances: Record<string, WalletBalanceView | undefined>;
  busy: boolean;
  error: string | null;
}

/** The Wallets dialog of one space: loads its wallets and saves through the host's calls, as the owner. */
export function SpaceWallets(props: { spaceId: string; onClose: () => void }) {
  const { t, errorMessage } = useText();
  const ws = useWorkspace();
  const [state, setState] = createStore<WalletsState>({ wallets: null, balances: {}, busy: false, error: null });
  const calls = (): WalletCalls | undefined => ws.env.wallets?.();
  const agents = createMemo(() =>
    ws.env
      .agents()
      .filter((agent) => ws.spaces.agentSpace(agent.id) === props.spaceId)
      .map((agent) => ({ id: agent.id, name: agent.name })),
  );
  const fail = (
    error: unknown,
    fallback:
      | "wallets.saveFailed"
      | "wallets.createFailed"
      | "wallets.removeFailed"
      | "wallets.exportFailed"
      | "wallets.loadFailed",
  ) => {
    const missing = error instanceof Error && /\b404\b|not found/iu.test(error.message);
    setState((draft) => {
      draft.error = missing ? t("wallets.unsupported") : errorMessage(error, t(fallback));
    });
  };
  const readBalance = async (walletId: string) => {
    const current = calls();
    if (!current) return;
    setState((draft) => {
      draft.balances[walletId] = undefined;
    });
    try {
      const balance = await current.balance(walletId);
      setState((draft) => {
        draft.balances[walletId] = balance;
      });
    } catch {
      setState((draft) => {
        draft.balances[walletId] = {
          walletId,
          networkId: "",
          symbol: "",
          amount: null,
          usd: null,
          error: t("wallets.balanceUnknown"),
        };
      });
    }
  };
  const run = async <A,>(action: (calls: WalletCalls) => Promise<A>, fallback: Parameters<typeof fail>[1]) => {
    const current = calls();
    if (!current) return undefined;
    setState((draft) => {
      draft.busy = true;
      draft.error = null;
    });
    try {
      return await action(current);
    } catch (error) {
      fail(error, fallback);
      return undefined;
    } finally {
      setState((draft) => {
        draft.busy = false;
      });
    }
  };
  const load = async () => {
    const wallets = await run((current) => current.list(props.spaceId), "wallets.loadFailed");
    if (!wallets) return;
    setState((draft) => {
      draft.wallets = wallets;
    });
    for (const wallet of wallets) void readBalance(wallet.id);
  };
  createEffect(
    () => props.spaceId,
    () => void load(),
  );
  const replace = (wallet: WalletView) =>
    setState((draft) => {
      draft.wallets = (draft.wallets ?? []).some((entry) => entry.id === wallet.id)
        ? (draft.wallets ?? []).map((entry) => (entry.id === wallet.id ? wallet : entry))
        : [...(draft.wallets ?? []), wallet];
    });
  return (
    <SpaceWalletsDialog
      open
      owner={ws.env.reader().role === "owner"}
      wallets={state.wallets}
      agents={agents()}
      balances={state.balances}
      busy={state.busy}
      error={state.error}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onCreate={async (input) => {
        const wallet = await run(
          (current) => current.create({ spaceId: props.spaceId, ...input }),
          "wallets.createFailed",
        );
        if (!wallet) return false;
        replace(wallet);
        void ws.wallets.reload();
        toast.success(t("wallets.created"));
        void readBalance(wallet.id);
        return true;
      }}
      onImport={async (input) => {
        const wallet = await run(
          (current) => current.import({ spaceId: props.spaceId, ...input }),
          "wallets.createFailed",
        );
        if (!wallet) return false;
        replace(wallet);
        void ws.wallets.reload();
        toast.success(t("wallets.imported"));
        void readBalance(wallet.id);
        return true;
      }}
      onUpdate={async (walletId, change) => {
        const wallet = await run((current) => current.update(walletId, change), "wallets.saveFailed");
        if (!wallet) return false;
        replace(wallet);
        if (change.networkId !== undefined || change.rpcUrls !== undefined) void readBalance(walletId);
        return true;
      }}
      onRefreshBalance={(walletId) => void readBalance(walletId)}
      onReveal={async (walletId) => {
        const secret = await run((current) => current.reveal(walletId), "wallets.exportFailed");
        if (!secret) return null;
        // The wallet now counts as exported.
        setState((draft) => {
          draft.wallets = (draft.wallets ?? []).map((entry) =>
            entry.id === walletId ? { ...entry, exported: true } : entry,
          );
        });
        return secret;
      }}
      onRemove={async (walletId) => {
        const removed = await run((current) => current.remove(walletId), "wallets.removeFailed");
        if (removed === undefined) return false;
        setState((draft) => {
          draft.wallets = (draft.wallets ?? []).filter((entry) => entry.id !== walletId);
        });
        void ws.wallets.reload();
        toast.success(t("wallets.removed"));
        return true;
      }}
    />
  );
}
