import { memo, useState } from "react";
import { Check, ChevronRight, CloudSun, Copy, RefreshCw, User } from "lucide-react";
import { BotMessageBody } from "./BotMessage";
import type { Message } from "./chat-utils";

type Props = {
  msg: Message;
  /** This message is still being written. */
  streaming: boolean;
  /** Set only on the last answer, when a new one can be asked for. */
  onRegenerate?: () => void;
};

/** One chat message. Memoized so a streamed line re-renders only the message it changes. */
export const ChatMessage = memo(function ChatMessage({ msg, streaming, onRegenerate }: Props) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const copy = () => {
    navigator.clipboard.writeText(msg.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className={`flex items-start gap-4 group/msg ${
        msg.role === "user" ? "justify-end" : "justify-start"
      }`}
    >
      {msg.role === "bot" && (
        <div className="w-8 h-8 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
          <CloudSun className="w-5 h-5 text-primary" />
        </div>
      )}
      <div
        className={`px-4 py-3 rounded-lg max-w-[85%] overflow-x-auto ${
          msg.role === "user"
            ? "bg-primary text-primary-foreground shadow-sm whitespace-pre-wrap"
            : "bg-secondary text-secondary-foreground border border-border shadow-sm prose prose-sm dark:prose-invert"
        }`}
      >
        {msg.role === "bot" ? (
          <BotMessageBody
            content={msg.content}
            images={msg.images}
            streaming={streaming}
          />
        ) : (
          msg.content
        )}
        {msg.role === "bot" && (
          <div className="mt-3 pt-3 border-t border-border/50 text-xs text-muted-foreground">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                {msg.stats && (
                   <div className="flex items-center gap-3">
                     <span title="Time to first token">TTFT: {(msg.stats.ttft / 1000).toFixed(2)}s</span>
                     <span title="Chunks per second (line-level granularity)">Speed: {(msg.stats.tokens / (Math.max(1, msg.stats.totalTime - msg.stats.ttft) / 1000)).toFixed(1)} chunks/s</span>
                     <span title="Total response time">Total: {(msg.stats.totalTime / 1000).toFixed(2)}s</span>
                   </div>
                )}
                {msg.steps && msg.steps.length > 0 && (
                  <button
                    onClick={() => setExpanded(e => !e)}
                    className="flex items-center gap-1 hover:text-foreground transition-colors"
                    title="Show tool execution steps"
                  >
                    <ChevronRight className={`w-3 h-3 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    {msg.steps.length} step{msg.steps.length !== 1 ? 's' : ''}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 opacity-0 group-hover/msg:opacity-100 transition-opacity">
                <button onClick={copy} className="p-1.5 hover:bg-background rounded-md transition-colors" title="Copy Message">
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                {onRegenerate && (
                  <button onClick={onRegenerate} className="p-1.5 hover:bg-background rounded-md transition-colors" title="Regenerate Response">
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            {msg.steps && expanded && (
              <div className="mt-2 font-mono text-[11px] leading-relaxed bg-background/50 rounded-md px-3 py-2 border border-border/30">
                {msg.steps.map((step, si) => (
                  <div key={si} className="flex items-start gap-2 text-muted-foreground">
                    <span className="shrink-0 w-3 text-center text-muted-foreground/80">✓</span>
                    <span className="flex-1">{step.text}</span>
                    <span className="tabular-nums shrink-0 ml-2">{step.time}s</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {msg.role === "user" && (
        <div className="w-8 h-8 rounded-md bg-primary flex items-center justify-center shrink-0">
          <User className="w-5 h-5 text-primary-foreground" />
        </div>
      )}
    </div>
  );
});

export type StatusEntry = { text: string; time: number };

type RunStatusProps = { hasFirstToken: boolean; statusLog: StatusEntry[]; elapsedSeconds: number };

/** The agent's progress while an answer is on its way. */
export function RunStatus({ hasFirstToken, statusLog, elapsedSeconds }: RunStatusProps) {
  return (
    <div className="flex items-start gap-4 justify-start">
      <div className="w-8 h-8 rounded-md bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
        <CloudSun className={`w-5 h-5 text-primary ${!hasFirstToken ? 'animate-pulse' : ''}`} />
      </div>
      {!hasFirstToken ? (
        <div className="font-mono text-xs leading-relaxed px-3 py-2.5 rounded-lg bg-secondary border border-border min-w-[260px] max-w-[480px]">
          {statusLog.length > 0 ? (
            <div className="flex flex-col gap-px">
              {statusLog.map((entry, i) => {
                const isLatest = i === statusLog.length - 1;
                return (
                  <div key={i} className={`flex items-start gap-2 ${isLatest ? 'text-foreground' : 'text-muted-foreground'}`}>
                    {isLatest ? (
                      <span className="shrink-0 w-3 text-center text-primary animate-spin">⟳</span>
                    ) : (
                      <span className="shrink-0 w-3 text-center text-muted-foreground/80">✓</span>
                    )}
                    <span className="flex-1">{entry.text}</span>
                    <span className="tabular-nums shrink-0 text-muted-foreground/80 ml-2">{entry.time}s</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <span className="text-muted-foreground">Initializing…</span>
          )}
          <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t border-border/60 text-muted-foreground/90">
            <span>{statusLog.length} step{statusLog.length !== 1 ? 's' : ''}</span>
            <span className="tabular-nums">{elapsedSeconds}s elapsed</span>
          </div>
        </div>
      ) : (
        <div className="px-4 py-3 rounded-lg bg-secondary border border-border">
          <div className="flex gap-1 items-center h-5">
            <div className="w-2 h-2 bg-muted-foreground rounded-full animate-bounce" />
            <div className="w-2 h-2 bg-muted-foreground rounded-full animate-bounce [animation-delay:-0.15s]" />
            <div className="w-2 h-2 bg-muted-foreground rounded-full animate-bounce [animation-delay:-0.3s]" />
          </div>
        </div>
      )}
    </div>
  );
}
