import { randomBytes } from "node:crypto";
import { readdir, realpath, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import type { PaidMediaKind } from "../media/paid-media-approval";
import {
  copyWorkspaceFile,
  saveIntoMedia,
  type WorkspaceFileRule,
  WorkspaceMediaError,
  workspaceMediaFolder,
} from "../media/workspace-media";
import { isPathInside } from "../path-containment";
import { GOOGLE_FLOW_PROFILE, type GoogleFlowCli, type GoogleFlowRun } from "./google-flow-cli";

/**
 * Google Flow (Gemini Omni and Veo video, Nano Banana pictures) as Atelier tools that the host runs with gflow-cli
 * (`google-flow-cli.ts`). Atelier wraps gflow's command line (`--json`) instead of proxying its MCP
 * server: each tool has Atelier's own arguments, the host checks every file path against the agent's
 * workspace before gflow sees it, the paid tools go through the owner's approval
 * (`media/paid-media-approval.ts`) before gflow runs, and the files land in the agent's `media` folder.
 * gflow's own MCP tools take paths in gflow's output folder and would leave all of that to gflow.
 *
 * What costs what (gflow 0.110.0 docs): Veo and Omni video spend the account's Flow credits; Flow quotes
 * the price before the submit, and `--max-credits` makes gflow refuse a quote over the approved cap with
 * nothing spent. Pictures use a daily allowance per model, not credits, but they are generations on the
 * owner's account, so they follow the same approval. A 4K upscale spends credits (about 50 measured);
 * 720p and 1080p have been free. Joining clips, captions, narration and transcription run on the host
 * with no Flow credits; narration and transcription send text or audio to the service the owner chose.
 */

export const FLOW_PAID_TOOLS = [
  "flow_generate_image",
  "flow_generate_video",
  "flow_extend_video",
  "flow_upscale_video",
];
export const FLOW_FREE_TOOLS = [
  "flow_status",
  "flow_models",
  "flow_narrate",
  "flow_assemble",
  "flow_captions",
  "flow_transcribe",
];
const PAID = new Set(FLOW_PAID_TOOLS);
const FREE = new Set(FLOW_FREE_TOOLS);

export function isGoogleFlowTool(tool: string): boolean {
  return PAID.has(tool) || FREE.has(tool);
}

export function isGoogleFlowPaidTool(tool: string): boolean {
  return PAID.has(tool);
}

/** A failure that the agent reads, in plain words, with no host path, key or cookie. */
export class GoogleFlowError extends Error {}

const purpose = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe(
    "One plain line in the owner's language: what you will make and why, such as “2 clips for the summer ad”. The owner reads it on the approval card.",
  );
const ownerAsked = z
  .boolean()
  .describe(
    "true only when the owner's own message in this conversation asked you to make this picture or video. Atelier checks it; when it does not hold, the owner gets an approval card.",
  );
const batch = z
  .number()
  .int()
  .min(1)
  .max(20)
  .optional()
  .describe(
    "How many generations of this kind the one approval covers, this call included (pictures count one by one, a clip is one). Ask once for a set, such as 4 clips, instead of once per clip. Default: this call only.",
  );
const workspaceFile = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe(`${what} in your own workspace, such as media/hero.png. Atelier reads it; you never send bytes.`);
const fileName = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,60}$/u, "Use letters, numbers, spaces, dots, dashes or underscores.")
  .optional()
  .describe("A short name for the new file, without the type. Default: from the time and the purpose.");
const maxCredits = z
  .number()
  .int()
  .min(1)
  .max(2_000)
  .describe(
    "The most Flow credits this one clip may cost. Flow quotes the price before it starts; over this cap nothing is made and nothing is spent. The owner sees it on the card. Check flow_status first.",
  );

const IMAGE_MODELS = ["nano2", "nano-pro", "nano2-lite"] as const;
/** Flow's main video model since 2026-11 (Gemini Omni 1.2 Flash); Veo 3.1 is the option. */
const DEFAULT_VIDEO_MODEL = "omni-1.2-flash";
const VIDEO_MODELS = ["omni-1.2-flash", "veo-lite", "veo-fast", "veo-quality", "veo-lite-lp"] as const;

export const flowGenerateImageSchema = z.strictObject({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .describe("What the picture shows, in detail. With referenceImages, say what to do with them."),
  model: z
    .enum(IMAGE_MODELS)
    .optional()
    .describe("nano2 (Nano Banana 2.1, default), nano-pro (Nano Banana Pro, best detail) or nano2-lite (fast drafts)."),
  aspectRatio: z.enum(["16:9", "4:3", "1:1", "3:4", "9:16"]).optional().describe("The shape. Default: Flow's."),
  count: z.number().int().min(1).max(4).optional().describe("How many pictures, 1-4. Default 1."),
  referenceImages: z
    .array(workspaceFile("A picture (JPG, PNG, WEBP)"))
    .min(1)
    .max(6)
    .optional()
    .describe(
      "1-6 pictures from your workspace to base the new picture on: the same character, product or style. Keep the same reference pictures for every picture of one character.",
    ),
  purpose,
  ownerAsked,
  batch,
});

