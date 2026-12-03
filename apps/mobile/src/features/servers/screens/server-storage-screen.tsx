import {
  CLEARABLE_STORAGE_CATEGORIES,
  type ClearableStorageCategory,
  canAdministerServer,
  STORAGE_HYGIENE_RULES,
  type StorageCategory,
  type StorageDisk,
  type StorageHygieneArea,
  type StorageHygieneBreakdown,
  type StorageHygieneItem,
  type StorageHygieneRule,
  type StorageHygieneSettings,
  type StorageHygieneState,
  storageHygieneSelectedBytes,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isOneOf } from "@openbot/contracts/runtime-values";
import { STORAGE_DISK_CAPABILITY, STORAGE_DISK_ROUTES } from "@openbot/contracts/team-protocol/storage-disk-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostStorageHygieneCalls } from "@openbot/team-client/storage-hygiene-port";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Folder from "lucide-react-native/icons/folder";
import Minus from "lucide-react-native/icons/minus";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { Size, StoredFile } from "@/features/agents/components/agent-files";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { StorageRing } from "@/features/servers/components/storage-ring";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import { useServerStorage } from "@/features/servers/model/use-server-storage";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useIsServerLive,
  useMobileWorkspace,
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
} from "@/features/workspace/context/mobile-workspace-context";
import { AndroidHeaderButton } from "@/shared/components/android-header-button";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { useForegroundPoll } from "@/shared/lib/use-foreground-poll";

/** The groups and the colors of the desktop storage bar, in its fixed order, so a group keeps its color. */
const GROUPS = ["workspaces", "files", "chats", "downloads", "runtimes", "app"] as const;
type StorageGroup = (typeof GROUPS)[number];
const GROUP_OF: Record<StorageCategory, StorageGroup> = {
  workspaces: "workspaces",
  attachments: "files",
  generated: "files",
  chats: "chats",
  downloads: "downloads",
  caches: "app",
  runtimes: "runtimes",
  logs: "app",
};
const GROUP_LABELS: Record<StorageGroup, MobileTextKey> = {
  workspaces: "mobile.server.storage.group.workspaces",
  files: "mobile.server.storage.group.files",
  chats: "mobile.server.storage.group.chats",
  downloads: "mobile.server.storage.group.downloads",
  runtimes: "mobile.server.storage.category.runtimes",
  app: "mobile.server.storage.group.app",
};
const CLEARABLE_LABELS: Record<ClearableStorageCategory, MobileTextKey> = {
  caches: "mobile.server.storage.category.caches",
  logs: "mobile.server.storage.category.logs",
};
const CLEAR_CONFIRM: Record<ClearableStorageCategory, { title: MobileTextKey; body: MobileTextKey }> = {
  caches: { title: "mobile.server.storage.clearTitle.caches", body: "mobile.server.storage.clearBody.caches" },
  logs: { title: "mobile.server.storage.clearTitle.logs", body: "mobile.server.storage.clearBody.logs" },
};
const HYGIENE_RULE_LABELS = {
  "cargo-target": "storageHygiene.rule.cargo-target",
  "node-modules": "storageHygiene.rule.node-modules",
  "godot-cache": "storageHygiene.rule.godot-cache",
  "build-output": "storageHygiene.rule.build-output",
  "repo-copy": "storageHygiene.rule.repo-copy",
  "build-export": "storageHygiene.rule.build-export",
  "stale-worktree": "storageHygiene.rule.stale-worktree",
  "stale-copy": "storageHygiene.rule.stale-copy",
  "evidence-media": "storageHygiene.rule.evidence-media",
} as const satisfies Record<StorageHygieneRule, MobileTextKey>;

const DISK_PERCENT_OPTIONS = [70, 80, 85, 90, 95] as const;
const IDLE_HOUR_OPTIONS = [6, 12, 24, 48, 72, 168] as const;
const RECENT_MINUTE_OPTIONS = [10, 15, 30, 60, 120] as const;
const CONVERT_DAY_OPTIONS = [3, 7, 14, 30] as const;
const DELETE_DAY_OPTIONS = [14, 30, 60, 90, 180] as const;
const LARGEST_CHATS = 5;
const LARGEST_FOLDERS_LIMIT = 12;
const PLAN_ITEMS_PREVIEW = 25;
const HYGIENE_POLL_MS = 2_500;

function selectionState(items: readonly StorageHygieneItem[], selected: ReadonlySet<string>): "all" | "some" | "none" {
  let count = 0;
  for (const item of items) if (selected.has(item.id)) count += 1;
  if (count === 0) return "none";
  return count === items.length ? "all" : "some";
}

function toggleItemSelection(
  current: ReadonlySet<string>,
  items: readonly StorageHygieneItem[],
  on: boolean,
): Set<string> {
  const next = new Set(current);
  for (const item of items) {
    if (on) next.add(item.id);
    else next.delete(item.id);
  }
  return next;
}

function decodeStorageDisk(value: unknown): StorageDisk {
  if (!isDynamicRecord(value)) return { freeBytes: null, totalBytes: null };
  const freeBytes = typeof value.freeBytes === "number" && Number.isFinite(value.freeBytes) ? value.freeBytes : null;
  const totalBytes =
    typeof value.totalBytes === "number" && Number.isFinite(value.totalBytes) ? value.totalBytes : null;
  return { freeBytes, totalBytes };
}

function sameHygieneSettings(a: StorageHygieneSettings | null, b: StorageHygieneSettings | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.autoPrune === b.autoPrune &&
    a.autoPruneDiskPercent === b.autoPruneDiskPercent &&
    a.autoPruneIdleHours === b.autoPruneIdleHours &&
    a.staleIdleHours === b.staleIdleHours &&
    a.recentMinutes === b.recentMinutes &&
    a.evidenceConvert === b.evidenceConvert &&
    a.evidenceConvertAfterDays === b.evidenceConvertAfterDays &&
    a.evidenceDelete === b.evidenceDelete &&
    a.evidenceDeleteAfterDays === b.evidenceDeleteAfterDays
  );
}

