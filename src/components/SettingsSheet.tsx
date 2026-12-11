import type { ChangeEvent } from "react";
import { ImagePlus, RotateCcw, X } from "lucide-react";
import type { AppSettings, BackdropId, SpeechRate, VoiceType } from "../types";
import { BACKDROP_PRESETS } from "../utils/chatLogic";

interface SettingsSheetProps {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onVoiceChange: (voice: VoiceType) => void;
  onSpeedChange: (rate: SpeechRate) => void;
  onToggleSearch: () => void;
  onBackdropChange: (id: BackdropId) => void;
  onCustomBackdropUpload: (dataUrl: string | undefined) => void;
}

const SPEED_OPTIONS: Array<{ rate: SpeechRate; label: string }> = [
  { rate: 0.9, label: "بطيء" },
  { rate: 1.1, label: "عادي" },
  { rate: 1.3, label: "سريع" },
];

export function SettingsSheet({
  open,
  settings,
  onClose,
  onVoiceChange,
  onSpeedChange,
  onToggleSearch,
  onBackdropChange,
  onCustomBackdropUpload,
}: SettingsSheetProps) {
  if (!open) return null;

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onCustomBackdropUpload(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="الإعدادات"
      className="fixed inset-0 z-40 flex items-end md:items-center justify-center bg-black/65 backdrop-blur-sm p-0 md:p-6"
    >
      <div className="w-full max-w-[480px] rounded-t-3xl md:rounded-3xl border border-white/10 bg-[#14171d] text-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <h2 className="text-base font-bold">الإعدادات</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الإعدادات"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 px-5 py-5">
          {/* Voice Persona */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-white/80">نوع الصوت</span>
            <div
              role="group"
              aria-label="نوع الصوت"
              className="flex items-center gap-1 rounded-full bg-white/10 p-1"
            >
              <button
                type="button"
                aria-pressed={settings.voiceType === "male"}
                onClick={() => onVoiceChange("male")}
                className={`min-h-[36px] rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  settings.voiceType === "male"
                    ? "bg-[#1f8bff] text-white"
                    : "text-white/75 hover:text-white"
                }`}
              >
                شاب
              </button>
              <button
                type="button"
                aria-pressed={settings.voiceType === "female"}
                onClick={() => onVoiceChange("female")}
                className={`min-h-[36px] rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  settings.voiceType === "female"
                    ? "bg-[#1f8bff] text-white"
                    : "text-white/75 hover:text-white"
                }`}
              >
                فتاة
              </button>
            </div>
          </div>

          {/* Speech Rate */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-white/80">سرعة الكلام</span>
            <div
              role="group"
              aria-label="سرعة الكلام"
              className="flex items-center gap-1 rounded-full bg-white/10 p-1"
            >
              {SPEED_OPTIONS.map((opt) => {
                const isSelected =
                  settings.speechRate === opt.rate ||
                  (opt.rate === 1.1 && settings.speechRate === 1) ||
                  (opt.rate === 0.9 && settings.speechRate === 0.8);
                return (
                  <button
                    key={opt.rate}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSpeedChange(opt.rate)}
                    className={`min-h-[36px] rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-[#1f8bff] text-white"
                        : "text-white/75 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Web Search Toggle */}
          <div className="flex items-center justify-between gap-3">
            <div>
              <span className="block text-sm text-white/85">بحث الويب</span>
              <span className="block text-xs text-white/55">
                بحث ويكيبيديا وروابط جوجل مع الإجابات
              </span>
            </div>
            <button
              type="button"
              aria-pressed={settings.useSearch}
              onClick={onToggleSearch}
              className={`min-h-[38px] rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                settings.useSearch
                  ? "bg-[#1f8bff] text-white"
                  : "bg-white/10 text-white/75 hover:text-white"
              }`}
            >
              {settings.useSearch ? "مفعّل" : "معطّل"}
            </button>
          </div>

          {/* Backdrop selector */}
          <div className="space-y-2.5 pt-1 border-t border-white/10">
            <span className="block text-sm text-white/85">خلفية الشاشة</span>
            <div className="grid grid-cols-3 gap-2.5">
              {BACKDROP_PRESETS.map((preset) => {
                const isSelected =
                  !settings.customBackdropDataUrl &&
                  settings.backdropId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      onCustomBackdropUpload(undefined);
                      onBackdropChange(preset.id);
                    }}
                    className={`group flex flex-col items-center gap-1.5 rounded-2xl border p-2 text-xs transition-colors cursor-pointer ${
                      isSelected
                        ? "border-[#1f8bff] bg-[#1f8bff]/15 text-white"
                        : "border-white/10 bg-white/5 text-white/75 hover:border-white/25"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      style={{ backgroundImage: preset.gradient }}
                      className="h-10 w-full rounded-xl block"
                    />
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <label className="flex-1 min-h-[42px] inline-flex items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-white/85 hover:bg-white/10 cursor-pointer transition-colors">
                <ImagePlus className="w-4 h-4" aria-hidden="true" />
                <span>اختيار صورة خلفية</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>

              {settings.customBackdropDataUrl && (
                <button
                  type="button"
                  onClick={() => onCustomBackdropUpload(undefined)}
                  className="min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3.5 py-2 text-xs text-white/80 hover:bg-white/10 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>افتراضي</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
