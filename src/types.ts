export type CharacterForm = "kid" | "man";
export type VoiceType = "male" | "female";
export type SpeechRate = 0.8 | 0.9 | 1 | 1.1 | 1.3;
export type KaiStatus =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "error"
  | "success";
export type BackdropId = "meadow" | "twilight" | "aurora";

export interface GroundedSource {
  title: string;
  uri: string;
}

export interface ChatMessage {
  id: string;
  sender: "user" | "bot";
  text: string;
  timestamp: string;
  sources?: GroundedSource[];
  note?: string;
  isError?: boolean;
}

export interface AppSettings {
  characterForm: CharacterForm;
  voiceType: VoiceType;
  speechRate: SpeechRate;
  autoSpeak: boolean;
  useSearch: boolean;
  backdropId: BackdropId;
  customBackdropDataUrl?: string;
}

export interface PersistedState {
  messages: ChatMessage[];
  settings: AppSettings;
}

export interface QuickPrompt {
  id: string;
  label: string;
  prompt: string;
}
