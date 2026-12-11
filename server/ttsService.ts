import type { GoogleGenAI } from "@google/genai";
import { cleanSpeechText } from "../src/utils/voiceLogic.ts";

export type TtsCacheEntry =
  | { kind: "clip"; audioBase64: string; mimeType: "audio/wav" | "audio/mpeg" }
  | { kind: "pcm"; chunks: string[]; rate: 24000 };

export interface AudioClipPayload {
  audioBase64: string;
  mimeType: "audio/wav" | "audio/mpeg";
}

const GEMINI_TTS_MODELS = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
] as const;

const COOLDOWN_MS = 15 * 60 * 1000;
const ttsCache = new Map<string, TtsCacheEntry>();
const modelBlockedUntil = new Map<string, number>();

function setTtsCache(key: string, entry: TtsCacheEntry) {
  if (ttsCache.size >= 80) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey) ttsCache.delete(oldestKey);
  }
  ttsCache.set(key, entry);
}

function isModelBlocked(model: string): boolean {
  const until = modelBlockedUntil.get(model) ?? 0;
  return Date.now() < until;
}

function markModelBlocked(model: string) {
  modelBlockedUntil.set(model, Date.now() + COOLDOWN_MS);
}

function isQuotaOrAuthError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return (
    raw.includes("429") ||
    raw.includes("RESOURCE_EXHAUSTED") ||
    raw.includes("403")
  );
}

export function getTtsHealth() {
  const availableGeminiModel =
    GEMINI_TTS_MODELS.find((m) => !isModelBlocked(m)) ?? null;
  const maxBlockedUntil = Math.max(
    0,
    ...GEMINI_TTS_MODELS.map((m) => modelBlockedUntil.get(m) ?? 0)
  );
  return {
    cacheEntries: ttsCache.size,
    quotaCooldownActive: availableGeminiModel === null,
    quotaCooldownRemainingSec: Math.max(
      0,
      Math.ceil((maxBlockedUntil - Date.now()) / 1000)
    ),
    activeModel: availableGeminiModel ?? "arabic-mp3-fallback",
    models: [...GEMINI_TTS_MODELS],
    voices: {
      male: "Puck",
      female: "Kore",
    },
  };
}

function getVoiceConfig(voiceType: "male" | "female") {
  const voiceName = voiceType === "female" ? "Kore" : "Puck";
  const stylePrompt =
    voiceType === "female"
      ? "Warm, clear, natural Arabic female assistant voice"
      : "Warm, clear, friendly Arabic young male assistant voice";
  return { voiceName, stylePrompt };
}

export function splitArabicTtsChunks(
  text: string,
  maxLen: number = 170
): string[] {
  const clean = cleanSpeechText(text);
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks: string[] = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    const windowSlice = remaining.slice(0, maxLen);
    let splitIdx = -1;

    for (const sep of [". ", "؟ ", "! ", "، ", "؛ ", " "]) {
      const idx = windowSlice.lastIndexOf(sep);
      if (idx >= Math.floor(maxLen * 0.4)) {
        splitIdx = idx + sep.length;
        break;
      }
    }

    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }

    const piece = remaining.slice(0, splitIdx).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

