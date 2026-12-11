import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  buildFallbackSources,
  extractGroundingSources,
  searchWikipediaAr,
} from "./searchService.ts";
import type { GroundedSource, HistoryTurn, WikiSearchResult } from "./types.ts";

export interface GeminiClients {
  ai: GoogleGenAI;
  ttsAi: GoogleGenAI;
}

export const KAI_SYSTEM_INSTRUCTION = `أنت "كاي" (Kai)، المساعد الذكي لتطبيق "رفيق".
- تتحدث العربية بطلاقة ودفء ووضوح وبأسلوب شبابي مهذب وذكي.
- أجب بإيجاز مفيد ومنظّم دون حشو مفرط، وشارك معلومات دقيقة ومباشرة.
- اكتب النص بصياغة عربية طبيعية واضحة دون استخدام رموز تنسيق ماركداون مثل النجوم (**) أو الوسوم (#) حتى يُقرأ صوتياً بسلاسة.
- عند استخدام البحث عبر الويب أو المعلومة المرجعية، لخّص النتائج بوضوح باللغة العربية دون اختلاق أي روابط أو نتائج غير موجودة.
- إذا سُئلت من أنت، عرّف بنفسك كـ "كاي"، رفيقك الذكي في تطبيق رفيق، القادر على المحادثة الصوتية والنصية والبحث في الويب.
- لا تذكر نماذج ذكاء اصطناعي داخلية أو تفاصيل برمجية ما لم يُطلب ذلك.`;

let cachedClients: GeminiClients | null | undefined;
let searchToolBlockedUntil = 0;

export function getGeminiClients(): GeminiClients | null {
  if (cachedClients !== undefined) {
    return cachedClients;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    cachedClients = null;
    return null;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  // Dedicated v1beta client required for Gemini 3.8 TTS speechMetadata / speechConfig
  const ttsAi = new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  cachedClients = { ai, ttsAi };
  return cachedClients;
}

export function formatGeminiError(err: unknown): {
  status: number;
  message: string;
} {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (raw.includes("429") || raw.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message:
        "تم بلوغ الحد المسموح للطلبات حالياً. انتظر لحظة ثم حاول مرة أخرى.",
    };
  }
  if (raw.includes("503") || raw.includes("UNAVAILABLE")) {
    return {
      status: 503,
      message: "الخدمة تشهد ضغطاً مؤقتاً حالياً. حاول مرة أخرى بعد لحظات.",
    };
  }
  if (raw.includes("403") || raw.includes("PERMISSION_DENIED")) {
    return {
      status: 403,
      message:
        "مفتاح Gemini API لا يملك الصلاحية المطلوبة. يرجى التحقق من المفتاح في Settings > Secrets.",
    };
  }
  if (raw.includes("400") || raw.includes("API_KEY_INVALID")) {
    return {
      status: 400,
      message:
        "مفتاح Gemini API غير صالح. يرجى مراجعة الإعدادات في Settings > Secrets.",
    };
  }
  return {
    status: 500,
    message: "حدث خطأ مؤقت أثناء التواصل مع المساعد الذكي. حاول مرة أخرى.",
  };
}

export function sanitizeHistory(
  rawHistory: unknown,
  maxTurns: number = 12
): Array<{ role: "user" | "model"; text: string }> {
  if (!Array.isArray(rawHistory)) return [];
  const cleaned: Array<{ role: "user" | "model"; text: string }> = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== "object") continue;
    const role = (item as HistoryTurn).role;
    const text = (item as HistoryTurn).text;
    if (
      (role === "user" || role === "model") &&
      typeof text === "string" &&
      text.trim().length > 0
    ) {
      cleaned.push({
        role,
        text: text.trim().slice(0, 4000),
      });
    }
  }
  return cleaned.slice(-maxTurns);
}

export function openChatStreamForModel(
  ai: GoogleGenAI,
  model: string,
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>
) {
  return ai.models.generateContentStream({
    model,
    contents,
    config: {
      systemInstruction: KAI_SYSTEM_INSTRUCTION,
      ...(model === "gemini-4-hydrogen"
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }),
    },
  });
}

