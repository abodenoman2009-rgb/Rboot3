import type {
  AppSettings,
  BackdropId,
  ChatMessage,
  KaiStatus,
  PersistedState,
  QuickPrompt,
  SpeechRate,
} from "../types";

export const STORAGE_KEY = "rifiq_voice_ui_v1";

export const DEFAULT_SETTINGS: AppSettings = {
  characterForm: "kid",
  voiceType: "male",
  speechRate: 1.1,
  autoSpeak: true,
  useSearch: true,
  backdropId: "meadow",
};

export const BACKDROP_PRESETS: Array<{
  id: BackdropId;
  label: string;
  gradient: string;
}> = [
  {
    id: "meadow",
    label: "طبيعة هادئة",
    gradient:
      "linear-gradient(#6f9bc4 0%, #c9d3d6 32%, #d9c9a6 40%, #6b7a52 41%, #4b5640 52%, #7a7568 53%, #5f5b52 100%)",
  },
  {
    id: "twilight",
    label: "غسق دافئ",
    gradient:
      "linear-gradient(#24344d 0%, #5a647a 30%, #c28e70 46%, #4a4046 56%, #23222b 100%)",
  },
  {
    id: "aurora",
    label: "سماء ليلية",
    gradient:
      "linear-gradient(#0b1528 0%, #16324f 34%, #1d4e5f 52%, #132533 72%, #0b1019 100%)",
  },
];

export const QUICK_PROMPTS: QuickPrompt[] = [
  {
    id: "weather",
    label: "حالة الطقس",
    prompt: "ما هي حالة الطقس المتوقعة اليوم في الرياض؟",
  },
  {
    id: "tech-news",
    label: "أخبار التقنية",
    prompt: "ما أبرز أخبار الذكاء الاصطناعي والتقنية اليوم؟",
  },
  {
    id: "quote",
    label: "اقتباس ملهم",
    prompt: "أعطني اقتباساً ملهمًا ومحفزاً للعمل اليوم مع شرح بسيط.",
  },
  {
    id: "anime",
    label: "ترشيحات أنمي",
    prompt: "ما هي أفضل 5 أفلام أو مسلسلات أنمي تنصح بمشاهدتها؟",
  },
  {
    id: "joke",
    label: "نكتة خفيفة",
    prompt: "احكِ لي نكتة ذكية ولطيفة عن البرمجة والتقنية.",
  },
];

