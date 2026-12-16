import { invoke } from "@tauri-apps/api/core";
import { extractImageReferences, snapshotIds, type Conversation } from "./chat-utils";

/**
 * Save a copy of each workspace image an answer names. Returns path -> copy
 * id for the ones that exist; a missing file is skipped (the message shows
 * its "Image not found" note, as before).
 */
export async function snapshotImages(content: string): Promise<Record<string, string>> {
  const images: Record<string, string> = {};
  for (const path of extractImageReferences(content)) {
    try {
      images[path] = await invoke<string>("snapshot_workspace_image", { path });
    } catch {
      // Not an image in the workspace.
    }
  }
  return images;
}

/** Delete saved copies no conversation uses any more (deleted chats). */
export function pruneImageSnapshots(conversations: Conversation[]): void {
  invoke<number>("prune_image_snapshots", { keep: snapshotIds(conversations) })
    .then((n) => { if (n) console.info(`Deleted ${n} unused image copies`); })
    .catch((e) => console.error("prune_image_snapshots failed", e));
}
