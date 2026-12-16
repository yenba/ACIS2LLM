import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clampTimeoutMs, createSandboxedBash, MAX_TIMEOUT_MS } from "../src/bash-tool";
import { buildProfile } from "../src/sandbox";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTool() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sbx-bash-")));
  dirs.push(base);
  const ws = join(base, "ws");
  mkdirSync(ws);
  const profilePath = join(base, "profile.sb");
  writeFileSync(profilePath, buildProfile({ writable: [ws], readable: [], home: "/nonexistent-home" }));
  const env = {
    HOME: process.env.HOME ?? "/tmp",
    TMPDIR: process.env.TMPDIR || tmpdir(),
    PATH: process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin",
  };
  return createSandboxedBash({ profilePath, workspaceDir: ws, env });
}

function outputText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((c) => c.text ?? "").join("");
}

type BashExecutor = {
  execute: (
    toolCallId: string,
    params: { command: string; timeout?: number },
  ) => Promise<{ content: { type: string; text?: string }[] }>;
};

function runBash(tool: ReturnType<typeof makeTool>, params: { command: string; timeout?: number }) {
  return (tool.execute as unknown as BashExecutor["execute"])("id", params);
}

describe("sandboxed bash tool", () => {
  test("truncates very large output to the 50k cap", async () => {
    const tool = makeTool();
    const result = await runBash(tool, { command: "yes x | head -c 60000" });
    const text = outputText(result);
    expect(text).toContain("[output truncated]");
    expect(text.length).toBeLessThan(50_100);
    expect(text.startsWith("x\nx\n")).toBe(true);
  });

  test("reports stderr and exit code on failure", async () => {
    const tool = makeTool();
    const result = await runBash(tool, { command: "echo out; echo err >&2; exit 3" });
    const text = outputText(result);
    expect(text).toContain("out");
    expect(text).toContain("[exit code 3]");
    expect(text).toContain("err");
  });

  test("returns promptly on timeout even when a descendant holds stdout open", async () => {
    const tool = makeTool();
    const started = Date.now();
    const result = await runBash(tool, { command: "sleep 3 & echo done", timeout: 0.2 });
    const elapsed = Date.now() - started;
    expect(outputText(result)).toContain("done");
    expect(elapsed).toBeLessThan(1500);
  });

  test("says when a command was killed for time", async () => {
    const tool = makeTool();
    const text = outputText(await runBash(tool, { command: "sleep 5", timeout: 0.2 }));
    expect(text).toContain("[timed out after 0.2 s");
  });

  test("keeps stderr when the command succeeds", async () => {
    const tool = makeTool();
    const text = outputText(await runBash(tool, { command: "echo ok; echo careful >&2" }));
    expect(text).toContain("ok");
    expect(text).toContain("[stderr]");
    expect(text).toContain("careful");
    expect(text).not.toContain("[exit code");
  });
});

describe("clampTimeoutMs", () => {
  test("defaults, converts and caps", () => {
    expect(clampTimeoutMs(undefined)).toBe(120_000);
    expect(clampTimeoutMs(-1)).toBe(120_000);
    expect(clampTimeoutMs(Number.NaN)).toBe(120_000);
    expect(clampTimeoutMs(30)).toBe(30_000);
    expect(clampTimeoutMs(10 * 3600)).toBe(MAX_TIMEOUT_MS);
  });
});
