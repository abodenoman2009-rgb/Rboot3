import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanSpeechText,
  computeRmsEnergy,
  createInitialVadState,
  extractReadySpeechSegments,
  isDuplicateFinalTranscript,
  shouldTriggerSearchQuickly,
  stepVad,
} from "./voiceLogic";

test("extractReadySpeechSegments emits first sentence immediately and preserves remainder", () => {
  const first = extractReadySpeechSegments(
    "مرحباً يا صديقي العزيز! كيف حالك"
  );
  assert.deepEqual(first.segments, ["مرحباً يا صديقي العزيز!"]);
  assert.equal(first.remainder, "كيف حالك");

  const flushed = extractReadySpeechSegments(first.remainder, true);
  assert.deepEqual(flushed.segments, ["كيف حالك"]);
  assert.equal(flushed.remainder, "");
});

test("extractReadySpeechSegments breaks long unpunctuated text cleanly at word boundary", () => {
  const longText =
    "أهلاً بك يا صديقي في تطبيق رفيق الذكي الذي يساعدك في المحادثة الصوتية الفورية والإجابة عن الأسئلة بسرعة كبيرة للغاية";
  const res = extractReadySpeechSegments(longText, false);
  assert.equal(res.segments.length >= 1, true);
  assert.equal(res.segments[0].length <= 95, true);
  assert.equal(res.remainder.length > 0, true);
});

test("cleanSpeechText strips markdown, emojis, URLs and normalizes units for natural Arabic TTS", () => {
  assert.equal(
    cleanSpeechText("**مرحباً** 😊 زر https://example.com الآن! الحرارة 25°C بنسبة 80%"),
    "مرحباً زر الآن! الحرارة 25 درجة مئوية بنسبة 80 بالمئة"
  );
});

test("computeRmsEnergy and stepVad detect speech start, barge-in, and silence commit", () => {
  assert.equal(computeRmsEnergy([]), 0);
  const loud = new Float32Array([0.2, -0.2, 0.2, -0.2]);
  const rms = computeRmsEnergy(loud);
  assert.ok(Math.abs(rms - 0.2) < 1e-6);

  let state = createInitialVadState();
  // User starts speaking while assistant is idle
  const s1 = stepVad(state, 0.08, 1000, { isAssistantSpeaking: false });
  assert.equal(s1.isSpeaking, true);
  assert.equal(s1.bargeIn, false);
  assert.equal(s1.shouldCommit, false);
  state = s1.state;

  // Continued speech
  const s2 = stepVad(state, 0.09, 1300, { isAssistantSpeaking: false });
  state = s2.state;

  // Silence < hangover does not commit yet
  const s3 = stepVad(state, 0.005, 1600, { isAssistantSpeaking: false });
  assert.equal(s3.shouldCommit, false);
  state = s3.state;

  // Silence >= 520ms commits
  const s4 = stepVad(state, 0.005, 1850, { isAssistantSpeaking: false });
  assert.equal(s4.shouldCommit, true);
  assert.equal(s4.isSpeaking, false);

  // Barge-in detection while assistant is speaking
  const barge = stepVad(createInitialVadState(), 0.12, 2000, {
    isAssistantSpeaking: true,
  });
  assert.equal(barge.bargeIn, true);
});

test("shouldTriggerSearchQuickly distinguishes factual lookups from casual chat", () => {
  assert.equal(shouldTriggerSearchQuickly("من هو محمد صلاح؟"), true);
  assert.equal(shouldTriggerSearchQuickly("ما هي عاصمة المغرب؟"), true);
  assert.equal(shouldTriggerSearchQuickly("مرحباً كاي كيف حالك؟"), false);
  assert.equal(shouldTriggerSearchQuickly("احك لي نكتة جميلة"), false);
});

test("isDuplicateFinalTranscript suppresses rapid duplicates within window", () => {
  assert.equal(isDuplicateFinalTranscript("مرحباً", 1000, "مرحباً", 1500), true);
  assert.equal(isDuplicateFinalTranscript("مرحباً", 1000, "مرحباً", 4000), false);
  assert.equal(isDuplicateFinalTranscript("مرحباً", 1000, "كيف حالك", 1500), false);
});
