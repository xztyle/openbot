import { canAdministerServer } from "@openbot/contracts/ipc";
import type {
  HostBackup,
  HostBackupReason,
  HostBackupStatus,
  HostBackupsOverview,
  HostRestoreCheck,
} from "@openbot/contracts/team-protocol/host-backups-v1";
import type {
  CloudProvider,
  CloudWarning,
  HostCloudBackupsOverview,
} from "@openbot/contracts/team-protocol/host-cloud-backups-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostBackupsCalls, hostCloudBackupsCalls } from "@openbot/team-client/host-feature-clients";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Cloud from "lucide-react-native/icons/cloud";
import HardDrive from "lucide-react-native/icons/hard-drive";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { useForegroundPoll } from "@/shared/lib/use-foreground-poll";

const BACKUP_POLL_MS = 3_000;

const REASON_LABELS = {
  nightly: "backups.reason.nightly",
  manual: "backups.reason.manual",
  "pre-restore": "backups.reason.preRestore",
  other: "backups.reason.other",
} as const satisfies Record<HostBackupReason, MobileTextKey>;

const STATUS_LABELS = {
  ok: "backups.status.ok",
  partial: "backups.status.partial",
  failed: "backups.status.failed",
  running: "backups.status.running",
} as const satisfies Record<HostBackupStatus, MobileTextKey>;

const CLOUD_PROVIDER_LABELS = {
  proton: "backups.cloud.provider.proton",
  "google-drive": "backups.cloud.provider.googleDrive",
  onedrive: "backups.cloud.provider.onedrive",
} as const satisfies Record<CloudProvider, MobileTextKey>;

const CLOUD_WARNING_LABELS = {
  "drive-nearly-full": "backups.cloud.warning.full",
  stale: "backups.cloud.warning.stale",
  relogin: "backups.cloud.problem.relogin",
  "password-not-saved": "backups.cloud.warning.passwordNotSaved",
  "test-failed": "backups.cloud.warning.testFailed",
} as const satisfies Record<CloudWarning, MobileTextKey>;

function statusTone(status: HostBackupStatus) {
  if (status === "ok") return "text-success-text";
  if (status === "failed") return "text-danger-text";
  if (status === "partial") return "text-warning-text";
  return "text-accent";
}

function cloudDuration(seconds: number): string {
  const { t } = currentText();
  if (seconds < 60) return t("backups.cloud.duration.seconds", { count: Math.max(1, Math.round(seconds)) });
  return t("backups.cloud.duration.minutes", { count: Math.max(1, Math.round(seconds / 60)) });
}

/**
 * Server settings > Backups:
 * - Local backups: overview (latest backup, schedule, size, disk), Back up now, Verify / Check,
 *   and Owner-only Restore gated behind an explicit typed-confirmation modal.
 * - Cloud backups (simplified): overview (provider, account, status, last run) and Run cloud backup now.
 */
