import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

function getClients() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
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

  // Dedicated v1beta client for Gemini 3.8 TTS speechMetadata / speechConfig
  const ttsAi = new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  return { ai, ttsAi };
}

const clients = getClients();

const KAI_SYSTEM_INSTRUCTION = `أنت "كاي" (Kai)، المساعد الذكي لتطبيق "رفيق".
- تتحدث العربية بطلاقة ودفء ووضوح وبأسلوب شبابي مهذب وذكي.
- أجب بإيجاز مفيد ومنظّم دون حشو مفرط، وشارك معلومات دقيقة ومباشرة.
- اكتب النص بصياغة عربية طبيعية واضحة دون استخدام رموز تنسيق ماركداون مثل النجوم (**) أو الوسوم (#) حتى يُقرأ صوتياً بسلاسة.
- عند استخدام البحث عبر الويب، لخّص النتائج بوضوح باللغة العربية.
- إذا سُئلت من أنت، عرّف بنفسك كـ "كاي"، رفيقك الذكي في تطبيق رفيق، القادر على المحادثة الصوتية والنصية والبحث في الويب.
- لا تذكر نماذج ذكاء اصطناعي داخلية أو تفاصيل برمجية ما لم يُطلب ذلك.`;

interface HistoryTurn {
  role: "user" | "model";
  text: string;
}

interface ChatRequestBody {
  message?: string;
  history?: HistoryTurn[];
  useSearch?: boolean;
}

interface TtsRequestBody {
  text?: string;
  voiceType?: "male" | "female";
}

interface TranscribeRequestBody {
  audioBase64?: string;
  mimeType?: string;
}

interface GroundedSource {
  title: string;
  uri: string;
}

interface WikiSearchResult {
  query: string;
  wikiTitle?: string;
  summary?: string;
  wikiUrl?: string;
  googleUrl: string;
}

function cleanSearchQuery(input: string): string {
  const cleaned = input
    .trim()
    .replace(
      /^(ابحث عن|ابحث لي عن|ما هو|ما هي|من هو|من هي|كم سعر|اخبرني عن|أخبرني عن|حدثني عن)\s+/i,
      ""
    )
    .replace(/[؟?!.]+$/g, "")
    .trim();
  return cleaned || input.trim();
}

async function searchWikipediaAr(rawQuery: string): Promise<WikiSearchResult> {
  const query = cleanSearchQuery(rawQuery);
  const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;

  try {
    const searchUrl = `https://ar.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&format=json&utf8=1&srlimit=1`;

    const searchRes = await fetch(searchUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent": "RafeeqApp/1.0",
      },
      signal: AbortSignal.timeout(3500),
    });

    if (!searchRes.ok) {
      return { query, googleUrl };
    }

    const searchJson = (await searchRes.json()) as {
      query?: { search?: Array<{ title?: string }> };
    };
    const topTitle = searchJson.query?.search?.[0]?.title?.trim();
    if (!topTitle) {
      return { query, googleUrl };
    }

    const extractUrl = `https://ar.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exchars=600&redirects=1&format=json&utf8=1&titles=${encodeURIComponent(
      topTitle
    )}`;

    const extractRes = await fetch(extractUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent": "RafeeqApp/1.0",
      },
      signal: AbortSignal.timeout(3500),
    });

    if (!extractRes.ok) {
      return {
        query,
        wikiTitle: topTitle,
        wikiUrl: `https://ar.wikipedia.org/wiki/${encodeURIComponent(
          topTitle.replace(/ /g, "_")
        )}`,
        googleUrl,
      };
    }

    const extractJson = (await extractRes.json()) as {
      query?: {
        pages?: Record<string, { title?: string; extract?: string }>;
      };
    };
    const pages = extractJson.query?.pages;
    const firstKey = pages ? Object.keys(pages)[0] : undefined;
    const page = firstKey && firstKey !== "-1" ? pages?.[firstKey] : undefined;
    const resolvedTitle = page?.title?.trim() || topTitle;
    const rawExtract = page?.extract?.replace(/\s+/g, " ").trim() || "";
    const summary = rawExtract ? rawExtract.slice(0, 480) : undefined;
    const wikiUrl = `https://ar.wikipedia.org/wiki/${encodeURIComponent(
      resolvedTitle.replace(/ /g, "_")
    )}`;

    return {
      query,
      wikiTitle: resolvedTitle,
      summary,
      wikiUrl,
      googleUrl,
    };
  } catch {
    return { query, googleUrl };
  }
}

