// Vault-level Recently deleted: snapshot tombstones plus the vault trash.
// The union is read-only; restoring is a separate additive write.

import type { DeletedEntry, TrashEntry } from "./host";
import { titleOf } from "./note-names.ts";

const fold = (path: string) => path.normalize("NFC").toLocaleLowerCase();

// Internal vault bookkeeping is never a user-facing "deleted note": the
// snapshot tombstone of a `.trash-meta` sidecar (for example
// `.trash-meta/Start here.md.json`) outlives the note it describes.
function internalPath(path: string): boolean {
  return path.split("/").some((part) => /^\.(?:trash|trash-meta)$/i.test(part) || /\.json$/i.test(part));
}

/** Name and folder for a trash row, never a raw internal path or sidecar name. */
export function displayDeletedRow(row: DeletedEntry): { name: string; folder: string } {
  const parts = row.path.split("/");
  const file = parts.pop() ?? row.path;
  const name = row.title ?? titleOf(row.path) ?? file.replace(/\.json$/i, "").replace(/\.(md|csv|tsv|base|canvas|excalidraw)$/i, "");
  const folder = parts.join("/");
  return { name, folder: internalPath(row.path) || internalPath(folder) ? "" : folder };
}

export function mergeDeleted(snapshots: DeletedEntry[], trash: TrashEntry[]): DeletedEntry[] {
  const byPath = new Map<string, DeletedEntry>();
  for (const row of snapshots) {
    if (internalPath(row.path)) continue;
    byPath.set(fold(row.path), row);
  }
  // A trash entry is the more precise record when both sources name one
  // file: it carries the trash path the host can restore from.
  for (const entry of trash) {
    if (internalPath(entry.originalPath)) continue;
    byPath.set(fold(entry.originalPath), {
      id: entry.trashPath,
      path: entry.originalPath,
      time: new Date(entry.deletedAtMs).toISOString(),
      size: 0,
      source: "trash",
      ...(entry.title ? { title: entry.title } : {}),
    });
  }
  return [...byPath.values()].sort(
    (a, b) => b.time.localeCompare(a.time) || a.path.localeCompare(b.path),
  );
}
