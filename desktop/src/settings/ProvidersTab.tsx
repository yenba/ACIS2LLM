import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CheckCircle } from "lucide-react";
import { providerLabel } from "../models";

interface KeyStatus { provider: string; configured: boolean; }

type Props = {
  /** Reload the model list after a key or the local provider changes. */
  onModelsChanged: () => Promise<void>;
};

export function ProvidersTab({ onModelsChanged }: Props) {
  const [keyStatus, setKeyStatus] = useState<KeyStatus[]>([]);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [keyBusy, setKeyBusy] = useState<string | null>(null);

  const [localUrl, setLocalUrl] = useState<string>("");
  const [localBusy, setLocalBusy] = useState<boolean>(false);
  const [localStatusMsg, setLocalStatusMsg] = useState<{ type: 'error' | 'success', text: string } | null>(null);
  const [remoteWarning, setRemoteWarning] = useState<string | null>(null);
  // Bumped on every edit, so a slow load does not overwrite what the user typed.
  const localUrlEditVersionRef = useRef(0);

  const refreshKeyStatus = async () => {
    const localUrlVersion = localUrlEditVersionRef.current;
    try { 
      setKeyStatus(await invoke<KeyStatus[]>("get_api_key_status"));
      const url = await invoke<string | null>("get_local_provider");
      if (localUrlEditVersionRef.current === localUrlVersion) {
        setLocalUrl(url ?? "");
      }
    }
    catch (e) { console.error("get_api_key_status failed", e); }
  };

  const saveKey = async (provider: string) => {
    const key = (keyDrafts[provider] || "").trim();
    if (!key) return;
    setKeyBusy(provider);
    try {
      await invoke("set_api_key", { provider, key });
      setKeyDrafts((d) => ({ ...d, [provider]: "" }));
      await refreshKeyStatus();
      await onModelsChanged();
    } catch (e) { console.error("set_api_key failed", e); }
    finally { setKeyBusy(null); }
  };

  const removeKey = async (provider: string) => {
    setKeyBusy(provider);
    try {
      await invoke("delete_api_key", { provider });
      await refreshKeyStatus();
      await onModelsChanged();
    }
    catch (e) { console.error("delete_api_key failed", e); }
    finally { setKeyBusy(null); }
  };

  const saveLocalProvider = async (allowRemote = false) => {
    localUrlEditVersionRef.current += 1;
    setLocalBusy(true);
    setLocalStatusMsg(null);
    setRemoteWarning(null);
    try {
      await invoke("set_local_provider", { url: localUrl, allowRemote });
      setLocalStatusMsg({ type: 'success', text: localUrl.trim() ? 'Connected successfully!' : 'Provider removed.' });
      await onModelsChanged();
    } catch (e) {
      const text = String(e);
      if (text.startsWith("REMOTE_HOST:")) {
        // Ask before sending conversations to a host off this network.
        setRemoteWarning(text.slice("REMOTE_HOST:".length).trim());
      } else {
        console.error("set_local_provider failed", e);
        setLocalStatusMsg({ type: 'error', text });
      }
    } finally {
      setLocalBusy(false);
    }
  };

  useEffect(() => {
    refreshKeyStatus();
  }, []);

  return (
    <div className="flex flex-col h-full">
      <div className="p-6 pb-4 border-b border-border">
        <div className="mb-6">
          <h3 className="text-lg font-medium mb-2">API Keys</h3>
          <p className="text-xs text-muted-foreground mb-4">
            Stored securely in the macOS Keychain. Required for the embedded assistant.
          </p>
          <div className="space-y-2.5">
            {keyStatus.map(({ provider, configured }) => (
              <div key={provider} className="flex items-center gap-2">
                <span className="w-32 text-sm text-foreground">{providerLabel(provider)}</span>
                {configured ? (
                  <>
                    <span className="text-xs font-medium text-emerald-400 flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5" /> Configured
                    </span>
                    <button
                      onClick={() => removeKey(provider)}
                      disabled={keyBusy === provider}
                      className="text-xs font-medium text-red-400 hover:text-red-300 hover:underline ml-2 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      type="password"
                      value={keyDrafts[provider] ?? ""}
                      onChange={(e) => setKeyDrafts((d) => ({ ...d, [provider]: e.target.value }))}
                      placeholder="Paste API key"
                      className="flex-1 px-2 py-1.5 text-sm rounded-md border border-input bg-secondary/50 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/30"
                    />
                    <button
                      onClick={() => saveKey(provider)}
                      disabled={keyBusy === provider || !(keyDrafts[provider] || "").trim()}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-primary text-primary-foreground disabled:opacity-50"
                    >
                      Save
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="mb-6">
          <h3 className="text-lg font-medium mb-2">Local Provider</h3>
          <p className="text-xs text-muted-foreground mb-3">
            Connect to an OpenAI-compatible local API (e.g. llama.cpp, LM Studio, Ollama). Point this to the base URL that exposes <code className="bg-muted px-1 rounded text-foreground">/models</code> (typically <code className="bg-muted px-1 rounded text-foreground">http://localhost:11434/v1</code> or <code className="bg-muted px-1 rounded text-foreground">http://localhost:8080/v1</code>).
          </p>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={localUrl}
                onChange={(e) => {
                  localUrlEditVersionRef.current += 1;
                  setLocalStatusMsg(null);
                  setLocalUrl(e.target.value);
                }}
                placeholder="http://localhost:11434/v1"
                className="flex-1 px-3 py-2 text-sm rounded-md border border-input bg-secondary/50 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/30"
              />
              <button
                onClick={() => saveLocalProvider(false)}
                disabled={localBusy}
                className="px-3 py-2 text-xs font-medium rounded-md bg-primary text-primary-foreground disabled:opacity-50"
              >
                {localBusy ? "Saving…" : localUrl.trim() ? "Save" : "Remove"}
              </button>
            </div>
            {localStatusMsg && (
              <p className={`text-xs font-medium ${localStatusMsg.type === 'error' ? 'text-red-400' : 'text-emerald-400'}`}>
                {localStatusMsg.text}
              </p>
            )}
            {remoteWarning && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
                <p className="font-medium text-amber-600 dark:text-amber-400">{remoteWarning}</p>
                <p className="text-muted-foreground">Only continue if you trust this server with your questions and answers.</p>
                <div className="flex gap-2">
                  <button
                    onClick={() => saveLocalProvider(true)}
                    disabled={localBusy}
                    className="px-3 py-1.5 font-medium rounded-md bg-amber-600 text-white disabled:opacity-50"
                  >
                    Use it anyway
                  </button>
                  <button
                    onClick={() => setRemoteWarning(null)}
                    className="px-3 py-1.5 font-medium rounded-md bg-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
