import { type WorkspaceAgentNoise, workspaceAgentNoise } from "@openbot/contracts/ipc";
import { findNotificationException } from "@openbot/team-client/notification-rules";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useState } from "react";
import { Alert } from "react-native";
import { useUniwind } from "uniwind";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { exceptionSummary } from "@/features/push-notifications/components/notification-rule-parts";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useNotificationRules } from "@/features/settings/model/notification-rules";
import { useServerSidebar } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useMobileWorkspace,
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
} from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";

/**
 * Per-agent notification noise selector synced via `workspace-sidebar-v1` (`all` / `important` /
 * `digest`). Shown on fork hosts where per-agent update levels are supported.
 */
export function AgentNoiseRow({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t } = useText();
  const { theme } = useUniwind();
  const read = useMobileWorkspaceReader();
  const { sidebarStore } = useMobileWorkspaceActions();
  const sidebar = useServerSidebar(agent.serverId);

  if (!read().isForkHost(agent.serverId)) return null;

  const value = workspaceAgentNoise(sidebar.prefs, agent.id);
  const options: { value: WorkspaceAgentNoise; label: string }[] = [
    { value: "all", label: t("mobile.agent.noise.all") },
    { value: "important", label: t("mobile.agent.noise.important") },
    { value: "digest", label: t("mobile.agent.noise.digest") },
  ];

  return (
    <SettingsRow
      disclosure={false}
      supportingText={t("mobile.agent.noise.description")}
      trailing={
        <SettingsPicker
          value={value}
          options={options}
          enabled={available}
          dark={isDarkTheme(theme)}
          label={t("mobile.agent.noise.title")}
          onChange={(next) => {
            if (next === value) return;
            void haptics.selection();
            sidebarStore.setAgentNoise(agent.serverId, agent.id, next);
          }}
        />
      }
    >
      <Typography.Paragraph>{t("mobile.agent.noise.title")}</Typography.Paragraph>
    </SettingsRow>
  );
}

/**
 * The notifications switch of the agent settings. The host keeps one value for each agent, which
 * any member can change, and it applies to every member. A change saves at once, as on desktop.
 */
export function AgentNotificationsRow({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const text = useText();
  const { t } = text;
  const { canSetNotificationRules } = useMobileWorkspace();
  const { updateAgent } = useMobileWorkspaceActions();
  const { theme } = useUniwind();
  const rules = useNotificationRules((state) => state.servers[agent.serverId]);
  // The requested value shows until the host answers, so the switch does not move back during the save.
  const [pending, setPending] = useState<boolean | null>(null);
  if (agent.notifications === undefined) return null;

  if (canSetNotificationRules(agent.serverId)) {
    const own = rules ? findNotificationException(rules, "agent", agent.id) : undefined;
    const summary =
      agent.notifications === false
        ? t("mobile.settings.notifications.offForEveryone")
        : own
          ? (exceptionSummary(own, Date.now(), text) ?? t("mobile.settings.notificationRules.level.default"))
          : undefined;
    return (
      <SettingsRow
        supportingText={summary}
        onPress={() =>
          router.push({
            pathname: "/agent-info/[agentId]/notifications",
            params: { agentId: agent.id, serverId: agent.serverId },
          })
        }
      >
        <Typography.Paragraph>{t("mobile.agent.notifications.title")}</Typography.Paragraph>
      </SettingsRow>
    );
  }

  async function save(notifications: boolean): Promise<void> {
    setPending(notifications);
    try {
      await updateAgent({ agentId: agent.id, notifications }, agent.serverId);
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        cause,
        "agent",
        text.t("mobile.agent.notifications.failed"),
        text.errorMessage(cause, text.t("mobile.agent.notifications.failedBody")),
      );
    } finally {
      setPending(null);
    }
  }

  return (
    <SettingsRow>
      <SettingsSwitch
        value={pending ?? agent.notifications}
        disabled={!available || pending !== null}
        label={t("mobile.agent.notifications.title")}
        dark={isDarkTheme(theme)}
        onValueChange={(next) => void save(next)}
      />
    </SettingsRow>
  );
}

/**
 * Starts a new chat with the agent after the user confirms, as on desktop. The agent forgets the
 * messages before it and keeps its setup. The host refuses while the agent works, and its reason
 * shows in the alert.
 */
export function AgentNewChatSection({ agent, available }: { agent: MobileAgent; available: boolean }) {
  const { t } = useText();
  const { startNewChat } = useMobileWorkspaceActions();
  const [starting, setStarting] = useState(false);

  function start(): void {
    setStarting(true);
    startNewChat(agent.id, agent.serverId)
      .then(() => {
        void haptics.notification("success");
      })
      .catch((cause: unknown) => {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(
          cause,
          "agent",
          text.t("mobile.agent.newChat.failed"),
          text.errorMessage(cause, text.t("mobile.agent.newChat.failedBody")),
        );
      })
      .finally(() => setStarting(false));
  }

  return (
    <SettingsSection footer={t("mobile.agent.newChat.footer")}>
      <SettingsRow
        disabled={!available || starting}
        onPress={() =>
          Alert.alert(
            t("mobile.agent.newChat.confirmTitle", { name: agent.name }),
            t("mobile.agent.newChat.confirmBody"),
            [
              { text: t("common.cancel"), style: "cancel" },
              { text: t("mobile.agent.newChat.confirm"), onPress: start },
            ],
          )
        }
      >
        <Typography.Paragraph>
          {t(starting ? "mobile.agent.newChat.starting" : "mobile.agent.newChat.title")}
        </Typography.Paragraph>
      </SettingsRow>
    </SettingsSection>
  );
}
