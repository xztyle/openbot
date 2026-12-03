import type { ChannelSummary } from "@openbot/contracts/ipc";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { WorkChannelRef } from "@/features/channels/model/channel-store";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";

export function useChannels(serverId: string, channelId?: string) {
  const { channelStore } = useMobileWorkspaceActions();
  const subscribe = useCallback(
    (listener: () => void) => channelStore.subscribe(serverId, listener),
    [channelStore, serverId],
  );
  const snapshot = useCallback(() => channelStore.get(serverId), [channelStore, serverId]);
  const state = useSyncExternalStore(subscribe, snapshot);
  useEffect(
    () => (channelId ? channelStore.observe(serverId, channelId) : undefined),
    [channelStore, serverId, channelId],
  );
  return { ...state, store: channelStore };
}

/** Subscribes only to the channel summary list for `serverId`, ignoring page and thread updates. */
export function useChannelList(serverId: string): readonly ChannelSummary[] {
  const { channelStore } = useMobileWorkspaceActions();
  const subscribe = useCallback(
    (listener: () => void) => channelStore.subscribeChannels(serverId, listener),
    [channelStore, serverId],
  );
  const snapshot = useCallback(() => channelStore.getChannels(serverId), [channelStore, serverId]);
  return useSyncExternalStore(subscribe, snapshot);
}

/**
 * Returns the active non-archived work channel `{ id, name }` for `threadId`, or `undefined`.
 * Re-renders only when that channel reference changes, avoiding re-renders on unrelated channel traffic.
 */
export function useWorkChannelForThread(
  serverId: string,
  threadId: string | null | undefined,
): WorkChannelRef | undefined {
  const { channelStore } = useMobileWorkspaceActions();
  const subscribe = useCallback(
    (listener: () => void) => (threadId ? channelStore.subscribeChannels(serverId, listener) : () => undefined),
    [channelStore, serverId, threadId],
  );
  const snapshot = useCallback(
    () => channelStore.workChannelForThread(serverId, threadId),
    [channelStore, serverId, threadId],
  );
  return useSyncExternalStore(subscribe, snapshot);
}
