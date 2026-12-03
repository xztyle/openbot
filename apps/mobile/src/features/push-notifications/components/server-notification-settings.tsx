import {
  canAdministerServer,
  SERVER_MUTE_DURATIONS_MS,
  type ServerNotificationLevel,
  type WorkspaceAgentNoise,
  workspaceAgentNoise,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUniwind } from "uniwind";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { useOwnerAway } from "@/features/owner-away/model/use-owner-away";
import {
  isPushwardDeliveryActive,
  isPushwardModeSelected,
  syncServerNotificationModes,
  useServerNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useLiveActivitiesPreference } from "@/features/settings/model/live-activities";
import {
  mutedUntil,
  type ServerNotificationSetting,
  saveServerNotificationSetting,
  serverNotificationSetting,
  usePushNotificationPreference,
} from "@/features/settings/model/push-notifications";
import { useServerSidebar } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspace,
  useMobileWorkspaceActions,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import type { MobileServer } from "@/features/workspace/model/workspace-types";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

const AGENT_NOISE_PREVIEW_LIMIT = 8;

const LEVEL_KEYS = {
  all: "mobile.settings.notifications.level.all",
  "needs-me": "mobile.settings.notifications.level.needsMe",
  nothing: "mobile.settings.notifications.level.nothing",
} as const satisfies Record<ServerNotificationLevel, MobileTextKey>;

/** In the order of `SERVER_MUTE_DURATIONS_MS`, which the desktop server menu offers too. */
const MUTE_KEYS = [
  "mobile.settings.notifications.mute.for15Minutes",
  "mobile.settings.notifications.mute.for1Hour",
  "mobile.settings.notifications.mute.for3Hours",
  "mobile.settings.notifications.mute.for8Hours",
  "mobile.settings.notifications.mute.for24Hours",
] as const satisfies readonly MobileTextKey[];

type MuteChoice = "current" | "off" | "forever" | `${number}`;

/**
 * What one server may notify about on this phone, and a mute, as the desktop server settings have.
 * On iOS the same choices decide whether the Live Activity shows this server and when it plays the
 * sound, so they stay on while Live Activities are on.
 */
