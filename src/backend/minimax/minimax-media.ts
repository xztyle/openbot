import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import { isPathInside } from "../path-containment";
import { workspacePathFromInput } from "../workspace-paths";
import { minimaxApiHost } from "./minimax-text";

/**
 * Image, video and speech generation with the owner's MiniMax M Plan, as Atelier tools that the host
 * runs. The tools are Atelier's own, not the MiniMax MCP server, because:
 *
 * - the key stays in the host: an MCP server would run in the agent's jail with the key in its
 *   environment, where the agent's commands can read it;
 * - each generation costs money, so the host decides before the call leaves (`media/paid-media-approval.ts`);
 * - the files go straight into the agent's workspace and onto the answer with their previews;
 * - the MCP server's tools name the older models (image-01, Hailuo-02), and the plan's models are on
 *   the newer endpoints (MiniMax recommends its CLI over the MCP server for the plan).
 *
 * Endpoints and models, read 2026-11-30 from platform.minimax.io and the official CLI (mmx-cli 1.0.29):
 * - image: `POST /v1/images/generations`, `MiniMax-H3-Image`, 1 to 10 images, `area` 1K, 2K or 4K;
 * - video: `POST /v2/video_generation` with `MiniMax-H3`, then `GET /v2/query/video_generation/<id>`
 *   until `succeeded`, and a download of `content.url` (768P or 2K, 4 to 15 seconds);
 * - speech: `POST /v1/t2a_v2` with `speech-2.8-hd` or `speech-2.8-turbo`, audio as hex; voices from
 *   `POST /v1/get_voice`;
 * - image with pictures: `POST /v1/images/edits` (1 to 16 reference images as data URIs);
 * - video with pictures: the same `/v2/video_generation`, with `image_url` items in `content` (a first
 *   frame, a last frame, or up to 9 reference images; frames and references cannot be mixed);
 * - usage: `GET /v1/token_plan/remains` (the endpoint behind `mmx quota` and the plan FAQ).
 * The M Plan page lists one video model for Explore (H3): Lite, 480P and the other H3 variants are
 * pay-as-you-go or third-party models, so they are not offered. The owner's Explore tier has no Highspeed
 * models, so none is used. Music is not in the M Plan, so there is no music tool; voice design and voice
 * cloning are billed per voice and the plan page does not list them, so there is no tool for them.
 * The H3 video endpoint has no prompt-optimizer switch (only the Max models have one) and no camera
 * field: camera moves are written into the prompt, like `[pan]`, `[zoom]` and `[static]`.
 * The H3 image endpoint has no seed.
 * Pictures come from files in the agent's own workspace, which the host reads: the agent never holds
 * the key and never sends bytes.
 */

