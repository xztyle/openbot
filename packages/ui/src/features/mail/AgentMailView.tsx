import type {
  AgentMailReadList,
  AgentMailReadMessage,
  AgentMailReadOpen,
  AgentMailReadThread,
} from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import type { JSX } from "@solidjs/web";
import { For, Match, Show, Switch } from "solid-js";
import { Badge } from "../../badge";
import { Button, IconButton } from "../../button";
import { Input } from "../../form";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  ChevronLeft,
  Inbox,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  ShieldAlert,
} from "../../icons";
import { useText } from "../../text";
import { cx } from "../../utils";
import { EmptyState, ErrorState, LoadingState } from "../../view-state";
import { WorkspacePaneHeader } from "../workspace/WorkspacePaneHeader";
import { WorkspaceSelect } from "../workspace/WorkspaceSelect";
import { useRecentTime } from "../workspace/workspace-format";

export interface AgentMailViewMailbox {
  id: string;
  address: string;
  agentId: string;
  agentName: string;
}

export interface AgentMailViewProps {
  /** The mailboxes of the space that the reader may look at. */
  mailboxes: readonly AgentMailViewMailbox[];
  mailboxId: string;
  onMailboxChange: (mailboxId: string) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** The conversations of the mailbox; null until the first read. */
  list: AgentMailReadList | null;
  loading?: boolean | undefined;
  refreshing?: boolean | undefined;
  /** The list could not be read, in the reader's language. */
  error?: string | null | undefined;
  /** The conversation that shows, or null for none. */
  threadId: string | null;
  onThreadChange: (threadId: string | null) => void;
  open: AgentMailReadOpen | null;
  threadLoading?: boolean | undefined;
  threadError?: string | null | undefined;
  onRefresh: () => void;
  /** Opens the agent that owns the mailbox. */
  onOpenAgent?: ((agentId: string) => void) | undefined;
  onBack?: (() => void) | undefined;
  class?: string;
}

/**
 * The inbox of an agent's mailbox, read only: the conversations, and one conversation with its
 * messages. Mail text is a stranger's data, so it shows as plain text: never as HTML, with links as
 * text and no remote pictures. Reading changes nothing, not even the agent's own read marks.
 */
