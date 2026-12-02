/*
 * The web client on a large mock host, for `scripts/web-perf-stress-e2e.ts`: the workspace seeds plus
 * `?channels=<n>` more channels (default 150) of 40 messages each, one of them (#big) with
 * `?history=<n>` messages (default 3,000), and `?agents=<n>` more agents (default 40). The script
 * drives it through `globalThis.openbotStress`:
 * - `stream(channelId, flushes, gapMs)` streams an agent reply into a channel as the host does: each
 *   flush sends the growing message (`channel-message`) and then `channels-changed`.
 * - `drop(holdMs)` reports the host offline and holds the next connect for `holdMs`. The host's events
 *   of that time are lost, as on a real connection.
 * - `restart(downMs, announce)` makes every connect fail for `downMs`, as a host that restarts, after
 *   the host's restart notice when `announce` is set.
 * - `post(channelId, text)` and `postDm(agentId, text)` add a message on the host.
 * - `?latency=<ms>` delays each host call, as a phone's link does.
 * - `?account-latency=<ms>` delays each call of the account service, as a phone far from it waits.
 * - `calls` counts every call of the runtime and its channel port, by name; `resetCalls()` clears it.
 * - `?link=<bytes per ms>` sends the answers over one ordered link, as the WebRTC request channel
 *   does: each answer waits for the ones before it, and takes its size (`ANSWER_BYTES`, sizes seen
 *   on the owner's host) over the link's rate. `?connect-ms=<ms>` adds the connection set-up.
 * - `done` holds the time (ms since navigation) when each call name first answered.
 */
import type { ChannelMessage, ClientAgentSummary } from "@openbot/contracts/ipc";
import { Toaster } from "@openbot/ui";
import { render } from "@solidjs/web";
import { WebWorkspace } from "../src/features/web-client/WebWorkspace";
import type { WebRuntimeFactory } from "../src/features/web-client/web-client-context";
import type { WebWorkspaceRuntime } from "../src/features/web-client/web-runtime";
import { StaticI18nProvider } from "../src/i18n-context";
import { STORY_AGENT_SUMMARIES } from "../src/preview/fixtures";
import type { MockChannelSeed } from "../src/preview/mock-channels";
import { createMockOpenBot } from "../src/preview/mock-openbot";
import { mockWebRuntimeFor, WEB_PREVIEW_MEMBER_ID } from "../src/preview/mock-web-runtime";
import { seeds } from "./workspace/workspace-app-seeds";
import "../src/styles.css";
import "../src/features/web-client/web-client.css";

function numberParam(name: string, fallback: number): number {
  const value = Number(new URLSearchParams(location.search).get(name));
  return Number.isInteger(value) && value >= 0 && new URLSearchParams(location.search).has(name) ? value : fallback;
}
const CHANNELS = numberParam("channels", 150);
const HISTORY = numberParam("history", 3_000);
const AGENTS = numberParam("agents", 40);
/** `?latency=<ms>`: each call of the host waits this long first, as a read over a phone's link does. */
const LATENCY = numberParam("latency", 0);
/** `?account-latency=<ms>`: each account service call waits this long first, as over a phone's link. */
const ACCOUNT_LATENCY = numberParam("account-latency", 0);
/** `?link=<bytes per ms>`: the answers share one ordered link of this rate. 0: no link. */
const LINK = numberParam("link", 0);
/** `?connect-ms=<ms>`: the time a connect takes, as Signal, ICE, DTLS and authentication do. */
const CONNECT_MS = numberParam("connect-ms", 0);
/** `?hosts-ms=<ms>`: the time the account service takes to answer the server list. */
const HOSTS_MS = numberParam("hosts-ms", 0);
/**
 * The answer sizes of the owner's host (2026-12-02: 144 agents, 1.6-2.0 MB of reads on a connect).
 * Calls not listed are small.
 */
