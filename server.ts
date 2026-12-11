import "dotenv/config";
import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  formatGeminiError,
  generateChatWithFallback,
  getGeminiClients,
  openChatStreamForModel,
  sanitizeHistory,
  transcribeArabicAudio,
} from "./server/aiEngine.ts";
import {
  buildFallbackSources,
  searchWikipediaAr,
} from "./server/searchService.ts";
import {
  generateStreamingTtsSegment,
  getTtsHealth,
  synthesizeUnaryTts,
} from "./server/ttsService.ts";
import type {
  ChatRequestBody,
  HistoryTurn,
  TranscribeRequestBody,
  TtsRequestBody,
  WikiSearchResult,
} from "./server/types.ts";
import {
  extractReadySpeechSegments,
  shouldTriggerSearchQuickly,
} from "./src/utils/voiceLogic.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const SERVER_STARTED_AT = Date.now();
const MAX_MESSAGE_CHARS = 8000;
const MAX_AUDIO_BASE64_CHARS = 10_000_000;

const rateBucket = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string, maxRequests: number = 120): boolean {
  const now = Date.now();
  const entry = rateBucket.get(key);
  if (!entry || now > entry.resetAt) {
    if (rateBucket.size > 1000) {
      rateBucket.clear();
    }
    rateBucket.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function streamTurnOverWebSocket(
  ws: WebSocket,
  params: {
    turnId: number;
    message: string;
    history: HistoryTurn[];
    useSearch: boolean;
    voiceType: "male" | "female";
    autoSpeak: boolean;
  },
  signal: AbortSignal
) {
  const clients = getGeminiClients();
  if (!clients) {
    sendWsJson(ws, {
      type: "error",
      turnId: params.turnId,
      error: "مفتاح Gemini API غير مُعدّ في متغيرات البيئة.",
    });
    return;
  }

  const cleanMessage = params.message.trim().slice(0, MAX_MESSAGE_CHARS);
  if (!cleanMessage) {
    sendWsJson(ws, {
      type: "error",
      turnId: params.turnId,
      error: "الرسالة فارغة.",
    });
    return;
  }

  const baseContents = sanitizeHistory(params.history, 12).map((turn) => ({
    role: turn.role,
    parts: [{ text: turn.text }],
  }));

  const shouldSearch =
    params.useSearch && shouldTriggerSearchQuickly(cleanMessage);
  const wikiPromise: Promise<WikiSearchResult | null> = shouldSearch
    ? searchWikipediaAr(cleanMessage).catch(() => null)
    : Promise.resolve(null);

  let quickWiki: WikiSearchResult | null = null;
  if (shouldSearch) {
    // Allow fast lookup up to 800ms; if slower, begin streaming reply immediately and attach links by completion
    quickWiki = await Promise.race([
      wikiPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 800)),
    ]);
  }

  if (signal.aborted) return;

  const userPrompt = quickWiki?.summary
    ? `${cleanMessage}\n\n[معلومة مرجعية من ويكيبيديا (${quickWiki.wikiTitle}): ${quickWiki.summary}]`
    : cleanMessage;

  const contents = [
    ...baseContents,
    { role: "user" as const, parts: [{ text: userPrompt }] },
  ];

  let ttsSeq = 0;
  let ttsChain = Promise.resolve();

  const enqueueSpeechSegment = (segmentText: string) => {
    if (!params.autoSpeak || signal.aborted) return;
    const seq = ttsSeq++;
    const voiceType = params.voiceType === "female" ? "female" : "male";

    ttsChain = ttsChain.then(() =>
      generateStreamingTtsSegment(
        clients.ttsAi,
        seq,
        segmentText,
        voiceType,
        signal,
        {
          onAudioClip: (segmentSeq, text, audioBase64, mimeType) => {
            sendWsJson(ws, {
              type: "audio_clip",
              turnId: params.turnId,
              seq: segmentSeq,
              text,
              audioBase64,
              mimeType,
            });
          },
          onPcmChunk: (segmentSeq, pcmBase64, rate) => {
            sendWsJson(ws, {
              type: "audio_pcm",
              turnId: params.turnId,
              seq: segmentSeq,
              data: pcmBase64,
              rate,
            });
          },
          onBrowserFallback: (segmentSeq, text) => {
            sendWsJson(ws, {
              type: "speech_segment",
              turnId: params.turnId,
              seq: segmentSeq,
              text,
              useBrowserTts: true,
            });
          },
        }
      )
    );
  };

  try {
    let fullText = "";
    let speechBuffer = "";
    const modelsToTry = ["gemini-3.5-flash-lite", "gemini-4-hydrogen"];
    let lastErr: unknown;

    for (const model of modelsToTry) {
      if (signal.aborted) return;
      try {
        const stream = await openChatStreamForModel(clients.ai, model, contents);
        for await (const chunk of stream) {
          if (signal.aborted) return;
          const delta = chunk.text || "";
          if (!delta) continue;
          fullText += delta;
          speechBuffer += delta;

          sendWsJson(ws, {
            type: "token",
            turnId: params.turnId,
            delta,
            fullText,
          });

          const split = extractReadySpeechSegments(speechBuffer, false);
          speechBuffer = split.remainder;
          for (const seg of split.segments) {
            enqueueSpeechSegment(seg);
          }
        }
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
        const parsed = formatGeminiError(err);
        if (
          fullText.length === 0 &&
          (parsed.status === 429 || parsed.status === 503)
        ) {
          continue;
        }
        throw err;
      }
    }

    if (lastErr && fullText.length === 0) {
      throw lastErr;
    }

    if (signal.aborted) return;

    const flushed = extractReadySpeechSegments(speechBuffer, true);
    for (const seg of flushed.segments) {
      enqueueSpeechSegment(seg);
    }

    const finalWiki =
      quickWiki ||
      (shouldSearch
        ? await Promise.race([
            wikiPromise,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
          ])
        : null);

    if (signal.aborted) return;

    const sources = finalWiki ? buildFallbackSources(finalWiki) : [];
    const searchNote = finalWiki?.summary
      ? "تم الاستعانة بويكيبيديا مع رابط بحث جوجل."
      : finalWiki
        ? "تم إرفاق رابط بحث جوجل المباشر للمتابعة."
        : undefined;

    const finalReply = fullText.trim();
    if (!finalReply) {
      sendWsJson(ws, {
        type: "error",
        turnId: params.turnId,
        error: "لم يتمكن المساعد من توليد رد واضح. حاول مرة أخرى.",
      });
      return;
    }

    sendWsJson(ws, {
      type: "done",
      turnId: params.turnId,
      reply: finalReply,
      sources,
      searchNote,
    });

    await ttsChain;
    if (!signal.aborted) {
      sendWsJson(ws, {
        type: "tts_done",
        turnId: params.turnId,
      });
    }
  } catch (err) {
    if (signal.aborted) return;
    const formatted = formatGeminiError(err);
    console.warn("WS chat stream notice:", formatted.status);
    sendWsJson(ws, {
      type: "error",
      turnId: params.turnId,
      error: formatted.message,
    });
  }
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(self)");
    next();
  });

  app.use(express.json({ limit: "12mb" }));

  app.use("/api", (req, res, next) => {
    const ip = req.ip || "local";
    if (!checkRateLimit(ip, 140)) {
      res.status(429).json({
        error: "تم تجاوز الحد المؤقت للطلبات. انتظر لحظة ثم حاول مجدداً.",
      });
      return;
    }
    next();
  });

  const activeSockets = new Set<WebSocket>();

  app.get("/api/health", (_req, res) => {
    const clients = getGeminiClients();
    const tts = getTtsHealth();
    res.json({
      status: clients ? "ready" : "degraded",
      uptimeSec: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      environment: process.env.NODE_ENV || "development",
      services: {
        ai: clients ? "configured" : "missing_key",
        tts,
        wsConnections: activeSockets.size,
        search: "wikipedia_and_google",
        database: {
          provider: "postgresql",
          configured: Boolean(process.env.DATABASE_URL),
          clientPersistence: "localStorage",
        },
      },
    });
  });

  app.post("/api/chat", async (req, res) => {
    try {
      const clients = getGeminiClients();
      if (!clients) {
        res.status(503).json({
          error:
            "مفتاح Gemini API غير مُعدّ في متغيرات البيئة. يرجى إضافته في Settings > Secrets.",
        });
        return;
      }

      const body = (req.body || {}) as ChatRequestBody;
      const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
      if (!rawMessage) {
        res.status(400).json({ error: "الرسالة فارغة." });
        return;
      }
      const message = rawMessage.slice(0, MAX_MESSAGE_CHARS);

      const history = sanitizeHistory(body.history, 12);
      const useSearch = Boolean(body.useSearch);

      const contents = [
        ...history.map((turn) => ({
          role: turn.role,
          parts: [{ text: turn.text }],
        })),
        { role: "user" as const, parts: [{ text: message }] },
      ];

      const { replyText, sources, searchNote } = await generateChatWithFallback(
        clients.ai,
        contents,
        useSearch,
        message
      );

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
      console.warn("Chat API notice:", formatted.status);
      res.status(formatted.status).json({
        error: formatted.message,
      });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      const clients = getGeminiClients();
      const body = (req.body || {}) as TtsRequestBody;
      const rawText = typeof body.text === "string" ? body.text.trim() : "";
      if (!rawText) {
        res.status(400).json({ error: "النص فارغ." });
        return;
      }

      const voiceType = body.voiceType === "female" ? "female" : "male";
      const result = await synthesizeUnaryTts(
        clients?.ttsAi ?? null,
        rawText,
        voiceType
      );
      res.json(result);
    } catch {
      res.json({ fallback: true, reason: "unavailable" });
    }
  });

  app.post("/api/transcribe", async (req, res) => {
    try {
      const clients = getGeminiClients();
      if (!clients) {
        res.status(503).json({
          error: "مفتاح Gemini API غير مُعدّ.",
        });
        return;
      }

      const body = (req.body || {}) as TranscribeRequestBody;
      const audioBase64 =
        typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
      const mimeType =
        typeof body.mimeType === "string" ? body.mimeType : "audio/webm";

      if (!audioBase64) {
        res.status(400).json({ error: "الملف الصوتي مفقود." });
        return;
      }
      if (audioBase64.length > MAX_AUDIO_BASE64_CHARS) {
        res.status(413).json({ error: "حجم المقطع الصوتي يتجاوز الحد المسموح." });
        return;
      }

      const transcript = await transcribeArabicAudio(
        clients,
        audioBase64,
        mimeType
      );
      res.json({ transcript });
    } catch (err) {
      const formatted = formatGeminiError(err);
      console.warn("Transcribe API notice:", formatted.status);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const disableHmr = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(disableHmr ? { hmr: false, ws: false } : {}),
      },
      ...(disableHmr
        ? {
            plugins: [
              {
                name: "disable-hmr-client-ws",
                enforce: "post" as const,
                transform(code: string, id: string) {
                  if (id.endsWith("vite/dist/client/client.mjs")) {
                    return {
                      code: code.replace(
                        /transport\.connect\(createHMRHandler\(handleMessage\)\);?/g,
                        "/* HMR WebSocket disabled */"
                      ),
                      map: null,
                    };
                  }
                },
              },
            ],
          }
        : {}),
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath, { maxAge: "1h" }));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws/voice",
    maxPayload: 10 * 1024 * 1024,
  });

  wss.on("connection", (ws) => {
    activeSockets.add(ws);
    let activeTurnId = 0;
    let activeAbort: AbortController | null = null;

    const cancelActiveTurn = () => {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
    };

    ws.on("message", async (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as {
          type?: string;
          turnId?: number;
          message?: string;
          audioBase64?: string;
          mimeType?: string;
          history?: HistoryTurn[];
          useSearch?: boolean;
          voiceType?: "male" | "female";
          autoSpeak?: boolean;
        };

        if (data.type === "ping") {
          sendWsJson(ws, { type: "pong" });
          return;
        }

        if (data.type === "cancel") {
          cancelActiveTurn();
          return;
        }

        if (data.type === "ask") {
          const turnId = typeof data.turnId === "number" ? data.turnId : Date.now();
          cancelActiveTurn();
          activeTurnId = turnId;
          const controller = new AbortController();
          activeAbort = controller;

          void streamTurnOverWebSocket(
            ws,
            {
              turnId,
              message: data.message || "",
              history: Array.isArray(data.history) ? data.history : [],
              useSearch: Boolean(data.useSearch),
              voiceType: data.voiceType === "female" ? "female" : "male",
              autoSpeak: data.autoSpeak !== false,
            },
            controller.signal
          );
          return;
        }

        if (data.type === "transcribe_ask" && data.audioBase64) {
          const turnId = typeof data.turnId === "number" ? data.turnId : Date.now();
          cancelActiveTurn();
          activeTurnId = turnId;
          const controller = new AbortController();
          activeAbort = controller;

          const clients = getGeminiClients();
          if (!clients) {
            sendWsJson(ws, {
              type: "error",
              turnId,
              error: "مفتاح Gemini API غير مُعدّ.",
            });
            return;
          }

          if (data.audioBase64.length > MAX_AUDIO_BASE64_CHARS) {
            sendWsJson(ws, {
              type: "error",
              turnId,
              error: "حجم المقطع الصوتي يتجاوز الحد المسموح.",
            });
            return;
          }

          try {
            const transcript = await transcribeArabicAudio(
              clients,
              data.audioBase64,
              data.mimeType || "audio/webm"
            );

            if (controller.signal.aborted || activeTurnId !== turnId) return;
            if (!transcript) {
              sendWsJson(ws, { type: "empty_transcript", turnId });
              return;
            }
            sendWsJson(ws, { type: "transcript", turnId, text: transcript });

            await streamTurnOverWebSocket(
              ws,
              {
                turnId,
                message: transcript,
                history: Array.isArray(data.history) ? data.history : [],
                useSearch: Boolean(data.useSearch),
                voiceType: data.voiceType === "female" ? "female" : "male",
                autoSpeak: data.autoSpeak !== false,
              },
              controller.signal
            );
          } catch (err) {
            if (controller.signal.aborted) return;
            const formatted = formatGeminiError(err);
            sendWsJson(ws, {
              type: "error",
              turnId,
              error: formatted.message,
            });
          }
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    ws.on("close", () => {
      activeSockets.delete(ws);
      cancelActiveTurn();
    });
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Rafeeq server running on http://localhost:${PORT}`);
  });
}

startServer();
