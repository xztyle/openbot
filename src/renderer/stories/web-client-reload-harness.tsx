/*
 * The web client on a slow mock host with spaces and things that wait, for `scripts/web-reload-e2e.ts`:
 * what a reload shows before the host answers. The host has the spaces Trading and Piks, two loop
 * decisions in Trading, and, when it connects, a payment approval of Chief and a working agent.
 * - `?latency=<ms>` delays each host call, `?connect-ms=<ms>` the connection set-up and `?hosts-ms=<ms>`
 *   the account service's server list, as on the owner's phone.
 * - `?fail-first`: the first connect of the page loses its connection and fails, as a first WebRTC
 *   attempt that finds no path; the next one works.
 * - `window.openbotReload.connects` counts the connects; `listed` is true once the server list answered.
 */
import { Toaster } from "@openbot/ui";
import { render } from "@solidjs/web";
import { WebWorkspace } from "../src/features/web-client/WebWorkspace";
import type { WebRuntimeFactory } from "../src/features/web-client/web-client-context";
import type { WebWorkspaceRuntime } from "../src/features/web-client/web-runtime";
import { StaticI18nProvider } from "../src/i18n-context";
import { createMockOpenBot } from "../src/preview/mock-openbot";
import { mockWebRuntimeFor, WEB_PREVIEW_MEMBER_ID } from "../src/preview/mock-web-runtime";
import { seeds } from "./workspace/workspace-app-seeds";
import "../src/styles.css";
import "../src/features/web-client/web-client.css";

const NOW = Date.now();
const params = new URLSearchParams(location.search);
const numberParam = (name: string) => {
  const value = Number(params.get(name));
  return Number.isFinite(value) && value > 0 ? value : 0;
};
const LATENCY = numberParam("latency");
const CONNECT_MS = numberParam("connect-ms");
const HOSTS_MS = numberParam("hosts-ms");
const FAIL_FIRST = params.has("fail-first");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

declare global {
  interface Window {
    openbotReload?: { connects: number; listed: boolean };
  }
}
const reload = { connects: 0, listed: false };
window.openbotReload = reload;

/** Each call of the object waits `LATENCY` first, as a read over a phone's link does. */
function slow<T extends object>(target: T, skip: readonly string[] = []): T {
  if (!LATENCY) return target;
  const wrapped = { ...target };
  for (const [key, value] of Object.entries(target)) {
    if (typeof value !== "function" || skip.includes(key)) continue;
    Object.assign(wrapped, {
      [key]: (...args: unknown[]) => {
        const answer = value.apply(target, args);
        return answer instanceof Promise ? wait(LATENCY).then(() => answer) : answer;
      },
    });
  }
  return wrapped;
}

const runtime: WebRuntimeFactory = (_accountId, events) => {
  const mock = createMockOpenBot({
    channels: seeds(WEB_PREVIEW_MEMBER_ID, { unread: true, working: true }),
    channelMemberId: WEB_PREVIEW_MEMBER_ID,
    loopDecisions: [
      {
        id: "decision-ads",
        spaceId: "trading",
        loopId: "loop-ads",
        itemId: "item-ads",
        kind: "money",
        subject: "experiment",
        title: "Run the spring ad test",
        detail: "Two ad sets for the course, 5 days.",
        amountUsd: 40,
        requestedBy: "research",
        status: "pending",
        createdAt: NOW - 3_600_000,
      },
      {
        id: "decision-question",
        spaceId: "trading",
        loopId: "loop-ads",
        itemId: "item-hook",
        kind: "decision",
        subject: "question",
        title: "Which hook do we open the video with?",
        requestedBy: "research",
        status: "pending",
        createdAt: NOW - 7_200_000,
      },
    ],
    spaces: [
      {
        space: { id: "trading", name: "Trading", slug: "market-trading", icon: null, hue: 215 },
        agentIds: ["research"],
        channelIds: ["cakemaker"],
      },
      { space: { id: "piks", name: "Piks", icon: null, hue: 150 } },
    ],
  });
  let down = false;
  const web = mockWebRuntimeFor(mock, {
    ...events,
    event: (hostId, event) => {
      if (!down) events.event(hostId, event);
    },
  });
  /** As the host does on each connect: its attention list follows the connection. */
  async function sendAttention() {
    await wait(LATENCY);
    mock.emitAgentEvent({
      type: "approval",
      approval: {
        requestId: "approval-pay",
        agentId: "chief",
        threadId: "thread-chief",
        turnId: "turn-chief",
        kind: "permissions",
        command: "Hotmart · pay 19 USD · product atelier-course",
        cwd: null,
        reason: "A payment needs your OK.",
        grantRoot: null,
        permissions: null,
      },
    });
    mock.emitAgentEvent({
      type: "agent-attention-changed",
      items: [
        {
          kind: "approval",
          requestId: "approval-pay",
          agentId: "chief",
          threadId: "thread-chief",
          turnId: "turn-chief",
          createdAt: new Date(NOW - 600_000).toISOString(),
          summary: "Pay $19 for the domain atelier-course.com",
        },
      ],
    });
  }
  const result: WebWorkspaceRuntime = {
    ...web,
    ...(web.channels ? { channels: slow(web.channels) } : {}),
    listHosts: async () => {
      await wait(HOSTS_MS);
      const hosts = await web.listHosts();
      reload.listed = true;
      return hosts;
    },
    connect: async (host) => {
      reload.connects += 1;
      if (CONNECT_MS) await wait(CONNECT_MS);
      if (FAIL_FIRST && reload.connects === 1) {
        down = true;
        events.connection({ hostId: host.hostId, state: "offline", message: null });
        throw new Error("No path to the host.");
      }
      down = false;
      const capabilities = await web.connect(host);
      // The real runtime pins the host's key at its first connect; the local copy needs the pin.
      localStorage.setItem(`openbot.web.host-key:preview-account:${host.hostId}`, host.devicePublicKey);
      void sendAttention();
      return capabilities;
    },
  };
  return slow(result, ["connect", "listHosts", "disconnect", "dispose"]);
};

const root = document.getElementById("root");
if (root)
  render(
    () => (
      <StaticI18nProvider locale="en">
        <div class="web-app">
          <Toaster />
          <WebWorkspace
            accountId="preview-account"
            accountEmail="you@example.com"
            accountName="Preview User"
            accountFetch={fetch}
            onSessionCheck={async () => {}}
            onLogout={async () => {}}
            createRuntime={runtime}
            language="system"
            onChangeLanguage={() => {}}
            appearance="light"
            onChangeAppearance={() => {}}
          />
        </div>
      </StaticI18nProvider>
    ),
    root,
  );
document.documentElement.dataset.openbotColorScheme = "light";
