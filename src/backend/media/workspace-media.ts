import { constants, createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readlink, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { isPathInside } from "../path-containment";
import { workspacePathFromInput } from "../workspace-paths";

/**
 * The files of a media tool that the host runs for an agent (Google Flow, MiniMax). Inputs must be the
 * agent's own files and outputs go to its own `media` folder, so an agent cannot use the host to read
 * or write anywhere else: symbolic links are followed and checked, and a file is read through the
 * handle that was checked, so a link swapped in after the check is not followed.
 */

/** A failure that the agent reads, in plain words, with no host path. */
export class WorkspaceMediaError extends Error {}

function clip(text: string, limit: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

export interface WorkspaceFileRule {
  /** The file types that the tool reads, by lower-case extension with the dot. */
  extensions: ReadonlySet<string>;
  maxBytes: number;
  /** What the file is, for the agent's error: “picture”, “video”, “audio file”. */
  noun: string;
  /** The types, as the agent reads them: “JPG, PNG or WEBP”. */
  typesText: string;
}

/** The real path of the file behind an open handle, on Linux; null where the system cannot say. */
async function handlePath(fd: number): Promise<string | null> {
  if (process.platform !== "linux") return null;
  try {
    return await readlink(`/proc/self/fd/${fd}`);
  } catch {
    return null;
  }
}

/**
 * Copies one of the agent's own files into `targetDir` as `targetName` + its extension, and returns the
 * copy's path. Refuses a path outside the agent's workspace, a link that leads out, a folder, a type the
 * tool does not read, and a file that is too big.
 */
export async function copyWorkspaceFile(
  where: { workspacePath: string; agentId: string },
  input: string,
  rule: WorkspaceFileRule,
  targetDir: string,
  targetName: string,
): Promise<string> {
  const shown = clip(input, 80);
  const candidate = workspacePathFromInput(where.workspacePath, where.agentId, input);
  let root: string;
  try {
    root = await realpath(where.workspacePath);
  } catch {
    throw new WorkspaceMediaError("Your workspace could not be read.");
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(candidate, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    throw new WorkspaceMediaError(`The ${rule.noun} “${shown}” was not found in your workspace.`);
  }
  try {
    const real = (await handlePath(handle.fd)) ?? (await realpath(candidate));
    if (!isPathInside(root, real))
      throw new WorkspaceMediaError(
        `The ${rule.noun} “${shown}” is outside your own workspace, so it cannot be used. Copy it into your workspace first.`,
      );
    const extension = extname(real).toLowerCase();
    if (!rule.extensions.has(extension))
      throw new WorkspaceMediaError(`“${shown}” is not a ${rule.noun} this tool reads (use ${rule.typesText}).`);
    const info = await handle.stat();
    if (!info.isFile()) throw new WorkspaceMediaError(`“${shown}” is not a file.`);
    if (info.size > rule.maxBytes)
      throw new WorkspaceMediaError(
        `The ${rule.noun} “${shown}” is over ${Math.round(rule.maxBytes / 1_000_000)} MB. Use a smaller one.`,
      );
    const target = join(targetDir, `${targetName}${extension}`);
    // Read through the checked handle, so a link swapped in after the check is never followed.
    await pipeline(
      createReadStream("", { fd: handle.fd, autoClose: false, start: 0 }),
      createWriteStream(target, { flags: "wx", mode: 0o600 }),
    );
    return target;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * The agent's `media` folder, made when missing. A `media` that is a link, or that leads outside the
 * workspace, is refused: the host must not write where the agent points it.
 */
export async function workspaceMediaFolder(workspacePath: string): Promise<string> {
  const folder = join(workspacePath, "media");
  await mkdir(folder, { recursive: true });
  const info = await lstat(folder);
  const root = await realpath(workspacePath);
  if (!info.isDirectory() || info.isSymbolicLink() || !isPathInside(root, await realpath(folder)))
    throw new WorkspaceMediaError(
      "Your media folder is a link or is not a folder, so Atelier cannot save the files there. Make media a plain folder in your workspace.",
    );
  return folder;
}

/** Copies a finished file into the media folder under a new name. Never replaces a file. */
export async function saveIntoMedia(folder: string, name: string, source: string): Promise<string> {
  const target = join(folder, name);
  await copyFile(source, target, constants.COPYFILE_EXCL);
  return target;
}