export function ServerBackupsScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const forkHost = read().isForkHost(serverId);
  const isAdmin = canAdministerServer(server.role);
  const isOwner = server.role === "owner";
  const available = online && forkHost && isAdmin;

  const localCalls = useMemo(() => hostBackupsCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const cloudCalls = useMemo(() => hostCloudBackupsCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [muted, foreground, accent] = useThemeColor(["muted", "foreground", "accent"]);
  const mutedColor = String(muted);
  const fgColor = String(foreground);
  const accentColor = String(accent);
  const dark = isDarkTheme(theme);

  const [localOverview, setLocalOverview] = useState<HostBackupsOverview | null>(null);
  const [localLoading, setLocalLoading] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [creatingLocal, setCreatingLocal] = useState(false);

  const [cloudOverview, setCloudOverview] = useState<HostCloudBackupsOverview | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [runningCloud, setRunningCloud] = useState(false);

  // Verify / Restore modal state
  const [selectedBackup, setSelectedBackup] = useState<HostBackup | null>(null);
  const [includeSpaces, setIncludeSpaces] = useState(false);
  const [checkLoading, setCheckLoading] = useState(false);
  const [checkResult, setCheckResult] = useState<HostRestoreCheck | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [confirmInput, setConfirmInput] = useState("");
  const [restoring, setRestoring] = useState(false);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!available) {
        setLocalLoading(false);
        return;
      }
      if (!silent) {
        setLocalLoading(true);
        setLocalError(null);
        setCloudError(null);
      }
      const [localResult, cloudResult] = await Promise.allSettled([localCalls.overview(), cloudCalls.overview()]);
      if (localResult.status === "fulfilled") {
        setLocalOverview(localResult.value);
        setLocalError(null);
      } else if (!silent) {
        setLocalError(errorMessage(localResult.reason, t("backups.loadFailed", { name: server.name })));
      }
      if (cloudResult.status === "fulfilled") {
        setCloudOverview(cloudResult.value);
        setCloudError(null);
      } else if (!silent) {
        setCloudError(errorMessage(cloudResult.reason, t("backups.cloud.loadFailed")));
      }
      if (!silent) setLocalLoading(false);
    },
    [available, cloudCalls, errorMessage, localCalls, server.name, t],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const anyRunning =
    (localOverview?.available === true && localOverview.running !== null) ||
    (cloudOverview?.available === true && cloudOverview.running !== null);

  useForegroundPoll({
    enabled: available && anyRunning,
    intervalMs: BACKUP_POLL_MS,
    tag: "backups",
    run: () => loadAll(true),
  });

  const runCheck = useCallback(
    async (backup: HostBackup, spaces: boolean) => {
      setCheckLoading(true);
      setCheckError(null);
      setCheckResult(null);
      setConfirmInput("");
      try {
        const result = await localCalls.check(backup.id, spaces);
        setCheckResult(result);
      } catch (caught: unknown) {
        setCheckError(errorMessage(caught, t("backups.checkFailed")));
      } finally {
        setCheckLoading(false);
      }
    },
    [errorMessage, localCalls, t],
  );

  const openBackupModal = useCallback(
    (backup: HostBackup) => {
      void haptics.selection();
      setSelectedBackup(backup);
      setIncludeSpaces(false);
      void runCheck(backup, false);
    },
    [runCheck],
  );

  const startLocalBackup = useCallback(async () => {
    if (!available || creatingLocal) return;
    void haptics.impact("medium");
    setCreatingLocal(true);
    try {
      const next = await localCalls.create();
      setLocalOverview(next);
      void haptics.notification("success");
    } catch (caught: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        caught,
        "maintenance",
        text.t("backups.createFailed"),
        text.errorMessage(caught, text.t("backups.createFailed")),
      );
    } finally {
      setCreatingLocal(false);
    }
  }, [available, creatingLocal, localCalls]);

  const startCloudBackup = useCallback(async () => {
    if (!available || runningCloud) return;
    void haptics.impact("medium");
    setRunningCloud(true);
    try {
      const next = await cloudCalls.run("backup");
      setCloudOverview(next);
      void haptics.notification("success");
      Alert.alert(t("backups.cloud.title"), t("backups.cloud.started"));
    } catch (caught: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        caught,
        "maintenance",
        text.t("backups.cloud.startFailed"),
        text.errorMessage(caught, text.t("backups.cloud.startFailed")),
      );
    } finally {
      setRunningCloud(false);
    }
  }, [available, cloudCalls, runningCloud, t]);

  const executeRestore = useCallback(async () => {
    if (!isOwner || !selectedBackup || !checkResult?.ok || restoring) return;
    if (confirmInput.trim() !== checkResult.confirm) return;
    void haptics.impact("heavy");
    setRestoring(true);
    try {
      await localCalls.restore(selectedBackup.id, checkResult.confirm, includeSpaces);
      void haptics.notification("success");
      setSelectedBackup(null);
      setCheckResult(null);
      setConfirmInput("");
      Alert.alert(t("backups.sectionTitle"), t("backups.restoreStarted", { name: server.name }));
      void loadAll(true);
    } catch (caught: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        caught,
        "maintenance",
        text.t("backups.restoreFailed"),
        text.errorMessage(caught, text.t("backups.restoreFailed")),
      );
    } finally {
      setRestoring(false);
    }
  }, [
    checkResult,
    confirmInput,
    includeSpaces,
    isOwner,
    loadAll,
    localCalls,
    restoring,
    selectedBackup,
    server.name,
    t,
  ]);

  if (!available) {
    return (
      <SettingsContent>
        <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (localLoading && !localOverview && !cloudOverview) {
    return (
      <SettingsContent>
        <View className="items-center py-8">
          <ActivityIndicator />
        </View>
      </SettingsContent>
    );
  }

  const latestLocal = localOverview?.available ? (localOverview.backups[0] ?? null) : null;
  const confirmMatches = Boolean(checkResult && confirmInput.trim() === checkResult.confirm);

  return (
    <SettingsContent>
      <SettingsNote>{t("backups.description")}</SettingsNote>

      {/* Local backups */}
      {localError ? (
        <SettingsSection footer={localError}>
          <SettingsRow disclosure={false} onPress={() => void loadAll()}>
            <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : localOverview && !localOverview.available ? (
        <SettingsSection
          title={t("backups.title", { name: server.name })}
          footer={localOverview.reason || t("backups.notSetUpDescription")}
        >
          <SettingsRow>
            <Typography.Paragraph className="text-grouped-secondary">{t("backups.notSetUpTitle")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : localOverview?.available ? (
        <>
          <SettingsSection
            title={t("backups.title", { name: server.name })}
            footer={t("backups.retention", {
              daily: localOverview.retention.daily,
              weekly: localOverview.retention.weekly,
            })}
          >
            <SettingsRow
              leading={<HardDrive size={18} color={accentColor} />}
              supportingText={[
                t("backups.disk", {
                  free: format.fileSize(localOverview.disk.freeBytes),
                  total: format.fileSize(localOverview.disk.totalBytes),
                }),
                t(localOverview.offsite ? "backups.offsiteOn" : "backups.offsiteOff"),
              ].join(" · ")}
            >
              <Typography.Paragraph>{t("backups.schedule", { time: localOverview.nightly })}</Typography.Paragraph>
            </SettingsRow>

            {latestLocal ? (
              <SettingsRow
                supportingText={t("backups.row", {
                  reason: t(REASON_LABELS[latestLocal.reason]),
                  size: format.fileSize(latestLocal.bytes),
                  added: format.fileSize(latestLocal.newBytes),
                })}
                trailing={
                  <Typography.Paragraph className={statusTone(latestLocal.status)} weight="medium">
                    {t(STATUS_LABELS[latestLocal.status])}
                  </Typography.Paragraph>
                }
              >
                <Typography.Paragraph>{formatUpdatedAt(latestLocal.createdAt, format)}</Typography.Paragraph>
              </SettingsRow>
            ) : null}

            {localOverview.running ? (
              <SettingsRow leading={<ActivityIndicator size="small" />}>
                <Typography.Paragraph className="text-accent">
                  {localOverview.running.kind === "restore"
                    ? t("backups.restoring", { id: localOverview.running.id })
                    : t("backups.running")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}

            {localOverview.lastRestore ? (
              <SettingsRow
                supportingText={
                  localOverview.lastRestore.safetyBackup
                    ? t("backups.safetyBackup", { id: localOverview.lastRestore.safetyBackup })
                    : localOverview.lastRestore.error
                }
              >
                <Typography.Paragraph
                  className={localOverview.lastRestore.status === "failed" ? "text-danger-text" : "text-success-text"}
                >
                  {t(
                    localOverview.lastRestore.status === "failed"
                      ? "backups.lastRestoreFailed"
                      : "backups.lastRestoreOk",
                    { id: localOverview.lastRestore.id },
                  )}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}

            <SettingsRow
              disclosure={false}
              disabled={creatingLocal || localOverview.running !== null}
              onPress={() => void startLocalBackup()}
            >
              <Typography.Paragraph className="text-accent" weight="medium">
                {t(creatingLocal || localOverview.running ? "backups.running" : "backups.backUpNow")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title={t("backups.sectionTitle")}
            footer={!isOwner ? t("backups.cloud.ownerOnly") : undefined}
          >
            {localOverview.backups.length === 0 ? (
              <SettingsRow>
                <Typography.Paragraph className="text-grouped-secondary">{t("backups.empty")}</Typography.Paragraph>
              </SettingsRow>
            ) : (
              localOverview.backups.map((backup) => {
                const skipped = backup.components
                  .filter((component) => component.status !== "ok")
                  .map((component) => component.name);
                const detailParts = [
                  t("backups.row", {
                    reason: t(REASON_LABELS[backup.reason]),
                    size: format.fileSize(backup.bytes),
                    added: format.fileSize(backup.newBytes),
                  }),
                  skipped.length > 0 ? t("backups.skipped", { parts: skipped.join(", ") }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <SettingsRow
                    key={backup.id}
                    supportingText={detailParts}
                    trailing={
                      <Typography.Paragraph
                        className={statusTone(backup.status)}
                        style={typeScale.caption}
                        weight="medium"
                      >
                        {t(STATUS_LABELS[backup.status])}
                      </Typography.Paragraph>
                    }
                    onPress={() => openBackupModal(backup)}
                  >
                    <Typography.Paragraph numberOfLines={1}>
                      {formatUpdatedAt(backup.createdAt, format)}
                    </Typography.Paragraph>
                  </SettingsRow>
                );
              })
            )}
          </SettingsSection>
        </>
      ) : null}

      {/* Cloud backups (simplified: overview + Run cloud backup now only) */}
      {cloudError ? (
        <SettingsSection title={t("backups.cloud.title")} footer={cloudError}>
          <SettingsRow disclosure={false} onPress={() => void loadAll()}>
            <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : cloudOverview?.available ? (
        <SettingsSection title={t("backups.cloud.title")} footer={t("backups.cloud.description")}>
          {cloudOverview.destinations.length === 0 ? (
            <SettingsRow leading={<Cloud size={18} color={mutedColor} />}>
              <Typography.Paragraph className="text-grouped-secondary">
                {t("backups.cloud.notConnected")}
              </Typography.Paragraph>
            </SettingsRow>
          ) : (
            cloudOverview.destinations.map((destination) => {
              const spaceText = destination.space
                ? destination.space.freeBytes !== null
                  ? t("backups.cloud.space", {
                      used: format.fileSize(destination.space.usedBytes),
                      free: format.fileSize(destination.space.freeBytes),
                    })
                  : t("backups.cloud.spaceUsed", { used: format.fileSize(destination.space.usedBytes) })
                : null;
              const sub = [
                destination.account,
                spaceText,
                destination.folder ? t("backups.cloud.folder", { folder: destination.folder }) : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <SettingsRow
                  key={destination.id}
                  leading={<Cloud size={18} color={accentColor} />}
                  supportingText={sub}
                  trailing={
                    <Typography.Paragraph
                      className={destination.status === "ok" ? "text-success-text" : "text-warning-text"}
                      style={typeScale.caption}
                      weight="medium"
                    >
                      {t(
                        destination.status === "ok"
                          ? "mobile.server.connectors.statusConnected"
                          : "mobile.server.connectors.statusAttention",
                      )}
                    </Typography.Paragraph>
                  }
                >
                  <Typography.Paragraph>{t(CLOUD_PROVIDER_LABELS[destination.provider])}</Typography.Paragraph>
                </SettingsRow>
              );
            })
          )}

          {cloudOverview.warnings.map((warning) => (
            <SettingsRow key={warning}>
              <Typography.Paragraph className="text-warning-text" style={typeScale.small}>
                {t(CLOUD_WARNING_LABELS[warning])}
              </Typography.Paragraph>
            </SettingsRow>
          ))}

          {cloudOverview.running ? (
            <SettingsRow
              leading={<ActivityIndicator size="small" />}
              supportingText={
                cloudOverview.running.progress
                  ? t("backups.cloud.progress", {
                      done: format.fileSize(cloudOverview.running.progress.bytesDone),
                      total: format.fileSize(cloudOverview.running.progress.totalBytes),
                      speed: format.fileSize(cloudOverview.running.progress.bytesPerSecond),
                      left: cloudDuration(cloudOverview.running.progress.secondsRemaining),
                    })
                  : undefined
              }
            >
              <Typography.Paragraph className="text-accent">
                {t(
                  cloudOverview.running.kind === "test"
                    ? "backups.cloud.running.test"
                    : cloudOverview.running.kind === "restore"
                      ? "backups.cloud.running.restore"
                      : cloudOverview.running.kind === "move"
                        ? "backups.cloud.running.move"
                        : "backups.cloud.running.backup",
                )}
              </Typography.Paragraph>
            </SettingsRow>
          ) : null}

          <SettingsRow
            supportingText={
              cloudOverview.lastBackup
                ? cloudOverview.lastBackup.ok
                  ? t("backups.cloud.lastCopyDetail", {
                      size: format.fileSize(cloudOverview.lastBackup.totalBytes),
                      added: format.fileSize(cloudOverview.lastBackup.addedBytes),
                      duration: cloudDuration(cloudOverview.lastBackup.seconds),
                    })
                  : (cloudOverview.lastBackup.detail ?? undefined)
                : cloudOverview.plan.enabled && cloudOverview.nextRunAt
                  ? t("backups.cloud.next", { time: formatUpdatedAt(cloudOverview.nextRunAt, format) })
                  : !cloudOverview.plan.enabled
                    ? t("backups.cloud.paused")
                    : undefined
            }
          >
            <Typography.Paragraph>
              {cloudOverview.lastBackup
                ? cloudOverview.lastBackup.ok
                  ? t("backups.cloud.lastCopy", { ago: formatUpdatedAt(cloudOverview.lastBackup.finishedAt, format) })
                  : t("backups.cloud.lastFailed", { ago: formatUpdatedAt(cloudOverview.lastBackup.finishedAt, format) })
                : t("backups.cloud.never")}
            </Typography.Paragraph>
          </SettingsRow>

          {cloudOverview.destinations.length > 0 ? (
            <SettingsRow
              disclosure={false}
              disabled={runningCloud || cloudOverview.running !== null}
              onPress={() => void startCloudBackup()}
            >
              <Typography.Paragraph className="text-accent" weight="medium">
                {t(runningCloud || cloudOverview.running ? "backups.cloud.running.backup" : "backups.backUpNow")}
              </Typography.Paragraph>
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}

      {/* Verify / Check & Owner-only Typed-Confirmation Restore Modal */}
      <Modal
        visible={selectedBackup !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          if (restoring) return;
          setSelectedBackup(null);
        }}
      >
        <View className="flex-1 bg-background">
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
            <View className="min-w-0 flex-1 flex-row items-center gap-2 pr-3">
              <ShieldCheck size={18} color={accentColor} />
              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                {t("backups.restoreTitle", { name: server.name })}
              </Typography.Paragraph>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              disabled={restoring}
              hitSlop={10}
              onPress={() => setSelectedBackup(null)}
            >
              <X size={22} color={mutedColor} />
            </Pressable>
          </View>

          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-4 py-4"
            contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
            keyboardShouldPersistTaps="handled"
          >
            {selectedBackup ? (
              <>
                <View className="gap-1 rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
                  <Typography.Paragraph weight="semibold">
                    {formatUpdatedAt(selectedBackup.createdAt, format)}
                  </Typography.Paragraph>
                  <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                    {t("backups.row", {
                      reason: t(REASON_LABELS[selectedBackup.reason]),
                      size: format.fileSize(selectedBackup.bytes),
                      added: format.fileSize(selectedBackup.newBytes),
                    })}
                  </Typography.Paragraph>
                </View>

                <View className="rounded-grouped bg-grouped px-4 py-3" style={{ borderCurve: "continuous" }}>
                  <SettingsSwitch
                    value={includeSpaces}
                    disabled={checkLoading || restoring}
                    label={t("backups.includeSpaces")}
                    dark={dark}
                    onValueChange={(next) => {
                      void haptics.selection();
                      setIncludeSpaces(next);
                      void runCheck(selectedBackup, next);
                    }}
                  />
                </View>

                {checkLoading ? (
                  <View className="flex-row items-center gap-3 rounded-grouped bg-grouped px-4 py-4">
                    <ActivityIndicator size="small" />
                    <Typography.Paragraph className="text-grouped-secondary">
                      {t("backups.checking")}
                    </Typography.Paragraph>
                  </View>
                ) : checkError ? (
                  <View className="gap-2 rounded-grouped bg-grouped px-4 py-3.5" style={{ borderCurve: "continuous" }}>
                    <Typography.Paragraph className="text-danger-text" style={typeScale.small}>
                      {checkError}
                    </Typography.Paragraph>
                    <Button size="sm" variant="secondary" onPress={() => void runCheck(selectedBackup, includeSpaces)}>
                      <Button.Label>{t("common.tryAgain")}</Button.Label>
                    </Button>
                  </View>
                ) : checkResult ? (
                  <>
                    {checkResult.problems.length > 0 ? (
                      <View className="gap-1.5 rounded-grouped bg-danger/10 px-4 py-3.5">
                        {checkResult.problems.map((problem) => (
                          <Typography.Paragraph key={problem} className="text-danger-text" style={typeScale.small}>
                            {problem}
                          </Typography.Paragraph>
                        ))}
                      </View>
                    ) : null}

                    {checkResult.warnings.length > 0 ? (
                      <View className="gap-1.5 rounded-grouped bg-warning/10 px-4 py-3.5">
                        {checkResult.warnings.map((warning) => (
                          <Typography.Paragraph key={warning} className="text-warning-text" style={typeScale.small}>
                            {warning}
                          </Typography.Paragraph>
                        ))}
                      </View>
                    ) : null}

                    {checkResult.counts.length > 0 ? (
                      <View
                        className="gap-1.5 rounded-grouped bg-grouped px-4 py-3.5"
                        style={{ borderCurve: "continuous" }}
                      >
                        {checkResult.counts.map((row) => (
                          <Typography.Paragraph
                            key={row.table}
                            className="text-grouped-secondary"
                            style={typeScale.small}
                          >
                            {t("backups.countRow", { table: row.table, now: row.now, backup: row.backup })}
                          </Typography.Paragraph>
                        ))}
                      </View>
                    ) : null}

                    {isOwner && checkResult.ok && checkResult.problems.length === 0 ? (
                      <View
                        className="gap-3 rounded-grouped bg-grouped px-4 py-4"
                        style={{ borderCurve: "continuous" }}
                      >
                        <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
                          {t("backups.restoreDescription", {
                            when: formatUpdatedAt(checkResult.backup.createdAt, format),
                          })}
                        </Typography.Paragraph>
                        <Typography.Paragraph weight="semibold" style={typeScale.small}>
                          {t("backups.typeToConfirm", { id: checkResult.confirm })}
                        </Typography.Paragraph>
                        <TextInput
                          value={confirmInput}
                          onChangeText={setConfirmInput}
                          placeholder={checkResult.confirm}
                          placeholderTextColor={mutedColor}
                          autoCapitalize="none"
                          autoCorrect={false}
                          editable={!restoring}
                          {...selectionColorProps(fgColor)}
                          className="rounded-xl border border-grouped-border bg-background px-3 py-2.5"
                          style={{ color: fgColor }}
                        />
                        <Button
                          variant="danger"
                          isDisabled={!confirmMatches || restoring}
                          onPress={() => void executeRestore()}
                        >
                          <Button.Label>
                            {t(restoring ? "backups.restoreStarting" : "backups.restoreConfirm")}
                          </Button.Label>
                        </Button>
                      </View>
                    ) : !isOwner ? (
                      <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.small}>
                        {t("backups.cloud.ownerOnly")}
                      </Typography.Paragraph>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </ScrollView>
        </View>
      </Modal>
    </SettingsContent>
  );
}
