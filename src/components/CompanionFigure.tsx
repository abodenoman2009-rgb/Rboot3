import type { RefObject } from "react";
import type { CharacterForm, KaiStatus } from "../types";

interface CompanionFigureProps {
  form: CharacterForm;
  status: KaiStatus;
  figureRef?: RefObject<HTMLDivElement | null>;
}

export function CompanionFigure({
  form,
  status,
  figureRef,
}: CompanionFigureProps) {
  const isActiveMotion = status === "listening" || status === "speaking";
  const isSpeaking = status === "speaking";
  const isThinking = status === "thinking";
  const isError = status === "error";
  const isSuccess = status === "success";

  const motionClass = isActiveMotion
    ? "animate-char-bob"
    : isThinking
      ? "scale-[1.01] -rotate-[1.2deg]"
      : isSuccess
        ? "scale-[1.03]"
        : isError
          ? "translate-y-[2px]"
          : "";

  const mouthStyle = isSpeaking
    ? {
        transformBox: "fill-box" as const,
        transformOrigin: "center" as const,
        transform: "scaleY(var(--mouth-scale, 1.35))",
      }
    : undefined;

  return (
    <div
      ref={figureRef}
      data-testid="companion-figure"
      data-status={status}
      className={`w-[min(56vw,34dvh,265px)] md:w-[min(36dvh,275px)] drop-shadow-[0_12px_22px_rgba(0,0,0,0.4)] transition-transform duration-300 ${motionClass}`}
    >
      {form === "kid" ? (
        <svg
          viewBox="0 0 200 300"
          role="img"
          aria-label="رفيق بهيئة طفل"
          className="block w-full h-auto"
        >
          <path
            d="M36 300V246Q36 208 78 202H122Q164 208 164 246V300Z"
            fill="#2f9e8f"
          />
          <rect x="88" y="168" width="24" height="40" rx="10" fill="#e9b78f" />
          <path d="M78 202Q100 224 122 202" fill="#e9b78f" />
          <path
            d="M78 202Q100 230 122 202"
            fill="none"
            stroke="#23786d"
            strokeWidth="5"
            strokeLinecap="round"
          />
          <circle cx="47" cy="126" r="10" fill="#efc29b" />
          <circle cx="153" cy="126" r="10" fill="#efc29b" />
          <ellipse cx="100" cy="120" rx="53" ry="56" fill="#f4c9a5" />
          <path
            d="M46 112Q44 58 100 54Q156 58 154 112Q146 88 124 86Q114 98 92 90Q66 88 46 112Z"
            fill="#7a4a26"
          />
          <path
            d="M72 66Q64 50 82 52M118 58Q126 44 138 54"
            stroke="#7a4a26"
            strokeWidth="7"
            strokeLinecap="round"
            fill="none"
          />
          <circle cx="79" cy="126" r="7.5" fill="#2a2118" />
          <circle cx="121" cy="126" r="7.5" fill="#2a2118" />
          <circle cx="81.5" cy="123.5" r="2.6" fill="#fff" />
          <circle cx="123.5" cy="123.5" r="2.6" fill="#fff" />
          <path
            d={
              isError
                ? "M68 110Q79 114 90 108M110 108Q121 114 132 110"
                : isThinking
                  ? "M68 106Q79 100 90 106M110 110Q121 106 132 110"
                  : "M68 108Q79 102 90 108M110 108Q121 102 132 108"
            }
            stroke="#7a4a26"
            strokeWidth="3.5"
            strokeLinecap="round"
            fill="none"
          />
          <circle
            cx="66"
            cy="143"
            r="8"
            fill="#f29b8b"
            opacity={isSuccess ? "0.75" : "0.55"}
          />
          <circle
            cx="134"
            cy="143"
            r="8"
            fill="#f29b8b"
            opacity={isSuccess ? "0.75" : "0.55"}
          />
          {isError ? (
            <path
              d="M90 154Q100 146 110 154"
              fill="none"
              stroke="#a8483f"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          ) : (
            <path
              style={mouthStyle}
              className={
                isSpeaking
                  ? "transition-transform duration-75"
                  : status === "listening"
                    ? "animate-char-talk"
                    : ""
              }
              d={
                isSuccess
                  ? "M86 146Q100 164 114 146Z"
                  : "M88 147Q100 162 112 147Z"
              }
              fill="#a8483f"
              stroke="#a8483f"
              strokeWidth="3"
              strokeLinejoin="round"
            />
          )}
        </svg>
      ) : (
        <svg
          viewBox="0 0 200 300"
          role="img"
          aria-label="رفيق بهيئة شاب"
          className="block w-full h-auto"
        >
          <path
            d="M14 300V250Q14 210 64 202H136Q186 210 186 250V300Z"
            fill="#3b5b92"
          />
          <path d="M80 202L100 236L120 202Z" fill="#f2f2f2" />
          <rect x="86" y="158" width="28" height="48" rx="11" fill="#d9a67c" />
          <circle cx="54" cy="118" r="9" fill="#dfae85" />
          <circle cx="146" cy="118" r="9" fill="#dfae85" />
          <path
            d="M54 104Q54 62 100 62Q146 62 146 104V128Q146 174 100 180Q54 174 54 128Z"
            fill="#e6b48a"
          />
          <path
            d="M50 112Q40 50 100 46Q160 50 150 112Q146 86 126 80Q96 70 70 84Q54 92 50 112Z"
            fill="#2b1d16"
          />
          <path
            d="M70 76Q96 58 132 70"
            stroke="#3d2a20"
            strokeWidth="5"
            strokeLinecap="round"
            fill="none"
          />
          <ellipse cx="80" cy="121" rx="6" ry="6.5" fill="#231a14" />
          <ellipse cx="120" cy="121" rx="6" ry="6.5" fill="#231a14" />
          <circle cx="82" cy="118.8" r="2.2" fill="#fff" />
          <circle cx="122" cy="118.8" r="2.2" fill="#fff" />
          <path
            d={
              isError
                ? "M66 108Q80 112 93 105M107 105Q120 112 134 108"
                : isThinking
                  ? "M66 103Q80 96 93 103M107 107Q120 103 134 108"
                  : "M66 106Q80 98 93 105M107 105Q120 98 134 106"
            }
            stroke="#2b1d16"
            strokeWidth="5"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M100 124V143Q96 148 102 148"
            stroke="#c98f66"
            strokeWidth="3"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M70 150Q100 150 130 150Q128 178 100 178Q72 178 70 150Z"
            fill="#2b1d16"
            opacity="0.18"
          />
          {isError ? (
            <path
              d="M88 159Q100 151 112 159"
              fill="none"
              stroke="#a8483f"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          ) : (
            <path
              style={mouthStyle}
              className={
                isSpeaking
                  ? "transition-transform duration-75"
                  : status === "listening"
                    ? "animate-char-talk"
                    : ""
              }
              d={
                isSuccess
                  ? "M84 151Q100 169 116 151Z"
                  : "M86 152Q100 167 114 152Z"
              }
              fill="#a8483f"
              stroke="#a8483f"
              strokeWidth="3"
              strokeLinejoin="round"
            />
          )}
        </svg>
      )}
    </div>
  );
}
