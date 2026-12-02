/**
 * The first step of the web client, started when the `/app` route loads
 * (`apps/auth-api/src/routes/app.lazy.tsx`) beside the workspace code and the saved language: the
 * account session check. Before, each waited for the one before it: the app code, then the language, then
 * the session, then the workspace code.
 */
/** The browser session check. `WebApp` reads it with the account calls. */
export const WEB_SESSION_PATH = "/api/browser/session";
/** An account request that has no answer by now is over (`WebApp`'s `ACCOUNT_REQUEST_TIMEOUT_MS`). */
const SESSION_TIMEOUT_MS = 15_000;
/** A session answer older than this is not used: the first check of the page reads again. */
const SESSION_FRESH_MS = 10_000;

let session: { response: Promise<Response>; at: number } | null = null;
/**
 * Starts the session check, once. The route starts the workspace code beside it
 * (`@openbot/renderer-web-workspace`); the browser loads that chunk once for both imports.
 */
export function startWebBoot(): void {
  if (typeof window === "undefined") return;
  session ??= {
    response: fetch(WEB_SESSION_PATH, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
    }),
    at: Date.now(),
  };
  // The session check reads it; a failure here is the check's to show.
  session.response.catch(() => undefined);
}

/**
 * The session answer that `startWebBoot` started, once, while it is fresh. The first session check
 * of the page uses it in place of a request of its own.
 */
export function takeBootSession(): Promise<Response> | null {
  const started = session;
  session = null;
  if (!started || Date.now() - started.at > SESSION_FRESH_MS) return null;
  return started.response;
}
