import { useState, useEffect, useRef, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Send, Settings, User, Star, CheckCircle, X, Check, Plus, Trash2, Pencil, Square, ChevronDown, ChevronRight, CloudSun, Download, Copy, RefreshCw, FileText, Search } from "lucide-react";
import { US_CITIES } from "./cities";
import {
  loadStoredConversations,
  normalizeTitle,
  deriveFallbackTitle,
  parseConversationTitle,
  applyGeneratedTitle,
  bumpTitleRevision,
  titleRevision,
  formatBytes,
  parseTranscriptDays,
  TRANSCRIPT_DAYS_KEY,
  type Conversation,
  type TitleRevisions,
} from "./chat-utils";
import { BotMessageBody } from "./BotMessage";
import "./App.css";


type Model = {
  id: string;
  selector?: string;
  name?: string;
  provider?: string;
  contextWindow?: number;
};


function startWindowDrag(e: ReactMouseEvent<HTMLElement>) {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest("button, input, textarea, select, a")) return;
  e.preventDefault();
  getCurrentWindow().startDragging().catch((err) => console.error("startDragging failed", err));
}

type OmpEventPayload = { requestId?: string; text?: string };

function parseOmpPayload(payload: unknown): { requestId?: string; text: string } {
  if (typeof payload === "string") return { text: payload };
  if (payload && typeof payload === "object") {
    const p = payload as OmpEventPayload;
    return { requestId: p.requestId, text: typeof p.text === "string" ? p.text : "" };
  }
  return { text: "" };
}

const LEGACY_SYSTEM_PROMPT = `You are a capable agent with access to ACIS weather tools.
Important: Your bash tool automatically executes inside the workspace directory. Do not use cd to navigate there.

Before delivering your final answer, briefly review your trajectory.
If you encountered errors, misunderstood the API, or found an inefficient approach, use the \`bash\` or \`write\` tools to append a short tip to \`AGENTS.md\` in your workspace directory so you do not make the same mistake next time.
After updating the file (or if no update is needed), present your final answer.`;

const DEFAULT_SYSTEM_PROMPT = `You are ACIS Chat, a weather and climate assistant for historical US observations.

Use the acis-weather skill for weather questions. Read its SKILL.md and use its Python tools instead of answering from memory. If requested data is unavailable (forecasts, non-US locations, hourly data), say so clearly.

Your bash tool automatically runs inside the workspace directory. Do not use cd to navigate there.

Answer with the station or location, date range, units, and what the data shows. Use tables for multi-row comparisons, and say when data is missing or incomplete.

Before delivering your final answer, review your result and trajectory. If you hit an error, used a wrong API, or found a better approach, append a short tip to AGENTS.md in your workspace directory with the bash tool. Then present your final answer.`;

/** Earlier default prompts, replaced by the current default when found unchanged. */
const PREVIOUS_DEFAULT_SYSTEM_PROMPTS = [
  LEGACY_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPT.replace("with the bash tool.", "with the write or bash tool."),
];

/** Wait this long after the last change before saving conversations. */
const SAVE_DEBOUNCE_MS = 750;

const STATE_MAP: Record<string, string> = {
  'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA',
  'colorado': 'CO', 'connecticut': 'CT', 'delaware': 'DE', 'florida': 'FL', 'georgia': 'GA',
  'hawaii': 'HI', 'idaho': 'ID', 'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA',
  'kansas': 'KS', 'kentucky': 'KY', 'louisiana': 'LA', 'maine': 'ME', 'maryland': 'MD',
  'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN', 'mississippi': 'MS', 'missouri': 'MO',
  'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH',
  'oklahoma': 'OK', 'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', 'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT',
  'virginia': 'VA', 'washington': 'WA', 'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY',
  'district of columbia': 'DC',
};