export const MEDIA_KINDS = ["image", "video", "speech"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_TOOL_KIND: Readonly<Record<string, MediaKind>> = {
  generate_image: "image",
  generate_video: "video",
  generate_speech: "speech",
};

/** The read-only tools: they cost nothing, so they never ask the owner. */
export const MINIMAX_INFO_TOOLS: ReadonlySet<string> = new Set(["list_voices", "minimax_quota"]);

export function isMediaTool(tool: string): boolean {
  return tool in MEDIA_TOOL_KIND || MINIMAX_INFO_TOOLS.has(tool);
}

const IMAGE_MODEL = "MiniMax-H3-Image";
const VIDEO_MODEL = "MiniMax-H3";
const SPEECH_MODELS = ["speech-2.8-hd", "speech-2.8-turbo"] as const;
const SPEECH_DEFAULT_MODEL = "speech-2.8-hd";
const DEFAULT_VOICE = "English_expressive_narrator";

const purpose = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe(
    "One plain line in the owner's language: what you will make and why, such as “3 pictures for the summer ad”. The owner reads it on the approval card.",
  );
const ownerAsked = z
  .boolean()
  .describe(
    "true only when the owner's own message in this conversation asked you to make this image, video or audio. Atelier checks it; when it does not hold, the owner gets an approval card.",
  );
const batch = z
  .number()
  .int()
  .min(1)
  .max(20)
  .optional()
  .describe(
    "How many generations of this kind the one approval covers, this call included (images count one by one, a video or an audio is one). Ask once for a set, such as 3 images, instead of once per file. Default: this call only.",
  );
const picturePath = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .describe("A picture file in your own workspace (JPG, PNG, WEBP, HEIC), such as media/logo.png.");

/** A shape the image model takes: X:Y with both from 1 to 300 and the ratio between 1:3 and 3:1. */
function isImageRatio(value: string): boolean {
  const match = /^(\d{1,3}):(\d{1,3})$/u.exec(value);
  if (!match) return false;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width >= 1 && height >= 1 && width * 3 >= height && height * 3 >= width;
}

export const generateImageToolSchema = z.strictObject({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .describe(
      "What the image shows, in detail. With referenceImages, say what to do with them: “the person of image 1 in the scene of image 2”.",
    ),
  count: z.number().int().min(1).max(10).optional().describe("How many images, 1-10. Default 1."),
  aspectRatio: z
    .string()
    .refine(isImageRatio, "Use a shape like 16:9, 9:16, 1:1, 4:3 or 21:9 (between 1:3 and 3:1).")
    .optional()
    .describe("The shape, such as 16:9. Default: the model chooses (1:1 when promptOptimizer is false)."),
  size: z.enum(["1K", "2K", "4K"]).optional().describe("The size. Default 2K. 1K is the cheapest, for drafts."),
  referenceImages: z
    .array(picturePath)
    .min(1)
    .max(16)
    .optional()
    .describe(
      "1-16 pictures from your workspace to base the new image on: a subject, a style, a product or a scene to edit. Atelier reads them; you never send bytes.",
    ),
  promptOptimizer: z
    .boolean()
    .optional()
    .describe("Let MiniMax rewrite the prompt to be richer. Default true; false keeps your words exactly."),
  purpose,
  ownerAsked,
  batch,
});

export const generateVideoToolSchema = z
  .strictObject({
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(7_000)
      .describe(
        "What happens in the video, shot by shot. Camera moves can follow the shot they belong to, such as [pan], [zoom] or [static].",
      ),
    durationSeconds: z.number().int().min(4).max(15).optional().describe("4-15 seconds. Default 6."),
    resolution: z
      .enum(["768P", "2K"])
      .optional()
      .describe("Default 768P. 2K costs about 60% more; use it only for a final cut."),
    aspectRatio: z
      .enum(["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"])
      .optional()
      .describe("Default 16:9. With firstFrameImage or lastFrameImage the picture sets the shape and this is ignored."),
    withAudio: z.boolean().optional().describe("Sound in the video. Default true."),
    firstFrameImage: picturePath
      .optional()
      .describe("A picture from your workspace that is the first frame: the video starts from it."),
    lastFrameImage: picturePath
      .optional()
      .describe(
        "A picture from your workspace that is the last frame: the video ends on it. Can go with firstFrameImage.",
      ),
    referenceImages: z
      .array(picturePath)
      .min(1)
      .max(9)
      .optional()
      .describe(
        "1-9 pictures from your workspace of a character, a product or a place that must look the same in the video (subject reference). Say in the prompt which is which: “the woman of image 1”. Cannot go with firstFrameImage or lastFrameImage.",
      ),
    camera: z
      .string()
      .trim()
      .max(300)
      .optional()
      .describe("Camera instructions added to the prompt, such as “[zoom] slow push in, then [static]”."),
    purpose,
    ownerAsked,
    batch,
  })
  .refine((input) => !(input.referenceImages && (input.firstFrameImage || input.lastFrameImage)), {
    message: "Use either referenceImages or firstFrameImage/lastFrameImage, not both.",
    path: ["referenceImages"],
  });

const SPEECH_LANGUAGES = [
  "auto",
  "Chinese",
  "Chinese,Yue",
  "English",
  "Arabic",
  "Russian",
  "Spanish",
  "French",
  "Portuguese",
  "German",
  "Turkish",
  "Dutch",
  "Ukrainian",
  "Vietnamese",
  "Indonesian",
  "Japanese",
  "Italian",
  "Korean",
  "Thai",
  "Polish",
  "Romanian",
  "Greek",
  "Czech",
  "Finnish",
  "Hindi",
  "Bulgarian",
  "Danish",
  "Hebrew",
  "Malay",
  "Persian",
  "Slovak",
  "Swedish",
  "Croatian",
  "Filipino",
  "Hungarian",
  "Norwegian",
  "Slovenian",
  "Catalan",
  "Nynorsk",
  "Tamil",
  "Afrikaans",
] as const;

/** The longest text that one request takes (the API's limit is 10 000). Longer text is cut at sentences. */
const SPEECH_CHUNK = 9_000;
/** The longest text of one call. */
const SPEECH_MAX_TEXT = 100_000;

export const generateSpeechToolSchema = z
  .strictObject({
    text: z
      .string()
      .trim()
      .min(1)
      .max(SPEECH_MAX_TEXT)
      .describe(
        "The words to say. A new line is a pause; <#1.5#> is a 1.5 second pause. Over 9,000 characters it is read in parts and joined (mp3 only).",
      ),
    voiceId: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.identifier)
      .optional()
      .describe(`A voice id from list_voices. Default ${DEFAULT_VOICE}.`),
    model: z
      .enum(SPEECH_MODELS)
      .optional()
      .describe("speech-2.8-hd is the best quality (default); speech-2.8-turbo is 40% cheaper, for drafts."),
    speed: z.number().min(0.5).max(2).optional().describe("0.5-2. Default 1."),
    pitch: z.number().int().min(-12).max(12).optional().describe("-12 to 12. Default 0."),
    volume: z.number().gt(0).max(10).optional().describe("Above 0 up to 10. Default 1."),
    emotion: z
      .enum(["happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm", "fluent", "whisper"])
      .optional()
      .describe("Default: the model picks the natural one from the text. Set it only when it is needed."),
    languageBoost: z
      .enum(SPEECH_LANGUAGES)
      .optional()
      .describe("The language of the text, for a better accent. Default auto."),
    format: z.enum(["mp3", "wav", "flac"]).optional().describe("The audio file type. Default mp3."),
    purpose,
    ownerAsked,
    batch,
  })
  .refine((input) => input.text.length <= SPEECH_CHUNK || (input.format ?? "mp3") === "mp3", {
    message: "Text over 9,000 characters needs the mp3 format.",
    path: ["format"],
  });

