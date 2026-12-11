import test from "node:test";
import assert from "node:assert/strict";
import {
  buildApiHistory,
  buildGoogleSearchUrl,
  createWelcomeMessage,
  DEFAULT_SETTINGS,
  extractSearchQuery,
  formatDomainFromUrl,
  formatTime,
  getStageCopy,
  loadPersistedState,
  serializePersistedState,
} from "./chatLogic";
import type { ChatMessage } from "../types";

test("formatTime pads single-digit hours and minutes", () => {
  const sample = new Date(2026, 0, 1, 7, 5);
  assert.equal(formatTime(sample), "07:05");
});

test("getStageCopy reflects idle greeting, listening, thinking, and latest reply", () => {
  const welcome = createWelcomeMessage("09:00");
  const idle = getStageCopy("idle", welcome);
  assert.equal(idle.title, "مرحباً يا صديقي!");
  assert.equal(idle.subtitle, "أنا هنا، ماذا تريد أن نفعل اليوم؟");

  const listening = getStageCopy("listening", welcome);
  assert.equal(listening.subtitle, "أنا أستمع إليك الآن، تفضّل بالحديث");

  const thinking = getStageCopy("thinking", welcome);
  assert.equal(thinking.title, "لحظة من فضلك...");

  const reply: ChatMessage = {
    id: "bot-1",
    sender: "bot",
    text: "الطقس اليوم معتدل ومشمس.",
    timestamp: "09:01",
  };
  const speaking = getStageCopy("speaking", reply);
  assert.equal(speaking.subtitle, "الطقس اليوم معتدل ومشمس.");

  const success = getStageCopy("success", reply);
  assert.equal(success.title, "رفيقك الذكي");
  assert.equal(success.subtitle, "الطقس اليوم معتدل ومشمس.");

  const errCopy = getStageCopy("error", {
    id: "err-1",
    sender: "bot",
    text: "تعذر الاتصال مؤقتاً.",
    timestamp: "09:02",
    isError: true,
  });
  assert.equal(errCopy.title, "تنبيه");
  assert.equal(errCopy.subtitle, "تعذر الاتصال مؤقتاً.");
});

test("extractSearchQuery strips common Arabic question prefixes", () => {
  assert.equal(extractSearchQuery("من هو محمد صلاح؟"), "محمد صلاح");
  assert.equal(extractSearchQuery("ابحث عن الذكاء الاصطناعي"), "الذكاء الاصطناعي");
  assert.equal(extractSearchQuery("الرياض"), "الرياض");
});

test("buildGoogleSearchUrl produces a valid encoded Google search URL", () => {
  const url = buildGoogleSearchUrl("محمد صلاح");
  assert.equal(
    url,
    "https://www.google.com/search?q=%D9%85%D8%AD%D9%85%D8%AF%20%D8%B5%D9%84%D8%A7%D8%AD"
  );
});

test("buildApiHistory excludes welcome message and error bubbles and preserves order", () => {
  const messages: ChatMessage[] = [
    createWelcomeMessage("09:00"),
    { id: "1", sender: "user", text: "مرحباً", timestamp: "09:01" },
    { id: "2", sender: "bot", text: "أهلاً بك!", timestamp: "09:01" },
    { id: "3", sender: "bot", text: "خطأ مؤقت", timestamp: "09:02", isError: true },
    { id: "4", sender: "user", text: "ما أخبار اليوم؟", timestamp: "09:03" },
  ];

  const history = buildApiHistory(messages);
  assert.deepEqual(history, [
    { role: "user", text: "مرحباً" },
    { role: "model", text: "أهلاً بك!" },
    { role: "user", text: "ما أخبار اليوم؟" },
  ]);
});

test("loadPersistedState gracefully falls back on null or invalid JSON", () => {
  const emptyState = loadPersistedState(null);
  assert.equal(emptyState.messages.length, 1);
  assert.equal(emptyState.messages[0].id, "welcome-kai");
  assert.deepEqual(emptyState.settings, DEFAULT_SETTINGS);

  const corruptState = loadPersistedState("{not valid json");
  assert.equal(corruptState.messages.length, 1);
  assert.deepEqual(corruptState.settings, DEFAULT_SETTINGS);
});

test("serializePersistedState and loadPersistedState round-trip valid settings and messages", () => {
  const serialized = serializePersistedState({
    messages: [
      { id: "m1", sender: "user", text: "اختبار", timestamp: "10:15" },
      { id: "m2", sender: "bot", text: "تم الاستلام", timestamp: "10:15" },
    ],
    settings: {
      characterForm: "man",
      voiceType: "female",
      speechRate: 1.3,
      autoSpeak: false,
      useSearch: true,
      backdropId: "aurora",
    },
  });

  const restored = loadPersistedState(serialized);
  assert.equal(restored.messages.length, 2);
  assert.equal(restored.settings.characterForm, "man");
  assert.equal(restored.settings.voiceType, "female");
  assert.equal(restored.settings.speechRate, 1.3);
  assert.equal(restored.settings.autoSpeak, false);
  assert.equal(restored.settings.backdropId, "aurora");
});

test("formatDomainFromUrl strips www prefix cleanly", () => {
  assert.equal(
    formatDomainFromUrl("https://www.aljazeera.net/tech/2026"),
    "aljazeera.net"
  );
  assert.equal(formatDomainFromUrl("invalid-url"), "invalid-url");
});
