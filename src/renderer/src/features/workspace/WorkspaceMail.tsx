import type { AgentMailReadList, AgentMailReadOpen } from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import { EmptyState } from "@openbot/ui";
import { AgentMailView } from "@openbot/ui/features/mail/AgentMailView";
import { WorkspacePaneHeader } from "@openbot/ui/features/workspace/WorkspacePaneHeader";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";
import { useWorkspace } from "./workspace-context";

/** How often the open view reads the mailbox again. */
const REFRESH_MS = 60_000;
/** How long typing waits before the search reads. */
const SEARCH_DELAY_MS = 250;

/**
 * The Mail view of the space: the inbox of each mailbox of the space's agents, read only. It reads
 * through the host's mail routes, which never mark a thread read for the agent, and reads again every
 * minute while it is open.
 */
export function WorkspaceMailView() {
  const { t, errorMessage } = useText();
  const ws = useWorkspace();
  const [picked, setPicked] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal("");
  const [asked, setAsked] = createSignal("");
  const [list, setList] = createSignal<AgentMailReadList | null>(null);
  const [threadId, setThreadId] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal<AgentMailReadOpen | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [refreshing, setRefreshing] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [threadLoading, setThreadLoading] = createSignal(false);
  const [threadError, setThreadError] = createSignal<string | null>(null);
  let listToken = 0;
  let threadToken = 0;
  let timer: number | undefined;

  const mailbox = () => {
    const mailboxes = ws.mailboxes.list();
    return mailboxes.find((entry) => entry.id === picked()) ?? mailboxes[0] ?? null;
  };

  async function loadList(): Promise<void> {
    const calls = ws.env.mailRead?.();
    const current = mailbox();
    if (!calls || !current) return;
    const mine = ++listToken;
    setRefreshing(true);
    try {
      const answer = await calls.list({ mailboxId: current.id, ...(asked().trim() ? { query: asked().trim() } : {}) });
      if (mine !== listToken) return;
      setList(answer);
      setError(null);
    } catch (failure) {
      if (mine !== listToken) return;
      setError(errorMessage(failure, t("agentMail.loadFailed")));
    }
    setLoading(false);
    setRefreshing(false);
  }

  async function loadThread(id: string): Promise<void> {
    const calls = ws.env.mailRead?.();
    if (!calls) return;
    const mine = ++threadToken;
    setThreadLoading(true);
    try {
      const answer = await calls.read(id);
      if (mine !== threadToken) return;
      setOpen(answer);
      setThreadError(null);
    } catch (failure) {
      if (mine !== threadToken) return;
      setThreadError(errorMessage(failure, t("agentMail.threadFailed")));
    }
    setThreadLoading(false);
  }

  // Another mailbox starts from nothing, so the last one's mail is never read as this one's.
  createEffect(
    () => mailbox()?.id ?? null,
    () => {
      setList(null);
      setError(null);
      setLoading(true);
      setThreadId(null);
      setOpen(null);
      void loadList();
    },
  );

  // The search reads after a short pause in typing.
  createEffect(query, (value) => {
    const wait = window.setTimeout(() => {
      if (value !== asked()) {
        setAsked(value);
        void loadList();
      }
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(wait);
  });

  createEffect(threadId, (id) => {
    setOpen(null);
    setThreadError(null);
    if (id) void loadThread(id);
  });

  onSettled(() => {
    timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadList();
      const id = threadId();
      if (id) void loadThread(id);
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  });
  onCleanup(() => {
    listToken += 1;
    threadToken += 1;
  });

  return (
    <Show
      when={mailbox()}
      fallback={
        <section class="ws-view" aria-label={t("workspace.view.mail")}>
          <WorkspacePaneHeader title={t("workspace.view.mail")} onBack={() => ws.back()} />
          <EmptyState title={t("agentMail.empty")} description={t("agentMail.emptyHint")} />
        </section>
      }
    >
      {(current) => (
        <AgentMailView
          mailboxes={ws.mailboxes.list()}
          mailboxId={current().id}
          onMailboxChange={setPicked}
          query={query()}
          onQueryChange={setQuery}
          list={list()}
          loading={loading()}
          refreshing={refreshing() || threadLoading()}
          error={error()}
          threadId={threadId()}
          onThreadChange={setThreadId}
          open={open()}
          threadLoading={threadLoading()}
          threadError={threadError()}
          onRefresh={() => {
            void loadList();
            const id = threadId();
            if (id) void loadThread(id);
          }}
          onOpenAgent={(agentId) => ws.openAgent(agentId)}
          onBack={() => ws.back()}
        />
      )}
    </Show>
  );
}
