import { parseTrustApprovalCard, plainTrustAction } from "@openbot/contracts/agent-approvals";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type {
  AgentApproval,
  BrowserPreview,
  BrowserTab,
  BrowserTakeoverRequest,
  LocalBrowserSecretResponse,
} from "@openbot/contracts/ipc";
import { classifyFailure } from "@openbot/telemetry";
import {
  Badge,
  Button,
  Check,
  IconButton,
  Input,
  LoaderCircle,
  LogIn,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  RadioGroup,
  toast,
  X,
} from "@openbot/ui";
import { StandingApprovalConfirmation } from "@openbot/ui/components/StandingApprovalConfirmation";
import BrowserLiveView, { type BrowserViewRuntime } from "@openbot/ui/features/browser/BrowserLiveView";
import { BrowserSecretCard } from "@openbot/ui/features/conversation/BrowserSecretCard";
import { BrowserTakeoverPreview } from "@openbot/ui/features/conversation/BrowserTakeoverPreview";
import { type TextValue, useText } from "@openbot/ui/text";
import { usesTouchLayout } from "@openbot/ui/utils";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { AgentProfile } from "../../data";
import { AgentAvatar } from "../agents/AgentAvatar";
import { isSendShortcutKey, type SendShortcut, sendShortcutAriaKey } from "./send-shortcut";

export function ChoiceCard(props: {
  title: string;
  hint?: string;
  choices: string[];
  customChoice?: string;
  pending?: boolean;
  /**
   * Which chord submits a custom answer. Enter keeps the current behavior; in the modifier mode
   * plain Enter does not submit and the single-line field adds no line.
   */
  sendShortcut?: SendShortcut;
  onSubmit: (answer: string) => Promise<boolean>;
}) {
  const { t, errorMessage } = useText();
  const [answer, setAnswer] = createSignal("");
  const [customSelected, setCustomSelected] = createSignal(false);
  const [submitting, setSubmitting] = createSignal(false);
  let customInput: HTMLInputElement | undefined;
  const busy = () => Boolean(props.pending || submitting());
  const selectedChoice = () => (customSelected() ? (props.customChoice ?? "") : answer());
  const submitValue = async (raw: string) => {
    const value = raw.trim();
    if (!value || busy()) return;
    setSubmitting(true);
    try {
      const completed = await props.onSubmit(value);
      if (!completed) setSubmitting(false);
    } catch (error) {
      toast.error(errorMessage(error, t("chat.errorStatus.send")), {
        report: { operation: "turn", source: "system", cause_code: classifyFailure(error) },
      });
      setSubmitting(false);
    }
  };
  const submit = () => submitValue(answer());
  return (
    <div class="choice-card conversation-interaction-card" aria-busy={busy() ? "true" : undefined}>
      <header class="conversation-interaction-header">
        <strong>{props.title}</strong>
        <Badge variant="warning-light" class="conversation-interaction-status" role="status">
          <LoaderCircle class="conversation-interaction-spinner" data-icon="inline-start" aria-hidden="true" />
          {busy() ? t("common.sending") : t("prompt.inputRequired")}
        </Badge>
      </header>
      <p class="choice-card-hint">{props.hint ?? t("prompt.choice.hint")}</p>
      <RadioGroup.Root
        class="choice-options"
        aria-label={props.title}
        value={selectedChoice()}
        disabled={busy()}
        onChange={(choice) => {
          if (choice === props.customChoice) {
            setAnswer("");
            setCustomSelected(true);
            queueMicrotask(() => customInput?.focus());
            return;
          }
          setCustomSelected(false);
          setAnswer(choice);
          void submitValue(choice);
        }}
      >
        <For each={props.choices}>
          {(choice, index) => (
            <RadioGroup.Item class="choice-option-item" value={choice} disabled={busy()}>
              <RadioGroup.ItemInput aria-label={choice} />
              <RadioGroup.ItemControl
                class={[
                  "choice-option",
                  {
                    "choice-option-selected": choice === props.customChoice ? customSelected() : answer() === choice,
                  },
                ]}
              >
                <span class="choice-key">{String.fromCharCode(65 + index())}</span>
                <span>{choice}</span>
              </RadioGroup.ItemControl>
            </RadioGroup.Item>
          )}
        </For>
      </RadioGroup.Root>
      <div class="choice-input-row">
        <Input
          ref={(element) => (customInput = element)}
          class="choice-input"
          value={answer()}
          placeholder={t("prompt.customPlaceholder")}
          aria-label={t("prompt.choice.customLabel")}
          aria-keyshortcuts={sendShortcutAriaKey(props.sendShortcut ?? "enter")}
          maxlength={INPUT_LIMITS.promptAnswerText}
          disabled={busy()}
          onValueChange={(value) => {
            setCustomSelected(true);
            setAnswer(value);
          }}
          onKeyDown={(event) => {
            // The browser owns the key that commits an IME composition. Safari sends it
            // after `compositionend` without `isComposing`; keyCode 229 marks it.
            if (event.isComposing || event.keyCode === 229) return;
            const sendShortcut = props.sendShortcut ?? "enter";
            // Enter to send keeps the previous chord: every Enter sends.
            if (sendShortcut === "enter") {
              if (event.key !== "Enter") return;
            } else if (!isSendShortcutKey(event, sendShortcut)) return;
            event.preventDefault();
            void submit();
          }}
        />
        <Button
          type="button"
          variant="default"
          class="choice-submit"
          aria-keyshortcuts={sendShortcutAriaKey(props.sendShortcut ?? "enter")}
          disabled={busy() || !answer().trim()}
          onClick={() => void submit()}
        >
          {busy() ? t("common.sending") : t("prompt.question.submitAnswer")}
        </Button>
      </div>
    </div>
  );
}

