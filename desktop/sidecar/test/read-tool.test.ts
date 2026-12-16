import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfinedReadTool, imageMimeType } from "../src/read-tool";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Exec = (
  id: string,
  params: { path: string },
  signal?: AbortSignal,
  onUpdate?: unknown,
  ctx?: unknown,
) => Promise<{ content: { type: string; text?: string }[] }>;

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "acis-read-")));
  dirs.push(base);
  const ws = join(base, "ws");
  const skills = join(base, "skills");
  mkdirSync(ws);
  mkdirSync(skills);
  writeFileSync(join(ws, "data.txt"), "workspace data");
  writeFileSync(join(skills, "SKILL.md"), "skill text");
  writeFileSync(join(base, "secret.txt"), "top secret");
  symlinkSync(join(base, "secret.txt"), join(ws, "link.txt"));
  const tool = createConfinedReadTool(ws, [ws, skills]);
  const run = (path: string) => (tool.execute as unknown as Exec)("id", { path }, undefined, undefined, {});
  return { base, ws, skills, run };
}

async function text(p: Promise<{ content: { type: string; text?: string }[] }>): Promise<string> {
  try {
    const r = await p;
    return r.content.map((c) => c.text ?? "").join("");
  } catch (e) {
    return `ERROR: ${(e as Error).message}`;
  }
}

describe("confined read tool", () => {
  test("reads inside the workspace and skill folder", async () => {
    const { skills, run } = setup();
    expect(await text(run("data.txt"))).toContain("workspace data");
    expect(await text(run(join(skills, "SKILL.md")))).toContain("skill text");
  });

  test("refuses paths outside, including through links and ..", async () => {
    const { base, run } = setup();
    for (const p of [join(base, "secret.txt"), "../secret.txt", "link.txt", "/etc/hosts"]) {
      const out = await text(run(p));
      expect(out).not.toContain("top secret");
      expect(out).toContain("ERROR");
    }
  });
});

describe("imageMimeType", () => {
  test("detects by signature", () => {
    expect(imageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(imageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageMimeType(new TextEncoder().encode("hello world!"))).toBeNull();
  });
});
