import { useEffect, useRef } from "react";
import { ExternalLink, Square, Trash2, Volume2, X } from "lucide-react";
import type { ChatMessage, KaiStatus, QuickPrompt } from "../types";
import { formatDomainFromUrl } from "../utils/chatLogic";

interface ConversationSheetProps {
  open: boolean;
  messages: ChatMessage[];
  quickPrompts: QuickPrompt[];
  status: KaiStatus;
  isLoading: boolean;
  speakingMessageId: string | null;
  onClose: () => void;
  onClearChat: () => void;
  onSendMessage: (text: string) => void;
  onSpeakMessage: (message: ChatMessage) => void;
  onStopSpeaking: () => void;
}

function renderCleanLines(text: string) {
  return text.split("\n").map((line, lineIdx) => {
    const cleanedLine = line.replace(/^>\s*/, "");
    const parts = cleanedLine.split(/(\*\*[^*]+\*\*)/g);
    return (
      <span key={lineIdx} className="block">
        {parts.map((part, idx) => {
          if (part.startsWith("**") && part.endsWith("**")) {
            return (
              <strong key={idx} className="font-bold text-white">
                {part.slice(2, -2)}
              </strong>
            );
          }
          return <span key={idx}>{part}</span>;
        })}
      </span>
    );
  });
}

export function ConversationSheet({
  open,
  messages,
  quickPrompts,
  status,
  isLoading,
  speakingMessageId,
  onClose,
  onClearChat,
  onSendMessage,
  onSpeakMessage,
  onStopSpeaking,
}: ConversationSheetProps) {
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [open, messages.length, isLoading]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="سجل المحادثة"
      className="fixed inset-0 z-40 flex items-end md:items-center justify-center bg-black/65 backdrop-blur-sm p-0 md:p-6"
    >
      <div className="flex h-[82dvh] md:h-[min(82dvh,680px)] w-full max-w-[540px] flex-col rounded-t-3xl md:rounded-3xl border border-white/10 bg-[#14171d] text-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-bold">المحادثة</h2>
            <span aria-hidden="true" className="text-white/40">
              ·
            </span>
            <span className="text-xs text-white/65">
              <span className="font-mono-tabular">{messages.length}</span> رسالة
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClearChat}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-white/80 hover:bg-white/10 hover:text-rose-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>مسح</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق المحادثة"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {messages.map((msg) => {
            const isBot = msg.sender === "bot";
            const isSpeakingThis =
              speakingMessageId === msg.id && status === "speaking";

            return (
              <div
                key={msg.id}
                className={`flex flex-col gap-1 ${
                  isBot ? "items-start" : "items-end"
                }`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-7 ${
                    msg.isError
                      ? "border border-rose-400/30 bg-rose-950/60 text-rose-100"
                      : isBot
                        ? "border border-white/10 bg-[#1f2430] text-white/95 rounded-tr-sm"
                        : "bg-[#1f8bff] text-white rounded-tl-sm"
                  }`}
                >
                  <div>{renderCleanLines(msg.text)}</div>

                  {msg.note && (
                    <p className="mt-2 text-xs text-white/60">{msg.note}</p>
                  )}

                  {msg.sources && msg.sources.length > 0 && (
                    <div className="mt-3 pt-2 border-t border-white/10 space-y-1">
                      <p className="text-xs font-semibold text-sky-300">
                        مصادر البحث
                      </p>
                      <ul className="space-y-1">
                        {msg.sources.map((src) => (
                          <li key={src.uri}>
                            <a
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs text-white/80 hover:text-sky-300 underline-offset-4 hover:underline"
                            >
                              <ExternalLink
                                className="w-3 h-3 shrink-0"
                                aria-hidden="true"
                              />
                              <span className="line-clamp-1">{src.title}</span>
                              <span className="text-white/50 font-mono-tabular">
                                ({formatDomainFromUrl(src.uri)})
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 px-1 text-[11px] text-white/55">
                  <span className="font-mono-tabular">{msg.timestamp}</span>
                  {isBot && !msg.isError && (
                    <>
                      <span aria-hidden="true">·</span>
                      {isSpeakingThis ? (
                        <button
                          type="button"
                          onClick={onStopSpeaking}
                          className="inline-flex items-center gap-1 text-rose-300 hover:text-rose-200 cursor-pointer"
                        >
                          <Square
                            className="w-3 h-3 fill-current"
                            aria-hidden="true"
                          />
                          <span>إيقاف</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSpeakMessage(msg)}
                          className="inline-flex items-center gap-1 hover:text-sky-300 cursor-pointer"
                        >
                          <Volume2 className="w-3 h-3" aria-hidden="true" />
                          <span>استماع</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {isLoading &&
            !(
              messages.length > 0 &&
              messages[messages.length - 1].sender === "bot" &&
              messages[messages.length - 1].text.trim().length > 0
            ) && (
              <div className="flex items-start">
                <div className="rounded-2xl rounded-tr-sm border border-white/10 bg-[#1f2430] px-4 py-3 text-sm text-white/70">
                  يفكر في الإجابة...
                </div>
              </div>
            )}
          <div ref={endRef} />
        </div>

        {/* Quick prompts footer */}
        <div className="flex items-center gap-2 overflow-x-auto border-t border-white/10 bg-[#101217] px-4 py-3">
          {quickPrompts.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSendMessage(item.prompt)}
              className="min-h-[36px] rounded-full border border-white/12 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-white/85 hover:border-[#1f8bff] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
