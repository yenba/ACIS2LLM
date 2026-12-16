import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { sep } from "node:path";
import { createReadToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";

/**
 * The SDK's `read` tool runs inside the sidecar, outside sandbox-exec, so it
 * could read any file the user can. This version only reads files whose real
 * path (symbolic links resolved) is inside one of `roots`.
 */
export function createConfinedReadTool(cwd: string, roots: string[]): ToolDefinition {
  const canonicalRoots = Promise.all(
    roots.map(async (r) => {
      try {
        return await realpath(r);
      } catch {
        return r;
      }
    }),
  );

  async function confine(absolutePath: string): Promise<string> {
    let real: string;
    try {
      real = await realpath(absolutePath);
    } catch {
      throw new Error(`File not found: ${absolutePath}`);
    }
    const allowed = (await canonicalRoots).some(
      (root) => real === root || real.startsWith(root.endsWith(sep) ? root : root + sep),
    );
    if (!allowed) {
      throw new Error(
        `Access denied: ${absolutePath} is outside the workspace. Only files in the workspace and the skill folder can be read.`,
      );
    }
    return real;
  }

  async function readConfined(absolutePath: string, maxBytes?: number): Promise<Buffer> {
    const real = await confine(absolutePath);
    // O_NOFOLLOW: refuse if the last component was swapped for a link since the check.
    const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (maxBytes === undefined) return await handle.readFile();
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  // Cast: customTools takes the schema-erased ToolDefinition.
  return createReadToolDefinition(cwd, {
    operations: {
      access: async (absolutePath) => {
        await confine(absolutePath);
      },
      readFile: (absolutePath) => readConfined(absolutePath),
      detectImageMimeType: async (absolutePath) => imageMimeType(await readConfined(absolutePath, 12)),
    },
  }) as unknown as ToolDefinition;
}

export function imageMimeType(head: Uint8Array): string | null {
  const b = head;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return "image/png";
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return "image/gif";
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}
