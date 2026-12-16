import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { initEnv } from "./env";
import { serializeEvent } from "./events";
import { buildSession } from "./session";

export async function runJson(prompt: string, model: string, systemPrompt?: string): Promise<void> {
  const env = initEnv();
  const session = await buildSession(model, {
    withTools: true,
    cwd: env.workspaceDir,
    agentDir: env.agentDir,
    readRoots: [env.skillsDir],
    systemPrompt,
    bash: { profilePath: env.profilePath, workspaceDir: env.workspaceDir, env: env.bashEnv },
  });
  try {
    session.subscribe((event: unknown) => {
      // We treat event as a generic record with a type field for serializeEvent.
      const e = event as { type: string; [k: string]: unknown };
      const line = serializeEvent(e);
      if (line) console.log(line);
    });
    await session.prompt(prompt);
  } finally {
    session.dispose();
  }
}

export async function runText(prompt: string, model: string): Promise<void> {
  const env = initEnv();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(env.agentDir, "auth.json"),
    modelsPath: join(env.agentDir, "models.json"),
  });
  const slash = model.indexOf("/");
  if (slash < 1) {
    throw new Error(`model not found: ${model} (expected provider/model-id)`);
  }
  const provider = model.slice(0, slash);
  const modelId = model.slice(slash + 1);
  const resolved = modelRuntime.getModel(provider, modelId);
  if (!resolved) {
    throw new Error(`model not found: ${model}`);
  }
  const response = await modelRuntime.completeSimple(resolved, {
    messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
  }, { sessionId: randomUUID() });
  if (response.stopReason === "error" && response.errorMessage) {
    throw new Error(response.errorMessage);
  }
  const text = response.content
    .filter((c) => c.type === "text")
    .map((c) => (c as { text: string }).text)
    .join("")
    .trim();
  if (text) {
    console.log(text);
    return;
  }
  throw new Error("model returned no text");
}
