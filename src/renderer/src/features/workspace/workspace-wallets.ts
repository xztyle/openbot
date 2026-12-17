import type { WalletView } from "@openbot/contracts/wallets";
import type { WalletCalls } from "@openbot/team-client/wallets-port";
import { createEffect, createSignal } from "solid-js";

export interface WorkspaceWalletsOptions {
  /** The wallet calls of the host, for the owner. Absent: no wallets are read. */
  calls: () => WalletCalls | undefined;
  /** The space that shows, or null where the host has no spaces. */
  space: () => string | null;
  ready: () => boolean;
}

/**
 * The wallets of the space that shows, so the Wallet view appears only where there is one. It reads
 * the list again when the space changes and when the wallet dialog changes it (`reload`). A host that
 * does not answer leaves the list empty: the view is then not offered.
 */
export function createWorkspaceWallets(options: WorkspaceWalletsOptions) {
  const [list, setList] = createSignal<readonly WalletView[]>([]);
  let token = 0;

  async function read(calls: WalletCalls | undefined, space: string | null): Promise<void> {
    const mine = ++token;
    if (!calls || !space) {
      setList([]);
      return;
    }
    try {
      const wallets = await calls.list(space);
      if (mine === token) setList(wallets);
    } catch {
      if (mine === token) setList([]);
    }
  }

  createEffect(
    () => (options.ready() ? { calls: options.calls(), space: options.space() } : null),
    (source) => {
      if (source) void read(source.calls, source.space);
      else void read(undefined, null);
    },
  );

  return {
    /** The wallets of the space that shows. */
    list,
    /** Reads the list again, after the wallet dialog made, imported or removed one. */
    reload: () => read(options.calls(), options.space()),
  };
}

export type WorkspaceWallets = ReturnType<typeof createWorkspaceWallets>;