export const listVoicesToolSchema = z.strictObject({
  voiceType: z
    .enum(["system", "voice_cloning", "voice_generation", "all"])
    .optional()
    .describe("Which voices. Default system (MiniMax's own voices)."),
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe("Words to look for in the voice's id, name or description, such as “spanish female”."),
});

export const minimaxQuotaToolSchema = z.strictObject({});

export const MINIMAX_MEDIA_TOOL_DEFINITIONS: readonly { name: string; description: string; shape: z.ZodRawShape }[] = [
  {
    name: "generate_image",
    description:
      "Make images with MiniMax (the owner's MiniMax plan), from a text description and optionally pictures from your workspace as a reference (subject, style or an edit). Each image costs money: when the owner did not ask for it in their own message, the owner approves it first on a card, so describe the whole set in purpose and batch. The images are saved in your workspace (media folder) and attached to your answer. Use size 1K for drafts.",
    shape: generateImageToolSchema.shape,
  },
  {
    name: "generate_video",
    description:
      "Make a video clip with MiniMax (the owner's MiniMax plan) from text, from a first and/or last frame picture, or from reference pictures of a character or product. It costs money and takes minutes: when the owner did not ask for it in their own message, the owner approves it first on a card. The video is saved in your workspace (media folder) and attached to your answer. Prefer 768P and a short duration for drafts. Check minimax_quota before a big job.",
    shape: generateVideoToolSchema.shape,
  },
  {
    name: "generate_speech",
    description:
      "Turn text into a spoken audio file with MiniMax (the owner's MiniMax plan), with the voice, speed, pitch, volume, emotion and language you choose (see list_voices). It costs money: when the owner did not ask for it in their own message, the owner approves it first on a card. The audio is saved in your workspace (media folder) and attached to your answer.",
    shape: generateSpeechToolSchema.shape,
  },
  {
    name: "list_voices",
    description:
      "List the voices that generate_speech can use (voice id, name, description), optionally filtered by words. Free; asks nobody.",
    shape: listVoicesToolSchema.shape,
  },
  {
    name: "minimax_quota",
    description:
      "Show how much of the owner's MiniMax plan is left this week (and in the 5-hour window for text and speech), per model, with when it resets. Free and read-only. Check it before a big video or image job; if little is left, tell the owner instead of spending.",
    shape: minimaxQuotaToolSchema.shape,
  },
];

/** One generation as the approval sees it: what it makes, how many and roughly what it costs. */
export interface MediaRequest {
  kind: MediaKind;
  /** Images in this call; 1 for a video or an audio. */
  count: number;
  /** What the one approval covers, this call included. */
  batch: number;
  purpose: string;
  ownerAsked: boolean;
  /** The estimated cost of this call in US dollars. */
  costUsd: number;
  /** For the technical details of the card: the model and the start of the prompt. */
  detail: string;
  run: MediaRun;
}

type MediaRun =
  | { kind: "image"; input: z.infer<typeof generateImageToolSchema> }
  | { kind: "video"; input: z.infer<typeof generateVideoToolSchema> }
  | { kind: "speech"; input: z.infer<typeof generateSpeechToolSchema> };

// Pay-as-you-go list prices, read 2026-11-30 (platform.minimax.io/docs/pricing/overview). On the M Plan
// a generation uses the plan's weekly quota first, then purchased Credits.
const IMAGE_USD: Record<"1K" | "2K" | "4K", number> = { "1K": 0.022, "2K": 0.024, "4K": 0.069 };
/** An input picture of an image edit: the model reads it as tokens ($1.50 per million). */
const IMAGE_REFERENCE_USD = 0.004;
const VIDEO_USD_PER_SECOND: Record<"768P" | "2K", number> = { "768P": 0.08, "2K": 0.13 };
/** The first 5 input pictures of a video are free; each one after costs this. */
const VIDEO_FREE_PICTURES = 5;
const VIDEO_PICTURE_USD = 0.04;
const SPEECH_USD_PER_CHARACTER: Record<(typeof SPEECH_MODELS)[number], number> = {
  "speech-2.8-hd": 100 / 1_000_000,
  "speech-2.8-turbo": 60 / 1_000_000,
};