export function AgentMailView(props: AgentMailViewProps): JSX.Element {
  const { t } = useText();
  const mailbox = () => props.mailboxes.find((entry) => entry.id === props.mailboxId) ?? props.mailboxes[0];

  return (
    <section
      class={cx("ws-view agent-mail", props.class)}
      aria-label={t("agentMail.title")}
      data-thread={props.threadId ? "" : undefined}
    >
      <WorkspacePaneHeader
        icon={<Mail aria-hidden="true" />}
        title={t("agentMail.title")}
        subtitle={mailbox()?.address}
        onBack={props.onBack}
        actions={
          <IconButton
            variant="ghost"
            label={t("agentMail.refresh")}
            disabled={props.refreshing || props.loading}
            onClick={() => props.onRefresh()}
          >
            <RefreshCw aria-hidden="true" class={props.refreshing ? "agent-mail-spin" : undefined} />
          </IconButton>
        }
      />
      <div class="agent-mail-body">
        <div class="agent-mail-list-pane">
          <div class="agent-mail-toolbar">
            <Show when={props.mailboxes.length > 1}>
              <WorkspaceSelect
                class="agent-mail-picker"
                value={mailbox()?.id ?? ""}
                label={t("agentMail.mailbox")}
                options={props.mailboxes.map((entry) => ({ value: entry.id, label: entry.address }))}
                onChange={(id) => props.onMailboxChange(id)}
              />
            </Show>
            <div class="ws-view-search agent-mail-search">
              <Search aria-hidden="true" />
              <Input
                size="sm"
                type="search"
                value={props.query}
                aria-label={t("agentMail.search")}
                placeholder={t("agentMail.search")}
                onValueChange={(value) => props.onQueryChange(value)}
              />
            </div>
          </div>
          <Show when={mailbox()}>
            {(current) => (
              <div class="agent-mail-owner">
                <Bot aria-hidden="true" />
                <Show
                  when={props.onOpenAgent}
                  fallback={
                    <span class="agent-mail-owner-text">{t("agentMail.agent", { agent: current().agentName })}</span>
                  }
                >
                  {(openAgent) => (
                    <Button
                      size="xs"
                      variant="ghost"
                      class="agent-mail-owner-link"
                      aria-label={t("agentMail.openAgent", { agent: current().agentName })}
                      onClick={() => openAgent()(current().agentId)}
                    >
                      {t("agentMail.agent", { agent: current().agentName })}
                    </Button>
                  )}
                </Show>
              </div>
            )}
          </Show>
          <div class="agent-mail-list-scroll">
            <Switch>
              <Match when={props.error && !props.list}>
                <ErrorState
                  title={t("agentMail.loadFailed")}
                  description={props.error ?? undefined}
                  onRetry={() => props.onRefresh()}
                  retrying={props.refreshing}
                  size="compact"
                />
              </Match>
              <Match when={!props.list}>
                <LoadingState rows={5} label={t("common.loading")} />
              </Match>
              <Match when={props.list && props.list.threads.length === 0}>
                <Show
                  when={props.query.trim() === ""}
                  fallback={
                    <EmptyState
                      size="compact"
                      icon={<Search />}
                      title={t("agentMail.noMatch")}
                      description={t("agentMail.noMatchHint")}
                    />
                  }
                >
                  <EmptyState
                    size="compact"
                    icon={<Inbox />}
                    title={t("agentMail.empty")}
                    description={t("agentMail.emptyHint")}
                  />
                </Show>
              </Match>
              <Match when={props.list}>
                {(list) => (
                  <>
                    <p class="agent-mail-total">{t("agentMail.total", { count: list().total })}</p>
                    <ul class="agent-mail-threads" aria-label={t("agentMail.threads")}>
                      <For each={list().threads} keyed={(thread) => thread.id}>
                        {(thread) => (
                          <ThreadRow
                            thread={thread()}
                            selected={thread().id === props.threadId}
                            onSelect={() => props.onThreadChange(thread().id)}
                          />
                        )}
                      </For>
                    </ul>
                  </>
                )}
              </Match>
            </Switch>
          </div>
        </div>
        <div class="agent-mail-thread-pane">
          <Switch>
            <Match when={!props.threadId}>
              <EmptyState
                class="agent-mail-pick"
                icon={<Mail />}
                title={t("agentMail.pick")}
                description={t("agentMail.pickHint")}
              />
            </Match>
            <Match when={props.threadError && !props.open}>
              <ErrorState
                title={t("agentMail.threadFailed")}
                description={props.threadError ?? undefined}
                size="compact"
              />
            </Match>
            <Match when={!props.open || props.open.thread.id !== props.threadId}>
              <LoadingState rows={4} label={t("common.loading")} />
            </Match>
            <Match when={props.open}>
              {(open) => (
                <div class="agent-mail-thread">
                  <div class="agent-mail-thread-head">
                    <IconButton
                      class="agent-mail-back"
                      variant="ghost"
                      label={t("agentMail.back")}
                      onClick={() => props.onThreadChange(null)}
                    >
                      <ChevronLeft aria-hidden="true" />
                    </IconButton>
                    <div class="agent-mail-thread-copy">
                      <h3 class="agent-mail-thread-subject">{open().thread.subject || t("agentMail.noSubject")}</h3>
                      <span class="agent-mail-thread-peer">
                        {open().thread.peer} · {t("agentMail.count", { count: open().thread.messages })}
                      </span>
                    </div>
                  </div>
                  <div class="agent-mail-thread-scroll">
                    <Show when={open().thread.olderDropped}>
                      <p class="agent-mail-note" role="note">
                        {open().messageList.length === 0
                          ? t("agentMail.olderDroppedEmpty")
                          : t("agentMail.olderDropped")}
                      </p>
                    </Show>
                    <For each={open().messageList}>{(message) => <MessageCard message={message} />}</For>
                    <p class="agent-mail-safe">{t("agentMail.links")}</p>
                  </div>
                </div>
              )}
            </Match>
          </Switch>
        </div>
      </div>
    </section>
  );
}