export const flowGenerateVideoSchema = z
  .strictObject({
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .describe(
        "What happens in the clip: subject, action, camera, light, and the sound or the words someone says (Flow makes real sound and speech).",
      ),
    model: z
      .enum(VIDEO_MODELS)
      .optional()
      .describe(
        "omni-1.2-flash (Gemini Omni 1.2 Flash: Flow's main model, the default and the cheapest; 360p or 720p, 3-15 s, keeps characters and scenes consistent), or the Veo 3.1 options veo-lite, veo-fast, veo-quality (best Veo, costs most).",
      ),
    durationSeconds: z
      .number()
      .int()
      .min(3)
      .max(15)
      .optional()
      .describe("Clip length: omni-1.2-flash 3-15 seconds; Veo 4, 6 or 8. Default: Flow's."),
    resolution: z
      .enum(["360p", "720p"])
      .optional()
      .describe("Only for omni-1.2-flash: 360p for cheap drafts, 720p for the final cut. Default: Flow's."),
    aspectRatio: z.enum(["16:9", "9:16"]).optional().describe("16:9 (wide) or 9:16 (phone). Default: Flow's."),
    startFrame: workspaceFile("A picture (JPG, PNG, WEBP)")
      .optional()
      .describe("A picture from your workspace that the clip starts from (image to video)."),
    endFrame: workspaceFile("A picture (JPG, PNG, WEBP)")
      .optional()
      .describe("A picture from your workspace that the clip ends on. Needs startFrame."),
    referenceImages: z
      .array(workspaceFile("A picture (JPG, PNG, WEBP)"))
      .min(1)
      .max(3)
      .optional()
      .describe(
        "1-3 pictures from your workspace of a character, product or place that must look the same in the clip. Cannot go with startFrame or endFrame.",
      ),
    maxCredits,
    purpose,
    ownerAsked,
    batch,
  })
  .refine((input) => !(input.referenceImages && (input.startFrame || input.endFrame)), {
    message: "Use either referenceImages or startFrame/endFrame, not both.",
    path: ["referenceImages"],
  })
  .refine((input) => !(input.endFrame && !input.startFrame), {
    message: "endFrame needs startFrame.",
    path: ["endFrame"],
  });

export const flowExtendVideoSchema = z
  .strictObject({
    video: workspaceFile("A clip (MP4, MOV)").optional().describe("A clip from your workspace to continue."),
    mediaId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{8,128}$/u)
      .optional()
      .describe("The mediaId of a clip that flow_generate_video made, to continue it in Flow."),
    prompt: z.string().trim().min(1).max(4_000).describe("What happens next in the same shot."),
    durationSeconds: z.number().int().min(3).max(10).optional().describe("Length of the new part, 3-10 seconds."),
    aspectRatio: z.enum(["16:9", "9:16"]).optional(),
    maxCredits,
    purpose,
    ownerAsked,
    batch,
  })
  .refine((input) => Boolean(input.video) !== Boolean(input.mediaId), {
    message: "Give exactly one of video or mediaId.",
    path: ["video"],
  });

export const flowUpscaleVideoSchema = z.strictObject({
  mediaId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{8,128}$/u)
    .describe("The mediaId of a clip that flow_generate_video or flow_extend_video made."),
  scale: z
    .enum(["720p", "1080p", "4k"])
    .describe("1080p or 720p (usually free) or 4k (about 50 credits, Ultra plans only)."),
  purpose,
  ownerAsked,
  batch,
});

export const flowStatusSchema = z.strictObject({});
export const flowModelsSchema = z.strictObject({});

export const flowNarrateSchema = z.strictObject({
  text: z.string().trim().min(1).max(20_000).describe("The words to say."),
  provider: z
    .enum(["edge", "gemini"])
    .optional()
    .describe("edge (free Microsoft voices, default) or gemini (Google voices; needs the owner's Gemini voice key)."),
  voice: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{2,64}$/u)
    .optional()
    .describe("A voice id, such as es-ES-AlvaroNeural or es-MX-DaliaNeural (edge) or Algieba (gemini)."),
  rate: z
    .string()
    .regex(/^[+-]\d{1,3}%$/u)
    .optional()
    .describe("edge only: faster or slower, such as +10% or -15%."),
  pitch: z
    .string()
    .regex(/^[+-]\d{1,3}Hz$/u)
    .optional()
    .describe("edge only: higher or lower, such as +5Hz."),
  fileName,
});

