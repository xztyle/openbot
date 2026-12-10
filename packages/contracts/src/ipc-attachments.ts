import { type AttachmentPickerFilter, isDocxMimeType, isXlsxMimeType, playableMediaKind } from "./attachment-files";
import { fileViewKind } from "./file-view-kind";
import { INPUT_LIMITS } from "./input-limits";
import { isBoundedString, isIdentifier, isNullableBoundedString } from "./ipc-bounded-values";
import { guardedDecoder } from "./ipc-decoding";
import { isBoolean, isDynamicRecord, isNumber, isOneOf } from "./runtime-values";

export type AttachmentKind = "image" | "file";
export type AttachmentPreviewKind = "image" | "pdf" | "text" | "none";

export interface AttachmentSummary {
  id: string;
  name: string;
  size: number;
  kind: AttachmentKind;
  mimeType: string;
  previewKind: AttachmentPreviewKind;
  previewUrl: string | null;
}

export function isAttachmentSummary(value: unknown): value is AttachmentSummary {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isBoundedString(value.name, INPUT_LIMITS.attachmentName) &&
    isNumber(value.size) &&
    value.size >= 0 &&
    isOneOf(["image", "file"] as const, value.kind) &&
    isBoundedString(value.mimeType, INPUT_LIMITS.mimeType) &&
    isOneOf(["image", "pdf", "text", "none"] as const, value.previewKind) &&
    (value.previewUrl === null || isBoundedString(value.previewUrl, INPUT_LIMITS.avatarUrl))
  );
}

/**
 * Whether a surface can show the attachment itself, instead of opening it in another application.
 * Audio, video, XLSX, and DOCX keep `previewKind: "none"` on the wire, because the released Team API
 * validators accept only image, pdf, text, and none. Their MIME types carry the local preview kind.
 */
export function canPreviewAttachment(attachment: AttachmentSummary): boolean {
  return (
    attachment.previewKind !== "none" ||
    playableMediaKind(attachment.mimeType) !== null ||
    isXlsxMimeType(attachment.mimeType) ||
    isDocxMimeType(attachment.mimeType) ||
    // Office files and archives show from what the host makes of them (`attachment-renditions-v1`).
    fileViewKind(attachment.name, attachment.mimeType) !== "unknown"
  );
}

export type DraftAttachment = AttachmentSummary;

export interface ChooseAttachmentsInput {
  filter: AttachmentPickerFilter;
}

export interface AttachmentDataInput {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface ImportAttachmentsInput {
  paths: string[];
  data: AttachmentDataInput[];
}

export type AttachmentImportEvent =
  | { type: "started"; requestId: string; serverId: string }
  | { type: "completed"; requestId: string; serverId: string; attachments: DraftAttachment[] }
  | { type: "error"; requestId: string; serverId: string; message: string };

export interface DownloadAttachmentsInput {
  attachments: { id: string; name: string }[];
}

export interface OpenAttachmentInput {
  attachmentId: string;
  action: "open" | "reveal" | "download";
}

/** What the file view does with a shared or workspace file. Absent means `open`. */
export type FileAction = "open" | "reveal" | "download";

export interface OpenSharedFileInput {
  path: string;
  action?: FileAction;
}

export interface OpenWorkspaceFileInput {
  agentId: string;
  path: string;
  action?: FileAction;
}

/** The most entries one folder view shows. The rest are counted by `truncated`. */
export const WORKSPACE_DIRECTORY_LIMIT = 500;

export interface WorkspaceDirectoryEntry {
  name: string;
  /** A path the workspace file and folder requests accept again. */
  path: string;
  kind: "file" | "directory";
  /** Bytes for a file, 0 for a folder. */
  size: number;
  /** Milliseconds since the epoch. */
  modifiedAt: number;
}

export interface WorkspaceDirectory {
  name: string;
  path: string;
  /** The agent's workspace root, as the agent summary names it. */
  root: string;
  /** The folder above, or null at the workspace root. */
  parentPath: string | null;
  entries: WorkspaceDirectoryEntry[];
  truncated: boolean;
}

const WORKSPACE_DIRECTORY_ENTRY_KINDS = ["file", "directory"] as const;

function isWorkspaceDirectoryEntry(value: unknown): value is WorkspaceDirectoryEntry {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, 1_024) &&
    isBoundedString(value.path, INPUT_LIMITS.path) &&
    isOneOf(WORKSPACE_DIRECTORY_ENTRY_KINDS, value.kind) &&
    isNumber(value.size) &&
    isNumber(value.modifiedAt)
  );
}

