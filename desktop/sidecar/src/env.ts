import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildProfile } from "./sandbox";

function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function copySkillTree(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) {
      copySkillTree(src, dest);
    } else if (entry.isFile()) {
      const data = readFileSync(src);
      if (!existsSync(dest) || !readFileSync(dest).equals(data)) {
        writeFileAtomic(dest, data);
      }
    }
  }
}

export interface SidecarEnv {
  workspaceDir: string;
  dataDir: string;
  agentDir: string;
  skillsDir: string;
  profilePath: string;
  bashEnv: Record<string, string>;
}

/** Directory holding the `uv` binary the sandboxed shell will run, if any. */
function findUvDir(path: string): string | undefined {
  const bundled = process.env.ACIS_UV_DIR;
  if (bundled) return bundled;
  const found = Bun.which("uv", { PATH: path });
  if (!found) return undefined;
  try {
    return dirname(realpathSync(found));
  } catch {
    return dirname(found);
  }
}

export function initEnv(): SidecarEnv {
  const home = process.env.HOME || homedir();
  const fallback = join(home, ".acis-sidecar");
  const workspaceDir = process.env.ACIS_WORKSPACE_DIR || join(fallback, "workspace");
  const dataDir = process.env.ACIS_DATA_DIR || join(fallback, "data");
  const agentDir = join(dataDir, "pi-agent");
  const skillsDir = join(agentDir, "skills");

  for (const d of [workspaceDir, dataDir, skillsDir]) {
    mkdirSync(d, { recursive: true });
  }

  const skillSrc = process.env.ACIS_SKILL_DIR;
  if (skillSrc && existsSync(skillSrc)) {
    copySkillTree(skillSrc, join(skillsDir, "acis-weather"));
  }

  // Only these directories are writable from the sandboxed shell. The profile
  // itself, pi-agent/ (auth, models.json, skills, sessions) and the rest of
  // dataDir stay read-only to it, so a command cannot loosen its own sandbox
  // or plant config that later runs trust.
  const uvCache = join(dataDir, "uv-cache");
  const uvPython = join(dataDir, "uv-python");
  const mplCache = join(dataDir, "matplotlib-cache");
  const tmp = join(dataDir, "tmp");
  for (const d of [uvCache, uvPython, mplCache, tmp]) {
    mkdirSync(d, { recursive: true });
  }

  const basePath = process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin";
  const uvDir = findUvDir(basePath);
  const readable = [skillsDir, ...(uvDir ? [uvDir] : [])];

  const profilePath = join(dataDir, "sandbox.sb");
  writeFileAtomic(
    profilePath,
    buildProfile({
      writable: [workspaceDir, uvCache, uvPython, mplCache, tmp],
      readable,
      home,
    }),
  );

  const requirements = join(skillsDir, "acis-weather", "requirements.txt");
  const bashEnv: Record<string, string> = {
    HOME: home,
    TMPDIR: tmp,
    PATH: uvDir ? `${uvDir}:${basePath}` : basePath,
    UV_CACHE_DIR: uvCache,
    UV_PYTHON_INSTALL_DIR: uvPython,
    // Use only uv's own Python (kept in uvPython), never macOS's
    // /usr/bin/python3 (3.9), which acis2llm does not support.
    UV_MANAGED_PYTHON: "1",
    UV_PYTHON: ">=3.11",
    MPLCONFIGDIR: mplCache,
    ...(existsSync(requirements) ? { ACIS_REQUIREMENTS: requirements } : {}),
  };
  return { workspaceDir, dataDir, agentDir, skillsDir, profilePath, bashEnv };
}
