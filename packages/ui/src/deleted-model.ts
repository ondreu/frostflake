// Vault-level Recently deleted: snapshot tombstones plus the vault trash.
// Nothing here deletes anything; a restore is a separate, additive write.

import type { DeletedEntry, TrashEntry } from "./host";

export function mergeDeleted(snapshots: DeletedEntry[], trash: TrashEntry[]): DeletedEntry[] {
  void snapshots;
  void trash;
  return [];
}
