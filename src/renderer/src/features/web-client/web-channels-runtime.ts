import { attachmentAcceptForFilter } from "@openbot/contracts/attachment-files";
import type { AgentEvent, AttachmentSummary, TeamRealtimeEvent } from "@openbot/contracts/ipc";
import {
  TEAM_EML_ATTACHMENTS_CAPABILITY,
  TEAM_MEDIA_ATTACHMENTS_CAPABILITY,
  TEAM_TEXT_ATTACHMENTS_CAPABILITY,
  TEAM_ZIP_ATTACHMENTS_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { currentText } from "@openbot/ui/text";
import { createSignal, onCleanup } from "solid-js";
import { type ChannelsPort, PartialAttachmentImportError } from "../channels/channels-port";
import { webEventRoutinesApi } from "../conversation/routine-webhooks-api";
import { createWebAttachmentMedia } from "./web-attachment-media";
import { createWebAttachmentFiles, openWebLink } from "./web-attachments";
import { convertIphonePhotos } from "./web-photo-convert";
import type { WebWorkspaceRuntime } from "./web-runtime";
import { isHostFileTypeError, planUploads, type UploadRejection, uploadRejectionNotice } from "./web-upload-plan";

const unavailable = async (): Promise<never> => {
  throw new Error(currentText().t("webClient.error.desktopOnly"));
};

/** The browser's file chooser. A dismissed chooser answers with no files. */
export function chooseFiles(options: { multiple?: boolean; accept?: string } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = options.multiple ?? true;
    if (options.accept) input.accept = options.accept;
    // In the page while the chooser is open: Safari on a phone can collect a detached input before
    // the person picks, and its `change` never comes.
    input.hidden = true;
    input.tabIndex = -1;
    document.body.append(input);
    const done = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done(Array.from(input.files ?? [])), { once: true });
    input.addEventListener("cancel", () => done([]), { once: true });
    // The chooser needs the click that started this call, so nothing may be awaited before it.
    input.click();
  });
}

/**
 * The channels runtime of the browser client: the same channel UI as the desktop, sent over the host
 * connection instead of preload. Files are chosen with the browser's chooser, dropped, or pasted, and
 * uploaded as drafts.
 */
