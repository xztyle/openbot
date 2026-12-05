import { appPort } from "../../app-port";
import { type EmailHost, fileData } from "./email-port";

export function desktopEmailHost(serverId: string): EmailHost {
  const api = () => window.openbot.email;
  return {
    settings: () => api().settings(serverId),
    setSettings: (input) => api().setSettings(input, serverId),
    overview: () => api().overview(serverId),
    detect: (input) => api().detect(input, serverId),
    addAccount: (input) => api().addAccount(input, serverId),
    updateAccount: (input) => api().updateAccount(input, serverId),
    removeAccount: (input) => api().removeAccount(input, serverId),
    list: (input) => api().list(input, serverId),
    thread: (input) => api().thread(input, serverId),
    apply: (change) => api().apply(change, serverId),
    send: (input) => api().send(input, serverId),
    saveDraft: (input) => api().saveDraft(input, serverId),
    deleteDraft: (input) => api().deleteDraft(input, serverId),
    enhance: (input) => api().enhance(input, serverId),
    templates: () => api().templates(serverId),
    saveTemplate: (input) => api().saveTemplate(input, serverId),
    removeTemplate: (input) => api().removeTemplate(input, serverId),
    saveSignature: (input) => api().saveSignature(input, serverId),
    removeSignature: (input) => api().removeSignature(input, serverId),
    setDefaultSignature: (input) => api().setDefaultSignature(input, serverId),
    signatureCards: () => api().signatureCards(serverId),
    saveSignatureCard: (input) => api().saveSignatureCard(input, serverId),
    addPicture: (input) => api().addPicture(input, serverId),
    picture: (input) => api().picture(input, serverId),
    suggest: (input) => api().suggest(input, serverId),
    saveAttachment: (input) => api().saveAttachment(input, serverId),
    inlinePicture: (input) => api().inlinePicture(input, serverId),
    addFiles: async (files) =>
      window.openbot.agent.importAttachmentData(await Promise.all(files.map(fileData)), serverId),
    discardFiles(ids) {
      for (const id of ids) void window.openbot.agent.discardDraftAttachment(id, serverId).catch(() => undefined);
    },
    openUrl: (url) => void appPort().openUrl(url),
    onChanged(listener) {
      const events = window.openbot.agent.onScopedEvent((scoped) => {
        if (scoped.serverId !== serverId) return;
        if (scoped.event.type === "email-changed") listener("change");
        else if (scoped.event.type === "email-templates-changed") listener("templates");
      });
      let online: boolean | undefined;
      const reconnect = window.openbot.servers.onEvent((servers) => {
        const now = servers.some((server) => server.id === serverId && server.state === "online");
        if (now && online === false) listener("resync");
        online = now;
      });
      return () => {
        events();
        reconnect();
      };
    },
    onSync: (listener) =>
      window.openbot.agent.onScopedEvent((scoped) => {
        if (scoped.serverId === serverId && scoped.event.type === "email-sync-changed") listener(scoped.event.accounts);
      }),
  };
}
