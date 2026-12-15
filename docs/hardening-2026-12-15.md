# Hardening report — 2026-12-15

Branch: `main` (working tree only; no push, merge, rebase, or force operations).

## Round 0 — Baseline commit of prior session work

**Theme:** Preserve the user's pending desktop changes before hardening.

**Defect found:** None from this run. The working tree carried the prior
app-tweaks session's uncommitted desktop changes and v0.1.50 version bump.
Committed them unchanged so later rounds start from a clean tree.

**Fix:** Commit `f96a3ba` — `chore: land pending desktop app tweaks and bug sweep (v0.1.50)`.
No code changes in this round.

**Red-proof:** `Red-proof: none — pre-existing uncommitted changes from the prior session, not a defect fix in this hardening run.`

**Verification (observed before commit):**
```
uv run pytest -q
65 passed, 1 warning in 1.96s

cd desktop/sidecar && bun test
19 pass, 0 fail, 36 expect() calls across 5 files

cd desktop/src-tauri && cargo test
8 passed; 0 failed

cd desktop && npm run build
vite v8.4.4 building client environment for production...
✓ built in 153ms
```

**Commit:** `f96a3ba`

## Round 1 — Isolate local-provider models config

**Theme:** Bug Risk — local-provider config isolation.

**Defect found:** The app wrote and read the user's global
`~/.pi/agent/models.json` (`local_provider.rs` hard-coded it), and all
three sidecar `ModelRuntime.create()` calls omitted `modelsPath`, so the
SDK defaulted to the global pi config. The app polluted global pi config
and could surface unrelated custom providers.

**Fix:** App reads/writes now use `<app data>/sidecar/pi-agent/models.json`.
All sidecar `ModelRuntime.create()` calls pass `modelsPath`. The Rust
launcher sets `PI_CODING_AGENT_DIR` for the sidecar as defense in depth.
An existing legacy `providers.local` entry is migrated once without
modifying the legacy file. Writes are atomic, and malformed config is
rejected instead of being overwritten.

**Red-proof:** `Red-proof: desktop/sidecar test/models.test.ts "reads local provider from the app agent dir, not the global pi config" — expect(local).toBeDefined() received undefined because pre-fix listModels read the empty global models.json.`

Observed failure before the fix:
```
test/models.test.ts:
42 |     process.env.PI_CODING_AGENT_DIR = globalDir;
43 |     const { models } = await listModels(appDir);
44 |     const local = models.find(
45 |       (m) => m.provider === "local" && m.id === "__acis_local_test__",
46 |     );
47 |     expect(local).toBeDefined();
                       ^
error: expect(received).toBeDefined()
Received: undefined
(fail) listModels custom provider isolation > reads local provider from the app agent dir, not the global pi config [14.62ms]
```

**Verification after the fix:**
```
cd desktop/sidecar && bun test
20 pass, 0 fail, 38 expect() calls across 6 files

cd desktop/src-tauri && cargo test
12 passed; 0 failed

cd desktop/src-tauri && cargo check
Finished dev profile

cd desktop && npm run build
✓ built in 173ms
```

**Commit:** `310ee1c`

## Round 2 — Active sidecar process ownership and reaping

**Theme:** Bug Risk — `ask_omp` active-process handle race / child lifetime.

**Defect found:** `AppState.active_process` was `Arc<Mutex<Option<Child>>>`.
A finishing old request thread could `take()` and `wait()` on a newer
request's child, losing the newer request's exit status/error and stop
control. `stop_omp` and replacement kills dropped children without
`wait()`, leaving zombies.

**Fix:** Extracted `ProcessSlot` (refactor commit `7f8e6fd`, no behavior
change), then stored the request id with the child, only allowed the
matching request to reclaim it, and kill+wait replacement/stopped
children outside the lock.

**Red-proof:** `Red-proof: desktop/src-tauri tests process_tests::take_reclaims_only_matching_request_child and process_tests::stop_kills_and_reaps_active_child with the pre-fix process.rs — first panicked "old request reclaimed the new request's child"; second panicked "child 88276 left as a zombie (ps stat \"Z\")".`

