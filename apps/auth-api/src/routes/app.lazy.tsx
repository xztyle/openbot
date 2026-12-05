import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { AppLoadingShell } from "@openbot/ui/features/account/AppLoadingShell";
import { Dynamic } from "@solidjs/web";
import { createLazyFileRoute } from "@tanstack/solid-router";
import { type Component, createSignal, Loading, lazy, onSettled, Show } from "solid-js";
import { showSavedAppearance } from "../../../../src/renderer/src/features/web-client/web-appearance-preference";
import { startWebBoot } from "../../../../src/renderer/src/features/web-client/web-boot";
import { loadSavedLanguage } from "../../../../src/renderer/src/features/web-client/web-language-preference";
import "../../../../src/renderer/src/features/web-client/web-client.css";

// The session check, web client, workspace, loading screen, and saved language all start in parallel
// as soon as this route's code runs in the browser, avoiding a sequential cold-load waterfall.
startWebBoot();
let webAppPromise: Promise<typeof import("@openbot/renderer-web")> | null = null;
let savedLanguagePromise: Promise<unknown> | null = null;
let loadingScreenPromise: Promise<Component | undefined> | null = null;
let webAppResolved = false;

const loadWebApp = () => {
  if (!webAppPromise) {
    webAppPromise = import("@openbot/renderer-web");
    void webAppPromise.catch(() => {
      webAppPromise = null;
    });
  }
  return webAppPromise;
};

const loadLanguage = () => {
  if (typeof window === "undefined") return Promise.resolve(undefined);
  if (!savedLanguagePromise) {
    savedLanguagePromise = loadSavedLanguage().catch(() => undefined);
  }
  return savedLanguagePromise;
};

const loadLoadingScreen = () => {
  if (typeof window === "undefined") return Promise.resolve(undefined);
  if (!loadingScreenPromise) {
    loadingScreenPromise = import("@openbot/ui/features/account/AppLoadingScreen")
      .then((module) => module.AppLoadingScreen)
      .catch(() => undefined);
  }
  return loadingScreenPromise;
};

function installPushRouteFallback() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
    const data = event.data;
    if (!isDynamicRecord(data) || data.type !== "openbot:open-chat") return;
    if (!/^\/app(?:\/.*)?$/u.test(window.location.pathname)) return;
    const replyPort = event.ports?.[0];
    // Once WebWorkspace mounts, web-push.ts handles openbot:open-chat in place without reloading.
    if (document.querySelector(".web-app-frame")) {
      replyPort?.postMessage({ handled: true });
      return;
    }
    const rawPath = isString(data.path) ? data.path.slice(0, 1024) : "";
    const path = /^\/app(?:\/[\w%.~-]+)*$/u.test(rawPath) ? rawPath : "";
    const hostId = isString(data.hostId) ? data.hostId.slice(0, 128) : "";
    const agentId = isString(data.agentId) ? data.agentId.slice(0, 128) : "";
    const threadId = isString(data.threadId) ? data.threadId.slice(0, 128) : "";
    if (path) {
      // Updating the pathname lets WebWorkspace open this route after boot or sign-in without losing login state.
      window.history.replaceState(window.history.state, "", path);
      replyPort?.postMessage({ handled: true });
      return;
    }
    if (hostId && agentId && !webAppResolved) {
      const url = new URL("/app", window.location.origin);
      url.searchParams.set("host", hostId);
      url.searchParams.set("chat", agentId);
      if (threadId) url.searchParams.set("thread", threadId);
      window.history.replaceState(window.history.state, "", url);
      replyPort?.postMessage({ handled: true });
      return;
    }
    // WebApp already consumed initial query parameters and WebWorkspace is not mounted yet; let sw.js navigate.
    replyPort?.postMessage({ handled: false });
  });
}

if (typeof window !== "undefined") {
  void import("@openbot/renderer-web-workspace").catch(() => undefined);
  void loadWebApp();
  void loadLanguage();
  void loadLoadingScreen();
  installPushRouteFallback();
}

// The saved language loads with the code, so the first screen is not English for a moment. If it
// fails, the web client starts in English and tries again when it shows the language.
const WebApp = lazy(() =>
  Promise.all([loadWebApp(), loadLanguage()]).then(([module]) => {
    webAppResolved = true;
    return { default: module.WebApp };
  }),
);

export const Route = createLazyFileRoute("/app")({ component: BrowserAppPage });
function BrowserAppPage() {
  const [mounted, setMounted] = createSignal(false);
  // The loading crew's faces run only in the browser, so the Worker does not import them. The Worker
  // sends the screen's background, and the browser adds the crew after hydration.
  // The web client shows its own crew on the same clock, so the crew does not start again.
  const [crew, setCrew] = createSignal<Component>();
  // The loading screen takes the saved theme at once. The public pages stay dark after the user leaves.
  onSettled(() => showSavedAppearance());
  onSettled(() => {
    setMounted(true);
    void loadLoadingScreen().then((screen) => {
      if (screen) setCrew(() => screen);
    });
  });
  const fallback = () => (
    <div class="web-app">
      <Show when={crew()} fallback={<AppLoadingShell />}>
        {(screen) => <Dynamic component={screen()} />}
      </Show>
    </div>
  );
  return (
    <div id="root">
      <Show when={mounted()} fallback={fallback()}>
        <Loading fallback={fallback()}>
          <WebApp />
        </Loading>
      </Show>
    </div>
  );
}