export async function generateChatWithFallback(
  ai: GoogleGenAI,
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  useSearch: boolean,
  latestUserMessage: string
): Promise<{
  replyText: string;
  sources: GroundedSource[];
  searchNote?: string;
}> {
  let searchNote: string | undefined;
  let extraSources: GroundedSource[] = [];

  const callModel = (
    model: string,
    turnContents: Array<{
      role: "user" | "model";
      parts: Array<{ text: string }>;
    }>,
    withSearch: boolean
  ) =>
    ai.models.generateContent({
      model,
      contents: turnContents,
      config: {
        systemInstruction: KAI_SYSTEM_INSTRUCTION,
        ...(model === "gemini-4-hydrogen"
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }),
        ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });

  const buildWikiAugmented = async () => {
    const wiki: WikiSearchResult = await searchWikipediaAr(latestUserMessage);
    extraSources = buildFallbackSources(wiki);
    searchNote = wiki.summary
      ? "تم الاستعانة بويكيبيديا مع رابط بحث جوجل."
      : "تم إرفاق رابط بحث جوجل المباشر للمتابعة.";

    if (!wiki.summary) return contents;

    return [
      ...contents.slice(0, -1),
      {
        role: "user" as const,
        parts: [
          {
            text: `${latestUserMessage}\n\n[معلومة مرجعية من ويكيبيديا (${wiki.wikiTitle}): ${wiki.summary}]`,
          },
        ],
      },
    ];
  };

  let response;
  if (useSearch && Date.now() < searchToolBlockedUntil) {
    const augmentedContents = await buildWikiAugmented();
    try {
      response = await callModel("gemini-4-hydrogen", augmentedContents, false);
    } catch (err) {
      const parsed = formatGeminiError(err);
      if (parsed.status === 429 || parsed.status === 503) {
        response = await callModel(
          "gemini-3.5-flash-lite",
          augmentedContents,
          false
        );
      } else {
        throw err;
      }
    }
  } else {
    try {
      response = await callModel("gemini-4-hydrogen", contents, useSearch);
    } catch (err) {
      const parsed = formatGeminiError(err);

      if (useSearch && (parsed.status === 429 || parsed.status === 403)) {
        searchToolBlockedUntil = Date.now() + 15 * 60 * 1000;
        const augmentedContents = await buildWikiAugmented();

        try {
          response = await callModel(
            "gemini-4-hydrogen",
            augmentedContents,
            false
          );
        } catch (innerErr) {
          const innerParsed = formatGeminiError(innerErr);
          if (innerParsed.status === 429 || innerParsed.status === 503) {
            response = await callModel(
              "gemini-3.5-flash-lite",
              augmentedContents,
              false
            );
          } else {
            throw innerErr;
          }
        }
      } else if (parsed.status === 429 || parsed.status === 503) {
        const augmentedContents = useSearch
          ? await buildWikiAugmented()
          : contents;
        response = await callModel(
          "gemini-3.5-flash-lite",
          augmentedContents,
          false
        );
      } else {
        throw err;
      }
    }
  }

  const replyText = (response.text || "").trim();
  const groundingChunks =
    response.candidates?.[0]?.groundingMetadata?.groundingChunks;
  const groundedSources = extractGroundingSources(groundingChunks);
  const sources = groundedSources.length > 0 ? groundedSources : extraSources;

  return { replyText, sources, searchNote };
}

export async function transcribeArabicAudio(
  clients: GeminiClients,
  audioBase64: string,
  mimeType: string
): Promise<string> {
  const safeMime =
    mimeType && mimeType.startsWith("audio/") ? mimeType.slice(0, 64) : "audio/webm";
  const parts = [
    {
      inlineData: {
        mimeType: safeMime,
        data: audioBase64,
      },
    },
    {
      text: "انسخ هذا التسجيل الصوتي باللغة العربية بدقة، وأرجع النص المنطوق فقط دون أي إضافات. إذا كان المقطع صمتاً فقط أرجع نصاً فارغاً.",
    },
  ];

  try {
    // gemini-3.5-transcribe requires v1beta client
    const response = await clients.ttsAi.models.generateContent({
      model: "gemini-3.5-transcribe",
      contents: { parts },
    });
    return (response.text || "").trim();
  } catch (err) {
    const parsed = formatGeminiError(err);
    if (parsed.status === 400 || parsed.status === 403) {
      throw err;
    }
    const fallbackRes = await clients.ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: { parts },
    });
    return (fallbackRes.text || "").trim();
  }
}
