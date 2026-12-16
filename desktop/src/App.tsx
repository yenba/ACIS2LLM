import { useState, useEffect, useRef, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Send, Settings, Plus, Square, ChevronDown, CloudSun, Download } from "lucide-react";
import { formatCityName } from "./cities";
import {
  normalizeTitle,
  deriveFallbackTitle,
  applyGeneratedTitle,
  attachImages,
  bumpTitleRevision,
  titleRevision,
  groupConversations,
  type Conversation,
  type TitleRevisions,
} from "./chat-utils";
import { ChatMessage, RunStatus, type StatusEntry } from "./ChatMessage";
import { ConversationGroup } from "./ConversationGroup";
import { modelSelector, type Model } from "./models";
import { resolveSystemPrompt, suggestPrompts } from "./prompts";
import { useConversations } from "./useConversations";
import { snapshotImages } from "./imageSnapshots";
import { SettingsDialog, PromptTab, type SettingsTab } from "./settings/SettingsDialog";
import { GeneralTab } from "./settings/GeneralTab";
import { ProvidersTab } from "./settings/ProvidersTab";
import { ModelsTab } from "./settings/ModelsTab";
import { DataTab, pruneTranscriptsOnLaunch } from "./settings/DataTab";
import "./App.css";

function startWindowDrag(e: ReactMouseEvent<HTMLElement>) {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest("button, input, textarea, select, a")) return;
  e.preventDefault();
  getCurrentWindow().startDragging().catch((err) => console.error("startDragging failed", err));
}

type AgentEventPayload = { requestId?: string; text?: string };

function parseAgentPayload(payload: unknown): { requestId?: string; text: string } {
  if (typeof payload === "string") return { text: payload };
  if (payload && typeof payload === "object") {
    const p = payload as AgentEventPayload;
    return { requestId: p.requestId, text: typeof p.text === "string" ? p.text : "" };
  }
  return { text: "" };
}

