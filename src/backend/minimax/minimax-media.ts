import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import { minimaxApiHost } from "./minimax-text";

/**
 * Image, video and speech generation with the owner's MiniMax M Plan, as Atelier tools that the host
 * runs. The tools are Atelier's own, not the MiniMax MCP server, because:
 *
 * - the key stays in the host: an MCP server would run in the agent's jail with the key in its
 *   environment, where the agent's commands can read it;
 * - each generation costs money, so the host decides before the call leaves (`minimax-media-approval.ts`);
 * - the files go straight into the agent's workspace and onto the answer with their previews;
 * - the MCP server's tools name the older models (image-01, Hailuo-02), and the plan's models are on
 *   the newer endpoints (MiniMax recommends its CLI over the MCP server for the plan).
 *
 * Endpoints and models, read 2026-11-30 from platform.minimax.io and the official CLI (mmx-cli 1.0.29):
 * - image: `POST /v1/images/generations`, `MiniMax-H3-Image`, 1 to 10 images, `area` 1K, 2K or 4K;
 * - video: `POST /v2/video_generation` with `MiniMax-H3`, then `GET /v2/query/video_generation/<id>`
 *   until `succeeded`, and a download of `content.url` (768P or 2K, 4 to 15 seconds);
 * - speech: `POST /v1/t2a_v2` with `speech-2.8-hd`, audio as hex.
 * The Explore tier has no Highspeed models, so none is used. Music is not in the M Plan, so there is
 * no music tool.
 */

export const MEDIA_KINDS = ["image", "video", "speech"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_TOOL_KIND: Readonly<Record<string, MediaKind>> = {
  generate_image: "image",
  generate_video: "video",
  generate_speech: "speech",
};

export function isMediaTool(tool: string): boolean {
  return tool in MEDIA_TOOL_KIND;
}

const IMAGE_MODEL = "MiniMax-H3-Image";
const VIDEO_MODEL = "MiniMax-H3";
const SPEECH_MODEL = "speech-2.8-hd";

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

export const generateImageToolSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(4_000).describe("What the image shows, in detail."),
  count: z.number().int().min(1).max(9).optional().describe("How many images, 1-9. Default 1."),
  aspectRatio: z
    .enum(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"])
    .optional()
    .describe("The shape. Default: the model chooses."),
  size: z.enum(["1K", "2K", "4K"]).optional().describe("The size. Default 2K."),
  purpose,
  ownerAsked,
  batch,
});

export const generateVideoToolSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(4_000).describe("What happens in the video, shot by shot."),
  durationSeconds: z.number().int().min(4).max(15).optional().describe("4-15 seconds. Default 6."),
  resolution: z.enum(["768P", "2K"]).optional().describe("Default 768P. 2K costs about 60% more."),
  aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]).optional().describe("Default 16:9."),
  withAudio: z.boolean().optional().describe("Sound in the video. Default true."),
  purpose,
  ownerAsked,
  batch,
});

export const generateSpeechToolSchema = z.strictObject({
  text: z.string().trim().min(1).max(9_000).describe("The words to say. A new line is a pause."),
  voiceId: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.identifier)
    .optional()
    .describe("A MiniMax voice id, such as English_expressive_narrator. Default English_expressive_narrator."),
  speed: z.number().min(0.5).max(2).optional().describe("0.5-2. Default 1."),
  purpose,
  ownerAsked,
  batch,
});

export const MINIMAX_MEDIA_TOOL_DEFINITIONS: readonly { name: string; description: string; shape: z.ZodRawShape }[] = [
  {
    name: "generate_image",
    description:
      "Make images with MiniMax (the owner's MiniMax plan). Each image costs money: when the owner did not ask for it in their own message, the owner approves it first on a card, so describe the whole set in purpose and batch. The images are saved in your workspace (media folder) and attached to your answer.",
    shape: generateImageToolSchema.shape,
  },
  {
    name: "generate_video",
    description:
      "Make a video clip with MiniMax (the owner's MiniMax plan). It costs money and takes minutes: when the owner did not ask for it in their own message, the owner approves it first on a card. The video is saved in your workspace (media folder) and attached to your answer.",
    shape: generateVideoToolSchema.shape,
  },
  {
    name: "generate_speech",
    description:
      "Turn text into a spoken audio file with MiniMax (the owner's MiniMax plan). It costs money: when the owner did not ask for it in their own message, the owner approves it first on a card. The audio is saved in your workspace (media folder) and attached to your answer.",
    shape: generateSpeechToolSchema.shape,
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
const VIDEO_USD_PER_SECOND: Record<"768P" | "2K", number> = { "768P": 0.08, "2K": 0.13 };
const SPEECH_USD_PER_CHARACTER = 100 / 1_000_000;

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
    return {
      kind,
      count,
      batch: Math.max(input.batch ?? count, count),
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      costUsd: IMAGE_USD[size] * count,
      detail: `${IMAGE_MODEL} · ${count} × ${size}${input.aspectRatio ? ` · ${input.aspectRatio}` : ""} · ${clip(input.prompt, 300)}`,
      run: { kind, input },
    };
  }
  if (kind === "video") {
    const input = generateVideoToolSchema.parse(args ?? {});
    const seconds = input.durationSeconds ?? 6;
    const resolution = input.resolution ?? "768P";
    return {
      kind,
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      costUsd: VIDEO_USD_PER_SECOND[resolution] * seconds,
      detail: `${VIDEO_MODEL} · ${seconds} s · ${resolution} · ${clip(input.prompt, 300)}`,
      run: { kind, input },
    };
  }
  if (kind === "speech") {
    const input = generateSpeechToolSchema.parse(args ?? {});
    return {
      kind,
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      costUsd: SPEECH_USD_PER_CHARACTER * input.text.length,
      detail: `${SPEECH_MODEL} · ${input.text.length} characters · ${clip(input.text, 200)}`,
      run: { kind, input },
    };
  }
  throw new Error(`openbot.${tool} is not a MiniMax media tool.`);
}