/** What a teammate's request asks of the user, for the title of its card in the delegator's chat. */
export type TeammateRequestKind = "prompt" | "approval" | "browser-takeover";

const TEAMMATE_REQUEST_TITLE = {
  prompt: "prompt.teammate.question",
  approval: "prompt.teammate.approval",
  "browser-takeover": "prompt.teammate.browser",
} as const;

/**
 * A request of a teammate, shown in the chat of the agent that gave it the work. `children` is the
 * card that answers it, the same card as in the teammate's own chat. When `answerHere` is false, the
 * request is answered only in the teammate's chat: a private answer, or a browser step. The card then
 * says so, and does not show the question.
 */
export function TeammateRequestCard(props: {
  name: string;
  agent?: AgentProfile | undefined;
  kind: TeammateRequestKind;
  answerHere: boolean;
  onOpen: () => void;
  children?: JSX.Element;
}) {
  const { t } = useText();
  const title = () => t(TEAMMATE_REQUEST_TITLE[props.kind], { name: props.name });
  return (
    <section class="teammate-request" aria-label={title()}>
      <header class="teammate-request-header">
        <span class="approval-requester">
          <AgentAvatar
            agent={props.agent}
            seed={props.agent ? undefined : props.name}
            class="approval-requester-avatar"
          />
          <span class="approval-requester-name">{title()}</span>
        </span>
        <Button variant="ghost" size="sm" type="button" onClick={() => props.onOpen()}>
          {t("prompt.teammate.open", { name: props.name })}
        </Button>
      </header>
      <Show
        when={props.answerHere}
        fallback={
          <p class="teammate-request-note conversation-interaction-card">
            {props.kind === "browser-takeover"
              ? t("prompt.teammate.browserBody", { name: props.name })
              : t("prompt.teammate.private", { name: props.name })}
          </p>
        }
      >
        {props.children}
      </Show>
    </section>
  );
}

/** The technical text of a trust card: the tool names of its action lines, then the raw call. */
function technicalText(trust: { action: string[]; details: string }): string {
  return [...trust.action.map((line) => plainTrustAction(line).technical ?? ""), trust.details]
    .filter(Boolean)
    .join("\n");
}

