import type { AgentAttentionItem } from "@openbot/contracts/ipc";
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
  cancelNeedsYouReminders,
  NEEDS_YOU_ACTIONS,
  needsYouReminderData,
  scheduleNeedsYouReminders,
} from "@/features/needs-you/model/needs-you-reminders";
import { writeQuietHoursFile } from "@/features/needs-you/model/quiet-hours-file";
import {
  mutedUntil,
  registeredSound,
  serverNotificationSetting,
  usePushNotificationPreference,
} from "@/features/settings/model/push-notifications";
import { useAllAttentionItems } from "@/features/workspace/components/use-live-workspace";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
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
  const foreground = useAppForeground();
  const [away, setAway] = useState<ReadonlyMap<string, AwayRead>>(new Map());
  const lastBadgeRef = useRef<number | null>(null);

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

  // Keep the native quiet-hours file aligned when switching between already-loaded servers.
  useEffect(() => {
    const known = away.get(activeServerId);
    if (known) writeQuietHours(known.state);
  }, [activeServerId, away]);

  // The owner's quiet hours and focus on each server, for the times of the reminders.
  useEffect(() => {
    if (!foreground || !onlineIds) return;
    let current = true;
    for (const serverId of onlineIds.split("\n")) {
      const known = away.get(serverId);
      if (known && Date.now() - known.at < OWNER_AWAY_REFRESH_MS) continue;
      void actions.loadOwnerAway(serverId).then((state) => {
        if (!current) return;
        setAway((all) => new Map(all).set(serverId, { state, at: Date.now() }));
        // The notification extension reads one file: the quiet hours of the server in use.
        if (serverId === activeServerId) writeQuietHours(state);
      });
    }
    return () => {
      current = false;
    };
  }, [onlineIds, foreground, activeServerId, actions, away]);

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
      const waiting = servers.filter((serverId) => all[serverId] === undefined);
      const plan = servers
        .flatMap((serverId) => {
          const list = all[serverId];
          const setting = serverNotificationSetting(preference, serverId);
          if (!list || setting.level === "nothing" || mutedUntil(setting, now) !== null) return [];
          const state = away.get(serverId)?.state ?? null;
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
  }, [all, serverIds, preference, away, read]);

  useNeedsYouActions(activeServerId);
  return null;
}

interface AwayRead {
  state: OwnerAwayState | null;
  at: number;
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
    const openChat = () =>
      whenUnlocked(() => router.navigate({ pathname: "/chat/[agentId]", params: { agentId: data.agentId } }));
    if (action === NEEDS_YOU_ACTIONS.sendBack) {
      // A send-back needs a note: Today (fork hosts) or the legacy Needs you list asks for it.
      const route = readRef.current().isForkHost(data.serverId) ? "/(app)/(tabs)/today" : "/needs-you";
      whenUnlocked(() => router.navigate(route));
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