/** A failure that the agent reads, in plain words, with no key and no address. */
export class MiniMaxMediaError extends Error {}

interface MediaApi {
  key: string;
  /** Where the files go: the agent's workspace media folder. */
  folder: string;
  signal?: AbortSignal;
  /** Video polling: the wait between status reads, and the longest wait. Tests make them short. */
  pollMs?: number;
  timeoutMs?: number;
}

async function callJson(url: string, api: MediaApi, init: { method: "GET" | "POST"; body?: unknown }) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method,
      headers: { authorization: `Bearer ${api.key}`, "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(api.signal ? { signal: api.signal } : {}),
    });
  } catch {
    throw new MiniMaxMediaError("MiniMax could not be reached. Try again later.");
  }
  const text = await response.text();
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
  if (!response.ok || message)
    throw new MiniMaxMediaError(
      response.status === 401 || response.status === 403
        ? "MiniMax refused the key. The owner must check the MINIMAX_API_KEY in Keys and passwords."
        : response.status === 429 || /usage limit|\(2056\)|\(2067\)|\(1008\)|\(2053\)/iu.test(message ?? "")
          ? "The MiniMax plan has no room left for this now (its weekly or 5-hour limit, or the credits). Tell the owner; do not retry."
          : `MiniMax did not make it: ${clip(message ?? `HTTP ${response.status}`, 200)}`,
    );
  return record;
}

async function download(url: string, api: MediaApi): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(url, api.signal ? { signal: api.signal } : {});
  } catch {
    throw new MiniMaxMediaError("The generated file could not be downloaded from MiniMax.");
  }
  if (!response.ok) throw new MiniMaxMediaError("The generated file could not be downloaded from MiniMax.");
  return Buffer.from(await response.arrayBuffer());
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

/** Runs one generation and writes its files. Returns their absolute paths. */
export async function runMediaRequest(request: MediaRequest, api: MediaApi): Promise<string[]> {
  const host = minimaxApiHost();
  // The second and a short random part: two calls in one second never meet.
  const base = `${stamp()}-${slug(request.purpose)}-${randomBytes(2).toString("hex")}`;
  const run = request.run;
  if (run.kind === "image") {
    const input = run.input;
    const record = await callJson(`${host}/v1/images/generations`, api, {
      method: "POST",
      body: {
        model: IMAGE_MODEL,
        prompt: input.prompt,
        n: input.count ?? 1,
        area: input.size ?? "2K",
        ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
        response_format: "b64_json",
        output_format: "png",
      },
    });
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
    const created = await callJson(`${host}/v2/video_generation`, api, {
      method: "POST",
      body: {
        model: VIDEO_MODEL,
        content: [{ type: "text", text: input.prompt }],
        resolution: input.resolution ?? "768P",
        duration: input.durationSeconds ?? 6,
        ratio: input.aspectRatio ?? "16:9",
        ...(input.withAudio === false ? { generate_audio: false } : {}),
      },
    });
    const taskId = isString(created.task_id) ? created.task_id : null;
    if (!taskId) throw new MiniMaxMediaError("MiniMax did not start the video.");
    const pollMs = api.pollMs ?? 10_000;
    const deadline = Date.now() + (api.timeoutMs ?? 30 * 60_000);
    for (;;) {
      const read = await callJson(`${host}/v2/query/video_generation/${encodeURIComponent(taskId)}`, api, {
        method: "GET",
      });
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
      if (Date.now() > deadline) throw new MiniMaxMediaError("The video took too long. MiniMax may still finish it.");
      await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
      if (api.signal?.aborted) throw new MiniMaxMediaError("The video was stopped.");
    }
  }
  const input = run.input;
  const record = await callJson(`${host}/v1/t2a_v2`, api, {
    method: "POST",
    body: {
      model: SPEECH_MODEL,
      text: input.text,
      stream: false,
      language_boost: "auto",
      output_format: "hex",
      voice_setting: {
        voice_id: input.voiceId ?? "English_expressive_narrator",
        speed: input.speed ?? 1,
        vol: 1,
        pitch: 0,
      },
      audio_setting: { sample_rate: 32_000, bitrate: 128_000, format: "mp3", channel: 1 },
    },
  });
  const data = isDynamicRecord(record.data) ? record.data : {};
  if (!isString(data.audio) || data.audio.length === 0) throw new MiniMaxMediaError("MiniMax made no audio.");
  return [await save(api, `${base}.mp3`, Buffer.from(data.audio, "hex"))];
}
