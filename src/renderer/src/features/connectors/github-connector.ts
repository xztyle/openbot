import {
  DISCONNECTED_GITHUB_CONNECTOR,
  type GitHubConnectorRepositories,
  type GitHubConnectorStatus,
} from "@openbot/contracts/ipc";
import { currentText } from "@openbot/ui/text";
import { createEffect, createSignal, onCleanup, onSettled } from "solid-js";
import {
  type ConnectorAnalyticsAction,
  type ConnectorController,
  createConnectorActions,
  NO_WATCH,
} from "./connector-controller";
import { type GitHubConnectorPort, githubConnectorPort } from "./github-connector-port";

/**
 * The GitHub connection of this computer or of a joined server. Reads the status once and then
 * follows the port's `changed` event, because the sign-in finishes in the browser, outside this
 * window. Call it inside a component: the subscription ends with that component.
 *
 * The repository list is read when the connection becomes active, on each `reload`, and when this
 * window gets the focus back after "Choose repositories" opened GitHub.
 *
 * Cancel does not wait for another action. The connect action waits for GitHub's first answer, and
 * Cancel is the way out of that wait.
 */
export function createGitHubConnector(
  port: () => GitHubConnectorPort = githubConnectorPort,
  /** The joined server whose connection this is, or undefined for this computer's. */
  hostName: () => string | undefined = () => undefined,
): ConnectorController {
  const [status, setStatus] = createSignal<GitHubConnectorStatus>(DISCONNECTED_GITHUB_CONNECTOR);
  const [repositories, setRepositories] = createSignal<GitHubConnectorRepositories | null>(null);
  const [repositoriesError, setRepositoriesError] = createSignal<string | null>(null);
  /** False until a status read succeeds. A failed initial read keeps availability unknown instead of unsupported. */
  const [read, setRead] = createSignal(false);
  const [statusError, setStatusError] = createSignal<string | null>(null);
  const actions = createConnectorActions("connector.github.actionFailed", "github");
  /** Each status update or read replaces the one before it, so a slow answer never overwrites a newer one. */
  let statusReads = 0;
  /** Each read replaces the one before it, so a slow answer never overwrites a newer one. */
  let repositoriesRead = 0;
  /** Set when GitHub opened to change the repositories. The next window focus reads them again. */
  let awaitingInstall = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempts = 0;

  const stopRetry = () => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  };
  const show = (next: GitHubConnectorStatus) => {
    statusReads += 1;
    retryAttempts = 0;
    stopRetry();
    setStatus(next);
    setStatusError(null);
    setRead(true);
  };

  const readRepositories = () => {
    const read = ++repositoriesRead;
    void port()
      .repositories()
      .then((next) => {
        if (actions.disposed() || read !== repositoriesRead) return;
        setRepositories(next);
        setRepositoriesError(null);
      })
      .catch((error: unknown) => {
        if (actions.disposed() || read !== repositoriesRead) return;
        const { t, errorMessage } = currentText();
        setRepositoriesError(errorMessage(error, t("connector.github.repositoriesFailed")));
      });
  };
  createEffect(
    () => status().state,
    (state) => {
      if (state === "connected") {
        readRepositories();
        return;
      }
      repositoriesRead += 1;
      setRepositories(null);
      setRepositoriesError(null);
    },
  );
  const onFocus = () => {
    if (statusError() !== null) {
      retryAttempts = 0;
      reload();
      return;
    }
    if (!awaitingInstall || status().state !== "connected") return;
    awaitingInstall = false;
    readRepositories();
  };
  window.addEventListener("focus", onFocus);

  const unsubscribe = port().onChanged((next) => {
    if (!actions.disposed()) show(next);
  });
  const scheduleRetry = () => {
    if (actions.disposed() || retryTimer !== null || retryAttempts >= 4) return;
    const delay = 2_000 * 2 ** retryAttempts;
    retryAttempts += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!actions.disposed() && statusError() !== null) reload();
    }, delay);
  };
  // A failed read keeps the last status (and leaves initial availability unknown so it is not hidden
  // as unsupported) and retries with backoff and on window focus.
  const reload = () => {
    stopRetry();
    if (read() && status().state === "connected") readRepositories();
    const attempt = ++statusReads;
    void port()
      .status()
      .then((next) => {
        if (actions.disposed() || attempt !== statusReads) return;
        show(next);
      })
      .catch((error: unknown) => {
        if (actions.disposed() || attempt !== statusReads) return;
        const { t, errorMessage } = currentText();
        setStatusError(errorMessage(error, t("connector.readFailed")));
        scheduleRetry();
      });
  };
  onSettled(reload);
  onCleanup(() => {
    stopRetry();
    unsubscribe();
    window.removeEventListener("focus", onFocus);
  });

  const run = (
    action: () => Promise<GitHubConnectorStatus | undefined>,
    waits = true,
    track?: ConnectorAnalyticsAction,
  ) =>
    actions.run(action, {
      waits,
      ...(track ? { track } : {}),
      done: (next) => {
        if (next) show(next);
      },
    });
  const connect = () => run(() => port().connect(), true, "connect_started");

  return {
    id: "github",
    ready: read,
    available: () => status().available,
    busy: actions.busy,
    connect,
    reload,
    watch: NO_WATCH,
    detail: {
      id: "github",
      props: {
        get hostName() {
          return hostName();
        },
        get status() {
          return status();
        },
        get busy() {
          return actions.busy();
        },
        get repositories() {
          return repositories();
        },
        get repositoriesError() {
          return repositoriesError();
        },
        onConnect: connect,
        onCancel: () => run(() => port().cancel(), false),
        onDisconnect: () => run(() => port().disconnect(), true, "disconnected"),
        onOpenVerification: () => run(async () => void (await port().openVerification())),
        onOpenInstall: () =>
          run(async () => {
            awaitingInstall = true;
            await port().openInstall();
          }),
      },
    },
  };
}
