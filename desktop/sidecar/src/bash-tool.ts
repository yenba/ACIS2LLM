import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_MAX_OUTPUT, truncateOutput } from "./sandbox";

const DEFAULT_TIMEOUT_MS = 120_000;
/** The model picks the timeout; never let one command run longer than this. */
export const MAX_TIMEOUT_MS = 600_000;

/** Process group ids of commands still running, so shutdown can kill them. */
const activeGroups = new Set<number>();

function killGroup(pid: number): void {
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Fall back to the direct child below.
    }
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Kill every sandboxed command that is still running. Commands run in their
 * own process group, so they outlive the sidecar unless killed here.
 */
export function killAllCommands(): void {
  for (const pid of activeGroups) killGroup(pid);
  activeGroups.clear();
}

export function clampTimeoutMs(requested: unknown): number {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.min(requested * 1000, MAX_TIMEOUT_MS);
}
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
      timeout: Type.Optional(
        Type.Number({ description: `Timeout in seconds (default ${DEFAULT_TIMEOUT_MS / 1000}, max ${MAX_TIMEOUT_MS / 1000})` }),
      ),
    }),
    execute: async (_toolCallId: string, params: { command: string; timeout?: number }) => {
      const timeoutMs = clampTimeoutMs(params.timeout);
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

      activeGroups.add(proc.pid);
      let timedOut = false;
      const killer = setTimeout(() => {
        timedOut = true;
        killGroup(proc.pid);
      }, timeoutMs);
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
        activeGroups.delete(proc.pid);
      }

      let text = stdout;
      if (timedOut) {
        text += `${text ? "\n" : ""}[timed out after ${timeoutMs / 1000} s; the command was killed]`;
      }
      if (exitCode !== 0) {
        text += `${text ? "\n" : ""}[exit code ${exitCode}]`;
      }
      // Keep stderr on success too: warnings about missing data matter.
      if (stderr) {
        text += `${text ? "\n" : ""}${exitCode === 0 ? "[stderr]\n" : ""}${stderr}`;
      }
      return {
        content: [{ type: "text" as const, text: truncateOutput(text) || "(no output)" }],
        details: {},
      };
    },
  });
}
