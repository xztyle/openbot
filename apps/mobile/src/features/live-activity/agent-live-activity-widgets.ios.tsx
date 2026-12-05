import { HStack, Image, Link, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  background,
  buttonStyle,
  clipShape,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  monospacedDigit,
  multilineTextAlignment,
  padding,
  privacySensitive,
  resizable,
  shapes,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { type AgentLiveActivityProps, LIVE_ACTIVITY_LIST_URL } from "@openbot/team-client/live-activity-props";
import { Directory, File, Paths } from "expo-file-system";
import {
  LiveActivity,
  type LiveActivityEnvironment,
  type LiveActivityLayout,
  type PushTokenEvent,
  widgetsDirectory,
} from "expo-widgets";
import ExpoWidgetsModule from "expo-widgets/build/ExpoWidgets";
import type { ComponentProps } from "react";
import type { AgentLiveActivityLoader, AgentLiveActivityNative } from "./agent-live-activity.types";
import { renderAtelierFaceAvatar } from "./model/live-activity-face";
import { openSealedLiveActivity } from "./model/live-activity-open";
import type { LiveActivityInstance } from "./model/live-activity-sync";

/** An SF Symbol name, as `Image` takes it. */
type SymbolName = NonNullable<ComponentProps<typeof Image>["systemName"]>;

/** The props of the layout: the activity props, and the App Group folder that has the pictures. */
type AgentLiveActivityLayoutProps = AgentLiveActivityProps & { dir: string };

/**
 * The Lock Screen and Dynamic Island views. The `widget` directive turns this function into a string
 * that the widget extension runs by itself: it can read only its arguments and the `@expo/ui`
 * SwiftUI components and modifiers, so every value it needs is declared inside it.
 */
function agentLiveActivityLayout(
  props: AgentLiveActivityLayoutProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  "widget";
  // The app cannot update the activity while iOS suspends it, so old content does not claim a state.
  const stale = environment.isStale === true;
  const isLight = environment.colorScheme === "light";

  // Atelier Craft palette. The Lock Screen follows the system appearance; the Dynamic Island is
  // always black, so it takes the dark-theme values.
  const accent = isLight ? "#B4441F" : "#EC8358";
  const islandAccent = "#EC8358";
  const islandInk = "#F3ECE1";
  const mutedGray = "#8E8E93";
  const pillBg = isLight ? "#1F1A1510" : "#F3ECE11A";
  const islandPillBg = "#F3ECE11F";
  // The Needs-you badge rises with the oldest wait: accent, then amber after 15 minutes, then red
  // after an hour (red at once for money, keys and other owner-only requests).
  const urgencyColors = {
    info: { lock: accent, island: islandAccent },
    warning: { lock: isLight ? "#B86E0E" : "#F0B44C", island: "#F0B44C" },
    critical: { lock: isLight ? "#D70015" : "#FF453A", island: "#FF453A" },
  } as const;

  const label = stale ? props.staleLabel || "" : props.label || "";
  const detail = stale ? props.staleDetail || "" : props.detail || "";
  const appName = props.appName || "";
  const tapUrl = props.tapUrl || props.listUrl || "";
  const listUrl = props.listUrl || tapUrl;
  const detailLines =
    typeof props.detailLines === "number" && Number.isFinite(props.detailLines) ? props.detailLines : 2;
  const secondary = { type: "hierarchical", style: "secondary" } as const;
  const tertiary = { type: "hierarchical", style: "tertiary" } as const;
  const primary = { type: "hierarchical", style: "primary" } as const;
  const working = props.mode === "working";
  const rows = stale || !Array.isArray(props.rows) ? [] : props.rows;
  // Old answers can target a request that is gone. The app checks again, but the view offers none.
  const buttons = stale || !Array.isArray(props.buttons) ? [] : props.buttons;
  const spaceName = stale ? "" : (props.spaceName ?? "");
  const runningCount = stale ? 0 : (props.runningCount ?? (working ? rows.length : 0));
  const waitingCount = stale ? 0 : (props.waitingCount ?? 0);
  const waitingSummary = stale ? "" : (props.waitingSummary ?? "");
  const waitingRows = stale || !Array.isArray(props.waitingRows) ? [] : props.waitingRows;
  const waitingUrl = props.waitingUrl || tapUrl;
  const reviewLabel = props.reviewLabel || "";
  const urgency = props.urgency ?? (waitingCount > 0 ? "warning" : "info");
  const needColor = urgencyColors[urgency].lock;
  const islandNeedColor = urgencyColors[urgency].island;
  const waitingSince = stale ? 0 : (props.waitingSince ?? 0);
  const workingSince = stale ? 0 : (props.workingSince ?? 0);
  // A wait card (question, approval, take over) is itself about a request, so its state line takes
  // the urgency color; work keeps the accent; a reply or a failure keeps its own state color.
  const waitMode = props.mode === "question" || props.mode === "approval" || props.mode === "takeover";
  const stateColor = stale ? mutedGray : waitMode ? needColor : working ? accent : props.tint || accent;
  // The Needs-you strip shows the requests waiting on the owner even while agents work. A wait card
  // that already shows the only request leaves it out.
  const showNeedsStrip = !stale && waitingCount > 0 && !(waitMode && waitingCount <= 1);
  const islandStateColor = stale
    ? mutedGray
    : waitMode
      ? islandNeedColor
      : working
        ? islandAccent
        : props.tint || islandAccent;

  // A live clock (mm:ss, then h:mm:ss) counting up from `since`, drawn by iOS between updates.
  const clock = (since: number, color: string, size: number, width?: number) => (
    <Text
      date={new Date(since)}
      dateStyle="timer"
      modifiers={[
        font({ size, weight: "semibold", design: "rounded" }),
        monospacedDigit(),
        foregroundStyle(color),
        lineLimit(1),
        multilineTextAlignment("trailing"),
        ...(width ? [frame({ width, alignment: "trailing" })] : []),
      ]}
    />
  );

  // The props name a picture file, and the App Group folder is the same for all of them.
  const photo = (file: string, size: number, fallbackSymbol: SymbolName, fallbackColor: string, key?: string) =>
    file ? (
      <Image
        key={key}
        uiImage={props.dir + file}
        modifiers={[resizable(), frame({ width: size, height: size }), clipShape("circle")]}
      />
    ) : (
      <Image
        key={key}
        systemName={fallbackSymbol}
        color={fallbackColor}
        size={size * 0.62}
        modifiers={[frame({ width: size, height: size }), background(`${fallbackColor}26`, shapes.circle())]}
      />
    );
  const mainAvatar = (size: number, island: boolean) =>
    photo(stale ? "" : props.avatar, size, props.symbol, island ? islandStateColor : stateColor);

  // Up to three faces of the agents at work, overlapping, for the compact island and the header.
  const faces = (size: number, island: boolean) => (
    <HStack spacing={-size * 0.32}>
      {rows
        .slice(0, 3)
        .map((row) =>
          photo(
            row.avatar ?? "",
            size,
            "person.fill",
            row.tint || (island ? islandAccent : accent),
            `${row.name}${row.url ?? ""}`,
          ),
        )}
    </HStack>
  );

  // The Needs-you badge: a shield and the count, in the urgency color.
  const needsBadge = (island: boolean, size: number) => (
    <HStack
      spacing={3}
      modifiers={[
        padding({ horizontal: 7, vertical: 3 }),
        background(`${island ? islandNeedColor : needColor}${island ? "33" : "24"}`, shapes.capsule()),
      ]}
    >
      <Image systemName="checkmark.shield.fill" color={island ? islandNeedColor : needColor} size={size - 1} />
      <Text
        modifiers={[
          font({ size, weight: "bold", design: "rounded" }),
          monospacedDigit(),
          foregroundStyle(island ? islandNeedColor : needColor),
          lineLimit(1),
        ]}
      >
        {String(waitingCount)}
      </Text>
    </HStack>
  );

  const spacePill = (island: boolean) =>
    spaceName ? (
      <HStack
        modifiers={[
          padding({ horizontal: 7, vertical: 2.5 }),
          background(island ? islandPillBg : pillBg, shapes.capsule()),
        ]}
      >
        <Text
          modifiers={[
            font({ size: 11, weight: "semibold" }),
            foregroundStyle(island ? islandInk : secondary),
            lineLimit(1),
          ]}
        >
          {spaceName}
        </Text>
      </HStack>
    ) : null;

  // The state line: symbol and label in the state color.
  const stateLine = (color: string, size: number) => (
    <HStack spacing={5}>
      <Image systemName={stale ? "clock.arrow.circlepath" : props.symbol} color={color} size={size - 1} />
      <Text modifiers={[font({ size, weight: "semibold" }), foregroundStyle(color), lineLimit(1)]}>{label}</Text>
    </HStack>
  );

  // The agents at work: face, name and task, one line each, each opening its chat.
  const workingList = (maxRows: number, size: number, island: boolean) => (
    <VStack alignment="leading" spacing={size > 22 ? 7 : 5}>
      {rows.slice(0, maxRows).map((row) => (
        <Link key={`${row.name}${row.url ?? ""}`} destination={row.url || tapUrl} modifiers={[buttonStyle("plain")]}>
          <HStack spacing={8}>
            {photo(row.avatar ?? "", size, "person.fill", row.tint || (island ? islandAccent : accent))}
            <Text
              modifiers={[
                font({ size: 14, weight: "semibold" }),
                foregroundStyle(island ? islandInk : primary),
                lineLimit(1),
                layoutPriority(1),
              ]}
            >
              {row.name}
            </Text>
            <Text
              markdownEnabled
              modifiers={[font({ size: 13 }), foregroundStyle(secondary), lineLimit(1), privacySensitive()]}
            >
              {row.text}
            </Text>
            <Spacer />
          </HStack>
        </Link>
      ))}
      {runningCount > maxRows ? (
        <Link destination={listUrl} modifiers={[buttonStyle("plain")]}>
          <HStack spacing={-size * 0.32}>
            {rows
              .slice(maxRows, maxRows + 3)
              .map((row) =>
                photo(
                  row.avatar ?? "",
                  size * 0.7,
                  "person.fill",
                  row.tint || (island ? islandAccent : accent),
                  `more${row.name}`,
                ),
              )}
            <Text
              modifiers={[
                font({ size: 12, weight: "semibold", design: "rounded" }),
                foregroundStyle(tertiary),
                lineLimit(1),
                padding({ leading: size * 0.5 }),
              ]}
            >
              {`+${runningCount - Math.min(maxRows, rows.length)}`}
            </Text>
          </HStack>
        </Link>
      ) : null}
    </VStack>
  );

  // Several agents with unread replies: a row for each chat.
  const agents = stale || !Array.isArray(props.agents) ? [] : props.agents;
  const agentList = (lines: number, size: number, island: boolean) => {
    const shown = props.moreLabel ? lines - 1 : lines;
    return (
      <VStack alignment="leading" spacing={size > 24 ? 6 : 4}>
        {agents.slice(0, shown).map((agent) => (
          <Link key={agent.url} destination={agent.url} modifiers={[buttonStyle("plain")]}>
            <HStack spacing={10}>
              {photo(agent.avatar, size, "message.fill", island ? islandStateColor : stateColor)}
              <Text
                modifiers={[
                  font({ size: 15, weight: "semibold" }),
                  foregroundStyle(island ? islandInk : primary),
                  lineLimit(1),
                ]}
              >
                {agent.name}
              </Text>
              <Spacer />
              <Text
                modifiers={[
                  font({ size: 13, weight: "bold", design: "rounded" }),
                  monospacedDigit(),
                  foregroundStyle(island ? islandStateColor : stateColor),
                  padding({ horizontal: 7, vertical: 2 }),
                  background(island ? islandPillBg : pillBg, shapes.capsule()),
                ]}
              >
                {String(agent.count)}
              </Text>
            </HStack>
          </Link>
        ))}
        {props.moreLabel ? (
          <Link destination={listUrl} modifiers={[buttonStyle("plain")]}>
            <Text modifiers={[font({ size: 12.5, weight: "medium" }), foregroundStyle(secondary), lineLimit(1)]}>
              {props.moreLabel}
            </Text>
          </Link>
        ) : null}
      </VStack>
    );
  };

  // The request or reply itself: title and detail beside the agent face.
  const message = (avatarSize: number, island: boolean, lines: number) => {
    const heading = stale ? appName : props.title || "";
    return (
      <HStack alignment="top" spacing={11}>
        {mainAvatar(avatarSize, island)}
        <VStack alignment="leading" spacing={2}>
          {heading ? (
            <Text
              modifiers={[
                font({ size: 15, weight: "semibold" }),
                foregroundStyle(island ? islandInk : primary),
                lineLimit(1),
                privacySensitive(),
              ]}
            >
              {heading}
            </Text>
          ) : null}
          <Text
            markdownEnabled={!stale && props.detailMarkdown === true}
            modifiers={[font({ size: 13.5 }), foregroundStyle(secondary), lineLimit(lines), privacySensitive()]}
          >
            {detail}
          </Text>
          {props.footer && !stale && !showNeedsStrip ? (
            <Text modifiers={[font({ size: 12 }), foregroundStyle(tertiary), lineLimit(1)]}>{props.footer}</Text>
          ) : null}
        </VStack>
        <Spacer />
      </HStack>
    );
  };

  const needsStrip = (island: boolean, withRows: boolean) => {
    if (!showNeedsStrip) return null;
    const color = island ? islandNeedColor : needColor;
    const shownRows = withRows ? waitingRows.slice(0, 1) : [];
    return (
      <Link destination={waitingUrl} modifiers={[buttonStyle("plain")]}>
        <VStack
          alignment="leading"
          spacing={6}
          modifiers={[
            padding({ horizontal: 11, vertical: 8 }),
            background(`${color}${island ? "29" : "1C"}`, shapes.roundedRectangle({ cornerRadius: 14 })),
          ]}
        >
          <HStack spacing={7}>
            <Image systemName="checkmark.shield.fill" color={color} size={14} />
            <Text
              modifiers={[
                font({ size: 13.5, weight: "semibold" }),
                foregroundStyle(color),
                lineLimit(1),
                privacySensitive(),
              ]}
            >
              {waitingSummary || String(waitingCount)}
            </Text>
            <Spacer />
            {waitingSince > 0 ? clock(waitingSince, color, 13, 46) : null}
            {reviewLabel ? (
              <Text
                modifiers={[
                  font({ size: 12, weight: "bold" }),
                  foregroundStyle(island ? "#171411" : isLight ? "#FFFDF8" : "#171411"),
                  lineLimit(1),
                  padding({ horizontal: 9, vertical: 4 }),
                  background(color, shapes.capsule()),
                ]}
              >
                {reviewLabel}
              </Text>
            ) : (
              <Image systemName="chevron.right" color={color} size={11} />
            )}
          </HStack>
          {shownRows.map((row) => (
            <HStack key={row.url + row.name} spacing={7}>
              {photo(row.avatar, 18, "person.fill", color)}
              <Text
                modifiers={[
                  font({ size: 13, weight: "semibold" }),
                  foregroundStyle(island ? islandInk : primary),
                  lineLimit(1),
                  layoutPriority(1),
                ]}
              >
                {row.name}
              </Text>
              <Text modifiers={[font({ size: 12.5 }), foregroundStyle(secondary), lineLimit(1), privacySensitive()]}>
                {row.detail}
              </Text>
              <Spacer />
            </HStack>
          ))}
        </VStack>
      </Link>
    );
  };

  const actions = (island: boolean) =>
    buttons.length > 0 ? (
      <HStack spacing={8}>
        {buttons.map((button) => {
          const solid = button.prominent;
          return (
            <Link key={button.url} destination={button.url} modifiers={[buttonStyle("plain")]}>
              <HStack
                modifiers={[
                  frame({ maxWidth: 10_000 }),
                  padding({ horizontal: 10, vertical: 8 }),
                  background(
                    solid ? (island ? islandAccent : accent) : island ? "#78788052" : "#78788033",
                    shapes.capsule(),
                  ),
                ]}
              >
                <Text
                  modifiers={[
                    font({ size: 14.5, weight: "semibold" }),
                    foregroundStyle(
                      solid ? (island || !isLight ? "#171411" : "#FFFDF8") : island ? islandInk : primary,
                    ),
                    lineLimit(1),
                  ]}
                >
                  {button.label}
                </Text>
              </HStack>
            </Link>
          );
        })}
      </HStack>
    ) : null;

  // The Lock Screen is at most 160 points tall: the rows give way to the strip and the buttons.
  const lockRows = showNeedsStrip ? 2 : 3;
  const lockLines = Math.min(showNeedsStrip || buttons.length > 0 ? 2 : 3, detailLines);
  const islandRows = showNeedsStrip ? 2 : 3;

  // The top right of the header: the work clock, else the wait clock, else the Atelier name.
  const headerTrailing = (island: boolean) =>
    working && workingSince > 0 ? (
      <HStack spacing={4}>
        <Image systemName="timer" color={island ? islandInk : mutedGray} size={11} />
        {clock(workingSince, island ? islandInk : mutedGray, 13, 50)}
      </HStack>
    ) : waitMode && waitingSince > 0 ? (
      clock(waitingSince, island ? islandNeedColor : needColor, 13, 50)
    ) : (
      <Text
        modifiers={[
          font({ size: 13, weight: "semibold", design: "serif" }),
          foregroundStyle(island ? islandInk : secondary),
        ]}
      >
        {appName}
      </Text>
    );

  const body = (island: boolean) =>
    working && rows.length > 0
      ? workingList(island ? islandRows : lockRows, island ? 22 : 24, island)
      : agents.length > 0
        ? agentList(showNeedsStrip ? 2 : 3, island ? 22 : 26, island)
        : message(island ? 36 : 40, island, island ? Math.min(2, detailLines) : lockLines);

  return {
    // Lock Screen: header (state, space, clock), then the agents or the request, then Needs you and buttons.
    banner: (
      <VStack
        alignment="leading"
        spacing={9}
        modifiers={[padding({ horizontal: 16, vertical: 13 }), widgetURL(tapUrl)]}
      >
        <HStack spacing={7}>
          {stateLine(stateColor, 13.5)}
          {spacePill(false)}
          <Spacer />
          {!working && !stale && runningCount > 0 ? (
            <HStack
              spacing={3}
              modifiers={[padding({ horizontal: 6, vertical: 2 }), background(pillBg, shapes.capsule())]}
            >
              <Image systemName="sparkles" color={accent} size={10} />
              <Text modifiers={[font({ size: 11.5, weight: "semibold", design: "rounded" }), foregroundStyle(accent)]}>
                {String(runningCount)}
              </Text>
            </HStack>
          ) : null}
          {headerTrailing(false)}
        </HStack>
        {body(false)}
        {needsStrip(false, false)}
        {actions(false)}
      </VStack>
    ),
    // Apple Watch and CarPlay: one line with the state and the most important number.
    bannerSmall: (
      <HStack spacing={6} modifiers={[padding({ horizontal: 10, vertical: 8 }), widgetURL(tapUrl)]}>
        {stateLine(stateColor, 13)}
        <Spacer />
        {waitingCount > 0
          ? needsBadge(false, 12)
          : working && workingSince > 0
            ? clock(workingSince, accent, 13, 46)
            : null}
      </HStack>
    ),
    // Compact island: faces on the left; on the right the Needs-you count, else the work clock.
    compactLeading: (
      <HStack modifiers={[padding({ leading: 5 }), widgetURL(tapUrl)]}>
        {working && rows.length > 1 ? (
          faces(19, true)
        ) : agents.length > 1 ? (
          <HStack spacing={-6}>
            {agents.slice(0, 3).map((agent) => photo(agent.avatar, 19, "message.fill", islandStateColor, agent.url))}
          </HStack>
        ) : (
          mainAvatar(22, true)
        )}
      </HStack>
    ),
    compactTrailing: (
      <HStack spacing={4} modifiers={[padding({ trailing: 5 })]}>
        {stale ? (
          <Image systemName="clock.arrow.circlepath" color={mutedGray} size={13} />
        ) : waitingCount > 0 ? (
          <HStack spacing={3}>
            <Image systemName="checkmark.shield.fill" color={islandNeedColor} size={12} />
            <Text
              modifiers={[
                font({ size: 14, weight: "bold", design: "rounded" }),
                monospacedDigit(),
                foregroundStyle(islandNeedColor),
                lineLimit(1),
              ]}
            >
              {String(waitingCount)}
            </Text>
          </HStack>
        ) : working && workingSince > 0 ? (
          clock(workingSince, islandAccent, 14, 44)
        ) : (
          <Text
            modifiers={[
              font({ size: 14, weight: "semibold", design: "rounded" }),
              foregroundStyle(props.compactTint || islandStateColor),
              lineLimit(1),
              frame({ maxWidth: 64 }),
            ]}
          >
            {props.compact}
          </Text>
        )}
      </HStack>
    ),
    // Minimal island (another app shares it): the shield in the urgency color when anything waits.
    minimal: (
      <HStack modifiers={[widgetURL(waitingCount > 0 ? waitingUrl : tapUrl)]}>
        {waitingCount > 0 ? (
          <Image systemName="checkmark.shield.fill" color={islandNeedColor} size={14} />
        ) : working && rows.length > 0 && !props.avatar ? (
          <Image systemName="sparkles" color={islandAccent} size={14} />
        ) : (
          mainAvatar(22, true)
        )}
      </HStack>
    ),
    expandedLeading: <HStack modifiers={[padding({ leading: 6, top: 4 })]}>{stateLine(islandStateColor, 14)}</HStack>,
    expandedTrailing: (
      <HStack spacing={6} modifiers={[padding({ trailing: 6, top: 4 })]}>
        {waitingCount > 0 && !waitMode ? (
          <Link destination={waitingUrl} modifiers={[buttonStyle("plain")]}>
            {needsBadge(true, 12)}
          </Link>
        ) : (
          headerTrailing(true)
        )}
      </HStack>
    ),
    expandedBottom: (
      <VStack
        alignment="leading"
        spacing={9}
        modifiers={[padding({ horizontal: 6, top: 2, bottom: 6 }), widgetURL(tapUrl)]}
      >
        {body(true)}
        {needsStrip(true, !working || rows.length <= 1)}
        {actions(true)}
      </VStack>
    ),
  };
}

const ACTIVITY_NAME = "AgentActivity";
const AVATAR_PREFIX = "avatar-";
/** Crisp 64x64 Atelier face rasterization matching the 64x64 SVG viewBox. */
const FACE_PIXELS = 64;
const AVATAR_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/**
 * The layout the widget extension runs. A host update comes as `{ sealed }`, which only the keys in
 * this text open, so the layout has the keys. The extension reads the layout from the App Group,
 * which only this app and its extension can read.
 */
function composeLayout(constants: {
  dir: string;
  seal: string;
  tag: string;
  fallback: AgentLiveActivityProps | null;
  defaultUrl: string;
}): string {
  return `(function () {
  var c = ${JSON.stringify(constants)};
  var open = ${String(openSealedLiveActivity)};
  var layout = ${String(agentLiveActivityLayout)};
  var base = {
    mode: "working",
    label: "",
    symbol: "sparkles",
    tint: "#8E8E93",
    title: "",
    detail: "",
    compact: "",
    compactTint: "#8E8E93",
    footer: "",
    detailLines: 2,
    detailMarkdown: false,
    rows: [],
    avatar: "",
    tapUrl: c.defaultUrl,
    buttons: [],
    agents: [],
    agentCount: 0,
    listUrl: c.defaultUrl,
    moreLabel: "",
    appName: "",
    staleLabel: "",
    staleDetail: "",
  };
  return function (props, environment) {
    var shown = props || {};
    var context = environment;
    if (props && typeof props.sealed === "string") {
      var text = c.seal ? open(props.sealed, c.seal, c.tag) : null;
      var opened = null;
      try { opened = text === null ? null : JSON.parse(text); } catch (error) { opened = null; }
      shown = opened || c.fallback || {};
      if (!opened) context = Object.assign({}, environment, { isStale: true });
    }
    return layout(Object.assign({}, base, shown, { dir: c.dir }), context);
  };
})()`;
}

/**
 * The start of the activity that the app shows, by its ActivityKit id. ActivityKit does not give it,
 * and the hosts need it after they restart, because iOS stops the updates 8 hours after the start.
 */
const START_FILE = "live-activity-start.json";

function rememberStart(id: string, startedAt: number): void {
  try {
    new File(Paths.document, START_FILE).writeSync(JSON.stringify({ id, startedAt }));
  } catch {
    // Without the file the hosts use the time when they first got the token.
  }
}

function savedStart(id: string): number | null {
  try {
    const file = new File(Paths.document, START_FILE);
    if (!file.exists) return null;
    const saved = JSON.parse(file.textSync());
    return isDynamicRecord(saved) && saved.id === id && typeof saved.startedAt === "number" ? saved.startedAt : null;
  } catch {
    return null;
  }
}

function toInstance(activity: LiveActivity, startedAt: number | null): LiveActivityInstance<AgentLiveActivityProps> {
  return {
    startedAt,
    update: (props, staleDate) => activity.update(props, staleDate),
    end: (dismissalPolicy) => activity.end(dismissalPolicy),
    watchPushToken(receive) {
      let stopped = false;
      const subscription = activity.addPushTokenListener((event: PushTokenEvent) => receive(event.pushToken));
      void activity.getPushToken().then(
        (token) => {
          if (!stopped && token) receive(token);
        },
        // Without push notifications the activity has no token, and only the app updates it.
        () => undefined,
      );
      return () => {
        stopped = true;
        subscription.remove();
      };
    },
  };
}

let native: AgentLiveActivityNative | undefined;

/** Registers the layout once, when the workspace starts, and again when its keys change. */
export const agentLiveActivity: AgentLiveActivityLoader = () => {
  if (native) return native;
  const dir = widgetsDirectory ?? "";
  let factory = new ExpoWidgetsModule.LiveActivityFactory(
    ACTIVITY_NAME,
    composeLayout({ dir, seal: "", tag: "", fallback: null, defaultUrl: LIVE_ACTIVITY_LIST_URL }),
  );
  let layoutKeys = "";
  native = {
    starter: {
      start: (props, staleDate) => {
        const activity = new LiveActivity(factory.start(JSON.stringify(props), undefined, staleDate?.getTime()));
        const startedAt = Date.now();
        rememberStart(activity.getId(), startedAt);
        return toInstance(activity, startedAt);
      },
      getInstances: () =>
        factory.getInstances().map((instance) => {
          const activity = new LiveActivity(instance);
          return toInstance(activity, savedStart(activity.getId()));
        }),
    },
    setSealKeys(keys, fallback) {
      const next = JSON.stringify([keys, fallback]);
      if (next === layoutKeys) return;
      layoutKeys = next;
      factory = new ExpoWidgetsModule.LiveActivityFactory(
        ACTIVITY_NAME,
        composeLayout({
          dir,
          seal: keys?.seal ?? "",
          tag: keys?.tag ?? "",
          fallback,
          defaultUrl: LIVE_ACTIVITY_LIST_URL,
        }),
      );
    },
    saveAvatar(name, dataUrl) {
      const match = /^data:([a-z/]+);base64,(.+)$/u.exec(dataUrl);
      const extension = match?.[1] ? AVATAR_EXTENSIONS[match[1]] : undefined;
      // The App Group is missing when the widget extension was not built into the app.
      if (!widgetsDirectory || !match?.[2] || !extension) return null;
      const fileName = `${AVATAR_PREFIX}${name}.${extension}`;
      const file = new File(widgetsDirectory, fileName);
      if (!file.exists) file.writeSync(match[2], { encoding: "base64" });
      return fileName;
    },
    hasAvatar: (fileName) => Boolean(widgetsDirectory) && new File(widgetsDirectory, fileName).exists,
    renderFace: (options) => renderAtelierFaceAvatar({ ...options, size: FACE_PIXELS }),
    removeAvatars(keep) {
      if (!widgetsDirectory) return;
      for (const entry of new Directory(widgetsDirectory).list()) {
        if (entry instanceof File && entry.name.startsWith(AVATAR_PREFIX) && !keep.has(entry.name)) entry.delete();
      }
    },
  };
  return native;
};