/**
 * The weekly allowance of the Explore tier in US dollars at list price. The plan takes each generation
 * from its weekly quota "at the corresponding endpoint price" (M Plan FAQ). The figure is read from the
 * owner's own use: one 15 s 768P video (US$1.20) took 7% of the week. It is an estimate for the card.
 */
const WEEKLY_PLAN_USD = 17;

/** The share of the weekly plan that this much money is, in percent, unrounded (for the budgets). */
export function weeklyPlanPercent(usd: number): number {
  return Math.min(100, (usd / WEEKLY_PLAN_USD) * 100);
}

/** The share of the weekly plan that this much money is, in whole percent. 0 when it is under 1%. */
export function weeklyPlanSharePercent(usd: number): number {
  const percent = Math.round((usd / WEEKLY_PLAN_USD) * 100);
  return percent >= 1 ? Math.min(percent, 100) : 0;
}

function clip(text: string, limit: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** The call as the approval and the run see it. Throws the schema's error for wrong arguments. */
export function parseMediaRequest(tool: string, args: unknown): MediaRequest {
  const kind = MEDIA_TOOL_KIND[tool];
  if (kind === "image") {
    const input = generateImageToolSchema.parse(args ?? {});
    const count = input.count ?? 1;
    const size = input.size ?? "2K";
    const references = input.referenceImages?.length ?? 0;
    return {
      kind,
      count,
      batch: Math.max(input.batch ?? count, count),
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      costUsd: (IMAGE_USD[size] + IMAGE_REFERENCE_USD * references) * count,
      detail: `${IMAGE_MODEL} · ${count} × ${size}${input.aspectRatio ? ` · ${input.aspectRatio}` : ""}${references ? ` · ${references} reference pictures` : ""} · ${clip(input.prompt, 300)}`,
      run: { kind, input },
    };
  }
  if (kind === "video") {
    const input = generateVideoToolSchema.parse(args ?? {});
    const seconds = input.durationSeconds ?? 6;
    const resolution = input.resolution ?? "768P";
    const pictures =
      (input.referenceImages?.length ?? 0) + (input.firstFrameImage ? 1 : 0) + (input.lastFrameImage ? 1 : 0);
    return {
      kind,
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      costUsd:
        VIDEO_USD_PER_SECOND[resolution] * seconds + Math.max(0, pictures - VIDEO_FREE_PICTURES) * VIDEO_PICTURE_USD,
      detail: `${VIDEO_MODEL} · ${seconds} s · ${resolution}${pictures ? ` · ${pictures} pictures` : ""} · ${clip(input.prompt, 300)}`,
      run: { kind, input },
    };
  }
  if (kind === "speech") {
    const input = generateSpeechToolSchema.parse(args ?? {});
    const model = input.model ?? SPEECH_DEFAULT_MODEL;
    return {
      kind,
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      costUsd: SPEECH_USD_PER_CHARACTER[model] * input.text.length,
      detail: `${model} · ${input.text.length} characters · ${clip(input.text, 200)}`,
      run: { kind, input },
    };
  }
  throw new Error(`openbot.${tool} is not a MiniMax media tool.`);
}

/** A failure that the agent reads, in plain words, with no key and no address. */
export class MiniMaxMediaError extends Error {
  readonly transient: boolean;
  readonly aborted: boolean;

  constructor(message: string, options?: { transient?: boolean; aborted?: boolean }) {
    super(message);
    this.transient = options?.transient ?? false;
    this.aborted = options?.aborted ?? false;
  }
}

interface MediaApi {
  key: string;
  /** Where the files go: the agent's workspace media folder. */
  folder: string;
  /** The agent's own workspace and id: the only place that reference pictures can come from. */
  workspacePath: string;
  agentId: string;
  signal?: AbortSignal;
  /** Video polling: the wait between status reads, and the longest wait. Tests make them short. */
  pollMs?: number;
  timeoutMs?: number;
}

const PICTURE_FORMATS: Readonly<Record<string, string>> = {
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".png": "png",
  ".webp": "webp",
  ".heic": "heic",
  ".heif": "heif",
};
/** A picture of a video may be 30 MB; all pictures of one request together stay under what a 64 MB body holds as base64. */
const PICTURE_MAX_BYTES = 30_000_000;
const PICTURES_MAX_TOTAL_BYTES = 44_000_000;

interface ResolvedPicture {
  path: string;
  format: string;
  size: number;
}

/**
 * One reference picture: a file inside the agent's own workspace (symbolic links resolved, so a link
 * cannot lead out), of a type that MiniMax reads, and not too big. A failure says what to fix, in words
 * for the agent.
 */
async function resolvePicture(
  api: Pick<MediaApi, "workspacePath" | "agentId">,
  input: string,
): Promise<ResolvedPicture> {
  const candidate = workspacePathFromInput(api.workspacePath, api.agentId, input);
  let real: string;
  let root: string;
  try {
    root = await realpath(api.workspacePath);
    real = await realpath(candidate);
  } catch {
    throw new MiniMaxMediaError(`The picture “${clip(input, 80)}” was not found in your workspace.`);
  }
  if (!isPathInside(root, real))
    throw new MiniMaxMediaError(
      `The picture “${clip(input, 80)}” is outside your own workspace, so it cannot be used. Copy it into your workspace first.`,
    );
  const format = PICTURE_FORMATS[extname(real).toLowerCase()];
  if (!format)
    throw new MiniMaxMediaError(
      `“${clip(input, 80)}” is not a picture type MiniMax reads (use JPG, PNG, WEBP or HEIC).`,
    );
  const info = await stat(real);
  if (!info.isFile()) throw new MiniMaxMediaError(`“${clip(input, 80)}” is not a file.`);
  if (info.size > PICTURE_MAX_BYTES)
    throw new MiniMaxMediaError(`The picture “${clip(input, 80)}” is over 30 MB. Use a smaller one.`);
  return { path: real, format, size: info.size };
}

/** The picture paths a request names, in order, by role. */
function requestPictures(
  request: MediaRequest,
): { role: "first_frame" | "last_frame" | "reference_image"; path: string }[] {
  const run = request.run;
  if (run.kind === "image") return (run.input.referenceImages ?? []).map((path) => ({ role: "reference_image", path }));
  if (run.kind !== "video") return [];
  return [
    ...(run.input.firstFrameImage ? [{ role: "first_frame" as const, path: run.input.firstFrameImage }] : []),
    ...(run.input.lastFrameImage ? [{ role: "last_frame" as const, path: run.input.lastFrameImage }] : []),
    ...(run.input.referenceImages ?? []).map((path) => ({ role: "reference_image" as const, path })),
  ];
}

/**
 * Checks the reference pictures of a request before the owner is asked: every one is a real picture
 * inside the agent's workspace. Throws a MiniMaxMediaError that the agent reads.
 */
export async function checkMediaPictures(
  request: MediaRequest,
  where: Pick<MediaApi, "workspacePath" | "agentId">,
): Promise<void> {
  let total = 0;
  for (const picture of requestPictures(request)) total += (await resolvePicture(where, picture.path)).size;
  if (total > PICTURES_MAX_TOTAL_BYTES)
    throw new MiniMaxMediaError("The pictures together are over 44 MB. Use fewer or smaller pictures.");
}

/** The pictures as data addresses, read by the host. */
async function readPictures(request: MediaRequest, api: MediaApi) {
  const out: { role: "first_frame" | "last_frame" | "reference_image"; url: string }[] = [];
  for (const picture of requestPictures(request)) {
    const resolved = await resolvePicture(api, picture.path);
    const bytes = await readFile(resolved.path);
    out.push({ role: picture.role, url: `data:image/${resolved.format};base64,${bytes.toString("base64")}` });
  }
  return out;
}

const DEFAULT_JSON_TIMEOUT_MS = 180_000;
const POLL_REQUEST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;

function combinedSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal;
  timeout: AbortSignal;
} {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
  return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, timeout };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function callJson(
  url: string,
  api: MediaApi,
  init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number },
) {
  if (api.signal?.aborted) throw new MiniMaxMediaError("The MiniMax request was stopped.", { aborted: true });
  const { signal, timeout } = combinedSignal(api.signal, init.timeoutMs ?? DEFAULT_JSON_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: init.method,
      headers: { authorization: `Bearer ${api.key}`, "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal,
    });
    text = await response.text();
  } catch {
    if (api.signal?.aborted) throw new MiniMaxMediaError("The MiniMax request was stopped.", { aborted: true });
    if (timeout.aborted)
      throw new MiniMaxMediaError("MiniMax took too long to respond. Try again later.", { transient: true });
    throw new MiniMaxMediaError("MiniMax could not be reached. Try again later.", { transient: true });
  }
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const record = isDynamicRecord(json) ? json : {};
  const base = isDynamicRecord(record.base_resp) ? record.base_resp : null;
  const error = isDynamicRecord(record.error) ? record.error : null;
  const message =
    (error && isString(error.message) ? error.message : null) ??
    (base && typeof base.status_code === "number" && base.status_code !== 0 && isString(base.status_msg)
      ? base.status_msg
      : null);
  if (!response.ok || message) {
    const transient = response.status >= 500 || response.status === 408;
    throw new MiniMaxMediaError(
      response.status === 401 || response.status === 403
        ? "MiniMax refused the key. The owner must check the MINIMAX_API_KEY in Keys and passwords."
        : response.status === 429 || /usage limit|\(2056\)|\(2067\)|\(1008\)|\(2053\)/iu.test(message ?? "")
          ? "The MiniMax plan has no room left for this now (its weekly or 5-hour limit, or the credits). Tell the owner; do not retry."
          : /\(2068\)/u.test(message ?? "")
            ? "The owner's MiniMax plan does not include this model. Do not retry it; use the default settings."
            : `MiniMax did not make it: ${clip(message ?? `HTTP ${response.status}`, 200)}`,
      { transient },
    );
  }
  return record;
}

