import { fileViewKind, hasThumbnailViewKind, isOfficeViewKind } from "@openbot/contracts/file-view-kind";
import type {
  AttachmentSummary,
  FileReferenceFolderEntry,
  StorageCategory,
  StorageUsage,
  StoredFileRow,
  WorkspaceDirectory,
  WorkspaceDirectoryEntry,
} from "@openbot/contracts/ipc";
import {
  type ArchiveListing,
  type ArchiveListingEntry,
  decodeArchiveListing,
} from "@openbot/contracts/team-protocol/attachment-renditions-v1";
import { WORKSPACE_DIRECTORY_CAPABILITY } from "@openbot/contracts/team-protocol/workspace-directory-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { base64ToBytes } from "@openbot/team-client/base64";
import { type HostFileDownload, hostFileCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import FileIcon from "lucide-react-native/icons/file";
import Folder from "lucide-react-native/icons/folder";
import FolderArchive from "lucide-react-native/icons/folder-archive";
import Share2 from "lucide-react-native/icons/share-2";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import {
  AttachmentThumbnail,
  shareLocalAttachment,
  useAttachmentFile,
} from "@/features/chat/components/attachment-preview";
import { useAttachmentPreview } from "@/features/chat/components/use-attachment-preview";
import {
  attachmentCodeLanguage,
  attachmentPreviewKind,
  PREVIEW_TEXT_LIMIT,
} from "@/features/chat/model/attachment-file-preview";
import { type CodePreviewEntry, storeCodePreview } from "@/features/chat/model/code-preview-store";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useMobileWorkspaceActions,
  useMobileWorkspaceReader,
} from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import { UsageSegments } from "./usage-segments";

const CATEGORIES: { category: StorageCategory; label: MobileTextKey }[] = [
  { category: "workspaces", label: "mobile.agent.files.category.workspaces" },
  { category: "attachments", label: "mobile.agent.files.category.attachments" },
  { category: "generated", label: "mobile.agent.files.category.generated" },
  { category: "chats", label: "mobile.agent.files.category.chats" },
];
const CHAT_ROWS = 4;

type AgentFilesTab = "stored" | "workspace" | "shared";

interface SharedFolderState {
  name: string;
  path: string;
  entries: FileReferenceFolderEntry[];
  truncated: boolean;
}

interface ArchiveModalState {
  attachmentId: string;
  name: string;
  mimeType: string;
  listing: ArchiveListing;
}

function safeCacheName(name: string): string {
  return name.replace(/[/\\\p{Cc}]/gu, "_") || "file";
}

function writeCacheFile(download: HostFileDownload): File {
  const file = new File(Paths.cache, `${Date.now()}-${safeCacheName(download.name)}`);
  file.writeSync(download.base64, { encoding: "base64" });
  return file;
}

async function shareDownloadedFile(download: HostFileDownload): Promise<void> {
  const { t, sourceText } = currentText();
  let file: File | null = null;
  try {
    if (!(await Sharing.isAvailableAsync())) throw new Error(t("mobile.chat.attachment.sharingUnavailable"));
    file = writeCacheFile(download);
    await Sharing.shareAsync(file.uri, { mimeType: download.mimeType, dialogTitle: download.name });
  } catch (error) {
    void haptics.notification("error");
    showFailureAlert(
      error,
      "turn",
      t("mobile.chat.attachment.openFailed"),
      error instanceof Error ? sourceText(error.message) : t("mobile.chat.tryAgain"),
    );
  } finally {
    if (file?.exists) file.delete();
  }
}

