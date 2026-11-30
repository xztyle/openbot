import {
  type GoogleFlowConnectorStatus,
  type OpenBotDesktopApi,
  UNAVAILABLE_GOOGLE_FLOW_CONNECTOR,
} from "@openbot/contracts/ipc";

/**
 * A server whose Google Flow signs in at once: Sign in shows the account and a balance, Sign out
 * forgets them, and the optional settings are kept as the host keeps them (secrets as yes or no).
 */
export function createMockGoogleFlowConnector(): OpenBotDesktopApi["googleFlowConnector"] {
  let status: GoogleFlowConnectorStatus = {
    ...UNAVAILABLE_GOOGLE_FLOW_CONNECTOR,
    state: "not-connected",
    canManage: true,
  };
  const set = (next: Partial<GoogleFlowConnectorStatus>) => {
    status = { ...status, ...next };
    return status;
  };
  return {
    status: async () => status,
    refresh: async () => status,
    signIn: async () => set({ state: "connected", account: "owner@example.com", credits: 1000, error: null }),
    cancelSignIn: async () => set({ state: "not-connected", signInTabId: null }),
    renew: async () => status,
    signOut: async () => set({ state: "not-connected", account: null, credits: null }),
    saveKeys: async (input) =>
      set({
        keys: {
          geminiTts: input.geminiTts === undefined ? status.keys.geminiTts : Boolean(input.geminiTts.trim()),
          transcribeUrl:
            input.transcribeUrl === undefined ? status.keys.transcribeUrl : input.transcribeUrl.trim() || null,
          transcribeKey:
            input.transcribeKey === undefined ? status.keys.transcribeKey : Boolean(input.transcribeKey.trim()),
          transcribeModel:
            input.transcribeModel === undefined ? status.keys.transcribeModel : input.transcribeModel.trim() || null,
        },
      }),
  };
}
