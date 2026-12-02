import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ChatQueueController } from "../components/use-chat-queue";
import type { PendingChatMessage } from "../model/chat-messages";

export interface QueuedUpload {
  message: PendingChatMessage["message"];
  progress: number;
  total: number;
  cancel: () => void;
}

interface QueuedChat {
  queue: ChatQueueController;
  pending: QueuedUpload | null;
}

type PublishQueuedChat = (chatId: string, chat: QueuedChat | null) => void;

interface HiddenRepliesState {
  /** The waiting rows that the person closed. They stay closed when the chat opens again. */
  hiddenReplyIds: ReadonlySet<string>;
  hideReplies: (ids: readonly string[]) => void;
}

const QueuedChatsStateContext = createContext<ReadonlyMap<string, QueuedChat> | null>(null);
const QueuedChatsPublishContext = createContext<PublishQueuedChat | null>(null);
const HiddenRepliesContext = createContext<HiddenRepliesState | null>(null);

// The queue sheet is a native route, so the controller cannot travel in navigation
// params. Each chat stays mounted behind the sheet and publishes its live controller
// here under its own identity; the sheet reads the one it was opened for, and a second
// chat that the native stack keeps mounted cannot take its place.
// Separate contexts keep writers (`usePublishedQueuedChat`) and `useHiddenReplies`
// from re-rendering whenever another chat updates its published queue state.
export function QueuedMessagesProvider({ children }: PropsWithChildren) {
  const [chats, setChats] = useState<ReadonlyMap<string, QueuedChat>>(() => new Map());
  const publish = useCallback<PublishQueuedChat>((chatId, chat) => {
    setChats((current) => {
      const existing = current.get(chatId);
      if (!chat) {
        if (!existing) return current;
        const next = new Map(current);
        next.delete(chatId);
        return next;
      }
      if (existing?.queue === chat.queue && existing.pending === chat.pending) return current;
      return new Map(current).set(chatId, chat);
    });
  }, []);
  const [hiddenReplyIds, setHiddenReplyIds] = useState<ReadonlySet<string>>(() => new Set());
  const hideReplies = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return;
    setHiddenReplyIds((current) => {
      if (ids.every((id) => current.has(id))) return current;
      return new Set([...current, ...ids]);
    });
  }, []);
  const hiddenReplies = useMemo<HiddenRepliesState>(
    () => ({ hiddenReplyIds, hideReplies }),
    [hiddenReplyIds, hideReplies],
  );
  return (
    <QueuedChatsPublishContext value={publish}>
      <HiddenRepliesContext value={hiddenReplies}>
        <QueuedChatsStateContext value={chats}>{children}</QueuedChatsStateContext>
      </HiddenRepliesContext>
    </QueuedChatsPublishContext>
  );
}

/** Publishes one chat's live queue for its own sheet, and removes only that entry on unmount. */
export function usePublishedQueuedChat(
  chatId: string,
  queue: ChatQueueController | null,
  pending: QueuedUpload | null,
): void {
  const publish = useContext(QueuedChatsPublishContext);
  if (!publish) throw new Error("QueuedMessagesProvider is missing.");
  useEffect(() => {
    publish(chatId, queue ? { queue, pending } : null);
  }, [chatId, queue, pending, publish]);
  useEffect(() => () => publish(chatId, null), [chatId, publish]);
}

/** The waiting rows that the person closed, and the action that closes more. */
export function useHiddenReplies(): HiddenRepliesState {
  const context = useContext(HiddenRepliesContext);
  if (!context) throw new Error("QueuedMessagesProvider is missing.");
  return context;
}

/** The queue of the chat that opened the sheet. The route carries its identity. */
export function useQueuedChat(chatId: string | undefined): {
  queue: ChatQueueController | null;
  pending: QueuedUpload | null;
} {
  const chats = useContext(QueuedChatsStateContext);
  if (!chats) throw new Error("QueuedMessagesProvider is missing.");
  const chat = chatId ? chats.get(chatId) : undefined;
  return { queue: chat?.queue ?? null, pending: chat?.pending ?? null };
}
