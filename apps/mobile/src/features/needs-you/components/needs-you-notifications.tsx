import { type AgentAttentionItem, canAdministerServer } from "@openbot/contracts/ipc";
import type { OwnerAwayState } from "@openbot/contracts/team-protocol/owner-away-v1";
import {
  NEEDS_YOU_REMINDER_LIMIT,
  NEEDS_YOU_REMINDER_PREFIX,
  planNeedsYouReminders,
} from "@openbot/team-client/needs-you-reminders";
import { answerTicket, ticketAnswers, ticketMessage } from "@openbot/team-client/ticket-answers";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { whenUnlocked } from "@/features/app-lock/model/app-lock";
import {
  notifyLiveActivityAppearanceChanged,
  notifyLiveActivityChannelsChanged,
  registerLiveActivityStores,
  setLiveActivityDecisions,
} from "@/features/live-activity/model/live-activity-space-bridge";
import {
  cancelNeedsYouReminders,
  NEEDS_YOU_ACTIONS,
  needsYouReminderData,
  scheduleNeedsYouReminders,
} from "@/features/needs-you/model/needs-you-reminders";
import { writeQuietHoursFile } from "@/features/needs-you/model/quiet-hours-file";
import { useDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { useOwnerAway } from "@/features/owner-away/model/use-owner-away";
import {
  isPushwardDeliveryActive,
  retainNotificationModeServers,
  setServerNotificationModes,
  syncServerNotificationModes,
  useAllServerNotificationModes,
} from "@/features/push-notifications/model/notification-modes-store";
import {
  mutedUntil,
  registeredSound,
  serverNotificationSetting,
  usePushNotificationPreference,
} from "@/features/settings/model/push-notifications";
import { useAllAttentionItems } from "@/features/workspace/components/use-live-workspace";
import { getWorkspaceAppearance, useWorkspaceAppearance } from "@/features/workspace/components/workspace-theme-sync";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { openAgentChat, pushGuarded } from "@/shared/lib/app-navigation";
import { currentText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

/** The owner's quiet hours change seldom; the phone reads them again after this long. */
const OWNER_AWAY_REFRESH_MS = 15 * 60_000;
/** Many list changes in a short time make one new plan. */
const PLAN_DELAY_MS = 1_500;
/** How long an action button waits for the host's list after it opened the app. */
const ACTION_WAIT_MS = 20_000;

/**
 * Keeps the phone's Needs you reminders in step with the host's list, and answers a pinned card from
 * a reminder's button. It renders nothing.
 */
export function NeedsYouNotifications() {
  const all = useAllAttentionItems();
  const activeServerId = useMobileWorkspaceSelector((workspace) => workspace.activeServer.id);
  // The ids of every server, and of the online ones, as text, so the effects run only when they change.
  const serverIds = useMobileWorkspaceSelector((workspace) => workspace.servers.map((server) => server.id).join("\n"));
  const onlineIds = useMobileWorkspaceSelector((workspace) =>
    workspace.servers
      .filter((server) => server.state === "online")
      .map((server) => server.id)
      .join("\n"),
  );
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const preference = usePushNotificationPreference();
  const notificationModesByServer = useAllServerNotificationModes();
  const activeAppearance = useWorkspaceAppearance(activeServerId);
  const foreground = useAppForeground();
  const activeOwnerAway = useOwnerAway(activeServerId, { poll: false });
  const activeDecisionQueue = useDecisionQueue(activeServerId, { poll: false });
  const [awayByServer, setAwayByServer] = useState<ReadonlyMap<string, OwnerAwayState | null>>(() => new Map());
  const awayFetchedAtRef = useRef(new Map<string, number>());
  const awayInFlightRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const lastBadgeRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Bridge workspace stores and the active decision queue into `useLiveActivity`.
  useEffect(
    () =>
      registerLiveActivityStores({
        spacesStore: actions.spacesStore,
        sidebarStore: actions.sidebarStore,
        channelStore: actions.channelStore,
        conversationStore: actions.conversationStore,
        readWorkspaceAppearance: getWorkspaceAppearance,
      }),
    [actions.channelStore, actions.conversationStore, actions.sidebarStore, actions.spacesStore],
  );

  useEffect(() => {
    if (activeAppearance === undefined) return;
    notifyLiveActivityAppearanceChanged();
  }, [activeAppearance]);

  useEffect(
    () => actions.channelStore.subscribe(activeServerId, notifyLiveActivityChannelsChanged),
    [actions.channelStore, activeServerId],
  );

  useEffect(() => {
    setLiveActivityDecisions(activeServerId, activeDecisionQueue.all);
  }, [activeDecisionQueue.all, activeServerId]);

  // Keep the cached per-server notification modes pruned to known servers and synced on connect.
  useEffect(() => {
    retainNotificationModeServers(serverIds ? serverIds.split("\n") : []);
  }, [serverIds]);

  useEffect(() => {
    if (!onlineIds) return;
    const workspace = read();
    for (const serverId of onlineIds.split("\n")) {
      if (!serverId) continue;
      if (workspace.isForkHost(serverId)) {
        void syncServerNotificationModes(serverId, actions.teamApi);
      } else {
        setServerNotificationModes(serverId, null);
      }
    }
  }, [actions.teamApi, onlineIds, read]);

  // Sync the app icon badge with the total Needs you attention count across all servers (0 clears it).
  useEffect(() => {
    const servers = serverIds ? serverIds.split("\n") : [];
    let totalCount = 0;
    for (const serverId of servers) {
      totalCount += all[serverId]?.length ?? 0;
    }
    if (lastBadgeRef.current === totalCount) return;
    lastBadgeRef.current = totalCount;
    void Notifications.setBadgeCountAsync(totalCount).catch(() => {
      // Allow the next state change to retry updating the app icon badge.
      if (lastBadgeRef.current === totalCount) lastBadgeRef.current = null;
    });
  }, [all, serverIds]);

  // Keep the native quiet-hours file aligned when switching servers or receiving fresh active state.
  useEffect(() => {
    if (activeOwnerAway.state) {
      writeQuietHours(activeOwnerAway.state);
      return;
    }
    if (activeOwnerAway.unsupported) {
      writeQuietHours(null);
      return;
    }
    if (awayByServer.has(activeServerId)) {
      writeQuietHours(awayByServer.get(activeServerId) ?? null);
    }
  }, [activeOwnerAway.state, activeOwnerAway.unsupported, activeServerId, awayByServer]);

  // Read quiet hours for non-active online servers without re-fetching the active server or cancelling siblings.
  useEffect(() => {
    if (!foreground || !onlineIds) return;
    const now = Date.now();
    const knownServers = read().servers;
    for (const serverId of onlineIds.split("\n")) {
      if (serverId === activeServerId) continue;
      if (awayInFlightRef.current.has(serverId)) continue;
      const fetchedAt = awayFetchedAtRef.current.get(serverId);
      if (fetchedAt !== undefined && now - fetchedAt < OWNER_AWAY_REFRESH_MS) continue;
      const server = knownServers.find((candidate) => candidate.id === serverId);
      if (server && !canAdministerServer(server.role)) continue;
      awayInFlightRef.current.add(serverId);
      void actions
        .loadOwnerAway(serverId)
        .then((state) => {
          awayFetchedAtRef.current.set(serverId, Date.now());
          if (!mountedRef.current) return;
          setAwayByServer((previous) =>
            previous.get(serverId) === state ? previous : new Map(previous).set(serverId, state),
          );
        })
        .catch(() => undefined)
        .finally(() => {
          awayInFlightRef.current.delete(serverId);
        });
    }
  }, [onlineIds, foreground, activeServerId, actions, read]);

  // The plan follows the lists: an answered item loses its reminders, a new one gets them.
  useEffect(() => {
    if (!preference.ready) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      if (!preference.enabled || preference.permission === "denied") {
        void cancelNeedsYouReminders().catch(() => undefined);
        return;
      }
      const servers = serverIds ? serverIds.split("\n") : [];
      // Before a host sends its list, the phone keeps the reminders it has for it, also the extension's.
      // Never keep local reminders for servers routed through PushWard.
      const waiting = servers.filter(
        (serverId) => all[serverId] === undefined && !isPushwardDeliveryActive(notificationModesByServer.get(serverId)),
      );
      const plan = servers
        .flatMap((serverId) => {
          if (isPushwardDeliveryActive(notificationModesByServer.get(serverId))) return [];
          const list = all[serverId];
          const setting = serverNotificationSetting(preference, serverId);
          if (!list || setting.level === "nothing" || mutedUntil(setting, now) !== null) return [];
          const state = serverId === activeServerId ? activeOwnerAway.state : (awayByServer.get(serverId) ?? null);
          return planNeedsYouReminders({
            items: list.map((item) => ({ serverId, item })),
            now,
            quietHours: state?.settings.quietHours ?? null,
            focusUntil: state?.focusUntil ?? null,
            // Quiet hours without a zone follow the server's zone.
            localTimeZone: state?.systemTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
        })
        .sort((left, right) => left.at - right.at)
        .slice(0, NEEDS_YOU_REMINDER_LIMIT);
      const agentName = (serverId: string, agentId: string) =>
        read().agents.find((agent) => agent.serverId === serverId && agent.id === agentId)?.name ??
        currentText().t("mobile.workspace.needsYou.unknownAgent");
      const sound = registeredSound(preference);
      const keep = (id: string) =>
        waiting.some((serverId) => id.startsWith(`${NEEDS_YOU_REMINDER_PREFIX}${serverId}:`));
      void scheduleNeedsYouReminders(plan, agentName, sound === "none" ? null : sound, keep).catch(() => undefined);
    }, PLAN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    all,
    serverIds,
    preference,
    activeServerId,
    activeOwnerAway.state,
    awayByServer,
    read,
    notificationModesByServer,
  ]);

  useNeedsYouActions(activeServerId);
  return null;
}

function writeQuietHours(state: OwnerAwayState | null): void {
  try {
    const quiet = state?.settings.quietHours;
    // A zone of null is the server's zone.
    writeQuietHoursFile(quiet ? { ...quiet, timeZone: quiet.timeZone ?? state?.systemTimezone ?? null } : null);
  } catch {
    // Without the file, the extension's reminders do not wait for quiet hours; the app's do.
  }
}

/** The responses already handled, so a remount does not answer twice. */
const handled = new Set<string>();

/**
 * Answers a pinned card from a reminder's button. The button opened the app after the phone was
 * unlocked; the app waits for the host's list, checks that the card still waits, and answers it as
 * the card in the app does. A card that is gone (answered on another device) opens its chat instead.
 */
function useNeedsYouActions(activeServerId: string) {
  const response = Notifications.useLastNotificationResponse();
  const actions = useMobileWorkspaceActions();
  const read = useMobileWorkspaceReader();
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    if (!response) return;
    const action = response.actionIdentifier;
    if (
      action === Notifications.DEFAULT_ACTION_IDENTIFIER ||
      action === NEEDS_YOU_ACTIONS.open ||
      !Object.values(NEEDS_YOU_ACTIONS).some((known) => known === action)
    )
      return;
    const key = `${response.notification.request.identifier}:${action}`;
    if (handled.has(key)) return;
    handled.add(key);
    const data = needsYouReminderData(response.notification.request.content.data);
    if (!data) return;
    // A reminder of another server opens that server, then answers there.
    if (data.serverId !== activeServerId) actions.selectServer(data.serverId);
    const openChat = () => whenUnlocked(() => openAgentChat(data.agentId));
    if (action === NEEDS_YOU_ACTIONS.sendBack) {
      // A send-back needs a note: Today (fork hosts) or the legacy Needs you list asks for it.
      if (readRef.current().isForkHost(data.serverId)) {
        whenUnlocked(() => router.navigate("/(app)/(tabs)/today"));
      } else {
        whenUnlocked(() => pushGuarded("/needs-you", "sheet:needs-you"));
      }
      return;
    }
    void (async () => {
      const item = await waitForItem(
        () => readRef.current().liveState.get().attentionItems[data.serverId],
        data.requestId,
      );
      if (!item) {
        openChat();
        return;
      }
      const { t } = currentText();
      const answers = ticketAnswers(item, t);
      const choice =
        action === NEEDS_YOU_ACTIONS.decline
          ? answers.secondary && {
              answer: answers.secondary.answer(""),
              verdict: answers.secondary.verdict,
              decision: answers.secondary.decision,
            }
          : answers.primary && {
              answer: answers.primary.answer,
              verdict: answers.primary.verdict,
              decision: answers.primary.decision,
            };
      if (!choice) {
        openChat();
        return;
      }
      const port = {
        messageId: () => Crypto.randomUUID(),
        sendAgentMessage: ({
          agentId,
          text,
          clientMessageId,
        }: {
          agentId: string;
          text: string;
          clientMessageId: string;
        }) => actions.sendMessage(agentId, text, [], null, data.serverId, clientMessageId),
        agent: {
          respondToPrompt: (input: { requestId: string | number; answers: Record<string, string[]> }) =>
            actions.respondToTaskPrompt(input, data.serverId),
        },
      };
      try {
        await answerTicket(
          port,
          item,
          ticketMessage(item, choice.answer, t),
          choice.answer,
          choice.verdict,
          choice.decision,
        );
      } finally {
        // The chat shows the answer, or the card again when it did not go.
        openChat();
      }
    })();
  }, [response, activeServerId, actions]);
}

/** The item with this request once the host's list has it, or `null` when it does not come in time. */
function waitForItem(
  list: () => readonly AgentAttentionItem[] | undefined,
  requestId: string,
): Promise<AgentAttentionItem | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const items = list();
      if (items !== undefined) {
        resolve(items.find((item) => String(item.requestId) === requestId) ?? null);
        return;
      }
      if (Date.now() - started > ACTION_WAIT_MS) {
        resolve(null);
        return;
      }
      setTimeout(check, 500);
    };
    check();
  });
}
