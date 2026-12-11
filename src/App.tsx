import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Keyboard,
  Mic,
  Plus,
  Send,
  Volume2,
  VolumeX,
} from "lucide-react";
import { CompanionFigure } from "./components/CompanionFigure";
import { ConversationSheet } from "./components/ConversationSheet";
import { SettingsSheet } from "./components/SettingsSheet";
import type {
  AppSettings,
  ChatMessage,
  KaiStatus,
  SpeechRate,
  VoiceType,
} from "./types";
import {
  BACKDROP_PRESETS,
  buildApiHistory,
  createWelcomeMessage,
  formatTime,
  getStageCopy,
  loadPersistedState,
  QUICK_PROMPTS,
  serializePersistedState,
  STORAGE_KEY,
} from "./utils/chatLogic";

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type WindowWithSpeech = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

export default function App() {
  const [initial] = useState(() =>
    loadPersistedState(
      typeof window !== "undefined"
        ? window.localStorage.getItem(STORAGE_KEY)
        : null
    )
  );

  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);
  const [draft, setDraft] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(
    null
  );

  const [chatOpen, setChatOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  const status: KaiStatus = isSpeaking
    ? "speaking"
    : isListening
      ? "listening"
      : isLoading
        ? "thinking"
        : "idle";

  const latestBotMessage = [...messages]
    .reverse()
    .find((m) => m.sender === "bot");
  const stageCopy = getStageCopy(status, latestBotMessage);

  const activePreset =
    BACKDROP_PRESETS.find((b) => b.id === settings.backdropId) ??
    BACKDROP_PRESETS[0];

  const backdropStyle = settings.customBackdropDataUrl
    ? {
        backgroundImage: `url("${settings.customBackdropDataUrl}")`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }
    : {
        backgroundImage: activePreset.gradient,
      };

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        serializePersistedState({ messages, settings })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [messages, settings]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = settings.speechRate;
    }
  }, [settings.speechRate]);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices();
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    };
  }, []);

  const stopSpeaking = useCallback(() => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
    setSpeakingMessageId(null);
  }, []);

  useEffect(() => {
    return () => {
      stopSpeaking();
      recognitionRef.current?.stop();
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
    };
  }, [stopSpeaking]);

  const speakMessage = useCallback(
    async (
      message: ChatMessage,
      voiceOverride?: VoiceType,
      rateOverride?: SpeechRate
    ) => {
      stopSpeaking();
      const targetVoice = voiceOverride ?? settings.voiceType;
      const targetRate = rateOverride ?? settings.speechRate;
      const controller = new AbortController();
      ttsAbortRef.current = controller;

      setIsSpeaking(true);
      setSpeakingMessageId(message.id);

      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            text: message.text,
            voiceType: targetVoice,
          }),
        });

        if (controller.signal.aborted) {
          return;
        }

        if (res.ok) {
          const data = (await res.json()) as {
            audioBase64?: string;
            mimeType?: string;
          };
          if (controller.signal.aborted) {
            return;
          }
          if (data.audioBase64) {
            const audio = new Audio(
              `data:${data.mimeType || "audio/wav"};base64,${data.audioBase64}`
            );
            audio.playbackRate = targetRate;
            audioRef.current = audio;

            audio.onended = () => {
              setIsSpeaking(false);
              setSpeakingMessageId(null);
              audioRef.current = null;
            };
            audio.onerror = () => {
              setIsSpeaking(false);
              setSpeakingMessageId(null);
              audioRef.current = null;
            };

            await audio.play();
            return;
          }
        }
      } catch {
        if (controller.signal.aborted) {
          return;
        }
        // Fallback to preloaded browser SpeechSynthesis below
      }

      if (controller.signal.aborted) {
        return;
      }

      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(message.text);
        utterance.lang = "ar-SA";
        utterance.rate = targetRate;
        utterance.pitch = targetVoice === "female" ? 1.15 : 0.92;
        const voices =
          voicesRef.current.length > 0
            ? voicesRef.current
            : window.speechSynthesis.getVoices();
        const arabicVoice =
          voices.find((v) => v.lang.includes("ar") && v.name.includes("Google")) ||
          voices.find((v) => v.lang.startsWith("ar"));
        if (arabicVoice) utterance.voice = arabicVoice;
        utterance.onend = () => {
          setIsSpeaking(false);
          setSpeakingMessageId(null);
        };
        utterance.onerror = () => {
          setIsSpeaking(false);
          setSpeakingMessageId(null);
        };
        window.speechSynthesis.speak(utterance);
      } else {
        setIsSpeaking(false);
        setSpeakingMessageId(null);
      }
    },
    [settings.speechRate, settings.voiceType, stopSpeaking]
  );

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isLoading) return;

      stopSpeaking();
      setQuickMenuOpen(false);

      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        sender: "user",
        text,
        timestamp: formatTime(),
      };

      setMessages((prev) => [...prev, userMsg]);
      setIsLoading(true);

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: text,
            history: buildApiHistory(messages),
            useSearch: settings.useSearch,
          }),
        });

        const data = (await res.json()) as {
          reply?: string;
          sources?: Array<{ title: string; uri: string }>;
          searchNote?: string;
          error?: string;
        };

        if (!res.ok || !data.reply) {
          const errorMsg: ChatMessage = {
            id: `err-${Date.now()}`,
            sender: "bot",
            text:
              data.error ||
              "تعذر الاتصال بالمساعد حالياً. تأكد من إعداد مفتاح API ثم أعد المحاولة.",
            timestamp: formatTime(),
            isError: true,
          };
          setMessages((prev) => [...prev, errorMsg]);
          return;
        }

        const botMsg: ChatMessage = {
          id: `bot-${Date.now()}`,
          sender: "bot",
          text: data.reply,
          timestamp: formatTime(),
          sources: Array.isArray(data.sources) ? data.sources : undefined,
          note: data.searchNote,
        };

        setMessages((prev) => [...prev, botMsg]);

        if (settings.autoSpeak) {
          void speakMessage(botMsg);
        }
      } catch {
        const networkErrorMsg: ChatMessage = {
          id: `err-${Date.now()}`,
          sender: "bot",
          text: "حدث انقطاع في الشبكة أثناء التواصل مع الخادم. حاول مرة أخرى.",
          timestamp: formatTime(),
          isError: true,
        };
        setMessages((prev) => [...prev, networkErrorMsg]);
      } finally {
        setIsLoading(false);
      }
    },
    [
      isLoading,
      messages,
      settings.autoSpeak,
      settings.useSearch,
      speakMessage,
      stopSpeaking,
    ]
  );

  const handleToggleMic = useCallback(async () => {
    if (isListening) {
      recognitionRef.current?.stop();
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state === "recording"
      ) {
        mediaRecorderRef.current.stop();
      }
      setIsListening(false);
      return;
    }

    stopSpeaking();

    const SpeechRec =
      (window as WindowWithSpeech).SpeechRecognition ||
      (window as WindowWithSpeech).webkitSpeechRecognition;

    if (SpeechRec) {
      const recognition = new SpeechRec();
      recognition.lang = "ar-SA";
      recognition.continuous = false;
      recognition.interimResults = false;

      recognition.onstart = () => setIsListening(true);
      recognition.onresult = (event) => {
        let transcript = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            transcript += event.results[i][0].transcript;
          }
        }
        if (transcript.trim()) {
          void handleSendMessage(transcript.trim());
        }
      };
      recognition.onend = () => setIsListening(false);
      recognition.onerror = () => setIsListening(false);

      recognitionRef.current = recognition;
      recognition.start();
      return;
    }

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const recorder = new MediaRecorder(stream);
        audioChunksRef.current = [];

        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
        };

        recorder.onstop = async () => {
          stream.getTracks().forEach((track) => track.stop());
          setIsListening(false);
          const audioBlob = new Blob(audioChunksRef.current, {
            type: recorder.mimeType || "audio/webm",
          });
          if (audioBlob.size === 0) return;

          const reader = new FileReader();
          reader.onloadend = async () => {
            const result = typeof reader.result === "string" ? reader.result : "";
            const base64 = result.split(",")[1];
            if (!base64) return;
            try {
              const res = await fetch("/api/transcribe", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  audioBase64: base64,
                  mimeType: audioBlob.type || "audio/webm",
                }),
              });
              const data = (await res.json()) as { transcript?: string };
              if (res.ok && data.transcript?.trim()) {
                void handleSendMessage(data.transcript.trim());
              }
            } catch {
              // Ignore transcription failure silently
            }
          };
          reader.readAsDataURL(audioBlob);
        };

        mediaRecorderRef.current = recorder;
        setIsListening(true);
        recorder.start();
      } catch {
        setIsListening(false);
      }
    }
  }, [handleSendMessage, isListening, stopSpeaking]);

  const handleSubmitBar = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft("");
    void handleSendMessage(trimmed);
  };

  const handleWaveOrSendClick = () => {
    if (draft.trim()) {
      const trimmed = draft.trim();
      setDraft("");
      void handleSendMessage(trimmed);
      return;
    }
    if (isSpeaking) {
      stopSpeaking();
      return;
    }
    void handleToggleMic();
  };

  const handleKeyboardFocus = () => {
    setControlsCollapsed(false);
    inputRef.current?.focus();
  };

  const handleClearChat = () => {
    stopSpeaking();
    setMessages([createWelcomeMessage()]);
  };

  return (
    <main
      style={backdropStyle}
      className="relative min-h-dvh w-full overflow-hidden text-white select-none"
    >
      {/* Bottom cinematic contrast scrim */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(transparent_45%,rgba(0,0,0,0.38)_76%,rgba(0,0,0,0.88)_100%)]"
      />

      {/* Centered mobile-faithful stage across full-bleed viewport */}
      <div className="relative z-10 mx-auto flex min-h-dvh w-full max-w-[560px] flex-col justify-between px-4 pt-4 pb-6">
        {/* Top segmented companion form picker */}
        <div className="flex justify-center">
          <div
            role="group"
            aria-label="اختيار الرفيق"
            className="inline-flex items-center gap-1 rounded-full bg-[rgba(18,20,24,0.72)] backdrop-blur-md p-1 border border-white/10"
          >
            <button
              type="button"
              aria-pressed={settings.characterForm === "kid"}
              onClick={() =>
                setSettings((prev) => ({ ...prev, characterForm: "kid" }))
              }
              className={`min-h-[38px] rounded-full px-5 py-1.5 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                settings.characterForm === "kid"
                  ? "bg-[#1f8bff] text-white"
                  : "text-white/75 hover:text-white"
              }`}
            >
              طفل
            </button>
            <button
              type="button"
              aria-pressed={settings.characterForm === "man"}
              onClick={() =>
                setSettings((prev) => ({ ...prev, characterForm: "man" }))
              }
              className={`min-h-[38px] rounded-full px-5 py-1.5 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                settings.characterForm === "man"
                  ? "bg-[#1f8bff] text-white"
                  : "text-white/75 hover:text-white"
              }`}
            >
              شاب
            </button>
          </div>
        </div>

        {/* Center Companion Figure */}
        <div className="my-auto flex flex-col items-center justify-center py-2">
          <CompanionFigure form={settings.characterForm} status={status} />
        </div>

        {/* Bottom Controls Stack */}
        <div className="flex flex-col items-center">
          {/* Greeting & dynamic reply subtitle */}
          <h1 className="text-[22px] font-bold text-center drop-shadow-[0_1px_6px_rgba(0,0,0,0.65)]">
            {stageCopy.title}
          </h1>
          <p
            data-testid="stage-subtitle"
            className="mt-1.5 max-w-[440px] text-center text-[15px] leading-relaxed text-white/80 line-clamp-3 drop-shadow-[0_1px_6px_rgba(0,0,0,0.65)]"
          >
            {stageCopy.subtitle}
          </p>

          {latestBotMessage &&
            latestBotMessage.id !== "welcome-kai" &&
            !latestBotMessage.isError && (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setChatOpen(true)}
                  className="text-xs font-medium text-sky-300 hover:text-sky-200 underline underline-offset-4 cursor-pointer"
                >
                  عرض الرد بالكامل
                </button>
                {latestBotMessage.sources?.slice(0, 2).map((src) => (
                  <a
                    key={src.uri}
                    href={src.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/35 px-2.5 py-1 text-[11px] font-medium text-white/90 hover:border-sky-400 hover:text-sky-200 transition-colors"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="max-w-[160px] truncate">{src.title}</span>
                  </a>
                ))}
              </div>
            )}

          {/* Three Circular Action Buttons */}
          {!controlsCollapsed && (
            <div className="mt-5 flex items-center justify-center gap-6">
              <button
                type="button"
                aria-label={
                  settings.autoSpeak ? "كتم مكبّر الصوت" : "تشغيل مكبّر الصوت"
                }
                aria-pressed={settings.autoSpeak}
                onClick={() =>
                  setSettings((prev) => {
                    if (prev.autoSpeak) stopSpeaking();
                    return { ...prev, autoSpeak: !prev.autoSpeak };
                  })
                }
                className={`grid h-[68px] w-[68px] place-items-center rounded-full bg-[rgba(40,52,70,0.88)] text-white transition-all hover:bg-[rgba(50,65,88,0.95)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-white ${
                  settings.autoSpeak ? "opacity-100" : "opacity-50"
                }`}
              >
                {settings.autoSpeak ? (
                  <Volume2 className="h-[26px] w-[26px]" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-[26px] w-[26px]" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                aria-label={isListening ? "إيقاف الاستماع" : "ابدأ التحدث"}
                aria-pressed={isListening}
                onClick={() => void handleToggleMic()}
                className={`grid h-[90px] w-[90px] place-items-center rounded-full bg-[#1f8bff] text-white transition-transform hover:scale-[1.03] active:scale-[0.97] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-white ${
                  isListening || isSpeaking ? "animate-voice-pulse" : ""
                }`}
              >
                <Mic className="h-[34px] w-[34px]" aria-hidden="true" />
              </button>

              <button
                type="button"
                aria-label="لوحة المفاتيح"
                onClick={handleKeyboardFocus}
                className="grid h-[68px] w-[68px] place-items-center rounded-full bg-[rgba(40,52,70,0.88)] text-white transition-colors hover:bg-[rgba(50,65,88,0.95)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-white"
              >
                <Keyboard className="h-[26px] w-[26px]" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Links + Center Collapse/Expand Circle */}
          <div className="mt-4 flex w-full items-center justify-between px-6 sm:px-9 text-[15px] text-white/75">
            <button
              type="button"
              onClick={() => setChatOpen(true)}
              className="min-h-[40px] px-2 py-1.5 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              المحادثة
            </button>

            <button
              type="button"
              aria-label={controlsCollapsed ? "إظهار الأزرار" : "إخفاء الأزرار"}
              aria-expanded={!controlsCollapsed}
              onClick={() => setControlsCollapsed((prev) => !prev)}
              className="grid h-11 w-11 place-items-center rounded-full bg-[rgba(30,32,36,0.9)] text-white hover:bg-[rgba(48,52,58,0.95)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {controlsCollapsed ? (
                <ChevronUp className="h-5 w-5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-5 w-5" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="min-h-[40px] px-2 py-1.5 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              الإعدادات
            </button>
          </div>

          {/* Quick prompts popover triggered by + */}
          {quickMenuOpen && (
            <div
              role="region"
              aria-label="اقتراحات سريعة"
              className="mt-3 flex w-full flex-wrap justify-center gap-2 rounded-2xl border border-white/10 bg-[rgba(18,20,24,0.94)] p-2.5 backdrop-blur-md"
            >
              {QUICK_PROMPTS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={isLoading}
                  onClick={() => void handleSendMessage(item.prompt)}
                  className="min-h-[36px] rounded-full border border-white/15 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-white/90 hover:border-[#1f8bff] hover:bg-[#1f8bff]/20 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {/* Bottom Capsule Input Bar (LTR icon order matching reference) */}
          <form
            onSubmit={handleSubmitBar}
            style={{ direction: "ltr" }}
            className="mt-4 flex h-[58px] w-full items-center gap-3 rounded-[29px] bg-[rgba(18,20,24,0.92)] pr-[10px] pl-[14px] border border-white/10 backdrop-blur-md"
          >
            <button
              type="button"
              aria-label="اقتراحات سريعة"
              aria-expanded={quickMenuOpen}
              onClick={() => setQuickMenuOpen((prev) => !prev)}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <Plus
                className={`h-6 w-6 transition-transform ${
                  quickMenuOpen ? "rotate-45" : ""
                }`}
                aria-hidden="true"
              />
            </button>

            <label htmlFor="voice-stage-input" className="sr-only">
              اسأل أي شيء
            </label>
            <input
              ref={inputRef}
              id="voice-stage-input"
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="اسأل أي شيء"
              style={{ direction: "rtl", textAlign: "right" }}
              className="min-w-0 flex-1 bg-transparent text-[17px] text-white placeholder:text-white/50 focus:outline-none"
            />

            <button
              type="button"
              aria-label="إدخال صوتي"
              onClick={() => void handleToggleMic()}
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                isListening
                  ? "text-[#1f8bff]"
                  : "text-white hover:bg-white/10"
              }`}
            >
              <Mic className="h-6 w-6" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label={draft.trim() ? "إرسال الرسالة" : "وضع الصوت"}
              onClick={handleWaveOrSendClick}
              className="grid h-[46px] w-[46px] shrink-0 place-items-center rounded-full bg-[#1f8bff] text-white hover:bg-[#3397ff] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {draft.trim() ? (
                <Send className="h-5 w-5 -scale-x-100" aria-hidden="true" />
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6 stroke-current stroke-[2.4] fill-none"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
                </svg>
              )}
            </button>
          </form>
        </div>
      </div>

      {/* Conversation Modal Sheet */}
      <ConversationSheet
        open={chatOpen}
        messages={messages}
        quickPrompts={QUICK_PROMPTS}
        status={status}
        isLoading={isLoading}
        speakingMessageId={speakingMessageId}
        onClose={() => setChatOpen(false)}
        onClearChat={handleClearChat}
        onSendMessage={(text) => void handleSendMessage(text)}
        onSpeakMessage={(msg) => void speakMessage(msg)}
        onStopSpeaking={stopSpeaking}
      />

      {/* Settings Modal Sheet */}
      <SettingsSheet
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onVoiceChange={(voiceType) =>
          setSettings((prev) => ({ ...prev, voiceType }))
        }
        onSpeedChange={(speechRate) =>
          setSettings((prev) => ({ ...prev, speechRate }))
        }
        onToggleSearch={() =>
          setSettings((prev) => ({ ...prev, useSearch: !prev.useSearch }))
        }
        onBackdropChange={(backdropId) =>
          setSettings((prev) => ({ ...prev, backdropId }))
        }
        onCustomBackdropUpload={(customBackdropDataUrl) =>
          setSettings((prev) => ({ ...prev, customBackdropDataUrl }))
        }
      />
    </main>
  );
}
