import type { RoutineCalendarRoutine, RoutineCalendarRun, RoutineCalendarRunStatus } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import {
  addCalendarDays,
  addCalendarMonths,
  type CalendarDay,
  calendarDayDate,
  calendarDayOf,
  calendarDays,
  calendarMonthStart,
  calendarWeekStart,
} from "@openbot/team-client/routine-calendar-dates";
import { useQueries } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CirclePause from "lucide-react-native/icons/circle-pause";
import Plus from "lucide-react-native/icons/plus";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useChannels } from "@/features/channels/components/use-channels";
import { DAY_STRIP_LENGTH, DayStrip } from "@/features/servers/components/day-strip";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { LargeTitleScrollView } from "@/shared/components/large-title";
import { MenuView } from "@/shared/components/menu-view";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const DAY = 86_400_000;
/** As on desktop: a week day shows this many runs. The rest are one step away, in the day view. */
const WEEK_DAY_LIMIT = 4;
const UPCOMING_LIMIT = 6;
const AVATAR_LIMIT = 3;
const AVATAR_SIZE = 26;
/** The grouped content of the settings sheets, under the big header. */
const PAGE_CONTENT = "gap-7 px-4 pt-3";

type CalendarView = "week" | "day" | "month";

/** As on desktop: `active` or `paused` before a run, `completed` or `failed` after it. */
type RunStatus = "active" | "paused" | "failed" | "completed";

const STATUS_LABEL = {
  active: "mobile.server.routines.status.active",
  paused: "mobile.server.routines.status.paused",
  failed: "mobile.server.routines.status.failed",
  completed: "mobile.server.routines.status.completed",
} as const satisfies Record<RunStatus, MobileTextKey>;

const VIEW_LABEL = {
  day: "mobile.server.routines.viewDay",
  week: "mobile.server.routines.viewWeek",
  month: "mobile.agent.record.month",
} as const satisfies Record<CalendarView, MobileTextKey>;

interface Entry {
  run: RoutineCalendarRun;
  routine: RoutineCalendarRoutine;
  status: RunStatus;
  day: CalendarDay;
  agents: MobileAgent[];
  owner: string | undefined;
}

/** Before a run, the routine state says what happens; after it, the outcome does. */
function runStatus(status: RoutineCalendarRunStatus, routineActive: boolean): RunStatus {
  switch (status) {
    case "scheduled":
      return routineActive ? "active" : "paused";
    case "queued":
    case "running":
      return "active";
    case "succeeded":
    case "cancelled":
      return "completed";
    case "failed":
    case "interrupted":
    case "needs-attention":
      return "failed";
  }
}

/**
 * The runs of the shown days in instants. A calendar day in the viewer's zone can start up to 14 hours
 * either side of UTC midnight, so each end takes one more day; the list drops the days it does not show.
 */
function rangeAround(first: CalendarDay, last: CalendarDay) {
  return {
    from: new Date(Date.parse(first) - DAY).toISOString(),
    to: new Date(Date.parse(last) + 2 * DAY).toISOString(),
  };
}

function monthWeekStarts(monthStart: CalendarDay): CalendarDay[] {
  const nextMonth = addCalendarMonths(monthStart, 1);
  const monthEnd = addCalendarDays(nextMonth, -1);
  const firstWeek = calendarWeekStart(monthStart, 1);
  const lastWeek = calendarWeekStart(monthEnd, 1);
  const result: CalendarDay[] = [];
  for (let week = firstWeek; week <= lastWeek; week = addCalendarDays(week, 7)) {
    result.push(week);
  }
  return result;
}