export const flowAssembleSchema = z.strictObject({
  clips: z
    .array(workspaceFile("A clip (MP4, MOV)"))
    .min(1)
    .max(30)
    .describe("The clips from your workspace, in order. They must have the same shape."),
  music: workspaceFile("An audio file (MP3, WAV, M4A, AAC, OGG, FLAC)")
    .optional()
    .describe("Background music from your workspace, such as a file the owner gave you."),
  voiceover: workspaceFile("An audio file (MP3, WAV, M4A, AAC, OGG, FLAC)")
    .optional()
    .describe("A narration from your workspace (flow_narrate or generate_speech)."),
  clipVolume: z.number().min(0).max(1).optional().describe("The clips' own sound, 0-1. Default 1."),
  musicVolume: z.number().min(0).max(1).optional().describe("Music, 0-1. Default 0.3."),
  voiceoverVolume: z.number().min(0).max(1).optional().describe("Narration, 0-1. Default 1."),
  duck: z.boolean().optional().describe("Lower the music and clip sound under the narration. Default true."),
  fileName,
});

export const flowCaptionsSchema = z.strictObject({
  video: workspaceFile("A clip (MP4, MOV)"),
  srt: workspaceFile("A subtitle file (SRT)")
    .optional()
    .describe(
      "Subtitles to burn in. Without it, Atelier transcribes the clip first (needs the owner's transcription settings).",
    ),
  language: z
    .string()
    .regex(/^[a-z]{2}$/u)
    .optional()
    .describe("The spoken language, such as es or en, when it transcribes."),
  position: z.enum(["bottom", "top", "middle"]).optional(),
  fontSize: z.number().int().min(8).max(200).optional(),
  boxOpacity: z.number().min(0).max(1).optional().describe("The dark band behind the text, 0 (none) to 1."),
  fileName,
});

export const flowTranscribeSchema = z.strictObject({
  video: workspaceFile("A clip (MP4, MOV)"),
  language: z
    .string()
    .regex(/^[a-z]{2}$/u)
    .optional()
    .describe("The spoken language, such as es or en."),
  fileName,
});

export const GOOGLE_FLOW_TOOL_DEFINITIONS: readonly { name: string; description: string; shape: z.ZodRawShape }[] = [
  {
    name: "flow_generate_image",
    description:
      "Make pictures with Google Flow (Nano Banana) on the owner's Google account, from text and optionally pictures from your workspace (keep a character the same with the same reference pictures). Each picture is a generation on the owner's account: when the owner did not ask for it in their own message, the owner approves it first on a card, so describe the whole set in purpose and batch. The pictures are saved in your media folder and attached to your answer. Read the openbot-media-generation skill first.",
    shape: flowGenerateImageSchema.shape,
  },
  {
    name: "flow_generate_video",
    description:
      "Make a video clip with Google Flow (Gemini Omni 1.2 Flash by default, or Veo; real sound and speech) on the owner's Google account: from text, from a start (and end) picture, or from reference pictures of a character or product. It spends the owner's Flow credits, up to maxCredits per clip: when the owner did not ask for it in their own message, the owner approves it first on a card. Takes minutes. The clip is saved in your media folder and attached to your answer, with its mediaId for flow_extend_video and flow_upscale_video. Check flow_status before a big job and use cheap settings for drafts.",
    shape: flowGenerateVideoSchema.shape,
  },
  {
    name: "flow_extend_video",
    description:
      "Continue a clip in the same shot with Google Flow (motion and sound carry over). Spends Flow credits, up to maxCredits: the owner approves it first unless their own message asked for it. The longer clip is saved in your media folder and attached.",
    shape: flowExtendVideoSchema.shape,
  },
  {
    name: "flow_upscale_video",
    description:
      "Get a Flow clip in 720p, 1080p or 4K. 4K spends credits; the owner approves it first unless their own message asked for it. The file is saved in your media folder and attached.",
    shape: flowUpscaleVideoSchema.shape,
  },
  {
    name: "flow_status",
    description:
      "Whether Google Flow is connected and how many Flow credits are left. Free and read-only. Check it before a big video job; if few credits are left, tell the owner instead of spending.",
    shape: flowStatusSchema.shape,
  },
  {
    name: "flow_models",
    description: "The Google Flow models for pictures and video, with their durations, shapes and limits. Free.",
    shape: flowModelsSchema.shape,
  },
  {
    name: "flow_narrate",
    description:
      "Turn text into a narration audio file on the host, with free Edge voices (many Spanish voices) or Gemini voices. Uses no Flow credits and asks nobody. The text is sent to Microsoft's or Google's voice service. Saved in your media folder and attached.",
    shape: flowNarrateSchema.shape,
  },
  {
    name: "flow_assemble",
    description:
      "Join clips from your workspace into one video, with optional background music and a narration, on the host. Free; asks nobody. Saved in your media folder and attached.",
    shape: flowAssembleSchema.shape,
  },
  {
    name: "flow_captions",
    description:
      "Burn subtitles into a clip from your workspace, from an SRT file or by transcribing it first. Free; asks nobody. Saved in your media folder and attached.",
    shape: flowCaptionsSchema.shape,
  },
  {
    name: "flow_transcribe",
    description:
      "Write the subtitles (SRT) of what is said in a clip from your workspace. Free; asks nobody; the audio goes to the transcription service that the owner set up. Saved in your media folder and attached.",
    shape: flowTranscribeSchema.shape,
  },
];