Observed failures with the pre-fix `process.rs` restored:
```
running 2 tests
test process_tests::take_reclaims_only_matching_request_child ... FAILED
test process_tests::stop_kills_and_reaps_active_child ... FAILED

thread 'process_tests::take_reclaims_only_matching_request_child' panicked at src/process_tests.rs:60:5:
old request reclaimed the new request's child

thread 'process_tests::stop_kills_and_reaps_active_child' panicked at src/process_tests.rs:36:17:
child 88276 left as a zombie (ps stat "Z")
```

After restoring the fix: both tests passed (`cargo test`: 14 passed, 0 failed).

**Commits:** `7f8e6fd` (refactor), `849d643` (fix)

## Round 3 — Bash tool timeout tree kill and bounded output

**Theme:** Bug Risk — bash tool process lifetime and output buffering.

**Defect found:** `createSandboxedBash` gathered `new Response(proc.stdout).text()`, which
buffered unbounded output in memory before the 50 KB truncation. On timeout
it killed only the direct child pid; a descendant holding stdout open kept
the response readers pending, so a command with a 0.2s timeout hung until
the descendant exited (3.0s for `sleep 3 & echo done`, longer for `sleep`).

**Fix:** Spawn the command detached in its own process group, kill the whole
group with SIGKILL on timeout, and replace the unbounded readers with a
streaming collector capped at `DEFAULT_MAX_OUTPUT + 1` chars per stream that
still drains the pipe. Added tests for the 50 KB cap, stderr/exit-code
reporting, and timeout promptness with a pipe-holding descendant.

**Red-proof:** `Red-proof: desktop/sidecar test/bash-tool.test.ts "returns promptly on timeout even when a descendant holds stdout open" — expect(elapsed).toBeLessThan(1500) received 3013 (pre-fix).`

Observed failure before the fix:
```
test/bash-tool.test.ts:
51 |     const tool = makeTool();
52 |     const started = Date.now();
53 |     const result = await tool.execute("id", { command: "sleep 3 & echo done", timeout: 0.2 });
54 |     const elapsed = Date.now() - started;
55 |     expect(outputText(result)).toContain("done");
56 |     expect(elapsed).toBeLessThan(1500);
                         ^
error: expect(received).toBeLessThan(expected)
Expected: < 1500
Received: 3013
(fail) sandboxed bash tool > returns promptly on timeout even when a descendant holds stdout open [3018.53ms]
```

**Verification after the fix:**
```
cd desktop/sidecar && ../node_modules/.bin/tsc -p tsconfig.json --noEmit
tsc ok

cd desktop/sidecar && bun test
23 pass, 0 fail, 46 expect() calls across 7 files
```

**Commit:** `954d5c7`

## Round 4 — Stored conversation validation

**Theme:** Bug Risk — corrupt localStorage conversation data.

**Defect found:** `loadStoredConversations` only checked that `messages` was an
array. A non-string message content could crash startup in
`deriveFallbackTitle` or leave objects that crash rendering; and one bad
conversation threw into the outer catch, returning `[]` for the whole store
(so the persist effect overwrote every chat with `[]`). Duplicate or missing
ids produced duplicate React keys.

**Fix:** Extracted the helpers into `chat-utils.ts` with an injectable storage
argument (refactor commit `cd3ec80`), then validated each conversation/message:
string id/role/content, finite numeric stats, valid string/numeric steps, drop
invalid entries individually, and deduplicate ids. Added a `desktop` test
script and Bun tests for title helpers and stored-conversation sanitization.

**Red-proof:** `Red-proof: desktop/test/chat-utils.test.ts "loadStoredConversations > keeps valid conversations when another entry is corrupt" — expected ["good"] but received [] because one corrupt message entry threw and the catch discarded the whole store (pre-fix). Also malformed messages and duplicate/missing ids were kept.`

Observed failures before the fix (3 failing tests):
```
test/chat-utils.test.ts:
(fail) loadStoredConversations > drops malformed messages and preserves valid stats/steps
  Received retained bad stats/steps and object content
(fail) loadStoredConversations > keeps valid conversations when another entry is corrupt
  - [ "good" ]
  + []
(fail) loadStoredConversations > drops conversations without usable id/messages and removes duplicate ids
  [ "dup", + "dup", + undefined, + "empty" ]
```

