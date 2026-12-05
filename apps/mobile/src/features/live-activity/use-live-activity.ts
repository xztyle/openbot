import type { AgentEvent, DynamicIslandAgentIdentity, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import {
  LIVE_ACTIVITY_PUSH_ROUTES,
  type LiveActivityPushRegistration,
} from "@openbot/contracts/team-protocol/live-activity-push-v1";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import type { MobileTextKey, MobileTranslate } from "@openbot/i18n/mobile";
import { DynamicIslandCoordinator } from "@openbot/team-client/dynamic-island-coordinator";
import {
  type AgentLiveActivityProps,
  fitLiveActivityProps,
  LIVE_ACTIVITY_LIST_URL,
  LIVE_ACTIVITY_MOODS,
  type LiveActivityAction,
  type LiveActivityMood,
  liveActivityFaceFile,
  liveActivityFileName,
  liveActivityIslandText,
  liveActivityView,
} from "@openbot/team-client/live-activity-props";
import { encodeLiveActivityBytes } from "@openbot/team-client/live-activity-seal";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import {
  isServerPushwardActive,
  subscribeNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import { useLiveActivitiesPreference } from "@/features/settings/model/live-activities";
import {
  mutedUntil,
  serverNotificationSetting,
  showsInLiveActivity,
  usePushNotificationPreference,
} from "@/features/settings/model/push-notifications";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";
import type { LiveWorkspaceStore } from "@/features/workspace/model/live-workspace-store";
import type { MobileAgent, MobileServer } from "@/features/workspace/model/workspace-types";
import { pushEnvironment } from "@/shared/lib/push-environment";
import { currentLocale, currentText } from "@/shared/lib/text";
import { agentLiveActivity } from "./agent-live-activity";
import type { AgentLiveActivityNative } from "./agent-live-activity.types";
import { getAtelierLiveActivityColor, resolveLiveActivityFaceProfile } from "./model/live-activity-face";
import { useLiveActivityHost } from "./model/live-activity-host";
import { liveActivityHostKeys, loadLiveActivitySecret, resetLiveActivitySecret } from "./model/live-activity-keys";
import {
  type LiveActivityRequest,
  onLiveActivityAction,
  resetLiveActivityActions,
  setLiveActivityLinkKeys,
} from "./model/live-activity-link";
import { type LiveActivityPreviewName, showLiveActivityPreview } from "./model/live-activity-previews";
import {
  buildMobileLiveActivitySpaceSummary,
  readLiveActivityWorkspaceAppearance,
  subscribeLiveActivitySpaceBridge,
} from "./model/live-activity-space-bridge";
import { LiveActivitySync } from "./model/live-activity-sync";

/**
 * How long content stays current after the app leaves the foreground. A host that sends updates
 * moves the date on with each one. Without them, the content then looks out of date.
 */
const STALE_AFTER_BACKGROUND_MS = 5 * 60 * 1000;
/** Streaming replies change the island many times a second. iOS throttles faster updates anyway. */
const PUBLISH_DELAY_MS = 1000;
/**
 * In the background a timer can outlive the app, so changes publish at once. A streamed reply still
 * changes many times a second, and iOS has an update budget. So in one mode, the background
 * publishes at most once in this time.
 */
const BACKGROUND_PUBLISH_INTERVAL_MS = 1000;
/** Maximum concurrent agent photo downloads for the App Group so connect does not flood the transport. */
const PHOTO_LOAD_CONCURRENCY = 4;
/** Debounces push re-registration after photo batches finish so one registration is sent instead of one per photo. */
const PUSH_REGISTER_DEBOUNCE_MS = 500;
/** Backoff schedule for retrying failed Live Activity push registrations. */
const REGISTER_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;
/** Spacing between background Skia face rasterizations so warming moods does not stall frames. */
const FACE_WARM_INTERVAL_MS = 180;
/** Maximum synchronous Skia face rasterizations allowed in a single publish pass. */
const MAX_SYNC_FACE_RENDERS_PER_PUBLISH = 1;
/** The longest delay that `setTimeout` keeps. A longer one runs at once. */
const MAX_TIMER_MS = 2_147_483_647;

interface LiveActivityInput {
  servers: readonly Pick<MobileServer, "id" | "state">[];
  activeServerId: string | null;
  agents: readonly MobileAgent[];
  /** Unread state comes from the host read state, so a chat read on any device clears it. */
  liveState: LiveWorkspaceStore;
  foreground: boolean;
  post: (serverId: string, path: string, body: TeamProtocolV2Json) => Promise<void>;
  loadAgentAvatar: (agentId: string, avatarUrl: string, serverId: string) => Promise<string>;
  /** Whether the host can update the activity while iOS suspends the app. */
  supportsPush: (serverId: string) => boolean;
}

/**
 * Shows the desktop Dynamic Island state as an iOS Live Activity. The desktop island logic reads the
 * same team events, so both show the same event for the same state. Returns the handler for those
 * events. The phone updates the activity while it runs. iOS then suspends it and its connections,
 * so the phone gives the active host the push token of the activity, and that host updates it
 * through Apple with content sealed for this phone.
 */
export function useLiveActivity({
  servers,
  activeServerId,
  agents,
  liveState,
  foreground,
  post,
  loadAgentAvatar,
  supportsPush,
}: LiveActivityInput): (serverId: string, event: AgentEvent | TeamRealtimeEvent) => void {
  const live = useMemo(() => {
    const native = agentLiveActivity();
    if (native && __DEV__) {
      // Developer screenshots of each Live Activity state; see model/live-activity-previews.ts.
      Object.assign(globalThis, {
        __atelierLiveActivityPreview: (name: LiveActivityPreviewName | null) => showLiveActivityPreview(native, name),
      });
    }
    return native
      ? { native, coordinator: new DynamicIslandCoordinator(() => liveActivityIslandText(currentText().t)) }
      : null;
  }, []);
  const sync = useRef<LiveActivitySync<AgentLiveActivityProps> | null>(null);
  const [pushToken, setPushToken] = useState<string | null>(null);
  const [activityStartedAt, setActivityStartedAt] = useState<number | null>(null);
  /** The phone secret. Each host gets its own secret and keys made from it. */
  const [secret, setSecret] = useState<Uint8Array | null>(null);
  const secretRef = useRef(secret);
  secretRef.current = secret;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks cold-start and post-resume readiness so stale state never overwrites or prematurely ends an activity.
  const receivedTeamEventRef = useRef(false);
  const snapshotServersRef = useRef(new Set<string>());
  const unreadSyncedRef = useRef(false);
  const hasPublishedNonNullRef = useRef(false);
  const wasBackgroundedRef = useRef(false);
  const awaitingResumeSyncRef = useRef(false);
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const activeServerIdRef = useRef(activeServerId);
  activeServerIdRef.current = activeServerId;
  const serverIdsKey = servers.map((server) => server.id).join("\0");
  const serverIds = useMemo(() => (serverIdsKey ? serverIdsKey.split("\0") : []), [serverIdsKey]);
  const onlineServersKey = servers
    .filter((server) => server.state === "online")
    .map((server) => server.id)
    .join("\0");
  const serverOrder = useRef<string[]>([]);
  serverOrder.current = activeServerId
    ? [activeServerId, ...serverIds.filter((id) => id !== activeServerId)]
    : [...serverIds];
  /**
   * The servers that the Live Activity does not show, because the user muted them or chose "Nothing"
   * for them in their notification settings. `null` until the settings are read.
   */
  const [hidden, setHidden] = useState<ReadonlySet<string> | null>(null);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;
  /** Set once when the app leaves the foreground. A new date for each update would make every update differ. */
  const staleDate = useRef<Date | undefined>(undefined);
  const lastPublish = useRef<{ mode: string | null; at: number }>({ mode: null, at: 0 });
  // The connection checks itself when the app returns, and a dead one reports it in the next render.
  // An answer waits for that render, so it is not sent on a connection that only looks online.
  const [resumed, setResumed] = useState(foreground);
  useEffect(() => setResumed(foreground), [foreground]);
  /** Picture file names by picture name. `null` while the picture loads or when it failed. */
  const avatars = useRef(new Map<string, string | null>());
  /** The photo files by photo name, read via ref so loading photos never restarts setup effects. */
  const photosRef = useRef<Record<string, string>>({});
  const photoQueueRef = useRef<{ serverId: string; agentId: string; avatarUrl: string; name: string }[]>([]);
  const photoInFlightRef = useRef(0);
  const faceWarmQueueRef = useRef<
    { serverId: string; agent: DynamicIslandAgentIdentity; mood: LiveActivityMood; republish?: boolean }[]
  >([]);
  const faceWarmQueuedKeysRef = useRef(new Set<string>());
  const warmedFacesRef = useRef(new Set<string>());
  const faceWarmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const faceWarmFrame = useRef<number | null>(null);
  const scheduleRef = useRef<() => void>(() => undefined);
  const pushRegisterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const registerRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const registerRetryAttempt = useRef(0);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const loadAvatarRef = useRef(loadAgentAvatar);
  loadAvatarRef.current = loadAgentAvatar;
  // `publish` loads photos through this, and the photo loader publishes, so neither depends on the other.
  const loadPhotoRef = useRef<(serverId: string, agentId: string, avatarUrl: string) => void>(() => undefined);
  const schedulePushRegisterRef = useRef<(immediate?: boolean) => void>(() => undefined);
  const postRef = useRef(post);
  postRef.current = post;
  const [request, setRequest] = useState<LiveActivityRequest | null>(null);
  /**
   * Set after sign-out. An avatar load or an answer can finish later, and must not start the
   * activity again with the agents and messages of the removed workspace.
   */
  const disposed = useRef(false);
  /** The host that has the push token, and what it has. */
  const registered = useRef<{ serverId: string; key: string } | null>(null);
  const workingSinceRef = useRef<number | null>(null);
  /**
   * Registrations and removals run one at a time, in order. A removal then cannot reach a host
   * before the registration that it removes.
   */
  const registrationQueue = useRef<Promise<void>>(Promise.resolve());
  const enqueueRegistration = useCallback((run: () => Promise<void>) => {
    registrationQueue.current = registrationQueue.current.then(run).catch(() => undefined);
    return registrationQueue.current;
  }, []);

  const syncFor = useCallback((native: AgentLiveActivityNative) => {
    sync.current ??= new LiveActivitySync(
      native.starter,
      (token, startedAt) => {
        if (disposed.current) return;
        setPushToken(token);
        setActivityStartedAt(startedAt);
      },
      (action) => mobileAnalytics.track("live_activity_action", { action }),
    );
    return sync.current;
  }, []);

  /** Whether the active server's agents and photo avatars have finished initial resolution. */
  const canPruneAvatars = useCallback((): boolean => {
    const currentActiveServerId = activeServerIdRef.current;
    if (!currentActiveServerId) return false;
    if (
      photoQueueRef.current.length > 0 ||
      photoInFlightRef.current > 0 ||
      faceWarmQueueRef.current.length > 0 ||
      faceWarmTimer.current !== null ||
      faceWarmFrame.current !== null
    ) {
      return false;
    }
    let hasActiveAgents = false;
    for (const agent of agentsRef.current) {
      if (agent.serverId !== currentActiveServerId) continue;
      hasActiveAgents = true;
      if (agent.avatarUrl && !avatars.current.has(photoName(agent.serverId, agent.id, agent.avatarUrl))) {
        return false;
      }
    }
    return hasActiveAgents;
  }, []);

  /** The number of pictures when old files were last deleted. */
  const keptAvatars = useRef(0);
  const keepAvatars = useCallback(() => {
    if (!live || !canPruneAvatars()) return;
    const keep = new Set<string>();
    for (const file of avatars.current.values()) {
      if (file !== null) keep.add(file);
    }
    // Preserve cached face files on disk for all current non-photo agents even if they have not
    // entered the Live Activity yet during this launch.
    const appearances = new Map<string, ReturnType<typeof readLiveActivityWorkspaceAppearance>>();
    for (const agent of agentsRef.current) {
      if (agent.avatarUrl) continue;
      let appearance = appearances.get(agent.serverId);
      if (!appearances.has(agent.serverId)) {
        appearance = readLiveActivityWorkspaceAppearance(agent.serverId);
        appearances.set(agent.serverId, appearance);
      }
      const profile = resolveLiveActivityFaceProfile(
        { faceStyle: agent.faceStyle, faceSkin: agent.faceSkin },
        appearance,
      );
      for (const mood of LIVE_ACTIVITY_MOODS) {
        keep.add(liveActivityFaceFile(agent.avatarSeed, agent.avatarHue, mood, profile.family, profile.skin));
      }
    }
    keptAvatars.current = avatars.current.size;
    live.native.removeAvatars(keep);
  }, [live, canPruneAvatars]);

  /** The file of a rasterized Atelier face. Renders lazily when an agent enters the Live Activity. */
  const resolveFaceFile = useCallback(
    (
      serverId: string,
      agent: DynamicIslandAgentIdentity,
      mood: LiveActivityMood,
      allowRender: boolean,
    ): { file: string; rendered: boolean; deferred: boolean; key: string } => {
      if (!live) return { file: "", rendered: false, deferred: false, key: "" };
      const record = agentsRef.current.find(
        (candidate) => candidate.serverId === serverId && candidate.id === agent.id,
      );
      const appearance = readLiveActivityWorkspaceAppearance(serverId);
      const profile = resolveLiveActivityFaceProfile(
        { faceStyle: record?.faceStyle, faceSkin: record?.faceSkin },
        appearance,
      );
      const file = liveActivityFaceFile(agent.avatarSeed, agent.avatarHue, mood, profile.family, profile.skin);
      const saved = avatars.current.get(file);
      if (saved !== undefined) return { file: saved ?? "", rendered: false, deferred: false, key: file };
      try {
        if (live.native.hasAvatar(file)) {
          avatars.current.set(file, file);
          return { file, rendered: false, deferred: false, key: file };
        }
      } catch (error: unknown) {
        supportLog.add("warn", "app", `Live Activity face lookup failed: ${supportLogValue(error)}`);
      }
      if (!allowRender) return { file: "", rendered: false, deferred: true, key: file };
      let written: string | null = null;
      try {
        const dataUrl = live.native.renderFace({
          seed: agent.avatarSeed,
          hue: agent.avatarHue,
          mood,
          name: record?.name ?? agent.name,
          faceStyle: record?.faceStyle,
          faceSeed: record?.faceSeed,
          faceSkin: record?.faceSkin,
          appearance,
        });
        const base = liveActivityFileName([
          "atelier",
          agent.avatarSeed,
          String(agent.avatarHue ?? ""),
          mood,
          profile.family,
          profile.skin,
        ]);
        written = dataUrl ? live.native.saveAvatar(base, dataUrl) : null;
      } catch (error: unknown) {
        // Without the picture the activity shows the mode symbol.
        supportLog.add("warn", "app", `Live Activity face render failed: ${supportLogValue(error)}`);
      }
      avatars.current.set(file, written);
      return { file: written ?? "", rendered: true, deferred: false, key: file };
    },
    [live],
  );

  const drainFaceWarmQueue = useCallback(() => {
    if (
      !live ||
      disposed.current ||
      !foregroundRef.current ||
      faceWarmTimer.current !== null ||
      faceWarmFrame.current !== null ||
      faceWarmQueueRef.current.length === 0
    ) {
      return;
    }
    const scheduleNext = () => {
      if (disposed.current) {
        faceWarmQueueRef.current = [];
        faceWarmQueuedKeysRef.current.clear();
        return;
      }
      // Never schedule requestAnimationFrame while backgrounded: iOS stalls rAF in background.
      if (!foregroundRef.current) return;
      faceWarmFrame.current = requestAnimationFrame(() => {
        faceWarmFrame.current = null;
        if (disposed.current) {
          faceWarmQueueRef.current = [];
          faceWarmQueuedKeysRef.current.clear();
          return;
        }
        if (!foregroundRef.current) return;
        const next = faceWarmQueueRef.current.shift();
        if (!next) {
          if (avatars.current.size !== keptAvatars.current) keepAvatars();
          return;
        }
        const result = resolveFaceFile(next.serverId, next.agent, next.mood, true);
        faceWarmQueuedKeysRef.current.delete(result.key);
        if (next.republish && result.file) scheduleRef.current();
        if (faceWarmQueueRef.current.length > 0 && foregroundRef.current) {
          faceWarmTimer.current = setTimeout(() => {
            faceWarmTimer.current = null;
            scheduleNext();
          }, FACE_WARM_INTERVAL_MS);
        } else if (faceWarmQueueRef.current.length === 0 && avatars.current.size !== keptAvatars.current) {
          keepAvatars();
        }
      });
    };
    scheduleNext();
  }, [live, resolveFaceFile, keepAvatars]);

  const enqueueFaceWarm = useCallback(
    (
      serverId: string,
      agent: DynamicIslandAgentIdentity,
      mood: LiveActivityMood,
      key: string,
      options?: { priority?: boolean; republish?: boolean },
    ) => {
      if (!key || faceWarmQueuedKeysRef.current.has(key)) return;
      faceWarmQueuedKeysRef.current.add(key);
      const item = { serverId, agent, mood, republish: options?.republish };
      if (options?.priority) faceWarmQueueRef.current.unshift(item);
      else faceWarmQueueRef.current.push(item);
      drainFaceWarmQueue();
    },
    [drainFaceWarmQueue],
  );

  /** Lazily prepares the remaining moods for an agent that already entered Live Activity, one per tick. */
  const warmFaceMoods = useCallback(
    (serverId: string, agent: DynamicIslandAgentIdentity, renderedMood: LiveActivityMood) => {
      if (!live || disposed.current) return;
      const record = agentsRef.current.find(
        (candidate) => candidate.serverId === serverId && candidate.id === agent.id,
      );
      const appearance = readLiveActivityWorkspaceAppearance(serverId);
      const profile = resolveLiveActivityFaceProfile(
        { faceStyle: record?.faceStyle, faceSkin: record?.faceSkin },
        appearance,
      );
      const key = `${serverId}:${agent.avatarSeed}:${String(agent.avatarHue ?? "")}:${profile.family}:${profile.skin}`;
      if (warmedFacesRef.current.has(key)) return;
      warmedFacesRef.current.add(key);
      for (const mood of LIVE_ACTIVITY_MOODS) {
        if (mood === renderedMood) continue;
        const file = liveActivityFaceFile(agent.avatarSeed, agent.avatarHue, mood, profile.family, profile.skin);
        if (avatars.current.has(file) || faceWarmQueuedKeysRef.current.has(file)) continue;
        try {
          if (live.native.hasAvatar(file)) {
            avatars.current.set(file, file);
            continue;
          }
        } catch {
          // Fall through to lazy warming if the App Group check fails.
        }
        faceWarmQueuedKeysRef.current.add(file);
        faceWarmQueueRef.current.push({ serverId, agent, mood });
      }
      drainFaceWarmQueue();
    },
    [live, drainFaceWarmQueue],
  );

  /** The `force` skips the background interval, for the stale date that the app must send before iOS suspends it. */
  const publish = useCallback(
    (force = false) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (!live || disposed.current) return;
      const preference = useLiveActivitiesPreference.getState();
      // Wait for the stored choice, so a user who turned them off sees no activity at launch.
      if (!preference.ready) return;
      if (!preference.enabled) {
        void syncFor(live.native).show(null);
        return;
      }
      // The same for a server that the user muted or routed through PushWard. Its load publishes again.
      const hiddenServers = hiddenRef.current;
      if (!hiddenServers) return;
      // The buttons need the keys. Their load publishes again.
      const phoneSecret = secretRef.current;
      if (!phoneSecret) return;
      const shownOrder = serverOrder.current.filter((serverId) => !hiddenServers.has(serverId));
      // Every known server is muted or routed through PushWard: end any running activity at once
      // without waiting for a team event or post-resume snapshot.
      if (serverOrder.current.length > 0 && shownOrder.length === 0) {
        void syncFor(live.native).show(null);
        return;
      }
      // After returning from the background, wait for post-resume snapshot sync so stale
      // pre-suspend coordinator state does not overwrite an APNs update or resurrect an ended activity.
      if (awaitingResumeSyncRef.current) return;
      const presentation = live.coordinator.presentation(shownOrder);
      const { unreadAgentIds, unreadCounts, attentionItems } = liveState.get();
      const unread = new Set(unreadAgentIds);
      const visibleServers = new Set(shownOrder);
      const { t } = currentText();
      const targetBrand = readLiveActivityWorkspaceAppearance(presentation.serverId)?.theme ?? "craft";
      const spaceSummary =
        presentation.mode === "idle"
          ? null
          : buildMobileLiveActivitySpaceSummary({
              serverId: presentation.serverId,
              agents: agentsRef.current,
              liveState,
              mutedAgentIds: live.coordinator.mutedAgentIds(presentation.serverId),
              workingFallback: t("mobile.liveActivity.island.taskWorking"),
            });
      // The elapsed timer counts from when agents first started working, and resets once all stop.
      const runningNow = spaceSummary ? spaceSummary.totalRunningCount > 0 : presentation.mode === "working";
      if (!runningNow) workingSinceRef.current = null;
      else workingSinceRef.current ??= Date.now();
      let syncFaceRenders = 0;
      const props = liveActivityView(presentation, {
        t,
        agentColor: (seed, hue) => getAtelierLiveActivityColor(seed, hue, targetBrand),
        avatar,
        spaceSummary,
        workingSince: workingSinceRef.current,
        now: Date.now(),
        unreadAgents: agentsRef.current
          // An agent with its notifications off is not in the island, so it is not in the list.
          .filter(
            (agent) =>
              unread.has(agent.id) &&
              visibleServers.has(agent.serverId) &&
              !live.coordinator.mutedAgentIds(agent.serverId).has(agent.id),
          )
          .map((agent) => ({
            id: agent.id,
            serverId: agent.serverId,
            name: agent.name,
            avatarSeed: agent.avatarSeed,
            avatarHue: agent.avatarHue,
            avatarUrl: agent.avatarUrl ?? null,
            count: Math.max(1, unreadCounts[agent.id] ?? 1),
          })),
        // Only the host that the buttons answer can sign them too.
        actionKey: liveActivityHostKeys(phoneSecret, presentation.serverId).keys.action,
      });
      // The Needs you count (chat cards and pinned cards) of the server the activity shows, in the
      // footer when the view has no other line there.
      const needsYou = attentionItems[presentation.serverId]?.length ?? 0;
      if (props && !props.footer && needsYou > 0)
        props.footer = t("mobile.workspace.needsYou.footer", { count: needsYou });
      if (props === null) {
        // Gate cold-start dismissal on both snapshot and unread/agent readiness so a running
        // activity from a previous launch is not ended before unread replies and snapshots arrive.
        const hasSnapshot = shownOrder.some((serverId) => snapshotServersRef.current.has(serverId));
        const hasOnlineVisibleServer = serversRef.current.some(
          (server) => visibleServers.has(server.id) && server.state === "online",
        );
        const hasVisibleAgents = agentsRef.current.some((agent) => visibleServers.has(agent.serverId));
        const hasUnreadState =
          unreadSyncedRef.current || Object.keys(unreadCounts).length > 0 || hasOnlineVisibleServer;
        const hasAgentState = hasVisibleAgents || hasOnlineVisibleServer;
        const coldStartReady = hasSnapshot && hasUnreadState && hasAgentState;
        if (!coldStartReady && !hasPublishedNonNullRef.current) return;
      } else {
        const hasLocalSignal = receivedTeamEventRef.current || unreadSyncedRef.current || unreadAgentIds.length > 0;
        if (!hasLocalSignal) return;
        hasPublishedNonNullRef.current = true;
      }
      if (avatars.current.size !== keptAvatars.current) keepAvatars();
      const mode = props?.mode ?? null;
      const wait = lastPublish.current.at + BACKGROUND_PUBLISH_INTERVAL_MS - Date.now();
      // A change of mode, such as the end of a turn, is the update that matters most. It never waits.
      if (!force && !foregroundRef.current && mode === lastPublish.current.mode && wait > 0) {
        timer.current = setTimeout(() => publish(), wait);
        return;
      }
      lastPublish.current = { mode, at: Date.now() };
      void syncFor(live.native).show(
        props && fitLiveActivityProps(props),
        foregroundRef.current ? undefined : staleDate.current,
      );

      function avatar(serverId: string, agent: DynamicIslandAgentIdentity, mood: LiveActivityMood): string {
        if (!live) return "";
        // Render at most MAX_SYNC_FACE_RENDERS_PER_PUBLISH uncached Atelier faces synchronously per
        // publish pass so multi-agent updates do not stall the JS thread; defer the rest to the warm queue.
        if (!agent.avatarUrl) {
          const canRenderNow = syncFaceRenders < MAX_SYNC_FACE_RENDERS_PER_PUBLISH;
          const result = resolveFaceFile(serverId, agent, mood, canRenderNow);
          if (result.rendered) syncFaceRenders += 1;
          if (result.deferred) {
            enqueueFaceWarm(serverId, agent, mood, result.key, { priority: true, republish: true });
          } else {
            warmFaceMoods(serverId, agent, mood);
          }
          return result.file;
        }
        const name = photoName(serverId, agent.id, agent.avatarUrl);
        const saved = avatars.current.get(name);
        if (saved !== undefined) return saved ?? "";
        loadPhotoRef.current(serverId, agent.id, agent.avatarUrl);
        return "";
      }
    },
    [live, liveState, syncFor, resolveFaceFile, enqueueFaceWarm, warmFaceMoods, keepAvatars],
  );

  /** Loads agent photos into the App Group with bounded concurrency, then triggers one debounced push update. */
  const drainPhotoQueue = useCallback(() => {
    if (!live || disposed.current) return;
    while (photoInFlightRef.current < PHOTO_LOAD_CONCURRENCY && photoQueueRef.current.length > 0) {
      const task = photoQueueRef.current.shift();
      if (!task) break;
      photoInFlightRef.current += 1;
      void loadAvatarRef
        .current(task.agentId, task.avatarUrl, task.serverId)
        .then((dataUrl) => {
          if (disposed.current) return;
          const file = live.native.saveAvatar(task.name, dataUrl);
          avatars.current.set(task.name, file);
          if (!file) return;
          photosRef.current = { ...photosRef.current, [task.name]: file };
          schedulePushRegisterRef.current(false);
          if (!foregroundRef.current) publish();
          else timer.current ??= setTimeout(publish, PUBLISH_DELAY_MS);
        })
        // Without the photo the activity shows the mode symbol.
        .catch((error: unknown) => {
          supportLog.add(
            "warn",
            "app",
            `Live Activity photo load failed for ${task.agentId}: ${supportLogValue(error)}`,
          );
        })
        .finally(() => {
          photoInFlightRef.current = Math.max(0, photoInFlightRef.current - 1);
          if (photoQueueRef.current.length > 0 && !disposed.current) {
            drainPhotoQueue();
          } else if (
            photoInFlightRef.current === 0 &&
            !disposed.current &&
            avatars.current.size !== keptAvatars.current
          ) {
            keepAvatars();
          }
        });
    }
  }, [live, keepAvatars, publish]);

  const loadPhoto = useCallback(
    (serverId: string, agentId: string, avatarUrl: string) => {
      if (!live || disposed.current) return;
      const name = photoName(serverId, agentId, avatarUrl);
      if (avatars.current.has(name)) return;
      avatars.current.set(name, null);
      photoQueueRef.current.push({ serverId, agentId, avatarUrl, name });
      drainPhotoQueue();
    },
    [live, drainPhotoQueue],
  );
  loadPhotoRef.current = loadPhoto;

  const schedule = useCallback(() => {
    // In the background iOS can suspend the app before a timer fires, and the last event, such as
    // the end of a turn, would never reach the activity. So the background publishes at once.
    if (!foregroundRef.current) publish();
    else timer.current ??= setTimeout(publish, PUBLISH_DELAY_MS);
  }, [publish]);
  scheduleRef.current = schedule;

  const applyTeamEvent = useCallback(
    (serverId: string, event: AgentEvent | TeamRealtimeEvent) => {
      if (!live || !isAgentEvent(event)) return;
      receivedTeamEventRef.current = true;
      if (event.type === "runtime-snapshot") {
        snapshotServersRef.current.add(serverId);
        awaitingResumeSyncRef.current = false;
      } else if (awaitingResumeSyncRef.current && isLiveRuntimeEvent(event)) {
        awaitingResumeSyncRef.current = false;
      }
      // Unread replies come from the host read state, so no server counts its own arrivals.
      live.coordinator.applyEvent({ serverId, event }, serverId);
      schedule();
    },
    [live, schedule],
  );

  // The keys seal host updates and sign the buttons. Each button link is checked with the key of
  // the host that it answers.
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    void loadLiveActivitySecret().then(
      (phoneSecret) => {
        if (cancelled || disposed.current) return;
        setSecret(phoneSecret);
        setLiveActivityLinkKeys((serverId) => liveActivityHostKeys(phoneSecret, serverId).keys.action);
      },
      // Without the keys the activity has no buttons, and only this app updates it.
      (error: unknown) => {
        supportLog.add("warn", "app", `Live Activity secret load failed: ${supportLogValue(error)}`);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [live]);

  // The widget opens the updates of the active host only, with the two keys in its layout. A host
  // that the phone used before cannot update the activity after a change of host.
  // Republish cleanly when the secret loads or the active server switches.
  useEffect(() => {
    if (!live || !secret) return;
    const { t } = currentText();
    const keys = activeServerId ? liveActivityHostKeys(secret, activeServerId).keys : null;
    live.native.setSealKeys(
      keys && { seal: encodeLiveActivityBytes(keys.seal), tag: encodeLiveActivityBytes(keys.tag) },
      unreadableProps(t),
    );
    publish(true);
  }, [live, secret, activeServerId, publish]);

  const applyUnread = useCallback(
    (fromLiveState = false) => {
      if (!live) return;
      const { unreadAgentIds, unreadCounts } = liveState.get();
      if (fromLiveState || unreadAgentIds.length > 0 || Object.keys(unreadCounts).length > 0) {
        unreadSyncedRef.current = true;
      }
      const unread = new Set(unreadAgentIds);
      const retained = new Set(serverIds);
      for (const serverId of snapshotServersRef.current) {
        if (!retained.has(serverId)) snapshotServersRef.current.delete(serverId);
      }
      live.coordinator.retainServers(serverIds);
      for (const serverId of serverIds) {
        live.coordinator.replaceUnreadReplies(
          serverId,
          Object.fromEntries(
            agentsRef.current
              .filter((agent) => agent.serverId === serverId && unread.has(agent.id))
              .map((agent) => [agent.id, Math.max(1, unreadCounts[agent.id] ?? 1)]),
          ),
        );
      }
      schedule();
    },
    [live, liveState, serverIds, schedule],
  );

  // Re-apply unread replies when the agent list populates or changes (e.g., agents arrive after
  // `conversationReads` on cold start) without tearing down the liveState subscription.
  const agentIdsKey = useMemo(() => agents.map((agent) => `${agent.serverId}:${agent.id}`).join("\0"), [agents]);
  useEffect(() => {
    if (!live) return;
    void agentIdsKey;
    applyUnread(false);
  }, [live, agentIdsKey, applyUnread]);

  // Re-check cold-start dismissal readiness when a server finishes initial sync and comes online.
  useEffect(() => {
    if (!live || !onlineServersKey) return;
    schedule();
  }, [live, onlineServersKey, schedule]);

  useEffect(() => {
    if (!live) return;
    // The store changes many times in one turn. Reading it here does not re-render the workspace.
    let shown = liveState.get();
    return liveState.subscribe(() => {
      const next = liveState.get();
      if (next.unreadAgentIds !== shown.unreadAgentIds || next.unreadCounts !== shown.unreadCounts) {
        shown = next;
        applyUnread(true);
        return;
      }
      if (
        next.activityByServer !== shown.activityByServer ||
        next.attentionItems !== shown.attentionItems ||
        next.approvalRequests !== shown.approvalRequests ||
        next.browserRequests !== shown.browserRequests
      ) {
        shown = next;
        schedule();
      }
    });
  }, [live, liveState, applyUnread, schedule]);

  // Republish when spaces, sidebar preferences, channels, decision queue, or workspace face defaults change.
  useEffect(() => {
    if (!live) return;
    return subscribeLiveActivitySpaceBridge(schedule);
  }, [live, schedule]);

  useEffect(() => (live ? onLiveActivityAction(setRequest) : undefined), [live]);

  // A button opens the app, which reconnects first. The answer waits for its server to be online.
  useEffect(() => {
    if (!live || !request || !foreground || !resumed) return;
    const { action, command } = request;
    const server = servers.find((candidate) => candidate.id === action.serverId);
    if (server && server.state !== "online") return;
    setRequest(null);
    // The user removed the server after the activity showed it.
    if (!server) return;
    const perform = () =>
      void performAction(action, post).then(
        () => {
          if (disposed.current) return;
          live.coordinator.resolveAction(action);
          schedule();
        },
        (error: unknown) => {
          if (disposed.current) return;
          const { t, errorMessage } = currentText();
          const [title, fallback] = ACTION_FAILURES[action.type];
          showFailureAlert(error, "other", t(title), errorMessage(error, t(fallback)));
        },
      );
    if (action.type !== "respond-approval" || action.decision !== "accept") {
      perform();
      return;
    }
    // iOS can hide the command on a locked screen, and the tap then unlocks straight into the app.
    // So the user sees the command here before the host runs it. The signed link carries it.
    const { t } = currentText();
    if (!command) {
      showFailureAlert(
        undefined,
        "other",
        t("mobile.liveActivity.error.decision"),
        t("mobile.liveActivity.requestChanged"),
      );
      return;
    }
    Alert.alert(t("mobile.liveActivity.confirm.title"), command, [
      { text: t("mobile.liveActivity.confirm.cancel"), style: "cancel" },
      { text: t("mobile.liveActivity.confirm.approve"), onPress: perform },
    ]);
  }, [live, request, servers, post, schedule, foreground, resumed]);

  // Settings can turn Live Activities off and on. The change shows at once.
  // A subscription, not a hook: the setting must not re-render the workspace.
  const [enabled, setEnabled] = useState(() => {
    const preference = useLiveActivitiesPreference.getState();
    return preference.ready && preference.enabled;
  });
  useEffect(
    () =>
      useLiveActivitiesPreference.subscribe((state, previous) => {
        if (state.ready !== previous.ready || state.enabled !== previous.enabled) {
          setEnabled(state.ready && state.enabled);
          publish();
        }
      }),
    [publish],
  );

  // The notification settings and PushWard delivery mode of each server decide whether the local
  // Live Activity shows it. A change shows at once, and the activity ends when no server that it
  // can show has anything to show.
  // A subscription, not a hook: a change that shows no other server must not re-render the workspace.
  useEffect(() => {
    let muteEnd: ReturnType<typeof setTimeout> | null = null;
    const apply = () => {
      if (muteEnd) clearTimeout(muteEnd);
      muteEnd = null;
      const preference = usePushNotificationPreference.getState();
      let next: ReadonlySet<string> | null = null;
      if (preference.ready) {
        const now = Date.now();
        const settings = serverIds.map(
          (serverId) => [serverId, serverNotificationSetting(preference, serverId)] as const,
        );
        next = new Set(
          settings
            .filter(([serverId, setting]) => isServerPushwardActive(serverId) || !showsInLiveActivity(setting, now))
            .map(([serverId]) => serverId),
        );
        // A timed mute ends with no change of the settings. While iOS suspends the app, the timer
        // waits, and it runs when the app runs again.
        const ends = settings.flatMap(([, setting]) => {
          const until = mutedUntil(setting, now);
          return until !== null && Number.isFinite(until) ? [until] : [];
        });
        if (ends.length > 0) muteEnd = setTimeout(apply, Math.min(Math.min(...ends) - now, MAX_TIMER_MS));
      }
      const current = hiddenRef.current;
      if (next === current || (next && current && sameServers(next, current))) return;
      hiddenRef.current = next;
      setHidden(next);
      publish();
    };
    apply();
    const unsubscribePreference = usePushNotificationPreference.subscribe((state, previous) => {
      if (state.ready !== previous.ready || state.servers !== previous.servers) apply();
    });
    const unsubscribeModes = subscribeNotificationModes(apply);
    return () => {
      unsubscribePreference();
      unsubscribeModes();
      if (muteEnd) clearTimeout(muteEnd);
    };
  }, [serverIds, publish]);

  // The app can be suspended at any moment after it leaves the foreground: publish the stale date now.
  useEffect(() => {
    if (!foreground) {
      wasBackgroundedRef.current = true;
      // Pause rAF-based face warming so iOS background suspension never leaves a stalled frame handle.
      if (faceWarmTimer.current !== null) {
        clearTimeout(faceWarmTimer.current);
        faceWarmTimer.current = null;
      }
      if (faceWarmFrame.current !== null) {
        cancelAnimationFrame(faceWarmFrame.current);
        faceWarmFrame.current = null;
      }
      staleDate.current = new Date(Date.now() + STALE_AFTER_BACKGROUND_MS);
      publish(true);
      return;
    }
    staleDate.current = undefined;
    drainFaceWarmQueue();
    if (!wasBackgroundedRef.current) return;
    wasBackgroundedRef.current = false;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    // The host could update or end the activity while the app was away. Reconcile ActivityKit handles
    // and wait for post-resume snapshot sync instead of publishing stale pre-suspend state immediately.
    sync.current?.forget();
    snapshotServersRef.current.clear();
    awaitingResumeSyncRef.current = true;
  }, [foreground, publish, drainFaceWarmQueue]);

  // The active host gets the push token while the app runs, and a flag when the app goes away.
  // A server that goes offline keeps the token: in the background the app stops its connections,
  // and that is when the host needs the token. The request then fails, and the host also counts the
  // closed connection as away. A host that the Live Activity does not show must not update it.
  const pushServerId =
    live &&
    enabled &&
    pushToken &&
    secret &&
    activeServerId &&
    hidden &&
    !hidden.has(activeServerId) &&
    supportsPush(activeServerId)
      ? activeServerId
      : null;
  // The notification registration tells this host when the activity started.
  useEffect(() => {
    useLiveActivityHost.setState({ serverId: pushServerId, startedAt: pushServerId ? activityStartedAt : null });
    return () => useLiveActivityHost.setState({ serverId: null, startedAt: null });
  }, [pushServerId, activityStartedAt]);
  // The request needs the connection. When it comes back, the phone tells the host again.
  const pushServerOnline = servers.some((server) => server.id === pushServerId && server.state === "online");
  const pushContextRef = useRef({ pushServerId, pushServerOnline, pushToken, secret, foreground });
  pushContextRef.current = { pushServerId, pushServerOnline, pushToken, secret, foreground };

  const sendPushRegistration = useCallback(
    (targetServerId: string, awayOverride?: boolean) => {
      if (!live || disposed.current) return;
      const ctx = pushContextRef.current;
      if (ctx.pushServerId !== targetServerId || !ctx.pushServerOnline || !ctx.pushToken || !ctx.secret) return;
      const serverAgents = agentsRef.current.filter((agent) => agent.serverId === targetServerId);
      const currentPhotos = photosRef.current;
      const away = awayOverride ?? !ctx.foreground;
      const registration: LiveActivityPushRegistration = {
        serverId: targetServerId,
        token: ctx.pushToken,
        environment: pushEnvironment(),
        secret: encodeLiveActivityBytes(liveActivityHostKeys(ctx.secret, targetServerId).secret),
        locale: currentLocale(),
        away,
        photos: serverAgents.flatMap((agent) => {
          const file = agent.avatarUrl
            ? currentPhotos[photoName(targetServerId, agent.id, agent.avatarUrl)]
            : undefined;
          return file ? [{ agentId: agent.id, file }] : [];
        }),
      };
      const key = JSON.stringify(registration);
      void enqueueRegistration(async () => {
        const latest = pushContextRef.current;
        if (
          disposed.current ||
          latest.pushServerId !== targetServerId ||
          !latest.pushServerOnline ||
          registered.current?.key === key
        ) {
          return;
        }
        // Recorded before the request, so a change of host or a sign-out during it queues its removal.
        registered.current = { serverId: targetServerId, key: "" };
        try {
          await postRef.current(targetServerId, LIVE_ACTIVITY_PUSH_ROUTES.register, { ...registration });
        } catch (error: unknown) {
          // The activity then shows its last state until the retry succeeds or the app returns.
          supportLog.add(
            "warn",
            "connection",
            `Live Activity push register failed for ${targetServerId}: ${supportLogValue(error)}`,
          );
          const attempt = registerRetryAttempt.current;
          const retryCtx = pushContextRef.current;
          if (
            !disposed.current &&
            retryCtx.pushServerId === targetServerId &&
            retryCtx.pushServerOnline &&
            attempt < REGISTER_RETRY_DELAYS_MS.length
          ) {
            registerRetryAttempt.current = attempt + 1;
            const delay =
              REGISTER_RETRY_DELAYS_MS[attempt] ?? REGISTER_RETRY_DELAYS_MS[REGISTER_RETRY_DELAYS_MS.length - 1];
            if (registerRetryTimer.current !== null) clearTimeout(registerRetryTimer.current);
            registerRetryTimer.current = setTimeout(() => {
              registerRetryTimer.current = null;
              sendPushRegistration(targetServerId);
            }, delay);
          }
          return;
        }
        registerRetryAttempt.current = 0;
        if (registerRetryTimer.current !== null) {
          clearTimeout(registerRetryTimer.current);
          registerRetryTimer.current = null;
        }
        if (
          !disposed.current &&
          pushContextRef.current.pushServerId === targetServerId &&
          registered.current?.serverId === targetServerId
        ) {
          registered.current = { serverId: targetServerId, key };
        }
      });
    },
    [live, enqueueRegistration],
  );

  const schedulePushRegister = useCallback(
    (immediate = false, awayOverride?: boolean) => {
      const ctx = pushContextRef.current;
      if (!live || disposed.current || !ctx.pushServerId || !ctx.pushServerOnline || !ctx.pushToken || !ctx.secret) {
        return;
      }
      const targetServerId = ctx.pushServerId;
      if (pushRegisterTimer.current !== null) {
        clearTimeout(pushRegisterTimer.current);
        pushRegisterTimer.current = null;
      }
      if (immediate) {
        sendPushRegistration(targetServerId, awayOverride);
        return;
      }
      pushRegisterTimer.current = setTimeout(() => {
        pushRegisterTimer.current = null;
        sendPushRegistration(targetServerId, awayOverride);
      }, PUSH_REGISTER_DEBOUNCE_MS);
    },
    [live, sendPushRegistration],
  );
  schedulePushRegisterRef.current = schedulePushRegister;

  useEffect(() => {
    if (!live) return;
    if (pushRegisterTimer.current !== null) {
      clearTimeout(pushRegisterTimer.current);
      pushRegisterTimer.current = null;
    }
    if (registerRetryTimer.current !== null) {
      clearTimeout(registerRetryTimer.current);
      registerRetryTimer.current = null;
    }
    registerRetryAttempt.current = 0;
    const previous = registered.current;
    if (previous && previous.serverId !== pushServerId) {
      registered.current = null;
      // The host also forgets it when the session ends, so a failed request leaves nothing behind.
      void enqueueRegistration(() => postRef.current(previous.serverId, LIVE_ACTIVITY_PUSH_ROUTES.remove, {}));
    }
    // A host that restarts keeps registrations in memory only, so a new connection registers again.
    if (!pushServerOnline && registered.current) registered.current = { ...registered.current, key: "" };
    if (!pushServerId || !pushServerOnline || !pushToken || !secret) return;
    // Register right away with cached photos; newly downloaded photos trigger one debounced update.
    // Atelier face avatars render lazily when an agent actually enters Live Activity.
    schedulePushRegister(true);
    return () => {
      if (pushRegisterTimer.current !== null) {
        clearTimeout(pushRegisterTimer.current);
        pushRegisterTimer.current = null;
      }
      if (registerRetryTimer.current !== null) {
        clearTimeout(registerRetryTimer.current);
        registerRetryTimer.current = null;
      }
    };
  }, [live, pushServerId, pushServerOnline, pushToken, secret, enqueueRegistration, schedulePushRegister]);

  // Queue custom photo downloads for the active push server once its agent roster arrives,
  // and run deferred App Group cleanup once all active server avatars are resolved.
  useEffect(() => {
    if (!live || !pushServerId || !pushServerOnline || !pushToken || !secret) return;
    void agentIdsKey;
    for (const agent of agentsRef.current) {
      if (agent.serverId === pushServerId && agent.avatarUrl) {
        loadPhoto(pushServerId, agent.id, agent.avatarUrl);
      }
    }
    if (avatars.current.size !== keptAvatars.current) keepAvatars();
  }, [live, pushServerId, pushServerOnline, pushToken, secret, agentIdsKey, loadPhoto, keepAvatars]);

  // Update the host immediately when the app moves between foreground and background.
  useEffect(() => {
    schedulePushRegister(true, !foreground);
  }, [foreground, schedulePushRegister]);

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (pushRegisterTimer.current !== null) clearTimeout(pushRegisterTimer.current);
      pushRegisterTimer.current = null;
      if (registerRetryTimer.current !== null) clearTimeout(registerRetryTimer.current);
      registerRetryTimer.current = null;
      if (faceWarmTimer.current !== null) clearTimeout(faceWarmTimer.current);
      faceWarmTimer.current = null;
      if (faceWarmFrame.current !== null) {
        cancelAnimationFrame(faceWarmFrame.current);
        faceWarmFrame.current = null;
      }
      registerRetryAttempt.current = 0;
      photoQueueRef.current = [];
      faceWarmQueueRef.current = [];
      faceWarmQueuedKeysRef.current.clear();
      warmedFacesRef.current.clear();
      // Sign-out removes the workspace. The activity must not keep its agents, messages, and actions,
      // and the host of that workspace must not update the next one.
      resetLiveActivityActions();
      const previous = registered.current;
      registered.current = null;
      if (previous) {
        void enqueueRegistration(() => postRef.current(previous.serverId, LIVE_ACTIVITY_PUSH_ROUTES.remove, {}));
      }
      void resetLiveActivitySecret().catch(() => undefined);
      if (!live) return;
      live.native.removeAvatars(new Set());
      // The files are gone, so the next mount draws and loads them again. Fast Refresh keeps the refs.
      avatars.current.clear();
      keptAvatars.current = 0;
      photosRef.current = {};
      receivedTeamEventRef.current = false;
      snapshotServersRef.current.clear();
      unreadSyncedRef.current = false;
      hasPublishedNonNullRef.current = false;
      wasBackgroundedRef.current = false;
      awaitingResumeSyncRef.current = false;
      void syncFor(live.native).show(null);
    };
  }, [live, syncFor, enqueueRegistration]);

  return applyTeamEvent;
}

