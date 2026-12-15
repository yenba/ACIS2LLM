import {
  ModelRuntime,
  SessionManager,
  createAgentSession,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { createSandboxedBash, type BashConfig } from "./bash-tool";
import { initEnv } from "./env";

export interface SessionOptions {
  withTools: boolean;
  bash?: BashConfig;
  cwd?: string;
  agentDir?: string;
}

export async function buildSession(modelSelector: string, opts: SessionOptions) {
  const agentDir = opts.agentDir ?? initEnv().agentDir;
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });

  const slash = modelSelector.indexOf("/");
  if (slash < 1) {
    throw new Error(`model not found: ${modelSelector} (expected provider/model-id)`);
  }
  const provider = modelSelector.slice(0, slash);
  const modelId = modelSelector.slice(slash + 1);
  const model = modelRuntime.getModel(provider, modelId);
  if (!model) {
    throw new Error(`model not found: ${modelSelector}`);
  }

  const { session } = await createAgentSession({
    modelRuntime,
    model,
    cwd: opts.cwd,
    agentDir,
    sessionManager: opts.withTools ? SessionManager.create(opts.cwd ?? process.cwd(), join(agentDir, "sessions")) : SessionManager.inMemory(),
    ...(opts.withTools
      ? opts.bash
        ? { tools: ["read", "bash"], customTools: [createSandboxedBash(opts.bash)] }
        : { tools: ["read", "bash"] }
      : { noTools: "all" as const }),
  });
  return session;
}
