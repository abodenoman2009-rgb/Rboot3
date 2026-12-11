import test from "node:test";
import assert from "node:assert/strict";
import { formatGeminiError, sanitizeHistory } from "./aiEngine.ts";
import {
  buildFallbackSources,
  cleanSearchQuery,
  extractGroundingSources,
} from "./searchService.ts";

test("formatGeminiError maps upstream quota/auth codes to safe Arabic messages without leaking internals", () => {
  const err429 = formatGeminiError(new Error("ApiError 429 RESOURCE_EXHAUSTED key=secret"));
  assert.equal(err429.status, 429);
  assert.equal(err429.message.includes("secret"), false);

  const err403 = formatGeminiError(new Error("403 PERMISSION_DENIED AIzaFake"));
  assert.equal(err403.status, 403);
  assert.equal(err403.message.includes("AIzaFake"), false);

  const err500 = formatGeminiError(new Error("Unexpected internal stack trace"));
  assert.equal(err500.status, 500);
  assert.equal(err500.message.includes("stack"), false);
});

test("sanitizeHistory filters invalid items, trims text, and caps history length", () => {
  const dirty = [
    { role: "user", text: "   أهلاً   " },
    { role: "system", text: "ignored role" },
    { role: "model", text: "" },
    null,
    { role: "model", text: "مرحباً بك!" },
  ];
  const cleaned = sanitizeHistory(dirty, 12);
  assert.deepEqual(cleaned, [
    { role: "user", text: "أهلاً" },
    { role: "model", text: "مرحباً بك!" },
  ]);
});

test("searchService validates grounding URLs and builds safe fallback sources", () => {
  assert.equal(cleanSearchQuery("ما هي عاصمة الأردن؟"), "عاصمة الأردن");

  const sources = extractGroundingSources([
    { web: { uri: "javascript:alert(1)", title: "bad" } },
    { web: { uri: "https://ar.wikipedia.org/wiki/عمان", title: "عمان" } },
    { web: { uri: "https://ar.wikipedia.org/wiki/عمان", title: "dup" } },
  ]);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].title, "عمان");

  const fallback = buildFallbackSources({
    query: "الذكاء الاصطناعي",
    wikiTitle: "ذكاء اصطناعي",
    wikiUrl: "https://ar.wikipedia.org/wiki/ذكاء_اصطناعي",
    googleUrl: "https://www.google.com/search?q=test",
  });
  assert.equal(fallback.length, 2);
});

test("ttsService splits long Arabic text cleanly and reports model cascade health", async () => {
  const { getTtsHealth, splitArabicTtsChunks } = await import("./ttsService.ts");

  const chunks = splitArabicTtsChunks(
    "مرحباً يا صديقي! هذه جملة عربية طويلة للتأكد من تقسيم النص الصوتي بشكل سليم وواضح دون قطع الكلمات أو فقدان المعنى عند التشغيل.",
    60
  );
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 60));

  const health = getTtsHealth();
  assert.deepEqual(health.models, [
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
  ]);
  assert.equal(health.voices.male, "Puck");
  assert.equal(health.voices.female, "Kore");
});


test("ttsService splits long Arabic text cleanly and reports model cascade health", async () => {
  const { getTtsHealth, splitArabicTtsChunks } = await import("./ttsService.ts");

  const chunks = splitArabicTtsChunks(
    "مرحباً يا صديقي! هذه جملة عربية طويلة للتأكد من تقسيم النص الصوتي بشكل سليم وواضح دون قطع الكلمات أو فقدان المعنى عند التشغيل.",
    60
  );
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 60));

  const health = getTtsHealth();
  assert.deepEqual(health.models, [
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
  ]);
  assert.equal(health.voices.male, "Puck");
  assert.equal(health.voices.female, "Kore");
});

