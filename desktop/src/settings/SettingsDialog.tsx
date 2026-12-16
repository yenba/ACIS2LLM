import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { X } from "lucide-react";

export type SettingsTab = 'general' | 'providers' | 'models' | 'prompt' | 'data';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: "General" },
  { id: 'providers', label: "API Keys" },
  { id: 'models', label: "Models" },
  { id: 'prompt', label: "System Prompt" },
  { id: 'data', label: "Data Management" },
];

type Props = {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  startWindowDrag: (e: ReactMouseEvent<HTMLElement>) => void;
  /** The open tab's content. */
  children: ReactNode;
};

export function SettingsDialog({ tab: activeSettingsTab, onTabChange, onClose, startWindowDrag, children }: Props) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4 animate-in fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) startWindowDrag(e);
      }}
    >
      <div className="bg-card border border-border rounded-lg shadow-2xl w-full max-w-5xl h-[80vh] flex flex-col overflow-hidden animate-in zoom-in-95">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border" onMouseDown={startWindowDrag}>
          <h2 className="text-xl font-semibold pointer-events-none">Settings</h2>
          <button onClick={onClose} className="p-2 rounded-md hover:bg-secondary transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex flex-1 overflow-hidden">
              {/* Sidebar: Categories */}
              <div className="w-56 border-r border-border bg-muted/20 flex flex-col overflow-y-auto">
                <div className="flex-1 p-3 space-y-1">
                  {TABS.map(({ id, label }) => (
                    <button
                      key={id}
                      onClick={() => onTabChange(id)}
                      className={`block w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${activeSettingsTab === id ? 'bg-secondary text-foreground font-medium shadow-sm' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Main Content: Tabs */}
              <div className="flex-1 overflow-y-auto bg-background flex flex-col">
                {children}
              </div>
            </div>
          </div>
        </div>
  );
}

type PromptTabProps = { systemPrompt: string; onSystemPromptChange: (value: string) => void };

export function PromptTab({ systemPrompt, onSystemPromptChange }: PromptTabProps) {
  return (
          <div className="p-6 h-full flex flex-col">
            <h3 className="text-lg font-medium mb-4">System Prompt</h3>
            <textarea
              value={systemPrompt}
              onChange={(e) => onSystemPromptChange(e.target.value)}
              placeholder="Provide custom instructions to guide the model's behavior..."
              className="w-full flex-1 p-3 bg-secondary/50 border border-input rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/30 resize-none min-h-[300px]"
            />
            <p className="text-xs text-muted-foreground mt-2">
              These instructions are sent as the system prompt with every future message.
            </p>
          </div>
  );
}
