// The relayed sign-ins of the browser client (`sign-in-relay-v1`), for the server settings, the
// marketplace and the sign-in links of the host's agents. The host starts the sign-in and opens no page. This browser cannot listen for the
// callback, so the user opens the page from the dialog and pastes the address that the browser shows
// at the end. Only its query goes to the host.

import {
  type McpServerConfig,
  type McpSignInRelayPage,
  type McpTestResult,
  relayCallbackQuery,
  type SignInRelayStatus,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { runTeamEffect } from "@openbot/team-client";
import {
  cancelSignInRelay,
  completeSignInRelay,
  signInRelayStatus,
  startLinkSignInRelay,
  startMcpSignInRelay,
  type TeamAdminRequestError,
} from "@openbot/team-client/team-admin-requests";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { currentText } from "@openbot/ui/text";
import { referenceFrom } from "@openbot/user-errors";
import { Effect } from "effect";
import { WebHostRequestError } from "./web-host-connections";

/** How often a sign-in asks the host whether it ended. */
const POLL_MS = 1_000;
/** Matches the host's 10-minute relay TTL so an expired flow ends cleanly instead of polling 404s. */
const RELAY_TIMEOUT_MS = 10 * 60_000;

/** A relayed sign-in that waits for the address the user pastes. */
interface RelayWait {
  cancel: () => void;
  page: URL;
  view: McpSignInRelayPage;
  state: string | null;
  submit: (query: string) => Promise<void>;
}

export interface WebMcpRelay {
  /** Runs the sign-in of `config` on the host until it ends. */
  signIn: (request: TeamApiRequest, config: McpServerConfig, signal?: AbortSignal) => Promise<McpTestResult>;
  /**
   * Runs the sign-in of a link that the agent `agentId` printed until it ends. The host names the page,
   * so any page other than `url` ends the sign-in.
   */
  signInLink: (request: TeamApiRequest, agentId: string, url: string, signal?: AbortSignal) => Promise<McpTestResult>;
  /** The page of the sign-in of `url`, while it waits in this browser. */
  page: (url: string) => McpSignInRelayPage | null;
  /** Opens the page from a click, so the browser does not block it. */
  open: (url: string) => void;
  /** The address that the browser shows at the end of the sign-in. */
  paste: (url: string, address: string) => Promise<void>;
  /** Ends the sign-in on the host while it waits for an address. */
  cancel: (url: string) => void;
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof WebHostRequestError && error.reference === referenceFrom("http", 404);
}

/** `onPage` gets each page when it shows, and `null` when its sign-in ends. */
export function webMcpRelay(
  onPage: (url: string, page: McpSignInRelayPage | null) => void = () => undefined,
): WebMcpRelay {
  const waits = new Map<string, RelayWait>();
  const run = <T>(effect: Effect.Effect<T, TeamAdminRequestError>) =>
    runTeamEffect(effect.pipe(Effect.mapError((error) => error.cause)));
  const pause = (signal: AbortSignal) =>
    new Promise<null>((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve(null);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve(null);
      }, POLL_MS);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  async function follow(
    request: TeamApiRequest,
    url: string,
    start: Effect.Effect<{ flowId: string }, TeamAdminRequestError>,
    chosen: string | null,
    externalSignal?: AbortSignal,
  ): Promise<McpTestResult> {
    if (externalSignal?.aborted) return { toolCount: 0, error: currentText().t("mcp.remote.cancelled") };
    const { flowId } = await run(start);
    const status = () => run(signInRelayStatus(request, flowId));
    const controller = new AbortController();
    const deadline = Date.now() + RELAY_TIMEOUT_MS;
    let endReason: "cancelled" | "timed_out" | null = null;
    let hostCancelled = false;
    const cancelHost = () => {
      if (hostCancelled) return;
      hostCancelled = true;
      void run(cancelSignInRelay(request, flowId)).catch(() => undefined);
    };
    const onExternalAbort = () => {
      endReason ??= "cancelled";
      controller.abort();
      cancelHost();
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    // A new sign-in of the same link can start before this one ends, so this one removes only its own wait.
    let own: RelayWait | null = null;
    const forget = () => {
      if (own !== null && waits.get(url) === own) waits.delete(url);
    };
    const endedResult = (): McpTestResult => ({
      toolCount: 0,
      error:
        endReason === "timed_out" || Date.now() >= deadline
          ? currentText().t("mcp.remote.timedOut")
          : currentText().t("mcp.remote.cancelled"),
    });
    const checkStopped = (): McpTestResult | null => {
      if (controller.signal.aborted || endReason === "cancelled") return endedResult();
      if (Date.now() >= deadline) {
        endReason = "timed_out";
        cancelHost();
        return endedResult();
      }
      return null;
    };
    const readStatus = async (): Promise<SignInRelayStatus | { ended: McpTestResult }> => {
      const stopped = checkStopped();
      if (stopped) return { ended: stopped };
      try {
        return await status();
      } catch (error) {
        if (controller.signal.aborted || endReason !== null) return { ended: endedResult() };
        if (isNotFoundError(error)) {
          hostCancelled = true;
          return {
            ended: {
              toolCount: 0,
              error:
                Date.now() >= deadline ? currentText().t("mcp.remote.timedOut") : sourceText("error.mcp.relayEnded"),
            },
          };
        }
        throw error;
      }
    };
    try {
      let current = await readStatus();
      if ("ended" in current) return current.ended;
      while (!current.result && !current.authorizeUrl) {
        await pause(controller.signal);
        current = await readStatus();
        if ("ended" in current) return current.ended;
      }
      if (current.result) return current.result;
      const page = webPage(current.authorizeUrl ?? "");
      if (!page) return { toolCount: 0, error: sourceText("error.backend.mcpSignInNotWebPage") };
      if (chosen !== null && page.toString() !== chosen) {
        cancelHost();
        return { toolCount: 0, error: sourceText("error.team.signInRelayLinkUnknown") };
      }
      let accept: (next: SignInRelayStatus) => void = () => undefined;
      const completed = new Promise<SignInRelayStatus>((resolve) => {
        accept = resolve;
      });
      const view = { authorizeHost: page.host, listening: false, pasteable: true };
      const cancel = () => {
        endReason ??= "cancelled";
        forget();
        if (!waits.has(url)) onPage(url, null);
        controller.abort();
        cancelHost();
      };
      const submit = async (query: string) => {
        // Keep the wait active until the host accepts the callback query so the user can retry on rejection.
        const next = await run(completeSignInRelay(request, flowId, query));
        forget();
        accept(next);
      };
      own = { cancel, page, view, state: page.searchParams.get("state"), submit };
      waits.set(url, own);
      onPage(url, view);
      // The host can end the sign-in first: its deadline passed, or the user cancelled.
      while (true) {
        const stopped = checkStopped();
        if (stopped) return stopped;
        const submitted = await Promise.race([completed, pause(controller.signal)]);
        if (submitted !== null) {
          current = submitted;
          break;
        }
        const next = await readStatus();
        if ("ended" in next) return next.ended;
        current = next;
        if (current.result) return current.result;
      }
      while (!current.result) {
        await pause(controller.signal);
        const next = await readStatus();
        if ("ended" in next) return next.ended;
        current = next;
      }
      return current.result;
    } catch (error) {
      if (controller.signal.aborted || endReason !== null) return endedResult();
      cancelHost();
      throw error;
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      forget();
      if (!waits.has(url)) onPage(url, null);
    }
  }

  return {
    signIn: (request, config, signal) =>
      follow(request, config.url, startMcpSignInRelay(request, { config }), null, signal),
    signInLink: (request, agentId, url, signal) =>
      follow(request, url, startLinkSignInRelay(request, { agentId, url }), url, signal),
    page: (url) => waits.get(url)?.view ?? null,
    open: (url) => {
      const wait = waits.get(url);
      if (!wait) throw new Error(sourceText("error.mcp.relayEnded"));
      const opened = window.open(wait.page, "_blank", "noopener,noreferrer");
      if (!opened) throw new Error(currentText().t("mcp.remote.popupBlocked"));
    },
    paste: async (url, address) => {
      const wait = waits.get(url);
      if (!wait) throw new Error(sourceText("error.mcp.relayEnded"));
      const query = relayCallbackQuery(address, wait.state);
      if (query === null) throw new Error(sourceText("error.mcp.relayAddressInvalid"));
      await wait.submit(query);
    },
    cancel: (url) => waits.get(url)?.cancel(),
  };
}

/** The page address, when it is a web page. The host chose it, so this browser opens nothing else. */
function webPage(address: string): URL | null {
  const url = URL.parse(address);
  return url?.protocol === "https:" ? url : null;
}
