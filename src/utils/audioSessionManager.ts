import type { SpeechRate, VoiceType } from "../types";
import { cleanSpeechText } from "./voiceLogic";

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface AudioSessionCallbacks {
  onSpeakingChange: (speaking: boolean, messageId: string | null) => void;
  onAllFinished: () => void;
}

export class AudioSessionManager {
  private callbacks: AudioSessionCallbacks;
  private speechRate: SpeechRate = 1.1;
  private streamTtsFinished = true;

  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserData: Float32Array<ArrayBuffer> | null = null;
  private pcmNextStartTime = 0;
  private pcmSources = new Set<AudioBufferSourceNode>();
  private unlockedOnce = false;

  private clipQueue: Array<{
    audioBase64: string;
    mimeType: string;
    messageId: string;
    rate: SpeechRate;
  }> = [];
  private isClipPlaying = false;
  private htmlAudio: HTMLAudioElement | null = null;
  private clipWatchdogTimer: number | null = null;

  private browserQueue: Array<{
    text: string;
    messageId: string;
    voice: VoiceType;
    rate: SpeechRate;
  }> = [];
  private isBrowserSpeaking = false;
  private browserStartedAt = 0;
  private browserWatchdogTimer: number | null = null;
  private browserDelayTimer: number | null = null;
  private lastCancelAt = 0;
  private voices: SpeechSynthesisVoice[] = [];
  private activeMessageId: string | null = null;

  constructor(callbacks: AudioSessionCallbacks) {
    this.callbacks = callbacks;
  }

  public setVoices(voices: SpeechSynthesisVoice[]) {
    this.voices = voices;
  }

  public setRate(rate: SpeechRate) {
    this.speechRate = rate;
    if (this.htmlAudio) {
      this.htmlAudio.playbackRate = rate;
    }
    this.pcmSources.forEach((src) => {
      try {
        src.playbackRate.value = rate;
      } catch {
        // Ignore ended nodes
      }
    });
  }

  public setStreamFinished(finished: boolean) {
    this.streamTtsFinished = finished;
    this.syncIdleState();
  }

  public isActive(): boolean {
    return (
      this.isBrowserSpeaking ||
      this.browserQueue.length > 0 ||
      this.isClipPlaying ||
      this.clipQueue.length > 0 ||
      this.pcmSources.size > 0
    );
  }

  private ensureAudioGraph(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const Ctx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) return null;

    if (!this.audioCtx || this.audioCtx.state === "closed") {
      // Use native hardware sampleRate so mobile/Bluetooth devices never fail or mute
      this.audioCtx = new Ctx();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.connect(this.audioCtx.destination);
      this.analyserData = new Float32Array(
        new ArrayBuffer(this.analyser.fftSize * 4)
      );
      this.pcmNextStartTime = 0;
      this.unlockedOnce = false;
    }

    if (this.audioCtx.state === "suspended") {
      void this.audioCtx.resume().catch(() => {});
    }