function decodeArchiveJson(download: HostFileDownload): ArchiveListing | null {
  try {
    const text = new TextDecoder().decode(base64ToBytes(download.base64));
    return decodeArchiveListing(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * Opens an attachment returned by `openFileReference` or stored in files using host renditions
 * (Office -> PDF, archive listing, or direct preview/share via `expo-file-system` + `expo-sharing`).
 */
async function openAttachmentWithRenditions({
  serverId,
  attachment,
  isForkHost,
  fileCalls,
  downloadAttachment,
  onArchive,
}: {
  serverId: string;
  attachment: AttachmentSummary;
  isForkHost: boolean;
  fileCalls: ReturnType<typeof hostFileCalls>;
  downloadAttachment: (serverId: string, attachmentId: string) => Promise<HostFileDownload>;
  onArchive: (modal: ArchiveModalState) => void;
}): Promise<void> {
  const viewKind = fileViewKind(attachment.name, attachment.mimeType);

  if (isForkHost && viewKind === "archive") {
    try {
      const archiveDownload = await fileCalls.attachmentRendition(attachment.id, "archive");
      const listing = decodeArchiveJson(archiveDownload);
      if (listing) {
        onArchive({
          attachmentId: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          listing,
        });
        return;
      }
    } catch {
      // Fall back to sharing the original archive.
    }
  }

  if (isForkHost && isOfficeViewKind(viewKind)) {
    try {
      const renditionKind = viewKind === "sheet" ? "sheet" : "document";
      let rendition: HostFileDownload | null = null;
      try {
        rendition = await fileCalls.attachmentRendition(attachment.id, renditionKind);
      } catch {
        if (renditionKind === "sheet") {
          rendition = await fileCalls.attachmentRendition(attachment.id, "document");
        }
      }
      if (rendition) {
        if (rendition.mimeType === "application/pdf") {
          const cached = writeCacheFile(rendition);
          const previewId = storeCodePreview({
            kind: "pdf",
            source: "",
            file: { uri: cached.uri, name: rendition.name, mimeType: rendition.mimeType },
          });
          router.push({ pathname: "/code-preview/[previewId]", params: { previewId } });
          return;
        }
        await shareDownloadedFile(rendition);
        return;
      }
    } catch {
      // Fall back to opening or sharing the original file.
    }
  }

  const downloaded = await downloadAttachment(serverId, attachment.id);
  const previewKind = attachmentPreviewKind(attachment);
  if (previewKind) {
    const cached = writeCacheFile(downloaded);
    const local = { uri: cached.uri, name: downloaded.name, mimeType: downloaded.mimeType };
    const entry: CodePreviewEntry = { kind: previewKind, source: "", file: local };
    if (previewKind === "html") {
      entry.source = await cached.text();
      entry.language = "html";
    } else if (previewKind === "markdown" || previewKind === "text") {
      const text = await cached.text();
      entry.source = text.slice(0, PREVIEW_TEXT_LIMIT);
      entry.truncated = text.length > PREVIEW_TEXT_LIMIT;
      entry.language = previewKind === "markdown" ? "markdown" : attachmentCodeLanguage(downloaded.name);
    }
    const previewId = storeCodePreview(entry);
    router.push({ pathname: "/code-preview/[previewId]", params: { previewId } });
    return;
  }

  await shareLocalAttachment({
    name: downloaded.name,
    mimeType: downloaded.mimeType,
    base64: downloaded.base64,
  });
}

/** Agent info > Files: stored files, workspace directory browser, and space shared folders. */
export function AgentFiles({
  agent,
  usage,
  canDelete,
  onChanged,
}: {
  agent: MobileAgent;
  usage: StorageUsage;
  /** Owners and admins delete files. A member only reads. */
  canDelete: boolean;
  /** Measures again after a deletion, whether it succeeded or not. */
  onChanged: () => void;
}) {
  const { t, format, errorMessage } = useText();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const spaces = useServerSpaces(agent.serverId);

  const isForkHost = read().isForkHost(agent.serverId);
  const supportsWorkspaceDir = read().hasServerCapability(agent.serverId, WORKSPACE_DIRECTORY_CAPABILITY);
  const fileCalls = useMemo(() => hostFileCalls(() => actions.teamApi(agent.serverId)), [actions, agent.serverId]);

  const [tab, setTab] = useState<AgentFilesTab>("stored");
  const [archiveModal, setArchiveModal] = useState<ArchiveModalState | null>(null);
  const [openingPath, setOpeningPath] = useState<string | null>(null);

  // --- Workspace directory state ---
  const [workspacePath, setWorkspacePath] = useState(".");
  const [workspaceDir, setWorkspaceDir] = useState<WorkspaceDirectory | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const workspaceReqRef = useRef(0);

  // --- Space shared folder state ---
  const agentSpaceId = useMemo(
    () => spaces.data.agents.find((entry) => entry.id === agent.id)?.spaceId ?? spaces.currentSpaceId,
    [agent.id, spaces.currentSpaceId, spaces.data.agents],
  );
  const [selectedSpaceId, setSelectedSpaceId] = useState(agentSpaceId);
  const selectedSpace =
    spaces.data.spaces.find((space) => space.id === selectedSpaceId) ??
    spaces.data.spaces.find((space) => space.id === agentSpaceId) ??
    spaces.data.spaces[0];
  const sharedRootPath = selectedSpace ? `OpenBot/Spaces/${selectedSpace.slug}/Shared` : "OpenBot/Shared";
  const [sharedHistory, setSharedHistory] = useState<string[]>([]);
  const [sharedFolder, setSharedFolder] = useState<SharedFolderState | null>(null);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const sharedReqRef = useRef(0);

  const loadWorkspaceDirectory = useCallback(
    async (path: string) => {
      if (!supportsWorkspaceDir) return;
      const ticket = ++workspaceReqRef.current;
      setWorkspaceLoading(true);
      setWorkspaceError(null);
      try {
        const next = await fileCalls.workspaceDirectory(agent.id, path);
        if (ticket !== workspaceReqRef.current) return;
        setWorkspaceDir(next);
        setWorkspacePath(next.path);
      } catch (caught: unknown) {
        if (ticket === workspaceReqRef.current) {
          setWorkspaceError(errorMessage(caught, t("files.list.loadFailed")));
        }
      } finally {
        if (ticket === workspaceReqRef.current) setWorkspaceLoading(false);
      }
    },
    [agent.id, errorMessage, fileCalls, supportsWorkspaceDir, t],
  );

  const loadSharedFolder = useCallback(
    async (path: string, pushHistory = false) => {
      if (!isForkHost) return;
      const ticket = ++sharedReqRef.current;
      setSharedLoading(true);
      setSharedError(null);
      try {
        const target = await fileCalls.openFileReference({ agentId: agent.id, path });
        if (ticket !== sharedReqRef.current) return;
        if (target.kind === "folder") {
          if (pushHistory && sharedFolder) {
            setSharedHistory((prev) => [...prev, sharedFolder.path]);
          }
          setSharedFolder({
            name: target.name,
            path: target.path,
            entries: target.entries,
            truncated: target.truncated,
          });
        } else {
          await openAttachmentWithRenditions({
            serverId: agent.serverId,
            attachment: target.attachment,
            isForkHost,
            fileCalls,
            downloadAttachment: actions.downloadAttachment,
            onArchive: setArchiveModal,
          });
        }
      } catch (caught: unknown) {
        if (ticket === sharedReqRef.current) {
          setSharedError(errorMessage(caught, t("files.list.loadFailed")));
        }
      } finally {
        if (ticket === sharedReqRef.current) setSharedLoading(false);
      }
    },
    [actions.downloadAttachment, agent.id, agent.serverId, errorMessage, fileCalls, isForkHost, sharedFolder, t],
  );

  useEffect(() => {
    if (tab === "workspace" && workspaceDir === null && supportsWorkspaceDir) {
      void loadWorkspaceDirectory(".");
    }
  }, [loadWorkspaceDirectory, supportsWorkspaceDir, tab, workspaceDir]);

  useEffect(() => {
    if (tab !== "shared" || !isForkHost) return;
    setSharedHistory([]);
    setSharedFolder(null);
    void loadSharedFolder(sharedRootPath, false);
  }, [isForkHost, loadSharedFolder, sharedRootPath, tab]);

  const openReferencedPath = useCallback(
    async (path: string) => {
      if (openingPath) return;
      setOpeningPath(path);
      try {
        const target = await fileCalls.openFileReference({ agentId: agent.id, path });
        if (target.kind === "folder") {
          setSharedFolder({
            name: target.name,
            path: target.path,
            entries: target.entries,
            truncated: target.truncated,
          });
          setTab("shared");
          return;
        }
        await openAttachmentWithRenditions({
          serverId: agent.serverId,
          attachment: target.attachment,
          isForkHost,
          fileCalls,
          downloadAttachment: actions.downloadAttachment,
          onArchive: setArchiveModal,
        });
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(
          caught,
          "agent",
          text.t("mobile.chat.attachment.openFailed"),
          text.errorMessage(caught, text.t("files.list.loadFailed")),
        );
      } finally {
        setOpeningPath(null);
      }
    },
    [actions.downloadAttachment, agent.id, agent.serverId, fileCalls, isForkHost, openingPath],
  );

  const bytes = (category: StorageCategory) => usage.breakdown.find((entry) => entry.category === category)?.bytes ?? 0;
  const total = usage.breakdown.reduce((sum, entry) => sum + entry.bytes, 0);
  const chats = [...usage.conversations].sort((left, right) => right.bytes - left.bytes).slice(0, CHAT_ROWS);

  const tabOptions = useMemo(() => {
    const items: { value: AgentFilesTab; label: string }[] = [
      { value: "stored", label: t("mobile.agent.files.files") },
    ];
    if (supportsWorkspaceDir) items.push({ value: "workspace", label: t("files.agent.workspace") });
    if (isForkHost) items.push({ value: "shared", label: t("workspace.spaces.label") });
    return items;
  }, [isForkHost, supportsWorkspaceDir, t]);

  const [muted, accent] = useThemeColor(["muted", "accent"]);
  const mutedColor = String(muted);
  const accentColor = String(accent);

  return (
    <>
      {tabOptions.length > 1 ? <UsageSegments value={tab} onChange={setTab} options={tabOptions} /> : null}

      {tab === "stored" ? (
        <>
          <SettingsSection title={t("mobile.agent.files.total", { name: agent.name, size: format.fileSize(total) })}>
            {CATEGORIES.map(({ category, label }) => (
              <SettingsRow key={category} trailing={<Size bytes={bytes(category)} />}>
                <Typography.Paragraph>{t(label)}</Typography.Paragraph>
              </SettingsRow>
            ))}
          </SettingsSection>
          {chats.length ? (
            <SettingsSection title={t("mobile.agent.files.chatsBySize")}>
              {chats.map((chat) => (
                <SettingsRow
                  key={chat.id}
                  supportingText={`${t("mobile.agent.files.fileCount", { count: chat.fileCount })} · ${t("mobile.agent.files.messageCount", { count: chat.messageCount })}`}
                  trailing={<Size bytes={chat.bytes} />}
                >
                  <Typography.Paragraph numberOfLines={1}>{chat.title}</Typography.Paragraph>
                </SettingsRow>
              ))}
            </SettingsSection>
          ) : null}
          <SettingsSection title={t("mobile.agent.files.files")}>
            {usage.files.map((file) => (
              <StoredFile
                key={file.id}
                serverId={agent.serverId}
                file={file}
                canDelete={canDelete && file.deletable}
                onChanged={onChanged}
              />
            ))}
            {!usage.files.length ? (
              <SettingsRow>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("mobile.agent.files.empty", { name: agent.name })}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </SettingsSection>
          {usage.truncated ? <SettingsNote>{t("mobile.agent.files.truncated")}</SettingsNote> : null}
        </>
      ) : null}

      {tab === "workspace" ? (
        <SettingsSection
          title={workspaceDir ? `${t("files.agent.workspace")} · ${workspaceDir.name}` : t("files.agent.workspace")}
          footer={workspaceDir?.truncated ? t("mobile.agent.files.truncated") : undefined}
        >
          {workspaceDir?.parentPath !== null && workspaceDir?.parentPath !== undefined ? (
            <SettingsRow
              disclosure={false}
              leading={<ArrowUp size={18} color={accentColor} />}
              onPress={() => {
                if (workspaceDir.parentPath !== null) void loadWorkspaceDirectory(workspaceDir.parentPath);
              }}
            >
              <Typography.Paragraph className="text-accent">{t("backups.cloud.browseUp")}</Typography.Paragraph>
            </SettingsRow>
          ) : null}

          {workspaceLoading && !workspaceDir ? (
            <SettingsRow>
              <ActivityIndicator />
            </SettingsRow>
          ) : workspaceError ? (
            <SettingsRow disclosure={false} onPress={() => void loadWorkspaceDirectory(workspacePath)}>
              <Typography.Paragraph className="text-danger-text">{workspaceError}</Typography.Paragraph>
            </SettingsRow>
          ) : (workspaceDir?.entries ?? []).length === 0 ? (
            <SettingsRow>
              <Typography.Paragraph className="text-grouped-secondary">
                {t("backups.cloud.browseEmpty")}
              </Typography.Paragraph>
            </SettingsRow>
          ) : (
            (workspaceDir?.entries ?? []).map((entry: WorkspaceDirectoryEntry) => {
              const busy = openingPath === entry.path;
              return (
                <SettingsRow
                  key={entry.path}
                  disclosure={entry.kind === "directory"}
                  disabled={busy}
                  leading={
                    entry.kind === "directory" ? (
                      <Folder size={18} color={accentColor} />
                    ) : (
                      <FileIcon size={18} color={mutedColor} />
                    )
                  }
                  supportingText={
                    busy
                      ? t("mobile.agent.files.downloading")
                      : entry.kind === "file"
                        ? format.fileSize(entry.size)
                        : undefined
                  }
                  onPress={() => {
                    if (entry.kind === "directory") {
                      void loadWorkspaceDirectory(entry.path);
                    } else if (isForkHost) {
                      void openReferencedPath(entry.path);
                    }
                  }}
                >
                  <Typography.Paragraph numberOfLines={1}>{entry.name}</Typography.Paragraph>
                </SettingsRow>
              );
            })
          )}
        </SettingsSection>
      ) : null}

      {tab === "shared" ? (
        <>
          {spaces.data.spaces.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2 px-1"
            >
              {spaces.data.spaces.map((space) => {
                const selected = space.id === selectedSpace?.id;
                return (
                  <Pressable
                    key={space.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      if (selected) return;
                      void haptics.selection();
                      setSelectedSpaceId(space.id);
                    }}
                    className={
                      selected ? "rounded-full bg-accent/15 px-3 py-1.5" : "rounded-full bg-grouped px-3 py-1.5"
                    }
                  >
                    <Typography.Paragraph
                      weight={selected ? "semibold" : undefined}
                      className={selected ? "text-accent" : "text-foreground"}
                      style={typeScale.small}
                    >
                      {space.icon ? `${space.icon} ${space.name}` : space.name}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          <SettingsSection
            title={
              sharedFolder
                ? `${selectedSpace?.name ?? t("workspace.spaces.space")} · ${sharedFolder.name}`
                : (selectedSpace?.name ?? t("workspace.spaces.space"))
            }
            footer={sharedFolder?.truncated ? t("mobile.agent.files.truncated") : undefined}
          >
            {sharedHistory.length > 0 ? (
              <SettingsRow
                disclosure={false}
                leading={<ArrowUp size={18} color={accentColor} />}
                onPress={() => {
                  const previous = sharedHistory.at(-1);
                  if (!previous) return;
                  setSharedHistory((prev) => prev.slice(0, -1));
                  void loadSharedFolder(previous, false);
                }}
              >
                <Typography.Paragraph className="text-accent">{t("backups.cloud.browseUp")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}

            {sharedLoading && !sharedFolder ? (
              <SettingsRow>
                <ActivityIndicator />
              </SettingsRow>
            ) : sharedError ? (
              <SettingsRow
                disclosure={false}
                onPress={() => void loadSharedFolder(sharedFolder?.path ?? sharedRootPath, false)}
              >
                <Typography.Paragraph className="text-danger-text">{sharedError}</Typography.Paragraph>
              </SettingsRow>
            ) : (sharedFolder?.entries ?? []).length === 0 ? (
              <SettingsRow>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("backups.cloud.browseEmpty")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : (
              (sharedFolder?.entries ?? []).map((entry) => {
                const busy = openingPath === entry.path;
                return (
                  <SettingsRow
                    key={entry.path}
                    disclosure={entry.kind === "directory"}
                    disabled={busy}
                    leading={
                      entry.kind === "directory" ? (
                        <Folder size={18} color={accentColor} />
                      ) : (
                        <FileIcon size={18} color={mutedColor} />
                      )
                    }
                    supportingText={
                      busy
                        ? t("mobile.agent.files.downloading")
                        : entry.kind === "file"
                          ? format.fileSize(entry.size)
                          : undefined
                    }
                    onPress={() => {
                      if (entry.kind === "directory") {
                        void loadSharedFolder(entry.path, true);
                      } else {
                        void openReferencedPath(entry.path);
                      }
                    }}
                  >
                    <Typography.Paragraph numberOfLines={1}>{entry.name}</Typography.Paragraph>
                  </SettingsRow>
                );
              })
            )}
          </SettingsSection>
        </>
      ) : null}

      <ArchiveListingModal serverId={agent.serverId} modal={archiveModal} onClose={() => setArchiveModal(null)} />
    </>
  );
}

export function Size({ bytes }: { bytes: number }) {
  const { format } = useText();
  return <Typography className="text-grouped-secondary">{format.fileSize(bytes)}</Typography>;
}

/** A stored file opens via host renditions (Office -> PDF, archives, thumbnails), preview screen, or share sheet. */
export function StoredFile({
  serverId,
  file,
  canDelete,
  onChanged,
}: {
  serverId: string;
  file: StoredFileRow;
  canDelete: boolean;
  onChanged: () => void;
}) {
  const { t, format } = useText();
  const read = useMobileWorkspaceReader();
  const actions = useMobileWorkspaceActions();
  const danger = useThemeColor("danger");
  const [deleting, setDeleting] = useState(false);
  const [renditionBusy, setRenditionBusy] = useState(false);
  const [archiveModal, setArchiveModal] = useState<ArchiveModalState | null>(null);

  const image = file.kind === "image";
  const missing = file.status === "missing";
  const isForkHost = read().isForkHost(serverId);
  const viewKind = fileViewKind(file.name, file.mimeType);
  const wantsRenditionThumb = !image && !missing && isForkHost && hasThumbnailViewKind(viewKind);
  const fileCalls = useMemo(() => hostFileCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const thumbQuery = useQuery({
    queryKey: ["stored-file-thumb", serverId, file.id],
    enabled: wantsRenditionThumb,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<string | null> => {
      try {
        const thumb = await fileCalls.attachmentRendition(file.id, "thumbnail");
        return `data:${thumb.mimeType};base64,${thumb.base64}`;
      } catch {
        return null;
      }
    },
  });

  const attachment = useAttachmentFile(serverId, file, image && !missing);
  const preview = useAttachmentPreview(serverId, file);
  const details = [
    format.fileSize(file.size),
    file.source === "generated" ? t("mobile.agent.files.fromAgent") : null,
    file.conversation?.title ?? null,
    missing ? t("mobile.agent.files.missing") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  async function openFile() {
    if (missing) return;
    if (isForkHost && (viewKind === "archive" || isOfficeViewKind(viewKind))) {
      setRenditionBusy(true);
      try {
        await openAttachmentWithRenditions({
          serverId,
          attachment: file,
          isForkHost,
          fileCalls,
          downloadAttachment: actions.downloadAttachment,
          onArchive: setArchiveModal,
        });
        return;
      } catch {
        // Fall through to standard preview/share.
      } finally {
        setRenditionBusy(false);
      }
    }
    if (preview.kind) preview.open();
    else attachment.share();
  }

  function confirmDelete() {
    Alert.alert(
      t(missing ? "mobile.agent.files.removeTitle" : "mobile.agent.files.deleteTitle"),
      missing
        ? t("mobile.agent.files.removeBody", { name: file.name })
        : t("mobile.agent.files.deleteBody", { name: file.name }),
      [
        { text: t("mobile.agent.files.keep"), style: "cancel" },
        {
          text: t(missing ? "common.remove" : "common.delete"),
          style: "destructive",
          onPress: () => {
            setDeleting(true);
            actions
              .deleteStoredFile(file.id, serverId)
              .then(() => {
                void haptics.notification("success");
              })
              .catch((cause: unknown) => {
                void haptics.notification("error");
                const text = currentText();
                showFailureAlert(
                  cause,
                  "agent",
                  text.t("mobile.agent.files.deleteFailed"),
                  text.errorMessage(cause, text.t("mobile.agent.files.deleteFailedBody")),
                );
              })
              .finally(() => {
                setDeleting(false);
                onChanged();
              });
          },
        },
      ],
    );
  }

  const thumbnailUri = image ? attachment.uri : (thumbQuery.data ?? null);
  const busy = attachment.busy || preview.opening || renditionBusy;

  return (
    <>
      <SettingsRow
        disclosure={false}
        disabled={deleting || renditionBusy}
        leading={<AttachmentThumbnail name={file.name} uri={thumbnailUri} />}
        supportingText={busy ? t("mobile.agent.files.downloading") : details}
        trailing={
          canDelete ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(missing ? "mobile.agent.files.removeNamed" : "mobile.agent.files.deleteNamed", {
                name: file.name,
              })}
              accessibilityState={{ disabled: deleting }}
              disabled={deleting}
              hitSlop={8}
              onPress={confirmDelete}
            >
              <Trash2 size={18} color={String(danger)} />
            </Pressable>
          ) : undefined
        }
        onPress={missing ? undefined : () => void openFile()}
      >
        <Typography numberOfLines={1}>{file.name}</Typography>
      </SettingsRow>
      <ArchiveListingModal serverId={serverId} modal={archiveModal} onClose={() => setArchiveModal(null)} />
    </>
  );
}

function ArchiveListingModal({
  serverId,
  modal,
  onClose,
}: {
  serverId: string;
  modal: ArchiveModalState | null;
  onClose: () => void;
}) {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const actions = useMobileWorkspaceActions();
  const [muted, accent] = useThemeColor(["muted", "accent"]);
  const mutedColor = String(muted);
  const accentColor = String(accent);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [sharingArchive, setSharingArchive] = useState(false);

  const fileCalls = useMemo(() => hostFileCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const openEntry = useCallback(
    async (entry: ArchiveListingEntry) => {
      if (!modal || entry.directory || busyPath) return;
      setBusyPath(entry.path);
      try {
        const download = await fileCalls.attachmentRendition(modal.attachmentId, "entry", entry.path);
        await shareDownloadedFile(download);
      } catch (caught: unknown) {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(
          caught,
          "turn",
          text.t("mobile.chat.attachment.openFailed"),
          text.errorMessage(caught, text.t("mobile.chat.tryAgain")),
        );
      } finally {
        setBusyPath(null);
      }
    },
    [busyPath, fileCalls, modal],
  );

  const shareOriginal = useCallback(async () => {
    if (!modal || sharingArchive) return;
    setSharingArchive(true);
    try {
      const download = await actions.downloadAttachment(serverId, modal.attachmentId);
      await shareDownloadedFile(download);
    } catch (caught: unknown) {
      void haptics.notification("error");
      const text = currentText();
      showFailureAlert(
        caught,
        "turn",
        text.t("mobile.chat.attachment.openFailed"),
        text.errorMessage(caught, text.t("mobile.chat.tryAgain")),
      );
    } finally {
      setSharingArchive(false);
    }
  }, [actions, modal, serverId, sharingArchive]);

  return (
    <Modal visible={modal !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-background">
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
          <View className="min-w-0 flex-1 flex-row items-center gap-2 pr-3">
            <FolderArchive size={18} color={accentColor} />
            <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.body}>
              {modal?.name ?? ""}
            </Typography.Paragraph>
          </View>
          <View className="flex-row items-center gap-2">
            <Button size="sm" variant="secondary" isDisabled={sharingArchive} onPress={() => void shareOriginal()}>
              <Share2 size={14} color={mutedColor} />
              <Button.Label>{t("mobile.chat.preview.share")}</Button.Label>
            </Button>
            <Pressable accessibilityRole="button" accessibilityLabel={t("common.close")} hitSlop={10} onPress={onClose}>
              <X size={22} color={mutedColor} />
            </Pressable>
          </View>
        </View>

        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-3 px-4 py-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        >
          {modal && modal.listing.entries.length === 0 ? (
            <Typography.Paragraph className="text-grouped-secondary" style={typeScale.small}>
              {t("backups.cloud.browseEmpty")}
            </Typography.Paragraph>
          ) : (
            <View className="overflow-hidden rounded-grouped bg-grouped" style={{ borderCurve: "continuous" }}>
              {(modal?.listing.entries ?? []).map((entry, index) => {
                const opening = busyPath === entry.path;
                return (
                  <View key={entry.path}>
                    {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
                    <Pressable
                      accessibilityRole={entry.directory ? undefined : "button"}
                      disabled={entry.directory || opening}
                      onPress={() => void openEntry(entry)}
                      className="flex-row items-center gap-3 px-4 py-3"
                      style={({ pressed }) => ({ opacity: entry.directory ? 0.8 : pressed ? 0.6 : 1 })}
                    >
                      {entry.directory ? (
                        <Folder size={16} color={accentColor} />
                      ) : (
                        <FileIcon size={16} color={mutedColor} />
                      )}
                      <View className="min-w-0 flex-1">
                        <Typography.Paragraph numberOfLines={2} style={typeScale.small}>
                          {entry.path}
                        </Typography.Paragraph>
                        {!entry.directory ? (
                          <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                            {opening ? t("mobile.agent.files.downloading") : format.fileSize(entry.size)}
                          </Typography.Paragraph>
                        ) : null}
                      </View>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
          {modal?.listing.truncated ? (
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("mobile.agent.files.truncated")}
            </Typography.Paragraph>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}
