# Improvements backlog

Priority order: Reported Bugs, Bug Risks, Test Coverage Gaps, Quick Wins.

## Reported Bugs

None open.

## Bug Risks

- [x] Isolate local-provider `models.json` from global pi config. The desktop app writes `~/.pi/agent/models.json` from `local_provider.rs`, and every sidecar `ModelRuntime.create()` omits `modelsPath`, so the app reads global pi models and clobbers global pi local-provider config. Move app reads/writes to `<app data>/sidecar/pi-agent/models.json`, migrate an existing `providers.local` entry from the legacy path without touching the legacy file, and keep writes atomic.
- [x] Fix `ask_omp` active-process handle race and unreaped children. `active_process` stores only `Option<Child>`, so an older request thread can take and wait on a newer request's child; `stop_omp` and replacement kills drop children without reaping them. Tag the handle with its request id, only reclaim a matching child, and reap killed children.
- [x] Bound bash tool output memory and kill the full process tree on timeout. `createSandboxedBash` buffers unbounded stdout/stderr before truncating to 50 KB, and killing only `sandbox-exec` can leave descendants holding the pipes open so `execute` hangs past the timeout.
- [x] Validate stored conversations and messages on load. `loadStoredConversations` accepts any `messages` array, so a non-string message content in `localStorage` crashes startup in `deriveFallbackTitle` / rendering.
- [ ] Pass long prompts to the sidecar over stdin instead of argv. `ask_omp` puts system prompt + full history in `-p`, which hits macOS `ARG_MAX` on long chats and exposes message text in the process list.
- [ ] Guard generated titles from overwriting a manual rename. A late `generate_title` response unconditionally replaces the conversation title even if the user renamed it while generation was in flight.

## Test Coverage Gaps

- [x] Add automated tests for desktop frontend pure helpers (title normalization/formatting and stored-conversation sanitization).
- [x] Add a regression test for the local-provider isolation path on both the sidecar and Rust sides.

## Quick Wins

- [ ] Strip markdown wrappers (for example `**Title**` or `# Title`) in Rust `sanitize_title`.
- [ ] Escape writable paths in `buildProfile` SBPL strings so a path containing quotes or backslashes cannot produce an invalid sandbox profile.
- [ ] Validate trailing CLI flags in the sidecar so a missing value does not silently fall back to the wrong mode/model.
- [ ] Avoid overwriting the local-provider URL input when the settings-open refresh resolves after the user starts typing.