**Verification after the fix:**
```
cd desktop && bun test test/chat-utils.test.ts
8 pass, 0 fail, 17 expect() calls

cd desktop && npm run build
✓ built in 178ms

cd desktop && bunx tsc --noEmit -p tsconfig.json
(no output, exit 0)
```

**Commits:** `cd3ec80` (refactor), `168a9c4` (fix)

## Round 5 — Sidecar prompt transport via stdin

**Theme:** Bug Risk — long prompts in argv / process list exposure.

**Defect found:** `ask_omp` and `generate_title` embedded the system prompt,
conversation history, and title prompt inside the `-p` argv string. Long chats
hit macOS `ARG_MAX`, and message text was visible in the process list.

**Fix:** Added `--prompt-stdin` to the sidecar CLI (`Bun.stdin.text()`).
`ask_omp` and `generate_title` spawn with piped stdin and write the prompt
from a thread that closes stdin to signal EOF. Sidecar CLI tests updated and
added a subprocess test for stdin prompt parsing.

**Red-proof:** `Red-proof: desktop/sidecar test/main-stdin.test.ts "--prompt-stdin reads the prompt from stdin" — pre-fix stderr was "Error: --prompt and --model are required\n" instead of containing "model not found: no-slash" because --prompt-stdin was unknown.`

Observed failure before the fix:
```
test/main-stdin.test.ts:
31 |     expect(exitCode).not.toBe(0);
32 |     expect(stderr).toContain("model not found: no-slash");
                        ^
error: expect(received).toContain(expected)
Expected to contain: "model not found: no-slash"
Received: "Error: --prompt and --model are required\n"
(fail) sidecar CLI stdio > --prompt-stdin reads the prompt from stdin [214.48ms]
```

**Verification after the fix:**
```
cd desktop/sidecar && tsc -p tsconfig.json --noEmit
tsc ok
cd desktop/sidecar && bun test
25 pass, 0 fail, 49 expect() calls across 8 files
cd desktop/src-tauri && cargo test
14 passed; 0 failed
cd desktop/src-tauri && cargo check
Finished dev profile
```

**Commit:** `fe53d9b`

## Round 6 — Generated title revision guard

**Theme:** Bug Risk — late generated title overwriting a manual rename.

**Defect found:** A `generate_title` response unconditionally replaced the
conversation title, including when the user renamed the chat while title
generation was still in flight (up to 30s). The Regenerate All loop had the
same race for a conversation renamed while the loop was running.

**Fix:** Routed title application through `applyGeneratedTitle` and a
per-conversation revision map (refactor commit `de778bc`), then made the
helper skip the update when the revision changed since generation started.
Manual rename bumps the revision; delete drops it; explicit Regenerate All
still applies unless the user renames during that request.

**Red-proof:** `Red-proof: desktop/test/chat-utils.test.ts "generated title revisions > keeps a manual rename that lands while title generation is in flight" — expected "My Custom Name" but received "Generated Title" (pre-fix helper ignored the revision).`

Observed failure before the fix:
```
test/chat-utils.test.ts:
189 |     const result = applyGeneratedTitle(renamed, "c1", "Generated Title", revision, revisions);
190 |     expect(result[0].title).toBe("My Custom Name");
                                  ^
error: expect(received).toBe(expected)
Expected: "My Custom Name"
Received: "Generated Title"
(fail) generated title revisions > keeps a manual rename that lands while title generation is in flight [4.79ms]
```

**Verification after the fix:**
```
cd desktop && bun test test/chat-utils.test.ts
10 pass, 0 fail, 19 expect() calls
cd desktop && npm run build
✓ built in 132ms
cd desktop && bun test test
35 pass, 0 fail, 68 expect() calls across 9 files
```

**Commits:** `de778bc` (refactor), `c29b969` (fix)

## Round 7 — Title sanitization of markdown wrappers

**Theme:** Quick Win — generated title formatting.

