import type { AgentFaceSkin, AgentFaceStyle } from "@openbot/contracts/agent-face";
import type { AvatarHue, WorkspaceAppearance } from "@openbot/contracts/ipc";

export interface VoiceCallActivityProps {
  callId: string;
  name: string;
  status: string;
  endedLabel: string;
  startedAt: number;
  muted: boolean;
  avatar: string;
  photo: boolean;
  tint: string;
}

export interface VoiceCallActivityCommand {
  action: "mute" | "unmute" | "end";
  callId: string;
}

interface VoiceCallActivityAvatar {
  key: string;
  seed: string;
  hue: AvatarHue | null;
  photo: string | null;
  name?: string | undefined;
  faceStyle?: AgentFaceStyle | null | undefined;
  faceSeed?: string | null | undefined;
  faceSkin?: AgentFaceSkin | null | undefined;
  appearance?: WorkspaceAppearance | null | undefined;
}

export interface VoiceCallActivityInstance {
  update(props: VoiceCallActivityProps, staleDate: Date): Promise<void>;
  end(): Promise<void>;
}

export interface VoiceCallActivityNative {
  start(props: VoiceCallActivityProps, staleDate: Date): VoiceCallActivityInstance;
  endAll(): void;
  saveAvatar(avatar: VoiceCallActivityAvatar): Promise<{ file: string; photo: boolean } | null>;
  removeAvatars(keep: string | null): void;
  onCommand(receive: (command: VoiceCallActivityCommand) => void): () => void;
}

export type VoiceCallActivityLoader = () => VoiceCallActivityNative | null;