const ANSWER_BYTES: Record<string, number> = {
  listAgents: 298_000,
  conversation: 60_000,
  browserTabs: 180_000,
  getSidebarLayout: 40_000,
  listHiddenAgents: 20_000,
  queues: 250_000,
  queue: 4_000,
  conversationReads: 60_000,
  status: 8_000,
  models: 90_000,
  "channels.listChannels": 120_000,
  "channels.readChannel": 60_000,
};
const done: Record<string, number> = {};
let linkFreeAt = 0;
/** Holds an answer until the link has sent it and the answers before it. */
async function overLink<T>(name: string, value: T): Promise<T> {
  done[name] ??= -1;
  if (LINK) {
    const now = performance.now();
    linkFreeAt = Math.max(now, linkFreeAt) + (ANSWER_BYTES[name] ?? 2_000) / LINK;
    await new Promise((resolve) => setTimeout(resolve, linkFreeAt - now));
  }
  if (done[name] === -1) done[name] = Math.round(performance.now());
  return value;
}
const accountFetch: typeof fetch = async (input, init) => {
  if (ACCOUNT_LATENCY) await new Promise((done) => setTimeout(done, ACCOUNT_LATENCY));
  return fetch(input, init);
};
const START = Date.parse("2026-11-01T08:00:00Z");

declare global {
  interface Window {
    openbotStress?: {
      stream(channelId: string, flushes: number, gapMs: number): Promise<void>;
      drop(holdMs: number): void;
      /**
       * The host goes away for `downMs`: each connect fails until then, as a host that restarts.
       * `announce` first sends the host's restart notice, as a deploy does.
       */
      restart(downMs: number, announce: boolean): void;
      /** When a connect last succeeded, in ms since the epoch. */
      connectedAt: number;
      /** A message from the host in a channel, or from an agent in its chat; lost while the connection is down. */
      post(channelId: string, text: string): Promise<void>;
      postDm(agentId: string, text: string): Promise<void>;
      calls: Record<string, number>;
      done: Record<string, number>;
      resetCalls(): void;
    };
  }
}

const you = { kind: "member" as const, id: WEB_PREVIEW_MEMBER_ID, name: "You" };
const chief = { kind: "agent" as const, id: "chief", name: "Chief" };

function history(channelId: string, count: number): MockChannelSeed["messages"] {
  return Array.from({ length: count }, (_, index): ChannelMessage => {
    const author = index % 2 === 0 ? chief : you;
    return {
      id: `${channelId}-s${index}`,
      channelId,
      sequence: index + 1,
      author,
      taskId: null,
      superseded: false,
      message: {
        id: `${channelId}-sc${index}`,
        author: author.kind === "member" ? "user" : "assistant",
        text: `Message ${index} in ${channelId}: the numbers for week ${index % 52} are in the sheet.`,
        createdAt: new Date(START + index * 13 * 60_000).toISOString(),
        status: "completed",
      },
    };
  });
}

function extraChannels(base: MockChannelSeed): MockChannelSeed[] {
  return Array.from({ length: CHANNELS }, (_, index) => {
    const id = index === 0 ? "big" : `load-${index}`;
    const count = index === 0 ? HISTORY : 40;
    return {
      channel: { ...base.channel, id, name: id, topic: `Load channel ${index}`, description: "", revision: 1 },
      messages: history(id, count),
      readThrough: count - (index % 3),
    };
  });
}

function extraAgents(): ClientAgentSummary[] {
  const template = STORY_AGENT_SUMMARIES[0];
  if (!template) return [];
  return Array.from({ length: AGENTS }, (_, index) => ({
    ...structuredClone(template),
    id: `load-agent-${index}`,
    name: `Load agent ${index}`,
    title: `Worker ${index}`,
  }));
}

/** Counts each call of the object's functions under `prefix.name`. */
function counted<T extends object>(target: T, prefix: string, calls: Record<string, number>): T {
  const wrapped = { ...target };
  for (const [key, value] of Object.entries(target)) {
    if (typeof value !== "function") continue;
    Object.assign(wrapped, {
      [key]: (...args: unknown[]) => {
        const name = `${prefix}${key}`;
        calls[name] = (calls[name] ?? 0) + 1;
        if (key === "listHosts" && HOSTS_MS)
          return new Promise((wait) => setTimeout(wait, HOSTS_MS)).then(() => value.apply(target, args));
        const answer =
          LATENCY || LINK
            ? new Promise((wait) => setTimeout(wait, LATENCY)).then(() => value.apply(target, args))
            : value.apply(target, args);
        // A connect and the host list are not answers on the request channel; a value that is not a
        // promise is not an answer either.
        if (key === "connect" || key === "listHosts" || key === "dispose" || key === "disconnect") return answer;
        return answer instanceof Promise ? answer.then((result) => overLink(name, result)) : answer;
      },
    });
  }
  return wrapped;
}

