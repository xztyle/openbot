import { useEffect, useRef, useState } from "react";
import type { createReplyReveal } from "../model/reply-reveal";
import { REPLY_FLUSH_AFTER_MS, replyFlushes, replyWordDelay } from "../model/reply-reveal";

export interface ReplyPlayback {
  progress: Map<string, number>;
  id: string;
  enabled: boolean;
  complete: boolean;
  onWord: (word: string, index: number) => void;
  /** The complete reply showed its remaining words at once. */
  onFlush: () => void;
  onComplete: () => void;
}

export function useReplyPlayback(plan: ReturnType<typeof createReplyReveal>, playback?: ReplyPlayback) {
  const [visible, setVisible] = useState(() =>
    playback?.enabled ? Math.min(playback.progress.get(playback.id) ?? 0, plan.words.length) : plan.words.length,
  );
  const [flushed, setFlushed] = useState(false);
  const [finishedPlayback, setFinishedPlayback] = useState(false);
  const callbacks = useRef(playback);
  const currentPlan = useRef(plan);
  const wakeRef = useRef<((wordCount: number, isComplete: boolean) => void) | null>(null);
  useEffect(() => {
    callbacks.current = playback;
    currentPlan.current = plan;
  }, [playback, plan]);
  const enabled = playback?.enabled ?? false;
  const id = playback?.id;
  const progress = playback?.progress;
  const complete = playback?.complete ?? false;

  useEffect(() => {
    if (enabled && !finishedPlayback) return;
    setVisible(plan.words.length);
  }, [enabled, finishedPlayback, plan.words.length]);

  useEffect(() => {
    if (!enabled || !id || !progress) {
      wakeRef.current = null;
      setFinishedPlayback(false);
      setFlushed(false);
      return;
    }
    const initialWords = currentPlan.current.words;
    let position = Math.min(progress.get(id) ?? 0, initialWords.length);
    setVisible(position);
    setFlushed(false);
    if (callbacks.current?.complete && position >= initialWords.length) {
      progress.set(id, initialWords.length);
      setFinishedPlayback(true);
      callbacks.current.onFlush();
      return;
    }
    setFinishedPlayback(false);
    let played = false;
    let waiting = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const started = Date.now();
    const tick = () => {
      timer = null;
      const words = currentPlan.current.words;
      // Re-tokenization can collapse multi-word plain text into a single whole-word token.
      if (position > words.length) {
        position = words.length;
        progress.set(id, position);
        setVisible(position);
      }
      // The host already has the whole reply, as desktop shows it. After a short start of
      // playback, do not make the reader wait for the rest.
      if (
        callbacks.current?.complete &&
        Date.now() - started >= REPLY_FLUSH_AFTER_MS &&
        replyFlushes(words, position)
      ) {
        position = words.length;
        progress.set(id, position);
        setVisible(position);
        setFlushed(true);
        setFinishedPlayback(true);
        callbacks.current.onFlush();
        return;
      }
      const word = words[position];
      if (word === undefined) {
        if (callbacks.current?.complete) {
          setFinishedPlayback(true);
          if (played) callbacks.current.onComplete();
          else callbacks.current.onFlush();
          return;
        }
        // Caught up to the stream: pause without polling until new words arrive or the reply completes.
        waiting = true;
        return;
      }
      position += 1;
      played = true;
      progress.set(id, position);
      setVisible(position);
      callbacks.current?.onWord(word, position - 1);
      timer = setTimeout(tick, position < words.length ? replyWordDelay(word) : 180);
    };
    wakeRef.current = (wordCount, isComplete) => {
      if (position > wordCount) {
        position = wordCount;
        progress.set(id, position);
        setVisible(position);
      }
      if (!waiting) return;
      if (wordCount > position || isComplete) {
        waiting = false;
        timer = setTimeout(tick, 0);
      }
    };
    timer = setTimeout(tick, 32);
    return () => {
      wakeRef.current = null;
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, id, progress]);

  useEffect(() => {
    if (!enabled || !id || !progress) return;
    wakeRef.current?.(plan.words.length, complete);
  }, [enabled, id, progress, plan.words.length, complete]);

  return { tokens: enabled && !finishedPlayback ? plan.at(visible) : plan.at(plan.words.length), flushed };
}
