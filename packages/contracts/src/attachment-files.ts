export const IMAGE_ATTACHMENT_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif"] as const;

export const MEDIA_ATTACHMENT_EXTENSIONS = [
  "mp3",
  "mov",
  "mp4",
  "m4v",
  "webm",
  "m4a",
  "wav",
  "ogg",
  "oga",
  "opus",
  "aac",
  "flac",
] as const;

export const ARCHIVE_ATTACHMENT_EXTENSIONS = ["zip", "tar", "tgz", "gz"] as const;

export const CONTEXT_ATTACHMENT_EXTENSIONS = [
  "pdf",
  "doc",
  "docx",
  "odt",
  "rtf",
  "xls",
  "xlsx",
  "ods",
  "ppt",
  "pptx",
  "odp",
  "txt",
  "md",
  "markdown",
  "csv",
  "json",
  "jsonl",
  "log",
  "xml",
  "yaml",
  "yml",
  "bash",
  "c",
  "cc",
  "conf",
  "cpp",
  "cs",
  "css",
  "cts",
  "env",
  "eml",
  "fish",
  "go",
  "gradle",
  "h",
  "hpp",
  "htm",
  "html",
  "ini",
  "ipynb",
  "java",
  "js",
  "jsx",
  "kt",
  "kts",
  "lock",
  "mjs",
  "mts",
  "php",
  "properties",
  "ps1",
  "py",
  "rb",
  "rs",
  "scala",
  "sh",
  "sql",
  "svelte",
  "swift",
  "toml",
  "ts",
  "tsx",
  "tex",
  "vue",
  "zsh",
] as const;

/**
 * Text-only formats added after the base list. A host that advertises the `text-attachments`
 * capability accepts them. An older remote host rejects them, so a client offers them only to a host
 * that advertises it. A dotfile such as `.gitignore` has the extension `gitignore`, so the dotfile
 * names are in this list as well. Archives and binary formats stay out.
 */
export const EXTENDED_TEXT_ATTACHMENT_EXTENSIONS = [
  "diff",
  "patch",
  "tsv",
  "har",
  "graphql",
  "gql",
  "proto",
  "tf",
  "tfvars",
  "hcl",
  "lua",
  "svg",
  "r",
  "pl",
  "dart",
  "ex",
  "exs",
  "erl",
  "hs",
  "clj",
  "groovy",
  "zig",
  "jl",
  "scss",
  "sass",
  "less",
  "rst",
  "adoc",
  "org",
  "srt",
  "vtt",
  "ndjson",
  "geojson",
  "jsonc",
  "json5",
  "cfg",
  "cmake",
  "mk",
  "nix",
  "bat",
  "cmd",
  "ics",
  "gitignore",
  "gitattributes",
  "dockerignore",
  "editorconfig",
  "npmrc",
  "nvmrc",
  "prettierrc",
  "eslintrc",
  "babelrc",
  "bashrc",
  "zshrc",
] as const;

export const ATTACHMENT_FILE_EXTENSIONS = [
  ...IMAGE_ATTACHMENT_EXTENSIONS,
  ...MEDIA_ATTACHMENT_EXTENSIONS,
  ...ARCHIVE_ATTACHMENT_EXTENSIONS,
  ...CONTEXT_ATTACHMENT_EXTENSIONS,
  ...EXTENDED_TEXT_ATTACHMENT_EXTENSIONS,
] as const;

/**
 * The attachment types that the desktop app opens with the default app of the operating system:
 * images, audio, video, documents and plain text. The operating system can run other types when
 * it opens them, for example a script on Windows, or a page in a browser. The old Office formats
 * (doc, xls, ppt) can hold macros. The desktop app shows those files in the file manager and does
 * not open them. The file name can come from another member or from a remote host, so it is not
 * trusted.
 */
export const OPENABLE_ATTACHMENT_EXTENSIONS = [
  ...IMAGE_ATTACHMENT_EXTENSIONS,
  ...MEDIA_ATTACHMENT_EXTENSIONS,
  "pdf",
  "docx",
  "odt",
  "rtf",
  "xlsx",
  "ods",
  "pptx",
  "odp",
  "eml",
  "txt",
  "md",
  "markdown",
  "csv",
  "log",
] as const;

/**
 * What a host accepts beyond the base list. An older remote host rejects EML, MP3, MOV, ZIP, and the
 * extended text formats.
 */
