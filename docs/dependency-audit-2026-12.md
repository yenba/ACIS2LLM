# Sidecar dependency audit (December 2026)

This closes the audit that `TODO.md` deferred to "Task 8".

## What the sidecar installs

- `desktop/sidecar/package.json` pins `@earendil-works/pi-coding-agent` to
  exactly `1.10.0` (it was `^1.10.0`). The sidecar binary holds the user's
  provider keys, so SDK updates now come only through a reviewed change.
- `bun.lock` resolves 124 packages. They include the provider SDKs that pi
  ships with: `@anthropic-ai/sdk`, the AWS Bedrock client and credential
  providers, Google and OpenAI clients.
- Builds use `bun install --frozen-lockfile` (`npm run sidecar:build`), so the
  build fails instead of resolving new versions.

## Install scripts

`bun pm untrusted` lists one blocked lifecycle script:

| Package | Script | What it does | Decision |
|---|---|---|---|
| `protobufjs@7.6.6` | `postinstall` (`node scripts/postinstall`) | Reads the parent `package.json` and prints a warning if `protobufjs` is listed with a version prefix other than its own. Writes nothing. | Keep blocked. Not needed to build or run. |

No package is listed in `trustedDependencies`, so Bun runs no third-party
install scripts. Re-run `bun pm untrusted` after any dependency change and
update this table.

## Rust crates

`cargo audit` reports maintenance notices RUSTSEC-2026-0370, -0371 and -0372
for `zbus_names` and `zvariant`. They come from `keyring`'s Linux
secret-service backend, which the macOS-only build does not compile. No action
until `keyring` moves to `zbus` 6.
