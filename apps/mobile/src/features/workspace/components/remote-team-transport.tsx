import type { AgentEvent, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { isQueueEditRoute, QueueEditRejectedError } from "@openbot/contracts/team-protocol/queue-edit-v1";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { sourceText } from "@openbot/i18n/source";
import type { RemoteTeamDirectoryClient } from "@openbot/team-client";
import { remoteHostFingerprint, remoteWorkspaceReadTimeout, runTeamEffect } from "@openbot/team-client";
import { hostRefusal } from "@openbot/team-client/host-refusal";
import {
  createRemoteCommandMailbox,
  createRemoteTeamPeer,
  type RemoteFileUpload,
  type RemoteTeamCommand,
  type RemoteTeamCommandResult,
  type RemoteTeamConnectionUpdate,
  type RemoteTeamDiagnostic,
  type RemoteTeamPeerActions,
  type RemoteUploadProgress,
} from "@openbot/team-client/remote-peer";
import { createTeamRequestId } from "@openbot/team-client/request-id";
import { referenceFrom } from "@openbot/user-errors";
import type { DOMProps } from "expo/dom";
import * as Crypto from "expo-crypto";
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AppState } from "react-native";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import {
  type BrowserViewBridgeCommand,
  type BrowserViewBridgeEvent,
  type BrowserViewBridgeOpen,
  createBrowserViewBridge,
  type RemoteBrowserViewSession,
} from "@/features/browser/model/browser-view-bridge";
import { recordConnectTiming } from "@/features/support/model/connect-timing";
import { supportLog, supportLogUrl, supportLogValue } from "@/features/support/model/support-log";
import {
  createNativeDirectUrlStore,
  createNativeSignalUrlStore,
  ensureNativeWebRtc,
  readCachedDirectUrls,
  setNativeDirectWebSocketOrigin,
} from "@/features/workspace/model/native-webrtc";
import { InactiveRequestError } from "@/features/workspace/model/pending-approvals";
import { referencedError } from "@/features/workspace/model/referenced-error";
import {
  BACKGROUND_READS_HOLD_MS,
  BACKGROUND_READS_IN_FLIGHT,
  createRequestLimiter,
  isBackgroundRead,
} from "@/features/workspace/model/request-lanes";
import { expoGoDomOptions } from "@/shared/lib/expo-go-dom";
import { currentText } from "@/shared/lib/text";

import RemoteTeamBridge, { type RemoteTeamBridgeHandle } from "./remote-team-bridge.dom";

export interface RemoteTeamTransportRef {
  connect(hostId: string, hostPublicKey: string): Promise<void>;
  disconnect(): Promise<void>;
  request<T>(
    method: string,
    path: string,
    decode: (value: unknown) => T,
    body?: TeamProtocolV2Json,
    upload?: RemoteFileUpload,
    /** Hears the fraction of the uploaded file sent so far, from 0 to 1. */
    onUploadProgress?: (fraction: number) => void,
  ): Promise<T>;
  /**
   * The background reads (`request-lanes.ts`) wait until `until` ends, at most
   * `BACKGROUND_READS_HOLD_MS`, so the reads of the open chat go first on the ordered channel.
   */
  holdBackgroundReads(until: Promise<unknown>): void;
  /** Null until the peer transport is ready for views. Events of a closed view are dropped. */
  openBrowserView(
    options: Omit<BrowserViewBridgeOpen, "viewId">,
    listener: (event: BrowserViewBridgeEvent) => void,
  ): RemoteBrowserViewSession | null;
}

interface RemoteTeamTransportProps {
  active: boolean;
  directory: RemoteTeamDirectoryClient;
  onConnectionUpdate: (update: RemoteTeamConnectionUpdate) => void;
  /** Signal says this account's server list changed on another device. */
  onMembershipChanged?: () => Promise<void>;
  /** The phone got a network again. */
  onNetworkRestored?: () => void;
  onTeamEvent: (hostId: string, event: AgentEvent | TeamRealtimeEvent) => void;
}

type RemoteTeamCommandInput =
  | { type: "connect"; hostId: string; hostPublicKey: string }
  | { type: "disconnect" }
  | {
      type: "request";
      method: string;
      path: string;
      body: TeamProtocolV2Json;
      upload?: RemoteFileUpload;
      timeoutMs?: number;
    };

