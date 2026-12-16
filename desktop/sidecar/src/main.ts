import { killAllCommands } from "./bash-tool";
import { parseArgs, parseStdinEnvelope } from "./cli";
import { listModels } from "./models";

// The app stops a run by sending SIGTERM. Sandboxed commands run in their own
// process groups, so kill them before exiting or they keep running.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => {
    killAllCommands();
    process.exit(143);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  let systemPrompt: string | undefined;
  if (args.stdinJson) {
    const envelope = parseStdinEnvelope(await Bun.stdin.text());
    // Set after launch, so the keys are not in this process's launch
    // environment, where `ps eww` could show them. Child commands get an
    // explicit environment without them.
    for (const [name, value] of Object.entries(envelope.keys)) {
      process.env[name] = value;
    }
    if (envelope.prompt !== undefined) args.prompt = envelope.prompt;
    systemPrompt = envelope.systemPrompt;
  } else if (args.promptStdin) {
    args.prompt = await Bun.stdin.text();
  }

  if (args.listModels) {
    const result = await listModels();
    console.log(JSON.stringify(result));
    return;
  }

  if (!args.model) {
    console.error("Error: no model selected (--model is required)");
    process.exit(1);
  }
  if (!args.prompt) {
    console.error("Error: a prompt (--prompt, --prompt-stdin or --stdin-json) is required");
    process.exit(1);
  }

  const { runJson, runText } = await import("./run");
  if (args.mode === "json") {
    await runJson(args.prompt, args.model, systemPrompt);
  } else {
    await runText(args.prompt, args.model);
  }
}

main().catch((err) => {
  killAllCommands();
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
