// Merged per-note timeline. Local snapshots and sync versions share the
// revision shape; the merge and its stable ordering live here so the panel
// behaves the same on desktop, web and Android.

import type { LocalVersion, NoteVersion } from "./host";

export type TimelineRow = {
  revision: string;
  time: string;
  device: string;
  size: number;
  source: "local" | "sync";
  kind?: string;
  deleted?: boolean;
};

export function mergeTimeline(local: LocalVersion[], sync: NoteVersion[]): TimelineRow[] {
  const rows: TimelineRow[] = [
    ...local.map((row) => ({
      revision: row.revision,
      time: row.time,
      device: row.device,
      size: row.size,
      source: "local" as const,
      kind: row.kind,
      deleted: row.deleted,
    })),
    ...sync.map((row) => ({
      revision: row.revision,
      time: row.time,
      device: row.device || "Sync",
      size: row.size,
      source: "sync" as const,
    })),
  ];
  // A local copy of a synced version is one row: local first keeps the
  // richer kind and the deterministic order the core merge uses.
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.revision)) return false;
    seen.add(row.revision);
    return true;
  });
}
