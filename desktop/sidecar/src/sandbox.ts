import { realpathSync } from "node:fs";

export const DEFAULT_MAX_OUTPUT = 50_000;

export interface SandboxPolicy {
  /** Directories the sandboxed command may write (and read). */
  writable: string[];
  /** Extra directories the sandboxed command may read but not write. */
  readable: string[];
  /**
   * The user's home directory. Reads of file contents under it are denied
   * unless the path is listed in `writable` or `readable`.
   */
  home: string;
}

function escapeSbplString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

function canonical(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function subpaths(paths: string[]): string {
  return [...new Set(paths.map(canonical))]
    .map((p) => `  (subpath "${escapeSbplString(p)}")`)
    .join("\n");
}

/**
 * Directories between `home` (inclusive) and each path (exclusive). getcwd()
 * lists these to rebuild the working directory's path, so their own entries
 * (names only, not file contents) must stay readable.
 */
function ancestorsWithin(home: string, paths: string[]): string[] {
  const root = canonical(home);
  const out = new Set<string>();
  for (const p of paths.map(canonical)) {
    if (p !== root && !p.startsWith(`${root}/`)) continue;
    let dir = p;
    while (dir.length > root.length) {
      dir = dir.slice(0, dir.lastIndexOf("/")) || "/";
      out.add(dir);
    }
  }
  return [...out];
}

function literals(paths: string[]): string {
  return paths.map((p) => `  (literal "${escapeSbplString(p)}")`).join("\n");
}

/**
 * SBPL profile for model-written shell commands.
 *
 * - Writes are denied except in `writable` (plus /dev for tty/null).
 * - Reads of file contents under the home directory are denied except in
 *   `writable` and `readable`. Metadata (stat) stays readable so path lookups
 *   through home still work, and the directories leading to the allowed
 *   paths can be listed (getcwd needs that). System paths outside home stay
 *   readable.
 * - Outbound network is limited to TCP port 443 and the DNS resolver socket.
 * - Inspecting other processes (environment, arguments) is denied.
 *
 * SBPL: later rules take precedence, so each allow-list follows its deny.
 * The profile file itself must live outside every writable path, or the
 * sandboxed command could rewrite it for the next call.
 */
export function buildProfile(policy: SandboxPolicy): string {
  const writable = [...policy.writable, "/dev"];
  const readable = [...policy.writable, ...policy.readable];
  const ancestors = ancestorsWithin(policy.home, readable);
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    "(allow file-write*",
    subpaths(writable),
    ")",
    "(deny file-read-data",
    subpaths([policy.home]),
    ")",
    "(allow file-read* file-read-data",
    subpaths(readable),
    ")",
    ...(ancestors.length ? ["(allow file-read-data", literals(ancestors), ")"] : []),
    "(deny network-outbound)",
    "(allow network-outbound",
    '  (remote tcp "*:443")',
    '  (remote unix-socket (path-literal "/private/var/run/mDNSResponder"))',
    ")",
    "(deny process-info*)",
    "(allow process-info* (target self))",
    "",
  ].join("\n");
}

export function truncateOutput(s: string, max: number = DEFAULT_MAX_OUTPUT): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "\n[output truncated]";
}
