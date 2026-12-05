import {
  type ConversationUiBlock,
  isDecisionCardBlock,
  isOwnerDecisionBlock,
  pastDecisionRequestId,
  type UiBlockResponse,
  type UiBlockState,
  uiBlockAnswersFromResponse,
  uiBlockFallbackQuestions,
  uiBlockOutcomeText,
} from "@openbot/contracts/ui-blocks";
import {
  createLegacyDecisionAnswerStore,
  type LegacyDecisionAnswerStore,
  lateAnswerMessage,
} from "@openbot/team-client/ui-block-helpers";
import * as Linking from "expo-linking";
import { useThemeColor } from "heroui-native";
import { useCallback, useMemo, useRef, useState } from "react";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { ChatMarkdown } from "@/features/chat/components/chat-markdown";
import { useRemoteChatContent } from "@/features/servers/model/use-remote-chat-content";
import { type MobileAgent, useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { createLockedKeychainPort } from "@/features/workspace/model/workspace-sidebar-store";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { UiChoiceBlock } from "./ui-choice-block";
import { UiConfirmBlock } from "./ui-confirm-block";
import { UiDecisionBlock } from "./ui-decision-block";
import { UiFormBlock } from "./ui-form-block";
import { UiQuickReplies } from "./ui-quick-replies";

let sharedLegacyDecisionStore: LegacyDecisionAnswerStore | undefined;

function legacyDecisionStore(): LegacyDecisionAnswerStore {
  if (!sharedLegacyDecisionStore) {
    sharedLegacyDecisionStore = createLegacyDecisionAnswerStore(createLockedKeychainPort());
  }
  return sharedLegacyDecisionStore;
}

function openExternalUrl(url: string): void {
  void Linking.openURL(url).catch((error: unknown) => {
    void haptics.notification("error");
    const { t } = currentText();
    showFailureAlert(
      error,
      "browser",
      t("mobile.chat.markdown.linkFailedTitle"),
      t("mobile.chat.markdown.linkFailedMessage"),
    );
  });
}

export interface UiBlockPromptProps {
  block: ConversationUiBlock;
  requestId: string | number;
  serverId: string;
  agentId?: string;
  askerName?: string;
  agents: readonly MobileAgent[];
  canSend: boolean;
  /** True when the prompt still waits for an answer on the host. */
  live: boolean;
  /** Sends a plain message to the conversation (used for legacy decision card late answers). */
  onSendMessage?: (text: string) => void;
}

/**
 * Top-level native dispatcher for interactive `uiBlock` messages (`confirm`, `quick_replies`,
 * `choice`, `form`, and `request_decision`). Maps answers back through `respondToPrompt` using
 * `uiBlockAnswersFromResponse`, supports late answers on decision cards, and renders frozen states.
 */
export function UiBlockPrompt({
  block,
  requestId,
  serverId,
  agentId,
  askerName,
  agents,
  canSend,
  live,
  onSendMessage,
}: UiBlockPromptProps) {
  const { t, format, errorMessage } = useText();
  const workspace = useMobileWorkspaceReader();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [sent, setSent] = useState<UiBlockState | undefined>(undefined);
  const busyRef = useRef(false);
  const sentBlockIdRef = useRef<string | null>(null);

  const decision = isDecisionCardBlock(block);
  const legacy = decision && !isOwnerDecisionBlock(block);

  // A pending block whose turn is no longer active reads as expired so a late-answerable decision card
  // can still take an answer and ordinary history blocks stay frozen.
  const incomingState: UiBlockState =
    block.state.status === "pending" && !live ? { ...block.state, status: "expired" } : block.state;

  const lateAnswer =
    decision &&
    incomingState.status === "expired" &&
    canSend &&
    (legacy ? onSendMessage !== undefined : agentId !== undefined);

  const [remembered, setRemembered] = useState<UiBlockState | undefined>(() =>
    legacy ? legacyDecisionStore().get(block) : undefined,
  );

  const answerable = (incomingState.status === "pending" && live && canSend) || lateAnswer;
  const stored = answerable ? (sent ?? remembered ?? incomingState) : incomingState;

  const localizedState: UiBlockState = useMemo(() => {
    if (stored.status !== "answered" || !stored.response) return stored;
    const outcome = uiBlockOutcomeText(block.spec, stored.response, format.list);
    return outcome.trim() ? { ...stored, outcome } : stored;
  }, [stored, block.spec, format.list]);

  const sendAnswers = useCallback(
    async (answers: Record<string, string[]>, frozen: UiBlockState): Promise<void> => {
      if (busyRef.current || sentBlockIdRef.current === block.blockId || busy || sent !== undefined) return;
      const isPendingLive = incomingState.status === "pending" && live && canSend;
      if (!isPendingLive && !lateAnswer) return;

      busyRef.current = true;
      setBusy(true);
      setError(undefined);
      try {
        if (isPendingLive) {
          await workspace().respondToTaskPrompt({ requestId, answers }, serverId);
          if (agentId)
            void workspace()
              .loadConversation(agentId, serverId)
              .catch(() => undefined);
        } else if (legacy && onSendMessage) {
          onSendMessage(lateAnswerMessage(block.spec, answers, t));
          legacyDecisionStore().remember(block.blockId, frozen);
          setRemembered(frozen);
        } else {
          await workspace().respondToTaskPrompt({ requestId: pastDecisionRequestId(block.blockId), answers }, serverId);
          if (agentId)
            void workspace()
              .loadConversation(agentId, serverId)
              .catch(() => undefined);
        }
        sentBlockIdRef.current = block.blockId;
        setSent(frozen);
        void haptics.notification("success");
      } catch (cause: unknown) {
        void haptics.notification("error");
        setError(errorMessage(cause, t("uiBlock.error.answerFailed")));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [
      busy,
      sent,
      incomingState.status,
      live,
      canSend,
      lateAnswer,
      workspace,
      requestId,
      serverId,
      agentId,
      legacy,
      onSendMessage,
      block.spec,
      block.blockId,
      t,
      errorMessage,
    ],
  );

  const respond = useCallback(
    (response: UiBlockResponse) => {
      const outcome = uiBlockOutcomeText(block.spec, response);
      void sendAnswers(uiBlockAnswersFromResponse(block.spec, response), {
        status: "answered",
        response,
        ...(outcome.trim() ? { outcome } : {}),
      });
    },
    [block.spec, sendAnswers],
  );

  const skip = useCallback(() => {
    const answers = Object.fromEntries(uiBlockFallbackQuestions(block.spec).map((item) => [item.id, []]));
    void sendAnswers(answers, { status: "closed" });
  }, [block.spec, sendAnswers]);

  const foreground = useThemeColor("foreground");
  const remoteContent = useRemoteChatContent(serverId);

  const renderPreview = useCallback(
    (markdown: string) => (
      <ChatMarkdown
        body={markdown}
        color={foreground}
        finished
        compact
        agents={agents}
        serverId={serverId}
        remoteContent={remoteContent}
      />
    ),
    [agents, foreground, remoteContent, serverId],
  );

  if (decision && block.spec.type === "confirm") {
    return (
      <UiDecisionBlock
        spec={block.spec}
        state={localizedState}
        busy={busy}
        error={error}
        disabled={!answerable}
        lateAnswer={lateAnswer && sent === undefined}
        askerName={askerName}
        onRespond={respond}
        onSkip={answerable && !legacy ? skip : undefined}
        onOpenLink={openExternalUrl}
        renderPreview={renderPreview}
      />
    );
  }

  const canAnswerRegular = incomingState.status === "pending" && live && canSend;

  switch (block.spec.type) {
    case "confirm":
      return (
        <UiConfirmBlock
          spec={block.spec}
          state={localizedState}
          busy={busy}
          error={error}
          disabled={!canAnswerRegular}
          onRespond={respond}
          onSkip={canAnswerRegular ? skip : undefined}
          renderPreview={renderPreview}
        />
      );
    case "quick_replies":
      return (
        <UiQuickReplies
          spec={block.spec}
          state={localizedState}
          busy={busy}
          error={error}
          disabled={!canAnswerRegular}
          onRespond={respond}
          onSkip={canAnswerRegular ? skip : undefined}
        />
      );
    case "choice":
      return (
        <UiChoiceBlock
          spec={block.spec}
          state={localizedState}
          busy={busy}
          error={error}
          disabled={!canAnswerRegular}
          onRespond={respond}
          onSkip={canAnswerRegular ? skip : undefined}
        />
      );
    case "form":
      return (
        <UiFormBlock
          spec={block.spec}
          state={localizedState}
          busy={busy}
          error={error}
          disabled={!canAnswerRegular}
          onRespond={respond}
          onSkip={canAnswerRegular ? skip : undefined}
        />
      );
  }
}
