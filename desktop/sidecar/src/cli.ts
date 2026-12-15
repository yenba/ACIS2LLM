export interface CliArgs {
  prompt?: string;
  model?: string;
  mode: "text" | "json";
  listModels: boolean;
  promptStdin: boolean;
}

const KNOWN_FLAGS = new Set([
  "-p",
  "--prompt",
  "--model",
  "--mode",
  "--list-models",
  "--prompt-stdin",
]);

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || KNOWN_FLAGS.has(value)) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { mode: "text", listModels: false, promptStdin: false };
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
    }
  }
  return args;
}
