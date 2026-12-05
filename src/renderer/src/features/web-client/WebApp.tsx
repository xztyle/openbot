import { agentTemplateIdFromWebAppSearch, WEB_APP_AGENT_TEMPLATE_PARAM } from "@openbot/contracts/agent-template-links";
import { type FirstTouch, readFirstTouch } from "@openbot/contracts/first-touch";
import { inviteUrlFromWebAppSearch, WEB_APP_INVITE_FIELDS } from "@openbot/contracts/invite-links";
import type { AppVariant, CentralAuthState, CentralAuthUser } from "@openbot/contracts/ipc";
import { pluginSlugFromWebAppSearch, WEB_APP_PLUGIN_PARAM } from "@openbot/contracts/plugin-links";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { formatLocale, resolveLocale } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import { classifyFailure } from "@openbot/telemetry";
import { Button, NotificationObserver, Toaster, toast } from "@openbot/ui";
import { AccountLogin } from "@openbot/ui/features/account/AccountLogin";
import { AppLoadingScreen } from "@openbot/ui/features/account/AppLoadingScreen";
import { currentText } from "@openbot/ui/text";
import { Dynamic } from "@solidjs/web";
import { createEffect, createSignal, createStore, onCleanup, onSettled, Show } from "solid-js";
import type { DesktopAnalyticsProperties } from "../../analytics";
import { configureWebReports, reportNotification } from "../../error-reports";
import { StaticI18nProvider } from "../../i18n-context";
import { ChatChartProvider } from "../conversation/chat-chart";
import type { WebWorkspace } from "./WebWorkspace";
import { createWebAppearancePreference } from "./web-appearance-preference";
import { WEB_APP_BILLING_PARAM } from "./web-billing";
import { takeBootSession, WEB_SESSION_PATH } from "./web-boot";
import type { WebRuntimeFactory } from "./web-client-context";
import { takeHostingReturn } from "./web-hosted-servers";
import { createWebLanguagePreference } from "./web-language-preference";
import { webNetworkFailureMessage } from "./web-network-error";
import { createWebVisualViewport, WEB_TOAST_OFFSET } from "./web-visual-viewport";
import { clearWebWorkspaceCache } from "./web-workspace-cache-storage";

/** An account request that has no answer by now is over, so the screen shows Retry and not a wait without end. */
const ACCOUNT_REQUEST_TIMEOUT_MS = 15_000;
/** Sending the sign-in code waits for the mail server, which can take longer than other account calls. */
const SIGN_IN_CODE_TIMEOUT_MS = 60_000;

// The site loads this before it mounts `WebApp` (`apps/auth-api/src/routes/app.lazy.tsx`).
export { loadSavedLanguage } from "./web-language-preference";

/**
 * The workspace is its own chunk, so the sign-in screen does not wait for it. The `/app` route starts
 * the same import with the app code. A failed import is tried again on the next check.
 */
let workspaceImport: Promise<typeof WebWorkspace> | null = null;
function loadWorkspace(): Promise<typeof WebWorkspace> {
  if (!workspaceImport) {
    workspaceImport = import("./WebWorkspace").then((module) => module.WebWorkspace);
    workspaceImport.catch(() => {
      workspaceImport = null;
    });
  }
  return workspaceImport;
}

/** A sign-in refusal that the login form already shows. */
class SignInIssueShown extends Error {}

/**
 * The account service did not answer, answered late, or failed (5xx, or a page that is not JSON, such
 * as a gateway error). The session can still be valid: only a 401 ends it.
 */
class AccountServiceUnavailable extends Error {}

/** The workspace code chunk failed to load (for example offline or after a deploy). */
class WorkspaceLoadFailed extends Error {}

/**
 * The shared agent a `/app?agent=<id>` link names. The query is removed after it is read, so a reload
 * does not open the preview again.
 */