**Defect found:** `sanitize_title` left markdown wrappers (`**Title**`, `# Title`,
backticks, emphasis around `Title:`) in the sidebar title when a model ignored
the plain-text prompt. Extracted the function to `title.rs` in refactor commit
`23e8961` (no behavior change).

**Fix:** Strip leading heading markers and outer quote/backtick/emphasis
wrappers before and after a case-insensitive `Title:` prefix, preserving the
existing dash/whitespace/punctuation/truncation behavior.

**Red-proof:** `Red-proof: desktop/src-tauri test title_tests::strips_markdown_wrappers_and_headings — with pre-fix title.rs, assertion failed: left Some("**Denver, CO - Snowfall**") != right Some("Denver, CO - Snowfall").`

Observed failure before the fix:
```
running 1 test
test title_tests::strips_markdown_wrappers_and_headings ... FAILED

thread 'title_tests::strips_markdown_wrappers_and_headings' panicked at src/title_tests.rs:5:5:
assertion `left == right` failed
  left: Some("**Denver, CO - Snowfall**")
 right: Some("Denver, CO - Snowfall")
```

**Verification after the fix:**
```
cd desktop/src-tauri && cargo test
15 passed; 0 failed
```

**Commits:** `23e8961` (refactor), `63ad9db` (fix)

## Round 8 — Sandbox profile path escaping

**Theme:** Quick Win — SBPL profile validity for unusual paths.

**Defect found:** `buildProfile` interpolated raw paths into `(subpath "...")`
strings. A workspace path containing a double quote or backslash produced an
invalid profile, and sandbox-exec failed every bash tool call in that
workspace with exit 65 before running the command.

**Fix:** Escape backslashes, quotes, CR, and LF before embedding paths in
SBPL strings. Added a real sandbox-exec regression test with a temporary
directory whose name contains quote and backslash characters.

**Red-proof:** `Red-proof: desktop/sidecar test/sandbox.test.ts "escapes quotes and backslashes in writable paths" — pre-fix profile made sandbox-exec exit 65; expect(result.exitCode).toBe(0) received 65.`

Observed failure after restoring the pre-fix `sandbox.ts`:
```
test/sandbox.test.ts:
72 |       expect(result.stderr.toString()).not.toContain("syntax error");
73 |       expect(result.exitCode).toBe(0);
                                   ^
error: expect(received).toBe(expected)
Expected: 0
Received: 65
(fail) sandbox-exec enforcement > escapes quotes and backslashes in writable paths [11.71ms]
```

**Verification after restoring the fix:** 5 pass, 0 fail, 16 expect() calls.

**Commit:** `dbc9f7c`

## Round 9 — Sidecar CLI flag validation

**Theme:** Quick Win — trailing/missing CLI flag values.

**Defect found:** `parseArgs` accepted missing values (`--model` at end became
undefined), swallowed another flag as a value (`-p --model m` set prompt to
`--model` and left the model unset), and silently treated any unknown `--mode`
value as `text`.

**Fix:** Value-taking flags require a following non-flag argument; `--mode`
must be `text` or `json`. Errors are reported by `main()`'s catch.

**Red-proof:** `Red-proof: desktop/sidecar test/cli.test.ts "rejects missing or flag-like values" — pre-fix parseArgs(["--model"]) did not throw and returned model: undefined; "rejects unknown mode values" — pre-fix --mode bogus did not throw and silently returned mode: text.`

Observed failure before the fix:
```
test/cli.test.ts:
Expected substring: "--model requires a value"
Received function did not throw
Received value: { mode: "text", listModels: false, promptStdin: false, model: undefined }
(fail) parseArgs > rejects missing or flag-like values
(fail) parseArgs > rejects unknown mode values
```

**Verification after the fix:**
```
cd desktop/sidecar && tsc -p tsconfig.json --noEmit
tsc ok
cd desktop/sidecar && bun test test/cli.test.ts
7 pass, 0 fail, 10 expect() calls
```

**Commit:** `dce1a9f`

## Round 10 — Local-provider URL refresh race

**Theme:** Quick Win — settings UI state race.