function buildFallbackSources(wiki: WikiSearchResult): GroundedSource[] {
  const sources: GroundedSource[] = [];
  if (wiki.wikiUrl && wiki.wikiTitle) {
    sources.push({
      title: `${wiki.wikiTitle} — ويكيبيديا`,
      uri: wiki.wikiUrl,
    });
  }
  sources.push({
    title: `فتح نتائج البحث في جوجل (${wiki.query})`,
    uri: wiki.googleUrl,
  });
  return sources;
}

function extractGroundingSources(
  chunks: Array<{ web?: { uri?: string; title?: string } }> | undefined
): GroundedSource[] {
  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const sources: GroundedSource[] = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri?.trim();
    const title = chunk?.web?.title?.trim() || uri || "";
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({ title, uri });
    if (sources.length >= 4) break;
  }
  return sources;
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (raw.includes("429") || raw.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message:
        "تم بلوغ الحد المسموح للطلبات حالياً. انتظر لحظة ثم حاول مرة أخرى، أو تحقق من حصة المفتاح في Settings > Secrets.",
    };
  }
  if (raw.includes("503") || raw.includes("UNAVAILABLE")) {
    return {
      status: 503,
      message:
        "الخدمة تشهد ضغطاً مؤقتاً حالياً. حاول مرة أخرى بعد لحظات.",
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

async function generateChatWithFallback(
  ai: GoogleGenAI,
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  useSearch: boolean,
  latestUserMessage: string
) {
  let searchNote: string | undefined;
  let extraSources: GroundedSource[] = [];

  const callModel = (
    model: string,
    turnContents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
    withSearch: boolean
  ) =>
    ai.models.generateContent({
      model,
      contents: turnContents,
      config: {
        systemInstruction: KAI_SYSTEM_INSTRUCTION,
        ...(model === "gemini-4-hydrogen"
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });

  try {
    const response = await callModel("gemini-4-hydrogen", contents, useSearch);
    return { response, searchNote, extraSources };
  } catch (err) {
    const parsed = formatGeminiError(err);

    // If web search grounding quota is exhausted on the key, search Arabic Wikipedia + provide Google link
    if (useSearch && (parsed.status === 429 || parsed.status === 403)) {
      const wiki = await searchWikipediaAr(latestUserMessage);
      extraSources = buildFallbackSources(wiki);
      searchNote = wiki.summary
        ? "تم الاستعانة بويكيبيديا العربية مع رابط بحث جوجل."
        : "تم إرفاق رابط بحث جوجل المباشر للمتابعة.";

      const augmentedContents = wiki.summary
        ? [
            ...contents.slice(0, -1),
            {
              role: "user" as const,
              parts: [
                {
                  text: `${latestUserMessage}\n\n[معلومة مرجعية من ويكيبيديا العربية (${wiki.wikiTitle}): ${wiki.summary}]`,
                },
              ],
            },
          ]
        : contents;

      try {
        const response = await callModel("gemini-4-hydrogen", augmentedContents, false);
        return { response, searchNote, extraSources };
      } catch (innerErr) {
        const innerParsed = formatGeminiError(innerErr);
        if (innerParsed.status === 503) {
          const response = await callModel(
            "gemini-3.5-flash-lite",
            augmentedContents,
            false
          );
          return { response, searchNote, extraSources };
        }
        throw innerErr;
      }
    }

    // If primary model hits transient 503 high demand, retry with flash-lite (and Wikipedia if search enabled)
    if (parsed.status === 503) {
      let augmentedContents = contents;
      if (useSearch) {
        const wiki = await searchWikipediaAr(latestUserMessage);
        extraSources = buildFallbackSources(wiki);
        if (wiki.summary) {
          searchNote = "تم الاستعانة بويكيبيديا العربية مع رابط بحث جوجل.";
          augmentedContents = [
            ...contents.slice(0, -1),
            {
              role: "user" as const,
              parts: [
                {
                  text: `${latestUserMessage}\n\n[معلومة مرجعية من ويكيبيديا العربية (${wiki.wikiTitle}): ${wiki.summary}]`,
                },
              ],
            },
          ];
        }
      }
      const response = await callModel("gemini-3.5-flash-lite", augmentedContents, false);
      return { response, searchNote, extraSources };
    }

    throw err;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "12mb" }));

  app.post("/api/chat", async (req, res) => {
    try {
      if (!clients) {
        res.status(503).json({
          error:
            "مفتاح Gemini API غير مُعدّ في متغيرات البيئة. يرجى إضافته في Settings > Secrets.",
        });
        return;
      }

      const body = (req.body || {}) as ChatRequestBody;
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message) {
        res.status(400).json({ error: "الرسالة فارغة." });
        return;
      }

      const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
      const useSearch = Boolean(body.useSearch);

      const contents = [
        ...history
          .filter(
            (turn) =>
              (turn.role === "user" || turn.role === "model") &&
              typeof turn.text === "string" &&
              turn.text.trim().length > 0
          )
          .map((turn) => ({
            role: turn.role,
            parts: [{ text: turn.text }],
          })),
        { role: "user" as const, parts: [{ text: message }] },
      ];

      const { response, searchNote, extraSources } = await generateChatWithFallback(
        clients.ai,
        contents,
        useSearch,
        message
      );

      const replyText = (response.text || "").trim();
      const groundingChunks =
        response.candidates?.[0]?.groundingMetadata?.groundingChunks;
      const groundedSources = extractGroundingSources(groundingChunks);
      const sources = groundedSources.length > 0 ? groundedSources : extraSources;

      if (!replyText) {
        res.status(502).json({
          error: "لم يتمكن المساعد من توليد رد واضح. حاول إعادة صياغة سؤالك.",
        });
        return;
      }

      res.json({
        reply: replyText,
        sources,
        searchNote,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      console.error("Chat API error:", err);
      res.status(formatted.status).json({
        error: formatted.message,
      });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      if (!clients) {
        res.status(503).json({
          error: "مفتاح Gemini API غير مُعدّ.",
        });
        return;
      }

      const body = (req.body || {}) as TtsRequestBody;
      const rawText = typeof body.text === "string" ? body.text.trim() : "";
      if (!rawText) {
        res.status(400).json({ error: "النص فارغ." });
        return;
      }

      // Clean markdown symbols and keep TTS concise for fast responsiveness
      const cleanText = rawText
        .replace(/[*_`#>~]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 700);

      const voiceName = body.voiceType === "female" ? "Kore" : "Puck";
      const stylePrompt =
        body.voiceType === "female"
          ? "Warm, clear, friendly Arabic female assistant voice"
          : "Warm, clear, friendly Arabic young male assistant voice";

      const response = await clients.ttsAi.models.generateContent({
        model: "gemini-3.8-flash-lite-tts",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: stylePrompt,
                },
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

      if (!audioBase64) {
        res.status(502).json({ error: "تعذر توليد الصوت لهذا الرد." });
        return;
      }

      res.json({
        audioBase64,
        mimeType: "audio/wav",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "خطأ في خدمة الصوت.";
      console.error("TTS API error:", err);
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/transcribe", async (req, res) => {
    try {
      if (!clients) {
        res.status(503).json({
          error: "مفتاح Gemini API غير مُعدّ.",
        });
        return;
      }

      const body = (req.body || {}) as TranscribeRequestBody;
      const audioBase64 =
        typeof body.audioBase64 === "string" ? body.audioBase64 : "";
      const mimeType =
        typeof body.mimeType === "string" ? body.mimeType : "audio/webm";

      if (!audioBase64) {
        res.status(400).json({ error: "الملف الصوتي مفقود." });
        return;
      }

      const response = await clients.ai.models.generateContent({
        model: "gemini-3.5-transcribe",
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text: "انسخ هذا التسجيل الصوتي باللغة العربية بدقة، وأرجع النص المنطوق فقط دون أي إضافات.",
            },
          ],
        },
      });

      const transcript = (response.text || "").trim();
      res.json({ transcript });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "خطأ في تفريغ الصوت.";
      console.error("Transcribe API error:", err);
      res.status(500).json({ error: msg });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Rafeeq server running on http://localhost:${PORT}`);
  });
}

startServer();
