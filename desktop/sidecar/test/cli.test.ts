import { describe, expect, test } from "bun:test";
import { parseArgs } from "../src/cli";

describe("parseArgs", () => {
  test("parses json chat invocation", () => {
    expect(parseArgs(["-p", "hi there", "--model", "anthropic/claude-sonnet-5", "--mode", "json"])).toEqual({
      prompt: "hi there",
      model: "anthropic/claude-sonnet-5",
      mode: "json",
      listModels: false,
      promptStdin: false,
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
});
