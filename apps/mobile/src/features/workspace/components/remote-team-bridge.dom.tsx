"use dom";

import { sourceText } from "@openbot/i18n/source";
import { hostRefusal } from "@openbot/team-client/host-refusal";
import {
  createRemoteTeamPeer,
  decodeRemoteTeamCommand,
  type RemoteTeamCommandResult,
  type RemoteTeamPeerActions,
} from "@openbot/team-client/remote-peer";
import { createTeamRequestId } from "@openbot/team-client/request-id";
import { type DOMImperativeFactory, useDOMImperativeHandle } from "expo/dom";
import { type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type BrowserViewBridgeEvent, createBrowserViewBridge } from "@/features/browser/model/browser-view-bridge";

type BridgeJson = Parameters<DOMImperativeFactory[string]>[0];

/** The native side's handle on this page. A command crosses as JSON and is read again here. */
export type RemoteTeamBridgeHandle = {
  browserView: (command: BridgeJson) => void;
  /**
   * Notifies the peer that the app returned to `AppState: active`, failing an OS-frozen peer at
   * once before `setActive(true)` runs.
   */
  pageResumed: () => void;
  /**
   * Synchronizes foreground/background state on the imperative channel before `teamCommands` runs,
   * avoiding the React prop race where a foreground `connect` arrives before `active=true`.
   */
  setActive: (next: BridgeJson) => void;
  /**
   * Team commands to run: each new one, and all outstanding ones again when the page says it is
   * ready. A command whose ID the page has already had does not run again.
   */
  teamCommands: (commands: BridgeJson) => void;
};

interface RemoteTeamBridgeProps extends RemoteTeamPeerActions {
  ref?: Ref<RemoteTeamBridgeHandle>;
  active: boolean;
  /** Safe per-account storage scope for the cached Signal URL. */
  accountScope: string;
  /** Cached Signal URL read synchronously from the app's storage before mount. */
  initialSignalUrl: string | null;
  /** Cached per-host direct WebSocket URLs read synchronously before mount. */
  initialDirectUrls: Record<string, string>;
  /** Persists the latest Signal URL into the app's storage for the next cold launch. */
  onSignalUrlWrite?: (url: string) => Promise<void>;
  /** Persists a host's direct WebSocket URL into the app's storage for the next cold launch. */
  onDirectUrlWrite?: (hostId: string, url: string | null) => Promise<void>;
  onCommandResult: (result: RemoteTeamCommandResult) => Promise<void>;
  /** The page can take commands. It calls this once per load, after its handle is registered. */
  onReady?: () => Promise<void>;
  onBrowserViewEvent?: (event: BrowserViewBridgeEvent) => Promise<void>;
  dom?: import("expo/dom").DOMProps;
}

/**
 * How many command IDs the page keeps. The native side sends the outstanding commands again when the
 * page is ready, and its first commands can arrive before that, or finish before the repeat comes.
 */
const KNOWN_COMMAND_LIMIT = 1_000;

/**
 * The Signal address of the last ticket, backed by the app's storage (passed in at mount and
 * written back via `onWrite`) with `localStorage` as a secondary mirror. The first connect after a
 * start of the app opens its Signal socket while the account service makes the ticket.
 */
const SIGNAL_URL_PREFIX = "openbot.mobile.signal-url:";
function createSignalUrlStore(
  accountScope: string,
  initialSignalUrl: string | null,
  onWrite: { current: ((url: string) => Promise<void>) | undefined },
) {
  const storageKey = `${SIGNAL_URL_PREFIX}${accountScope}`;
  let current = initialSignalUrl;
  return {
    read(): string | null {
      if (current) return current;
      try {
        current = window.localStorage.getItem(storageKey);
        return current;
      } catch {
        return null;
      }
    },
    write(url: string): void {
      if (!url || current === url) return;
      current = url;
      void onWrite.current?.(url);
      try {
        window.localStorage.setItem(storageKey, url);
      } catch {
        // The app storage already keeps the address for the next start.
      }
    },
  };
}

