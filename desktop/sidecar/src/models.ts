import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { initEnv } from "./env";

export interface ModelEntry {
  id: string;
  selector: string;
  name: string;
  provider: string;
}

const SUPPORTED_PROVIDERS = new Set([
  "anthropic",
  "openai",
  "openrouter",
  "opencode-go",
  "local",
]);

// Bundled pi-ai catalog labels deepseek-v4.1-flash as the older 1017 name;
// OpenCode Go now serves the same id as DeepSeek V4.1 Flash 1214.
const MODEL_NAME_OVERRIDES: Record<string, string> = {
  "opencode-go/deepseek-v4.1-flash": "DeepSeek V4.1 Flash 1214",
};

export async function listModels(agentDir?: string): Promise<{ models: ModelEntry[] }> {
  const dir = agentDir ?? initEnv().agentDir;
  const runtime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: join(dir, "models.json"),
  });
  // Only models whose provider has a usable key in this app's isolated auth/env.
  const available = await runtime.getAvailable();
  const models = available
    .filter((m) => SUPPORTED_PROVIDERS.has(m.provider))
    .map((m) => {
      const selector = `${m.provider}/${m.id}`;
      return {
        id: m.id,
        selector,
        name: MODEL_NAME_OVERRIDES[selector] ?? m.name ?? m.id,
        provider: m.provider,
      };
    });
  return { models };
}
