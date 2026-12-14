// Vault-level Recently deleted: snapshot tombstones plus the vault trash.
// The union is read-only; restoring is a separate additive write.

import type { DeletedEntry, TrashEntry } from "./host";

const fold = (path: string) => path.normalize("NFC").toLocaleLowerCase();

export function mergeDeleted(snapshots: DeletedEntry[], trash: TrashEntry[]): DeletedEntry[] {
  const byPath = new Map<string, DeletedEntry>();
  for (const row of snapshots) byPath.set(fold(row.path), row);
  // A trash entry is the more precise record when both sources name one
  // file: it carries the trash path the host can restore from.
  for (const entry of trash) {
    byPath.set(fold(entry.originalPath), {
      id: entry.trashPath,
      path: entry.originalPath,
      time: new Date(entry.deletedAtMs).toISOString(),
      size: 0,
      source: "trash",
    });
  }
  return [...byPath.values()].sort(
    (a, b) => b.time.localeCompare(a.time) || a.path.localeCompare(b.path),
  );
}
