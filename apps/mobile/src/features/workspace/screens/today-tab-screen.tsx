import { attachmentMimeTypeForName } from "@openbot/contracts/attachment-files";
import {
  type AttachmentSummary,
  canAdministerServer,
  type InsightGoalPace,
  insightGoalPace,
  type WorkspaceArtifactFile,
  type WorkspaceArtifactRecord,
  type WorkspaceFleet,
  type WorkspaceFleetAgent,
  type WorkspaceInsight,
} from "@openbot/contracts/ipc";
import { MOBILE_ATTACHMENT_BYTES } from "@openbot/team-client/remote-peer";
import { goalGap, greetingKey } from "@openbot/team-client/today-helpers";
import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import { useIsFocused } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CheckCircle2 from "lucide-react-native/icons/circle-check";
import Coins from "lucide-react-native/icons/coins";
import Hand from "lucide-react-native/icons/hand";
import LayoutDashboard from "lucide-react-native/icons/layout-dashboard";
import Square from "lucide-react-native/icons/square";
import Sunrise from "lucide-react-native/icons/sunrise";
import Target from "lucide-react-native/icons/target";
import WifiOff from "lucide-react-native/icons/wifi-off";
import X from "lucide-react-native/icons/x";
import Zap from "lucide-react-native/icons/zap";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, RefreshControl, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, withUniwind } from "uniwind";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { useChannelList } from "@/features/channels/components/use-channels";
import { useAttachmentFile } from "@/features/chat/components/attachment-preview";
import { isViewableImage } from "@/features/chat/components/chat-image-viewer";
import { ImageViewer, type ImageViewerPage } from "@/features/chat/components/image-viewer";
import { mediaFile, writeMediaFileAsync } from "@/features/chat/components/use-media-file";
import {
  attachmentCodeLanguage,
  attachmentPreviewKind,
  PREVIEW_TEXT_LIMIT,
} from "@/features/chat/model/attachment-file-preview";
import { type CodePreviewEntry, storeCodePreview } from "@/features/chat/model/code-preview-store";
import { useDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { FocusMenu } from "@/features/owner-away/components/focus-menu";
import { WhenBackSection } from "@/features/owner-away/components/when-back-section";
import { useOwnerAway } from "@/features/owner-away/model/use-owner-away";
import { SpaceHeaderBar } from "@/features/spaces/components/space-header-bar";
import { agentSpaceFromSnapshot, createSpaceMembership } from "@/features/spaces/model/space-filter";
import { TodayDecisionCard } from "@/features/today/components/today-decision-card";
import { TicketChip } from "@/features/workspace/components/ticket-chip";
import { useAgentActivity } from "@/features/workspace/components/use-agent-activity";
import { selectLiveState } from "@/features/workspace/components/use-live-workspace";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useIsServerLive,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { registerWorkspaceCacheCleanup } from "@/features/workspace/model/live-workspace-store";
import { serverStatusLabel, showsOnline } from "@/features/workspace/model/server-status";
import { openAgentChat, openBusinessScreen, openChannelChat, pushGuarded } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { POLL_INTERVALS_MS, useForegroundPoll } from "@/shared/lib/use-foreground-poll";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);

function artifactFileAttachment(file: WorkspaceArtifactFile): AttachmentSummary {
  const rawMime = file.mimeType.trim();
  const inferredMime =
    !rawMime || rawMime === "application/octet-stream"
      ? /\.html?$/iu.test(file.name)
        ? "text/html"
        : attachmentMimeTypeForName(file.name)
      : rawMime;
  const mimeType = inferredMime || "application/octet-stream";
  const isImage = mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
  const previewKind = isImage
    ? "image"
    : mimeType === "application/pdf"
      ? "pdf"
      : mimeType.startsWith("text/") ||
          mimeType === "application/json" ||
          mimeType === "message/rfc822" ||
          /\.(md|markdown)$/iu.test(file.name)
        ? "text"
        : "none";
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    kind: isImage ? "image" : "file",
    mimeType,
    previewKind,
    previewUrl: null,
  };
}

interface CachedEntry<T> {
  data: T;
  fetchedAt: number;
}

interface TodayServerCache {
  fleet: CachedEntry<WorkspaceFleet> | null;
  insight: CachedEntry<WorkspaceInsight> | null;
  artifacts: CachedEntry<WorkspaceArtifactRecord[]> | null;
}

const EMPTY_TODAY_CACHE: TodayServerCache = { fleet: null, insight: null, artifacts: null };
const EMPTY_ARTIFACTS: WorkspaceArtifactRecord[] = [];
const MAX_TODAY_CACHE_SERVERS = 16;
const TODAY_WORKING_LIMIT = 20;

const todayCacheByServer = new Map<string, TodayServerCache>();
const todayCacheListeners = new Set<() => void>();
const insightInFlightByServer = new Map<string, Promise<WorkspaceInsight>>();

function subscribeTodayCache(listener: () => void): () => void {
  todayCacheListeners.add(listener);
  return () => {
    todayCacheListeners.delete(listener);
  };
}

function getTodayServerCache(serverId: string): TodayServerCache {
  return todayCacheByServer.get(serverId) ?? EMPTY_TODAY_CACHE;
}

function setTodayServerCache(serverId: string, patch: Partial<TodayServerCache>): void {
  const existing = todayCacheByServer.get(serverId) ?? EMPTY_TODAY_CACHE;
  const next: TodayServerCache = { ...existing, ...patch };
  if (todayCacheByServer.has(serverId)) todayCacheByServer.delete(serverId);
  todayCacheByServer.set(serverId, next);
  while (todayCacheByServer.size > MAX_TODAY_CACHE_SERVERS) {
    const oldest = todayCacheByServer.keys().next().value;
    if (oldest === undefined) break;
    todayCacheByServer.delete(oldest);
  }
  for (const listener of todayCacheListeners) listener();
}

const minuteClockListeners = new Set<() => void>();
let minuteClockNow = Date.now();
let minuteClockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeMinuteClock(listener: () => void): () => void {
  minuteClockListeners.add(listener);
  if (minuteClockTimer === null) {
    minuteClockNow = Date.now();
    minuteClockTimer = setInterval(() => {
      minuteClockNow = Date.now();
      for (const cb of minuteClockListeners) cb();
    }, 60_000);
  }
  return () => {
    minuteClockListeners.delete(listener);
    if (minuteClockListeners.size === 0 && minuteClockTimer !== null) {
      clearInterval(minuteClockTimer);
      minuteClockTimer = null;
    }
  };
}

