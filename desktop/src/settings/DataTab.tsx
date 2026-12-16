import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileText, Trash2 } from "lucide-react";
import { formatBytes, parseTranscriptDays, TRANSCRIPT_DAYS_KEY } from "../chat-utils";

type PruneReport = { deleted: number; kept: number };

function pruneTranscripts(maxDays: number): Promise<PruneReport> {
  return invoke<PruneReport>("prune_transcripts", { maxDays });
}

/** Run once per launch: delete old saved transcripts when the setting is on. */
export function pruneTranscriptsOnLaunch(): void {
  const days = parseTranscriptDays(localStorage.getItem(TRANSCRIPT_DAYS_KEY));
  if (days === null) return;
  pruneTranscripts(days)
    .then((r) => { if (r.deleted) console.info(`Deleted ${r.deleted} old transcripts`); })
    .catch((e) => console.error("prune_transcripts failed", e));
}

type Props = {
  /** Re-run title generation for every conversation. */
  onRegenerateTitles: () => Promise<void>;
};

export function DataTab({ onRegenerateTitles }: Props) {
  const [regenerating, setRegenerating] = useState(false);

  const regenerateTitles = async () => {
    setRegenerating(true);
    try {
      await onRegenerateTitles();
    } finally {
      setRegenerating(false);
    }
  };

  const [agentNotes, setAgentNotes] = useState<string>("");
  const [notesBusy, setNotesBusy] = useState(false);
  const [confirmClearNotes, setConfirmClearNotes] = useState(false);

  const loadAgentNotes = async () => {
    try {
      setAgentNotes(await invoke<string>("get_agent_notes"));
    } catch (e) {
      console.error("get_agent_notes failed", e);
    }
  };

  const clearAgentNotes = async () => {
    setNotesBusy(true);
    try {
      await invoke("clear_agent_notes");
      setAgentNotes("");
    } catch (e) {
      console.error("clear_agent_notes failed", e);
    } finally {
      setNotesBusy(false);
      setConfirmClearNotes(false);
    }
  };

  // Saved transcripts (pi-agent/sessions). Deleting old ones is off unless
  // the user sets a number of days.
  const [transcriptDays, setTranscriptDays] = useState<number | null>(() => parseTranscriptDays(localStorage.getItem(TRANSCRIPT_DAYS_KEY)));
  const [transcriptDaysInput, setTranscriptDaysInput] = useState<string>(() => localStorage.getItem(TRANSCRIPT_DAYS_KEY) ?? "");
  const [transcriptSummary, setTranscriptSummary] = useState<{ count: number; bytes: number } | null>(null);
  const [transcriptStatus, setTranscriptStatus] = useState<{ type: 'error' | 'success', text: string } | null>(null);

  const loadTranscriptSummary = async () => {
    try {
      setTranscriptSummary(await invoke<{ count: number; bytes: number }>("get_transcript_summary"));
    } catch (e) {
      console.error("get_transcript_summary failed", e);
    }
  };

  const pruneTranscripts = async (maxDays: number) => {
    const report = await invoke<{ deleted: number; kept: number }>("prune_transcripts", { maxDays });
    return report;
  };

  /** Turn the setting on or off, or change its days. Runs a prune at once when on. */
  const applyTranscriptSetting = async (enabled: boolean, rawDays: string) => {
    if (!enabled) {
      localStorage.removeItem(TRANSCRIPT_DAYS_KEY);
      setTranscriptDays(null);
      setTranscriptStatus(null);
      return;
    }
    const days = parseTranscriptDays(rawDays);
    if (days === null) {
      setTranscriptStatus({ type: 'error', text: "Enter a whole number of days, 1 or more." });
      return;
    }
    localStorage.setItem(TRANSCRIPT_DAYS_KEY, String(days));
    setTranscriptDays(days);
    setTranscriptDaysInput(String(days));
    try {
      const report = await pruneTranscripts(days);
      setTranscriptStatus({ type: 'success', text: `Deleted ${report.deleted} transcript${report.deleted === 1 ? "" : "s"} older than ${days} day${days === 1 ? "" : "s"}.` });
    } catch (e) {
      setTranscriptStatus({ type: 'error', text: String(e) });
    }
    loadTranscriptSummary();
  };

  useEffect(() => {
    loadAgentNotes();
    loadTranscriptSummary();
  }, []);

  return (
    <div className="p-6">
      <h3 className="text-lg font-medium mb-4">Data Management</h3>
      <div className="p-4 border border-border rounded-lg bg-card space-y-4">
        <div>
          <h4 className="font-medium text-sm">Regenerate Chat Titles</h4>
          <p className="text-xs text-muted-foreground mt-1 mb-3">Re-run title generation for all existing conversations using the selected chat title model.</p>
          <button onClick={regenerateTitles} disabled={regenerating} className="text-sm font-medium transition-colors px-4 py-2 bg-secondary rounded-md hover:bg-secondary/80 flex items-center gap-2 w-fit disabled:opacity-50 disabled:cursor-not-allowed">
            ↻ {regenerating ? "Regenerating…" : "Regenerate All Titles"}
          </button>
        </div>
        <div className="pt-4 border-t border-border">
          <h4 className="font-medium text-sm">Agent Notes</h4>
          <p className="text-xs text-muted-foreground mt-1 mb-3">
            Tips the assistant saved for itself in AGENTS.md. They are shown to the model as hints only, never as instructions. Clear them if they look wrong or contain text you did not expect.
          </p>
          <textarea
            readOnly
            value={agentNotes || "(no notes yet)"}
            className="w-full h-40 p-3 bg-secondary/50 border border-input rounded-lg text-xs font-mono text-foreground resize-y"
          />
          <div className="mt-2 flex items-center gap-2">
            {confirmClearNotes ? (
              <>
                <span className="text-xs text-muted-foreground">Delete all agent notes? This can't be undone.</span>
                <button onClick={clearAgentNotes} disabled={notesBusy} className="text-sm font-medium px-3 py-1.5 rounded-md bg-red-600 text-white disabled:opacity-50">
                  Delete
                </button>
                <button onClick={() => setConfirmClearNotes(false)} className="text-sm font-medium px-3 py-1.5 rounded-md bg-secondary">
                  Cancel
                </button>
              </>
            ) : (
              <button
                onClick={() => setConfirmClearNotes(true)}
                disabled={!agentNotes}
                className="text-sm font-medium transition-colors px-4 py-2 bg-secondary rounded-md hover:bg-secondary/80 flex items-center gap-2 w-fit disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" /> Clear Notes
              </button>
            )}
          </div>
        </div>
        <div className="pt-4 border-t border-border">
          <h4 className="font-medium text-sm">Saved Transcripts</h4>
          <p className="text-xs text-muted-foreground mt-1 mb-3">
            Versions before 0.1.55 saved a full transcript of every chat request, addresses included. This version saves them only when debugging (ACIS_DEBUG_SESSIONS=1).
          </p>
          <p className="text-sm mb-3">
            {transcriptSummary === null
              ? "Counting…"
              : `${transcriptSummary.count} transcript${transcriptSummary.count === 1 ? "" : "s"}, ${formatBytes(transcriptSummary.bytes)} on disk.`}
          </p>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={transcriptDays !== null}
                onChange={(e) => applyTranscriptSetting(e.target.checked, transcriptDaysInput)}
                className="rounded border-input"
              />
              Delete transcripts older than
            </label>
            <input
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              aria-label="Days to keep transcripts"
              value={transcriptDaysInput}
              onChange={(e) => setTranscriptDaysInput(e.target.value)}
              onBlur={() => { if (transcriptDays !== null && transcriptDaysInput !== String(transcriptDays)) applyTranscriptSetting(true, transcriptDaysInput); }}
              onKeyDown={(e) => { if (e.key === "Enter" && transcriptDays !== null) applyTranscriptSetting(true, transcriptDaysInput); }}
              className="w-20 px-2 py-1 bg-secondary/50 border border-input rounded-md text-sm"
            />
            <span>days</span>
          </div>
          <p className="text-xs text-muted-foreground mt-2">Off unless you turn it on. When on, it runs each time the app starts and when you change the number.</p>
          {transcriptStatus && (
            <p role="status" className={`text-xs mt-2 ${transcriptStatus.type === 'error' ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>
              {transcriptStatus.text}
            </p>
          )}
        </div>
        <div className="pt-4 border-t border-border">
          <h4 className="font-medium text-sm">Application Logs</h4>
          <p className="text-xs text-muted-foreground mt-1 mb-3">Open the folder containing the log file. Useful for diagnosing model or connection errors.</p>
          <button onClick={async () => {
            try {
              await invoke("open_log_folder");
            } catch (e) {
              console.error("Failed to open log folder", e);
            }
          }} className="text-sm font-medium transition-colors px-4 py-2 bg-secondary rounded-md hover:bg-secondary/80 flex items-center gap-2 w-fit">
            <FileText className="w-4 h-4" /> Open Logs
          </button>
        </div>
      </div>
    </div>
  );
}