function takeAgentTemplateLink(): string | null {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(WEB_APP_AGENT_TEMPLATE_PARAM)) return null;
  const id = agentTemplateIdFromWebAppSearch(url.search);
  url.searchParams.delete(WEB_APP_AGENT_TEMPLATE_PARAM);
  window.history.replaceState(window.history.state, "", url);
  return id;
}

/**
 * The invitation a `/app?api=…&server=…&fingerprint=…&invite=…` link names, as the `/join` page
 * passes it on. The fields are removed after they are read, so the secret does not stay in the
 * address bar or the history, and a reload does not open the dialog again.
 */
function takeInviteLink(): string | null {
  const url = new URL(window.location.href);
  if (!WEB_APP_INVITE_FIELDS.some((field) => url.searchParams.has(field))) return null;
  const inviteUrl = inviteUrlFromWebAppSearch(url.search, { allowLocalDevelopmentApiUrl: import.meta.env.DEV });
  for (const field of WEB_APP_INVITE_FIELDS) url.searchParams.delete(field);
  window.history.replaceState(window.history.state, "", url);
  return inviteUrl;
}

/** The plugin listing a `/app?plugin=<slug>` link names. The query is removed after it is read. */
function takePluginLink(): string | null {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(WEB_APP_PLUGIN_PARAM)) return null;
  const slug = pluginSlugFromWebAppSearch(url.search);
  url.searchParams.delete(WEB_APP_PLUGIN_PARAM);
  window.history.replaceState(window.history.state, "", url);
  return slug;
}

type BillingReturn = DesktopAnalyticsProperties<"billing_return_viewed">;

/**
 * A return from Stripe to Billing: `/app?billing=portal` from the Customer Portal, or
 * `/app?billing=license` from license Checkout, with `&cancelled=1` when the user went back. The
 * query is removed after it is read.
 */
function takeBillingReturn(): BillingReturn | null {
  const url = new URL(window.location.href);
  const kind = url.searchParams.get(WEB_APP_BILLING_PARAM);
  if (kind === null) return null;
  const outcome = url.searchParams.get("cancelled") === "1" ? "cancelled" : "completed";
  for (const name of [WEB_APP_BILLING_PARAM, "cancelled"]) url.searchParams.delete(name);
  window.history.replaceState(window.history.state, "", url);
  return kind === "license" || kind === "portal" ? { outcome, kind } : { outcome };
}

/**
 * The query fields of a push notification link, `/app?host=<id>&chat=<id>[&thread=<id>]`. The service
 * worker builds them. The thread is the agent's: the channel that holds it opens instead of the chat.
 */
const CHAT_LINK_FIELDS = { host: "host", chat: "chat", thread: "thread" } as const;

/** The chat that a push notification opened the app on. The query is removed after it is read. */
function takeChatLink(): { hostId: string; agentId: string; threadId: string | null } | null {
  const url = new URL(window.location.href);
  const hostId = url.searchParams.get(CHAT_LINK_FIELDS.host);
  const agentId = url.searchParams.get(CHAT_LINK_FIELDS.chat);
  const threadId = url.searchParams.get(CHAT_LINK_FIELDS.thread);
  if (hostId === null && agentId === null) return null;
  url.searchParams.delete(CHAT_LINK_FIELDS.host);
  url.searchParams.delete(CHAT_LINK_FIELDS.chat);
  url.searchParams.delete(CHAT_LINK_FIELDS.thread);
  window.history.replaceState(window.history.state, "", url);
  if (!hostId || !agentId || hostId.length > 128 || agentId.length > 128) return null;
  return { hostId, agentId, threadId: threadId && threadId.length <= 128 ? threadId : null };
}

