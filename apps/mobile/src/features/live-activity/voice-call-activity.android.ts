import type { VoiceCallActivityLoader } from "./voice-call-activity.types";

/** Atelier Android does not ship the native Live Updates notification module. */
export const voiceCallActivity: VoiceCallActivityLoader = () => null;