const DIRECT_URL_PREFIX = "openbot.mobile.direct-url:";
function createDirectUrlStore(
  accountScope: string,
  initialDirectUrls: Record<string, string>,
  onWrite: { current: ((hostId: string, url: string | null) => Promise<void>) | undefined },
) {
  const current = new Map<string, string | null>(Object.entries(initialDirectUrls));
  const keyFor = (hostId: string) => `${DIRECT_URL_PREFIX}${accountScope}:${hostId}`;
  return {
    read(hostId: string): string | null {
      if (current.has(hostId)) return current.get(hostId) ?? null;
      try {
        const stored = window.localStorage.getItem(keyFor(hostId));
        current.set(hostId, stored);
        return stored;
      } catch {
        return null;
      }
    },
    write(hostId: string, url: string | null): void {
      const next = url ? url.trim() : null;
      if (current.has(hostId) && current.get(hostId) === next) return;
      current.set(hostId, next);
      void onWrite.current?.(hostId, next);
      try {
        if (next) window.localStorage.setItem(keyFor(hostId), next);
        else window.localStorage.removeItem(keyFor(hostId));
      } catch {
        // The app storage already keeps the address for the next start.
      }
    },
  };
}

export default function RemoteTeamBridge({
  ref,
  active,
  accountScope,
  initialSignalUrl,
  initialDirectUrls,
  onSignalUrlWrite,
  onDirectUrlWrite,
  onCommandResult,
  onReady,
  onBrowserViewEvent,
  ...callbacks
}: RemoteTeamBridgeProps) {
  const [bridge] = useState(() => {
    const signalUrlWrite: { current: ((url: string) => Promise<void>) | undefined } = { current: onSignalUrlWrite };
    const directUrlWrite: { current: ((hostId: string, url: string | null) => Promise<void>) | undefined } = {
      current: onDirectUrlWrite,
    };
    const browserViewEvent: { current: ((event: BrowserViewBridgeEvent) => Promise<void>) | undefined } = {
      current: onBrowserViewEvent,
    };
    const commandResult: { current: (result: RemoteTeamCommandResult) => Promise<void> } = {
      current: onCommandResult,
    };
    let views: ReturnType<typeof createBrowserViewBridge> | null = null;
    const actions: { current: RemoteTeamPeerActions } = {
      current: {
        ...callbacks,
        onHostStreamData: (data) => views?.receive(data),
        onConnectionUpdate: async (update) => {
          if (update.state !== "online") views?.disconnect(update.message);
          await callbacks.onConnectionUpdate(update);
        },
      },
    };
    const peer = createRemoteTeamPeer(actions, {
      signalUrlStore: createSignalUrlStore(accountScope, initialSignalUrl, signalUrlWrite),
      directUrlStore: createDirectUrlStore(accountScope, initialDirectUrls, directUrlWrite),
    });
    views = createBrowserViewBridge(
      (data) => peer.sendHostStreamData(data),
      async (method, path, body) => {
        const result = await peer.execute({
          id: createTeamRequestId((size) => crypto.getRandomValues(new Uint8Array(size))),
          type: "request",
          method,
          path,
          body: body ?? {},
        });
        if (!result.ok) throw new Error(result.error ?? sourceText("error.remote.serverRequestFailed"));
        if (result.status !== undefined && result.status >= 400)
          throw new Error(hostRefusal(result.status, result.body) ?? sourceText("error.remote.serverRequestFailed"));
        return result.body;
      },
      (event) => void browserViewEvent.current?.(event),
    );
    let lastActive: boolean | null = null;
    const notifyPageResumed = () => {
      peer.pageResumed();
    };
    const applyActive = (next: BridgeJson) => {
      if (typeof next !== "boolean" || lastActive === next) return;
      lastActive = next;
      // The phone can stop this page before the change to inactive arrives, and then send both
      // changes at the return. Call `pageResumed` before `setActive(true)` so a frozen peer fails at
      // once and does not wait on a dead path.
      if (next) peer.pageResumed();
      peer.setActive(next);
    };
    const knownCommandIds = new Set<string>();
    const answer = (result: RemoteTeamCommandResult) => void commandResult.current(result);
    const teamCommands = (commands: unknown) => {
      if (!Array.isArray(commands)) return;
      for (const value of commands) {
        const { command, commandId } = decodeRemoteTeamCommand(value);
        if (commandId === null || knownCommandIds.has(commandId)) continue;
        knownCommandIds.add(commandId);
        // A set keeps insertion order, so the first ID is the oldest.
        if (knownCommandIds.size > KNOWN_COMMAND_LIMIT)
          for (const oldest of knownCommandIds) {
            knownCommandIds.delete(oldest);
            break;
          }
        if (command) void peer.execute(command).then(answer);
        else answer({ commandId, ok: false, error: sourceText("error.remote.operationFailed") });
      }
    };
    return {
      peer,
      views,
      notifyPageResumed,
      applyActive,
      teamCommands,
      syncCallbacks(next: {
        onSignalUrlWrite: ((url: string) => Promise<void>) | undefined;
        onDirectUrlWrite: ((hostId: string, url: string | null) => Promise<void>) | undefined;
        onBrowserViewEvent: ((event: BrowserViewBridgeEvent) => Promise<void>) | undefined;
        onCommandResult: (result: RemoteTeamCommandResult) => Promise<void>;
        callbacks: RemoteTeamPeerActions;
      }) {
        signalUrlWrite.current = next.onSignalUrlWrite;
        directUrlWrite.current = next.onDirectUrlWrite;
        browserViewEvent.current = next.onBrowserViewEvent;
        commandResult.current = next.onCommandResult;
        actions.current = {
          ...next.callbacks,
          onHostStreamData: (data) => views?.receive(data),
          onConnectionUpdate: async (update) => {
            if (update.state !== "online") views?.disconnect(update.message);
            await next.callbacks.onConnectionUpdate(update);
          },
        };
      },
    };
  });

  useLayoutEffect(() => {
    bridge.syncCallbacks({
      onSignalUrlWrite,
      onDirectUrlWrite,
      onBrowserViewEvent,
      onCommandResult,
      callbacks,
    });
  });

  useDOMImperativeHandle<RemoteTeamBridgeHandle>(
    ref ?? null,
    () => ({
      browserView: bridge.views.command,
      pageResumed: bridge.notifyPageResumed,
      setActive: bridge.applyActive,
      teamCommands: bridge.teamCommands,
    }),
    [bridge],
  );

  // After the handle effect above, so the native side knows the handle before it sends the commands.
  // In Expo Go on Android `onReady` arrives with the second props; see expo-go-dom.ts.
  const readySent = useRef(false);
  useEffect(() => {
    if (!onReady || readySent.current) return;
    readySent.current = true;
    void onReady();
  }, [onReady]);

  useEffect(() => {
    bridge.applyActive(active);
  }, [active, bridge]);

  // The page shows again after the phone stopped it, such as after a lock of the screen.
  useEffect(() => {
    const resumed = () => {
      if (!document.hidden) bridge.peer.pageResumed();
    };
    document.addEventListener("visibilitychange", resumed);
    return () => document.removeEventListener("visibilitychange", resumed);
  }, [bridge]);

  // The WebView has no network details, but it sends `online` when the phone gets a network again.
  useEffect(() => {
    const restore = () => bridge.peer.networkRestored();
    window.addEventListener("online", restore);
    return () => window.removeEventListener("online", restore);
  }, [bridge]);

  useEffect(
    () => () => {
      bridge.views.disconnect(null);
      void bridge.peer.dispose();
    },
    [bridge],
  );
  return null;
}