async function download(url: string, api: MediaApi): Promise<Buffer> {
  if (api.signal?.aborted) throw new MiniMaxMediaError("The download from MiniMax was stopped.", { aborted: true });
  const { signal, timeout } = combinedSignal(api.signal, DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal });
    if (!response.ok)
      throw new MiniMaxMediaError("The generated file could not be downloaded from MiniMax.", {
        transient: response.status >= 500 || response.status === 408,
      });
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof MiniMaxMediaError) throw error;
    if (api.signal?.aborted) throw new MiniMaxMediaError("The download from MiniMax was stopped.", { aborted: true });
    if (timeout.aborted)
      throw new MiniMaxMediaError("Downloading the generated file from MiniMax timed out.", { transient: true });
    throw new MiniMaxMediaError("The generated file could not be downloaded from MiniMax.", { transient: true });
  }
}

function stamp(): string {
  return new Date().toISOString().slice(0, 19).replace(/[T:]/gu, "-");
}

function slug(text: string): string {
  return (
    text
      .normalize("NFD")
      .replace(/[̀-ͯ]/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 40) || "media"
  );
}

async function save(api: MediaApi, name: string, data: Buffer): Promise<string> {
  await mkdir(api.folder, { recursive: true });
  const path = join(api.folder, name);
  await writeFile(path, data, { flag: "wx" });
  return path;
}

