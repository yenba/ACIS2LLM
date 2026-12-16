import { useMemo, useState } from "react";
import { US_CITIES } from "../cities";

type Props = {
  useRelativeDates: boolean;
  onToggleRelativeDates: () => void;
  favoriteCities: string[];
  /** Saves the new list. */
  onFavoriteCitiesChange: (cities: string[]) => void;
};

export function GeneralTab({ useRelativeDates, onToggleRelativeDates, favoriteCities, onFavoriteCitiesChange }: Props) {
  const [newCityInput, setNewCityInput] = useState("");
  const [showCitySuggestions, setShowCitySuggestions] = useState(false);
  const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState(-1);

  const citySuggestions = useMemo(() => {
    if (newCityInput.trim().length < 2) return [];
    const q = newCityInput.toLowerCase();
    return US_CITIES.filter(c => c.toLowerCase().includes(q) && !favoriteCities.includes(c)).slice(0, 6);
  }, [newCityInput, favoriteCities]);

  const addCity = (city: string) => {
    onFavoriteCitiesChange([...favoriteCities, city]);
    setNewCityInput("");
    setShowCitySuggestions(false);
    setSelectedSuggestionIdx(-1);
  };

  return (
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
            onClick={onToggleRelativeDates}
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
                if (value) addCity(value);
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
                    addCity(city);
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
            if (newCityInput.trim()) addCity(newCityInput.trim());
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
                  onFavoriteCitiesChange(favoriteCities.filter((_, j) => j !== i));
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
  );
}
