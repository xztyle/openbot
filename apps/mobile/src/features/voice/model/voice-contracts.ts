import type { SpeechModelId } from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";

export const SPEECH_KEY_PROVIDERS = ["elevenlabs", "xai"] as const;
export type SpeechKeyProvider = (typeof SPEECH_KEY_PROVIDERS)[number];

export const CLOUD_SPEECH_MODEL_IDS = [
  "elevenlabs-flash-v2.5",
  "elevenlabs-multilingual-v2",
  "elevenlabs-v4-turbo",
  "elevenlabs-v4",
  "elevenlabs-v3",
  "xai-tts",
] as const;
export type CloudSpeechModelId = (typeof CLOUD_SPEECH_MODEL_IDS)[number];

export interface CloudSpeechModelInfo {
  id: CloudSpeechModelId;
  provider: SpeechKeyProvider;
  name: string;
}

export const CLOUD_SPEECH_MODELS: readonly CloudSpeechModelInfo[] = [
  { id: "elevenlabs-flash-v2.5", provider: "elevenlabs", name: "Flash v2.5" },
  { id: "elevenlabs-multilingual-v2", provider: "elevenlabs", name: "Multilingual v2" },
  { id: "elevenlabs-v4-turbo", provider: "elevenlabs", name: "Eleven v4 Turbo" },
  { id: "elevenlabs-v4", provider: "elevenlabs", name: "Eleven v4" },
  { id: "elevenlabs-v3", provider: "elevenlabs", name: "Eleven v3" },
  { id: "xai-tts", provider: "xai", name: "Text to Speech" },
];

export function cloudSpeechModel(id: SpeechModelId | CloudSpeechModelId): CloudSpeechModelInfo | undefined {
  return CLOUD_SPEECH_MODELS.find((model) => model.id === id);
}

export const SPEECH_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
export type SpeechSpeed = (typeof SPEECH_SPEEDS)[number];

export function isSpeechSpeed(value: unknown): value is SpeechSpeed {
  return isOneOf(SPEECH_SPEEDS, value);
}

const SPEECH_SPEED_CYCLE: readonly SpeechSpeed[] = [
  ...SPEECH_SPEEDS.filter((speed) => speed >= 1),
  ...SPEECH_SPEEDS.filter((speed) => speed < 1),
];

export function nextSpeechSpeed(speed: SpeechSpeed): SpeechSpeed {
  const index = SPEECH_SPEED_CYCLE.indexOf(speed);
  return SPEECH_SPEED_CYCLE[(index + 1) % SPEECH_SPEED_CYCLE.length] ?? 1;
}

export const VOICE_SERVER_LIMITS = {
  address: 2_048,
  apiKey: 4_096,
  name: 256,
  entries: 500,
  message: 2_000,
} as const;

export interface VoiceServerRoutes {
  dictation: boolean;
  speech: boolean;
  transcriptionModel: string | null;
  speechModel: string | null;
  voice: string | null;
}

export interface VoiceServerModels {
  transcription: string[];
  speech: string[];
  voices: string[];
}

export type VoiceServerProbeField = "address" | "apiKey";

function isOptionalName(value: unknown): value is string | null {
  return value === null || (isString(value) && value.length > 0 && value.length <= VOICE_SERVER_LIMITS.name);
}

export function isVoiceServerRoutes(value: unknown): value is VoiceServerRoutes {
  return (
    isDynamicRecord(value) &&
    isBoolean(value.dictation) &&
    isBoolean(value.speech) &&
    isOptionalName(value.transcriptionModel) &&
    isOptionalName(value.speechModel) &&
    isOptionalName(value.voice) &&
    (!value.dictation || value.transcriptionModel !== null) &&
    (!value.speech || (value.speechModel !== null && value.voice !== null))
  );
}
