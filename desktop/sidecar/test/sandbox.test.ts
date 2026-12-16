import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProfile, truncateOutput } from "../src/sandbox";

describe("buildProfile", () => {
  test("allows default, denies writes except listed subpaths", () => {
    const p = buildProfile({ writable: ["/nope/ws", "/nope/uv"], readable: [], home: "/nope-home" });
    expect(p).toContain("(version 1)");
    expect(p).toContain("(allow default)");
    expect(p).toContain("(deny file-write*)");
    expect(p).toContain('(subpath "/nope/ws")');
    expect(p).toContain('(subpath "/nope/uv")');
    // deny must come before the allow-list so the allow wins (SBPL: later rules take precedence)
    expect(p.indexOf("(deny file-write*)")).toBeLessThan(p.indexOf('(subpath "/nope/ws")'));
  });

  test("denies home reads, limits network and process inspection", () => {
    const p = buildProfile({
      writable: ["/home-x/Library/App/ws"],
      readable: ["/home-x/.local/bin"],
      home: "/home-x",
    });
    expect(p).toContain('(deny file-read-data\n  (subpath "/home-x")');
    expect(p).toContain('(subpath "/home-x/.local/bin")');
    // Ancestors of allowed paths may be listed (getcwd), but nothing deeper.
    expect(p).toContain('(literal "/home-x/Library/App")');
    expect(p).toContain('(literal "/home-x")');
    expect(p).toContain('(remote tcp "*:443")');
    expect(p).toContain("(deny network-outbound)");
    expect(p).toContain("(allow process-info* (target self))");
  });
});

describe("truncateOutput", () => {
  test("passes short output through", () => {
    expect(truncateOutput("hello")).toBe("hello");
  });
  test("truncates long output with marker", () => {
    const out = truncateOutput("x".repeat(60_000), 50_000);
    expect(out.length).toBeLessThan(51_000);
    expect(out).toContain("[output truncated]");
  });
});

// Integration: real sandbox-exec (macOS only)
describe("sandbox-exec enforcement", () => {
  test("blocks writes outside allowed paths, permits inside", async () => {
    const ws = mkdtempSync(join(tmpdir(), "sbx-ws-"));
    const outside = mkdtempSync(join(tmpdir(), "sbx-outside-"));
    // Only ws is writable; outside is not listed.
    const profile = buildProfile({ writable: [ws], readable: [], home: "/nonexistent-home" });
    const profilePath = join(outside, "test.sb");
    writeFileSync(profilePath, profile);

    const inside = Bun.spawnSync(
      ["sandbox-exec", "-f", profilePath, "/bin/bash", "-c", `touch ${ws}/ok.txt`],
    );
    expect(inside.exitCode).toBe(0);
    expect(existsSync(`${ws}/ok.txt`)).toBe(true);

    const blocked = Bun.spawnSync(
      ["sandbox-exec", "-f", profilePath, "/bin/bash", "-c", `touch ${outside}/nope.txt`],
    );
    expect(blocked.exitCode).not.toBe(0);
    expect(existsSync(`${outside}/nope.txt`)).toBe(false);
  });

  test("escapes quotes and backslashes in writable paths", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sbx-escape-")));
    try {
      const ws = join(base, 'weird-"quo\\te"');
      mkdirSync(ws);
      const profilePath = join(base, "profile.sb");
      writeFileSync(profilePath, buildProfile({ writable: [ws], readable: [], home: "/nonexistent-home" }));
      const target = join(ws, "ok.txt");
      const result = Bun.spawnSync([
        "sandbox-exec",
        "-f",
        profilePath,
        "/bin/bash",
        "-c",
        'touch "$1"',
        "bash",
        target,
      ]);
      expect(result.stderr.toString()).not.toContain("syntax error");
      expect(result.exitCode).toBe(0);
      expect(existsSync(target)).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a sandboxed command cannot rewrite its profile or read home files", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "sbx-home-")));
    try {
      const ws = join(home, "Library", "app", "workspace");
      const data = join(home, "Library", "app", "sidecar");
      mkdirSync(ws, { recursive: true });
      mkdirSync(data, { recursive: true });
      writeFileSync(join(home, "secret.txt"), "top secret");
      const profilePath = join(data, "sandbox.sb");
      writeFileSync(profilePath, buildProfile({ writable: [ws], readable: [], home }));
      const run = (cmd: string) =>
        Bun.spawnSync(["sandbox-exec", "-f", profilePath, "/bin/bash", "-c", cmd], { cwd: ws });

      expect(run(`echo '(version 1)(allow default)' > "${profilePath}"`).exitCode).not.toBe(0);
      expect(run(`echo x > "${join(data, "models.json")}"`).exitCode).not.toBe(0);
      const read = run(`cat "${join(home, "secret.txt")}"`);
      expect(read.exitCode).not.toBe(0);
      expect(read.stdout.toString()).not.toContain("top secret");
      const pwd = run("pwd");
      expect(pwd.exitCode).toBe(0);
      expect(pwd.stdout.toString().trim()).toBe(ws);
      expect(run("echo ok > out.txt && cat out.txt").stdout.toString()).toContain("ok");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
