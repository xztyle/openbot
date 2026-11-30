import { type GoogleFlowConnectorStatus, UNAVAILABLE_GOOGLE_FLOW_CONNECTOR } from "@openbot/contracts/ipc";
import { currentText } from "@openbot/ui/text";
import { createSignal, onCleanup, onSettled } from "solid-js";
import { type ConnectorController, createConnectorActions } from "./connector-controller";
import type { GoogleFlowConnectorPort, GoogleFlowLiveView } from "./google-flow-connector-port";

/** States in which the host changes the status by itself: the page reads it again while it shows. */
const MOVING = new Set(["checking", "signing-in", "saving"]);
const POLL_MS = 2_000;

/**
 * Google Flow of one server. The host sends no event, so a page that shows it reads the status every
 * two seconds while a check, a sign-in or its hand-over runs, and stops when it settles.
 */
export function createGoogleFlowConnector(
  port: () => GoogleFlowConnectorPort,
  hostName: () => string | undefined,
  liveView: () => GoogleFlowLiveView | undefined,
): ConnectorController {
  const [status, setStatus] = createSignal<GoogleFlowConnectorStatus>(UNAVAILABLE_GOOGLE_FLOW_CONNECTOR);
  const [read, setRead] = createSignal(false);
  const [statusError, setStatusError] = createSignal<string | null>(null);
  const actions = createConnectorActions("connector.googleFlow.actionFailed", "google-flow");
  let statuses = 0;
  let watchers = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The newest state, read here and not from the signal: a signal write shows only after the flush. */
  let state = UNAVAILABLE_GOOGLE_FLOW_CONNECTOR.state;
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const show = (next: GoogleFlowConnectorStatus) => {
    statuses += 1;
    state = next.state;
    setStatus(next);
    setStatusError(null);
    follow();
  };
  const reload = () => {
    const before = statuses;
    void port()
      .status()
      .then((next) => {
        if (!actions.disposed()) show(next);
      })
      .catch((error: unknown) => {
        if (actions.disposed() || before !== statuses) return;
        const { t, errorMessage } = currentText();
        setStatusError(errorMessage(error, t("connector.readFailed")));
      })
      .finally(() => {
        if (!actions.disposed()) setRead(true);
      });
  };
  /** Reads again soon while the host is busy and a page shows the connector. */
  function follow() {
    stopTimer();
    if (watchers === 0 || actions.disposed() || !MOVING.has(state)) return;
    timer = setTimeout(() => {
      timer = null;
      reload();
    }, POLL_MS);
  }
  onSettled(reload);
  onCleanup(stopTimer);

  const run = (action: () => Promise<GoogleFlowConnectorStatus>) => actions.run(action, { done: show });

  return {
    id: "google-flow",
    ready: read,
    available: () => true,
    busy: actions.busy,
    reload,
    watch: () => {
      watchers += 1;
      follow();
      return () => {
        watchers = Math.max(0, watchers - 1);
        if (watchers === 0) stopTimer();
      };
    },
    detail: {
      id: "google-flow",
      props: {
        get status() {
          return status();
        },
        get busy() {
          return actions.busy();
        },
        get statusError() {
          return statusError();
        },
        get hostName() {
          return hostName();
        },
        get signInView() {
          return liveView();
        },
        onRetry: reload,
        onRefresh: () => run(() => port().refresh()),
        onSignIn: () => run(() => port().signIn()),
        onCancelSignIn: () => actions.run(() => port().cancelSignIn(), { waits: false, done: show }),
        onRenew: () => run(() => port().renew()),
        onSignOut: () => run(() => port().signOut()),
        onSaveKeys: (input) => run(() => port().saveKeys(input)),
      },
    },
  };
}