/** The folder a host or the main process answers, checked where it enters the renderer or the client. */
export function isWorkspaceDirectory(value: unknown): value is WorkspaceDirectory {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, 1_024) &&
    isBoundedString(value.path, INPUT_LIMITS.path) &&
    isBoundedString(value.root, INPUT_LIMITS.path) &&
    isNullableBoundedString(value.parentPath, INPUT_LIMITS.path) &&
    Array.isArray(value.entries) &&
    value.entries.length <= WORKSPACE_DIRECTORY_LIMIT &&
    value.entries.every(isWorkspaceDirectoryEntry) &&
    isBoolean(value.truncated)
  );
}

/** The same check at the preload and the remote host client: the shape has one producer. */
export const decodeWorkspaceDirectory = guardedDecoder(isWorkspaceDirectory, "workspace directory");

/**
 * A path or a file name that a message names, for a person who opens its chip. `agentId` is the agent
 * whose message it is: a relative path or a bare name is looked for in its folders. Null when the
 * message is a person's.
 */
export interface OpenFileReferenceInput {
  agentId: string | null;
  path: string;
}

export interface FileReferenceFolderEntry {
  name: string;
  /** A path that `openFileReference` accepts again. */
  path: string;
  kind: "file" | "directory";
  /** Bytes for a file, 0 for a folder. */
  size: number;
}

/**
 * What a named file or folder is on the host. A file comes as an attachment, so it opens in the viewer
 * of every client through the attachment routes and their renditions. A folder comes as its entries.
 */
export type FileReferenceTarget =
  | { kind: "file"; attachment: AttachmentSummary }
  | { kind: "folder"; name: string; path: string; entries: FileReferenceFolderEntry[]; truncated: boolean };

function isFileReferenceFolderEntry(value: unknown): value is FileReferenceFolderEntry {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, 1_024) &&
    isBoundedString(value.path, INPUT_LIMITS.path) &&
    isOneOf(WORKSPACE_DIRECTORY_ENTRY_KINDS, value.kind) &&
    isNumber(value.size)
  );
}

export function isFileReferenceTarget(value: unknown): value is FileReferenceTarget {
  if (!isDynamicRecord(value)) return false;
  if (value.kind === "file") return isAttachmentSummary(value.attachment);
  return (
    value.kind === "folder" &&
    isBoundedString(value.name, 1_024) &&
    isBoundedString(value.path, INPUT_LIMITS.path) &&
    Array.isArray(value.entries) &&
    value.entries.length <= WORKSPACE_DIRECTORY_LIMIT &&
    value.entries.every(isFileReferenceFolderEntry) &&
    isBoolean(value.truncated)
  );
}

/** The same check at the preload and the remote host client. */
export const decodeFileReferenceTarget = guardedDecoder(isFileReferenceTarget, "file reference");

// Wider than AttachmentPreviewKind on purpose: FilePreview never crosses the Team API, so it can
// gain kinds that the frozen v1-v4 attachment validators would reject. The preload boundary decodes
// against this list, so a new kind must be added here to reach the renderer.
export const FILE_PREVIEW_KINDS = [
  "markdown",
  "text",
  "image",
  "pdf",
  "audio",
  "video",
  "spreadsheet",
  "document",
  /** A ZIP or TAR listing (`ArchiveListing` JSON in `bytes`), made by the host. Renderer only. */
  "archive",
  "none",
] as const;

export type FilePreviewKind = (typeof FILE_PREVIEW_KINDS)[number];

export function isFilePreviewKind(value: unknown): value is FilePreviewKind {
  return isOneOf(FILE_PREVIEW_KINDS, value);
}

export interface FilePreview {
  name: string;
  size: number;
  mimeType: string;
  previewKind: FilePreviewKind;
  bytes: Uint8Array | null;
  /** Temporary HTML page on this client. Never a workspace path or a Team API field. */
  pageUrl?: string;
}

export function isFilePreviewPageUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^openbot-visual:\/\/preview\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value)
  );
}

/**
 * The preview kind a file gets from its name and MIME type. Both sides of the IPC boundary read it:
 * `src/main/file-preview.ts` for a file it reads from disk, and the renderer for an attachment it
 * fetches through `previewUrl`. One function keeps the two from drifting apart.
 */
export function filePreviewKindForFile(name: string, mimeType: string): FilePreviewKind {
  if (/\.(md|markdown)$/iu.test(name)) return "markdown";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType === "application/pdf") return "pdf";
  if (isXlsxMimeType(mimeType)) return "spreadsheet";
  if (isDocxMimeType(mimeType)) return "document";
  const media = playableMediaKind(mimeType);
  if (media) return media;
  // An email is RFC 822 text. The panel shows the headers and the body without a parser.
  if (mimeType.startsWith("text/") || mimeType === "application/json" || mimeType === "message/rfc822") return "text";
  return "none";
}
