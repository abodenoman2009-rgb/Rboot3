export interface SpeechSegmentResult {
  segments: string[];
  remainder: string;
}

export interface VadState {
  speaking: boolean;
  speechStartedAt: number;
  lastSpeechAt: number;
}

export interface VadStepOutput {
  state: VadState;
  isSpeaking: boolean;
  shouldCommit: boolean;
  bargeIn: boolean;
}

export function cleanSpeechText(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_`#>~|•▪◦]/g, " ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
    .replace(/(\d+)\s*%/g, "$1 بالمئة")
    .replace(/°\s*[cCم]/g, " درجة مئوية")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Splits a streaming LLM text buffer into natural speakable chunks so TTS
 * starts on the very first clause/sentence (~300-600ms) while later sentences
 * continue streaming in parallel.
 */
export function extractReadySpeechSegments(
  rawBuffer: string,
  flush: boolean = false
): SpeechSegmentResult {
  let working = rawBuffer.replace(/[*_`#>~]/g, "");
  const segments: string[] = [];

  while (working.length > 0) {
    // 1. Look for strong sentence boundary (. ؟ ! ۔ newline) after at least 10 chars
    const sentenceMatch = working.match(/^(.{10,}?[.؟!۔\n]+)(?:\s+|$)/);
    if (sentenceMatch) {
      const candidate = cleanSpeechText(sentenceMatch[1]);
      if (candidate.length > 0) {
        segments.push(candidate);
      }
      working = working.slice(sentenceMatch[0].length);
      continue;
    }

    // 2. Look for Arabic/English comma pause once chunk is >= 36 chars for faster first-audio latency
    const clauseMatch = working.match(/^(.{36,}?[،,;؛])(?:\s+|$)/);
    if (clauseMatch) {
      const candidate = cleanSpeechText(clauseMatch[1]);
      if (candidate.length > 0) {
        segments.push(candidate);
      }
      working = working.slice(clauseMatch[0].length);
      continue;
    }

    // 3. Hard cap at ~95 chars on a word boundary so long unpunctuated streams still speak rapidly
    if (working.length >= 95) {
      const slice = working.slice(0, 95);
      const lastSpace = slice.lastIndexOf(" ");
      const splitIdx = lastSpace >= 40 ? lastSpace : 95;
      const candidate = cleanSpeechText(working.slice(0, splitIdx));
      if (candidate.length > 0) {
        segments.push(candidate);
      }
      working = working.slice(splitIdx).replace(/^\s+/, "");
      continue;
    }

    break;
  }

  if (flush) {
    const tail = cleanSpeechText(working);
    if (tail.length > 0) {
      segments.push(tail);
    }
    working = "";
  }

  return {
    segments,
    remainder: working,
  };
}

export function computeRmsEnergy(samples: ArrayLike<number>): number {
  const len = samples.length;
  if (len === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const val = samples[i];
    sumSq += val * val;
  }
  return Math.sqrt(sumSq / len);
}

export function createInitialVadState(): VadState {
  return {
    speaking: false,
    speechStartedAt: 0,
    lastSpeechAt: 0,
  };
}

export function stepVad(
  prev: VadState,
  rms: number,
  now: number,
  options: {
    isAssistantSpeaking: boolean;
    idleThreshold?: number;
    bargeInThreshold?: number;
    silenceHangoverMs?: number;
    minSpeechMs?: number;
  }
): VadStepOutput {
  const idleThreshold = options.idleThreshold ?? 0.028;
  const bargeInThreshold = options.bargeInThreshold ?? 0.072;
  const silenceHangoverMs = options.silenceHangoverMs ?? 520;
  const minSpeechMs = options.minSpeechMs ?? 200;

  const threshold = options.isAssistantSpeaking ? bargeInThreshold : idleThreshold;

  if (rms >= threshold) {
    const started = prev.speaking ? prev.speechStartedAt : now;
    return {
      state: {
        speaking: true,
        speechStartedAt: started,
        lastSpeechAt: now,
      },
      isSpeaking: true,
      shouldCommit: false,
      bargeIn: options.isAssistantSpeaking,
    };
  }

  if (prev.speaking) {
    const silenceDuration = now - prev.lastSpeechAt;
    const speechDuration = prev.lastSpeechAt - prev.speechStartedAt;
    if (silenceDuration >= silenceHangoverMs) {
      return {
        state: createInitialVadState(),
        isSpeaking: false,
        shouldCommit: speechDuration >= minSpeechMs,
        bargeIn: false,
      };
    }
    return {
      state: prev,
      isSpeaking: true,
      shouldCommit: false,
      bargeIn: false,
    };
  }

  return {
    state: prev,
    isSpeaking: false,
    shouldCommit: false,
    bargeIn: false,
  };
}

export function shouldTriggerSearchQuickly(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  return /(ابحث|ما هو|ما هي|من هو|من هي|أخبار|اخبار|طقس|الطقس|تاريخ|عاصمة|سعر|كم يبلغ|كم عمر|أين|اين|متى|موعد|نتيجة|نتائج|تعريف|ويكيبيديا|معلومات عن|أحدث)/.test(
    q
  );
}

export function isDuplicateFinalTranscript(
  lastText: string,
  lastAt: number,
  nextText: string,
  now: number,
  windowMs: number = 1800
): boolean {
  const a = lastText.trim();
  const b = nextText.trim();
  if (!a || !b) return false;
  return a === b && now - lastAt < windowMs;
}