function subscribeNever(): () => void {
  return () => undefined;
}

function getMinuteClockSnapshot(): number {
  return minuteClockNow;
}

function useMinuteClock(active: boolean): number {
  return useSyncExternalStore(active ? subscribeMinuteClock : subscribeNever, getMinuteClockSnapshot);
}

registerWorkspaceCacheCleanup({
  onEvictServers: (serverIds) => {
    let changed = false;
    for (const serverId of serverIds) {
      if (todayCacheByServer.delete(serverId)) changed = true;
    }
    if (changed) {
      for (const listener of todayCacheListeners) listener();
    }
  },
  onReset: () => {
    if (todayCacheByServer.size === 0) return;
    todayCacheByServer.clear();
    for (const listener of todayCacheListeners) listener();
  },
});

const PACE_KEY: Record<
  InsightGoalPace,
  "insight.pace.done" | "insight.pace.ahead" | "insight.pace.onTrack" | "insight.pace.behind" | "insight.pace.unknown"
> = {
  done: "insight.pace.done",
  ahead: "insight.pace.ahead",
  "on-track": "insight.pace.onTrack",
  behind: "insight.pace.behind",
  unknown: "insight.pace.unknown",
};

function isExpectedUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/403" || reference === "http/404";
}

function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function firstNameOf(name: string | null | undefined, email: string | null | undefined): string {
  const trimmed = name?.trim();
  if (trimmed) return trimmed.split(/\s+/u)[0] ?? trimmed;
  const local = email?.split("@")[0]?.trim();
  return local || "";
}

