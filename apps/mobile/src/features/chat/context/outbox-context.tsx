import { classifyFailure } from "@openbot/telemetry";
import * as Crypto from "expo-crypto";
import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { reportMobileNotification } from "@/features/analytics/failure-reports";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { ChannelHistoryRefreshError } from "@/features/channels/model/channel-store";
import { useVoiceCall, voiceCallRunsInBackground } from "@/features/voice/model/voice-call";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import type { MobileWorkspaceContextValue } from "@/features/workspace/model/workspace-types";
import { currentText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import type { OutboxMessage } from "../model/outbox";
import { createOutboxFiles } from "../model/outbox-files";
import {
  type OutboxDelivery,
  type OutboxDeliveryResult,
  type OutboxSnapshot,
  OutboxStore,
} from "../model/outbox-store";
import { ChatUploadCancelledError, uploadChatAttachments } from "../model/upload-chat-attachments";

const OutboxContext = createContext<OutboxStore | null>(null);
const NO_SERVERS: ReadonlySet<string> = new Set();

interface AccountOutbox {
  store: OutboxStore;
  /** Reads the workspace that sends now, plus a mount token to detect sign-out/re-sign-in handoffs. */
  readWorkspace: { current: (() => MobileWorkspaceContextValue) | null; token: number };
}

// One outbox per account for the whole run. A sign-out and a sign-in to the same account use it
// again: a second store would read the same file while the first one still writes it.
const accountOutboxes = new Map<string, AccountOutbox>();

function createAccountOutbox(scope: string | null): AccountOutbox {
  const readWorkspace: AccountOutbox["readWorkspace"] = { current: null, token: 0 };
  const store = new OutboxStore({
    storage: scope ? createOutboxFiles(scope) : null,
    deliver: async (message, delivery) => {
      const startToken = readWorkspace.token;
      const workspace = readWorkspace.current?.() ?? null;
      if (!workspace) throw new Error(currentText().t("mobile.workspace.error.transportNotReady"));
      try {
        return await deliverOutboxMessage(workspace, message, delivery);
      } catch (error) {
        // If the workspace unmounted during sign-out and a fresh session is already mounted,
        // retry on the new online workspace rather than letting a stale transport rejection mark
        // the message failed in the new session.
        if (
          readWorkspace.token !== startToken &&
          !(error instanceof ChatUploadCancelledError) &&
          !delivery.cancelled()
        ) {
          const nextWorkspace = readWorkspace.current?.() ?? null;
          if (
            nextWorkspace?.servers.some((server) => server.id === message.target.serverId && server.state === "online")
          ) {
            return deliverOutboxMessage(nextWorkspace, message, delivery);
          }
        }
        throw error;
      }
    },
    describeError: (error) => {
      const { t, errorMessage } = currentText();
      return errorMessage(error, t("mobile.chat.outbox.failed"));
    },
    reportFailure: (error) => reportMobileNotification({ code: classifyFailure(error) }, "turn", "banner"),
    randomId: Crypto.randomUUID,
  });
  return { store, readWorkspace };
}

function accountOutbox(scope: string | null): AccountOutbox {
  // Signed out: nothing to keep, and nothing to send.
  if (!scope) return createAccountOutbox(null);
  let outbox = accountOutboxes.get(scope);
  if (!outbox) {
    outbox = createAccountOutbox(scope);
    accountOutboxes.set(scope, outbox);
  }
  return outbox;
}

/**
 * The messages of this account that wait for their server. It sends them while the app runs, in any
 * screen, and the phone keeps them over a restart.
 */
export function OutboxProvider({ children }: PropsWithChildren) {
  const readWorkspace = useMobileWorkspaceReader();
  const onlineKey = useMobileWorkspaceSelector((current) =>
    current.servers
      .filter((server) => server.state === "online")
      .map((server) => server.id)
      .sort()
      .join("\n"),
  );
  const foreground = useAppForeground();
  const callServerId = useVoiceCall((state) =>
    voiceCallRunsInBackground && state.live?.open ? (state.request?.target.serverId ?? null) : null,
  );
  const { session } = useMobileSession();
  const [{ store, readWorkspace: currentReader }] = useState(() =>
    accountOutbox(session ? `${session.apiUrl}:${session.user.id}` : null),
  );
  const online = useMemo(() => {
    if (!onlineKey) return NO_SERVERS;
    const servers = onlineKey.split("\n");
    if (foreground) return new Set(servers);
    return callServerId && servers.includes(callServerId) ? new Set([callServerId]) : NO_SERVERS;
  }, [foreground, onlineKey, callServerId]);
  useLayoutEffect(() => {
    currentReader.token += 1;
    currentReader.current = readWorkspace;
    return () => {
      currentReader.token += 1;
      if (currentReader.current === readWorkspace) {
        currentReader.current = null;
        // Clear online state synchronously on unmount so a stale rejection cannot fail before re-sign-in.
        store.setOnline(NO_SERVERS);
      }
    };
  }, [currentReader, readWorkspace, store]);
  useEffect(() => {
    void store.load();
  }, [store]);
  useEffect(() => {
    store.setOnline(online);
  }, [store, online]);
  return <OutboxContext value={store}>{children}</OutboxContext>;
}

export function useOutbox(): { store: OutboxStore; snapshot: OutboxSnapshot } {
  const store = useContext(OutboxContext);
  if (!store) throw new Error("OutboxProvider is missing.");
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  return { store, snapshot };
}

async function deliverOutboxMessage(
  workspace: MobileWorkspaceContextValue,
  message: OutboxMessage,
  delivery: OutboxDelivery,
): Promise<OutboxDeliveryResult> {
  const { target } = message;
  const control = { cancelled: delivery.cancelled, progress: delivery.progress, fileProgress: delivery.fileProgress };
  if (target.kind === "agent") {
    const repeatSafe = workspace.canRetryMessage(target.serverId);
    const messageId = await uploadChatAttachments(delivery.files, {
      ...control,
      upload: (file, onProgress) => workspace.uploadAttachment(target.agentId, file, target.serverId, onProgress),
      discard: (id) => workspace.discardAttachment(target.agentId, id, target.serverId),
      send: async (ids) => {
        await delivery.beforeStore(repeatSafe);
        return workspace.sendMessage(
          target.agentId,
          message.text,
          ids,
          message.replyToMessageId,
          target.serverId,
          repeatSafe ? message.clientMessageId : undefined,
        );
      },
    });
    return { messageId };
  }
  const { channelStore } = workspace;
  await uploadChatAttachments(delivery.files, {
    ...control,
    upload: (file, onProgress) => channelStore.upload(target.serverId, file, onProgress),
    discard: (id) => channelStore.discard(target.serverId, id),
    send: async (ids) => {
      // The host keeps the receipt of a channel operation with the channel, so a repeat is always safe.
      await delivery.beforeStore(true);
      try {
        await channelStore.command(
          target.serverId,
          {
            type: "send",
            // The outbox id, so a repeat after a lost answer stores the message once.
            operationId: message.clientMessageId,
            channelId: target.channelId,
            text: message.text,
            // The member that the message names at its start, as the person saw the channel.
            recipientAgentId: target.recipientAgentId,
            replyToMessageId: message.replyToMessageId,
            attachmentDraftIds: ids,
            ...(target.threadRootId ? { threadRootId: target.threadRootId } : {}),
            ...(target.threadRootId && target.alsoToChannel ? { alsoToChannel: true } : {}),
          },
          { waitForRefresh: true },
        );
      } catch (error) {
        // The host stored the message. The next channel read shows it, so a failed read is not a
        // failed send, and its drafts must not be discarded.
        if (!(error instanceof ChannelHistoryRefreshError)) throw error;
      }
      return "";
    },
  });
  return { messageId: null };
}
