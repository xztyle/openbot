import { isKnownAgentProvider } from "@openbot/contracts/agent-providers";
import { type AttachmentPickerFilter, attachmentAcceptForFilter } from "@openbot/contracts/attachment-files";
import { withoutAttachmentReferences } from "@openbot/contracts/attachment-references";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentWait,
  accountUsageCoversModel,
  canPreviewAttachment,
  type QueueSnapshot,
  usageQuotaForModel,
} from "@openbot/contracts/ipc";
import {
  TEAM_EML_ATTACHMENTS_CAPABILITY,
  TEAM_MEDIA_ATTACHMENTS_CAPABILITY,
  TEAM_TEXT_ATTACHMENTS_CAPABILITY,
  TEAM_ZIP_ATTACHMENTS_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { sourceText } from "@openbot/i18n/source";
import {
  ArrowUp,
  AudioLines,
  Button,
  ConfirmDialog,
  DropdownMenu,
  File,
  Image,
  ImageRemoveButton,
  Input,
  LoaderCircle,
  MessageCircleQuestionMark,
  Mic,
  Plus,
  Puzzle,
  Send,
  SmilePlus,
} from "@openbot/ui";
import { fileBadge } from "@openbot/ui/features/conversation/AttachmentCards";
import { attachmentReferenceTone } from "@openbot/ui/features/conversation/AttachmentReference";
import { AwaitingReplies } from "@openbot/ui/features/conversation/AwaitingReplies";
import { ComposerEditor } from "@openbot/ui/features/conversation/ComposerEditor";
import { ComposerErrorBanner } from "@openbot/ui/features/conversation/ComposerErrorBanner";
import {
  ComposerNotice,
  ComposerSignInNotice,
  ComposerUpdateNotice,
  ComposerUsageLimitNotice,
} from "@openbot/ui/features/conversation/ComposerNotice";
import { ComposerCompactionNotice, ContextUsageMeter } from "@openbot/ui/features/conversation/ContextUsage";
import { CloseIcon, StopIcon } from "@openbot/ui/features/conversation/ConversationIcons";
import { keepComposerFocusOnSendPress } from "@openbot/ui/features/conversation/composer-focus";
import { type OpenWaitItem, OpenWaits } from "@openbot/ui/features/conversation/OpenWaits";
import { ReplyQuote } from "@openbot/ui/features/conversation/ReplyQuote";
import { SavedReplies } from "@openbot/ui/features/conversation/SavedReplies";
import { SpeakingBar } from "@openbot/ui/features/conversation/SpeakingBar";
import { VoiceRecordingMorph, voiceButtonLabel } from "@openbot/ui/features/conversation/VoiceRecordingMorph";
import { EmojiPickerPopover } from "@openbot/ui/features/workspace/emoji-picker-lazy";
import {
  type ComposerFormat,
  ComposerFormatToggle,
  ComposerFormatToolbar,
} from "@openbot/ui/features/workspace/MessageComposer";
import { useText } from "@openbot/ui/text";
import {
  createEffect,
  createMemo,
  createSignal,
  createStore,
  For,
  flush,
  Loading,
  lazy,
  onCleanup,
  Show,
} from "solid-js";
import { reportErrorBanner, reportNotification } from "../../error-reports";
import { attachmentImageSource, openImageAnnotator } from "../../image-annotator";
import { deviceSendShortcut, sendShortcutAriaKey, sendShortcutHintKey } from "../../send-shortcut-preference";
import { speechReading } from "../speech/speech-playback";
import { stopSpokenReply } from "../speech/speech-replies";
import { useSecretHygiene } from "../workspace/workspace-secret-offer";
import { copyComposerSelection, readComposerCopy } from "./composer-clipboard";
import { useConversationViewScope } from "./conversation-scope";
import { useConversationWorkspaceLayout } from "./conversation-workspace-layout";
import { GuardrailPauseNotice } from "./GuardrailPauseNotice";
import { defaultSavedReplies, readSavedReplies, SAVED_REPLIES_STORAGE_KEY, writeSavedReplies } from "./saved-replies";

// Module scope: the composer remounts on navigation, and a dismissed notice must stay dismissed.
const [dismissedCompactions, setDismissedCompactions] = createSignal<Record<string, string>>({});
// Keyed by provider account, then by chat: a recovered window clears every chat of that account.
const [dismissedUsageLimits, setDismissedUsageLimits] = createStore<Record<string, Record<string, string>>>({});

/** @internal Stable HMR boundary for conversation composer. */
export function ConversationComposer() {
  const {
    agentReady,
    acceptsSend,
    providerUpdateRequired,
    attachmentAction,
    attachmentBusy,
    awaitingReplies,
    dismissAwaitingReplies,
    composerFocusRequest,
    composerHasContent,
    currentChatConversationKey,
    currentChatError,
    currentChatErrorReference,
    currentChatErrorRun,
    currentChatErrorPlain,
    currentDraft,
    dismissCurrentChatErrors,
    installedSkills,
    installedSkillsLoadFailed,
    mcpServers,
    editQueuedMessage,
    cancelQueuedMessageEdit,
    editingDeliveryId,
    editingPendingSave,
    openAttachmentPicker,
    openAttachmentPickerFromKey,
    pasteFiles,
    replaceAttachment,
    presentedQueueDeliveries,
    othersWaiting,
    previewAttachment,
    props,
    quoteRequest,
    openQuote,
    queuePanelVisible,
    releaseCutAttachments,
    removeAttachment,
    reorderPresentedQueue,
    replyTarget,
    sendSavedReply,
    setComposerFocusRequest,
    setAttachmentPickerElement,
    setShowComposerActions,
    showComposerActions,
    startVoiceRecording,
    stopVoiceRecording,
    cancelVoiceRecording,
    retryVoiceTranscription,
    voiceRetryAvailable,
    submitComposer,
    submitting,
    unreferencedDraftAttachments,
    updateCurrentDraft,
    updateTeamTyping,
    voiceElapsedSeconds,
    voiceLevels,
    voiceLimitNotice,
    dismissVoiceLimitNotice,
    voiceLiveText,
    voicePhase,
    voiceModelProgress,
    sideQuestionAvailable,
    openSideQuestion,
    voiceConversationAvailable,
    openSidePanelPane,
    activeRightPanel,
    channel,
    providerSilentMinutes,
    providerOffline,
    agentProviderName,
  } = useConversationViewScope();
  const { t, format, sourceText: localizeSourceText } = useText();
  const messageLabel = () =>
    channel
      ? t("channel.composer.placeholder", { name: channel.name() })
      : props.agent?.name
        ? t("composer.placeholder.message", { name: props.agent.name })
        : t("composer.placeholder.messageAgent");
  /** "Replying to Chief" in an agent's chat; a channel keeps "Replying to Agent". */
  const replyLabel = (message: { author: string }) => {
    if (message.author === "you") return t("composer.reply.toYou");
    const name = channel ? undefined : props.agent?.name;
    return name ? t("composer.reply.toName", { name }) : t("composer.reply.toAgent");
  };
  const secrets = useSecretHygiene();
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [skillPickerRequest, setSkillPickerRequest] = createSignal(0);
  /*
   * The owner's DM with an agent has the workspace's message box: the formatting toolbar, "Aa" and
   * emoji, in a box that keeps two rows. The agent's own controls stay: the "+" menu, the context
   * meter, the microphone, Stop and Send.
   */
  const workspaceLayout = channel ? null : useConversationWorkspaceLayout();
  const workspaceBox = workspaceLayout?.composer;
  const [formatRequest, setFormatRequest] = createSignal<{ id: number; format: ComposerFormat } | undefined>();
  const [textRequest, setTextRequest] = createSignal<{ id: number; text: string } | undefined>();
  const [emojiOpen, setEmojiOpen] = createSignal(false);
  const applyFormat = (next: ComposerFormat) =>
    setFormatRequest((current) => ({ id: (current?.id ?? 0) + 1, format: next }));
  let skillPickerChosen = false;
  // A pending Save keeps its exact request for retry. Block changes until retry or cancel.
  const savePending = () => Boolean(editingDeliveryId() && editingPendingSave());
  /** How many more files the draft takes, so an upload names a file it cannot attach before it starts. */
  const attachmentRoom = () => Math.max(0, INPUT_LIMITS.attachments - currentDraft().attachments.length);
  const [deleteQueuedOpen, setDeleteQueuedOpen] = createSignal(false);
  /**
   * Save with nothing left to save cannot succeed, and failing without a word looks like a dead
   * button. It asks whether the person means to delete the queued message instead.
   */
  const submit = () => {
    const draft = currentDraft();
    const emptyEdit = !draft.text.trim() && draft.attachments.length === 0;
    if (editingDeliveryId() && !savePending() && voicePhase() === "idle" && emptyEdit) {
      setDeleteQueuedOpen(true);
      return;
    }
    // A pasted key or password never reaches the agent: a marker takes its place before the send,
    // and a notice offers to save it in Secrets. A box that cannot send yet, such as while the
    // agent starts, gets its draft back as written and says nothing.
    const scanned = secrets.scan(draft.text);
    if (scanned.found.length > 0) flush(() => updateCurrentDraft({ text: scanned.text }));
    if (submitComposer()) secrets.offer(scanned.found);
    else if (scanned.found.length > 0) flush(() => updateCurrentDraft({ text: draft.text }));
  };
  // A provider start, restart or server reconnect is short. Keys typed in it must not drop, so only a
  // lasting stop locks the text. Sending still waits for the agent. Without an agent, no draft keeps the text.
  const editorLocked = () =>
    !agentReady() &&
    !((props.agent || channel) && (props.agentStatus.phase === "starting" || props.agentStatus.phase === "restarting"));
  /*
   * A memo of the component: the toolbar's buttons read `disabled` in an effect, and the agent's
   * status behind `editorLocked` makes a memo when it is read. Made there, it halted the chat.
   */
  const formatLocked = createMemo(
    () => submitting() || voicePhase() === "transcribing" || editorLocked() || savePending(),
  );
  // The mention picker grows out of the same edge as the queue, so only one of them holds it.
  const queueVisible = () => queuePanelVisible() && !pickerOpen();
  const awaitingVisible = () => awaitingReplies().length > 0 && !pickerOpen();
  const waitItems = createMemo(() => openWaitItems(props.waits ?? [], props.queue));
  const waitsVisible = () => waitItems().length > 0 && Boolean(props.onCancelWait) && !pickerOpen();
  const slotOpen = () => queueVisible() || awaitingVisible() || waitsVisible();
  // A channel has many speakers, so it has no voice input.
  const voiceAvailable = () => !channel && !props.runtime;
  // The person's own list, or null while they keep the shipped replies. Another tab can change it.
  const [customReplies, setCustomReplies] = createSignal(readSavedReplies());
  const savedReplies = () => customReplies() ?? defaultSavedReplies(t);
  const syncSavedReplies = (event: StorageEvent) => {
    if (event.key === null || event.key === SAVED_REPLIES_STORAGE_KEY) setCustomReplies(readSavedReplies());
  };
  window.addEventListener("storage", syncSavedReplies);
  onCleanup(() => window.removeEventListener("storage", syncSavedReplies));
  const saveReplies = (replies: string[] | null) => {
    writeSavedReplies(replies);
    setCustomReplies(replies);
  };
  /** Send replaces Stop once the composer holds something; Stop then stands beside it instead. */
  const stopBesideSend = () => Boolean(editingDeliveryId()) || composerHasContent();
  /**
   * The messages "Stop and clear queue" cancels. The queue is cleared before the turn is stopped: the
   * turn that stops starts the next queued message as it ends, so a message left in the queue would
   * start the moment the user stopped the agent.
   */
  const stopAndClearQueue = async () => {
    const queued = presentedQueueDeliveries().filter((delivery) => delivery.status === "queued");
    await Promise.allSettled(queued.map((delivery) => props.onCancelQueuedMessage(delivery.id)));
    void props.onStop();
  };
  /** The reply of this agent that is read aloud. The voice pane shows its own. */
  const speaking = () => {
    const reading = speechReading();
    return reading &&
      reading.agentId === props.agent?.id &&
      reading.serverId === (props.server?.id ?? "local") &&
      activeRightPanel() !== "voice"
      ? reading
      : null;
  };
  const context = () =>
    props.contextState?.agentId === props.agent?.id && props.contextState?.threadId === props.agent?.threadId
      ? props.contextState
      : undefined;
  const compaction = () => {
    const value = context()?.compaction;
    return value && value.id !== dismissedCompactions()[currentChatConversationKey() ?? ""] ? value : null;
  };

  /**
   * The provider status is the only source of truth for a signed-out provider, so the notice and the
   * model picker's "Sign in required" label can never disagree, and the notice is shown before the
   * user sends rather than only after a request comes back 401.
   */
  const signInRequired = createMemo(() => {
    const provider = props.agent?.provider;
    if (!provider || !props.onSignInProvider) return null;
    // OpenCode is signed in by pasting a key in settings, not by a login this button can start, so
    // its notice would carry a button that does nothing. Every other provider opens its own OAuth.
    if (provider === "opencode") return null;
    const status = props.agentStatus.providers?.find((item) => item.id === provider);
    return status?.state === "sign-in-required" ? status : null;
  });
  /**
   * An expired OpenCode key is replaced in this server's Providers settings, so its banner opens
   * them (#2544). The banner holds the error in the reader's language, and that text has no
   * placeholder, so it is compared whole.
   */
  const updateOpenCodeKey = () => {
    if (props.agent?.provider !== "opencode") return undefined;
    const expired = localizeSourceText(sourceText("error.provider.opencodeKeyExpired"));
    return currentChatError() === expired ? props.onManageProviders : undefined;
  };
  /**
   * A provider whose sign-in ended: its banner carries the same sign-in as Settings › Providers. The
   * banner holds the text in the reader's language, so it is compared whole. While the provider reads
   * `sign-in-required`, the notice above has the sign-in, so the banner does not repeat it.
   */
  const signInAgain = () => {
    const provider = props.agent?.provider;
    if (!provider || !isKnownAgentProvider(provider) || !props.onSignInProvider || signInRequired()) return null;
    const signedOut = t("agent.error.providerSignedOut", { provider: agentProviderName() ?? "" });
    return currentChatError() === signedOut ? provider : null;
  };
  /** Why the running turn has no reply: the computer is offline, or the provider sends nothing. */
  const providerWaitNotice = createMemo(() => {
    const provider = agentProviderName();
    if (!provider) return null;
    if (providerOffline())
      return { title: t("composer.providerWait.offlineTitle"), body: t("composer.providerWait.offline", { provider }) };
    const minutes = providerSilentMinutes();
    if (minutes === null) return null;
    const duration = format.number(minutes, { style: "unit", unit: "minute", unitDisplay: "long" });
    return { title: undefined, body: t("composer.providerWait.silent", { provider, duration }) };
  });
  /** A file the model cannot read is fixed by a model change, not by waiting, so it is not shown as a failure. */
  const unreadableContent = () =>
    props.agent?.provider === "opencode" &&
    currentChatError() === localizeSourceText(sourceText("error.provider.opencodeUnreadableContent"));
  /**
   * A window that ended gives the quota back, and the reading that named it stays as it was until
   * something asks the provider again. So the clock is part of the state, not only the percentage.
   */
  const [now, setNow] = createSignal(Date.now());
  /**
   * The first plan window that is spent and has not ended yet. `usedPercent` is what the provider
   * reports, so it can pass 100 slightly. A spent plan does not say whether paid credits remain.
   */
  const usageExhausted = createMemo(() => {
    const provider = props.agent?.provider;
    // The usage of a provider that this build does not know has no notice.
    if (!provider || !isKnownAgentProvider(provider)) return null;
    for (const limit of props.accountUsage?.limits ?? []) {
      if (limit.id !== provider) continue;
      // A provider that names quota groups limits each group apart: only the agent's model's group
      // can stop it, and a model that no group lists has no notice.
      const model = props.agent?.model;
      const quota = usageQuotaForModel(limit, model);
      if (!quota) continue;
      for (const window of ["primary", "secondary"] as const) {
        const plan = quota[window];
        if (!plan || plan.usedPercent < 100) continue;
        if (plan.resetsAt !== null && plan.resetsAt * 1_000 <= now()) continue;
        return {
          provider,
          resetsAt: plan.resetsAt,
          // A named group is the model's own quota.
          covers: quota !== limit || accountUsageCoversModel(provider, model),
          key: JSON.stringify([window, plan.windowDurationMins, plan.resetsAt]),
        };
      }
    }
    return null;
  });
  const usageNoticeAccount = () =>
    JSON.stringify([
      props.agent?.provider,
      props.agentStatus.providers?.find((status) => status.id === props.agent?.provider)?.email,
    ]);
  const usageNotice = () => {
    const spent = usageExhausted();
    return spent &&
      !signInRequired() &&
      spent.covers &&
      dismissedUsageLimits[usageNoticeAccount()]?.[currentChatConversationKey() ?? ""] !== spent.key
      ? spent
      : null;
  };
  // Retain dismissal across navigation and identical readings. A recovered window can warn again,
  // including providers that report no reset time. A pending usage load is not recovery.
  createEffect(
    () => ({
      account: usageNoticeAccount(),
      spent: usageExhausted(),
      loaded: props.accountUsage?.limits.some(
        (limit) => limit.id === props.agent?.provider && (limit.primary !== null || limit.secondary !== null),
      ),
    }),
    ({ account, spent, loaded }) => {
      if (loaded && !spent) {
        setDismissedUsageLimits((state) => {
          delete state[account];
        });
      }
    },
  );
  // The card has to leave on its own. Nothing else reads usage again until the next turn, and the
  // user waiting for the reset is the one least likely to send one.
  createEffect(
    () => usageExhausted()?.resetsAt ?? null,
    (resetsAt) => {
      if (resetsAt === null) return;
      const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, resetsAt * 1_000 - Date.now()));
      return () => window.clearTimeout(timer);
    },
  );
  const attachmentSupport = () => {
    const server = props.server;
    const local = server?.kind !== "remote";
    const capabilities = server?.compatibility?.capabilities ?? [];
    return {
      eml: local || capabilities.includes(TEAM_EML_ATTACHMENTS_CAPABILITY),
      media: local || capabilities.includes(TEAM_MEDIA_ATTACHMENTS_CAPABILITY),
      zip: local || capabilities.includes(TEAM_ZIP_ATTACHMENTS_CAPABILITY),
      text: local || capabilities.includes(TEAM_TEXT_ATTACHMENTS_CAPABILITY),
    };
  };
  const attachmentAcceptFor = (filter: AttachmentPickerFilter) =>
    attachmentAcceptForFilter(attachmentSupport(), filter, { includeIphonePhotos: Boolean(props.runtime) });
  const attachmentAccept = () => attachmentAcceptFor("all");
  /**
   * Why the message box is off while the agent is not ready. The same words show as its placeholder.
   * None while a send only waits for a reconnect or a start: the box and Send work then.
   */
  const notReadyReason = () => {
    if (agentReady() || acceptsSend()) return undefined;
    if (props.agentsConnecting) return t("common.connecting");
    if (!props.runtime) return t("composer.placeholder.cliSetup");
    if (props.server?.state === "online") return t("composer.placeholder.hostSetup");
    if (props.server?.hostedSleep === "sleeping") return t("composer.placeholder.hostSleeping");
    if (props.server?.hostedSleep === "waking") return t("composer.placeholder.hostWaking");
    return t("composer.placeholder.connectHost");
  };
  /** Send, or Stop while the agent works and the message box is empty. */
  /** The workspace's box sends with its paper plane, as under a channel. */
  const sendIcon = () => (workspaceBox ? <Send aria-hidden="true" /> : <ArrowUp aria-hidden="true" />);
  const SendControl = () => (
    <Show
      when={props.activeTurnId && !editingDeliveryId() && !composerHasContent() && voicePhase() !== "recording"}
      fallback={
        <Button
          variant="ghost"
          type="button"
          class="voice-button"
          aria-label={
            editingDeliveryId()
              ? t("composer.send.saveQueued")
              : voicePhase() === "recording"
                ? t("composer.send.voice")
                : t("composer.send.message")
          }
          aria-keyshortcuts={
            voicePhase() === "recording" ? undefined : sendShortcutAriaKey(deviceSendShortcut(props.platform))
          }
          title={
            voicePhase() === "recording"
              ? undefined
              : t(sendShortcutHintKey(deviceSendShortcut(props.platform), editingDeliveryId() ? "save" : "send"))
          }
          data-cuelume-emphasis="normal"
          disabled={
            attachmentBusy() ||
            submitting() ||
            !acceptsSend() ||
            voicePhase() === "preparing" ||
            voicePhase() === "requesting" ||
            voicePhase() === "transcribing"
          }
          onPointerDown={keepComposerFocusOnSendPress}
          onClick={submit}
        >
          <Show when={submitting()} fallback={sendIcon()}>
            <LoaderCircle class="composer-spinner" aria-hidden="true" />
          </Show>
        </Button>
      }
    >
      <Button
        variant="ghost"
        type="button"
        class="voice-button voice-button-active"
        aria-label={t("composer.send.stop")}
        data-cuelume-tap="close"
        onClick={props.onStop}
      >
        <StopIcon />
      </Button>
    </Show>
  );
  return (
    <Show
      when={!channel?.readOnly()}
      fallback={<p class="channel-preview-notice">{t("channel.conversation.archivedNotice")}</p>}
    >
      <ComposerBody />
    </Show>
  );
  function ComposerBody() {
    return (
      <div class="composer-wrap">
        {channel ? <channel.AboveComposer /> : null}
        <Show when={speaking() && props.agent}>
          {(agent) => (
            <SpeakingBar
              agent={agent()}
              caption={speaking()?.part ?? ""}
              levels={speaking()?.levels ?? []}
              onStop={stopSpokenReply}
            />
          )}
        </Show>
        {/* One card for everything above the input: see composer-stack.css. */}
        <div class="composer-stack">
          <div
            class="agent-queue-slot"
            data-open={slotOpen() ? "true" : "false"}
            aria-hidden={slotOpen() ? undefined : "true"}
            inert={slotOpen() ? undefined : true}
          >
            <div class="agent-queue-slot-inner">
              <Show when={awaitingVisible()}>
                <AwaitingReplies
                  items={awaitingReplies()}
                  title={channel ? t("chat.awaiting.subtasks") : undefined}
                  onDismiss={dismissAwaitingReplies}
                  onOpenAgent={props.onSelectAgent}
                />
              </Show>
              <Show when={waitsVisible() && props.onCancelWait}>
                {(cancelWait) => (
                  <OpenWaits
                    items={waitItems()}
                    onCancel={cancelWait()}
                    onShowRequest={
                      props.onOpenSearchMessage
                        ? (waitId) => {
                            const wait = props.waits?.find((entry) => entry.id === waitId);
                            if (wait) void props.onOpenSearchMessage?.(wait.requestMessageId);
                          }
                        : undefined
                    }
                  />
                )}
              </Show>
              <Show when={queueVisible()}>
                <Loading>
                  <QueuePanel
                    deliveries={presentedQueueDeliveries()}
                    othersWaiting={othersWaiting()}
                    // Only for an agent that is waiting. When the channel work is this agent's own,
                    // the activity line above already shows it working, and naming it twice reads as
                    // two different waits.
                    hold={props.queue?.hold?.agentId === props.agent?.id ? null : props.queue?.hold}
                    agents={props.agents}
                    skills={installedSkills()}
                    editingDeliveryId={editingDeliveryId()}
                    canSteer={Boolean(props.activeTurnId)}
                    onSteer={props.onSteerQueuedMessage}
                    onRunAsTask={props.tasks?.onRunQueuedMessage}
                    onCancel={props.onCancelQueuedMessage}
                    onStopAndClear={props.activeTurnId ? stopAndClearQueue : undefined}
                    onEdit={editQueuedMessage}
                    onReorder={reorderPresentedQueue}
                  />
                </Loading>
              </Show>
            </div>
          </div>
          <Show when={!channel}>
            <GuardrailPauseNotice agentId={props.agent?.id} />
          </Show>
          <Show when={providerWaitNotice()}>
            {(notice) => <ComposerNotice title={notice().title} body={notice().body} />}
          </Show>
          <Show when={editingDeliveryId()}>
            <ComposerNotice
              body={t("composer.queueEdit.body")}
              action={
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  disabled={submitting() || attachmentBusy()}
                  onClick={() => {
                    void cancelQueuedMessageEdit();
                    setComposerFocusRequest((current) => current + 1);
                  }}
                >
                  {t("composer.queueEdit.cancel")}
                </Button>
              }
            />
          </Show>
          <Show when={voiceLimitNotice()}>
            <ComposerNotice
              body={t("composer.voice.limitReached")}
              onDismiss={() => {
                dismissVoiceLimitNotice();
                setComposerFocusRequest((current) => current + 1);
              }}
            />
          </Show>
          <Show when={replyTarget()}>
            {(message) => (
              <div class="composer-reply-preview">
                <div>
                  <span>{replyLabel(message())}</span>
                  <ReplyQuote
                    body={withoutAttachmentReferences(message().body) || t("composer.reply.attachment")}
                    agents={props.agents}
                    skills={installedSkills()}
                    attachments={message().attachments}
                    citations={message().citations}
                  />
                </div>
                <Button
                  variant="ghost"
                  type="button"
                  aria-label={t("composer.reply.cancel")}
                  disabled={voicePhase() === "transcribing"}
                  onClick={() => updateCurrentDraft({ replyToMessageId: null })}
                >
                  <CloseIcon />
                </Button>
              </div>
            )}
          </Show>
          <Show when={providerUpdateRequired()}>
            {(status) => (
              <ComposerUpdateNotice
                provider={status().id}
                onUpdate={
                  props.providerRuntimeStatuses?.[status().id]?.availableVersion ? props.onDownloadProvider : undefined
                }
                updating={
                  props.providerRuntimeStatuses?.[status().id]?.phase === "downloading" ||
                  props.providerRuntimeStatuses?.[status().id]?.phase === "finishing"
                }
              />
            )}
          </Show>
          {/* Keyed on the provider: a sign-in that failed for one provider says nothing about the next. */}
          <Show when={signInRequired()?.id} keyed>
            {(provider) => (
              <ComposerSignInNotice
                provider={provider}
                onShown={() =>
                  reportNotification({
                    operation: "provider",
                    source: "provider",
                    cause_code: "authentication",
                    severity: "warning",
                    presentation: "banner",
                    provider,
                  })
                }
                signingIn={signInRequired()?.connectionState === "connecting"}
                onSignIn={(provider) => props.onSignInProvider?.(provider)}
                onSignInWithCode={props.onSignInWithCodeProvider}
              />
            )}
          </Show>
          <Show when={usageNotice()}>
            {(spent) => (
              <ComposerUsageLimitNotice
                provider={spent().provider}
                resetsAt={spent().resetsAt}
                onDismiss={() => {
                  const account = usageNoticeAccount();
                  const chat = currentChatConversationKey() ?? "";
                  const window = spent().key;
                  setDismissedUsageLimits((state) => {
                    state[account] = { ...state[account], [chat]: window };
                  });
                  setComposerFocusRequest((current) => current + 1);
                }}
                onShown={() =>
                  reportNotification({
                    operation: "turn",
                    source: "provider",
                    cause_code: "usage_limit",
                    severity: "error",
                    presentation: "banner",
                    provider: spent().provider,
                  })
                }
              />
            )}
          </Show>
          <Show when={compaction()?.id} keyed>
            {(id) => (
              <ComposerCompactionNotice
                startedAt={compaction()?.startedAt ?? 0}
                expectedMs={compaction()?.expectedMs}
                status={compaction()?.status}
                onDone={() =>
                  setDismissedCompactions((current) => ({ ...current, [currentChatConversationKey() ?? ""]: id }))
                }
              />
            )}
          </Show>
          <Show
            when={
              currentChatError() && currentChatError() !== providerUpdateRequired()?.message ? currentChatError() : null
            }
          >
            {(message) => (
              <ComposerErrorBanner
                message={message()}
                plain={currentChatErrorPlain() ?? undefined}
                title={currentChatErrorRun() ?? undefined}
                tone={unreadableContent() ? "warning" : "danger"}
                reference={currentChatErrorReference()}
                onShown={() => reportErrorBanner(message(), "turn")}
                conversationKey={currentChatConversationKey()}
                onDismiss={() => {
                  dismissCurrentChatErrors();
                  setComposerFocusRequest((current) => current + 1);
                }}
                action={
                  updateOpenCodeKey() ? (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onClick={(event) => updateOpenCodeKey()?.(event.currentTarget)}
                    >
                      {t("composer.updateKey.action")}
                    </Button>
                  ) : signInAgain() ? (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onClick={() => {
                        const provider = signInAgain();
                        // The banner only starts the sign-in; its dialog and the provider's status show the rest.
                        if (provider) void Promise.resolve(props.onSignInProvider?.(provider)).catch(() => undefined);
                      }}
                    >
                      {t("composer.signIn.label", { provider: agentProviderName() ?? "" })}
                    </Button>
                  ) : undefined
                }
              />
            )}
          </Show>
        </div>
        {/* One tap sends a reply, so the row shows only where Send would work: an idle agent chat with an empty message box. */}
        <Show
          when={
            props.agent &&
            !channel &&
            agentReady() &&
            !composerHasContent() &&
            !editingDeliveryId() &&
            voicePhase() === "idle" &&
            !signInRequired() &&
            !providerUpdateRequired() &&
            !usageExhausted() &&
            !pickerOpen()
          }
        >
          <SavedReplies
            replies={savedReplies()}
            disabled={submitting() || attachmentBusy()}
            onSend={(reply) => void sendSavedReply(reply)}
            onChange={(replies) => saveReplies(replies)}
            onReset={customReplies() === null ? undefined : () => saveReplies(null)}
          />
        </Show>
        <div
          class="composer"
          data-layout={workspaceBox ? "workspace" : undefined}
          data-has-content={composerHasContent() ? "" : undefined}
          data-compact={
            workspaceBox || currentDraft().text.includes("\n") || unreferencedDraftAttachments().length > 0
              ? undefined
              : ""
          }
          data-has-attachments={unreferencedDraftAttachments().length > 0 ? "" : undefined}
          onPointerDown={(event) => {
            if (!(event.target instanceof Element)) return;
            // The "+" menu is in a portal, but its events come here too. Focus taken from it closes the menu
            // before the item gets the pointerup.
            if (event.target.closest("button, .composer-editor-surface, .ui-action-menu")) return;
            event.preventDefault();
            setComposerFocusRequest((current) => current + 1);
          }}
        >
          <Show when={workspaceBox?.toolbarShown()}>
            <ComposerFormatToolbar class="composer-format-toolbar" onFormat={applyFormat} disabled={formatLocked()} />
          </Show>
          <Show when={unreferencedDraftAttachments().length > 0}>
            <div class="composer-attachments">
              <For each={unreferencedDraftAttachments()}>
                {(attachment) => {
                  // An image with no preview (the web client) shows its name too, and still opens in the annotator.
                  const chip = () => (attachment.kind === "image" && attachment.previewUrl ? "image" : "file");
                  const annotates = () => attachment.kind === "image";
                  return (
                    <div class="composer-attachment ui-removable-image" data-kind={chip()}>
                      <span
                        class="composer-attachment-preview"
                        data-file-tone={chip() === "file" ? attachmentReferenceTone(attachment.name) : undefined}
                      >
                        <Show when={annotates()} fallback={fileBadge(attachment)}>
                          <Button
                            type="button"
                            variant="ghost"
                            class="composer-attachment-annotate"
                            aria-label={t("chat.image.annotateFile", { name: attachment.name })}
                            title={t("chat.image.annotate")}
                            disabled={voicePhase() === "transcribing" || savePending()}
                            onClick={() =>
                              openImageAnnotator({
                                source: attachmentImageSource(attachment, {
                                  previewAttachment: props.runtime?.previewAttachment,
                                  attachmentMedia: props.runtime?.attachmentMedia,
                                }),
                                sendLabel: "done",
                                onSend: (file) => replaceAttachment(attachment, file),
                              })
                            }
                          >
                            <Show when={attachment.previewUrl} fallback={fileBadge(attachment)}>
                              {(url) => <img src={url()} alt="" />}
                            </Show>
                          </Button>
                        </Show>
                      </span>
                      <Show when={chip() === "file"}>
                        <span class="composer-attachment-copy">
                          <strong title={attachment.name}>{attachment.name}</strong>
                          <small>{format.fileSize(attachment.size)}</small>
                        </span>
                      </Show>
                      <ImageRemoveButton
                        label={t("composer.attachment.remove", { name: attachment.name })}
                        disabled={voicePhase() === "transcribing" || savePending()}
                        onClick={() => removeAttachment(attachment.id)}
                      />
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
          <div class="composer-input-label">
            <ComposerEditor
              agentId={props.agent?.id}
              agents={props.mentionAgents ?? props.agents}
              skills={installedSkills()}
              skillsLoadFailed={installedSkillsLoadFailed()}
              mcpServers={mcpServers()}
              attachments={currentDraft().attachments}
              value={currentDraft().text}
              disabled={submitting() || voicePhase() === "transcribing" || editorLocked() || savePending()}
              placeholder={notReadyReason() ?? (replyTarget() ? t("composer.placeholder.reply") : messageLabel())}
              disabledReason={notReadyReason()}
              ariaLabel={channel ? t("channel.composer.label") : messageLabel()}
              focusRequest={composerFocusRequest()}
              skillPickerRequest={skillPickerRequest()}
              quoteRequest={quoteRequest()}
              onOpenQuote={openQuote}
              onValueChange={(text) => {
                updateCurrentDraft({ text });
                updateTeamTyping(text);
              }}
              onSubmit={submit}
              sendShortcut={deviceSendShortcut(props.platform)}
              formatRequest={formatRequest()}
              formatShortcuts={Boolean(workspaceBox)}
              codeFenceLines={Boolean(workspaceBox)}
              textRequest={textRequest()}
              emojiSearch={workspaceBox?.emojiSearch}
              onPickerOpenChange={setPickerOpen}
              dictation={{ text: voiceLiveText(), final: voicePhase() === "transcribing" }}
              onPasteFiles={pasteFiles}
              onCopyAttachments={(clipboard, text, attachments, remaining) => {
                const copied = copyComposerSelection(clipboard, text, attachments, props.runtime?.previewAttachment);
                if (remaining !== undefined) releaseCutAttachments(attachments, remaining, copied);
              }}
              onPasteAttachments={(clipboard, selection) => {
                const copy = readComposerCopy(clipboard);
                return copy ? pasteFiles(copy.files, selection, copy) : undefined;
              }}
              onOpenAttachment={(attachment) =>
                canPreviewAttachment(attachment)
                  ? void previewAttachment(attachment)
                  : attachmentAction(attachment, "open")
              }
            />
          </div>
          <div class="composer-toolbar">
            <Input
              ref={setAttachmentPickerElement}
              type="file"
              accept={attachmentAccept()}
              multiple
              hidden
              tabindex={-1}
              data-openbot-attachment-picker={props.runtime ? undefined : "true"}
              onChange={(event) => {
                if (props.runtime?.importFiles)
                  void props.runtime.importFiles(Array.from(event.currentTarget.files ?? []), {
                    room: attachmentRoom(),
                  });
              }}
            />
            <DropdownMenu.Root
              open={showComposerActions()}
              onOpenChange={(open) => {
                setShowComposerActions(open);
                const chosen = skillPickerChosen;
                skillPickerChosen = false;
                if (open || !chosen) return;
                // The menu gives the focus back to its trigger two frames after it closes; open the picker after that.
                requestAnimationFrame(() =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => setSkillPickerRequest((current) => current + 1)),
                  ),
                );
              }}
              placement="top-start"
              gutter={8}
              modal={false}
            >
              <DropdownMenu.Trigger
                class="composer-button"
                aria-label={t("composer.add.label")}
                disabled={
                  attachmentBusy() || submitting() || voicePhase() === "transcribing" || !agentReady() || savePending()
                }
              >
                <Plus aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content aria-label={t("composer.add.label")}>
                  <DropdownMenu.Item
                    disabled={attachmentBusy()}
                    // The chooser opens in the tap's own click: Safari on a phone ignores a file input
                    // opened from a touch's pointerdown, and the menu must stay until that click.
                    closeOnSelect={false}
                    onClick={() => openAttachmentPicker(attachmentAcceptFor("images"))}
                    onKeyDown={(event) => openAttachmentPickerFromKey(event, attachmentAcceptFor("images"))}
                  >
                    <Image aria-hidden="true" />
                    <span>{t("composer.add.image")}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    disabled={attachmentBusy()}
                    // The chooser opens in the tap's own click: Safari on a phone ignores a file input
                    // opened from a touch's pointerdown, and the menu must stay until that click.
                    closeOnSelect={false}
                    onClick={() => openAttachmentPicker(attachmentAcceptFor("files"))}
                    onKeyDown={(event) => openAttachmentPickerFromKey(event, attachmentAcceptFor("files"))}
                  >
                    <File aria-hidden="true" />
                    <span>{t("composer.add.file")}</span>
                  </DropdownMenu.Item>
                  {/* A skill belongs to one agent, and a channel message goes to the agents it routes to. */}
                  <Show when={!channel}>
                    <DropdownMenu.Item
                      onPointerDown={(event) => {
                        if (event.button === 0) skillPickerChosen = true;
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") skillPickerChosen = true;
                      }}
                    >
                      <Puzzle aria-hidden="true" />
                      <span>{t("composer.add.skill")}</span>
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={!channel && sideQuestionAvailable()}>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item
                      onSelectAfterClose={() => {
                        // The draft goes to the side question, so that the chat gets nothing of it. A draft
                        // with attachments stays: the side question cannot send files.
                        const draft = currentDraft();
                        const text = draft.attachments.length === 0 ? draft.text : "";
                        if (text) updateCurrentDraft({ text: "" });
                        // The menu gives the focus back first. A side panel tab that gets it selects its
                        // pane, so open the side question after that.
                        requestAnimationFrame(() => openSideQuestion(text));
                      }}
                    >
                      <MessageCircleQuestionMark aria-hidden="true" />
                      <span>{t("conversation.sidePanel.pane.question")}</span>
                    </DropdownMenu.Item>
                  </Show>
                  {/* Only where a side question is: after its separator. */}
                  <Show when={voiceConversationAvailable()}>
                    <DropdownMenu.Item
                      onSelectAfterClose={() => {
                        // As for the side question: open the pane after the menu gives the focus back.
                        requestAnimationFrame(() => openSidePanelPane("voice"));
                      }}
                    >
                      <AudioLines aria-hidden="true" />
                      <span>{t("conversation.sidePanel.pane.voice")}</span>
                    </DropdownMenu.Item>
                  </Show>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <Show when={workspaceBox}>
              {(box) => (
                <div class="composer-workspace-tools">
                  <ComposerFormatToggle shown={box().toolbarShown()} onChange={box().setToolbarShown} />
                  <EmojiPickerPopover
                    open={emojiOpen()}
                    onOpenChange={setEmojiOpen}
                    trigger={<SmilePlus aria-hidden="true" />}
                    triggerLabel={t("workspace.composer.emoji")}
                    triggerClass="composer-emoji"
                    placement="top-start"
                    onPick={(emoji) => {
                      box().noteEmoji(emoji);
                      setTextRequest((current) => ({ id: (current?.id ?? 0) + 1, text: emoji }));
                    }}
                    recent={workspaceLayout?.emojiPicker.recent}
                    skinTone={workspaceLayout?.emojiPicker.skinTone}
                    onSkinToneChange={workspaceLayout?.emojiPicker.onSkinToneChange}
                  />
                </div>
              )}
            </Show>
            <div class="composer-primary-actions">
              <Show when={context()?.usage}>
                {(usage) => (
                  <ContextUsageMeter
                    newChat={
                      props.agent && props.onClearAgentContext
                        ? { agent: props.agent, start: props.onClearAgentContext }
                        : undefined
                    }
                    compact={props.onCompactAgentContext}
                    usage={{
                      ...usage(),
                      compacting: context()?.compaction?.status === "running",
                      ...(context()?.compaction?.status === "completed" &&
                      context()?.compaction?.beforeTokens !== undefined &&
                      context()?.compaction?.afterTokens !== undefined
                        ? {
                            lastCompaction: {
                              beforeTokens: context()?.compaction?.beforeTokens ?? 0,
                              afterTokens: context()?.compaction?.afterTokens ?? 0,
                            },
                          }
                        : {}),
                    }}
                  />
                )}
              </Show>
              <Show when={attachmentBusy() && props.runtime?.importProgress?.()}>
                {(progress) => (
                  <span class="voice-model-progress" role="status">
                    {t("composer.upload.progress", { current: progress().current, total: progress().total })}
                  </span>
                )}
              </Show>
              <Show when={attachmentBusy() && props.runtime?.cancelImportFiles} keyed>
                {(cancelImportFiles) => (
                  <Button variant="ghost" type="button" onClick={() => void cancelImportFiles()}>
                    {t("composer.upload.cancel")}
                  </Button>
                )}
              </Show>
              <Show when={voiceAvailable() && voiceRetryAvailable() && voicePhase() === "idle"}>
                <Button variant="ghost" type="button" onClick={() => void retryVoiceTranscription()}>
                  {t("composer.voice.retry")}
                </Button>
              </Show>
              <Show when={voiceAvailable() && voicePhase() === "preparing"}>
                <span class="voice-model-progress" role="status">
                  {t("composer.voice.progress", { progress: voiceModelProgress() ?? 0 })}
                </span>
              </Show>
              <Show when={props.activeTurnId && voicePhase() !== "recording" && stopBesideSend()}>
                {/* Stop stays reachable while the user types a steering message, next to Send. */}
                <Button
                  variant="ghost"
                  type="button"
                  class="voice-button voice-button-active"
                  aria-label={t("composer.send.stop")}
                  data-cuelume-tap="close"
                  onClick={props.onStop}
                >
                  <StopIcon />
                </Button>
              </Show>
              <Show when={voiceAvailable()} fallback={<SendControl />}>
                <VoiceRecordingMorph
                  recording={voicePhase() === "recording"}
                  levels={voiceLevels()}
                  elapsedSeconds={voiceElapsedSeconds()}
                  onCancel={cancelVoiceRecording}
                  onFinish={stopVoiceRecording}
                  send={<SendControl />}
                >
                  <Button
                    variant="ghost"
                    type="button"
                    class="dictation-button"
                    aria-label={t(voiceButtonLabel(voicePhase()))}
                    disabled={
                      voicePhase() === "requesting" ||
                      voicePhase() === "preparing" ||
                      voicePhase() === "transcribing" ||
                      (voicePhase() === "idle" && (!props.agent || !agentReady()))
                    }
                    onClick={() => void startVoiceRecording()}
                  >
                    <Show
                      when={
                        voicePhase() === "preparing" || voicePhase() === "requesting" || voicePhase() === "transcribing"
                      }
                      fallback={<Mic aria-hidden="true" />}
                    >
                      <LoaderCircle class="composer-spinner" aria-hidden="true" />
                    </Show>
                  </Button>
                </VoiceRecordingMorph>
              </Show>
            </div>
          </div>
        </div>
        <ConfirmDialog
          open={deleteQueuedOpen()}
          onCancel={() => setDeleteQueuedOpen(false)}
          onConfirm={() => {
            const deliveryId = editingDeliveryId();
            setDeleteQueuedOpen(false);
            if (deliveryId) void props.onCancelQueuedMessage(deliveryId);
          }}
          title={t("composer.queueEdit.deleteTitle")}
          description={t("composer.queueEdit.deleteBody")}
          confirmLabel={t("common.delete")}
          cancelLabel={t("composer.queueEdit.keep")}
          initialFocus="cancel"
        />
      </div>
    );
  }
}

/**
 * A wait is resuming while the run that woke it waits in the queue or runs. A woken wait whose run
 * ended is open only because the agent did not close it.
 */
function openWaitItems(waits: readonly AgentWait[], queue: QueueSnapshot | undefined): OpenWaitItem[] {
  const pending = new Set(
    queue?.deliveries
      .filter(
        (delivery) => delivery.status === "queued" || delivery.status === "starting" || delivery.status === "running",
      )
      .map((delivery) => delivery.id),
  );
  return waits.map((wait) => ({
    id: wait.id,
    note: wait.note,
    request: wait.requestText,
    openedAt: wait.createdAt,
    state: wait.wakeDeliveryId && pending.has(wait.wakeDeliveryId) ? "resuming" : wait.wokenAt ? "woken" : "waiting",
  }));
}

const QueuePanel = lazy(() =>
  import("@openbot/ui/features/conversation/QueuePanel").then((module) => ({ default: module.QueuePanel })),
);
