import type { NoteHost } from "./host";

// The earlier versions of a picture or a PDF that this device keeps. A marked
// file takes its original's place, so its original is here.

type Keeper = Pick<NoteHost, "attachmentVersions" | "readAttachmentVersion">;

/** The bytes of the earlier version of the file at `path` whose SHA-256 starts with `hash`, or null when it is not on this device. */
export async function keptVersion(host: Keeper, path: string, hash: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; revision: string } | null> {
  if (!host.attachmentVersions || !host.readAttachmentVersion || !hash) return null;
  try {
    const row = (await host.attachmentVersions(path)).find(({ revision }) => revision.startsWith(hash));
    return row ? { bytes: await host.readAttachmentVersion(path, row.revision), revision: row.revision } : null;
  } catch { return null; }
}

/** Whether a write was refused because what it would replace could not be stored first. */
export const isNotKept = (error: unknown): boolean => (error as { code?: string } | null)?.code === "original_not_kept";