    return this.audioCtx;
  }

  /**
   * Unlocks Web Audio synchronously inside user gestures so iOS Safari, Android Chrome,
   * and desktop browsers play streamed PCM and audio clips immediately when tokens arrive.
   */
  public unlockAudio() {
    if (typeof window === "undefined") return;
    try {
      const ctx = this.ensureAudioGraph();
      if (ctx && !this.unlockedOnce) {
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 22050);
        const src = ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ctx.destination);
        src.start(0);
        this.unlockedOnce = true;
      }
      if ("speechSynthesis" in window && this.voices.length === 0) {
        this.voices = window.speechSynthesis.getVoices();
      }
    } catch {
      // AudioContext unavailable in restricted headless environment
    }
  }

  /**
   * Returns normalized real-time vocal energy [0..1] for mouth Lip Sync.
   */
  public getOutputAmplitude(): number {
    if (!this.isActive()) return 0;

    if (this.analyser && this.analyserData && this.pcmSources.size > 0) {
      this.analyser.getFloatTimeDomainData(this.analyserData);
      let sumSq = 0;
      for (let i = 0; i < this.analyserData.length; i++) {
        const s = this.analyserData[i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / this.analyserData.length);
      return Math.min(1, rms * 4.4);
    }

    if (this.isBrowserSpeaking || this.isClipPlaying) {
      const t = performance.now() * 0.014;
      const pulse = 0.45 + 0.35 * Math.sin(t) + 0.2 * Math.sin(t * 2.3);
      return Math.max(0.12, Math.min(1, pulse));
    }

    return 0;
  }

  private syncIdleState() {
    if (!this.isActive() && this.streamTtsFinished) {
      this.activeMessageId = null;
      this.callbacks.onSpeakingChange(false, null);
      this.callbacks.onAllFinished();
    }
  }

  public stop() {
    this.streamTtsFinished = true;
    this.browserQueue = [];
    this.isBrowserSpeaking = false;
    this.clipQueue = [];
    this.isClipPlaying = false;
    this.activeMessageId = null;

    if (this.browserWatchdogTimer !== null) {
      window.clearTimeout(this.browserWatchdogTimer);
      this.browserWatchdogTimer = null;
    }
    if (this.browserDelayTimer !== null) {
      window.clearTimeout(this.browserDelayTimer);
      this.browserDelayTimer = null;
    }
    if (this.clipWatchdogTimer !== null) {
      window.clearTimeout(this.clipWatchdogTimer);
      this.clipWatchdogTimer = null;
    }

    if (this.htmlAudio) {
      this.htmlAudio.onended = null;
      this.htmlAudio.onerror = null;
      this.htmlAudio.pause();
      this.htmlAudio.src = "";
      this.htmlAudio = null;
    }

    this.pcmSources.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped sources
      }
    });
    this.pcmSources.clear();
    this.pcmNextStartTime = 0;

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
        this.lastCancelAt = Date.now();
      }
    }

    this.callbacks.onSpeakingChange(false, null);
  }

  public dispose() {
    this.stop();
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.analyser = null;
      this.analyserData = null;
    }
  }

  public schedulePcmChunk(
    base64Pcm: string,
    sampleRate: number,
    messageId: string
  ) {
    try {
      const ctx = this.ensureAudioGraph();
      if (!ctx) {
        this.syncIdleState();
        return;
      }

      const bytes = decodeBase64ToBytes(base64Pcm);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount <= 0) return;

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const floatSamples = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        floatSamples[i] = view.getInt16(i * 2, true) / 32768;
      }

      const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
      buffer.copyToChannel(floatSamples, 0);

      const startBuffer = () => {
        if (!this.audioCtx || this.audioCtx.state === "closed") return;
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = this.speechRate;
        source.connect(this.analyser || ctx.destination);

        const startAt = Math.max(ctx.currentTime + 0.025, this.pcmNextStartTime);
        const scaledDuration = buffer.duration / this.speechRate;
        this.pcmNextStartTime = startAt + scaledDuration;

        this.pcmSources.add(source);
        this.activeMessageId = messageId;
        this.callbacks.onSpeakingChange(true, messageId);

        source.onended = () => {
          this.pcmSources.delete(source);
          try {
            source.disconnect();
          } catch {
            // Ignore disconnect error
          }
          this.syncIdleState();
        };

        source.start(startAt);
      };

      if (ctx.state === "suspended") {
        void ctx
          .resume()
          .then(startBuffer)
          .catch(() => {
            startBuffer();
          });
      } else {
        startBuffer();
      }
    } catch {
      this.syncIdleState();
    }
  }

  public enqueueWav(
    audioBase64: string,
    messageId: string,
    rate: SpeechRate = this.speechRate
  ) {
    this.enqueueAudioClip(audioBase64, "audio/wav", messageId, rate);
  }

  public enqueueAudioClip(
    audioBase64: string,
    mimeType: string,
    messageId: string,
    rate: SpeechRate = this.speechRate
  ) {
    this.clipQueue.push({
      audioBase64,
      mimeType: mimeType || "audio/wav",
      messageId,
      rate,
    });
    this.pumpClipQueue();
  }

  private pumpClipQueue() {
    if (this.isClipPlaying || this.clipQueue.length === 0) {
      this.syncIdleState();
      return;
    }
    const nextItem = this.clipQueue.shift();
    if (!nextItem) {
      this.syncIdleState();
      return;
    }

    this.isClipPlaying = true;
    this.activeMessageId = nextItem.messageId;
    this.callbacks.onSpeakingChange(true, nextItem.messageId);

    const ctx = this.ensureAudioGraph();
    if (ctx) {
      try {
        const bytes = decodeBase64ToBytes(nextItem.audioBase64);
        const ab = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(ab).set(bytes);

        const playDecoded = async () => {
          if (ctx.state === "suspended") {
            await ctx.resume().catch(() => {});
          }
          const decoded = await ctx.decodeAudioData(ab);
          if (!this.isClipPlaying || this.activeMessageId !== nextItem.messageId) {
            return;
          }
          const source = ctx.createBufferSource();
          source.buffer = decoded;
          source.playbackRate.value = nextItem.rate;
          source.connect(this.analyser || ctx.destination);
          this.pcmSources.add(source);

          const startAt = Math.max(ctx.currentTime + 0.015, this.pcmNextStartTime);
          this.pcmNextStartTime = startAt + decoded.duration / nextItem.rate;

          source.onended = () => {
            this.pcmSources.delete(source);
            try {
              source.disconnect();
            } catch {
              // Ignore disconnect error
            }
            if (this.activeMessageId === nextItem.messageId) {
              this.isClipPlaying = false;
              this.pumpClipQueue();
            }
          };
          source.start(startAt);
        };

        void playDecoded().catch(() => {
          if (this.isClipPlaying && this.activeMessageId === nextItem.messageId) {
            this.playClipViaHtmlAudio(nextItem);
          }
        });
        return;
      } catch {
        // Fallback to HTMLAudioElement below
      }
    }

    this.playClipViaHtmlAudio(nextItem);
  }

  private playClipViaHtmlAudio(item: {
    audioBase64: string;
    mimeType: string;
    messageId: string;
    rate: SpeechRate;
  }) {
    const audio = new Audio(`data:${item.mimeType};base64,${item.audioBase64}`);
    audio.playbackRate = item.rate;
    this.htmlAudio = audio;

    const finishClip = () => {
      if (this.clipWatchdogTimer !== null) {
        window.clearTimeout(this.clipWatchdogTimer);
        this.clipWatchdogTimer = null;
      }
      if (this.htmlAudio === audio) {
        audio.onended = null;
        audio.onerror = null;
        this.htmlAudio = null;
      }
      if (!this.isClipPlaying) return;
      this.isClipPlaying = false;
      this.pumpClipQueue();
    };

    audio.onended = finishClip;
    audio.onerror = finishClip;

    if (this.clipWatchdogTimer !== null) {
      window.clearTimeout(this.clipWatchdogTimer);
    }
    this.clipWatchdogTimer = window.setTimeout(finishClip, 15000);

    void audio.play().catch(finishClip);
  }

  public enqueueBrowserSpeech(
    text: string,
    messageId: string,
    voice: VoiceType,
    rate: SpeechRate = this.speechRate
  ) {
    this.browserQueue.push({ text, messageId, voice, rate });
    this.pumpBrowserQueue();
  }

  private pickArabicVoice(voiceType: VoiceType): SpeechSynthesisVoice | undefined {
    const voices =
      this.voices.length > 0
        ? this.voices
        : window.speechSynthesis.getVoices();
    const arVoices = voices.filter((v) =>
      v.lang.toLowerCase().startsWith("ar")
    );
    if (arVoices.length === 0) return undefined;

    if (voiceType === "female") {
      return (
        arVoices.find((v) =>
          /(laila|mariam|salma|fatima|zaynab|zariyah|female|woman|google)/i.test(
            v.name
          )
        ) || arVoices[0]
      );
    }
    return (
      arVoices.find((v) =>
        /(tarik|maged|hamza|naayf|omar|hamed|male|man|google)/i.test(v.name)
      ) || arVoices[0]
    );
  }

  private pumpBrowserQueue() {
    if (
      this.isBrowserSpeaking ||
      this.browserQueue.length === 0 ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      this.syncIdleState();
      return;
    }

    const nextItem = this.browserQueue.shift();
    if (!nextItem) {
      this.syncIdleState();
      return;
    }

    const cleaned = cleanSpeechText(nextItem.text);
    if (!cleaned) {
      this.pumpBrowserQueue();
      return;
    }

    this.isBrowserSpeaking = true;
    this.browserStartedAt = Date.now();
    this.activeMessageId = nextItem.messageId;
    this.callbacks.onSpeakingChange(true, nextItem.messageId);

    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.lang = "ar-SA";
    utterance.rate = nextItem.rate;
    utterance.pitch = nextItem.voice === "female" ? 1.12 : 0.94;

    const chosenVoice = this.pickArabicVoice(nextItem.voice);
    if (chosenVoice) {
      utterance.voice = chosenVoice;
    }

    const finishCurrent = () => {
      if (this.browserWatchdogTimer !== null) {
        window.clearTimeout(this.browserWatchdogTimer);
        this.browserWatchdogTimer = null;
      }
      if (!this.isBrowserSpeaking) return;
      this.isBrowserSpeaking = false;
      this.pumpBrowserQueue();
    };

    utterance.onend = finishCurrent;
    utterance.onerror = finishCurrent;

    // Watchdog guards against Chromium speechSynthesis stall where onend never fires
    const estimatedMs = Math.max(4000, Math.min(25000, cleaned.length * 115));
    if (this.browserWatchdogTimer !== null) {
      window.clearTimeout(this.browserWatchdogTimer);
    }
    this.browserWatchdogTimer = window.setTimeout(() => {
      if (
        this.isBrowserSpeaking &&
        Date.now() - this.browserStartedAt >= estimatedMs - 50
      ) {
        window.speechSynthesis.cancel();
        this.lastCancelAt = Date.now();
        finishCurrent();
      }
    }, estimatedMs);

    const speakNow = () => {
      if (!this.isBrowserSpeaking || this.activeMessageId !== nextItem.messageId) {
        return;
      }
      try {
        window.speechSynthesis.resume();
      } catch {
        // Ignore resume error
      }
      window.speechSynthesis.speak(utterance);
    };

    // Guard against Chromium dropping speak() if called in the same tick as cancel()
    const sinceCancel = Date.now() - this.lastCancelAt;
    if (sinceCancel < 80) {
      this.browserDelayTimer = window.setTimeout(() => {
        this.browserDelayTimer = null;
        speakNow();
      }, 80 - sinceCancel);
    } else {
      speakNow();
    }
  }
}
