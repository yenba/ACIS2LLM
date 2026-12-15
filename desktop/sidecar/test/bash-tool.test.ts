import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandboxedBash } from "../src/bash-tool";
import { buildProfile } from "../src/sandbox";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTool() {
  const ws = mkdtempSync(join(tmpdir(), "sbx-bash-"));
  dirs.push(ws);
  const profilePath = join(ws, "profile.sb");
  writeFileSync(profilePath, buildProfile([ws]));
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
});