/** Text in parts of at most `limit` characters, cut at line ends, then sentence ends, then anywhere. */
function splitSpeechText(text: string, limit: number): string[] {
  const parts: string[] = [];
  let current = "";
  const push = (piece: string, joiner: string) => {
    if (current && current.length + joiner.length + piece.length > limit) {
      parts.push(current);
      current = "";
    }
    current = current ? `${current}${joiner}${piece}` : piece;
  };
  for (const line of text.split("\n")) {
    if (line.length <= limit) {
      push(line, "\n");
      continue;
    }
    for (const sentence of line.split(/(?<=[.!?。！？])\s+/u)) {
      for (let at = 0; at < sentence.length; at += limit) push(sentence.slice(at, at + limit), " ");
    }
  }
  if (current) parts.push(current);
  return parts.filter((part) => part.trim().length > 0);
}

const IMAGE_AREA_PIXELS: Record<"1K" | "2K" | "4K", number> = { "1K": 1_048_576, "2K": 4_194_304, "4K": 16_777_216 };
/** The most pixels that a request may get back as base64 png. Above it the images come as addresses. */
const IMAGE_B64_PNG_PIXELS = 20_000_000;

/** Runs one generation and writes its files. Returns their absolute paths. */
export async function runMediaRequest(request: MediaRequest, api: MediaApi): Promise<string[]> {
  const host = minimaxApiHost();
  // The second and a short random part: two calls in one second never meet.
  const base = `${stamp()}-${slug(request.purpose)}-${randomBytes(2).toString("hex")}`;
  const run = request.run;
  if (run.kind === "image") {
    const input = run.input;
    const pictures = await readPictures(request, api);
    const count = input.count ?? 1;
    const size = input.size ?? "2K";
    const optimize = input.promptOptimizer !== false;
    // With the optimizer off the model needs a shape; it never has to guess one.
    const aspectRatio = input.aspectRatio ?? (optimize ? null : "1:1");
    const record = await callJson(
      `${host}${pictures.length > 0 ? "/v1/images/edits" : "/v1/images/generations"}`,
      api,
      {
        method: "POST",
        body: {
          model: IMAGE_MODEL,
          prompt: input.prompt,
          ...(pictures.length > 0 ? { images: pictures.map((picture) => ({ image_url: picture.url })) } : {}),
          n: count,
          area: size,
          ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
          ...(optimize ? {} : { disable_prompt_enhanced: true }),
          response_format: count * IMAGE_AREA_PIXELS[size] <= IMAGE_B64_PNG_PIXELS ? "b64_json" : "url",
          output_format: "png",
        },
      },
    );
    const data = Array.isArray(record.data) ? record.data : [];
    const paths: string[] = [];
    for (const [index, item] of data.entries()) {
      if (!isDynamicRecord(item)) continue;
      const bytes = isString(item.b64_json)
        ? Buffer.from(item.b64_json, "base64")
        : isString(item.url)
          ? await download(item.url, api)
          : null;
      if (bytes && bytes.length > 0) paths.push(await save(api, `${base}-${index + 1}.png`, bytes));
    }
    if (paths.length === 0) throw new MiniMaxMediaError("MiniMax made no image: its safety check may have refused it.");
    return paths;
  }
  if (run.kind === "video") {
    const input = run.input;
    const pictures = await readPictures(request, api);
    const prompt = input.camera ? `${input.prompt}\nCamera: ${input.camera}` : input.prompt;
    const created = await callJson(`${host}/v2/video_generation`, api, {
      method: "POST",
      body: {
        model: VIDEO_MODEL,
        content: [
          { type: "text", text: prompt },
          ...pictures.map((picture) => ({ type: "image_url", image_url: { url: picture.url }, role: picture.role })),
        ],
        resolution: input.resolution ?? "768P",
        duration: input.durationSeconds ?? 6,
        // Text only: a shape is required. With a first or last frame the picture sets it. With
        // reference pictures `adaptive` follows them unless the agent chose one.
        ratio: input.aspectRatio ?? (pictures.length === 0 ? "16:9" : "adaptive"),
        ...(input.withAudio === false ? { generate_audio: false } : {}),
      },
    });
    const taskId = isString(created.task_id) ? created.task_id : null;
    if (!taskId) throw new MiniMaxMediaError("MiniMax did not start the video.");
    const pollMs = api.pollMs ?? 10_000;
    const deadline = Date.now() + (api.timeoutMs ?? 30 * 60_000);
    let consecutiveFailures = 0;
    for (;;) {
      if (api.signal?.aborted)
        throw new MiniMaxMediaError(
          `The video was stopped while waiting for MiniMax (task ${taskId}). Do not retry without checking with the owner; MiniMax may still finish it.`,
          { aborted: true },
        );
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0)
        throw new MiniMaxMediaError(
          `The video took too long (task ${taskId}). MiniMax may still finish it; do not retry without checking with the owner.`,
        );
      let read: DynamicRecord;
      try {
        read = await callJson(`${host}/v2/query/video_generation/${encodeURIComponent(taskId)}`, api, {
          method: "GET",
          timeoutMs: Math.min(POLL_REQUEST_TIMEOUT_MS, remainingMs),
        });
        consecutiveFailures = 0;
      } catch (error) {
        if (api.signal?.aborted || (error instanceof MiniMaxMediaError && error.aborted))
          throw new MiniMaxMediaError(
            `The video was stopped while waiting for MiniMax (task ${taskId}). Do not retry without checking with the owner; MiniMax may still finish it.`,
            { aborted: true },
          );
        if (error instanceof MiniMaxMediaError && error.transient) {
          consecutiveFailures += 1;
          const retryAfterMs = Math.min(pollMs * 2 ** Math.min(consecutiveFailures - 1, 4), 60_000);
          const leftMs = deadline - Date.now();
          if (leftMs <= 0)
            throw new MiniMaxMediaError(
              `MiniMax could not be reached while checking video task ${taskId}. Do not retry right away; MiniMax may still finish it.`,
            );
          await sleepAbortable(Math.min(retryAfterMs, leftMs), api.signal);
          continue;
        }
        throw error;
      }
      const task = isDynamicRecord(read.task) ? read.task : read;
      const status = isString(task.status) ? task.status : "";
      if (status === "succeeded") {
        const content = isDynamicRecord(task.content) ? task.content : {};
        if (!isString(content.url)) throw new MiniMaxMediaError("MiniMax finished the video but gave no file.");
        return [await save(api, `${base}.mp4`, await download(content.url, api))];
      }
      if (status === "failed" || status === "cancelled" || status === "expired") {
        const error = isDynamicRecord(task.error) && isString(task.error.message) ? task.error.message : status;
        throw new MiniMaxMediaError(`MiniMax did not make the video: ${clip(error, 200)}`);
      }
      const leftMs = deadline - Date.now();
      if (leftMs <= 0)
        throw new MiniMaxMediaError(
          `The video took too long (task ${taskId}). MiniMax may still finish it; do not retry without checking with the owner.`,
        );
      await sleepAbortable(Math.min(pollMs, leftMs), api.signal);
    }
  }
  const input = run.input;
  const format = input.format ?? "mp3";
  const chunks: Buffer[] = [];
  for (const part of input.text.length <= SPEECH_CHUNK ? [input.text] : splitSpeechText(input.text, SPEECH_CHUNK)) {
    const record = await callJson(`${host}/v1/t2a_v2`, api, {
      method: "POST",
      body: {
        model: input.model ?? SPEECH_DEFAULT_MODEL,
        text: part,
        stream: false,
        language_boost: input.languageBoost ?? "auto",
        output_format: "hex",
        voice_setting: {
          voice_id: input.voiceId ?? DEFAULT_VOICE,
          speed: input.speed ?? 1,
          vol: input.volume ?? 1,
          pitch: input.pitch ?? 0,
          ...(input.emotion ? { emotion: input.emotion } : {}),
        },
        audio_setting: {
          sample_rate: 32_000,
          ...(format === "mp3" ? { bitrate: 128_000 } : {}),
          format,
          channel: 1,
        },
      },
    });
    const data = isDynamicRecord(record.data) ? record.data : {};
    if (!isString(data.audio) || data.audio.length === 0) throw new MiniMaxMediaError("MiniMax made no audio.");
    chunks.push(Buffer.from(data.audio, "hex"));
  }
  return [await save(api, `${base}.${format}`, Buffer.concat(chunks))];
}