export interface AttachmentSupport {
  eml: boolean;
  media: boolean;
  zip: boolean;
  /** Fork only: plain-text and code files. Absent means no. */
  text?: boolean;
}

function isExtendedTextExtension(extension: string | null): boolean {
  return EXTENDED_TEXT_ATTACHMENT_EXTENSIONS.some((text) => text === extension);
}

export type AttachmentPickerFilter = "all" | "images" | "files";

const IMAGE_ATTACHMENT_EXTENSION_SET = new Set<string>(IMAGE_ATTACHMENT_EXTENSIONS);
const IMAGE_ATTACHMENT_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"] as const;
const IPHONE_PHOTO_EXTENSIONS = ["heic", "heif"] as const;
const IPHONE_PHOTO_MIME_TYPES = ["image/heic", "image/heif"] as const;

export function supportedAttachmentExtensions(support: AttachmentSupport): string[] {
  return ATTACHMENT_FILE_EXTENSIONS.filter(
    (extension) =>
      (support.eml || extension !== "eml") &&
      (support.media || !MEDIA_ATTACHMENT_EXTENSIONS.some((media) => media === extension)) &&
      (support.zip || !ARCHIVE_ATTACHMENT_EXTENSIONS.some((archive) => archive === extension)) &&
      (support.text || !isExtendedTextExtension(extension)),
  );
}

/** Extensions offered by the image-only, non-image file, or all-attachment chooser for one host. */
export function supportedAttachmentExtensionsForFilter(
  support: AttachmentSupport,
  filter: AttachmentPickerFilter,
): string[] {
  if (filter === "images") return [...IMAGE_ATTACHMENT_EXTENSIONS];
  const supported = supportedAttachmentExtensions(support);
  if (filter === "files") return supported.filter((extension) => !IMAGE_ATTACHMENT_EXTENSION_SET.has(extension));
  return supported;
}

/** HTML `<input type="file" accept>` value matching the chosen attachment filter. */
export function attachmentAcceptForFilter(
  support: AttachmentSupport,
  filter: AttachmentPickerFilter,
  options: { includeIphonePhotos?: boolean } = {},
): string {
  if (filter === "images") {
    const mimeTypes = options.includeIphonePhotos
      ? [...IMAGE_ATTACHMENT_MIME_TYPES, ...IPHONE_PHOTO_MIME_TYPES]
      : [...IMAGE_ATTACHMENT_MIME_TYPES];
    const extensions = options.includeIphonePhotos
      ? [...IMAGE_ATTACHMENT_EXTENSIONS, ...IPHONE_PHOTO_EXTENSIONS]
      : [...IMAGE_ATTACHMENT_EXTENSIONS];
    return [...mimeTypes, ...extensions.map((extension) => `.${extension}`)].join(",");
  }
  return supportedAttachmentExtensionsForFilter(support, filter)
    .map((extension) => `.${extension}`)
    .join(",");
}

/** Whether the name needs a host that advertises the `text-attachments` capability. */
export function isExtendedTextAttachmentName(name: string): boolean {
  return isExtendedTextExtension(attachmentFileExtension(name));
}

export const ATTACHMENT_FILE_ACCEPT = ATTACHMENT_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(",");
export const SUPPORTED_ATTACHMENT_DESCRIPTION =
  "images, audio (MP3, M4A, WAV, OGG), video (MP4, MOV, WebM), ZIP and TAR archives, PDF, Office documents, EML, text, Markdown, data, or source files";

export const XLSX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const SUPPORTED_EXTENSIONS = new Set<string>(ATTACHMENT_FILE_EXTENSIONS);
const EXTENSIONLESS_TEXT_FILES = new Set(["dockerfile", "makefile", "procfile"]);

export function attachmentFileExtension(name: string): string | null {
  const basename = name.split(/[\\/]/u).at(-1)?.trim().toLowerCase() ?? "";
  const dot = basename.lastIndexOf(".");
  return dot >= 0 && dot < basename.length - 1 ? basename.slice(dot + 1) : null;
}

export function isSupportedAttachmentName(name: string): boolean {
  const basename = name.split(/[\\/]/u).at(-1)?.trim().toLowerCase() ?? "";
  const extension = attachmentFileExtension(basename);
  return EXTENSIONLESS_TEXT_FILES.has(basename) || (extension !== null && SUPPORTED_EXTENSIONS.has(extension));
}