export function ServerRoutinesScreen() {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const foreground = String(useCSSVariable("--openbot-text-primary"));
  const accent = String(useCSSVariable("--openbot-accent"));
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const queryScope = useQueryScope();
  const { servers, agents, loadRoutineCalendar } = useMobileWorkspace();
  const { channels } = useChannels(serverId);
  const server = servers.find((item) => item.id === serverId);
  const online = server?.state === "online";
  const serverAgentsList = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [now, setNow] = useState(() => new Date());
  const today = calendarDayOf(now, timeZone);
  const [view, setView] = useState<CalendarView>("week");
  const [anchor, setAnchor] = useState(today);
  // The first of the seven days on screen. A swipe stops on any day, not only on a Monday.
  const [start, setStart] = useState(() => calendarWeekStart(today, 1));
  const [addAgentPickerOpen, setAddAgentPickerOpen] = useState(false);

  const shownDays = calendarDays(start, DAY_STRIP_LENGTH);
  const lastDay = shownDays.at(-1) ?? start;
  const monthStart = calendarMonthStart(anchor);
  const monthWeeks = useMemo(() => monthWeekStarts(monthStart), [monthStart]);
  const monthGridDays = useMemo(
    () => calendarDays(monthWeeks[0] ?? calendarWeekStart(monthStart, 1), monthWeeks.length * 7),
    [monthStart, monthWeeks],
  );
  const days = view === "week" ? shownDays : [anchor];

  // Runs load by calendar week, so a swipe of one day asks the host only when it reaches a new week.
  // In month view, load every calendar week overlapping the visible month grid.
  const firstWeek = calendarWeekStart(start, 1);
  const lastWeek = calendarWeekStart(lastDay, 1);
  const neededWeeks = view === "month" ? monthWeeks : firstWeek === lastWeek ? [firstWeek] : [firstWeek, lastWeek];
  const loadedWeeks =
    view === "month" ? monthWeeks : [addCalendarDays(firstWeek, -7), ...neededWeeks, addCalendarDays(lastWeek, 7)];
  const weeks = useQueries({
    queries: loadedWeeks.map((weekStart) => {
      const range = rangeAround(weekStart, addCalendarDays(weekStart, 6));
      return {
        queryKey: queryKeys.serverRoutines(queryScope, serverId, range.from, range.to),
        enabled: online,
        retry: false,
        // Host events refresh a week; a swipe back to a loaded week does not ask the host again.
        staleTime: 60_000,
        queryFn: () => loadRoutineCalendar(range, serverId),
      };
    }),
  });
  const needed = view === "month" ? weeks : weeks.slice(1, 1 + neededWeeks.length);
  const neededData = needed.flatMap((week) => (week.data ? [week.data] : []));
  const ready = neededData.length === needed.length;

  // A planned run that passes without a result keeps its place; the clock only moves "now".
  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(clock);
  }, []);

  // A few weeks of runs: building the list on each render costs less than keeping it in step.
  const entries = (() => {
    const routines = new Map<string, RoutineCalendarRoutine>();
    const runs: RoutineCalendarRun[] = [];
    // Each loaded range reaches into the next week, so a run counts only in the week of its own day.
    loadedWeeks.forEach((weekStart, index) => {
      const data = weeks[index]?.data;
      if (!data) return;
      for (const routine of data.routines) routines.set(routine.id, routine);
      const ownDays = new Set(calendarDays(weekStart, 7));
      for (const run of data.runs) if (ownDays.has(calendarDayOf(new Date(run.at), timeZone))) runs.push(run);
    });
    const serverAgents = new Map(serverAgentsList.map((agent) => [agent.id, agent]));
    const channelById = new Map(channels.map((channel) => [channel.id, channel]));
    return runs
      .flatMap((run): Entry[] => {
        const routine = routines.get(run.routineId);
        if (!routine) return [];
        const channel = routine.owner.kind === "channel" ? channelById.get(routine.owner.channelId) : undefined;
        const agentIds =
          routine.owner.kind === "agent"
            ? [routine.owner.agentId]
            : (channel?.members.map((member) => member.agentId) ?? []);
        const runAgents = agentIds.flatMap((id) => serverAgents.get(id) ?? []);
        return [
          {
            run,
            routine,
            status: runStatus(run.status, routine.active),
            day: calendarDayOf(new Date(run.at), timeZone),
            agents: runAgents,
            owner: routine.owner.kind === "agent" ? runAgents[0]?.name : channel?.name,
          },
        ];
      })
      .sort((left, right) => Date.parse(left.run.at) - Date.parse(right.run.at));
  })();

  const entriesByDay = new Map<CalendarDay, Entry[]>();
  for (const entry of entries) {
    const list = entriesByDay.get(entry.day);
    if (list) list.push(entry);
    else entriesByDay.set(entry.day, [entry]);
  }
  const countByDay = new Map([...entriesByDay].map(([day, list]) => [day, list.length]));
  const failedDaySet = new Set(entries.filter((entry) => entry.status === "failed").map((entry) => entry.day));
  const upcoming = entries
    .filter((entry) => entry.status === "active" && Date.parse(entry.run.at) >= now.getTime())
    .slice(0, UPCOMING_LIMIT);

  const dayText = (day: CalendarDay, options: Intl.DateTimeFormatOptions) =>
    format.date(calendarDayDate(day), { ...options, timeZone: "UTC" });
  const longDay = (day: CalendarDay) => dayText(day, { weekday: "long", month: "long", day: "numeric" });
  const dayTitle = (day: CalendarDay) =>
    day === today ? t("mobile.server.routines.todayTitle", { day: longDay(day) }) : longDay(day);
  const timeText = (at: string) => format.date(new Date(at), { hour: "numeric", minute: "2-digit", timeZone });
  const upcomingWhen = (entry: Entry) => {
    const time = timeText(entry.run.at);
    if (entry.day === today) return t("mobile.server.routines.todayAt", { time });
    if (entry.day === addCalendarDays(today, 1)) return t("mobile.server.routines.tomorrowAt", { time });
    return t("mobile.server.routines.dayAt", {
      day: dayText(entry.day, { weekday: "short", month: "short", day: "numeric" }),
      time,
    });
  };
  const rangeLabel = t("mobile.server.routines.range", {
    start: dayText(start, { month: "short", day: "numeric" }),
    end: dayText(lastDay, { month: "short", day: "numeric", year: "numeric" }),
  });
  const monthTitle = dayText(monthStart, { month: "long", year: "numeric" });

  function openRoutine(routine: RoutineCalendarRoutine) {
    if (routine.owner.kind === "agent")
      router.push({
        pathname: "/server-routines/agent-routine",
        params: { agentId: routine.owner.agentId, serverId, recordId: routine.id },
      });
    else
      router.push({
        pathname: "/server-routines/channel-routine",
        params: { channelId: routine.owner.channelId, serverId, recordId: routine.id },
      });
  }

  const openNewRoutineForAgent = useCallback(
    (agentId: string) => {
      setAddAgentPickerOpen(false);
      router.push({
        pathname: "/server-routines/agent-routine",
        params: { agentId, serverId },
      });
    },
    [serverId],
  );

  const openAddRoutine = useCallback(() => {
    if (!online || serverAgentsList.length === 0) return;
    void haptics.impact("light");
    if (serverAgentsList.length === 1 && serverAgentsList[0]) {
      openNewRoutineForAgent(serverAgentsList[0].id);
      return;
    }
    setAddAgentPickerOpen(true);
  }, [online, openNewRoutineForAgent, serverAgentsList]);

  const selectDay = useCallback((day: CalendarDay, nextView?: CalendarView) => {
    void haptics.selection();
    setAnchor(day);
    if (nextView) setView(nextView);
  }, []);

  /** Moves the days on screen. The open day keeps its place among them. */
  const moveStart = useCallback(
    (next: CalendarDay) => {
      const shift = Math.round((Date.parse(next) - Date.parse(start)) / DAY);
      setStart(next);
      setAnchor((day) => addCalendarDays(day, shift));
    },
    [start],
  );

  const shiftMonth = useCallback(
    (delta: number) => {
      void haptics.selection();
      const targetMonth = addCalendarMonths(monthStart, delta);
      setAnchor(targetMonth);
      setStart(calendarWeekStart(targetMonth, 1));
    },
    [monthStart],
  );

  const showToday = useCallback(() => {
    void haptics.selection();
    setAnchor(today);
    setStart((currentStart) => {
      const currentShown = calendarDays(currentStart, DAY_STRIP_LENGTH);
      return currentShown.includes(today) ? currentStart : calendarWeekStart(today, 1);
    });
  }, [today]);

  const todayDisabled = view === "month" ? anchor === today : days.includes(today);
  const canAddRoutine = online && serverAgentsList.length > 0;
  const dark = isDarkTheme(theme);

  const androidHeaderOptions = useMemo(
    () => ({
      headerRight: () => (
        <View className="flex-row items-center gap-1">
          {canAddRoutine ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.agent.info.addRoutine")}
              hitSlop={6}
              className="min-h-11 min-w-11 items-center justify-center"
              style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
              onPress={openAddRoutine}
            >
              <Plus color={foreground} size={20} strokeWidth={2} />
            </Pressable>
          ) : null}
          <MenuView
            colorScheme={dark ? "dark" : "light"}
            actions={[
              {
                id: "today",
                title: t("mobile.server.routines.today"),
                attributes: { disabled: todayDisabled },
              },
              { id: "day", title: t("mobile.server.routines.viewDay"), state: view === "day" ? "on" : "off" },
              { id: "week", title: t("mobile.server.routines.viewWeek"), state: view === "week" ? "on" : "off" },
              { id: "month", title: t("mobile.agent.record.month"), state: view === "month" ? "on" : "off" },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "today") showToday();
              if (nativeEvent.event === "day") selectDay(anchor, "day");
              if (nativeEvent.event === "week") selectDay(anchor, "week");
              if (nativeEvent.event === "month") selectDay(anchor, "month");
            }}
          >
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={t("mobile.server.routines.view")}
              className="min-h-11 flex-row items-center gap-1 px-2"
            >
              <Typography.Paragraph>{t(VIEW_LABEL[view])}</Typography.Paragraph>
              <ChevronDown color={foreground} size={18} strokeWidth={1.9} />
            </View>
          </MenuView>
        </View>
      ),
    }),
    [anchor, canAddRoutine, dark, foreground, openAddRoutine, selectDay, showToday, t, todayDisabled, view],
  );

  const renderEntry = (entry: Entry, when: string) => {
    const status = t(STATUS_LABEL[entry.status]);
    return (
      <SettingsRow
        key={entry.run.id}
        leading={<StatusMark status={entry.status} />}
        trailing={entry.agents.length > 0 ? <AgentStack agents={entry.agents} serverId={serverId} /> : undefined}
        supportingText={
          entry.owner
            ? t("mobile.server.routines.entryMeta", { when, owner: entry.owner, status })
            : t("mobile.server.routines.entryMetaShort", { when, status })
        }
        onPress={() => openRoutine(entry.routine)}
      >
        <Typography.Paragraph numberOfLines={1}>{entry.routine.name}</Typography.Paragraph>
      </SettingsRow>
    );
  };

  const emptyRow = (key: MobileTextKey) => (
    <SettingsRow>
      <Typography.Paragraph className="text-grouped-secondary">{t(key)}</Typography.Paragraph>
    </SettingsRow>
  );

  const header = isAndroid ? (
    <Stack.Screen options={androidHeaderOptions} />
  ) : (
    <Stack.Toolbar placement="right">
      {canAddRoutine ? (
        <Stack.Toolbar.Button
          icon="plus"
          accessibilityLabel={t("mobile.agent.info.addRoutine")}
          onPress={openAddRoutine}
        />
      ) : null}
      <Stack.Toolbar.Menu
        accessibilityLabel={t("mobile.server.routines.view")}
        title={t("mobile.server.routines.view")}
      >
        <Stack.Toolbar.Label>{t(VIEW_LABEL[view])}</Stack.Toolbar.Label>
        <Stack.Toolbar.MenuAction icon="calendar.badge.clock" disabled={todayDisabled} onPress={showToday}>
          {t("mobile.server.routines.today")}
        </Stack.Toolbar.MenuAction>
        <Stack.Toolbar.MenuAction
          icon="calendar.day.timeline.left"
          isOn={view === "day"}
          onPress={() => selectDay(anchor, "day")}
        >
          {t("mobile.server.routines.viewDay")}
        </Stack.Toolbar.MenuAction>
        <Stack.Toolbar.MenuAction icon="calendar" isOn={view === "week"} onPress={() => selectDay(anchor, "week")}>
          {t("mobile.server.routines.viewWeek")}
        </Stack.Toolbar.MenuAction>
        <Stack.Toolbar.MenuAction icon="calendar" isOn={view === "month"} onPress={() => selectDay(anchor, "month")}>
          {t("mobile.agent.record.month")}
        </Stack.Toolbar.MenuAction>
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  );

  const title = t("mobile.app.route.routines");
  if (!server)
    return (
      <LargeTitleScrollView title={title} contentContainerClassName={PAGE_CONTENT}>
        <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
      </LargeTitleScrollView>
    );

  const monthRows: CalendarDay[][] = [];
  for (let index = 0; index < monthGridDays.length; index += 7) {
    monthRows.push(monthGridDays.slice(index, index + 7));
  }
  const monthPrefix = monthStart.slice(0, 7);

  return (
    <>
      {header}
      <LargeTitleScrollView title={title} caption={server.name} contentContainerClassName={PAGE_CONTENT}>
        {view === "month" ? (
          <View className="gap-3 rounded-grouped bg-grouped p-3" style={{ borderCurve: "continuous" }}>
            <View className="flex-row items-center justify-between px-1">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.server.routines.previousWeek")}
                hitSlop={8}
                className="size-9 items-center justify-center rounded-full"
                style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
                onPress={() => shiftMonth(-1)}
              >
                <ChevronLeft color={foreground} size={18} strokeWidth={1.9} />
              </Pressable>
              <Typography.Paragraph weight="semibold">{monthTitle}</Typography.Paragraph>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.server.routines.nextWeek")}
                hitSlop={8}
                className="size-9 items-center justify-center rounded-full"
                style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
                onPress={() => shiftMonth(1)}
              >
                <ChevronRight color={foreground} size={18} strokeWidth={1.9} />
              </Pressable>
            </View>
            <View className="flex-row">
              {monthRows[0]?.map((day) => (
                <View key={day} className="flex-1 items-center py-1">
                  <Typography type="body-xs" className="text-grouped-secondary">
                    {dayText(day, { weekday: "narrow" })}
                  </Typography>
                </View>
              ))}
            </View>
            <View className="gap-1">
              {monthRows.map((row) => (
                <View key={row[0]} className="flex-row">
                  {row.map((day) => {
                    const inMonth = day.slice(0, 7) === monthPrefix;
                    const isSelected = day === anchor;
                    const isToday = day === today;
                    const count = countByDay.get(day) ?? 0;
                    const hasFailure = failedDaySet.has(day);
                    return (
                      <Pressable
                        key={day}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isSelected }}
                        accessibilityLabel={t("mobile.server.routines.dayLabel", { day: longDay(day), count })}
                        className={`flex-1 items-center gap-1 rounded-xl py-2 ${isSelected ? "bg-action" : ""}`}
                        style={({ pressed }) => ({ opacity: pressed ? 0.65 : inMonth ? 1 : 0.4 })}
                        onPress={() => {
                          selectDay(day);
                          setStart(calendarWeekStart(day, 1));
                        }}
                      >
                        <Typography
                          type="body-sm"
                          weight={isSelected || isToday ? "semibold" : undefined}
                          className={
                            isSelected
                              ? "text-action-foreground"
                              : isToday
                                ? "text-accent-text"
                                : day < today
                                  ? "text-grouped-secondary"
                                  : undefined
                          }
                        >
                          {dayText(day, { day: "numeric" })}
                        </Typography>
                        <View
                          className={`size-1.5 rounded-full ${
                            count === 0
                              ? ""
                              : isSelected
                                ? "bg-action-foreground"
                                : hasFailure
                                  ? "bg-danger"
                                  : "bg-accent"
                          }`}
                        />
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
          </View>
        ) : (
          <View className="gap-2">
            <Typography.Paragraph
              weight="medium"
              align="center"
              accessibilityRole="adjustable"
              accessibilityLiveRegion="polite"
              accessibilityActions={[
                { name: "decrement", label: t("mobile.server.routines.previousWeek") },
                { name: "increment", label: t("mobile.server.routines.nextWeek") },
              ]}
              onAccessibilityAction={(event) =>
                moveStart(addCalendarDays(start, event.nativeEvent.actionName === "increment" ? 7 : -7))
              }
            >
              {rangeLabel}
            </Typography.Paragraph>
            <DayStrip
              start={start}
              today={today}
              selected={view === "day" ? anchor : null}
              counts={countByDay}
              weekdayText={(day) => dayText(day, { weekday: "narrow" })}
              dayNumberText={(day) => dayText(day, { day: "numeric" })}
              dayLabel={(day, count) => t("mobile.server.routines.dayLabel", { day: longDay(day), count })}
              onSelectDay={(day) => selectDay(day, "day")}
              onStartChange={moveStart}
            />
          </View>
        )}

        {!online && !ready ? (
          <SettingsNote>{t("mobile.server.routines.offline")}</SettingsNote>
        ) : needed.some((week) => week.isError) ? (
          <SettingsSection footer={t("mobile.server.routines.loadFailed")}>
            <SettingsRow
              disclosure={false}
              onPress={() => {
                for (const week of needed) if (week.isError) void week.refetch();
              }}
            >
              <Typography.Paragraph>{t("common.retry")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ) : !ready ? (
          <SettingsNote>{t("mobile.server.routines.loading")}</SettingsNote>
        ) : neededData.every((data) => data.routines.length === 0) ? (
          <SettingsSection footer={t("mobile.server.routines.empty")}>
            {canAddRoutine ? (
              <SettingsRow disclosure={false} leading={<Plus size={18} color={accent} />} onPress={openAddRoutine}>
                <Typography.Paragraph className="text-accent">{t("mobile.agent.info.addRoutine")}</Typography.Paragraph>
              </SettingsRow>
            ) : (
              emptyRow("mobile.server.routines.empty")
            )}
          </SettingsSection>
        ) : (
          <>
            {view === "week" ? (
              shownDays.map((day) => {
                const dayEntries = entriesByDay.get(day) ?? [];
                const hidden = dayEntries.length - WEEK_DAY_LIMIT;
                return (
                  <SettingsSection key={day} title={dayTitle(day)}>
                    {dayEntries.length > 0
                      ? dayEntries.slice(0, WEEK_DAY_LIMIT).map((entry) => renderEntry(entry, timeText(entry.run.at)))
                      : emptyRow("mobile.server.routines.dayEmpty")}
                    {hidden > 0 ? (
                      <SettingsRow
                        accessibilityLabel={t("mobile.server.routines.showAll", {
                          count: dayEntries.length,
                          day: longDay(day),
                        })}
                        onPress={() => selectDay(day, "day")}
                      >
                        <Typography.Paragraph className="text-accent-text">
                          {t("mobile.server.routines.more", { count: hidden })}
                        </Typography.Paragraph>
                      </SettingsRow>
                    ) : null}
                  </SettingsSection>
                );
              })
            ) : (
              <SettingsSection title={dayTitle(anchor)}>
                {(entriesByDay.get(anchor) ?? []).length > 0
                  ? (entriesByDay.get(anchor) ?? []).map((entry) => renderEntry(entry, timeText(entry.run.at)))
                  : emptyRow("mobile.server.routines.dayEmpty")}
              </SettingsSection>
            )}
            {/* Next to another day, the next runs read as runs of that day, so only today shows them. */}
            {view === "day" && anchor === today ? (
              <SettingsSection title={t("mobile.server.routines.upcoming")}>
                {upcoming.length > 0
                  ? upcoming.map((entry) => renderEntry(entry, upcomingWhen(entry)))
                  : emptyRow("mobile.server.routines.upcomingEmpty")}
              </SettingsSection>
            ) : null}
          </>
        )}
        <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
          {t("mobile.server.routines.timeZone", { zone: timeZone.replaceAll("_", " ") })}
        </Typography.Paragraph>
      </LargeTitleScrollView>

      <Modal
        visible={addAgentPickerOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddAgentPickerOpen(false)}
      >
        <KeyboardAvoidingView
          className="flex-1 bg-sheet"
          behavior={isIOS ? "padding" : "height"}
          style={{ paddingTop: isIOS ? 0 : insets.top }}
        >
          <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
            <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
              {t("mobile.agent.info.addRoutine")}
            </Typography.Paragraph>
            <Button
              isIconOnly
              variant="ghost"
              size="sm"
              accessibilityLabel={t("common.close")}
              onPress={() => setAddAgentPickerOpen(false)}
            >
              <X size={18} color={foreground} />
            </Button>
          </View>
          <ScrollView contentContainerClassName="gap-4 px-4 py-4 pb-safe-offset-5">
            <SettingsSection title={t("workspace.routines.agent")}>
              {serverAgentsList.map((agent) => (
                <SettingsRow
                  key={agent.id}
                  leading={
                    <BloubAvatar
                      agentId={agent.id}
                      serverId={serverId}
                      hue={agent.avatarHue}
                      seed={agent.avatarSeed}
                      size={32}
                      animateIdle={false}
                    />
                  }
                  supportingText={agent.title || undefined}
                  onPress={() => openNewRoutineForAgent(agent.id)}
                >
                  <Typography.Paragraph numberOfLines={1}>{agent.name}</Typography.Paragraph>
                </SettingsRow>
              ))}
            </SettingsSection>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

/** The agents of a run, as on desktop: tappable avatars open the agent's chat directly. */
function AgentStack({ agents, serverId }: { agents: MobileAgent[]; serverId: string }) {
  const { t } = useText();
  const shown = agents.slice(0, AVATAR_LIMIT);
  const hidden = agents.length - shown.length;
  return (
    <View className="flex-row items-center">
      {shown.map((agent, index) => (
        <Pressable
          key={agent.id}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: agent.name })}
          hitSlop={6}
          style={({ pressed }) => ({
            marginLeft: index === 0 ? 0 : -AVATAR_SIZE / 3,
            opacity: pressed ? 0.65 : 1,
          })}
          onPress={() => {
            void haptics.selection();
            router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
          }}
        >
          <BloubAvatar
            agentId={agent.id}
            serverId={serverId}
            hue={agent.avatarHue}
            seed={agent.avatarSeed}
            size={AVATAR_SIZE}
            animateIdle={false}
          />
        </Pressable>
      ))}
      {hidden > 0 ? (
        <Typography type="body-xs" className="ml-1 text-grouped-secondary">
          +{hidden}
        </Typography>
      ) : null}
    </View>
  );
}

/** As on desktop: a dot for a planned run, and a mark for a paused, failed or completed one. */
function StatusMark({ status }: { status: RunStatus }) {
  const muted = String(useCSSVariable("--openbot-text-grouped-secondary"));
  const accent = String(useCSSVariable("--openbot-accent-text"));
  const success = String(useCSSVariable("--openbot-success-text"));
  const danger = String(useCSSVariable("--openbot-danger-text"));
  return (
    <View className="size-4 items-center justify-center">
      {status === "paused" ? (
        <CirclePause color={muted} size={16} strokeWidth={1.8} />
      ) : status === "failed" ? (
        <X color={danger} size={16} strokeWidth={2} />
      ) : status === "completed" ? (
        <Check color={success} size={16} strokeWidth={2} />
      ) : (
        <View className="size-2 rounded-full" style={{ backgroundColor: accent }} />
      )}
    </View>
  );
}
