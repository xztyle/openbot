import { useLayoutEffect, useMemo, useRef } from "react";
import type { ChatMessage } from "@/features/chat/model/chat-messages";

const EMPTY_ARRIVALS: ReadonlySet<string> = new Set();

interface ArrivalSnapshot {
  agentId: string;
  messages: ChatMessage[];
  enabled: boolean;
  arriving: ReadonlySet<string>;
}

function nextArrivals(
  previous: ArrivalSnapshot,
  agentId: string,
  messages: ChatMessage[],
  enabled: boolean,
): ReadonlySet<string> {
  if (previous.agentId === agentId && previous.enabled === enabled && previous.messages === messages) {
    return previous.arriving;
  }
  if (!enabled || !previous.enabled || previous.agentId !== agentId) {
    return previous.arriving.size === 0 ? previous.arriving : EMPTY_ARRIVALS;
  }
  const known = new Map(previous.messages.map((message) => [message.id, message]));
  const arriving = new Set<string>();
  const previousTail = previous.messages.at(-1)?.id;
  const tailIndex = previousTail ? messages.findIndex((message) => message.id === previousTail) : -1;
  for (const [index, message] of messages.entries()) {
    const old = known.get(message.id);
    if (
      previous.arriving.has(message.id) ||
      (old?.kind === "message" && old.streaming && message.kind === "message" && message.status === "completed") ||
      ((previous.messages.length === 0 || (tailIndex >= 0 && index > tailIndex)) && !known.has(message.id))
    ) {
      arriving.add(message.id);
    }
  }
  // Keep the same set while a reply streams, so rows that read it do not re-render per chunk.
  if (arriving.size === 0 && previous.arriving.size === 0) return previous.arriving;
  if (arriving.size === previous.arriving.size && [...arriving].every((id) => previous.arriving.has(id))) {
    return previous.arriving;
  }
  return arriving;
}

// Only messages appended to an already visible conversation get an entrance.
// Opening history, reconnecting, and returning from the background establish a new baseline.
export function useMessageArrivals(agentId: string, messages: ChatMessage[], enabled: boolean): ReadonlySet<string> {
  const previous = useRef<ArrivalSnapshot>({
    agentId,
    messages,
    enabled,
    arriving: EMPTY_ARRIVALS,
  });

  const arriving = useMemo(
    () => nextArrivals(previous.current, agentId, messages, enabled),
    [agentId, messages, enabled],
  );

  useLayoutEffect(() => {
    previous.current = { agentId, messages, enabled, arriving };
  }, [agentId, messages, enabled, arriving]);

  return arriving;
}