/** The most voices that one list_voices answer holds. */
const VOICES_LIMIT = 80;

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A time that MiniMax gives as seconds or milliseconds since 1970, as an ISO text. */
function isoTime(value: unknown): string | null {
  const time = numberOrNull(value);
  if (time === null || time <= 0) return null;
  const date = new Date(time < 1e11 ? time * 1_000 : time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** What the plan still has, per model, as the `minimax_quota` tool answers it. */
function summarizeQuota(record: DynamicRecord) {
  const rows = Array.isArray(record.model_remains) ? record.model_remains : [];
  const models = rows.flatMap((row) => {
    if (!isDynamicRecord(row) || !isString(row.model_name)) return [];
    const weeklyTotal = numberOrNull(row.current_weekly_total_count);
    const intervalTotal = numberOrNull(row.current_interval_total_count);
    if ((weeklyTotal ?? 0) <= 0 && (intervalTotal ?? 0) <= 0) return [];
    const boost = numberOrNull(row.weekly_boost_permille);
    const scale = boost === null ? 1 : Math.max(0, boost) / 1_000;
    const weeklyPercent = numberOrNull(row.current_weekly_remaining_percent);
    const intervalPercent = numberOrNull(row.current_interval_remaining_percent);
    return [
      {
        model: clip(row.model_name, 60),
        weeklyLeftPercent:
          weeklyPercent === null ? null : Math.min(100, Math.max(0, Math.round(weeklyPercent * scale))),
        weeklyResetsAt: isoTime(row.weekly_end_time),
        fiveHourLeftPercent: intervalPercent === null ? null : Math.min(100, Math.max(0, Math.round(intervalPercent))),
        fiveHourResetsAt: isoTime(row.end_time),
      },
    ];
  });
  return {
    models,
    note:
      models.length === 0
        ? "MiniMax gave no usage figures for this plan. Do not guess; ask the owner before a big job."
        : "Percentages are what is left. Images and videos count only against the weekly allowance; text and speech also against the 5-hour one. A 15-second 768P video took about 7% of a week; 1 image about 0.15%; a short voice line under 0.1%.",
  };
}

/** The read-only tools: the voice list and the plan's remaining quota. Nothing is spent. */
export async function runMinimaxInfoTool(tool: string, args: unknown, api: Pick<MediaApi, "key" | "signal">) {
  const host = minimaxApiHost();
  const media = { ...api, folder: "", workspacePath: "", agentId: "" };
  if (tool === "minimax_quota") {
    minimaxQuotaToolSchema.parse(args ?? {});
    return summarizeQuota(await callJson(`${host}/v1/token_plan/remains`, media, { method: "GET" }));
  }
  const input = listVoicesToolSchema.parse(args ?? {});
  const record = await callJson(`${host}/v1/get_voice`, media, {
    method: "POST",
    body: { voice_type: input.voiceType ?? "system" },
  });
  const voices = ["system_voice", "voice_cloning", "voice_generation"].flatMap((group) => {
    const rows = Array.isArray(record[group]) ? record[group] : [];
    return rows.flatMap((row) => {
      if (!isDynamicRecord(row) || !isString(row.voice_id)) return [];
      const description = Array.isArray(row.description) ? row.description.filter(isString).join("; ") : "";
      return [
        {
          voiceId: row.voice_id,
          name: isString(row.voice_name) ? row.voice_name : row.voice_id,
          description: clip(description, 160),
        },
      ];
    });
  });
  const words = (input.search ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  const found = voices.filter((voice) => {
    const text = `${voice.voiceId} ${voice.name} ${voice.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return {
    total: found.length,
    voices: found.slice(0, VOICES_LIMIT),
    note:
      found.length > VOICES_LIMIT
        ? `Only the first ${VOICES_LIMIT} are shown. Add words to the search to narrow it.`
        : "Pass the voiceId to generate_speech.",
  };
}