/** One paid Flow call as the approval sees it. */
export interface FlowPaidRequest {
  tool: string;
  /** What the card says the call does. */
  action: "image" | "video" | "extend" | "upscale";
  kind: PaidMediaKind;
  /** Pictures in this call; 1 for a clip. */
  count: number;
  batch: number;
  purpose: string;
  ownerAsked: boolean;
  /** The most credits of this call; 0 for pictures (daily allowance) and free upscales. */
  maxCredits: number;
  /** The card's money line: `credits` or the daily allowance. */
  cost: { kind: "credits"; credits: number; estimate: boolean } | { kind: "allowance" } | { kind: "free" };
  /** For the card's technical details: the mode, the model and the start of the prompt. */
  detail: string;
  input: unknown;
}

function clip(text: string, limit: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** 4K measured at 50 credits on Omni 1.2 Flash (gflow FLOW_TIPS); the card says “about”. */
const UPSCALE_4K_CREDITS = 50;

/** Reads a paid call. Throws the schema's error for wrong arguments. */
export function parseFlowPaidRequest(tool: string, args: unknown): FlowPaidRequest {
  if (tool === "flow_generate_image") {
    const input = flowGenerateImageSchema.parse(args ?? {});
    const count = input.count ?? 1;
    const refs = input.referenceImages?.length ?? 0;
    return {
      tool,
      action: "image",
      kind: "image",
      count,
      batch: Math.max(input.batch ?? count, count),
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      maxCredits: 0,
      cost: { kind: "allowance" },
      detail: `${refs ? "image i2i" : "image t2i"} · ${input.model ?? "nano2"} · ${count}${input.aspectRatio ? ` · ${input.aspectRatio}` : ""}${refs ? ` · ${refs} reference pictures` : ""} · ${clip(input.prompt, 300)}`,
      input,
    };
  }
  if (tool === "flow_generate_video") {
    const input = flowGenerateVideoSchema.parse(args ?? {});
    const mode = input.referenceImages ? "r2v" : input.startFrame ? "i2v" : "t2v";
    return {
      tool,
      action: "video",
      kind: "video",
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      maxCredits: input.maxCredits,
      cost: { kind: "credits", credits: input.maxCredits, estimate: false },
      detail: `video ${mode} · ${input.model ?? DEFAULT_VIDEO_MODEL}${input.durationSeconds ? ` · ${input.durationSeconds} s` : ""}${input.resolution ? ` · ${input.resolution}` : ""}${input.aspectRatio ? ` · ${input.aspectRatio}` : ""} · max ${input.maxCredits} credits · ${clip(input.prompt, 300)}`,
      input,
    };
  }
  if (tool === "flow_extend_video") {
    const input = flowExtendVideoSchema.parse(args ?? {});
    return {
      tool,
      action: "extend",
      kind: "video",
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      maxCredits: input.maxCredits,
      cost: { kind: "credits", credits: input.maxCredits, estimate: false },
      detail: `video extend${input.durationSeconds ? ` · ${input.durationSeconds} s` : ""} · max ${input.maxCredits} credits · ${clip(input.prompt, 300)}`,
      input,
    };
  }
  if (tool === "flow_upscale_video") {
    const input = flowUpscaleVideoSchema.parse(args ?? {});
    const credits = input.scale === "4k" ? UPSCALE_4K_CREDITS : 0;
    return {
      tool,
      action: "upscale",
      kind: "video",
      count: 1,
      batch: input.batch ?? 1,
      purpose: input.purpose,
      ownerAsked: input.ownerAsked,
      maxCredits: credits,
      cost: credits > 0 ? { kind: "credits", credits, estimate: true } : { kind: "free" },
      detail: `video upscale · ${input.scale} · ${input.mediaId}`,
      input,
    };
  }
  throw new Error(`openbot.${tool} is not a paid Google Flow tool.`);
}

const PICTURE_RULE: WorkspaceFileRule = {
  extensions: new Set([".jpg", ".jpeg", ".png", ".webp"]),
  maxBytes: 30_000_000,
  noun: "picture",
  typesText: "JPG, PNG or WEBP",
};
const VIDEO_RULE: WorkspaceFileRule = {
  extensions: new Set([".mp4", ".mov", ".m4v"]),
  maxBytes: 2_000_000_000,
  noun: "clip",
  typesText: "MP4 or MOV",
};
const AUDIO_RULE: WorkspaceFileRule = {
  extensions: new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]),
  maxBytes: 500_000_000,
  noun: "audio file",
  typesText: "MP3, WAV, M4A, AAC, OGG or FLAC",
};
const SRT_RULE: WorkspaceFileRule = {
  extensions: new Set([".srt"]),
  maxBytes: 5_000_000,
  noun: "subtitle file",
  typesText: "SRT",
};

