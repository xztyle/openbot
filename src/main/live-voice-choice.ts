import type { CodexLiveVoice, SpeechSettings, SpeechVoice } from "@openbot/contracts/ipc";

const FEMALE_LIVE_VOICE: CodexLiveVoice = "juniper";
const MALE_LIVE_VOICE: CodexLiveVoice = "cove";
const FEMALE_SPEECH_VOICES = new Set<SpeechVoice>(["F1", "F2", "F3", "F4", "F5"]);
const MALE_SPEECH_VOICES = new Set<SpeechVoice>(["M1", "M2", "M3", "M4", "M5"]);

export function liveVoiceOf(settings: SpeechSettings): CodexLiveVoice | null {
  if (FEMALE_SPEECH_VOICES.has(settings.voice)) return FEMALE_LIVE_VOICE;
  if (MALE_SPEECH_VOICES.has(settings.voice)) return MALE_LIVE_VOICE;
  return null;
}