/**
 * Server sheet > Storage: how much space OpenBot takes on the host, disk free/total stats,
 * which agents and chats take it, stored files, cache/log clearing, and (on fork hosts) Storage
 * Hygiene scanning, recommended cleanup, and retention rules.
 */
export function ServerStorageScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { servers, agents } = useMobileWorkspace();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const server = servers.find((item) => item.id === serverId);
  const live = useIsServerLive(serverId);
  const { available, query, rescan } = useServerStorage(serverId);
  const groupColor = useStorageGroupColors();

  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const isForkHost = read().isForkHost(serverId);
  const supportsDisk = read().hasServerCapability(serverId, STORAGE_DISK_CAPABILITY);
  const hygieneAvailable = Boolean(server && available && isForkHost && isAdmin);
  const hygieneCalls = useMemo(() => hostStorageHygieneCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [selectedGroup, setSelectedGroup] = useState<StorageGroup | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [clearing, setClearing] = useState<ClearableStorageCategory | null>(null);

  // --- Disk stats (`storage-disk-v1`) ---
  const [diskInfo, setDiskInfo] = useState<StorageDisk | null>(null);

  const loadDisk = useCallback(async () => {
    if (!server || !supportsDisk) return;
    try {
      const next = await actions.teamApi(serverId)("POST", STORAGE_DISK_ROUTES.disk, decodeStorageDisk, {});
      setDiskInfo(next);
    } catch {
      // Fall back to usage.freeBytes or hygiene report disk info.
    }
  }, [actions, server, serverId, supportsDisk]);

  useEffect(() => {
    void loadDisk();
  }, [loadDisk]);

  // --- Storage Hygiene state & settings (`fork-host-v1`) ---
  const [hygieneState, setHygieneState] = useState<StorageHygieneState | null>(null);
  const [hygieneLoading, setHygieneLoading] = useState(false);
  const [hygieneError, setHygieneError] = useState<string | null>(null);
  const [hygieneApplying, setHygieneApplying] = useState(false);
  const [selectionChoice, setSelectionChoice] = useState<{ scannedAt: number; ids: ReadonlySet<string> } | null>(null);
  const [expandedRules, setExpandedRules] = useState<ReadonlySet<StorageHygieneRule>>(new Set());
  const [expandedRuleFull, setExpandedRuleFull] = useState<ReadonlySet<StorageHygieneRule>>(new Set());

  const actionForeground = String(useCSSVariable("--openbot-action-foreground"));
  const mutedColor = String(useCSSVariable("--openbot-text-grouped-secondary"));

  const [savedSettings, setSavedSettings] = useState<StorageHygieneSettings | null>(null);
  const [draftSettings, setDraftSettings] = useState<StorageHygieneSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsSavedNote, setSettingsSavedNote] = useState(false);

  const loadHygieneState = useCallback(
    async (options: { refresh?: boolean; force?: boolean; silent?: boolean } = {}) => {
      if (!hygieneAvailable) return;
      if (!options.silent) {
        setHygieneLoading(true);
        setHygieneError(null);
      }
      try {
        const next = await hygieneCalls.getState({
          ...(options.refresh ? { refresh: true } : {}),
          ...(options.force ? { force: true } : {}),
        });
        setHygieneState(next);
      } catch (caught: unknown) {
        if (!options.silent) {
          setHygieneError(errorMessage(caught, t("storageHygiene.loadFailed")));
        }
      } finally {
        if (!options.silent) setHygieneLoading(false);
      }
    },
    [errorMessage, hygieneAvailable, hygieneCalls, t],
  );

  const loadHygieneSettings = useCallback(async () => {
    if (!hygieneAvailable) return;
    setSettingsError(null);
    try {
      const loaded = await hygieneCalls.getSettings();
      setSavedSettings(loaded);
      setDraftSettings(loaded);
    } catch (caught: unknown) {
      setSettingsError(errorMessage(caught, t("storageHygiene.settings.loadFailed")));
    }
  }, [errorMessage, hygieneAvailable, hygieneCalls, t]);

  useEffect(() => {
    if (!hygieneAvailable) return;
    void loadHygieneState();
    void loadHygieneSettings();
  }, [hygieneAvailable, loadHygieneSettings, loadHygieneState]);

  const hygieneBusy = Boolean(hygieneState?.scan.running || hygieneState?.cleanup.running);

  useForegroundPoll({
    enabled: live && hygieneAvailable && hygieneBusy,
    intervalMs: HYGIENE_POLL_MS,
    tag: "storage-hygiene",
    run: async () => {
      await loadHygieneState({ silent: true });
      await loadDisk();
    },
  });

  if (!server || !available)
    return (
      <SettingsContent>
        <SettingsNote>
          {t(server ? "mobile.workspace.error.filesUnsupported" : "mobile.server.unavailable")}
        </SettingsNote>
      </SettingsContent>
    );

  const usage = query.data;
  const busy = measuring || query.isFetching;
  const agentName = (agentId: string) =>
    agents.find((agent) => agent.id === agentId && agent.serverId === serverId)?.name ??
    t("mobile.server.storage.removedAgent");

  function measure() {
    if (busy) return;
    setMeasuring(true);
    Promise.all([rescan(), loadDisk()])
      .catch(() => undefined)
      .finally(() => setMeasuring(false));
  }

  function confirmClear(category: ClearableStorageCategory) {
    Alert.alert(t(CLEAR_CONFIRM[category].title), t(CLEAR_CONFIRM[category].body), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("mobile.server.storage.clear"),
        style: "destructive",
        onPress: () => {
          setClearing(category);
          actions
            .clearServerStorage(category, serverId)
            .then(() => {
              void haptics.notification("success");
            })
            .catch((cause: unknown) => {
              void haptics.notification("error");
              const text = currentText();
              showFailureAlert(
                cause,
                "maintenance",
                text.t("mobile.server.storage.clearFailed"),
                text.errorMessage(cause, text.t("mobile.server.storage.clearFailedBody")),
              );
            })
            .finally(() => {
              setClearing(null);
              measure();
            });
        },
      },
    ]);
  }

  const report = hygieneState?.report ?? null;
  const recommendedIds = new Set(report ? report.items.filter((item) => item.recommended).map((item) => item.id) : []);
  const selectedIds: ReadonlySet<string> =
    report && selectionChoice?.scannedAt === report.scannedAt ? selectionChoice.ids : recommendedIds;
  const selectedTotals = report ? storageHygieneSelectedBytes(report.items, selectedIds) : { bytes: 0, count: 0 };

  function updateSelectedIds(mutate: (current: ReadonlySet<string>) => ReadonlySet<string>) {
    if (!report) return;
    setSelectionChoice({ scannedAt: report.scannedAt, ids: mutate(selectedIds) });
  }

  const areaById = new Map((report?.areas ?? []).map((area) => [area.id, area]));
  const areaDisplayName = (area: StorageHygieneArea) =>
    area.kind === "agent" ? agentName(area.agentId ?? area.name) : area.name;
  const largestAreaBytes = Math.max(1, ...(report?.areas.map((area) => area.bytes) ?? []));

  const formatBreakdownParts = (breakdown: StorageHygieneBreakdown): string =>
    [
      breakdown.real > 0 ? `${t("storageHygiene.class.real")} ${format.fileSize(breakdown.real)}` : null,
      breakdown.regenerable > 0
        ? `${t("storageHygiene.class.regenerable")} ${format.fileSize(breakdown.regenerable)}`
        : null,
      breakdown.stale > 0 ? `${t("storageHygiene.class.stale")} ${format.fileSize(breakdown.stale)}` : null,
      breakdown.evidence > 0 ? `${t("storageHygiene.class.evidence")} ${format.fileSize(breakdown.evidence)}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const ruleBreakdowns = report
    ? STORAGE_HYGIENE_RULES.map((rule) => {
        const matching = report.items.filter((item) => item.rule === rule);
        const ids = new Set(matching.map((item) => item.id));
        const { bytes, count } = storageHygieneSelectedBytes(matching, ids);
        const chosen = storageHygieneSelectedBytes(matching, selectedIds);
        return { rule, items: matching, bytes, count, selectedBytes: chosen.bytes, selectedCount: chosen.count };
      }).filter((entry) => entry.count > 0 && entry.bytes > 0)
    : [];

  const classTotals = report
    ? report.areas.reduce(
        (acc, area) => ({
          real: acc.real + area.breakdown.real,
          regenerable: acc.regenerable + area.breakdown.regenerable,
          stale: acc.stale + area.breakdown.stale,
          evidence: acc.evidence + area.breakdown.evidence,
        }),
        { real: 0, regenerable: 0, stale: 0, evidence: 0 },
      )
    : null;

  function confirmApplySelected() {
    if (!report || selectedTotals.count === 0 || hygieneApplying || hygieneBusy) return;
    const itemIds = [...selectedIds];
    const recentMinutes = draftSettings?.recentMinutes ?? savedSettings?.recentMinutes ?? 30;
    Alert.alert(
      t("storageHygiene.cleanup.confirmTitle", { size: format.fileSize(selectedTotals.bytes) }),
      t("storageHygiene.cleanup.confirmDescription", {
        count: selectedTotals.count,
        minutes: recentMinutes,
      }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("storageHygiene.cleanup.confirm"),
          style: "destructive",
          onPress: () => {
            setHygieneApplying(true);
            setHygieneError(null);
            hygieneCalls
              .apply({ itemIds })
              .then((next) => {
                setHygieneState(next);
                void haptics.notification("success");
                measure();
              })
              .catch((cause: unknown) => {
                void haptics.notification("error");
                const text = currentText();
                showFailureAlert(
                  cause,
                  "maintenance",
                  text.t("storageHygiene.cleanup.confirm"),
                  text.errorMessage(cause, text.t("storageHygiene.loadFailed")),
                );
              })
              .finally(() => {
                setHygieneApplying(false);
              });
          },
        },
      ],
    );
  }

  async function saveHygieneSettings() {
    if (!draftSettings || savingSettings || sameHygieneSettings(savedSettings, draftSettings)) return;
    setSavingSettings(true);
    setSettingsError(null);
    setSettingsSavedNote(false);
    try {
      const updated = await hygieneCalls.setSettings(draftSettings);
      setSavedSettings(updated);
      setDraftSettings(updated);
      setSettingsSavedNote(true);
      void haptics.notification("success");
    } catch (caught: unknown) {
      void haptics.notification("error");
      setSettingsError(errorMessage(caught, t("storageHygiene.settings.saveFailed")));
    } finally {
      setSavingSettings(false);
    }
  }

  const measureAction = <MeasureAction disabled={busy} onPress={measure} />;
  if (!usage)
    return (
      <SettingsContent>
        {measureAction}
        <SettingsSection
          footer={query.isError ? errorMessage(query.error, t("mobile.server.storage.loadFailed")) : undefined}
        >
          {query.isError ? (
            <SettingsRow disclosure={false} disabled={busy} onPress={measure}>
              <Typography.Paragraph className="text-accent">{t("mobile.server.storage.retry")}</Typography.Paragraph>
            </SettingsRow>
          ) : (
            <SettingsRow disclosure={false}>
              <Typography.Paragraph className="text-grouped-secondary">
                {t("mobile.server.storage.measuring")}
              </Typography.Paragraph>
            </SettingsRow>
          )}
        </SettingsSection>
      </SettingsContent>
    );

  const freeBytes = diskInfo?.freeBytes ?? report?.disk.freeBytes ?? usage.freeBytes;
  const totalBytes = diskInfo?.totalBytes ?? report?.disk.totalBytes ?? null;
  const usedDiskBytes =
    freeBytes !== null && totalBytes !== null && totalBytes >= freeBytes ? totalBytes - freeBytes : null;
  const diskUsedRatio =
    usedDiskBytes !== null && totalBytes !== null && totalBytes > 0
      ? Math.min(1, Math.max(0, usedDiskBytes / totalBytes))
      : null;

  const total = usage.breakdown.reduce((sum, entry) => sum + entry.bytes, 0);
  const groups = GROUPS.map((group) => ({
    key: group,
    label: t(GROUP_LABELS[group]),
    color: groupColor[group],
    bytes: usage.breakdown
      .filter((entry) => GROUP_OF[entry.category] === group)
      .reduce((sum, entry) => sum + entry.bytes, 0),
  })).filter((group) => group.bytes > 0);
  // A group that a new measurement leaves empty is no longer selected.
  const selected = groups.find((group) => group.key === selectedGroup);
  const agentRows = [...usage.agents].sort((left, right) => right.bytes - left.bytes);
  const chats = [...usage.conversations].sort((left, right) => right.bytes - left.bytes).slice(0, LARGEST_CHATS);
  const filesBytes = usage.files.reduce((sum, file) => sum + file.size, 0);
  const removable = isAdmin
    ? usage.breakdown.flatMap((entry) =>
        entry.removable && entry.bytes > 0 && isOneOf(CLEARABLE_STORAGE_CATEGORIES, entry.category)
          ? [{ category: entry.category, bytes: entry.bytes }]
          : [],
      )
    : [];
  const removableBytes = removable.reduce((sum, entry) => sum + entry.bytes, 0);
  const dark = isDarkTheme(theme);
  const settingsDirty = !sameHygieneSettings(savedSettings, draftSettings);

  return (
    <SettingsContent>
      {measureAction}

      {/* Disk free / total stats */}
      <SettingsSection title={t("storageHygiene.disk.label")}>
        <SettingsRow disclosure={false}>
          <View className="gap-2">
            <Typography.Paragraph>
              {usedDiskBytes !== null && totalBytes !== null && freeBytes !== null
                ? t("storageHygiene.disk.summary", {
                    used: format.fileSize(usedDiskBytes),
                    total: format.fileSize(totalBytes),
                    free: format.fileSize(freeBytes),
                  })
                : freeBytes !== null
                  ? t("mobile.server.storage.free", { size: format.fileSize(freeBytes) })
                  : t("storageHygiene.disk.unknown")}
            </Typography.Paragraph>
            {diskUsedRatio !== null ? (
              <View className="h-2 overflow-hidden rounded-full bg-control">
                <View
                  className={diskUsedRatio >= 0.9 ? "h-full rounded-full bg-danger" : "h-full rounded-full bg-accent"}
                  style={{ width: `${Math.round(diskUsedRatio * 100)}%` }}
                />
              </View>
            ) : null}
          </View>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={t("mobile.server.storage.total", { name: server.name })}
        footer={
          query.isError
            ? errorMessage(query.error, t("mobile.server.storage.loadFailed"))
            : freeBytes !== null
              ? t("mobile.server.storage.free", { size: format.fileSize(freeBytes) })
              : undefined
        }
      >
        {groups.length ? (
          <StorageRing
            segments={groups}
            selected={selected?.key ?? null}
            value={format.fileSize(selected?.bytes ?? total)}
            caption={selected?.label ?? t("mobile.server.storage.used")}
            label={`${t("mobile.server.storage.byType")}: ${groups.map((group) => `${group.label} ${format.fileSize(group.bytes)}`).join(", ")}`}
          />
        ) : null}
        {groups.map((group) => (
          <SettingsRow
            key={group.key}
            disclosure={false}
            checked={selected?.key === group.key}
            onPress={() => setSelectedGroup((current) => (current === group.key ? null : group.key))}
            leading={<View className="size-3 rounded-full" style={{ backgroundColor: group.color }} />}
            trailing={
              <Typography.Paragraph className="text-grouped-secondary">
                {`${format.fileSize(group.bytes)} · ${format.percent(sharePercent(group.bytes, total) / 100, { maximumFractionDigits: 1 })}`}
              </Typography.Paragraph>
            }
          >
            <Typography.Paragraph numberOfLines={1}>{group.label}</Typography.Paragraph>
          </SettingsRow>
        ))}
        {!groups.length ? (
          <SettingsRow>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.storage.empty")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>

      {/* Storage Hygiene section (fork-host-v1, admins/owners) */}
      {hygieneAvailable ? (
        <>
          <SettingsSection
            title={t("storageHygiene.plan.title")}
            footer={
              hygieneError ??
              t("storageHygiene.plan.description", {
                minutes: draftSettings?.recentMinutes ?? savedSettings?.recentMinutes ?? 30,
              })
            }
          >
            <SettingsRow
              disclosure={false}
              disabled={hygieneLoading || hygieneBusy}
              trailing={
                hygieneLoading || hygieneBusy ? (
                  <ActivityIndicator size="small" />
                ) : (
                  <Typography.Paragraph className="text-accent">
                    {t(report ? "storageHygiene.scanAgain" : "storageHygiene.scan")}
                  </Typography.Paragraph>
                )
              }
              onPress={() => {
                void haptics.impact("light");
                void loadHygieneState({ force: true });
              }}
            >
              <Typography.Paragraph>
                {hygieneState?.scan.running
                  ? hygieneState.scan.entries
                    ? t("storageHygiene.scanning", { count: hygieneState.scan.entries })
                    : t("storageHygiene.scanningStart")
                  : hygieneState?.cleanup.running
                    ? t("storageHygiene.cleaning")
                    : report
                      ? t("storageHygiene.scanned", {
                          time: format.date(new Date(report.scannedAt), {
                            dateStyle: "short",
                            timeStyle: "short",
                          }),
                          duration: t("workflow.node.runTime", {
                            seconds: Math.max(1, Math.round(report.durationMs / 1000)),
                          }),
                        })
                      : t("storageHygiene.empty")}
              </Typography.Paragraph>
            </SettingsRow>

            {classTotals ? (
              <>
                <SettingsRow trailing={<Size bytes={classTotals.regenerable} />}>
                  <Typography.Paragraph>{t("storageHygiene.class.regenerable")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow trailing={<Size bytes={classTotals.stale} />}>
                  <Typography.Paragraph>{t("storageHygiene.class.stale")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow trailing={<Size bytes={classTotals.evidence} />}>
                  <Typography.Paragraph>{t("storageHygiene.class.evidence")}</Typography.Paragraph>
                </SettingsRow>
                <SettingsRow trailing={<Size bytes={classTotals.real} />}>
                  <Typography.Paragraph>{t("storageHygiene.class.real")}</Typography.Paragraph>
                </SettingsRow>
              </>
            ) : null}

            {report?.truncated ? (
              <SettingsRow>
                <Typography.Paragraph className="text-warning-text">
                  {t("storageHygiene.truncated")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}

            {ruleBreakdowns.map((entry) => {
              const state = selectionState(entry.items, selectedIds);
              const expanded = expandedRules.has(entry.rule);
              const showAllItems = expandedRuleFull.has(entry.rule);
              const visibleItems = showAllItems ? entry.items : entry.items.slice(0, PLAN_ITEMS_PREVIEW);
              const remainingCount = entry.items.length - visibleItems.length;
              const Chevron = expanded ? ChevronDown : ChevronRight;
              const countSummary =
                entry.selectedCount === entry.count
                  ? t("storageHygiene.plan.items", { count: entry.count })
                  : `${entry.selectedCount}/${entry.count} · ${format.fileSize(entry.selectedBytes)}`;
              return (
                <View key={entry.rule}>
                  <SettingsRow
                    disclosure={false}
                    expanded={expanded}
                    leading={
                      <HygieneCheckbox
                        state={state}
                        disabled={hygieneApplying || hygieneBusy}
                        actionForeground={actionForeground}
                        label={t(HYGIENE_RULE_LABELS[entry.rule])}
                        onToggle={() => {
                          void haptics.selection();
                          updateSelectedIds((current) => toggleItemSelection(current, entry.items, state !== "all"));
                        }}
                      />
                    }
                    supportingText={countSummary}
                    trailing={
                      <View className="flex-row items-center gap-2">
                        <Size bytes={entry.bytes} />
                        <Chevron size={16} color={mutedColor} strokeWidth={1.8} />
                      </View>
                    }
                    onPress={() => {
                      void haptics.selection();
                      setExpandedRules((current) => {
                        const next = new Set(current);
                        if (next.has(entry.rule)) next.delete(entry.rule);
                        else next.add(entry.rule);
                        return next;
                      });
                    }}
                  >
                    <Typography.Paragraph numberOfLines={1}>{t(HYGIENE_RULE_LABELS[entry.rule])}</Typography.Paragraph>
                  </SettingsRow>
                  {expanded ? (
                    <View className="border-t border-grouped-border/60 bg-control/30 pl-6">
                      {visibleItems.map((item) => {
                        const area = areaById.get(item.areaId);
                        const itemChecked = selectedIds.has(item.id);
                        const pathLabel = area ? `${areaDisplayName(area)}/${item.path}` : item.path;
                        const detailParts = [
                          item.nestedIn ? t("storageHygiene.plan.nested") : null,
                          item.detail ?? null,
                        ].filter(Boolean);
                        return (
                          <SettingsRow
                            key={item.id}
                            disclosure={false}
                            disabled={hygieneApplying || hygieneBusy}
                            leading={
                              <HygieneCheckbox
                                state={itemChecked ? "all" : "none"}
                                disabled={hygieneApplying || hygieneBusy}
                                actionForeground={actionForeground}
                                label={pathLabel}
                                onToggle={() => {
                                  void haptics.selection();
                                  updateSelectedIds((current) => toggleItemSelection(current, [item], !itemChecked));
                                }}
                              />
                            }
                            supportingText={detailParts.length > 0 ? detailParts.join(" · ") : undefined}
                            trailing={<Size bytes={item.bytes} />}
                            onPress={() => {
                              void haptics.selection();
                              updateSelectedIds((current) => toggleItemSelection(current, [item], !itemChecked));
                            }}
                          >
                            <Typography.Paragraph type="body-sm" numberOfLines={2}>
                              {pathLabel}
                            </Typography.Paragraph>
                          </SettingsRow>
                        );
                      })}
                      {remainingCount > 0 ? (
                        <SettingsRow
                          disclosure={false}
                          onPress={() => {
                            void haptics.selection();
                            setExpandedRuleFull((current) => new Set(current).add(entry.rule));
                          }}
                        >
                          <Typography.Paragraph type="body-sm" className="text-accent">
                            {t("storageHygiene.plan.more", { count: remainingCount })}
                          </Typography.Paragraph>
                        </SettingsRow>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })}

            {report?.itemsTruncated ? (
              <SettingsRow>
                <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                  {t("storageHygiene.plan.truncated")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}

            {report && ruleBreakdowns.length > 0 ? (
              <SettingsRow disclosure={false}>
                <View className="flex-row flex-wrap items-center gap-3">
                  <Button
                    size="sm"
                    variant="danger"
                    isDisabled={selectedTotals.count === 0 || hygieneApplying || hygieneBusy}
                    onPress={confirmApplySelected}
                  >
                    <Button.Label>
                      {hygieneApplying || hygieneState?.cleanup.running
                        ? t("storageHygiene.cleanup.pending")
                        : t("storageHygiene.cleanup.button", { size: format.fileSize(selectedTotals.bytes) })}
                    </Button.Label>
                  </Button>
                  <Typography.Paragraph type="body-xs" className="text-grouped-secondary">
                    {t("storageHygiene.plan.items", { count: selectedTotals.count })}
                  </Typography.Paragraph>
                </View>
              </SettingsRow>
            ) : report && !hygieneBusy ? (
              <SettingsRow>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("storageHygiene.plan.empty")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>

          {report ? (
            <SettingsSection title={t("storageHygiene.areas.title")}>
              {report.areas.length === 0 ? (
                <SettingsRow>
                  <Typography.Paragraph className="text-grouped-secondary">
                    {t("storageHygiene.areas.empty")}
                  </Typography.Paragraph>
                </SettingsRow>
              ) : (
                [...report.areas]
                  .sort((left, right) => right.bytes - left.bytes)
                  .map((area) => {
                    const agent =
                      area.kind === "agent"
                        ? agents.find((item) => item.id === (area.agentId ?? area.name) && item.serverId === serverId)
                        : undefined;
                    const tags = [
                      area.kind === "agent" ? t("storageHygiene.areas.agent") : null,
                      !area.complete ? t("storageHygiene.areas.incomplete") : null,
                    ].filter(Boolean);
                    const breakdownText = formatBreakdownParts(area.breakdown);
                    const sub = [...tags, breakdownText].filter(Boolean).join(" · ");
                    const fillPct = Math.max(2, Math.round((area.bytes / largestAreaBytes) * 100));
                    return (
                      <SettingsRow
                        key={area.id}
                        leading={
                          area.kind === "agent" ? (
                            <BloubAvatar
                              agentId={area.agentId ?? area.name}
                              serverId={serverId}
                              hue={agent?.avatarHue ?? null}
                              seed={agent?.avatarSeed ?? area.name}
                              size={30}
                              animateIdle={false}
                            />
                          ) : (
                            <Folder size={20} color={mutedColor} strokeWidth={1.8} />
                          )
                        }
                        supportingText={sub || undefined}
                        trailing={<Size bytes={area.bytes} />}
                      >
                        <View className="gap-1.5">
                          <Typography.Paragraph numberOfLines={1}>{areaDisplayName(area)}</Typography.Paragraph>
                          <View className="h-1.5 overflow-hidden rounded-full bg-control">
                            <View className="h-full rounded-full bg-accent" style={{ width: `${fillPct}%` }} />
                          </View>
                        </View>
                      </SettingsRow>
                    );
                  })
              )}
            </SettingsSection>
          ) : null}

          {report && report.folders.length > 0 ? (
            <SettingsSection title={t("storageHygiene.folders.title")}>
              {report.folders.slice(0, LARGEST_FOLDERS_LIMIT).map((folder) => {
                const area = areaById.get(folder.areaId);
                const folderPath = area ? `${areaDisplayName(area)}/${folder.path}` : folder.path;
                const breakdownText = formatBreakdownParts(folder.breakdown);
                return (
                  <SettingsRow
                    key={`${folder.areaId}/${folder.path}`}
                    leading={<Folder size={18} color={mutedColor} strokeWidth={1.8} />}
                    supportingText={breakdownText || undefined}
                    trailing={<Size bytes={folder.bytes} />}
                  >
                    <Typography.Paragraph type="body-sm" numberOfLines={2}>
                      {folderPath}
                    </Typography.Paragraph>
                  </SettingsRow>
                );
              })}
            </SettingsSection>
          ) : null}

          {hygieneState?.lastCleanup ? (
            <SettingsSection title={t("storageHygiene.last.title")}>
              <SettingsRow
                supportingText={[
                  t("storageHygiene.last.deleted", { count: hygieneState.lastCleanup.deleted }),
                  hygieneState.lastCleanup.skippedCount > 0
                    ? t("storageHygiene.last.skipped", { count: hygieneState.lastCleanup.skippedCount })
                    : null,
                  hygieneState.lastCleanup.converted > 0
                    ? t("storageHygiene.last.converted", { count: hygieneState.lastCleanup.converted })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <Typography.Paragraph>
                  {t("storageHygiene.last.summary", {
                    size: format.fileSize(hygieneState.lastCleanup.freedBytes),
                    time: format.date(new Date(hygieneState.lastCleanup.finishedAt), {
                      dateStyle: "short",
                      timeStyle: "short",
                    }),
                  })}
                </Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}

          {draftSettings ? (
            <SettingsSection
              title={t("storageHygiene.settings.title")}
              footer={
                settingsError ??
                (settingsSavedNote ? t("storageHygiene.settings.saved") : t("storageHygiene.settings.description"))
              }
            >
              <SettingsRow disclosure={false} supportingText={t("storageHygiene.settings.autoPruneDescription")}>
                <SettingsSwitch
                  value={draftSettings.autoPrune}
                  disabled={savingSettings}
                  label={t("storageHygiene.settings.autoPrune")}
                  dark={dark}
                  onValueChange={(next) => {
                    void haptics.selection();
                    setSettingsSavedNote(false);
                    setDraftSettings((current) => (current ? { ...current, autoPrune: next } : current));
                  }}
                />
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftSettings.autoPruneDiskPercent}
                    options={[...new Set([...DISK_PERCENT_OPTIONS, draftSettings.autoPruneDiskPercent])]
                      .sort((a, b) => a - b)
                      .map((value) => ({
                        value,
                        label: t("storageHygiene.settings.percentValue", { value }),
                      }))}
                    enabled={!savingSettings && draftSettings.autoPrune}
                    dark={dark}
                    label={t("storageHygiene.settings.diskPercent")}
                    onChange={(value) => {
                      void haptics.selection();
                      setSettingsSavedNote(false);
                      setDraftSettings((current) =>
                        current ? { ...current, autoPruneDiskPercent: Number(value) } : current,
                      );
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("storageHygiene.settings.diskPercent")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftSettings.autoPruneIdleHours}
                    options={[...new Set([...IDLE_HOUR_OPTIONS, draftSettings.autoPruneIdleHours])]
                      .sort((a, b) => a - b)
                      .map((count) => ({
                        value: count,
                        label: t("storageHygiene.settings.hoursValue", { count }),
                      }))}
                    enabled={!savingSettings && draftSettings.autoPrune}
                    dark={dark}
                    label={t("storageHygiene.settings.idleHours")}
                    onChange={(value) => {
                      void haptics.selection();
                      setSettingsSavedNote(false);
                      setDraftSettings((current) =>
                        current ? { ...current, autoPruneIdleHours: Number(value) } : current,
                      );
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("storageHygiene.settings.idleHours")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftSettings.staleIdleHours}
                    options={[...new Set([...IDLE_HOUR_OPTIONS, draftSettings.staleIdleHours])]
                      .sort((a, b) => a - b)
                      .map((count) => ({
                        value: count,
                        label: t("storageHygiene.settings.hoursValue", { count }),
                      }))}
                    enabled={!savingSettings}
                    dark={dark}
                    label={t("storageHygiene.settings.staleHours")}
                    onChange={(value) => {
                      void haptics.selection();
                      setSettingsSavedNote(false);
                      setDraftSettings((current) =>
                        current ? { ...current, staleIdleHours: Number(value) } : current,
                      );
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("storageHygiene.settings.staleHours")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftSettings.recentMinutes}
                    options={[...new Set([...RECENT_MINUTE_OPTIONS, draftSettings.recentMinutes])]
                      .sort((a, b) => a - b)
                      .map((count) => ({
                        value: count,
                        label: t("storageHygiene.settings.minutesValue", { count }),
                      }))}
                    enabled={!savingSettings}
                    dark={dark}
                    label={t("storageHygiene.settings.recentMinutes")}
                    onChange={(value) => {
                      void haptics.selection();
                      setSettingsSavedNote(false);
                      setDraftSettings((current) => (current ? { ...current, recentMinutes: Number(value) } : current));
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("storageHygiene.settings.recentMinutes")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                supportingText={
                  hygieneState?.webpTool === null
                    ? t("storageHygiene.settings.evidenceConvertMissing")
                    : t("storageHygiene.settings.evidenceConvertDescription")
                }
              >
                <SettingsSwitch
                  value={draftSettings.evidenceConvert}
                  disabled={savingSettings}
                  label={t("storageHygiene.settings.evidenceConvert")}
                  dark={dark}
                  onValueChange={(next) => {
                    void haptics.selection();
                    setSettingsSavedNote(false);
                    setDraftSettings((current) => (current ? { ...current, evidenceConvert: next } : current));
                  }}
                />
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftSettings.evidenceConvertAfterDays}
                    options={[...new Set([...CONVERT_DAY_OPTIONS, draftSettings.evidenceConvertAfterDays])]
                      .sort((a, b) => a - b)
                      .map((count) => ({
                        value: count,
                        label: t("storageHygiene.settings.daysValue", { count }),
                      }))}
                    enabled={!savingSettings && draftSettings.evidenceConvert}
                    dark={dark}
                    label={t("storageHygiene.settings.convertDays")}
                    onChange={(value) => {
                      void haptics.selection();
                      setSettingsSavedNote(false);
                      setDraftSettings((current) =>
                        current ? { ...current, evidenceConvertAfterDays: Number(value) } : current,
                      );
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("storageHygiene.settings.convertDays")}</Typography.Paragraph>
              </SettingsRow>
              <SettingsRow disclosure={false} supportingText={t("storageHygiene.settings.evidenceDeleteDescription")}>
                <SettingsSwitch
                  value={draftSettings.evidenceDelete}
                  disabled={savingSettings}
                  label={t("storageHygiene.settings.evidenceDelete")}
                  dark={dark}
                  onValueChange={(next) => {
                    void haptics.selection();
                    setSettingsSavedNote(false);
                    setDraftSettings((current) => (current ? { ...current, evidenceDelete: next } : current));
                  }}
                />
              </SettingsRow>
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker
                    value={draftSettings.evidenceDeleteAfterDays}
                    options={[...new Set([...DELETE_DAY_OPTIONS, draftSettings.evidenceDeleteAfterDays])]
                      .sort((a, b) => a - b)
                      .map((count) => ({
                        value: count,
                        label: t("storageHygiene.settings.daysValue", { count }),
                      }))}
                    enabled={!savingSettings && draftSettings.evidenceDelete}
                    dark={dark}
                    label={t("storageHygiene.settings.deleteDays")}
                    onChange={(value) => {
                      void haptics.selection();
                      setSettingsSavedNote(false);
                      setDraftSettings((current) =>
                        current ? { ...current, evidenceDeleteAfterDays: Number(value) } : current,
                      );
                    }}
                  />
                }
              >
                <Typography.Paragraph>{t("storageHygiene.settings.deleteDays")}</Typography.Paragraph>
              </SettingsRow>
              {settingsDirty ? (
                <SettingsRow disclosure={false}>
                  <View className="flex-row items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      isDisabled={savingSettings}
                      onPress={() => void saveHygieneSettings()}
                    >
                      <Button.Label>
                        {t(savingSettings ? "common.saving" : "storageHygiene.settings.save")}
                      </Button.Label>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={savingSettings}
                      onPress={() => {
                        void haptics.selection();
                        setDraftSettings(savedSettings);
                      }}
                    >
                      <Button.Label>{t("storageHygiene.settings.reset")}</Button.Label>
                    </Button>
                  </View>
                </SettingsRow>
              ) : null}
            </SettingsSection>
          ) : null}
        </>
      ) : null}

      {agentRows.length ? (
        <SettingsSection title={t("mobile.server.storage.agents")}>
          {agentRows.map((row) => {
            const agent = agents.find((item) => item.id === row.agentId && item.serverId === serverId);
            return (
              <SettingsRow
                key={row.agentId}
                leading={
                  <BloubAvatar
                    agentId={row.agentId}
                    serverId={serverId}
                    hue={agent?.avatarHue ?? null}
                    seed={agent?.avatarSeed ?? row.agentId}
                    size={36}
                    animateIdle={false}
                  />
                }
                supportingText={`${t("mobile.agent.files.fileCount", { count: row.fileCount })} · ${t("mobile.server.storage.chatCount", { count: row.conversationCount })}`}
                trailing={<Size bytes={row.bytes} />}
              >
                <Typography.Paragraph numberOfLines={1}>{agentName(row.agentId)}</Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}
      {chats.length ? (
        <SettingsSection title={t("mobile.server.storage.largestChats")}>
          {chats.map((chat) => (
            <SettingsRow
              key={chat.id}
              supportingText={`${agentName(chat.agentId)} · ${t("mobile.agent.files.fileCount", { count: chat.fileCount })} · ${t("mobile.agent.files.messageCount", { count: chat.messageCount })}`}
              trailing={<Size bytes={chat.bytes} />}
            >
              <Typography.Paragraph numberOfLines={1}>{chat.title}</Typography.Paragraph>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
      {usage.files.length ? (
        <SettingsSection title={t("mobile.agent.files.files")}>
          <SettingsRow
            supportingText={t("mobile.agent.files.fileCount", { count: usage.files.length })}
            trailing={<TrailingValue value={format.fileSize(filesBytes)} />}
            onPress={() => router.push({ pathname: "/server-settings/storage-files", params: { serverId } })}
          >
            <Typography.Paragraph>{t("mobile.server.storage.allFiles")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {removable.length ? (
        <SettingsSection
          title={t("mobile.server.storage.cleanUp")}
          footer={t("mobile.server.storage.canBeCleared", { size: format.fileSize(removableBytes) })}
        >
          {removable.map((entry) => (
            <SettingsRow
              key={entry.category}
              disclosure={false}
              disabled={busy || clearing !== null}
              supportingText={format.fileSize(entry.bytes)}
              trailing={
                <Typography.Paragraph className="text-accent">
                  {t(clearing === entry.category ? "mobile.server.storage.clearing" : "mobile.server.storage.clear")}
                </Typography.Paragraph>
              }
              accessibilityLabel={t("mobile.server.storage.clearCategory", {
                category: t(CLEARABLE_LABELS[entry.category]),
              })}
              onPress={() => confirmClear(entry.category)}
            >
              <Typography.Paragraph>{t(CLEARABLE_LABELS[entry.category])}</Typography.Paragraph>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
      {usage.truncated ? <SettingsNote>{t("mobile.agent.files.truncated")}</SettingsNote> : null}
    </SettingsContent>
  );
}

function HygieneCheckbox({
  state,
  disabled,
  actionForeground,
  label,
  onToggle,
}: {
  state: "all" | "some" | "none";
  disabled: boolean;
  actionForeground: string;
  label: string;
  onToggle: () => void;
}) {
  const checked = state !== "none";
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: state === "some" ? "mixed" : checked, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={8}
      className={`size-5 items-center justify-center rounded-md border ${
        checked ? "border-action bg-action" : "border-grouped-border bg-background"
      }`}
      style={{ opacity: disabled ? 0.45 : 1 }}
      onPress={onToggle}
    >
      {state === "all" ? (
        <Check size={13} color={actionForeground} strokeWidth={2.5} />
      ) : state === "some" ? (
        <Minus size={13} color={actionForeground} strokeWidth={2.5} />
      ) : null}
    </Pressable>
  );
}

function useStorageGroupColors(): Record<StorageGroup, string> {
  return {
    workspaces: String(useCSSVariable("--openbot-chart-storage-workspaces")),
    files: String(useCSSVariable("--openbot-chart-storage-files")),
    chats: String(useCSSVariable("--openbot-chart-storage-chats")),
    downloads: String(useCSSVariable("--openbot-chart-storage-downloads")),
    runtimes: String(useCSSVariable("--openbot-chart-storage-runtimes")),
    app: String(useCSSVariable("--openbot-chart-storage-app")),
  };
}

/** The share of the total as a percent, as on desktop: a share above 0 never rounds to 0. */
function sharePercent(bytes: number, total: number): number {
  if (total <= 0 || bytes <= 0) return 0;
  const percent = (bytes / total) * 100;
  return percent < 1 ? Math.max(0.1, Math.round(percent * 10) / 10) : Math.round(percent);
}

/** "Measure again" in the header: the native toolbar on iOS. The host caches a scan; this one is new. */
function MeasureAction({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
  const { t } = useText();
  const label = t(disabled ? "mobile.server.storage.measuring" : "mobile.server.storage.measureAgain");
  const press = () => {
    void haptics.impact("light");
    onPress();
  };
  if (isAndroid)
    return (
      <AndroidHeaderButton
        placement="right"
        icon={RotateCw}
        accessibilityLabel={label}
        disabled={disabled}
        onPress={press}
      />
    );
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button
        icon={isIOS ? "arrow.clockwise" : undefined}
        accessibilityLabel={label}
        disabled={disabled}
        onPress={press}
      >
        {isIOS ? undefined : label}
      </Stack.Toolbar.Button>
    </Stack.Toolbar>
  );
}

/** Server sheet > Storage > All files: every file sent in a chat or made by an agent on the host. */
export function ServerStorageFilesScreen() {
  const { t, errorMessage } = useText();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { servers } = useMobileWorkspace();
  const server = servers.find((item) => item.id === serverId);
  const { query, rescan } = useServerStorage(serverId);
  const files = query.data?.files ?? [];
  if (!server)
    return (
      <SettingsContent>
        <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  return (
    <SettingsContent>
      <SettingsSection
        footer={
          query.isError && !query.data ? errorMessage(query.error, t("mobile.server.storage.loadFailed")) : undefined
        }
      >
        {files.map((file) => (
          <StoredFile
            key={file.id}
            serverId={serverId}
            file={file}
            canDelete={canAdministerServer(server.role) && file.deletable}
            onChanged={() => void rescan().catch(() => undefined)}
          />
        ))}
        {query.isError && !query.data ? (
          <SettingsRow
            disclosure={false}
            disabled={query.isFetching}
            onPress={() => void rescan().catch(() => undefined)}
          >
            <Typography.Paragraph className="text-accent">{t("mobile.server.storage.retry")}</Typography.Paragraph>
          </SettingsRow>
        ) : !files.length ? (
          <SettingsRow>
            <Typography.Paragraph className="text-grouped-secondary">
              {t(query.isSuccess ? "mobile.server.storage.noFiles" : "mobile.server.storage.measuring")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {query.data?.truncated ? <SettingsNote>{t("mobile.agent.files.truncated")}</SettingsNote> : null}
    </SettingsContent>
  );
}
