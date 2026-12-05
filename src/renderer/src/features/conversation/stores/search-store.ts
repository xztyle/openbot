import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, onCleanup } from "solid-js";
import type { ChatSearchMatch } from "../chat-search";
import { clearChatSearchHighlights, findChatSearchMatches, renderChatSearchHighlights } from "../chat-search";
import type { ConversationProps } from "../conversation-types";

export interface SearchStoreDeps {
  props: Pick<ConversationProps, "messages" | "onSearchMessages" | "onOpenSearchMessage">;
  chatSearchOpen: () => boolean;
  chatSearchQuery: () => string;
  activeChatSearchIndex: () => number;
  scrollElement: () => HTMLDivElement | undefined;
  revealMatch: () => void;
  /** Expands any collapsed fold or grouped row containing `messageId`. Returns true if expansion ran. */
  expandMessage?: ((messageId: string) => boolean) | undefined;
  setChatSearchOpen: (open: boolean) => void;
  setChatSearchQuery: (query: string) => void;
  chatSearchMatches: () => ChatSearchMatch[];
  setChatSearchMatches: (matches: ChatSearchMatch[]) => void;
  chatSearchMessageIds: () => string[];
  setChatSearchMessageIds: (ids: string[]) => void;
  setChatSearchTotal: (total: number) => void;
  setActiveChatSearchIndex: (update: number | ((current: number) => number)) => void;
}

function sameSearchMatches(left: readonly ChatSearchMatch[], right: readonly ChatSearchMatch[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.message === right[index]?.message &&
        item.range.startContainer === right[index]?.range.startContainer &&
        item.range.startOffset === right[index]?.range.startOffset &&
        item.range.endContainer === right[index]?.range.endContainer &&
        item.range.endOffset === right[index]?.range.endOffset,
    )
  );
}

function matchesMessageId(element: HTMLElement, messageId: string): boolean {
  if (element.dataset.chatSearchMessage === messageId) return true;
  const group = element.dataset.chatSearchGroup;
  return group ? group.split(/\s+/u).includes(messageId) : false;
}