export function ServerNotificationSettings({
  server,
  title,
  showAgentNoise = false,
  showNotificationModes = false,
}: {
  server: Pick<MobileServer, "id" | "state" | "role">;
  title: string;
  /** When true, also lists per-agent update levels on fork hosts. */
  showAgentNoise?: boolean;
  /** When true, shows the Notification modes navigation row for fork-host admins. */
  showNotificationModes?: boolean;
}) {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const { agents, canSendNotifications, sidebarStore } = useMobileWorkspace();
  const actions = useMobileWorkspaceActions();
  const forkHost = useIsForkHost(server.id);
  const isAdmin = canAdministerServer(server.role);
  const online = showsOnline(server);
  const ownerAway = useOwnerAway(server.id, { poll: false });
  const notificationModes = useServerNotificationModes(server.id);
  const pushwardActive = isPushwardDeliveryActive(notificationModes);
  const pushwardSelected = isPushwardModeSelected(notificationModes);
  const sidebar = useServerSidebar(server.id);
  const preference = usePushNotificationPreference();
  const liveActivities = useLiveActivitiesPreference();
  const [error, setError] = useState<string | null>(null);
  const [showAllAgents, setShowAllAgents] = useState(false);
  const attemptedOwnerAwayRef = useRef<string | null>(null);
  const attemptedModesRef = useRef<string | null>(null);
  const attemptedSidebarRef = useRef<string | null>(null);
  const dark = isDarkTheme(theme);

  // Load owner-away support once for non-active online fork admin servers so the row gates accurately.
  useEffect(() => {
    if (!forkHost || !isAdmin || !online || ownerAway.state || ownerAway.unsupported) return;
    if (attemptedOwnerAwayRef.current === server.id) return;
    attemptedOwnerAwayRef.current = server.id;
    void ownerAway.refresh().catch(() => undefined);
  }, [forkHost, isAdmin, online, ownerAway, server.id]);

  // Passively hydrate notification delivery modes for online fork servers.
  useEffect(() => {
    if (!forkHost || !online) return;
    if (attemptedModesRef.current === server.id) return;
    attemptedModesRef.current = server.id;
    void syncServerNotificationModes(server.id, actions.teamApi);
  }, [actions.teamApi, forkHost, online, server.id]);

  // Ensure non-active online fork servers have synced sidebar noise preferences loaded.
  useEffect(() => {
    if (!showAgentNoise || !forkHost || !online || sidebar.home !== "pending") return;
    if (attemptedSidebarRef.current === server.id) return;
    attemptedSidebarRef.current = server.id;
    void sidebarStore.readFromHost(server.id).catch(() => undefined);
  }, [showAgentNoise, forkHost, online, server.id, sidebar.home, sidebarStore]);

  const serverAgents = useMemo(() => {
    if (!showAgentNoise || !forkHost) return [];
    return agents
      .filter((agent) => agent.serverId === server.id)
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [agents, forkHost, server.id, showAgentNoise]);

  const noiseOptions = useMemo<{ value: WorkspaceAgentNoise; label: string }[]>(
    () => [
      { value: "all", label: t("mobile.agent.noise.all") },
      { value: "important", label: t("mobile.agent.noise.important") },
      { value: "digest", label: t("mobile.agent.noise.digest") },
    ],
    [t],
  );

  const visibleAgents =
    showAllAgents || serverAgents.length <= AGENT_NOISE_PREVIEW_LIMIT
      ? serverAgents
      : serverAgents.slice(0, AGENT_NOISE_PREVIEW_LIMIT);

  const setting = serverNotificationSetting(preference, server.id);
  const until = mutedUntil(setting, Date.now());
  // Android has no Live Activity.
  const enabled = preference.ready && !preference.saving && (preference.enabled || (isIOS && liveActivities.enabled));
  const mute: MuteChoice = until === null ? "off" : until === Number.POSITIVE_INFINITY ? "forever" : "current";

  function save(change: Partial<ServerNotificationSetting>) {
    setError(null);
    void haptics.selection();
    void saveServerNotificationSetting(server.id, change).catch(() => {
      setError(t("mobile.settings.saveFailed"));
      void haptics.notification("error");
    });
  }

  const footer =
    error ??
    (pushwardActive
      ? t("mobile.settings.notifications.pushwardActive")
      : server.state === "online" && !canSendNotifications(server.id)
        ? t("mobile.settings.notifications.serverUnsupported")
        : t("mobile.settings.notifications.serverFooter"));
  return (
    <>
      <SettingsSection title={title} footer={footer}>
        {showNotificationModes && forkHost && isAdmin ? (
          <SettingsRow
            trailing={
              <TrailingValue
                value={t(
                  pushwardSelected
                    ? "mobile.server.notificationModes.summaryPushward"
                    : "mobile.server.notificationModes.summaryNative",
                )}
              />
            }
            onPress={() =>
              router.push({ pathname: "/server-settings/notification-modes", params: { serverId: server.id } })
            }
          >
            <Typography.Paragraph>{t("mobile.server.notificationModes.row")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        <SettingsRow
          trailing={
            <SettingsPicker
              value={setting.level}
              options={(["all", "needs-me", "nothing"] as const).map((level) => ({
                value: level,
                label: t(LEVEL_KEYS[level]),
              }))}
              enabled={enabled}
              dark={dark}
              label={t("mobile.settings.notifications.notifyAbout")}
              onChange={(level) => save({ level })}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.settings.notifications.notifyAbout")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow
          trailing={
            <SettingsPicker<MuteChoice>
              value={mute}
              options={[
                // A timed mute shows its end, as no choice below names it.
                ...(until !== null && until !== Number.POSITIVE_INFINITY
                  ? [
                      {
                        value: "current" as const,
                        label: t("mobile.settings.notifications.mute.until", {
                          time: format.date(new Date(until), {
                            ...(new Date(until).toDateString() === new Date().toDateString()
                              ? {}
                              : { weekday: "short" }),
                            hour: "numeric",
                            minute: "2-digit",
                          }),
                        }),
                      },
                    ]
                  : []),
                { value: "off", label: t("mobile.settings.notifications.mute.off") },
                ...SERVER_MUTE_DURATIONS_MS.flatMap((duration, index) => {
                  const key = MUTE_KEYS[index];
                  return key ? [{ value: `${duration}` as const, label: t(key) }] : [];
                }),
                { value: "forever", label: t("mobile.settings.notifications.mute.untilTurnedOn") },
              ]}
              enabled={enabled}
              dark={dark}
              label={t("mobile.settings.notifications.mute")}
              onChange={(choice) => {
                if (choice === "current") return;
                save({
                  mute: choice === "off" ? null : { until: choice === "forever" ? null : Date.now() + Number(choice) },
                });
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.settings.notifications.mute")}</Typography.Paragraph>
        </SettingsRow>
        {forkHost && isAdmin && ownerAway.supported ? (
          <SettingsRow
            supportingText={t("workspace.away.settingsDescription")}
            onPress={() => {
              void haptics.impact("soft");
              router.push({ pathname: "/owner-away-settings", params: { serverId: server.id } });
            }}
          >
            <Typography.Paragraph>{t("workspace.away.settingsTitle")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {showAgentNoise && forkHost && serverAgents.length > 0 ? (
        <SettingsSection
          title={`${title} · ${t("mobile.agent.noise.title")}`}
          footer={t("mobile.agent.noise.description")}
        >
          {visibleAgents.map((agent) => {
            const noise = workspaceAgentNoise(sidebar.prefs, agent.id);
            return (
              <SettingsRow
                key={agent.id}
                disclosure={false}
                leading={
                  <BloubAvatar
                    agentId={agent.id}
                    serverId={server.id}
                    hue={agent.avatarHue}
                    seed={agent.avatarSeed}
                    size={28}
                    animateIdle={false}
                  />
                }
                trailing={
                  <SettingsPicker<WorkspaceAgentNoise>
                    value={noise}
                    options={noiseOptions}
                    enabled={online}
                    dark={dark}
                    label={agent.name}
                    onChange={(next) => {
                      if (next === noise) return;
                      void haptics.selection();
                      sidebarStore.setAgentNoise(server.id, agent.id, next);
                    }}
                  />
                }
              >
                <Typography.Paragraph numberOfLines={1}>{agent.name}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
          {serverAgents.length > AGENT_NOISE_PREVIEW_LIMIT ? (
            <SettingsRow disclosure={false} onPress={() => setShowAllAgents((current) => !current)}>
              <Typography.Paragraph className="text-accent">
                {showAllAgents
                  ? t("workspace.message.showLess")
                  : t("mobile.server.tasks.showAll", { count: serverAgents.length })}
              </Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}
    </>
  );
}