export function ApprovalCard(props: {
  approval: AgentApproval;
  onApprove: () => Promise<boolean>;
  onReject: () => Promise<boolean>;
  /**
   * Moves this agent from Ask first to Full access, then accepts the request in hand. Absent at any
   * other level, and where the user may not change the agent's Permissions. The card then reads
   * exactly as it did before this option existed.
   */
  onAlwaysAllow?: (() => Promise<boolean>) | undefined;
  /** The agent this grant would cover, for the confirmation the grant deserves. */
  agentName?: string | undefined;
  /**
   * Who asks, when the surface holds several agents, as a channel does. The header then shows the
   * face and the name above the title. The agent chat leaves it out: its header names the agent.
   * `agent` is missing for a member the agent list no longer holds, and its face follows the name.
   */
  requester?: { name: string; agent?: AgentProfile | undefined };
}) {
  const { t, errorMessage, sourceText } = useText();
  const [submitting, setSubmitting] = createSignal(false);
  const [confirmingAlways, setConfirmingAlways] = createSignal(false);
  // A trust card: what the agent wants and why, the fixed action line, the amount, and the raw call
  // behind the technical details. Each line of the host's text is translated on its own.
  const card = createMemo(() =>
    props.approval.kind === "permissions" ? parseTrustApprovalCard(props.approval.command) : null,
  );
  const reasonLines = createMemo(() =>
    (props.approval.reason ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const hasPermissionPaths = createMemo(() => {
    if (props.approval.kind !== "permissions" || !props.approval.permissions) return false;
    return (
      props.approval.permissions.fileSystem.read.length > 0 || props.approval.permissions.fileSystem.write.length > 0
    );
  });
  const hasNonTrustTechnical = () =>
    Boolean(
      props.approval.command ||
        props.approval.cwd ||
        (props.approval.kind === "file-change" && props.approval.grantRoot) ||
        hasPermissionPaths(),
    );
  let alwaysAllowButton: HTMLButtonElement | undefined;
  const submit = async (decision: "accept" | "decline") => {
    if (submitting()) return;
    setSubmitting(true);
    try {
      const completed = await (decision === "accept" ? props.onApprove() : props.onReject());
      if (!completed) setSubmitting(false);
    } catch (error) {
      toast.error(errorMessage(error, t("prompt.approval.answerFailed")), {
        report: { operation: "turn", source: "system", cause_code: classifyFailure(error) },
      });
      setSubmitting(false);
    }
  };
  const alwaysAllow = async () => {
    const grant = props.onAlwaysAllow;
    if (!grant || submitting()) return;
    setConfirmingAlways(false);
    setSubmitting(true);
    try {
      const completed = await grant();
      if (!completed) setSubmitting(false);
    } catch (error) {
      toast.error(errorMessage(error, t("prompt.approval.grantFailed")), {
        report: { operation: "turn", source: "system", cause_code: classifyFailure(error) },
      });
      setSubmitting(false);
    }
  };

  return (
    <section
      class="approval-card conversation-interaction-card"
      aria-label={
        props.requester ? t("prompt.approval.labelFrom", { name: props.requester.name }) : t("prompt.approval.label")
      }
      aria-busy={submitting() ? "true" : undefined}
    >
      <header class="approval-card-header conversation-interaction-header">
        <div class="approval-card-heading">
          <Show when={props.requester}>
            {(requester) => (
              <span class="approval-requester">
                <AgentAvatar
                  agent={requester().agent}
                  seed={requester().agent ? undefined : requester().name}
                  class="approval-requester-avatar"
                />
                <span class="approval-requester-name">{requester().name}</span>
              </span>
            )}
          </Show>
          <strong>{card() ? t("prompt.approval.title.trust") : t(approvalTitle(props.approval))}</strong>
        </div>
        <Badge variant="warning-light" class="conversation-interaction-status" role="status">
          <LoaderCircle class="conversation-interaction-spinner" data-icon="inline-start" aria-hidden="true" />
          {t("prompt.approval.badge")}
        </Badge>
      </header>
      <Show
        when={card()}
        fallback={
          <>
            <For each={reasonLines()}>{(line) => <p class="approval-reason">{sourceText(line)}</p>}</For>
            <Show when={props.approval.kind === "file-change" && !props.approval.grantRoot}>
              <p class="approval-reason">{t("prompt.approval.agentWorkspace")}</p>
            </Show>
            <Show when={props.approval.kind === "permissions" && props.approval.permissions?.network}>
              <p class="approval-reason">{t("prompt.approval.network")}</p>
            </Show>
          </>
        }
      >
        {(trust) => (
          <div class="approval-trust">
            <Show when={trust().purpose}>
              {(purpose) => (
                <p class="approval-purpose">
                  <Show when={trust().purposeBy === "atelier"}>
                    <span class="approval-purpose-source">{t("prompt.approval.atelierSummary")}</span>
                  </Show>
                  {purpose()}
                </p>
              )}
            </Show>
            <For each={trust().action}>
              {(line) => <p class="approval-action-line">{sourceText(plainTrustAction(line).shown)}</p>}
            </For>
            <Show when={trust().amount}>
              {(amount) => (
                <p class="approval-amount">
                  <span class="approval-detail-label">{t("prompt.approval.amount")}</span>{" "}
                  <strong>{sourceText(amount())}</strong>
                </p>
              )}
            </Show>
            <For each={reasonLines()}>{(line) => <p class="approval-reason-note">{sourceText(line)}</p>}</For>
          </div>
        )}
      </Show>
      <div class="approval-card-content">
        <Show
          when={card()}
          fallback={
            <Show when={hasNonTrustTechnical()}>
              {/* Opt-in only: the owner opens it when they want the raw command or paths; it never opens by itself. */}
              <details class="approval-technical">
                <summary>{t("prompt.approval.technical")}</summary>
                <div class="approval-technical-body">
                  <Show when={props.approval.command || props.approval.cwd}>
                    <div class="approval-command-block">
                      <Show when={props.approval.cwd}>
                        <div class="approval-cwd">{props.approval.cwd}</div>
                      </Show>
                      <Show when={props.approval.command}>
                        {(command) => (
                          <Show when={props.approval.kind === "permissions"} fallback={<code>{command()}</code>}>
                            {/* A non-trust permissions card's lines are translated host prose, not code. */}
                            <p class="approval-permissions-note">
                              {command()
                                .split("\n")
                                .map((line) => sourceText(line))
                                .join("\n")}
                            </p>
                          </Show>
                        )}
                      </Show>
                    </div>
                  </Show>
                  <Show when={props.approval.kind === "file-change" && props.approval.grantRoot}>
                    {(grantRoot) => (
                      <div class="approval-detail-row">
                        <span class="approval-detail-label">{t("prompt.approval.files")}</span>
                        <strong>{grantRoot()}</strong>
                      </div>
                    )}
                  </Show>
                  <Show when={hasPermissionPaths()}>
                    <PermissionDetails permissions={props.approval.permissions} />
                  </Show>
                </div>
              </details>
            </Show>
          }
        >
          {(trust) => (
            <Show when={technicalText(trust()) || hasPermissionPaths()}>
              {/* Opt-in only: the owner opens it when they want the raw call; it never opens by itself. */}
              <details class="approval-technical">
                <summary>{t("prompt.approval.technical")}</summary>
                <div class="approval-technical-body">
                  <Show when={technicalText(trust())}>
                    {(details) => (
                      <div class="approval-command-block">
                        <code>{details()}</code>
                      </div>
                    )}
                  </Show>
                  <Show when={hasPermissionPaths()}>
                    <PermissionDetails permissions={props.approval.permissions} />
                  </Show>
                </div>
              </details>
            </Show>
          )}
        </Show>
        {/* A copy from a runtime snapshot is cut to fit; the reader decides on what shows. */}
        <Show when={"truncated" in props.approval && props.approval.truncated === true}>
          <p class="approval-reason">{t("prompt.approval.truncated")}</p>
        </Show>
      </div>
      <footer class="approval-card-footer">
        <Button
          variant="default"
          type="button"
          class="approval-button"
          disabled={submitting()}
          onClick={() => void submit("accept")}
        >
          {submitting() ? t("common.sending") : t("prompt.approval.allow")}
        </Button>
        <Show when={props.onAlwaysAllow}>
          <Button
            ref={alwaysAllowButton}
            variant="secondary"
            type="button"
            class="approval-button"
            disabled={submitting()}
            onClick={() => setConfirmingAlways(true)}
          >
            {t("prompt.approval.alwaysAllow")}
          </Button>
        </Show>
        <Button
          variant="secondary"
          type="button"
          class="approval-button"
          disabled={submitting()}
          data-cuelume-tap="close"
          data-cuelume-emphasis="normal"
          onClick={() => void submit("decline")}
        >
          {submitting() ? t("prompt.approval.waiting") : t("prompt.approval.deny")}
        </Button>
      </footer>
      <StandingApprovalConfirmation
        open={confirmingAlways()}
        agentName={props.agentName}
        onCancel={() => setConfirmingAlways(false)}
        onConfirm={() => void alwaysAllow()}
        restoreFocusTarget={alwaysAllowButton}
      />
    </section>
  );
}

interface BrowserTakeoverCardProps {
  request?: BrowserTakeoverRequest | undefined;
  agentName: string;
  tab: BrowserTab | undefined;
  preview: BrowserPreview | null;
  previewStatus: "idle" | "loading" | "ready" | "failed";
  decision?: "complete" | "cancel" | null;
  onOpen?: () => void;
  /**
   * Why this client cannot show the page, and what to do instead. It shows when there is no
   * `onOpen`, as on a web client whose host gives no browser view.
   */
  openUnavailable?: string | undefined;
  /**
   * The live view of a host's tab. With it, Take over shows the page in the card on a computer,
   * where the person types and clicks, and Expand opens it in the full view (`onOpen`). A phone
   * opens the full view, which fills the screen.
   */
  liveView?:
    | {
        runtime: BrowserViewRuntime;
        /** The tab to show live, when it is not `tab`: a popup that the takeover tab opened. */
        tabId?: string | undefined;
        clipboard: boolean;
        online: boolean;
      }
    | undefined;
  onComplete: () => Promise<boolean>;
  onCancel: () => Promise<boolean>;
  /** A sign-in on this computer for the tab, when the page refuses a sign-in from the server. */
  onSignInLocally?: (() => void) | undefined;
  /**
   * The agent found that the page refused the sign-in from `server`. The card then asks only for the
   * sign-in on this computer; `signingIn` is true while that sign-in is open.
   */
  signInBlocked?: { server: string; signingIn: boolean } | undefined;
  browserSecret?: {
    loadPreview?: (tabId: string) => Promise<BrowserPreview>;
    /** Offer "Save to Vault" for a password: only on the local server. */
    vaultSave?: boolean | undefined;
    onRespond: (input: LocalBrowserSecretResponse) => Promise<void>;
  };
}

export function BrowserTakeoverCard(props: BrowserTakeoverCardProps) {
  const secretRequest = () =>
    props.request?.secret && !props.request.secret.requiresReload && props.browserSecret ? props.request : undefined;
  return (
    <Show when={secretRequest()} fallback={<BrowserManualTakeoverCard {...props} />}>
      {(request) => {
        const actions = props.browserSecret;
        if (!actions) return null;
        return (
          <BrowserSecretCard
            request={request()}
            onOpen={props.onOpen}
            loadPreview={actions.loadPreview}
            vaultSave={actions.vaultSave}
            onRespond={actions.onRespond}
          />
        );
      }}
    </Show>
  );
}

function BrowserManualTakeoverCard(props: BrowserTakeoverCardProps) {
  const { t } = useText();
  const [submitting, setSubmitting] = createSignal<"complete" | "cancel" | null>(null);
  /** The page is live in the card: the person works in it here, and hands it back from the card. */
  const [watching, setWatching] = createSignal(false);
  const [frameSize, setFrameSize] = createSignal<{ width: number; height: number }>();
  const pageDetails = createMemo(() => browserPageDetails(props.tab, t));
  const live = () => (watching() && !props.decision && props.tab ? props.liveView : undefined);
  const takeOver = () => {
    if (props.liveView && props.tab && !usesTouchLayout()) setWatching(true);
    else props.onOpen?.();
  };
  const expand = () => {
    setWatching(false);
    props.onOpen?.();
  };
  const completed = () => props.decision === "complete";
  const cancelled = () => props.decision === "cancel";
  const accessibleLabel = () =>
    t(
      completed()
        ? "prompt.browser.label.complete"
        : cancelled()
          ? "prompt.browser.label.cancelled"
          : props.signInBlocked
            ? "prompt.browser.signInBlocked.label"
            : "prompt.browser.label.pending",
    );
  const title = () => {
    const host = pageDetails().host;
    const blocked = props.signInBlocked;
    if (!blocked)
      return t(
        completed()
          ? "prompt.browser.title.complete"
          : cancelled()
            ? "prompt.browser.title.cancelled"
            : "prompt.browser.title.pending",
        { host },
      );
    if (completed()) return t("browser.signIn.sent", { site: host, server: blocked.server });
    if (cancelled()) return t("prompt.browser.signInBlocked.cancelledTitle", { host });
    return t("prompt.browser.signInBlocked.title", { host, server: blocked.server });
  };
  const body = () => {
    const blocked = props.signInBlocked;
    if (completed()) return t("prompt.browser.continuing", { name: props.agentName });
    if (cancelled()) return t(blocked ? "prompt.browser.signInBlocked.cancelledBody" : "prompt.browser.cancelledBody");
    return blocked
      ? t("prompt.browser.signInBlocked.body", {
          host: pageDetails().host,
          server: blocked.server,
          name: props.agentName,
        })
      : t("prompt.browser.pendingBody", { name: props.agentName });
  };
  const pageHost = () => {
    const blocked = props.signInBlocked;
    return blocked
      ? t("prompt.browser.signInBlocked.page", { host: pageDetails().host, server: blocked.server })
      : pageDetails().host;
  };
  const submit = async (decision: "complete" | "cancel") => {
    if (submitting() || props.decision) return;
    setSubmitting(decision);
    const completed = await (decision === "complete" ? props.onComplete() : props.onCancel());
    if (!completed) setSubmitting(null);
  };

  return (
    <section
      class="browser-takeover-card conversation-interaction-card"
      data-decision={props.decision ?? undefined}
      aria-label={accessibleLabel()}
      aria-busy={submitting() ? "true" : undefined}
    >
      <header class="browser-takeover-header conversation-interaction-header">
        <h2>{title()}</h2>
        <Show
          when={!props.decision}
          fallback={
            <Badge
              variant={completed() ? "success-light" : "secondary"}
              class="conversation-interaction-status"
              role="status"
            >
              <Show when={completed()} fallback={<X data-icon="inline-start" aria-hidden="true" />}>
                <Check data-icon="inline-start" aria-hidden="true" />
              </Show>
              {completed() ? t("common.done") : t("prompt.browser.cancelled")}
            </Badge>
          }
        >
          <Badge variant="warning-light" class="conversation-interaction-status" role="status">
            <LoaderCircle class="conversation-interaction-spinner" data-icon="inline-start" aria-hidden="true" />
            {props.signInBlocked?.signingIn
              ? t("prompt.browser.signInBlocked.waiting")
              : t("prompt.browser.waitingForYou")}
          </Badge>
        </Show>
      </header>
      <Show when={props.request?.secret?.requiresReload}>
        <p>{t("prompt.browser.reload")}</p>
      </Show>
      <div class="browser-takeover-copy">
        <p>{body()}</p>
        <Show when={!props.onOpen && !props.decision && props.openUnavailable}>
          {(note) => <p class="browser-takeover-unavailable">{note()}</p>}
        </Show>
      </div>

      <figure class="browser-takeover-preview">
        <figcaption class="browser-takeover-preview-bar">
          <Monitor aria-hidden="true" />
          <span title={pageDetails().title}>{pageDetails().title}</span>
          <small title={pageHost()}>{pageHost()}</small>
          <Show when={live()}>
            <IconButton
              variant="ghost"
              size="icon-xs"
              label={t("prompt.browser.expand")}
              onClick={expand}
              disabled={!props.onOpen}
            >
              <Maximize2 aria-hidden="true" />
            </IconButton>
            <IconButton
              variant="ghost"
              size="icon-xs"
              label={t("prompt.browser.stopWatching")}
              onClick={() => setWatching(false)}
            >
              <Minimize2 aria-hidden="true" />
            </IconButton>
          </Show>
        </figcaption>
        <Show when={live()}>
          {(view) => (
            <div
              class="browser-takeover-live"
              style={{
                "--browser-frame-width": String(frameSize()?.width ?? 16),
                "--browser-frame-height": String(frameSize()?.height ?? 10),
              }}
            >
              <BrowserLiveView
                runtime={view().runtime}
                tabId={view().tabId ?? props.tab?.id ?? ""}
                active
                online={view().online}
                clipboard={view().clipboard}
                onFrameSize={setFrameSize}
              />
            </div>
          )}
        </Show>
        <Show
          when={!live() && props.onOpen}
          fallback={
            <div class="browser-takeover-preview-viewport" hidden={Boolean(live())}>
              <BrowserTakeoverPreview
                preview={props.preview}
                previewStatus={props.previewStatus}
                page={pageDetails()}
              />
            </div>
          }
        >
          <Button
            variant="ghost"
            type="button"
            class="browser-takeover-preview-viewport browser-takeover-preview-open"
            aria-label={t("prompt.browser.openPage", { title: pageDetails().title })}
            onClick={takeOver}
          >
            <BrowserTakeoverPreview preview={props.preview} previewStatus={props.previewStatus} page={pageDetails()} />
            <span class="browser-takeover-preview-open-label" aria-hidden="true">
              <Maximize2 />
              {t("common.open")}
            </span>
          </Button>
        </Show>
      </figure>

      <Show when={!props.decision}>
        <footer class="browser-takeover-actions">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="approval-button"
            loading={submitting() === "cancel"}
            loadingLabel={t("prompt.browser.cancelling")}
            disabled={Boolean(submitting())}
            data-cuelume-tap="close"
            onClick={() => void submit("cancel")}
          >
            {t("common.cancel")}
          </Button>
          <div class="browser-takeover-finish">
            <Show
              when={props.signInBlocked && props.onSignInLocally}
              fallback={
                <>
                  <Show when={props.onSignInLocally}>
                    {(signIn) => (
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        class="approval-button"
                        disabled={Boolean(submitting())}
                        onClick={() => signIn()()}
                      >
                        {t("browser.signIn.local")}
                      </Button>
                    )}
                  </Show>
                  <Button
                    variant={props.onOpen && !live() ? "secondary" : "default"}
                    size="sm"
                    type="button"
                    class="approval-button"
                    loading={submitting() === "complete"}
                    loadingLabel={t("prompt.browser.returning")}
                    disabled={Boolean(submitting())}
                    onClick={() => void submit("complete")}
                  >
                    {live() ? t("prompt.browser.handBack", { name: props.agentName }) : t("prompt.browser.done")}
                  </Button>
                  {/* The page is where the person does the step, so opening it is the card's first action. */}
                  <Show when={props.onOpen && !live()}>
                    {(_open) => (
                      <Button
                        variant="default"
                        size="sm"
                        type="button"
                        class="approval-button"
                        disabled={Boolean(submitting())}
                        onClick={takeOver}
                      >
                        <MousePointer2 data-icon="inline-start" aria-hidden="true" />
                        {t("prompt.browser.takeOver")}
                      </Button>
                    )}
                  </Show>
                </>
              }
            >
              {(signIn) => (
                <Button
                  variant="default"
                  size="sm"
                  type="button"
                  class="approval-button"
                  loading={props.signInBlocked?.signingIn}
                  loadingLabel={t("prompt.browser.signInBlocked.waitingButton")}
                  disabled={Boolean(submitting()) || props.signInBlocked?.signingIn}
                  onClick={() => signIn()()}
                >
                  <LogIn data-icon="inline-start" aria-hidden="true" />
                  {t("browser.signIn.local")}
                </Button>
              )}
            </Show>
          </div>
        </footer>
      </Show>
    </section>
  );
}

function browserPageDetails(tab: BrowserTab | undefined, t: TextValue["t"]): { title: string; host: string } {
  const title = tab?.title.trim() || t("prompt.browser.pageFallback");
  if (!tab?.url) return { title, host: t("prompt.browser.hostFallback") };
  try {
    return { title, host: new URL(tab.url).hostname || t("prompt.browser.hostFallback") };
  } catch {
    return { title, host: tab.url };
  }
}

function approvalTitle(approval: AgentApproval | undefined) {
  if (approval?.kind === "command") return "prompt.approval.title.command";
  if (approval?.kind === "file-change") return "prompt.approval.title.fileChange";
  return "prompt.approval.title.permissions";
}

function PermissionDetails(props: { permissions: AgentApproval["permissions"] }) {
  const { t } = useText();
  const details = createMemo(() => {
    const permissions = props.permissions;
    if (!permissions) return [];
    return [
      ...permissions.fileSystem.read.map((path) => t("prompt.approval.read", { path })),
      ...permissions.fileSystem.write.map((path) => t("prompt.approval.write", { path })),
    ];
  });
  return (
    <section class="approval-permissions" aria-label={t("prompt.approval.permissions")}>
      <For each={details()}>{(detail) => <span>{detail}</span>}</For>
    </section>
  );
}
