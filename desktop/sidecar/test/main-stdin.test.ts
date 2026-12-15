import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("sidecar CLI stdio", () => {
  test("--prompt-stdin reads the prompt from stdin", async () => {
    const root = mkdtempSync(join(tmpdir(), "acis-main-"));
    dirs.push(root);
    const mainPath = join(import.meta.dir, "..", "src", "main.ts");
    const proc = Bun.spawn(["bun", "run", mainPath, "--prompt-stdin", "--model", "no-slash"], {
      stdin: new Blob(["hello from stdin\n"]),
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        ACIS_WORKSPACE_DIR: join(root, "ws"),
        ACIS_DATA_DIR: join(root, "data"),
      },
    });
    const [stderr, exitCode] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("model not found: no-slash");
  });
});