export function formatTime(date: Date = new Date()): string {
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function createWelcomeMessage(timeLabel: string = formatTime()): ChatMessage {
  return {
    id: "welcome-kai",
    sender: "bot",
    text: "مرحباً يا صديقي! أنا هنا، ماذا تريد أن نفعل اليوم؟",
    timestamp: timeLabel,
  };
}

function cleanSubtitleText(text: string): string {
  return text.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
}

export function getStageCopy(
  status: KaiStatus,
  latestBotMessage?: ChatMessage,
  liveTranscript?: string
): { title: string; subtitle: string } {
  if (status === "listening") {
    const cleanLive = liveTranscript ? cleanSubtitleText(liveTranscript) : "";
    return {
      title: "أنا أستمع...",
      subtitle: cleanLive || "أنا أستمع إليك الآن، تفضّل بالحديث",
    };
  }
  if (status === "thinking") {
    return {
      title: "لحظة من فضلك...",
      subtitle: "أفكّر في أفضل إجابة لك",
    };
  }
  if (status === "speaking" && latestBotMessage && !latestBotMessage.isError) {
    return {
      title: "رفيقك يتحدث",
      subtitle: cleanSubtitleText(latestBotMessage.text),
    };
  }
  if (status === "error" || latestBotMessage?.isError) {
    return {
      title: "تنبيه",
      subtitle: latestBotMessage?.text
        ? cleanSubtitleText(latestBotMessage.text)
        : "حدث خطأ مؤقت، حاول مرة أخرى",
    };
  }
  if (status === "success" && latestBotMessage && latestBotMessage.id !== "welcome-kai") {
    return {
      title: "رفيقك الذكي",
      subtitle: cleanSubtitleText(latestBotMessage.text),
    };
  }
  if (latestBotMessage && latestBotMessage.id !== "welcome-kai") {
    return {
      title: latestBotMessage.isError ? "تنبيه" : "رفيقك الذكي",
      subtitle: cleanSubtitleText(latestBotMessage.text),
    };
  }
  return {
    title: "مرحباً يا صديقي!",
    subtitle: "أنا هنا، ماذا تريد أن نفعل اليوم؟",
  };
}

export function buildApiHistory(
  messages: ChatMessage[],
  maxTurns: number = 12
): Array<{ role: "user" | "model"; text: string }> {
  return messages
    .filter((m) => !m.isError && m.id !== "welcome-kai" && m.text.trim().length > 0)
    .slice(-maxTurns)
    .map((m) => ({
      role: m.sender === "user" ? "user" : "model",
      text: m.text,
    }));
}

function isValidSpeechRate(rate: unknown): rate is SpeechRate {
  return rate === 0.8 || rate === 0.9 || rate === 1 || rate === 1.1 || rate === 1.3;
}

export function extractSearchQuery(input: string): string {
  const cleaned = input
    .trim()
    .replace(/^(ابحث عن|ابحث لي عن|ما هو|ما هي|من هو|من هي|كم سعر|اخبرني عن|أخبرني عن|حدثني عن)\s+/i, "")
    .replace(/[؟?!.]+$/g, "")
    .trim();
  return cleaned || input.trim();
}

export function buildGoogleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query.trim())}`;
}

function isValidBackdropId(id: unknown): id is BackdropId {
  return id === "meadow" || id === "twilight" || id === "aurora";
}

export function loadPersistedState(rawJson: string | null): PersistedState {
  if (!rawJson) {
    return {
      messages: [createWelcomeMessage()],
      settings: { ...DEFAULT_SETTINGS },
    };
  }

  try {
    const parsed = JSON.parse(rawJson) as Partial<PersistedState>;
    const rawSettings = parsed?.settings;
    const settings: AppSettings = {
      characterForm: rawSettings?.characterForm === "man" ? "man" : "kid",
      voiceType: rawSettings?.voiceType === "female" ? "female" : "male",
      speechRate: isValidSpeechRate(rawSettings?.speechRate)
        ? rawSettings.speechRate
        : 1.1,
      autoSpeak:
        typeof rawSettings?.autoSpeak === "boolean"
          ? rawSettings.autoSpeak
          : true,
      useSearch:
        typeof rawSettings?.useSearch === "boolean"
          ? rawSettings.useSearch
          : true,
      backdropId: isValidBackdropId(rawSettings?.backdropId)
        ? rawSettings.backdropId
        : "meadow",
      customBackdropDataUrl:
        typeof rawSettings?.customBackdropDataUrl === "string" &&
        rawSettings.customBackdropDataUrl.startsWith("data:image/")
          ? rawSettings.customBackdropDataUrl
          : undefined,
    };

    const messages = Array.isArray(parsed?.messages)
      ? parsed.messages.filter(
          (item): item is ChatMessage =>
            Boolean(item) &&
            typeof item.id === "string" &&
            (item.sender === "user" || item.sender === "bot") &&
            typeof item.text === "string" &&
            typeof item.timestamp === "string"
        )
      : [];

    return {
      messages: messages.length > 0 ? messages : [createWelcomeMessage()],
      settings,
    };
  } catch {
    return {
      messages: [createWelcomeMessage()],
      settings: { ...DEFAULT_SETTINGS },
    };
  }
}

export function serializePersistedState(state: PersistedState): string {
  return JSON.stringify({
    messages: state.messages.slice(-60),
    settings: state.settings,
  });
}

export function formatDomainFromUrl(uri: string): string {
  try {
    const url = new URL(uri);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return uri;
  }
}