/** Where one call runs: the agent, its workspace, and what stops the call. */
export interface FlowCallPlace {
  agentId: string;
  workspacePath: string;
  signal?: AbortSignal | undefined;
}

interface StagedInputs {
  runDir: string;
  files: Map<string, string>;
}

/**
 * Copies every file a call names into the run's own folder, after the checks of `copyWorkspaceFile`.
 * Run before the owner is asked, so a wrong path fails without a card.
 */
export async function stageFlowInputs(
  cli: GoogleFlowCli,
  tool: string,
  input: unknown,
  place: FlowCallPlace,
): Promise<StagedInputs> {
  const wanted: { key: string; path: string; rule: WorkspaceFileRule }[] = [];
  const record = isDynamicRecord(input) ? input : {};
  const add = (key: string, path: unknown, rule: WorkspaceFileRule) => {
    if (isString(path)) wanted.push({ key, path, rule });
  };
  const addAll = (key: string, paths: unknown, rule: WorkspaceFileRule) => {
    if (Array.isArray(paths)) for (const [index, path] of paths.entries()) add(`${key}.${index}`, path, rule);
  };
  if (tool === "flow_generate_image") addAll("ref", record.referenceImages, PICTURE_RULE);
  if (tool === "flow_generate_video") {
    add("start", record.startFrame, PICTURE_RULE);
    add("end", record.endFrame, PICTURE_RULE);
    addAll("ref", record.referenceImages, PICTURE_RULE);
  }
  if (tool === "flow_extend_video") add("video", record.video, VIDEO_RULE);
  if (tool === "flow_assemble") {
    addAll("clip", record.clips, VIDEO_RULE);
    add("music", record.music, AUDIO_RULE);
    add("voiceover", record.voiceover, AUDIO_RULE);
  }
  if (tool === "flow_captions") {
    add("video", record.video, VIDEO_RULE);
    add("srt", record.srt, SRT_RULE);
  }
  if (tool === "flow_transcribe") add("video", record.video, VIDEO_RULE);
  const runDir = await cli.makeRunDir();
  const files = new Map<string, string>();
  try {
    for (const [index, file] of wanted.entries()) {
      files.set(
        file.key,
        await copyWorkspaceFile(
          { workspacePath: place.workspacePath, agentId: place.agentId },
          file.path,
          file.rule,
          join(runDir, "in"),
          `${String(index + 1).padStart(2, "0")}-${file.key.replace(/\./gu, "-")}`,
        ),
      );
    }
  } catch (error) {
    await cli.removeRunDir(runDir);
    throw error instanceof WorkspaceMediaError ? new GoogleFlowError(error.message) : error;
  }
  return { runDir, files };
}

const MEDIA_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".mp3", ".wav", ".srt"]);

/** Every media file gflow wrote in the run's `out` folder, oldest first. */
async function outputs(runDir: string): Promise<string[]> {
  const root = join(runDir, "out");
  const found: { path: string; time: number }[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 6) return;
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path, depth + 1);
      else if (entry.isFile() && MEDIA_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        const info = await stat(path);
        if (info.size > 0) found.push({ path, time: info.mtimeMs });
      }
    }
  };
  await walk(root, 0);
  return found.sort((a, b) => a.time - b.time).map((item) => item.path);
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
      .slice(0, 40) || "flow"
  );
}

const PAID_VIDEO_TOOLS = new Set(["flow_generate_video", "flow_extend_video", "flow_upscale_video"]);

