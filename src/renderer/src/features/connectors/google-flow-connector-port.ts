import type {
  GoogleFlowConnectorKeysInput,
  GoogleFlowConnectorStatus,
  OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import type { BrowserViewRuntime } from "@openbot/ui/features/browser/BrowserLiveView";

/**
 * What the Google Flow page reaches: the connection of one server (`google-flow-connector-v1`), from
 * the desktop app through main or from the web client through the Team API. Both call the same
 * controller; only this port differs.
 */
export interface GoogleFlowConnectorPort {
  status: () => Promise<GoogleFlowConnectorStatus>;
  refresh: () => Promise<GoogleFlowConnectorStatus>;
  signIn: () => Promise<GoogleFlowConnectorStatus>;
  cancelSignIn: () => Promise<GoogleFlowConnectorStatus>;
  renew: () => Promise<GoogleFlowConnectorStatus>;
  signOut: () => Promise<GoogleFlowConnectorStatus>;
  saveKeys: (input: GoogleFlowConnectorKeysInput) => Promise<GoogleFlowConnectorStatus>;
}

/** How a client shows the host's sign-in page: its live view of the host's browser. */
export interface GoogleFlowLiveView {
  runtime: BrowserViewRuntime;
  clipboard: boolean;
}

/** The connection of the server that `serverId` names, through main: this computer or a joined server. */
export function hostGoogleFlowConnectorPort(serverId: () => string | undefined): GoogleFlowConnectorPort {
  const call =
    (method: (api: OpenBotDesktopApi["googleFlowConnector"], serverId: string) => Promise<GoogleFlowConnectorStatus>) =>
    () => {
      const id = serverId();
      if (!id) return Promise.reject(new Error("No server is selected."));
      return method(window.openbot.googleFlowConnector, id);
    };
  return {
    status: call((api, id) => api.status(id)),
    refresh: call((api, id) => api.refresh(id)),
    signIn: call((api, id) => api.signIn(id)),
    cancelSignIn: call((api, id) => api.cancelSignIn(id)),
    renew: call((api, id) => api.renew(id)),
    signOut: call((api, id) => api.signOut(id)),
    saveKeys: (input) => {
      const id = serverId();
      if (!id) return Promise.reject(new Error("No server is selected."));
      return window.openbot.googleFlowConnector.saveKeys(input, id);
    },
  };
}