type TransportRuntime =
  | {
      mode: "native";
      peer: ReturnType<typeof createRemoteTeamPeer>;
      browserView: ReturnType<typeof createBrowserViewBridge>;
    }
  | {
      mode: "webview";
      reason: string;
    };

// One object, not a new one for each render. Used only when falling back to the WebView bridge.
const BRIDGE_DOM: DOMProps = {
  ...expoGoDomOptions,
  containerStyle: {
    flex: 0,
    height: 1,
    left: 0,
    opacity: 0,
    position: "absolute",
    top: 0,
    width: 1,
  },
  pointerEvents: "none",
  scrollEnabled: false,
  style: { flex: 0, height: 1, width: 1 },
};

/**
 * Runs the shared `@openbot/team-client/remote-peer` directly on native WebRTC (`react-native-webrtc`)
 * to avoid the ~1 s cold-start WKWebView boot, falling back automatically to the hidden Expo DOM
 * WebView bridge (`RemoteTeamBridge`) if native WebRTC is unavailable or disabled by flag.
 */
export const RemoteTeamTransport = memo(
  forwardRef<RemoteTeamTransportRef, RemoteTeamTransportProps>(function RemoteTeamTransport(props, ref) {
    const { refreshProfile, session } = useMobileSession();
    const apiOrigin = session ? new URL(session.apiUrl).origin : null;
    setNativeDirectWebSocketOrigin(apiOrigin);
    const accountScope = session ? remoteHostFingerprint(JSON.stringify([apiOrigin, session.user.id])) : "signed-out";
    const [initialSignalUrl] = useState(() => createNativeSignalUrlStore(accountScope).read());
    const [initialDirectUrls] = useState(() => readCachedDirectUrls(accountScope));
    const latest = useRef({ props, refreshProfile, accountScope });
    latest.current = { props, refreshProfile, accountScope };

    const viewListeners = useRef(new Map<string, (event: BrowserViewBridgeEvent) => void>());
    const uploadListeners = useRef(new Map<string, (fraction: number) => void>());

    const [actions] = useState(() => ({
      endSession: (sessionId: string) => runTeamEffect(latest.current.props.directory.endSession(sessionId)),
      getBootstrap: (hostId: string, clientPublicKey: string, existingSessionId: string | null) =>
        runTeamEffect(latest.current.props.directory.createBootstrap(hostId, clientPublicKey, existingSessionId)),
      onUploadProgress: async ({ commandId, sent, total }: RemoteUploadProgress) =>
        uploadListeners.current.get(commandId)?.(total > 0 ? sent / total : 1),
      onAccountProfileChanged: () => latest.current.refreshProfile(),
      onBrowserViewEvent: async (event: BrowserViewBridgeEvent) => {
        const listener = viewListeners.current.get(event.viewId);
        if (event.type === "ended") viewListeners.current.delete(event.viewId);
        listener?.(event);
      },
      onAccountServersChanged: async () => latest.current.props.onMembershipChanged?.(),
      onConnectionUpdate: async (update: RemoteTeamConnectionUpdate) => latest.current.props.onConnectionUpdate(update),
      onDiagnostic: async ({ hostId, step, detail }: RemoteTeamDiagnostic) => {
        if (
          step === "direct" ||
          step === "signal-open" ||
          step === "channels-open" ||
          step === "authenticated" ||
          (step === "peer-state" && detail === "connected")
        ) {
          recordConnectTiming(
            step === "peer-state"
              ? "webrtc_connected"
              : step === "direct"
                ? `direct_${(detail ?? "step").replace(/[^a-z0-9]+/gi, "_")}`
                : step.replace("-", "_"),
            detail,
            step !== "direct",
          );
        }
        supportLog.add(
          step === "failed" ? "warn" : "info",
          "connection",
          `${hostId} peer ${step}${detail ? `: ${detail}` : ""}`,
        );
      },
      onNetworkRestored: async () => latest.current.props.onNetworkRestored?.(),
      onTeamEvent: async (hostId: string, event: AgentEvent | TeamRealtimeEvent) =>
        latest.current.props.onTeamEvent(hostId, event),
    }));

    const [runtime] = useState<TransportRuntime>(() => {
      const status = ensureNativeWebRtc();
      if (!status.available) {
        return { mode: "webview", reason: status.reason };
      }
      try {
        let browserView: ReturnType<typeof createBrowserViewBridge> | null = null;
        const peerActions: RemoteTeamPeerActions = {
          ...actions,
          onHostStreamData: (data) => browserView?.receive(data),
          onConnectionUpdate: async (update) => {
            if (update.state !== "online") browserView?.disconnect(update.message);
            await actions.onConnectionUpdate(update);
          },
        };
        const peer = createRemoteTeamPeer(
          { current: peerActions },
          {
            signalUrlStore: createNativeSignalUrlStore(accountScope),
            directUrlStore: createNativeDirectUrlStore(accountScope),
          },
        );
        browserView = createBrowserViewBridge(
          (data) => peer.sendHostStreamData(data),
          async (method, path, body) => {
            const result = await peer.execute({
              id: createTeamRequestId((size) => Crypto.getRandomValues(new Uint8Array(size))),
              type: "request",
              method,
              path,
              body: body ?? {},
            });
            if (!result.ok) throw new Error(result.error ?? sourceText("error.remote.serverRequestFailed"));
            if (result.status !== undefined && result.status >= 400)
              throw new Error(
                hostRefusal(result.status, result.body) ?? sourceText("error.remote.serverRequestFailed"),
              );
            return result.body;
          },
          (event) => void actions.onBrowserViewEvent(event),
        );
        return { mode: "native", peer, browserView };
      } catch (error) {
        return { mode: "webview", reason: supportLogValue(error) };
      }
    });

    const bridge = useRef<RemoteTeamBridgeHandle>(null);
    const lastNativeActive = useRef<boolean | null>(null);
    const applyNativeActive = useCallback(
      (next: boolean) => {
        if (runtime.mode !== "native" || lastNativeActive.current === next) return;
        lastNativeActive.current = next;
        // Call `pageResumed()` before `setActive(true)` so an OS-frozen peer fails at once.
        if (next) runtime.peer.pageResumed();
        runtime.peer.setActive(next);
      },
      [runtime],
    );

    // Call `pageResumed()` on every AppState → active transition (including `inactive` → `active`
    // after a screen lock where `props.active` stayed true) before `setActive(true)` runs.
    useEffect(() => {
      const subscription = AppState.addEventListener("change", (nextState) => {
        if (nextState !== "active") return;
        if (runtime.mode === "native") {
          runtime.peer.pageResumed();
          return;
        }
        const pageResumed = bridge.current?.pageResumed;
        if (typeof pageResumed === "function") pageResumed();
      });
      return () => subscription.remove();
    }, [runtime]);

    useEffect(() => {
      if (runtime.mode === "native") {
        recordConnectTiming("transport_ready", "native-webrtc", true);
        supportLog.add("info", "connection", "WebRTC transport: native (react-native-webrtc)");
        return () => {
          runtime.browserView.disconnect(null);
          void runtime.peer.dispose();
        };
      }
      supportLog.add(
        "warn",
        "connection",
        `Native WebRTC unavailable (${runtime.reason}); falling back to WebView bridge`,
      );
      return undefined;
    }, [runtime]);

    // Sync active state imperatively in the child effect (before ServerConnection starts reconnects)
    // so the peer is already active when the first foreground `connect` arrives.
    useEffect(() => {
      if (runtime.mode === "native") {
        applyNativeActive(props.active);
        return;
      }
      if (props.active) {
        const pageResumed = bridge.current?.pageResumed;
        if (typeof pageResumed === "function") pageResumed();
      }
      const setActive = bridge.current?.setActive;
      if (typeof setActive === "function") setActive(props.active);
    }, [props.active, runtime, applyNativeActive]);

    // A command goes to the WebView page once. A page that is not ready yet gets it when it reports ready.
    const deliverCommands = useCallback((commands: RemoteTeamCommand[]) => {
      const teamCommands = bridge.current?.teamCommands;
      if (typeof teamCommands === "function" && commands.length > 0) {
        if (latest.current.props.active && commands.some((command) => command.type === "connect")) {
          const setActive = bridge.current?.setActive;
          if (typeof setActive === "function") setActive(true);
        }
        teamCommands(commands);
      }
    }, []);
    const mailboxRef = useRef<ReturnType<typeof createRemoteCommandMailbox> | null>(null);
    if (runtime.mode === "webview" && !mailboxRef.current) {
      mailboxRef.current = createRemoteCommandMailbox((command) => deliverCommands([command]));
    }
    const mailbox = mailboxRef.current;
    // The server of this transport, for support log lines. Requests do not name it.
    const hostIdRef = useRef<string | null>(null);
    useEffect(() => () => mailbox?.dispose(), [mailbox]);
    const backgroundReads = useRef<ReturnType<typeof createRequestLimiter> | null>(null);
    backgroundReads.current ??= createRequestLimiter(BACKGROUND_READS_IN_FLIGHT);
    const backgroundLane = backgroundReads.current;
    /** The background reads go when this ends. See `holdBackgroundReads`. */
    const backgroundHold = useRef<Promise<void>>(Promise.resolve());

    const sendViewCommand = useCallback(
      (command: BrowserViewBridgeCommand) => {
        if (runtime.mode === "native") {
          runtime.browserView.command(command);
          return true;
        }
        const browserView = bridge.current?.browserView;
        if (typeof browserView !== "function") return false;
        browserView(command);
        return true;
      },
      [runtime],
    );

    const enqueue = useCallback(
      (
        next: RemoteTeamCommandInput,
        onUploadProgress?: (fraction: number) => void,
      ): Promise<RemoteTeamCommandResult> => {
        const id = Crypto.randomUUID();
        const timeoutMs =
          next.type === "request" ? (next.timeoutMs ?? remoteWorkspaceReadTimeout(next.method, next.path)) : undefined;
        const command: RemoteTeamCommand =
          next.type === "connect"
            ? { id, type: "connect", hostId: next.hostId, hostPublicKey: next.hostPublicKey }
            : next.type === "request"
              ? {
                  id,
                  type: "request",
                  method: next.method,
                  path: next.path,
                  body: next.body,
                  upload: next.upload,
                  ...(timeoutMs === undefined ? {} : { timeoutMs }),
                }
              : { id, type: "disconnect" };
        if (runtime.mode === "native") {
          if (command.type === "connect" && latest.current.props.active) {
            applyNativeActive(true);
          }
          if (!onUploadProgress) return runtime.peer.execute(command);
          uploadListeners.current.set(id, onUploadProgress);
          return runtime.peer.execute(command).finally(() => uploadListeners.current.delete(id));
        }
        if (!mailbox) {
          return Promise.resolve({ commandId: id, ok: false, error: sourceText("error.remote.operationFailed") });
        }
        if (!onUploadProgress) return mailbox.send(command);
        uploadListeners.current.set(id, onUploadProgress);
        return mailbox.send(command).finally(() => uploadListeners.current.delete(id));
      },
      [runtime, mailbox, applyNativeActive],
    );

    useImperativeHandle(
      ref,
      () => ({
        connect: async (hostId, hostPublicKey) => {
          hostIdRef.current = hostId;
          const result = await enqueue({ type: "connect", hostId, hostPublicKey });
          if (!result.ok)
            throw referencedError(
              result.error ?? currentText().t("mobile.workspace.error.connectFailed"),
              result.reference,
            );
        },
        disconnect: async () => {
          const result = await enqueue({ type: "disconnect" });
          if (!result.ok)
            throw referencedError(
              result.error ?? currentText().t("mobile.workspace.error.disconnectFailed"),
              result.reference,
            );
        },
        request: async <T,>(
          method: string,
          path: string,
          decode: (value: unknown) => T,
          body: TeamProtocolV2Json = {},
          upload?: RemoteFileUpload,
          onUploadProgress?: (fraction: number) => void,
        ): Promise<T> => {
          const started = Date.now();
          const timeoutMs = remoteWorkspaceReadTimeout(method, path);
          const send = () => enqueue({ type: "request", method, path, body, upload, timeoutMs }, onUploadProgress);
          const background = isBackgroundRead(method, path);
          if (background) await backgroundHold.current;
          const result = await (background ? backgroundLane(send) : send());
          // Method, path, status and time only. Never the body or the upload.
          const request = `${hostIdRef.current ?? "unknown server"} ${method} ${supportLogUrl(path)}`;
          const time = `(${Date.now() - started} ms)`;
          if (!result.ok)
            supportLog.add("warn", "connection", `${request} -> failed: ${result.error ?? "no error"} ${time}`);
          else
            supportLog.add(
              result.status !== undefined && result.status >= 400 ? "warn" : "info",
              "connection",
              `${request} -> ${result.status ?? "no status"} ${time}`,
            );
          if (!result.ok)
            throw referencedError(result.error ?? sourceText("error.remote.serverRequestFailed"), result.reference);
          if (result.status === 409 && isQueueEditRoute(method, path))
            throw new QueueEditRejectedError(currentText().t("mobile.workspace.error.queueEditRejected"));
          // The host answers 409 when a form or an approval no longer waits: answered elsewhere, or ended.
          if (result.status === 409 && method === "POST" && path === TEAM_API_ROUTES.respond.approval)
            throw new InactiveRequestError(currentText().t("mobile.workspace.error.approvalInactive"));
          if (result.status === 409 && method === "POST" && path === TEAM_API_ROUTES.respond.prompt)
            throw new InactiveRequestError(currentText().t("mobile.workspace.error.formUnavailable"));
          // The host's own reason for a refusal, as on the web. A server failure keeps the generic text.
          if (result.status !== undefined && result.status >= 400)
            throw referencedError(
              hostRefusal(result.status, result.body) ?? sourceText("error.remote.serverRequestFailed"),
              referenceFrom("http", result.status),
            );
          return decode(result.body);
        },
        holdBackgroundReads: (until) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const limit = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, BACKGROUND_READS_HOLD_MS);
          });
          backgroundHold.current = Promise.race([
            until.then(
              () => undefined,
              () => undefined,
            ),
            limit,
          ]).finally(() => clearTimeout(timer));
        },
        openBrowserView: (options, listener) => {
          const viewId = Crypto.randomUUID();
          viewListeners.current.set(viewId, listener);
          if (!sendViewCommand({ type: "open", viewId, ...options })) {
            viewListeners.current.delete(viewId);
            return null;
          }
          return {
            input: (inputs) => {
              if (inputs.length > 0) sendViewCommand({ type: "input", viewId, inputs });
            },
            frameDone: (sequence, drawn) => sendViewCommand({ type: "frame-done", viewId, sequence, drawn }),
            close: () => {
              if (!viewListeners.current.delete(viewId)) return;
              sendViewCommand({ type: "close", viewId });
            },
          };
        },
      }),
      [enqueue, sendViewCommand, backgroundLane],
    );

    // A WebView page that loads again, such as after Android ends its renderer, has none of the commands.
    const handleReady = useCallback(async () => {
      recordConnectTiming("transport_ready", "webview-fallback", true);
      recordConnectTiming("bridge_ready", undefined, true);
      const setActive = bridge.current?.setActive;
      if (typeof setActive === "function") setActive(latest.current.props.active);
      if (mailbox) deliverCommands(mailbox.outstanding());
    }, [deliverCommands, mailbox]);
    const handleCommandResult = useCallback(
      async (result: RemoteTeamCommandResult) => {
        mailbox?.receive(result);
      },
      [mailbox],
    );

    const handleSignalUrlWrite = useCallback(async (url: string) => {
      createNativeSignalUrlStore(latest.current.accountScope).write(url);
    }, []);
    const handleDirectUrlWrite = useCallback(async (hostId: string, url: string | null) => {
      createNativeDirectUrlStore(latest.current.accountScope).write(hostId, url);
    }, []);

    if (runtime.mode === "native") return null;

    return (
      <RemoteTeamBridge
        ref={bridge}
        active={props.active}
        accountScope={accountScope}
        initialSignalUrl={initialSignalUrl}
        initialDirectUrls={initialDirectUrls}
        onSignalUrlWrite={handleSignalUrlWrite}
        onDirectUrlWrite={handleDirectUrlWrite}
        dom={BRIDGE_DOM}
        onCommandResult={handleCommandResult}
        onReady={handleReady}
        {...actions}
      />
    );
  }),
);