const OPENABLE_EXTENSIONS = new Set<string>(OPENABLE_ATTACHMENT_EXTENSIONS);

/** Whether the desktop app can open this file with the default app. See `OPENABLE_ATTACHMENT_EXTENSIONS`. */
export function isOpenableAttachmentName(name: string): boolean {
  const extension = attachmentFileExtension(name);
  return extension !== null && OPENABLE_EXTENSIONS.has(extension);
}

/**
 * The name check for a surface that picks files for one host, such as mobile. It accepts the same
 * files as the desktop picker filter that `supportedAttachmentExtensions` builds for that host.
 */
export function isSupportedAttachmentNameFor(name: string, support: AttachmentSupport): boolean {
  if (!isSupportedAttachmentName(name)) return false;
  const extension = attachmentFileExtension(name);
  if (extension === "eml") return support.eml;
  if (MEDIA_ATTACHMENT_EXTENSIONS.some((media) => media === extension)) return support.media;
  if (ARCHIVE_ATTACHMENT_EXTENSIONS.some((archive) => archive === extension)) return support.zip;
  if (isExtendedTextExtension(extension)) return support.text === true;
  return true;
}

/**
 * The one rejection message for an unsupported attachment. Both import paths throw it: the renderer
 * drop and file-picker handlers in `src/main/ipc/attachment-handlers.ts`, and the draft and transfer
 * operations in `src/backend/attachment-files.ts`. A user must not read two different sentences for
 * the same refused file.
 */
export function assertSupportedAttachmentName(name: string): void {
  if (isSupportedAttachmentName(name)) return;
  throw new Error(
    `${name} is not supported. Attach ${SUPPORTED_ATTACHMENT_DESCRIPTION}. For other audio or video formats, export as MP3 or MP4, or attach a text transcript.`,
  );
}

export function attachmentMimeTypeForName(name: string) {
  switch (attachmentFileExtension(name)) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "mp3":
      return "audio/mpeg";
    case "mov":
      return "video/quicktime";
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "m4a":
      return "audio/mp4";
    case "aac":
      return "audio/aac";
    case "wav":
      return "audio/wav";
    case "ogg":
    case "oga":
      return "audio/ogg";
    case "opus":
      return "audio/opus";
    case "flac":
      return "audio/flac";
    case "zip":
      return "application/zip";
    case "tar":
      return "application/x-tar";
    case "tgz":
    case "gz":
      return "application/gzip";
    case "pdf":
      return "application/pdf";
    // An SVG attachment is text, not a raster image: an attachment with an `image/*` type becomes
    // `kind: "image"` and reaches the provider as a raster image block. `attachmentMetadata` in
    // `src/backend/attachment-files.ts` therefore stores an SVG attachment as `text/plain`. The file
    // preview panel previews any workspace file, so this function still returns the image type.
    case "svg":
      return "image/svg+xml";
    case "eml":
      return "message/rfc822";
    case "doc":
      return "application/msword";
    case "docx":
      return DOCX_MIME_TYPE;
    case "odt":
      return "application/vnd.oasis.opendocument.text";
    case "rtf":
      return "application/rtf";
    case "xls":
      return "application/vnd.ms-excel";
    case "xlsx":
      return XLSX_MIME_TYPE;
    case "ods":
      return "application/vnd.oasis.opendocument.spreadsheet";
    case "ppt":
      return "application/vnd.ms-powerpoint";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "odp":
      return "application/vnd.oasis.opendocument.presentation";
    case "md":
    case "markdown":
      return "text/markdown";
    case "json":
    case "jsonl":
    case "ipynb":
      return "application/json";
    default:
      return isSupportedAttachmentName(name) ? "text/plain" : "application/octet-stream";
  }
}

/**
 * The media kinds a browser can play. Attachments keep `previewKind: "none"` on the wire, because
 * the released Team API v1-v4 validators accept only image, pdf, text, and none. The renderer reads
 * the MIME type instead, which is already a free string in those protocols.
 */
export function playableMediaKind(mimeType: string): "audio" | "video" | null {
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return null;
}

export function isXlsxMimeType(mimeType: string): boolean {
  return mimeType === XLSX_MIME_TYPE;
}

export function isDocxMimeType(mimeType: string): boolean {
  return mimeType === DOCX_MIME_TYPE;
}