/** The view the widget shows when it cannot open a host update, such as after sign-out. */
function unreadableProps(t: MobileTranslate): AgentLiveActivityProps {
  return {
    mode: "working",
    label: t("mobile.liveActivity.stale.label"),
    symbol: "sparkles",
    tint: "#8E8E93",
    title: t("mobile.liveActivity.appName"),
    detail: t("mobile.liveActivity.stale.detail"),
    compact: "",
    compactTint: "#8E8E93",
    footer: "",
    detailLines: 2,
    detailMarkdown: false,
    rows: [],
    avatar: "",
    tapUrl: LIVE_ACTIVITY_LIST_URL,
    buttons: [],
    agents: [],
    agentCount: 0,
    listUrl: LIVE_ACTIVITY_LIST_URL,
    moreLabel: "",
    appName: t("mobile.liveActivity.appName"),
    staleLabel: t("mobile.liveActivity.stale.label"),
    staleDetail: t("mobile.liveActivity.stale.detail"),
  };
}

/** The Alert title and the fallback message for an action that the host did not accept. */
const ACTION_FAILURES: Record<LiveActivityAction["type"], readonly [MobileTextKey, MobileTextKey]> = {
  "open-agent": ["mobile.liveActivity.error.openChat", "mobile.liveActivity.error.openChatFallback"],
  "open-failure": ["mobile.liveActivity.error.clearFailure", "mobile.liveActivity.error.clearFailureFallback"],
  "answer-prompt": ["mobile.liveActivity.error.answer", "mobile.liveActivity.error.answerFallback"],
  "respond-approval": ["mobile.liveActivity.error.decision", "mobile.liveActivity.error.decisionFallback"],
};