function formatElapsedMs(ms: number, t: ReturnType<typeof useText>["t"]): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1_000));
  if (totalSeconds < 60) return t("workspace.duration.seconds", { seconds: totalSeconds });
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return t("workspace.duration.minutes", { minutes, seconds: totalSeconds % 60 });
  return t("workspace.duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/**
 * Today tab: owner's daily home combining dynamic greeting, focus/quiet-hours menu, "When you're
 * back" held items, unified "Waiting on you" decision queue, "Working now" fleet rows with Motion
 * ticket chips and Stop, Briefing (spend, goals, latest briefing), and recent Shipped artifacts.
 */
export function TodayTabScreen() {
  const { t, format, sourceText } = useText();
  const insets = useSafeAreaInsets();
  const { session } = useMobileSession();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const hasSelectedServer = useMobileWorkspaceSelector((current) => current.servers.length > 0);
  const serverDirectoryState = useMobileWorkspaceSelector((current) => current.serverDirectoryState);
  const serverDirectoryError = useMobileWorkspaceSelector((current) => current.serverDirectoryError);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const liveState = useMobileWorkspaceSelector(selectLiveState);
  const spaces = useServerSpaces(activeServer.id);
  const channels = useChannelList(activeServer.id);
  const [foreground, muted, warning] = useThemeColor(["foreground", "muted", "warning"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const warningColor = String(warning);
  const successColor = String(useCSSVariable("--openbot-success-text"));

  const serverId = activeServer.id;
  const online = showsOnline(activeServer);
  const live = useIsServerLive(serverId);
  const directoryError = serverDirectoryState === "error" && !hasSelectedServer;
  const forkHost = useIsForkHost(serverId);
  const isAdmin = canAdministerServer(activeServer.role);
  const isFocused = useIsFocused();
  const appForeground = useAppForeground();
  const activeServerIdRef = useRef(serverId);
  activeServerIdRef.current = serverId;
  const clockActive = isFocused && appForeground;

  // `(tabs)/_layout.tsx` owns the single foreground pollers for owner-away and decision queue.
  const ownerAway = useOwnerAway(serverId, { poll: false });
  const queue = useDecisionQueue(serverId, { poll: false });

  const getCacheSnapshot = useCallback(() => getTodayServerCache(serverId), [serverId]);
  const serverCache = useSyncExternalStore(subscribeTodayCache, getCacheSnapshot);

  const [unsupported, setUnsupported] = useState<{
    serverId: string;
    fleet: boolean;
    insight: boolean;
    artifacts: boolean;
  }>({ serverId, fleet: false, insight: false, artifacts: false });
  const [fleetError, setFleetError] = useState<{ serverId: string; failed: boolean }>({ serverId, failed: false });
  const [artifactsError, setArtifactsError] = useState<{ serverId: string; failed: boolean }>({
    serverId,
    failed: false,
  });

  const fleetUnsupported = unsupported.serverId === serverId && unsupported.fleet;
  const insightUnsupported = unsupported.serverId === serverId && unsupported.insight;
  const artifactsUnsupported = unsupported.serverId === serverId && unsupported.artifacts;
  const fleetFailed = fleetError.serverId === serverId && fleetError.failed;
  const artifactsFailed = artifactsError.serverId === serverId && artifactsError.failed;

  const fleet = serverCache.fleet?.data ?? null;
  const insight = serverCache.insight?.data ?? null;
  const artifacts = serverCache.artifacts?.data ?? EMPTY_ARTIFACTS;
  const [refreshing, setRefreshing] = useState(false);
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [openingArtifactId, setOpeningArtifactId] = useState<string | null>(null);
  const [viewingImage, setViewingImage] = useState<ImageViewerPage | null>(null);
  const openingArtifactRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    void serverId;
    setViewingImage(null);
  }, [serverId]);

  const pollFleet = useCallback(async () => {
    try {
      const next = await actions.channelsApi(serverId).workspaceFleet({ timeZone: deviceTimeZone() });
      setTodayServerCache(serverId, { fleet: { data: next, fetchedAt: Date.now() } });
      if (activeServerIdRef.current !== serverId) return;
      setFleetError((current) =>
        current.serverId === serverId && !current.failed ? current : { serverId, failed: false },
      );
    } catch (error: unknown) {
      if (isExpectedUnsupportedError(error)) {
        setTodayServerCache(serverId, { fleet: null });
        if (activeServerIdRef.current !== serverId) return;
        setUnsupported((current) =>
          current.serverId === serverId
            ? { ...current, fleet: true }
            : { serverId, fleet: true, insight: false, artifacts: false },
        );
        setFleetError({ serverId, failed: false });
        return;
      }
      if (activeServerIdRef.current === serverId) {
        setFleetError({ serverId, failed: true });
      }
      throw error;
    }
  }, [actions, serverId]);

  const fetchBriefing = useCallback(
    async (force = false) => {
      if (!force) {
        const cached = getTodayServerCache(serverId).insight;
        if (cached && Date.now() - cached.fetchedAt < POLL_INTERVALS_MS.insight) {
          return;
        }
      }
      try {
        let pending = insightInFlightByServer.get(serverId);
        if (!pending) {
          pending = actions
            .channelsApi(serverId)
            .workspaceInsight({
              days: 7,
              timeZone: deviceTimeZone(),
            })
            .finally(() => {
              if (insightInFlightByServer.get(serverId) === pending) {
                insightInFlightByServer.delete(serverId);
              }
            });
          insightInFlightByServer.set(serverId, pending);
        }
        const report = await pending;
        setTodayServerCache(serverId, { insight: { data: report, fetchedAt: Date.now() } });
      } catch (error: unknown) {
        if (isExpectedUnsupportedError(error)) {
          setTodayServerCache(serverId, { insight: null });
          if (activeServerIdRef.current !== serverId) return;
          setUnsupported((current) =>
            current.serverId === serverId
              ? { ...current, insight: true }
              : { serverId, fleet: false, insight: true, artifacts: false },
          );
          return;
        }
        throw error;
      }
    },
    [actions, serverId],
  );

  const pollBriefing = useCallback(() => fetchBriefing(false), [fetchBriefing]);

  const pollArtifacts = useCallback(async () => {
    try {
      const next = await actions.channelsApi(serverId).workspaceArtifacts({ limit: 20 });
      setTodayServerCache(serverId, { artifacts: { data: next.artifacts, fetchedAt: Date.now() } });
      if (activeServerIdRef.current !== serverId) return;
      setArtifactsError((current) =>
        current.serverId === serverId && !current.failed ? current : { serverId, failed: false },
      );
    } catch (error: unknown) {
      if (isExpectedUnsupportedError(error)) {
        setTodayServerCache(serverId, { artifacts: null });
        if (activeServerIdRef.current !== serverId) return;
        setUnsupported((current) =>
          current.serverId === serverId
            ? { ...current, artifacts: true }
            : { serverId, fleet: false, insight: false, artifacts: true },
        );
        setArtifactsError({ serverId, failed: false });
        return;
      }
      if (activeServerIdRef.current === serverId) {
        setArtifactsError({ serverId, failed: true });
      }
      throw error;
    }
  }, [actions, serverId]);

  const fleetPoller = useForegroundPoll({
    enabled: live && forkHost && !fleetUnsupported,
    intervalMs: POLL_INTERVALS_MS.loops,
    run: pollFleet,
    tag: "today-fleet",
    key: serverId,
    requireFocus: true,
  });
  useForegroundPoll({
    enabled: live && forkHost && isAdmin && !insightUnsupported,
    intervalMs: POLL_INTERVALS_MS.insight,
    run: pollBriefing,
    tag: "today-insight",
    key: serverId,
    requireFocus: true,
  });
  const artifactsPoller = useForegroundPoll({
    enabled: live && forkHost && !artifactsUnsupported,
    intervalMs: POLL_INTERVALS_MS.insight,
    run: pollArtifacts,
    tag: "today-artifacts",
    key: serverId,
    requireFocus: true,
  });

  const retryConnection = useCallback(() => {
    void haptics.impact("soft");
    if (hasSelectedServer) {
      return actions.refreshServer(serverId).catch(() => undefined);
    }
    return actions.refreshServers().catch(() => undefined);
  }, [actions, hasSelectedServer, serverId]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (!online) {
        await (hasSelectedServer ? actions.refreshServer(serverId) : actions.refreshServers()).catch(() => undefined);
        return;
      }
      await Promise.allSettled([
        queue.refresh(),
        ownerAway.refresh(),
        ...(forkHost && !fleetUnsupported ? [fleetPoller.trigger()] : []),
        ...(forkHost && !artifactsUnsupported ? [artifactsPoller.trigger()] : []),
        ...(forkHost && isAdmin && !insightUnsupported ? [fetchBriefing(true)] : []),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [
    actions,
    artifactsPoller,
    artifactsUnsupported,
    fetchBriefing,
    fleetPoller,
    fleetUnsupported,
    forkHost,
    hasSelectedServer,
    insightUnsupported,
    isAdmin,
    online,
    ownerAway,
    queue,
    serverId,
  ]);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const channelsById = useMemo(() => new Map(channels.map((channel) => [channel.id, channel.name])), [channels]);
  const spaceNamesById = useMemo(
    () => new Map(spaces.data.spaces.map((space) => [space.id, space.name])),
    [spaces.data.spaces],
  );
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const workingAgents = useMemo(() => {
    if (!fleet) return [];
    return fleet.agents
      .filter((entry) => entry.status.kind === "working")
      .sort((left, right) => {
        const leftHere = membership.agentInCurrent(left.agentId) ? 0 : 1;
        const rightHere = membership.agentInCurrent(right.agentId) ? 0 : 1;
        return leftHere - rightHere;
      });
  }, [fleet, membership]);

  const todayCostUsd = useMemo(() => {
    if (!fleet) return undefined;
    let total = 0;
    let hasAny = false;
    for (const entry of fleet.agents) {
      if (!membership.agentInCurrent(entry.agentId)) continue;
      if (typeof entry.todayCostUsd === "number") {
        total += entry.todayCostUsd;
        hasAny = true;
      }
    }
    return hasAny ? total : undefined;
  }, [fleet, membership]);

  const spaceGoals = useMemo(() => {
    if (!insight) return [];
    const list = spaces.available
      ? insight.goals.filter((goal) => goal.spaceId === spaces.currentSpaceId)
      : insight.goals;
    return list.slice(0, 4);
  }, [insight, spaces.available, spaces.currentSpaceId]);

  const shippedItems = useMemo(() => {
    return artifacts
      .filter((artifact) => {
        if (artifact.channelId) return membership.channelInCurrent(artifact.channelId);
        if (artifact.agentId) return membership.agentInCurrent(artifact.agentId);
        return true;
      })
      .slice(0, 4);
  }, [artifacts, membership]);

  const visibleWorkingAgents = useMemo(() => workingAgents.slice(0, TODAY_WORKING_LIMIT), [workingAgents]);

  const openWorker = useCallback(
    (entry: WorkspaceFleetAgent) => {
      void haptics.impact("soft");
      if (entry.status.kind === "working" && entry.status.channelId) {
        actions.spacesStore.followConversation(serverId, { channelId: entry.status.channelId });
        openChannelChat(entry.status.channelId, serverId);
      } else {
        actions.spacesStore.followConversation(serverId, { agentId: entry.agentId });
        openAgentChat(entry.agentId);
      }
    },
    [actions, serverId],
  );

  const stopWorker = useCallback(
    async (entry: WorkspaceFleetAgent) => {
      if (entry.status.kind !== "working") return;
      const { channelId, taskId } = entry.status;
      const liveTurnId = liveState.get().activityByServer[serverId]?.[entry.agentId]?.turnId ?? null;
      if (!(channelId && taskId) && !liveTurnId) return;

      void haptics.impact("medium");
      setStoppingIds((current) => new Set([...current, entry.agentId]));
      try {
        if (channelId && taskId) {
          await actions.channelStore.command(serverId, {
            type: "stop",
            operationId: Crypto.randomUUID(),
            channelId,
            taskId,
            recipientAgentId: entry.agentId,
          });
        } else if (liveTurnId) {
          await actions.interruptTurn(entry.agentId, liveTurnId, serverId);
        }
        void haptics.notification("success");
        void fleetPoller.trigger();
      } catch {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workspace.typing.stop"), text.t("mobile.chat.composer.stopFailed"));
      } finally {
        setStoppingIds((current) => {
          const next = new Set(current);
          next.delete(entry.agentId);
          return next;
        });
      }
    },
    [actions, fleetPoller, liveState, serverId],
  );

  const openArtifact = useCallback(
    async (artifact: WorkspaceArtifactRecord) => {
      void haptics.impact("soft");
      if (artifact.file) {
        const attachment = artifactFileAttachment(artifact.file);
        if (isViewableImage(attachment)) {
          setViewingImage({ key: attachment.id, attachment, origin: null, originRadius: 0 });
          return;
        }
        const previewKind = attachment.size > MOBILE_ATTACHMENT_BYTES ? null : attachmentPreviewKind(attachment);
        if (previewKind) {
          if (openingArtifactRef.current) return;
          openingArtifactRef.current = true;
          setOpeningArtifactId(artifact.id);
          try {
            const existing = mediaFile(serverId, attachment);
            const uri =
              existing.exists && existing.size === attachment.size
                ? existing.uri
                : await actions
                    .downloadAttachment(serverId, attachment.id)
                    .then((downloaded) => writeMediaFileAsync(serverId, attachment, downloaded.base64));
            const entry: CodePreviewEntry = {
              kind: previewKind,
              source: "",
              file: { uri, name: attachment.name, mimeType: attachment.mimeType },
            };
            if (previewKind === "html") {
              entry.source = await new File(uri).text();
              entry.language = "html";
            } else if (previewKind === "markdown" || previewKind === "text") {
              const text = await new File(uri).text();
              entry.source = text.slice(0, PREVIEW_TEXT_LIMIT);
              entry.truncated = text.length > PREVIEW_TEXT_LIMIT;
              entry.language = previewKind === "markdown" ? "markdown" : attachmentCodeLanguage(attachment.name);
            }
            if (!mountedRef.current || activeServerIdRef.current !== serverId) return;
            const previewId = storeCodePreview(entry);
            pushGuarded({ pathname: "/code-preview/[previewId]", params: { previewId } });
          } catch (error) {
            if (!mountedRef.current || activeServerIdRef.current !== serverId) return;
            void haptics.notification("error");
            showFailureAlert(
              error,
              "turn",
              t("mobile.chat.attachment.openFailed"),
              error instanceof Error ? sourceText(error.message) : t("mobile.chat.tryAgain"),
            );
          } finally {
            openingArtifactRef.current = false;
            setOpeningArtifactId((current) => (current === artifact.id ? null : current));
          }
          return;
        }
        openBusinessScreen({ pathname: "/business/artifacts", params: { serverId, artifactId: artifact.id } });
        return;
      }
      if (artifact.url) {
        void Linking.openURL(artifact.url).catch(() => {
          const text = currentText();
          Alert.alert(text.t("mobile.chat.markdown.linkFailedTitle"), text.t("mobile.chat.markdown.linkFailedMessage"));
        });
        return;
      }
      if (artifact.channelId) {
        actions.spacesStore.followConversation(serverId, { channelId: artifact.channelId });
        openChannelChat(artifact.channelId, serverId);
        return;
      }
      if (artifact.agentId) {
        actions.spacesStore.followConversation(serverId, { agentId: artifact.agentId });
        openAgentChat(artifact.agentId);
      }
    },
    [actions, serverId, sourceText, t],
  );

  const firstName = firstNameOf(session?.user.name, session?.user.email);

  const weekUsd = insight?.costs.weekUsd;
  const previousWeekUsd = insight?.costs.previousWeekUsd;
  const weekDelta =
    weekUsd !== undefined && previousWeekUsd !== undefined && previousWeekUsd > 0
      ? Math.round(((weekUsd - previousWeekUsd) / previousWeekUsd) * 100)
      : null;

  // A count of 0 or $0.00 is a fact only once the host has answered; until then show quiet skeletons
  // while connecting, or a calm offline state when the server is disconnected.
  const disconnected = (!online && !activeServer.initialConnectionPending) || directoryError;
  const waitingPending = !disconnected && (!live || (forkHost && !queue.answered));
  const workingPending = !disconnected && !fleetFailed && (!live || (forkHost && !fleetUnsupported && fleet === null));
  const costPending = !disconnected && !fleetFailed && (!live || (forkHost && !fleetUnsupported && fleet === null));
  const waitingUnknown = (waitingPending || disconnected) && queue.here.length === 0;
  const workingUnknown = (workingPending || disconnected || fleetFailed) && workingAgents.length === 0;
  const showSpendCard = (forkHost && !fleetUnsupported) || todayCostUsd !== undefined || weekUsd !== undefined;

  const briefingSentAt = insight?.briefing.lastSentAt ? Date.parse(insight.briefing.lastSentAt) : Number.NaN;
  const canConfigureBriefing = forkHost && isAdmin && !insightUnsupported;
  const hasBriefingContent = showSpendCard || spaceGoals.length > 0 || Boolean(insight?.briefing.lastText);
  const showBriefingSection = hasBriefingContent || canConfigureBriefing;

  const openBriefingSettings = () => {
    void haptics.impact("soft");
    openBusinessScreen({ pathname: "/business/money", params: { serverId, tab: "briefing" } });
  };

  return (
    <View className="flex-1 bg-background">
      <SpaceHeaderBar trailing={<FocusMenu serverId={serverId} ownerAway={ownerAway} />} />

      <StyledKeyboardAwareScrollView
        className="flex-1"
        bottomOffset={16}
        disableScrollOnKeyboardHide
        mode="insets"
        automaticallyAdjustKeyboardInsets={false}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        <View className="gap-5 px-4 pt-4">
          {/* Dynamic greeting and date */}
          <TodayGreetingHeader firstName={firstName} active={clockActive} />

          {/* Persistent offline banner when cached content would otherwise hide the empty offline card */}
          {disconnected && (queue.here.length > 0 || workingAgents.length > 0) ? (
            <View
              className="flex-row items-center gap-3 rounded-grouped bg-grouped px-3.5 py-3"
              style={{ borderCurve: "continuous" }}
            >
              <WifiOff size={18} color={mutedColor} strokeWidth={1.8} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.small}>
                  {directoryError ? t("mobile.workspace.status.offline") : serverStatusLabel(activeServer, t)}
                </Typography.Paragraph>
                <Typography.Paragraph numberOfLines={2} className="text-text-secondary" style={typeScale.caption}>
                  {directoryError && serverDirectoryError ? serverDirectoryError : t("mobile.browser.status.offline")}
                </Typography.Paragraph>
              </View>
              <Button variant="secondary" size="sm" onPress={() => void retryConnection()}>
                <Button.Label>{t("common.tryAgain")}</Button.Label>
              </Button>
            </View>
          ) : null}

          {/* One-shot welcome-back banner */}
          {ownerAway.welcomeText ? (
            <View
              className="flex-row items-center gap-3 rounded-grouped bg-grouped px-3.5 py-3"
              style={{ borderCurve: "continuous" }}
            >
              <View className="min-w-0 flex-1">
                <Typography.Paragraph weight="medium" style={typeScale.small}>
                  {ownerAway.welcomeText}
                </Typography.Paragraph>
              </View>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                accessibilityLabel={t("common.close")}
                onPress={() => {
                  void haptics.selection();
                  ownerAway.dismissWelcome();
                }}
              >
                <X size={16} color={mutedColor} strokeWidth={2} />
              </Button>
            </View>
          ) : null}

          {/* When you're back held requests */}
          <WhenBackSection serverId={serverId} ownerAway={ownerAway} />

          {/* Waiting on you (unified decision queue) */}
          <View className="gap-3">
            <View className="flex-row items-center gap-2 px-1">
              <Hand size={16} color={queue.here.length > 0 ? warningColor : mutedColor} strokeWidth={2} />
              <Typography.Heading type="h4">
                {waitingUnknown
                  ? t("workspace.today.waitingTitle")
                  : t("workspace.today.waiting", { count: queue.here.length })}
              </Typography.Heading>
            </View>

            {queue.here.length === 0 ? (
              waitingPending ? (
                <TodayPlaceholder label={t("workspace.today.checking")} />
              ) : disconnected ? (
                <View className="items-center gap-3 rounded-grouped bg-grouped px-6 py-8">
                  <WifiOff size={24} color={mutedColor} strokeWidth={1.8} />
                  <View className="items-center gap-1">
                    <Typography.Paragraph weight="semibold" align="center" style={typeScale.body}>
                      {directoryError ? t("mobile.workspace.status.offline") : serverStatusLabel(activeServer, t)}
                    </Typography.Paragraph>
                    <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
                      {directoryError && serverDirectoryError
                        ? serverDirectoryError
                        : t("mobile.browser.status.offline")}
                    </Typography.Paragraph>
                  </View>
                  <Button variant="secondary" size="sm" onPress={() => void retryConnection()}>
                    <Button.Label>{t("common.tryAgain")}</Button.Label>
                  </Button>
                </View>
              ) : (
                <View className="items-center gap-2.5 rounded-grouped bg-grouped px-6 py-8">
                  <CheckCircle2 size={28} color={successColor} strokeWidth={1.8} />
                  <Typography.Paragraph align="center" className="text-text-secondary">
                    {t("workspace.today.nothingWaits")}
                  </Typography.Paragraph>
                </View>
              )
            ) : (
              <View className="gap-3">
                {queue.here.map((item) => (
                  <TodayDecisionCard
                    key={item.key}
                    item={item}
                    agent={item.agentId ? agentsById.get(item.agentId) : undefined}
                    online={online}
                    queue={queue}
                  />
                ))}
              </View>
            )}

            {queue.elsewhere.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void haptics.impact("soft");
                  pushGuarded("/space-switcher");
                }}
                className="items-center rounded-grouped bg-grouped px-4 py-3"
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Typography.Paragraph type="body-sm" className="font-medium text-accent-text">
                  {t("workspace.needsYou.otherSpaces", { count: queue.elsewhere.length })}
                </Typography.Paragraph>
              </Pressable>
            ) : null}
          </View>

          {/* Working now */}
          {forkHost || (!live && !disconnected) ? (
            <View className="gap-3">
              <View className="flex-row items-center justify-between gap-2 px-1">
                <View className="flex-row items-center gap-2">
                  <Zap size={16} color={mutedColor} strokeWidth={2} />
                  <Typography.Heading type="h4">
                    {workingUnknown
                      ? t("workspace.today.workingTitle")
                      : t("workspace.today.working", { count: workingAgents.length })}
                  </Typography.Heading>
                </View>
                {forkHost ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void haptics.impact("soft");
                      openBusinessScreen({ pathname: "/business/fleet", params: { serverId } });
                    }}
                    className="flex-row items-center gap-0.5 py-0.5"
                    style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                  >
                    <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                      {t("workspace.view.fleet")}
                    </Typography.Paragraph>
                    <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                  </Pressable>
                ) : null}
              </View>

              {workingAgents.length === 0 ? (
                workingPending ? (
                  <TodayPlaceholder label={t("workspace.today.checking")} />
                ) : disconnected ? (
                  <View className="rounded-grouped bg-grouped px-4 py-4">
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                      {t("mobile.browser.status.offline")}
                    </Typography.Paragraph>
                  </View>
                ) : fleetFailed ? (
                  <View className="flex-row items-center justify-between gap-3 rounded-grouped bg-grouped px-4 py-3.5">
                    <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.small}>
                      {t("error.remote.serverRequestFailed")}
                    </Typography.Paragraph>
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => {
                        void haptics.impact("soft");
                        setFleetError({ serverId, failed: false });
                        void fleetPoller.trigger();
                      }}
                    >
                      <Button.Label>{t("common.tryAgain")}</Button.Label>
                    </Button>
                  </View>
                ) : (
                  <View className="rounded-grouped bg-grouped px-4 py-4">
                    <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                      {t("workspace.today.nobodyWorking")}
                    </Typography.Paragraph>
                  </View>
                )
              ) : (
                <View className="gap-2.5" style={disconnected ? { opacity: 0.72 } : undefined}>
                  {visibleWorkingAgents.map((entry) => {
                    const agent = agentsById.get(entry.agentId);
                    const status = entry.status;
                    if (status.kind !== "working") return null;
                    const hasTaskStop = Boolean(status.channelId && status.taskId);
                    const workerSpaceId = spaces.available ? agentSpaceFromSnapshot(spaces, entry.agentId) : null;
                    const workerSpaceName = workerSpaceId ? spaceNamesById.get(workerSpaceId) : undefined;
                    const workerChannelName = status.channelId ? channelsById.get(status.channelId) : undefined;
                    const workerWhere =
                      [
                        workerSpaceName,
                        workerChannelName ? t("workspace.activity.in", { channel: workerChannelName }) : undefined,
                      ]
                        .filter(Boolean)
                        .join(" · ") || undefined;
                    return (
                      <TodayWorkerRow
                        key={entry.agentId}
                        serverId={serverId}
                        entry={entry}
                        agent={agent}
                        what={status.what}
                        where={workerWhere}
                        startedAt={status.startedAt}
                        clockActive={clockActive && !disconnected}
                        online={online}
                        hasTaskStop={hasTaskStop}
                        stopping={stoppingIds.has(entry.agentId)}
                        onStop={stopWorker}
                        onOpen={openWorker}
                      />
                    );
                  })}
                  {workingAgents.length > visibleWorkingAgents.length ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void haptics.impact("soft");
                        openBusinessScreen({ pathname: "/business/fleet", params: { serverId } });
                      }}
                      className="items-center rounded-grouped bg-grouped px-4 py-3"
                      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                    >
                      <Typography.Paragraph type="body-sm" className="font-medium text-accent-text">
                        {t("workspace.needsYou.stack.showAll")}
                      </Typography.Paragraph>
                    </Pressable>
                  ) : null}
                </View>
              )}
            </View>
          ) : null}

          {/* Briefing: spend, goals, latest briefing, and settings */}
          {showBriefingSection ? (
            <View className="gap-3">
              <View className="flex-row items-center justify-between gap-2 px-1">
                <View className="flex-row items-center gap-2">
                  <Sunrise size={16} color={mutedColor} strokeWidth={2} />
                  <Typography.Heading type="h4">{t("workspace.today.briefing")}</Typography.Heading>
                </View>
                {canConfigureBriefing ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("workspace.today.briefingSettings")}
                    onPress={openBriefingSettings}
                    className="flex-row items-center gap-0.5 py-0.5"
                    style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                  >
                    <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                      {t("workspace.today.briefingSettings")}
                    </Typography.Paragraph>
                    <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                  </Pressable>
                ) : null}
              </View>

              {showSpendCard ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workspace.today.openMoney")}
                  onPress={() => {
                    void haptics.impact("soft");
                    openBusinessScreen({ pathname: "/business/money", params: { serverId, tab: "money" } });
                  }}
                  className="gap-2.5 rounded-grouped bg-grouped p-3.5"
                  style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1, borderCurve: "continuous" })}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="flex-row items-center gap-1.5">
                      <Coins size={15} color={mutedColor} strokeWidth={2} />
                      <Typography.Paragraph weight="semibold" style={typeScale.small}>
                        {t("workspace.today.spend")}
                      </Typography.Paragraph>
                    </View>
                    <View className="flex-row items-center gap-0.5">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("workspace.today.openMoney")}
                      </Typography.Paragraph>
                      <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                    </View>
                  </View>
                  <View className="flex-row gap-4">
                    {costPending || todayCostUsd !== undefined || (forkHost && !fleetUnsupported) ? (
                      <View className="flex-1 gap-0.5">
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("workspace.today.spendToday")}
                        </Typography.Paragraph>
                        {costPending ? (
                          <TodayFigurePlaceholder label={t("workspace.today.checking")} />
                        ) : disconnected && todayCostUsd === undefined ? (
                          <Typography.Paragraph className="text-muted" style={typeScale.body}>
                            {t("mobile.workspace.status.offline")}
                          </Typography.Paragraph>
                        ) : fleetFailed && todayCostUsd === undefined ? (
                          <Typography.Paragraph className="text-muted" style={typeScale.body}>
                            {"—"}
                          </Typography.Paragraph>
                        ) : (
                          <Typography.Heading type="h4" style={disconnected ? { opacity: 0.72 } : undefined}>
                            {format.currencyUsd(todayCostUsd ?? 0)}
                          </Typography.Heading>
                        )}
                      </View>
                    ) : null}
                    {weekUsd !== undefined ? (
                      <View className="flex-1 gap-0.5">
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("workspace.today.spendWeek")}
                        </Typography.Paragraph>
                        <Typography.Heading type="h4">{format.currencyUsd(weekUsd)}</Typography.Heading>
                        {weekDelta !== null ? (
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {t("workspace.today.vsLastWeek", {
                              change: `${weekDelta > 0 ? "+" : ""}${weekDelta}%`,
                            })}
                          </Typography.Paragraph>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                </Pressable>
              ) : null}

              {spaceGoals.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workspace.today.openGoals")}
                  onPress={() => {
                    void haptics.impact("soft");
                    openBusinessScreen({ pathname: "/business/money", params: { serverId, tab: "goals" } });
                  }}
                  className="gap-3 rounded-grouped bg-grouped p-3.5"
                  style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1, borderCurve: "continuous" })}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="flex-row items-center gap-1.5">
                      <Target size={15} color={mutedColor} strokeWidth={2} />
                      <Typography.Paragraph weight="semibold" style={typeScale.small}>
                        {t("workspace.today.goals")}
                      </Typography.Paragraph>
                    </View>
                    <View className="flex-row items-center gap-0.5">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("workspace.today.openGoals")}
                      </Typography.Paragraph>
                      <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                    </View>
                  </View>
                  <TodayGoalsList goals={spaceGoals} active={clockActive} />
                </Pressable>
              ) : null}

              {insight?.briefing.lastText ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workspace.today.lastBriefing")}
                  onPress={openBriefingSettings}
                  className="gap-2 rounded-grouped bg-grouped p-3.5"
                  style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1, borderCurve: "continuous" })}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <Typography.Paragraph weight="semibold" style={typeScale.small}>
                      {t("workspace.today.lastBriefing")}
                    </Typography.Paragraph>
                    <View className="flex-row items-center gap-1">
                      {Number.isFinite(briefingSentAt) ? (
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {format.date(briefingSentAt, { weekday: "short", hour: "numeric", minute: "2-digit" })}
                        </Typography.Paragraph>
                      ) : null}
                      <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                    </View>
                  </View>
                  <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                    {insight.briefing.lastText}
                  </Typography.Paragraph>
                </Pressable>
              ) : canConfigureBriefing ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workspace.today.guide.briefing")}
                  onPress={openBriefingSettings}
                  className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                  style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1, borderCurve: "continuous" })}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={typeScale.small}>
                      {t("workspace.today.guide.briefing")}
                    </Typography.Paragraph>
                    <View className="flex-row items-center gap-0.5">
                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {t("workspace.today.briefingSettings")}
                      </Typography.Paragraph>
                      <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                    </View>
                  </View>
                  <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                    {t("workspace.today.guide.briefingHint")}
                  </Typography.Paragraph>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Shipped (recent artifacts) */}
          {shippedItems.length === 0 && artifactsFailed && !disconnected && forkHost && !artifactsUnsupported ? (
            <View className="flex-row items-center justify-between gap-3 rounded-grouped bg-grouped px-4 py-3.5">
              <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.small}>
                {t("error.remote.serverRequestFailed")}
              </Typography.Paragraph>
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  void haptics.impact("soft");
                  setArtifactsError({ serverId, failed: false });
                  void artifactsPoller.trigger();
                }}
              >
                <Button.Label>{t("common.tryAgain")}</Button.Label>
              </Button>
            </View>
          ) : null}
          {shippedItems.length > 0 ? (
            <View className="gap-3">
              <View className="flex-row items-center justify-between gap-2 px-1">
                <View className="flex-row items-center gap-2">
                  <LayoutDashboard size={16} color={mutedColor} strokeWidth={2} />
                  <Typography.Heading type="h4">{t("workspace.today.shipped")}</Typography.Heading>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workspace.today.openShipped")}
                  onPress={() => {
                    void haptics.impact("soft");
                    openBusinessScreen({ pathname: "/business/artifacts", params: { serverId } });
                  }}
                  className="flex-row items-center gap-0.5 py-0.5"
                  style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                >
                  <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                    {t("workspace.needsYou.stack.showAll")}
                  </Typography.Paragraph>
                  <ChevronRight size={14} color={mutedColor} strokeWidth={2} />
                </Pressable>
              </View>
              <View className="gap-2">
                {shippedItems.map((artifact) => {
                  const agent = artifact.agentId ? agentsById.get(artifact.agentId) : undefined;
                  const opening = openingArtifactId === artifact.id;
                  return (
                    <Pressable
                      key={artifact.id}
                      accessibilityRole="button"
                      disabled={opening}
                      onPress={() => void openArtifact(artifact)}
                      className="flex-row items-center gap-3 rounded-grouped bg-grouped px-3.5 py-3"
                      style={({ pressed }) => ({
                        opacity: pressed || opening ? 0.65 : 1,
                        borderCurve: "continuous",
                      })}
                    >
                      {agent ? (
                        <BloubAvatarThumbnail
                          agentId={agent.id}
                          serverId={agent.serverId}
                          hue={agent.avatarHue}
                          seed={agent.avatarSeed}
                          size={28}
                        />
                      ) : (
                        <View className="size-7 items-center justify-center rounded-lg bg-control">
                          <LayoutDashboard size={15} color={fgColor} strokeWidth={2} />
                        </View>
                      )}
                      <Typography.Paragraph
                        weight="medium"
                        numberOfLines={1}
                        className="min-w-0 flex-1"
                        style={typeScale.small}
                      >
                        {artifact.title}
                      </Typography.Paragraph>
                      {opening ? (
                        <ActivityIndicator size="small" />
                      ) : (
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {formatUpdatedAt(new Date(artifact.updatedAt).toISOString(), format)}
                        </Typography.Paragraph>
                      )}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      </StyledKeyboardAwareScrollView>

      {viewingImage ? (
        <TodayImageViewer serverId={serverId} page={viewingImage} onDismissed={() => setViewingImage(null)} />
      ) : null}
    </View>
  );
}

function TodayImageViewer({
  serverId,
  page,
  onDismissed,
}: {
  serverId: string;
  page: ImageViewerPage;
  onDismissed: () => void;
}) {
  const hiddenSource = useSharedValue<string | null>(null);
  const pages = useMemo(() => [page], [page]);
  const file = useAttachmentFile(serverId, page.attachment, true);
  return (
    <ImageViewer
      serverId={serverId}
      pages={pages}
      initialIndex={0}
      hiddenSource={hiddenSource}
      busy={file.busy}
      onShare={file.share}
      onSave={file.saveToPhotos}
      onDismissed={onDismissed}
    />
  );
}

const TodayGreetingHeader = memo(function TodayGreetingHeader({
  firstName,
  active,
}: {
  firstName: string;
  active: boolean;
}) {
  const { t, format } = useText();
  const now = useMinuteClock(active);
  const greeting = t(greetingKey(new Date(now).getHours()), { name: firstName });
  const dateSubtitle = format.date(now, { weekday: "long", month: "long", day: "numeric" });
  return (
    <View className="gap-0.5 px-1">
      <Typography.Heading type="h3">{greeting}</Typography.Heading>
      <Typography.Paragraph type="body-sm" className="text-muted">
        {dateSubtitle}
      </Typography.Paragraph>
    </View>
  );
});

const TodayGoalsList = memo(function TodayGoalsList({
  goals,
  active,
}: {
  goals: WorkspaceInsight["goals"];
  active: boolean;
}) {
  const { t, format } = useText();
  const now = useMinuteClock(active);
  return (
    <View className="gap-3">
      {goals.map((goal) => {
        const pace = insightGoalPace(goal, now);
        const share = goal.target > 0 ? Math.min(1, Math.max(0, goal.current / goal.target)) : 0;
        const gap = pace === "behind" ? goalGap(goal, now, deviceTimeZone()) : null;
        return (
          <View key={goal.id} className="gap-1.5">
            <View className="flex-row items-baseline justify-between gap-2">
              <Typography.Paragraph
                weight="medium"
                numberOfLines={1}
                className="min-w-0 flex-1"
                style={typeScale.small}
              >
                {goal.title}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {`${format.number(goal.current)}/${format.number(goal.target)}`}
              </Typography.Paragraph>
            </View>
            <View className="h-1.5 overflow-hidden rounded-full bg-control">
              <View
                className={
                  pace === "behind"
                    ? "h-full rounded-full bg-warning"
                    : pace === "done" || pace === "ahead"
                      ? "h-full rounded-full bg-success"
                      : "h-full rounded-full bg-accent"
                }
                style={{ width: `${Math.round(share * 100)}%` }}
              />
            </View>
            <Typography.Paragraph
              className={pace === "behind" ? "text-warning-text" : "text-muted"}
              style={typeScale.caption}
            >
              {gap
                ? `${t(PACE_KEY[pace])} · ${
                    gap.days === null
                      ? t("workspace.today.goalNeeds", { count: gap.needed })
                      : t("workspace.today.goalNeedsBy", { count: gap.needed, days: gap.days })
                  }`
                : t(PACE_KEY[pace])}
            </Typography.Paragraph>
          </View>
        );
      })}
    </View>
  );
});

const TodayWorkerElapsed = memo(function TodayWorkerElapsed({
  startedAt,
  active,
}: {
  startedAt: number;
  active: boolean;
}) {
  const { t } = useText();
  const now = useMinuteClock(active);
  if (startedAt <= 0) return null;
  return (
    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
      {formatElapsedMs(Math.max(0, now - startedAt), t)}
    </Typography.Paragraph>
  );
});

const TodayWorkerRow = memo(function TodayWorkerRow({
  serverId,
  entry,
  agent,
  what,
  where,
  startedAt,
  clockActive,
  online,
  hasTaskStop,
  stopping,
  onStop,
  onOpen,
}: {
  serverId: string;
  entry: WorkspaceFleetAgent;
  agent: MobileAgent | undefined;
  what: string;
  where: string | undefined;
  startedAt: number;
  clockActive: boolean;
  online: boolean;
  hasTaskStop: boolean;
  stopping: boolean;
  onStop: (entry: WorkspaceFleetAgent) => void | Promise<void>;
  onOpen: (entry: WorkspaceFleetAgent) => void;
}) {
  const { t, format } = useText();
  const foreground = String(useThemeColor("foreground"));
  const activity = useAgentActivity(entry.agentId, serverId);
  const canStop = online && (hasTaskStop || Boolean(activity?.turnId));
  const agentName = agent?.name ?? t("mobile.workspace.needsYou.unknownAgent");

  return (
    <View className="gap-2 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-center gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: agentName })}
          onPress={() => onOpen(entry)}
          className="min-w-0 flex-1 flex-row items-center gap-3"
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          {agent ? (
            <BloubAvatarThumbnail
              agentId={agent.id}
              serverId={agent.serverId}
              hue={agent.avatarHue}
              seed={agent.avatarSeed}
              size={36}
            />
          ) : null}
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
                {agentName}
              </Typography.Paragraph>
              <TodayWorkerElapsed startedAt={startedAt} active={clockActive} />
              {entry.todayCostUsd !== undefined ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("workspace.today.costToday", { cost: format.currencyUsd(entry.todayCostUsd) })}
                </Typography.Paragraph>
              ) : null}
            </View>
            {where ? (
              <Typography.Paragraph numberOfLines={1} className="text-muted" style={typeScale.caption}>
                {where}
              </Typography.Paragraph>
            ) : null}
            <Typography.Paragraph numberOfLines={2} className="text-text-secondary" style={typeScale.small}>
              {entry.currentStep || what}
            </Typography.Paragraph>
          </View>
        </Pressable>

        {canStop ? (
          <Button
            variant="secondary"
            size="sm"
            isDisabled={stopping}
            accessibilityLabel={t("workspace.typing.stopLabel", { name: agentName })}
            onPress={() => void onStop(entry)}
          >
            <Square size={12} color={foreground} fill={foreground} />
            <Button.Label>{t("workspace.typing.stop")}</Button.Label>
          </Button>
        ) : null}
      </View>

      {entry.currentTicket ? <TicketChip ticket={entry.currentTicket} /> : null}
    </View>
  );
});

function useSkeletonPulseStyle() {
  const reducedMotion = useReducedMotion();
  const isFocused = useIsFocused();
  const appForeground = useAppForeground();
  const shouldAnimate = !reducedMotion && isFocused && appForeground;
  const opacity = useSharedValue(reducedMotion ? 0.65 : 0.45);
  useEffect(() => {
    if (!shouldAnimate) {
      cancelAnimation(opacity);
      opacity.set(0.65);
      return;
    }
    opacity.set(0.45);
    opacity.set(withRepeat(withTiming(0.85, { duration: 900, easing: Easing.inOut(Easing.ease) }), -1, true));
    return () => cancelAnimation(opacity);
  }, [opacity, shouldAnimate]);
  return useAnimatedStyle(() => ({ opacity: opacity.get() }));
}

/** A quiet skeleton in place of a Today list while waiting for the host's first answer. */
function TodayPlaceholder({ label }: { label: string }) {
  const pulse = useSkeletonPulseStyle();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      className="gap-2.5 rounded-grouped bg-grouped px-4 py-4"
      style={{ borderCurve: "continuous" }}
    >
      <Animated.View style={pulse} className="h-3.5 w-3/4 rounded-full bg-control" />
      <Animated.View style={pulse} className="h-3.5 w-1/2 rounded-full bg-control" />
    </View>
  );
}

/** A quiet skeleton in place of today's spend figure until the fleet answers. */
function TodayFigurePlaceholder({ label }: { label: string }) {
  const pulse = useSkeletonPulseStyle();
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} className="py-1">
      <Animated.View style={pulse} className="h-5 w-16 rounded-md bg-control" />
    </View>
  );
}