**Defect found:** Opening Settings calls `refreshKeyStatus()`, which awaits
Keychain status and then the local-provider URL before calling `setLocalUrl`.
If the user typed or saved a URL while those IPC calls were in flight, the
stale stored URL replaced the input.

**Fix:** Track a local-provider URL edit version and skip applying a refresh
result when an edit/save happened after the refresh started. Editing the URL
also clears stale status feedback.

**Red-proof:** `Red-proof: none — not unit-testable (React settings UI async race).`
`Manual check: open Settings -> API Keys, start typing a different local provider URL before the refresh finishes; the typed text must remain and the stale stored URL must not replace it.`

**Verification:** `cd desktop && npm run build` (✓ built in 177ms); `cd desktop && bun test test` (38 pass, 0 fail).

**Commit:** `9424a44`

## Round 11 — Audit of an earlier round

**Theme:** Self-audit of Round 6 regression coverage.

**Check:** Restored `desktop/src/chat-utils.ts` from refactor commit `de778bc`
(pre-fix `applyGeneratedTitle`) while keeping the current tests, ran
`bun test test/chat-utils.test.ts`, confirmed the test fails at the assertion.

**Observed failure:**
```
Expected: "My Custom Name"
Received: "Generated Title"
(fail) generated title revisions > keeps a manual rename that lands while title generation is in flight
```

Restored the fixed file and re-ran: 10 pass, 0 fail, 19 expect() calls. The
test genuinely covers the fix.

**Commit:** none (audit only)

## Round 12 — Clippy cleanup and release 0.1.51

**Theme:** Compiler warning sweep, then required desktop release.

**Defect found:** `cargo clippy --all-targets` reported two warnings: an
orphaned `classify_omp_error` doc comment above `resolve_sidecar` and a
collapsible consecutive `str::replace` in `title.rs`.

**Fix:** Moved the doc comment onto `classify_omp_error`, used
`replace(['–', '—'], " - ")`, committed as `5a230a3`; clippy is clean.
Ran `npm run release` from `desktop/` per `AGENTS.md`: bumped to 0.1.51,
rebuilt the compiled sidecar, built and signed the app with the Apple
Development identity, and deployed it to `~/Applications/ACIS Chat.app`.
Verified `CFBundleShortVersionString` = 0.1.51 and the Apple Development
signing authority with `codesign`.

**Red-proof:** `Red-proof: none — warning-only cleanup.` (release commit:
`Red-proof: none — version bump and release build only.`)

**Commits:** `5a230a3` (cleanup), `e3da89d` (release)

## Final verification (after release, HEAD `e3da89d`)

```
uv run pytest -q
65 passed, 1 warning

cd desktop/sidecar && ../node_modules/.bin/tsc -p tsconfig.json --noEmit
sidecar tsc ok
cd desktop/sidecar && bun test
28 pass, 0 fail, 57 expect() calls across 8 files

cd desktop/src-tauri && cargo test
15 passed; 0 failed
cd desktop/src-tauri && cargo clippy --all-targets
Finished dev profile (no warnings)

cd desktop && npm run build
✓ built in 131ms
cd desktop && bun test test
38 pass, 0 fail, 76 expect() calls across 9 files
```

## Morning deliverable

### 1. What changed

- Round 0: committed the prior session's pending desktop tweaks and v0.1.50 release (`f96a3ba`).
- Round 1: isolated local-provider `models.json` in app data with sidecar `modelsPath`, `PI_CODING_AGENT_DIR`, one-time legacy migration, atomic writes, malformed-config protection (`310ee1c`).
- Round 2: tagged active sidecar children by request id and reaped killed children (`7f8e6fd`, `849d643`).
- Round 3: bounded bash output buffering and killed the whole process group on timeout (`954d5c7`).
- Round 4: validated stored conversations/messages so corrupt localStorage cannot wipe or crash startup; added desktop helper tests (`cd3ec80`, `168a9c4`).
- Round 5: moved long sidecar prompts from argv to stdin (`fe53d9b`).
- Round 6: guarded generated titles from overwriting manual renames (`de778bc`, `c29b969`).
- Round 7: stripped markdown wrappers from generated titles (`23e8961`, `63ad9db`).
- Round 8: escaped writable paths in sandbox profiles (`dbc9f7c`).
- Round 9: validated sidecar CLI flag values and `--mode` (`dce1a9f`).
- Round 10: prevented settings refresh from overwriting local-provider URL edits (`9424a44`).
- Round 11: audited the Round 6 regression test by reverting its fix; it failed as expected.
- Round 12: cleared remaining clippy warnings and released ACIS Chat 0.1.51 (`5a230a3`, `e3da89d`).

