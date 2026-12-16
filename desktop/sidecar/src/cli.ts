export interface CliArgs {
  prompt?: string;
  model?: string;
  mode: "text" | "json";
  listModels: boolean;
  promptStdin: boolean;
  /** stdin holds a JSON StdinEnvelope (keys, prompt, system prompt). */
  stdinJson: boolean;
}

const KNOWN_FLAGS = new Set([
  "-p",
  "--prompt",
  "--model",
  "--mode",
  "--list-models",
  "--prompt-stdin",
  "--stdin-json",
]);

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || KNOWN_FLAGS.has(value)) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { mode: "text", listModels: false, promptStdin: false, stdinJson: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "-p":
      case "--prompt":
        args.prompt = requireValue(argv, i, a);
        i++;
        break;
      case "--model":
        args.model = requireValue(argv, i, a);
        i++;
        break;
      case "--mode": {
        const value = requireValue(argv, i, a);
        if (value !== "text" && value !== "json") {
          throw new Error(`invalid --mode value: ${value}`);
        }
        args.mode = value;
        i++;
        break;
      }
      case "--list-models":
        args.listModels = true;
        break;
      case "--prompt-stdin":
        args.promptStdin = true;
        break;
      case "--stdin-json":
        args.stdinJson = true;
        break;
    }
  }
  return args;
}

/** Provider key variables the app may hand over on stdin. */
export const KEY_VARS = new Set([
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENCODE_API_KEY",
]);

export interface StdinEnvelope {
  /** Provider keys, by env var name. Only names in KEY_VARS are used. */
  keys: Record<string, string>;
  prompt?: string;
  systemPrompt?: string;
}

/**
 * Parse the JSON the app writes to stdin. Keys travel this way, not in the
 * process environment, because any process of the same user (including a
 * sandboxed command) can read another process's launch environment.
 */
export function parseStdinEnvelope(text: string): StdinEnvelope {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("--stdin-json: stdin is not valid JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("--stdin-json: expected a JSON object");
  }
  const obj = data as Record<string, unknown>;
  const keys: Record<string, string> = {};
  if (obj.keys && typeof obj.keys === "object" && !Array.isArray(obj.keys)) {
    for (const [name, value] of Object.entries(obj.keys as Record<string, unknown>)) {
      if (KEY_VARS.has(name) && typeof value === "string" && value) keys[name] = value;
    }
  }
  return {
    keys,
    prompt: typeof obj.prompt === "string" ? obj.prompt : undefined,
    systemPrompt: typeof obj.systemPrompt === "string" ? obj.systemPrompt : undefined,
  };
}