export function createWebChannelsPort(
  remote: WebWorkspaceRuntime,
  onHostEvent: (listener: (event: AgentEvent | TeamRealtimeEvent) => void) => () => void,
  hostId: () => string,
  eventsEnabled: () => boolean,
  routineRecoveryEnabled: () => boolean,
  webhookTestsEnabled: () => boolean,
  /** Whether the host connection is up: an image that a lost connection cut is read again. */
  online?: () => boolean,
  /** Host capabilities, so the file chooser only offers extensions this host accepts. */
  capabilities?: () => readonly string[],
): ChannelsPort {
  const files = createWebAttachmentFiles(remote, hostId);
  const channels = remote.channels;
  const admin = remote.admin;
  const eventRoutines = admin
    ? webEventRoutinesApi(admin.request, routineRecoveryEnabled, webhookTestsEnabled)
    : undefined;
  const attachmentMedia = createWebAttachmentMedia(remote, hostId, undefined, online);
  onCleanup(() => attachmentMedia.dispose());
  const [importProgress, setImportProgress] = createSignal<{ current: number; total: number } | null>(null);
  let uploading = false;
  async function importAttachments(chosen: File[], room?: number): Promise<AttachmentSummary[]> {
    const text = currentText();
    // The upload that starts last cancels the one before it, so a second pick waits and says so.
    if (uploading) throw new Error(text.t("webClient.upload.busy"));
    uploading = true;
    const serverId = hostId();
    const uploaded: AttachmentSummary[] = [];
    let rejected: UploadRejection[] = [];
    try {
      // Every file is checked before the first one goes up. A refused file is named, and the rest attach.
      const converted = await convertIphonePhotos(chosen);
      if (hostId() !== serverId) throw new Error(text.t("webClient.error.hostChanged"));
      const plan = planUploads(converted, room);
      rejected = [...plan.rejected];
      for (const [index, file] of plan.accepted.entries()) {
        if (hostId() !== serverId) throw new Error(text.t("webClient.error.hostChanged"));
        setImportProgress({ current: index + 1, total: plan.accepted.length });
        try {
          const attachment = await remote.upload(file);
          if (hostId() !== serverId) throw new Error(text.t("webClient.error.hostChanged"));
          uploaded.push(attachment);
        } catch (error) {
          if (hostId() !== serverId) throw new Error(text.t("webClient.error.hostChanged"));
          if (!isHostFileTypeError(error, text)) throw error;
          rejected.push({ name: file.name, reason: "host" });
        }
      }
      if (hostId() !== serverId) throw new Error(text.t("webClient.error.hostChanged"));
    } catch (error) {
      // After a host switch the drafts belong to the previous host, and the runtime discards them there.
      if (hostId() === serverId) await Promise.allSettled(uploaded.map((attachment) => remote.discard(attachment.id)));
      throw error;
    } finally {
      uploading = false;
      setImportProgress(null);
    }
    if (rejected.length > 0) throw new PartialAttachmentImportError(uploadRejectionNotice(rejected, text), uploaded);
    return uploaded;
  }
  // Every call of the shared port, the optional ones too: a call the desktop has and the browser lacks
  // fails in the browser only, so a new one must be named here, even as `undefined`.
  const agent = {
    listChannels: channels?.listChannels ?? unavailable,
    readChannel: channels?.readChannel ?? unavailable,
    channelCommand: channels?.channelCommand ?? unavailable,
    workspaceActivity: channels?.workspaceActivity,
    workspaceThreadStates: channels?.workspaceThreadStates,
    workspaceReadThread: channels?.workspaceReadThread,
    workspaceFollowThread: channels?.workspaceFollowThread,
    workspaceMarkUnread: channels?.workspaceMarkUnread,
    workspaceSearch: channels?.workspaceSearch,
    workspaceSaved: channels?.workspaceSaved,
    workspaceSetSaved: channels?.workspaceSetSaved,
    workspacePins: channels?.workspacePins,
    workspaceSetPinned: channels?.workspaceSetPinned,
    channelTyping: channels?.channelTyping,
    workspaceDmAgents: channels?.workspaceDmAgents,
    workspaceFleet: channels?.workspaceFleet,
    workspaceSteps: channels?.workspaceSteps,
    workspaceArtifacts: channels?.workspaceArtifacts,
    workspaceAgentPairs: channels?.workspaceAgentPairs,
    workspaceAgentExchange: channels?.workspaceAgentExchange,
    workspaceSecrets: channels?.workspaceSecrets,
    workspaceSecretRead: channels?.workspaceSecretRead,
    workspaceSecretSave: channels?.workspaceSecretSave,
    workspaceSecretRemove: channels?.workspaceSecretRemove,
    workspaceVault: channels?.workspaceVault,
    workspaceDecisions: channels?.workspaceDecisions,
    workspaceLoops: channels?.workspaceLoops,
    workspaceLoopAction: channels?.workspaceLoopAction,
    workspaceSidebar: channels?.workspaceSidebar,
    setWorkspaceSidebar: channels?.setWorkspaceSidebar,
    workspaceSpaces: channels?.workspaceSpaces,
    workspaceSpaceAction: channels?.workspaceSpaceAction,
    workspaceInsight: channels?.workspaceInsight,
    workspaceInsightAction: channels?.workspaceInsightAction,
    workspaceWhySlow: channels?.workspaceWhySlow,
    listChannelMemories: channels?.listChannelMemories ?? unavailable,
    createChannelMemory: channels?.createChannelMemory ?? unavailable,
    updateChannelMemory: channels?.updateChannelMemory ?? unavailable,
    deleteChannelMemory: channels?.deleteChannelMemory ?? unavailable,
    clearChannelMemories: channels?.clearChannelMemories ?? unavailable,
    listChannelRoutines: channels?.listChannelRoutines ?? unavailable,
    listChannelRoutineRuns: channels?.listChannelRoutineRuns ?? unavailable,
    createChannelRoutine: channels?.createChannelRoutine ?? unavailable,
    updateChannelRoutine: channels?.updateChannelRoutine ?? unavailable,
    deleteChannelRoutine: channels?.deleteChannelRoutine ?? unavailable,
    testChannelRoutine: channels?.testChannelRoutine ?? unavailable,
    onEvent: (listener) =>
      onHostEvent((event) => {
        if (event.type === "channel-memories-changed" || event.type === "channel-routines-changed") listener(event);
      }),
    chooseAttachments: async (input) => {
      const caps = capabilities?.();
      const support = caps
        ? {
            eml: caps.includes(TEAM_EML_ATTACHMENTS_CAPABILITY),
            media: caps.includes(TEAM_MEDIA_ATTACHMENTS_CAPABILITY),
            zip: caps.includes(TEAM_ZIP_ATTACHMENTS_CAPABILITY),
            text: caps.includes(TEAM_TEXT_ATTACHMENTS_CAPABILITY),
          }
        : { eml: true, media: true, zip: true, text: true };
      const accept = attachmentAcceptForFilter(support, input.filter, { includeIphonePhotos: true });
      return importAttachments(await chooseFiles({ accept }));
    },
    // Bytes made on this client, such as an annotated image, go up as a file would.
    importAttachmentData: (data) =>
      importAttachments(data.map((item) => new File([new Uint8Array(item.bytes)], item.name, { type: item.mimeType }))),
    openAttachment: ({ attachmentId }) => files.download(attachmentId),
    openFileReference: (input) => remote.fileReference(input),
    discardDraftAttachment: (id) => remote.discard(id),
    respondToApproval: (input) => remote.approve(input),
    respondToPrompt: (input) => remote.answer(input),
    respondToBrowserTakeover: (input) => remote.respondToTakeover(input),
    respondToBrowserSecret: (input) => remote.respondToBrowserSecret?.(input) ?? unavailable(),
  } satisfies { [Call in keyof Required<ChannelsPort["agent"]>]: ChannelsPort["agent"][Call] };
  return {
    agent,
    get eventRoutines() {
      return eventsEnabled() ? eventRoutines : undefined;
    },
    browser: { capturePreview: remote.browserPreview ?? unavailable },
    openUrl: openWebLink,
    fileActions: "browser",
    previewAttachment: files.preview,
    attachmentMedia,
    visualPage: files.visualPage,
    importAttachments,
    importProgress,
    sendAgentMessage: async ({ agentId, text, clientMessageId }) => {
      await remote.send(agentId, text, [], null, clientMessageId);
    },
  };
}
