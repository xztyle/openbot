import type { AgentPromptResolution, RespondToPromptInput } from "@openbot/contracts/ipc";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@/features/chat/model/chat-messages";
import { answeredPromptResolution, nextUnansweredQuestion } from "@/features/chat/model/question-prompt";
import { haptics } from "@/shared/lib/haptics";

const EMPTY_PICKS: string[] = [];

interface PromptState {
  scope: string;
  index: number;
  answers: Record<string, string[]>;
  /** The ticked options of each multi-select question, before the person sends them. */
  picks: Record<string, string[]>;
  drafts: Record<string, string>;
  pending: boolean;
  failedAnswers: Record<string, string[]> | null;
  resolution: AgentPromptResolution | null;
  /** The person chose to answer the current question with the chat composer. */
  replyInChat: boolean;
}

function initialState(scope: string): PromptState {
  return {
    scope,
    index: 0,
    answers: {},
    picks: {},
    drafts: {},
    pending: false,
    failedAnswers: null,
    resolution: null,
    replyInChat: false,
  };
}

export function useQuestionPrompt(
  agentId: string,
  message: Extract<ChatMessage, { kind: "question" }> | undefined,
  canSend: boolean,
  respond: (agentId: string, input: RespondToPromptInput) => Promise<void>,
) {
  const scope = JSON.stringify([agentId, message?.id]);
  const [stored, setState] = useState(() => initialState(scope));
  // A new form never inherits drafts (especially private answers) from its predecessor.
  const state = stored.scope === scope ? stored : initialState(scope);
  if (stored.scope !== scope) setState(state);
  const submitting = useRef(new Set<string>());
  const prompt = message?.prompt;
  const resolution = prompt?.resolution ?? state.resolution;
  const question = resolution ? undefined : prompt?.questions[state.index];
  const disabled = !canSend || state.pending || Boolean(resolution) || !prompt;

  const update = useCallback(
    (change: Partial<PromptState>): void => {
      setState((current) => (current.scope === scope ? { ...current, ...change } : current));
    },
    [scope],
  );

  const submit = useCallback(
    async (answers: Record<string, string[]>): Promise<void> => {
      if (disabled || !prompt || submitting.current.has(scope)) return;
      submitting.current.add(scope);
      update({ pending: true, failedAnswers: null });
      try {
        await respond(agentId, { requestId: prompt.requestId, answers });
        update({ resolution: answeredPromptResolution(prompt.questions, answers), answers: {}, drafts: {} });
        void haptics.notification("success");
      } catch {
        void haptics.notification("error");
        update({ failedAnswers: answers });
      } finally {
        submitting.current.delete(scope);
        update({ pending: false });
      }
    },
    [disabled, prompt, scope, update, respond, agentId],
  );

  const answer = useCallback(
    (values: string[]): void => {
      if (disabled || !question || !prompt || submitting.current.has(scope)) return;
      const answers = { ...state.answers, [question.id]: values };
      const next = nextUnansweredQuestion(prompt.questions, answers, state.index);
      update({
        answers,
        drafts: { ...state.drafts, [question.id]: "" },
        failedAnswers: null,
        index: next ?? state.index,
        // The choice to answer in the chat belongs to one question. The next question asks again,
        // so a later message does not answer a question the person did not choose to answer.
        replyInChat: false,
      });
      if (next === null) void submit(answers);
    },
    [disabled, question, prompt, scope, state.answers, state.drafts, state.index, update, submit],
  );

  /** The ticked options in the order the question lists them, as the desktop sends them. */
  const questionPicks = question ? state.picks[question.id] : undefined;
  const picked = useMemo(() => {
    if (!question || !questionPicks?.length) return EMPTY_PICKS;
    const list = (question.options ?? [])
      .map((option) => option.label)
      .filter((label) => questionPicks.includes(label));
    return list.length > 0 ? list : EMPTY_PICKS;
  }, [question, questionPicks]);

  const togglePick = useCallback(
    (label: string): void => {
      if (disabled || !question?.multiSelect) return;
      const current = state.picks[question.id] ?? [];
      const next = current.includes(label) ? current.filter((item) => item !== label) : [...current, label];
      void haptics.selection();
      update({ picks: { ...state.picks, [question.id]: next } });
    },
    [disabled, question, state.picks, update],
  );

  const sendPicks = useCallback(
    (typed?: string) => {
      const values = typed ? [...picked, typed] : picked;
      if (values.length > 0) answer(values);
    },
    [picked, answer],
  );

  const setDraft = useCallback(
    (text: string) => {
      if (question && !disabled) update({ drafts: { ...state.drafts, [question.id]: text } });
    },
    [question, disabled, state.drafts, update],
  );

  const setReplyInChat = useCallback(
    (replyInChat: boolean) => {
      if (disabled) return;
      void haptics.selection();
      update({ replyInChat });
    },
    [disabled, update],
  );

  const setIndex = useCallback(
    (index: number) => {
      if (disabled || !prompt?.questions[index]) return;
      void haptics.selection();
      update({ index, replyInChat: false });
    },
    [disabled, prompt, update],
  );

  const draft = question ? (state.drafts[question.id] ?? "") : "";
  const messageId = message?.id;

  return useMemo(
    () => ({
      messageId,
      picked,
      togglePick,
      /** Sends the ticked options of a multi-select question, and a typed answer after them. */
      sendPicks,
      index: state.index,
      question,
      resolution,
      disabled,
      pending: state.pending,
      failedAnswers: state.failedAnswers,
      draft,
      setDraft,
      replyInChat: state.replyInChat,
      setReplyInChat,
      setIndex,
      answer,
      submit,
    }),
    [
      messageId,
      picked,
      togglePick,
      sendPicks,
      state.index,
      question,
      resolution,
      disabled,
      state.pending,
      state.failedAnswers,
      draft,
      setDraft,
      state.replyInChat,
      setReplyInChat,
      setIndex,
      answer,
      submit,
    ],
  );
}

export type QuestionPromptController = ReturnType<typeof useQuestionPrompt>;
