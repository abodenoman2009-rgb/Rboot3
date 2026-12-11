export interface HistoryTurn {
  role: "user" | "model";
  text: string;
}

export interface ChatRequestBody {
  message?: string;
  history?: HistoryTurn[];
  useSearch?: boolean;
}

export interface TtsRequestBody {
  text?: string;
  voiceType?: "male" | "female";
}

export interface TranscribeRequestBody {
  audioBase64?: string;
  mimeType?: string;
}

export interface GroundedSource {
  title: string;
  uri: string;
}

export interface WikiSearchResult {
  query: string;
  wikiTitle?: string;
  summary?: string;
  wikiUrl?: string;
  googleUrl: string;
}