### 2. Check these by hand

- `Manual check: open Settings -> API Keys, start typing a different local provider URL before the refresh finishes; the typed text must remain and the stale stored URL must not replace it.`

(No other `Red-proof: none` manual checks; all other fixes have automated regression tests with observed pre-fix failures.)

### 3. Still open

- `docs/improvements-backlog.md`: **0 unchecked `- [ ]` items**; all 12 boxes are checked and verified.
- `docs/follow-ups.md`: **0 open sections**; no blocked items.

### 4. Least certain

1. **Local-provider isolation and migration** (`310ee1c`): Rust and sidecar now agree on `<app data>/sidecar/pi-agent/models.json`, but this couples two languages to a directory layout. Migration only copies an existing `providers.local` entry once when the app file is absent; verify settings show the expected local URL after upgrading from a global-only config.
2. **Active-process slot and stdin writer threads** (`849d643`, `fe53d9b`): unit tests cover request-id ownership and reaping, but the full Tauri event/stop race with large stdin prompts was not exercised live. Watch for stale `omp-done` events or a request that appears stuck on stop.
3. **Bash timeout/process-group kill** (`954d5c7`): kills the spawned process group. Commands that deliberately daemonize with `setsid` (escaping the group) could still hold pipes past timeout; watch unusual bash commands in a live session.

## Follow-up fixes after the morning report

### Follow-up A — Drag from top toolbar while Settings is open

**Theme:** User-reported UX bug.

**Defect found:** The Settings modal's `fixed inset-0` overlay covered the main
header drag region, so clicking the top toolbar/backdrop did nothing while
Settings was open; only the modal header could drag the window.

**Fix:** Added a mousedown handler on the Settings overlay backdrop that calls
`startWindowDrag` only when the click target is the backdrop itself, leaving
modal contents non-draggable.

**Red-proof:** `Red-proof: none — not unit-testable (Tauri window drag lifecycle).`
`Manual check: open Settings, drag from the top toolbar/backdrop outside the modal; the window must move, dragging the modal header must still work, and dragging inside the modal body must not move it.`

**Verification:** `cd desktop && npm run build` (✓ built in 162ms); `cd desktop && bun test test` (38 pass, 0 fail).

**Commits:** `4c169c4` (fix), `a17c280` (release 0.1.52)

### Follow-up B — DeepSeek V4.1 Flash display name

**Theme:** User-reported stale model name.

**Defect found:** Bundled pi-ai 1.10.0 labeled OpenCode Go's
`deepseek-v4.1-flash` as "DeepSeek V4.1 Flash 1017", while OpenCode Go now
serves that id as "DeepSeek V4.1 Flash 1214".

**Fix:** Added a model display-name override in `models.ts` for
`opencode-go/deepseek-v4.1-flash`; the id and selector remain unchanged. Added
a sidecar test for the displayed name.

**Red-proof:** `Red-proof: desktop/sidecar test/models.test.ts "uses the current OpenCode Go name for deepseek-v4.1-flash" — expected "DeepSeek V4.1 Flash 1214" but received "DeepSeek V4.1 Flash 1017" (pre-fix).`

**Verification:** sidecar `tsc --noEmit` clean; `bun test` 29 pass, 0 fail;
released **0.1.53** to `~/Applications/ACIS Chat.app` and verified
`CFBundleShortVersionString` = 0.1.53.

**Commits:** `0640468` (fix), `039826c` (release 0.1.53)

### Additional manual check

- `Manual check: open Settings, drag from the top toolbar/backdrop outside the modal; the window must move, dragging the modal header must still work, and dragging inside the modal body must not move it.`
