# ACIS Chat (desktop)

A macOS app for asking questions about US historical weather data. It runs
the `acis-weather` skill through an embedded [pi](https://github.com/earendil-works/pi)
agent (`sidecar/`) inside a Tauri window.

This is a personal build: it targets Apple Silicon only
(`aarch64-apple-darwin`), is signed with a local development identity (or ad
hoc), and is not notarised or distributed.

## Layout

- `src/`: React UI.
- `src-tauri/`: Rust backend (Keychain key storage, sidecar process, image loading).
- `sidecar/`: Bun program that runs the agent with a sandboxed `bash` tool and a
  confined `read` tool.
- `scripts/fetch-uv.sh`: downloads the pinned, checksum-verified `uv` that is
  bundled with the app.
- `scripts/release.js`: bumps the version and builds; `--install` also copies the
  app to `~/Applications`.

## Develop

```bash
npm ci
(cd sidecar && bun install --frozen-lockfile && bun test)
bun test test
npx tsc --noEmit -p . && npx tsc --noEmit -p sidecar
(cd src-tauri && cargo test && cargo clippy --all-targets)
```

Build only: `npm run release`. Build and install: `npm run release -- --install`.

## What the sandbox protects

Model-written shell commands run under a macOS Seatbelt profile
(`sidecar/src/sandbox.ts`):

- **Files:** commands can read system files, the bundled skill and `uv`, and
  write only the workspace, `uv`'s cache and Python folders, a matplotlib cache
  and a private temp folder. Reading other files in your home folder (`~/.ssh`,
  documents, shell history, the app's own settings and keys) is denied.
- **Network:** outbound connections are limited to TCP port 443 plus DNS.
  Commands can still reach any HTTPS host, so this narrows but does not stop
  data leaving the machine.
- **Processes:** commands cannot inspect other processes, so they cannot read the
  sidecar's environment.
- **Keys:** provider keys reach the sidecar over stdin, not in its launch
  environment, and are not passed to the shell.

The sandbox does not protect against a model that answers wrongly or quotes
untrusted text from web data, and it does not limit what the model sends to
your chosen provider.

## What stays on disk

- **Chats** are kept in the app's own storage so the sidebar can show them.
- **Logs** record the length of each message, not its text.
- **Charts:** when an answer finishes, the app keeps a copy of each image it
  shows in `image-snapshots`, so an old chat still shows its own chart after
  the agent writes a new one with the same name. Copies that no saved chat
  uses are deleted the next time the app starts.
- **Transcripts:** the agent saves a transcript in
  `sidecar/pi-agent/sessions` only when `ACIS_DEBUG_SESSIONS=1` is set.
  Versions before 0.1.55 saved one for every chat request. Settings → Data
  shows how many there are and can delete those older than a number of days
  you choose. This is off unless you turn it on.
