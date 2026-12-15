import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listModels } from "../src/models";

const dirs: string[] = [];
const savedGlobalAgentDir = process.env.PI_CODING_AGENT_DIR;
const savedOpenCodeKey = process.env.OPENCODE_API_KEY;

afterEach(() => {
  if (savedGlobalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedGlobalAgentDir;
  if (savedOpenCodeKey === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = savedOpenCodeKey;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("listModels custom provider isolation", () => {
  test("reads local provider from the app agent dir, not the global pi config", async () => {
    const root = mkdtempSync(join(tmpdir(), "acis-models-"));
    dirs.push(root);
    const globalDir = join(root, "global-pi");
    const appDir = join(root, "app-agent");
    mkdirSync(globalDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });

    // The default getAgentDir() lookup points at an empty global config.
    writeFileSync(join(globalDir, "models.json"), JSON.stringify({ providers: {} }));
    writeFileSync(join(appDir, "auth.json"), "{}");
    writeFileSync(
      join(appDir, "models.json"),
      JSON.stringify({
        providers: {
          local: {
            baseUrl: "http://127.0.0.1:9/v1",
            api: "openai-completions",
            apiKey: "dummy",
            models: [{ id: "__acis_local_test__", name: "ACIS Local Test" }],
          },
        },
      }),
    );

    process.env.PI_CODING_AGENT_DIR = globalDir;
    const { models } = await listModels(appDir);
    const local = models.find(
      (m) => m.provider === "local" && m.id === "__acis_local_test__",
    );
    expect(local).toBeDefined();
    expect(local?.selector).toBe("local/__acis_local_test__");
  });
});

describe("listModels display names", () => {
  test("uses the current OpenCode Go name for deepseek-v4.1-flash", async () => {
    const appDir = mkdtempSync(join(tmpdir(), "acis-models-"));
    dirs.push(appDir);
    writeFileSync(join(appDir, "auth.json"), "{}");
    process.env.PI_CODING_AGENT_DIR = appDir;
    process.env.OPENCODE_API_KEY = "test-key";

    const { models } = await listModels(appDir);
    const flash = models.find(
      (m) => m.provider === "opencode-go" && m.id === "deepseek-v4.1-flash",
    );
    expect(flash).toBeDefined();
    expect(flash?.name).toBe("DeepSeek V4.1 Flash 1214");
    expect(flash?.selector).toBe("opencode-go/deepseek-v4.1-flash");
  });
});