export default function App() {
  const {
    conversations,
    setConversations,
    currentConversationId,
    setCurrentConversationId,
    storageError,
  } = useConversations();
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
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
  const currentConversation = conversations.find(c => c.id === currentConversationId);
  const messages = currentConversation?.messages || [];
  const [input, setInput] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [titleModel, setTitleModel] = useState<string>(() => localStorage.getItem("omp-title-model") || "");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [hasFirstToken, setHasFirstToken] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [statusLog, setStatusLog] = useState<StatusEntry[]>([]);
  
  const [systemPrompt, setSystemPrompt] = useState<string>("");
  const [promptSeed, setPromptSeed] = useState(() => Date.now().toString());
  
  const [useRelativeDates, setUseRelativeDates] = useState(() => localStorage.getItem("useRelativeDates") === "true");

  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTab>('general');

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
  useEffect(() => {
    if (isSettingsOpen) fetchModels();
  }, [isSettingsOpen]);
  
  // Once per launch, when the setting is on
  useEffect(() => {
    pruneTranscriptsOnLaunch();
  }, []);

  const [favoriteCities, setFavoriteCities] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("favoriteCities") || "[]"); } catch { return []; }
  });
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
  // Everything the current run has streamed: the answer's text when it ends.
  const runTextRef = useRef("");
  const statusLogRef = useRef<StatusEntry[]>([]);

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
    
    const { prompt: initialSystemPrompt, migrated } = resolveSystemPrompt(localStorage.getItem("omp-system-prompt"));
    if (migrated) {
      localStorage.setItem("omp-system-prompt", initialSystemPrompt);
    }
    setSystemPrompt(initialSystemPrompt);

    fetchModels();

    const unlistenOutput = listen("agent-output", (event) => {
      const { requestId, text } = parseAgentPayload(event.payload);
      if (requestId && requestId !== activeRequestIdRef.current) return;
      if (!text) return;
      if (ttftRef.current === null) {
        ttftRef.current = Date.now() - startTimeRef.current;
        setHasFirstToken(true);
      }
      tokensRef.current += 1;
      runTextRef.current += text;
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

    const unlistenStatus = listen("agent-status", (event) => {
      const { requestId, text } = parseAgentPayload(event.payload);
      if (requestId && requestId !== activeRequestIdRef.current) return;
      if (text.trim()) {
        const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
        const entry = { text: text.trim(), time: elapsed };
        setStatusLog(prev => [...prev, entry]);
        statusLogRef.current = [...statusLogRef.current, entry];
      }
    });

    const unlistenDone = listen("agent-done", (event) => {
      const { requestId } = parseAgentPayload(event.payload);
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
      // Keep a copy of each chart the answer shows, so history still shows it
      // after the agent writes a new file under the same name.
      const answer = runTextRef.current;
      if (answer) {
        snapshotImages(answer).then((images) => {
          if (Object.keys(images).length === 0) return;
          setConversations((prev) => attachImages(prev, targetId, answer, images));
        });
      }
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

  const effectiveTitleModel = titleModel && models.some(m => m.id === titleModel)
    ? titleModel
    : selectedModel;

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

  const handleTitleModelChange = (value: string) => {
    setTitleModel(value);
    if (value) localStorage.setItem("omp-title-model", value);
    else localStorage.removeItem("omp-title-model");
  };

  const saveFavoriteCities = (cities: string[]) => {
    setFavoriteCities(cities);
    localStorage.setItem("favoriteCities", JSON.stringify(cities));
  };

  const regenerateAllTitles = async () => {
    for (const c of [...conversations]) {
      if (c.messages.length > 0) {
        const revision = titleRevision(titleRevisionsRef.current, c.id);
        try {
          const title = await invoke<string>("generate_title", { message: c.messages[0].content, model: resolveModelArg(effectiveTitleModel) });
          const clean = normalizeTitle(title);
          setConversations(prev => applyGeneratedTitle(prev, c.id, clean, revision, titleRevisionsRef.current));
        } catch (e) { console.error(e); }
      }
    }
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

  const suggestedPrompts = useMemo(() => suggestPrompts(favoriteCities, promptSeed), [favoriteCities, promptSeed]);

  const groupedConversations = useMemo(() => groupConversations(conversations), [conversations]);

  const renderConversationList = (list: Conversation[], title: string) => (
    <ConversationGroup
      title={title}
      list={list}
      currentId={currentConversationId}
      editingId={editingTitleId}
      titleDraft={titleDraft}
      relativeDates={useRelativeDates}
      onSelect={setCurrentConversationId}
      onStartRename={startRenaming}
      onTitleDraftChange={setTitleDraft}
      onCommitRename={commitRenaming}
      onCancelRename={cancelRenaming}
      onDelete={deleteChat}
    />
  );

  const resolveModelArg = (id: string): string => modelSelector(models, id);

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
    runTextRef.current = "";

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

    invoke("ask_agent", { requestId, message: messageText, model: resolveModelArg(selectedModel), systemPrompt, history: activeHistory })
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
      await invoke("stop_agent");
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

      {isSettingsOpen && (
        <SettingsDialog
          tab={activeSettingsTab}
          onTabChange={setActiveSettingsTab}
          onClose={() => setIsSettingsOpen(false)}
          startWindowDrag={startWindowDrag}
        >
          {activeSettingsTab === 'general' && (
            <GeneralTab
              useRelativeDates={useRelativeDates}
              onToggleRelativeDates={handleToggleRelativeDates}
              favoriteCities={favoriteCities}
              onFavoriteCitiesChange={saveFavoriteCities}
            />
          )}
          {activeSettingsTab === 'providers' && <ProvidersTab onModelsChanged={fetchModels} />}
          {activeSettingsTab === 'models' && (
            <ModelsTab
              models={models}
              modelsError={modelsError}
              favorites={favorites}
              defaultModel={defaultModel}
              selectedModel={selectedModel}
              titleModel={titleModel}
              onTitleModelChange={handleTitleModelChange}
              onToggleFavorite={toggleFavorite}
              onSetDefault={handleSetDefault}
              onSelectModel={handleSelectModel}
            />
          )}
          {activeSettingsTab === 'prompt' && (
            <PromptTab systemPrompt={systemPrompt} onSystemPromptChange={handleSystemPromptChange} />
          )}
          {activeSettingsTab === 'data' && <DataTab onRegenerateTitles={regenerateAllTitles} />}
        </SettingsDialog>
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
          {messages.map((msg, i) => (
            <ChatMessage
              key={i}
              msg={msg}
              streaming={isProcessing && i === messages.length - 1}
              onRegenerate={msg.role === "bot" && i === messages.length - 1 && !isProcessing ? regenerateResponse : undefined}
            />
          ))}
          {isProcessing && processingConversationIdRef.current === currentConversationId && (
            <RunStatus hasFirstToken={hasFirstToken} statusLog={statusLog} elapsedSeconds={elapsedSeconds} />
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