/** The problem-details answer of a failed gflow command, in plain words for the agent. */
function failureText(run: GoogleFlowRun, root: string, tool?: string): string {
  const record = isDynamicRecord(run.json) ? run.json : {};
  const error = isDynamicRecord(record.error) ? record.error : record;
  const type = isString(error.type) ? error.type : "";
  const charged = isString(error.charged) ? error.charged : isString(record.charged) ? record.charged : null;
  const detail = isString(error.detail) ? error.detail : isString(record.error_message) ? record.error_message : "";
  const exit = typeof error.exit_code === "number" ? error.exit_code : run.code;
  const spent =
    charged === "no"
      ? " Nothing was spent."
      : charged === "maybe"
        ? " Flow may have charged it: do not retry; tell the owner."
        : "";
  const interruptedWarning =
    charged === "no"
      ? " Nothing was spent."
      : tool && PAID_VIDEO_TOOLS.has(tool)
        ? " Flow may still have charged credits: do not retry; tell the owner."
        : tool === "flow_generate_image"
          ? " Flow may still have used the daily allowance: do not retry; tell the owner."
          : "";
  if (run.aborted) return `Google Flow was stopped before finishing.${interruptedWarning}`;
  if (run.timedOut) return `Google Flow timed out before finishing.${interruptedWarning}`;
  if (exit === 3 || /auth-expired|no-profile|reauth/u.test(type))
    return "Google Flow is signed out. Tell the owner in plain words to sign in again in Settings, Connectors, Google Flow. Do not retry.";
  if (exit === 10 || /waf|unusual/u.test(type))
    return `Google refused it as unusual activity.${spent} Wait 30 to 60 minutes before one small try; do not retry now.`;
  if (exit === 21 || exit === 4 || /rate-limit|quota/u.test(type))
    return `Flow's daily or per-minute limit for this model is reached.${spent} Try later or another model; do not retry now.`;
  if (exit === 45 || /credit-cap/u.test(type))
    return "Flow's price is above maxCredits, so nothing was made and nothing was spent. Ask the owner whether a higher cap is fine, or use a cheaper model, a shorter clip or a lower resolution.";
  if (exit === 37 || /zero-balance|insufficient/u.test(type))
    return "The owner's Flow account has no credits left for this. Nothing was spent. Tell the owner.";
  if (exit === 39) return "This Google account has no access to Flow. Tell the owner.";
  if (exit === 127) return "Google Flow is not installed on this server. Tell the owner.";
  const said = clip(detail.split(root).join("…"), 300);
  return `Google Flow did not make it${said ? `: ${said}` : "."}${spent}`;
}

function mediaIdsOf(json: unknown): string[] {
  const ids: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isDynamicRecord(value)) return;
    for (const key of ["media_id", "media_name"]) {
      const id = value[key];
      if (isString(id) && /^[A-Za-z0-9_-]{8,128}$/u.test(id) && !ids.includes(id)) ids.push(id);
    }
    for (const key of ["images", "results", "videos", "items"]) visit(value[key]);
  };
  visit(json);
  return ids;
}

