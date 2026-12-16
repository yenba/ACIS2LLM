/** Models the sidecar reports, and how providers are named in the UI. */

export type Model = {
  id: string;
  selector?: string;
  name?: string;
  provider?: string;
  contextWindow?: number;
};

export const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic", openai: "OpenAI", openrouter: "OpenRouter",
  "opencode-go": "OpenCode Go", local: "Local",
};

export function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

/**
 * The agent's --model takes the full selector ("openrouter/xiaomi/mimo-v2.5-pro").
 * A model's `id` ("xiaomi/mimo-v2.5-pro") is not enough: the part before the
 * first slash is read as the provider, so an id would pick the wrong one.
 */
export function modelSelector(models: Model[], id: string): string {
  return models.find(m => m.id === id)?.selector || id;
}
