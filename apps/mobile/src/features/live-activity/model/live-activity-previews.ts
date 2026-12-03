import type { AgentLiveActivityProps, LiveActivityWorkingRow } from "@openbot/team-client/live-activity-props";
import type { AgentLiveActivityNative } from "../agent-live-activity.types";

/**
 * Developer fixtures for the iOS Live Activity, one per state, so a Mac build can start each state
 * in the simulator and take screenshots. The texts are sample data, not interface text: the app
 * never shows these to the owner. In a development build, from the JS console:
 *
 *   globalThis.__atelierLiveActivityPreview("needsYouUrgent")
 *   globalThis.__atelierLiveActivityPreview(null) // ends it
 *
 * Checklist for the Mac build (the layout is `agent-live-activity-widgets.ios.tsx`):
 * 1. `bun run --cwd apps/mobile ios` (a development build with the widget extension), on an iPhone
 *    15 Pro or later simulator, so the Dynamic Island shows. Sign out of every server first, or the
 *    live sync replaces the preview on its next update.
 * 2. For each of working1, working5, needsYou1, needsYouUrgent, both and stale: lock the simulator
 *    (Cmd+L) and screenshot the Lock Screen in light and dark (Features > Toggle Appearance); go
 *    home and screenshot the compact island, long-press it for the expanded island, and open
 *    another app with audio or a timer for the minimal one.
 * 3. Look for: nothing cut at the 160 pt Lock Screen height; the clocks tick (work clock top right,
 *    wait clock in the Needs-you strip and in the compact island); the Needs-you color goes accent,
 *    amber, red across needsYou1, both and needsYouUrgent; each agent row and the strip open the
 *    right `atelier://` link; faces show once the app has written them to the App Group.
 * 4. If this Expo version's native side supports `activityBackgroundTint` (it is in the JS API but
 *    not in the Swift glue here), try a warm paper tint (#F6F1E7 light, #171411 dark) on `banner`.
 */
export type LiveActivityPreviewName = "working1" | "working5" | "needsYou1" | "needsYouUrgent" | "both" | "stale";

const URL = "atelier://live-activity";
const NEEDS_YOU = `${URL}?needsYou=1`;
const MINUTE = 60_000;

function row(name: string, text: string, tint: string): LiveActivityWorkingRow {
  return { name, text, tint, avatar: "", url: `${URL}?server=preview&agent=${name.toLowerCase()}` };
}

const ROWS = [
  row("Lucía", "Preparando el informe de ventas de noviembre", "#E0864F"),
  row("Marco", "Revisando las facturas pendientes", "#5FA8D3"),
  row("Sofía", "Respondiendo a los clientes del día", "#7BC47F"),
];

function base(now: number): AgentLiveActivityProps {
  return {
    mode: "working",
    label: "3 trabajando en Ventas",
    symbol: "sparkles",
    tint: "#EC8358",
    title: "Lucía",
    detail: "Preparando el informe de ventas de noviembre",
    compact: "3",
    compactTint: "#FFFFFF",
    footer: "",
    detailLines: 2,
    detailMarkdown: true,
    rows: ROWS,
    avatar: "",
    tapUrl: `${URL}?list=1`,
    buttons: [],
    agents: [],
    agentCount: 0,
    listUrl: `${URL}?list=1`,
    moreLabel: "",
    appName: "Atelier",
    staleLabel: "No está al día",
    staleDetail: "Abre Atelier para ver el estado actual.",
    spaceName: "Ventas",
    runningCount: 3,
    totalRunningCount: 3,
    waitingCount: 0,
    waitingRows: [],
    waitingUrl: NEEDS_YOU,
    reviewLabel: "Revisar",
    urgency: "info",
    workingSince: now - 12 * MINUTE,
  };
}

function waitingRequest(now: number, urgent: boolean): AgentLiveActivityProps {
  return {
    ...base(now),
    mode: "approval",
    label: "Aprobación",
    symbol: "checkmark.shield.fill",
    tint: "#FF9F0A",
    title: urgent ? "Pagar la factura de Iberdrola (184,20 €)" : "Enviar el presupuesto a Grupo Norte",
    detail: urgent
      ? "Marco necesita tu permiso para pagar con la tarjeta de la empresa."
      : "Lucía quiere enviar el presupuesto revisado por correo.",
    compact: urgent ? "Marco" : "Lucía",
    compactTint: urgent ? "#5FA8D3" : "#E0864F",
    detailMarkdown: false,
    rows: [],
    tapUrl: `${URL}?server=preview&agent=${urgent ? "marco" : "lucía"}`,
    buttons: [
      { label: "Rechazar", url: NEEDS_YOU, prominent: false },
      { label: "Aprobar", url: NEEDS_YOU, prominent: true },
    ],
    runningCount: 0,
    totalRunningCount: 0,
    waitingCount: 1,
    waitingSummary: "1 te necesita",
    urgency: urgent ? "critical" : "info",
    waitingSince: now - (urgent ? 74 : 3) * MINUTE,
    workingSince: undefined,
  };
}

/** The props of each preview state, with clocks relative to `now`. */
export function liveActivityPreview(name: LiveActivityPreviewName, now = Date.now()): AgentLiveActivityProps {
  switch (name) {
    case "working1":
      return {
        ...base(now),
        label: "1 trabajando en Ventas",
        compact: "Trabajando",
        compactTint: "#E0864F",
        rows: ROWS.slice(0, 1),
        runningCount: 1,
        totalRunningCount: 1,
        tapUrl: ROWS[0]?.url ?? `${URL}?list=1`,
        workingSince: now - 4 * MINUTE,
      };
    case "working5":
      return {
        ...base(now),
        label: "5 trabajando en Ventas",
        compact: "5",
        runningCount: 5,
        totalRunningCount: 5,
        workingSince: now - 47 * MINUTE,
      };
    case "needsYou1":
      return waitingRequest(now, false);
    case "needsYouUrgent":
      return waitingRequest(now, true);
    case "both":
      return {
        ...base(now),
        waitingCount: 2,
        waitingSummary: "2 te necesitan: Marco, Sofía",
        waitingRows: [
          { name: "Marco", kind: "Aprobación", detail: "Pagar la factura de Iberdrola", avatar: "", url: NEEDS_YOU },
        ],
        urgency: "warning",
        waitingSince: now - 18 * MINUTE,
      };
    case "stale":
      return base(now);
  }
}

/** Starts (or replaces) the Live Activity with a preview state, or ends it with `null`. */
export function showLiveActivityPreview(native: AgentLiveActivityNative, name: LiveActivityPreviewName | null): void {
  for (const instance of native.starter.getInstances()) void instance.end("immediate").catch(() => undefined);
  if (!name) return;
  const staleDate = name === "stale" ? new Date(Date.now() + 1_000) : undefined;
  native.starter.start(liveActivityPreview(name), staleDate);
}
