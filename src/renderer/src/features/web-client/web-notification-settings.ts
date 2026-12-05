import type { NotificationRules, ServerSummary } from "@openbot/contracts/ipc";
import { currentText } from "@openbot/ui/text";
import { createNotificationRulesModel } from "../settings/notification-rules-store";
import type { WebWorkspaceRuntime } from "./web-runtime";

export function createWebNotificationSettings(options: {
  visible: () => boolean;
  servers: () => readonly ServerSummary[];
  runtime: Pick<
    WebWorkspaceRuntime,
    "notificationRulesSettings" | "setNotificationDefaults" | "setNotificationException" | "removeNotificationException"
  >;
  onRulesWritten: (hostId: string, rules: NotificationRules) => void;
}) {
  const unsupported = () => new Error(currentText().t("error.team.notificationRulesUnsupported"));
  const rules = createNotificationRulesModel({
    visible: options.visible,
    servers: () =>
      options.servers().map((server) => ({
        id: server.id,
        name: server.name,
        logoUrl: server.logoUrl,
        offline: server.state !== "online",
      })),
    io: {
      read: async (hostId) => {
        const read = options.runtime.notificationRulesSettings;
        return read ? read(hostId) : { rules: null, agents: [], channels: [] };
      },
      setDefaults: async (hostId, defaults) => {
        const write = options.runtime.setNotificationDefaults;
        if (!write) throw unsupported();
        return write(hostId, { defaults });
      },
      setException: async (hostId, exception) => {
        const write = options.runtime.setNotificationException;
        if (!write) throw unsupported();
        return write(hostId, { exception });
      },
      removeException: async (hostId, scope, id) => {
        const write = options.runtime.removeNotificationException;
        if (!write) throw unsupported();
        return write(hostId, { scope, id });
      },
    },
    onRules: options.onRulesWritten,
  });

  return { rules };
}

export type WebNotificationSettings = ReturnType<typeof createWebNotificationSettings>;