export function WebApp(props: { createRuntime?: WebRuntimeFactory } = {}) {
  // This component renders the text provider, so it reads the text of the last provider that rendered.
  const text = currentText();
  const [state, setState] = createStore<{
    account: CentralAuthUser | null;
    loaded: boolean;
    login: CentralAuthState;
    resendAt: number;
  }>({
    account: null,
    loaded: false,
    login: { status: "signed_out" },
    resendAt: 0,
  });
  createEffect(
    () => ({ account: state.account, loaded: state.loaded }),
    ({ account, loaded }) => {
      if (!loaded) return;
      configureWebReports(account);
      // Analytics is optional. A failed import changes nothing in the app.
      import("./web-analytics")
        .then((module) => {
          module.configureWebAnalytics(account);
          if (!account || !billingReturnEvent) return;
          module.trackBillingReturn(billingReturnEvent);
          billingReturnEvent = null;
        })
        .catch(() => undefined);
    },
  );
  // Kept here, not in the workspace, so each link waits through sign-in.
  const [agentTemplateId, setAgentTemplateId] = createSignal(takeAgentTemplateLink());
  const [inviteUrl, setInviteUrl] = createSignal(takeInviteLink());
  const [pluginSlug, setPluginSlug] = createSignal(takePluginLink());
  const initialBillingReturn = takeBillingReturn();
  const initialHostingReturn = takeHostingReturn();
  const [billingReturn, setBillingReturn] = createSignal(initialBillingReturn !== null);
  const [chatLink, setChatLink] = createSignal(takeChatLink());
  const [hostingReturn, setHostingReturn] = createSignal(initialHostingReturn);
  /** Sent once, when analytics has the account. */
  let billingReturnEvent: BillingReturn | null =
    initialBillingReturn ??
    (initialHostingReturn ? { outcome: initialHostingReturn.paid ? "completed" : "cancelled", kind: "plan" } : null);
  const [workspace, setWorkspace] = createSignal<typeof WebWorkspace>();
  const [workspaceError, setWorkspaceError] = createSignal<string | null>(null);
  const [workspaceRetrying, setWorkspaceRetrying] = createSignal(false);
  /** Loads the workspace chunk and surfaces chunk errors separately from account auth failures. */
  async function showAccount(account: CentralAuthUser) {
    if (workspace()) {
      setWorkspaceError(null);
      return account;
    }
    let view: typeof WebWorkspace;
    try {
      view = await loadWorkspace();
    } catch (error) {
      throw new WorkspaceLoadFailed(webNetworkFailureMessage(error) ?? text.t("webClient.notice.reloadHint"), {
        cause: error,
      });
    }
    setWorkspaceError(null);
    setWorkspace(() => view);
    return account;
  }
  async function retryWorkspaceLoad() {
    if (workspaceRetrying()) return;
    const account = state.account;
    if (!account) {
      await checkSession();
      return;
    }
    setWorkspaceRetrying(true);
    try {
      await showAccount(account);
    } catch (error) {
      if (!disposed) {
        setWorkspaceError(
          error instanceof WorkspaceLoadFailed
            ? error.message
            : (webNetworkFailureMessage(error) ?? text.t("webClient.notice.reloadHint")),
        );
      }
    } finally {
      if (!disposed) setWorkspaceRetrying(false);
    }
  }
  // The loading screen stays over the app until its exit ends.
  const [loadingShown, setLoadingShown] = createSignal(true);
  let channel: BroadcastChannel | null = null;
  let disposed = false;
  let sessionGeneration = 0;
  /**
   * The cookie's account session has ended. The server ended its remote sessions in the same write
   * (`endAccountSession`), so the closing workspace does not end them again.
   */
  let sessionEnded = false;
  function clearSession(ended = true) {
    // A signed-out browser keeps no copy of any workspace. A page restored from the cache keeps it.
    if (ended) clearWebWorkspaceCache(null);
    sessionEnded = ended;
    sessionGeneration += 1;
    setWorkspaceError(null);
    setState((draft) => {
      draft.account = null;
      draft.login = { status: "signed_out" };
    });
  }
  const accountFetch: typeof fetch = async (input, init) => {
    const generation = sessionGeneration;
    // The first session check takes the answer that the page started with its code (`web-boot.ts`).
    const response = await ((input === WEB_SESSION_PATH ? takeBootSession() : null) ?? fetch(input, init));
    if (
      !disposed &&
      generation === sessionGeneration &&
      response.status === 401 &&
      input !== "/api/browser/email/start" &&
      input !== "/api/browser/email/verify"
    ) {
      if (state.account) channel?.postMessage("session-changed");
      clearSession();
    }
    return response;
  };
  async function request(
    path: string,
    body?:
      | { email: string }
      | { challengeId: string | null; code: string; firstTouch?: FirstTouch }
      | Record<string, never>,
  ) {
    let response: Response;
    try {
      response = await accountFetch(`/api/browser/${path}`, {
        method: body ? "POST" : "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: body ? { "Content-Type": "application/json", "X-OpenBot-Browser": "1" } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(path === "email/start" ? SIGN_IN_CODE_TIMEOUT_MS : ACCOUNT_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // The browser's own words ("Load failed") say nothing to a reader.
      const message = webNetworkFailureMessage(error);
      throw message ? new AccountServiceUnavailable(message, { cause: error }) : error;
    }
    let value: unknown;
    try {
      value = await response.json();
    } catch (error) {
      throw new AccountServiceUnavailable(webNetworkFailureMessage(error) ?? text.t("webClient.login.requestFailed"), {
        cause: error,
      });
    }
    // A sign-in step shows the service's refusal in the form, below, as before.
    if (response.status >= 500 && path !== "email/start" && path !== "email/verify")
      throw new AccountServiceUnavailable(
        isDynamicRecord(value) && isDynamicRecord(value.error) && isString(value.error.message)
          ? value.error.message
          : text.t("webClient.login.requestFailed"),
      );
    if (!response.ok) {
      if (path === "email/start" || path === "email/verify") {
        const retryAfterSeconds = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
        const issue = {
          code:
            isDynamicRecord(value) && isDynamicRecord(value.error) && isString(value.error.code)
              ? value.error.code
              : "sign_in_failed",
          message:
            isDynamicRecord(value) && isDynamicRecord(value.error) && isString(value.error.message)
              ? value.error.message
              : text.t("webClient.login.failed"),
          ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        };
        setState((draft) => {
          draft.login = draft.login.status === "code_sent" ? { ...draft.login, issue } : { status: "error", issue };
        });
        throw new SignInIssueShown();
      }
      throw new Error(
        isDynamicRecord(value) && isDynamicRecord(value.error) && isString(value.error.message)
          ? value.error.message
          : text.t("webClient.login.requestFailed"),
      );
    }
    return value;
  }
  /** Like the desktop login, a server refusal is shown as the login issue, not also as a thrown error. */
  async function signInRequest(path: "email/start" | "email/verify", body: Parameters<typeof request>[1]) {
    try {
      return await request(path, body);
    } catch (error) {
      if (error instanceof SignInIssueShown) return null;
      throw error;
    }
  }
  function accountFrom(value: unknown): CentralAuthUser {
    if (
      !isDynamicRecord(value) ||
      !isDynamicRecord(value.user) ||
      !isString(value.user.id) ||
      !isString(value.user.email)
    )
      throw new Error(text.t("webClient.login.accountInvalid"));
    return {
      id: value.user.id,
      email: value.user.email,
      name: isString(value.user.name) ? value.user.name : null,
      avatarUrl: isString(value.user.avatarUrl) ? value.user.avatarUrl : null,
    };
  }
  async function checkSession() {
    // A signed-in page that is offline keeps its session. The check would only fail, and show a toast.
    if (state.account && !navigator.onLine) return;
    const generation = sessionGeneration;
    // The workspace code loads beside the session check, not after it.
    void loadWorkspace().catch(() => undefined);
    let resolvedAccount: CentralAuthUser | null = null;
    try {
      resolvedAccount = accountFrom(await request("session"));
      const account = await showAccount(resolvedAccount);
      if (!disposed && generation === sessionGeneration) {
        sessionEnded = false;
        setState((draft) => {
          draft.account = account;
        });
      }
    } catch (error) {
      if (!disposed && generation === sessionGeneration) {
        if (error instanceof WorkspaceLoadFailed && resolvedAccount) {
          sessionEnded = false;
          setWorkspaceError(error.message);
          setState((draft) => {
            draft.account = resolvedAccount;
          });
          return;
        }
        // Signed in, the workspace stays usable. Signed out, the login screen offers a retry, as on desktop.
        // A check on a window focus runs often. A service that is down for a moment is not news: the
        // session stays, and the next check asks again.
        if (state.account && error instanceof AccountServiceUnavailable) return;
        if (state.account)
          toast.error(
            text.sourceText(error instanceof Error ? error.message : text.t("webClient.login.sessionFailed")),
            { report: { operation: "other", source: "system", cause_code: classifyFailure(error) } },
          );
        else
          setState((draft) => {
            draft.login = {
              status: "error",
              issue: { code: "auth_api_unavailable", message: sourceText("error.auth.serviceUnavailable") },
            };
          });
      }
    } finally {
      if (!disposed)
        setState((draft) => {
          draft.loaded = true;
        });
    }
  }
  async function start(email: string) {
    if (Date.now() < state.resendAt) throw new Error(text.t("webClient.login.wait"));
    const value = await signInRequest("email/start", { email });
    if (value === null) return;
    if (!isDynamicRecord(value) || !isString(value.challengeId) || typeof value.resendAt !== "number")
      throw new Error(text.t("webClient.login.responseInvalid"));
    const challengeId = value.challengeId;
    const resendAt = value.resendAt;
    setState((draft) => {
      draft.resendAt = resendAt;
      draft.login = {
        status: "code_sent",
        challengeId,
        email,
        expiresAt: typeof value.expiresAt === "number" ? value.expiresAt : Date.now() + 600000,
        resendAvailableAt: resendAt,
        ...(isString(value.developmentCode) ? { developmentCode: value.developmentCode } : {}),
      };
    });
  }
  async function verify(challengeId: string, code: string) {
    // The first website visit of this browser, so that reports can name the source of a new account.
    const firstTouch = readFirstTouch(() => window.localStorage, Date.now());
    const value = await signInRequest("email/verify", { challengeId, code, ...(firstTouch ? { firstTouch } : {}) });
    if (value === null) return;
    const account = accountFrom(value);
    sessionGeneration += 1;
    sessionEnded = false;
    channel?.postMessage("session-changed");
    try {
      await showAccount(account);
    } catch (error) {
      // The server has used the code and set the session, so keep the authenticated session and offer chunk retry.
      setWorkspaceError(
        error instanceof WorkspaceLoadFailed
          ? error.message
          : (webNetworkFailureMessage(error) ?? text.t("webClient.notice.reloadHint")),
      );
      setState((draft) => {
        draft.account = account;
      });
      return;
    }
    setState((draft) => {
      draft.account = account;
    });
  }
  async function logout() {
    await request("logout", {});
    clearSession();
    channel?.postMessage("session-changed");
  }
  onCleanup(() => {
    disposed = true;
  });
  // Start the session check and workspace chunk load during setup instead of waiting for onSettled.
  void checkSession();
  onSettled(() => {
    channel = new BroadcastChannel("openbot.web.session");
    channel.onmessage = () => {
      clearSession();
      void checkSession();
    };
    // A page restored from the back-forward cache still has its session; its connection ends normally.
    const restore = (event: PageTransitionEvent) => {
      // The first load also fires `pageshow`; only a page restored from the cache checks again.
      if (!event.persisted) return;
      clearSession(false);
      void checkSession();
    };
    window.addEventListener("pageshow", restore);
    return () => {
      disposed = true;
      channel?.close();
      window.removeEventListener("pageshow", restore);
    };
  });
  const variant: AppVariant = import.meta.env.DEV ? "dev" : "production";
  const languagePreference = createWebLanguagePreference();
  const appearancePreference = createWebAppearancePreference();
  createWebVisualViewport();
  return (
    <StaticI18nProvider
      locale={resolveLocale(languagePreference.language(), navigator.language)}
      formatLocale={formatLocale(languagePreference.language(), navigator.language)}
    >
      <ChatChartProvider>
        <NotificationObserver onShown={reportNotification}>
          <div class="web-app">
            <Toaster onToastShown={reportNotification} offset={WEB_TOAST_OFFSET} />
            <Show when={state.loaded}>
              <Show
                keyed
                when={state.account?.id}
                fallback={
                  <AccountLogin
                    variant={variant}
                    state={state.login}
                    onRetry={checkSession}
                    onRequestEmailCode={start}
                    onVerifyEmailCode={verify}
                    onReset={async () => {
                      clearSession();
                      setState((draft) => {
                        draft.resendAt = 0;
                      });
                    }}
                  />
                }
              >
                {(accountId) => (
                  <Show
                    when={workspace()}
                    fallback={
                      <Show when={workspaceError()}>
                        {(message) => (
                          <AppLoadingScreen
                            ready={false}
                            mood="worried"
                            label={text.t("webClient.loading")}
                            title={text.t("webClient.loading")}
                            detail={message()}
                            actions={
                              <>
                                <Button
                                  variant="outline"
                                  disabled={workspaceRetrying()}
                                  onClick={() => void retryWorkspaceLoad()}
                                >
                                  {text.t("common.tryAgain")}
                                </Button>
                                <Button variant="ghost" onClick={() => window.location.reload()}>
                                  {text.t("webClient.notice.reload")}
                                </Button>
                              </>
                            }
                          />
                        )}
                      </Show>
                    }
                  >
                    {(view) => (
                      <Dynamic
                        component={view()}
                        accountId={accountId}
                        accountEmail={state.account?.email ?? ""}
                        accountName={state.account?.name ?? null}
                        accountAvatarUrl={state.account?.avatarUrl ?? null}
                        accountFetch={accountFetch}
                        onSessionCheck={checkSession}
                        accountSessionEnded={() => sessionEnded}
                        onLogout={logout}
                        createRuntime={props.createRuntime}
                        agentTemplateId={agentTemplateId()}
                        onAgentTemplateClose={() => setAgentTemplateId(null)}
                        inviteUrl={inviteUrl()}
                        onInviteClose={() => setInviteUrl(null)}
                        pluginSlug={pluginSlug()}
                        onPluginSlugConsumed={() => setPluginSlug(null)}
                        chatLink={chatLink()}
                        onChatLinkConsumed={() => setChatLink(null)}
                        billingReturn={billingReturn()}
                        onBillingReturnConsumed={() => setBillingReturn(false)}
                        hostingReturn={hostingReturn()}
                        onHostingReturnConsumed={() => setHostingReturn(null)}
                        language={languagePreference.language()}
                        onChangeLanguage={languagePreference.setLanguage}
                        appearance={appearancePreference.appearance()}
                        onChangeAppearance={appearancePreference.setAppearance}
                      />
                    )}
                  </Show>
                )}
              </Show>
            </Show>
            <Show when={loadingShown()}>
              <AppLoadingScreen
                ready={state.loaded}
                // The workspace under it shows its own wait, or the saved copy of the chats: no jump-out over it.
                quickExit={Boolean(state.account)}
                onExited={() => {
                  setLoadingShown(false);
                  void loadWorkspace().catch(() => undefined);
                }}
              />
            </Show>
          </div>
        </NotificationObserver>
      </ChatChartProvider>
    </StaticI18nProvider>
  );
}
