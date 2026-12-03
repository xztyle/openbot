import { HStack, Image, Link, Spacer, Text, VStack, ZStack } from "@expo/ui/swift-ui";
import {
  background,
  buttonStyle,
  clipShape,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  privacySensitive,
  resizable,
  shapes,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { AgentLiveActivityProps } from "@openbot/team-client/live-activity-props";
import { Directory, File, Paths } from "expo-file-system";
import {
  LiveActivity,
  type LiveActivityEnvironment,
  type LiveActivityLayout,
  type PushTokenEvent,
  widgetsDirectory,
} from "expo-widgets";
import ExpoWidgetsModule from "expo-widgets/build/ExpoWidgets";
import type { AgentLiveActivityLoader, AgentLiveActivityNative } from "./agent-live-activity.types";
import { renderAtelierFaceAvatar } from "./model/live-activity-face";
import { openSealedLiveActivity } from "./model/live-activity-open";
import type { LiveActivityInstance } from "./model/live-activity-sync";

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

  // Atelier Craft warm palette (high-contrast on black Dynamic Island and light/dark Lock Screen).
  const craftAccent = isLight ? "#B4441F" : "#EC8358";
  const amber = isLight ? "#C8811A" : "#F0B44C";
  const islandAmber = "#F0B44C";
  const amberPillBg = isLight ? "#C8811A20" : "#F0B44C2A";
  const islandAmberPillBg = "#F0B44C2E";
  const waitingCardBg = isLight ? "#C8811A14" : "#F0B44C1E";
  const islandWaitingCardBg = "#F0B44C22";
  const waitingCtaBg = isLight ? "#C8811A" : "#F0B44C";
  const waitingCtaFg = isLight ? "#FFFDF8" : "#171411";
  const spacePillBg = isLight ? "#1F1A1512" : "#F3ECE11C";
  const islandSpacePillBg = "#F3ECE122";
  const mutedGray = "#8E8E93";

  const tint = stale ? mutedGray : props.tint || craftAccent;
  const islandTint = stale ? mutedGray : (props.compactTint ?? tint);
  const bannerTint = islandTint === "#FFFFFF" && isLight ? "#1F1A15" : islandTint;
  const label = stale ? props.staleLabel : props.label;
  const detail = stale ? props.staleDetail : props.detail;
  const secondary = { type: "hierarchical", style: "secondary" } as const;
  const primary = { type: "hierarchical", style: "primary" } as const;
  const rows = stale ? [] : props.rows;
  // Old answers can target a request that is gone. The app checks again, but the view offers none.
  const buttons = stale ? [] : props.buttons;
  const spaceName = stale ? "" : (props.spaceName ?? "");
  const runningCount = stale ? 0 : (props.runningCount ?? (props.mode === "working" ? rows.length : 0));
  const runningNames = stale ? "" : (props.runningNames ?? "");
  const waitingCount = stale ? 0 : (props.waitingCount ?? 0);
  const waitingSummary = stale ? "" : (props.waitingSummary ?? "");
  const waitingRows = stale ? [] : (props.waitingRows ?? []);
  const waitingUrl = props.waitingUrl || props.tapUrl;
  const reviewLabel = props.reviewLabel || "";

  // The props name a picture file, and the App Group folder is the same for all of them.
  const photo = (
    file: string,
    size: number,
    fallbackSymbol?: typeof props.symbol,
    fallbackColor?: string,
    key?: string,
  ) =>
    file ? (
      <Image
        key={key}
        uiImage={props.dir + file}
        modifiers={[resizable(), frame({ width: size, height: size }), clipShape("circle")]}
      />
    ) : (
      <Image key={key} systemName={fallbackSymbol ?? props.symbol} color={fallbackColor || tint} size={size * 0.65} />
    );
  const avatar = (size: number) => photo(props.avatar, size);

  // An agent waiting on the user — or any waiting permission in the workspace — shows an amber badge
  // on the island avatar so permissions are visible even while other agents run.
  const waitSymbol =
    props.mode === "question"
      ? "questionmark"
      : props.mode === "approval"
        ? "checkmark.shield.fill"
        : props.mode === "takeover"
          ? "cursorarrow"
          : waitingCount > 0
            ? "checkmark.shield.fill"
            : "";

  const islandAvatar = (size: number) =>
    waitSymbol && !stale ? (
      <ZStack alignment="bottomTrailing" modifiers={[frame({ width: size + 4, height: size + 3 })]}>
        <HStack modifiers={[frame({ width: size + 4, height: size + 3, alignment: "topLeading" })]}>
          {avatar(size)}
        </HStack>
        <Image
          systemName={waitSymbol}
          color="#171411"
          size={5.5}
          modifiers={[
            frame({ width: 9.5, height: 9.5 }),
            background(islandAmber, shapes.circle()),
            padding({ all: 1.5 }),
            background("#000000", shapes.circle()),
          ]}
        />
      </ZStack>
    ) : (
      avatar(size)
    );

  // Several agents with unread replies: overlapping Atelier faces, and a row for each chat.
  const agents = stale ? [] : props.agents;
  const photos = (size: number) => (
    <HStack spacing={-size * 0.3}>
      {agents.slice(0, 3).map((agent) => photo(agent.avatar, size, "message.fill", tint, agent.url))}
    </HStack>
  );

  const agentList = (lines: number, size: number) => {
    const shown = props.moreLabel ? lines - 1 : lines;
    return (
      <VStack alignment="leading" spacing={size > 24 ? 6 : 4}>
        {agents.slice(0, shown).map((agent) => (
          <Link key={agent.url} destination={agent.url} modifiers={[buttonStyle("plain")]}>
            <HStack spacing={10}>
              {photo(agent.avatar, size, "message.fill", tint)}
              <Text modifiers={[font({ size: 15, weight: "semibold" }), lineLimit(1)]}>{agent.name}</Text>
              <Spacer />
              <Text modifiers={[font({ size: 14, weight: "medium" }), foregroundStyle(secondary)]}>
                {String(agent.count)}
              </Text>
              <Image systemName="chevron.right" color={mutedGray} size={11} />
            </HStack>
          </Link>
        ))}
        {props.moreLabel ? (
          <Link destination={props.listUrl} modifiers={[buttonStyle("plain")]}>
            <HStack>
              <Text modifiers={[font({ size: 13, weight: "medium" }), foregroundStyle(secondary)]}>
                {props.moreLabel}
              </Text>
              <Spacer />
            </HStack>
          </Link>
        ) : null}
      </VStack>
    );
  };

  const spacePill = (island: boolean) =>
    spaceName ? (
      <HStack
        spacing={3}
        modifiers={[
          padding({ horizontal: 7, vertical: 2.5 }),
          background(island ? islandSpacePillBg : spacePillBg, shapes.capsule()),
        ]}
      >
        <Text
          modifiers={[
            font({ size: 11, weight: "semibold" }),
            foregroundStyle(island ? "#F3ECE1" : secondary),
            lineLimit(1),
          ]}
        >
          {spaceName}
        </Text>
      </HStack>
    ) : null;

  const status = (color: string) => (
    <HStack spacing={5}>
      <Image systemName={props.symbol} color={color} size={13} />
      <Text modifiers={[font({ size: 14, weight: "semibold" }), foregroundStyle(color), lineLimit(1)]}>{label}</Text>
    </HStack>
  );

  // In working mode, show the running agents in the latest messaged space clearly, with overflow names.
  const maxWorkingRows = waitingCount > 0 ? 2 : 3;
  const visibleWorkingRows = rows.slice(0, maxWorkingRows);
  const showRunningNamesSummary =
    !stale && props.mode === "working" && runningNames !== "" && runningCount > visibleWorkingRows.length;

  const text = (
    <VStack alignment="leading" spacing={3}>
      {visibleWorkingRows.length > 1 ? (
        <>
          {visibleWorkingRows.map((row) => (
            <HStack key={row.name} spacing={6}>
              <Text modifiers={[font({ size: 14, weight: "semibold" }), lineLimit(1)]}>{row.name}</Text>
              <Text
                markdownEnabled
                modifiers={[font({ size: 14 }), foregroundStyle(secondary), lineLimit(1), privacySensitive()]}
              >
                {row.text}
              </Text>
            </HStack>
          ))}
          {showRunningNamesSummary ? (
            <Text modifiers={[font({ size: 12, weight: "medium" }), foregroundStyle(secondary), lineLimit(1)]}>
              {runningNames}
            </Text>
          ) : null}
        </>
      ) : (
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ size: 15, weight: "semibold" }), lineLimit(1), privacySensitive()]}>
            {props.title}
          </Text>
          <Text
            markdownEnabled={!stale && props.detailMarkdown === true}
            modifiers={[
              font({ size: 13.5 }),
              foregroundStyle(secondary),
              lineLimit(waitingCount > 0 ? Math.min(2, props.detailLines) : props.detailLines),
              privacySensitive(),
            ]}
          >
            {detail}
          </Text>
        </VStack>
      )}
    </VStack>
  );

  // Swift waiting strip: shows agents waiting on permissions/decisions EVEN while other agents run.
  // Suppressed only when the card itself is already a single actionable approval/question with buttons.
  const showWaitingStrip =
    !stale &&
    waitingCount > 0 &&
    !(buttons.length > 0 && waitingCount <= 1 && (props.mode === "approval" || props.mode === "question"));

  const waitingStrip = (island: boolean) => {
    if (!showWaitingStrip) return null;
    const accentColor = island ? islandAmber : amber;
    const pillBg = island ? islandAmberPillBg : amberPillBg;
    const cardBg = island ? islandWaitingCardBg : waitingCardBg;
    const maxRows = island ? 1 : 2;
    const shownWaiting = waitingRows.slice(0, maxRows);
    return (
      <VStack
        alignment="leading"
        spacing={6}
        modifiers={[
          padding({ horizontal: 10, vertical: 8 }),
          background(cardBg, shapes.roundedRectangle({ cornerRadius: 12 })),
        ]}
      >
        <Link destination={waitingUrl} modifiers={[buttonStyle("plain")]}>
          <HStack spacing={6}>
            <Image systemName="checkmark.shield.fill" color={accentColor} size={13} />
            <Text
              modifiers={[
                font({ size: 13, weight: "semibold" }),
                foregroundStyle(accentColor),
                lineLimit(1),
                privacySensitive(),
              ]}
            >
              {waitingSummary || String(waitingCount)}
            </Text>
            <Spacer />
            {reviewLabel ? (
              <HStack
                modifiers={[
                  padding({ horizontal: 8, vertical: 3 }),
                  background(island ? islandAmber : waitingCtaBg, shapes.capsule()),
                ]}
              >
                <Text
                  modifiers={[
                    font({ size: 11.5, weight: "semibold" }),
                    foregroundStyle(island ? "#171411" : waitingCtaFg),
                    lineLimit(1),
                  ]}
                >
                  {reviewLabel}
                </Text>
              </HStack>
            ) : (
              <Image systemName="chevron.right" color={accentColor} size={11} />
            )}
          </HStack>
        </Link>
        {shownWaiting.length > 0 ? (
          <VStack alignment="leading" spacing={4}>
            {shownWaiting.map((row) => (
              <Link key={row.url + row.name} destination={row.url} modifiers={[buttonStyle("plain")]}>
                <HStack spacing={7}>
                  {photo(row.avatar, 18, "checkmark.shield.fill", accentColor)}
                  <Text
                    modifiers={[
                      font({ size: 13, weight: "semibold" }),
                      foregroundStyle(island ? "#FFFFFF" : primary),
                      lineLimit(1),
                    ]}
                  >
                    {row.name}
                  </Text>
                  <Text
                    modifiers={[font({ size: 12.5 }), foregroundStyle(secondary), lineLimit(1), privacySensitive()]}
                  >
                    {row.detail}
                  </Text>
                  <Spacer />
                  <HStack modifiers={[padding({ horizontal: 6, vertical: 2 }), background(pillBg, shapes.capsule())]}>
                    <Text
                      modifiers={[font({ size: 10.5, weight: "semibold" }), foregroundStyle(accentColor), lineLimit(1)]}
                    >
                      {row.kind}
                    </Text>
                  </HStack>
                </HStack>
              </Link>
            ))}
          </VStack>
        ) : null}
      </VStack>
    );
  };

  const footer =
    props.footer && !stale && !showWaitingStrip ? (
      <Text modifiers={[font({ size: 12.5 }), foregroundStyle(secondary), lineLimit(1)]}>{props.footer}</Text>
    ) : null;

  const actions = (island: boolean) =>
    buttons.length > 0 ? (
      <HStack spacing={8}>
        {buttons.map((button) => {
          const solid = island && button.prominent;
          return (
            <Link key={button.url} destination={button.url} modifiers={[buttonStyle("plain")]}>
              <HStack
                modifiers={[
                  frame({ maxWidth: 10_000 }),
                  padding({ horizontal: 10, vertical: 8 }),
                  background(
                    solid ? "#F3ECE1" : button.prominent ? (isLight ? "#B4441F26" : "#EC835833") : "#78788038",
                    shapes.capsule(),
                  ),
                ]}
              >
                <Text
                  modifiers={[
                    font({ size: 14.5, weight: "semibold" }),
                    foregroundStyle(solid ? "#171411" : button.prominent ? craftAccent : primary),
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

  const showSpacePillInHeader = !stale && spaceName !== "" && props.mode !== "working";

  return {
    // Lock Screen: space-aware status + Atelier face + running list + swift amber waiting strip.
    banner: (
      <VStack
        alignment="leading"
        spacing={10}
        modifiers={[padding({ horizontal: 16, vertical: 14 }), widgetURL(props.tapUrl)]}
      >
        <HStack spacing={6}>
          {status(waitSymbol && props.mode !== "working" ? amber : bannerTint)}
          {showSpacePillInHeader ? spacePill(false) : null}
          <Spacer />
          {!stale && runningCount > 0 && props.mode !== "working" ? (
            <HStack
              spacing={3}
              modifiers={[padding({ horizontal: 6, vertical: 2 }), background(spacePillBg, shapes.capsule())]}
            >
              <Image systemName="sparkles" color={craftAccent} size={10.5} />
              <Text modifiers={[font({ size: 11.5, weight: "semibold" }), foregroundStyle(craftAccent)]}>
                {String(runningCount)}
              </Text>
            </HStack>
          ) : null}
          <Text modifiers={[font({ size: 12.5, weight: "medium" }), foregroundStyle(secondary)]}>{props.appName}</Text>
        </HStack>
        {agents.length > 0 ? (
          agentList(showWaitingStrip ? 2 : 3, 26)
        ) : (
          <HStack alignment="top" spacing={12}>
            {avatar(42)}
            <VStack alignment="leading" spacing={4}>
              {text}
              {footer}
            </VStack>
            <Spacer />
          </HStack>
        )}
        {waitingStrip(false)}
        {actions(false)}
      </VStack>
    ),
    // Compact Dynamic Island: Atelier face with amber permission mark whenever anything waits.
    compactLeading: (
      <HStack modifiers={[padding({ leading: 6 }), widgetURL(props.tapUrl)]}>
        {agents.length > 0 ? photos(20) : islandAvatar(22)}
      </HStack>
    ),
    // Compact trailing: shows both running count and amber waiting count when permissions wait.
    compactTrailing: (
      <HStack spacing={4} modifiers={[padding({ trailing: 6 })]}>
        {stale ? (
          <Text modifiers={[font({ size: 15, weight: "semibold" }), foregroundStyle(mutedGray), lineLimit(1)]}>…</Text>
        ) : waitingCount > 0 && runningCount > 0 ? (
          <>
            <Text modifiers={[font({ size: 14, weight: "semibold" }), foregroundStyle("#F3ECE1"), lineLimit(1)]}>
              {String(runningCount)}
            </Text>
            <HStack
              spacing={2}
              modifiers={[padding({ horizontal: 5, vertical: 1.5 }), background(islandAmberPillBg, shapes.capsule())]}
            >
              <Image systemName="checkmark.shield.fill" color={islandAmber} size={10} />
              <Text modifiers={[font({ size: 12.5, weight: "bold" }), foregroundStyle(islandAmber), lineLimit(1)]}>
                {String(waitingCount)}
              </Text>
            </HStack>
          </>
        ) : waitingCount > 0 ? (
          <HStack spacing={3}>
            <Image systemName="checkmark.shield.fill" color={islandAmber} size={12} />
            <Text modifiers={[font({ size: 14, weight: "semibold" }), foregroundStyle(islandAmber), lineLimit(1)]}>
              {waitingCount > 1 ? String(waitingCount) : props.compact}
            </Text>
          </HStack>
        ) : (
          <Text modifiers={[font({ size: 15, weight: "semibold" }), foregroundStyle(islandTint), lineLimit(1)]}>
            {props.compact}
          </Text>
        )}
      </HStack>
    ),
    minimal: <HStack modifiers={[widgetURL(props.tapUrl)]}>{islandAvatar(22)}</HStack>,
    // Expanded Dynamic Island: status on leading, tappable amber waiting pill (or footer) on trailing.
    expandedLeading: (
      <HStack spacing={6} modifiers={[padding({ leading: 8, top: 6 })]}>
        {status(waitSymbol && props.mode !== "working" ? islandAmber : islandTint)}
      </HStack>
    ),
    expandedTrailing: (
      <HStack modifiers={[padding({ trailing: 8, top: 6 })]}>
        {!stale && waitingCount > 0 ? (
          <Link destination={waitingUrl} modifiers={[buttonStyle("plain")]}>
            <HStack
              spacing={4}
              modifiers={[padding({ horizontal: 7, vertical: 3 }), background(islandAmberPillBg, shapes.capsule())]}
            >
              <Image systemName="checkmark.shield.fill" color={islandAmber} size={11} />
              <Text modifiers={[font({ size: 12, weight: "bold" }), foregroundStyle(islandAmber), lineLimit(1)]}>
                {String(waitingCount)}
              </Text>
            </HStack>
          </Link>
        ) : !stale && spaceName !== "" && props.mode !== "working" ? (
          spacePill(true)
        ) : (
          footer
        )}
      </HStack>
    ),
    expandedBottom: (
      <VStack
        alignment="leading"
        spacing={10}
        modifiers={[padding({ horizontal: 8, top: 4, bottom: 8 }), widgetURL(props.tapUrl)]}
      >
        {agents.length > 0 ? (
          agentList(showWaitingStrip ? 2 : 3, 22)
        ) : (
          <HStack alignment="top" spacing={10}>
            {avatar(40)}
            {text}
            <Spacer />
          </HStack>
        )}
        {waitingStrip(true)}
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
}): string {
  return `(function () {
  var c = ${JSON.stringify(constants)};
  var open = ${String(openSealedLiveActivity)};
  var layout = ${String(agentLiveActivityLayout)};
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
    return layout(Object.assign({}, shown, { dir: c.dir }), context);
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
    composeLayout({ dir, seal: "", tag: "", fallback: null }),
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
        composeLayout({ dir, seal: keys?.seal ?? "", tag: keys?.tag ?? "", fallback }),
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