function quotedCredits(json: unknown): number | null {
  if (!isDynamicRecord(json)) return null;
  for (const key of ["quoted_credits", "credits_spent"]) {
    const value = json[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

/** What a finished call gives back: the files in the agent's media folder and what Flow reported. */
export interface FlowCallResult {
  files: string[];
  mediaIds: string[];
  /** The credits that Flow quoted or spent, when it said; null when not known. */
  credits: number | null;
  warnings: unknown[];
}

function videoArgs(input: z.infer<typeof flowGenerateVideoSchema>, staged: StagedInputs): string[] {
  const mode = input.referenceImages ? "r2v" : input.startFrame ? "i2v" : "t2v";
  const args = ["video", mode];
  if (mode === "i2v") {
    args.push("--initial-frame", staged.files.get("start") ?? "");
    const end = staged.files.get("end");
    if (end) args.push("--end-frame", end);
    args.push("--", input.prompt);
  } else {
    if (mode === "r2v") for (const [key, path] of staged.files) if (key.startsWith("ref.")) args.push("--ref", path);
  }
  const options = ["--max-credits", String(input.maxCredits), "--count", "1"];
  options.push("--model", input.model ?? DEFAULT_VIDEO_MODEL);
  if (input.durationSeconds) options.push("--duration", String(input.durationSeconds));
  if (input.resolution) options.push("--resolution", input.resolution);
  if (input.aspectRatio) options.push("--aspect", input.aspectRatio);
  options.push("--out-dir", join(staged.runDir, "out"), "--profile", GOOGLE_FLOW_PROFILE, "--json");
  if (mode === "i2v") {
    // The prompt is after `--`, so the options go before it.
    const at = args.indexOf("--");
    args.splice(at, 0, ...options);
    return args;
  }
  return [...args, ...options, "--", input.prompt];
}

/** Runs a paid call that the approval let through, or a free call. */
export async function runFlowTool(
  cli: GoogleFlowCli,
  tool: string,
  input: unknown,
  staged: StagedInputs,
  place: FlowCallPlace,
  labelFor: string,
): Promise<FlowCallResult> {
  const out = join(staged.runDir, "out");
  let args: string[];
  let session = true;
  let timeoutMs = 45 * 60_000;
  let defaultName = labelFor;
  if (tool === "flow_generate_image") {
    const value = flowGenerateImageSchema.parse(input);
    const refs = [...staged.files].filter(([key]) => key.startsWith("ref.")).map(([, path]) => path);
    args = refs.length > 0 ? ["image", "i2i", ...refs.flatMap((path) => ["--ref", path])] : ["image", "t2i"];
    if (value.model) args.push("--model", value.model);
    if (value.aspectRatio) args.push("--aspect", value.aspectRatio);
    args.push("--count", String(value.count ?? 1), "--out", out, "--profile", GOOGLE_FLOW_PROFILE, "--json");
    args.push("--", value.prompt);
    timeoutMs = 15 * 60_000;
  } else if (tool === "flow_generate_video") {
    args = videoArgs(flowGenerateVideoSchema.parse(input), staged);
  } else if (tool === "flow_extend_video") {
    const value = flowExtendVideoSchema.parse(input);
    const source = staged.files.get("video") ?? value.mediaId ?? "";
    args = ["video", "extend", "--max-credits", String(value.maxCredits), "--yes"];
    if (value.durationSeconds) args.push("--duration", String(value.durationSeconds));
    if (value.aspectRatio) args.push("--aspect", value.aspectRatio);
    args.push("--profile", GOOGLE_FLOW_PROFILE, "--json", "--", source, value.prompt);
  } else if (tool === "flow_upscale_video") {
    const value = flowUpscaleVideoSchema.parse(input);
    args = ["video", "upscale", "--scale", value.scale, "--out", out, "--profile", GOOGLE_FLOW_PROFILE, "--json"];
    args.push("--", value.mediaId);
  } else if (tool === "flow_narrate") {
    const value = flowNarrateSchema.parse(input);
    const provider = value.provider ?? "edge";
    if (provider === "gemini" && !cli.hasKey("geminiTts"))
      throw new GoogleFlowError(
        "Gemini voices need the owner's Gemini voice key, which is not set. Use provider edge, or ask the owner to add it in Settings, Connectors, Google Flow.",
      );
    const textFile = join(staged.runDir, "in", "narration.txt");
    await writeFile(textFile, value.text, { mode: 0o600 });
    defaultName = value.fileName ?? labelFor;
    args = ["audio", "narrate", "--text-file", textFile, "--provider", provider];
    args.push("--out-file", join(out, `narration.${provider === "gemini" ? "wav" : "mp3"}`));
    if (value.voice) args.push("--voice", value.voice);
    if (value.rate) args.push(`--rate=${value.rate}`);
    if (value.pitch) args.push(`--pitch=${value.pitch}`);
    args.push("--json");
    session = false;
    timeoutMs = 10 * 60_000;
  } else if (tool === "flow_assemble") {
    const value = flowAssembleSchema.parse(input);
    defaultName = value.fileName ?? labelFor;
    const clips = [...staged.files].filter(([key]) => key.startsWith("clip.")).map(([, path]) => path);
    args = ["video", "assemble"];
    const music = staged.files.get("music");
    const voiceover = staged.files.get("voiceover");
    if (music) args.push("--music", music);
    if (voiceover) args.push("--voiceover", voiceover);
    if (value.clipVolume !== undefined) args.push("--clip-volume", String(value.clipVolume));
    if (value.musicVolume !== undefined) args.push("--music-volume", String(value.musicVolume));
    if (value.voiceoverVolume !== undefined) args.push("--voiceover-volume", String(value.voiceoverVolume));
    if (value.duck !== undefined) args.push(value.duck ? "--duck" : "--no-duck");
    args.push("--out-file", join(out, "assembled.mp4"), "--json", "--", ...clips);
    session = false;
    timeoutMs = 30 * 60_000;
  } else if (tool === "flow_captions") {
    const value = flowCaptionsSchema.parse(input);
    defaultName = value.fileName ?? labelFor;
    const srt = staged.files.get("srt");
    if (!srt && !cli.hasKey("transcribeUrl"))
      throw new GoogleFlowError(
        "Without an SRT file the clip must be transcribed first, and the owner has not set up transcription. Pass srt, or ask the owner to add the transcription service in Settings, Connectors, Google Flow.",
      );
    args = ["video", "captions"];
    if (srt) args.push("--srt", srt);
    if (value.language) args.push("--language", value.language);
    if (value.position) args.push("--position", value.position);
    if (value.fontSize) args.push("--font-size", String(value.fontSize));
    if (value.boxOpacity !== undefined) args.push("--box-opacity", String(value.boxOpacity));
    args.push("--out-file", join(out, "captioned.mp4"), "--json", "--", staged.files.get("video") ?? "");
    session = false;
    timeoutMs = 30 * 60_000;
  } else if (tool === "flow_transcribe") {
    const value = flowTranscribeSchema.parse(input);
    defaultName = value.fileName ?? labelFor;
    if (!cli.hasKey("transcribeUrl"))
      throw new GoogleFlowError(
        "The owner has not set up a transcription service for Google Flow. Ask the owner to add it in Settings, Connectors, Google Flow.",
      );
    args = ["video", "transcribe"];
    if (value.language) args.push("--language", value.language);
    args.push("--out-file", join(out, "transcript.srt"), "--json", "--", staged.files.get("video") ?? "");
    session = false;
    timeoutMs = 20 * 60_000;
  } else throw new Error(`openbot.${tool} is not a Google Flow tool that writes files.`);

  const run = await cli.run(args, { runDir: staged.runDir, session, signal: place.signal, timeoutMs });
  const record = isDynamicRecord(run.json) ? run.json : null;
  const failed = run.code !== 0 || !record || record.status === "fail" || record.succeeded === false;
  if (failed) throw new GoogleFlowError(failureText(run, cli.root, tool));
  const made = await outputs(staged.runDir);
  // gflow can name a file it kept elsewhere in the run folder; only files inside the run count.
  const runRoot = await realpath(staged.runDir);
  const named = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) for (const item of value) visit(item);
    else if (isDynamicRecord(value))
      for (const [key, item] of Object.entries(value)) {
        if (/(?:^|_)(?:path|file)$/u.test(key) && isString(item)) named.add(item);
        else if (typeof item === "object") visit(item);
      }
  };
  visit(record);
  for (const path of named) {
    if (made.includes(path)) continue;
    const real = await realpath(path).catch(() => null);
    if (
      real &&
      isPathInside(runRoot, real) &&
      !real.startsWith(join(runRoot, "in")) &&
      MEDIA_EXTENSIONS.has(extname(real).toLowerCase())
    )
      made.push(real);
  }
  if (made.length === 0)
    throw new GoogleFlowError("Google Flow finished but gave no file. Flow's safety check may have refused it.");
  const folder = await workspaceMediaFolder(place.workspacePath).catch((error: unknown) => {
    throw error instanceof WorkspaceMediaError ? new GoogleFlowError(error.message) : error;
  });
  const base = `${stamp()}-${slug(defaultName)}-${randomBytes(2).toString("hex")}`;
  const files: string[] = [];
  for (const [index, path] of made.entries()) {
    const name =
      made.length === 1
        ? `${base}${extname(path).toLowerCase()}`
        : `${base}-${index + 1}${extname(path).toLowerCase()}`;
    files.push(await saveIntoMedia(folder, name, path));
  }
  const warnings = Array.isArray(record.warnings) ? record.warnings.slice(0, 10) : [];
  return { files, mediaIds: mediaIdsOf(record), credits: quotedCredits(record), warnings };
}

/** `flow_status` and `flow_models`: read-only, no files. */
export async function runFlowInfoTool(cli: GoogleFlowCli, tool: string, args: unknown, signal?: AbortSignal) {
  if (tool === "flow_models") {
    flowModelsSchema.parse(args ?? {});
    const run = await cli.run(["models", "list", "--json"], { signal, timeoutMs: 60_000 });
    if (run.code !== 0 || run.json === null)
      throw new GoogleFlowError(
        run.aborted || run.timedOut ? failureText(run, cli.root, tool) : "Google Flow could not list its models now.",
      );
    return { models: run.json };
  }
  flowStatusSchema.parse(args ?? {});
  if (!cli.available()) return { connected: false, note: "Google Flow is not installed on this server." };
  const run = await cli.run(["credits", "user", "--profile", GOOGLE_FLOW_PROFILE, "--json"], {
    session: true,
    signal,
    timeoutMs: 3 * 60_000,
  });
  const record: DynamicRecord = isDynamicRecord(run.json) ? run.json : {};
  if (run.code === 0 && typeof record.credits === "number")
    return {
      connected: true,
      credits: record.credits,
      note: "Credits pay for video (about 4 for a 4-second Omni 1.2 Flash draft at 360p, far more for Veo Quality). Pictures use a daily allowance instead. With few credits left, tell the owner before spending.",
    };
  return { connected: false, note: failureText(run, cli.root) };
}