async function fetchArabicMp3Chunk(
  chunkText: string,
  signal?: AbortSignal
): Promise<AudioClipPayload | null> {
  const cacheKey = `mp3:${chunkText}`;
  const cached = ttsCache.get(cacheKey);
  if (cached?.kind === "clip") {
    return { audioBase64: cached.audioBase64, mimeType: cached.mimeType };
  }

  const timeoutSignal = AbortSignal.timeout(4500);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
    chunkText
  )}&tl=ar&client=tw-ob`;

  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    },
    signal: combinedSignal,
  });

  if (!response.ok) {
    return null;
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength < 256) {
    return null;
  }

  const payload: AudioClipPayload = {
    audioBase64: Buffer.from(arrayBuffer).toString("base64"),
    mimeType: "audio/mpeg",
  };
  setTtsCache(cacheKey, { kind: "clip", ...payload });
  return payload;
}

async function synthesizeArabicMp3Fallback(
  cleanText: string,
  signal?: AbortSignal
): Promise<AudioClipPayload[]> {
  const chunks = splitArabicTtsChunks(cleanText, 170).slice(0, 6);
  const clips: AudioClipPayload[] = [];

  for (const chunk of chunks) {
    if (signal?.aborted) break;
    try {
      const clip = await fetchArabicMp3Chunk(chunk, signal);
      if (clip) clips.push(clip);
    } catch {
      // Stop on network/abort error and return whatever succeeded
      break;
    }
  }
  return clips;
}

export async function synthesizeUnaryTts(
  ttsAi: GoogleGenAI | null,
  rawText: string,
  voiceType: "male" | "female"
): Promise<
  | {
      audioBase64: string;
      mimeType: "audio/wav" | "audio/mpeg";
      clips?: AudioClipPayload[];
      fallback?: false;
    }
  | { fallback: true; reason: string }
> {
  const cleanText = cleanSpeechText(rawText).slice(0, 700);
  if (!cleanText) {
    return { fallback: true, reason: "empty_text" };
  }

  const cacheKey = `${voiceType}:${cleanText}`;
  const cached = ttsCache.get(cacheKey);
  if (cached?.kind === "clip") {
    return { audioBase64: cached.audioBase64, mimeType: cached.mimeType };
  }

  if (ttsAi) {
    const { voiceName, stylePrompt } = getVoiceConfig(voiceType);
    for (const model of GEMINI_TTS_MODELS) {
      if (isModelBlocked(model)) continue;

      try {
        const response = await ttsAi.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: cleanText,
                  speechMetadata: { style: stylePrompt },
                },
              ],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        });

        const audioBase64 =
          response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

        if (audioBase64) {
          const payload: AudioClipPayload = {
            audioBase64,
            mimeType: "audio/wav",
          };
          setTtsCache(cacheKey, { kind: "clip", ...payload });
          return payload;
        }
      } catch (err) {
        if (isQuotaOrAuthError(err)) {
          markModelBlocked(model);
          console.warn(
            `TTS quota limit reached on ${model}; trying fallback voice engine.`
          );
          continue;
        }
        console.warn(`TTS unavailable on ${model}; trying fallback.`);
      }
    }
  }

  // Server-side Arabic MP3 fallback ensures audible speech even without OS Arabic voices
  const mp3Clips = await synthesizeArabicMp3Fallback(cleanText);
  if (mp3Clips.length > 0) {
    return {
      audioBase64: mp3Clips[0].audioBase64,
      mimeType: mp3Clips[0].mimeType,
      clips: mp3Clips,
    };
  }

  return {
    fallback: true,
    reason: ttsAi ? "unavailable" : "missing_key",
  };
}

export interface StreamSegmentHandlers {
  onAudioClip: (
    seq: number,
    cleanText: string,
    audioBase64: string,
    mimeType: "audio/wav" | "audio/mpeg"
  ) => void;
  onPcmChunk: (seq: number, pcmBase64: string, rate: number) => void;
  onBrowserFallback: (seq: number, cleanText: string) => void;
}

export async function generateStreamingTtsSegment(
  ttsAi: GoogleGenAI | null,
  seq: number,
  rawSegmentText: string,
  voiceType: "male" | "female",
  signal: AbortSignal,
  handlers: StreamSegmentHandlers
): Promise<void> {
  if (signal.aborted) return;

  const cleanText = cleanSpeechText(rawSegmentText).slice(0, 320);
  if (!cleanText) return;

  const cacheKey = `${voiceType}:${cleanText}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    if (cached.kind === "clip") {
      handlers.onAudioClip(seq, cleanText, cached.audioBase64, cached.mimeType);
      return;
    }
    for (const chunk of cached.chunks) {
      if (signal.aborted) return;
      handlers.onPcmChunk(seq, chunk, cached.rate);
    }
    return;
  }

  if (ttsAi) {
    const { voiceName, stylePrompt } = getVoiceConfig(voiceType);
    for (const model of GEMINI_TTS_MODELS) {
      if (signal.aborted) return;
      if (isModelBlocked(model)) continue;

      try {
        const stream = await ttsAi.models.generateContentStream({
          model,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: cleanText,
                  speechMetadata: { style: stylePrompt },
                },
              ],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        });

        const recordedPcmChunks: string[] = [];
        for await (const chunk of stream) {
          if (signal.aborted) return;
          const pcmBase64 =
            chunk.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (pcmBase64) {
            recordedPcmChunks.push(pcmBase64);
            handlers.onPcmChunk(seq, pcmBase64, 24000);
          }
        }

        if (recordedPcmChunks.length > 0 && !signal.aborted) {
          setTtsCache(cacheKey, {
            kind: "pcm",
            chunks: recordedPcmChunks,
            rate: 24000,
          });
          return;
        }
      } catch (err) {
        if (signal.aborted) return;
        if (isQuotaOrAuthError(err)) {
          markModelBlocked(model);
          console.warn(
            `TTS stream quota reached on ${model}; trying fallback voice engine.`
          );
          continue;
        }
        console.warn(`TTS stream unavailable on ${model}; trying fallback.`);
      }
    }
  }

  if (signal.aborted) return;

  const mp3Clips = await synthesizeArabicMp3Fallback(cleanText, signal);
  if (signal.aborted) return;

  if (mp3Clips.length > 0) {
    for (const clip of mp3Clips) {
      if (signal.aborted) return;
      handlers.onAudioClip(seq, cleanText, clip.audioBase64, clip.mimeType);
    }
    return;
  }

  handlers.onBrowserFallback(seq, cleanText);
}
