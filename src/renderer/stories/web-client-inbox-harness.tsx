/*
 * The web client on a mock host with unread messages, for `scripts/workspace-inbox-e2e.ts`: the
 * harness of `web-client-harness.tsx` with the `unread` seeds, so Unreads, Threads, Activity and the
 * sidebar have something unread, and Later has saved messages. Trading (slug `market-trading`) holds
 * Research and #cakemaker.
 */
import type { AgentPhase } from "@openbot/contracts/ipc";
import { Toaster } from "@openbot/ui";
import { render } from "@solidjs/web";
import { WebWorkspace } from "../src/features/web-client/WebWorkspace";
import type { WebRuntimeFactory } from "../src/features/web-client/web-client-context";
import { createWebVisualViewport, WEB_TOAST_OFFSET } from "../src/features/web-client/web-visual-viewport";
import { StaticI18nProvider } from "../src/i18n-context";
import { createMockOpenBot } from "../src/preview/mock-openbot";
import { mockWebRuntimeFor, WEB_PREVIEW_MEMBER_ID } from "../src/preview/mock-web-runtime";
import { seeds } from "./workspace/workspace-app-seeds";
import "../src/styles.css";
import "../src/features/web-client/web-client.css";

/** Two messages saved for later and one completed, so Later has rows in both tabs. */
const SAVED = [
  { messageId: "general-root", state: "saved" },
  { messageId: "general-m8", state: "saved" },
  { messageId: "general-m5", state: "done" },
] as const;

/**
 * A lost connection on demand, for `scripts/web-phone-keyboard-e2e.ts` and `scripts/agent-dm-e2e.ts`:
 * `drop(ms)` reports the host offline, as a dropped or replaced connection does, and holds the next
 * connect for `ms`, so the workspace stays "connecting" that long. Until the connection is back, a channel command or a
 * message to an agent fails as on a dead connection. `sent` lists every send the host took, so a test
 * sees a message that went twice.
 * A file the reader attaches uploads as a draft at once, so `scripts/workspace-composer-e2e.ts` can
 * send a message with files. `harnessUploadMs` makes each upload take that long, as a photo on a phone does.
 * The host refuses a send whose text is in `harnessRefusedTexts`, with the connection up.
 */
declare global {
  interface Window {
    harnessConnection?: {
      drop(holdMs: number): void;
      /** Reports the host's agents in `phase`, as a provider that restarts or stops does. */
      phase(phase: AgentPhase): void;
      sent: { operationId: string; text: string }[];
    };
    harnessUploadMs?: number;
    /** The mock host, so a test can act as the reader's other tab or device. */
    harnessHost?: ReturnType<typeof createMockOpenBot>;
    harnessRefusedTexts?: string[];
  }
}

const runtime: WebRuntimeFactory = (_accountId, events) => {
  const mock = createMockOpenBot({
    channels: seeds(WEB_PREVIEW_MEMBER_ID, { unread: true }),
    channelMemberId: WEB_PREVIEW_MEMBER_ID,
    spaces: [
      {
        space: { id: "trading", name: "Trading", slug: "market-trading", icon: null, hue: 215 },
        agentIds: ["research"],
        channelIds: ["cakemaker"],
      },
      { space: { id: "piks", name: "Piks", icon: null, hue: 150 } },
    ],
  });
  for (const item of SAVED)
    void mock.api.agent.workspaceSetSaved?.({ operationId: crypto.randomUUID(), channelId: "general", ...item });
  window.harnessHost = mock;
  const web = mockWebRuntimeFor(mock, events);
  let hold = 0;
  let down = false;
  const sent: { operationId: string; text: string }[] = [];
  window.harnessConnection = {
    drop(holdMs) {
      hold = holdMs;
      down = true;
      events.connection({ hostId: "preview-host", state: "offline", message: null });
    },
    phase(phase) {
      void mock.api.agent
        .getStatus()
        .then((status) => mock.emitAgentEvent({ type: "status", status: { ...status, phase } }));
    },
    sent,
  };
  const agent = web.channels;
  if (agent) {
    const channelCommand = agent.channelCommand.bind(agent);
    agent.channelCommand = async (command) => {
      if (down) throw new Error("The connection was lost.");
      if (command.type === "send" && window.harnessRefusedTexts?.includes(command.text))
        throw new Error("The host refused this message.");
      const result = await channelCommand(command);
      if (command.type === "send") sent.push({ operationId: command.operationId, text: command.text });
      return result;
    };
  }
  // A message to an agent fails on a dead connection, as a channel command does.
  const send: typeof web.send = async (agentId, text, attachmentDraftIds, replyToMessageId, clientMessageId) => {
    if (down) throw new Error("The connection was lost.");
    const result = await web.send(agentId, text, attachmentDraftIds, replyToMessageId, clientMessageId);
    sent.push({ operationId: clientMessageId ?? "", text });
    return result;
  };
  return {
    ...web,
    send,
    upload: async (file: File) => {
      const wait = window.harnessUploadMs ?? 0;
      if (wait) await new Promise((done) => setTimeout(done, wait));
      return {
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        kind: file.type.startsWith("image/") ? "image" : "file",
        mimeType: file.type || "application/octet-stream",
        previewKind: "none",
        previewUrl: null,
      };
    },
    discard: async () => {},
    connect: async (host) => {
      const wait = hold;
      hold = 0;
      if (wait) await new Promise((done) => setTimeout(done, wait));
      down = false;
      return web.connect(host);
    },
  };
};
const root = document.getElementById("root");
/** `WebApp` keeps the app on the visible part of the phone's screen; this page has no `WebApp`, so it does the same. */
function Harness() {
  createWebVisualViewport();
  return (
    <StaticI18nProvider locale="en">
      <div class="web-app">
        <Toaster offset={WEB_TOAST_OFFSET} />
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
          appearance="dark"
          onChangeAppearance={() => {}}
        />
      </div>
    </StaticI18nProvider>
  );
}
if (root) render(() => <Harness />, root);
