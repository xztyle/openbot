import type { WalletView } from "@openbot/contracts/wallets";
import { hostWalletCalls } from "@openbot/team-client/wallets-port";
import { useEffect, useMemo, useState } from "react";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";

/**
 * The wallets of one space, for the owner. Null until the host answers; an empty list when it has
 * none, does not answer, or `enabled` is false. The Wallet row of More appears only for a list that
 * is not empty.
 */
export function useSpaceWallets(
  serverId: string,
  spaceId: string | null,
  enabled: boolean,
): readonly WalletView[] | null {
  const actions = useMobileWorkspaceActions();
  const calls = useMemo(() => hostWalletCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const [wallets, setWallets] = useState<readonly WalletView[] | null>(null);
  useEffect(() => {
    if (!enabled || !spaceId) {
      setWallets([]);
      return;
    }
    let cancelled = false;
    calls
      .list(spaceId)
      .then((list) => {
        if (!cancelled) setWallets(list);
      })
      .catch(() => {
        if (!cancelled) setWallets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [calls, enabled, spaceId]);
  return wallets;
}
