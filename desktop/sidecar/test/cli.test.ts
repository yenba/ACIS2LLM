import { describe, expect, test } from "bun:test";
import { parseArgs, parseStdinEnvelope } from "../src/cli";

describe("parseArgs", () => {
  test("parses json chat invocation", () => {
    expect(parseArgs(["-p", "hi there", "--model", "anthropic/claude-sonnet-5", "--mode", "json"])).toEqual({
      prompt: "hi there",
      model: "anthropic/claude-sonnet-5",
      mode: "json",
      listModels: false,
      promptStdin: false,
      stdinJson: false,
    });
  });

  test("defaults to text mode", () => {
    const args = parseArgs(["-p", "title please", "--model", "anthropic/claude-haiku-4-5"]);
    expect(args.mode).toBe("text");
  });

  test("parses --list-models", () => {
    expect(parseArgs(["--list-models"]).listModels).toBe(true);
  });

  test("accepts --prompt long form", () => {
    expect(parseArgs(["--prompt", "x", "--model", "m"]).prompt).toBe("x");
  });

  test("parses --prompt-stdin", () => {
    expect(parseArgs(["--prompt-stdin", "--model", "m"]).promptStdin).toBe(true);
  });

  test("rejects missing or flag-like values", () => {
    expect(() => parseArgs(["--model"])).toThrow("--model requires a value");
    expect(() => parseArgs(["--mode"])).toThrow("--mode requires a value");
    expect(() => parseArgs(["-p", "--model", "m"])).toThrow("-p requires a value");
    expect(() => parseArgs(["--prompt", "--list-models"])).toThrow(
      "--prompt requires a value",
    );
  });

  test("rejects unknown mode values", () => {
    expect(() => parseArgs(["--mode", "bogus"])).toThrow("invalid --mode value: bogus");
  });

  test("parses --stdin-json", () => {
    expect(parseArgs(["--stdin-json", "--list-models"]).stdinJson).toBe(true);
  });
});

describe("parseStdinEnvelope", () => {
  test("keeps only known key variables and string fields", () => {
    const env = parseStdinEnvelope(
      JSON.stringify({
        keys: { ANTHROPIC_API_KEY: "a", PATH: "/evil", OPENAI_API_KEY: 5, OPENROUTER_API_KEY: "" },
        prompt: "hi",
        systemPrompt: "be brief",
      }),
    );
    expect(env).toEqual({ keys: { ANTHROPIC_API_KEY: "a" }, prompt: "hi", systemPrompt: "be brief" });
  });

  test("rejects bad JSON and non-objects", () => {
    expect(() => parseStdinEnvelope("nope")).toThrow("not valid JSON");
    expect(() => parseStdinEnvelope("[1]")).toThrow("expected a JSON object");
  });
});
