When you change the desktop app (`desktop/`), run its checks before you finish: `bun test` in `desktop/sidecar/` and `desktop/`, `npx tsc --noEmit -p desktop` and `-p desktop/sidecar`, and `cargo test` in `desktop/src-tauri/`.

Build, sign and install the app only when the user asks for it: `npm run release -- --install` from `desktop/`. That bumps the version, signs the app, and replaces `~/Applications/ACIS Chat.app`. Without `--install` it only builds.