function ThreadRow(props: { thread: AgentMailReadThread; selected: boolean; onSelect: () => void }): JSX.Element {
  const { t } = useText();
  const recent = useRecentTime();
  return (
    <li>
      <Button
        variant="ghost"
        class="agent-mail-row"
        aria-current={props.selected ? "true" : undefined}
        onClick={() => props.onSelect()}
      >
        <span
          class="agent-mail-row-direction"
          data-direction={props.thread.lastDirection}
          role="img"
          aria-label={props.thread.lastDirection === "out" ? t("agentMail.sent") : t("agentMail.received")}
        >
          <Show when={props.thread.lastDirection === "out"} fallback={<ArrowDownLeft aria-hidden="true" />}>
            <ArrowUpRight aria-hidden="true" />
          </Show>
        </span>
        <span class="agent-mail-row-main">
          <span class="agent-mail-row-top">
            <span class="agent-mail-row-peer">{props.thread.peer}</span>
            <span class="agent-mail-row-time">{recent(props.thread.lastAt)}</span>
          </span>
          <span class="agent-mail-row-subject">{props.thread.subject || t("agentMail.noSubject")}</span>
          <span class="agent-mail-row-bottom">
            <span class="agent-mail-row-snippet">{props.thread.snippet}</span>
            <Show when={props.thread.messages > 0}>
              <span class="agent-mail-row-count">{props.thread.messages}</span>
            </Show>
          </span>
        </span>
      </Button>
    </li>
  );
}

function MessageCard(props: { message: AgentMailReadMessage }): JSX.Element {
  const { t, format } = useText();
  const incoming = () => props.message.direction === "in";
  return (
    <article class="agent-mail-message" data-direction={props.message.direction}>
      <header class="agent-mail-message-head">
        <dl class="agent-mail-message-meta">
          <div>
            <dt>{t("agentMail.from")}</dt>
            <dd>{props.message.from}</dd>
          </div>
          <div>
            <dt>{t("agentMail.to")}</dt>
            <dd>{props.message.to}</dd>
          </div>
        </dl>
        <div class="agent-mail-message-side">
          <time datetime={new Date(props.message.at).toISOString()}>
            {format.date(props.message.at, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
          <Badge variant={incoming() ? "info-light" : "secondary"}>
            {incoming() ? t("agentMail.outside") : t("agentMail.sent")}
          </Badge>
        </div>
      </header>
      <Show when={props.message.senderUnconfirmed}>
        <p class="agent-mail-warning" role="note">
          <ShieldAlert aria-hidden="true" />
          <span>{t("agentMail.unconfirmed")}</span>
        </p>
      </Show>
      {/* Plain text only: a stranger's mail is never rendered as HTML. */}
      <div class="agent-mail-text" dir="auto">
        {props.message.text || t("agentMail.noText")}
      </div>
      <Show when={props.message.truncated}>
        <p class="agent-mail-cut">{t("agentMail.truncated")}</p>
      </Show>
      <Show when={props.message.attachments.length > 0}>
        <div class="agent-mail-attachments">
          <span class="agent-mail-attachments-label">{t("agentMail.attachments")}</span>
          <ul>
            <For each={props.message.attachments}>
              {(file) => (
                <li>
                  <Paperclip aria-hidden="true" />
                  <span class="agent-mail-attachment-name">{file.name}</span>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </article>
  );
}
