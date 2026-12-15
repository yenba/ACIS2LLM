import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_MAX_OUTPUT, truncateOutput } from "./sandbox";

const DEFAULT_TIMEOUT_MS = 120_000;
// Keep one extra char per stream so combined truncateOutput() can tell that
// more output existed without buffering the rest in memory.
const CAPTURE_LIMIT = DEFAULT_MAX_OUTPUT + 1;

export interface BashConfig {
  profilePath: string;
  workspaceDir: string;
  env: Record<string, string>;
}

async function readLimited(stream: ReadableStream<Uint8Array>, limit: number): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk || text.length >= limit) continue;
      const room = limit - text.length;
      text += chunk.length > room ? chunk.slice(0, room) : chunk;
    }
  } finally {
    reader.releaseLock();
  }
  const tail = decoder.decode();
  if (tail && text.length < limit) {
    const room = limit - text.length;
    text += tail.length > room ? tail.slice(0, room) : tail;
  }
  return text;
}

export function createSandboxedBash(cfg: BashConfig) {
  return defineTool({
    name: "bash",
    label: "bash",
    description:
      "Execute a bash command in the sandboxed workspace. Writes are only permitted inside the workspace and Python cache directories.",
    parameters: Type.Object({
      command: Type.String({ description: "The bash command to run" }),
      timeout: Type.Optional(Type.Number({ description: "Timeout in seconds" })),
    }),
    execute: async (_toolCallId: string, params: { command: string; timeout?: number }) => {
      const requested = params.timeout;
      const timeoutMs =
        typeof requested === "number" && Number.isFinite(requested) && requested > 0
          ? requested * 1000
          : DEFAULT_TIMEOUT_MS;
      // Detach into its own process group so a timeout can kill descendants
      // that inherit our stdout/stderr pipes and would otherwise keep the
      // readers (and this tool call) open.
      const proc = Bun.spawn(
        ["sandbox-exec", "-f", cfg.profilePath, "/bin/bash", "-c", params.command],
        {
          cwd: cfg.workspaceDir,
          env: cfg.env,
          stdout: "pipe",
          stderr: "pipe",
          detached: process.platform !== "win32",
        },
      );

      const killTree = () => {
        if (process.platform !== "win32") {
          try {
            process.kill(-proc.pid, "SIGKILL");
            return;
          } catch {
            // Fall back to killing the direct child if the group is gone.
          }
        }
        try {
          proc.kill();
        } catch {
          // Process already exited.
        }
      };

      const killer = setTimeout(killTree, timeoutMs);
      let stdout: string;
      let stderr: string;
      let exitCode: number;
      try {
        [stdout, stderr, exitCode] = await Promise.all([
          readLimited(proc.stdout, CAPTURE_LIMIT),
          readLimited(proc.stderr, CAPTURE_LIMIT),
          proc.exited,
        ]);
      } finally {
        clearTimeout(killer);
      }

      let text = stdout;
      if (exitCode !== 0) {
        text += `${text ? "\n" : ""}[exit code ${exitCode}]\n${stderr}`;
      }
      return {
        content: [{ type: "text" as const, text: truncateOutput(text) || "(no output)" }],
        details: {},
      };
    },
  });
}
