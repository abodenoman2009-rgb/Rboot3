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
  GroundedSource,
  KaiStatus,
  SpeechRate,
  VoiceType,
} from "./types";
import { AudioSessionManager } from "./utils/audioSessionManager";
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
import {
  computeRmsEnergy,
  createInitialVadState,
  isDuplicateFinalTranscript,
  stepVad,
} from "./utils/voiceLogic";

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
}

type WindowWithSpeech = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

interface WsServerMessage {
  type:
    | "pong"
    | "transcript"
    | "empty_transcript"
    | "token"
    | "audio_pcm"
    | "audio_wav"
    | "audio_clip"
    | "speech_segment"
    | "done"
    | "tts_done"
    | "error";
  turnId?: number;
  text?: string;
  delta?: string;
  fullText?: string;
  data?: string;
  rate?: number;
  audioBase64?: string;
  mimeType?: string;
  reply?: string;
  sources?: GroundedSource[];
  searchNote?: string;
  error?: string;
}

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
  const [isHandsFree, setIsHandsFree] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSuccessFlash, setIsSuccessFlash] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(
    null
  );

  const [chatOpen, setChatOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const figureHostRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const settingsRef = useRef<AppSettings>(settings);
  const isSpeakingRef = useRef(false);
  const isHandsFreeRef = useRef(false);
  const isLoadingRef = useRef(false);
  const successTimerRef = useRef<number | null>(null);

  // Persistent WebSocket & request priority state
  const wsRef = useRef<WebSocket | null>(null);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsPingTimerRef = useRef<number | null>(null);
  const wsBackoffRef = useRef(500);
  const activeTurnIdRef = useRef(0);
  const activeStreamMsgIdRef = useRef<string | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  // Unified AudioSessionManager + TTS request abort ref
  const audioMgrRef = useRef<AudioSessionManager | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);

  // Continuous Listening, VAD & Barge-In refs
  const micStreamRef = useRef<MediaStream | null>(null);
  const vadCtxRef = useRef<AudioContext | null>(null);
  const vadIntervalRef = useRef<number | null>(null);
  const vadStateRef = useRef(createInitialVadState());
  const bargeInFramesRef = useRef(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const interimTextRef = useRef("");
  const lastCommittedRef = useRef({ text: "", at: 0 });
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const suppressNextRecordSendRef = useRef(false);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  useEffect(() => {
    isHandsFreeRef.current = isHandsFree;
  }, [isHandsFree]);

  useEffect(() => {
    isLoadingRef.current = isLoading;
  }, [isLoading]);

  const latestBotMessage = [...messages]
    .reverse()
    .find((m) => m.sender === "bot");

  const status: KaiStatus = isSpeaking
    ? "speaking"
    : isListening
      ? "listening"
      : isLoading
        ? "thinking"
        : latestBotMessage?.isError
          ? "error"
          : isSuccessFlash
            ? "success"
            : "idle";

  const stageCopy = getStageCopy(status, latestBotMessage, liveTranscript);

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

  const triggerSuccessFlash = useCallback(() => {
    if (successTimerRef.current !== null) {
      window.clearTimeout(successTimerRef.current);
    }
    setIsSuccessFlash(true);
    successTimerRef.current = window.setTimeout(() => {
      setIsSuccessFlash(false);
      successTimerRef.current = null;
    }, 1500);
  }, []);

  // Initialize single unified AudioSessionManager once
  if (!audioMgrRef.current) {
    audioMgrRef.current = new AudioSessionManager({
      onSpeakingChange: (speaking, messageId) => {
        setIsSpeaking(speaking);
        setSpeakingMessageId(messageId);
      },
      onAllFinished: () => {
        if (isHandsFreeRef.current) {
          setIsListening(true);
        }
      },
    });
  }

  useEffect(() => {
    audioMgrRef.current?.setRate(settings.speechRate);
  }, [settings.speechRate]);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    const loadVoices = () => {
      audioMgrRef.current?.setVoices(window.speechSynthesis.getVoices());
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    };
  }, []);

  // Real-time 60fps audio-driven Lip Sync without React re-renders
  useEffect(() => {
    const hostEl = figureHostRef.current;
    if (!isSpeaking || !hostEl) {
      if (hostEl) hostEl.style.removeProperty("--mouth-scale");
      return;
    }

    let rafId = 0;
    const updateMouth = () => {
      const amp = audioMgrRef.current?.getOutputAmplitude() ?? 0;
      const scale = 0.72 + amp * 1.15;
      hostEl.style.setProperty("--mouth-scale", scale.toFixed(2));
      rafId = window.requestAnimationFrame(updateMouth);
    };
    rafId = window.requestAnimationFrame(updateMouth);

    return () => {
      window.cancelAnimationFrame(rafId);
      hostEl.style.removeProperty("--mouth-scale");
    };
  }, [isSpeaking]);

  const stopSpeaking = useCallback(() => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    audioMgrRef.current?.stop();
  }, []);

  const speakMessage = useCallback(
    async (
      message: ChatMessage,
      voiceOverride?: VoiceType,
      rateOverride?: SpeechRate
    ) => {
      audioMgrRef.current?.unlockAudio();
      stopSpeaking();
      const targetVoice = voiceOverride ?? settingsRef.current.voiceType;
      const targetRate = rateOverride ?? settingsRef.current.speechRate;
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

        if (controller.signal.aborted) return;

        if (res.ok) {
          const data = (await res.json()) as {
            audioBase64?: string;
            mimeType?: string;
            clips?: Array<{ audioBase64: string; mimeType: string }>;
            fallback?: boolean;
          };
          if (controller.signal.aborted) return;

          if (Array.isArray(data.clips) && data.clips.length > 0) {
            for (const clip of data.clips) {
              audioMgrRef.current?.enqueueAudioClip(
                clip.audioBase64,
                clip.mimeType || "audio/mpeg",
                message.id,
                targetRate
              );
            }
            return;
          }

          if (!data.fallback && data.audioBase64) {
            audioMgrRef.current?.enqueueAudioClip(
              data.audioBase64,
              data.mimeType || "audio/wav",
              message.id,
              targetRate
            );
            return;
          }
        }
      } catch {
        if (controller.signal.aborted) return;
      }

      if (controller.signal.aborted) return;
      audioMgrRef.current?.enqueueBrowserSpeech(
        message.text,
        message.id,
        targetVoice,
        targetRate
      );
    },
    [stopSpeaking]
  );

  // Persistent WebSocket lifecycle with heartbeat, disconnect recovery, and auto-reconnect
  useEffect(() => {
    if (typeof window === "undefined" || !("WebSocket" in window)) {
      return;
    }
    let disposed = false;

    const connectWs = () => {
      if (disposed) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }

      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/voice`);
      wsRef.current = ws;

      ws.onopen = () => {
        wsBackoffRef.current = 500;
        if (wsPingTimerRef.current !== null) {
          window.clearInterval(wsPingTimerRef.current);
        }
        wsPingTimerRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 25000);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as WsServerMessage;
          if (msg.type === "pong") return;

          if (
            typeof msg.turnId === "number" &&
            msg.turnId !== activeTurnIdRef.current
          ) {
            return;
          }

          if (msg.type === "transcript" && msg.text) {
            const userMsg: ChatMessage = {
              id: `user-${Date.now()}`,
              sender: "user",
              text: msg.text,
              timestamp: formatTime(),
            };
            const botMsgId = `bot-${msg.turnId ?? Date.now()}`;
            activeStreamMsgIdRef.current = botMsgId;
            setMessages((prev) => [
              ...prev,
              userMsg,
              {
                id: botMsgId,
                sender: "bot",
                text: "",
                timestamp: formatTime(),
              },
            ]);
            return;
          }

          if (msg.type === "empty_transcript") {
            setIsLoading(false);
            if (isHandsFreeRef.current) setIsListening(true);
            return;
          }

          if (msg.type === "token" && typeof msg.fullText === "string") {
            const targetId = activeStreamMsgIdRef.current;
            if (!targetId) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === targetId ? { ...m, text: msg.fullText || m.text } : m
              )
            );
            return;
          }

          if (msg.type === "audio_pcm" && msg.data) {
            const targetId = activeStreamMsgIdRef.current || `bot-${msg.turnId}`;
            audioMgrRef.current?.schedulePcmChunk(
              msg.data,
              msg.rate || 24000,
              targetId
            );
            return;
          }

          if (
            (msg.type === "audio_clip" || msg.type === "audio_wav") &&
            msg.audioBase64
          ) {
            const targetId = activeStreamMsgIdRef.current || `bot-${msg.turnId}`;
            audioMgrRef.current?.enqueueAudioClip(
              msg.audioBase64,
              msg.mimeType || "audio/wav",
              targetId,
              settingsRef.current.speechRate
            );
            return;
          }

          if (msg.type === "speech_segment" && msg.text) {
            const targetId = activeStreamMsgIdRef.current || `bot-${msg.turnId}`;
            audioMgrRef.current?.enqueueBrowserSpeech(
              msg.text,
              targetId,
              settingsRef.current.voiceType,
              settingsRef.current.speechRate
            );
            return;
          }

          if (msg.type === "done" && msg.reply) {
            setIsLoading(false);
            const targetId = activeStreamMsgIdRef.current;
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetId
                    ? {
                        ...m,
                        text: msg.reply || m.text,
                        sources:
                          Array.isArray(msg.sources) && msg.sources.length > 0
                            ? msg.sources
                            : undefined,
                        note: msg.searchNote,
                      }
                    : m
                )
              );
            }
            activeStreamMsgIdRef.current = null;
            triggerSuccessFlash();
            if (!settingsRef.current.autoSpeak) {
              audioMgrRef.current?.setStreamFinished(true);
            }
            return;
          }

          if (msg.type === "tts_done") {
            audioMgrRef.current?.setStreamFinished(true);
            return;
          }

          if (msg.type === "error") {
            setIsLoading(false);
            audioMgrRef.current?.setStreamFinished(true);
            const targetId = activeStreamMsgIdRef.current;
            activeStreamMsgIdRef.current = null;
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetId
                    ? {
                        ...m,
                        text:
                          msg.error ||
                          "تعذر التواصل مع المساعد حالياً. حاول مرة أخرى.",
                        isError: true,
                      }
                    : m
                )
              );
            }
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        if (wsPingTimerRef.current !== null) {
          window.clearInterval(wsPingTimerRef.current);
          wsPingTimerRef.current = null;
        }
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        // Recover cleanly if a streaming turn was in progress when socket dropped
        if (isLoadingRef.current && activeStreamMsgIdRef.current) {
          const droppedId = activeStreamMsgIdRef.current;
          activeStreamMsgIdRef.current = null;
          setIsLoading(false);
          audioMgrRef.current?.setStreamFinished(true);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === droppedId && !m.text.trim()
                ? {
                    ...m,
                    text: "انقطع الاتصال مؤقتاً أثناء الرد. يتم إعادة الاتصال الآن، حاول مجدداً.",
                    isError: true,
                  }
                : m
            )
          );
        }
        if (!disposed) {
          const delay = wsBackoffRef.current;
          wsBackoffRef.current = Math.min(wsBackoffRef.current * 2, 5000);
          wsReconnectTimerRef.current = window.setTimeout(connectWs, delay);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const handleOnline = () => {
      wsBackoffRef.current = 500;
      if (wsReconnectTimerRef.current !== null) {
        window.clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = null;
      }
      connectWs();
    };

    connectWs();
    window.addEventListener("online", handleOnline);

    return () => {
      disposed = true;
      window.removeEventListener("online", handleOnline);
      if (wsReconnectTimerRef.current !== null) {
        window.clearTimeout(wsReconnectTimerRef.current);
      }
      if (wsPingTimerRef.current !== null) {
        window.clearInterval(wsPingTimerRef.current);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [triggerSuccessFlash]);

  const cancelOngoingTurn = useCallback(() => {
    stopSpeaking();
    activeStreamMsgIdRef.current = null;
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: "cancel", turnId: activeTurnIdRef.current })
      );
    }
  }, [stopSpeaking]);

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;

      const now = Date.now();
      if (
        isDuplicateFinalTranscript(
          lastCommittedRef.current.text,
          lastCommittedRef.current.at,
          text,
          now
        )
      ) {
        return;
      }
      lastCommittedRef.current = { text, at: now };

      audioMgrRef.current?.unlockAudio();
      cancelOngoingTurn();
      setIsSuccessFlash(false);
      setQuickMenuOpen(false);
      setLiveTranscript("");
      interimTextRef.current = "";

      const turnId = ++activeTurnIdRef.current;
      const historySnapshot = buildApiHistory(messagesRef.current);

      const userMsg: ChatMessage = {
        id: `user-${turnId}`,
        sender: "user",
        text,
        timestamp: formatTime(),
      };

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setMessages((prev) => [
          ...prev,
          userMsg,
          {
            id: `err-${turnId}`,
            sender: "bot",
            text: "أنت غير متصل بالإنترنت حالياً. يرجى التحقق من الشبكة والمحاولة مرة أخرى.",
            timestamp: formatTime(),
            isError: true,
          },
        ]);
        return;
      }

      // Primary path: persistent WebSocket streaming LLM + sentence-by-sentence TTS
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        const botMsgId = `bot-${turnId}`;
        activeStreamMsgIdRef.current = botMsgId;
        audioMgrRef.current?.setStreamFinished(!settingsRef.current.autoSpeak);

        setMessages((prev) => [
          ...prev,
          userMsg,
          {
            id: botMsgId,
            sender: "bot",
            text: "",
            timestamp: formatTime(),
          },
        ]);
        setIsLoading(true);
        setIsListening(false);

        wsRef.current.send(
          JSON.stringify({
            type: "ask",
            turnId,
            message: text,
            history: historySnapshot,
            useSearch: settingsRef.current.useSearch,
            voiceType: settingsRef.current.voiceType,
            autoSpeak: settingsRef.current.autoSpeak,
          })
        );
        return;
      }

      // HTTP Fallback path if WebSocket is reconnecting
      setMessages((prev) => [...prev, userMsg]);
      setIsLoading(true);
      setIsListening(false);
      const controller = new AbortController();
      chatAbortRef.current = controller;

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            message: text,
            history: historySnapshot,
            useSearch: settingsRef.current.useSearch,
          }),
        });

        if (controller.signal.aborted || activeTurnIdRef.current !== turnId) {
          return;
        }

        const data = (await res.json()) as {
          reply?: string;
          sources?: Array<{ title: string; uri: string }>;
          searchNote?: string;
          error?: string;
        };

        if (!res.ok || !data.reply) {
          const errorMsg: ChatMessage = {
            id: `err-${turnId}`,
            sender: "bot",
            text:
              data.error ||
              "تعذر الاتصال بالمساعد حالياً. تأكد من الاتصال ثم أعد المحاولة.",
            timestamp: formatTime(),
            isError: true,
          };
          setMessages((prev) => [...prev, errorMsg]);
          return;
        }

        const botMsg: ChatMessage = {
          id: `bot-${turnId}`,
          sender: "bot",
          text: data.reply,
          timestamp: formatTime(),
          sources:
            Array.isArray(data.sources) && data.sources.length > 0
              ? data.sources
              : undefined,
          note: data.searchNote,
        };

        setMessages((prev) => [...prev, botMsg]);
        triggerSuccessFlash();

        if (settingsRef.current.autoSpeak) {
          void speakMessage(botMsg);
        } else if (isHandsFreeRef.current) {
          setIsListening(true);
        }
      } catch {
        if (controller.signal.aborted || activeTurnIdRef.current !== turnId) {
          return;
        }
        const networkErrorMsg: ChatMessage = {
          id: `err-${turnId}`,
          sender: "bot",
          text: "حدث انقطاع في الشبكة أثناء التواصل مع الخادم. حاول مرة أخرى.",
          timestamp: formatTime(),
          isError: true,
        };
        setMessages((prev) => [...prev, networkErrorMsg]);
      } finally {
        if (activeTurnIdRef.current === turnId) {
          setIsLoading(false);
        }
      }
    },
    [cancelOngoingTurn, speakMessage, triggerSuccessFlash]
  );

  const stopVoiceSession = useCallback(() => {
    isHandsFreeRef.current = false;
    setIsHandsFree(false);
    setIsListening(false);
    setLiveTranscript("");
    interimTextRef.current = "";

    if (vadIntervalRef.current !== null) {
      window.clearInterval(vadIntervalRef.current);
      vadIntervalRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    }
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      suppressNextRecordSendRef.current = true;
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current = null;
    }
    if (vadCtxRef.current && vadCtxRef.current.state !== "closed") {
      void vadCtxRef.current.close().catch(() => {});
      vadCtxRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (successTimerRef.current !== null) {
        window.clearTimeout(successTimerRef.current);
      }
      stopVoiceSession();
      cancelOngoingTurn();
      audioMgrRef.current?.dispose();
    };
  }, [cancelOngoingTurn, stopVoiceSession]);

  const sendCompressedVoiceBlob = useCallback(
    (audioBlob: Blob) => {
      if (audioBlob.size < 600) return;
      const reader = new FileReader();
      reader.onloadend = async () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const base64 = result.split(",")[1];
        if (!base64) return;

        const turnId = ++activeTurnIdRef.current;
        audioMgrRef.current?.setStreamFinished(!settingsRef.current.autoSpeak);
        setIsLoading(true);
        setIsListening(false);

        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: "transcribe_ask",
              turnId,
              audioBase64: base64,
              mimeType: audioBlob.type || "audio/webm",
              history: buildApiHistory(messagesRef.current),
              useSearch: settingsRef.current.useSearch,
              voiceType: settingsRef.current.voiceType,
              autoSpeak: settingsRef.current.autoSpeak,
            })
          );
          return;
        }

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
          } else {
            setIsLoading(false);
            if (isHandsFreeRef.current) setIsListening(true);
          }
        } catch {
          setIsLoading(false);
          if (isHandsFreeRef.current) setIsListening(true);
        }
      };
      reader.readAsDataURL(audioBlob);
    },
    [handleSendMessage]
  );

  const reportMicError = useCallback(
    (reason: string) => {
      stopVoiceSession();
      setMessages((prev) => [
        ...prev,
        {
          id: `mic-err-${Date.now()}`,
          sender: "bot",
          text: reason,
          timestamp: formatTime(),
          isError: true,
        },
      ]);
    },
    [stopVoiceSession]
  );

  const handleToggleMic = useCallback(async () => {
    audioMgrRef.current?.unlockAudio();
    if (isHandsFreeRef.current || isListening) {
      stopVoiceSession();
      return;
    }

    cancelOngoingTurn();
    isHandsFreeRef.current = true;
    setIsHandsFree(true);
    setIsListening(true);

    const SpeechRec =
      (window as WindowWithSpeech).SpeechRecognition ||
      (window as WindowWithSpeech).webkitSpeechRecognition;

    let micPermissionDenied = false;

    // Open persistent echo-cancelled microphone stream for VAD & barge-in detection
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        if (!isHandsFreeRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;

        const vadCtx = new AudioContext();
        vadCtxRef.current = vadCtx;
        const source = vadCtx.createMediaStreamSource(stream);
        const analyser = vadCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const timeDomain = new Float32Array(analyser.fftSize);
        vadStateRef.current = createInitialVadState();
        bargeInFramesRef.current = 0;

        vadIntervalRef.current = window.setInterval(() => {
          if (!isHandsFreeRef.current) return;
          analyser.getFloatTimeDomainData(timeDomain);
          const rms = computeRmsEnergy(timeDomain);
          const step = stepVad(vadStateRef.current, rms, Date.now(), {
            isAssistantSpeaking: isSpeakingRef.current,
          });
          vadStateRef.current = step.state;

          // Instant Barge-In: user speaks over assistant audio
          if (step.bargeIn) {
            bargeInFramesRef.current += 1;
            if (bargeInFramesRef.current >= 2) {
              bargeInFramesRef.current = 0;
              cancelOngoingTurn();
              setIsLoading(false);
              setIsListening(true);
            }
          } else {
            bargeInFramesRef.current = 0;
          }

          // End-of-speech auto-commit
          if (step.shouldCommit && !isSpeakingRef.current) {
            if (SpeechRec && interimTextRef.current.trim()) {
              const spoken = interimTextRef.current.trim();
              interimTextRef.current = "";
              setLiveTranscript("");
              void handleSendMessage(spoken);
            } else if (
              !SpeechRec &&
              mediaRecorderRef.current &&
              mediaRecorderRef.current.state === "recording"
            ) {
              suppressNextRecordSendRef.current = false;
              mediaRecorderRef.current.stop();
            }
          }
        }, 70);
      } catch (err) {
        const errName = err instanceof Error ? err.name : "";
        if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
          micPermissionDenied = true;
        }
      }
    }

    if (micPermissionDenied && !SpeechRec) {
      reportMicError(
        "تم رفض إذن الميكروفون. يرجى السماح بالوصول إلى الميكروفون من إعدادات المتصفح ثم المحاولة مجدداً."
      );
      return;
    }

    if (SpeechRec) {
      const startRecognition = () => {
        if (!isHandsFreeRef.current) return;
        const recognition = new SpeechRec();
        recognition.lang = "ar-SA";
        recognition.continuous = true;
        recognition.interimResults = true;

        recognition.onstart = () => {
          if (isHandsFreeRef.current && !isSpeakingRef.current) {
            setIsListening(true);
          }
        };

        recognition.onspeechstart = () => {
          if (isSpeakingRef.current) {
            cancelOngoingTurn();
            setIsLoading(false);
            setIsListening(true);
          }
        };

        recognition.onresult = (event) => {
          let finalTranscript = "";
          let interimTranscript = "";
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const resItem = event.results[i];
            if (resItem.isFinal) {
              finalTranscript += resItem[0].transcript;
            } else {
              interimTranscript += resItem[0].transcript;
            }
          }

          if (interimTranscript.trim()) {
            if (isSpeakingRef.current) {
              cancelOngoingTurn();
              setIsLoading(false);
              setIsListening(true);
            }
            interimTextRef.current = interimTranscript.trim();
            setLiveTranscript(interimTranscript.trim());
          }

          if (finalTranscript.trim()) {
            interimTextRef.current = "";
            setLiveTranscript("");
            void handleSendMessage(finalTranscript.trim());
          }
        };

        recognition.onerror = (ev) => {
          const code = ev?.error;
          if (code === "not-allowed" || code === "service-not-allowed") {
            reportMicError(
              "تم رفض صلاحية الميكروفون. يرجى تفعيل إذن الميكروفون في المتصفح للمحادثة الصوتية."
            );
          } else if (code === "audio-capture") {
            reportMicError(
              "تعذر العثور على ميكروفون متصل أو نشط على هذا الجهاز."
            );
          }
        };

        recognition.onend = () => {
          if (isHandsFreeRef.current) {
            window.setTimeout(() => {
              if (isHandsFreeRef.current) {
                startRecognition();
              }
            }, 120);
          } else {
            setIsListening(false);
          }
        };

        recognitionRef.current = recognition;
        try {
          recognition.start();
        } catch {
          // Ignore already-started race
        }
      };

      startRecognition();
      return;
    }

    // Compressed MediaRecorder fallback driven automatically by VAD silence detection
    if (micStreamRef.current) {
      const startCompressedRecorder = () => {
        const stream = micStreamRef.current;
        if (!stream || !isHandsFreeRef.current) return;

        const preferredMime = MediaRecorder.isTypeSupported(
          "audio/webm;codecs=opus"
        )
          ? "audio/webm;codecs=opus"
          : "audio/webm";
        const recorder = new MediaRecorder(stream, {
          mimeType: preferredMime,
          audioBitsPerSecond: 16000,
        });
        audioChunksRef.current = [];
        suppressNextRecordSendRef.current = false;

        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
        };

        recorder.onstop = () => {
          const blob = new Blob(audioChunksRef.current, {
            type: recorder.mimeType || preferredMime,
          });
          audioChunksRef.current = [];
          if (!suppressNextRecordSendRef.current && blob.size > 0) {
            sendCompressedVoiceBlob(blob);
          }
          if (isHandsFreeRef.current) {
            window.setTimeout(() => {
              if (isHandsFreeRef.current && !isSpeakingRef.current) {
                startCompressedRecorder();
              }
            }, 150);
          }
        };

        mediaRecorderRef.current = recorder;
        recorder.start();
      };

      startCompressedRecorder();
    } else {
      reportMicError(
        "المتصفح الحالي لا يدعم الالتقاط الصوتي أو لم يتم منح إذن الميكروفون."
      );
    }
  }, [
    cancelOngoingTurn,
    handleSendMessage,
    isListening,
    reportMicError,
    sendCompressedVoiceBlob,
    stopVoiceSession,
  ]);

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
      cancelOngoingTurn();
      if (isHandsFreeRef.current) {
        setIsListening(true);
      }
      return;
    }
    void handleToggleMic();
  };

  const handleKeyboardFocus = () => {
    setControlsCollapsed(false);
    inputRef.current?.focus();
  };

  const handleClearChat = () => {
    cancelOngoingTurn();
    setMessages([createWelcomeMessage()]);
  };

  return (
    <main
      style={backdropStyle}
      onPointerDown={() => audioMgrRef.current?.unlockAudio()}
      className="relative min-h-dvh w-full overflow-x-hidden overflow-y-auto text-white select-none"
    >
      {/* Bottom cinematic contrast scrim */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[linear-gradient(transparent_45%,rgba(0,0,0,0.38)_76%,rgba(0,0,0,0.88)_100%)]"
      />

      {/* Centered mobile-faithful stage across full-bleed viewport */}
      <div className="relative z-10 mx-auto flex min-h-dvh w-full max-w-[560px] flex-col justify-between px-4 pt-3 pb-4 sm:pt-4 sm:pb-5">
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
          <CompanionFigure
            form={settings.characterForm}
            status={status}
            figureRef={figureHostRef}
          />
        </div>

        {/* Bottom Controls Stack */}
        <div className="flex flex-col items-center">
          {/* Greeting & dynamic reply subtitle */}
          <h1 className="text-[20px] sm:text-[22px] font-bold text-center drop-shadow-[0_1px_6px_rgba(0,0,0,0.65)]">
            {stageCopy.title}
          </h1>
          <p
            data-testid="stage-subtitle"
            className="mt-1 max-w-[440px] text-center text-[14px] sm:text-[15px] leading-relaxed text-white/80 line-clamp-2 sm:line-clamp-3 drop-shadow-[0_1px_6px_rgba(0,0,0,0.65)]"
          >
            {stageCopy.subtitle}
          </p>

          {latestBotMessage &&
            latestBotMessage.id !== "welcome-kai" &&
            !latestBotMessage.isError &&
            latestBotMessage.text.trim().length > 0 && (
              <div className="mt-1.5 flex max-w-full flex-nowrap items-center justify-start sm:justify-center gap-2 overflow-x-auto px-1">
                <button
                  type="button"
                  onClick={() => setChatOpen(true)}
                  className="shrink-0 whitespace-nowrap text-xs font-medium text-sky-300 hover:text-sky-200 underline underline-offset-4 cursor-pointer"
                >
                  عرض الرد بالكامل
                </button>
                {latestBotMessage.sources?.slice(0, 2).map((src) => (
                  <a
                    key={src.uri}
                    href={src.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/15 bg-black/35 px-2.5 py-1 text-[11px] font-medium text-white/90 hover:border-sky-400 hover:text-sky-200 transition-colors"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="max-w-[130px] sm:max-w-[160px] truncate">{src.title}</span>
                  </a>
                ))}
              </div>
            )}

          {/* Three Circular Action Buttons */}
          {!controlsCollapsed && (
            <div className="mt-3.5 sm:mt-4 flex items-center justify-center gap-5 sm:gap-6">
              <button
                type="button"
                aria-label={
                  settings.autoSpeak ? "كتم مكبّر الصوت" : "تشغيل مكبّر الصوت"
                }
                aria-pressed={settings.autoSpeak}
                onClick={() => {
                  audioMgrRef.current?.unlockAudio();
                  setSettings((prev) => {
                    if (prev.autoSpeak) stopSpeaking();
                    return { ...prev, autoSpeak: !prev.autoSpeak };
                  });
                }}
                className={`grid h-[60px] w-[60px] sm:h-[68px] sm:w-[68px] place-items-center rounded-full bg-[rgba(40,52,70,0.88)] text-white transition-all hover:bg-[rgba(50,65,88,0.95)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-white ${
                  settings.autoSpeak ? "opacity-100" : "opacity-50"
                }`}
              >
                {settings.autoSpeak ? (
                  <Volume2 className="h-[24px] w-[24px] sm:h-[26px] sm:w-[26px]" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-[24px] w-[24px] sm:h-[26px] sm:w-[26px]" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                aria-label={
                  isHandsFree || isListening ? "إيقاف الاستماع" : "ابدأ التحدث"
                }
                aria-pressed={isHandsFree || isListening}
                onClick={() => void handleToggleMic()}
                className={`grid h-[78px] w-[78px] sm:h-[90px] sm:w-[90px] place-items-center rounded-full bg-[#1f8bff] text-white transition-transform hover:scale-[1.03] active:scale-[0.97] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-white ${
                  isHandsFree || isListening || isSpeaking
                    ? "animate-voice-pulse"
                    : ""
                }`}
              >
                <Mic className="h-[30px] w-[30px] sm:h-[34px] sm:w-[34px]" aria-hidden="true" />
              </button>

              <button
                type="button"
                aria-label="لوحة المفاتيح"
                onClick={handleKeyboardFocus}
                className="grid h-[60px] w-[60px] sm:h-[68px] sm:w-[68px] place-items-center rounded-full bg-[rgba(40,52,70,0.88)] text-white transition-colors hover:bg-[rgba(50,65,88,0.95)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-white"
              >
                <Keyboard className="h-[24px] w-[24px] sm:h-[26px] sm:w-[26px]" aria-hidden="true" />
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
                isHandsFree || isListening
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