export default function App() {
  // Parse stored history once at startup.
  const [initialConversations] = useState<Conversation[]>(loadStoredConversations);
  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(
    () => initialConversations[0]?.id ?? null,
  );
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [regeneratingTitles, setRegeneratingTitles] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  
  const isResizingRef = useRef(false);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizingRef.current) return;
      let newWidth = e.clientX;
      if (newWidth < 200) newWidth = 200;
      if (newWidth > 600) newWidth = 600;
      setSidebarWidth(newWidth);
    };
    const handleMouseUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = 'default';
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);
  
  const processingConversationIdRef = useRef<string | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const modelsRequestSeqRef = useRef(0);
  const titleRevisionsRef = useRef<TitleRevisions>(new Map());
  const localUrlEditVersionRef = useRef(0);
  
  const [storageError, setStorageError] = useState<string | null>(null);
  const pendingSaveRef = useRef<Conversation[] | null>(null);

  // Save conversations a moment after the last change, not on every streamed
  // line. A full store must not take the window down with it.
  const flushConversations = () => {
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    try {
      localStorage.setItem("omp-conversations", JSON.stringify(pending));
      setStorageError(null);
    } catch (e) {
      console.error("Saving conversations failed", e);
      setStorageError("Chat history could not be saved: browser storage is full. Delete some old conversations to free space.");
    }
  };

  useEffect(() => {
    pendingSaveRef.current = conversations;
    const timer = setTimeout(flushConversations, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [conversations]);

  useEffect(() => {
    window.addEventListener("beforeunload", flushConversations);
    return () => {
      window.removeEventListener("beforeunload", flushConversations);
      flushConversations();
    };
  }, []);
  
  const currentConversation = conversations.find(c => c.id === currentConversationId);
  const messages = currentConversation?.messages || [];
  const [input, setInput] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [modelSearch, setModelSearch] = useState("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [titleModel, setTitleModel] = useState<string>(() => localStorage.getItem("omp-title-model") || "");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [hasFirstToken, setHasFirstToken] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [statusLog, setStatusLog] = useState<{text: string; time: number}[]>([]);
  
  const [activeProvider, setActiveProvider] = useState<string>("");
  const [systemPrompt, setSystemPrompt] = useState<string>("");
  const [promptSeed, setPromptSeed] = useState(() => Date.now().toString());
  
  const [useRelativeDates, setUseRelativeDates] = useState(() => localStorage.getItem("useRelativeDates") === "true");

  const [activeSettingsTab, setActiveSettingsTab] = useState<'general' | 'providers' | 'models' | 'prompt' | 'data'>('general');
  
  interface KeyStatus { provider: string; configured: boolean; }
  
  const PROVIDER_LABELS: Record<string, string> = {
    anthropic: "Anthropic", openai: "OpenAI", openrouter: "OpenRouter",
    "opencode-go": "OpenCode Go", local: "Local",
  };
  
  const [keyStatus, setKeyStatus] = useState<KeyStatus[]>([]);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [keyBusy, setKeyBusy] = useState<string | null>(null);
  
  const [localUrl, setLocalUrl] = useState<string>("");
  const [localBusy, setLocalBusy] = useState<boolean>(false);
  const [localStatusMsg, setLocalStatusMsg] = useState<{ type: 'error' | 'success', text: string } | null>(null);
  
  const fetchModels = async () => {
    const requestId = ++modelsRequestSeqRef.current;
    try {
      const jsonStr: string = await invoke("get_models");
      if (requestId !== modelsRequestSeqRef.current) return;
      const parsed = JSON.parse(jsonStr);
      const fetchedModels: Model[] = parsed.models || [];
      setModels(fetchedModels);
      setModelsError(null);
      
      const storedSelected = localStorage.getItem("omp-model") || "";
      if (fetchedModels.length > 0) {
        if (!storedSelected || !fetchedModels.some(m => m.id === storedSelected)) {
          setSelectedModel(fetchedModels[0].id);
          localStorage.setItem("omp-model", fetchedModels[0].id);
        }
      }
      const storedTitleModel = localStorage.getItem("omp-title-model") || "";
      if (storedTitleModel && !fetchedModels.some(m => m.id === storedTitleModel)) {
        setTitleModel("");
        localStorage.removeItem("omp-title-model");
      }
    } catch (e: any) {
      if (requestId !== modelsRequestSeqRef.current) return;
      console.error("Failed to fetch models", e);
      setModelsError(String(e));
    }
  };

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
  
  useEffect(() => {
    if (isSettingsOpen) {
      refreshKeyStatus();
      fetchModels();
    }
  }, [isSettingsOpen]);
  
  const saveKey = async (provider: string) => {
    const key = (keyDrafts[provider] || "").trim();
    if (!key) return;
    setKeyBusy(provider);
    try {
      await invoke("set_api_key", { provider, key });
      setKeyDrafts((d) => ({ ...d, [provider]: "" }));
      await refreshKeyStatus();
      await fetchModels();
    } catch (e) { console.error("set_api_key failed", e); }
    finally { setKeyBusy(null); }
  };
  
  const removeKey = async (provider: string) => {
    setKeyBusy(provider);
    try {
      await invoke("delete_api_key", { provider });
      await refreshKeyStatus();
      await fetchModels();
    }
    catch (e) { console.error("delete_api_key failed", e); }
    finally { setKeyBusy(null); }
  };

  const [remoteWarning, setRemoteWarning] = useState<string | null>(null);

  const saveLocalProvider = async (allowRemote = false) => {
    localUrlEditVersionRef.current += 1;
    setLocalBusy(true);
    setLocalStatusMsg(null);
    setRemoteWarning(null);
    try {
      await invoke("set_local_provider", { url: localUrl, allowRemote });
      setLocalStatusMsg({ type: 'success', text: localUrl.trim() ? 'Connected successfully!' : 'Provider removed.' });
      await fetchModels();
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

  // Once per launch, when the setting is on
  useEffect(() => {
    const days = parseTranscriptDays(localStorage.getItem(TRANSCRIPT_DAYS_KEY));
    if (days === null) return;
    pruneTranscripts(days)
      .then((r) => { if (r.deleted) console.info(`Deleted ${r.deleted} old transcripts`); })
      .catch((e) => console.error("prune_transcripts failed", e));
  }, []);

  useEffect(() => {
    if (isSettingsOpen && activeSettingsTab === 'data') {
      loadAgentNotes();
      loadTranscriptSummary();
    }
  }, [isSettingsOpen, activeSettingsTab]);
  const [favoriteCities, setFavoriteCities] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("favoriteCities") || "[]"); } catch { return []; }
  });
  const [newCityInput, setNewCityInput] = useState("");
  const [showCitySuggestions, setShowCitySuggestions] = useState(false);
  const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState(-1);

  const citySuggestions = useMemo(() => {
    if (newCityInput.trim().length < 2) return [];
    const q = newCityInput.toLowerCase();
    return US_CITIES.filter(c => c.toLowerCase().includes(q) && !favoriteCities.includes(c)).slice(0, 6);
  }, [newCityInput, favoriteCities]);

  const formatCityName = (raw: string): string => {
    // Split on comma or last space to find city vs state
    let city: string, state: string;
    if (raw.includes(',')) {
      const parts = raw.split(',').map(s => s.trim());
      city = parts[0];
      state = parts.slice(1).join(',').trim();
    } else {
      // Try to detect state as last word(s)
      const words = raw.trim().split(/\s+/);
      // Check if last 2 words form a state name
      if (words.length >= 3 && STATE_MAP[(words.slice(-2).join(' ')).toLowerCase()]) {
        state = words.slice(-2).join(' ');
        city = words.slice(0, -2).join(' ');
      } else if (words.length >= 2) {
        state = words[words.length - 1];
        city = words.slice(0, -1).join(' ');
      } else {
        return raw.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
      }
    }
    // Title-case the city
    const titleCity = city.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    // Resolve state: full name -> abbreviation, or uppercase if already short
    const stateLower = state.toLowerCase().trim();
    const stateAbbr = STATE_MAP[stateLower] || (state.trim().length === 2 ? state.trim().toUpperCase() : state.trim());
    return `${titleCity}, ${stateAbbr}`;
  };

  // Auto-format city names in the background
  useEffect(() => {
    if (favoriteCities.length === 0) return;
    const timer = setTimeout(() => {
      const formatted = favoriteCities.map(formatCityName);
      const changed = formatted.some((f, i) => f !== favoriteCities[i]);
      if (changed) {
        setFavoriteCities(formatted);
        localStorage.setItem("favoriteCities", JSON.stringify(formatted));
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [favoriteCities, promptSeed]);
  
  const handleToggleRelativeDates = () => {
    const newVal = !useRelativeDates;
    setUseRelativeDates(newVal);
    localStorage.setItem("useRelativeDates", newVal.toString());
  };

  const startTimeRef = useRef<number>(0);
  const ttftRef = useRef<number | null>(null);
  const tokensRef = useRef<number>(0);
  const statusLogRef = useRef<{text: string; time: number}[]>([]);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Set<number>>(new Set());

  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Initialization
  useEffect(() => {
    // Load local storage preferences
    let storedFavs: string[] = [];
    try {
      const parsed = JSON.parse(localStorage.getItem("omp-favorites") || "[]");
      if (Array.isArray(parsed)) storedFavs = parsed;
    } catch {
      storedFavs = [];
    }
    setFavorites(storedFavs);
    
    const storedDefault = localStorage.getItem("omp-default-model") || "";
    setDefaultModel(storedDefault);
    
    const storedSelected = localStorage.getItem("omp-model") || storedDefault;
    setSelectedModel(storedSelected);
    
    const storedSystemPrompt = localStorage.getItem("omp-system-prompt");
    const isOldDefault = storedSystemPrompt !== null && PREVIOUS_DEFAULT_SYSTEM_PROMPTS.includes(storedSystemPrompt);
    const initialSystemPrompt = !storedSystemPrompt || isOldDefault
      ? DEFAULT_SYSTEM_PROMPT
      : storedSystemPrompt;
    if (isOldDefault) {
      localStorage.setItem("omp-system-prompt", DEFAULT_SYSTEM_PROMPT);
    }
    setSystemPrompt(initialSystemPrompt);

    fetchModels();

    const unlistenOutput = listen("omp-output", (event) => {
      const { requestId, text } = parseOmpPayload(event.payload);
      if (requestId && requestId !== activeRequestIdRef.current) return;
      if (!text) return;
      if (ttftRef.current === null) {
        ttftRef.current = Date.now() - startTimeRef.current;
        setHasFirstToken(true);
      }
      tokensRef.current += 1;
      const targetId = processingConversationIdRef.current;
      if (!targetId) return;
      setConversations((prev) => {
        return prev.map(conv => {
          if (conv.id === targetId) {
            const lastMsg = conv.messages[conv.messages.length - 1];
            if (lastMsg && lastMsg.role === "bot") {
              return {
                ...conv,
                messages: [
                  ...conv.messages.slice(0, -1),
                  { ...lastMsg, content: lastMsg.content + text }
                ],
                updatedAt: Date.now()
              };
            } else {
              return {
                ...conv,
                messages: [...conv.messages, { role: "bot", content: text }],
                updatedAt: Date.now()
              };
            }
          }
          return conv;
        });
      });
    });

    const unlistenStatus = listen("omp-status", (event) => {
      const { requestId, text } = parseOmpPayload(event.payload);
      if (requestId && requestId !== activeRequestIdRef.current) return;
      if (text.trim()) {
        const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
        const entry = { text: text.trim(), time: elapsed };
        setStatusLog(prev => [...prev, entry]);
        statusLogRef.current = [...statusLogRef.current, entry];
      }
    });

    const unlistenDone = listen("omp-done", (event) => {
      const { requestId } = parseOmpPayload(event.payload);
      if (requestId && requestId !== activeRequestIdRef.current) return;
      activeRequestIdRef.current = null;
      const targetId = processingConversationIdRef.current;
      processingConversationIdRef.current = null;
      setIsProcessing(false);
      const totalTime = Date.now() - startTimeRef.current;
      if (!targetId) return;
      setConversations((prev) => {
        return prev.map(conv => {
          if (conv.id === targetId) {
            const lastMsg = conv.messages[conv.messages.length - 1];
            if (lastMsg && lastMsg.role === "bot") {
              return {
                ...conv,
                messages: [
                  ...conv.messages.slice(0, -1),
                  {
                    ...lastMsg,
                    stats: {
                      ttft: ttftRef.current || 0,
                      tokens: tokensRef.current,
                      totalTime
                    },
                    steps: statusLogRef.current.length > 0 ? [...statusLogRef.current] : undefined
                  }
                ]
              };
            }
          }
          return conv;
        });
      });
    });

    return () => {
      unlistenOutput.then((f) => f());
      unlistenDone.then((f) => f());
      unlistenStatus.then((f) => f());
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Elapsed timer for the typing indicator during TTFT wait
  useEffect(() => {
    if (!isProcessing) {
      setElapsedSeconds(0);
      setStatusLog([]);
      statusLogRef.current = [];
      setHasFirstToken(false);
      return;
    }
    const interval = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [isProcessing]);

  // Derived state for Settings Modal
  const providers = useMemo(() => {
    const pSet = new Set<string>();
    models.forEach(m => {
      if (m.provider) pSet.add(m.provider);
      else pSet.add("unknown");
    });
    return Array.from(pSet).sort();
  }, [models]);

  const modelsByProvider = useMemo(() => {
    const groups = new Map<string, Model[]>();
    models.forEach(m => {
      const provider = m.provider || "unknown";
      const list = groups.get(provider) ?? [];
      list.push(m);
      groups.set(provider, list);
    });
    return Array.from(groups.entries()).sort(([a], [b]) =>
      (PROVIDER_LABELS[a] ?? a).localeCompare(PROVIDER_LABELS[b] ?? b)
    );
  }, [models]);

  const effectiveTitleModel = titleModel && models.some(m => m.id === titleModel)
    ? titleModel
    : selectedModel;

  useEffect(() => {
    if (providers.length === 0) return;
    if (!activeProvider || (activeProvider !== 'Favorites' && !providers.includes(activeProvider))) {
      setActiveProvider(providers[0]);
    }
  }, [providers, activeProvider]);

  const activeModels = useMemo(() => {
    if (activeProvider === 'Favorites') {
      return models.filter(m => favorites.includes(m.id));
    }
    return models.filter(m => (m.provider || "unknown") === activeProvider);
  }, [models, activeProvider, favorites]);

  const filteredActiveModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return activeModels;
    return activeModels.filter(m =>
      (m.name || "").toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
    );
  }, [activeModels, modelSearch]);

  // Derived state for Quick Picker
  const quickPickerModels = useMemo(() => {
    const list = models.filter(m => favorites.includes(m.id) || m.id === selectedModel);
    // ensure unique
    return Array.from(new Map(list.map(item => [item.id, item])).values());
  }, [models, favorites, selectedModel]);

  // Actions
  const handleSelectModel = (id: string) => {
    setSelectedModel(id);
    localStorage.setItem("omp-model", id);
  };

  const handleSetDefault = (id: string) => {
    setDefaultModel(id);
    localStorage.setItem("omp-default-model", id);
    if (!selectedModel) handleSelectModel(id);
  };

  const toggleFavorite = (id: string) => {
    setFavorites(prev => {
      let next;
      if (prev.includes(id)) {
        next = prev.filter(f => f !== id);
      } else {
        next = [...prev, id];
      }
      localStorage.setItem("omp-favorites", JSON.stringify(next));
      return next;
    });
  };

  function createNewChat() {
    setCurrentConversationId(null);
    setPromptSeed(Date.now().toString());
  }

  function startRenaming(c: Conversation) {
    setEditingTitleId(c.id);
    setTitleDraft(c.title);
  }

  function cancelRenaming() {
    setEditingTitleId(null);
    setTitleDraft("");
  }

  function commitRenaming(id: string) {
    const trimmed = titleDraft.trim();
    if (trimmed) {
      const nextTitle = normalizeTitle(trimmed);
      bumpTitleRevision(titleRevisionsRef.current, id);
      setConversations(prev => prev.map(c => c.id === id ? { ...c, title: nextTitle } : c));
    }
    cancelRenaming();
  }
  
  function deleteChat(id: string) {
    setConversations(prev => prev.filter(c => c.id !== id));
    if (currentConversationId === id) setCurrentConversationId(null);
    if (editingTitleId === id) cancelRenaming();
    titleRevisionsRef.current.delete(id);
    if (processingConversationIdRef.current === id) handleStop();
  }

  const handleSystemPromptChange = (val: string) => {
    setSystemPrompt(val);
    localStorage.setItem("omp-system-prompt", val);
  };

  const copyMessage = (text: string, idx: number) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(idx);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const regenerateResponse = () => {
    if (messages.length < 2 || isProcessing) return;
    const lastMsg = messages[messages.length - 1];
    const lastUserMsg = messages[messages.length - 2];
    if (lastMsg.role !== "bot" || lastUserMsg.role !== "user") return;
    sendMessage(lastUserMsg.content, true);
  };

  const exportChat = () => {
    if (!currentConversation) return;
    let md = `# ${currentConversation.title}\n\n`;
    currentConversation.messages.forEach(m => {
      md += `**${m.role === 'user' ? 'User' : 'ACIS Chat'}**:\n${m.content}\n\n---\n\n`;
    });
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = currentConversation.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const dateStr = new Date().toISOString().split('T')[0];
    a.download = `acis-${safeTitle ? safeTitle + '-' : ''}${dateStr}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const PROMPT_TEMPLATES = [
    (city: string) => `Was this June one of the wettest Junes ever in ${city}?`,
    (city: string) => `How hot was last July in ${city} compared to normal?`,
    (city: string) => `What's the rainiest month on record for ${city}?`,
    (city: string) => `What was the highest temperature recorded in ${city} last summer?`,
    (city: string) => `How many days did it rain in ${city} last January?`,
    (city: string) => `Is ${city} drier than usual this year?`,
    (city: string) => `What's the hottest day on record for ${city}?`,
    (city: string) => `Has it ever snowed in ${city}?`,
    (city: string) => `What was the coldest temperature in ${city} last winter?`,
    (city: string) => `How many days over 100°F did ${city} have last year?`,
    (city: string) => `What was the wettest spring on record for ${city}?`,
    (city: string) => `Did ${city} set any temperature records last year?`,
    (city: string) => `How much rain did ${city} get during hurricane season last year?`,
    (city: string) => `What's the average high temperature in ${city} in December?`,
    (city: string) => `How does this year's rainfall in ${city} compare to average?`,
    (city: string) => `Has ${city} ever reached 110 degrees?`,
    (city: string) => `What was the longest streak of days over 90°F in ${city}?`,
    (city: string) => `When was the last time ${city} dropped below zero?`,
    (city: string) => `What is the coldest day ever recorded in ${city} in November?`,
    (city: string) => `How many 100-degree days did ${city} experience in 2023?`,
    (city: string) => `What's the highest temperature recorded in ${city} during the month of May?`,
    (city: string) => `Did ${city} break any high temperature records this past summer?`,
    (city: string) => `When does ${city} typically experience its first 90-degree day of the year?`,
    (city: string) => `What was the lowest high temperature ever recorded in ${city}?`,
    (city: string) => `How many days stayed below freezing in ${city} last winter?`,
    (city: string) => `What was the total snowfall in ${city} during the winter of 2010?`,
    (city: string) => `Has ${city} ever had a white Christmas? If so, when was the last one?`,
    (city: string) => `What's the most snow ${city} has ever received in a single day?`,
    (city: string) => `What was the earliest date of measurable snowfall in ${city}?`,
    (city: string) => `How does the snowfall in ${city} for 2020 compare to 2021?`,
    (city: string) => `What is the average annual snowfall for ${city}?`,
    (city: string) => `How many days with measurable snow did ${city} have last year?`,
    (city: string) => `What was the snowiest month ever recorded in ${city}?`,
    (city: string) => `Has ${city} ever received snow in October?`,
    (city: string) => `What was the greatest snow depth recorded in ${city}?`,
    (city: string) => `What is the normal annual precipitation for ${city}?`,
    (city: string) => `How many days with over an inch of rain did ${city} have last year?`,
    (city: string) => `What's the most rain ${city} has ever received in a 24-hour period?`,
    (city: string) => `What was the wettest year on record for ${city}?`,
    (city: string) => `How long was the longest dry spell (no rain) in ${city}?`,
    (city: string) => `Did ${city} have a wetter than normal spring this year?`,
    (city: string) => `What is the average rainfall for ${city} in April?`,
    (city: string) => `How many consecutive days did it rain in ${city} last month?`,
    (city: string) => `What was the driest summer on record for ${city}?`,
    (city: string) => `How much precipitation did ${city} get during the year 2005?`,
    (city: string) => `What is the average first freeze date in ${city}?`,
    (city: string) => `When is the average last spring frost in ${city}?`,
    (city: string) => `What are the normal daily high temperatures for ${city} in October?`,
    (city: string) => `How much does ${city} warm up on average between March and May?`,
    (city: string) => `What is the typical nighttime low temperature in ${city} during August?`,
    (city: string) => `Is ${city} typically warmer than average in El Niño years?`,
    (city: string) => `What was the hottest summer on record for ${city}?`,
    (city: string) => `What was the coldest winter on record for ${city}?`,
    (city: string) => `What is the average temperature in ${city} for the month of September?`,
    (city: string) => `How many days are in the typical growing season for ${city}?`,
    (city: string) => `How many cooling degree days did ${city} have last July?`,
    (city: string) => `What was the total heating degree days for ${city} last winter?`,
    (city: string) => `Does ${city} accumulate more heating or cooling degree days annually?`,
    (city: string) => `What was the base 50 growing degree day accumulation in ${city} last year?`,
    (city: string) => `How do the heating degree days in ${city} for 2023 compare to the 30-year normal?`,
    (city: string) => `What month has the highest cooling demand (CDD) in ${city}?`,
    (city: string) => `How far above normal were the temperatures in ${city} last month?`,
    (city: string) => `Was ${city} cooler or warmer than normal during 2022?`,
    (city: string) => `How much of a precipitation deficit did ${city} have during the 2012 drought?`,
    (city: string) => `What was the largest positive temperature anomaly for a single month in ${city}?`,
    (city: string) => `Did ${city} experience any record-breaking cold departures last February?`,
    (city: string) => `Has the average summer temperature in ${city} increased since 1980?`,
    (city: string) => `What was the snowiest decade on record for ${city}?`,
    (city: string) => `Are 100-degree days becoming more frequent in ${city}?`,
    (city: string) => `Compare the average rainfall in ${city} from 1990-2000 to 2010-2020.`,
    (city: string) => `What year had the most extreme weather swings in ${city}?`,
    (city: string) => `Has ${city} ever recorded a temperature exactly at 0°F?`,
    (city: string) => `What's the rarest weather event recorded in ${city}'s ACIS data?`,
    (city: string) => `Did it rain in ${city} on July 4th, 1776? (Or the earliest July 4th on record)?`,
    (city: string) => `What was the weather like in ${city} on January 1, 2000?`,
    (city: string) => `Has ${city} ever had a high temperature lower than its average low?`,
    (city: string) => `What was the warmest January ever recorded in ${city}?`,
    (city: string) => `What was the coldest February ever recorded in ${city}?`,
    (city: string) => `What was the wettest March ever recorded in ${city}?`,
    (city: string) => `What was the driest April ever recorded in ${city}?`,
    (city: string) => `What was the snowiest May ever recorded in ${city}?`,
    (city: string) => `What was the hottest June ever recorded in ${city}?`,
    (city: string) => `What was the coolest July ever recorded in ${city}?`,
    (city: string) => `What was the rainiest August ever recorded in ${city}?`,
    (city: string) => `What was the driest September ever recorded in ${city}?`,
    (city: string) => `What was the earliest freeze in October for ${city}?`,
    (city: string) => `What was the warmest November ever recorded in ${city}?`,
    (city: string) => `What was the snowiest December ever recorded in ${city}?`,
    (city: string) => `How many days did the temperature fail to reach 32°F in ${city} last year?`,
    (city: string) => `How many days had a low temperature above 80°F in ${city}?`,
    (city: string) => `How many times did ${city} get more than 2 inches of rain in a single day last year?`,
    (city: string) => `How many days had at least 0.1 inches of snow in ${city} last winter?`,
    (city: string) => `What is the probability of precipitation in ${city} on Halloween based on historical data?`,
    (city: string) => `Was 1993 wetter than 1998 in ${city}?`,
    (city: string) => `Which was colder in ${city}: the winter of 1977 or the winter of 2014?`,
    (city: string) => `Did ${city} get more snow in January or February last year?`,
    (city: string) => `What is the highest minimum temperature ever recorded in ${city}?`,
    (city: string) => `What is the lowest maximum temperature ever recorded in ${city}?`,
    (city: string) => `How many days in a row did ${city} stay below freezing during the 2021 polar vortex?`,
    (city: string) => `What is the daily temperature range (high minus low) on average for ${city} in spring?`
  ];

  const DEFAULT_CITIES = [
    "Denver, CO", "Chicago, IL", "Miami, FL", "Seattle, WA",
    "Phoenix, AZ", "Boston, MA", "Atlanta, GA", "Portland, OR",
  ];

  const suggestedPrompts = useMemo(() => {
    const cities = favoriteCities.length > 0 ? favoriteCities : DEFAULT_CITIES;
    const seed = promptSeed;
    const seededRandom = (i: number) => {
      let h = 0;
      const s = seed + i;
      for (let c = 0; c < s.length; c++) {
        h = (Math.imul(31, h) + s.charCodeAt(c)) | 0;
      }
      const x = Math.sin(h) * 10000;
      return x - Math.floor(x);
    };
    const prompts = PROMPT_TEMPLATES.map((fn, i) => {
      const city = cities[Math.floor(seededRandom(i) * cities.length)];
      return fn(city);
    });
    const shuffled = prompts
      .map((p, i) => ({ p, r: seededRandom(i + 1000) }))
      .sort((a, b) => a.r - b.r)
      .map(x => x.p);
    return shuffled.slice(0, 4);
  }, [favoriteCities, promptSeed]);

  const groupedConversations = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekAgoStart = todayStart - 7 * 24 * 60 * 60 * 1000;
    
    const groups: { today: Conversation[], week: Conversation[], older: Conversation[] } = { today: [], week: [], older: [] };
    
    conversations.forEach(c => {
      if (c.updatedAt >= todayStart) groups.today.push(c);
      else if (c.updatedAt >= weekAgoStart) groups.week.push(c);
      else groups.older.push(c);
    });
    const newestFirst = (a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt;
    groups.today.sort(newestFirst);
    groups.week.sort(newestFirst);
    groups.older.sort(newestFirst);
    return groups;
  }, [conversations]);

  const formatDate = (dateMs: number) => {
    if (!useRelativeDates) {
      return new Date(dateMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }
    
    const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    const diff = dateMs - Date.now();
    const diffDays = Math.round(diff / (1000 * 60 * 60 * 24));
    
    if (diffDays === 0) {
      const diffHours = Math.round(diff / (1000 * 60 * 60));
      if (diffHours === 0) {
        const diffMinutes = Math.round(diff / (1000 * 60));
        return rtf.format(diffMinutes, 'minute');
      }
      return rtf.format(diffHours, 'hour');
    }
    return rtf.format(diffDays, 'day');
  };

  const renderConversationList = (list: Conversation[], title: string) => {
    if (list.length === 0) return null;
    return (
      <div className="mb-5">
        <h3 className="px-3 mb-1.5 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{title}</h3>
        <div className="space-y-0.5">
          {list.map(c => {
            const { primary, secondary } = parseConversationTitle(c.title);
            const isActive = c.id === currentConversationId;
            const isEditing = editingTitleId === c.id;
            return (
              <div
                key={c.id}
                className={`group/item relative rounded-lg transition-colors ${isActive ? 'bg-secondary' : 'hover:bg-secondary/60'}`}
                onClick={() => { if (!isEditing) setCurrentConversationId(c.id); }}
              >
                <div className="flex items-start min-w-0 px-3 py-2.5 pr-12">
                  <div className="flex-1 min-w-0">
                    {isEditing ? (
                      <input
                        autoFocus
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={() => commitRenaming(c.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.currentTarget.blur();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelRenaming();
                          }
                        }}
                        className="w-full bg-background border border-ring/60 rounded px-1.5 py-0.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                        aria-label="Chat title"
                      />
                    ) : (
                      <div className="flex flex-col min-w-0 gap-0.5" title={c.title}>
                        <span className={`truncate text-sm leading-5 ${secondary ? 'font-semibold' : 'font-medium'} text-foreground`}>
                          {primary}
                        </span>
                        {secondary && (
                          <span className="truncate text-xs leading-4 text-muted-foreground">{secondary}</span>
                        )}
                      </div>
                    )}
                    {!isEditing && (
                      <span className="block mt-1 text-[10px] font-medium tracking-wide uppercase text-muted-foreground/90">
                        {formatDate(c.updatedAt)}
                      </span>
                    )}
                  </div>
                </div>
                {!isEditing && (
                  <div className="absolute right-1.5 top-2 flex items-center gap-0.5 opacity-0 group-hover/item:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); startRenaming(c); }}
                      title="Rename chat"
                      aria-label="Rename chat"
                      className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-background/60 transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); deleteChat(c.id); }}
                      title="Delete chat"
                      aria-label="Delete chat"
                      className="p-1.5 rounded-md text-muted-foreground hover:text-red-400 hover:bg-background/60 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // omp's --model expects the fully-qualified selector (e.g. "openrouter/xiaomi/mimo-v2.5-pro").
  // A model's `id` (e.g. "xiaomi/mimo-v2.5-pro") is NOT sufficient: omp reads the segment before
  // the first slash as the provider, so passing an id would resolve to the wrong provider.
  const resolveModelArg = (id: string): string =>
    models.find(m => m.id === id)?.selector || id;

  function sendMessage(messageText: string, isRegenerate = false) {
    if ((!messageText.trim() && !isRegenerate) || isProcessing) return;

    const requestId = crypto.randomUUID();
    activeRequestIdRef.current = requestId;
    setIsProcessing(true);
    setHasFirstToken(false);
    setElapsedSeconds(0);
    setStatusLog([]);
    statusLogRef.current = [];
    startTimeRef.current = Date.now();
    ttftRef.current = null;
    tokensRef.current = 0;

    let activeId = currentConversationId;
    let newConversations = [...conversations];
    
    if (!activeId) {
      const newId = crypto.randomUUID();
      activeId = newId;
      const newConv: Conversation = {
        id: newId,
        title: deriveFallbackTitle(messageText),
        updatedAt: Date.now(),
        messages: [{ role: "user", content: messageText }]
      };
      newConversations = [newConv, ...newConversations];
      setCurrentConversationId(newId);
      
      if (effectiveTitleModel) {
        const revision = titleRevision(titleRevisionsRef.current, newId);
        invoke<string>("generate_title", { message: messageText, model: resolveModelArg(effectiveTitleModel) })
          .then(title => {
            const clean = normalizeTitle(title);
            setConversations(prev => applyGeneratedTitle(prev, newId, clean, revision, titleRevisionsRef.current));
          })
          .catch(console.error);
      }
    } else {
      newConversations = newConversations.map(c => {
        if (c.id === activeId) {
          const baseMessages = isRegenerate && c.messages[c.messages.length - 1]?.role === "bot"
            ? c.messages.slice(0, -1)
            : c.messages;
          const newMsgs = isRegenerate
            ? baseMessages
            : [...baseMessages, { role: "user" as const, content: messageText }];
          return {
            ...c,
            messages: newMsgs,
            updatedAt: Date.now()
          };
        }
        return c;
      });
      // Bring to top
      const activeConv = newConversations.find(c => c.id === activeId);
      newConversations = activeConv
        ? [activeConv, ...newConversations.filter(c => c.id !== activeId)]
        : newConversations;
    }
    processingConversationIdRef.current = activeId;
    setConversations(newConversations);

    const activeConv = newConversations.find(c => c.id === activeId);
    // The newest user message is passed separately as `message`.
    const activeHistory = (activeConv?.messages || []).slice(0, -1);

    invoke("ask_omp", { requestId, message: messageText, model: resolveModelArg(selectedModel), systemPrompt, history: activeHistory })
      .catch(e => {
        if (activeRequestIdRef.current !== requestId) return;
        activeRequestIdRef.current = null;
        processingConversationIdRef.current = null;
        console.error(e);
        setConversations(prev => prev.map(c => c.id === activeId ? { ...c, messages: [...c.messages, { role: "bot", content: `Error: ${e}` }] } : c));
        setIsProcessing(false);
      });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const userMessage = input.trim();
    if (!userMessage) return;
    setInput("");
    sendMessage(userMessage);
  }

  async function handleStop() {
    setIsProcessing(false);
    activeRequestIdRef.current = null;
    processingConversationIdRef.current = null;
    try {
      await invoke("stop_omp");
    } catch (e) {
      console.error(e);
    }
  }

  function handleSuggestedPrompt(prompt: string) {
    sendMessage(prompt);
  }

  return (
    <div className="flex h-screen bg-background text-foreground dark overflow-hidden">
      {/* Sidebar */}
        <div 
          className="border-r border-border bg-card flex flex-col shrink-0 animate-in slide-in-from-left-4 relative group"
          style={{ width: sidebarWidth }}
        >
          <div className="px-4 pb-2.5 pt-10 border-b border-border flex items-center gap-2" data-tauri-drag-region>
            <button onClick={createNewChat} className="flex-1 flex items-center justify-center gap-2 bg-primary text-primary-foreground py-1.5 px-4 rounded-lg hover:opacity-90 transition-opacity font-medium text-sm shadow-sm z-10 relative">
              <Plus className="w-4 h-4" /> New Chat
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {renderConversationList(groupedConversations.today, "Today")}
            {renderConversationList(groupedConversations.week, "Previous 7 Days")}
            {renderConversationList(groupedConversations.older, "Older")}
          </div>
          <div className="p-3 border-t border-border mt-auto">
            <button 
              onClick={() => setIsSettingsOpen(true)}
              className="flex items-center gap-2 w-full text-sm font-medium text-muted-foreground hover:text-foreground transition-colors p-2 rounded-md hover:bg-secondary"
            >
              <Settings className="w-4 h-4" />
              Settings
            </button>
          </div>
          {/* Resize Handle */}
          <div 
            className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-primary/50 group-hover:bg-border transition-colors z-20"
            onMouseDown={() => {
              isResizingRef.current = true;
              document.body.style.cursor = 'col-resize';
            }}
            onDoubleClick={() => setSidebarWidth(280)}
          />
        </div>
      
      {/* Main Container */}
      <div className="flex flex-col flex-1 min-w-0 relative">
      {/* Header */}
      <header className="flex items-center justify-between px-6 py-2.5 border-b border-border bg-card/50 backdrop-blur-md z-10 shadow-sm sticky top-0" data-tauri-drag-region>
        <div className="flex items-center gap-2.5" data-tauri-drag-region>
          <CloudSun className="w-6 h-6 text-primary pointer-events-none" />
          <h1 className="text-lg font-semibold tracking-tight pointer-events-none mr-4 mt-[4px]">ACIS Chat</h1>
        </div>
        
        <div className="flex items-center gap-4 z-10 relative">
          {/* Quick Picker */}
          {models.length > 0 && !modelsError && (
            <div className="relative flex items-center group/select">
              <select
                value={selectedModel}
                onChange={(e) => handleSelectModel(e.target.value)}
                className="appearance-none bg-secondary/60 hover:bg-secondary text-sm font-medium px-3 py-1.5 pr-9 rounded-md border border-border outline-none focus:ring-2 focus:ring-ring/30 transition-all max-w-[min(460px,45vw)] truncate cursor-pointer shadow-sm text-foreground"
                title="Select a model"
              >
                {quickPickerModels.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.id}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground absolute right-3 pointer-events-none group-hover/select:text-foreground transition-colors" />
            </div>
          )}
        </div>
      </header>

      {/* Settings Modal (Full Screen Overlay) */}
      {isSettingsOpen && (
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
              <button onClick={() => setIsSettingsOpen(false)} className="p-2 rounded-md hover:bg-secondary transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            {/* Modal Body */}
            <div className="flex flex-1 overflow-hidden">
              {/* Sidebar: Categories */}
              <div className="w-56 border-r border-border bg-muted/20 flex flex-col overflow-y-auto">
                <div className="flex-1 p-3 space-y-1">
                  <button
                    onClick={() => setActiveSettingsTab('general')}
                    className={`block w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${activeSettingsTab === 'general' ? 'bg-secondary text-foreground font-medium shadow-sm' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                  >
                    General
                  </button>
                  <button
                    onClick={() => setActiveSettingsTab('providers')}
                    className={`block w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${activeSettingsTab === 'providers' ? 'bg-secondary text-foreground font-medium shadow-sm' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                  >
                    API Keys
                  </button>
                  <button
                    onClick={() => setActiveSettingsTab('models')}
                    className={`block w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${activeSettingsTab === 'models' ? 'bg-secondary text-foreground font-medium shadow-sm' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                  >
                    Models
                  </button>
                  <button
                    onClick={() => setActiveSettingsTab('prompt')}
                    className={`block w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${activeSettingsTab === 'prompt' ? 'bg-secondary text-foreground font-medium shadow-sm' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                  >
                    System Prompt
                  </button>
                  <button
                    onClick={() => setActiveSettingsTab('data')}
                    className={`block w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${activeSettingsTab === 'data' ? 'bg-secondary text-foreground font-medium shadow-sm' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                  >
                    Data Management
                  </button>
                </div>
              </div>

              {/* Main Content: Tabs */}
              <div className="flex-1 overflow-y-auto bg-background flex flex-col">
                {activeSettingsTab === 'general' && (
                  <div className="p-6">
                    <h3 className="text-lg font-medium mb-4">Appearance</h3>
                    <div className="flex items-center justify-between p-4 border border-border rounded-lg bg-card">
                      <div>
                        <h4 className="font-medium text-sm">Use Relative Dates</h4>
                        <p className="text-xs text-muted-foreground mt-1">Display dates as "2 hours ago" instead of absolute timestamps.</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className={`text-xs font-medium tabular-nums ${useRelativeDates ? 'text-emerald-400' : 'text-muted-foreground'}`}>
                          {useRelativeDates ? 'On' : 'Off'}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={useRelativeDates}
                          aria-label="Use relative dates"
                          onClick={handleToggleRelativeDates}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card ${useRelativeDates ? 'bg-emerald-500 border-emerald-400' : 'bg-secondary border-input'}`}
                        >
                          <span className={`inline-block h-4 w-4 rounded-full shadow-sm transition-transform ${useRelativeDates ? 'translate-x-[22px] bg-white' : 'translate-x-[3px] bg-muted-foreground'}`} />
                        </button>
                      </div>
                    </div>

                    <h3 className="text-lg font-medium mb-4 mt-6">Favorite Cities</h3>
                    <p className="text-xs text-muted-foreground mb-3">Add your favorite cities to personalize suggested prompts. If none are set, generic US cities will be used.</p>
                    <div className="flex gap-2 mb-3">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          value={newCityInput}
                          onChange={(e) => {
                            setNewCityInput(e.target.value);
                            setShowCitySuggestions(true);
                            setSelectedSuggestionIdx(-1);
                          }}
                          onFocus={() => setShowCitySuggestions(true)}
                          onBlur={() => setTimeout(() => setShowCitySuggestions(false), 150)}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              setSelectedSuggestionIdx(i => Math.min(i + 1, citySuggestions.length - 1));
                            } else if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              setSelectedSuggestionIdx(i => Math.max(i - 1, -1));
                            } else if (e.key === 'Enter') {
                              e.preventDefault();
                              const value = selectedSuggestionIdx >= 0 ? citySuggestions[selectedSuggestionIdx] : newCityInput.trim();
                              if (value) {
                                const updated = [...favoriteCities, value];
                                setFavoriteCities(updated);
                                localStorage.setItem("favoriteCities", JSON.stringify(updated));
                                setNewCityInput("");
                                setShowCitySuggestions(false);
                                setSelectedSuggestionIdx(-1);
                              }
                            } else if (e.key === 'Escape') {
                              setShowCitySuggestions(false);
                            }
                          }}
                          placeholder="Start typing a city name..."
                          className="w-full px-3 py-2 bg-secondary/50 border border-input rounded-md text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/30"
                        />
                        {showCitySuggestions && citySuggestions.length > 0 && (
                          <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-popover border border-border rounded-md shadow-lg overflow-hidden">
                            {citySuggestions.map((city, i) => (
                              <button
                                key={city}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  const updated = [...favoriteCities, city];
                                  setFavoriteCities(updated);
                                  localStorage.setItem("favoriteCities", JSON.stringify(updated));
                                  setNewCityInput("");
                                  setShowCitySuggestions(false);
                                  setSelectedSuggestionIdx(-1);
                                }}
                                className={`block w-full text-left px-3 py-2 text-sm transition-colors ${i === selectedSuggestionIdx ? 'bg-primary text-primary-foreground' : 'hover:bg-secondary'}`}
                              >
                                {city}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        onClick={() => {
                          if (newCityInput.trim()) {
                            const updated = [...favoriteCities, newCityInput.trim()];
                            setFavoriteCities(updated);
                            localStorage.setItem("favoriteCities", JSON.stringify(updated));
                            setNewCityInput("");
                          }
                        }}
                        className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:opacity-90 transition-opacity"
                      >
                        Add
                      </button>
                    </div>
                    {favoriteCities.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {favoriteCities.map((city, i) => (
                          <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-secondary rounded-full text-sm">
                            {city}
                            <button
                              onClick={() => {
                                const updated = favoriteCities.filter((_, j) => j !== i);
                                setFavoriteCities(updated);
                                localStorage.setItem("favoriteCities", JSON.stringify(updated));
                              }}
                              className="text-muted-foreground hover:text-foreground transition-colors"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                
                {activeSettingsTab === 'providers' && (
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
                              <span className="w-32 text-sm text-foreground">{PROVIDER_LABELS[provider] ?? provider}</span>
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
                )}
                
                {activeSettingsTab === 'models' && (
                  <div className="flex flex-col h-full">
                    <div className="p-6 pb-4 border-b border-border">
                      <div className="mb-6">
                        <label htmlFor="title-model-select" className="block text-sm font-medium mb-1">Chat Title Model</label>
                        <p className="text-xs text-muted-foreground mb-2">Model used to generate conversation titles. Defaults to the currently selected chat model.</p>
                        <div className="relative w-full max-w-md">
                          <select
                            id="title-model-select"
                            value={titleModel}
                            onChange={(e) => {
                              const value = e.target.value;
                              setTitleModel(value);
                              if (value) localStorage.setItem("omp-title-model", value);
                              else localStorage.removeItem("omp-title-model");
                            }}
                            className="w-full appearance-none bg-secondary/50 hover:bg-secondary text-sm text-foreground px-3 py-2 pr-9 rounded-md border border-input outline-none focus:ring-2 focus:ring-ring/30 cursor-pointer"
                          >
                            <option value="">
                              Use current chat model{selectedModel ? ` (${models.find(m => m.id === selectedModel)?.name || selectedModel})` : ""}
                            </option>
                            {modelsByProvider.map(([provider, list]) => (
                              <optgroup key={provider} label={PROVIDER_LABELS[provider] ?? provider}>
                                {list.map(m => (
                                  <option key={m.id} value={m.id}>{m.name || m.id}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          <ChevronDown className="w-4 h-4 text-muted-foreground absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>
                      </div>
                      <h3 className="text-lg font-medium mb-4">Provider Selection</h3>
                      <div className="flex flex-wrap gap-2">
                        <button
                          onClick={() => setActiveProvider('Favorites')}
                          className={`px-4 py-1.5 rounded-full text-sm transition-colors flex items-center gap-2 ${activeProvider === 'Favorites' ? 'bg-secondary text-foreground font-medium shadow-sm ring-1 ring-border/50' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                        >
                          <Star className={`w-4 h-4 ${activeProvider === 'Favorites' ? 'fill-current' : 'text-yellow-500'}`} /> Favorites
                        </button>
                        {providers.map(p => (
                          <button
                            key={p}
                            onClick={() => setActiveProvider(p)}
                            className={`px-4 py-1.5 rounded-full text-sm transition-colors ${activeProvider === p ? 'bg-secondary text-foreground font-medium shadow-sm ring-1 ring-border' : 'hover:bg-secondary/50 text-muted-foreground hover:text-foreground'}`}
                          >
                            {PROVIDER_LABELS[p] ?? p}
                          </button>
                        ))}
                      </div>
                    </div>
                    
                    <div className="p-6 flex-1 overflow-y-auto border-b border-border">
                      <div className="flex items-center justify-between gap-4 mb-4">
                        <h3 className="text-lg font-medium">Models ({PROVIDER_LABELS[activeProvider] ?? activeProvider})</h3>
                        <div className="relative w-64">
                          <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={modelSearch}
                            onChange={(e) => setModelSearch(e.target.value)}
                            placeholder="Search models..."
                            aria-label="Search models"
                            className="w-full pl-9 pr-8 py-1.5 bg-secondary/50 border border-input rounded-md text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/30"
                          />
                          {modelSearch && (
                            <button
                              type="button"
                              onClick={() => setModelSearch("")}
                              aria-label="Clear search"
                              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {modelsError && (
                        <div className="p-4 bg-destructive/10 border border-destructive/30 text-red-400 rounded-md mb-4">
                          Error loading models: {modelsError}
                        </div>
                      )}
                      {models.length === 0 && !modelsError && (
                        <div className="text-muted-foreground text-sm">Loading models...</div>
                      )}
                      {models.length > 0 && filteredActiveModels.length === 0 && (
                        <div className="p-4 border border-border rounded-lg text-sm text-muted-foreground">
                          No models match "{modelSearch.trim()}".
                        </div>
                      )}
                      
                      <div className="space-y-2">
                      {filteredActiveModels.map(m => {
                        const isFav = favorites.includes(m.id);
                        const isDef = defaultModel === m.id;
                        const isSel = selectedModel === m.id;

                        return (
                          <div key={m.id} className={`flex items-center justify-between p-3 rounded-lg border transition-colors ${isSel ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50'}`}>
                            <div className="flex-1 min-w-0 pr-4">
                              <h4 className="font-medium text-sm truncate">{m.name || m.id}</h4>
                              <p className="text-xs text-muted-foreground truncate font-mono mt-1">{m.id}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => toggleFavorite(m.id)}
                                title={isFav ? "Remove from favorites" : "Add to favorites"}
                                className={`p-2 rounded-md transition-colors ${isFav ? 'text-yellow-500 hover:bg-yellow-500/10' : 'text-muted-foreground hover:bg-secondary'}`}
                              >
                                <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                              </button>
                              
                              <button
                                onClick={() => handleSetDefault(m.id)}
                                title="Set as default model on startup"
                                className={`p-2 rounded-md transition-colors flex items-center gap-1 ${isDef ? 'text-emerald-400 bg-emerald-500/10' : 'text-muted-foreground hover:bg-secondary'}`}
                              >
                                <CheckCircle className={`w-4 h-4 ${isDef ? 'fill-current' : ''}`} />
                                {isDef && <span className="text-xs font-medium pr-1">Default</span>}
                              </button>

                              <button
                                onClick={() => handleSelectModel(m.id)}
                                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${isSel ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground hover:bg-primary/20'}`}
                              >
                                {isSel ? <><Check className="w-4 h-4"/> Selected</> : "Select"}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                      </div>
                    </div>
                  </div>
                )}

                {activeSettingsTab === 'prompt' && (
                  <div className="p-6 h-full flex flex-col">
                    <h3 className="text-lg font-medium mb-4">System Prompt</h3>
                    <textarea
                      value={systemPrompt}
                      onChange={(e) => handleSystemPromptChange(e.target.value)}
                      placeholder="Provide custom instructions to guide the model's behavior..."
                      className="w-full flex-1 p-3 bg-secondary/50 border border-input rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/30 resize-none min-h-[300px]"
                    />
                    <p className="text-xs text-muted-foreground mt-2">
                      These instructions are sent as the system prompt with every future message.
                    </p>
                  </div>
                )}

                {activeSettingsTab === 'data' && (
                  <div className="p-6">
                    <h3 className="text-lg font-medium mb-4">Data Management</h3>
                    <div className="p-4 border border-border rounded-lg bg-card space-y-4">
                      <div>
                        <h4 className="font-medium text-sm">Regenerate Chat Titles</h4>
                        <p className="text-xs text-muted-foreground mt-1 mb-3">Re-run title generation for all existing conversations using the selected chat title model.</p>
                        <button onClick={async () => {
                          setRegeneratingTitles(true);
                          try {
                            for (const c of [...conversations]) {
                              if (c.messages.length > 0) {
                                 const revision = titleRevision(titleRevisionsRef.current, c.id);
                                 try {
                                   const title = await invoke<string>("generate_title", { message: c.messages[0].content, model: resolveModelArg(effectiveTitleModel) });
                                   const clean = normalizeTitle(title);
                                   setConversations(prev => applyGeneratedTitle(prev, c.id, clean, revision, titleRevisionsRef.current));
                                 } catch(e) { console.error(e); }
                              }
                            }
                          } finally {
                            setRegeneratingTitles(false);
                          }
                        }} disabled={regeneratingTitles} className="text-sm font-medium transition-colors px-4 py-2 bg-secondary rounded-md hover:bg-secondary/80 flex items-center gap-2 w-fit disabled:opacity-50 disabled:cursor-not-allowed">
                          ↻ {regeneratingTitles ? "Regenerating…" : "Regenerate All Titles"}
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
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Chat Area */}
      <main className="flex-1 overflow-y-auto p-4 pb-24 scroll-smooth">
        <div className="max-w-3xl mx-auto space-y-6">
          {storageError && (
            <div role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-600 dark:text-red-400">
              {storageError}
            </div>
          )}
          {messages.length === 0 && (
            <div className="flex flex-col items-center justify-center min-h-[60vh] text-center py-10">
              <div className="space-y-4 flex flex-col items-center">
                <CloudSun className="w-16 h-16 text-muted-foreground opacity-50" />
                <p className="text-lg text-muted-foreground">
                  Ask me about historical weather anywhere in the US.
                </p>
                <div className="text-sm text-muted-foreground bg-secondary/80 px-4 py-2 rounded-md">
                  Currently using: <span className="text-foreground font-medium">{models.find(m => m.id === selectedModel)?.name || selectedModel || "Loading..."}</span>
                </div>
              </div>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-2xl mt-12 px-4">
                {suggestedPrompts.map((prompt, idx) => (
                  <button
                    key={idx}
                    onClick={() => handleSuggestedPrompt(prompt)}
                    className="p-4 bg-card border border-border rounded-lg text-left hover:bg-secondary hover:border-primary/50 transition-all shadow-sm text-sm text-foreground active:scale-[0.98]"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((msg, i) => {
            return (
            <div
              key={i}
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
                    streaming={isProcessing && i === messages.length - 1}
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
                            onClick={() => setExpandedSteps(prev => {
                              const next = new Set(prev);
                              next.has(i) ? next.delete(i) : next.add(i);
                              return next;
                            })}
                            className="flex items-center gap-1 hover:text-foreground transition-colors"
                            title="Show tool execution steps"
                          >
                            <ChevronRight className={`w-3 h-3 transition-transform ${expandedSteps.has(i) ? 'rotate-90' : ''}`} />
                            {msg.steps.length} step{msg.steps.length !== 1 ? 's' : ''}
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1 opacity-0 group-hover/msg:opacity-100 transition-opacity">
                        <button onClick={() => copyMessage(msg.content, i)} className="p-1.5 hover:bg-background rounded-md transition-colors" title="Copy Message">
                          {copiedIndex === i ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                        {i === messages.length - 1 && !isProcessing && (
                          <button onClick={regenerateResponse} className="p-1.5 hover:bg-background rounded-md transition-colors" title="Regenerate Response">
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    {msg.steps && expandedSteps.has(i) && (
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
          })}
          {isProcessing && processingConversationIdRef.current === currentConversationId && (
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
          )}
          <div ref={messagesEndRef} />
        </div>
      </main>

      {/* Input Area */}
      <div className="absolute bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-background via-background to-transparent pointer-events-none z-10">
        <div className="max-w-3xl mx-auto pointer-events-auto">
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 bg-popover border border-border rounded-lg p-2 shadow-lg hover:border-muted-foreground/50 transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/30"
          >
            {messages.length > 0 && (
              <button
                type="button"
                onClick={exportChat}
                title="Export chat as Markdown"
                className="p-2 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
              >
                <Download className="w-4 h-4" />
              </button>
            )}
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={messages.length === 0 ? "How hot was July 2023 in Lexington, KY compared to normal?..." : "Ask a follow up..."}
              className="flex-1 bg-transparent border-none focus:outline-none px-4 text-sm"
              disabled={isProcessing}
            />
            {isProcessing ? (
              <button
                type="button"
                onClick={handleStop}
                className="p-3 bg-destructive text-destructive-foreground rounded-md hover:bg-destructive/90 transition-colors flex items-center justify-center shadow-sm"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="p-3 bg-primary text-primary-foreground rounded-md hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity flex items-center justify-center shadow-sm"
              >
                <Send className="w-4 h-4" />
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
    </div>
  );
}
