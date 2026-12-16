import { useEffect, useMemo, useState } from "react";
import { Check, CheckCircle, ChevronDown, Search, Star, X } from "lucide-react";
import { providerLabel, type Model } from "../models";

type Props = {
  models: Model[];
  modelsError: string | null;
  favorites: string[];
  defaultModel: string;
  selectedModel: string;
  titleModel: string;
  onTitleModelChange: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onSetDefault: (id: string) => void;
  onSelectModel: (id: string) => void;
};

export function ModelsTab({
  models, modelsError, favorites, defaultModel, selectedModel, titleModel,
  onTitleModelChange, onToggleFavorite, onSetDefault, onSelectModel,
}: Props) {
  const [activeProvider, setActiveProvider] = useState<string>("");
  const [modelSearch, setModelSearch] = useState("");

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
      providerLabel(a).localeCompare(providerLabel(b))
    );
  }, [models]);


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

  return (
    <div className="flex flex-col h-full">
      <div className="p-6 pb-4 border-b border-border">
        <div className="mb-6">
          <label htmlFor="title-model-select" className="block text-sm font-medium mb-1">Chat Title Model</label>
          <p className="text-xs text-muted-foreground mb-2">Model used to generate conversation titles. Defaults to the currently selected chat model.</p>
          <div className="relative w-full max-w-md">
            <select
              id="title-model-select"
              value={titleModel}
              onChange={(e) => onTitleModelChange(e.target.value)}
              className="w-full appearance-none bg-secondary/50 hover:bg-secondary text-sm text-foreground px-3 py-2 pr-9 rounded-md border border-input outline-none focus:ring-2 focus:ring-ring/30 cursor-pointer"
            >
              <option value="">
                Use current chat model{selectedModel ? ` (${models.find(m => m.id === selectedModel)?.name || selectedModel})` : ""}
              </option>
              {modelsByProvider.map(([provider, list]) => (
                <optgroup key={provider} label={providerLabel(provider)}>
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
              {providerLabel(p)}
            </button>
          ))}
        </div>
      </div>

      <div className="p-6 flex-1 overflow-y-auto border-b border-border">
        <div className="flex items-center justify-between gap-4 mb-4">
          <h3 className="text-lg font-medium">Models ({providerLabel(activeProvider)})</h3>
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
                  onClick={() => onToggleFavorite(m.id)}
                  title={isFav ? "Remove from favorites" : "Add to favorites"}
                  className={`p-2 rounded-md transition-colors ${isFav ? 'text-yellow-500 hover:bg-yellow-500/10' : 'text-muted-foreground hover:bg-secondary'}`}
                >
                  <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                </button>

                <button
                  onClick={() => onSetDefault(m.id)}
                  title="Set as default model on startup"
                  className={`p-2 rounded-md transition-colors flex items-center gap-1 ${isDef ? 'text-emerald-400 bg-emerald-500/10' : 'text-muted-foreground hover:bg-secondary'}`}
                >
                  <CheckCircle className={`w-4 h-4 ${isDef ? 'fill-current' : ''}`} />
                  {isDef && <span className="text-xs font-medium pr-1">Default</span>}
                </button>

                <button
                  onClick={() => onSelectModel(m.id)}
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
  );
}