export function createSearchStore(deps: SearchStoreDeps) {
  let chatSearchInput: HTMLInputElement | undefined;
  let chatSearchReturnFocus: HTMLElement | undefined;

  let chatSearchFrame: number | undefined;
  let chatSearchTimer: ReturnType<typeof setTimeout> | undefined;
  let chatSearchRequest = 0;
  let lastChatSearchQuery = "";
  let lastScrolledKey: string | null = null;

  function scrollToTarget(element: HTMLElement, targetKey: string): void {
    if (targetKey === lastScrolledKey) return;
    lastScrolledKey = targetKey;
    deps.revealMatch();
    element.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "center",
      inline: "nearest",
    });
  }

  createEffect(
    () => {
      const open = deps.chatSearchOpen();
      const query = deps.chatSearchQuery();
      return {
        open,
        query,
        // Read the transcript only while a search runs, so a closed search does not join it on each stream chunk.
        messageSignature:
          open && query.trim()
            ? deps.props.messages
                .map((message) => `${message.id}:${message.body}:${message.items?.join("\u0000") ?? ""}`)
                .join("\u0001")
            : "",
        remoteMessageIds: deps.chatSearchMessageIds(),
        activeRemoteIndex: deps.activeChatSearchIndex(),
      };
    },
    ({ open, query, remoteMessageIds, activeRemoteIndex }) => {
      if (chatSearchFrame !== undefined) {
        cancelAnimationFrame(chatSearchFrame);
        chatSearchFrame = undefined;
      }
      const queryChanged = query !== lastChatSearchQuery;
      lastChatSearchQuery = query;
      if (!open || !query.trim()) {
        if (chatSearchTimer !== undefined) {
          clearTimeout(chatSearchTimer);
          chatSearchTimer = undefined;
        }
        lastScrolledKey = null;
        // A response for an earlier query must not reopen a hit after close or a cleared query.
        chatSearchRequest += 1;
        if (deps.chatSearchMatches().length > 0) deps.setChatSearchMatches([]);
        if (remoteMessageIds.length > 0) deps.setChatSearchMessageIds([]);
        deps.setChatSearchTotal(0);
        deps.setActiveChatSearchIndex(-1);
        clearChatSearchHighlights();
        return;
      }
      if (queryChanged) lastScrolledKey = null;
      if (deps.props.onSearchMessages) {
        if (queryChanged) {
          if (chatSearchTimer !== undefined) {
            clearTimeout(chatSearchTimer);
            chatSearchTimer = undefined;
          }
          const request = ++chatSearchRequest;
          chatSearchTimer = setTimeout(() => {
            chatSearchTimer = undefined;
            void deps.props
              .onSearchMessages?.(query)
              .then((result) => {
                if (request !== chatSearchRequest) return;
                deps.setChatSearchMessageIds(result.messageIds);
                deps.setChatSearchTotal(result.total);
                const index = result.messageIds.length > 0 ? 0 : -1;
                deps.setActiveChatSearchIndex(index);
                const messageId = result.messageIds[index];
                if (messageId) void deps.props.onOpenSearchMessage?.(messageId);
              })
              .catch(() => {
                if (request !== chatSearchRequest) return;
                deps.setChatSearchMessageIds([]);
                deps.setChatSearchTotal(0);
                deps.setActiveChatSearchIndex(-1);
              });
          }, 150);
        }
        const activeMessageId = remoteMessageIds[activeRemoteIndex];
        chatSearchFrame = requestAnimationFrame(() => {
          chatSearchFrame = undefined;
          const scrollElement = deps.scrollElement();
          if (!scrollElement || !activeMessageId) return;
          const expanded = deps.expandMessage?.(activeMessageId) ?? false;
          const apply = () => {
            const currentScroll = deps.scrollElement();
            if (!currentScroll) return;
            const matches = findChatSearchMatches(currentScroll, query).filter((match) =>
              matchesMessageId(match.message, activeMessageId),
            );
            if (!sameSearchMatches(deps.chatSearchMatches(), matches)) deps.setChatSearchMatches(matches);
            if (matches.length === 0) {
              const escaped = CSS.escape(activeMessageId);
              const row = currentScroll.querySelector<HTMLElement>(
                `[data-chat-search-message="${escaped}"], [data-chat-search-group~="${escaped}"]`,
              );
              if (row) scrollToTarget(row, `${query}\u0000${activeRemoteIndex}\u0000${activeMessageId}`);
            }
          };
          if (expanded) {
            chatSearchFrame = requestAnimationFrame(() => {
              chatSearchFrame = undefined;
              apply();
            });
            return;
          }
          apply();
        });
        return;
      }
      chatSearchFrame = requestAnimationFrame(() => {
        chatSearchFrame = undefined;
        const scrollElement = deps.scrollElement();
        if (!scrollElement) return;
        const matches = findChatSearchMatches(scrollElement, query);
        if (!sameSearchMatches(deps.chatSearchMatches(), matches)) deps.setChatSearchMatches(matches);
        deps.setActiveChatSearchIndex((current) => {
          if (matches.length === 0) return -1;
          if (queryChanged || current < 0) return 0;
          return Math.min(current, matches.length - 1);
        });
      });
    },
  );

  createEffect(
    () => ({
      open: deps.chatSearchOpen(),
      query: deps.chatSearchQuery(),
      matches: deps.chatSearchMatches(),
      activeIndex: deps.activeChatSearchIndex(),
      remoteMessageIds: deps.chatSearchMessageIds(),
    }),
    ({ open, query, matches, activeIndex, remoteMessageIds }) => {
      if (!open) {
        lastScrolledKey = null;
        return;
      }
      const renderedIndex = deps.props.onSearchMessages ? 0 : activeIndex;
      renderChatSearchHighlights(matches, renderedIndex);
      const match = matches[renderedIndex];
      if (!match) return;
      const activeId = deps.props.onSearchMessages
        ? (remoteMessageIds[activeIndex] ?? "")
        : (match.message.dataset.chatSearchMessage ?? "");
      scrollToTarget(match.message, `${query}\u0000${activeIndex}\u0000${activeId}`);
    },
  );

  onCleanup(() => {
    chatSearchRequest += 1;
    lastScrolledKey = null;
    if (chatSearchFrame !== undefined) cancelAnimationFrame(chatSearchFrame);
    if (chatSearchTimer !== undefined) clearTimeout(chatSearchTimer);
    clearChatSearchHighlights();
  });

  function openChatSearch(): void {
    if (!deps.chatSearchOpen() && document.activeElement instanceof HTMLElement) {
      chatSearchReturnFocus = document.activeElement;
    }
    deps.setChatSearchOpen(true);
    requestAnimationFrame(() => {
      chatSearchInput?.focus();
      chatSearchInput?.select();
    });
  }

  function closeChatSearch(restoreFocus = true): void {
    chatSearchRequest += 1;
    lastScrolledKey = null;
    if (chatSearchTimer !== undefined) {
      clearTimeout(chatSearchTimer);
      chatSearchTimer = undefined;
    }
    deps.setChatSearchOpen(false);
    deps.setChatSearchQuery("");
    deps.setChatSearchMatches([]);
    deps.setChatSearchMessageIds([]);
    deps.setChatSearchTotal(0);
    deps.setActiveChatSearchIndex(-1);
    clearChatSearchHighlights();
    const returnFocus = chatSearchReturnFocus;
    if (restoreFocus && returnFocus?.isConnected) {
      requestAnimationFrame(() => returnFocus.focus());
    }
    chatSearchReturnFocus = undefined;
  }

  function moveChatSearch(direction: 1 | -1): void {
    const remoteIds = deps.chatSearchMessageIds();
    const total = deps.props.onSearchMessages ? remoteIds.length : deps.chatSearchMatches().length;
    if (total === 0) return;
    lastScrolledKey = null;
    deps.setActiveChatSearchIndex((current) => {
      const next = (current + direction + total) % total;
      if (deps.props.onSearchMessages) {
        const messageId = remoteIds[next];
        if (messageId) void deps.props.onOpenSearchMessage?.(messageId);
      }
      return next;
    });
  }

  function handleChatSearchShortcut(event: KeyboardEvent): void {
    // A control that used the key, such as the search of a trace dialog, keeps it.
    if (event.defaultPrevented) return;
    const primaryModifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLocaleLowerCase();
    if (primaryModifier && !event.altKey && !event.shiftKey && key === "f") {
      event.preventDefault();
      event.stopPropagation();
      openChatSearch();
      return;
    }
    if (!deps.chatSearchOpen() || !primaryModifier || event.altKey || key !== "g") return;
    event.preventDefault();
    event.stopPropagation();
    moveChatSearch(event.shiftKey ? -1 : 1);
  }

  const setChatSearchInputElement = (element: HTMLInputElement) => {
    chatSearchInput = element;
  };

  return {
    openChatSearch,
    closeChatSearch,
    moveChatSearch,
    handleChatSearchShortcut,
    setChatSearchInputElement,
  };
}
