import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export interface ModelEntry {
  id: string;
  selector: string;
  name: string;
  provider: string;
}

export async function listModels(): Promise<{ models: ModelEntry[] }> {
  const runtime = await ModelRuntime.create();
  // Only models whose provider has a usable API key (env var or ~/.pi auth).
  const available = await runtime.getAvailable();
  const models = available.map((m) => ({
    id: m.id,
    selector: `${m.provider}/${m.id}`,
    name: m.name ?? m.id,
    provider: m.provider,
  }));
  return { models };
}