function performAction(
  action: LiveActivityAction,
  post: (serverId: string, path: string, body: TeamProtocolV2Json) => Promise<void>,
): Promise<void> {
  switch (action.type) {
    case "open-agent":
      return Promise.resolve();
    case "open-failure":
      return post(action.serverId, TEAM_API_ROUTES.agent.failuresAcknowledge(action.agentId), {
        turnId: action.turnId,
      });
    case "answer-prompt":
      return post(action.serverId, TEAM_API_ROUTES.respond.prompt, {
        requestId: action.requestId,
        answers: action.answers,
      });
    case "respond-approval":
      return post(action.serverId, TEAM_API_ROUTES.respond.approval, {
        requestId: action.requestId,
        decision: action.decision,
      });
  }
}

/** The picture name of an agent photo. It changes with the photo version. */
function photoName(serverId: string, agentId: string, avatarUrl: string): string {
  return liveActivityFileName([serverId, agentId, avatarVersion(avatarUrl)]);
}

function avatarVersion(avatarUrl: string): string {
  try {
    return new URL(avatarUrl).searchParams.get("v") ?? "";
  } catch {
    // The host sends a URL. Without a version, the photo is not loaded again after a change.
    return "";
  }
}

function sameServers(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((serverId) => right.has(serverId));
}

function isAgentEvent(event: AgentEvent | TeamRealtimeEvent): event is AgentEvent {
  return (
    event.type !== "team-identity" &&
    event.type !== "team-presence" &&
    event.type !== "team-direct-message" &&
    event.type !== "team-direct-typing"
  );
}

/** Live runtime events that prove post-resume host state is streaming again. */
function isLiveRuntimeEvent(event: AgentEvent): boolean {
  switch (event.type) {
    case "runtime-snapshot":
    case "conversation":
    case "conversation-delta":
    case "turn-started":
    case "turn-progress":
    case "turn-completed":
    case "prompt":
    case "approval":
    case "agent-input-resolved":
    case "browser-takeover-requested":
    case "browser-takeover-resolved":
      return true;
    default:
      return false;
  }
}