const runtime: WebRuntimeFactory = (_accountId, events) => {
  const base = seeds(WEB_PREVIEW_MEMBER_ID, { unread: true });
  const general = base[0];
  if (!general) throw new Error("The workspace seeds have no #general.");
  const mock = createMockOpenBot({
    channels: [...base, ...extraChannels(general)],
    channelMemberId: WEB_PREVIEW_MEMBER_ID,
    agents: [...structuredClone(STORY_AGENT_SUMMARIES), ...extraAgents()],
  });
  // While the connection is down, the host's events are lost, as on a real connection.
  let down = false;
  const web = mockWebRuntimeFor(mock, {
    ...events,
    event: (hostId, event) => {
      if (!down) events.event(hostId, event);
    },
  });
  const calls: Record<string, number> = {};
  let hold = 0;
  let downUntil = 0;
  let revision = 1_000;

  async function stream(channelId: string, flushes: number, gapMs: number): Promise<void> {
    const id = `stream-${channelId}-${Date.now()}`;
    let text = "";
    for (let index = 0; index < flushes; index++) {
      text += `word${index} `;
      revision += 1;
      mock.emitAgentEvent({
        type: "channel-message",
        channelId,
        revision,
        message: {
          id,
          channelId,
          sequence: 100_000,
          author: chief,
          taskId: null,
          superseded: false,
          message: {
            id: `${id}-c`,
            author: "assistant",
            text,
            createdAt: new Date().toISOString(),
            status: index === flushes - 1 ? "completed" : "streaming",
          },
        },
      });
      mock.emitAgentEvent({ type: "channels-changed", channelId, revision });
      await new Promise((done) => setTimeout(done, gapMs));
    }
  }

  const stress: NonNullable<Window["openbotStress"]> = {
    connectedAt: 0,
    stream,
    drop(holdMs) {
      hold = holdMs;
      down = true;
      events.connection({ hostId: "preview-host", state: "offline", message: null });
    },
    restart(downMs, announce) {
      downUntil = Date.now() + downMs;
      if (announce) events.event("preview-host", { type: "host-restart", state: "restarting", version: null });
      down = true;
      events.connection({ hostId: "preview-host", state: "offline", message: null });
    },
    async post(channelId, text) {
      await mock.api.agent.channelCommand({
        type: "send",
        operationId: crypto.randomUUID(),
        channelId,
        text,
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      });
    },
    async postDm(agentId, text) {
      mock.updateConversationSnapshot(agentId, (snapshot) => {
        snapshot.messages = [
          ...snapshot.messages,
          {
            id: `dm-${crypto.randomUUID()}`,
            turnId: `dm-turn-${crypto.randomUUID()}`,
            author: "assistant",
            source: "assistant",
            text,
            createdAt: new Date().toISOString(),
            status: "completed",
          },
        ];
      });
    },
    calls,
    done,
    resetCalls() {
      for (const key of Object.keys(calls)) delete calls[key];
    },
  };
  window.openbotStress = stress;
  const result: WebWorkspaceRuntime = {
    ...web,
    ...(web.channels ? { channels: counted(web.channels, "channels.", calls) } : {}),
    connect: async (host) => {
      if (Date.now() < downUntil) throw new Error("The host is offline.");
      const wait = hold;
      hold = 0;
      if (wait) await new Promise((done) => setTimeout(done, wait));
      down = false;
      if (CONNECT_MS) await new Promise((resolve) => setTimeout(resolve, CONNECT_MS));
      const capabilities = await web.connect(host);
      // The real runtime pins the host's key at its first connect; the local copy needs the pin.
      localStorage.setItem(`openbot.web.host-key:preview-account:${host.hostId}`, host.devicePublicKey);
      stress.connectedAt = Date.now();
      return capabilities;
    },
  };
  return counted(result, "", calls);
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
            accountFetch={accountFetch}
            onSessionCheck={() => new Promise((resolve) => setTimeout(resolve, ACCOUNT_LATENCY))}
            onLogout={async () => {}}
            createRuntime={runtime}
            language="system"
            onChangeLanguage={() => {}}
            appearance="dark"
            onChangeAppearance={() => {}}
          />
        </div>
      </StaticI18nProvider>
    ),
    root,
  );
